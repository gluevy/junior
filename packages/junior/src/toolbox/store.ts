/**
 * Encrypted Toolbox config: plugin env overrides, connected App metadata, and
 * Remote MCP connections that Admins set from the dashboard instead of the
 * deployment environment.
 */
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import {
  createEncryptedState,
  readEncryptedState,
} from "@/chat/encryption/state";
import { logWarn } from "@/chat/logging";
import { fenceLock, MUTATION_LOCK_TTL_MS, withLock } from "@/chat/state/locks";

/** Prefix of every Toolbox state key. */
export const TOOLBOX_KEY_PREFIX = "junior:toolbox";
const PLUGIN_ENV_KEY = `${TOOLBOX_KEY_PREFIX}:plugin-env`;
const REVISION_KEY = `${TOOLBOX_KEY_PREFIX}:rev`;
const WRITE_LOCK_KEY = `${TOOLBOX_KEY_PREFIX}:write`;
/** How long an instance trusts its hydration before it checks the revision. */
export const TOOLBOX_HYDRATION_TTL_MS = 10_000;

const ENV_NAME_PATTERN = /^[A-Z][A-Z0-9_]*$/;
// Core config reads these once at load, they control the host process, or
// they hold a core secret. A Toolbox override would not take effect, would
// break the deployment, or would let an Admin swap a core secret. A plugin
// manifest that declares one of these cannot unblock it.
const BLOCKED_ENV_NAMES = new Set([
  "AI_GATEWAY_API_KEY",
  "ANTHROPIC_API_KEY",
  "BETTER_AUTH_SECRET",
  "BETTER_AUTH_URL",
  "CI",
  "DATABASE_URL",
  // Dashboard Google sign-in. An Admin must not swap the sign-in client.
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "HOME",
  "HOST",
  "JUNIOR_ENCRYPTION_KEYS",
  "JUNIOR_SECRET",
  "KV_URL",
  "LANG",
  "NODE_ENV",
  "NODE_OPTIONS",
  "OPENAI_API_KEY",
  "PATH",
  "PORT",
  "REDIS_URL",
  "SENTRY_AUTH_TOKEN",
  "NEXT_PUBLIC_SENTRY_DSN",
  "SENTRY_DSN",
  "SHELL",
  "SLACK_APP_TOKEN",
  "SLACK_BOT_TOKEN",
  "SLACK_SIGNING_SECRET",
  "TEMP",
  "TMP",
  "TMPDIR",
  "TZ",
  "VERCEL_ENV",
  "VERCEL_OIDC_TOKEN",
  "VERCEL_URL",
]);
// Core and platform namespaces. An env var that an installed plugin manifest
// declares, such as `JUNIOR_VERCEL_TOKEN`, may still use one.
const BLOCKED_ENV_PREFIXES = [
  "AWS_",
  "JUNIOR_",
  "NODE_",
  "PG",
  "POSTGRES_",
  "SLACK_",
  "VERCEL_",
];

type ToolboxApp = Pick<AppContext, "config" | "state" | "toolbox">;

const pluginEnvMapSchema = z.record(z.string(), z.string());

/** Where a plugin env var value comes from. Never the value itself. */
export interface EnvVarStatus {
  name: string;
  configured: boolean;
  source: "toolbox" | "env" | "none";
}

/** A Toolbox setup step that the Admin can fix, with its HTTP status. */
export class ToolboxSetupError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "ToolboxSetupError";
    this.status = status;
  }
}

// Plugin hooks and SDKs that read `process.env` directly see Toolbox values
// only through this copy. Config reads go through `app.config.pluginEnv`.
// oxlint-disable-next-line node/no-process-env -- The Toolbox owns these keys.
const hostEnv = process.env;

/**
 * How a read treats a stored value that cannot be decrypted or parsed, such
 * as one from a removed `JUNIOR_ENCRYPTION_KEYS` key. `missing` reads it as
 * unset. `throw` stops a write that would replace it with an empty value.
 */
export type ToolboxUnreadable = "missing" | "throw";

/**
 * Save a stale value again with the active key, under the Toolbox write lock,
 * only while the store still holds that same stale value. A read runs outside
 * the lock, so a Disconnect or a save can land between its read and this
 * write; writing then would bring back the removed or replaced record. When a
 * write holds the lock, skip: it saves with the active key, or the next read
 * tries again.
 */
async function resaveStaleToolboxValue(
  app: Pick<AppContext, "config" | "state">,
  key: string,
  value: unknown,
): Promise<void> {
  try {
    await withLock(
      app.state,
      WRITE_LOCK_KEY,
      async (lock) => {
        const current = await readEncryptedState(app, app.state, key);
        if (!current?.stale || !isDeepStrictEqual(current.value, value)) return;
        await fenceLock(app.state, lock, MUTATION_LOCK_TTL_MS);
        await writeToolboxValue(app, key, value);
      },
      { ttlMs: MUTATION_LOCK_TTL_MS, waitMs: 0 },
    );
  } catch (error) {
    logWarn("toolbox.value.resave_skipped", {
      "app.toolbox.key": key,
      "exception.message":
        error instanceof Error ? error.message : String(error),
    });
  }
}

