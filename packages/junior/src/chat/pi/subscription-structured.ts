/**
 * Schema-constrained JSON and choice-decision adapters for direct pi-ai OAuth
 * subscription models (which do not use the Vercel AI SDK gateway provider).
 */
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { Message, ThinkingLevel } from "@earendil-works/pi-ai/compat";
import type {
  Experimental_DecisionQuestion,
  Experimental_DecisionResult,
  Experimental_DecisionState,
} from "ai";
import * as z from "zod";
import type { ZodTypeAny } from "zod";
import type { GatewayCredential } from "@/chat/pi/gateway-auth";
import type { ModelStream } from "@/chat/pi/model-streams";
import { structuredOutputLengthError } from "@/chat/pi/object-completion";
import { createProviderError } from "@/chat/services/provider-error";

const SUBSCRIPTION_DECISION_TOKENS_PER_QUESTION = 96;
const SUBSCRIPTION_DECISION_MIN_TOKENS = 256;
const SUBSCRIPTION_DECISION_MAX_TOKENS = 4_096;

/** Callback that runs one direct pi-ai text completion. */
export type RunSubscriptionText = (params: {
  gatewayApiKey: string | undefined;
  resolveApiKey: (provider: string) => Promise<GatewayCredential>;
  stream: (
    ...args: Parameters<ModelStream>
  ) => Pick<ReturnType<ModelStream>, "result">;
  modelId: string;
  system?: string | undefined;
  messages: Message[];
  thinkingLevel?: ThinkingLevel;
  maxTokens?: number;
  signal?: AbortSignal | undefined;
  metadata?: Record<string, unknown>;
  promptName?: string;
}) => Promise<{ message: AssistantMessage; text: string }>;

function jsonCandidates(text: string): string[] {
  const trimmed = text.trim();
  const spans: Array<{ start: number; slice: string }> = [];
  const objStart = trimmed.indexOf("{");
  const objEnd = trimmed.lastIndexOf("}");
  if (objStart >= 0 && objEnd > objStart) {
    spans.push({ start: objStart, slice: trimmed.slice(objStart, objEnd + 1) });
  }
  const arrStart = trimmed.indexOf("[");
  const arrEnd = trimmed.lastIndexOf("]");
  if (arrStart >= 0 && arrEnd > arrStart) {
    spans.push({ start: arrStart, slice: trimmed.slice(arrStart, arrEnd + 1) });
  }
  spans.sort((a, b) => a.start - b.start);
  return [trimmed, ...spans.map((span) => span.slice)];
}

function parseValidatedJson<TSchema extends ZodTypeAny>(
  text: string,
  schema: TSchema,
): z.infer<TSchema> {
  let lastError: unknown;
  for (const candidate of jsonCandidates(text)) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      return schema.parse(parsed);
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

/** True when every decision question can run on the subscription adapter. */
export function supportsSubscriptionDecisions(
  questions: Record<string, Experimental_DecisionQuestion>,
): boolean {
  return Object.values(questions).every(
    (question) => question.type === "choice",
  );
}

/** Run a schema-constrained JSON completion via a subscription text stream. */
export async function completeObjectViaSubscription<TSchema extends ZodTypeAny>(
  runText: RunSubscriptionText,
  params: {
    gatewayApiKey: string | undefined;
    resolveApiKey: (provider: string) => Promise<GatewayCredential>;
    stream: Parameters<RunSubscriptionText>[0]["stream"];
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
  const { message, text } = await runText({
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
    const object = parseValidatedJson(text, params.schema);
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

/** Answer choice decision questions via a subscription text stream. */
export async function completeDecisionViaSubscription<
  const TQuestions extends Record<string, Experimental_DecisionQuestion>,
>(
  runText: RunSubscriptionText,
  params: {
    gatewayApiKey: string | undefined;
    resolveApiKey: (provider: string) => Promise<GatewayCredential>;
    stream: Parameters<RunSubscriptionText>[0]["stream"];
    modelId: string;
    state: Experimental_DecisionState;
    questions: TQuestions;
    signal?: AbortSignal | undefined;
    metadata?: Record<string, unknown>;
    promptName?: string;
  },
  maxTokensFor: (objectTokens: number) => number | undefined,
): Promise<{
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
  const objectTokens = Math.min(
    SUBSCRIPTION_DECISION_MAX_TOKENS,
    Math.max(
      SUBSCRIPTION_DECISION_MIN_TOKENS,
      entries.length * SUBSCRIPTION_DECISION_TOKENS_PER_QUESTION,
    ),
  );
  const result = await completeObjectViaSubscription(
    runText,
    {
      gatewayApiKey: params.gatewayApiKey,
      resolveApiKey: params.resolveApiKey,
      stream: params.stream,
      modelId: params.modelId,
      schema: z.object(questionSchemas),
      system:
        'Evaluate each decision question against the provided state and return a JSON object mapping each question key to {"choice": "<label>", "confidence": <number between 0 and 1>}. Give a calibrated confidence score reflecting how clear the evidence is.',
      prompt: `State:\n${stateText}\n\n${questionBlocks.join("\n\n")}`,
      maxTokens: objectTokens,
      signal: params.signal,
      metadata: params.metadata,
      promptName: params.promptName,
    },
    maxTokensFor(objectTokens),
  );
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
