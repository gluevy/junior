// Sentry setup edge cases: a token without Project read, an org change
// without a new token, and the DSN of the telemetry project, which Vercel
// access sets on the project.
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { readToolboxSentryApp } from "@/toolbox/records";
import { configureSentryIntegration } from "@/toolbox/sentry-setup";
import {
  connectSentryTelemetryProject,
  listSentryTelemetryProjects,
} from "@/toolbox/sentry-telemetry-setup";
import { connectToolboxVercel } from "@/toolbox/vercel-project";
import { useAppContext } from "../../fixtures/app-context";
import {
  restoreEnvAfterEach,
  toolboxAppInput,
} from "../../fixtures/toolbox-api";
import { mswServer } from "../../msw/server";

const testApp = useAppContext(toolboxAppInput);
const ADMIN = "admin@example.com";
restoreEnvAfterEach([
  "SENTRY_READ_TOKEN",
  "SENTRY_WEBHOOK_SECRET",
  "SENTRY_CLIENT_ID",
  "SENTRY_CLIENT_SECRET",
]);

function sentryOrgs(projects: () => Response) {
  mswServer.use(
    http.get("https://sentry.io/api/0/organizations/", () =>
      HttpResponse.json([{ slug: "acme", name: "Acme" }]),
    ),
    http.get("https://sentry.io/api/0/organizations/acme/projects/", projects),
  );
}

describe("configureSentryIntegration", () => {
  it("reports a token that cannot list projects instead of saving it", async () => {
    const app = testApp();
    sentryOrgs(() => new HttpResponse(null, { status: 403 }));
    await expect(
      configureSentryIntegration(app, {
        readToken: "no-project-read",
        connectedBy: ADMIN,
      }),
    ).rejects.toThrow('cannot list projects in "acme"');
    expect(app.config.pluginEnv["SENTRY_READ_TOKEN"]).toBeUndefined();
  });

  it("saves the token when only the project list is down", async () => {
    const app = testApp();
    sentryOrgs(() => new HttpResponse(null, { status: 503 }));
    const summary = await configureSentryIntegration(app, {
      readToken: "good-token",
      connectedBy: ADMIN,
    });
    expect(summary).toEqual({
      orgSlug: "acme",
      orgName: "Acme",
      projectsCount: undefined,
    });
  });

  it("drops the old org's details when the org changes without a new token", async () => {
    const app = testApp();
    sentryOrgs(() => HttpResponse.json([{ slug: "web" }]));
    await configureSentryIntegration(app, {
      readToken: "good-token",
      connectedBy: ADMIN,
    });
    expect(await readToolboxSentryApp(app)).toMatchObject({
      orgSlug: "acme",
      orgName: "Acme",
      projectsCount: 1,
    });

    // The same org keeps what was verified.
    await configureSentryIntegration(app, {
      orgSlug: "ACME",
      webhookSecret: "hook",
      connectedBy: ADMIN,
    });
    expect(await readToolboxSentryApp(app)).toMatchObject({
      orgSlug: "acme",
      orgName: "Acme",
      projectsCount: 1,
    });

    await configureSentryIntegration(app, {
      orgSlug: "other",
      webhookSecret: "hook-2",
      connectedBy: ADMIN,
    });
    const saved = await readToolboxSentryApp(app);
    expect(saved?.orgSlug).toBe("other");
    expect(saved?.orgName).toBeUndefined();
    expect(saved?.projectsCount).toBeUndefined();
  });
});

