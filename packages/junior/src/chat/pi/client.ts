import {
  calculateCost,
  type CacheRetention,
  type Message,
  type ThinkingLevel,
  type Tool,
} from "@earendil-works/pi-ai/compat";
import {
  findGatewayModel,
  GATEWAY_PROVIDER,
  isSubscriptionModelId,
  resolveGatewayModel,
} from "@/chat/pi/gateway-models";
import { createGatewayProvider } from "@ai-sdk/gateway";
import {
  getGatewayApiKey,
  resolveGatewayCredential,
  type GatewayCredential,
} from "@/chat/pi/gateway-auth";

export {
  getGatewayApiKey,
  getProviderApiKey,
  resolveGatewayCredential,
  resolveProviderCredential,
  type GatewayCredential,
} from "@/chat/pi/gateway-auth";
import {
  embedMany,
  experimental_decide,
  Experimental_DecisionRefusalError,
  generateImage,
  generateText,
  NoImageGeneratedError,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  Output,
  rerank,
  type EmbedEndEvent,
  type GeneratedFile,
  type Experimental_DecideEndEvent,
  type Experimental_DecisionQuestion,
  type Experimental_DecisionResult,
  type Experimental_DecisionState,
  type LanguageModelUsage,
} from "ai";

import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ModelStream } from "@/chat/pi/model-streams";
import * as z from "zod";
import type { ZodTypeAny } from "zod";
import {
  languageModelPiUsage,
  structuredOutputErrorCause,
  structuredOutputLengthError,
  structuredOutputTokenLimit,
} from "@/chat/pi/object-completion";
import {
  extractGenAiUsageAttributes,
  logException,
  logWarn,
  setSpanAttributes,
  withLogContext,
  type LogContext,
} from "@/chat/logging";
import {
  createProviderError,
  isProviderRetryError,
} from "@/chat/services/provider-error";
import { withChatRequestTelemetry } from "@/chat/pi/chat-span";

export const GEN_AI_PROVIDER_NAME = GATEWAY_PROVIDER;
export const GEN_AI_SERVER_ADDRESS = "ai-gateway.vercel.sh";
export const GEN_AI_SERVER_PORT = 443;
const GEN_AI_OPERATION_CHAT = "chat" as const;
const GEN_AI_OPERATION_EMBEDDINGS = "embeddings" as const;
const GEN_AI_OPERATION_RERANK = "rerank" as const;
// AI Gateway input rates in USD per million tokens. Keep estimates
// model-specific so unlisted configured models remain explicitly unknown.
const EMBEDDING_INPUT_COST_USD_PER_MILLION_TOKENS: Readonly<
  Record<string, number>
> = {
  "cohere/embed-v4.0": 0.12,
  "google/gemini-embedding-001": 0.15,
  "google/text-embedding-005": 0.025,
  "mistral/mistral-embed": 0.1,
  "openai/text-embedding-3-large": 0.13,
  "openai/text-embedding-3-small": 0.02,
  "openai/text-embedding-ada-002": 0.1,
  "voyage/voyage-3.5": 0.06,
  "voyage/voyage-3.5-lite": 0.02,
  "voyage/voyage-4": 0.06,
  "voyage/voyage-4-large": 0.12,
  "voyage/voyage-4-lite": 0.02,
};
// Decision models bill input tokens only.
const DECISION_INPUT_COST_USD_PER_MILLION_TOKENS: Readonly<
  Record<string, number>
> = {
  "openai/gpt-6-luna-decisions": 0.1,
  "typesafe-ai/jev": 0.042,
};

function decisionCostUsd(
  modelId: string,
  inputTokens: number | undefined,
): number | undefined {
  const costPerMillionTokens =
    DECISION_INPUT_COST_USD_PER_MILLION_TOKENS[modelId];
  return costPerMillionTokens === undefined || inputTokens === undefined
    ? undefined
    : (inputTokens * costPerMillionTokens) / 1_000_000;
}

function embeddingCostUsd(
  modelId: string,
  inputTokens: number,
): number | undefined {
  const costPerMillionTokens =
    EMBEDDING_INPUT_COST_USD_PER_MILLION_TOKENS[modelId];
  return costPerMillionTokens === undefined
    ? undefined
    : (inputTokens * costPerMillionTokens) / 1_000_000;
}

