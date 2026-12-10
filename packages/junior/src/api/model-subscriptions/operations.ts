/**
 * Operations for personal model subscriptions and their workspace policy.
 *
 * Each signed-in User manages only their own subscriptions: every read and
 * write is scoped to `viewer.id`. Admins own the workspace policy and the
 * removal of legacy deployment-wide credentials.
 */
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { logInfo } from "@/chat/logging";
import {
  listSubscriptionModels,
  parseSubscriptionModelId,
  type SubscriptionProviderId,
} from "@/chat/pi/gateway-models";
import { listSubscriptionAuthStatus } from "@/chat/pi/subscription-auth";
import {
  deleteLegacySharedSubscription,
  disconnectUserSubscription,
  listLegacySharedSubscriptions,
  readModelSubscriptionPolicy,
  readUserActiveModelOverride,
  saveModelSubscriptionPolicy,
  saveUserActiveModelOverride,
  SubscriptionNotConnectedError,
  type ModelSubscriptionPolicy,
} from "@/chat/pi/subscription-policy";
import {
  completeAnthropicWebAuth,
  ModelSubscriptionSessionError,
  pollOpenAICodexWebAuth,
  startAnthropicWebAuth,
  startOpenAICodexWebAuth,
} from "@/chat/pi/subscription-web-oauth";
import { gatewayFallbackModelId } from "@/chat/pi/turn-model-routing";
import { throwApiError } from "../http";
import {
  defineOperation,
  readAnnotations,
  writeAnnotations,
  type SignedInOperation,
} from "../operation";
import {
  completeAnthropicSubscriptionBodySchema,
  disconnectModelSubscriptionResponseSchema,
  modelSubscriptionPolicyResponseSchema,
  modelSubscriptionPolicySchema,
  modelSubscriptionProviderParamsSchema,
  modelSubscriptionsResponseSchema,
  pollOpenAICodexSubscriptionBodySchema,
  pollOpenAICodexSubscriptionResponseSchema,
  startModelSubscriptionAuthResponseSchema,
  updateActiveModelBodySchema,
  type ModelSubscriptionPolicyResponse,
  type ModelSubscriptionProviderStatus,
  type ModelSubscriptionsResponse,
} from "../schema/model-subscriptions";
import { assertAdmin } from "../viewer";

type SubscriptionApp = Pick<AppContext, "config" | "state">;

const DISPLAY_NAMES: Readonly<Record<SubscriptionProviderId, string>> = {
  anthropic: "Anthropic (Claude Pro/Max)",
  "openai-codex": "OpenAI (ChatGPT Plus/Pro)",
};

const destructiveAnnotations = {
  destructiveHint: true,
  idempotentHint: true,
  readOnlyHint: false,
};

async function buildModelSubscriptionsReport(
  app: SubscriptionApp,
  userId: string,
): Promise<ModelSubscriptionsResponse> {
  const [statuses, activeModelOverride, policy] = await Promise.all([
    listSubscriptionAuthStatus(app, { userId }),
    readUserActiveModelOverride(app, userId),
    readModelSubscriptionPolicy(app),
  ]);

  const providers = statuses.map((status) => {
    const entry: ModelSubscriptionProviderStatus = {
      provider: status.provider,
      displayName: DISPLAY_NAMES[status.provider],
      connected: status.source !== "none",
      models: listSubscriptionModels(status.provider).map((model) => ({
        id: `${status.provider}:${model.id}`,
        name: model.name,
      })),
    };
    if (status.expiresAt !== undefined) entry.expiresAt = status.expiresAt;
    if (status.expired !== undefined) entry.expired = status.expired;
    if (status.accountId !== undefined) entry.accountId = status.accountId;
    return entry;
  });

  return {
    defaultModelId: gatewayFallbackModelId(app),
    activeModelOverride,
    policy,
    providers,
  };
}

async function assertPersonalSubscriptionsAllowed(
  app: SubscriptionApp,
): Promise<ModelSubscriptionPolicy> {
  const policy = await readModelSubscriptionPolicy(app);
  if (!policy.allowPersonalSubscriptions) {
    throwApiError(
      403,
      "Admins turned off personal model subscriptions in this workspace.",
    );
  }
  return policy;
}

async function hasConnectedSubscription(
  app: SubscriptionApp,
  userId: string,
): Promise<boolean> {
  return (await listSubscriptionAuthStatus(app, { userId })).some(
    (status) => status.source !== "none",
  );
}

