/**
 * Load what an Admin set in the Toolbox into this instance: plugin env
 * overrides, Remote MCP providers, Slack credentials, and plugin enablement.
 * Callers run it before plugin code, webhooks, or a Turn reads any of them.
 */
import type { AppContext } from "@/app/context-types";
import { logWarn } from "@/chat/logging";
import { hydrateToolboxMcpProviders } from "./mcp-runtime";
import { hydrateToolboxPluginEnablement } from "./plugin-enablement";
import { hydrateToolboxSlack } from "./slack-setup";
import { hydrateToolboxPluginEnv } from "./store";

type ToolboxApp = Pick<AppContext, "catalog" | "config" | "state" | "toolbox">;

/**
 * Hydrate every Toolbox value. Each part runs to the end even when another
 * fails, so no caller goes on while one still writes the config. Throws the
 * first state error after all of them settle.
 */
export async function hydrateToolbox(
  app: ToolboxApp,
  options: { force?: boolean } = {},
): Promise<void> {
  const results = await Promise.allSettled([
    hydrateToolboxPluginEnv(app, options),
    hydrateToolboxMcpProviders(app, options),
    hydrateToolboxSlack(app, options),
    hydrateToolboxPluginEnablement(app, options),
  ]);
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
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
