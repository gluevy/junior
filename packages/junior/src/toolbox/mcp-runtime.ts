// Turn enabled Toolbox Remote MCP connections into MCP providers beside the
// plugin ones. `McpToolManager` is built synchronously, so each app keeps the
// last hydrated providers in `app.toolbox`. Only `bearer` and `none` servers
// become providers: MCP OAuth finds its provider in the plugin catalog, so an
// `oauth` server cannot finish sign-in yet.
import type { AppContext } from "@/app/context-types";
import { logWarn } from "@/chat/logging";
import type { ConversationPrivacy } from "@/chat/conversation-privacy";
import {
  getMcpAwareTelemetryMessage,
  getMcpProviderErrorAttributes,
} from "@/chat/mcp/errors";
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
 * because the MCP client resolves those in header values.
 */
export function toolboxMcpDefinition(
  connection: ToolboxMcpConnection,
  bearerToken?: string,
): PluginDefinition | undefined {
  if (!connection.enabled || connection.authMode === "oauth") return undefined;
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
 * `McpToolManager` options for Toolbox providers: no per-person OAuth, and a
 * `fetch` that checks the host again on each request. Other providers keep
 * `authProviderFactory` and the manager's `fetch`.
 */
export function toolboxMcpClientOptions(
  app: Pick<AppContext, "catalog">,
  authProviderFactory: NonNullable<
    McpToolManagerOptions["authProviderFactory"]
  >,
): Pick<McpToolManagerOptions, "authProviderFactory" | "fetchForProvider"> {
  const toolboxFetch = createToolboxMcpFetch(fetch, systemHostnameLookup);
  return {
    authProviderFactory: (plugin) =>
      isToolboxMcpDefinition(app, plugin)
        ? undefined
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

async function loadDefinitions(app: ToolboxApp): Promise<PluginDefinition[]> {
  const connections = await listToolboxMcpConnections(app);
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
    return toolboxMcpDefinition(connection, token);
  });
  return definitions.filter((definition) => definition !== undefined);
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
    definitions: await loadDefinitions(app),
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
