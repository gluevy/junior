import { generateKeyPairSync } from "node:crypto";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEncryptedState } from "@/chat/encryption/state";
import {
  completeGitHubAppInstallation,
  completeGitHubAppManifest,
  startGitHubAppManifest,
} from "@/toolbox/github-manifest";
import {
  buildSentrySetupGuide,
  configureSentryIntegration,
} from "@/toolbox/sentry-setup";
import { SENTRY_MCP_PRESET_KEY, SENTRY_MCP_URL } from "@/toolbox/mcp-oauth";
import { findToolboxPreset, TOOLBOX_PRESETS } from "@/toolbox/presets";
import { readToolboxGitHubApp, readToolboxSentryApp } from "@/toolbox/records";
import {
  getEnvVarStatuses,
  hydrateToolboxPluginEnv,
  readPluginEnvOverrides,
  setPluginEnvOverrides,
  TOOLBOX_HYDRATION_TTL_MS,
  ToolboxSetupError,
} from "@/toolbox/store";
import { useAppContext } from "../../fixtures/app-context";
import { mswServer } from "../../msw/server";

// No test here opens the database. Config still requires a URL when no
// Postgres harness runs. The overview, which reads Workspaces, is tested in
// tests/component/toolbox.
const testApp = useAppContext(() => ({
  env: {
    DATABASE_URL:
      process.env["DATABASE_URL"] || "postgres://127.0.0.1:5432/junior",
  },
}));
const ORIGIN = "https://junior.example.com";
const ADMIN = "admin@example.com";
// Every env var that these tests let the Toolbox write.
const TOUCHED_ENV = [
  "TOOLBOX_TEST_DEPLOYED",
  "TOOLBOX_TEST_NEW",
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
  "GITHUB_WEBHOOK_SECRET",
  "GITHUB_APP_BOT_NAME",
  "GITHUB_APP_BOT_EMAIL",
  "GITHUB_INSTALLATION_ID",
  "SENTRY_READ_TOKEN",
  "SENTRY_WEBHOOK_SECRET",
  "SENTRY_CLIENT_ID",
  "SENTRY_CLIENT_SECRET",
];

let savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  savedEnv = Object.fromEntries(
    TOUCHED_ENV.map((name) => [name, process.env[name]]),
  );
});

// Each test's app has its own state, so only `process.env` outlives it.
afterEach(() => {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  vi.restoreAllMocks();
});

function rsaPem(): string {
  return generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString();
}

describe("Toolbox env store", () => {
  it("stores overrides encrypted and hydrates config and process env", async () => {
    const app = testApp();
    await setPluginEnvOverrides(app, { TOOLBOX_TEST_NEW: "secret-value" });

    const raw = await app.state.get("junior:toolbox:plugin-env");
    expect(JSON.stringify(raw)).not.toContain("secret-value");
    expect(await readPluginEnvOverrides(app)).toEqual({
      TOOLBOX_TEST_NEW: "secret-value",
    });
    expect(app.config.pluginEnv["TOOLBOX_TEST_NEW"]).toBe("secret-value");
    expect(process.env["TOOLBOX_TEST_NEW"]).toBe("secret-value");

    const statuses = await getEnvVarStatuses(app, [
      "TOOLBOX_TEST_NEW",
      "TOOLBOX_TEST_MISSING",
    ]);
    expect(statuses).toEqual([
      { name: "TOOLBOX_TEST_NEW", configured: true, source: "toolbox" },
      { name: "TOOLBOX_TEST_MISSING", configured: false, source: "none" },
    ]);
    expect(JSON.stringify(statuses)).not.toContain("secret-value");
  });

  it("restores the deployment value when an override is removed", async () => {
    const app = testApp();
    process.env["TOOLBOX_TEST_DEPLOYED"] = "from-deploy";
    app.config.pluginEnv["TOOLBOX_TEST_DEPLOYED"] = "from-deploy";

    await setPluginEnvOverrides(app, {
      TOOLBOX_TEST_DEPLOYED: "from-toolbox",
      TOOLBOX_TEST_NEW: "new",
    });
    expect(app.config.pluginEnv["TOOLBOX_TEST_DEPLOYED"]).toBe("from-toolbox");
    expect(process.env["TOOLBOX_TEST_DEPLOYED"]).toBe("from-toolbox");

    const statuses = await setPluginEnvOverrides(app, {
      TOOLBOX_TEST_DEPLOYED: null,
      TOOLBOX_TEST_NEW: "",
    });
    expect(app.config.pluginEnv["TOOLBOX_TEST_DEPLOYED"]).toBe("from-deploy");
    expect(process.env["TOOLBOX_TEST_DEPLOYED"]).toBe("from-deploy");
    expect("TOOLBOX_TEST_NEW" in app.config.pluginEnv).toBe(false);
    expect(process.env["TOOLBOX_TEST_NEW"]).toBeUndefined();
    expect(statuses).toEqual([
      { name: "TOOLBOX_TEST_DEPLOYED", configured: true, source: "env" },
      { name: "TOOLBOX_TEST_NEW", configured: false, source: "none" },
    ]);
  });

  it("picks up another instance's write after the revision changes", async () => {
    const app = testApp();
    await setPluginEnvOverrides(app, { TOOLBOX_TEST_NEW: "first" });
    // Another instance writes the store and bumps the shared revision.
    await createEncryptedState(app, app.state).set(
      "junior:toolbox:plugin-env",
      { TOOLBOX_TEST_NEW: "second" },
    );
    await app.state.set("junior:toolbox:rev", "other-instance");

    await hydrateToolboxPluginEnv(app);
    expect(app.config.pluginEnv["TOOLBOX_TEST_NEW"]).toBe("first");

    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + TOOLBOX_HYDRATION_TTL_MS + 1);
    await hydrateToolboxPluginEnv(app);
    expect(app.config.pluginEnv["TOOLBOX_TEST_NEW"]).toBe("second");
  });

  it("rejects core, system, and malformed env var names", async () => {
    for (const name of [
      "PATH",
      "NODE_ENV",
      "DATABASE_URL",
      "JUNIOR_SECRET",
      "JUNIOR_ENCRYPTION_KEYS",
      "VERCEL_OIDC_TOKEN",
      "OPENAI_API_KEY",
      "GOOGLE_CLIENT_ID",
      "GOOGLE_CLIENT_SECRET",
      "lower_case",
    ]) {
      await expect(
        setPluginEnvOverrides(testApp(), { [name]: "x" }),
      ).rejects.toBeInstanceOf(ToolboxSetupError);
    }
    expect(await readPluginEnvOverrides(testApp())).toEqual({});
  });
});

