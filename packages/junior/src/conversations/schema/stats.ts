import * as z from "zod";

// Conversation stats report schemas. Conversation detail and event schemas
// live in `conversation.ts`.

export const conversationStatsItemSchema = z
  .object({
    active: z.number(),
    conversations: z.number(),
    durationMs: z.number(),
    failed: z.number(),
    label: z.string(),
    costUsd: z.number().optional(),
    tokens: z.number().optional(),
  })
  .strict();

/** UTC day (`YYYY-MM-DD`) or hour (`YYYY-MM-DDTHH`) activity bucket key. */
export const conversationMetricBucketSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}(T\d{2})?$/);

export const conversationMetricDaySchema = z
  .object({
    cachedInputTokens: z.number().optional(),
    cacheCreationTokens: z.number().optional(),
    conversations: z.number(),
    costUsd: z.number().optional(),
    date: conversationMetricBucketSchema,
    durationMs: z.number(),
    inputTokens: z.number().optional(),
    /** Conversation cost split to `mergedCodeChanges`. */
    mergedCodeChangeCostUsd: z.number().optional(),
    /** Code changes merged in this bucket. */
    mergedCodeChanges: z.number().optional(),
    /** Part of `costUsd` that personal subscriptions paid. */
    subscriptionCostUsd: z.number().optional(),
    tokens: z.number().optional(),
  })
  .strict();

/**
 * Model spend of one UTC day, split by the Turn Actor. `people` counts the
 * verified people with a Turn that day. The other costs are overhead: Turns
 * whose Actor is not a verified person, split by their root Conversation.
 */
export const personSpendDaySchema = z
  .object({
    /** Overhead in Automation runs. */
    automationCostUsd: z.number(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    /** Overhead in Conversations that a verified person started. */
    eventCostUsd: z.number(),
    /** Median spend of one active person. Absent on a day with no person. */
    medianPersonCostUsd: z.number().optional(),
    /** Overhead in every other Conversation. */
    otherCostUsd: z.number(),
    people: z.number(),
    personCostUsd: z.number(),
    /** Part of `personCostUsd` that AI Gateway billed. */
    personGatewayCostUsd: z.number(),
    /** Part of `personCostUsd` that personal subscriptions paid. */
    personSubscriptionCostUsd: z.number(),
  })
  .strict();

/** Model spend in one trailing range, split by who paid for it. */
export const spendSplitSchema = z
  .object({
    gatewayCostUsd: z.number(),
    subscriptionCostUsd: z.number(),
    totalCostUsd: z.number(),
  })
  .strict();

/**
 * Spend in each trailing range of the time range selector: the last 24
 * hours, then the last 7, 30, and 90 UTC days.
 */
export const spendRangesSchema = z
  .object({
    1: spendSplitSchema,
    7: spendSplitSchema,
    30: spendSplitSchema,
    90: spendSplitSchema,
  })
  .strict();

/** Spend of one verified person, who counts once across their Identities. */
export const personSpendSchema = z
  .object({
    email: z.string(),
    name: z.string().optional(),
    ranges: spendRangesSchema,
    userId: z.string(),
  })
  .strict();

export const guardianMetricDaySchema = z
  .object({
    allow: z.number(),
    ask: z.number(),
    costUsd: z.number().optional(),
    date: conversationMetricBucketSchema,
    deny: z.number(),
    requests: z.number(),
  })
  .strict();

export const guardianStatsSchema = z
  .object({
    allow: z.number(),
    ask: z.number(),
    costUsd: z.number().optional(),
    deny: z.number(),
    metricDays: z.array(guardianMetricDaySchema),
    metricHours: z.array(guardianMetricDaySchema).optional(),
    metricSixHours: z.array(guardianMetricDaySchema).optional(),
    requests: z.number(),
  })
  .strict();

export const conversationStatsReportSchema = z
  .object({
    generatedAt: z.string(),
    guardian: guardianStatsSchema,
    metricDays: z.array(conversationMetricDaySchema),
    metricHours: z.array(conversationMetricDaySchema).optional(),
    metricSixHours: z.array(conversationMetricDaySchema).optional(),
    personSpendDays: z.array(personSpendDaySchema),
    /** Every person with a Turn in 90 days, by 30-day spend, highest first. */
    personSpendByUser: z.array(personSpendSchema),
    /** Spend of Turns with no verified person: Automations, Events, other. */
    overheadSpend: spendRangesSchema,
    source: z.literal("conversation_index"),
    windowEnd: z.string(),
    windowStart: z.string(),
  })
  .strict();

export type ConversationStatsItem = z.infer<typeof conversationStatsItemSchema>;
export type ConversationMetricDay = z.infer<typeof conversationMetricDaySchema>;
export type PersonSpendDay = z.infer<typeof personSpendDaySchema>;
export type SpendSplit = z.infer<typeof spendSplitSchema>;
export type SpendRanges = z.infer<typeof spendRangesSchema>;
export type PersonSpend = z.infer<typeof personSpendSchema>;
export type GuardianMetricDay = z.infer<typeof guardianMetricDaySchema>;
export type GuardianStats = z.infer<typeof guardianStatsSchema>;
export type ConversationStatsReport = z.infer<
  typeof conversationStatsReportSchema
>;