function inputCostAttributes(costUsd: number | undefined) {
  return extractGenAiUsageAttributes({
    cost: { input: costUsd, total: costUsd },
  });
}

/**
 * `ai` runs `onStart` and `onEnd` inside the span that the SDK's
 * `vercelAIIntegration` starts for the call. Spans are sent when they end, so
 * call attributes must be set here, not after the call returns.
 */
function aiSdkSpanCallbacks<TEndEvent>(
  attributes: Record<string, unknown>,
  endAttributes?: (event: TEndEvent) => Record<string, unknown>,
) {
  return {
    onStart: () => setSpanAttributes(attributes),
    onEnd: (event: TEndEvent) =>
      setSpanAttributes(endAttributes?.(event) ?? {}),
  };
}

function extractText(message: {
  content?: Array<{ type: string; text?: string }>;
}): string {
  return (message.content ?? [])
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text ?? "")
    .join("")
    .trim();
}

/** Derive `server.address` for a model's configured base URL. */
export function modelServerAddress(baseUrl: string | undefined): string {
  if (!baseUrl) {
    return GEN_AI_SERVER_ADDRESS;
  }
  try {
    return new URL(baseUrl).hostname || GEN_AI_SERVER_ADDRESS;
  } catch {
    return GEN_AI_SERVER_ADDRESS;
  }
}

/**
 * Execute a direct chat completion. The SDK's `piAiIntegration` records its
 * `gen_ai.chat` span.
 */
export async function completeText(params: {
  /** AI Gateway API key from config, for when Vercel OIDC is unavailable. */
  gatewayApiKey: string | undefined;
  /** Optional provider-aware credential resolver for subscription models. */
  resolveApiKey?: (provider: string) => Promise<GatewayCredential>;
  modelId: string;
  system?: string | undefined;
  messages: Message[];
  /** Tool definitions to send. They are part of the cached prompt prefix. */
  tools?: Tool[];
  /** `metadata` drops content even in a public Conversation. */
  messageAttributeMode?: "metadata";
  cacheRetention?: CacheRetention;
  thinkingLevel?: ThinkingLevel;
  maxTokens?: number;
  signal?: AbortSignal | undefined;
  metadata?: Record<string, unknown>;
  promptName?: string;
  /** AI Gateway session ID. Pass the Conversation ID to share its session. */
  sessionId?: string;
  /** The model stream of the app that makes the call. */
  stream: (
    ...args: Parameters<ModelStream>
  ) => Pick<ReturnType<ModelStream>, "result">;
}) {
  const model = resolveGatewayModel(params.modelId);
  const credential = params.resolveApiKey
    ? await params.resolveApiKey(model.provider)
    : await resolveGatewayCredential(params.gatewayApiKey);
  let message: AssistantMessage;
  try {
    message = await withLogContext(
      logContextFromMetadata(params.modelId, params.metadata),
      () =>
        withChatRequestTelemetry(
          {
            attributes: {
              "gen_ai.prompt.name": params.promptName,
              // A named side call, such as a Guardian review, is not the
              // Conversation's agent. Without its own name, Sentry gives it
              // the name of the agent span above it.
              "gen_ai.agent.name": params.promptName,
              "gen_ai.provider.auth_mode": credential.mode,
            },
            messageAttributeMode: params.messageAttributeMode,
          },
          () =>
            params
              .stream(
                model,
                {
                  systemPrompt: params.system,
                  messages: params.messages,
                  ...(params.tools ? { tools: params.tools } : undefined),
                },
                {
                  apiKey: credential.token,
                  maxTokens: params.maxTokens,
                  reasoning: params.thinkingLevel,
                  cacheRetention: params.cacheRetention,
                  signal: params.signal,
                  metadata: params.metadata,
                  sessionId: params.sessionId,
                },
              )
              .result(),
        ),
    );
  } catch (error) {
    throw createProviderError(error, { modelId: params.modelId });
  }
  if (message.stopReason === "error") {
    const providerMessage =
      message.errorMessage?.trim() || "Unknown provider error";
    logWarn("ai.completion.provider_error", {
      "gen_ai.provider.name": GEN_AI_PROVIDER_NAME,
      "gen_ai.operation.name": GEN_AI_OPERATION_CHAT,
      "gen_ai.request.model": params.modelId,
      "gen_ai.prompt.name": params.promptName,
      "exception.message": providerMessage,
    });
    throw createProviderError(providerMessage, { modelId: params.modelId });
  }

  return {
    message,
    text: extractText(message),
  };
}

