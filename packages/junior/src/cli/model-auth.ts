/** Operator CLI for direct pi-ai OAuth model subscriptions. */
import readline from "node:readline";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import {
  isSubscriptionProvider,
  listSubscriptionModels,
  SUBSCRIPTION_PROVIDERS,
  type SubscriptionProviderId,
} from "@/chat/pi/gateway-models";
import {
  deleteSubscriptionCredential,
  getLocalModelAuthFilePath,
  getSubscriptionOAuthProvider,
  listSubscriptionAuthStatus,
  saveSubscriptionCredential,
  subscriptionOAuthCredentialSchema,
  type ModelAuthOverrides,
} from "@/chat/pi/subscription-auth";
import { disconnectUserSubscription } from "@/chat/pi/subscription-policy";
import { mapBounded } from "@/fan-out";
import { withCliAppContext } from "./context";

const USAGE = [
  "usage: junior model-auth login <anthropic|openai-codex> [--device|--copy-code] [--user <user-id>]",
  "       junior model-auth status [--user <user-id>]",
  "       junior model-auth logout <anthropic|openai-codex> [--user <user-id>]",
  "       junior model-auth sync-state --user <user-id>",
  "",
  "Without --user, credentials live in the local model-auth file. With",
  "--user, they are that user's personal subscription in deployment",
  "state, which only that user's turns use.",
].join("\n");

// Read `--user <id>` from the flags, or undefined when absent.
function parseUserFlag(flags: string[]): string | undefined {
  const index = flags.indexOf("--user");
  if (index < 0) {
    return undefined;
  }
  const userId = flags[index + 1]?.trim();
  if (!userId || userId.startsWith("--")) {
    throw new Error("--user needs a user id.");
  }
  return userId;
}

function requireStateApp(
  app: Pick<AppContext, "config" | "state"> | undefined,
): Pick<AppContext, "config" | "state"> {
  if (!app) {
    throw new Error(
      "REDIS_URL and JUNIOR_ENCRYPTION_KEYS must be set to use --user.",
    );
  }
  return app;
}

const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;

function readLineWithAbort(
  message: string,
  signal: AbortSignal | undefined,
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Prompt aborted"));
      return;
    }
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    const onAbort = () => {
      rl.close();
      reject(new Error("Prompt aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    rl.question(`${message}\n> `, (answer) => {
      signal?.removeEventListener("abort", onAbort);
      rl.close();
      resolve(answer);
    });
  });
}

type ProviderAuthInteraction = Parameters<
  ReturnType<typeof getSubscriptionOAuthProvider>["login"]
>[0];
type AuthEvent = Parameters<ProviderAuthInteraction["notify"]>[0];
type AuthPrompt = Parameters<ProviderAuthInteraction["prompt"]>[0];

function createCliInteraction(
  preferredMethod: "browser" | "device_code" | "copy_code",
): ProviderAuthInteraction {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOGIN_TIMEOUT_MS);
  timer.unref();

  return {
    signal: controller.signal,
    notify(event: AuthEvent) {
      if (event.type === "auth_url") {
        console.log(`\nOpen this URL in your browser:\n  ${event.url}\n`);
        if (event.instructions) {
          console.log(event.instructions);
        }
        return;
      }
      if (event.type === "device_code") {
        console.log(
          `\nVisit: ${event.verificationUri}\nCode:  ${event.userCode}\n`,
        );
        return;
      }
      console.log(event.message);
    },
    async prompt(prompt: AuthPrompt): Promise<string> {
      if (prompt.type === "select") {
        const matched = prompt.options.find(
          (option) => option.id === preferredMethod,
        );
        return matched ? matched.id : (prompt.options[0]?.id ?? "browser");
      }
      const combined = prompt.signal
        ? AbortSignal.any([controller.signal, prompt.signal])
        : controller.signal;
      return await readLineWithAbort(prompt.message, combined);
    },
  };
}

function parseProvider(value: string | undefined): SubscriptionProviderId {
  if (!value || !isSubscriptionProvider(value)) {
    throw new Error(
      `Unknown provider "${value ?? ""}". Supported: ${SUBSCRIPTION_PROVIDERS.join(", ")}.`,
    );
  }
  return value;
}

function canUseStateStore(env: Record<string, string | undefined>): boolean {
  const hasRedis = Boolean(env["REDIS_URL"]?.trim() || env["KV_URL"]?.trim());
  const hasKeys = Boolean(
    env["JUNIOR_ENCRYPTION_KEYS"]?.trim() || env["JUNIOR_SECRET"]?.trim(),
  );
  return hasRedis && hasKeys;
}

async function withOptionalStateApp<T>(
  env: Record<string, string | undefined>,
  run: (app: Pick<AppContext, "config" | "state"> | undefined) => Promise<T>,
): Promise<T> {
  if (!canUseStateStore(env)) {
    return await run(undefined);
  }
  const stateEnv: Record<string, string | undefined> = {
    ...env,
    JUNIOR_STATE_ADAPTER: env["JUNIOR_STATE_ADAPTER"]?.trim() || "redis",
  };
  return await withCliAppContext({ env: stateEnv }, (app) => run(app));
}

function envOverrides(
  env: Record<string, string | undefined>,
): ModelAuthOverrides {
  return {
    anthropicOAuthToken: env["JUNIOR_ANTHROPIC_OAUTH_TOKEN"],
    openaiCodexOAuthToken: env["JUNIOR_OPENAI_CODEX_OAUTH_TOKEN"],
    modelAuthFile: env["JUNIOR_MODEL_AUTH_FILE"],
  };
}

