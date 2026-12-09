// One-click OAuth for Toolbox Remote MCP servers: the Admin sign-in, the
// shared grant that the agent then uses, and what revokes that grant.
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import type { User } from "@sentry/junior-plugin-api";
import {
  startToolboxMcpOAuthResponseSchema,
  toolboxOverviewSchema,
} from "@/api/schema";
import { createToolboxCallbackRoutes } from "@/api/toolbox/callbacks";
import {
  getMcpServiceAccountCredentials,
  putMcpServiceAccountCredentials,
  type McpServiceAccountCredentials,
} from "@/chat/mcp/service-account";
import { McpToolError } from "@/chat/mcp/errors";
import { McpToolManager } from "@/chat/mcp/tool-manager";
import {
  completeToolboxMcpOAuth,
  disconnectToolboxMcpOAuth,
  mcpOAuthGrantMoves,
  SENTRY_MCP_PRESET_KEY,
  SENTRY_MCP_URL,
  startSentryMcpOAuth,
  startToolboxMcpOAuth,
  TOOLBOX_MCP_OAUTH_CALLBACK_PATH,
} from "@/toolbox/mcp-oauth";
import {
  hydrateToolboxMcpProviders,
  toolboxMcpClientOptions,
  toolboxMcpProviders,
} from "@/toolbox/mcp-runtime";
import {
  listToolboxMcpConnections,
  readToolboxMcpBearerToken,
  saveToolboxMcpConnection,
  type ToolboxMcpConnection,
} from "@/toolbox/records";
import { ToolboxSetupError } from "@/toolbox/store";
import { useAppContext } from "../../fixtures/app-context";
import {
  SERVICE_ACCOUNT_MCP_CODE,
  SERVICE_ACCOUNT_MCP_URL,
  useServiceAccountMcpServer,
} from "../../fixtures/service-account-mcp";
import {
  createToolboxApi,
  TOOLBOX_ADMIN,
  TOOLBOX_MEMBER,
  TOOLBOX_ORIGIN,
  toolboxAppInput,
} from "../../fixtures/toolbox-api";
import { mswServer } from "../../msw/server";

// Test hosts resolve to a public address, so the URL checks pass offline.
vi.mock("@/chat/tool-support/web/network", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/chat/tool-support/web/network")>()),
  systemHostnameLookup: async () => [{ address: "93.184.216.34", family: 4 }],
}));
// The overview counts Workspaces in SQL. These tests open no database.
vi.mock("@/workspaces/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/workspaces/store")>()),
  listWorkspaces: async () => [],
}));

const testApp = useAppContext(toolboxAppInput);
const OTHER_ADMIN: User = {
  ...TOOLBOX_ADMIN,
  email: "other-admin@example.com",
  id: "other-admin",
};

const DOCS: ToolboxMcpConnection = {
  id: "docs",
  title: "Docs",
  url: SERVICE_ACCOUNT_MCP_URL,
  authMode: "oauth",
  enabled: true,
  connectedAtMs: 1,
  connectedBy: TOOLBOX_ADMIN.email,
};

const GRANT: McpServiceAccountCredentials = {
  clientInformation: { client_id: "client" },
  connectedAtMs: 1,
  connectedBy: TOOLBOX_ADMIN.email,
  redirectUrl: `${TOOLBOX_ORIGIN}${TOOLBOX_MCP_OAUTH_CALLBACK_PATH}`,
  tokens: { access_token: "access", token_type: "Bearer" },
};

/** Serve OAuth discovery and dynamic client registration at `origin`. */
function serveOAuthDiscovery(
  origin: string,
  authorizationEndpoint = `${origin}/authorize`,
) {
  mswServer.use(
    http.get(`${origin}/.well-known/oauth-protected-resource/mcp`, () =>
      HttpResponse.json({
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
      }),
    ),
    http.get(`${origin}/.well-known/oauth-authorization-server`, () =>
      HttpResponse.json({
        issuer: origin,
        authorization_endpoint: authorizationEndpoint,
        token_endpoint: `${origin}/token`,
        registration_endpoint: `${origin}/register`,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
      }),
    ),
    http.post(`${origin}/register`, async ({ request }) =>
      HttpResponse.json({
        ...((await request.json()) as Record<string, unknown>),
        client_id: "registered-client",
      }),
    ),
  );
}

