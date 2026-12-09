/**
 * One-click GitHub App setup: build a GitHub App manifest, convert the
 * manifest code into App credentials, and verify the App installation.
 */
import { randomBytes } from "node:crypto";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { createEncryptedState } from "@/chat/encryption/state";
import { logWarn } from "@/chat/logging";
import {
  createGitHubAppJwt,
  createGitHubInstallationToken,
  githubRequest,
  requireGitHubAppCredentials,
} from "./github-api";
import {
  putToolboxGitHubApp,
  readToolboxGitHubApp,
  type ToolboxGitHubApp,
} from "./records";
import {
  hydrateToolboxPluginEnv,
  ToolboxSetupError,
  withToolboxWrite,
  writePluginEnvOverrides,
} from "./store";

const MANIFEST_STATE_PREFIX = "junior:toolbox:github-manifest";
const INSTALL_STATE_PREFIX = "junior:toolbox:github-install-state";
const SETUP_STATE_TTL_MS = 15 * 60 * 1000;
const MAX_APP_NAME_LENGTH = 34;

/**
 * Where GitHub returns after it creates the App from the manifest. Browser
 * callbacks live under `/_junior/`, so a signed-out Admin is sent to sign in
 * and comes back to the same URL instead of getting a JSON 401.
 */
export const TOOLBOX_GITHUB_MANIFEST_CALLBACK_PATH =
  "/_junior/toolbox/github/manifest/callback";

/** Where GitHub returns after the App is installed or its access changes. */
export const TOOLBOX_GITHUB_INSTALL_CALLBACK_PATH =
  "/_junior/toolbox/github/install/callback";

type ToolboxApp = Pick<AppContext, "config" | "state" | "toolbox">;

/** GitHub App permissions that the Junior GitHub plugin needs. */
export const GITHUB_APP_PERMISSIONS = {
  actions: "write",
  checks: "read",
  contents: "write",
  deployments: "read",
  issues: "write",
  metadata: "read",
  pull_requests: "write",
  workflows: "write",
  // Manifests require GitHub's internal `emails` key (not REST's `email_addresses`).
  emails: "read",
} as const;

/** GitHub App webhook events that the Junior GitHub plugin reads. */
export const GITHUB_APP_EVENTS = [
  "check_run",
  "check_suite",
  "deployment",
  "deployment_status",
  "issues",
  "issue_comment",
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
  "push",
  "release",
  "repository",
] as const;
/** Env vars that a connected GitHub App sets. */
export const GITHUB_APP_ENV_VARS = [
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
  "GITHUB_WEBHOOK_SECRET",
  "GITHUB_APP_BOT_NAME",
  "GITHUB_APP_BOT_EMAIL",
  "GITHUB_INSTALLATION_ID",
] as const;

const manifestSessionSchema = z.object({
  state: z.string().min(1),
  startedBy: z.string().min(1),
  org: z.string().optional(),
});

const installSessionSchema = z.object({
  state: z.string().min(1),
  startedBy: z.string().min(1),
  appId: z.string().min(1),
});

const manifestConversionSchema = z.object({
  id: z.number(),
  slug: z.string().min(1),
  name: z.string().min(1),
  client_id: z.string().min(1),
  client_secret: z.string().min(1),
  pem: z.string().min(1),
  webhook_secret: z.string().nullable().optional(),
  html_url: z.string().min(1),
  owner: z
    .object({ login: z.string(), type: z.string().optional() })
    .nullable()
    .optional(),
});

const botUserSchema = z.object({ id: z.number() });

const installationSchema = z.object({
  id: z.number(),
  app_id: z.number(),
  account: z
    .object({ login: z.string(), type: z.string().optional() })
    .nullable()
    .optional(),
  repository_selection: z.string().optional(),
});

/** The GitHub App manifest that GitHub's "create from manifest" form takes. */
export interface GitHubAppManifest {
  name: string;
  url: string;
  hook_attributes: { url: string; active: boolean };
  redirect_url: string;
  setup_url: string;
  setup_on_update: boolean;
  request_oauth_on_install: boolean;
  public: boolean;
  callback_urls: string[];
  default_permissions: Record<string, string>;
  default_events: string[];
}

