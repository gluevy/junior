/**
 * Slack app credentials that an Admin saves in the Toolbox. They live in
 * their own encrypted record, not in plugin env, so a plugin env write can
 * never set them. A deployment env value wins over the saved one per field.
 */
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { logWarn } from "@/chat/logging";
import {
  readToolboxValue,
  TOOLBOX_HYDRATION_TTL_MS,
  TOOLBOX_KEY_PREFIX,
  ToolboxSetupError,
  withToolboxWrite,
  writeToolboxValue,
} from "./store";

const SLACK_KEY = `${TOOLBOX_KEY_PREFIX}:slack`;
const SLACK_API = "https://slack.com/api";
const SLACK_TIMEOUT_MS = 10_000;
// `auth.test` and `bots.info` answer in well under 1 KB.
const SLACK_RESPONSE_MAX_BYTES = 64 * 1024;
const COPY_TOKEN_AGAIN =
  "Copy the Bot User OAuth Token again from OAuth & Permissions.";
// Fixed messages for the Slack error codes that a token check returns. An
// unknown code gets the fallback, so no upstream text reaches the Admin.
const SLACK_TOKEN_ERRORS: Record<string, { message: string; status: number }> =
  {
    account_inactive: {
      message: `Slack rejected the bot token (account_inactive). The app or workspace is no longer active. ${COPY_TOKEN_AGAIN}`,
      status: 400,
    },
    invalid_auth: {
      message: `Slack rejected the bot token (invalid_auth). ${COPY_TOKEN_AGAIN}`,
      status: 400,
    },
    not_authed: {
      message: `Slack rejected the bot token (not_authed). ${COPY_TOKEN_AGAIN}`,
      status: 400,
    },
    token_expired: {
      message: `Slack rejected the bot token (token_expired). ${COPY_TOKEN_AGAIN}`,
      status: 400,
    },
    token_revoked: {
      message:
        "Slack rejected the bot token (token_revoked). Reinstall the app to the workspace, then copy the new Bot User OAuth Token.",
      status: 400,
    },
    missing_scope: {
      message:
        "The bot token is missing a scope Slack needs (missing_scope). Reinstall the app to the workspace, then copy the new Bot User OAuth Token.",
      status: 400,
    },
    ratelimited: {
      message: "Slack is rate limiting requests. Try again in a minute.",
      status: 429,
    },
  };
const SLACK_TOKEN_ERROR_FALLBACK = {
  message: "Slack could not check the bot token. Try again.",
  status: 502,
};

type ToolboxApp = Pick<AppContext, "config" | "state" | "toolbox">;

// A field is absent when the deployment env sets it, so the record holds
// only what the Toolbox owns. It holds at least one of the two.
export const toolboxSlackSchema = z.object({
  botToken: z.string().min(1).optional(),
  signingSecret: z.string().min(1).optional(),
  appId: z.string().optional(),
  teamId: z.string().optional(),
  teamName: z.string().optional(),
  botUserId: z.string().optional(),
  botName: z.string().optional(),
  savedAtMs: z.number(),
  savedByEmail: z.string(),
});

/** The Slack credentials and workspace details saved in the Toolbox. */
export type ToolboxSlack = z.infer<typeof toolboxSlackSchema>;

/** The workspace and bot that a Slack bot token belongs to. */
export interface SlackBotIdentity {
  teamId: string;
  teamName?: string;
  botUserId: string;
  botName?: string;
  appId?: string;
}

const authTestSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
  team: z.string().optional(),
  team_id: z.string().optional(),
  user: z.string().optional(),
  user_id: z.string().optional(),
  bot_id: z.string().optional(),
});

const botsInfoSchema = z.object({
  ok: z.boolean(),
  bot: z.object({ app_id: z.string().optional() }).optional(),
});

/**
 * Parse a Slack API body of at most `SLACK_RESPONSE_MAX_BYTES`, or return
 * null. A longer body stops the download and reads as unexpected.
 */
async function readSlackJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      // oxlint-disable-next-line no-await-in-loop -- A stream reader gives each chunk after the one before.
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > SLACK_RESPONSE_MAX_BYTES) {
        // Stop the download. The cancel result does not matter.
        reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return null;
  }
}

async function slackApi<T>(
  method: string,
  token: string,
  schema: z.ZodType<T>,
  params: Record<string, string> = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${SLACK_API}/${method}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
    });
  } catch {
    throw new ToolboxSetupError("Slack did not answer. Try again.", 502);
  }
  if (!response.ok) {
    throw new ToolboxSetupError(`Slack returned ${response.status}.`, 502);
  }
  const parsed = schema.safeParse(await readSlackJson(response));
  if (!parsed.success) {
    throw new ToolboxSetupError("Slack returned an unexpected response.", 502);
  }
  return parsed.data;
}

