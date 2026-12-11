/**
 * The Toolbox overview: what this deployment has connected, from live state.
 * It reports only whether each credential is set, never its value.
 */
import type { AppContext } from "@/app/context-types";
import { getMcpServiceAccountCredentials } from "@/chat/mcp/service-account";
import { resolveGatewayCredential } from "@/chat/pi/gateway-auth";
import { sentryTelemetry } from "@/chat/sentry-telemetry";
import {
  readModelSubscriptionPolicy,
  type ModelSubscriptionPolicy,
} from "@/chat/pi/subscription-policy";
import {
  gatewayFallbackModelId,
  resolveWorkspaceFallbackRouting,
} from "@/chat/pi/turn-model-routing";
import { mapBounded } from "@/fan-out";
import { listWorkspaces } from "@/workspaces/store";
import { readToolboxVercelStatus } from "./vercel-project";
import { GITHUB_APP_ENV_VARS } from "./github-manifest";
import { hydrateToolbox } from "./hydrate";
import { SENTRY_MCP_PRESET_KEY } from "./mcp-oauth";
import { isToolboxMcpProviderOf, toolboxMcpProviderName } from "./mcp-runtime";
import {
  isDedicatedToolboxPlugin,
  isPluginEnabled,
  pluginEnvVarNames,
  requiredPluginEnvVarNames,
} from "./plugin-enablement";
import { TOOLBOX_PRESETS, type ToolboxPreset } from "./presets";
import {
  buildSentrySetupGuide,
  SENTRY_ENV_VARS,
  type SentrySetupGuide,
} from "./sentry-setup";
import { buildSlackAppSetup, type SlackAppSetup } from "./slack-manifest";
import {
  hydrateToolboxSlack,
  readToolboxSlack,
  slackDeploymentBaseline,
} from "./slack-setup";
import {
  hasToolboxMcpBearerToken,
  listToolboxMcpConnections,
  readToolboxGitHubApp,
  readToolboxSentryApp,
  type ToolboxGitHubApp,
  type ToolboxMcpConnection,
  type ToolboxSentryApp,
} from "./records";
import { getEnvVarStatuses, type EnvVarStatus } from "./store";

export { pluginEnvVarNames, requiredPluginEnvVarNames };

type OverviewApp = Pick<
  AppContext,
  "catalog" | "config" | "sql" | "state" | "toolbox"
>;
type EnvSource = EnvVarStatus["source"];

/**
 * Plugin setup state: `disabled` when off, `enabled` when on with no required
 * env vars.
 */
export type ToolboxPluginStatus =
  | "disabled"
  | "enabled"
  | "connected"
  | "partial"
  | "needs_setup";

/** One installed Junior plugin in the overview. */
export interface ToolboxPluginOverview {
  name: string;
  displayName: string;
  description: string;
  enabled: boolean;
  hasOAuth: boolean;
  hasMcp: boolean;
  hasServiceAccount: boolean;
  mcpUrl?: string;
  envVars: EnvVarStatus[];
  requiredEnvVars: string[];
  configuredCount: number;
  totalEnvCount: number;
  status: ToolboxPluginStatus;
}

/** One step of the setup checklist. */
export interface ToolboxOnboardingStep {
  key:
    | "vercel"
    | "slack"
    | "model"
    | "github_app"
    | "workspaces"
    | "sentry_telemetry"
    | "sentry"
    | "tools";
  title: string;
  done: boolean;
}

/** One saved Remote MCP server, with what is stored for it. */
export type ToolboxMcpConnectionOverview = ToolboxMcpConnection & {
  hasBearerToken: boolean;
  /** An Admin connected the shared OAuth grant of an `oauth` server. */
  oauthConnected: boolean;
  oauthConnectedAtMs?: number;
  oauthConnectedBy?: string;
};