function logContextFromMetadata(
  modelId: string,
  metadata: Record<string, unknown> | undefined,
): LogContext {
  const conversationId =
    typeof metadata?.["conversationId"] === "string" &&
    metadata["conversationId"]
      ? metadata["conversationId"]
      : undefined;
  const messageConversationId =
    typeof metadata?.["threadId"] === "string"
      ? metadata["threadId"]
      : undefined;
  const destinationName =
    typeof metadata?.["channelId"] === "string"
      ? metadata["channelId"]
      : undefined;
  const runId =
    typeof metadata?.["runId"] === "string" ? metadata["runId"] : undefined;

  return {
    modelId,
    ...(conversationId ? { conversationId } : undefined),
    ...(messageConversationId ? { messageConversationId } : undefined),
    ...(destinationName ? { destinationName } : undefined),
    ...(runId ? { runId } : undefined),
  };
}

function objectCompletionCost(
  modelId: string,
  usage: LanguageModelUsage,
): number | undefined {
  const counts = languageModelPiUsage(usage);
  const { input = 0, output = 0, cacheRead = 0, cacheWrite = 0 } = counts;
  if (Object.keys(counts).length === 0) {
    return undefined;
  }

  return calculateCost(resolveGatewayModel(modelId), {
    input,
    output,
    cacheRead,
    cacheWrite,
    ...(counts.reasoning !== undefined
      ? { reasoning: counts.reasoning }
      : undefined),
    totalTokens: usage.totalTokens ?? input + output + cacheRead + cacheWrite,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  }).total;
}

/** Estimate cost without changing the outcome of a successful completion. */
function bestEffortObjectCompletionCost(
  modelId: string,
  usage: LanguageModelUsage,
): number | undefined {
  try {
    return objectCompletionCost(modelId, usage);
  } catch (error) {
    logWarn("ai.completion.cost_estimate.failed", {
      "exception.message":
        error instanceof Error ? error.message : String(error),
      "gen_ai.request.model": modelId,
    });
    return undefined;
  }
}

function parseJsonCandidate(text: string): unknown {
  const trimmed = text.trim();
  const candidates: string[] = [trimmed];
  const objStart = trimmed.indexOf("{");
  const objEnd = trimmed.lastIndexOf("}");
  if (objStart >= 0 && objEnd > objStart) {
    candidates.push(trimmed.slice(objStart, objEnd + 1));
  }
  const arrStart = trimmed.indexOf("[");
  const arrEnd = trimmed.lastIndexOf("]");
  if (arrStart >= 0 && arrEnd > arrStart) {
    candidates.push(trimmed.slice(arrStart, arrEnd + 1));
  }
  let lastError: unknown;
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new SyntaxError("Empty JSON response");
}

function formatDecisionInput(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  return JSON.stringify(value);
}