describe("GitHub App manifest flow", () => {
  it("builds the manifest and org form URL", async () => {
    const started = await startGitHubAppManifest(testApp(), {
      origin: `${ORIGIN}/`,
      org: "acme",
      startedBy: ADMIN,
    });
    expect(started.actionUrl).toBe(
      `https://github.com/organizations/acme/settings/apps/new?state=${encodeURIComponent(started.state)}`,
    );
    const manifest = JSON.parse(started.manifestJson);
    expect(manifest).toMatchObject({
      name: "acme-junior",
      url: ORIGIN,
      hook_attributes: { url: `${ORIGIN}/api/webhooks/github`, active: true },
      redirect_url: `${ORIGIN}/_junior/toolbox/github/manifest/callback`,
      setup_url: `${ORIGIN}/_junior/toolbox/github/install/callback`,
      setup_on_update: true,
      // OAuth on install would send GitHub to the OAuth callback instead.
      request_oauth_on_install: false,
      public: false,
      callback_urls: [
        `${ORIGIN}/api/oauth/callback/github`,
        `${ORIGIN}/api/service-accounts/github/callback`,
      ],
    });
    expect(manifest.default_permissions.pull_requests).toBe("write");
    expect(manifest.default_permissions.emails).toBe("read");
    expect(manifest.default_permissions).not.toHaveProperty("email_addresses");
    expect(manifest.default_events).toContain("check_suite");
    expect(manifest.default_events).toContain("repository");
  });

  it("rejects an unknown state and a different Admin", async () => {
    const app = testApp();
    await expect(
      completeGitHubAppManifest(app, {
        code: "c",
        state: "unknown",
        viewerEmail: ADMIN,
      }),
    ).rejects.toThrow("expired or is invalid");
    const { state } = await startGitHubAppManifest(app, {
      origin: ORIGIN,
      startedBy: ADMIN,
    });
    await expect(
      completeGitHubAppManifest(app, {
        code: "c",
        state,
        viewerEmail: "other@example.com",
      }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("saves converted App credentials and verifies the installation", async () => {
    const app = testApp();
    const pem = rsaPem();
    let installationAuth: string | null = null;
    mswServer.use(
      http.post(
        "https://api.github.com/app-manifests/:code/conversions",
        ({ params }) =>
          HttpResponse.json({
            id: 1234,
            slug: "acme-junior",
            name: "acme-junior",
            client_id: "Iv1.client",
            client_secret: `client-secret-${String(params["code"])}`,
            pem,
            webhook_secret: "hook-secret",
            html_url: "https://github.com/apps/acme-junior",
          }),
      ),
      http.get("https://api.github.com/users/:login", () =>
        HttpResponse.json({ id: 42 }),
      ),
      http.get(
        "https://api.github.com/app/installations/:id",
        ({ request }) => {
          installationAuth = request.headers.get("authorization");
          return HttpResponse.json({
            id: 777,
            app_id: 1234,
            account: { login: "acme", type: "Organization" },
            repository_selection: "selected",
          });
        },
      ),
    );

    const { state } = await startGitHubAppManifest(app, {
      origin: ORIGIN,
      org: "acme",
      startedBy: ADMIN,
    });
    const created = await completeGitHubAppManifest(app, {
      code: "abc",
      state,
      viewerEmail: ADMIN.toUpperCase(),
    });
    expect(created).toEqual({
      appId: "1234",
      appSlug: "acme-junior",
      appName: "acme-junior",
      htmlUrl: "https://github.com/apps/acme-junior",
      installUrl: expect.stringMatching(
        /^https:\/\/github\.com\/apps\/acme-junior\/installations\/new\?state=[\w-]+$/,
      ),
    });
    expect(app.config.pluginEnv["GITHUB_APP_PRIVATE_KEY"]).toBe(pem);
    expect(app.config.pluginEnv["GITHUB_APP_BOT_EMAIL"]).toBe(
      "42+acme-junior[bot]@users.noreply.github.com",
    );
    expect(JSON.stringify(await readToolboxGitHubApp(app))).not.toContain(
      "secret",
    );
    // The state is single use.
    await expect(
      completeGitHubAppManifest(app, {
        code: "abc",
        state,
        viewerEmail: ADMIN,
      }),
    ).rejects.toThrow("expired or is invalid");

    const installed = await completeGitHubAppInstallation(app, {
      installationId: "777",
      state: new URL(created.installUrl).searchParams.get("state")!,
      viewerEmail: ADMIN,
    });
    expect(installationAuth).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(installed).toMatchObject({
      installationId: "777",
      accountLogin: "acme",
      repositorySelection: "selected",
    });
    expect(process.env["GITHUB_INSTALLATION_ID"]).toBe("777");
    expect(await readToolboxGitHubApp(app)).toMatchObject({
      installationId: "777",
      accountLogin: "acme",
    });
  });

  it("rejects an installation of another App", async () => {
    const app = testApp();
    await setPluginEnvOverrides(app, {
      GITHUB_APP_ID: "1234",
      GITHUB_APP_PRIVATE_KEY: rsaPem(),
    });
    mswServer.use(
      http.get("https://api.github.com/app/installations/:id", () =>
        HttpResponse.json({ id: 9, app_id: 999 }),
      ),
    );
    await expect(
      completeGitHubAppInstallation(app, {
        installationId: "9",
        viewerEmail: ADMIN,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(await getEnvVarStatuses(app, ["GITHUB_INSTALLATION_ID"])).toEqual([
      { name: "GITHUB_INSTALLATION_ID", configured: false, source: "none" },
    ]);
  });
});

describe("Toolbox presets", () => {
  it("connects OAuth presets in one click, with Sentry MCP at Sentry's server", () => {
    expect(findToolboxPreset(SENTRY_MCP_PRESET_KEY)).toMatchObject({
      authMode: "oauth",
      sourceUrl: SENTRY_MCP_URL,
    });
    for (const preset of TOOLBOX_PRESETS) {
      if (preset.authMode !== "oauth") continue;
      expect(preset.connectionGuide?.steps.join(" ")).toContain(
        "Save & Connect",
      );
    }
  });
});

describe("Sentry setup", () => {
  it("builds the guide URLs for the org", () => {
    const guide = buildSentrySetupGuide(`${ORIGIN}/`, "acme");
    expect(guide.webhookUrl).toBe(`${ORIGIN}/api/webhooks/sentry`);
    expect(guide.oauthCallbackUrls).toEqual([
      `${ORIGIN}/api/oauth/callback/sentry`,
      `${ORIGIN}/api/service-accounts/sentry/callback`,
    ]);
    expect(guide.internalIntegrationUrl).toBe(
      "https://sentry.io/settings/acme/developer-settings/new-internal/",
    );
    // Metric alerts arrive through an alert rule action, not a resource.
    expect(guide.webhookEvents).toEqual(["issue"]);
    expect(guide.metricAlertSteps.join(" ")).toContain("Alert Rule Action");
    expect(buildSentrySetupGuide(ORIGIN).oauthApplicationUrl).toBe(
      "https://sentry.io/settings/account/api/applications/",
    );
  });

  it("verifies the read token before it saves credentials", async () => {
    const app = testApp();
    mswServer.use(
      http.get("https://sentry.io/api/0/organizations/", ({ request }) =>
        request.headers.get("authorization") === "Bearer good-token"
          ? HttpResponse.json([
              { slug: "other", name: "Other" },
              { slug: "acme", name: "Acme" },
            ])
          : new HttpResponse(null, { status: 401 }),
      ),
      http.get("https://sentry.io/api/0/organizations/acme/projects/", () =>
        HttpResponse.json([{ slug: "web" }, { slug: "api" }]),
      ),
    );

    await expect(
      configureSentryIntegration(app, {
        readToken: "bad-token",
        connectedBy: ADMIN,
      }),
    ).rejects.toThrow("Sentry rejected the read token");
    expect(app.config.pluginEnv["SENTRY_READ_TOKEN"]).toBeUndefined();

    const summary = await configureSentryIntegration(app, {
      orgSlug: "acme",
      readToken: "good-token",
      webhookSecret: "hook",
      connectedBy: ADMIN,
    });
    expect(summary).toEqual({
      orgSlug: "acme",
      orgName: "Acme",
      projectsCount: 2,
    });
    expect(process.env["SENTRY_READ_TOKEN"]).toBe("good-token");
    expect(await readToolboxSentryApp(app)).toMatchObject({
      orgSlug: "acme",
      connectedBy: ADMIN,
    });
  });
});
