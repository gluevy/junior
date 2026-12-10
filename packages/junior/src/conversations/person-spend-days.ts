import { and, eq, gte, inArray, lte, sql, type SQL } from "drizzle-orm";
import { alias, type AnyPgColumn } from "drizzle-orm/pg-core";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorConversationMetrics,
  juniorConversations,
  juniorIdentities,
  juniorUsers,
} from "@/db/schema";
import { verifiedActorWhere } from "@/people/person-report";

const metrics = juniorConversationMetrics;

/**
 * The spend of one verified person, or of every Turn with no verified person
 * when `userId` is null, on one UTC day. The `day*` and `week*` sums hold the
 * part since `dayStart` and `weekStart`, which do not fall on a UTC day.
 */
export interface PersonSpendRow {
  costMicroUsd: number;
  date: string;
  dayCostMicroUsd: number;
  daySubscriptionMicroUsd: number;
  email: string | null;
  name: string | null;
  subscriptionMicroUsd: number;
  userId: string | null;
  weekCostMicroUsd: number;
  weekSubscriptionMicroUsd: number;
}

/**
 * Read the model spend of each verified person per UTC day. A person is one
 * Junior user, so their Slack and web Identities count once. Every Run writes
 * a `duration_ms` row, so a person with no cost row counts with zero spend.
 * Rows are grouped by day and Identity before any join.
 */
export async function readPersonSpendDays(
  db: JuniorDatabase,
  options: { start: Date; end: Date; dayStart: Date; weekStart: Date },
): Promise<PersonSpendRow[]> {
  // Matches the `junior_conversation_metrics_utc_day_actor` statistics, so
  // the planner knows how few day and Identity groups there are and hashes
  // them instead of sorting every row. Format the day only after grouping.
  const day = sql<Date>`date_trunc('day', ${metrics.occurredAt} at time zone 'UTC')`;
  const sumOf = (
    metric: "cost_micro_usd" | "subscription_cost_micro_usd",
    since?: Date,
  ) =>
    sql<number>`coalesce(sum(${metrics.value}) FILTER (
      WHERE ${and(eq(metrics.metric, metric), since ? gte(metrics.occurredAt, since) : undefined)}
    ), 0)`;
  const identityDays = db
    .select({
      date: day.as("identity_day_date"),
      identityId: sql<string | null>`${metrics.actorIdentityId}`.as(
        "identity_day_identity_id",
      ),
      costMicroUsd: sumOf("cost_micro_usd").as("identity_day_micro_usd"),
      subscriptionMicroUsd: sumOf("subscription_cost_micro_usd").as(
        "identity_day_subscription_micro_usd",
      ),
      dayCostMicroUsd: sumOf("cost_micro_usd", options.dayStart).as(
        "identity_day_last_day_micro_usd",
      ),
      daySubscriptionMicroUsd: sumOf(
        "subscription_cost_micro_usd",
        options.dayStart,
      ).as("identity_day_last_day_subscription_micro_usd"),
      weekCostMicroUsd: sumOf("cost_micro_usd", options.weekStart).as(
        "identity_day_last_week_micro_usd",
      ),
      weekSubscriptionMicroUsd: sumOf(
        "subscription_cost_micro_usd",
        options.weekStart,
      ).as("identity_day_last_week_subscription_micro_usd"),
    })
    .from(metrics)
    .where(
      and(
        inArray(metrics.metric, [
          "duration_ms",
          "cost_micro_usd",
          "subscription_cost_micro_usd",
        ]),
        gte(metrics.occurredAt, options.start),
        lte(metrics.occurredAt, options.end),
      ),
    )
    .groupBy(day, metrics.actorIdentityId)
    .as("person_identity_days");
  // Null for a Turn with no Identity, or an Identity that is not a verified
  // person, so those Turns group into one row per day.
  const verified = <T>(value: SQL<T> | AnyPgColumn) =>
    sql<T | null>`CASE WHEN ${verifiedActorWhere()} THEN ${value} END`;
  const identityPeople = db
    .select({
      date: sql<Date>`${identityDays.date}`.as("identity_person_date"),
      userId: verified<string>(juniorUsers.id).as("identity_person_user_id"),
      email: verified<string>(juniorUsers.primaryEmail).as(
        "identity_person_email",
      ),
      name: verified<string>(juniorUsers.displayName).as(
        "identity_person_name",
      ),
      costMicroUsd: sql<number>`${identityDays.costMicroUsd}`.as(
        "identity_person_micro_usd",
      ),
      subscriptionMicroUsd:
        sql<number>`${identityDays.subscriptionMicroUsd}`.as(
          "identity_person_subscription_micro_usd",
        ),
      dayCostMicroUsd: sql<number>`${identityDays.dayCostMicroUsd}`.as(
        "identity_person_last_day_micro_usd",
      ),
      daySubscriptionMicroUsd:
        sql<number>`${identityDays.daySubscriptionMicroUsd}`.as(
          "identity_person_last_day_subscription_micro_usd",
        ),
      weekCostMicroUsd: sql<number>`${identityDays.weekCostMicroUsd}`.as(
        "identity_person_last_week_micro_usd",
      ),
      weekSubscriptionMicroUsd:
        sql<number>`${identityDays.weekSubscriptionMicroUsd}`.as(
          "identity_person_last_week_subscription_micro_usd",
        ),
    })
    .from(identityDays)
    .leftJoin(
      juniorIdentities,
      eq(juniorIdentities.id, identityDays.identityId),
    )
    .leftJoin(juniorUsers, eq(juniorUsers.id, juniorIdentities.userId))
    .as("person_identity_people");
  const total = (value: SQL.Aliased<number>) =>
    sql<number>`sum(${value})::double precision`;
  return await db
    .select({
      date: sql<string>`to_char(${identityPeople.date}, 'YYYY-MM-DD')`,
      userId: identityPeople.userId,
      // One user has one email and name, so `max` only lets them group.
      email: sql<string | null>`max(${identityPeople.email})`,
      name: sql<string | null>`max(${identityPeople.name})`,
      costMicroUsd: total(identityPeople.costMicroUsd),
      subscriptionMicroUsd: total(identityPeople.subscriptionMicroUsd),
      dayCostMicroUsd: total(identityPeople.dayCostMicroUsd),
      daySubscriptionMicroUsd: total(identityPeople.daySubscriptionMicroUsd),
      weekCostMicroUsd: total(identityPeople.weekCostMicroUsd),
      weekSubscriptionMicroUsd: total(identityPeople.weekSubscriptionMicroUsd),
    })
    .from(identityPeople)
    .groupBy(identityPeople.date, identityPeople.userId);
}

