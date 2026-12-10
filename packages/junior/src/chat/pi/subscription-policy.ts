/**
 * Workspace policy for personal model subscriptions, each User's preferred
 * subscription model, and cleanup of legacy deployment-wide credentials.
 */
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import {
  findGatewayModel,
  parseSubscriptionModelId,
  SUBSCRIPTION_PROVIDERS,
  type SubscriptionProviderId,
} from "@/chat/pi/gateway-models";
import {
  deleteSubscriptionCredential,
  hasUserSubscriptionCredential,
  MODEL_AUTH_KEY_PREFIX,
  MODEL_AUTH_TTL_MS,
  userModelAuthKeyPrefix,
} from "@/chat/pi/subscription-auth";
import { fenceLock, MUTATION_LOCK_TTL_MS, withLock } from "@/chat/state/locks";
import { mapBounded } from "@/fan-out";

const POLICY_KEY = `${MODEL_AUTH_KEY_PREFIX}:policy`;
const LEGACY_ACTIVE_MODEL_KEY = `${MODEL_AUTH_KEY_PREFIX}:active_model`;

export const modelSubscriptionPolicySchema = z
  .object({
    allowPersonalSubscriptions: z.boolean(),
    fallbackToGateway: z.boolean(),
  })
  .strict();

/** What the workspace allows for personal model subscriptions. */
export type ModelSubscriptionPolicy = z.infer<
  typeof modelSubscriptionPolicySchema
>;

/** The policy of a workspace whose admins never changed it. */
export const DEFAULT_MODEL_SUBSCRIPTION_POLICY: ModelSubscriptionPolicy = {
  allowPersonalSubscriptions: true,
  fallbackToGateway: true,
};

type StateApp = Pick<AppContext, "state">;

/** The stored failure reason of a Turn that needs a personal subscription. */
export const MODEL_SUBSCRIPTION_REQUIRED_FAILURE_REASON =
  "model_subscription_required";

/** Tell a person how to get a model when the workspace requires their own. */
export function modelSubscriptionRequiredMessage(
  modelSettingsUrl: string | undefined,
): string {
  const where = modelSettingsUrl
    ? `Settings → Models (${modelSettingsUrl})`
    : "Settings → Models";
  return `This workspace requires a personal model subscription. Connect Claude or ChatGPT in ${where}, or ask an admin to allow AI Gateway fallback.`;
}

/**
 * Thrown when the workspace requires a personal subscription and the person
 * who sent the Turn has none. Its message is safe to show to that person.
 */
export class PersonalModelSubscriptionRequiredError extends Error {
  constructor(modelSettingsUrl: string | undefined) {
    super(modelSubscriptionRequiredMessage(modelSettingsUrl));
    this.name = "PersonalModelSubscriptionRequiredError";
  }
}

/** Read the workspace policy, or its defaults when unset or unreadable. */
export async function readModelSubscriptionPolicy(
  app: StateApp,
): Promise<ModelSubscriptionPolicy> {
  const stored = await app.state.get<unknown>(POLICY_KEY);
  const parsed = modelSubscriptionPolicySchema.safeParse(stored);
  return parsed.success ? parsed.data : DEFAULT_MODEL_SUBSCRIPTION_POLICY;
}

/** Save the workspace policy under a lock, fenced before the write. */
export async function saveModelSubscriptionPolicy(
  app: StateApp,
  policy: ModelSubscriptionPolicy,
): Promise<ModelSubscriptionPolicy> {
  const parsed = modelSubscriptionPolicySchema.parse(policy);
  const attempt = await withLock(
    app.state,
    `${POLICY_KEY}:lock`,
    async (lock) => {
      await fenceLock(app.state, lock);
      await app.state.set(POLICY_KEY, parsed);
    },
    { ttlMs: MUTATION_LOCK_TTL_MS, waitMs: MUTATION_LOCK_TTL_MS },
  );
  if (!attempt.acquired) {
    throw new Error("Another admin is changing the model policy. Try again.");
  }
  return parsed;
}

function userActiveModelKey(userId: string): string {
  return `${userModelAuthKeyPrefix(userId)}:active_model`;
}

/** Read the subscription model that one User picked, if still known. */
export async function readUserActiveModelOverride(
  app: StateApp,
  userId: string,
): Promise<string | null> {
  const stored = await app.state.get<unknown>(userActiveModelKey(userId));
  const trimmed = typeof stored === "string" ? stored.trim() : "";
  return parseSubscriptionModelId(trimmed) && findGatewayModel(trimmed)
    ? trimmed
    : null;
}

