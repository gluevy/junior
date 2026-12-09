// Turn enabled Toolbox Remote MCP connections into MCP providers beside the
// plugin ones. `McpToolManager` is built synchronously, so each app keeps the
// last hydrated providers in `app.toolbox`. `bearer` and `none` servers send
// their own header. An `oauth` server becomes a provider only after an Admin
// connected it from the Toolbox, and then it uses that one shared grant.
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { AppContext } from "@/app/context-types";
import { logWarn } from "@/chat/logging";
import type { ConversationPrivacy } from "@/chat/conversation-privacy";
import { McpAuthorizationRequiredError } from "@/chat/mcp/client";
import {
  getMcpAwareTelemetryMessage,
  getMcpProviderErrorAttributes,
  McpToolError,
} from "@/chat/mcp/errors";
import {
  createMcpServiceAccountClientProvider,
  deleteMcpServiceAccountCredentials,
  getMcpServiceAccountCredentials,
  type McpServiceAccountCredentials,
} from "@/chat/mcp/service-account";
import type { McpToolManagerOptions } from "@/chat/mcp/tool-manager";
import type { PluginDefinition } from "@/chat/plugins/types";
import { mapBounded } from "@/fan-out";
import { systemHostnameLookup } from "@/chat/tool-support/web/network";
import { createToolboxMcpFetch } from "./mcp-fetch";
import {
  listToolboxMcpConnections,
  readToolboxMcpBearerToken,
  type ToolboxMcpConnection,
} from "./records";
import type { ToolboxMcpHydration } from "./runtime-state";
import { readToolboxRevision, TOOLBOX_HYDRATION_TTL_MS } from "./store";

type ToolboxApp = Pick<AppContext, "catalog" | "config" | "state" | "toolbox">;

/** Prefix of every Toolbox MCP provider name, such as `toolbox-firecrawl`. */
export const TOOLBOX_MCP_PROVIDER_PREFIX = "toolbox-";

/** The MCP provider name of one Toolbox connection. */
export function toolboxMcpProviderName(connectionId: string): string {
  return `${TOOLBOX_MCP_PROVIDER_PREFIX}${connectionId}`;
}

/** Return true when `provider` names a Toolbox Remote MCP connection. */
export function isToolboxMcpProvider(provider: string): boolean {
  return provider.startsWith(TOOLBOX_MCP_PROVIDER_PREFIX);
}

/**
 * Build the provider definition of one connection. A bearer token goes in a
 * static `Authorization` header. It must not hold a `${NAME}` env ref,
 * because the MCP client resolves those in header values. An `oauth`
 * connection needs `oauthConnected`: an Admin connected its shared grant.
 */
export function toolboxMcpDefinition(
  connection: ToolboxMcpConnection,
  bearerToken?: string,
  oauthConnected = false,
): PluginDefinition | undefined {
  if (!connection.enabled) return undefined;
  if (connection.authMode === "oauth" && !oauthConnected) return undefined;
  if (!connection.url.startsWith("https://")) return undefined;
  if (connection.authMode === "bearer") {
    if (!bearerToken || bearerToken.includes("${")) return undefined;
  }
  const name = toolboxMcpProviderName(connection.id);
  return {
    dir: "",
    manifest: {
      name,
      displayName: connection.title,
      description:
        connection.description?.trim() ||
        `${connection.title} Remote MCP server added in the Toolbox.`,
      configKeys: [],
      mcp: {
        transport: "http",
        url: connection.url,
        ...(connection.authMode === "bearer"
          ? { headers: { Authorization: `Bearer ${bearerToken}` } }
          : undefined),
      },
    },
  };
}

/**
 * Return true when `provider` names a Toolbox connection, not an installed
 * plugin. An installed plugin owns its name, so a `toolbox-` plugin wins.
 */
export function isToolboxMcpProviderOf(
  app: Pick<AppContext, "catalog">,
  provider: string,
): boolean {
  return isToolboxMcpProvider(provider) && !app.catalog.getDefinition(provider);
}

/**
 * Return true for a Toolbox provider definition, by its name: a definition
 * from an older hydration still counts. It authenticates with its own
 * header, so the caller must not attach per-person MCP OAuth.
 */
