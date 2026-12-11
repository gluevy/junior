/**
 * Workspace policy for personal and workspace model subscriptions, auxiliary
 * routing (hybrid vs full subscription), and each User's preferred model.
 */
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import {
  defaultSubscriptionModelId,
  findGatewayModel,
  parseSubscriptionModelId,
  type SubscriptionProviderId,
} from "@/chat/pi/gateway-models";
import {
  deleteSubscriptionCredential,
  hasUserSubscriptionCredential,
  hasWorkspaceSubscriptionCredential,
  MODEL_AUTH_KEY_PREFIX,
  MODEL_AUTH_TTL_MS,
  userModelAuthKeyPrefix,
} from "@/chat/pi/subscription-auth";
import { fenceLock, MUTATION_LOCK_TTL_MS, withLock } from "@/chat/state/locks";

const POLICY_KEY = `${MODEL_AUTH_KEY_PREFIX}:policy`;

/** Where auxiliary LLM helpers (memory, guardian, titles, vision) run. */
export const AUXILIARY_ROUTING_MODES = ["gateway", "subscription"] as const;
export type AuxiliaryRoutingMode = (typeof AUXILIARY_ROUTING_MODES)[number];

export const modelSubscriptionPolicySchema = z
  .object({
    allowPersonalSubscriptions: z.boolean(),
    fallbackToGateway: z.boolean(),
    workspaceModelId: z.string().nullable().default(null),
    auxiliaryRouting: z.enum(AUXILIARY_ROUTING_MODES).default("gateway"),
    workspaceAuxiliaryModelId: z.string().nullable().default(null),
    useFastMemoryModel: z.boolean().default(true),
  })
  .strict();

/** Partial update accepted when changing the workspace policy. */
export const modelSubscriptionPolicyUpdateSchema = z
  .object({
    allowPersonalSubscriptions: z.boolean().optional(),
    fallbackToGateway: z.boolean().optional(),
    workspaceModelId: z.string().nullable().optional(),
    auxiliaryRouting: z.enum(AUXILIARY_ROUTING_MODES).optional(),
    workspaceAuxiliaryModelId: z.string().nullable().optional(),
    useFastMemoryModel: z.boolean().optional(),
  })
  .strict();

/** What the workspace allows and routes for model subscriptions. */
export type ModelSubscriptionPolicy = z.output<
  typeof modelSubscriptionPolicySchema
>;

/** Partial input accepted when updating the workspace policy. */
export type ModelSubscriptionPolicyInput = z.input<
  typeof modelSubscriptionPolicyUpdateSchema
>;

/** Thrown when a caller picks an unknown or non-subscription model id. */
export class InvalidModelSubscriptionError extends Error {
  constructor(modelId: string) {
    super(`Unknown subscription model id: ${modelId}`);
    this.name = "InvalidModelSubscriptionError";
  }
}

/** The policy of a workspace whose admins never changed it. */
export const DEFAULT_MODEL_SUBSCRIPTION_POLICY: ModelSubscriptionPolicy = {
  allowPersonalSubscriptions: true,
  fallbackToGateway: true,
  workspaceModelId: null,
  auxiliaryRouting: "gateway",
  workspaceAuxiliaryModelId: null,
  useFastMemoryModel: true,
};

type StateApp = Pick<AppContext, "state">;
type SubscriptionPolicyApp = Pick<AppContext, "config" | "state">;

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
  return `This workspace requires a personal model subscription. Connect Claude or ChatGPT in ${where}, or ask an admin to allow workspace fallback.`;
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

async function withPolicyLock<T>(
  app: StateApp,
  run: (fence: () => Promise<void>) => Promise<T>,
): Promise<T> {
  const attempt = await withLock(
    app.state,
    `${POLICY_KEY}:lock`,
    async (lock) =>
      await run(async () => {
        await fenceLock(app.state, lock, MUTATION_LOCK_TTL_MS);
      }),
    {
      ttlMs: MUTATION_LOCK_TTL_MS,
      waitMs: 4 * MUTATION_LOCK_TTL_MS,
      keepAlive: true,
    },
  );
  if (!attempt.acquired) {
    throw new Error("Another admin is changing the model policy. Try again.");
  }
  return attempt.value;
}

async function assertWorkspaceSubscriptionModel(
  app: SubscriptionPolicyApp,
  rawModelId: string | null,
): Promise<string | null> {
  const trimmed = rawModelId?.trim() || null;
  if (!trimmed) return null;
  const provider = parseSubscriptionModelId(trimmed)?.provider;
  if (!provider || !findGatewayModel(trimmed)) {
    throw new InvalidModelSubscriptionError(trimmed);
  }
  if (!(await hasWorkspaceSubscriptionCredential(app, provider))) {
    throw new SubscriptionNotConnectedError(provider);
  }
  return trimmed;
}

