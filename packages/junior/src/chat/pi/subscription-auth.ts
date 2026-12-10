/**
 * OAuth credential storage and refresh for direct pi-ai providers.
 *
 * A personal subscription belongs to one Junior User. Runtime turns read only
 * the credential of the User whose turn it is. Without a User, only the
 * operator's env token or the local CLI file applies. The deployment-wide
 * state keys from before per-user storage are legacy and never run a turn.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import {
  createEncryptedState,
  readEncryptedState,
} from "@/chat/encryption/state";
import { toOptionalTrimmed } from "@/chat/optional-string";
import {
  SUBSCRIPTION_PROVIDERS,
  type SubscriptionProviderId,
} from "@/chat/pi/gateway-models";
import { fenceLock, MUTATION_LOCK_TTL_MS, withLock } from "@/chat/state/locks";
import { mapBounded } from "@/fan-out";

/** Prefix of every model subscription state key. */
export const MODEL_AUTH_KEY_PREFIX = "junior:model-auth";
/** TTL of stored credentials; each refresh or save renews it. */
export const MODEL_AUTH_TTL_MS = 365 * 24 * 60 * 60 * 1000;
const REFRESH_SKEW_MS = 2 * 60 * 1000;
const REFRESH_TIMEOUT_MS = 30_000;
// A save or disconnect waits out an in-flight refresh, which holds the same
// lock for up to its HTTP timeout.
const CREDENTIAL_WRITE_WAIT_MS = REFRESH_TIMEOUT_MS + MUTATION_LOCK_TTL_MS;
const userIdSchema = z.string().regex(/^[^\s:]+$/);

export const subscriptionOAuthCredentialSchema = z.object({
  type: z.literal("oauth"),
  access: z.string().min(1),
  refresh: z.string().min(1),
  expires: z.number(),
  accountId: z.string().min(1).optional(),
});

export type SubscriptionOAuthCredential = z.infer<
  typeof subscriptionOAuthCredentialSchema
>;

const localCredentialFileSchema = z.record(
  z.string(),
  subscriptionOAuthCredentialSchema,
);

type ModelAuthApp = Pick<AppContext, "config" | "state">;

export interface ModelAuthOverrides {
  anthropicOAuthToken?: string | undefined;
  openaiCodexOAuthToken?: string | undefined;
  modelAuthFile?: string | undefined;
}

/** Options for one credential read: the owning User, or CLI overrides. */
export interface SubscriptionCredentialScope extends ModelAuthOverrides {
  /** The Junior User whose personal credential to use. */
  userId?: string | undefined;
}

/** Thrown when a turn needs a credential that is not stored. */
export class SubscriptionCredentialMissingError extends Error {
  readonly provider: SubscriptionProviderId;

  constructor(provider: SubscriptionProviderId, message: string) {
    super(message);
    this.name = "SubscriptionCredentialMissingError";
    this.provider = provider;
  }
}

/** Return the state key prefix of one User's model subscription data. */
export function userModelAuthKeyPrefix(userId: string): string {
  return `${MODEL_AUTH_KEY_PREFIX}:user:${userIdSchema.parse(userId)}`;
}

function userStateKey(userId: string, provider: SubscriptionProviderId) {
  return `${userModelAuthKeyPrefix(userId)}:${provider}`;
}

/**
 * The lock of one User's credential for one provider. Save, disconnect, and
 * refresh all hold it, so a refresh never undoes a disconnect or overwrites
 * a reconnect.
 */
export function credentialLockKey(
  userId: string,
  provider: SubscriptionProviderId,
): string {
  return `${userStateKey(userId, provider)}:lock`;
}

function getEnvToken(
  provider: SubscriptionProviderId,
  app: ModelAuthApp | undefined,
  overrides?: ModelAuthOverrides,
): string | undefined {
  if (provider === "anthropic") {
    return toOptionalTrimmed(
      overrides?.anthropicOAuthToken ??
        app?.config.aiGateway.anthropicOAuthToken,
    );
  }
  return toOptionalTrimmed(
    overrides?.openaiCodexOAuthToken ??
      app?.config.aiGateway.openaiCodexOAuthToken,
  );
}

/** Return the local fallback credential file path for CLI/dev usage. */
export function getLocalModelAuthFilePath(overridePath?: string): string {
  const trimmed = toOptionalTrimmed(overridePath);
  if (trimmed) {
    return trimmed;
  }
  return path.join(os.homedir(), ".config", "junior", "model-auth.json");
}

function resolveFilePath(
  app: ModelAuthApp | undefined,
  overrides?: ModelAuthOverrides,
): string {
  return getLocalModelAuthFilePath(
    overrides?.modelAuthFile ?? app?.config.aiGateway.modelAuthFile,
  );
}

