/** Admin operations for direct OAuth model subscriptions. */
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { logInfo } from "@/chat/logging";
import {
  findGatewayModel,
  listSubscriptionModels,
  type SubscriptionProviderId,
} from "@/chat/pi/gateway-models";
import {
  deleteSubscriptionCredential,
  listSubscriptionAuthStatus,
  readActiveModelOverride,
  saveActiveModelOverride,
} from "@/chat/pi/subscription-auth";
import {
  completeAnthropicWebAuth,
  pollOpenAICodexWebAuth,
  startAnthropicWebAuth,
  startOpenAICodexWebAuth,
} from "@/chat/pi/subscription-web-oauth";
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
  modelSubscriptionProviderParamsSchema,
  modelSubscriptionsResponseSchema,
  pollOpenAICodexSubscriptionBodySchema,
  pollOpenAICodexSubscriptionResponseSchema,
  startModelSubscriptionAuthResponseSchema,
  updateActiveModelBodySchema,
  type ModelSubscriptionProviderStatus,
  type ModelSubscriptionsResponse,
} from "../schema/model-subscriptions";
import { assertAdmin } from "../viewer";

const DISPLAY_NAMES: Readonly<Record<SubscriptionProviderId, string>> = {
  anthropic: "Anthropic (Claude Pro/Max)",
  "openai-codex": "OpenAI (ChatGPT Plus/Pro)",
};

async function buildModelSubscriptionsReport(
  app: Pick<AppContext, "config" | "state">,
): Promise<ModelSubscriptionsResponse> {
  const [statuses, activeModelOverride] = await Promise.all([
    listSubscriptionAuthStatus(app),
    readActiveModelOverride(app),
  ]);

  const providers: ModelSubscriptionProviderStatus[] = statuses.map(
    (status) => {
      const models = listSubscriptionModels(status.provider).map((model) => ({
        id: `${status.provider}:${model.id}`,
        name: model.name,
      }));
      const entry: ModelSubscriptionProviderStatus = {
        provider: status.provider,
        displayName: DISPLAY_NAMES[status.provider],
        connected: status.source !== "none",
        source: status.source,
        models,
      };
      if (status.expiresAt !== undefined) {
        entry.expiresAt = status.expiresAt;
      }
      if (status.expired !== undefined) {
        entry.expired = status.expired;
      }
      if (status.accountId !== undefined) {
        entry.accountId = status.accountId;
      }
      return entry;
    },
  );

  return {
    defaultModelId: app.config.bot.modelId,
    activeModelOverride,
    providers,
  };
}

/** Read connected OAuth model subscriptions and active agent model override. */
export const getModelSubscriptionsOperation = defineOperation({
  name: "getModelSubscriptions",
  description:
    "List direct OAuth model subscription providers, connection status, and active model override.",
  input: z.object({}),
  output: modelSubscriptionsResponseSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) => {
    assertAdmin(viewer);
    return await buildModelSubscriptionsReport(app);
  },
  api: { method: "GET", path: "/api/model-subscriptions" },
});

/** Start web OAuth sign-in for a direct model subscription provider. */
export const startModelSubscriptionAuthOperation = defineOperation({
  name: "startModelSubscriptionAuth",
  description:
    "Start OAuth sign-in for Claude Pro/Max (copy-code) or ChatGPT Plus/Pro (device-code).",
  input: modelSubscriptionProviderParamsSchema,
  output: startModelSubscriptionAuthResponseSchema,
  annotations: writeAnnotations,
  run: async (viewer, { provider }, { app }) => {
    assertAdmin(viewer);
    if (provider === "anthropic") {
      return await startAnthropicWebAuth(app);
    }
    return await startOpenAICodexWebAuth(app);
  },
  api: { method: "POST", path: "/api/model-subscriptions/:provider/start" },
});

