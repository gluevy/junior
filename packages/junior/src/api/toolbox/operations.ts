/** Admin operations of the Toolbox: connect Slack, GitHub, Sentry, tools. */
import * as z from "zod";
import { logInfo } from "@/chat/logging";
import {
  GITHUB_APP_ENV_VARS,
  startGitHubAppInstall,
  startGitHubAppManifest,
} from "@/toolbox/github-manifest";
import {
  createWorkspacesFromGitHubRepos,
  listGitHubInstallationRepositories,
} from "@/toolbox/github-repos";
import { setPluginEnabled } from "@/toolbox/plugin-enablement";
import {
  deleteToolboxGitHubApp,
  deleteToolboxSentryApp,
  readToolboxGitHubApp,
} from "@/toolbox/records";
import { buildToolboxOverview, pluginEnvVarNames } from "@/toolbox/report";
import {
  configureSentryIntegration,
  SENTRY_ENV_VARS,
} from "@/toolbox/sentry-setup";
import {
  connectSentryTelemetryProject,
  listSentryTelemetryProjects,
} from "@/toolbox/sentry-telemetry-setup";
import { setPluginEnvOverrides } from "@/toolbox/store";
import {
  defineOperation,
  readAnnotations,
  writeAnnotations,
  type OperationAnnotations,
  type SignedInOperation,
} from "../operation";
import { throwApiError } from "../http";
import {
  configureSentryBodySchema,
  connectSentryTelemetryBodySchema,
  createGitHubWorkspacesBodySchema,
  createGitHubWorkspacesResponseSchema,
  disconnectToolboxProviderResponseSchema,
  githubInstallLinkResponseSchema,
  githubInstallationRepositoriesResponseSchema,
  sentryTelemetryProjectsResponseSchema,
  startGitHubManifestBodySchema,
  startGitHubManifestResponseSchema,
  toolboxOverviewQuerySchema,
  toolboxOverviewSchema,
  updatePluginEnabledBodySchema,
  updatePluginEnvBodySchema,
} from "../schema/toolbox";
import { assertAdmin } from "../viewer";
import { toolboxMcpOperations } from "./mcp-operations";
import { toolboxSlackOperations } from "./slack-operations";
import { toolboxVercelOperations } from "./vercel-operations";
import {
  resolveToolboxOrigin,
  toolboxOverviewAfterWrite,
  toolboxStep,
} from "./setup-step";

const disconnectAnnotations: OperationAnnotations = {
  destructiveHint: true,
  idempotentHint: true,
  readOnlyHint: false,
};

/** Read the Toolbox overview and setup checklist. */
export const getToolboxOverviewOperation = defineOperation({
  name: "getToolboxOverview",
  description:
    "Show what this deployment has connected: Slack app, model, GitHub App, Sentry, plugins, and Remote MCP servers.",
  input: toolboxOverviewQuerySchema,
  output: toolboxOverviewSchema,
  annotations: readAnnotations,
  run: async (viewer, { origin }, { app }) => {
    assertAdmin(viewer);
    return await toolboxStep(() =>
      buildToolboxOverview(app, resolveToolboxOrigin(app, origin)),
    );
  },
  api: { method: "GET", path: "/api/toolbox" },
});

/** Start the GitHub App manifest flow. */
export const startToolboxGitHubManifestOperation = defineOperation({
  name: "startToolboxGitHubManifest",
  description:
    "Build the GitHub App manifest form that creates this deployment's GitHub App.",
  input: startGitHubManifestBodySchema,
  output: startGitHubManifestResponseSchema,
  annotations: writeAnnotations,
  run: async (viewer, { org, appName, origin }, { app }) => {
    assertAdmin(viewer);
    return await toolboxStep(() =>
      startGitHubAppManifest(app, {
        origin: resolveToolboxOrigin(app, origin),
        org,
        appName,
        startedBy: viewer.email,
      }),
    );
  },
  api: { method: "POST", path: "/api/toolbox/github/manifest/start" },
});

/** Start an installation of the connected GitHub App. */
export const startToolboxGitHubInstallOperation = defineOperation({
  name: "startToolboxGitHubInstall",
  description:
    "Build a one-time GitHub link that installs this deployment's GitHub App on an account.",
  input: z.object({}),
  output: githubInstallLinkResponseSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: async (viewer, _input, { app }) => {
    assertAdmin(viewer);
    return await toolboxStep(async () => {
      const { installUrl } = await startGitHubAppInstall(app, {
        startedBy: viewer.email,
      });
      return { installUrl };
    });
  },
  api: { method: "POST", path: "/api/toolbox/github/install-link" },
});

