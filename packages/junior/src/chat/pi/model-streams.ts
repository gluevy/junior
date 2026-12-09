import type { AppContext } from "@/app/context-types";
import { createModels, createProvider } from "@earendil-works/pi-ai";
import {
  stream as streamAnthropic,
  streamSimple as streamSimpleAnthropic,
} from "@earendil-works/pi-ai/api/anthropic-messages";
import {
  stream as streamOpenAICodex,
  streamSimple as streamSimpleOpenAICodex,
} from "@earendil-works/pi-ai/api/openai-codex-responses";
import {
  type Api,
  type Model,
  streamSimple,
} from "@earendil-works/pi-ai/compat";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { withEnabledGatewayProviders } from "@/chat/gateway-providers/routing";
import { withChatSpanAttributes } from "@/chat/pi/chat-span";
import { GATEWAY_PROVIDER } from "@/chat/pi/gateway-models";
import { withKeptSystemPrompt } from "./kept-system-prompt";

/** A pi-ai `streamSimple` function that one app owns. */
export type ModelStream = typeof streamSimple;

function isMessagesModel(
  model: Model<Api>,
): model is Model<"anthropic-messages"> {
  return model.api === "anthropic-messages";
}

function isOpenAICodexModel(
  model: Model<Api>,
): model is Model<"openai-codex-responses"> {
  return model.api === "openai-codex-responses";
}

/**
 * Build the model stream of one app. AI Gateway Messages calls carry the
 * `only` list of the providers that the app enables; direct subscription
 * providers (`anthropic`, `openai-codex`) call their pi-ai APIs directly
 * without dynamic `import()`, which rolldown breaks. Each request sends its
 * kept system prompt (`kept-system-prompt.ts`).
 */
export function modelStreamFor(
  app: Pick<AppContext, "state" | "gatewayProviderCopies">,
): ModelStream {
  const gatewayMessages = withEnabledGatewayProviders(
    app,
    streamSimpleAnthropic,
  );
  return withKeptSystemPrompt(app, (model, context, options) => {
    if (isMessagesModel(model)) {
      const normalized = normalizeContext(context);
      return model.provider === GATEWAY_PROVIDER
        ? gatewayMessages(model, normalized, options)
        : streamSimpleAnthropic(model, normalized, options);
    }
    if (isOpenAICodexModel(model)) {
      return streamSimpleOpenAICodex(model, normalizeContext(context), options);
    }
    return streamSimple(model, context, options);
  });
}

/**
 * `modelStreamFor` for callers that record no `gen_ai.chat` span of their
 * own. Messages calls go through an app-owned pi-ai `Models`, which the SDK's
 * `piAiIntegration` traces, and `withChatSpanAttributes` adds Junior's
 * attributes to that span.
 */
export function tracedModelStreamFor(
  app: Pick<AppContext, "state" | "gatewayProviderCopies">,
): ModelStream {
  const passThroughKeyAuth = (name: string) => ({
    apiKey: {
      name,
      resolve: async ({ credential }: { credential?: { key?: string } }) =>
        credential?.key ? { auth: { apiKey: credential.key } } : undefined,
    },
  });
  const models = createModels();
  models.setProvider(
    createProvider({
      id: GATEWAY_PROVIDER,
      // Each call passes its key. A call without one fails, as in
      // `modelStreamFor`: no env key fallback.
      auth: passThroughKeyAuth("Vercel AI Gateway API key"),
      models: [],
      api: {
        // Junior calls only `streamSimple`.
        stream: streamAnthropic,
        streamSimple: withChatSpanAttributes(
          withEnabledGatewayProviders(app, streamSimpleAnthropic),
        ),
      },
    }),
  );
  models.setProvider(
    createProvider({
      id: "anthropic",
      auth: passThroughKeyAuth("Anthropic API key"),
      models: [],
      api: {
        stream: streamAnthropic,
        streamSimple: withChatSpanAttributes(streamSimpleAnthropic),
      },
    }),
  );
  models.setProvider(
    createProvider({
      id: "openai-codex",
      auth: passThroughKeyAuth("OpenAI Codex API key"),
      models: [],
      api: {
        stream: streamOpenAICodex,
        streamSimple: streamSimpleOpenAICodex,
      },
    }),
  );
  return withKeptSystemPrompt(app, (model, context, options) =>
    isMessagesModel(model) || isOpenAICodexModel(model)
      ? models.streamSimple(model, context, options)
      : streamSimple(model, context, options),
  );
}
