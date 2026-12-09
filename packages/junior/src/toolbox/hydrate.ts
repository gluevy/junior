/**
 * Load what an Admin set in the Toolbox into this instance: plugin env
 * overrides and Remote MCP providers. Callers run it before plugin code,
 * webhooks, or a Turn reads either one.
 */
import type { AppContext } from "@/app/context-types";
import { logWarn } from "@/chat/logging";
import { hydrateToolboxMcpProviders } from "./mcp-runtime";
import { hydrateToolboxPluginEnv } from "./store";

type ToolboxApp = Pick<AppContext, "catalog" | "config" | "state" | "toolbox">;

/** Hydrate the Toolbox env and MCP providers. Throws on a state error. */
export async function hydrateToolbox(
  app: ToolboxApp,
  options: { force?: boolean } = {},
): Promise<void> {
  await Promise.all([
    hydrateToolboxPluginEnv(app, options),
    hydrateToolboxMcpProviders(app, options),
  ]);
}

/**
 * Hydrate the Toolbox, and log instead of throwing. The deployment env still
 * applies when the Toolbox store cannot be read, so the request goes on.
 */
export async function hydrateToolboxFailOpen(app: ToolboxApp): Promise<void> {
  try {
    await hydrateToolbox(app);
  } catch (error) {
    logWarn("toolbox.hydration.failed", {
      "exception.message":
        error instanceof Error ? error.message : String(error),
    });
  }
}