/** The whole Toolbox overview. */
export interface ToolboxOverview {
  model: {
    ready: boolean;
    /** The workspace default model, which AI Gateway serves. */
    activeModelId: string;
    gateway: "oidc" | "api_key" | "none";
    policy: ModelSubscriptionPolicy;
  };
  github: {
    status: "connected" | "app_created_needs_install" | "not_configured";
    source: EnvSource;
    hasToolboxOverrides: boolean;
    appSlug?: string;
    appName?: string;
    htmlUrl?: string;
    /** The App settings page, where an Admin uploads its logo. */
    settingsUrl?: string;
    accountLogin?: string;
    installationId?: string;
    envVars: EnvVarStatus[];
    workspaceCount: number;
  };
  slack: SlackAppSetup & {
    status: "connected" | "partial" | "not_configured";
    source: EnvSource;
    /** The Toolbox stored Slack credentials, so Disconnect has work. */
    hasToolboxOverrides: boolean;
    signingSecretConfigured: boolean;
    botTokenConfigured: boolean;
    /** The deployment env sets the signing secret, so the Toolbox cannot. */
    signingSecretFromEnv: boolean;
    /** The deployment env sets the bot token, so the Toolbox cannot. */
    botTokenFromEnv: boolean;
    teamId?: string;
    teamName?: string;
    botUserId?: string;
    botName?: string;
    /** The Slack app settings page, once the app id is known. */
    appSettingsUrl?: string;
    /**
     * Where the Admin verifies the Request URL after saving the signing
     * secret: the app's Event Subscriptions page, or the app list.
     */
    eventSubscriptionsUrl: string;
  };
  sentry: {
    status: "connected" | "partial" | "not_configured";
    source: EnvSource;
    hasToolboxOverrides: boolean;
    orgSlug?: string;
    orgName?: string;
    projectsCount?: number;
    envVars: EnvVarStatus[];
    guide: SentrySetupGuide;
    /** Sentry's hosted MCP server, connected with one-click OAuth. */
    mcpOAuth: {
      connected: boolean;
      connectionId?: string;
      connectedAtMs?: number;
      connectedBy?: string;
    };
    telemetry: {
      /** Deployment settings that Junior's own Sentry telemetry still needs. */
      missing: Array<"SENTRY_DSN" | "SENTRY_ORG_SLUG">;
      /** The project that the Toolbox found the DSN of. */
      project?: {
        orgSlug: string;
        projectSlug: string;
        dsn: string;
        /** Vercel saved this DSN and org slug and started a redeploy. */
        syncedToVercel: boolean;
      };
      /** Picking a project sets the env on Vercel and redeploys. */
      redeploys: boolean;
    };
  };
  plugins: ToolboxPluginOverview[];
  presets: readonly ToolboxPreset[];
  mcpConnections: ToolboxMcpConnectionOverview[];
  onboardingSteps: ToolboxOnboardingStep[];
}

function pluginStatus(args: {
  enabled: boolean;
  configured: number;
  total: number;
  requiredConfigured: number;
  requiredTotal: number;
}): ToolboxPluginStatus {
  if (!args.enabled) return "disabled";
  if (args.total === 0) return "enabled";
  if (args.configured === args.total) return "connected";
  if (args.requiredTotal === 0) return "enabled";
  if (args.requiredConfigured === args.requiredTotal) return "connected";
  return args.configured > 0 ? "partial" : "needs_setup";
}

async function buildPlugins(
  app: OverviewApp,
): Promise<ToolboxPluginOverview[]> {
  const definitions = app.catalog
    .getProviders()
    .filter(({ manifest }) => !isDedicatedToolboxPlugin(manifest.name))
    .sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
  return await mapBounded(definitions, async ({ manifest }) => {
    const envVars = await getEnvVarStatuses(app, pluginEnvVarNames(manifest));
    const requiredEnvVars = requiredPluginEnvVarNames(manifest);
    const requiredSet = new Set(requiredEnvVars);
    const configuredCount = envVars.filter((env) => env.configured).length;
    const requiredConfigured = envVars.filter(
      (env) => env.configured && requiredSet.has(env.name),
    ).length;
    const enabled = isPluginEnabled(app, manifest.name);
    return {
      name: manifest.name,
      displayName: manifest.displayName,
      description: manifest.description,
      enabled,
      hasOAuth: Boolean(manifest.oauth || manifest.mcp?.oauthClient),
      hasMcp: Boolean(manifest.mcp),
      hasServiceAccount: Boolean(manifest.accounts?.serviceAccount),
      mcpUrl: manifest.mcp?.url,
      envVars,
      requiredEnvVars,
      configuredCount,
      totalEnvCount: envVars.length,
      status: pluginStatus({
        enabled,
        configured: configuredCount,
        total: envVars.length,
        requiredConfigured,
        requiredTotal: requiredEnvVars.length,
      }),
    };
  });
}