function manifestStateKey(state: string): string {
  return `${MANIFEST_STATE_PREFIX}:${state}`;
}

function installStateKey(state: string): string {
  return `${INSTALL_STATE_PREFIX}:${state}`;
}

function sameEmail(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function sanitizeAppName(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[^A-Za-z0-9 _-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-_ ]+|[-_ ]+$/g, "");
  return (cleaned || "junior").slice(0, MAX_APP_NAME_LENGTH).trim();
}

/** Build the GitHub App manifest for this Junior deployment. */
export function buildGitHubAppManifest(input: {
  origin: string;
  name: string;
}): GitHubAppManifest {
  const origin = input.origin.replace(/\/+$/, "");
  return {
    name: sanitizeAppName(input.name),
    url: origin,
    hook_attributes: { url: `${origin}/api/webhooks/github`, active: true },
    redirect_url: `${origin}${TOOLBOX_GITHUB_MANIFEST_CALLBACK_PATH}`,
    setup_url: `${origin}${TOOLBOX_GITHUB_INSTALL_CALLBACK_PATH}`,
    setup_on_update: true,
    // With OAuth on install, GitHub sends the installer to the OAuth
    // callback instead of `setup_url`, and the install is never recorded.
    request_oauth_on_install: false,
    public: false,
    callback_urls: [
      `${origin}/api/oauth/callback/github`,
      `${origin}/api/service-accounts/github/callback`,
    ],
    default_permissions: { ...GITHUB_APP_PERMISSIONS },
    default_events: [...GITHUB_APP_EVENTS],
  };
}

/**
 * Start the manifest flow. The dashboard posts `manifestJson` as the
 * `manifest` form field to `actionUrl`. `state` guards the callback.
 */
export async function startGitHubAppManifest(
  app: ToolboxApp,
  input: { origin: string; org?: string; appName?: string; startedBy: string },
): Promise<{ actionUrl: string; manifestJson: string; state: string }> {
  const org = input.org?.trim() || undefined;
  const state = randomBytes(24).toString("base64url");
  const session = manifestSessionSchema.parse({
    state,
    startedBy: input.startedBy,
    org,
  });
  await createEncryptedState(app, app.state).set(
    manifestStateKey(state),
    session,
    SETUP_STATE_TTL_MS,
  );
  const name =
    input.appName?.trim() ||
    (org ? `${org}-junior` : `${app.config.bot.name}-junior`);
  const manifest = buildGitHubAppManifest({ origin: input.origin, name });
  const base = org
    ? `https://github.com/organizations/${encodeURIComponent(org)}/settings/apps/new`
    : "https://github.com/settings/apps/new";
  return {
    actionUrl: `${base}?state=${encodeURIComponent(state)}`,
    manifestJson: JSON.stringify(manifest),
    state,
  };
}

async function readManifestSession(
  app: ToolboxApp,
  state: string,
  viewerEmail: string,
): Promise<z.infer<typeof manifestSessionSchema>> {
  const stored = manifestSessionSchema.safeParse(
    await createEncryptedState(app, app.state).get(manifestStateKey(state)),
  );
  if (!stored.success || stored.data.state !== state) {
    throw new ToolboxSetupError(
      "GitHub App setup expired or is invalid. Start again.",
    );
  }
  if (!sameEmail(stored.data.startedBy, viewerEmail)) {
    throw new ToolboxSetupError(
      "Finish GitHub App setup as the Admin who started it.",
      403,
    );
  }
  return stored.data;
}

/**
 * Look up the bot user id and build the noreply email that GitHub commits
 * use: `<id>+<slug>[bot]@users.noreply.github.com`. The GitHub plugin
 * matches only that form, so this returns `undefined` instead of an id-less
 * email when GitHub does not know the bot user yet.
 */
