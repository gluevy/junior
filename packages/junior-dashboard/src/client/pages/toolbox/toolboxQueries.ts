import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createGitHubWorkspacesResponseSchema,
  deleteToolboxMcpConnectionResponseSchema,
  disconnectToolboxProviderResponseSchema,
  githubInstallLinkResponseSchema,
  githubInstallationRepositoriesResponseSchema,
  sentryTelemetryProjectsResponseSchema,
  startGitHubManifestResponseSchema,
  startToolboxMcpOAuthResponseSchema,
  toolboxOverviewSchema,
  verifySlackResponseSchema,
  type ConfigureSentryBody,
  type CreateGitHubWorkspacesBody,
  type SaveSlackBody,
  type ToolboxOverview,
  type UpsertToolboxMcpConnectionBody,
} from "@sentry/junior/api/schema";

import {
  DashboardApiError,
  del,
  fetchDashboardJson,
  post,
  put,
} from "../../http";
import { workspacesQueryKey } from "../system/workspaceQueries";

const PATH = "/api/toolbox";
export const overviewQueryKey = ["dashboard", "toolbox", "overview"] as const;
const repositoriesQueryKey = ["dashboard", "toolbox", "repositories"] as const;
const sentryProjectsQueryKey = [
  "dashboard",
  "toolbox",
  "sentry-projects",
] as const;

/**
 * The dashboard origin, so the server can build callback URLs for a local or
 * preview deployment. The server uses it only when it names this deployment.
 */
function dashboardOrigin(): string {
  return window.location.origin;
}

/** The server's reason for a failed Toolbox request, or `fallback`. */
export function toolboxErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof DashboardApiError && error.apiError) {
    return error.apiError;
  }
  return fallback;
}

/** Read what this deployment has connected. */
export function useToolboxOverview() {
  return useQuery({
    queryKey: overviewQueryKey,
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        toolboxOverviewSchema,
        `${PATH}?origin=${encodeURIComponent(dashboardOrigin())}`,
        signal,
      ),
    retry: false,
  });
}

/** Keep the overview that a write returned, or read it again. */
function useOverviewUpdate() {
  const queryClient = useQueryClient();
  return {
    set: (overview: ToolboxOverview) =>
      queryClient.setQueryData(overviewQueryKey, overview),
    refresh: () =>
      queryClient.invalidateQueries({
        queryKey: overviewQueryKey,
        exact: true,
      }),
  };
}

/**
 * Send the GitHub App manifest to GitHub. GitHub accepts the manifest only
 * as a top-level form POST, so this submits a real form instead of `fetch`.
 */
function submitGitHubManifestForm(actionUrl: string, manifestJson: string) {
  const form = document.createElement("form");
  form.method = "POST";
  form.action = actionUrl;
  form.style.display = "none";
  const field = document.createElement("input");
  field.type = "hidden";
  field.name = "manifest";
  field.value = manifestJson;
  form.append(field);
  document.body.append(form);
  try {
    form.submit();
  } finally {
    // The navigation already holds the form data.
    form.remove();
  }
}

/** Start the GitHub App manifest flow and go to GitHub. */
export function useStartGitHubManifest() {
  return useMutation({
    mutationFn: (input: { org?: string; appName?: string }) =>
      post(startGitHubManifestResponseSchema, `${PATH}/github/manifest/start`, {
        ...input,
        origin: dashboardOrigin(),
      }),
    onSuccess: (started) =>
      submitGitHubManifestForm(started.actionUrl, started.manifestJson),
  });
}

/**
 * Get a one-time install link for the connected GitHub App and go to it.
 * Its `state` proves on return that this Admin started the install.
 */
export function useStartGitHubInstall() {
  return useMutation({
    mutationFn: () =>
      post(githubInstallLinkResponseSchema, `${PATH}/github/install-link`, {}),
    onSuccess: ({ installUrl }) => window.location.assign(installUrl),
  });
}

/** List the repositories that the GitHub App installation can reach. */
export function useGitHubRepositories(enabled: boolean) {
  return useQuery({
    enabled,
    queryKey: repositoriesQueryKey,
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        githubInstallationRepositoriesResponseSchema,
        `${PATH}/github/repositories`,
        signal,
      ),
    retry: false,
  });
}