export function isToolboxMcpDefinition(
  app: Pick<AppContext, "catalog">,
  plugin: PluginDefinition,
): boolean {
  return isToolboxMcpProviderOf(app, plugin.manifest.name);
}

/**
 * Return true when `stored` is still the grant that the last hydration
 * loaded. A reconnect saves a new grant with a new `connectedAtMs`.
 */
function isHydratedGrant(
  stored: McpServiceAccountCredentials | undefined,
  hydrated: McpServiceAccountCredentials,
): stored is McpServiceAccountCredentials {
  return (
    stored !== undefined &&
    stored.connectedAtMs === hydrated.connectedAtMs &&
    stored.redirectUrl === hydrated.redirectUrl
  );
}

type GrantField = "clientInformation" | "discoveryState" | "tokens";

/**
 * The OAuth provider of a connected Toolbox `oauth` server. A turn uses the
 * provider definition, and so the URL, of the last hydration. It may use
 * only the grant that the same hydration loaded: after an Admin edits the
 * URL and reconnects, the new grant is for the new URL, so this turn fails
 * instead of sending its tokens to the old one. A lost grant fails the call
 * with a message for the model instead of asking the person to sign in: only
 * an Admin can reconnect it, from the Toolbox.
 */
function toolboxOAuthProvider(
  app: Pick<AppContext, "config" | "state">,
  provider: string,
  hydrated: McpServiceAccountCredentials,
  displayName: string,
): OAuthClientProvider {
  const base = createMcpServiceAccountClientProvider(app, provider, hydrated);
  const notConnected = () =>
    new McpToolError(
      `${displayName} is not connected anymore. An admin must reconnect it in the Toolbox.`,
    );
  const stored = () => getMcpServiceAccountCredentials(app, provider);
  // Read first, then check. The store never returns to an older grant, so a
  // value read before a passing check came from the hydrated grant.
  const read =
    <T>(get: () => T | Promise<T>) =>
    async (): Promise<T> => {
      const value = await get();
      if (!isHydratedGrant(await stored(), hydrated)) throw notConnected();
      return value;
    };
  const save =
    <K extends GrantField>(
      field: K,
      put: (value: NonNullable<McpServiceAccountCredentials[K]>) => unknown,
    ) =>
    async (value: NonNullable<McpServiceAccountCredentials[K]>) => {
      if (!isHydratedGrant(await stored(), hydrated)) throw notConnected();
      try {
        await put(value);
      } catch (error) {
        if (!isHydratedGrant(await stored(), hydrated)) throw notConnected();
        throw error;
      }
      // A reconnect may land between the check and the save, which then
      // patches the new grant with this one's value. Drop that grant, so
      // the new URL never gets a value meant for the old one.
      const after = await stored();
      if (
        after !== undefined &&
        !isHydratedGrant(after, hydrated) &&
        JSON.stringify(after[field]) === JSON.stringify(value)
      ) {
        await deleteMcpServiceAccountCredentials(app, provider);
        throw notConnected();
      }
    };
  return {
    ...base,
    clientInformation: read(() => base.clientInformation()),
    saveClientInformation: save("clientInformation", (value) =>
      base.saveClientInformation?.(value),
    ),
    tokens: read(() => base.tokens()),
    saveTokens: save("tokens", (value) => base.saveTokens(value)),
    discoveryState: read(() => base.discoveryState?.()),
    saveDiscoveryState: save("discoveryState", (value) =>
      base.saveDiscoveryState?.(value),
    ),
    redirectToAuthorization: async (url) => {
      if (!isHydratedGrant(await stored(), hydrated)) throw notConnected();
      try {
        await base.redirectToAuthorization(url);
      } catch (error) {
        if (error instanceof McpAuthorizationRequiredError) {
          throw notConnected();
        }
        throw error;
      }
    },
  };
}

/**
 * `McpToolManager` options for Toolbox providers: no per-person OAuth, and a
 * `fetch` that checks the host again on each request. A connected `oauth`
 * server uses the Admin's shared grant from the last hydration. Other
 * providers keep `authProviderFactory` and the manager's `fetch`.
 */
