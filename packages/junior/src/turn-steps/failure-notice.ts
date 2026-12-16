import { destinationSchema } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { ToolActionReviewUnavailableError } from "@/chat/guardian/gate";
import { getInterruptionMarker } from "@/chat/interruption-marker";
import {
  MODEL_SUBSCRIPTION_REQUIRED_FAILURE_REASON,
  modelSubscriptionRequiredMessage,
} from "@/chat/pi/subscription-policy";
import { modelSettingsLink } from "@/chat/pi/turn-model-routing";
import {
  createProviderError,
  isProviderErrorKind,
  type ProviderErrorKind,
} from "@/chat/services/provider-error";
import {
  buildProviderFailureResponse,
  buildTurnFailureResponse,
} from "@/chat/services/turn-failure-response";
import { buildTurnLimitResponse } from "@/chat/services/turn-limit";
import { TIME_LIMIT_FAILURE_REASON } from "@/core/turn/failure";
import { findTurnPlace, findTurnSource } from "@/core/turn/inbox";
import { loadTurnStepFacts } from "@/core/turn/step-facts";
import { addOutboxRows } from "@/core/turn/outbox";
import { findTurn, type TurnRecord } from "@/core/turn/state";
import { compat__writeFailureNotice } from "@/delivery/compat__turn-ended";
import { REPLY_REFUSED_FAILURE_REASON } from "@/delivery/reply-failed";
import { compat__turnFailureLabels } from "./compat__turn-failure";
import { inputSource } from "./input-source";
import type { HostEngineContext } from "./engine-context";

export async function getsFailureNotice(
  engineCtx: Pick<HostEngineContext, "executor">,
  turn: Pick<
    TurnRecord,
    "turnId" | "state" | "startedAt" | "failureCode" | "failureReason"
  >,
): Promise<boolean> {
  if (
    turn.state !== "failed" ||
    turn.startedAt === null ||
    turn.failureReason === REPLY_REFUSED_FAILURE_REASON
  ) {
    return false;
  }
  const threw =
    turn.failureCode === "attempts_exhausted" &&
    turn.failureReason !== TIME_LIMIT_FAILURE_REASON;
  if (!threw) {
    return true;
  }
  const source = await findTurnSource(engineCtx, turn.turnId);
  return source !== undefined && inputSource(source).kind === "slack";
}

export async function recordFailureNotice(
  app: Pick<AppContext, "config">,
  engineCtx: Pick<HostEngineContext, "executor" | "state">,
  message: { conversationId: string; turnId: string },
): Promise<void> {
  const bot = app.config.bot;
  const turn = await findTurn(engineCtx, message.turnId);
  if (!turn || !(await getsFailureNotice(engineCtx, turn))) {
    return;
  }
  const text = await failureNoticeFor(app, engineCtx, turn);
  if (!text) {
    return;
  }
  const { executor } = engineCtx;
  const place = await findTurnPlace({ executor }, turn.turnId);
  const eventSeq = await compat__writeFailureNotice(
    { executor, state: engineCtx.state },
    {
      botName: bot.name,
      conversationId: turn.conversationId,
      turnId: turn.turnId,
      text,
      createdAtMs: (turn.endedAt ?? new Date()).getTime(),
      slack:
        destinationSchema.safeParse(place?.destination).data?.platform ===
        "slack",
    },
  );
  if (place) {
    await addOutboxRows({ executor }, turn, [{ eventSeq, ...place }]);
  }
}

/**
 * True when a failed Turn's notice has what it needs: the Sentry event of
 * its Reference, or a workspace policy refusal, whose notice needs none.
 */
export function hasFailureNoticeReference(
  turn: Pick<TurnRecord, "failureEventId" | "failureReason">,
): boolean {
  return (
    Boolean(turn.failureEventId) ||
    turn.failureReason === MODEL_SUBSCRIPTION_REQUIRED_FAILURE_REASON
  );
}

/**
 * The notice of a Turn that the workspace policy refused for lack of a
 * personal subscription, or undefined for any other Turn.
 */
export function policyRefusalNotice(
  app: Pick<AppContext, "config">,
  turn: Pick<TurnRecord, "failureReason">,
): string | undefined {
  return turn.failureReason === MODEL_SUBSCRIPTION_REQUIRED_FAILURE_REASON
    ? modelSubscriptionRequiredMessage(modelSettingsLink(app))
    : undefined;
}

// Any failure other than a policy refusal gets a notice only with the
// Sentry event it references.
async function failureNoticeFor(
  app: Pick<AppContext, "config">,
  engineCtx: Pick<HostEngineContext, "executor">,
  turn: TurnRecord,
): Promise<string | undefined> {
  const refusal = policyRefusalNotice(app, turn);
  if (refusal) {
    return refusal;
  }
  const eventId = turn.failureEventId;
  if (!eventId) {
    return undefined;
  }
  const failedReply = (await loadTurnStepFacts(engineCtx, turn.turnId)).find(
    (fact) => fact.kind === "failed_reply",
  );
  return failureNoticeText(app, turn, eventId, failedReply?.text);
}

// Main's text for each stored failure. A model failure names its provider,
// after the text of its failed reply (chat/services/turn-failure-response.ts:
// 256-276).
function failureNoticeText(
  app: Pick<AppContext, "config">,
  turn: TurnRecord,
  eventId: string,
  failedText: string | undefined,
): string {
  const bot = app.config.bot;
  const reason = turn.failureReason;
  if (reason === "execution_limit" || reason === TIME_LIMIT_FAILURE_REASON) {
    return buildTurnLimitResponse(app, eventId);
  }
  if (reason === "action_review_unavailable") {
    const providerError = createProviderError(new Error(reason), {
      kind: isProviderErrorKind(turn.endReason) ? turn.endReason : "unknown",
      modelId: bot.guardianModelId,
    });
    return (
      buildProviderFailureResponse(
        app,
        new ToolActionReviewUnavailableError({ cause: providerError }),
        eventId,
      ) ?? buildTurnFailureResponse(app, eventId)
    );
  }
  const kind = providerKind(turn);
  const providerText =
    kind &&
    buildProviderFailureResponse(
      app,
      createProviderError(new Error(kind), { kind, modelId: bot.modelId }),
      eventId,
    );
  if (kind && failedText) {
    return [`${failedText}${getInterruptionMarker()}`, providerText]
      .filter(Boolean)
      .join("\n\n");
  }
  return providerText ?? buildTurnFailureResponse(app, eventId);
}

function providerKind(turn: TurnRecord): ProviderErrorKind | undefined {
  const { failureCode, failureReason } = compat__turnFailureLabels(turn);
  if (failureCode !== "model_execution_failed" || !failureReason) {
    return undefined;
  }
  switch (failureReason) {
    case "empty_output":
      return "invalid_response";
    case "suppressed_output":
    case "cut_off_output":
    case "tool_errors":
    case "execution_limit":
    case "action_review_unavailable":
      return undefined;
    default:
      return isContentPolicy(turn.endReason) ? "content_policy" : failureReason;
  }
}

function isContentPolicy(message: string | null): boolean {
  return (
    message !== null &&
    createProviderError(new Error(message)).kind === "content_policy"
  );
}