export interface OverheadSpendDayRow {
  automationCostMicroUsd: number;
  date: string;
  eventCostMicroUsd: number;
  otherCostMicroUsd: number;
}

const root = alias(juniorConversations, "overhead_root");

/**
 * Read the model spend of Turns with no verified person per UTC day, split by
 * what started them: an Automation run, an Event in a Conversation that a
 * verified person started, such as a Watch or a timer, or anything else.
 * The root Conversation decides, so a Task counts with its root.
 */
export async function readOverheadSpendDays(
  db: JuniorDatabase,
  options: { start: Date; end: Date },
): Promise<OverheadSpendDayRow[]> {
  const day = sql<Date>`date_trunc('day', ${metrics.occurredAt} at time zone 'UTC')`;
  const conversationDays = db
    .select({
      date: day.as("overhead_day_date"),
      conversationId: sql<string>`${metrics.conversationId}`.as(
        "overhead_day_conversation_id",
      ),
      costMicroUsd: sql<number>`sum(${metrics.value})`.as(
        "overhead_day_micro_usd",
      ),
    })
    .from(metrics)
    .leftJoin(
      juniorIdentities,
      eq(juniorIdentities.id, metrics.actorIdentityId),
    )
    .leftJoin(juniorUsers, eq(juniorUsers.id, juniorIdentities.userId))
    .where(
      and(
        eq(metrics.metric, "cost_micro_usd"),
        gte(metrics.occurredAt, options.start),
        lte(metrics.occurredAt, options.end),
        sql`NOT coalesce(${verifiedActorWhere()}, false)`,
      ),
    )
    .groupBy(day, metrics.conversationId)
    .as("overhead_conversation_days");
  // The joins below read the root Actor; the subquery above already read
  // the Turn Actor, so the same tables join again here.
  const category = sql<string>`CASE
    WHEN ${root.kind} = 'automation' THEN 'automation'
    WHEN coalesce(${verifiedActorWhere()}, false) THEN 'event'
    ELSE 'other'
  END`;
  const sum = (name: string) =>
    sql<number>`coalesce(sum(${conversationDays.costMicroUsd}) FILTER (WHERE ${category} = ${name}), 0)::double precision`;
  return await db
    .select({
      automationCostMicroUsd: sum("automation"),
      date: sql<string>`to_char(${conversationDays.date}, 'YYYY-MM-DD')`,
      eventCostMicroUsd: sum("event"),
      otherCostMicroUsd: sum("other"),
    })
    .from(conversationDays)
    .innerJoin(
      juniorConversations,
      eq(juniorConversations.conversationId, conversationDays.conversationId),
    )
    .leftJoin(
      root,
      eq(
        root.conversationId,
        sql`coalesce(${juniorConversations.rootConversationId}, ${juniorConversations.conversationId})`,
      ),
    )
    .leftJoin(juniorIdentities, eq(juniorIdentities.id, root.actorIdentityId))
    .leftJoin(juniorUsers, eq(juniorUsers.id, juniorIdentities.userId))
    .groupBy(conversationDays.date);
}
