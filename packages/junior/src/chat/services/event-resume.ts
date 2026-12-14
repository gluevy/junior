import type {
  Message,
  ToolCall,
  ToolResultMessage,
} from "@earendil-works/pi-ai";
import type { Actor } from "@/chat/actor";
import { MIN_WARMUP_PREFIX_TOKENS } from "@/chat/cache-warming/model";
import { CODEMODE_TOOL_NAME } from "@/chat/codemode/result";
import { EVENT_SYSTEM_ACTOR } from "@/chat/events/actor";
import { getToolActionRejectionMarker } from "@/chat/guardian/history";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import {
  hasTurnInput,
  isAssistantMessage,
  isToolResultMessage,
} from "@/chat/pi/transcript";
import { measuredInputTokens } from "@/chat/services/context-compaction-tokens";
import { trimToolResult } from "@/chat/services/tool-result-trimming";
import {
  EXECUTE_TOOL_NAME,
  executeToolInputSchema,
} from "@/chat/tool-support/catalog-tool-call";
import type { PlannedToolExposure } from "@/chat/tool-exposure";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import type { PiMessage } from "@/core/model/pi-messages";
import { sameActorIdentity } from "@/threads/provenance";

type Entry = {
  message: PiMessage;
  seq: number | undefined;
  actor?: Actor | undefined;
};
type Catalog = PlannedToolExposure["catalogTools"];
type Result = { call: ToolCall; message: ToolResultMessage; seq: number };

// Consecutive Events on the same profile reuse the first Event's prefix.
// A person's input, a missing Actor or a change within a Turn ends the scan.
function eventBoundary(history: readonly Entry[], modelId: string) {
  const model = resolveGatewayModel(modelId);
  let boundary = history.length;
  let eventFollows = true;
  for (let index = history.length - 1; index >= 0; index--) {
    const { message, actor } = history[index]!;
    if (hasTurnInput(message)) {
      if (!sameActorIdentity(actor, EVENT_SYSTEM_ACTOR)) return undefined;
      boundary = index;
      eventFollows = true;
    } else if (isAssistantMessage(message)) {
      if (!message.model || !message.provider) return undefined;
      if (message.model !== model.id || message.provider !== model.provider) {
        if (
          !eventFollows ||
          (measuredInputTokens(message) ?? 0) < MIN_WARMUP_PREFIX_TOKENS
        ) {
          return undefined;
        }
        return boundary;
      }
      eventFollows = false;
    }
  }
  return undefined;
}

// A parallel batch counts as one step. Decline the whole projection if we
// cannot pair each call with exactly one result and a stored source.
function completedBatches(
  history: readonly Entry[],
  boundary: number,
): Result[][] | undefined {
  const batches: Result[][] = [];
  let lastSeq = -1;
  for (let index = 0; index < history.length; index++) {
    const { message, seq } = history[index]!;
    // A replacement uses its own seq for items without a source Event.
    // Do not issue a read-back pointer for a shared or reordered seq.
    if (seq === undefined || seq <= lastSeq) return undefined;
    lastSeq = seq;
    if (isToolResultMessage(message)) return undefined;
    if (!isAssistantMessage(message)) continue;
    if (!Array.isArray(message.content)) return undefined;
    const calls = message.content.filter((part) => part.type === "toolCall");
    if (!calls.length) continue;
    const pending = new Map(calls.map((call) => [call.id, call]));
    const results: Result[] = [];
    if (index < boundary) batches.push(results);
    for (let remaining = calls.length; remaining > 0; remaining--) {
      const entry = history[++index];
      if (
        !entry ||
        entry.seq === undefined ||
        entry.seq <= lastSeq ||
        !isToolResultMessage(entry.message)
      ) {
        return undefined;
      }
      lastSeq = entry.seq;
      const result = entry.message;
      const call = pending.get(result.toolCallId);
      if (!call || call.name !== result.toolName) return undefined;
      pending.delete(call.id);
      const details = juniorToolOutputSchema.safeParse(result.details ?? {});
      if (
        !details.success ||
        details.data.awaits_answer ||
        (details.data["guardianActionRejection"] &&
          getToolActionRejectionMarker(result)?.decision === "ask")
      ) {
        return undefined;
      }
      const nested = details.data["calls"];
      if (
        call.name === CODEMODE_TOOL_NAME &&
        Array.isArray(nested) &&
        nested.some(
          (call: unknown) =>
            getToolActionRejectionMarker({ details: call })?.decision === "ask",
        )
      ) {
        return undefined;
      }
      if (
        index < boundary &&
        !result.isError &&
        !details.data.timed_out &&
        !details.data.continuation &&
        Array.isArray(result.content) &&
        result.content.every((part) => part.type === "text")
      ) {
        results.push({ call, message: result, seq: entry.seq });
      }
    }
  }
  return batches;
}

function isRead(call: ToolCall, catalog: Catalog): boolean {
  const name =
    call.name === EXECUTE_TOOL_NAME
      ? executeToolInputSchema.safeParse(call.arguments).data?.tool_name
      : call.name;
  return (
    name !== undefined && catalog[name]?.annotations?.readOnlyHint === true
  );
}

/**
 * Project old reads only when an Event crosses a model or provider boundary
 * on a large prefix. The caller supplies just the History before this Turn.
 * Match by object so new calls and a replacement never inherit old pointers.
 */
export function eventResume(
  history: readonly Entry[],
  modelId: string,
  catalog: Catalog,
): ((messages: Message[]) => Message[]) | undefined {
  const read = catalog["readConversationEvent"];
  if (!read || read.disabledReason) return undefined;
  const boundary = eventBoundary(history, modelId);
  if (boundary === undefined) return undefined;
  const batches = completedBatches(history, boundary);
  if (!batches || batches.length <= 2) return undefined;
  const replacements = new Map<PiMessage, Message>();
  for (const batch of batches.slice(0, -2)) {
    for (const { call, message, seq } of batch) {
      if (!isRead(call, catalog)) continue;
      const trimmed = trimToolResult(message, seq, "event");
      if (trimmed) replacements.set(message, trimmed.message);
    }
  }
  if (!replacements.size) return undefined;
  return (messages) =>
    messages.map((message) => replacements.get(message) ?? message);
}