async function completeObjectViaSubscription<TSchema extends ZodTypeAny>(
  params: {
    gatewayApiKey: string | undefined;
    resolveApiKey: (provider: string) => Promise<GatewayCredential>;
    stream: Parameters<typeof completeText>[0]["stream"];
    modelId: string;
    schema: TSchema;
    system?: string;
    prompt: string;
    thinkingLevel?: ThinkingLevel;
    maxTokens?: number;
    signal?: AbortSignal | undefined;
    metadata?: Record<string, unknown>;
    promptName?: string;
  },
  maxOutputTokens: number | undefined,
): Promise<{ costUsd?: number; object: z.infer<TSchema> }> {
  let jsonSchema: string;
  try {
    jsonSchema = JSON.stringify(z.toJSONSchema(params.schema, { io: "input" }));
  } catch (error) {
    throw createProviderError(error, {
      kind: "invalid_response",
      modelId: params.modelId,
    });
  }
  const system = [
    params.system?.trim(),
    "Return ONLY a single valid JSON value matching this JSON Schema. Do not wrap in markdown or add prose.",
    jsonSchema,
  ]
    .filter(Boolean)
    .join("\n\n");
  const { message, text } = await completeText({
    gatewayApiKey: params.gatewayApiKey,
    resolveApiKey: params.resolveApiKey,
    stream: params.stream,
    modelId: params.modelId,
    system,
    messages: [{ role: "user", content: params.prompt, timestamp: Date.now() }],
    thinkingLevel: params.thinkingLevel,
    maxTokens: maxOutputTokens,
    signal: params.signal,
    metadata: params.metadata,
    promptName: params.promptName,
  });
  if (message.stopReason === "length" && text.length === 0) {
    throw createProviderError(structuredOutputLengthError(), {
      kind: "invalid_response",
      modelId: params.modelId,
    });
  }
  try {
    const parsed: unknown = parseJsonCandidate(text);
    const object = params.schema.parse(parsed);
    const costUsd = message.usage.cost.total;
    return {
      object,
      ...(Number.isFinite(costUsd) && costUsd >= 0 ? { costUsd } : undefined),
    };
  } catch (error) {
    throw createProviderError(error, {
      kind: "invalid_response",
      modelId: params.modelId,
    });
  }
}

/** Execute a schema-constrained completion via AI Gateway or a subscription. */
export async function completeObject<TSchema extends ZodTypeAny>(params: {
  /** AI Gateway API key from config, for when Vercel OIDC is unavailable. */
  gatewayApiKey: string | undefined;
  /** Optional provider-aware credential resolver for subscription models. */
  resolveApiKey?: (provider: string) => Promise<GatewayCredential>;
  /** Optional pi-ai stream used when `modelId` is a subscription model. */
  stream?: Parameters<typeof completeText>[0]["stream"];
  modelId: string;
  schema: TSchema;
  system?: string;
  prompt: string;
  thinkingLevel?: ThinkingLevel;
  /** Tokens for the object itself. Reasoning gets its own room on top. */
  maxTokens?: number;
  signal?: AbortSignal | undefined;
  metadata?: Record<string, unknown>;
  promptName?: string;
}): Promise<{ costUsd?: number; object: z.infer<TSchema> }> {
  // Plugins can name a model outside the catalog, so a miss sends the sum.
  const maxOutputTokens = structuredOutputTokenLimit(
    params.maxTokens,
    findGatewayModel(params.modelId)?.maxTokens,
  );
  if (
    isSubscriptionModelId(params.modelId) &&
    params.resolveApiKey &&
    params.stream
  ) {
    return await completeObjectViaSubscription(
      {
        ...params,
        resolveApiKey: params.resolveApiKey,
        stream: params.stream,
      },
      maxOutputTokens,
    );
  }
  const credential = await resolveGatewayCredential(params.gatewayApiKey);
  const provider = createGatewayProvider({ apiKey: credential.token });
  try {
    const result = await withLogContext(
      logContextFromMetadata(params.modelId, params.metadata),
      () =>
        generateText({
          model: provider.chat(params.modelId),
          output: Output.object({ schema: params.schema }),
          prompt: params.prompt,
          ...(params.system !== undefined
            ? { system: params.system }
            : undefined),
          ...(maxOutputTokens !== undefined ? { maxOutputTokens } : undefined),
          ...(params.signal !== undefined
            ? { abortSignal: params.signal }
            : undefined),
          ...(params.promptName
            ? { telemetry: { functionId: params.promptName } }
            : undefined),
          ...aiSdkSpanCallbacks({
            "gen_ai.prompt.name": params.promptName,
            "gen_ai.agent.name": params.promptName,
            "gen_ai.provider.auth_mode": credential.mode,
            "gen_ai.request.reasoning.level": params.thinkingLevel,
            "gen_ai.request.max_tokens": maxOutputTokens,
          }),
        }),
    );
    // When the budget runs out before any text, the SDK parses no output and
    // `result.output` throws a NoOutputGeneratedError without the finish
    // reason. Report it as a spent budget, like a truncated object.
    if (result.finishReason === "length" && result.text.length === 0) {
      throw createProviderError(structuredOutputLengthError(), {
        kind: "invalid_response",
        modelId: params.modelId,
      });
    }
    const object = result.output as z.infer<TSchema>;
    const costUsd = bestEffortObjectCompletionCost(
      params.modelId,
      result.usage,
    );
    return {
      object,
      ...(costUsd !== undefined ? { costUsd } : undefined),
    };
  } catch (error) {
    if (NoObjectGeneratedError.isInstance(error)) {
      throw createProviderError(structuredOutputErrorCause(error), {
        kind: "invalid_response",
        modelId: params.modelId,
      });
    }
    if (NoOutputGeneratedError.isInstance(error)) {
      throw createProviderError(error, {
        kind: "invalid_response",
        modelId: params.modelId,
      });
    }
    throw createProviderError(error, { modelId: params.modelId });
  }
}