async function runLogin(
  provider: SubscriptionProviderId,
  flags: string[],
  env: Record<string, string | undefined>,
): Promise<number> {
  const preferredMethod = flags.includes("--device")
    ? "device_code"
    : flags.includes("--copy-code")
      ? "copy_code"
      : "browser";
  const userId = parseUserFlag(flags);
  if (userId && !canUseStateStore(env)) {
    console.error(
      "REDIS_URL and JUNIOR_ENCRYPTION_KEYS must be set to use --user.",
    );
    return 1;
  }

  const oauth = getSubscriptionOAuthProvider(provider);
  console.log(`Starting OAuth login for ${oauth.name}...`);
  const rawCredential = await oauth.login(
    createCliInteraction(preferredMethod),
  );
  const credential = subscriptionOAuthCredentialSchema.parse(rawCredential);
  const overrides = envOverrides(env);

  if (userId) {
    await withOptionalStateApp(env, async (app) => {
      await saveSubscriptionCredential(
        requireStateApp(app),
        provider,
        credential,
        { userId },
      );
    });
    console.log(
      `\nSaved ${provider} OAuth credentials for user ${userId} to encrypted state.`,
    );
    return 0;
  }
  await saveSubscriptionCredential(undefined, provider, credential, {
    modelAuthFile: overrides.modelAuthFile,
  });
  console.log(
    `\nSaved ${provider} OAuth credentials to: ${getLocalModelAuthFilePath(overrides.modelAuthFile)}`,
  );

  const sampleModels = listSubscriptionModels(provider)
    .slice(0, 3)
    .map((model) => `${provider}:${model.id}`);
  if (sampleModels.length > 0) {
    console.log(
      `Set AI_MODEL to use this subscription, for example:\n  AI_MODEL=${sampleModels[0]}`,
    );
  }
  return 0;
}

async function runStatus(
  flags: string[],
  env: Record<string, string | undefined>,
): Promise<number> {
  const overrides = envOverrides(env);
  const userId = parseUserFlag(flags);
  const statuses = userId
    ? await withOptionalStateApp(env, (app) =>
        listSubscriptionAuthStatus(requireStateApp(app), { userId }),
      )
    : await listSubscriptionAuthStatus(undefined, overrides);
  for (const status of statuses) {
    if (status.source === "none") {
      console.log(`${status.provider}: not connected`);
      continue;
    }
    const expiry = status.expiresAt
      ? ` (expires ${new Date(status.expiresAt).toISOString()}${status.expired ? ", will refresh" : ""})`
      : "";
    const account = status.accountId ? ` [${status.accountId}]` : "";
    console.log(
      `${status.provider}: connected via ${status.source}${account}${expiry}`,
    );
  }
  return 0;
}

async function runLogout(
  provider: SubscriptionProviderId,
  flags: string[],
  env: Record<string, string | undefined>,
): Promise<number> {
  const overrides = envOverrides(env);
  const userId = parseUserFlag(flags);
  if (userId) {
    await withOptionalStateApp(env, async (app) => {
      await disconnectUserSubscription(requireStateApp(app), userId, provider);
    });
  } else {
    await deleteSubscriptionCredential(undefined, provider, {
      modelAuthFile: overrides.modelAuthFile,
    });
  }
  console.log(`Removed stored OAuth credentials for ${provider}.`);
  return 0;
}

async function runSyncState(
  flags: string[],
  env: Record<string, string | undefined>,
): Promise<number> {
  const userId = parseUserFlag(flags);
  if (!userId) {
    console.error(
      "sync-state needs --user <user-id>: a subscription belongs to one user.",
    );
    return 1;
  }
  if (!canUseStateStore(env)) {
    console.error(
      "REDIS_URL and JUNIOR_ENCRYPTION_KEYS must be set to sync credentials into deployment state.",
    );
    return 1;
  }
  const overrides = envOverrides(env);
  const filePath = getLocalModelAuthFilePath(overrides.modelAuthFile);
  const localStatuses = await listSubscriptionAuthStatus(undefined, overrides);
  const localProviders = localStatuses
    .filter((item) => item.source === "file")
    .map((item) => item.provider);
  if (localProviders.length === 0) {
    console.error(
      `No local OAuth credentials found in ${filePath}. Run \`junior model-auth login <provider>\` first.`,
    );
    return 1;
  }

  const fs = await import("node:fs");
  const raw = z
    .record(z.string(), z.unknown())
    .parse(JSON.parse(fs.readFileSync(filePath, "utf8")));

  await withOptionalStateApp(env, async (app) => {
    await mapBounded(localProviders, async (provider) => {
      const credential = subscriptionOAuthCredentialSchema.parse(raw[provider]);
      await saveSubscriptionCredential(app, provider, credential, {
        userId,
      });
      console.log(
        `Synced ${provider} OAuth credentials for user ${userId} to encrypted state.`,
      );
    });
  });
  return 0;
}

/** Dispatch `junior model-auth` subcommands. */
export async function runModelAuth(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
): Promise<number> {
  const [subcommand, target, ...rest] = argv;
  if (subcommand === "login") {
    const provider = parseProvider(target);
    return await runLogin(provider, rest, env);
  }
  if (subcommand === "status") {
    return await runStatus(target ? [target, ...rest] : rest, env);
  }
  if (subcommand === "logout") {
    const provider = parseProvider(target);
    return await runLogout(provider, rest, env);
  }
  if (subcommand === "sync-state") {
    return await runSyncState(target ? [target, ...rest] : rest, env);
  }
  console.error(USAGE);
  return 1;
}
