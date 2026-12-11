// Loopback OAuth fallback for Remote MCP servers that restrict dynamic client
// registration to localhost/127.0.0.1 redirect URIs (such as Laravel Cloud).
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import type { User } from "@sentry/junior-plugin-api";
import { toolboxOverviewSchema } from "@/api/schema";
import { getMcpServiceAccountCredentials } from "@/chat/mcp/service-account";
import {
  completeToolboxMcpOAuth,
  completeToolboxMcpOAuthFromUrl,
  LOOPBACK_OAUTH_CALLBACK_URL,
  startToolboxMcpOAuth,
} from "@/toolbox/mcp-oauth";
import {
  saveToolboxMcpConnection,
  type ToolboxMcpConnection,
} from "@/toolbox/records";
import { useAppContext } from "../../fixtures/app-context";
import { useDatabase } from "../../fixtures/sql";
import {
  createToolboxApi,
  TOOLBOX_ADMIN,
  TOOLBOX_ORIGIN,
  toolboxAppInput,
} from "../../fixtures/toolbox-api";
import { mswServer } from "../../msw/server";

vi.mock("node:dns/promises", async (importOriginal) => {
  const dns = await importOriginal<typeof import("node:dns/promises")>();
  const lookup = async () => [{ address: "93.184.216.34", family: 4 }];
  return { ...dns, default: { ...dns, lookup }, lookup };
});
useDatabase();

const testApp = useAppContext(toolboxAppInput);
const OTHER_ADMIN: User = {
  ...TOOLBOX_ADMIN,
  email: "other-admin@example.com",
  id: "other-admin",
};

