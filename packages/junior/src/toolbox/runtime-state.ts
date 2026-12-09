/**
 * What one app keeps in memory about the Toolbox: the last hydration of the
 * plugin env and of the Remote MCP providers, and the deployment values that
 * the Toolbox overrode. `createAppContext` creates it once per app.
 */
import type { McpServiceAccountCredentials } from "@/chat/mcp/service-account";
import type { PluginDefinition } from "@/chat/plugins/types";

/** The last plugin env hydration of one app. */
export interface ToolboxEnvHydration {
  checkedAtMs: number;
  keys: Set<string>;
  pluginEnv: Record<string, string>;
  revision: string | null;
}

/** The last Remote MCP provider hydration of one app. */
export interface ToolboxMcpHydration {
  checkedAtMs: number;
  definitions: PluginDefinition[];
  /**
   * Stored OAuth grants of the `oauth` providers in `definitions`, by
   * provider name, so the MCP client options can stay synchronous.
   */
  oauthCredentials: Map<string, McpServiceAccountCredentials>;
  revision: string | null;
}

/** The Toolbox state of one app. */
export interface ToolboxRuntimeState {
  env?: ToolboxEnvHydration;
  /** The plugin env hydration that runs now, which other callers join. */
  envHydration?: Promise<void> | undefined;
  mcp?: ToolboxMcpHydration;
  /**
   * Deployment values of the `process.env` keys that the Toolbox overrode.
   * One app runs per process, so the app owns the process env it changes.
   */
  processEnvBaseline: Map<string, string | undefined>;
  /** Deployment values of the plugin env keys that the Toolbox overrode. */
  pluginEnvBaselines: WeakMap<
    Record<string, string>,
    Map<string, string | undefined>
  >;
}

/** Create the empty Toolbox state of a new app. */
export function createToolboxRuntimeState(): ToolboxRuntimeState {
  return { processEnvBaseline: new Map(), pluginEnvBaselines: new WeakMap() };
}