/** The app id of a bot, or undefined when Slack does not say. */
async function lookUpAppId(
  token: string,
  botId: string,
): Promise<string | undefined> {
  try {
    const info = await slackApi("bots.info", token, botsInfoSchema, {
      bot: botId,
    });
    return info.ok ? info.bot?.app_id : undefined;
  } catch (error) {
    if (error instanceof ToolboxSetupError) return undefined;
    throw error;
  }
}

/**
 * Check a Slack bot token live with `auth.test`. Returns the workspace and
 * bot that it belongs to, or throws a `ToolboxSetupError`.
 */
export async function verifySlackBotToken(
  token: string,
): Promise<SlackBotIdentity> {
  const result = await slackApi("auth.test", token, authTestSchema);
  if (!result.ok) {
    const code = result.error;
    const known =
      code && Object.hasOwn(SLACK_TOKEN_ERRORS, code)
        ? SLACK_TOKEN_ERRORS[code]
        : undefined;
    const { message, status } = known ?? SLACK_TOKEN_ERROR_FALLBACK;
    throw new ToolboxSetupError(message, status);
  }
  if (!result.team_id || !result.user_id || !result.bot_id) {
    throw new ToolboxSetupError(
      "This token is not a bot token. Use the Bot User OAuth Token (xoxb-).",
    );
  }
  return {
    teamId: result.team_id,
    teamName: result.team,
    botUserId: result.user_id,
    botName: result.user,
    appId: await lookUpAppId(token, result.bot_id),
  };
}

/** Read the Slack credentials saved in the Toolbox. Values are secrets. */
export async function readToolboxSlack(
  app: ToolboxApp,
  options: { unreadable?: "missing" | "throw" } = {},
): Promise<ToolboxSlack | undefined> {
  return await readToolboxValue(app, SLACK_KEY, toolboxSlackSchema, options);
}

/** The Slack credentials that the deployment env set, read only once. */
export function slackDeploymentBaseline(app: ToolboxApp) {
  app.toolbox.slackBaseline ??= {
    botToken: app.config.slack.botToken,
    signingSecret: app.config.slack.signingSecret,
  };
  return app.toolbox.slackBaseline;
}

function assertBotToken(token: string): void {
  if (!token.startsWith("xoxb-")) {
    throw new ToolboxSetupError(
      "The bot token must start with xoxb-. Copy the Bot User OAuth Token from OAuth & Permissions.",
    );
  }
}

/** The field that the Admin left empty, as the form names it. */
function missingField(field: "botToken" | "signingSecret"): ToolboxSetupError {
  return new ToolboxSetupError(
    field === "botToken"
      ? "Enter the bot token too."
      : "Enter the signing secret too.",
  );
}

/**
 * Check and save the Slack credentials that the Admin entered. A field that
 * the deployment env sets is not saved: env wins over it, so the Admin
 * enters only the other one. The bot token that will apply, from env, this
 * save, or the saved record, is checked live first. A field left empty
 * keeps its saved value.
 */
/** Stored Slack record plus the live identity verified during save. */
export type SavedToolboxSlack = ToolboxSlack & {
  verifiedIdentity?: SlackBotIdentity | undefined;
};

export async function saveToolboxSlack(
  app: ToolboxApp,
  input: { botToken?: string; signingSecret?: string; savedByEmail: string },
): Promise<SavedToolboxSlack> {
  const baseline = slackDeploymentBaseline(app);
  if (baseline.botToken && baseline.signingSecret) {
    throw new ToolboxSetupError(
      "The deployment env sets SLACK_SIGNING_SECRET and SLACK_BOT_TOKEN. Change them there.",
      409,
    );
  }
  // Env wins over a field it sets, so a value entered for it never applies.
  const botToken = baseline.botToken
    ? undefined
    : input.botToken?.trim() || undefined;
  const signingSecret = baseline.signingSecret
    ? undefined
    : input.signingSecret?.trim() || undefined;
  if (!botToken && !signingSecret) {
    throw new ToolboxSetupError(
      baseline.signingSecret
        ? "The deployment env sets SLACK_SIGNING_SECRET. Enter the bot token."
        : baseline.botToken
          ? "The deployment env sets SLACK_BOT_TOKEN. Enter the signing secret."
          : "Enter the signing secret and the bot token.",
    );
  }
  if (botToken) assertBotToken(botToken);
  const before = await readToolboxSlack(app, { unreadable: "throw" });
  if (!(baseline.botToken ?? botToken ?? before?.botToken)) {
    throw missingField("botToken");
  }
  if (!(baseline.signingSecret ?? signingSecret ?? before?.signingSecret)) {
    throw missingField("signingSecret");
  }
  // Check the token that will apply. An unchanged saved token was checked
  // when it was saved.
  const tokenToCheck = baseline.botToken ?? botToken;
  const identity = tokenToCheck
    ? await verifySlackBotToken(tokenToCheck)
    : undefined;
  const saved = await withToolboxWrite(app, async () => {
    // Read again under the lock, so a parallel save is not lost.
    const current = await readToolboxSlack(app, { unreadable: "throw" });
    const nextToken = baseline.botToken
      ? undefined
      : (botToken ?? current?.botToken);
    const nextSecret = baseline.signingSecret
      ? undefined
      : (signingSecret ?? current?.signingSecret);
    if (!(baseline.botToken ?? nextToken)) throw missingField("botToken");
    if (!(baseline.signingSecret ?? nextSecret)) {
      throw missingField("signingSecret");
    }
    const next: ToolboxSlack = {
      // A saved token names its own workspace. An env token is not saved,
      // so neither are its details: env can change them at any deploy.
      ...(botToken
        ? identity
        : baseline.botToken
          ? undefined
          : {
              appId: current?.appId,
              teamId: current?.teamId,
              teamName: current?.teamName,
              botUserId: current?.botUserId,
              botName: current?.botName,
            }),
      ...(nextToken ? { botToken: nextToken } : undefined),
      ...(nextSecret ? { signingSecret: nextSecret } : undefined),
      savedAtMs: Date.now(),
      savedByEmail: input.savedByEmail,
    };
    await writeToolboxValue(app, SLACK_KEY, toolboxSlackSchema.parse(next));
    return next;
  });
  await hydrateToolboxSlack(app, { force: true });
  return {
    ...saved,
    ...(identity ? { verifiedIdentity: identity } : undefined),
  };
}