/** True when every decision question can run on the subscription adapter. */
export function supportsSubscriptionDecisions(
  questions: Record<string, Experimental_DecisionQuestion>,
): boolean {
  return Object.values(questions).every(
    (question) => question.type === "choice",
  );
}

const SUBSCRIPTION_DECISION_TOKENS_PER_QUESTION = 96;
const SUBSCRIPTION_DECISION_MIN_TOKENS = 256;
const SUBSCRIPTION_DECISION_MAX_TOKENS = 4_096;

async function completeDecisionViaSubscription<
  const TQuestions extends Record<string, Experimental_DecisionQuestion>,
>(params: {
  gatewayApiKey: string | undefined;
  resolveApiKey: (provider: string) => Promise<GatewayCredential>;
  stream: Parameters<typeof completeText>[0]["stream"];
  modelId: string;
  state: Experimental_DecisionState;
  questions: TQuestions;
  signal?: AbortSignal | undefined;
  metadata?: Record<string, unknown>;
  promptName?: string;
}): Promise<{
  answers: Experimental_DecisionResult<TQuestions>["answers"];
  costUsd?: number;
}> {
  const entries = Object.entries(params.questions);
  const questionSchemas: Record<string, ZodTypeAny> = {};
  const allowedByKey = new Map<string, Set<string>>();
  const questionBlocks: string[] = [];
  for (const [key, question] of entries) {
    if (question.type !== "choice") {
      throw new Error(`Unsupported subscription decision question type.`);
    }
    const choices = Object.keys(question.criteria);
    allowedByKey.set(key, new Set(choices));
    const [first, ...rest] = choices;
    const choiceSchema = first ? z.enum([first, ...rest]) : z.string();
    questionSchemas[key] = z.object({
      choice: choiceSchema,
      confidence: z.number().min(0).max(1).optional(),
    });
    const criteriaLines = Object.entries(question.criteria).map(
      ([choice, desc]) => `  - ${choice}: ${formatDecisionInput(desc)}`,
    );
    questionBlocks.push(
      `Question "${key}":\n${formatDecisionInput(question.instructions)}\nChoices:\n${criteriaLines.join("\n")}`,
    );
  }
  const stateText = formatDecisionInput(params.state);
  const maxTokens = Math.min(
    SUBSCRIPTION_DECISION_MAX_TOKENS,
    Math.max(
      SUBSCRIPTION_DECISION_MIN_TOKENS,
      entries.length * SUBSCRIPTION_DECISION_TOKENS_PER_QUESTION,
    ),
  );
  const result = await completeObject({
    gatewayApiKey: params.gatewayApiKey,
    resolveApiKey: params.resolveApiKey,
    stream: params.stream,
    modelId: params.modelId,
    schema: z.object(questionSchemas),
    system:
      'Evaluate each decision question against the provided state and return a JSON object mapping each question key to {"choice": "<label>", "confidence": <number between 0 and 1>}. Give a calibrated confidence score reflecting how clear the evidence is.',
    prompt: `State:\n${stateText}\n\n${questionBlocks.join("\n\n")}`,
    maxTokens,
    signal: params.signal,
    metadata: params.metadata,
    promptName: params.promptName,
  });
  const parsedChoiceSchema = z.object({
    choice: z.string(),
    confidence: z.number().min(0).max(1).optional(),
  });
  const answersSchema = z.custom<
    Experimental_DecisionResult<TQuestions>["answers"]
  >((value) => {
    if (!value || typeof value !== "object") return false;
    const record = Object.fromEntries(Object.entries(value));
    return entries.every(([key]) => {
      const answer: unknown = record[key];
      if (
        !answer ||
        typeof answer !== "object" ||
        !("type" in answer) ||
        answer.type !== "choice" ||
        !("choice" in answer)
      ) {
        return false;
      }
      const choice = answer.choice;
      return (
        typeof choice === "string" &&
        (allowedByKey.get(key)?.has(choice) ?? false)
      );
    });
  });
  const answers = answersSchema.parse(
    Object.fromEntries(
      entries.map(([key]) => {
        const entry = parsedChoiceSchema.parse(result.object[key]);
        return [
          key,
          {
            type: "choice" as const,
            choice: entry.choice,
            ...(entry.confidence !== undefined
              ? { probabilities: { [entry.choice]: entry.confidence } }
              : undefined),
          },
        ];
      }),
    ),
  );
  return {
    answers,
    ...(result.costUsd !== undefined ? { costUsd: result.costUsd } : undefined),
  };
}