// Deployment readiness holds when either AI Gateway or a workspace
// subscription fallback is connected.
async function buildModel(app: OverviewApp): Promise<ToolboxOverview["model"]> {
  const [gateway, policy] = await Promise.all([
    resolveGatewayCredential(app.config.aiGateway.apiKey),
    readModelSubscriptionPolicy(app),
  ]);
  const fallback = await resolveWorkspaceFallbackRouting(app, policy);
  const activeModelId = fallback.workspaceSubscription
    ? fallback.modelId
    : gatewayFallbackModelId(app);
  return {
    ready: gateway.mode !== "none" || Boolean(fallback.workspaceSubscription),
    activeModelId,
    gateway: gateway.mode === "oauth" ? "none" : gateway.mode,
    policy,
  };
}

function isSet(envVars: EnvVarStatus[], name: string): boolean {
  return envVars.some((env) => env.name === name && env.configured);
}

function sourceOf(envVars: EnvVarStatus[], name: string): EnvSource {
  return envVars.find((env) => env.name === name)?.source ?? "none";
}

/** True when the Toolbox stored any of these values or the metadata. */
function hasToolboxOverrides(
  envVars: EnvVarStatus[],
  hasMetadata: boolean,
): boolean {
  return hasMetadata || envVars.some((env) => env.source === "toolbox");
}

/**
 * The GitHub settings page of the App, built on github.com from its owner
 * and slug, never from a stored URL. A record saved before the owner was
 * kept has no settings page link.
 */
function gitHubAppSettingsUrl(
  meta: ToolboxGitHubApp | undefined,
): string | undefined {
  if (!meta?.ownerLogin) return undefined;
  const slug = encodeURIComponent(meta.appSlug);
  return meta.ownerType === "Organization"
    ? `https://github.com/organizations/${encodeURIComponent(meta.ownerLogin)}/settings/apps/${slug}`
    : `https://github.com/settings/apps/${slug}`;
}

/** The public github.com page of the App, built from its slug. */
function gitHubAppPageUrl(
  meta: ToolboxGitHubApp | undefined,
): string | undefined {
  return meta
    ? `https://github.com/apps/${encodeURIComponent(meta.appSlug)}`
    : undefined;
}

async function buildGitHub(
  app: OverviewApp,
): Promise<ToolboxOverview["github"]> {
  const [envVars, meta, workspaces] = await Promise.all([
    getEnvVarStatuses(app, GITHUB_APP_ENV_VARS),
    readToolboxGitHubApp(app),
    listWorkspaces(app.sql.db()),
  ]);
  const appCreated =
    isSet(envVars, "GITHUB_APP_ID") && isSet(envVars, "GITHUB_APP_PRIVATE_KEY");
  const installed = appCreated && isSet(envVars, "GITHUB_INSTALLATION_ID");
  const installationId = installed
    ? app.config.pluginEnv["GITHUB_INSTALLATION_ID"]?.trim()
    : undefined;
  return {
    status: installed
      ? "connected"
      : appCreated
        ? "app_created_needs_install"
        : "not_configured",
    source: sourceOf(envVars, "GITHUB_APP_ID"),
    hasToolboxOverrides: hasToolboxOverrides(envVars, meta !== undefined),
    appSlug: meta?.appSlug,
    appName: meta?.appName,
    htmlUrl: gitHubAppPageUrl(meta),
    settingsUrl: gitHubAppSettingsUrl(meta),
    accountLogin: meta?.accountLogin,
    installationId: installationId || undefined,
    envVars,
    workspaceCount: workspaces.filter((workspace) =>
      workspace.repos.some((repo) => repo.provider === "github"),
    ).length,
  };
}