describe("connectSentryTelemetryProject", () => {
  const DSN = "https://public@o1.ingest.us.sentry.io/42";

  it("asks for a read token before it calls Sentry", async () => {
    const app = testApp();
    await expect(listSentryTelemetryProjects(app)).rejects.toThrow(
      "Save a Sentry read token first.",
    );
  });

  it("saves the public DSN of the first active key and keeps it", async () => {
    const app = testApp();
    sentryOrgs(() => HttpResponse.json([{ slug: "web", name: "Web" }]));
    mswServer.use(
      http.get("https://sentry.io/api/0/projects/acme/web/keys/", () =>
        HttpResponse.json([
          { isActive: false, dsn: { public: "https://old@x/1" } },
          { isActive: true, dsn: { public: DSN } },
        ]),
      ),
    );
    await configureSentryIntegration(app, {
      readToken: "good-token",
      connectedBy: ADMIN,
    });
    expect(await listSentryTelemetryProjects(app)).toEqual({
      orgSlug: "acme",
      projects: [{ slug: "web", name: "Web" }],
    });

    await connectSentryTelemetryProject(app, {
      projectSlug: "web",
      connectedBy: ADMIN,
    });
    const telemetry = {
      orgSlug: "acme",
      projectSlug: "web",
      dsn: DSN,
      syncedToVercel: false,
    };
    expect((await readToolboxSentryApp(app))?.telemetry).toEqual(telemetry);

    // Saving other Sentry credentials keeps the telemetry project.
    await configureSentryIntegration(app, {
      webhookSecret: "hook",
      connectedBy: ADMIN,
    });
    expect((await readToolboxSentryApp(app))?.telemetry).toEqual(telemetry);

    // Changing the org clears the old org's telemetry DSN.
    await configureSentryIntegration(app, {
      orgSlug: "other",
      webhookSecret: "hook-2",
      connectedBy: ADMIN,
    });
    expect((await readToolboxSentryApp(app))?.telemetry).toBeUndefined();
  });

  it("clears saved telemetry when a new read token switches Sentry orgs", async () => {
    const app = testApp();
    let activeOrg = "acme";
    mswServer.use(
      http.get("https://sentry.io/api/0/organizations/", () =>
        HttpResponse.json([{ slug: activeOrg, name: activeOrg.toUpperCase() }]),
      ),
      http.get("https://sentry.io/api/0/organizations/:org/projects/", () =>
        HttpResponse.json([{ slug: "web", name: "Web" }]),
      ),
      http.get("https://sentry.io/api/0/projects/acme/web/keys/", () =>
        HttpResponse.json([{ isActive: true, dsn: { public: DSN } }]),
      ),
    );
    await configureSentryIntegration(app, {
      readToken: "acme-token",
      connectedBy: ADMIN,
    });
    await connectSentryTelemetryProject(app, {
      projectSlug: "web",
      connectedBy: ADMIN,
    });
    expect((await readToolboxSentryApp(app))?.telemetry?.orgSlug).toBe("acme");

    activeOrg = "beta";
    await configureSentryIntegration(app, {
      readToken: "beta-token",
      connectedBy: ADMIN,
    });
    const saved = await readToolboxSentryApp(app);
    expect(saved?.orgSlug).toBe("beta");
    expect(saved?.telemetry).toBeUndefined();
  });

  it("sets the DSN and org slug on Vercel and marks syncedToVercel only on success", async () => {
    const app = testApp();
    const vercel = "https://api.vercel.com";
    const encode = (value: Record<string, unknown>) =>
      Buffer.from(JSON.stringify(value)).toString("base64url");
    vi.stubEnv(
      "VERCEL_OIDC_TOKEN",
      `${encode({ alg: "RS256" })}.${encode({
        project_id: "prj_1",
        owner_id: "team_1",
        exp: Math.floor(Date.now() / 1000) + 3600,
      })}.sig`,
    );
    const envWrites: unknown[] = [];
    const redeploys: unknown[] = [];
    let failRedeploy = false;
    sentryOrgs(() => HttpResponse.json([{ slug: "web", name: "Web" }]));
    mswServer.use(
      http.get("https://sentry.io/api/0/projects/acme/web/keys/", () =>
        HttpResponse.json([{ isActive: true, dsn: { public: DSN } }]),
      ),
      http.get(`${vercel}/v9/projects/:id`, ({ params }) =>
        HttpResponse.json({ id: params["id"], name: "acme-junior" }),
      ),
      http.post(`${vercel}/v10/projects/prj_1/env`, async ({ request }) => {
        envWrites.push(await request.json());
        return HttpResponse.json({ created: [], failed: [] });
      }),
      http.get(`${vercel}/v6/deployments`, () =>
        HttpResponse.json({ deployments: [{ uid: "dpl_live" }] }),
      ),
      http.post(`${vercel}/v13/deployments`, async ({ request }) => {
        if (failRedeploy) {
          return HttpResponse.json(
            { error: { message: "Redeploy failed" } },
            { status: 500 },
          );
        }
        redeploys.push(await request.json());
        return HttpResponse.json({ id: "dpl_new", url: "acme.vercel.app" });
      }),
    );
    await configureSentryIntegration(app, {
      readToken: "good-token",
      connectedBy: ADMIN,
    });
    await connectToolboxVercel(app, { token: "vercel", connectedBy: ADMIN });

    await connectSentryTelemetryProject(app, {
      projectSlug: "web",
      connectedBy: ADMIN,
    });
    expect(envWrites).toEqual([
      [
        expect.objectContaining({ key: "SENTRY_DSN", value: DSN }),
        expect.objectContaining({ key: "SENTRY_ORG_SLUG", value: "acme" }),
      ],
    ]);
    expect(redeploys).toEqual([
      expect.objectContaining({ deploymentId: "dpl_live" }),
    ]);
    expect((await readToolboxSentryApp(app))?.telemetry).toEqual({
      orgSlug: "acme",
      projectSlug: "web",
      dsn: DSN,
      syncedToVercel: true,
    });

    // A later failed Vercel sync clears `syncedToVercel` so the UI does not
    // claim the new project was pushed to Vercel.
    failRedeploy = true;
    await expect(
      connectSentryTelemetryProject(app, {
        projectSlug: "web",
        connectedBy: ADMIN,
      }),
    ).rejects.toThrow("Vercel returned 500");
    expect((await readToolboxSentryApp(app))?.telemetry).toEqual({
      orgSlug: "acme",
      projectSlug: "web",
      dsn: DSN,
      syncedToVercel: false,
    });
  });

  it("reports a project with no active key", async () => {
    const app = testApp();
    sentryOrgs(() => HttpResponse.json([{ slug: "web", name: "Web" }]));
    mswServer.use(
      http.get("https://sentry.io/api/0/projects/acme/web/keys/", () =>
        HttpResponse.json([]),
      ),
    );
    await configureSentryIntegration(app, {
      readToken: "good-token",
      connectedBy: ADMIN,
    });
    await expect(
      connectSentryTelemetryProject(app, {
        projectSlug: "web",
        connectedBy: ADMIN,
      }),
    ).rejects.toThrow('"web" has no active client key');
  });
});
