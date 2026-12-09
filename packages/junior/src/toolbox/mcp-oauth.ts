/**
 * One-click OAuth for Toolbox Remote MCP servers. An Admin connects an
 * `oauth` server once, with OAuth 2.1, PKCE, and dynamic client
 * registration, and the agent then uses that one shared grant. It reuses the
 * MCP service account sign-in, with the Toolbox's host-pinned `fetch` for
 * discovery, registration, and the token exchange.
 */
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { createEncryptedState } from "@/chat/encryption/state";
import { logWarn } from "@/chat/logging";
import {
  deleteMcpServiceAccountCredentials,
  finishMcpServiceAccountSignIn,
  MCP_SERVICE_ACCOUNT_SIGN_IN_TTL_MS,
  putMcpServiceAccountCredentials,
  startMcpServiceAccountSignIn,
} from "@/chat/mcp/service-account";
import { fetchWithBoundedOAuthErrorBodies } from "@/chat/oauth-response";
import type { PluginDefinition } from "@/chat/plugins/types";
import { systemHostnameLookup } from "@/chat/tool-support/web/network";
import { hydrateToolbox } from "./hydrate";
import { createToolboxMcpFetch } from "./mcp-fetch";
import { isToolboxMcpProviderOf, toolboxMcpProviderName } from "./mcp-runtime";
import { assertToolboxMcpUrl } from "./mcp-url";
import {
  listToolboxMcpConnections,
  putToolboxMcpConnection,
  type ToolboxMcpConnection,
  uniqueToolboxMcpConnectionId,
} from "./records";
import { ToolboxSetupError, withToolboxWrite } from "./store";

/**
 * Where an MCP authorization server returns after an Admin signs in. Browser
 * callbacks live under `/_junior/`, so a signed-out Admin signs in to the
 * dashboard and comes back to the same URL.
 */
export const TOOLBOX_MCP_OAUTH_CALLBACK_PATH =
  "/_junior/toolbox/mcp/oauth/callback";

/**
 * The preset key of Sentry's hosted MCP server. Only `presetKey` marks that
 * connection: a custom server may have any id, even this one.
 */
export const SENTRY_MCP_PRESET_KEY = "sentry-mcp";
/** Sentry's hosted MCP server. */
export const SENTRY_MCP_URL = "https://mcp.sentry.dev/mcp";
const SENTRY_MCP_TITLE = "Sentry MCP";

const OAUTH_STATE_PREFIX = "junior:toolbox:mcp-oauth-state";

type ToolboxApp = Pick<AppContext, "catalog" | "config" | "state" | "toolbox">;

/** Which connection a pending sign-in is for, and who may finish it. */
const oauthStateSchema = z.object({
  connectionId: z.string().min(1),
  startedBy: z.string().min(1),
  /** The server URL at start. A changed URL cannot finish the sign-in. */
  url: z.string().min(1),
});

function oauthStateKey(state: string): string {
  return `${OAUTH_STATE_PREFIX}:${state}`;
}

