import { calculateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { MIN_WARMUP_PREFIX_TOKENS } from "@/chat/cache-warming/model";
import type { PiMessage } from "@/core/model/pi-messages";
import { hasCompactedThreadContext } from "@/chat/services/context-compaction-marker";
import { estimateMessagesTokens } from "@/chat/services/token-estimate";

function timestampOf(message: PiMessage): number | undefined {
  const timestamp: unknown = message.timestamp;
  return typeof timestamp === "number" ? timestamp : undefined;
}

function latestSummaryIndex(messages: PiMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role === "user" && hasCompactedThreadContext([message])) {
      return index;
    }
  }
  return -1;
}

/**
 * Read the input size that the provider reported for one model call. Output
 * is left out: it is not part of the request that the call measured.
 */
export function measuredInputTokens(message: PiMessage): number | undefined {
  if (message.role !== "assistant") return undefined;
  const { stopReason, usage } = message;
  if (!usage || stopReason === "aborted" || stopReason === "error") {
    return undefined;
  }
  const tokens =
    (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
  return tokens > 0 ? tokens : undefined;
}

// Pi 1.0 removed `estimateContextTokens` from agent-core. pi-ai's version also
// drops the usage of an assistant message that is stamped before any earlier
// message, such as after clock skew, and then estimates all history by size.
// Junior ignores measurements that predate the latest summary.
function fullHistoryUsage(messages: PiMessage[], summaryIndex: number) {
  let measured: { tokens: number; index: number } | undefined;
  let next: { tokens: number; provider: string; model: string } | undefined;
  for (let index = messages.length - 1; index > summaryIndex; index--) {
    const message = messages[index]!;
    if (
      message.role !== "assistant" ||
      message.stopReason === "aborted" ||
      message.stopReason === "error" ||
      !message.usage
    ) {
      continue;
    }
    const tokens = calculateContextTokens(message.usage);
    if (!(tokens > 0)) continue;
    // Compare adjacent calls at a profile change. A shorter Event can
    // grow past the original input before a person resumes full History.
    if (
      next &&
      (message.provider !== next.provider || message.model !== next.model)
    ) {
      if (
        tokens <= next.tokens ||
        (measuredInputTokens(message) ?? 0) < MIN_WARMUP_PREFIX_TOKENS
      )
        break;
      measured = { tokens, index };
    }
    measured ??= { tokens, index };
    next = { tokens, provider: message.provider, model: message.model };
  }
  return measured;
}

export function estimateHistoryTokens(
  messages: PiMessage[],
  modelId: string,
  requestOverheadTokens = 0,
): number {
  const summaryIndex = latestSummaryIndex(messages);
  const usage = fullHistoryUsage(messages, summaryIndex);
  const summaryAt =
    summaryIndex < 0 ? undefined : timestampOf(messages[summaryIndex]!);
  const usageAt = usage ? timestampOf(messages[usage.index]!) : undefined;
  if (
    usage &&
    usageAt !== undefined &&
    (summaryAt === undefined || usageAt > summaryAt)
  ) {
    return (
      usage.tokens +
      estimateMessagesTokens(messages.slice(usage.index + 1), modelId)
    );
  }
  return estimateReplacementTokens(messages, modelId, requestOverheadTokens);
}

export function measuredReplacementTokens(
  messages: PiMessage[],
): number | undefined {
  const summaryIndex = latestSummaryIndex(messages);
  if (summaryIndex < 0) return undefined;
  const summaryAt = timestampOf(messages[summaryIndex]!);
  if (summaryAt === undefined) return undefined;
  for (const message of messages.slice(summaryIndex + 1)) {
    const timestamp = timestampOf(message);
    if (timestamp === undefined || timestamp <= summaryAt) {
      const role = message.role;
      if (role !== "user" && role !== "system") return undefined;
      continue;
    }
    const tokens = measuredInputTokens(message);
    if (tokens !== undefined) return tokens;
  }
  return undefined;
}

export function estimateReplacementTokens(
  messages: PiMessage[],
  modelId: string,
  requestOverheadTokens = 0,
): number {
  return requestOverheadTokens + estimateMessagesTokens(messages, modelId);
}