// A session of another User is refused; any other sign-in failure is a
// bad request.
function throwSignInError(error: unknown, fallback: string): never {
  if (error instanceof ModelSubscriptionSessionError) {
    throwApiError(error.status, error.message);
  }
  throwApiError(400, error instanceof Error ? error.message : fallback);
}

/** Read the viewer's own model subscriptions and the workspace policy. */
export const getModelSubscriptionsOperation = defineOperation({
  name: "getModelSubscriptions",
  description:
    "List your personal model subscriptions, your active model, and the workspace policy.",
  input: z.object({}),
  output: modelSubscriptionsResponseSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) =>
    await buildModelSubscriptionsReport(app, viewer.id),
  api: { method: "GET", path: "/api/model-subscriptions" },
});

/** Start web OAuth sign-in for the viewer's own subscription. */
export const startModelSubscriptionAuthOperation = defineOperation({
  name: "startModelSubscriptionAuth",
  description:
    "Start connecting your Claude Pro/Max (copy-code) or ChatGPT Plus/Pro (device-code) subscription.",
  input: modelSubscriptionProviderParamsSchema,
  output: startModelSubscriptionAuthResponseSchema,
  annotations: writeAnnotations,
  run: async (viewer, { provider }, { app }) => {
    await assertPersonalSubscriptionsAllowed(app);
    return provider === "anthropic"
      ? await startAnthropicWebAuth(app, viewer.id)
      : await startOpenAICodexWebAuth(app, viewer.id);
  },
  api: { method: "POST", path: "/api/model-subscriptions/:provider/start" },
});

/** Finish the viewer's own Claude Pro/Max copy-code sign-in. */
export const completeAnthropicSubscriptionOperation = defineOperation({
  name: "completeAnthropicSubscription",
  description: "Exchange your pasted Claude OAuth code and save it for you.",
  input: completeAnthropicSubscriptionBodySchema,
  output: modelSubscriptionsResponseSchema,
  annotations: writeAnnotations,
  run: async (viewer, { sessionId, code }, { app }) => {
    await assertPersonalSubscriptionsAllowed(app);
    try {
      await completeAnthropicWebAuth(app, viewer.id, sessionId, code);
    } catch (error) {
      throwSignInError(error, "Could not complete sign-in.");
    }
    logInfo("dashboard.model_subscription.connected", {
      "app.credential.provider": "anthropic",
    });
    return await buildModelSubscriptionsReport(app, viewer.id);
  },
  api: { method: "POST", path: "/api/model-subscriptions/anthropic/complete" },
});

/** Poll the viewer's own ChatGPT device-code sign-in once. */
export const pollOpenAICodexSubscriptionOperation = defineOperation({
  name: "pollOpenAICodexSubscription",
  description: "Poll your in-flight ChatGPT device-code sign-in.",
  input: pollOpenAICodexSubscriptionBodySchema,
  output: pollOpenAICodexSubscriptionResponseSchema,
  annotations: writeAnnotations,
  run: async (viewer, { sessionId }, { app }) => {
    await assertPersonalSubscriptionsAllowed(app);
    let status: "pending" | "connected";
    try {
      status = (await pollOpenAICodexWebAuth(app, viewer.id, sessionId)).status;
    } catch (error) {
      throwSignInError(error, "Could not poll sign-in.");
    }
    if (status === "connected") {
      logInfo("dashboard.model_subscription.connected", {
        "app.credential.provider": "openai-codex",
      });
    }
    return { status };
  },
  api: { method: "POST", path: "/api/model-subscriptions/openai-codex/poll" },
});

/**
 * Disconnect the viewer's own subscription. It works even when admins turn
 * personal subscriptions off, so people can always remove their tokens.
 */
export const disconnectModelSubscriptionOperation = defineOperation({
  name: "disconnectModelSubscription",
  description: "Remove your stored OAuth credentials for a model subscription.",
  input: modelSubscriptionProviderParamsSchema,
  output: disconnectModelSubscriptionResponseSchema,
  annotations: destructiveAnnotations,
  run: async (viewer, { provider }, { app }) => {
    await disconnectUserSubscription(app, viewer.id, provider);
    logInfo("dashboard.model_subscription.disconnected", {
      "app.credential.provider": provider,
    });
    return { disconnected: true as const };
  },
  api: { method: "DELETE", path: "/api/model-subscriptions/:provider" },
});

