import type {
  JsonObject,
  Message,
  ToolResultMessage,
} from "@earendil-works/pi-ai";
import { Type } from "@sinclair/typebox";
import { describe, expect, it } from "vitest";
import { eventResume } from "@/chat/services/event-resume";
import { tool } from "@/chat/tool-support/definition";
import { createAssistantMessage } from "../../fixtures/model-stream";

const modelId = "anthropic/claude-opus-5.5";
const definition = (readOnlyHint: boolean) =>
  tool({
    description: "Check a deploy.",
    annotations: {
      readOnlyHint,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: Type.Object({}),
  });
const catalog = {
  log: definition(true),
  deploy: definition(false),
  readConversationEvent: definition(true),
};

function batch(
  name: string,
  result: Partial<ToolResultMessage> = {},
): Message[] {
  const call = createAssistantMessage({
    type: "toolCalls",
    calls: [
      {
        id: name,
        name,
        arguments:
          name === "executeTool" ? { tool_name: "log", arguments: {} } : {},
      },
    ],
  });
  return [
    call,
    {
      role: "toolResult",
      toolCallId: name,
      toolName: name,
      content: [{ type: "text", text: "x".repeat(4_000) }],
      isError: false,
      timestamp: 1,
      ...result,
    },
  ];
}

function history(earlier: Message[], tokens = 60_000) {
  const last = createAssistantMessage({ type: "text", text: "Watching." });
  const messages: Message[] = [
    ...earlier,
    ...batch("log"),
    ...batch("log"),
    {
      ...last,
      model: "prior",
      provider: "prior",
      usage: { ...last.usage, cacheRead: tokens },
    },
  ];
  return messages.map((message, seq) => ({ message, seq }));
}

describe("Event resume", () => {
  it("shortens only completed reads, including reads through the catalog dispatcher", () => {
    const entries = history([
      ...batch("executeTool"),
      ...batch("deploy"),
      ...batch("unknown"),
      ...batch("log", { isError: true }),
      ...batch("log", { details: { timed_out: true } }),
      ...batch("log", { details: { continuation: { arguments: {} } } }),
      ...batch("log", {
        content: [
          { type: "text", text: "x".repeat(4_000) },
          { type: "image", mimeType: "image/png", data: "AA==" },
        ],
      }),
    ]);
    const original = entries.map(({ message }) => message);
    const project = eventResume(entries, modelId, catalog)!;
    const view = project(original);
    expect(JSON.stringify(view[1])).toContain("seq: 1");
    expect(JSON.stringify(original[1])).toContain("x".repeat(4_000));
    expect(view.slice(2)).toEqual(original.slice(2));
    // The same call id can occur again in later messages or after a swap.
    const replacement = structuredClone(original);
    expect(project(replacement)).toEqual(replacement);
  });

  it("keeps full History for a short request or a missing or contradictory source", () => {
    const read = batch("log");
    expect(eventResume(history(read, 1_000), modelId, catalog)).toBeUndefined();
    const missing = history(read).map((entry) =>
      entry.seq === 1 ? { ...entry, seq: undefined } : entry,
    );
    expect(eventResume(missing, modelId, catalog)).toBeUndefined();
    const badSeq = history(read).map((entry) =>
      entry.message.role === "toolResult" ? { ...entry, seq: 1 } : entry,
    );
    expect(eventResume(badSeq, modelId, catalog)).toBeUndefined();
    const replaced = history(read).map((entry) =>
      entry.seq === 0 ? { ...entry, seq: 1 } : entry,
    );
    expect(eventResume(replaced, modelId, catalog)).toBeUndefined();
    const malformed = history([
      ...read,
      ...batch("log", { details: { awaits_answer: true, continuation: {} } }),
    ]);
    expect(eventResume(malformed, modelId, catalog)).toBeUndefined();
    expect(
      eventResume(history(read), modelId, { log: catalog.log }),
    ).toBeUndefined();
    expect(
      eventResume(
        history([...read, ...batch("log", { toolCallId: "other" })]),
        modelId,
        catalog,
      ),
    ).toBeUndefined();
    expect(
      eventResume(history([...read, ...read.slice(0, 1)]), modelId, catalog),
    ).toBeUndefined();
  });

  it("keeps full History while an answer or Guardian confirmation may be pending", () => {
    const rejection = {
      version: 1,
      decision: "ask",
      reason: "Confirm this deploy.",
      priorRejection: {
        decision: "ask",
        input: {},
        reason: "Confirm this deploy.",
        tool: { name: "deploy", description: "Deploy" },
      },
    };
    const pending: JsonObject[] = [
      { awaits_answer: true },
      { guardianActionRejection: rejection },
    ];
    for (const details of pending) {
      const entries = history([
        ...batch("log"),
        ...batch("deploy", { details }),
      ]);
      expect(eventResume(entries, modelId, catalog)).toBeUndefined();
    }
    const script = batch("codemode", {
      details: { calls: [{ guardianActionRejection: rejection }] },
    });
    expect(
      eventResume(history([...batch("log"), ...script]), modelId, catalog),
    ).toBeUndefined();
  });
});
