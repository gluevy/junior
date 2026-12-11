/**
 * Route auxiliary LLM calls (titles, catch-up, vision, Guardian, metadata,
 * Memory, tool rerank, decisions) under the workspace routing policy.
 */
import type { AppContext } from "@/app/context-types";
import type { ProviderCredentialScope } from "@/chat/pi/gateway-auth";
import {
  fastSubscriptionModelId,
  parseSubscriptionModelId,
  SUBSCRIPTION_PROVIDERS,
} from "@/chat/pi/gateway-models";
import { hasWorkspaceSubscriptionCredential } from "@/chat/pi/subscription-auth";
import {
  readModelSubscriptionPolicy,
  type ModelSubscriptionPolicy,
} from "@/chat/pi/subscription-policy";

type AuxiliaryRoutingApp = Pick<AppContext, "config" | "state">;

/** Resolved subscription model and credential scope for an auxiliary call. */
export interface AuxiliarySubscriptionTarget {
  modelId: string;
  scope: ProviderCredentialScope;
}

/**
 * Resolve a workspace subscription target for an auxiliary LLM call when the
 * workspace policy routes auxiliary calls through subscriptions ("full" mode).
 * Returns undefined in hybrid/gateway mode or when no workspace subscription
 * is connected.
 */
export async function resolveAuxiliarySubscriptionTarget(
  app: AuxiliaryRoutingApp,
  existingPolicy?: ModelSubscriptionPolicy,
): Promise<AuxiliarySubscriptionTarget | undefined> {
  const policy = existingPolicy ?? (await readModelSubscriptionPolicy(app));
  if (policy.auxiliaryRouting !== "subscription") {
    return undefined;
  }
  const explicitAux = policy.workspaceAuxiliaryModelId;
  const explicitProvider =
    explicitAux && parseSubscriptionModelId(explicitAux)?.provider;
  if (
    explicitAux &&
    explicitProvider &&
    (await hasWorkspaceSubscriptionCredential(app, explicitProvider))
  ) {
    return { modelId: explicitAux, scope: { workspace: true } };
  }
  const workspaceMainProvider =
    policy.workspaceModelId &&
    parseSubscriptionModelId(policy.workspaceModelId)?.provider;
  if (
    workspaceMainProvider &&
    (await hasWorkspaceSubscriptionCredential(app, workspaceMainProvider))
  ) {
    const fast =
      fastSubscriptionModelId(workspaceMainProvider) ?? policy.workspaceModelId;
    if (fast) {
      return { modelId: fast, scope: { workspace: true } };
    }
  }
  for (const provider of SUBSCRIPTION_PROVIDERS) {
    // oxlint-disable-next-line no-await-in-loop -- Only 2 providers; stop at the first connected one.
    if (await hasWorkspaceSubscriptionCredential(app, provider)) {
      const fast = fastSubscriptionModelId(provider);
      if (fast) {
        return { modelId: fast, scope: { workspace: true } };
      }
    }
  }
  return undefined;
}

/** True when Memory extraction should use `fastModelId` on AI Gateway. */
export async function shouldUseFastMemoryModel(
  app: Pick<AppContext, "state">,
): Promise<boolean> {
  return (await readModelSubscriptionPolicy(app)).useFastMemoryModel;
}