export type SubscriptionOAuthProvider = NonNullable<
  NonNullable<ReturnType<typeof anthropicProvider>["auth"]>["oauth"]
>;

let bundledOAuthFlowsRegistered = false;

/**
 * Register pi-ai's statically-bundled OAuth flows before calling any lazy
 * provider auth hook. Without this, pi-ai falls back to a variable dynamic
 * `import("./anthropic.ts")` that Nitro/Rolldown `.mjs` bundles cannot resolve.
 */
function ensureBundledOAuthFlowsRegistered(): void {
  if (bundledOAuthFlowsRegistered) {
    return;
  }
  registerBunOAuthFlows();
  bundledOAuthFlowsRegistered = true;
}

/** Return pi-ai's built-in OAuth handler for a subscription provider. */
export function getSubscriptionOAuthProvider(
  provider: SubscriptionProviderId,
): SubscriptionOAuthProvider {
  ensureBundledOAuthFlowsRegistered();
  const oauth =
    provider === "anthropic"
      ? anthropicProvider().auth?.oauth
      : openaiCodexProvider().auth?.oauth;
  if (!oauth) {
    throw new Error(`Provider "${provider}" has no OAuth configuration.`);
  }
  return oauth;
}

function isExpired(credential: SubscriptionOAuthCredential): boolean {
  return credential.expires <= Date.now() + REFRESH_SKEW_MS;
}

