/**
 * List the repositories of the Toolbox GitHub App installation and turn them
 * into Workspaces.
 */
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import type { Workspace } from "@/workspaces/types";
import {
  createWorkspace,
  listWorkspaces,
  WorkspaceValidationError,
} from "@/workspaces/store";
import { mapBounded } from "@/fan-out";
import {
  createGitHubInstallationToken,
  githubRequest,
  requireGitHubAppCredentials,
} from "./github-api";
import { ToolboxSetupError } from "./store";

const GITHUB_PROVIDER = "github";
const MAX_WORKSPACE_NAME_LENGTH = 64;
const REPOS_PER_PAGE = 100;
/** Pages of installation repositories that one listing reads. */
const MAX_REPO_PAGES = 3;

type WorkspaceApp = Pick<
  AppContext,
  | "catalog"
  | "config"
  | "plugins"
  | "sandboxProvider"
  | "sql"
  | "state"
  | "toolbox"
>;

const repositorySchema = z.object({ full_name: z.string() });
const installationRepositoriesSchema = z.object({
  total_count: z.number(),
  repositories: z.array(
    z.object({
      id: z.number(),
      name: z.string(),
      full_name: z.string(),
      private: z.boolean(),
      description: z.string().nullable().optional(),
      default_branch: z.string().optional(),
      html_url: z.string(),
      archived: z.boolean().optional(),
      pushed_at: z.string().nullable().optional(),
    }),
  ),
});

/** One installation repository, with the Workspace that already has it. */
export interface ToolboxGitHubRepository {
  id: number;
  name: string;
  fullName: string;
  private: boolean;
  description?: string;
  defaultBranch?: string;
  htmlUrl: string;
  archived: boolean;
  pushedAt?: string;
  workspaceId?: string;
  workspaceName?: string;
}

function workspaceByRepo(workspaces: Workspace[]): Map<string, Workspace> {
  const byRepo = new Map<string, Workspace>();
  for (const workspace of workspaces) {
    for (const repo of workspace.repos) {
      if (repo.provider !== GITHUB_PROVIDER) continue;
      const key = repo.repo.toLowerCase();
      if (!byRepo.has(key)) byRepo.set(key, workspace);
    }
  }
  return byRepo;
}

async function installationToken(app: WorkspaceApp): Promise<string> {
  const credentials = await requireGitHubAppCredentials(app, {
    installation: true,
  });
  return await createGitHubInstallationToken(
    credentials,
    credentials.installationId!,
  );
}

type ListedRepository = z.infer<
  typeof installationRepositoriesSchema
>["repositories"][number];

/** Read up to `MAX_REPO_PAGES` pages of the installation's repositories. */
async function listInstallationRepos(token: string): Promise<{
  totalCount: number;
  repositories: ListedRepository[];
}> {
  const page = (number: number) =>
    githubRequest(
      `/installation/repositories?per_page=${REPOS_PER_PAGE}&page=${number}`,
      installationRepositoriesSchema,
      { token },
    );
  const first = await page(1);
  const pages = Math.min(
    MAX_REPO_PAGES,
    Math.ceil(first.total_count / REPOS_PER_PAGE),
  );
  const rest = await mapBounded(
    Array.from({ length: Math.max(0, pages - 1) }, (_, index) => index + 2),
    page,
  );
  return {
    totalCount: first.total_count,
    repositories: [first, ...rest].flatMap((entry) => entry.repositories),
  };
}

/**
 * List up to 300 repositories that the App installation can reach, each
 * with its Workspace when one already includes it. `hasMore` reports that
 * the installation reaches more than the list shows.
 */
export async function listGitHubInstallationRepositories(
  app: WorkspaceApp,
): Promise<{
  totalCount: number;
  hasMore: boolean;
  repositories: ToolboxGitHubRepository[];
}> {
  const token = await installationToken(app);
  const [listed, workspaces] = await Promise.all([
    listInstallationRepos(token),
    listWorkspaces(app.sql.db()),
  ]);
  const byRepo = workspaceByRepo(workspaces);
  return {
    totalCount: listed.totalCount,
    hasMore: listed.totalCount > listed.repositories.length,
    repositories: listed.repositories.map((repo) => {
      const workspace = byRepo.get(repo.full_name.toLowerCase());
      return {
        id: repo.id,
        name: repo.name,
        fullName: repo.full_name,
        private: repo.private,
        description: repo.description ?? undefined,
        defaultBranch: repo.default_branch,
        htmlUrl: repo.html_url,
        archived: repo.archived ?? false,
        pushedAt: repo.pushed_at ?? undefined,
        workspaceId: workspace?.id,
        workspaceName: workspace?.name,
      };
    }),
  };
}