export function toolboxMcpClientOptions(
  app: Pick<AppContext, "catalog" | "config" | "state" | "toolbox">,
  authProviderFactory: NonNullable<
    McpToolManagerOptions["authProviderFactory"]
  >,
): Pick<McpToolManagerOptions, "authProviderFactory" | "fetchForProvider"> {
  const toolboxFetch = createToolboxMcpFetch(fetch, systemHostnameLookup);
  const toolboxAuth = (plugin: PluginDefinition) => {
    const connected = app.toolbox.mcp?.oauthCredentials.get(
      plugin.manifest.name,
    );
    return connected
      ? toolboxOAuthProvider(
          app,
          plugin.manifest.name,
          connected,
          plugin.manifest.displayName,
        )
      : undefined;
  };
  return {
    authProviderFactory: (plugin) =>
      isToolboxMcpDefinition(app, plugin)
        ? toolboxAuth(plugin)
        : authProviderFactory(plugin),
    fetchForProvider: (plugin) =>
      isToolboxMcpDefinition(app, plugin) ? toolboxFetch : undefined,
  };
}

/**
 * Log a Toolbox MCP server that failed to restore at Turn start. The Turn
 * goes on without it: an Admin's server that is down must not fail every
 * conversation that used it before.
 */
export function logToolboxRestoreFailure(
  provider: string,
  error: unknown,
  conversationPrivacy: ConversationPrivacy | undefined,
): void {
  logWarn("toolbox.mcp_provider.restore_failed", {
    ...getMcpProviderErrorAttributes(error),
    "app.plugin.name": provider,
    "exception.message": getMcpAwareTelemetryMessage(
      error,
      conversationPrivacy,
    ),
  });
}

/** The catalog's MCP providers, then this app's Toolbox providers. */
export function mcpProvidersWithToolbox(
  app: Pick<AppContext, "catalog" | "toolbox">,
): PluginDefinition[] {
  return [...app.catalog.getMcpProviders(), ...toolboxMcpProviders(app)];
}

async function loadDefinitions(
  app: ToolboxApp,
): Promise<Pick<ToolboxMcpHydration, "definitions" | "oauthCredentials">> {
  const connections = await listToolboxMcpConnections(app);
  const oauthCredentials = new Map<string, McpServiceAccountCredentials>();
  const definitions = await mapBounded(connections, async (connection) => {
    const name = toolboxMcpProviderName(connection.id);
    if (app.catalog.getDefinition(name)) {
      // An installed plugin owns the name, so its tools win.
      logWarn("toolbox.mcp_provider.skipped", { "app.plugin.name": name });
      return undefined;
    }
    const token =
      connection.enabled && connection.authMode === "bearer"
        ? await readToolboxMcpBearerToken(app, connection.id)
        : undefined;
    const grant =
      connection.enabled && connection.authMode === "oauth"
        ? await getMcpServiceAccountCredentials(app, name)
        : undefined;
    const definition = toolboxMcpDefinition(
      connection,
      token,
      grant !== undefined,
    );
    if (definition && grant) oauthCredentials.set(name, grant);
    return definition;
  });
  return {
    definitions: definitions.filter((definition) => definition !== undefined),
    oauthCredentials,
  };
}

/**
 * Reread the enabled Toolbox MCP connections when the TTL passed and the
 * shared Toolbox revision changed, or when `force` is set.
 */
export async function hydrateToolboxMcpProviders(
  app: ToolboxApp,
  options: { force?: boolean } = {},
): Promise<void> {
  const now = Date.now();
  const current = app.toolbox.mcp;
  if (
    current &&
    !options.force &&
    now - current.checkedAtMs < TOOLBOX_HYDRATION_TTL_MS
  ) {
    return;
  }
  const revision = await readToolboxRevision(app);
  if (current && !options.force && current.revision === revision) {
    current.checkedAtMs = now;
    return;
  }
  app.toolbox.mcp = {
    checkedAtMs: now,
    ...(await loadDefinitions(app)),
    revision,
  };
}

/**
 * The Toolbox MCP providers from this instance's last hydration. Call
 * `hydrateToolboxMcpProviders` first in the request or Turn.
 */
export function toolboxMcpProviders(
  app: Pick<AppContext, "toolbox">,
): PluginDefinition[] {
  return app.toolbox.mcp?.definitions ?? [];
}
