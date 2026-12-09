import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createGitHubWorkspacesResponseSchema,
  deleteToolboxMcpConnectionResponseSchema,
  disconnectToolboxProviderResponseSchema,
  githubInstallLinkResponseSchema,
  githubInstallationRepositoriesResponseSchema,
  startGitHubManifestResponseSchema,
  toolboxOverviewSchema,
  type ConfigureSentryBody,
  type CreateGitHubWorkspacesBody,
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
const overviewQueryKey = ["dashboard", "toolbox", "overview"] as const;
const repositoriesQueryKey = ["dashboard", "toolbox", "repositories"] as const;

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

/** Forget the GitHub App or the Sentry credentials that the Toolbox stored. */
export function useDisconnectToolboxProvider(provider: "github" | "sentry") {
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

/** Set (a string) or clear (`null`) Toolbox values for one plugin's env vars. */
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