/** Create one Workspace per chosen repository. */
export function useCreateGitHubWorkspaces() {
  const queryClient = useQueryClient();
  const overview = useOverviewUpdate();
  return useMutation({
    mutationFn: (body: CreateGitHubWorkspacesBody) =>
      post(
        createGitHubWorkspacesResponseSchema,
        `${PATH}/github/workspaces`,
        body,
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: repositoriesQueryKey,
        exact: true,
      });
      void queryClient.invalidateQueries({
        queryKey: workspacesQueryKey,
        exact: true,
      });
      void overview.refresh();
    },
  });
}

/** Forget the GitHub App, Slack, or Sentry values that the Toolbox stored. */
export function useDisconnectToolboxProvider(
  provider: "github" | "slack" | "sentry",
) {
  const queryClient = useQueryClient();
  const overview = useOverviewUpdate();
  return useMutation({
    mutationFn: () =>
      del(disconnectToolboxProviderResponseSchema, `${PATH}/${provider}`),
    onSuccess: () => {
      if (provider === "github") {
        queryClient.removeQueries({
          queryKey: repositoriesQueryKey,
          exact: true,
        });
      }
      void overview.refresh();
    },
  });
}

/** Verify a Sentry read token live and save the Sentry credentials. */
export function useConfigureSentry() {
  const overview = useOverviewUpdate();
  return useMutation({
    mutationFn: (body: Omit<ConfigureSentryBody, "origin">) =>
      put(toolboxOverviewSchema, `${PATH}/sentry`, {
        ...body,
        origin: dashboardOrigin(),
      }),
    onSuccess: overview.set,
  });
}

/** List the projects in the connected Sentry org. */
export function useSentryTelemetryProjects(enabled: boolean) {
  return useQuery({
    enabled,
    queryKey: sentryProjectsQueryKey,
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        sentryTelemetryProjectsResponseSchema,
        `${PATH}/sentry/projects`,
        signal,
      ),
    retry: false,
  });
}

/** Find and save the DSN of the project for Junior's own telemetry. */
export function useConnectSentryTelemetry() {
  const overview = useOverviewUpdate();
  return useMutation({
    mutationFn: (projectSlug: string) =>
      put(toolboxOverviewSchema, `${PATH}/sentry/telemetry`, {
        projectSlug,
        origin: dashboardOrigin(),
      }),
    onSuccess: (next) => {
      overview.set(next);
      // The page gets its browser DSN when it loads. Reload whenever the
      // saved DSN is new or changed so feedback and traces point at it.
      const savedDsn = next.sentry.telemetry.project?.dsn;
      if (savedDsn && window.__JUNIOR_DASHBOARD_SENTRY__?.dsn !== savedDsn) {
        window.location.reload();
      }
    },
  });
}

/** Check the Slack bot token live and save the Slack credentials. */
export function useSaveSlack() {
  const overview = useOverviewUpdate();
  return useMutation({
    mutationFn: (body: Omit<SaveSlackBody, "origin">) =>
      put(toolboxOverviewSchema, `${PATH}/slack`, {
        ...body,
        origin: dashboardOrigin(),
      }),
    onSuccess: overview.set,
  });
}

/** Check the Slack bot token that the deployment uses now. */
export function useVerifySlack() {
  return useMutation({
    mutationFn: () =>
      post(verifySlackResponseSchema, `${PATH}/slack/verify`, {}),
  });
}

/** Set (a string) or clear (`null`) Toolbox values of one plugin's env. */
export function useUpdatePluginEnv() {
  const overview = useOverviewUpdate();
  return useMutation({
    mutationFn: (input: {
      plugin: string;
      values: Record<string, string | null>;
    }) =>
      put(
        toolboxOverviewSchema,
        `${PATH}/plugins/${encodeURIComponent(input.plugin)}/env`,
        { ...input, origin: dashboardOrigin() },
      ),
    onSuccess: overview.set,
  });
}

/** Enable or disable one installed plugin. */
export function useSetPluginEnabled() {
  const queryClient = useQueryClient();
  const overview = useOverviewUpdate();
  return useMutation({
    mutationFn: (input: { plugin: string; enabled: boolean }) =>
      put(
        toolboxOverviewSchema,
        `${PATH}/plugins/${encodeURIComponent(input.plugin)}/enabled`,
        { ...input, origin: dashboardOrigin() },
      ),
    onSuccess: (data) => {
      overview.set(data);
      void queryClient.invalidateQueries({
        exact: true,
        queryKey: ["dashboard", "service-accounts"],
      });
    },
  });
}

/** Save a Remote MCP server, new or existing. */
export function useUpsertMcpConnection() {
  const overview = useOverviewUpdate();
  return useMutation({
    mutationFn: (body: Omit<UpsertToolboxMcpConnectionBody, "origin">) =>
      put(toolboxOverviewSchema, `${PATH}/mcp`, {
        ...body,
        origin: dashboardOrigin(),
      }),
    onSuccess: overview.set,
  });
}

