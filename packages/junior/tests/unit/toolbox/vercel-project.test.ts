// Toolbox Vercel access: connect a token to this deployment's project, then
// write project env vars and rebuild production with it.
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import {
  connectToolboxVercel,
  readToolboxVercelStatus,
  redeployVercelProduction,
  setVercelProjectEnv,
} from "@/toolbox/vercel-project";
import { useAppContext } from "../../fixtures/app-context";
import { createToolboxApi, toolboxAppInput } from "../../fixtures/toolbox-api";
import { mswServer } from "../../msw/server";

const testApp = useAppContext(toolboxAppInput);
const ADMIN = "admin@example.com";
const TOKEN = "vercel-token";
const API = "https://api.vercel.com";

// `@vercel/oidc` reads `VERCEL_OIDC_TOKEN` outside a request.
function stubOidc(claims: Record<string, unknown>) {
  const encode = (value: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const exp = Math.floor(Date.now() / 1000) + 3600;
  vi.stubEnv(
    "VERCEL_OIDC_TOKEN",
    `${encode({ alg: "RS256" })}.${encode({ ...claims, exp })}.sig`,
  );
}

function authorized(request: Request): boolean {
  return request.headers.get("authorization") === `Bearer ${TOKEN}`;
}

describe("Toolbox Vercel access", () => {
  it("connects, writes project env vars, and redeploys the live production target", async () => {
    stubOidc({ project_id: "prj_1", owner_id: "team_1" });
    const envWrites: unknown[] = [];
    const deployments: unknown[] = [];
    let listedDeployments = false;
    mswServer.use(
      http.get(`${API}/v9/projects/:id`, ({ params, request }) => {
        const teamId = new URL(request.url).searchParams.get("teamId");
        if (!authorized(request) || teamId !== "team_1") {
          return HttpResponse.json({}, { status: 403 });
        }
        return HttpResponse.json({
          id: params["id"],
          name: "acme-junior",
          targets: { production: { id: "dpl_rolled_back_to" } },
        });
      }),
      http.post(`${API}/v10/projects/prj_1/env`, async ({ request }) => {
        expect(new URL(request.url).searchParams.get("upsert")).toBe("true");
        envWrites.push(await request.json());
        return HttpResponse.json({ created: [], failed: [] });
      }),
      http.get(`${API}/v6/deployments`, () => {
        listedDeployments = true;
        return HttpResponse.json({ deployments: [{ uid: "dpl_newer_bad" }] });
      }),
      http.post(`${API}/v13/deployments`, async ({ request }) => {
        deployments.push(await request.json());
        return HttpResponse.json({ id: "dpl_new", url: "acme-new.vercel.app" });
      }),
    );
    const app = testApp();

    await expect(
      setVercelProjectEnv(app, { SENTRY_DSN: "https://dsn" }),
    ).rejects.toMatchObject({ status: 409 });

    expect(
      await connectToolboxVercel(app, { token: TOKEN, connectedBy: ADMIN }),
    ).toEqual({
      connected: true,
      projectName: "acme-junior",
      connectedBy: ADMIN,
    });

    await setVercelProjectEnv(app, { SENTRY_DSN: "https://dsn" });
    expect(envWrites).toEqual([
      [
        {
          key: "SENTRY_DSN",
          value: "https://dsn",
          type: "encrypted",
          target: ["production", "preview"],
        },
      ],
    ]);

    expect(await redeployVercelProduction(app)).toEqual({
      deploymentId: "dpl_new",
      url: "https://acme-new.vercel.app",
    });
    expect(listedDeployments).toBe(false);
    expect(deployments).toEqual([
      {
        name: "acme-junior",
        project: "prj_1",
        deploymentId: "dpl_rolled_back_to",
        target: "production",
      },
    ]);
  });

  it("falls back to listing ready production deployments when targets.production.id is absent", async () => {
    stubOidc({ project_id: "prj_1", owner_id: "team_1" });
    const deployments: unknown[] = [];
    mswServer.use(
      http.get(`${API}/v9/projects/:id`, ({ params }) =>
        HttpResponse.json({ id: params["id"], name: "acme-junior" }),
      ),
      http.get(`${API}/v6/deployments`, ({ request }) => {
        const query = new URL(request.url).searchParams;
        expect(query.get("target")).toBe("production");
        expect(query.get("state")).toBe("READY");
        return HttpResponse.json({ deployments: [{ uid: "dpl_live" }] });
      }),
      http.post(`${API}/v13/deployments`, async ({ request }) => {
        deployments.push(await request.json());
        return HttpResponse.json({ id: "dpl_new", url: "acme-new.vercel.app" });
      }),
    );
    const app = testApp();
    await connectToolboxVercel(app, { token: TOKEN, connectedBy: ADMIN });

    expect(await redeployVercelProduction(app)).toEqual({
      deploymentId: "dpl_new",
      url: "https://acme-new.vercel.app",
    });
    expect(deployments).toEqual([
      {
        name: "acme-junior",
        project: "prj_1",
        deploymentId: "dpl_live",
        target: "production",
      },
    ]);
  });

  it("rejects a token that cannot read the project and keeps none", async () => {
    stubOidc({ project_id: "prj_1", owner_id: "team_1" });
    mswServer.use(
      http.get(`${API}/v9/projects/:id`, () =>
        HttpResponse.json(
          { error: { message: "Not authorized" } },
          { status: 403 },
        ),
      ),
    );
    const app = testApp();
    const request = createToolboxApi(app);

    const response = await request("/api/toolbox/vercel", {
      method: "PUT",
      body: JSON.stringify({ token: "wrong" }),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: "Vercel returned 403: Not authorized.",
    });
    expect(await readToolboxVercelStatus(app)).toEqual({ connected: false });
  });
});
