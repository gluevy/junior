import { useState } from "react";
import type {
  ToolboxMcpConnection,
  ToolboxPreset,
} from "@sentry/junior/api/schema";

import { InlineError } from "../../components/InlineError";
import { SearchInput } from "../../components/SearchInput";
import { StatusChip } from "../../components/StatusChip";
import { AnchorHeading } from "../../components/layout/AnchorHeading";
import { Card } from "../../components/layout/Card";
import { Button } from "../../components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "../../components/ui/toggle-group";
import {
  EMPTY_MCP_DRAFT,
  McpConnectionForm,
  draftFromConnection,
  draftFromPreset,
  type McpDraft,
} from "./McpConnectionForm";
import {
  ToolboxTag,
  toolboxHeadingClass,
  toolboxRowClass,
} from "./toolboxParts";
import {
  toolboxErrorMessage,
  useDeleteMcpConnection,
  useUpsertMcpConnection,
} from "./toolboxQueries";

const ALL = "all";

/** The status of a saved server. OAuth servers cannot sign in yet. */
function connectionChip(connection: ToolboxMcpConnection) {
  if (!connection.enabled) {
    return { label: "Disabled", tone: "neutral" } as const;
  }
  if (connection.authMode === "oauth") {
    return { label: "Saved (OAuth pending)", tone: "warning" } as const;
  }
  return { label: "Enabled", tone: "success" } as const;
}

function presetMatches(
  preset: ToolboxPreset,
  search: string,
  category: string,
) {
  const needle = search.trim().toLowerCase();
  return (
    (category === ALL || preset.category === category) &&
    (!needle ||
      preset.title.toLowerCase().includes(needle) ||
      preset.description.toLowerCase().includes(needle))
  );
}

/**
 * Add Remote MCP servers from the curated catalog or by URL, and manage the
 * servers this deployment already has.
 */
export function McpPresetsSection(props: {
  connections: ToolboxMcpConnection[];
  presets: readonly ToolboxPreset[];
}) {
  const [draft, setDraft] = useState<McpDraft>();
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState(ALL);
  const categories = [...new Set(props.presets.map((p) => p.category))].sort();
  const shown = props.presets.filter((preset) =>
    presetMatches(preset, search, category),
  );
  const form = draft ? (
    <McpConnectionForm
      draft={draft}
      key={draft.id ?? draft.preset?.key ?? "custom"}
      onDone={() => setDraft(undefined)}
    />
  ) : null;

  return (
    <Card as="section" padding="md">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <AnchorHeading
          anchor="mcp-catalog"
          className={toolboxHeadingClass}
          title="Remote MCP servers"
        />
        <Button onClick={() => setDraft(EMPTY_MCP_DRAFT)} variant="outline">
          Add custom Remote MCP
        </Button>
      </div>
      <p className="mt-1 mb-4 text-sm text-dashboard-text-muted">
        Give the agent tools from any Remote MCP server.
      </p>
      <div className="grid gap-4">
        {draft && !draft.preset && !draft.id ? form : null}
        {props.connections.length > 0 ? (
          <div className="grid gap-2">
            {props.connections.map((connection) =>
              draft?.id === connection.id ? (
                <div key={connection.id}>{form}</div>
              ) : (
                <SavedConnectionRow
                  connection={connection}
                  key={connection.id}
                  onEdit={() =>
                    setDraft(draftFromConnection(connection, props.presets))
                  }
                />
              ),
            )}
          </div>
        ) : null}
        <SearchInput
          label="Filter catalog"
          onChange={setSearch}
          placeholder="Filter catalog"
          value={search}
        />
        <ToggleGroup
          aria-label="Category"
          className="flex-wrap"
          onValueChange={(value) => setCategory(value[0] ?? ALL)}
          value={[category]}
        >
          {[ALL, ...categories].map((value) => (
            <ToggleGroupItem className="capitalize" key={value} value={value}>
              {value}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <div className="grid gap-2 sm:grid-cols-2">
          {shown.map((preset) =>
            draft?.preset?.key === preset.key && !draft.id ? (
              <div className="sm:col-span-2" key={preset.key}>
                {form}
              </div>
            ) : (
              <button
                className={`${toolboxRowClass} cursor-pointer bg-transparent text-left transition-colors hover:bg-dashboard-fill-soft`}
                key={preset.key}
                onClick={() => setDraft(draftFromPreset(preset))}
                type="button"
              >
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-dashboard-text">
                    {preset.title}
                  </span>
                  <ToolboxTag>{preset.category}</ToolboxTag>
                  {preset.authMode === "oauth" ? (
                    <ToolboxTag>OAuth</ToolboxTag>
                  ) : null}
                </span>
                <span className="text-xs text-dashboard-text-muted">
                  {preset.description}
                </span>
              </button>
            ),
          )}
          {shown.length === 0 ? (
            <p className="m-0 text-sm text-dashboard-text-muted">
              No server matches.
            </p>
          ) : null}
        </div>
      </div>
    </Card>
  );
}

function SavedConnectionRow(props: {
  connection: ToolboxMcpConnection;
  onEdit(): void;
}) {
  const { connection } = props;
  const upsert = useUpsertMcpConnection();
  const remove = useDeleteMcpConnection();
  const busy = upsert.isPending || remove.isPending;
  const error = upsert.error ?? remove.error;
  const chip = connectionChip(connection);
  return (
    <div className={toolboxRowClass}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid min-w-0 flex-1 gap-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-dashboard-text">
              {connection.title}
            </span>
            <StatusChip size="compact" tone={chip.tone}>
              {chip.label}
            </StatusChip>
            <ToolboxTag>{connection.authMode}</ToolboxTag>
          </span>
          <span className="break-all font-mono text-xs text-dashboard-text-muted">
            {connection.url}
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={busy}
            onClick={() =>
              upsert.mutate({
                id: connection.id,
                presetKey: connection.presetKey,
                title: connection.title,
                description: connection.description,
                url: connection.url,
                authMode: connection.authMode,
                enabled: !connection.enabled,
              })
            }
            variant="outline"
          >
            {connection.enabled ? "Disable" : "Enable"}
          </Button>
          <Button disabled={busy} onClick={props.onEdit} variant="outline">
            Edit
          </Button>
          <Button
            disabled={busy}
            onClick={() => remove.mutate(connection.id)}
            variant="destructive"
          >
            Remove
          </Button>
        </div>
      </div>
      {error ? (
        <InlineError>
          {toolboxErrorMessage(error, "Could not update the server.")}
        </InlineError>
      ) : null}
    </div>
  );
}
