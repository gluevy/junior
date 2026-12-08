/** OAuth credential storage and refresh for direct pi-ai providers. */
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
  findGatewayModel,
  resolveGatewayModel,
  SUBSCRIPTION_PROVIDERS,
  type SubscriptionProviderId,
} from "@/chat/pi/gateway-models";
import { MUTATION_LOCK_TTL_MS, withLock } from "@/chat/state/locks";
import { mapBounded } from "@/fan-out";

const STATE_KEY_PREFIX = "junior:model-auth";
const ACTIVE_MODEL_OVERRIDE_KEY = `${STATE_KEY_PREFIX}:active_model`;
const LONG_LIVED_TTL_MS = 365 * 24 * 60 * 60 * 1000;
const REFRESH_SKEW_MS = 2 * 60 * 1000;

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

function stateKey(provider: SubscriptionProviderId): string {
  return `${STATE_KEY_PREFIX}:${provider}`;
}

function refreshLockKey(provider: SubscriptionProviderId): string {
  return `${stateKey(provider)}:refresh`;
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

async function readStateCredential(
  app: ModelAuthApp,
  provider: SubscriptionProviderId,
): Promise<SubscriptionOAuthCredential | undefined> {
  const stored = await readEncryptedState(app, app.state, stateKey(provider));
  if (!stored) {
    return undefined;
  }
  return subscriptionOAuthCredentialSchema.parse(stored.value);
}

async function writeStateCredential(
  app: ModelAuthApp,
  provider: SubscriptionProviderId,
  credential: SubscriptionOAuthCredential,
): Promise<void> {
  const parsed = subscriptionOAuthCredentialSchema.parse(credential);
  const secrets = createEncryptedState(app, app.state);
  await secrets.set(stateKey(provider), parsed, LONG_LIVED_TTL_MS);
}

/** Save OAuth credentials to encrypted state and optional local CLI file. */
export async function saveSubscriptionCredential(
  app: ModelAuthApp | undefined,
  provider: SubscriptionProviderId,
  credential: SubscriptionOAuthCredential,
  options: { saveLocal?: boolean; modelAuthFile?: string | undefined } = {},
): Promise<void> {
  const parsed = subscriptionOAuthCredentialSchema.parse(credential);
  if (app) {
    await writeStateCredential(app, provider, parsed);
  }
  if (options.saveLocal ?? true) {
    const filePath = resolveFilePath(app, {
      modelAuthFile: options.modelAuthFile,
    });
    writeLocalCredential(filePath, provider, parsed);
  }
}

/** Remove stored OAuth credentials from state and local CLI file. */
export async function deleteSubscriptionCredential(
  app: ModelAuthApp | undefined,
  provider: SubscriptionProviderId,
  options: { modelAuthFile?: string | undefined } = {},
): Promise<void> {
  if (app) {
    await app.state.delete(stateKey(provider));
  }
  const filePath = resolveFilePath(app, {
    modelAuthFile: options.modelAuthFile,
  });
  deleteLocalCredential(filePath, provider);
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

/** Inspect configured OAuth subscription credentials across all providers. */
export async function listSubscriptionAuthStatus(
  app: ModelAuthApp | undefined,
  overrides?: ModelAuthOverrides,
): Promise<SubscriptionAuthStatus[]> {
  const filePath = resolveFilePath(app, overrides);
  return await mapBounded(
    SUBSCRIPTION_PROVIDERS,
    async (provider): Promise<SubscriptionAuthStatus> => {
      const envToken = getEnvToken(provider, app, overrides);
      if (envToken) {
        return { provider, source: "env", expired: false };
      }
      const stateCred = app
        ? await readStateCredential(app, provider).catch(() => undefined)
        : undefined;
      if (stateCred) {
        return statusFromCredential(provider, "state", stateCred);
      }
      const localCred = readLocalCredential(filePath, provider);
      if (localCred) {
        return statusFromCredential(provider, "file", localCred);
      }
      return { provider, source: "none" };
    },
  );
}

async function refreshViaPiOAuth(
  provider: SubscriptionProviderId,
  credential: SubscriptionOAuthCredential,
): Promise<SubscriptionOAuthCredential> {
  const oauth = getSubscriptionOAuthProvider(provider);
  const refreshed = await oauth.refresh(
    credential,
    AbortSignal.timeout(30_000),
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

/**
 * Resolve a live access token for a direct pi-ai OAuth subscription provider,
 * refreshing and persisting rotated tokens when expired.
 */
export async function resolveSubscriptionApiKey(
  app: ModelAuthApp | undefined,
  provider: SubscriptionProviderId,
  overrides?: ModelAuthOverrides,
): Promise<string> {
  const envToken = getEnvToken(provider, app, overrides);
  if (envToken) {
    return envToken;
  }

  const filePath = resolveFilePath(app, overrides);

  if (app) {
    const stateCred = await readStateCredential(app, provider);
    if (stateCred) {
      if (!isExpired(stateCred)) {
        return await credentialToApiKey(provider, stateCred);
      }
      const attempt = await withLock(
        app.state,
        refreshLockKey(provider),
        async () => {
          const latest = await readStateCredential(app, provider);
          if (latest && !isExpired(latest)) {
            return latest;
          }
          const next = await refreshViaPiOAuth(provider, latest ?? stateCred);
          await writeStateCredential(app, provider, next);
          try {
            if (readLocalCredential(filePath, provider)) {
              writeLocalCredential(filePath, provider, next);
            }
          } catch {
            // Read-only serverless filesystems skip local file write-back.
          }
          return next;
        },
        { ttlMs: MUTATION_LOCK_TTL_MS },
      );
      const refreshed = attempt.acquired
        ? attempt.value
        : ((await readStateCredential(app, provider)) ?? stateCred);
      return await credentialToApiKey(provider, refreshed);
    }
  }

  const localCred = readLocalCredential(filePath, provider);
  if (localCred) {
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

  throw new Error(
    `No OAuth subscription credentials found for "${provider}". Run \`junior model-auth login ${provider}\` to authenticate.`,
  );
}

/** Read the admin-configured active agent model override from state. */
export async function readActiveModelOverride(
  app: Pick<AppContext, "state">,
): Promise<string | null> {
  const stored = await app.state
    .get<string>(ACTIVE_MODEL_OVERRIDE_KEY)
    .catch(() => null);
  const trimmed = typeof stored === "string" ? stored.trim() : "";
  if (!trimmed || !findGatewayModel(trimmed)) {
    return null;
  }
  return trimmed;
}

/** Save or clear the admin-configured active agent model override. */
export async function saveActiveModelOverride(
  app: Pick<AppContext, "state">,
  modelId: string | null,
): Promise<string | null> {
  const trimmed = modelId?.trim() || null;
  if (!trimmed) {
    await app.state.delete(ACTIVE_MODEL_OVERRIDE_KEY);
    return null;
  }
  resolveGatewayModel(trimmed);
  await app.state.set(ACTIVE_MODEL_OVERRIDE_KEY, trimmed, LONG_LIVED_TTL_MS);
  return trimmed;
}
