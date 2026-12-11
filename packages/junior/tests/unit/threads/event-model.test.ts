import { describe, expect, it } from "vitest";
import { threadEventModel } from "@/threads/event-model";

function assistantMessage(provider: string, model: string) {
  return { type: "assistant_message", provider, model } as const;
}

describe("threadEventModel", () => {
  it("tells a direct subscription call from an AI Gateway call", () => {
    expect(
      threadEventModel(
        assistantMessage("anthropic", "claude-opus-5-5"),
        undefined,
      ),
    ).toEqual({ modelId: "anthropic:claude-opus-5-5" });
    expect(
      threadEventModel(
        assistantMessage("vercel-ai-gateway", "anthropic/claude-opus-5-5"),
        undefined,
      ),
    ).toEqual({ modelId: "anthropic/claude-opus-5-5" });
    expect(
      threadEventModel(assistantMessage("openai", "gpt-5"), undefined),
    ).toEqual({ modelId: "openai/gpt-5" });
  });
});
