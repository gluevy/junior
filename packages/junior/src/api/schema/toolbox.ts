// Toolbox API shapes: the Admin setup overview and the requests that connect
// Slack, GitHub, Sentry, plugin env vars, and Remote MCP servers. No response
// carries a secret value, only whether each secret is set.
import * as z from "zod";
import { modelSubscriptionPolicySchema } from "./model-subscriptions";

const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;
const MCP_CONNECTION_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
// GitHub org and user logins: letters, digits, and single inner hyphens.
const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const GITHUB_FULL_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export const toolboxEnvSourceSchema = z.enum(["toolbox", "env", "none"]);

export const toolboxEnvVarStatusSchema = z
  .object({
    name: z.string(),
    configured: z.boolean(),
    source: toolboxEnvSourceSchema,
  })
  .strict();

export const toolboxAuthModeSchema = z.enum(["oauth", "bearer", "none"]);

export const toolboxPresetSchema = z
  .object({
    key: z.string(),
    title: z.string(),
    description: z.string(),
    category: z.enum([
      "code",
      "data",
      "docs",
      "infrastructure",
      "observability",
      "payments",
      "productivity",
      "support",
    ]),
    sourceUrl: z.string(),
    authMode: toolboxAuthModeSchema,
    nativePluginName: z.string().optional(),
    connectionGuide: z
      .object({
        steps: z.array(z.string()),
        tokenUrl: z.string().optional(),
        tokenUrlLabel: z.string().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const toolboxMcpConnectionSchema = z
  .object({
    id: z.string(),
    presetKey: z.string().optional(),
    title: z.string(),
    description: z.string().optional(),
    url: z.string(),
    authMode: toolboxAuthModeSchema,
    enabled: z.boolean(),
    connectedAtMs: z.number(),
    connectedBy: z.string(),
    hasBearerToken: z.boolean(),
    /** An Admin connected the shared OAuth grant of an `oauth` server. */
    oauthConnected: z.boolean(),
    oauthConnectedAtMs: z.number().optional(),
    oauthConnectedBy: z.string().optional(),
  })
  .strict();

export const toolboxPluginSchema = z
  .object({
    name: z.string(),
    displayName: z.string(),
    description: z.string(),
    enabled: z.boolean(),
    hasOAuth: z.boolean(),
    hasMcp: z.boolean(),
    hasServiceAccount: z.boolean(),
    mcpUrl: z.string().optional(),
    envVars: z.array(toolboxEnvVarStatusSchema),
    requiredEnvVars: z.array(z.string()),
    configuredCount: z.number(),
    totalEnvCount: z.number(),
    status: z.enum([
      "disabled",
      "enabled",
      "connected",
      "partial",
      "needs_setup",
    ]),
  })
  .strict();

export const toolboxSentryGuideSchema = z
  .object({
    webhookUrl: z.string(),
    oauthCallbackUrls: z.array(z.string()),
    internalIntegrationUrl: z.string(),
    oauthApplicationUrl: z.string(),
    readTokenPermissions: z.array(
      z.object({ resource: z.string(), access: z.literal("read") }).strict(),
    ),
    webhookEvents: z.array(z.string()),
    metricAlertSteps: z.array(z.string()),
    oauthScopes: z.array(z.string()),
    envVars: z.array(z.string()),
  })
  .strict();

export const toolboxSlackSchema = z
  .object({
    status: z.enum(["connected", "partial", "not_configured"]),
    source: toolboxEnvSourceSchema,
    /** The Toolbox stored Slack credentials, so Disconnect has work. */
    hasToolboxOverrides: z.boolean(),
    signingSecretConfigured: z.boolean(),
    botTokenConfigured: z.boolean(),
    /** The deployment env sets the signing secret, so the Toolbox cannot. */
    signingSecretFromEnv: z.boolean(),
    /** The deployment env sets the bot token, so the Toolbox cannot. */
    botTokenFromEnv: z.boolean(),
    teamId: z.string().optional(),
    teamName: z.string().optional(),
    botUserId: z.string().optional(),
    botName: z.string().optional(),
    appSettingsUrl: z.string().optional(),
    /** Where the Admin verifies the Request URL after saving the secret. */
    eventSubscriptionsUrl: z.string(),
    webhookUrl: z.string(),
    /** Slack accepts only a public HTTPS request URL. */
    baseUrlReady: z.boolean(),
    manifestJson: z.string(),
    manifestYaml: z.string(),
    /** Opens Slack's new-app dialog with the manifest filled in. */
    createAppUrl: z.string().optional(),
  })
  .strict();

export const toolboxOverviewSchema = z
  .object({
    model: z
      .object({
        ready: z.boolean(),
        activeModelId: z.string(),
        gateway: z.enum(["oidc", "api_key", "none"]),
        policy: modelSubscriptionPolicySchema,
      })
      .strict(),
    github: z
      .object({
        status: z.enum([
          "connected",
          "app_created_needs_install",
          "not_configured",
        ]),
        source: toolboxEnvSourceSchema,
        /** The Toolbox stored any GitHub value, so Disconnect has work. */
        hasToolboxOverrides: z.boolean(),
        appSlug: z.string().optional(),
        appName: z.string().optional(),
        htmlUrl: z.string().optional(),
        /** The App settings page, where an Admin uploads its logo. */
        settingsUrl: z.string().optional(),
        accountLogin: z.string().optional(),
        installationId: z.string().optional(),
        envVars: z.array(toolboxEnvVarStatusSchema),
        workspaceCount: z.number(),
      })
      .strict(),
    slack: toolboxSlackSchema,
    sentry: z
      .object({
        status: z.enum(["connected", "partial", "not_configured"]),
        source: toolboxEnvSourceSchema,
        /** The Toolbox stored any Sentry value, so Disconnect has work. */
        hasToolboxOverrides: z.boolean(),
        orgSlug: z.string().optional(),
        orgName: z.string().optional(),
        projectsCount: z.number().optional(),
        envVars: z.array(toolboxEnvVarStatusSchema),
        guide: toolboxSentryGuideSchema,
        /** Sentry's hosted MCP server, connected with one-click OAuth. */
        mcpOAuth: z
          .object({
            connected: z.boolean(),
            connectionId: z.string().optional(),
            connectedAtMs: z.number().optional(),
            connectedBy: z.string().optional(),
          })
          .strict(),
        telemetry: z
          .object({
            /** Deployment settings that Junior's own telemetry still needs. */
            missing: z.array(z.enum(["SENTRY_DSN", "SENTRY_ORG_SLUG"])),
            /** The project that the Toolbox found the public DSN of. */
            project: z
              .object({
                orgSlug: z.string(),
                projectSlug: z.string(),
                dsn: z.string(),
                syncedToVercel: z.boolean(),
              })
              .strict()
              .optional(),
            /** Picking a project sets the env on Vercel and redeploys. */
            redeploys: z.boolean(),
          })
          .strict(),
      })
      .strict(),
    plugins: z.array(toolboxPluginSchema),
    presets: z.array(toolboxPresetSchema).readonly(),
    mcpConnections: z.array(toolboxMcpConnectionSchema),
    onboardingSteps: z.array(
      z
        .object({
          key: z.enum([
            "vercel",
            "slack",
            "model",
            "github_app",
            "workspaces",
            "sentry_telemetry",
            "sentry",
            "tools",
          ]),
          title: z.string(),
          done: z.boolean(),
        })
        .strict(),
    ),
    /**
     * The id of the Remote MCP server that this request saved. Only the
     * save response has it, so a client can connect that exact server.
     */
    savedConnectionId: z.string().optional(),
  })
  .strict();

/** `origin` names the dashboard origin. Only a deployment origin is used. */
export const toolboxOverviewQuerySchema = z.object({
  origin: z.string().max(2048).optional(),
});

export const startGitHubManifestBodySchema = z
  .object({
    org: z.string().trim().regex(GITHUB_LOGIN).optional(),
    appName: z.string().trim().min(1).max(34).optional(),
    origin: z.string().max(2048).optional(),
  })
  .strict();

export const startGitHubManifestResponseSchema = z
  .object({
    actionUrl: z.string().url(),
    manifestJson: z.string(),
    state: z.string(),
  })
  .strict();

export const githubInstallLinkResponseSchema = z
  .object({ installUrl: z.string().url() })
  .strict();

export const githubInstallationRepoSchema = z
  .object({
    id: z.number(),
    name: z.string(),
    fullName: z.string(),
    private: z.boolean(),
    description: z.string().optional(),
    defaultBranch: z.string().optional(),
    htmlUrl: z.string(),
    archived: z.boolean(),
    pushedAt: z.string().optional(),
    workspaceId: z.string().optional(),
    workspaceName: z.string().optional(),
  })
  .strict();

export const githubInstallationRepositoriesResponseSchema = z
  .object({
    repositories: z.array(githubInstallationRepoSchema),
    totalCount: z.number(),
    /** The installation reaches more repositories than the list shows. */
    hasMore: z.boolean(),
    accountLogin: z.string().optional(),
    installationId: z.string().optional(),
  })
  .strict();

export const createGitHubWorkspacesBodySchema = z
  .object({
    repos: z
      .array(
        z
          .object({
            fullName: z.string().trim().regex(GITHUB_FULL_NAME),
            name: z.string().trim().min(1).max(64).optional(),
            setupScript: z.string().max(20_000).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();

export const createGitHubWorkspacesResponseSchema = z
  .object({
    created: z.array(
      z.object({ id: z.string(), name: z.string(), repo: z.string() }).strict(),
    ),
    skipped: z.array(
      z
        .object({
          repo: z.string(),
          reason: z.string(),
          workspaceName: z.string().optional(),
        })
        .strict(),
    ),
  })
  .strict();

export const disconnectToolboxProviderResponseSchema = z
  .object({ disconnected: z.literal(true) })
  .strict();

const optionalSecret = z.string().trim().min(1).max(8192).optional();

export const configureSentryBodySchema = z
  .object({
    orgSlug: z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/i)
      .optional(),
    readToken: optionalSecret,
    webhookSecret: optionalSecret,
    clientId: optionalSecret,
    clientSecret: optionalSecret,
    origin: z.string().max(2048).optional(),
  })
  .strict();

export const sentryTelemetryProjectsResponseSchema = z
  .object({
    orgSlug: z.string(),
    projects: z.array(
      z.object({ slug: z.string(), name: z.string() }).strict(),
    ),
  })
  .strict();

export const connectSentryTelemetryBodySchema = z
  .object({
    projectSlug: z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9_-]{0,99}$/i),
    origin: z.string().max(2048).optional(),
  })
  .strict();

/** An empty field keeps the value that the Toolbox saved. */
export const saveSlackBodySchema = z
  .object({
    signingSecret: optionalSecret,
    botToken: optionalSecret,
    origin: z.string().max(2048).optional(),
  })
  .strict();

/** A live `auth.test` of the bot token that this deployment uses now. */
export const verifySlackResponseSchema = z.discriminatedUnion("ok", [
  z
    .object({
      ok: z.literal(true),
      teamId: z.string(),
      teamName: z.string().optional(),
      botUserId: z.string(),
      botName: z.string().optional(),
      appId: z.string().optional(),
    })
    .strict(),
  z.object({ ok: z.literal(false), error: z.string() }).strict(),
]);

export const updatePluginEnvParamsSchema = z
  .object({ plugin: z.string().min(1).max(128) })
  .strict();

/** `null` or an empty value removes the Toolbox override. */
export const updatePluginEnvBodySchema = z
  .object({
    plugin: z.string().min(1).max(128),
    values: z
      .record(z.string().regex(ENV_NAME), z.string().max(65_536).nullable())
      .refine((values) => Object.keys(values).length > 0, {
        message: "Set at least one env var.",
      }),
    origin: z.string().max(2048).optional(),
  })
  .strict();

export const updatePluginEnabledBodySchema = z
  .object({
    plugin: z.string().min(1).max(128),
    enabled: z.boolean(),
    origin: z.string().max(2048).optional(),
  })
  .strict();

export const upsertToolboxMcpConnectionBodySchema = z
  .object({
    id: z.string().regex(MCP_CONNECTION_ID).optional(),
    presetKey: z.string().min(1).max(64).optional(),
    title: z.string().trim().min(1).max(80),
    description: z.string().trim().max(500).optional(),
    url: z.string().trim().url().max(2048),
    authMode: toolboxAuthModeSchema,
    enabled: z.boolean().default(true),
    /** A new token replaces the stored one. `null` removes it. */
    bearerToken: z.string().trim().min(1).max(8192).nullable().optional(),
    origin: z.string().max(2048).optional(),
  })
  .strict();

export const toolboxMcpConnectionParamsSchema = z
  .object({ id: z.string().regex(MCP_CONNECTION_ID) })
  .strict();

export const deleteToolboxMcpConnectionResponseSchema =
  disconnectToolboxProviderResponseSchema;

/**
 * Start or disconnect OAuth for one saved server. `origin` names the
 * dashboard origin. Only a deployment origin is used.
 */
export const toolboxMcpOAuthBodySchema = z
  .object({
    id: z.string().regex(MCP_CONNECTION_ID),
    origin: z.string().max(2048).optional(),
  })
  .strict();

export const completeToolboxMcpOAuthBodySchema = z
  .object({
    id: z.string().regex(MCP_CONNECTION_ID),
    origin: z.string().max(2048).optional(),
    redirectUrl: z.string().trim().min(1).max(4096),
  })
  .strict();

export const startSentryMcpOAuthBodySchema = z
  .object({ origin: z.string().max(2048).optional() })
  .strict();

/** The provider sign-in page to send the Admin's browser to. */
export const startToolboxMcpOAuthResponseSchema = z
  .object({
    authorizationUrl: z.string().url(),
    callbackMode: z.enum(["redirect", "manual_url"]).default("redirect"),
  })
  .strict();

export type ToolboxOverview = z.infer<typeof toolboxOverviewSchema>;
export type ToolboxEnvVarStatus = z.infer<typeof toolboxEnvVarStatusSchema>;
export type ToolboxPreset = z.infer<typeof toolboxPresetSchema>;
export type ToolboxPlugin = z.infer<typeof toolboxPluginSchema>;
export type ToolboxMcpConnection = z.infer<typeof toolboxMcpConnectionSchema>;
export type StartGitHubManifestResponse = z.infer<
  typeof startGitHubManifestResponseSchema
>;
export type GitHubInstallationRepo = z.infer<
  typeof githubInstallationRepoSchema
>;
export type GitHubInstallationRepositoriesResponse = z.infer<
  typeof githubInstallationRepositoriesResponseSchema
>;
export type CreateGitHubWorkspacesBody = z.input<
  typeof createGitHubWorkspacesBodySchema
>;
export type CreateGitHubWorkspacesResponse = z.infer<
  typeof createGitHubWorkspacesResponseSchema
>;
export type ConfigureSentryBody = z.input<typeof configureSentryBodySchema>;
export type SaveSlackBody = z.input<typeof saveSlackBodySchema>;
export type VerifySlackResponse = z.infer<typeof verifySlackResponseSchema>;
export type UpdatePluginEnabledBody = z.input<
  typeof updatePluginEnabledBodySchema
>;
export type UpdatePluginEnvBody = z.input<typeof updatePluginEnvBodySchema>;
export type UpsertToolboxMcpConnectionBody = z.input<
  typeof upsertToolboxMcpConnectionBodySchema
>;
export type CompleteToolboxMcpOAuthBody = z.input<
  typeof completeToolboxMcpOAuthBodySchema
>;
export type StartToolboxMcpOAuthResponse = z.infer<
  typeof startToolboxMcpOAuthResponseSchema
>;
