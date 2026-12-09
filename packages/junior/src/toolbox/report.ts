/**
 * The Toolbox overview: what this deployment has connected, from live state.
 * It reports only whether each credential is set, never its value.
 */
import type { AppContext } from "@/app/context-types";
import { resolveGatewayCredential } from "@/chat/pi/gateway-auth";
import {
  isSubscriptionProvider,
  resolveGatewayModel,
} from "@/chat/pi/gateway-models";
import {
  listSubscriptionAuthStatus,
  readActiveModelOverride,
} from "@/chat/pi/subscription-auth";
import type { PluginManifest } from "@/chat/plugins/types";
import { mapBounded } from "@/fan-out";
import { listWorkspaces } from "@/workspaces/store";
import { GITHUB_APP_ENV_VARS } from "./github-manifest";
import { TOOLBOX_PRESETS, type ToolboxPreset } from "./presets";
import {
  buildSentrySetupGuide,
  SENTRY_ENV_VARS,
  type SentrySetupGuide,
} from "./sentry-setup";
import {
  hasToolboxMcpBearerToken,
  listToolboxMcpConnections,
  readToolboxGitHubApp,
  readToolboxSentryApp,
  type ToolboxMcpConnection,
} from "./records";
import {
  getEnvVarStatuses,
  hydrateToolboxPluginEnv,
  type EnvVarStatus,
} from "./store";

type OverviewApp = Pick<
  AppContext,
  "catalog" | "config" | "sql" | "state" | "toolbox"
>;
type EnvSource = EnvVarStatus["source"];

/** Plugin setup state: `ready` means it needs no env vars. */
export type ToolboxPluginStatus =
  | "connected"
  | "partial"
  | "needs_setup"
  | "ready";

/** One installed Junior plugin in the overview. */
export interface ToolboxPluginOverview {
  name: string;
  displayName: string;
  description: string;
  hasOAuth: boolean;
  hasMcp: boolean;
  mcpUrl?: string;
  envVars: EnvVarStatus[];
  configuredCount: number;
  totalEnvCount: number;
  status: ToolboxPluginStatus;
}

/** One step of the setup checklist. */
export interface ToolboxOnboardingStep {
  key: "model" | "github_app" | "workspaces" | "sentry" | "tools";
  title: string;
  done: boolean;
}

/** The whole Toolbox overview. */
export interface ToolboxOverview {
  model: {
    ready: boolean;
    activeModelId: string;
    activeModelOverride: string | null;
    gateway: "oidc" | "api_key" | "none";
    subscriptions: Array<{
      provider: string;
      connected: boolean;
      source: string;
    }>;
  };
  github: {
    status: "connected" | "app_created_needs_install" | "not_configured";
    source: EnvSource;
    hasToolboxOverrides: boolean;
    appSlug?: string;
    appName?: string;
    htmlUrl?: string;
    accountLogin?: string;
    installationId?: string;
    envVars: EnvVarStatus[];
    workspaceCount: number;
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
  };
  plugins: ToolboxPluginOverview[];
  presets: readonly ToolboxPreset[];
  mcpConnections: Array<ToolboxMcpConnection & { hasBearerToken: boolean }>;
  onboardingSteps: ToolboxOnboardingStep[];
}

const ENV_REF_RE = /\$\{([A-Z_][A-Z0-9_]*)\}/g;

/** List the host env vars that a plugin manifest needs, without defaults. */
export function pluginEnvVarNames(manifest: PluginManifest): string[] {
  const names = new Set<string>();
  for (const [name, declaration] of Object.entries(manifest.envVars ?? {})) {
    if (declaration.default === undefined) names.add(name);
  }
  if (manifest.oauth) {
    names.add(manifest.oauth.clientIdEnv);
    names.add(manifest.oauth.clientSecretEnv);
  }
  if (manifest.mcp?.auth) names.add(manifest.mcp.auth.privateKeyEnv);
  if (manifest.mcp?.oauthClient) {
    names.add(manifest.mcp.oauthClient.clientIdEnv);
    names.add(manifest.mcp.oauthClient.clientSecretEnv);
  }
  for (const value of Object.values(manifest.mcp?.headers ?? {})) {
    for (const match of value.matchAll(ENV_REF_RE)) names.add(match[1]!);
  }
  return [...names].sort();
}

