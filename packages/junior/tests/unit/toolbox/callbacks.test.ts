import { generateKeyPairSync } from "node:crypto";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import type { User } from "@sentry/junior-plugin-api";
import { createToolboxCallbackRoutes } from "@/api/toolbox/callbacks";
import { startGitHubAppManifest } from "@/toolbox/github-manifest";
import { readToolboxGitHubApp } from "@/toolbox/records";
import { setPluginEnvOverrides } from "@/toolbox/store";
import { useAppContext } from "../../fixtures/app-context";
import {
  restoreEnvAfterEach,
  TOOLBOX_ADMIN,
  TOOLBOX_MEMBER,
  TOOLBOX_ORIGIN,
  toolboxAppInput,
} from "../../fixtures/toolbox-api";
import { mswServer } from "../../msw/server";

const testApp = useAppContext(toolboxAppInput);
const ORIGIN = TOOLBOX_ORIGIN;
const ADMIN = TOOLBOX_ADMIN;
restoreEnvAfterEach([
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
  "GITHUB_WEBHOOK_SECRET",
  "GITHUB_APP_BOT_NAME",
  "GITHUB_APP_BOT_EMAIL",
  "GITHUB_INSTALLATION_ID",
]);

function rsaPem(): string {
  return generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString();
}

/** Call the callbacks as the dashboard does, after it signs `viewer` in. */
function createRouter(viewer: User = ADMIN, basePath?: string) {
  const app = testApp();
  const routes = createToolboxCallbackRoutes(app, { basePath });
  const request = async (path: string): Promise<Response> => {
    const url = new URL(path, ORIGIN);
    const route = routes.find((entry) => entry.path === url.pathname);
    if (!route) throw new Error(`No Toolbox callback at ${url.pathname}`);
    return await route.handler(new Request(url), viewer);
  };
  return { app, router: { request } };
}

describe("Toolbox GitHub callbacks", () => {
  it("require an Admin", async () => {
    const member = createRouter(TOOLBOX_MEMBER);
    for (const path of [
      "/_junior/toolbox/github/install/callback?installation_id=1",
      "/_junior/toolbox/github/manifest/callback?code=c&state=s",
    ]) {
      const response = await member.router.request(path);
      expect(response.status).toBe(403);
      expect(await response.text()).toContain("Only admins can do this.");
    }
  });

  it("renders an error page for a bad or expired manifest callback", async () => {
    const { router } = createRouter();
    const missing = await router.request(
      "/_junior/toolbox/github/manifest/callback",
    );
    expect(missing.status).toBe(400);
    expect(await missing.text()).toContain("did not return a setup code");

    const expired = await router.request(
      "/_junior/toolbox/github/manifest/callback?code=c&state=unknown",
    );
    expect(expired.status).toBe(400);
    expect(await expired.text()).toContain("expired or is invalid");
  });

  it("creates the App and redirects to its installation", async () => {
    const { app, router } = createRouter();
    const pem = rsaPem();
    mswServer.use(
      http.post("https://api.github.com/app-manifests/:code/conversions", () =>
        HttpResponse.json({
          id: 1234,
          slug: "acme-junior",
          name: "acme-junior",
          client_id: "Iv1.client",
          client_secret: "client-secret",
          pem,
          webhook_secret: "hook-secret",
          html_url: "https://github.com/apps/acme-junior",
        }),
      ),
      http.get("https://api.github.com/users/:login", () =>
        HttpResponse.json({ id: 42 }),
      ),
    );
    const { state } = await startGitHubAppManifest(app, {
      origin: ORIGIN,
      org: "acme",
      startedBy: ADMIN.email,
    });

    const response = await router.request(
      `/_junior/toolbox/github/manifest/callback?code=abc&state=${encodeURIComponent(state)}`,
    );
    expect(response.status).toBe(302);
    // The install link carries a fresh state that the install callback checks.
    expect(response.headers.get("location")).toMatch(
      /^https:\/\/github\.com\/apps\/acme-junior\/installations\/new\?state=[\w-]+$/,
    );
    expect(app.config.pluginEnv["GITHUB_APP_ID"]).toBe("1234");
  });

  it("verifies the installation and redirects to the Toolbox", async () => {
    const { app, router } = createRouter(ADMIN, "/dashboard/");
    await setPluginEnvOverrides(app, {
      GITHUB_APP_ID: "1234",
      GITHUB_APP_PRIVATE_KEY: rsaPem(),
    });
    mswServer.use(
      http.get("https://api.github.com/app/installations/:id", ({ params }) =>
        HttpResponse.json({
          id: Number(params["id"]),
          app_id: params["id"] === "777" ? 1234 : 999,
          account: { login: "acme", type: "Organization" },
        }),
      ),
    );

    const invalid = await router.request(
      "/_junior/toolbox/github/install/callback?installation_id=abc",
    );
    expect(invalid.status).toBe(400);

    const other = await router.request(
      "/_junior/toolbox/github/install/callback?installation_id=9",
    );
    expect(other.status).toBe(400);
    const otherPage = await other.text();
    expect(otherPage).toContain("different GitHub App");
    expect(otherPage).toContain('href="/dashboard/admin"');
    expect(otherPage).toContain("Return to Admin");

    const response = await router.request(
      "/_junior/toolbox/github/install/callback?installation_id=777&setup_action=install",
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "/dashboard/admin?github=connected#github",
    );
    expect(app.config.pluginEnv["GITHUB_INSTALLATION_ID"]).toBe("777");
    expect(await readToolboxGitHubApp(app)).toBeUndefined();
  });
});
