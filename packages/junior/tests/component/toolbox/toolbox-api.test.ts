// Toolbox API paths that read Workspaces from the database: the overview and
// every write that answers with it.
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toolboxOverviewSchema } from "@/api/schema";
import {
  deleteMcpServiceAccountCredentials,
  putMcpServiceAccountCredentials,
} from "@/chat/mcp/service-account";
import { toolboxMcpProviders } from "@/toolbox/mcp-runtime";
import { TOOLBOX_PRESETS } from "@/toolbox/presets";
import {
  listToolboxMcpConnections,
  readToolboxMcpBearerToken,
  saveToolboxMcpConnection,
} from "@/toolbox/records";
import { buildToolboxOverview } from "@/toolbox/report";
import { setPluginEnvOverrides } from "@/toolbox/store";
import { useAppContext } from "../../fixtures/app-context";
import { useDatabase } from "../../fixtures/sql";
import {
  createToolboxApi,
  restoreEnvAfterEach,
  TOOLBOX_ADMIN,
  TOOLBOX_ORIGIN,
  toolboxAppInput,
} from "../../fixtures/toolbox-api";
import { mswServer } from "../../msw/server";

useDatabase();

const TOOLBOX_TEST_ENV_VARS = [
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_INSTALLATION_ID",
  "JUNIOR_VERCEL_TOKEN",
  "NEXT_PUBLIC_SENTRY_DSN",
  "SENTRY_DSN",
  "SENTRY_ORG",
  "SENTRY_ORG_SLUG",
  "SENTRY_READ_TOKEN",
  "SENTRY_WEBHOOK_SECRET",
  "SLACK_BOT_TOKEN",
  "SLACK_BOT_USER_TOKEN",
  "SLACK_SIGNING_SECRET",
  "VERCEL_OIDC_TOKEN",
  "VERCEL_WEBHOOK_SECRET",
] as const;

restoreEnvAfterEach(TOOLBOX_TEST_ENV_VARS);
beforeEach(() => {
  for (const name of TOOLBOX_TEST_ENV_VARS) {
    vi.stubEnv(name, "");
  }
});

const testApp = useAppContext(toolboxAppInput);

describe("buildToolboxOverview", () => {
  it("reports live setup state without secret values", async () => {
    const app = testApp();
    await setPluginEnvOverrides(app, {
      GITHUB_APP_ID: "1234",
      GITHUB_APP_PRIVATE_KEY: "pem-secret-value",
      SENTRY_READ_TOKEN: "sentry-secret-value",
    });

    const overview = await buildToolboxOverview(app, TOOLBOX_ORIGIN);

    expect(overview.github).toMatchObject({
      status: "app_created_needs_install",
      source: "toolbox",
      workspaceCount: 0,
    });
    // An org read token alone gives the agent Sentry.
    expect(overview.sentry).toMatchObject({
      status: "connected",
      source: "toolbox",
      mcpOAuth: { connected: false },
    });
    expect(overview.sentry.guide.webhookUrl).toBe(
      `${TOOLBOX_ORIGIN}/api/webhooks/sentry`,
    );
    expect(overview.presets).toBe(TOOLBOX_PRESETS);
    expect(overview.onboardingSteps.map((step) => step.key)).toEqual([
      "vercel",
      "slack",
      "model",
      "github_app",
      "workspaces",
      "sentry_telemetry",
      "sentry",
      "tools",
    ]);
    for (const plugin of overview.plugins) {
      expect(plugin.totalEnvCount).toBe(plugin.envVars.length);
    }
    // The API schema accepts the overview as it is.
    expect(() => toolboxOverviewSchema.parse(overview)).not.toThrow();
    const json = JSON.stringify(overview);
    expect(json).not.toContain("pem-secret-value");
    expect(json).not.toContain("sentry-secret-value");
  });
});