/**
 * Return the lowercased names of the `repos` that the installation reaches:
 * from the listing, else with one lookup each when the listing is cut off.
 */
async function reachableRepos(
  token: string,
  repos: readonly string[],
): Promise<Set<string>> {
  const listed = await listInstallationRepos(token);
  const reachable = new Set(
    listed.repositories.map((repo) => repo.full_name.toLowerCase()),
  );
  if (listed.totalCount <= listed.repositories.length) return reachable;
  const unlisted = repos.filter((repo) => !reachable.has(repo.toLowerCase()));
  const found = await mapBounded(unlisted, async (repo) => {
    const [owner = "", name = ""] = repo.split("/");
    try {
      const fetched = await githubRequest(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
        repositorySchema,
        { token },
      );
      return fetched.full_name.toLowerCase();
    } catch (error) {
      if (error instanceof ToolboxSetupError && error.status === 404) {
        return undefined;
      }
      throw error;
    }
  });
  for (const repo of found) if (repo) reachable.add(repo);
  return reachable;
}

/** Turn a repository name into a valid Workspace name. */
export function workspaceNameFromRepo(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[^a-z]+/, "")
    .replace(/[-_]+$/, "");
  return (cleaned || "repo").slice(0, MAX_WORKSPACE_NAME_LENGTH);
}

function uniqueName(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const tail = `-${suffix}`;
    const candidate = `${base.slice(0, MAX_WORKSPACE_NAME_LENGTH - tail.length)}${tail}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * Create one Workspace per repository. Repositories that a Workspace already
 * includes are skipped. Names come from the repository and get a numeric
 * suffix when taken.
 */
export async function createWorkspacesFromGitHubRepos(
  app: WorkspaceApp,
  repos: Array<{ fullName: string; name?: string; setupScript?: string }>,
): Promise<{
  created: Array<{ id: string; name: string; repo: string }>;
  skipped: Array<{ repo: string; reason: string; workspaceName?: string }>;
}> {
  const token = await installationToken(app);
  const [workspaces, reachable] = await Promise.all([
    listWorkspaces(app.sql.db()),
    reachableRepos(
      token,
      repos.map((entry) => entry.fullName.trim()),
    ),
  ]);
  const byRepo = workspaceByRepo(workspaces);
  const taken = new Set(workspaces.map((workspace) => workspace.name));
  const created: Array<{ id: string; name: string; repo: string }> = [];
  const skipped: Array<{
    repo: string;
    reason: string;
    workspaceName?: string;
  }> = [];
  const seen = new Set<string>();

  for (const entry of repos) {
    const repo = entry.fullName.trim();
    const key = repo.toLowerCase();
    if (seen.has(key)) {
      skipped.push({ repo, reason: "duplicate" });
      continue;
    }
    seen.add(key);
    if (!reachable.has(key)) {
      skipped.push({ repo, reason: "not_in_installation" });
      continue;
    }
    const existing = byRepo.get(key);
    if (existing) {
      skipped.push({
        repo,
        reason: "already_in_workspace",
        workspaceName: existing.name,
      });
      continue;
    }
    const repoName = repo.split("/")[1] ?? repo;
    const name = uniqueName(
      workspaceNameFromRepo(entry.name?.trim() || repoName),
      taken,
    );
    try {
      // One at a time, so each new name sees the names taken before it.
      // oxlint-disable-next-line no-await-in-loop -- Names depend on order.
      const workspace = await createWorkspace(app, {
        name,
        setupScript: entry.setupScript,
        repos: [{ provider: GITHUB_PROVIDER, repo }],
      });
      taken.add(workspace.name);
      created.push({ id: workspace.id, name: workspace.name, repo });
    } catch (error) {
      if (!(error instanceof WorkspaceValidationError)) throw error;
      skipped.push({ repo, reason: error.message });
    }
  }
  if (created.length === 0 && skipped.length === 0) {
    throw new ToolboxSetupError("Choose at least one repository.");
  }
  return { created, skipped };
}