/** Forget the Slack credentials saved in the Toolbox. */
export async function deleteToolboxSlack(app: ToolboxApp): Promise<void> {
  await withToolboxWrite(app, async () => {
    await app.state.delete(SLACK_KEY);
  });
  await hydrateToolboxSlack(app, { force: true });
}

/** The result of a live check of the active Slack bot token. */
export type SlackConnectionCheck =
  | ({ ok: true } & SlackBotIdentity)
  | { ok: false; error: string };

/** Check the bot token that this deployment uses now, from env or Toolbox. */
export async function checkSlackConnection(
  app: ToolboxApp,
): Promise<SlackConnectionCheck> {
  await hydrateToolboxSlack(app);
  const token = app.config.slack.botToken;
  if (!token) return { ok: false, error: "No Slack bot token is set." };
  try {
    return { ok: true, ...(await verifySlackBotToken(token)) };
  } catch (error) {
    if (error instanceof ToolboxSetupError) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}

function setSlackField(
  slack: AppContext["config"]["slack"],
  key: "botToken" | "signingSecret",
  value: string | undefined,
): void {
  if (value === undefined) delete slack[key];
  else slack[key] = value;
}

async function hydrateSlackOnce(
  app: ToolboxApp,
  options: { force?: boolean },
): Promise<void> {
  const baseline = slackDeploymentBaseline(app);
  const now = Date.now();
  const current = app.toolbox.slack;
  if (
    current &&
    !options.force &&
    now - current.checkedAtMs < TOOLBOX_HYDRATION_TTL_MS
  ) {
    return;
  }
  // Read the Slack record directly after the TTL expires rather than trusting
  // the separate revision key: a failed revision bump after Disconnect must
  // never keep an expired signing secret active on warm instances.
  const stored = await readToolboxSlack(app);
  const slack = app.config.slack;
  setSlackField(slack, "botToken", baseline.botToken ?? stored?.botToken);
  setSlackField(
    slack,
    "signingSecret",
    baseline.signingSecret ?? stored?.signingSecret,
  );
  app.toolbox.slack = { checkedAtMs: now, stored: Boolean(stored) };
}

/**
 * Copy the Slack credentials saved in the Toolbox into `app.config.slack`
 * where the deployment env left a field unset. A removed record restores
 * the deployment values. `app.slackAdapter()` rebuilds on the change.
 *
 * One hydration runs at a time per app. A plain call joins the running one.
 * A forced call runs after it, so no older read applies over it.
 */
export async function hydrateToolboxSlack(
  app: ToolboxApp,
  options: { force?: boolean } = {},
): Promise<void> {
  const running = app.toolbox.slackHydration;
  if (running && !options.force) return await running;
  const next = (running ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => hydrateSlackOnce(app, options));
  app.toolbox.slackHydration = next;
  try {
    await next;
  } finally {
    if (app.toolbox.slackHydration === next) {
      app.toolbox.slackHydration = undefined;
    }
  }
}

/**
 * Hydrate the Slack credentials before a Slack request is checked. Returns
 * false when the request must be refused: the Toolbox store cannot be read
 * past the hydration TTL and the deployment env sets no signing secret. A
 * cached Toolbox signing secret may have been removed or rotated since, so
 * it must not verify requests. An env signing secret always applies.
 */
export async function hydrateToolboxSlackForIngress(
  app: ToolboxApp,
): Promise<boolean> {
  try {
    await hydrateToolboxSlack(app);
    return true;
  } catch (error) {
    logWarn("toolbox.slack.hydration.failed", {
      "exception.message":
        error instanceof Error ? error.message : String(error),
    });
    return Boolean(slackDeploymentBaseline(app).signingSecret);
  }
}
