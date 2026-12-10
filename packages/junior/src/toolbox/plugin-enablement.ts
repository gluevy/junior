/**
 * Admin-managed plugin enablement for turns, skills, MCP, hooks, routes, and
 * sandbox snapshots. Explicit choices override inferred readiness (required
 * env vars configured or a connected service account); others start disabled.
 */
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import {
  getServiceAccountStatus,
  serviceAccountPlugins,
} from "@/chat/credentials/service-account";
import { isCoreRegistrationName } from "@/chat/plugins/core-registrations";
import type { PluginDefinition, PluginManifest } from "@/chat/plugins/types";
import { mapBounded } from "@/fan-out";
import {
  readToolboxRevision,
  readToolboxValue,
  TOOLBOX_HYDRATION_TTL_MS,
  TOOLBOX_KEY_PREFIX,
  type ToolboxUnreadable,
  withToolboxWrite,
  writeToolboxValue,
} from "./store";

const PLUGIN_ENABLED_KEY = `${TOOLBOX_KEY_PREFIX}:plugin-enabled`;
const ENV_REF_RE = /\$\{([A-Z_][A-Z0-9_]*)\}/g;

const pluginEnablementMapSchema = z.record(z.string(), z.boolean());

/**
 * Plugins with their own top-level Toolbox cards (GitHub and Sentry). They are
 * omitted from the generic Plugins list and use their dedicated setup checks.
 */
export const DEDICATED_TOOLBOX_PLUGINS: ReadonlySet<string> = new Set([
  "github",
  "sentry",
]);

const DEDICATED_REQUIRED_ENV: Record<string, readonly string[]> = {
  github: ["GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY", "GITHUB_INSTALLATION_ID"],
  sentry: ["SENTRY_READ_TOKEN", "SENTRY_WEBHOOK_SECRET"],
};

type EnablementApp = Pick<AppContext, "catalog" | "config" | "toolbox">;
type HydrationApp = Pick<
  AppContext,
  "catalog" | "config" | "state" | "toolbox"
>;

/** List the host env vars that a plugin manifest needs, without defaults. */
export function pluginEnvVarNames(manifest: PluginManifest): string[] {
  const names = new Set<string>();
  for (const [name, declaration] of Object.entries(manifest.envVars ?? {})) {
    if (declaration.default === undefined) names.add(name);
  }
  if (manifest.oauth) {
    names.add(manifest.oauth.clientIdEnv);
    names.add(manifest.oauth.clientSecretEnv);
  }
  if (manifest.mcp?.auth) names.add(manifest.mcp.auth.privateKeyEnv);
  if (manifest.mcp?.oauthClient) {
    names.add(manifest.mcp.oauthClient.clientIdEnv);
    names.add(manifest.mcp.oauthClient.clientSecretEnv);
  }
  for (const value of Object.values(manifest.mcp?.headers ?? {})) {
    for (const match of value.matchAll(ENV_REF_RE)) names.add(match[1]!);
  }
  return [...names].sort();
}

/**
 * List the env vars required for a plugin's core surface to work.
 *
 * Auth/header env vars referenced by `apiHeaders`, `oauth`, or `mcp` are
 * required; extra declared env vars such as optional webhook secrets stay
 * optional. A hosted MCP plugin with no auth/header env vars requires none.
 */
export function requiredPluginEnvVarNames(manifest: PluginManifest): string[] {
  const dedicated = DEDICATED_REQUIRED_ENV[manifest.name];
  if (dedicated) return [...dedicated].sort();

  const referenced = new Set<string>();
  for (const value of Object.values(manifest.apiHeaders ?? {})) {
    for (const match of value.matchAll(ENV_REF_RE)) referenced.add(match[1]!);
  }
  if (manifest.oauth) {
    referenced.add(manifest.oauth.clientIdEnv);
    referenced.add(manifest.oauth.clientSecretEnv);
  }
  if (manifest.mcp?.auth) referenced.add(manifest.mcp.auth.privateKeyEnv);
  if (manifest.mcp?.oauthClient) {
    referenced.add(manifest.mcp.oauthClient.clientIdEnv);
    referenced.add(manifest.mcp.oauthClient.clientSecretEnv);
  }
  for (const value of Object.values(manifest.mcp?.headers ?? {})) {
    for (const match of value.matchAll(ENV_REF_RE)) referenced.add(match[1]!);
  }
  if (referenced.size > 0) return [...referenced].sort();
  if (manifest.mcp) return [];
  return pluginEnvVarNames(manifest);
}

function isEnvConfigured(
  config: Pick<AppContext["config"], "pluginEnv">,
  name: string,
): boolean {
  return Boolean(config.pluginEnv[name]?.trim());
}