async function buildSlack(
  app: OverviewApp,
  origin: string,
): Promise<ToolboxOverview["slack"]> {
  await hydrateToolboxSlack(app);
  const baseline = slackDeploymentBaseline(app);
  const stored = await readToolboxSlack(app);
  const { botToken, signingSecret } = app.config.slack;
  const envSetsBoth = Boolean(baseline.botToken && baseline.signingSecret);
  const source: EnvSource =
    envSetsBoth || (!stored && (baseline.botToken || baseline.signingSecret))
      ? "env"
      : stored
        ? "toolbox"
        : "none";
  // Saved details describe the saved token. An env token wins over it.
  const identity = stored && !baseline.botToken ? stored : undefined;
  return {
    ...buildSlackAppSetup({
      origin,
      botName: app.config.bot.name,
      botDisplayName: app.config.bot.slackUserName,
    }),
    status:
      botToken && signingSecret
        ? "connected"
        : botToken || signingSecret
          ? "partial"
          : "not_configured",
    source,
    hasToolboxOverrides: stored !== undefined,
    signingSecretConfigured: Boolean(signingSecret),
    botTokenConfigured: Boolean(botToken),
    signingSecretFromEnv: Boolean(baseline.signingSecret),
    botTokenFromEnv: Boolean(baseline.botToken),
    teamId: identity?.teamId,
    teamName: identity?.teamName,
    botUserId: identity?.botUserId,
    botName: identity?.botName,
    appSettingsUrl: identity?.appId
      ? `https://api.slack.com/apps/${encodeURIComponent(identity.appId)}/general`
      : undefined,
    eventSubscriptionsUrl: identity?.appId
      ? `https://api.slack.com/apps/${encodeURIComponent(identity.appId)}/event-subscriptions`
      : "https://api.slack.com/apps",
  };
}

function sentryMcpOAuth(
  connections: readonly ToolboxMcpConnectionOverview[],
): ToolboxOverview["sentry"]["mcpOAuth"] {
  // Only the preset key marks Sentry's hosted server. A custom server may
  // have any id, so it never completes the Sentry step.
  const connection = connections.find(
    (entry) => entry.presetKey === SENTRY_MCP_PRESET_KEY,
  );
  if (!connection) return { connected: false };
  return {
    connected: connection.enabled && connection.oauthConnected,
    connectionId: connection.id,
    ...(connection.oauthConnectedAtMs === undefined
      ? undefined
      : { connectedAtMs: connection.oauthConnectedAtMs }),
    ...(connection.oauthConnectedBy
      ? { connectedBy: connection.oauthConnectedBy }
      : undefined),
  };
}

async function buildSentry(
  app: OverviewApp,
  origin: string,
  connections: readonly ToolboxMcpConnectionOverview[],
): Promise<ToolboxOverview["sentry"]> {
  const [envVars, meta, vercel] = await Promise.all([
    getEnvVarStatuses(app, SENTRY_ENV_VARS),
    readToolboxSentryApp(app),
    readToolboxVercelStatus(app),
  ]);
  // Sentry MCP OAuth or an org read token gives the agent Sentry. Webhooks
  // and user OAuth are extra.
  const mcpOAuth = sentryMcpOAuth(connections);
  const connected = mcpOAuth.connected || isSet(envVars, "SENTRY_READ_TOKEN");
  const anySet = envVars.some((env) => env.configured);
  return {
    status: connected ? "connected" : anySet ? "partial" : "not_configured",
    source: sourceOf(envVars, "SENTRY_READ_TOKEN"),
    hasToolboxOverrides: hasToolboxOverrides(envVars, meta !== undefined),
    orgSlug: meta?.orgSlug,
    orgName: meta?.orgName,
    projectsCount: meta?.projectsCount,
    envVars,
    guide: buildSentrySetupGuide(origin, meta?.orgSlug),
    mcpOAuth,
    telemetry: buildSentryTelemetry(meta, vercel.connected),
  };
}

