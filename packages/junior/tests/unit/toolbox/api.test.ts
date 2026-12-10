// Toolbox API paths that reach no database. The ones that read Workspaces,
// such as the overview, are tested in tests/component/toolbox.
import { describe, expect, it } from "vitest";
import {
  startGitHubManifestResponseSchema,
  verifySlackResponseSchema,
} from "@/api/schema";
import { saveToolboxMcpConnection } from "@/toolbox/records";
import { readPluginEnvOverrides, setPluginEnvOverrides } from "@/toolbox/store";
import { useAppContext } from "../../fixtures/app-context";
import {
  createToolboxApi,
  restoreEnvAfterEach,
  TOOLBOX_MEMBER,
  TOOLBOX_ORIGIN,
  toolboxAppInput,
} from "../../fixtures/toolbox-api";

const testApp = useAppContext(() => {
  const input = toolboxAppInput();
  // Slack credentials come from the Toolbox in these tests, not .env files.
  const noSlack = {
    SLACK_BOT_TOKEN: undefined,
    SLACK_BOT_USER_TOKEN: undefined,
    SLACK_SIGNING_SECRET: undefined,
  };
  return { ...input, env: { ...input.env, ...noSlack } };
});
restoreEnvAfterEach(["GITHUB_APP_ID", "SENTRY_READ_TOKEN"]);