/** Read the saved plugin enablement overrides from Toolbox state. */
export async function readPluginEnablementOverrides(
  app: Pick<AppContext, "config" | "state">,
  options: { unreadable?: ToolboxUnreadable } = {},
): Promise<Record<string, boolean>> {
  return (
    (await readToolboxValue(
      app,
      PLUGIN_ENABLED_KEY,
      pluginEnablementMapSchema,
      options,
    )) ?? {}
  );
}

async function readConnectedServiceAccounts(
  app: Pick<AppContext, "catalog" | "config" | "state">,
): Promise<Set<string>> {
  const candidates = serviceAccountPlugins(app.catalog.getProviders());
  if (candidates.length === 0) return new Set();
  const statuses = await mapBounded(candidates, (plugin) =>
    getServiceAccountStatus(app, plugin),
  );
  return new Set(
    statuses
      .filter((status) => status.connected)
      .map((status) => status.provider),
  );
}

async function hydrateEnablementOnce(
  app: HydrationApp,
  options: { force?: boolean },
): Promise<void> {
  const now = Date.now();
  const current = app.toolbox.plugins;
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
  const [overrides, serviceAccountConnected] = await Promise.all([
    readPluginEnablementOverrides(app, { unreadable: "throw" }),
    readConnectedServiceAccounts(app),
  ]);
  app.toolbox.plugins = {
    checkedAtMs: now,
    overrides,
    serviceAccountConnected,
    revision,
  };
}

/**
 * Hydrate Admin plugin enablement overrides and connected service-account
 * status onto `app.toolbox.plugins`. One hydration runs at a time per app: a
 * plain call joins it, and a forced call runs after it, so no older read
 * overwrites a newer write.
 */
export async function hydrateToolboxPluginEnablement(
  app: HydrationApp,
  options: { force?: boolean } = {},
): Promise<void> {
  const running = app.toolbox.pluginsHydration;
  if (running && !options.force) return await running;
  const next = (running ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => hydrateEnablementOnce(app, options));
  app.toolbox.pluginsHydration = next;
  try {
    await next;
  } finally {
    if (app.toolbox.pluginsHydration === next) {
      app.toolbox.pluginsHydration = undefined;
    }
  }
}

/**
 * Merge explicit plugin enablement updates inside an existing Toolbox write
 * lock. `null` removes the override so the inferred default applies again.
 */
export async function writePluginEnablementOverrides(
  app: Pick<AppContext, "config" | "state">,
  updates: Record<string, boolean | null>,
): Promise<void> {
  const next = {
    ...(await readPluginEnablementOverrides(app, { unreadable: "throw" })),
  };
  for (const [name, enabled] of Object.entries(updates)) {
    if (enabled === null) {
      delete next[name];
    } else {
      next[name] = enabled;
    }
  }
  await writeToolboxValue(app, PLUGIN_ENABLED_KEY, next);
}

/** Persist one plugin's enabled state and re-hydrate this instance. */
export async function setPluginEnabled(
  app: HydrationApp,
  pluginName: string,
  enabled: boolean | null,
): Promise<void> {
  await withToolboxWrite(app, () =>
    writePluginEnablementOverrides(app, { [pluginName]: enabled }),
  );
  await hydrateToolboxPluginEnablement(app, { force: true });
}

/**
 * Return whether an installed plugin is enabled for runtime surfaces.
 *
 * Core feature registrations are always enabled. For app plugins: an explicit
 * Toolbox override wins; otherwise `defaultPluginsEnabled` (used by test/eval
 * harnesses) or inferred readiness (all required env vars set, or a connected
 * service account) decides.
 */
export function isPluginEnabled(
  app: EnablementApp,
  pluginName: string,
): boolean {
  if (isCoreRegistrationName(pluginName)) return true;

  const hydrated = app.toolbox.plugins;
  if (hydrated && Object.hasOwn(hydrated.overrides, pluginName)) {
    return hydrated.overrides[pluginName] === true;
  }
  if (app.toolbox.defaultPluginsEnabled) return true;
  if (hydrated?.serviceAccountConnected.has(pluginName)) return true;

  const definition = app.catalog.getDefinition(pluginName);
  if (!definition) return false;
  const required = requiredPluginEnvVarNames(definition.manifest);
  if (required.length === 0) return false;
  return required.every((name) => isEnvConfigured(app.config, name));
}

/** Return the installed catalog plugins that are currently enabled. */
export function enabledPluginProviders(app: EnablementApp): PluginDefinition[] {
  return app.catalog
    .getProviders()
    .filter((plugin) => isPluginEnabled(app, plugin.manifest.name));
}

/** Return whether `pluginName` has its own dedicated Toolbox section. */
export function isDedicatedToolboxPlugin(pluginName: string): boolean {
  return DEDICATED_TOOLBOX_PLUGINS.has(pluginName);
}