/** Answer typed decision questions via AI Gateway or a subscription. */
export async function completeDecision<
  const TQuestions extends Record<string, Experimental_DecisionQuestion>,
>(params: {
  /** AI Gateway API key from config, for when Vercel OIDC is unavailable. */
  gatewayApiKey: string | undefined;
  /** Optional provider-aware credential resolver for subscription models. */
  resolveApiKey?: (provider: string) => Promise<GatewayCredential>;
  /** Optional pi-ai stream used when `modelId` is a subscription model. */
  stream?: Parameters<typeof completeText>[0]["stream"];
  modelId: string;
  state: Experimental_DecisionState;
  questions: TQuestions;
  signal?: AbortSignal | undefined;
  metadata?: Record<string, unknown>;
  promptName?: string;
}): Promise<{
  answers: Experimental_DecisionResult<TQuestions>["answers"];
  costUsd?: number;
}> {
  if (
    isSubscriptionModelId(params.modelId) &&
    params.resolveApiKey &&
    params.stream &&
    supportsSubscriptionDecisions(params.questions)
  ) {
    return await completeDecisionViaSubscription({
      ...params,
      resolveApiKey: params.resolveApiKey,
      stream: params.stream,
    });
  }
  const credential = await resolveGatewayCredential(params.gatewayApiKey);
  const provider = createGatewayProvider({ apiKey: credential.token });
  try {
    const result = await withLogContext(
      logContextFromMetadata(params.modelId, params.metadata),
      () =>
        experimental_decide({
          model: provider.decisionModel(params.modelId),
          state: params.state,
          questions: params.questions,
          ...(params.signal !== undefined
            ? { abortSignal: params.signal }
            : undefined),
          ...aiSdkSpanCallbacks(
            {
              "gen_ai.prompt.name": params.promptName,
              "gen_ai.agent.name": params.promptName,
              "gen_ai.provider.auth_mode": credential.mode,
            },
            (event: Experimental_DecideEndEvent) =>
              inputCostAttributes(
                decisionCostUsd(params.modelId, event.usage.inputTokens),
              ),
          ),
        }),
    );
    const costUsd = decisionCostUsd(params.modelId, result.usage.inputTokens);
    return {
      answers: result.answers,
      ...(costUsd !== undefined ? { costUsd } : undefined),
    };
  } catch (error) {
    throw createProviderError(error, {
      ...(Experimental_DecisionRefusalError.isInstance(error)
        ? { kind: "invalid_response" }
        : undefined),
      modelId: params.modelId,
    });
  }
}

/** Map the input type to the provider option for models that embed queries and documents differently. */
function embeddingProviderOptions(
  modelId: string,
  inputType: "document" | "query" | undefined,
): { voyage: { inputType: "document" | "query" } } | undefined {
  if (inputType === undefined || !modelId.startsWith("voyage/")) {
    return undefined;
  }
  return { voyage: { inputType } };
}

