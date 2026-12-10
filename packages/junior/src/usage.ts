import * as z from "zod";
import { usageSchema } from "@/usage-schema";
import type { Usage, UsageCost } from "@/usage-schema";

/** Estimated USD cost reported by pi-ai for one or more model calls. */
export type AgentTurnCost = UsageCost;

export const agentTurnUsageSchema = usageSchema;

/**
 * Structured token and cost usage captured for a single agent turn.
 *
 * Mirrors the fields pi-ai emits on `AssistantMessage.usage` (see
 * `@earendil-works/pi-ai` `Usage`) so diagnostics carry every counter the
 * provider normalizes into the pi-ai shape as its own item. Renderers decide
 * whether to display a breakdown or a single aggregate.
 */
export type AgentTurnUsage = Usage;

/**
 * Direct OAuth providers whose model calls a person's own plan pays for, not
 * AI Gateway. Usage keeps their share of the cost in `cost.subscription`.
 */
export const SUBSCRIPTION_PROVIDERS = ["anthropic", "openai-codex"] as const;

const COMPONENT_USAGE_FIELDS = [
  "inputTokens",
  "outputTokens",
  "cachedInputTokens",
  "cacheCreationTokens",
] as const satisfies ReadonlyArray<keyof AgentTurnUsage>;

const COST_COMPONENT_FIELDS = [
  "input",
  "output",
  "cacheRead",
  "cacheWrite",
] as const satisfies ReadonlyArray<keyof AgentTurnCost>;

/** Return whether any token counter is present on a usage record. */
export function hasAgentTurnUsage(
  usage: AgentTurnUsage | undefined,
): usage is AgentTurnUsage {
  return Boolean(
    usage &&
    (Object.entries(usage).some(
      ([field, value]) =>
        field !== "cost" && typeof value === "number" && Number.isFinite(value),
    ) ||
      Object.values(usage.cost ?? {}).some(
        (value) => typeof value === "number" && Number.isFinite(value),
      )),
  );
}

function getFiniteCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : undefined;
}

function getFiniteCost(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, value)
    : undefined;
}

function addCost(left: number | undefined, right: number): number {
  return Math.round(((left ?? 0) + right) * 1e12) / 1e12;
}

function getComponentTotal(usage: AgentTurnUsage): number | undefined {
  let total: number | undefined;
  for (const field of COMPONENT_USAGE_FIELDS) {
    const value = getFiniteCount(usage[field]);
    if (value === undefined) continue;
    total = (total ?? 0) + value;
  }
  return total;
}

/** Estimated total USD cost from one usage record, when any cost field is present. */
export function agentTurnCostUsd(
  usage: AgentTurnUsage | undefined,
): number | undefined {
  if (!usage?.cost) return undefined;
  const total = getFiniteCost(usage.cost.total);
  if (total !== undefined) return total;
  let componentTotal = 0;
  let hasComponent = false;
  for (const field of COST_COMPONENT_FIELDS) {
    const value = getFiniteCost(usage.cost[field]);
    if (value === undefined) continue;
    hasComponent = true;
    componentTotal = addCost(componentTotal, value);
  }
  return hasComponent ? componentTotal : undefined;
}

// Sum cost records. The sum's `total` adds each record's own total, its
// `total` or else its components, so a record without `total` still counts.
// A sum of records without `total` keeps only components, as they were.
function addCosts(
  costs: ReadonlyArray<AgentTurnCost | undefined>,
): AgentTurnCost | undefined {
  const sum: AgentTurnCost = {};
  let total: number | undefined;
  let hasTotal = false;
  for (const cost of costs) {
    if (!cost) continue;
    for (const field of [...COST_COMPONENT_FIELDS, "subscription"] as const) {
      const value = getFiniteCost(cost[field]);
      if (value === undefined) continue;
      sum[field] = addCost(sum[field], value);
    }
    hasTotal ||= getFiniteCost(cost.total) !== undefined;
    const costUsd = agentTurnCostUsd({ cost });
    if (costUsd !== undefined) total = addCost(total, costUsd);
  }
  if (hasTotal && total !== undefined) sum.total = total;
  return Object.keys(sum).length > 0 ? sum : undefined;
}

/** Total token count from one usage record, preferring component counters. */
export function agentTurnTotalTokens(
  usage: AgentTurnUsage | undefined,
): number | undefined {
  if (!usage) return undefined;
  const componentTotal = getComponentTotal(usage);
  if (componentTotal !== undefined) return componentTotal;
  return getFiniteCount(usage.totalTokens);
}