function sameEmail(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

// The server picks the OAuth error bodies, so the SDK reads a bounded one.
function toolboxFetch(): typeof fetch {
  return fetchWithBoundedOAuthErrorBodies(
    createToolboxMcpFetch(fetch, systemHostnameLookup),
  );
}

/**
 * The provider name that holds the OAuth grant of one connection. An
 * installed plugin owns its name, so the Toolbox never reads or deletes the
 * service account of a plugin named `toolbox-<id>`.
 */
function ownedProviderName(
  app: Pick<AppContext, "catalog">,
  id: string,
): string | undefined {
  const provider = toolboxMcpProviderName(id);
  return isToolboxMcpProviderOf(app, provider) ? provider : undefined;
}

/**
 * Delete the stored OAuth grant of one connection. It skips a name that an
 * installed plugin owns.
 */
export async function deleteToolboxMcpOAuthGrant(
  app: Pick<AppContext, "catalog" | "config" | "state">,
  id: string,
): Promise<void> {
  const provider = ownedProviderName(app, id);
  if (provider) await deleteMcpServiceAccountCredentials(app, provider);
}

/**
 * The service account name that a sign-in saves its grant under, beside the
 * runtime one. `:` never appears in a provider name, so it names no real
 * provider. The callback moves the grant to the runtime name only after it
 * checked the server again, under the Toolbox lock.
 */
function signInProviderName(id: string): string {
  return `${toolboxMcpProviderName(id)}:sign-in`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The provider definition that signs in to one `oauth` connection. Its
 * service account block only lets the shared sign-in run: the agent uses
 * the runtime definition from `toolboxMcpDefinition`.
 */
export function toolboxMcpServiceAccountDefinition(
  connection: Pick<ToolboxMcpConnection, "id" | "title" | "url">,
): PluginDefinition {
  return {
    dir: "",
    manifest: {
      name: signInProviderName(connection.id),
      displayName: connection.title,
      description: `${connection.title} Remote MCP server added in the Toolbox.`,
      configKeys: [],
      accounts: { serviceAccount: { tools: [] } },
      mcp: { transport: "http", url: connection.url },
    },
  };
}

/**
 * Return true when an edit leaves a stored OAuth grant on the wrong server:
 * the URL changed at all, or the server no longer uses OAuth. MCP OAuth
 * binds a token to the exact resource URL, so even a new path on the same
 * host needs a new sign-in. The caller deletes the grant.
 */
export function mcpOAuthGrantMoves(
  existing: Pick<ToolboxMcpConnection, "url"> | undefined,
  next: { authMode: ToolboxMcpConnection["authMode"]; url: string },
): boolean {
  return (
    existing !== undefined &&
    (next.authMode !== "oauth" || next.url !== existing.url)
  );
}

function assertOwnedProvider(
  app: Pick<AppContext, "catalog">,
  connection: Pick<ToolboxMcpConnection, "id" | "title">,
): string {
  const provider = ownedProviderName(app, connection.id);
  if (!provider) {
    throw new ToolboxSetupError(
      `An installed plugin is named ${toolboxMcpProviderName(connection.id)}, so ${connection.title} cannot connect. Remove the server and add it again under another name.`,
      409,
    );
  }
  return provider;
}

async function findConnection(
  app: ToolboxApp,
  id: string,
): Promise<ToolboxMcpConnection> {
  const connections = await listToolboxMcpConnections(app, {
    unreadable: "throw",
  });
  const connection = connections.find((entry) => entry.id === id);
  if (!connection) {
    throw new ToolboxSetupError("Remote MCP server not found.", 404);
  }
  assertOwnedProvider(app, connection);
  if (connection.authMode !== "oauth") {
    throw new ToolboxSetupError(
      `${connection.title} does not use OAuth. Edit it to switch to OAuth first.`,
    );
  }
  return connection;
}

/**
 * Start an Admin's OAuth sign-in for one saved `oauth` connection and return
 * the provider's sign-in URL. The single callback path finds the connection
 * from an encrypted record under the OAuth `state`, never from a query
 * parameter.
 */
export async function startToolboxMcpOAuth(
  app: ToolboxApp,
  input: { id: string; origin: string; startedBy: string },
): Promise<{ authorizationUrl: string }> {
  const connection = await findConnection(app, input.id);
  const url = await assertToolboxMcpUrl(connection.url);
  let authorizationUrl: URL;
  try {
    ({ authorizationUrl } = await startMcpServiceAccountSignIn(app, {
      fetchFn: toolboxFetch(),
      plugin: toolboxMcpServiceAccountDefinition({ ...connection, url }),
      redirectUrl: `${input.origin}${TOOLBOX_MCP_OAUTH_CALLBACK_PATH}`,
      startedBy: input.startedBy,
    }));
  } catch (error) {
    logWarn("dashboard.toolbox.mcp_oauth.start_failed", {
      "app.toolbox.mcp_connection_id": connection.id,
      "exception.message": errorMessage(error),
    });
    throw new ToolboxSetupError(
      `${connection.title} did not start an OAuth sign-in. Check that the server supports MCP OAuth with dynamic client registration.`,
      502,
    );
  }
  // A server picks the URL that the Admin's browser opens. Only HTTPS may
  // go there, never `javascript:` or a plain HTTP page.
  if (authorizationUrl.protocol !== "https:") {
    throw new ToolboxSetupError(
      `${connection.title} returned a sign-in URL that does not use HTTPS.`,
      502,
    );
  }
  const state = authorizationUrl.searchParams.get("state");
  if (!state) {
    throw new ToolboxSetupError(
      `${connection.title} returned a sign-in URL without a state.`,
      502,
    );
  }
  await createEncryptedState(app, app.state).set(
    oauthStateKey(state),
    {
      connectionId: connection.id,
      startedBy: input.startedBy,
      url: connection.url,
    } satisfies z.infer<typeof oauthStateSchema>,
    MCP_SERVICE_ACCOUNT_SIGN_IN_TTL_MS,
  );
  return { authorizationUrl: authorizationUrl.toString() };
}

/**
 * Make sure the Sentry MCP connection exists, is enabled, and points at
 * Sentry's hosted server, then start its OAuth sign-in. It finds that
 * connection by its preset key, never by id, so it never takes over a custom
 * server that happens to have the id `sentry-mcp`.
 */
export async function startSentryMcpOAuth(
  app: ToolboxApp,
  input: { origin: string; startedBy: string },
): Promise<{ authorizationUrl: string; connectionId: string }> {
  const connectionId = await withToolboxWrite(app, async () => {
    const connections = await listToolboxMcpConnections(app, {
      unreadable: "throw",
    });
    const existing = connections.find(
      (entry) => entry.presetKey === SENTRY_MCP_PRESET_KEY,
    );
    if (
      existing?.enabled &&
      existing.authMode === "oauth" &&
      existing.url === SENTRY_MCP_URL
    ) {
      return existing.id;
    }
    const id =
      existing?.id ??
      uniqueToolboxMcpConnectionId(
        SENTRY_MCP_PRESET_KEY,
        new Set(connections.map((entry) => entry.id)),
      );
    // A new id may reuse the name of a removed server, and a moved server
    // keeps a grant for its old URL. Neither may reach Sentry.
    if (
      existing === undefined ||
      mcpOAuthGrantMoves(existing, { authMode: "oauth", url: SENTRY_MCP_URL })
    ) {
      await deleteToolboxMcpOAuthGrant(app, id);
    }
    await putToolboxMcpConnection(app, connections, {
      id,
      presetKey: SENTRY_MCP_PRESET_KEY,
      title: existing?.title ?? SENTRY_MCP_TITLE,
      ...(existing?.description
        ? { description: existing.description }
        : undefined),
      url: SENTRY_MCP_URL,
      authMode: "oauth",
      enabled: true,
      connectedAtMs: existing?.connectedAtMs ?? Date.now(),
      connectedBy: existing?.connectedBy ?? input.startedBy,
    });
    return id;
  });
  const { authorizationUrl } = await startToolboxMcpOAuth(app, {
    id: connectionId,
    origin: input.origin,
    startedBy: input.startedBy,
  });
  return { authorizationUrl, connectionId };
}

/**
 * Finish an Admin's OAuth sign-in from the callback parameters. Only the
 * Admin who started it may finish it, once, for the same server URL. The
 * token exchange saves the grant under a sign-in name. Under the Toolbox
 * lock, which every server edit takes, the grant moves to the runtime name
 * only if the server is still there with the same URL. So no agent turn can
 * pair it with a moved or removed server. The grant then serves every turn.
 */
export async function completeToolboxMcpOAuth(
  app: ToolboxApp,
  input: { callback: URLSearchParams; viewerEmail: string },
): Promise<{ connectionId: string; presetKey?: string; title: string }> {
  const state = input.callback.get("state")?.trim();
  if (!state || state.length > 256) {
    throw new ToolboxSetupError(
      "The sign-in did not return a state. Start it again from Admin.",
    );
  }
  const stored = oauthStateSchema.safeParse(
    await createEncryptedState(app, app.state).get(oauthStateKey(state)),
  );
  if (!stored.success) {
    throw new ToolboxSetupError(
      "This sign-in expired or did not start here. Start it again from Admin.",
    );
  }
  const pending = stored.data;
  if (!sameEmail(pending.startedBy, input.viewerEmail)) {
    throw new ToolboxSetupError(
      "Finish the sign-in as the Admin who started it.",
      403,
    );
  }
  await app.state.delete(oauthStateKey(state));

  const connection = await findConnection(app, pending.connectionId);
  if (connection.url !== pending.url) {
    throw new ToolboxSetupError(
      `${connection.title} changed during the sign-in. Start it again from Admin.`,
      409,
    );
  }
  const url = await assertToolboxMcpUrl(connection.url);
  const provider = assertOwnedProvider(app, connection);
  const signInProvider = signInProviderName(connection.id);
  let result: Awaited<ReturnType<typeof finishMcpServiceAccountSignIn>>;
  try {
    result = await finishMcpServiceAccountSignIn(app, {
      callback: input.callback,
      connectedBy: pending.startedBy,
      fetchFn: toolboxFetch(),
      plugin: toolboxMcpServiceAccountDefinition({ ...connection, url }),
    });
  } catch (error) {
    logWarn("dashboard.toolbox.mcp_oauth.finish_failed", {
      "app.toolbox.mcp_connection_id": connection.id,
      "exception.message": errorMessage(error),
    });
    throw new ToolboxSetupError(
      `${connection.title} did not issue tokens. Start the sign-in again from Admin.`,
      502,
    );
  }
  if (!result.ok) {
    // The message names the internal provider. The Admin knows the title.
    throw new ToolboxSetupError(
      result.message.replaceAll(signInProvider, connection.title),
    );
  }

  // The Toolbox write bumps the revision, so every instance picks up the
  // grant. A server that was removed or moved meanwhile never gets it.
  try {
    await withToolboxWrite(app, async () => {
      const current = (
        await listToolboxMcpConnections(app, { unreadable: "throw" })
      ).find((entry) => entry.id === connection.id);
      if (current?.authMode !== "oauth" || current.url !== connection.url) {
        throw new ToolboxSetupError(
          `${connection.title} changed during the sign-in. Start it again from Admin.`,
          409,
        );
      }
      await putMcpServiceAccountCredentials(app, provider, result.credentials);
    });
  } finally {
    await deleteMcpServiceAccountCredentials(app, signInProvider);
  }
  await hydrateToolbox(app, { force: true });
  return {
    connectionId: connection.id,
    presetKey: connection.presetKey,
    title: connection.title,
  };
}

/**
 * Forget the stored OAuth grant of one connection. The connection stays, so
 * an Admin can connect it again. The provider grant stays until the provider
 * revokes it.
 */
export async function disconnectToolboxMcpOAuth(
  app: ToolboxApp,
  id: string,
): Promise<void> {
  assertOwnedProvider(app, { id, title: id });
  await withToolboxWrite(app, () => deleteToolboxMcpOAuthGrant(app, id));
  await hydrateToolbox(app, { force: true });
}
