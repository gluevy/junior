import { useEffect, useState } from "react";
import { Link } from "react-router";
import type {
  CreateGitHubWorkspacesResponse,
  GitHubInstallationRepo,
} from "@sentry/junior/api/schema";

import { InlineError } from "../../components/InlineError";
import { SearchInput } from "../../components/SearchInput";
import { StatusChip } from "../../components/StatusChip";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { NAV_PAGES } from "../../navPages";
import { dashboardInlineLinkClass } from "../../styles";
import { ToolboxTag, toolboxRowClass } from "./toolboxParts";
import {
  toolboxErrorMessage,
  useCreateGitHubWorkspaces,
  useGitHubRepositories,
} from "./toolboxQueries";

function matches(repo: GitHubInstallationRepo, search: string): boolean {
  const needle = search.trim().toLowerCase();
  if (!needle) return true;
  return (
    repo.fullName.toLowerCase().includes(needle) ||
    (repo.description?.toLowerCase().includes(needle) ?? false)
  );
}

/**
 * Keep only selections that the latest list still offers: a repository the
 * installation lost, or one a Workspace now has, drops out. One that the
 * text filter only hides stays selected.
 */
function reconcileSelection(
  selected: ReadonlySet<string>,
  listed: readonly GitHubInstallationRepo[],
): ReadonlySet<string> {
  const eligible = new Set(
    listed.filter((repo) => !repo.workspaceId).map((repo) => repo.fullName),
  );
  const kept = [...selected].filter((fullName) => eligible.has(fullName));
  return kept.length === selected.size ? selected : new Set(kept);
}

/** Pick installation repositories and create a Workspace for each. */
export function GitHubRepositoryPicker() {
  const repositories = useGitHubRepositories(true);
  const create = useCreateGitHubWorkspaces();
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [result, setResult] = useState<CreateGitHubWorkspacesResponse>();

  const listed = repositories.data?.repositories;
  useEffect(() => {
    if (listed) setSelected((current) => reconcileSelection(current, listed));
  }, [listed]);
  const shown = (listed ?? []).filter((repo) => matches(repo, search));
  const toggle = (fullName: string, checked: boolean) => {
    const next = new Set(selected);
    if (checked) next.add(fullName);
    else next.delete(fullName);
    setSelected(next);
  };

  return (
    <div className={toolboxRowClass}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0 text-sm font-medium text-dashboard-text">
          Organization repositories → Workspaces
        </h3>
        <Button
          disabled={repositories.isFetching}
          onClick={() => void repositories.refetch()}
          variant="outline"
        >
          {repositories.isFetching ? "Refreshing…" : "Refresh"}
        </Button>
      </div>
      {repositories.isError ? (
        <InlineError>
          {toolboxErrorMessage(
            repositories.error,
            "Could not list repositories.",
          )}
        </InlineError>
      ) : repositories.isPending ? (
        <p className="m-0 text-sm text-dashboard-text-muted">
          Loading repositories…
        </p>
      ) : (
        <>
          <SearchInput
            label="Filter repositories"
            onChange={setSearch}
            placeholder="Filter repositories"
            value={search}
          />
          <ul className="m-0 grid max-h-80 list-none gap-1 overflow-y-auto p-0">
            {shown.map((repo) => {
              const id = `toolbox-repo-${repo.id}`;
              const added = Boolean(repo.workspaceId);
              return (
                <li className="flex items-start gap-2.5 py-1" key={repo.id}>
                  <Checkbox
                    checked={added || selected.has(repo.fullName)}
                    className="mt-0.5"
                    disabled={added || create.isPending}
                    id={id}
                    onCheckedChange={(next) => toggle(repo.fullName, next)}
                  />
                  <label className="grid min-w-0 flex-1 gap-0.5" htmlFor={id}>
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm text-dashboard-text">
                        {repo.fullName}
                      </span>
                      <ToolboxTag>
                        {repo.private ? "Private" : "Public"}
                      </ToolboxTag>
                      {repo.archived ? <ToolboxTag>Archived</ToolboxTag> : null}
                      {repo.workspaceName ? (
                        <StatusChip size="compact" tone="success">
                          Workspace: {repo.workspaceName}
                        </StatusChip>
                      ) : null}
                    </span>
                    {repo.description ? (
                      <span className="text-xs text-dashboard-text-muted">
                        {repo.description}
                      </span>
                    ) : null}
                  </label>
                </li>
              );
            })}
            {shown.length === 0 ? (
              <li className="text-sm text-dashboard-text-muted">
                {listed?.length === 0
                  ? "The app cannot reach any repository yet."
                  : "No repository matches."}
              </li>
            ) : null}
          </ul>
          {repositories.data?.hasMore ? (
            <p className="m-0 text-xs text-dashboard-text-muted">
              Showing {repositories.data.repositories.length} of{" "}
              {repositories.data.totalCount} repositories. Add the rest from{" "}
              <Link
                className={dashboardInlineLinkClass}
                to={NAV_PAGES.workspaces.to}
              >
                {NAV_PAGES.workspaces.label}
              </Link>
              .
            </p>
          ) : null}
        </>
      )}
      {create.isError ? (
        <InlineError>
          {toolboxErrorMessage(create.error, "Could not create Workspaces.")}
        </InlineError>
      ) : null}
      {result ? <CreatedSummary result={result} /> : null}
      <div>
        <Button
          disabled={selected.size === 0 || create.isPending}
          onClick={() =>
            create.mutate(
              {
                repos: [...selected].map((fullName) => ({ fullName })),
              },
              {
                onSuccess: (created) => {
                  setResult(created);
                  setSelected(new Set());
                },
              },
            )
          }
        >
          Create Workspaces ({selected.size})
        </Button>
      </div>
    </div>
  );
}

function CreatedSummary(props: { result: CreateGitHubWorkspacesResponse }) {
  const { created, skipped } = props.result;
  return (
    <div className="grid gap-1 text-sm">
      {created.length > 0 ? (
        <p className="m-0 text-dashboard-text">
          Created {created.map((workspace) => workspace.name).join(", ")}.{" "}
          <Link
            className={dashboardInlineLinkClass}
            to={NAV_PAGES.workspaces.to}
          >
            Open {NAV_PAGES.workspaces.label}
          </Link>
        </p>
      ) : null}
      {skipped.map((skip) => (
        <p className="m-0 text-dashboard-text-muted" key={skip.repo}>
          Skipped <span className="font-mono">{skip.repo}</span>: {skip.reason}
        </p>
      ))}
    </div>
  );
}