/** The vector size, when there is one vector per text and all have it. */
function embeddingDimensions(
  embeddings: unknown[],
  count: number,
): number | undefined {
  const first: unknown = embeddings[0];
  const dimensions = Array.isArray(first) ? first.length : 0;
  return embeddings.length === count &&
    dimensions > 0 &&
    embeddings.every(
      (embedding) =>
        Array.isArray(embedding) && embedding.length === dimensions,
    )
    ? dimensions
    : undefined;
}

/** Generate text embeddings through the host-owned AI Gateway provider. */
export async function embedTexts(params: {
  /** AI Gateway API key from config, for when Vercel OIDC is unavailable. */
  gatewayApiKey: string | undefined;
  inputType?: "document" | "query";
  modelId: string;
  texts: string[];
  signal?: AbortSignal | undefined;
  metadata?: Record<string, unknown>;
}): Promise<{
  costUsd?: number;
  dimensions: number;
  model: string;
  provider: string;
  vectors: number[][];
}> {
  const texts = params.texts.map((text) => text.trim());
  if (texts.length === 0 || texts.some((text) => text.length === 0)) {
    throw new Error("Embedding text is required.");
  }
  const credential = await resolveGatewayCredential(params.gatewayApiKey);
  const provider = createGatewayProvider({ apiKey: credential.token });
  const providerOptions = embeddingProviderOptions(
    params.modelId,
    params.inputType,
  );
  try {
    const result = await withLogContext(
      logContextFromMetadata(params.modelId, params.metadata),
      () =>
        embedMany({
          model: provider.embeddingModel(params.modelId),
          values: texts,
          ...(providerOptions !== undefined ? { providerOptions } : undefined),
          ...(params.signal !== undefined
            ? { abortSignal: params.signal }
            : undefined),
          ...aiSdkSpanCallbacks(
            { "gen_ai.provider.auth_mode": credential.mode },
            (event: EmbedEndEvent) => ({
              "gen_ai.embeddings.dimension.count": embeddingDimensions(
                event.embedding,
                texts.length,
              ),
              ...inputCostAttributes(
                embeddingCostUsd(params.modelId, event.usage.tokens),
              ),
            }),
          ),
        }),
    );
    const dimensions = embeddingDimensions(result.embeddings, texts.length);
    if (dimensions === undefined) {
      throw createProviderError(
        "Embedding provider returned invalid vectors.",
        {
          kind: "invalid_response",
          modelId: params.modelId,
        },
      );
    }
    const costUsd = embeddingCostUsd(params.modelId, result.usage.tokens);
    return {
      ...(costUsd !== undefined ? { costUsd } : undefined),
      dimensions,
      model: params.modelId,
      provider: GEN_AI_PROVIDER_NAME,
      vectors: result.embeddings,
    };
  } catch (error) {
    const providerError = createProviderError(error, {
      modelId: params.modelId,
    });
    if (isProviderRetryError(providerError)) {
      throw providerError;
    }

    logException(providerError, "ai.embeddings.failed", {
      "gen_ai.provider.name": GEN_AI_PROVIDER_NAME,
      "gen_ai.operation.name": GEN_AI_OPERATION_EMBEDDINGS,
      "gen_ai.request.model": params.modelId,
    });
    throw providerError;
  }
}