function callback(state: string, code = SERVICE_ACCOUNT_MCP_CODE) {
  return new URLSearchParams({ code, state });
}

function stateOf(authorizationUrl: string): string {
  return new URL(authorizationUrl).searchParams.get("state") ?? "";
}

async function startDocs(startedBy = TOOLBOX_ADMIN.email) {
  const app = testApp();
  await saveToolboxMcpConnection(app, DOCS);
  const { authorizationUrl } = await startToolboxMcpOAuth(app, {
    id: DOCS.id,
    origin: TOOLBOX_ORIGIN,
    startedBy,
  });
  return { app, state: stateOf(authorizationUrl), authorizationUrl };
}

describe("startToolboxMcpOAuth", () => {
  it("registers a client and returns the provider sign-in URL", async () => {
    useServiceAccountMcpServer();
    const { authorizationUrl, state } = await startDocs();
    const url = new URL(authorizationUrl);
    expect(url.origin).toBe(new URL(SERVICE_ACCOUNT_MCP_URL).origin);
    expect(url.pathname).toBe("/authorize");
    expect(url.searchParams.get("redirect_uri")).toBe(
      `${TOOLBOX_ORIGIN}${TOOLBOX_MCP_OAUTH_CALLBACK_PATH}`,
    );
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(state).not.toBe("");
  });

  it("rejects a missing server and a server that does not use OAuth", async () => {
    const app = testApp();
    await saveToolboxMcpConnection(app, {
      ...DOCS,
      id: "open",
      authMode: "none",
    });
    const start = (id: string) =>
      startToolboxMcpOAuth(app, {
        id,
        origin: TOOLBOX_ORIGIN,
        startedBy: TOOLBOX_ADMIN.email,
      });
    await expect(start("missing")).rejects.toMatchObject({ status: 404 });
    await expect(start("open")).rejects.toThrow("does not use OAuth");
  });

  it("refuses a sign-in URL that is not HTTPS", async () => {
    const origin = "https://plain-authorize.example.test";
    serveOAuthDiscovery(
      origin,
      "http://plain-authorize.example.test/authorize",
    );
    const app = testApp();
    await saveToolboxMcpConnection(app, {
      ...DOCS,
      id: "plain",
      url: `${origin}/mcp`,
    });
    await expect(
      startToolboxMcpOAuth(app, {
        id: "plain",
        origin: TOOLBOX_ORIGIN,
        startedBy: TOOLBOX_ADMIN.email,
      }),
    ).rejects.toThrow("does not use HTTPS");
  });
});