/** List the repositories of the GitHub App installation. */
export const listToolboxGitHubRepositoriesOperation = defineOperation({
  name: "listToolboxGitHubRepositories",
  description:
    "List the repositories that the Toolbox GitHub App installation can reach.",
  input: z.object({}),
  output: githubInstallationRepositoriesResponseSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) => {
    assertAdmin(viewer);
    return await toolboxStep(async () => {
      const [listed, meta] = await Promise.all([
        listGitHubInstallationRepositories(app),
        readToolboxGitHubApp(app),
      ]);
      const installationId =
        app.config.pluginEnv["GITHUB_INSTALLATION_ID"]?.trim() || undefined;
      return {
        repositories: listed.repositories,
        totalCount: listed.totalCount,
        hasMore: listed.hasMore,
        accountLogin: meta?.accountLogin,
        installationId,
      };
    });
  },
  api: { method: "GET", path: "/api/toolbox/github/repositories" },
});

/** Create one Workspace per chosen repository. */
export const createToolboxGitHubWorkspacesOperation = defineOperation({
  name: "createToolboxGitHubWorkspaces",
  description:
    "Create a Workspace for each chosen GitHub repository that no Workspace includes yet.",
  input: createGitHubWorkspacesBodySchema,
  output: createGitHubWorkspacesResponseSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: async (viewer, { repos }, { app }) => {
    assertAdmin(viewer);
    const result = await toolboxStep(() =>
      createWorkspacesFromGitHubRepos(app, repos),
    );
    logInfo("dashboard.toolbox.workspaces_created", {
      "app.toolbox.created_count": result.created.length,
      "app.toolbox.skipped_count": result.skipped.length,
    });
    return result;
  },
  api: { method: "POST", path: "/api/toolbox/github/workspaces" },
});

/** Forget the GitHub App that the Toolbox connected. */
export const disconnectToolboxGitHubOperation = defineOperation({
  name: "disconnectToolboxGitHub",
  description:
    "Remove the GitHub App credentials and metadata that the Toolbox stored. Deployment env vars stay.",
  input: z.object({}),
  output: disconnectToolboxProviderResponseSchema,
  annotations: disconnectAnnotations,
  run: async (viewer, _input, { app }) => {
    assertAdmin(viewer);
    await toolboxStep(async () => {
      await setPluginEnvOverrides(
        app,
        Object.fromEntries(GITHUB_APP_ENV_VARS.map((name) => [name, null])),
      );
      await deleteToolboxGitHubApp(app);
    });
    logInfo("dashboard.toolbox.disconnected", {
      "app.credential.provider": "github",
    });
    return { disconnected: true as const };
  },
  api: { method: "DELETE", path: "/api/toolbox/github" },
});

/** Verify and save the Sentry credentials that the Admin entered. */
export const configureToolboxSentryOperation = defineOperation({
  name: "configureToolboxSentry",
  description:
    "Check a Sentry read token live, then save the Sentry credentials for the Sentry plugin.",
  input: configureSentryBodySchema,
  output: toolboxOverviewSchema,
  annotations: writeAnnotations,
  run: async (viewer, { origin, ...input }, { app }) => {
    assertAdmin(viewer);
    const callbackOrigin = resolveToolboxOrigin(app, origin);
    return await toolboxStep(async () => {
      await configureSentryIntegration(app, {
        ...input,
        connectedBy: viewer.email,
      });
      logInfo("dashboard.toolbox.connected", {
        "app.credential.provider": "sentry",
      });
      return await toolboxOverviewAfterWrite(app, callbackOrigin);
    });
  },
  api: { method: "PUT", path: "/api/toolbox/sentry" },
});

/** List the projects that Junior's own telemetry can go to. */
export const listToolboxSentryProjectsOperation = defineOperation({
  name: "listToolboxSentryProjects",
  description:
    "List the projects in the connected Sentry org, to pick the one that receives this deployment's own telemetry.",
  input: z.object({}),
  output: sentryTelemetryProjectsResponseSchema,
  annotations: readAnnotations,
  run: async (viewer, _input, { app }) => {
    assertAdmin(viewer);
    return await toolboxStep(() => listSentryTelemetryProjects(app));
  },
  api: { method: "GET", path: "/api/toolbox/sentry/projects" },
});

/** Find and save the DSN of the project for Junior's own telemetry. */
export const connectToolboxSentryTelemetryOperation = defineOperation({
  name: "connectToolboxSentryTelemetry",
  description:
    "Read the public DSN of a Sentry project with the read token and save it as this deployment's telemetry project. With Vercel access, also set SENTRY_DSN and SENTRY_ORG_SLUG on the Vercel project and redeploy.",
  input: connectSentryTelemetryBodySchema,
  output: toolboxOverviewSchema,
  annotations: writeAnnotations,
  run: async (viewer, { origin, projectSlug }, { app }) => {
    assertAdmin(viewer);
    const callbackOrigin = resolveToolboxOrigin(app, origin);
    return await toolboxStep(async () => {
      await connectSentryTelemetryProject(app, {
        projectSlug,
        connectedBy: viewer.email,
      });
      logInfo("dashboard.toolbox.sentry_telemetry_connected", {});
      return await toolboxOverviewAfterWrite(app, callbackOrigin);
    });
  },
  api: { method: "PUT", path: "/api/toolbox/sentry/telemetry" },
});