async function resolveBotEmail(
  slug: string,
  token?: string,
): Promise<string | undefined> {
  const login = `${slug}[bot]`;
  try {
    const user = await githubRequest(
      `/users/${encodeURIComponent(slug)}%5Bbot%5D`,
      botUserSchema,
      token ? { token } : {},
    );
    return `${user.id}+${login}@users.noreply.github.com`;
  } catch (error) {
    if (!(error instanceof ToolboxSetupError)) throw error;
    logWarn("toolbox.github_bot_email.unresolved", {
      "app.toolbox.github_app_slug": slug,
      "exception.message": error.message,
    });
    return undefined;
  }
}

function installUrl(slug: string, state: string): string {
  return `https://github.com/apps/${encodeURIComponent(slug)}/installations/new?state=${encodeURIComponent(state)}`;
}

/**
 * Start one installation of the connected App. GitHub passes `state` on to
 * `setup_url`, where it proves that this Admin started the install.
 */
export async function startGitHubAppInstall(
  app: ToolboxApp,
  input: { startedBy: string },
): Promise<{ installUrl: string; state: string }> {
  const credentials = await requireGitHubAppCredentials(app);
  const meta = await readToolboxGitHubApp(app);
  if (!meta || meta.appId !== credentials.appId) {
    throw new ToolboxSetupError(
      "The GitHub App was not created in Admin. Install it from GitHub.",
      409,
    );
  }
  const state = randomBytes(24).toString("base64url");
  await createEncryptedState(app, app.state).set(
    installStateKey(state),
    installSessionSchema.parse({
      state,
      startedBy: input.startedBy,
      appId: credentials.appId,
    }),
    SETUP_STATE_TTL_MS,
  );
  return { installUrl: installUrl(meta.appSlug, state), state };
}

/**
 * Convert the manifest code into App credentials and save them encrypted.
 * The setup session stays until the credentials are saved, so a failed
 * step can be retried, and the returned `installUrl` carries a new state.
 */
export async function completeGitHubAppManifest(
  app: ToolboxApp,
  input: { code: string; state: string; viewerEmail: string },
): Promise<{
  appId: string;
  appSlug: string;
  appName: string;
  htmlUrl: string;
  installUrl: string;
}> {
  await readManifestSession(app, input.state, input.viewerEmail);
  const converted = await githubRequest(
    `/app-manifests/${encodeURIComponent(input.code)}/conversions`,
    manifestConversionSchema,
    { method: "POST" },
  );
  const appId = String(converted.id);
  const botName = `${converted.slug}[bot]`;
  const botEmail = await resolveBotEmail(converted.slug);
  // One write, so the single-use conversion never saves half its result.
  await withToolboxWrite(app, async () => {
    await writePluginEnvOverrides(app, {
      GITHUB_APP_ID: appId,
      GITHUB_APP_PRIVATE_KEY: converted.pem,
      GITHUB_APP_CLIENT_ID: converted.client_id,
      GITHUB_APP_CLIENT_SECRET: converted.client_secret,
      GITHUB_WEBHOOK_SECRET: converted.webhook_secret ?? null,
      GITHUB_APP_BOT_NAME: botName,
      // Unknown until the bot user exists. The install resolves it.
      GITHUB_APP_BOT_EMAIL: botEmail ?? null,
      // A new App has no installation yet. Drop one from an older App.
      GITHUB_INSTALLATION_ID: null,
    });
    await putToolboxGitHubApp(app, {
      appId,
      appSlug: converted.slug,
      appName: converted.name,
      htmlUrl: converted.html_url,
      ownerLogin: converted.owner?.login,
      ownerType: converted.owner?.type,
      botName,
      botEmail,
      connectedAtMs: Date.now(),
      connectedBy: input.viewerEmail,
    });
  });
  await app.state.delete(manifestStateKey(input.state));
  await hydrateToolboxPluginEnv(app, { force: true });
  const install = await startGitHubAppInstall(app, {
    startedBy: input.viewerEmail,
  });
  return {
    appId,
    appSlug: converted.slug,
    appName: converted.name,
    htmlUrl: converted.html_url,
    installUrl: install.installUrl,
  };
}

/**
 * Check the install `state`. Without one, GitHub sent the Admin here from
 * its own settings: that may record a first installation or refresh the
 * current one, but only a Toolbox-started install may replace it.
 */