/** Pick (or clear with null) the viewer's own subscription model. */
export const updateActiveModelOperation = defineOperation({
  name: "updateActiveModel",
  description:
    "Pick one of your connected subscription models for your own turns, or null for the workspace default.",
  input: updateActiveModelBodySchema,
  output: modelSubscriptionsResponseSchema,
  annotations: writeAnnotations,
  run: async (viewer, { modelId }, { app }) => {
    // Only a disconnect stays open when admins turn subscriptions off.
    const policy = await assertPersonalSubscriptionsAllowed(app);
    if (modelId) {
      if (!parseSubscriptionModelId(modelId)) {
        throwApiError(400, `Unknown subscription model id: ${modelId}`);
      }
    } else if (
      !policy.fallbackToGateway &&
      (await hasConnectedSubscription(app, viewer.id))
    ) {
      throwApiError(
        400,
        "This workspace has no AI Gateway fallback. Pick one of your connected subscription models.",
      );
    }
    try {
      await saveUserActiveModelOverride(app, viewer.id, modelId);
    } catch (error) {
      if (error instanceof SubscriptionNotConnectedError) {
        throwApiError(400, `Connect ${DISPLAY_NAMES[error.provider]} first.`);
      }
      throwApiError(
        400,
        error instanceof Error ? error.message : "Unknown model.",
      );
    }
    logInfo("dashboard.model_subscription.active_model_updated", {
      "gen_ai.request.model": modelId ?? gatewayFallbackModelId(app),
    });
    return await buildModelSubscriptionsReport(app, viewer.id);
  },
  api: { method: "PUT", path: "/api/model-subscriptions/active-model" },
});

async function buildPolicyReport(
  app: SubscriptionApp,
  policy?: ModelSubscriptionPolicy,
): Promise<ModelSubscriptionPolicyResponse> {
  const [current, legacySharedProviders] = await Promise.all([
    policy ?? readModelSubscriptionPolicy(app),
    listLegacySharedSubscriptions(app),
  ]);
  return {
    ...current,
    defaultModelId: gatewayFallbackModelId(app),
    legacySharedProviders,
  };
}

/** Read the workspace model subscription policy. Admins only. */
export const getModelSubscriptionPolicyOperation = defineOperation({
  name: "getModelSubscriptionPolicy",
  description:
    "Read the workspace policy for personal model subscriptions and any legacy shared credentials.",
  input: z.object({}),
  output: modelSubscriptionPolicyResponseSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) => {
    assertAdmin(viewer);
    return await buildPolicyReport(app);
  },
  api: { method: "GET", path: "/api/model-subscriptions/policy" },
});

/** Change the workspace model subscription policy. Admins only. */
export const updateModelSubscriptionPolicyOperation = defineOperation({
  name: "updateModelSubscriptionPolicy",
  description:
    "Allow or turn off personal model subscriptions, and pick what happens for people without one.",
  input: modelSubscriptionPolicySchema,
  output: modelSubscriptionPolicyResponseSchema,
  annotations: writeAnnotations,
  run: async (viewer, policy, { app }) => {
    assertAdmin(viewer);
    const saved = await saveModelSubscriptionPolicy(app, policy);
    logInfo("dashboard.model_subscription.policy_updated");
    return await buildPolicyReport(app, saved);
  },
  api: { method: "PUT", path: "/api/model-subscriptions/policy" },
});

/** Remove one legacy deployment-wide credential. Admins only. */
export const deleteLegacyModelSubscriptionOperation = defineOperation({
  name: "deleteLegacyModelSubscription",
  description:
    "Remove a legacy workspace-shared subscription credential. Turns no longer use it.",
  input: modelSubscriptionProviderParamsSchema,
  output: modelSubscriptionPolicyResponseSchema,
  annotations: destructiveAnnotations,
  run: async (viewer, { provider }, { app }) => {
    assertAdmin(viewer);
    await deleteLegacySharedSubscription(app, provider);
    logInfo("dashboard.model_subscription.legacy_removed", {
      "app.credential.provider": provider,
    });
    return await buildPolicyReport(app);
  },
  api: {
    method: "DELETE",
    path: "/api/model-subscriptions/policy/legacy/:provider",
  },
});

/** Every operation for personal model subscriptions and their policy. */
export const modelSubscriptionOperations: readonly SignedInOperation[] = [
  getModelSubscriptionsOperation,
  getModelSubscriptionPolicyOperation,
  updateModelSubscriptionPolicyOperation,
  deleteLegacyModelSubscriptionOperation,
  startModelSubscriptionAuthOperation,
  completeAnthropicSubscriptionOperation,
  pollOpenAICodexSubscriptionOperation,
  disconnectModelSubscriptionOperation,
  updateActiveModelOperation,
];
