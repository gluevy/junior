/** Admin operations of the Toolbox that connect the Slack app. */
import * as z from "zod";
import { logInfo } from "@/chat/logging";
import {
  checkSlackConnection,
  deleteToolboxSlack,
  saveToolboxSlack,
} from "@/toolbox/slack-setup";
import {
  defineOperation,
  readAnnotations,
  writeAnnotations,
  type SignedInOperation,
} from "../operation";
import {
  disconnectToolboxProviderResponseSchema,
  saveSlackBodySchema,
  toolboxOverviewSchema,
  verifySlackResponseSchema,
} from "../schema/toolbox";
import { assertAdmin } from "../viewer";
import {
  resolveToolboxOrigin,
  toolboxOverviewAfterWrite,
  toolboxStep,
} from "./setup-step";

/** Check the Slack bot token live, then save the Slack credentials. */
export const saveToolboxSlackOperation = defineOperation({
  name: "saveToolboxSlack",
  description:
    "Check a Slack bot token live with auth.test, then save the Slack signing secret and bot token for this deployment.",
  input: saveSlackBodySchema,
  output: toolboxOverviewSchema,
  annotations: writeAnnotations,
  run: async (viewer, { origin, ...input }, { app }) => {
    assertAdmin(viewer);
    const overviewOrigin = resolveToolboxOrigin(app, origin);
    return await toolboxStep(async () => {
      const saved = await saveToolboxSlack(app, {
        ...input,
        savedByEmail: viewer.email,
      });
      logInfo("dashboard.toolbox.connected", {
        "app.credential.provider": "slack",
      });
      const overview = await toolboxOverviewAfterWrite(app, overviewOrigin);
      const verifiedAppId = saved.verifiedIdentity?.appId;
      if (verifiedAppId && !overview.slack.appSettingsUrl) {
        const encoded = encodeURIComponent(verifiedAppId);
        overview.slack.appSettingsUrl = `https://api.slack.com/apps/${encoded}/general`;
        overview.slack.eventSubscriptionsUrl = `https://api.slack.com/apps/${encoded}/event-subscriptions`;
      }
      return overview;
    });
  },
  api: { method: "PUT", path: "/api/toolbox/slack" },
});

/** Check the Slack bot token that this deployment uses now. */
export const verifyToolboxSlackOperation = defineOperation({
  name: "verifyToolboxSlack",
  description:
    "Check the Slack bot token that this deployment uses now with auth.test, and name its workspace and bot.",
  input: z.object({}),
  output: verifySlackResponseSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) => {
    assertAdmin(viewer);
    return await toolboxStep(() => checkSlackConnection(app));
  },
  // POST: it calls Slack, so only an Admin action runs it, never a load.
  api: { method: "POST", path: "/api/toolbox/slack/verify" },
});

/** Forget the Slack credentials that the Toolbox saved. */
export const disconnectToolboxSlackOperation = defineOperation({
  name: "disconnectToolboxSlack",
  description:
    "Remove the Slack credentials that the Toolbox saved. Deployment env vars stay.",
  input: z.object({}),
  output: disconnectToolboxProviderResponseSchema,
  annotations: {
    destructiveHint: true,
    idempotentHint: true,
    readOnlyHint: false,
  },
  run: async (viewer, _input, { app }) => {
    assertAdmin(viewer);
    await toolboxStep(() => deleteToolboxSlack(app));
    logInfo("dashboard.toolbox.disconnected", {
      "app.credential.provider": "slack",
    });
    return { disconnected: true as const };
  },
  api: { method: "DELETE", path: "/api/toolbox/slack" },
});

/** Every Admin operation that connects the Slack app. */
export const toolboxSlackOperations: readonly SignedInOperation[] = [
  saveToolboxSlackOperation,
  verifyToolboxSlackOperation,
  disconnectToolboxSlackOperation,
];
