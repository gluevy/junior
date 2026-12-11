// AI Gateway model metadata. Config validates model ids with it, so it must
// stay free of the model client and its logging and telemetry imports.
import { getModels, type Api, type Model } from "@earendil-works/pi-ai/compat";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";

/** Pi provider name for AI Gateway models. */
export const GATEWAY_PROVIDER = "vercel-ai-gateway" as const;

/** Direct OAuth providers whose calls a person's own subscription pays for. */
export const SUBSCRIPTION_PROVIDERS = ["anthropic", "openai-codex"] as const;
export type SubscriptionProviderId = (typeof SUBSCRIPTION_PROVIDERS)[number];

/** True when `provider` is a direct pi-ai OAuth subscription provider. */
export function isSubscriptionProvider(
  provider: string,
): provider is SubscriptionProviderId {
  return SUBSCRIPTION_PROVIDERS.some((id) => id === provider);
}

/** Parse `<provider>:<model>` into a subscription provider and model id. */
export function parseSubscriptionModelId(
  modelId: string,
): { provider: SubscriptionProviderId; modelId: string } | undefined {
  const separatorIndex = modelId.indexOf(":");
  if (separatorIndex <= 0) {
    return undefined;
  }
  const provider = modelId.slice(0, separatorIndex);
  const rawModelId = modelId.slice(separatorIndex + 1);
  if (!rawModelId || !isSubscriptionProvider(provider)) {
    return undefined;
  }
  return { provider, modelId: rawModelId };
}

// The AI Gateway creator prefix of each subscription provider's models.
const GATEWAY_CREATOR: Readonly<Record<SubscriptionProviderId, string>> = {
  anthropic: "anthropic",
  "openai-codex": "openai",
};

/**
 * Return the AI Gateway model of a direct subscription model id, such as
 * `anthropic/claude-opus-5.5` for `anthropic:claude-opus-5-5`, when the
 * gateway has it. Any other id returns undefined.
 */
export function gatewayModelIdForSubscription(
  modelId: string,
): string | undefined {
  const subscription = parseSubscriptionModelId(modelId);
  if (!subscription) {
    return undefined;
  }
  const creator = GATEWAY_CREATOR[subscription.provider];
  const dotted = subscription.modelId.replace(/-(\d+)-(\d+)$/, "-$1.$2");
  return [subscription.modelId, dotted]
    .map((id) => `${creator}/${id}`)
    .find((id) => findGatewayModel(id)?.provider === GATEWAY_PROVIDER);
}

/** True when a model id targets a direct OAuth subscription provider. */
export function isSubscriptionModelId(modelId: string): boolean {
  return parseSubscriptionModelId(modelId) !== undefined;
}

/** List all models bundled for one direct subscription provider. */
export function listSubscriptionModels(
  provider: SubscriptionProviderId,
): readonly Model<Api>[] {
  if (provider === "anthropic") {
    return anthropicProvider().getModels();
  }
  return openaiCodexProvider().getModels();
}

const DEFAULT_SUBSCRIPTION_MODELS: Readonly<
  Record<SubscriptionProviderId, readonly string[]>
> = {
  anthropic: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-opus-5"],
  "openai-codex": ["gpt-6.1-sol", "gpt-6-sol", "gpt-5.6-sol"],
};

const FAST_SUBSCRIPTION_MODELS: Readonly<
  Record<SubscriptionProviderId, readonly string[]>
> = {
  anthropic: ["claude-haiku-5-5", "claude-haiku-4-5", "claude-sonnet-5-5"],
  "openai-codex": ["gpt-6-luna", "gpt-5.6-luna", "gpt-6.1-terra"],
};

function pickSubscriptionModelId(
  provider: SubscriptionProviderId,
  preferred: readonly string[],
): string | undefined {
  const models = listSubscriptionModels(provider);
  const chosen =
    preferred
      .map((id) => models.find((model) => model.id === id))
      .find((model): model is Model<Api> => model !== undefined) ?? models[0];
  return chosen ? `${provider}:${chosen.id}` : undefined;
}

/** Return the preferred default main model id of a subscription provider. */
export function defaultSubscriptionModelId(
  provider: SubscriptionProviderId,
): string | undefined {
  return pickSubscriptionModelId(
    provider,
    DEFAULT_SUBSCRIPTION_MODELS[provider],
  );
}