describe("startSentryMcpOAuth", () => {
  it("adds and enables the Sentry MCP server, then starts its sign-in", async () => {
    serveOAuthDiscovery(new URL(SENTRY_MCP_URL).origin);
    const app = testApp();
    await saveToolboxMcpConnection(app, {
      ...DOCS,
      id: SENTRY_MCP_PRESET_KEY,
      presetKey: SENTRY_MCP_PRESET_KEY,
      title: "Sentry MCP",
      url: "https://old-sentry.example.test/mcp",
      enabled: false,
    });
    // A grant for the old host must not reach Sentry's server.
    await putMcpServiceAccountCredentials(app, "toolbox-sentry-mcp", GRANT);

    const started = await startSentryMcpOAuth(app, {
      origin: TOOLBOX_ORIGIN,
      startedBy: TOOLBOX_ADMIN.email,
    });
    expect(started.connectionId).toBe(SENTRY_MCP_PRESET_KEY);
    expect(new URL(started.authorizationUrl).origin).toBe(
      "https://mcp.sentry.dev",
    );
    expect(await listToolboxMcpConnections(app)).toEqual([
      expect.objectContaining({
        id: SENTRY_MCP_PRESET_KEY,
        presetKey: SENTRY_MCP_PRESET_KEY,
        url: SENTRY_MCP_URL,
        authMode: "oauth",
        enabled: true,
      }),
    ]);
    expect(
      await getMcpServiceAccountCredentials(app, "toolbox-sentry-mcp"),
    ).toBeUndefined();
  });

  it("creates the Sentry MCP server when it is missing", async () => {
    serveOAuthDiscovery(new URL(SENTRY_MCP_URL).origin);
    const app = testApp();
    await startSentryMcpOAuth(app, {
      origin: TOOLBOX_ORIGIN,
      startedBy: TOOLBOX_ADMIN.email,
    });
    expect(await listToolboxMcpConnections(app)).toEqual([
      expect.objectContaining({
        id: SENTRY_MCP_PRESET_KEY,
        title: "Sentry MCP",
        connectedBy: TOOLBOX_ADMIN.email,
      }),
    ]);
  });

  it("never takes over a custom server with the id sentry-mcp", async () => {
    serveOAuthDiscovery(new URL(SENTRY_MCP_URL).origin);
    const app = testApp();
    // A custom server from before the id was reserved.
    const custom: ToolboxMcpConnection = {
      ...DOCS,
      id: SENTRY_MCP_PRESET_KEY,
      title: "Sentry MCP",
      url: "https://self-hosted-sentry.example.test/mcp",
      authMode: "bearer",
    };
    await saveToolboxMcpConnection(app, custom, "custom-token");
    // An orphan grant under the id the hosted server gets must not carry over.
    await putMcpServiceAccountCredentials(app, "toolbox-sentry-mcp-2", GRANT);

    const started = await startSentryMcpOAuth(app, {
      origin: TOOLBOX_ORIGIN,
      startedBy: TOOLBOX_ADMIN.email,
    });
    expect(started.connectionId).toBe("sentry-mcp-2");
    const connections = await listToolboxMcpConnections(app);
    expect(connections.find((c) => c.id === SENTRY_MCP_PRESET_KEY)).toEqual(
      custom,
    );
    expect(connections.find((c) => c.id === "sentry-mcp-2")).toMatchObject({
      presetKey: SENTRY_MCP_PRESET_KEY,
      url: SENTRY_MCP_URL,
      authMode: "oauth",
    });
    expect(await readToolboxMcpBearerToken(app, SENTRY_MCP_PRESET_KEY)).toBe(
      "custom-token",
    );
    expect(
      await getMcpServiceAccountCredentials(app, "toolbox-sentry-mcp-2"),
    ).toBeUndefined();

    // Starting again reuses the hosted server.
    const again = await startSentryMcpOAuth(app, {
      origin: TOOLBOX_ORIGIN,
      startedBy: TOOLBOX_ADMIN.email,
    });
    expect(again.connectionId).toBe("sentry-mcp-2");
    expect(await listToolboxMcpConnections(app)).toHaveLength(2);
  });

  it("gives a custom server titled Sentry MCP another id", async () => {
    const app = testApp();
    const response = await createToolboxApi(app)("/api/toolbox/mcp", {
      method: "PUT",
      body: JSON.stringify({
        title: "Sentry MCP",
        url: "https://self-hosted-sentry.example.test/mcp",
        authMode: "oauth",
      }),
    });
    expect(response.status).toBe(200);
    const overview = toolboxOverviewSchema.parse(await response.json());
    expect(overview.savedConnectionId).toBe("sentry-mcp-2");
    expect(overview.mcpConnections.map((c) => c.id)).toEqual(["sentry-mcp-2"]);
  });

  it("does not count a custom server with the id sentry-mcp as Sentry", async () => {
    const app = testApp();
    await saveToolboxMcpConnection(app, { ...DOCS, id: SENTRY_MCP_PRESET_KEY });
    await putMcpServiceAccountCredentials(app, "toolbox-sentry-mcp", GRANT);
    const overview = toolboxOverviewSchema.parse(
      await (await createToolboxApi(app)("/api/toolbox")).json(),
    );
    expect(overview.sentry.mcpOAuth).toEqual({ connected: false });
    expect(overview.sentry.status).toBe("not_configured");
    // It still counts as a connected tool server.
    expect(
      overview.onboardingSteps.find((step) => step.key === "tools")?.done,
    ).toBe(true);
  });
});

