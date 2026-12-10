import { describe, expect, it } from "vitest";
import { addAgentTurnUsage, extractGenAiUsageSummary } from "@/usage";
import { extractGenAiUsageAttributes } from "@/chat/logging";

describe("extractGenAiUsageSummary", () => {
  it("returns empty object for sources with no usage metadata", () => {
    expect(extractGenAiUsageSummary({}, undefined, null)).toEqual({});
  });

  it("captures the pi-ai AssistantMessage.usage shape", () => {
    const assistantMessage = {
      role: "assistant",
      usage: {
        input: 120,
        output: 45,
        cacheRead: 900,
        cacheWrite: 60,
        reasoning: 12,
        totalTokens: 1125,
        cost: {
          input: 0.001,
          output: 0.002,
          cacheRead: 0.0003,
          cacheWrite: 0.0004,
          total: 0.0037,
        },
      },
    };

    expect(extractGenAiUsageSummary(assistantMessage)).toEqual({
      inputTokens: 120,
      outputTokens: 45,
      cachedInputTokens: 900,
      cacheCreationTokens: 60,
      reasoningTokens: 12,
      totalTokens: 1125,
      cost: {
        input: 0.001,
        output: 0.002,
        cacheRead: 0.0003,
        cacheWrite: 0.0004,
        total: 0.0037,
      },
    });
  });

  it("keeps the cost that personal subscriptions paid in a mixed Turn", () => {
    const reply = (provider: string, total: number) => ({
      role: "assistant",
      provider,
      usage: { input: 10, output: 5, cost: { total } },
    });
    // Main steps on personal plans, and a fallback step on AI Gateway.
    const usage = extractGenAiUsageSummary(
      reply("anthropic", 0.003),
      reply("openai-codex", 0.001),
      reply("vercel-ai-gateway", 0.002),
      reply("anthropic", 0),
    );

    expect(usage.cost).toEqual({ total: 0.006, subscription: 0.004 });
    // A later slice adds its share, as checkpoints sum a Turn's slices.
    expect(
      addAgentTurnUsage(usage, extractGenAiUsageSummary(reply("anthropic", 1)))
        ?.cost,
    ).toEqual({ total: 1.006, subscription: 1.004 });
    expect(
      extractGenAiUsageSummary(reply("vercel-ai-gateway", 0.002)).cost,
    ).toEqual({ total: 0.002 });
  });

  it("adds a reply priced only by components to a reply priced by total", () => {
    const usage = extractGenAiUsageSummary(
      {
        role: "assistant",
        provider: "anthropic",
        usage: { cost: { input: 2 } },
      },
      {
        role: "assistant",
        provider: "vercel-ai-gateway",
        usage: { cost: { total: 3 } },
      },
    );

    // $2 on a personal plan and $3 on AI Gateway.
    expect(usage.cost).toEqual({ input: 2, subscription: 2, total: 5 });
    expect(
      addAgentTurnUsage(
        { cost: { input: 2, subscription: 2 } },
        { cost: { total: 3 } },
      )?.cost,
    ).toEqual({ input: 2, subscription: 2, total: 5 });
  });

  it("accepts a bare pi-ai Usage record as a source", () => {
    expect(
      extractGenAiUsageSummary({
        input: 10,
        output: 5,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 15,
      }),
    ).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      totalTokens: 15,
    });
  });

  it("sums usage across multiple sources (multi-message turn)", () => {
    const firstCall = {
      usage: {
        input: 100,
        output: 50,
        cacheRead: 10,
        cacheWrite: 0,
        totalTokens: 160,
      },
    };
    const secondCall = {
      usage: {
        input: 200,
        output: 30,
        cacheRead: 5,
        cacheWrite: 0,
        totalTokens: 235,
      },
    };

    expect(extractGenAiUsageSummary(firstCall, secondCall)).toEqual({
      inputTokens: 300,
      outputTokens: 80,
      cachedInputTokens: 15,
      cacheCreationTokens: 0,
      totalTokens: 395,
    });
  });

  it("ignores sources without a usage record while summing the rest", () => {
    const emptyAgentState = { messages: [] };
    const assistantMessage = {
      usage: {
        input: 10,
        output: 2,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 12,
      },
    };

    expect(
      extractGenAiUsageSummary(undefined, emptyAgentState, assistantMessage),
    ).toEqual({
      inputTokens: 10,
      outputTokens: 2,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      totalTokens: 12,
    });
  });

  it("maps cache token counters to current GenAI semantic attributes", () => {
    expect(
      extractGenAiUsageAttributes({
        inputTokens: 10,
        outputTokens: 2,
        cachedInputTokens: 4,
        cacheCreationTokens: 1,
        reasoningTokens: 1,
        cost: {
          input: 0.001,
          output: 0.002,
          cacheRead: 0.0003,
          cacheWrite: 0.0004,
          total: 0.0037,
        },
      }),
    ).toEqual({
      "gen_ai.usage.input_tokens": 15,
      "gen_ai.usage.output_tokens": 2,
      "gen_ai.usage.cache_read.input_tokens": 4,
      "gen_ai.usage.cache_creation.input_tokens": 1,
      "gen_ai.usage.cache_hit_ratio": 4 / 15,
      "gen_ai.usage.reasoning.output_tokens": 1,
      "app.cost.input_usd": 0.001,
      "app.cost.output_usd": 0.002,
      "app.cost.cache_read_usd": 0.0003,
      "app.cost.cache_write_usd": 0.0004,
      "app.cost.total_usd": 0.0037,
    });
  });
});