/** Forget the Sentry credentials that the Toolbox stored. */
export const disconnectToolboxSentryOperation = defineOperation({
  name: "disconnectToolboxSentry",
  description:
    "Remove the Sentry credentials and metadata that the Toolbox stored. Deployment env vars stay.",
  input: z.object({}),
  output: disconnectToolboxProviderResponseSchema,
  annotations: disconnectAnnotations,
  run: async (viewer, _input, { app }) => {
    assertAdmin(viewer);
    await toolboxStep(async () => {
      await setPluginEnvOverrides(
        app,
        Object.fromEntries(SENTRY_ENV_VARS.map((name) => [name, null])),
      );
      await deleteToolboxSentryApp(app);
    });
    logInfo("dashboard.toolbox.disconnected", {
      "app.credential.provider": "sentry",
    });
    return { disconnected: true as const };
  },
  api: { method: "DELETE", path: "/api/toolbox/sentry" },
});

/** Set or clear env vars that one installed plugin's manifest declares. */
export const updateToolboxPluginEnvOperation = defineOperation({
  name: "updateToolboxPluginEnv",
  description:
    "Set or clear Toolbox values for env vars that an installed plugin declares. A cleared value falls back to the deployment env.",
  input: updatePluginEnvBodySchema,
  output: toolboxOverviewSchema,
  annotations: writeAnnotations,
  run: async (viewer, { plugin, values, origin }, { app }) => {
    assertAdmin(viewer);
    const definition = app.catalog.getDefinition(plugin);
    if (!definition) throwApiError(404, "Plugin not found.");
    const declared = new Set(pluginEnvVarNames(definition.manifest));
    const undeclared = Object.keys(values).filter(
      (name) => !declared.has(name),
    );
    if (undeclared.length > 0) {
      throwApiError(
        400,
        `${definition.manifest.displayName} does not declare ${undeclared.join(", ")}.`,
      );
    }
    const callbackOrigin = resolveToolboxOrigin(app, origin);
    return await toolboxStep(async () => {
      await setPluginEnvOverrides(app, values, { allowedNames: declared });
      // Saving at least one credential enables the plugin automatically.
      const savedAny = Object.values(values).some(
        (value) => value !== null && value.trim() !== "",
      );
      if (savedAny) {
        await setPluginEnabled(app, plugin, true);
      }
      logInfo("dashboard.toolbox.plugin_env_updated", {
        "app.plugin.name": plugin,
        "app.toolbox.env_count": Object.keys(values).length,
      });
      return await toolboxOverviewAfterWrite(app, callbackOrigin);
    });
  },
  api: { method: "PUT", path: "/api/toolbox/plugins/:plugin/env" },
});

/** Enable or disable one installed plugin for agent turns and runtime hooks. */
export const setToolboxPluginEnabledOperation = defineOperation({
  name: "setToolboxPluginEnabled",
  description:
    "Enable or disable an installed plugin for this deployment. Saved credentials stay when a plugin is disabled.",
  input: updatePluginEnabledBodySchema,
  output: toolboxOverviewSchema,
  annotations: writeAnnotations,
  run: async (viewer, { plugin, enabled, origin }, { app }) => {
    assertAdmin(viewer);
    if (!app.catalog.getDefinition(plugin)) {
      throwApiError(404, "Plugin not found.");
    }
    const callbackOrigin = resolveToolboxOrigin(app, origin);
    return await toolboxStep(async () => {
      await setPluginEnabled(app, plugin, enabled);
      logInfo("dashboard.toolbox.plugin_enabled_updated", {
        "app.plugin.name": plugin,
        "app.toolbox.plugin_enabled": enabled,
      });
      return await toolboxOverviewAfterWrite(app, callbackOrigin);
    });
  },
  api: { method: "PUT", path: "/api/toolbox/plugins/:plugin/enabled" },
});

/** Every Admin operation of the Toolbox. */
export const toolboxOperations: readonly SignedInOperation[] = [
  getToolboxOverviewOperation,
  startToolboxGitHubManifestOperation,
  startToolboxGitHubInstallOperation,
  listToolboxGitHubRepositoriesOperation,
  createToolboxGitHubWorkspacesOperation,
  disconnectToolboxGitHubOperation,
  configureToolboxSentryOperation,
  listToolboxSentryProjectsOperation,
  connectToolboxSentryTelemetryOperation,
  disconnectToolboxSentryOperation,
  updateToolboxPluginEnvOperation,
  setToolboxPluginEnabledOperation,
  ...toolboxSlackOperations,
  ...toolboxMcpOperations,
  ...toolboxVercelOperations,
];