/** Aggregate token usage across slices without double-counting provider totals. */
export function addAgentTurnUsage(
  ...usages: Array<AgentTurnUsage | undefined>
): AgentTurnUsage | undefined {
  const components: AgentTurnUsage = {};
  let componentTotal: number | undefined;
  let totalOnlyTokens: number | undefined;
  let reasoningTokens: number | undefined;
  const cost = addCosts(usages.map((usage) => usage?.cost));

  for (const usage of usages) {
    if (!usage) continue;
    const reasoning = getFiniteCount(usage.reasoningTokens);
    if (reasoning !== undefined) {
      reasoningTokens = (reasoningTokens ?? 0) + reasoning;
    }
    const usageComponentTotal = getComponentTotal(usage);
    if (usageComponentTotal !== undefined) {
      componentTotal = (componentTotal ?? 0) + usageComponentTotal;
      for (const field of COMPONENT_USAGE_FIELDS) {
        const value = getFiniteCount(usage[field]);
        if (value === undefined) continue;
        components[field] = (components[field] ?? 0) + value;
      }
      continue;
    }

    const totalTokens = getFiniteCount(usage.totalTokens);
    if (totalTokens !== undefined) {
      totalOnlyTokens = (totalOnlyTokens ?? 0) + totalTokens;
    }
  }

  if (totalOnlyTokens !== undefined) {
    return {
      totalTokens: totalOnlyTokens + (componentTotal ?? 0),
      ...(reasoningTokens !== undefined ? { reasoningTokens } : undefined),
      ...(cost ? { cost } : undefined),
    };
  }

  const result: AgentTurnUsage = {
    ...components,
    ...(reasoningTokens !== undefined ? { reasoningTokens } : undefined),
    ...(cost ? { cost } : undefined),
  };
  return hasAgentTurnUsage(result) ? result : undefined;
}

const looseRecordSchema = z.record(z.string(), z.unknown());

function toFiniteTokenCount(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return undefined;
  }
  const rounded = Math.floor(value);
  return rounded >= 0 ? rounded : undefined;
}

function toFiniteCost(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

// pi-ai `Usage` field name -> our camelCase equivalent. This is the only shape
// that reaches the extractor today; pi-ai normalizes every provider response
// into this canonical set before we ever see it.
const PI_USAGE_FIELDS: ReadonlyArray<[string, keyof AgentTurnUsage]> = [
  ["input", "inputTokens"],
  ["output", "outputTokens"],
  ["cacheRead", "cachedInputTokens"],
  ["cacheWrite", "cacheCreationTokens"],
  ["reasoning", "reasoningTokens"],
  ["totalTokens", "totalTokens"],
];

const PI_COST_FIELDS = [
  "input",
  "output",
  "cacheRead",
  "cacheWrite",
  "total",
  "subscription",
] as const satisfies ReadonlyArray<keyof AgentTurnCost>;

function readPiUsage(source: unknown): AgentTurnUsage {
  const record = looseRecordSchema.safeParse(source);
  if (!record.success) {
    return {};
  }
  // Accept a pi-ai AssistantMessage (with `.usage`) or a bare Usage record.
  const nested = looseRecordSchema.safeParse(record.data["usage"]);
  const usage = nested.success ? nested.data : record.data;
  const summary: AgentTurnUsage = {};
  for (const [piKey, ourKey] of PI_USAGE_FIELDS) {
    const value =
      toFiniteTokenCount(usage[piKey]) ?? toFiniteTokenCount(usage[ourKey]);
    if (value !== undefined) {
      summary[ourKey] = value;
    }
  }
  const piCost = looseRecordSchema.safeParse(usage["cost"]);
  if (piCost.success) {
    const cost: AgentTurnCost = {};
    for (const field of PI_COST_FIELDS) {
      const value = toFiniteCost(piCost.data[field]);
      if (value !== undefined) {
        cost[field] = value;
      }
    }
    if (Object.keys(cost).length > 0) {
      summary.cost = cost;
    }
  }
  const subscriptionCost = subscriptionCostUsd(record.data, summary);
  if (subscriptionCost) {
    summary.cost = { ...summary.cost, subscription: subscriptionCost };
  }
  return summary;
}

// A message from a subscription provider puts its whole cost in
// `subscription`. A bare usage record keeps the share that it carries.
function subscriptionCostUsd(
  message: Record<string, unknown>,
  usage: AgentTurnUsage,
): number | undefined {
  const provider = message["provider"];
  if (!SUBSCRIPTION_PROVIDERS.some((id) => id === provider)) {
    return undefined;
  }
  return agentTurnCostUsd(usage);
}

/**
 * Sum pi-ai `Usage` counters across every source into an `AgentTurnUsage`.
 *
 * Callers pass every assistant message produced during a turn so the result
 * reflects the aggregate usage for the entire turn rather than a single model
 * call. Sources without a recognized usage record contribute nothing.
 */
export function extractGenAiUsageSummary(
  ...sources: unknown[]
): AgentTurnUsage {
  const summary: AgentTurnUsage = {};
  const singles = sources.map(readPiUsage);
  for (const single of singles) {
    for (const field of [
      "inputTokens",
      "outputTokens",
      "cachedInputTokens",
      "cacheCreationTokens",
      "reasoningTokens",
      "totalTokens",
    ] as const) {
      const value = single[field];
      if (value === undefined) continue;
      summary[field] = (summary[field] ?? 0) + value;
    }
  }
  const cost = addCosts(singles.map((single) => single.cost));
  if (cost) {
    summary.cost = cost;
  }
  return summary;
}