/** Complete Claude Pro/Max copy-code PKCE sign-in. */
export const completeAnthropicSubscriptionOperation = defineOperation({
  name: "completeAnthropicSubscription",
  description: "Exchange a pasted Claude OAuth code and save credentials.",
  input: completeAnthropicSubscriptionBodySchema,
  output: modelSubscriptionsResponseSchema,
  annotations: writeAnnotations,
  run: async (viewer, { sessionId, code }, { app }) => {
    assertAdmin(viewer);
    try {
      await completeAnthropicWebAuth(app, sessionId, code);
    } catch (error) {
      throwApiError(
        400,
        error instanceof Error ? error.message : "Could not complete sign-in.",
      );
    }
    logInfo("dashboard.model_subscription.connected", {
      "app.credential.provider": "anthropic",
    });
    return await buildModelSubscriptionsReport(app);
  },
  api: { method: "POST", path: "/api/model-subscriptions/anthropic/complete" },
});

/** Poll OpenAI Codex device-code authorization status once. */
export const pollOpenAICodexSubscriptionOperation = defineOperation({
  name: "pollOpenAICodexSubscription",
  description: "Poll an in-flight OpenAI Codex device-code sign-in session.",
  input: pollOpenAICodexSubscriptionBodySchema,
  output: pollOpenAICodexSubscriptionResponseSchema,
  annotations: writeAnnotations,
  run: async (viewer, { sessionId }, { app }) => {
    assertAdmin(viewer);
    try {
      const result = await pollOpenAICodexWebAuth(app, sessionId);
      if (result.status === "connected") {
        logInfo("dashboard.model_subscription.connected", {
          "app.credential.provider": "openai-codex",
        });
      }
      return { status: result.status };
    } catch (error) {
      throwApiError(
        400,
        error instanceof Error ? error.message : "Could not poll sign-in.",
      );
    }
  },
  api: { method: "POST", path: "/api/model-subscriptions/openai-codex/poll" },
});

/** Disconnect one direct OAuth model subscription provider. */
export const disconnectModelSubscriptionOperation = defineOperation({
  name: "disconnectModelSubscription",
  description: "Remove stored OAuth credentials for a model subscription.",
  input: modelSubscriptionProviderParamsSchema,
  output: disconnectModelSubscriptionResponseSchema,
  annotations: {
    destructiveHint: true,
    idempotentHint: true,
    readOnlyHint: false,
  },
  run: async (viewer, { provider }, { app }) => {
    assertAdmin(viewer);
    await deleteSubscriptionCredential(app, provider);
    const active = await readActiveModelOverride(app);
    if (active?.startsWith(`${provider}:`)) {
      await saveActiveModelOverride(app, null);
    }
    logInfo("dashboard.model_subscription.disconnected", {
      "app.credential.provider": provider,
    });
    return { disconnected: true as const };
  },
  api: { method: "DELETE", path: "/api/model-subscriptions/:provider" },
});

/** Change (or clear with null) the active agent model override. */
export const updateActiveModelOperation = defineOperation({
  name: "updateActiveModel",
  description:
    "Select an active agent model override (including direct OAuth subscription models) or clear to use AI_MODEL.",
  input: updateActiveModelBodySchema,
  output: modelSubscriptionsResponseSchema,
  annotations: writeAnnotations,
  run: async (viewer, { modelId }, { app }) => {
    assertAdmin(viewer);
    if (modelId && !findGatewayModel(modelId)) {
      throwApiError(400, `Unknown model id: ${modelId}`);
    }
    await saveActiveModelOverride(app, modelId);
    logInfo("dashboard.model_subscription.active_model_updated", {
      "gen_ai.request.model": modelId ?? app.config.bot.modelId,
    });
    return await buildModelSubscriptionsReport(app);
  },
  api: { method: "PUT", path: "/api/model-subscriptions/active-model" },
});

/** Every admin operation for direct OAuth model subscriptions. */
export const modelSubscriptionOperations: readonly SignedInOperation[] = [
  getModelSubscriptionsOperation,
  startModelSubscriptionAuthOperation,
  completeAnthropicSubscriptionOperation,
  pollOpenAICodexSubscriptionOperation,
  disconnectModelSubscriptionOperation,
  updateActiveModelOperation,
];
