import { describe, expect, it } from "vitest";
import {
  saveSubscriptionCredential,
  SubscriptionCredentialMissingError,
} from "@/chat/pi/subscription-auth";
import { backgroundCompactionApiKey } from "@/chat/services/background-compaction";
import type { ModelCallRequest } from "@/core/turn/advance";
import { requestBeforeModelCall } from "@/turn-steps/background-compaction";
import { useAppContext } from "../../fixtures/app-context";
import { toolboxAppInput } from "../../fixtures/toolbox-api";

// A core Turn on a personal subscription keeps its owner in the request
// prefix, so the background summary runs on that owner's credential only.

// Config requires a database URL; these tests open no database.
const testApp = useAppContext(() => toolboxAppInput());
const OWNER = "user-a";
const CLAUDE_MODEL = "anthropic:claude-opus-5-5";

function modelRequest(subscriptionUserId?: string): ModelCallRequest {
  return {
    historyVersion: 1,
    history: [],
    systemPrompt: "You are Junior.",
    baseSystemPrompt: "You are Junior.",
    newMessages: [],
    tools: [],
    model: {
      id: CLAUDE_MODEL,
      reasoning: "medium",
      recordContent: false,
      refusalFallbackId: null,
      ...(subscriptionUserId ? { subscriptionUserId } : undefined),
    },
    session: "session-1",
  };
}

async function savedPrefix(request: ModelCallRequest) {
  const app = testApp();
  await requestBeforeModelCall(
    {
      app,
      bot: { contextWindowTokens: 400_000 },
      queue: { send: async () => undefined },
    },
    { conversationId: "conversation-1", turnId: "turn-1" },
    request,
    { compacted: false },
  );
  return await app.state.get<Record<string, unknown>>(
    "junior:turn-request-prefix:turn-1",
  );
}

describe("core background compaction on a personal subscription", () => {
  it("saves the Turn's subscription owner with its request prefix", async () => {
    expect(await savedPrefix(modelRequest(OWNER))).toMatchObject({
      modelId: CLAUDE_MODEL,
      subscriptionUserId: OWNER,
    });
  });

  it("resolves the summary's credential for the owner only", async () => {
    await saveSubscriptionCredential(
      testApp(),
      "anthropic",
      {
        type: "oauth",
        access: "owner-token",
        refresh: "owner-refresh",
        expires: Date.now() + 3_600_000,
      },
      { userId: OWNER },
    );

    await expect(
      backgroundCompactionApiKey(testApp(), "anthropic", OWNER),
    ).resolves.toBe("owner-token");
    await expect(
      backgroundCompactionApiKey(testApp(), "anthropic", undefined),
    ).rejects.toBeInstanceOf(SubscriptionCredentialMissingError);
  });
});
