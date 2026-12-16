import {
  definePluginTool,
  pluginToolOutputSchema,
  PluginToolInputError,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import {
  runId,
  runTrial,
  TrialError,
  trialFields,
  privateViewer,
  type TrialConfig,
} from "../trial.ts";

/** Replay the signed-in person's example. A Lead can never submit a decision. */
export function trialTool(config: TrialConfig) {
  return definePluginTool({
    exposure: "deferred",
    description:
      "Read your Shrapnel trial in a private web Thread. Replay the four simulated SDK checks and the decision you made on the trial page. This does not read GitHub.",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    inputSchema: z.strictObject({
      run_id: runId.describe(
        "The 16-character run ID shown on your Shrapnel trial page.",
      ),
    }),
    outputSchema: pluginToolOutputSchema.extend(trialFields),
    execute: async ({ run_id }, options, context) => {
      const owner = privateViewer(context);
      if (!owner) {
        throw new PluginToolInputError(
          "Open a private web Thread and ask there.",
          { reason: "private_web_only" },
        );
      }
      try {
        const result = await runTrial(
          config,
          context.cache,
          owner,
          { id: run_id, action: "replay" },
          options.signal,
        );
        return result.view;
      } catch (error) {
        if (error instanceof TrialError)
          throw new PluginToolInputError(error.message, {
            reason: "trial_unavailable",
          });
        throw error;
      }
    },
  });
}