describe("Toolbox API without a database", () => {
  it("lets only Admins in", async () => {
    const member = createToolboxApi(testApp(), TOOLBOX_MEMBER);
    const mcp = { title: "Docs", url: "https://1.1.1.1/mcp", authMode: "none" };
    for (const [method, path, body] of [
      ["GET", "/api/toolbox", undefined],
      ["POST", "/api/toolbox/github/manifest/start", {}],
      ["POST", "/api/toolbox/github/install-link", {}],
      ["GET", "/api/toolbox/github/repositories", undefined],
      [
        "POST",
        "/api/toolbox/github/workspaces",
        { repos: [{ fullName: "a/b" }] },
      ],
      ["DELETE", "/api/toolbox/github", undefined],
      ["PUT", "/api/toolbox/slack", {}],
      ["POST", "/api/toolbox/slack/verify", {}],
      ["DELETE", "/api/toolbox/slack", undefined],
      ["PUT", "/api/toolbox/sentry", {}],
      ["DELETE", "/api/toolbox/sentry", undefined],
      ["PUT", "/api/toolbox/plugins/vercel-like/env", { values: { A: "1" } }],
      ["PUT", "/api/toolbox/mcp", mcp],
      ["DELETE", "/api/toolbox/mcp/docs", undefined],
      ["POST", "/api/toolbox/mcp/docs/oauth/start", {}],
      ["POST", "/api/toolbox/mcp/docs/oauth/disconnect", {}],
      ["POST", "/api/toolbox/sentry/mcp/start", {}],
      ["GET", "/api/toolbox/vercel", undefined],
      ["PUT", "/api/toolbox/vercel", { token: "t" }],
      ["DELETE", "/api/toolbox/vercel", undefined],
    ] as const) {
      const response = await member(path, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      expect({ path, status: response.status }).toEqual({ path, status: 403 });
    }
    const anonymous = createToolboxApi(testApp(), null);
    expect((await anonymous("/api/toolbox")).status).toBe(401);
  });

  it("starts the GitHub App manifest on the deployment origin", async () => {
    const request = createToolboxApi(testApp());
    const response = await request("/api/toolbox/github/manifest/start", {
      method: "POST",
      body: JSON.stringify({ org: "acme", origin: "https://evil.example" }),
    });
    expect(response.status).toBe(200);
    const body = startGitHubManifestResponseSchema.parse(await response.json());
    expect(body.actionUrl).toMatch(
      /^https:\/\/github\.com\/organizations\/acme\/settings\/apps\/new\?state=/,
    );
    expect(JSON.parse(body.manifestJson)).toMatchObject({
      redirect_url: `${TOOLBOX_ORIGIN}/_junior/toolbox/github/manifest/callback`,
      setup_url: `${TOOLBOX_ORIGIN}/_junior/toolbox/github/install/callback`,
    });
  });

  it("reports a missing GitHub App as a setup error", async () => {
    const request = createToolboxApi(testApp());
    const response = await request("/api/toolbox/github/repositories");
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "Create the GitHub App first.",
    });
  });

  it("rejects plugin env vars that the plugin does not own", async () => {
    const app = testApp();
    const request = createToolboxApi(app);
    const put = (plugin: string, values: Record<string, string | null>) =>
      request(`/api/toolbox/plugins/${plugin}/env`, {
        method: "PUT",
        body: JSON.stringify({ values }),
      });

    // A core secret stays blocked even when the plugin declares it.
    expect((await put("vercel-like", { VERCEL_OIDC_TOKEN: "x" })).status).toBe(
      400,
    );
    expect((await put("vercel-like", { GITHUB_APP_ID: "1" })).status).toBe(400);
    expect((await put("missing", { A_VAR: "1" })).status).toBe(404);
    expect(await readPluginEnvOverrides(app)).toEqual({});
  });

  it("disconnects GitHub and Sentry by clearing only Toolbox values", async () => {
    const app = testApp();
    const request = createToolboxApi(app);
    await setPluginEnvOverrides(app, {
      GITHUB_APP_ID: "1234",
      SENTRY_READ_TOKEN: "token",
    });
    for (const path of ["/api/toolbox/github", "/api/toolbox/sentry"]) {
      const response = await request(path, { method: "DELETE" });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ disconnected: true });
    }
    expect(await readPluginEnvOverrides(app)).toEqual({});
  });

  it("checks Slack credentials before it saves them", async () => {
    const app = testApp();
    const request = createToolboxApi(app);
    const save = (body: Record<string, string>) =>
      request("/api/toolbox/slack", {
        method: "PUT",
        body: JSON.stringify(body),
      });
    const userToken = await save({ signingSecret: "s", botToken: "xoxp-1" });
    expect(userToken.status).toBe(400);
    expect(await userToken.json()).toEqual({
      error:
        "The bot token must start with xoxb-. Copy the Bot User OAuth Token from OAuth & Permissions.",
    });
    expect((await save({})).status).toBe(400);

    const verify = await request("/api/toolbox/slack/verify", {
      method: "POST",
      body: "{}",
    });
    expect(verify.status).toBe(200);
    expect(verifySlackResponseSchema.parse(await verify.json())).toEqual({
      ok: false,
      error: "No Slack bot token is set.",
    });

    const removed = await request("/api/toolbox/slack", { method: "DELETE" });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ disconnected: true });
  });

  it("rejects unsafe Remote MCP servers and removes saved ones", async () => {
    const app = testApp();
    const request = createToolboxApi(app);
    const put = (body: Record<string, unknown>) =>
      request("/api/toolbox/mcp", {
        method: "PUT",
        body: JSON.stringify(body),
      });
    for (const body of [
      { title: "Local", url: "https://127.0.0.1/mcp", authMode: "none" },
      { title: "Plain", url: "http://1.1.1.1/mcp", authMode: "none" },
      { title: "No token", url: "https://1.1.1.1/mcp", authMode: "bearer" },
      {
        title: "Template",
        url: "https://1.1.1.1/mcp",
        authMode: "bearer",
        bearerToken: "${SENTRY_AUTH_TOKEN}",
      },
      {
        presetKey: "nope",
        title: "Preset",
        url: "https://1.1.1.1/mcp",
        authMode: "none",
      },
    ]) {
      expect((await put(body)).status).toBe(400);
    }

    await saveToolboxMcpConnection(app, {
      id: "docs",
      title: "Docs",
      url: "https://1.1.1.1/mcp",
      authMode: "none",
      enabled: true,
      connectedAtMs: 1,
      connectedBy: "admin@example.com",
    });
    const removed = await request("/api/toolbox/mcp/docs", {
      method: "DELETE",
    });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ disconnected: true });
  });
});
