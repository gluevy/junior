/** Model routing for one main agent run under the subscription policy. */
import type { AppContext } from "@/app/context-types";
import { isUserActor, type Actor } from "@/chat/actor";
import type { AgentRun } from "@/chat/agent/types";
import { PersonalModelSubscriptionRequiredError } from "@/chat/pi/subscription-policy";
import {
  gatewayFallbackModelId,
  resolveTurnModelRouting,
  type TurnModelRouting,
} from "@/chat/pi/turn-model-routing";
import type { AgentRunOutcome } from "@/chat/runtime/agent-run-outcome";
import type { TurnReasoningLevel } from "@/chat/reasoning-level";
import { isPersonInput } from "@/conversations/kind-behavior";

/**
 * True when the run answers a person's own message or a child agent spawned
 * for that person: not an Automation or agent dispatch, and not a bot.
 */
export function isHumanAgentRun(
  run: Pick<AgentRun, "actorIsApp" | "dispatch" | "source">,
  actor: Actor | undefined,
): boolean {
  return (
    !run.dispatch &&
    run.actorIsApp !== true &&
    (isPersonInput(run.source.kind) || run.source.kind === "parent_message") &&
    isUserActor(actor)
  );
}

/**
 * Route one run. Only a human run may use a personal subscription. When the
 * workspace requires a personal subscription that the person lacks, return
 * the failed outcome whose reply tells them how to connect one.
 */
export async function routeAgentRunModel(
  app: Pick<AppContext, "config" | "sql" | "state">,
  run: Pick<AgentRun, "actorIsApp" | "dispatch" | "source">,
  actor: Actor | undefined,
  reasoningLevel: TurnReasoningLevel,
): Promise<
  | { routing: TurnModelRouting }
  | { outcome: Extract<AgentRunOutcome, { status: "completed" }> }
> {
  try {
    return {
      routing: await resolveTurnModelRouting(app, {
        actor,
        isHumanTurn: isHumanAgentRun(run, actor),
      }),
    };
  } catch (error) {
    if (!(error instanceof PersonalModelSubscriptionRequiredError)) {
      throw error;
    }
    return {
      outcome: {
        status: "completed",
        result: {
          text: "",
          diagnostics: {
            outcome: "provider_error",
            modelId: gatewayFallbackModelId(app),
            assistantMessageCount: 0,
            reasoningLevel,
            toolCalls: [],
            toolResultCount: 0,
            toolErrorCount: 0,
            usedPrimaryText: false,
            errorMessage: error.message,
            providerError: error,
          },
        },
      },
    };
  }
}