function readLocalFileMap(
  filePath: string,
): Record<string, SubscriptionOAuthCredential> {
  if (!fs.existsSync(filePath)) {
    return {};
  }
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = localCredentialFileSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

function writeLocalFileMap(
  filePath: string,
  entries: Record<string, SubscriptionOAuthCredential>,
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(filePath, `${JSON.stringify(entries, null, 2)}\n`, {
    mode: 0o600,
  });
}

function readLocalCredential(
  filePath: string,
  provider: SubscriptionProviderId,
): SubscriptionOAuthCredential | undefined {
  return readLocalFileMap(filePath)[provider];
}

function writeLocalCredential(
  filePath: string,
  provider: SubscriptionProviderId,
  credential: SubscriptionOAuthCredential,
): void {
  const entries = readLocalFileMap(filePath);
  entries[provider] = subscriptionOAuthCredentialSchema.parse(credential);
  writeLocalFileMap(filePath, entries);
}

function deleteLocalCredential(
  filePath: string,
  provider: SubscriptionProviderId,
): void {
  const entries = readLocalFileMap(filePath);
  if (!(provider in entries)) {
    return;
  }
  delete entries[provider];
  writeLocalFileMap(filePath, entries);
}

/** One stored credential, and whether its encryption key is stale. */
interface StoredUserCredential {
  credential: SubscriptionOAuthCredential;
  stale: boolean;
}

async function readStoredUserCredential(
  app: ModelAuthApp,
  userId: string,
  provider: SubscriptionProviderId,
): Promise<StoredUserCredential | undefined> {
  const stored = await readEncryptedState(
    app,
    app.state,
    userStateKey(userId, provider),
  );
  if (!stored) {
    return undefined;
  }
  const parsed = subscriptionOAuthCredentialSchema.safeParse(stored.value);
  return parsed.success
    ? { credential: parsed.data, stale: stored.stale }
    : undefined;
}

async function readUserCredential(
  app: ModelAuthApp,
  userId: string,
  provider: SubscriptionProviderId,
): Promise<SubscriptionOAuthCredential | undefined> {
  return (await readStoredUserCredential(app, userId, provider))?.credential;
}

function sameCredential(
  a: SubscriptionOAuthCredential,
  b: SubscriptionOAuthCredential,
): boolean {
  return (
    a.access === b.access &&
    a.refresh === b.refresh &&
    a.expires === b.expires &&
    a.accountId === b.accountId
  );
}

// Run one write of a User's credential under its lock, fenced right before
// the write. Waits out an in-flight refresh of the same credential.
async function withCredentialWriteLock(
  app: ModelAuthApp,
  userId: string,
  provider: SubscriptionProviderId,
  write: () => Promise<void>,
): Promise<void> {
  const attempt = await withLock(
    app.state,
    credentialLockKey(userId, provider),
    async (lock) => {
      await fenceLock(app.state, lock, MUTATION_LOCK_TTL_MS);
      await write();
    },
    {
      ttlMs: MUTATION_LOCK_TTL_MS,
      waitMs: CREDENTIAL_WRITE_WAIT_MS,
      keepAlive: true,
    },
  );
  if (!attempt.acquired) {
    throw new Error(
      `Your "${provider}" subscription is being refreshed. Try again.`,
    );
  }
}

async function writeUserCredential(
  app: ModelAuthApp,
  userId: string,
  provider: SubscriptionProviderId,
  credential: SubscriptionOAuthCredential,
): Promise<void> {
  const parsed = subscriptionOAuthCredentialSchema.parse(credential);
  const secrets = createEncryptedState(app, app.state);
  await secrets.set(userStateKey(userId, provider), parsed, MODEL_AUTH_TTL_MS);
}

/** True when the User has a stored credential for the provider. */
export async function hasUserSubscriptionCredential(
  app: ModelAuthApp,
  userId: string,
  provider: SubscriptionProviderId,
): Promise<boolean> {
  return (await readUserCredential(app, userId, provider)) !== undefined;
}

/**
 * Save OAuth credentials. With `userId`, they go to that User's encrypted
 * state only. Without one, they go to the local CLI file only.
 */
export async function saveSubscriptionCredential(
  app: ModelAuthApp | undefined,
  provider: SubscriptionProviderId,
  credential: SubscriptionOAuthCredential,
  options: { userId?: string | undefined; modelAuthFile?: string } = {},
): Promise<void> {
  const parsed = subscriptionOAuthCredentialSchema.parse(credential);
  if (options.userId) {
    if (!app) {
      throw new Error("Saving a personal credential needs app state.");
    }
    const { userId } = options;
    await withCredentialWriteLock(app, userId, provider, async () => {
      await writeUserCredential(app, userId, provider, parsed);
    });
    return;
  }
  writeLocalCredential(
    resolveFilePath(app, { modelAuthFile: options.modelAuthFile }),
    provider,
    parsed,
  );
}

/**
 * Remove OAuth credentials. With `userId`, only that User's stored
 * credential goes. Without one, only the local CLI file entry goes.
 */
export async function deleteSubscriptionCredential(
  app: ModelAuthApp | undefined,
  provider: SubscriptionProviderId,
  options: { userId?: string | undefined; modelAuthFile?: string } = {},
): Promise<void> {
  if (options.userId) {
    if (!app) {
      throw new Error("Removing a personal credential needs app state.");
    }
    const { userId } = options;
    await withCredentialWriteLock(app, userId, provider, async () => {
      await app.state.delete(userStateKey(userId, provider));
    });
    return;
  }
  deleteLocalCredential(
    resolveFilePath(app, { modelAuthFile: options.modelAuthFile }),
    provider,
  );
}

export interface SubscriptionAuthStatus {
  provider: SubscriptionProviderId;
  source: "env" | "state" | "file" | "none";
  expiresAt?: number;
  expired?: boolean;
  accountId?: string;
}

function statusFromCredential(
  provider: SubscriptionProviderId,
  source: "state" | "file",
  credential: SubscriptionOAuthCredential,
): SubscriptionAuthStatus {
  const status: SubscriptionAuthStatus = {
    provider,
    source,
    expiresAt: credential.expires,
    expired: isExpired(credential),
  };
  if (credential.accountId) {
    status.accountId = credential.accountId;
  }
  return status;
}

/**
 * Inspect subscription credentials for every provider. With `userId`, only
 * that User's stored credentials count. Without one, the env token and the
 * local CLI file count.
 */
export async function listSubscriptionAuthStatus(
  app: ModelAuthApp | undefined,
  scope: SubscriptionCredentialScope = {},
): Promise<SubscriptionAuthStatus[]> {
  const { userId } = scope;
  if (userId) {
    if (!app) {
      throw new Error("Reading personal credentials needs app state.");
    }
    return await mapBounded(SUBSCRIPTION_PROVIDERS, async (provider) => {
      const credential = await readUserCredential(app, userId, provider);
      return credential
        ? statusFromCredential(provider, "state", credential)
        : { provider, source: "none" as const };
    });
  }
  const filePath = resolveFilePath(app, scope);
  return SUBSCRIPTION_PROVIDERS.map((provider): SubscriptionAuthStatus => {
    if (getEnvToken(provider, app, scope)) {
      return { provider, source: "env", expired: false };
    }
    const localCred = readLocalCredential(filePath, provider);
    return localCred
      ? statusFromCredential(provider, "file", localCred)
      : { provider, source: "none" };
  });
}

async function refreshViaPiOAuth(
  provider: SubscriptionProviderId,
  credential: SubscriptionOAuthCredential,
): Promise<SubscriptionOAuthCredential> {
  const oauth = getSubscriptionOAuthProvider(provider);
  const refreshed = await oauth.refresh(
    credential,
    AbortSignal.timeout(REFRESH_TIMEOUT_MS),
  );
  return subscriptionOAuthCredentialSchema.parse(refreshed);
}

async function credentialToApiKey(
  provider: SubscriptionProviderId,
  credential: SubscriptionOAuthCredential,
): Promise<string> {
  const oauth = getSubscriptionOAuthProvider(provider);
  const resolved = await oauth.toAuth(credential);
  const token = toOptionalTrimmed(resolved.apiKey);
  if (!token) {
    throw new Error(
      `OAuth provider "${provider}" did not return an access token.`,
    );
  }
  return token;
}

function disconnectedError(
  provider: SubscriptionProviderId,
): SubscriptionCredentialMissingError {
  return new SubscriptionCredentialMissingError(
    provider,
    `The personal "${provider}" subscription was disconnected.`,
  );
}

// Refresh, or move to the active encryption key, the stored credential
// under its lock. Every decision reads the credential inside the lock, and
// the write happens only while the lock is held and the credential is
// still the one that was refreshed: a disconnect or reconnect wins.
async function renewUserCredential(
  app: ModelAuthApp,
  userId: string,
  provider: SubscriptionProviderId,
): Promise<SubscriptionOAuthCredential> {
  const attempt = await withLock(
    app.state,
    credentialLockKey(userId, provider),
    async (lock) => {
      const latest = await readStoredUserCredential(app, userId, provider);
      if (!latest) {
        throw disconnectedError(provider);
      }
      const before = latest.credential;
      const next = isExpired(before)
        ? await refreshViaPiOAuth(provider, before)
        : before;
      if (next === before && !latest.stale) {
        return before;
      }
      await fenceLock(app.state, lock, MUTATION_LOCK_TTL_MS);
      const current = await readUserCredential(app, userId, provider);
      if (!current) {
        throw disconnectedError(provider);
      }
      if (!sameCredential(current, before)) {
        return current;
      }
      await writeUserCredential(app, userId, provider, next);
      return next;
    },
    {
      ttlMs: MUTATION_LOCK_TTL_MS,
      waitMs: CREDENTIAL_WRITE_WAIT_MS,
      keepAlive: true,
    },
  );
  if (attempt.acquired) {
    return attempt.value;
  }
  // Another request held the lock past the wait budget. Use a fresh token it
  // saved, or fail retryably rather than handing out an expired token.
  const latest = await readUserCredential(app, userId, provider);
  if (!latest) {
    throw disconnectedError(provider);
  }
  if (isExpired(latest)) {
    throw new Error(
      `Timed out waiting for "${provider}" OAuth token refresh. Try again.`,
    );
  }
  return latest;
}

async function resolveUserApiKey(
  app: ModelAuthApp,
  userId: string,
  provider: SubscriptionProviderId,
): Promise<string> {
  const stored = await readStoredUserCredential(app, userId, provider);
  if (!stored) {
    throw new SubscriptionCredentialMissingError(
      provider,
      `No personal "${provider}" subscription is connected for this user.`,
    );
  }
  const credential =
    isExpired(stored.credential) || stored.stale
      ? await renewUserCredential(app, userId, provider)
      : stored.credential;
  return await credentialToApiKey(provider, credential);
}

/**
 * Resolve a live access token for a direct pi-ai OAuth subscription
 * provider, refreshing and saving rotated tokens when expired.
 *
 * With `userId`, only that User's stored credential applies. Without one,
 * only the operator's env token or the local CLI file applies: never
 * another User's credential or a legacy deployment-wide credential.
 */
export async function resolveSubscriptionApiKey(
  app: ModelAuthApp | undefined,
  provider: SubscriptionProviderId,
  scope: SubscriptionCredentialScope = {},
): Promise<string> {
  if (scope.userId) {
    if (!app) {
      throw new Error("Reading a personal credential needs app state.");
    }
    return await resolveUserApiKey(app, scope.userId, provider);
  }
  const envToken = getEnvToken(provider, app, scope);
  if (envToken) {
    return envToken;
  }
  const filePath = resolveFilePath(app, scope);
  const localCred = readLocalCredential(filePath, provider);
  if (!localCred) {
    throw new SubscriptionCredentialMissingError(
      provider,
      `No "${provider}" subscription credential applies to this request. Personal subscriptions run only for their owner's turns; for local use, run \`junior model-auth login ${provider}\`.`,
    );
  }
  if (!isExpired(localCred)) {
    return await credentialToApiKey(provider, localCred);
  }
  const refreshed = await refreshViaPiOAuth(provider, localCred);
  try {
    writeLocalCredential(filePath, provider, refreshed);
  } catch {
    // Ignore write failures on read-only filesystems.
  }
  return await credentialToApiKey(provider, refreshed);
}