/** Read and validate one encrypted Toolbox value, resaving stale ones. */
export async function readToolboxValue<T>(
  app: Pick<AppContext, "config" | "state">,
  key: string,
  schema: z.ZodType<T>,
  options: { unreadable?: ToolboxUnreadable } = {},
): Promise<T | undefined> {
  const stored = await readEncryptedState(app, app.state, key);
  const parsed = stored ? schema.safeParse(stored.value) : undefined;
  if (stored && parsed?.success) {
    if (stored.stale) await resaveStaleToolboxValue(app, key, stored.value);
    return parsed.data;
  }
  // `readEncryptedState` reads an unreadable envelope as missing too.
  if (!stored) {
    const raw = await app.state.get<unknown>(key);
    if (raw === null || raw === undefined) return undefined;
  }
  logWarn("toolbox.value.unreadable", { "app.toolbox.key": key });
  if (options.unreadable === "throw") {
    throw new ToolboxSetupError(
      "Saved Toolbox settings cannot be read with the configured JUNIOR_ENCRYPTION_KEYS. Restore the key that saved them before you change them.",
      409,
    );
  }
  return undefined;
}

/**
 * Save one encrypted Toolbox value with no expiry. Call inside
 * `withToolboxWrite`. Only short-lived setup sessions expire.
 */
export async function writeToolboxValue(
  app: Pick<AppContext, "config" | "state">,
  key: string,
  value: unknown,
): Promise<void> {
  await createEncryptedState(app, app.state).set(key, value);
}

/** Read the shared Toolbox revision. Every Toolbox write changes it. */
export async function readToolboxRevision(
  app: Pick<AppContext, "state">,
): Promise<string | null> {
  return (await app.state.get<string>(REVISION_KEY)) ?? null;
}

async function bumpRevision(app: ToolboxApp): Promise<void> {
  await app.state.set(REVISION_KEY, `${Date.now()}:${randomUUID()}`);
  invalidateToolboxHydration(app);
}

/** Run one Toolbox write under the install-wide Toolbox lock. */
export async function withToolboxWrite<T>(
  app: ToolboxApp,
  run: () => Promise<T>,
): Promise<T> {
  const attempt = await withLock(app.state, WRITE_LOCK_KEY, run, {
    ttlMs: MUTATION_LOCK_TTL_MS,
    waitMs: MUTATION_LOCK_TTL_MS,
  });
  if (!attempt.acquired) {
    throw new ToolboxSetupError(
      "Another Toolbox change is in progress. Try again.",
      409,
    );
  }
  await bumpRevision(app);
  return attempt.value;
}

/**
 * Throw unless `name` is a plugin env var that the Toolbox may set.
 * `allowedNames` lists the env vars that installed plugin manifests declare.
 * They may use a blocked prefix, but never a blocked name.
 */
export function assertToolboxEnvName(
  name: string,
  allowedNames?: ReadonlySet<string>,
): void {
  if (!ENV_NAME_PATTERN.test(name)) {
    throw new ToolboxSetupError(
      `Env var name "${name}" must use uppercase letters, digits, and underscores.`,
    );
  }
  const blockedPrefix =
    !allowedNames?.has(name) &&
    BLOCKED_ENV_PREFIXES.some((prefix) => name.startsWith(prefix));
  if (BLOCKED_ENV_NAMES.has(name) || blockedPrefix) {
    throw new ToolboxSetupError(
      `Env var "${name}" is core or system config. Set it in the deployment environment.`,
    );
  }
}

/** Read the stored Toolbox plugin env overrides. Values are secrets. */
export async function readPluginEnvOverrides(
  app: ToolboxApp,
  options: { unreadable?: ToolboxUnreadable } = {},
): Promise<Record<string, string>> {
  return (
    (await readToolboxValue(
      app,
      PLUGIN_ENV_KEY,
      pluginEnvMapSchema,
      options,
    )) ?? {}
  );
}

function restore(
  target: Record<string, string | undefined>,
  baseline: Map<string, string | undefined>,
  key: string,
): void {
  const original = baseline.get(key);
  if (original === undefined) {
    delete target[key];
  } else {
    target[key] = original;
  }
}

function applyOverrides(app: ToolboxApp, values: Record<string, string>): void {
  // The keys of the latest hydration, read now, not before the store read.
  const previous = app.toolbox.env?.keys ?? new Set<string>();
  const { pluginEnvBaselines, processEnvBaseline } = app.toolbox;
  const pluginEnv = app.config.pluginEnv;
  let pluginBaseline = pluginEnvBaselines.get(pluginEnv);
  if (!pluginBaseline) {
    pluginBaseline = new Map();
    pluginEnvBaselines.set(pluginEnv, pluginBaseline);
  }
  for (const key of previous) {
    if (key in values) continue;
    if (processEnvBaseline.has(key)) {
      restore(hostEnv, processEnvBaseline, key);
    }
    if (pluginBaseline.has(key)) restore(pluginEnv, pluginBaseline, key);
  }
  for (const [key, value] of Object.entries(values)) {
    if (!pluginBaseline.has(key)) {
      // A config loaded after an earlier hydration copied the Toolbox value
      // from `process.env`, so its baseline is the deployment value.
      const loadedFromHydratedEnv =
        processEnvBaseline.has(key) && pluginEnv[key] === hostEnv[key];
      pluginBaseline.set(
        key,
        loadedFromHydratedEnv ? processEnvBaseline.get(key) : pluginEnv[key],
      );
    }
    if (!processEnvBaseline.has(key)) {
      processEnvBaseline.set(key, hostEnv[key]);
    }
    hostEnv[key] = value;
    pluginEnv[key] = value;
  }
}

