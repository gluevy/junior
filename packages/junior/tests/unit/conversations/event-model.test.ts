import { describe, expect, it } from "vitest";
import { conversationEventModel } from "@/conversations/event-model";

function assistantMessage(provider: string, model: string) {
  return { type: "assistant_message", provider, model } as const;
}

describe("conversationEventModel", () => {
  it("tells a direct subscription call from an AI Gateway call", () => {
    expect(
      conversationEventModel(
        assistantMessage("anthropic", "claude-opus-5-5"),
        undefined,
      ),
    ).toEqual({ modelId: "anthropic:claude-opus-5-5" });
    expect(
      conversationEventModel(
        assistantMessage("vercel-ai-gateway", "anthropic/claude-opus-5-5"),
        undefined,
      ),
    ).toEqual({ modelId: "anthropic/claude-opus-5-5" });
    expect(
      conversationEventModel(assistantMessage("openai", "gpt-5"), undefined),
    ).toEqual({ modelId: "openai/gpt-5" });
  });
});