function serveLoopbackOnlyMcpServer(origin: string) {
  let registeredRedirect: string | undefined;
  mswServer.use(
    http.get(`${origin}/.well-known/oauth-protected-resource/mcp`, () =>
      HttpResponse.json({
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        scopes_supported: ["mcp:use"],
      }),
    ),
    http.get(`${origin}/.well-known/oauth-authorization-server`, () =>
      HttpResponse.json({
        issuer: origin,
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/oauth/token`,
        registration_endpoint: `${origin}/oauth/register`,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        token_endpoint_auth_methods_supported: ["none"],
      }),
    ),
    http.post(`${origin}/oauth/register`, async ({ request }) => {
      const body = (await request.json()) as { redirect_uris?: string[] };
      const uri = body.redirect_uris?.[0] ?? "";
      if (!uri.startsWith("http://127.0.0.1:")) {
        return HttpResponse.json(
          {
            error: "invalid_redirect_uri",
            error_description:
              "redirect_uris.0 is not a permitted redirect domain.",
          },
          { status: 400 },
        );
      }
      registeredRedirect = uri;
      return HttpResponse.json(
        { ...body, client_id: "loopback-client" },
        { status: 201 },
      );
    }),
    http.post(`${origin}/oauth/token`, async ({ request }) => {
      const form = new URLSearchParams(await request.text());
      if (form.get("redirect_uri") !== registeredRedirect) {
        return HttpResponse.json({ error: "invalid_grant" }, { status: 400 });
      }
      return HttpResponse.json({
        access_token: "loopback-access",
        refresh_token: "loopback-refresh",
        token_type: "Bearer",
      });
    }),
  );
}

describe("Toolbox MCP loopback OAuth fallback", () => {
  it("falls back to loopback DCR and completes via pasted redirect URL", async () => {
    const origin = "https://loopback-only.example.test";
    serveLoopbackOnlyMcpServer(origin);
    const app = testApp();
    const connection: ToolboxMcpConnection = {
      id: "laravel-cloud",
      title: "Laravel Cloud",
      url: `${origin}/mcp`,
      authMode: "oauth",
      enabled: true,
      connectedAtMs: 1,
      connectedBy: TOOLBOX_ADMIN.email,
    };
    await saveToolboxMcpConnection(app, connection);
    await saveToolboxMcpConnection(app, {
      ...connection,
      id: "other-server",
      title: "Other Server",
    });

    const started = await startToolboxMcpOAuth(app, {
      id: "laravel-cloud",
      origin: TOOLBOX_ORIGIN,
      startedBy: TOOLBOX_ADMIN.email,
    });
    expect(started.callbackMode).toBe("manual_url");
    const authUrl = new URL(started.authorizationUrl);
    expect(authUrl.searchParams.get("redirect_uri")).toBe(
      LOOPBACK_OAUTH_CALLBACK_URL,
    );
    const state = authUrl.searchParams.get("state")!;

    // Browser callback rejects manual_url state; bad pastes preserve state.
    await expect(
      completeToolboxMcpOAuth(app, {
        callback: new URLSearchParams({ code: "auth-code", state }),
        viewerEmail: TOOLBOX_ADMIN.email,
      }),
    ).rejects.toThrow("pasting the loopback redirect URL");
    await expect(
      completeToolboxMcpOAuthFromUrl(app, {
        id: "other-server",
        redirectUrl: `${LOOPBACK_OAUTH_CALLBACK_URL}?code=auth-code&state=${state}`,
        viewerEmail: TOOLBOX_ADMIN.email,
      }),
    ).rejects.toThrow("different Remote MCP server");
    await expect(
      completeToolboxMcpOAuthFromUrl(app, {
        id: "laravel-cloud",
        redirectUrl: `${LOOPBACK_OAUTH_CALLBACK_URL}?code=auth-code&state=${state}`,
        viewerEmail: OTHER_ADMIN.email,
      }),
    ).rejects.toThrow("Admin who started it");
    await expect(
      completeToolboxMcpOAuthFromUrl(app, {
        id: "laravel-cloud",
        redirectUrl: `${LOOPBACK_OAUTH_CALLBACK_URL}?state=${state}`,
        viewerEmail: TOOLBOX_ADMIN.email,
      }),
    ).rejects.toThrow("did not include an authorization code");

    const api = createToolboxApi(app, TOOLBOX_ADMIN);
    const res = await api("/api/toolbox/mcp/laravel-cloud/oauth/complete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        origin: TOOLBOX_ORIGIN,
        redirectUrl: `${LOOPBACK_OAUTH_CALLBACK_URL}?code=auth-code&state=${state}`,
      }),
    });
    expect(res.status).toBe(200);
    const overview = toolboxOverviewSchema.parse(await res.json());
    const saved = overview.mcpConnections.find(
      (entry) => entry.id === "laravel-cloud",
    );
    expect(saved?.oauthConnected).toBe(true);
    const grant = await getMcpServiceAccountCredentials(
      app,
      "toolbox-laravel-cloud",
    );
    expect(grant?.tokens.refresh_token).toBe("loopback-refresh");
  });

  it("never echoes raw provider error_description text to the client", async () => {
    const origin = "https://leaky-error.example.test";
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
          authorization_endpoint: `${origin}/oauth/authorize`,
          token_endpoint: `${origin}/oauth/token`,
          registration_endpoint: `${origin}/oauth/register`,
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
        }),
      ),
      http.post(`${origin}/oauth/register`, () =>
        HttpResponse.json(
          {
            error: "server_error",
            error_description: "leaked secret_token_12345 from upstream",
          },
          { status: 400 },
        ),
      ),
    );
    const app = testApp();
    await saveToolboxMcpConnection(app, {
      id: "leaky",
      title: "Leaky MCP",
      url: `${origin}/mcp`,
      authMode: "oauth",
      enabled: true,
      connectedAtMs: 1,
      connectedBy: TOOLBOX_ADMIN.email,
    });

    const error = await startToolboxMcpOAuth(app, {
      id: "leaky",
      origin: TOOLBOX_ORIGIN,
      startedBy: TOOLBOX_ADMIN.email,
    }).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(
      "Leaky MCP did not start an OAuth sign-in.",
    );
    expect((error as Error).message).not.toContain("secret_token_12345");
  });
});