async function hydrateOnce(
  app: ToolboxApp,
  options: { force?: boolean },
): Promise<void> {
  const now = Date.now();
  const current = app.toolbox.env;
  const samePluginEnv = current?.pluginEnv === app.config.pluginEnv;
  if (
    current &&
    samePluginEnv &&
    !options.force &&
    now - current.checkedAtMs < TOOLBOX_HYDRATION_TTL_MS
  ) {
    return;
  }
  const revision = await readToolboxRevision(app);
  if (
    current &&
    samePluginEnv &&
    !options.force &&
    current.revision === revision
  ) {
    current.checkedAtMs = now;
    return;
  }
  const values = await readPluginEnvOverrides(app);
  applyOverrides(app, values);
  app.toolbox.env = {
    checkedAtMs: now,
    keys: new Set(Object.keys(values)),
    pluginEnv: app.config.pluginEnv,
    revision,
  };
}

/**
 * Copy the stored Toolbox env overrides into `app.config.pluginEnv` and
 * `process.env`. An instance rereads them after a short TTL when the shared
 * revision changed, so every serverless instance sees an Admin's change.
 * A removed override restores the deployment value, or unsets the var.
 *
 * One hydration runs at a time per app. A plain call joins the running one.
 * A forced call runs after it, so it reads the store after the write that
 * forced it, and no older read can apply over it.
 */
export async function hydrateToolboxPluginEnv(
  app: ToolboxApp,
  options: { force?: boolean } = {},
): Promise<void> {
  const running = app.toolbox.envHydration;
  if (running && !options.force) return await running;
  const next = (running ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => hydrateOnce(app, options));
  app.toolbox.envHydration = next;
  try {
    await next;
  } finally {
    if (app.toolbox.envHydration === next) app.toolbox.envHydration = undefined;
  }
}

/** Make the next hydration reread the stored env, MCP, and Slack values. */
export function invalidateToolboxHydration(app: ToolboxApp): void {
  const { env, mcp, slack } = app.toolbox;
  for (const current of [env, mcp]) {
    if (!current) continue;
    current.checkedAtMs = 0;
    current.revision = null;
  }
  if (slack) slack.checkedAtMs = 0;
}

/** Report whether each env var is set, and by whom, without its value. */
export async function getEnvVarStatuses(
  app: ToolboxApp,
  names: readonly string[],
): Promise<EnvVarStatus[]> {
  await hydrateToolboxPluginEnv(app);
  const toolboxKeys = app.toolbox.env?.keys ?? new Set<string>();
  return [...new Set(names)].map((name) => {
    const configured = Boolean(
      app.config.pluginEnv[name]?.trim() || hostEnv[name]?.trim(),
    );
    const source = toolboxKeys.has(name)
      ? "toolbox"
      : configured
        ? "env"
        : "none";
    return { name, configured, source };
  });
}

/**
 * Merge env override updates into the stored map. `null` or an empty value
 * removes the override. Call inside `withToolboxWrite`, after the names
 * passed `assertToolboxEnvName`, then hydrate with `force`.
 */
export async function writePluginEnvOverrides(
  app: ToolboxApp,
  updates: Record<string, string | null>,
): Promise<void> {
  const next = {
    ...(await readPluginEnvOverrides(app, { unreadable: "throw" })),
  };
  for (const [name, value] of Object.entries(updates)) {
    if (value === null || value.trim() === "") {
      delete next[name];
    } else {
      next[name] = value;
    }
  }
  await writeToolboxValue(app, PLUGIN_ENV_KEY, next);
}

/**
 * Set or clear Toolbox plugin env overrides. `null` or an empty value removes
 * the override, so the deployment env var applies again. `allowedNames` lists
 * the plugin-declared env vars that may use a blocked prefix.
 */
export async function setPluginEnvOverrides(
  app: ToolboxApp,
  updates: Record<string, string | null>,
  options: { allowedNames?: ReadonlySet<string> } = {},
): Promise<EnvVarStatus[]> {
  const names = Object.keys(updates);
  for (const name of names) assertToolboxEnvName(name, options.allowedNames);
  await withToolboxWrite(app, () => writePluginEnvOverrides(app, updates));
  await hydrateToolboxPluginEnv(app, { force: true });
  return await getEnvVarStatuses(app, names);
}