/** Return the preferred fast/auxiliary model id of a subscription provider. */
export function fastSubscriptionModelId(
  provider: SubscriptionProviderId,
): string | undefined {
  return pickSubscriptionModelId(provider, FAST_SUBSCRIPTION_MODELS[provider]);
}
const GATEWAY_BASE_URL = "https://ai-gateway.vercel.sh";
// Pi's bundled catalog can lag behind the gateway. Keep missing models and
// metadata corrections here until the catalog includes them. Remove these
// overrides when Pi supplies the same metadata or Junior uses a live catalog.
const GATEWAY_MODEL_OVERRIDES: Readonly<Record<string, Model<Api>>> = {
  // Metadata from https://ai-gateway.vercel.sh/v1/models.
  "anthropic/claude-opus-5.5": {
    id: "anthropic/claude-opus-5.5",
    name: "Claude Opus 5.5",
    api: "anthropic-messages",
    provider: GATEWAY_PROVIDER,
    baseUrl: GATEWAY_BASE_URL,
    reasoning: true,
    input: ["text", "image"],
    cost: {
      input: 4,
      output: 20,
      cacheRead: 0.2,
      cacheWrite: 5,
    },
    contextWindow: 1_000_000,
    maxTokens: 128_000,
    thinkingLevelMap: {
      xhigh: "xhigh",
      max: "max",
    },
    compat: {
      forceAdaptiveThinking: true,
      supportsMidConvoSystemMessages: true,
      supportsTemperature: false,
    },
  },
  "xai/grok-4.5": {
    id: "xai/grok-4.5",
    name: "Grok 4.5",
    api: "anthropic-messages",
    provider: GATEWAY_PROVIDER,
    baseUrl: GATEWAY_BASE_URL,
    reasoning: true,
    input: ["text", "image"],
    cost: {
      input: 2,
      output: 6,
      cacheRead: 0.3,
      cacheWrite: 0,
    },
    contextWindow: 500_000,
    maxTokens: 500_000,
  },
  // Metadata from https://ai-gateway.vercel.sh/v1/models.
  "openai/gpt-6-luna": {
    id: "openai/gpt-6-luna",
    name: "GPT-6 Luna",
    api: "anthropic-messages",
    provider: GATEWAY_PROVIDER,
    baseUrl: GATEWAY_BASE_URL,
    reasoning: true,
    input: ["text", "image"],
    cost: {
      input: 0.1,
      output: 0.5,
      cacheRead: 0.01,
      cacheWrite: 0.125,
      tiers: [
        {
          inputTokensAbove: 272_000,
          input: 0.2,
          output: 0.75,
          cacheRead: 0.02,
          cacheWrite: 0.25,
        },
      ],
    },
    contextWindow: 1_050_000,
    maxTokens: 128_000,
    thinkingLevelMap: {
      xhigh: "xhigh",
      max: "max",
    },
    compat: {
      supportsMidConvoSystemMessages: true,
    },
  },
  "openai/gpt-6-astra": {
    id: "openai/gpt-6-astra",
    name: "GPT-6 Astra",
    api: "anthropic-messages",
    provider: GATEWAY_PROVIDER,
    baseUrl: GATEWAY_BASE_URL,
    reasoning: true,
    input: ["text", "image"],
    cost: {
      input: 10,
      output: 50,
      cacheRead: 1,
      cacheWrite: 12.5,
      tiers: [
        {
          inputTokensAbove: 272_000,
          input: 20,
          output: 75,
          cacheRead: 2,
          cacheWrite: 25,
        },
      ],
    },
    contextWindow: 1_050_000,
    maxTokens: 128_000,
    thinkingLevelMap: {
      xhigh: "xhigh",
      max: "max",
    },
    compat: {
      supportsTemperature: false,
    },
  },
};
/** Find a gateway or subscription model via overrides, then Pi's catalog. */
export function findGatewayModel(modelId: string): Model<Api> | undefined {
  const subscription = parseSubscriptionModelId(modelId);
  if (subscription) {
    return listSubscriptionModels(subscription.provider).find(
      (model: Model<Api>) => model.id === subscription.modelId,
    );
  }
  return (
    GATEWAY_MODEL_OVERRIDES[modelId] ??
    getModels(GATEWAY_PROVIDER).find(
      (model: Model<Api>) => model.id === modelId,
    )
  );
}

/** Resolve a gateway or subscription model via overrides or Pi's catalog. */
export function resolveGatewayModel(modelId: string): Model<Api> {
  const matched = findGatewayModel(modelId);
  if (!matched) {
    throw new Error(`Unknown model id: ${modelId}`);
  }
  if (matched.provider !== GATEWAY_PROVIDER) {
    return matched;
  }
  // AI Gateway groups requests into a session by `x-session-affinity`. Pi
  // sends it only for calls that pass a `sessionId`.
  return {
    ...matched,
    compat: { ...matched.compat, sendSessionAffinityHeaders: true },
  };
}
