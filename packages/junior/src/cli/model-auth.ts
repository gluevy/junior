/**
 * Operator CLI for direct pi-ai OAuth model subscriptions (`anthropic` Claude
 * Pro/Max and `openai-codex` ChatGPT Plus/Pro).
 *
 * Credentials are saved to `~/.config/junior/model-auth.json` (0600) and, when
 * deployment state (`REDIS_URL` + `JUNIOR_ENCRYPTION_KEYS`) is configured, also
 * encrypted into Junior's StateAdapter so both local dev and hosted Vercel
 * deployments can use and auto-refresh them.
 */
import readline from "node:readline";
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
import { mapBounded } from "@/core/fan-out";
import { withCliAppContext } from "./context";

const USAGE = [
  "usage: junior model-auth login <anthropic|openai-codex> [--device|--copy-code]",
  "       junior model-auth status",
  "       junior model-auth logout <anthropic|openai-codex>",
  "       junior model-auth sync-state",
].join("\n");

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
  const hasRedis = Boolean(env["REDIS_URL"]?.trim());
  const hasKeys = Boolean(env["JUNIOR_ENCRYPTION_KEYS"]?.trim());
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

  const oauth = getSubscriptionOAuthProvider(provider);
  console.log(`Starting OAuth login for ${oauth.name}...`);
  const rawCredential = await oauth.login(
    createCliInteraction(preferredMethod),
  );
  const credential = subscriptionOAuthCredentialSchema.parse(rawCredential);
  const overrides = envOverrides(env);

  await withOptionalStateApp(env, async (app) => {
    await saveSubscriptionCredential(app, provider, credential, {
      saveLocal: true,
      modelAuthFile: overrides.modelAuthFile,
    });
    const targets = [getLocalModelAuthFilePath(overrides.modelAuthFile)];
    if (app) {
      targets.push("encrypted Redis state");
    }
    console.log(
      `\nSaved ${provider} OAuth credentials to: ${targets.join(", ")}`,
    );
  });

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
  env: Record<string, string | undefined>,
): Promise<number> {
  const overrides = envOverrides(env);
  const statuses = await withOptionalStateApp(env, (app) =>
    listSubscriptionAuthStatus(app, overrides),
  );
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
  env: Record<string, string | undefined>,
): Promise<number> {
  const overrides = envOverrides(env);
  await withOptionalStateApp(env, async (app) => {
    await deleteSubscriptionCredential(app, provider, {
      modelAuthFile: overrides.modelAuthFile,
    });
  });
  console.log(`Removed stored OAuth credentials for ${provider}.`);
  return 0;
}

async function runSyncState(
  env: Record<string, string | undefined>,
): Promise<number> {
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
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<
    string,
    unknown
  >;

  await withOptionalStateApp(env, async (app) => {
    await mapBounded(localProviders, async (provider) => {
      const credential = subscriptionOAuthCredentialSchema.parse(raw[provider]);
      await saveSubscriptionCredential(app, provider, credential, {
        saveLocal: false,
      });
      console.log(
        `Synced ${provider} OAuth credentials to encrypted Redis state.`,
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
  if (subcommand === "status" && !target) {
    return await runStatus(env);
  }
  if (subcommand === "logout") {
    const provider = parseProvider(target);
    return await runLogout(provider, env);
  }
  if (subcommand === "sync-state" && !target) {
    return await runSyncState(env);
  }
  console.error(USAGE);
  return 1;
}
