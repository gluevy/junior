import { describe, expect, it } from "vitest";
import { conversationMetricValues } from "@/conversations/metrics";
import { addAgentTurnUsage } from "@/usage";

describe("conversationMetricValues", () => {
  it("records the part of the cost that personal subscriptions paid", () => {
    expect(
      conversationMetricValues({
        durationMs: 10,
        usage: { cost: { total: 0.003, subscription: 0.002 } },
      }),
    ).toMatchObject({
      cost_micro_usd: 3_000,
      subscription_cost_micro_usd: 2_000,
    });
  });

  it("counts a slice priced only by components with a slice priced by total", () => {
    // $2 on a personal plan, then $3 on AI Gateway, as a checkpoint sums them.
    const usage = addAgentTurnUsage(
      { cost: { input: 2, subscription: 2 } },
      { cost: { total: 3 } },
    );

    expect(conversationMetricValues({ durationMs: 10, usage })).toMatchObject({
      cost_micro_usd: 5_000_000,
      subscription_cost_micro_usd: 2_000_000,
    });
  });

  it("never records more subscription spend than the whole cost", () => {
    expect(
      conversationMetricValues({
        durationMs: 10,
        usage: { cost: { total: 0.001, subscription: 0.005 } },
      }),
    ).toMatchObject({
      cost_micro_usd: 1_000,
      subscription_cost_micro_usd: 1_000,
    });
  });

  it("writes no subscription row for AI Gateway spend", () => {
    expect(
      conversationMetricValues({
        durationMs: 10,
        usage: { cost: { total: 0.001 } },
      }).subscription_cost_micro_usd,
    ).toBeUndefined();
  });
});