describe("buildToolboxOverview Disconnect and checklist", () => {
  it("offers Disconnect when the Toolbox set any one value", async () => {
    const app = testApp();
    const before = await buildToolboxOverview(app, TOOLBOX_ORIGIN);
    expect(before.sentry.hasToolboxOverrides).toBe(false);
    expect(before.github.hasToolboxOverrides).toBe(false);

    // Only the webhook secret and the installation, not the main tokens.
    await setPluginEnvOverrides(app, {
      SENTRY_WEBHOOK_SECRET: "hook",
      GITHUB_INSTALLATION_ID: "777",
    });
    const after = await buildToolboxOverview(app, TOOLBOX_ORIGIN);
    expect(after.sentry).toMatchObject({
      source: "none",
      hasToolboxOverrides: true,
    });
    expect(after.github).toMatchObject({
      source: "none",
      hasToolboxOverrides: true,
    });
  });

  it("marks Sentry telemetry done only with the DSN and org slug", async () => {
    const app = testApp();
    const step = async () => {
      const overview = await buildToolboxOverview(app, TOOLBOX_ORIGIN);
      return {
        missing: overview.sentry.telemetry.missing,
        done: overview.onboardingSteps.find(
          (entry) => entry.key === "sentry_telemetry",
        )?.done,
      };
    };
    // The plugin's read token does not send telemetry.
    await setPluginEnvOverrides(app, { SENTRY_READ_TOKEN: "token" });
    expect(await step()).toEqual({
      missing: ["SENTRY_DSN", "SENTRY_ORG_SLUG"],
      done: false,
    });

    vi.stubEnv("SENTRY_DSN", "https://key@o1.ingest.us.sentry.io/42");
    vi.stubEnv("SENTRY_ORG_SLUG", "acme");
    expect(await step()).toEqual({ missing: [], done: true });
  });

  it("counts a saved OAuth server as a team tool only once connected", async () => {
    const app = testApp();
    const server = {
      title: "People",
      url: "https://1.1.1.1/mcp",
      enabled: true,
      connectedAtMs: 1,
      connectedBy: TOOLBOX_ADMIN.email,
    };
    await saveToolboxMcpConnection(app, {
      ...server,
      id: "people",
      authMode: "oauth",
    });
    const tools = async () =>
      (await buildToolboxOverview(app, TOOLBOX_ORIGIN)).onboardingSteps.find(
        (step) => step.key === "tools",
      )?.done;
    expect(await tools()).toBe(false);

    // Once an Admin connects it, it counts.
    await putMcpServiceAccountCredentials(app, "toolbox-people", {
      clientInformation: { client_id: "client" },
      connectedAtMs: 1,
      redirectUrl: `${TOOLBOX_ORIGIN}/_junior/toolbox/mcp/oauth/callback`,
      tokens: { access_token: "access", token_type: "Bearer" },
    });
    expect(await tools()).toBe(true);
    await deleteMcpServiceAccountCredentials(app, "toolbox-people");

    await saveToolboxMcpConnection(app, {
      ...server,
      id: "open",
      authMode: "none",
    });
    expect(await tools()).toBe(true);
  });
});