// Feedback, browser traces, and Sentry links need the DSN and org slug. The
// read token is the plugin step's, so it is not listed here.
function buildSentryTelemetry(
  meta: ToolboxSentryApp | undefined,
  redeploys: boolean,
): ToolboxOverview["sentry"]["telemetry"] {
  const telemetry = sentryTelemetry();
  const missing = "missing" in telemetry ? telemetry.missing : [];
  return {
    missing: missing.filter(
      (name): name is "SENTRY_DSN" | "SENTRY_ORG_SLUG" =>
        name !== "SENTRY_READ_TOKEN",
    ),
    project: meta?.telemetry
      ? {
          orgSlug: meta.telemetry.orgSlug,
          projectSlug: meta.telemetry.projectSlug,
          dsn: meta.telemetry.dsn,
          syncedToVercel: Boolean(meta.telemetry.syncedToVercel),
        }
      : undefined,
    redeploys,
  };
}

async function buildMcpConnections(
  app: OverviewApp,
): Promise<ToolboxMcpConnectionOverview[]> {
  const connections = await listToolboxMcpConnections(app);
  return await mapBounded(connections, async (connection) => {
    // An installed plugin owns its name, and its service account with it.
    const provider = toolboxMcpProviderName(connection.id);
    const grant =
      connection.authMode === "oauth" && isToolboxMcpProviderOf(app, provider)
        ? await getMcpServiceAccountCredentials(app, provider)
        : undefined;
    return {
      ...connection,
      hasBearerToken:
        connection.authMode === "bearer" &&
        (await hasToolboxMcpBearerToken(app, connection.id)),
      oauthConnected: grant !== undefined,
      ...(grant ? { oauthConnectedAtMs: grant.connectedAtMs } : undefined),
      ...(grant?.connectedBy
        ? { oauthConnectedBy: grant.connectedBy }
        : undefined),
    };
  });
}

/** Build the Toolbox overview and its setup checklist from live state. */
export async function buildToolboxOverview(
  app: OverviewApp,
  origin: string,
): Promise<ToolboxOverview> {
  await hydrateToolbox(app);
  const [model, github, slack, plugins, mcpConnections, vercel] =
    await Promise.all([
      buildModel(app),
      buildGitHub(app),
      buildSlack(app, origin),
      buildPlugins(app),
      buildMcpConnections(app),
      readToolboxVercelStatus(app),
    ]);
  const sentry = await buildSentry(app, origin, mcpConnections);
  // An OAuth server gives the agent tools once an Admin connected it. Sentry
  // MCP counts for the Sentry step instead.
  const toolsConnected =
    mcpConnections.some(
      (connection) =>
        connection.enabled &&
        connection.presetKey !== SENTRY_MCP_PRESET_KEY &&
        (connection.authMode === "none" ||
          connection.hasBearerToken ||
          connection.oauthConnected),
    ) ||
    plugins.some(
      (plugin) =>
        plugin.enabled &&
        (plugin.status === "connected" || plugin.status === "enabled"),
    );
  return {
    model,
    github,
    slack,
    sentry,
    plugins,
    presets: TOOLBOX_PRESETS,
    mcpConnections,
    onboardingSteps: [
      { key: "vercel", title: "Vercel access", done: vercel.connected },
      { key: "slack", title: "Slack app", done: slack.status === "connected" },
      { key: "model", title: "AI model", done: model.ready },
      {
        key: "github_app",
        title: "GitHub App",
        done: github.status === "connected",
      },
      {
        key: "workspaces",
        title: "GitHub repositories",
        done: github.workspaceCount > 0,
      },
      {
        key: "sentry_telemetry",
        title: "Sentry telemetry",
        done: sentry.telemetry.missing.length === 0,
      },
      {
        key: "sentry",
        title: "Sentry",
        done: sentry.status === "connected",
      },
      { key: "tools", title: "Team tools", done: toolsConnected },
    ],
  };
}