/** Thrown when a User picks a model of a subscription they have not connected. */
export class SubscriptionNotConnectedError extends Error {
  readonly provider: SubscriptionProviderId;

  constructor(provider: SubscriptionProviderId) {
    super(`The "${provider}" subscription is not connected.`);
    this.name = "SubscriptionNotConnectedError";
    this.provider = provider;
  }
}

// Picking a model and disconnecting its provider both hold this lock, so a
// disconnect never clears a model of another provider picked meanwhile, and
// a pick never lands on a provider that was just disconnected.
async function withActiveModelLock<T>(
  app: StateApp,
  userId: string,
  run: (fence: () => Promise<void>) => Promise<T>,
): Promise<T> {
  const attempt = await withLock(
    app.state,
    `${userActiveModelKey(userId)}:lock`,
    async (lock) =>
      await run(async () => {
        await fenceLock(app.state, lock, MUTATION_LOCK_TTL_MS);
      }),
    {
      ttlMs: MUTATION_LOCK_TTL_MS,
      // A disconnect inside this lock can wait out a credential refresh.
      waitMs: 4 * MUTATION_LOCK_TTL_MS,
      keepAlive: true,
    },
  );
  if (!attempt.acquired) {
    throw new Error("Your model settings are changing. Try again.");
  }
  return attempt.value;
}

/**
 * Save or clear (null) the subscription model that one User picked. A
 * model needs its provider connected when the pick is saved.
 */
export async function saveUserActiveModelOverride(
  app: Pick<AppContext, "config" | "state">,
  userId: string,
  modelId: string | null,
): Promise<string | null> {
  const trimmed = modelId?.trim() || null;
  const provider = trimmed ? parseSubscriptionModelId(trimmed)?.provider : null;
  if (trimmed && (!provider || !findGatewayModel(trimmed))) {
    throw new Error(`Unknown subscription model id: ${trimmed}`);
  }
  return await withActiveModelLock(app, userId, async (fence) => {
    if (!trimmed || !provider) {
      await fence();
      await app.state.delete(userActiveModelKey(userId));
      return null;
    }
    if (!(await hasUserSubscriptionCredential(app, userId, provider))) {
      throw new SubscriptionNotConnectedError(provider);
    }
    await fence();
    await app.state.set(userActiveModelKey(userId), trimmed, MODEL_AUTH_TTL_MS);
    return trimmed;
  });
}

/**
 * Disconnect one User's subscription, and clear their picked model only
 * when it still uses that provider.
 */
export async function disconnectUserSubscription(
  app: Pick<AppContext, "config" | "state">,
  userId: string,
  provider: SubscriptionProviderId,
): Promise<void> {
  await withActiveModelLock(app, userId, async (fence) => {
    // Clear the picked model first so an interrupted disconnect never leaves
    // a stale selection behind if the user later reconnects this provider.
    const active = await readUserActiveModelOverride(app, userId);
    if (active && parseSubscriptionModelId(active)?.provider === provider) {
      await fence();
      await app.state.delete(userActiveModelKey(userId));
    }
    await deleteSubscriptionCredential(app, provider, { userId });
  });
}

function legacyCredentialKey(provider: SubscriptionProviderId): string {
  return `${MODEL_AUTH_KEY_PREFIX}:${provider}`;
}

/**
 * List the providers that still have a legacy deployment-wide credential.
 * Turns never use these; admins remove them.
 */
export async function listLegacySharedSubscriptions(
  app: StateApp,
): Promise<SubscriptionProviderId[]> {
  // Presence is enough: an unreadable value still needs removal.
  const found = await mapBounded(SUBSCRIPTION_PROVIDERS, async (provider) => {
    const raw = await app.state.get<unknown>(legacyCredentialKey(provider));
    return raw === null || raw === undefined ? undefined : provider;
  });
  return found.filter((provider) => provider !== undefined);
}

/**
 * Remove one legacy deployment-wide credential, and the legacy shared model
 * choice when it pointed at that provider.
 */
export async function deleteLegacySharedSubscription(
  app: StateApp,
  provider: SubscriptionProviderId,
): Promise<void> {
  await app.state.delete(legacyCredentialKey(provider));
  const legacyModel = await app.state.get<unknown>(LEGACY_ACTIVE_MODEL_KEY);
  if (
    typeof legacyModel === "string" &&
    parseSubscriptionModelId(legacyModel.trim())?.provider === provider
  ) {
    await app.state.delete(LEGACY_ACTIVE_MODEL_KEY);
  }
}