/** Remove a Remote MCP server and its stored bearer token. */
export function useDeleteMcpConnection() {
  const overview = useOverviewUpdate();
  return useMutation({
    mutationFn: (id: string) =>
      del(
        deleteToolboxMcpConnectionResponseSchema,
        `${PATH}/mcp/${encodeURIComponent(id)}`,
      ),
    onSuccess: () => void overview.refresh(),
  });
}

/** Send the Admin's browser to a provider sign-in page. */
function goToSignIn({ authorizationUrl }: { authorizationUrl: string }) {
  window.location.assign(authorizationUrl);
}

/**
 * Open a loopback-fallback sign-in in a new tab, so the Admin stays here to
 * paste the URL.
 */
function openManualSignIn(authorizationUrl: string) {
  window.open(authorizationUrl, "_blank", "noopener,noreferrer");
}

/** Start the one-click OAuth sign-in of a saved OAuth server. */
function startMcpOAuth(id: string) {
  return post(
    startToolboxMcpOAuthResponseSchema,
    `${PATH}/mcp/${encodeURIComponent(id)}/oauth/start`,
    { origin: dashboardOrigin() },
  );
}

/**
 * Connect a saved OAuth Remote MCP server for the whole team: start its
 * sign-in and go to the provider (or open the loopback copy-URL flow).
 */
export function useStartMcpOAuth(
  onManualUrl?: (authorizationUrl: string) => void,
) {
  return useMutation({
    mutationFn: startMcpOAuth,
    onSuccess: (result) => {
      if (result.callbackMode === "manual_url" && onManualUrl) {
        openManualSignIn(result.authorizationUrl);
        onManualUrl(result.authorizationUrl);
        return;
      }
      goToSignIn(result);
    },
  });
}

/**
 * Save an OAuth Remote MCP server, then start its sign-in at once. The save
 * returns the id it saved, and `onSaved` gets it before the sign-in starts,
 * so a retry after a failed start updates that server instead of adding
 * another one.
 */
export function useSaveAndConnectMcp(
  onSaved: (id: string) => void,
  onManualUrl?: (started: { authorizationUrl: string; id: string }) => void,
) {
  const overview = useOverviewUpdate();
  return useMutation({
    mutationFn: async (
      body: Omit<UpsertToolboxMcpConnectionBody, "origin">,
    ) => {
      const saved = await put(toolboxOverviewSchema, `${PATH}/mcp`, {
        ...body,
        origin: dashboardOrigin(),
      });
      overview.set(saved);
      const id = saved.savedConnectionId;
      if (!id) throw new Error("The saved server was not found.");
      onSaved(id);
      const started = await startMcpOAuth(id);
      return { ...started, id };
    },
    onSuccess: (result) => {
      if (result.callbackMode === "manual_url" && onManualUrl) {
        openManualSignIn(result.authorizationUrl);
        onManualUrl({
          authorizationUrl: result.authorizationUrl,
          id: result.id,
        });
        return;
      }
      goToSignIn(result);
    },
  });
}

/** Finish a loopback Remote MCP OAuth sign-in from the pasted redirect URL. */
export function useCompleteMcpOAuth() {
  const overview = useOverviewUpdate();
  return useMutation({
    mutationFn: ({ id, redirectUrl }: { id: string; redirectUrl: string }) =>
      post(
        toolboxOverviewSchema,
        `${PATH}/mcp/${encodeURIComponent(id)}/oauth/complete`,
        { origin: dashboardOrigin(), redirectUrl },
      ),
    onSuccess: overview.set,
  });
}

/** Forget the OAuth grant of a saved server. The server stays saved. */
export function useDisconnectMcpOAuth() {
  const overview = useOverviewUpdate();
  return useMutation({
    mutationFn: (id: string) =>
      post(
        toolboxOverviewSchema,
        `${PATH}/mcp/${encodeURIComponent(id)}/oauth/disconnect`,
        { origin: dashboardOrigin() },
      ),
    onSuccess: overview.set,
  });
}

/** Add Sentry's hosted MCP server if needed and go to its sign-in. */
export function useStartSentryMcpOAuth() {
  return useMutation({
    mutationFn: () =>
      post(startToolboxMcpOAuthResponseSchema, `${PATH}/sentry/mcp/start`, {
        origin: dashboardOrigin(),
      }),
    onSuccess: goToSignIn,
  });
}
