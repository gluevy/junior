/**
 * Pick the model and credential owner of one Turn under the workspace
 * policy. A person's own turn may run on their personal subscription. Any
 * other turn, or a person without one, uses the workspace subscription when
 * configured, else the default model through AI Gateway, unless the policy
 * requires a personal subscription for person turns.
 */
import type { AppContext } from "@/app/context-types";
import type { Actor } from "@/chat/actor";
import { getDashboardSettingsLink } from "@/chat/dashboard-link";
import { findActorIdentityId } from "@/chat/identities/actor";
import { readCachedUserByIdentityId } from "@/chat/identities/user-cache";
import {
  gatewayModelIdForSubscription,
  isSubscriptionModelId,
  parseSubscriptionModelId,
} from "@/chat/pi/gateway-models";
import {
  hasUserSubscriptionCredential,
  hasWorkspaceSubscriptionCredential,
} from "@/chat/pi/subscription-auth";
import { DEFAULT_BOT_MODEL_ID } from "@/config/bot";
import {
  PersonalModelSubscriptionRequiredError,
  readModelSubscriptionPolicy,
  readUserActiveModelOverride,
  type ModelSubscriptionPolicy,
} from "@/chat/pi/subscription-policy";

type RoutingApp = Pick<AppContext, "config" | "sql" | "state">;

/** The model of one Turn, and whose subscription pays for it. */
export interface TurnModelRouting {
  modelId: string;
  /** Set only when the Turn runs on this User's personal subscription. */
  subscriptionUserId?: string;
  /** Set only when the Turn runs on the workspace-level subscription. */
  workspaceSubscription?: boolean;
}

/**
 * Return the Junior User id of a person Actor through verified linkage
 * only: a web Actor's id is its User id, and a Slack Actor maps through its
 * workspace-scoped Identity to the linked User. Undefined for anyone else.
 */
export async function resolveTurnUserId(
  app: Pick<AppContext, "sql" | "state">,
  actor: Actor | undefined,
): Promise<string | undefined> {
  if (actor?.platform === "web") {
    return actor.userId;
  }
  if (actor?.platform !== "slack") {
    return undefined;
  }
  const db = app.sql.db();
  const identityId = await findActorIdentityId(db, actor);
  if (!identityId) {
    return undefined;
  }
  const cached = await readCachedUserByIdentityId(app, db, identityId);
  // An unlink deletes the Identity, so the cached User must still have it.
  return cached?.identities.some((identity) => identity.id === identityId)
    ? cached.user.id
    : undefined;
}

/**
 * Map a configured model id to an AI Gateway model id. A direct subscription
 * id maps to the gateway's same model, or to the default bot model, so
 * Gateway-routed turns never use a subscription provider.
 */
export function ensureGatewayModelId(modelId: string): string {
  if (!isSubscriptionModelId(modelId)) {
    return modelId;
  }
  return gatewayModelIdForSubscription(modelId) ?? DEFAULT_BOT_MODEL_ID;
}

/**
 * The AI Gateway model of every Turn that runs on no personal subscription.
 */
export function gatewayFallbackModelId(
  app: Pick<AppContext, "config">,
): string {
  return ensureGatewayModelId(app.config.bot.modelId);
}

/**
 * Resolve the content-refusal fallback model for one routed Turn. Gateway
 * turns always map a direct subscription fallback id to an AI Gateway model.
 */
export function refusalFallbackModelIdForRouting(
  configured: string | undefined,
  routing: Pick<
    TurnModelRouting,
    "subscriptionUserId" | "workspaceSubscription"
  >,
): string | null {
  if (!configured) {
    return null;
  }
  return routing.subscriptionUserId || routing.workspaceSubscription
    ? configured
    : ensureGatewayModelId(configured);
}

/**
 * Resolve the workspace fallback routing: the workspace subscription model
 * when configured and connected, else the AI Gateway default model.
 */
export async function resolveWorkspaceFallbackRouting(
  app: Pick<AppContext, "config" | "state">,
  policy?: ModelSubscriptionPolicy,
): Promise<TurnModelRouting> {
  const current = policy ?? (await readModelSubscriptionPolicy(app));
  const workspaceModelId = current.workspaceModelId;
  const provider =
    workspaceModelId && parseSubscriptionModelId(workspaceModelId)?.provider;
  if (
    workspaceModelId &&
    provider &&
    (await hasWorkspaceSubscriptionCredential(app, provider))
  ) {
    return { modelId: workspaceModelId, workspaceSubscription: true };
  }
  return { modelId: gatewayFallbackModelId(app) };
}

/**
 * Route one Turn. `isHumanTurn` is true only for a person's own message (or
 * a child agent spawned for them); background, Automation, and Event turns
 * use the workspace subscription when configured, else AI Gateway.
 */
export async function resolveTurnModelRouting(
  app: RoutingApp,
  args: { actor: Actor | undefined; isHumanTurn: boolean },
): Promise<TurnModelRouting> {
  const policy = await readModelSubscriptionPolicy(app);
  if (!args.isHumanTurn) {
    return await resolveWorkspaceFallbackRouting(app, policy);
  }
  const userId = policy.allowPersonalSubscriptions
    ? await resolveTurnUserId(app, args.actor)
    : undefined;
  if (userId) {
    const override = await readUserActiveModelOverride(app, userId);
    const provider = override && parseSubscriptionModelId(override)?.provider;
    if (
      override &&
      provider &&
      (await hasUserSubscriptionCredential(app, userId, provider))
    ) {
      return { modelId: override, subscriptionUserId: userId };
    }
  }
  // A workspace that turns personal subscriptions off cannot require one.
  if (policy.fallbackToGateway || !policy.allowPersonalSubscriptions) {
    return await resolveWorkspaceFallbackRouting(app, policy);
  }
  throw new PersonalModelSubscriptionRequiredError(modelSettingsLink(app));
}

/** The dashboard link to a person's model subscriptions, when it is on. */
export function modelSettingsLink(
  app: Pick<AppContext, "config">,
): string | undefined {
  const settingsUrl = getDashboardSettingsLink(app);
  return settingsUrl ? `${settingsUrl}#models` : undefined;
}