describe("completeToolboxMcpOAuth", () => {
  it("stores the grant once and activates the provider for the agent", async () => {
    useServiceAccountMcpServer();
    const { app, state } = await startDocs();
    await expect(
      completeToolboxMcpOAuth(app, {
        callback: callback(state),
        viewerEmail: " ADMIN@example.com ",
      }),
    ).resolves.toEqual({ connectionId: "docs", title: "Docs" });
    expect(
      await getMcpServiceAccountCredentials(app, "toolbox-docs"),
    ).toMatchObject({
      connectedBy: TOOLBOX_ADMIN.email,
      tokens: { access_token: "access-1" },
    });
    expect(toolboxMcpProviders(app).map((p) => p.manifest.name)).toEqual([
      "toolbox-docs",
    ]);

    // The state is single use.
    await expect(
      completeToolboxMcpOAuth(app, {
        callback: callback(state),
        viewerEmail: TOOLBOX_ADMIN.email,
      }),
    ).rejects.toThrow("expired or did not start here");
  });

  it("lets only the Admin who started it finish it", async () => {
    useServiceAccountMcpServer();
    const { app, state } = await startDocs();
    await expect(
      completeToolboxMcpOAuth(app, {
        callback: callback(state),
        viewerEmail: OTHER_ADMIN.email,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(
      await getMcpServiceAccountCredentials(app, "toolbox-docs"),
    ).toBeUndefined();
  });

  it("refuses a server whose URL changed during the sign-in", async () => {
    useServiceAccountMcpServer();
    const { app, state } = await startDocs();
    await saveToolboxMcpConnection(app, {
      ...DOCS,
      url: `${SERVICE_ACCOUNT_MCP_URL}/v2`,
    });
    await expect(
      completeToolboxMcpOAuth(app, {
        callback: callback(state),
        viewerEmail: TOOLBOX_ADMIN.email,
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("never stores the grant for a server that moved during the token exchange", async () => {
    useServiceAccountMcpServer();
    const { app, state } = await startDocs();
    // An Admin edits the URL while the provider issues the tokens, and a
    // newer grant for the new URL is already stored.
    const newer = { ...GRANT, connectedAtMs: 2 };
    mswServer.use(
      http.post(new URL("/token", SERVICE_ACCOUNT_MCP_URL).href, async () => {
        await saveToolboxMcpConnection(app, {
          ...DOCS,
          url: `${SERVICE_ACCOUNT_MCP_URL}/v2`,
        });
        await putMcpServiceAccountCredentials(app, "toolbox-docs", newer);
        return HttpResponse.json({
          access_token: "old-url-access",
          token_type: "Bearer",
        });
      }),
    );
    await expect(
      completeToolboxMcpOAuth(app, {
        callback: callback(state),
        viewerEmail: TOOLBOX_ADMIN.email,
      }),
    ).rejects.toMatchObject({ status: 409 });
    // The newer grant stays, and the sign-in leaves nothing behind.
    expect(await getMcpServiceAccountCredentials(app, "toolbox-docs")).toEqual(
      newer,
    );
    expect(
      await getMcpServiceAccountCredentials(app, "toolbox-docs:sign-in"),
    ).toBeUndefined();
  });

  it("reports a provider error as a setup error", async () => {
    useServiceAccountMcpServer();
    const { app, state } = await startDocs();
    const failed = completeToolboxMcpOAuth(app, {
      callback: new URLSearchParams({ error: "access_denied", state }),
      viewerEmail: TOOLBOX_ADMIN.email,
    });
    await expect(failed).rejects.toBeInstanceOf(ToolboxSetupError);
    await expect(failed).rejects.toThrow(
      "Docs did not finish the sign-in (access_denied).",
    );
  });
});

describe("Toolbox OAuth providers at runtime", () => {
  it("activates only authorized OAuth servers, with the shared grant", async () => {
    const app = testApp();
    await saveToolboxMcpConnection(app, DOCS);
    await saveToolboxMcpConnection(app, { ...DOCS, id: "people" });
    await saveToolboxMcpConnection(app, {
      ...DOCS,
      id: "open",
      authMode: "none",
    });
    await putMcpServiceAccountCredentials(app, "toolbox-docs", GRANT);
    await hydrateToolboxMcpProviders(app, { force: true });

    const providers = toolboxMcpProviders(app);
    expect(providers.map((p) => p.manifest.name).sort()).toEqual([
      "toolbox-docs",
      "toolbox-open",
    ]);
    const personAuth = vi.fn(() => undefined);
    const options = toolboxMcpClientOptions(app, personAuth);
    const docs = providers.find((p) => p.manifest.name === "toolbox-docs")!;
    const open = providers.find((p) => p.manifest.name === "toolbox-open")!;
    const auth = await options.authProviderFactory?.(docs);
    expect(await auth?.tokens()).toEqual(GRANT.tokens);
    expect(auth?.redirectUrl).toBe(GRANT.redirectUrl);
    expect(await options.authProviderFactory?.(open)).toBeUndefined();
    expect(personAuth).not.toHaveBeenCalled();
    expect(docs.manifest.accounts).toBeUndefined();
    expect(docs.manifest.mcp?.headers).toBeUndefined();
  });

  it("calls the server with the Admin's grant through the checked fetch", async () => {
    useServiceAccountMcpServer();
    const { app, state } = await startDocs();
    await completeToolboxMcpOAuth(app, {
      callback: callback(state),
      viewerEmail: TOOLBOX_ADMIN.email,
    });
    const manager = new McpToolManager(app, toolboxMcpProviders(app), {
      ...toolboxMcpClientOptions(app, () => undefined),
    });
    try {
      await manager.activateProvider("toolbox-docs");
      const search = manager
        .getResolvedActiveTools({ provider: "toolbox-docs" })
        .find((tool) => tool.rawName === "search");
      await expect(search?.execute({})).resolves.toMatchObject({
        content: [{ type: "text", text: "access-1" }],
      });
    } finally {
      await manager.close();
    }
  });

  it("drops the provider when an Admin disconnects it", async () => {
    const app = testApp();
    await saveToolboxMcpConnection(app, DOCS);
    await putMcpServiceAccountCredentials(app, "toolbox-docs", GRANT);
    await hydrateToolboxMcpProviders(app, { force: true });
    expect(toolboxMcpProviders(app)).toHaveLength(1);

    await disconnectToolboxMcpOAuth(app, "docs");
    expect(
      await getMcpServiceAccountCredentials(app, "toolbox-docs"),
    ).toBeUndefined();
    expect(toolboxMcpProviders(app)).toEqual([]);
    expect(await listToolboxMcpConnections(app)).toHaveLength(1);
  });

  it("keeps an in-flight turn off a grant that replaced its own", async () => {
    const app = testApp();
    await saveToolboxMcpConnection(app, DOCS);
    await putMcpServiceAccountCredentials(app, "toolbox-docs", {
      ...GRANT,
      discoveryState: { authorizationServerUrl: "https://old.example.test" },
    });
    await hydrateToolboxMcpProviders(app, { force: true });
    const [docs] = toolboxMcpProviders(app);
    const auth = await toolboxMcpClientOptions(
      app,
      () => undefined,
    ).authProviderFactory?.(docs!);
    expect(await auth?.tokens()).toEqual(GRANT.tokens);

    // An Admin moves the server and reconnects while this turn runs. The
    // turn still holds the old URL, so it must not get the new tokens.
    const replacement: McpServiceAccountCredentials = {
      ...GRANT,
      connectedAtMs: 2,
      tokens: { access_token: "new-url-access", token_type: "Bearer" },
    };
    await putMcpServiceAccountCredentials(app, "toolbox-docs", replacement);
    for (const read of [
      () => auth?.tokens(),
      () => auth?.clientInformation(),
      () => auth?.discoveryState?.(),
    ]) {
      await expect(read()).rejects.toBeInstanceOf(McpToolError);
    }
    await expect(
      auth?.saveTokens({ access_token: "refreshed", token_type: "Bearer" }),
    ).rejects.toThrow("Docs is not connected anymore");
    await expect(
      auth?.redirectToAuthorization(new URL("https://example.test")),
    ).rejects.toThrow("Docs is not connected anymore");
    // The new grant stays as the Admin saved it.
    expect(await getMcpServiceAccountCredentials(app, "toolbox-docs")).toEqual(
      replacement,
    );
  });

  it("fails cleanly once the grant is revoked", async () => {
    const app = testApp();
    await saveToolboxMcpConnection(app, DOCS);
    await putMcpServiceAccountCredentials(app, "toolbox-docs", GRANT);
    await hydrateToolboxMcpProviders(app, { force: true });
    const [docs] = toolboxMcpProviders(app);
    const auth = await toolboxMcpClientOptions(
      app,
      () => undefined,
    ).authProviderFactory?.(docs!);

    await disconnectToolboxMcpOAuth(app, "docs");
    await expect(auth?.tokens()).rejects.toThrow(
      "Docs is not connected anymore. An admin must reconnect it in Admin.",
    );
    await expect(
      auth?.saveTokens({ access_token: "refreshed", token_type: "Bearer" }),
    ).rejects.toBeInstanceOf(McpToolError);
    expect(
      await getMcpServiceAccountCredentials(app, "toolbox-docs"),
    ).toBeUndefined();
  });
});

describe("Toolbox OAuth grant revocation", () => {
  it("moves with any URL change and the auth mode", () => {
    const existing = { url: "https://a.example.com/mcp" };
    expect(
      mcpOAuthGrantMoves(existing, {
        authMode: "oauth",
        url: "https://a.example.com/mcp",
      }),
    ).toBe(false);
    // MCP OAuth binds the exact resource URL, so a new path moves it too.
    expect(
      mcpOAuthGrantMoves(existing, {
        authMode: "oauth",
        url: "https://a.example.com/v2/mcp",
      }),
    ).toBe(true);
    expect(
      mcpOAuthGrantMoves(existing, {
        authMode: "oauth",
        url: "https://b.example.com/mcp",
      }),
    ).toBe(true);
    expect(
      mcpOAuthGrantMoves(existing, {
        authMode: "none",
        url: "https://a.example.com/mcp",
      }),
    ).toBe(true);
    expect(
      mcpOAuthGrantMoves(undefined, {
        authMode: "oauth",
        url: "https://b.example.com/mcp",
      }),
    ).toBe(false);
  });

  it("deletes the grant when an edit moves the server or drops OAuth", async () => {
    const app = testApp();
    const request = createToolboxApi(app);
    const put = (body: Record<string, unknown>) =>
      request("/api/toolbox/mcp", {
        method: "PUT",
        body: JSON.stringify({ id: "docs", title: "Docs", ...body }),
      });
    const grant = () => getMcpServiceAccountCredentials(app, "toolbox-docs");
    await saveToolboxMcpConnection(app, DOCS);
    await putMcpServiceAccountCredentials(app, "toolbox-docs", GRANT);

    // Same URL: the grant stays, and the overview reports it.
    const kept = await put({ url: DOCS.url, authMode: "oauth" });
    expect(kept.status).toBe(200);
    const overview = toolboxOverviewSchema.parse(await kept.json());
    expect(overview.savedConnectionId).toBe("docs");
    expect(overview.mcpConnections).toEqual([
      expect.objectContaining({
        id: "docs",
        oauthConnected: true,
        oauthConnectedBy: TOOLBOX_ADMIN.email,
      }),
    ]);
    expect(await grant()).toBeDefined();

    // A new path on the same host: the grant goes.
    const newPath = await put({
      url: `${SERVICE_ACCOUNT_MCP_URL}/v2`,
      authMode: "oauth",
    });
    expect(newPath.status).toBe(200);
    expect(await grant()).toBeUndefined();

    // Another host: the grant goes.
    await saveToolboxMcpConnection(app, DOCS);
    await putMcpServiceAccountCredentials(app, "toolbox-docs", GRANT);
    const moved = await put({
      url: "https://other.example.test/mcp",
      authMode: "oauth",
    });
    expect(moved.status).toBe(200);
    expect(await grant()).toBeUndefined();

    // No OAuth any more: the grant goes.
    await saveToolboxMcpConnection(app, DOCS);
    await putMcpServiceAccountCredentials(app, "toolbox-docs", GRANT);
    expect((await put({ url: DOCS.url, authMode: "none" })).status).toBe(200);
    expect(await grant()).toBeUndefined();
  });

  it("keeps the grant when a switch to bearer has no token", async () => {
    const app = testApp();
    await saveToolboxMcpConnection(app, DOCS);
    await putMcpServiceAccountCredentials(app, "toolbox-docs", GRANT);
    const response = await createToolboxApi(app)("/api/toolbox/mcp", {
      method: "PUT",
      body: JSON.stringify({
        id: "docs",
        title: "Docs",
        url: DOCS.url,
        authMode: "bearer",
      }),
    });
    expect(response.status).toBe(400);
    expect(await getMcpServiceAccountCredentials(app, "toolbox-docs")).toEqual(
      GRANT,
    );
    expect(await listToolboxMcpConnections(app)).toEqual([DOCS]);
  });

  it("deletes the grant with the server", async () => {
    const app = testApp();
    await saveToolboxMcpConnection(app, DOCS);
    await putMcpServiceAccountCredentials(app, "toolbox-docs", GRANT);
    const response = await createToolboxApi(app)("/api/toolbox/mcp/docs", {
      method: "DELETE",
    });
    expect(response.status).toBe(200);
    expect(
      await getMcpServiceAccountCredentials(app, "toolbox-docs"),
    ).toBeUndefined();
  });
});

describe("a plugin that owns a toolbox- name", () => {
  it("keeps its service account away from the Toolbox", async () => {
    const app = testApp();
    const getDefinition = app.catalog.getDefinition.bind(app.catalog);
    vi.spyOn(app.catalog, "getDefinition").mockImplementation((name) =>
      name === "toolbox-docs"
        ? {
            dir: "",
            manifest: {
              name,
              displayName: "Plugin",
              description: "",
              configKeys: [],
            },
          }
        : getDefinition(name),
    );
    await saveToolboxMcpConnection(app, DOCS);
    await putMcpServiceAccountCredentials(app, "toolbox-docs", GRANT);
    const request = createToolboxApi(app);

    await expect(
      startToolboxMcpOAuth(app, {
        id: "docs",
        origin: TOOLBOX_ORIGIN,
        startedBy: TOOLBOX_ADMIN.email,
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(disconnectToolboxMcpOAuth(app, "docs")).rejects.toMatchObject({
      status: 409,
    });
    const overview = toolboxOverviewSchema.parse(
      await (await request("/api/toolbox")).json(),
    );
    expect(overview.mcpConnections[0]?.oauthConnected).toBe(false);
    // An edit that would revoke a Toolbox grant, and the removal, skip it.
    const moved = await request("/api/toolbox/mcp", {
      method: "PUT",
      body: JSON.stringify({
        id: "docs",
        title: "Docs",
        url: "https://other.example.test/mcp",
        authMode: "none",
      }),
    });
    expect(moved.status).toBe(200);
    const removed = await request("/api/toolbox/mcp/docs", {
      method: "DELETE",
    });
    expect(removed.status).toBe(200);
    expect(await getMcpServiceAccountCredentials(app, "toolbox-docs")).toEqual(
      GRANT,
    );
  });
});

describe("Toolbox MCP OAuth API", () => {
  it("lets only Admins start or disconnect OAuth", async () => {
    const member = createToolboxApi(testApp(), TOOLBOX_MEMBER);
    for (const path of [
      "/api/toolbox/mcp/docs/oauth/start",
      "/api/toolbox/mcp/docs/oauth/disconnect",
      "/api/toolbox/sentry/mcp/start",
    ]) {
      const response = await member(path, { method: "POST", body: "{}" });
      expect({ path, status: response.status }).toEqual({ path, status: 403 });
    }
  });

  it("starts OAuth for a saved server and for Sentry", async () => {
    useServiceAccountMcpServer();
    serveOAuthDiscovery(new URL(SENTRY_MCP_URL).origin);
    const app = testApp();
    await saveToolboxMcpConnection(app, DOCS);
    const request = createToolboxApi(app);
    for (const [path, origin] of [
      ["/api/toolbox/mcp/docs/oauth/start", SERVICE_ACCOUNT_MCP_URL],
      ["/api/toolbox/sentry/mcp/start", SENTRY_MCP_URL],
    ] as const) {
      const response = await request(path, {
        method: "POST",
        body: JSON.stringify({ origin: "https://evil.example" }),
      });
      expect(response.status).toBe(200);
      const body = startToolboxMcpOAuthResponseSchema.parse(
        await response.json(),
      );
      const url = new URL(body.authorizationUrl);
      expect(url.origin).toBe(new URL(origin).origin);
      // The callback goes to the deployment, never a requested origin.
      expect(url.searchParams.get("redirect_uri")).toBe(
        `${TOOLBOX_ORIGIN}${TOOLBOX_MCP_OAUTH_CALLBACK_PATH}`,
      );
    }
  });

  it("disconnects OAuth and reports Sentry MCP in the overview", async () => {
    const app = testApp();
    await saveToolboxMcpConnection(app, {
      ...DOCS,
      id: SENTRY_MCP_PRESET_KEY,
      presetKey: SENTRY_MCP_PRESET_KEY,
      url: SENTRY_MCP_URL,
    });
    await putMcpServiceAccountCredentials(app, "toolbox-sentry-mcp", GRANT);
    const request = createToolboxApi(app);
    const before = toolboxOverviewSchema.parse(
      await (await request("/api/toolbox")).json(),
    );
    expect(before.sentry).toMatchObject({
      status: "connected",
      mcpOAuth: {
        connected: true,
        connectionId: SENTRY_MCP_PRESET_KEY,
        connectedBy: TOOLBOX_ADMIN.email,
      },
    });
    expect(
      before.onboardingSteps.find((step) => step.key === "sentry")?.done,
    ).toBe(true);

    const response = await request(
      `/api/toolbox/mcp/${SENTRY_MCP_PRESET_KEY}/oauth/disconnect`,
      { method: "POST", body: "{}" },
    );
    expect(response.status).toBe(200);
    const after = toolboxOverviewSchema.parse(await response.json());
    expect(after.sentry.mcpOAuth).toMatchObject({ connected: false });
    expect(after.sentry.status).toBe("not_configured");
  });
});

describe("Toolbox MCP OAuth callback", () => {
  function route(viewer: User = TOOLBOX_ADMIN) {
    const app = testApp();
    const routes = createToolboxCallbackRoutes(app);
    const callbackRoute = routes.find(
      (entry) => entry.path === TOOLBOX_MCP_OAUTH_CALLBACK_PATH,
    )!;
    return async (search: string) =>
      await callbackRoute.handler(
        new Request(
          `${TOOLBOX_ORIGIN}${TOOLBOX_MCP_OAUTH_CALLBACK_PATH}?${search}`,
        ),
        viewer,
      );
  }

  it("requires an Admin", async () => {
    const response = await route(TOOLBOX_MEMBER)("code=c&state=s");
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("Only admins can do this.");
  });

  it("redirects to the Admin Remote MCP section when the sign-in finishes", async () => {
    useServiceAccountMcpServer();
    const { state } = await startDocs();
    const response = await route()(callback(state).toString());
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "/admin?mcp=connected&id=docs#remote-mcp",
    );
  });

  it("redirects a Sentry MCP sign-in to the Admin Sentry section", async () => {
    useServiceAccountMcpServer();
    const app = testApp();
    await saveToolboxMcpConnection(app, {
      ...DOCS,
      id: SENTRY_MCP_PRESET_KEY,
      presetKey: SENTRY_MCP_PRESET_KEY,
    });
    const { authorizationUrl } = await startToolboxMcpOAuth(app, {
      id: SENTRY_MCP_PRESET_KEY,
      origin: TOOLBOX_ORIGIN,
      startedBy: TOOLBOX_ADMIN.email,
    });
    const response = await route()(
      callback(stateOf(authorizationUrl)).toString(),
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      `/admin?mcp=connected&id=${SENTRY_MCP_PRESET_KEY}#sentry`,
    );
  });

  it("shows an error page for an expired or foreign sign-in", async () => {
    const expired = await route()("code=c&state=unknown");
    expect(expired.status).toBe(400);
    expect(await expired.text()).toContain("expired or did not start here");

    useServiceAccountMcpServer();
    const { state } = await startDocs();
    const foreign = await route(OTHER_ADMIN)(callback(state).toString());
    expect(foreign.status).toBe(400);
    expect(await foreign.text()).toContain("Admin who started it");
  });
});