/** Read the billed cost that AI Gateway reports in provider metadata. */
export function gatewayCostUsd(providerMetadata: unknown): number | undefined {
  const cost = (
    providerMetadata as { gateway?: { cost?: unknown } } | undefined
  )?.gateway?.cost;
  const value = typeof cost === "string" ? Number(cost) : cost;
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

/** Score documents against one query through the host-owned AI Gateway provider. */
export async function rerankTexts(params: {
  /** AI Gateway API key from config, for when Vercel OIDC is unavailable. */
  gatewayApiKey: string | undefined;
  documents: string[];
  modelId: string;
  query: string;
  metadata?: Record<string, unknown>;
}): Promise<{ costUsd?: number; scores: number[] }> {
  const query = params.query.trim();
  if (!query || params.documents.length === 0) {
    throw new Error("Reranking query and documents are required.");
  }
  const credential = await resolveGatewayCredential(params.gatewayApiKey);
  const provider = createGatewayProvider({ apiKey: credential.token });
  try {
    const result = await withLogContext(
      logContextFromMetadata(params.modelId, params.metadata),
      () =>
        rerank({
          model: provider.rerankingModel(params.modelId),
          query,
          documents: params.documents,
          ...aiSdkSpanCallbacks({
            "gen_ai.provider.auth_mode": credential.mode,
            "app.rerank.document.count": params.documents.length,
          }),
        }),
    );
    // The SDK sorts by score. Plugins get scores in input order.
    const scores = params.documents.map(() => Number.NaN);
    for (const { originalIndex, score } of result.ranking) {
      scores[originalIndex] = score;
    }
    if (
      result.ranking.length !== params.documents.length ||
      !scores.every(Number.isFinite)
    ) {
      throw createProviderError("Reranking provider returned invalid scores.", {
        kind: "invalid_response",
        modelId: params.modelId,
      });
    }
    const costUsd = gatewayCostUsd(result.providerMetadata);
    return {
      ...(costUsd !== undefined ? { costUsd } : undefined),
      scores,
    };
  } catch (error) {
    const providerError = createProviderError(error, {
      modelId: params.modelId,
    });
    if (isProviderRetryError(providerError)) {
      throw providerError;
    }

    logException(providerError, "ai.rerank.failed", {
      "gen_ai.provider.name": GEN_AI_PROVIDER_NAME,
      "gen_ai.operation.name": GEN_AI_OPERATION_RERANK,
      "gen_ai.request.model": params.modelId,
    });
    throw providerError;
  }
}

const WEB_SEARCH_TOOL_NAME = "parallelSearch";

/** Run one AI Gateway parallel search. */
export async function searchWeb(params: {
  /** AI Gateway API key from config, for when Vercel OIDC is unavailable. */
  gatewayApiKey: string | undefined;
  modelId: string;
  query: string;
  maxResults: number;
  signal: AbortSignal;
  promptName?: string;
}) {
  // Use Junior's shared resolver so OIDC wins over a leftover team API key.
  // createGatewayProvider() alone prefers AI_GATEWAY_API_KEY and would keep
  // project attribution as unknown while the key remains set.
  const credential = await resolveGatewayCredential(params.gatewayApiKey);
  const provider = createGatewayProvider({ apiKey: credential.token });
  const response = await generateText({
    model: provider.chat(params.modelId),
    prompt: params.query,
    tools: {
      [WEB_SEARCH_TOOL_NAME]: provider.tools.parallelSearch({
        mode: "agentic",
        maxResults: params.maxResults,
      }),
    },
    toolChoice: { type: "tool", toolName: WEB_SEARCH_TOOL_NAME },
    abortSignal: params.signal,
    ...(params.promptName
      ? { telemetry: { functionId: params.promptName } }
      : undefined),
    ...aiSdkSpanCallbacks({
      "gen_ai.prompt.name": params.promptName,
      "gen_ai.agent.name": params.promptName,
      "gen_ai.provider.auth_mode": credential.mode,
    }),
  });
  const costUsd = gatewayCostUsd(response.providerMetadata);
  return {
    ...(costUsd !== undefined ? { costUsd } : undefined),
    outputs: response.toolResults
      .filter((result) => result.toolName === WEB_SEARCH_TOOL_NAME)
      .map((result): unknown => result.output),
  };
}

/** Generate or edit images with an AI Gateway image model. */
export async function generateImages(params: {
  /** AI Gateway API key from config, for when Vercel OIDC is unavailable. */
  gatewayApiKey: string | undefined;
  modelId: string;
  /** Input images make this an edit of those images. */
  prompt: string | { text: string; images: Buffer[] };
  fetch?: typeof fetch | undefined;
}): Promise<{ costUsd?: number; images: GeneratedFile[] }> {
  const provider = createGatewayProvider({
    apiKey: await getGatewayApiKey(params.gatewayApiKey),
    ...(params.fetch ? { fetch: params.fetch } : undefined),
  });
  try {
    const result = await generateImage({
      model: provider.imageModel(params.modelId),
      prompt: params.prompt,
      n: 1,
    });
    const costUsd = gatewayCostUsd(result.providerMetadata);
    return {
      ...(costUsd !== undefined ? { costUsd } : undefined),
      images: result.images,
    };
  } catch (error) {
    if (NoImageGeneratedError.isInstance(error)) return { images: [] };
    throw error;
  }
}