describe("Toolbox API", () => {
  it("serves the overview", async () => {
    const request = createToolboxApi(testApp());
    const response = await request("/api/toolbox");
    expect(response.status).toBe(200);
    const overview = toolboxOverviewSchema.parse(await response.json());
    expect(
      overview.plugins.find((plugin) => plugin.name === "vercel-like"),
    ).toMatchObject({
      enabled: false,
      status: "disabled",
      totalEnvCount: 3,
    });
    expect(
      overview.plugins.find((plugin) => plugin.name === "mcp-like"),
    ).toMatchObject({
      enabled: false,
      status: "disabled",
      totalEnvCount: 0,
      requiredEnvVars: [],
    });
    // Dedicated Toolbox cards (GitHub, Sentry) stay out of the generic list.
    expect(
      overview.plugins.find((plugin) => plugin.name === "github"),
    ).toBeUndefined();
  });

  it("enables and disables a zero-env-var MCP plugin and updates onboarding", async () => {
    const app = testApp();
    const request = createToolboxApi(app);

    const enabled = await request("/api/toolbox/plugins/mcp-like/enabled", {
      method: "PUT",
      body: JSON.stringify({ enabled: true }),
    });
    expect(enabled.status).toBe(200);
    const afterEnable = toolboxOverviewSchema.parse(await enabled.json());
    expect(
      afterEnable.plugins.find((plugin) => plugin.name === "mcp-like"),
    ).toMatchObject({ enabled: true, status: "enabled" });
    expect(
      afterEnable.onboardingSteps.find((step) => step.key === "tools")?.done,
    ).toBe(true);

    const disabled = await request("/api/toolbox/plugins/mcp-like/enabled", {
      method: "PUT",
      body: JSON.stringify({ enabled: false }),
    });
    expect(disabled.status).toBe(200);
    const afterDisable = toolboxOverviewSchema.parse(await disabled.json());
    expect(
      afterDisable.plugins.find((plugin) => plugin.name === "mcp-like"),
    ).toMatchObject({ enabled: false, status: "disabled" });
    expect(
      afterDisable.onboardingSteps.find((step) => step.key === "tools")?.done,
    ).toBe(false);

    const missing = await request("/api/toolbox/plugins/nonexistent/enabled", {
      method: "PUT",
      body: JSON.stringify({ enabled: true }),
    });
    expect(missing.status).toBe(404);
  });

  it("saves Slack credentials and reports the workspace", async () => {
    const app = testApp();
    const request = createToolboxApi(app);
    mswServer.use(
      http.post("https://slack.com/api/auth.test", () =>
        HttpResponse.json({
          ok: true,
          team: "Acme",
          team_id: "T1",
          user: "junior",
          user_id: "U1",
          bot_id: "B1",
        }),
      ),
      http.post("https://slack.com/api/bots.info", () =>
        HttpResponse.json({ ok: true, bot: { app_id: "A1" } }),
      ),
    );
    const before = toolboxOverviewSchema.parse(
      await (await request("/api/toolbox")).json(),
    );
    expect(before.slack).toMatchObject({
      status: "not_configured",
      source: "none",
      webhookUrl: `${TOOLBOX_ORIGIN}/api/webhooks/slack`,
      baseUrlReady: true,
    });
    expect(before.slack.createAppUrl).toMatch(
      /^https:\/\/api\.slack\.com\/apps\?new_app=1&manifest_json=/,
    );

    const response = await request("/api/toolbox/slack", {
      method: "PUT",
      body: JSON.stringify({
        signingSecret: "slack-signing-secret",
        botToken: "xoxb-slack-bot-token",
      }),
    });
    expect(response.status).toBe(200);
    const overview = toolboxOverviewSchema.parse(await response.json());
    expect(overview.slack).toMatchObject({
      status: "connected",
      source: "toolbox",
      hasToolboxOverrides: true,
      teamName: "Acme",
      botName: "junior",
      appSettingsUrl: "https://api.slack.com/apps/A1/general",
    });
    expect(
      overview.onboardingSteps.find((step) => step.key === "slack")?.done,
    ).toBe(true);
    const json = JSON.stringify(overview);
    expect(json).not.toContain("slack-signing-secret");
    expect(json).not.toContain("xoxb-slack-bot-token");

    const verify = await request("/api/toolbox/slack/verify", {
      method: "POST",
      body: "{}",
    });
    expect(await verify.json()).toMatchObject({ ok: true, teamName: "Acme" });
  });

  it("sets plugin env vars that the plugin declares under core prefixes", async () => {
    const app = testApp();
    const request = createToolboxApi(app);
    const response = await request("/api/toolbox/plugins/vercel-like/env", {
      method: "PUT",
      body: JSON.stringify({
        values: {
          JUNIOR_VERCEL_TOKEN: "vercel-token",
          VERCEL_WEBHOOK_SECRET: "hook-secret",
        },
      }),
    });
    expect(response.status).toBe(200);
    const overview = toolboxOverviewSchema.parse(await response.json());
    expect(
      overview.plugins.find((plugin) => plugin.name === "vercel-like"),
    ).toMatchObject({ enabled: true, status: "partial", configuredCount: 2 });
    expect(JSON.stringify(overview)).not.toContain("vercel-token");
    expect(app.config.pluginEnv["JUNIOR_VERCEL_TOKEN"]).toBe("vercel-token");

    // Disabling keeps saved env vars intact.
    const disabled = await request("/api/toolbox/plugins/vercel-like/enabled", {
      method: "PUT",
      body: JSON.stringify({ enabled: false }),
    });
    expect(disabled.status).toBe(200);
    const afterDisable = toolboxOverviewSchema.parse(await disabled.json());
    expect(
      afterDisable.plugins.find((plugin) => plugin.name === "vercel-like"),
    ).toMatchObject({ enabled: false, status: "disabled", configuredCount: 2 });
    expect(app.config.pluginEnv["JUNIOR_VERCEL_TOKEN"]).toBe("vercel-token");
  });

  it("adds and updates a Remote MCP server", async () => {
    const app = testApp();
    const request = createToolboxApi(app);
    const put = (body: Record<string, unknown>) =>
      request("/api/toolbox/mcp", {
        method: "PUT",
        body: JSON.stringify(body),
      });

    const created = await put({
      presetKey: "firecrawl",
      title: "Firecrawl",
      url: "https://1.1.1.1/mcp",
      authMode: "bearer",
      bearerToken: "fc-secret",
    });
    expect(created.status).toBe(200);
    const overview = toolboxOverviewSchema.parse(await created.json());
    expect(overview.mcpConnections).toEqual([
      expect.objectContaining({
        id: "firecrawl",
        authMode: "bearer",
        enabled: true,
        hasBearerToken: true,
        oauthConnected: false,
        connectedBy: TOOLBOX_ADMIN.email,
      }),
    ]);
    expect(JSON.stringify(overview)).not.toContain("fc-secret");
    expect(
      toolboxMcpProviders(app).map((plugin) => plugin.manifest.mcp?.headers),
    ).toEqual([{ Authorization: "Bearer fc-secret" }]);

    // An update without a token keeps the stored one.
    const updated = await put({
      id: "firecrawl",
      title: "Firecrawl docs",
      url: "https://1.1.1.1/mcp",
      authMode: "bearer",
      enabled: false,
    });
    expect(updated.status).toBe(200);
    expect(await listToolboxMcpConnections(app)).toEqual([
      expect.objectContaining({ title: "Firecrawl docs", enabled: false }),
    ]);
    expect(await readToolboxMcpBearerToken(app, "firecrawl")).toBe("fc-secret");
    expect(toolboxMcpProviders(app)).toEqual([]);
  });
});