/**
 * Merge a full or partial workspace policy update under the policy lock,
 * fenced before the write. Omitted fields keep their stored values.
 */
export async function saveModelSubscriptionPolicy(
  app: SubscriptionPolicyApp,
  policy: ModelSubscriptionPolicyInput,
): Promise<ModelSubscriptionPolicy> {
  const patch = modelSubscriptionPolicyUpdateSchema.parse(policy);
  return await withPolicyLock(app, async (fence) => {
    const current = await readModelSubscriptionPolicy(app);
    const workspaceModelId =
      patch.workspaceModelId !== undefined
        ? await assertWorkspaceSubscriptionModel(app, patch.workspaceModelId)
        : current.workspaceModelId;
    const workspaceAuxiliaryModelId =
      patch.workspaceAuxiliaryModelId !== undefined
        ? await assertWorkspaceSubscriptionModel(
            app,
            patch.workspaceAuxiliaryModelId,
          )
        : current.workspaceAuxiliaryModelId;
    const normalized: ModelSubscriptionPolicy = {
      allowPersonalSubscriptions:
        patch.allowPersonalSubscriptions ?? current.allowPersonalSubscriptions,
      fallbackToGateway: patch.fallbackToGateway ?? current.fallbackToGateway,
      workspaceModelId,
      auxiliaryRouting: patch.auxiliaryRouting ?? current.auxiliaryRouting,
      workspaceAuxiliaryModelId,
      useFastMemoryModel:
        patch.useFastMemoryModel ?? current.useFastMemoryModel,
    };
    await fence();
    await app.state.set(POLICY_KEY, normalized);
    return normalized;
  });
}

/**
 * Pick the default workspace subscription model for `provider` when no
 * workspace subscription model is selected yet.
 */
export async function autoSelectWorkspaceModel(
  app: SubscriptionPolicyApp,
  provider: SubscriptionProviderId,
): Promise<ModelSubscriptionPolicy> {
  const candidate = defaultSubscriptionModelId(provider);
  return await withPolicyLock(app, async (fence) => {
    const current = await readModelSubscriptionPolicy(app);
    if (
      current.workspaceModelId ||
      !candidate ||
      !(await hasWorkspaceSubscriptionCredential(app, provider))
    ) {
      return current;
    }
    const next: ModelSubscriptionPolicy = {
      ...current,
      workspaceModelId: candidate,
    };
    await fence();
    await app.state.set(POLICY_KEY, next);
    return next;
  });
}

/**
 * Disconnect a workspace subscription and clear any workspace model picks
 * that still use that provider.
 */
export async function disconnectWorkspaceSubscription(
  app: SubscriptionPolicyApp,
  provider: SubscriptionProviderId,
): Promise<void> {
  await withPolicyLock(app, async (fence) => {
    const current = await readModelSubscriptionPolicy(app);
    const clearMain =
      current.workspaceModelId !== null &&
      parseSubscriptionModelId(current.workspaceModelId)?.provider === provider;
    const clearAux =
      current.workspaceAuxiliaryModelId !== null &&
      parseSubscriptionModelId(current.workspaceAuxiliaryModelId)?.provider ===
        provider;
    if (clearMain || clearAux) {
      await fence();
      await app.state.set(POLICY_KEY, {
        ...current,
        workspaceModelId: clearMain ? null : current.workspaceModelId,
        workspaceAuxiliaryModelId: clearAux
          ? null
          : current.workspaceAuxiliaryModelId,
      });
    }
    await deleteSubscriptionCredential(app, provider, { workspace: true });
  });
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

/** Thrown when a User picks a model of a subscription they did not connect. */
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
    throw new InvalidModelSubscriptionError(trimmed);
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
 * Pick the default model of `provider` for one User when they have no active
 * subscription model selected yet.
 */
export async function autoSelectUserActiveModel(
  app: SubscriptionPolicyApp,
  userId: string,
  provider: SubscriptionProviderId,
): Promise<string | null> {
  const candidate = defaultSubscriptionModelId(provider);
  return await withActiveModelLock(app, userId, async (fence) => {
    const active = await readUserActiveModelOverride(app, userId);
    if (
      active ||
      !candidate ||
      !(await hasUserSubscriptionCredential(app, userId, provider))
    ) {
      return active;
    }
    await fence();
    await app.state.set(
      userActiveModelKey(userId),
      candidate,
      MODEL_AUTH_TTL_MS,
    );
    return candidate;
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