async function checkInstallState(
  app: ToolboxApp,
  input: {
    appId: string;
    installationId: string;
    state?: string | undefined;
    viewerEmail: string;
  },
): Promise<void> {
  if (!input.state) {
    const current = app.config.pluginEnv["GITHUB_INSTALLATION_ID"]?.trim();
    if (current && current !== input.installationId) {
      throw new ToolboxSetupError(
        "GitHub did not confirm that this install started in Admin. Install the App again from Admin.",
        403,
      );
    }
    return;
  }
  const stored = installSessionSchema.safeParse(
    await createEncryptedState(app, app.state).get(
      installStateKey(input.state),
    ),
  );
  if (!stored.success || stored.data.state !== input.state) {
    throw new ToolboxSetupError(
      "GitHub App installation expired or is invalid. Install the App again from Admin.",
    );
  }
  if (!sameEmail(stored.data.startedBy, input.viewerEmail)) {
    throw new ToolboxSetupError(
      "Finish the GitHub App installation as the Admin who started it.",
      403,
    );
  }
  if (stored.data.appId !== input.appId) {
    throw new ToolboxSetupError(
      "The GitHub App changed since this install started. Install it again from Admin.",
      409,
    );
  }
}

/** Verify that an installation belongs to this App, then save it. */
export async function completeGitHubAppInstallation(
  app: ToolboxApp,
  input: { installationId: string; state?: string; viewerEmail: string },
): Promise<{
  installationId: string;
  accountLogin?: string;
  accountType?: string;
  repositorySelection?: string;
}> {
  const installationId = input.installationId.trim();
  if (!/^\d+$/.test(installationId)) {
    throw new ToolboxSetupError("The GitHub installation id is invalid.");
  }
  const credentials = await requireGitHubAppCredentials(app);
  await checkInstallState(app, {
    appId: credentials.appId,
    installationId,
    state: input.state,
    viewerEmail: input.viewerEmail,
  });
  const installation = await githubRequest(
    `/app/installations/${installationId}`,
    installationSchema,
    { token: createGitHubAppJwt(credentials.appId, credentials.privateKey) },
  );
  if (String(installation.app_id) !== credentials.appId) {
    throw new ToolboxSetupError(
      "The installation belongs to a different GitHub App.",
      403,
    );
  }
  const current = await readToolboxGitHubApp(app);
  const botEmail = await missingBotEmail(current, {
    credentials,
    installationId,
  });
  const result = {
    installationId,
    accountLogin: installation.account?.login,
    accountType: installation.account?.type,
    repositorySelection: installation.repository_selection,
  };
  await withToolboxWrite(app, async () => {
    await writePluginEnvOverrides(app, {
      GITHUB_INSTALLATION_ID: installationId,
      ...(botEmail ? { GITHUB_APP_BOT_EMAIL: botEmail } : undefined),
    });
    if (current) {
      // A new installation replaces every field of the old one.
      const {
        accountLogin: _login,
        accountType: _type,
        repositorySelection: _selection,
        ...base
      } = current;
      await putToolboxGitHubApp(app, {
        ...base,
        ...result,
        botEmail: botEmail ?? base.botEmail,
      });
    }
  });
  if (input.state) await app.state.delete(installStateKey(input.state));
  await hydrateToolboxPluginEnv(app, { force: true });
  return result;
}

/**
 * Resolve the bot email that manifest conversion could not, with an
 * installation token. Only a Toolbox-created App without one needs it.
 */
async function missingBotEmail(
  current: ToolboxGitHubApp | undefined,
  input: {
    credentials: { appId: string; privateKey: string };
    installationId: string;
  },
): Promise<string | undefined> {
  if (!current || current.botEmail) return undefined;
  try {
    const token = await createGitHubInstallationToken(
      input.credentials,
      input.installationId,
    );
    return await resolveBotEmail(current.appSlug, token);
  } catch (error) {
    if (!(error instanceof ToolboxSetupError)) throw error;
    logWarn("toolbox.github_bot_email.unresolved", {
      "app.toolbox.github_app_slug": current.appSlug,
      "exception.message": error.message,
    });
    return undefined;
  }
}
