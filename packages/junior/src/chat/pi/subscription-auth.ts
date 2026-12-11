/**
 * OAuth credential storage and refresh for direct pi-ai providers.
 *
 * Scopes are `user:<id>:<provider>` (personal) and `workspace:<provider>`
 * (admin-managed). Legacy unscoped keys are never read.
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

/** Options for one credential read: personal, workspace, or CLI overrides. */
export interface SubscriptionCredentialScope extends ModelAuthOverrides {
  /** The Junior User whose personal credential to use. */
  userId?: string | undefined;
  /** True to read the Admin-connected workspace credential. */
  workspace?: boolean | undefined;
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

function workspaceStateKey(provider: SubscriptionProviderId): string {
  return `${MODEL_AUTH_KEY_PREFIX}:workspace:${provider}`;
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

/** The lock of the workspace credential for one provider. */
export function workspaceCredentialLockKey(
  provider: SubscriptionProviderId,
): string {
  return `${workspaceStateKey(provider)}:lock`;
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

/** Return pi-ai's built-in OAuth handler for a subscription provider. */
export function getSubscriptionOAuthProvider(
  provider: SubscriptionProviderId,
): SubscriptionOAuthProvider {
  // Without the statically bundled flows, pi-ai falls back to a dynamic
  // `import("./anthropic.ts")` that Nitro `.mjs` bundles cannot resolve.
  // Registering overwrites one reference, so it is safe on every call.
  registerBunOAuthFlows();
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
interface StoredCredential {
  credential: SubscriptionOAuthCredential;
  stale: boolean;
}

interface StateCredentialTarget {
  stateKey: string;
  lockKey: string;
  provider: SubscriptionProviderId;
  label: string;
}

function userCredentialTarget(
  userId: string,
  provider: SubscriptionProviderId,
): StateCredentialTarget {
  return {
    stateKey: userStateKey(userId, provider),
    lockKey: credentialLockKey(userId, provider),
    provider,
    label: `personal "${provider}"`,
  };
}

function workspaceCredentialTarget(
  provider: SubscriptionProviderId,
): StateCredentialTarget {
  return {
    stateKey: workspaceStateKey(provider),
    lockKey: workspaceCredentialLockKey(provider),
    provider,
    label: `workspace "${provider}"`,
  };
}

async function readStoredCredential(
  app: ModelAuthApp,
  stateKey: string,
): Promise<StoredCredential | undefined> {
  const stored = await readEncryptedState(app, app.state, stateKey);
  if (!stored) {
    return undefined;
  }
  const parsed = subscriptionOAuthCredentialSchema.safeParse(stored.value);
  return parsed.success
    ? { credential: parsed.data, stale: stored.stale }
    : undefined;
}

async function readStateCredential(
  app: ModelAuthApp,
  stateKey: string,
): Promise<SubscriptionOAuthCredential | undefined> {
  return (await readStoredCredential(app, stateKey))?.credential;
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

// Run one write of a state credential under its lock, fenced right before
// the write. Waits out an in-flight refresh of the same credential.
async function withCredentialWriteLock(
  app: ModelAuthApp,
  target: StateCredentialTarget,
  write: () => Promise<void>,
): Promise<void> {
  const attempt = await withLock(
    app.state,
    target.lockKey,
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
      `The ${target.label} subscription is being refreshed. Try again.`,
    );
  }
}

async function writeStateCredential(
  app: ModelAuthApp,
  stateKey: string,
  credential: SubscriptionOAuthCredential,
): Promise<void> {
  const parsed = subscriptionOAuthCredentialSchema.parse(credential);
  const secrets = createEncryptedState(app, app.state);
  await secrets.set(stateKey, parsed, MODEL_AUTH_TTL_MS);
}

/** True when the User has a stored credential for the provider. */
export async function hasUserSubscriptionCredential(
  app: ModelAuthApp,
  userId: string,
  provider: SubscriptionProviderId,
): Promise<boolean> {
  return (
    (await readStateCredential(app, userStateKey(userId, provider))) !==
    undefined
  );
}

/** True when the workspace has a stored credential for the provider. */
export async function hasWorkspaceSubscriptionCredential(
  app: ModelAuthApp,
  provider: SubscriptionProviderId,
): Promise<boolean> {
  return (
    (await readStateCredential(app, workspaceStateKey(provider))) !== undefined
  );
}

/**
 * Save OAuth credentials. With `userId`, they go to that User's encrypted
 * state. With `workspace`, they go to workspace encrypted state. Otherwise
 * they go to the local CLI file.
 */
export async function saveSubscriptionCredential(
  app: ModelAuthApp | undefined,
  provider: SubscriptionProviderId,
  credential: SubscriptionOAuthCredential,
  options: {
    userId?: string | undefined;
    workspace?: boolean | undefined;
    modelAuthFile?: string;
  } = {},
): Promise<void> {
  const parsed = subscriptionOAuthCredentialSchema.parse(credential);
  if (options.userId || options.workspace) {
    if (!app) {
      throw new Error("Saving a stored credential needs app state.");
    }
    const target = options.userId
      ? userCredentialTarget(options.userId, provider)
      : workspaceCredentialTarget(provider);
    await withCredentialWriteLock(app, target, async () => {
      await writeStateCredential(app, target.stateKey, parsed);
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
 * Remove OAuth credentials. With `userId`, only that User's credential goes.
 * With `workspace`, only the workspace credential goes. Otherwise the local
 * CLI file entry goes.
 */
export async function deleteSubscriptionCredential(
  app: ModelAuthApp | undefined,
  provider: SubscriptionProviderId,
  options: {
    userId?: string | undefined;
    workspace?: boolean | undefined;
    modelAuthFile?: string;
  } = {},
): Promise<void> {
  if (options.userId || options.workspace) {
    if (!app) {
      throw new Error("Removing a stored credential needs app state.");
    }
    const target = options.userId
      ? userCredentialTarget(options.userId, provider)
      : workspaceCredentialTarget(provider);
    await withCredentialWriteLock(app, target, async () => {
      await app.state.delete(target.stateKey);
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
 * that User's credentials count. With `workspace`, only workspace credentials
 * count. Otherwise the env token and the local CLI file count.
 */
export async function listSubscriptionAuthStatus(
  app: ModelAuthApp | undefined,
  scope: SubscriptionCredentialScope = {},
): Promise<SubscriptionAuthStatus[]> {
  const { userId, workspace } = scope;
  if (userId || workspace) {
    if (!app) {
      throw new Error("Reading stored credentials needs app state.");
    }
    return await mapBounded(SUBSCRIPTION_PROVIDERS, async (provider) => {
      const stateKey = userId
        ? userStateKey(userId, provider)
        : workspaceStateKey(provider);
      const credential = await readStateCredential(app, stateKey);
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
  target: StateCredentialTarget,
): SubscriptionCredentialMissingError {
  return new SubscriptionCredentialMissingError(
    target.provider,
    `The ${target.label} subscription was disconnected.`,
  );
}

// Refresh, or move to the active encryption key, a stored credential under
// its lock. Every decision reads inside the lock, and the write happens only
// while the lock is held and the credential is unchanged: a disconnect or
// reconnect wins.
async function renewStateCredential(
  app: ModelAuthApp,
  target: StateCredentialTarget,
): Promise<SubscriptionOAuthCredential> {
  const attempt = await withLock(
    app.state,
    target.lockKey,
    async (lock) => {
      const latest = await readStoredCredential(app, target.stateKey);
      if (!latest) {
        throw disconnectedError(target);
      }
      const before = latest.credential;
      const next = isExpired(before)
        ? await refreshViaPiOAuth(target.provider, before)
        : before;
      if (next === before && !latest.stale) {
        return before;
      }
      await fenceLock(app.state, lock, MUTATION_LOCK_TTL_MS);
      const current = await readStateCredential(app, target.stateKey);
      if (!current) {
        throw disconnectedError(target);
      }
      if (!sameCredential(current, before)) {
        return current;
      }
      await writeStateCredential(app, target.stateKey, next);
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
  const latest = await readStateCredential(app, target.stateKey);
  if (!latest) {
    throw disconnectedError(target);
  }
  if (isExpired(latest)) {
    throw new Error(
      `Timed out waiting for "${target.provider}" OAuth token refresh. Try again.`,
    );
  }
  return latest;
}

async function resolveStateApiKey(
  app: ModelAuthApp,
  target: StateCredentialTarget,
): Promise<string> {
  const stored = await readStoredCredential(app, target.stateKey);
  if (!stored) {
    throw new SubscriptionCredentialMissingError(
      target.provider,
      `No ${target.label} subscription is connected.`,
    );
  }
  const credential =
    isExpired(stored.credential) || stored.stale
      ? await renewStateCredential(app, target)
      : stored.credential;
  return await credentialToApiKey(target.provider, credential);
}

/**
 * Resolve a live access token for a direct pi-ai OAuth subscription
 * provider, refreshing and saving rotated tokens when expired.
 *
 * With `userId`, only that User's credential applies. With `workspace`, only
 * the workspace credential applies. Without either, only the operator's env
 * token or the local CLI file applies: never legacy unscoped state.
 */
export async function resolveSubscriptionApiKey(
  app: ModelAuthApp | undefined,
  provider: SubscriptionProviderId,
  scope: SubscriptionCredentialScope = {},
): Promise<string> {
  if (scope.userId || scope.workspace) {
    if (!app) {
      throw new Error("Reading a stored credential needs app state.");
    }
    const target = scope.userId
      ? userCredentialTarget(scope.userId, provider)
      : workspaceCredentialTarget(provider);
    return await resolveStateApiKey(app, target);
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