function pluginStatus(configured: number, total: number): ToolboxPluginStatus {
  if (total === 0) return "ready";
  if (configured === total) return "connected";
  return configured > 0 ? "partial" : "needs_setup";
}

async function buildPlugins(
  app: OverviewApp,
): Promise<ToolboxPluginOverview[]> {
  const definitions = [...app.catalog.getProviders()].sort((a, b) =>
    a.manifest.name.localeCompare(b.manifest.name),
  );
  return await mapBounded(definitions, async ({ manifest }) => {
    const envVars = await getEnvVarStatuses(app, pluginEnvVarNames(manifest));
    const configuredCount = envVars.filter((env) => env.configured).length;
    return {
      name: manifest.name,
      displayName: manifest.displayName,
      description: manifest.description,
      hasOAuth: Boolean(manifest.oauth || manifest.mcp?.oauthClient),
      hasMcp: Boolean(manifest.mcp),
      mcpUrl: manifest.mcp?.url,
      envVars,
      configuredCount,
      totalEnvCount: envVars.length,
      status: pluginStatus(configuredCount, envVars.length),
    };
  });
}

async function buildModel(app: OverviewApp): Promise<ToolboxOverview["model"]> {
  const [override, subscriptions, gateway] = await Promise.all([
    readActiveModelOverride(app),
    listSubscriptionAuthStatus(app),
    resolveGatewayCredential(app.config.aiGateway.apiKey),
  ]);
  const activeModelId = override ?? app.config.bot.modelId;
  const provider = resolveGatewayModel(activeModelId).provider;
  const connected = subscriptions.map((status) => ({
    provider: status.provider,
    connected: status.source !== "none",
    source: status.source,
  }));
  const ready = isSubscriptionProvider(provider)
    ? connected.some((entry) => entry.provider === provider && entry.connected)
    : gateway.mode !== "none";
  return {
    ready,
    activeModelId,
    activeModelOverride: override,
    gateway: gateway.mode === "oauth" ? "none" : gateway.mode,
    subscriptions: connected,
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
    htmlUrl: meta?.htmlUrl,
    accountLogin: meta?.accountLogin,
    installationId: installationId || undefined,
    envVars,
    workspaceCount: workspaces.filter((workspace) =>
      workspace.repos.some((repo) => repo.provider === "github"),
    ).length,
  };
}

async function buildSentry(
  app: OverviewApp,
  origin: string,
): Promise<ToolboxOverview["sentry"]> {
  const [envVars, meta] = await Promise.all([
    getEnvVarStatuses(app, SENTRY_ENV_VARS),
    readToolboxSentryApp(app),
  ]);
  // Org read access and webhooks are the org-wide setup. User OAuth is extra.
  const connected =
    isSet(envVars, "SENTRY_READ_TOKEN") &&
    isSet(envVars, "SENTRY_WEBHOOK_SECRET");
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
  };
}

/** Build the Toolbox overview and its setup checklist from live state. */
export async function buildToolboxOverview(
  app: OverviewApp,
  origin: string,
): Promise<ToolboxOverview> {
  await hydrateToolboxPluginEnv(app);
  const [model, github, sentry, plugins, connections] = await Promise.all([
    buildModel(app),
    buildGitHub(app),
    buildSentry(app, origin),
    buildPlugins(app),
    listToolboxMcpConnections(app),
  ]);
  const mcpConnections = await mapBounded(connections, async (connection) => ({
    ...connection,
    hasBearerToken:
      connection.authMode === "bearer" &&
      (await hasToolboxMcpBearerToken(app, connection.id)),
  }));
  // A saved OAuth server cannot sign in yet, so it gives the agent no tools.
  const toolsConnected =
    mcpConnections.some(
      (connection) =>
        connection.enabled &&
        (connection.authMode === "none" || connection.hasBearerToken),
    ) ||
    plugins.some(
      (plugin) =>
        plugin.status === "connected" &&
        plugin.name !== "github" &&
        plugin.name !== "sentry",
    );
  return {
    model,
    github,
    sentry,
    plugins,
    presets: TOOLBOX_PRESETS,
    mcpConnections,
    onboardingSteps: [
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
      { key: "sentry", title: "Sentry", done: sentry.status === "connected" },
      { key: "tools", title: "Team tools", done: toolsConnected },
    ],
  };
}
