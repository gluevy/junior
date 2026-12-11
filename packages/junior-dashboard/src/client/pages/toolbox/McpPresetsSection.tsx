import { useState } from "react";
import type {
  ToolboxMcpConnection,
  ToolboxPreset,
} from "@sentry/junior/api/schema";

import { InlineError } from "../../components/InlineError";
import { OutboundLink } from "../../components/OutboundLink";
import { SearchInput } from "../../components/SearchInput";
import { StatusChip } from "../../components/StatusChip";
import { Card } from "../../components/layout/Card";
import { Button } from "../../components/ui/button";
import { Field, FieldDescription, FieldLabel } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "../../components/ui/toggle-group";
import { dashboardInlineLinkClass } from "../../styles";
import {
  EMPTY_MCP_DRAFT,
  McpConnectionForm,
  draftFromConnection,
  draftFromPreset,
  type McpDraft,
} from "./McpConnectionForm";
import { ToolboxTag, toolboxInsetClass, toolboxRowClass } from "./toolboxParts";
import {
  toolboxErrorMessage,
  useCompleteMcpOAuth,
  useDeleteMcpConnection,
  useDisconnectMcpOAuth,
  useStartMcpOAuth,
  useUpsertMcpConnection,
} from "./toolboxQueries";

const ALL = "all";
/**
 * Sentry's hosted MCP server is managed in the Sentry section, so this list
 * skips it. Only its preset key marks it: a custom server may have its id.
 */
const SENTRY_MCP_KEY = "sentry-mcp";

/** The status of a saved server. An OAuth server needs an Admin sign-in. */
function connectionChip(connection: ToolboxMcpConnection) {
  if (!connection.enabled) {
    return { label: "Disabled", tone: "neutral" } as const;
  }
  if (connection.authMode === "oauth") {
    return connection.oauthConnected
      ? ({ label: "Connected", tone: "success" } as const)
      : ({ label: "Sign in needed", tone: "warning" } as const);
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
  const [manualAuth, setManualAuth] = useState<{
    authorizationUrl: string;
    connectionId: string;
  }>();
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState(ALL);
  const presets = props.presets.filter(
    (preset) => preset.key !== SENTRY_MCP_KEY,
  );
  const connections = props.connections.filter(
    (connection) => connection.presetKey !== SENTRY_MCP_KEY,
  );
  const categories = [...new Set(presets.map((p) => p.category))].sort();
  const shown = presets.filter((preset) =>
    presetMatches(preset, search, category),
  );
  const form = draft ? (
    <McpConnectionForm
      draft={draft}
      key={draft.id ?? draft.preset?.key ?? "custom"}
      onDone={() => setDraft(undefined)}
      onManualOAuth={({ authorizationUrl, id }) => {
        setDraft(undefined);
        setManualAuth({ authorizationUrl, connectionId: id });
      }}
    />
  ) : null;

  return (
    <Card padding="md">
      <div className="grid gap-4">
        {connections.length > 0 ? (
          <div className="grid gap-2">
            {connections.map((connection) =>
              draft?.id === connection.id ? (
                <div key={connection.id}>{form}</div>
              ) : (
                <SavedConnectionRow
                  connection={connection}
                  key={connection.id}
                  manualAuthorizationUrl={
                    manualAuth?.connectionId === connection.id
                      ? manualAuth.authorizationUrl
                      : undefined
                  }
                  onClearManualAuth={() => setManualAuth(undefined)}
                  onEdit={() => {
                    setManualAuth(undefined);
                    setDraft(draftFromConnection(connection, props.presets));
                  }}
                  onStartManualAuth={(authorizationUrl) =>
                    setManualAuth({
                      authorizationUrl,
                      connectionId: connection.id,
                    })
                  }
                />
              ),
            )}
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput
            className="min-w-48 flex-1"
            label="Filter catalog"
            onChange={setSearch}
            placeholder="Filter catalog"
            value={search}
          />
          <Button onClick={() => setDraft(EMPTY_MCP_DRAFT)} variant="outline">
            Add by URL
          </Button>
        </div>
        {draft && !draft.preset && !draft.id ? form : null}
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
  manualAuthorizationUrl?: string;
  onClearManualAuth(): void;
  onEdit(): void;
  onStartManualAuth(authorizationUrl: string): void;
}) {
  const { connection, manualAuthorizationUrl } = props;
  const upsert = useUpsertMcpConnection();
  const remove = useDeleteMcpConnection();
  const startOAuth = useStartMcpOAuth(props.onStartManualAuth);
  const completeOAuth = useCompleteMcpOAuth();
  const disconnectOAuth = useDisconnectMcpOAuth();
  // Stay busy while redirecting away; loopback manual mode stays on this page.
  const redirecting =
    startOAuth.isSuccess && startOAuth.data?.callbackMode !== "manual_url";
  const signingIn = startOAuth.isPending || redirecting;
  const busy =
    upsert.isPending ||
    remove.isPending ||
    signingIn ||
    completeOAuth.isPending ||
    disconnectOAuth.isPending;
  const error =
    upsert.error ?? remove.error ?? startOAuth.error ?? disconnectOAuth.error;
  const chip = connectionChip(connection);
  const oauth = connection.authMode === "oauth";
  // A disabled server gives the agent no tools, so it connects only once
  // enabled. Otherwise the sign-in would report tools that never come.
  const canConnect = oauth && connection.enabled;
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
          {oauth && connection.oauthConnected && connection.oauthConnectedBy ? (
            <span className="text-xs text-dashboard-text-muted">
              Connected by {connection.oauthConnectedBy}
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {canConnect && !connection.oauthConnected ? (
            <Button
              disabled={busy}
              onClick={() => startOAuth.mutate(connection.id)}
            >
              {signingIn ? "Opening sign-in…" : "Connect"}
            </Button>
          ) : null}
          {oauth && connection.oauthConnected ? (
            <>
              {canConnect ? (
                <Button
                  disabled={busy}
                  onClick={() => startOAuth.mutate(connection.id)}
                  variant="outline"
                >
                  {signingIn ? "Opening sign-in…" : "Reconnect"}
                </Button>
              ) : null}
              <Button
                disabled={busy}
                onClick={() => {
                  props.onClearManualAuth();
                  disconnectOAuth.mutate(connection.id);
                }}
                variant="outline"
              >
                Disconnect OAuth
              </Button>
            </>
          ) : null}
          <Button
            disabled={busy}
            onClick={() => {
              props.onClearManualAuth();
              upsert.mutate({
                id: connection.id,
                presetKey: connection.presetKey,
                title: connection.title,
                description: connection.description,
                url: connection.url,
                authMode: connection.authMode,
                enabled: !connection.enabled,
              });
            }}
            variant="outline"
          >
            {connection.enabled ? "Disable" : "Enable"}
          </Button>
          <Button disabled={busy} onClick={props.onEdit} variant="outline">
            Edit
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              props.onClearManualAuth();
              remove.mutate(connection.id);
            }}
            variant="destructive"
          >
            Remove
          </Button>
        </div>
      </div>
      {manualAuthorizationUrl ? (
        <ManualMcpOAuthPanel
          authorizationUrl={manualAuthorizationUrl}
          complete={completeOAuth}
          connectionId={connection.id}
          onDone={props.onClearManualAuth}
          title={connection.title}
        />
      ) : null}
      {error ? (
        <InlineError>
          {toolboxErrorMessage(error, "Could not update the server.")}
        </InlineError>
      ) : null}
    </div>
  );
}

function ManualMcpOAuthPanel(props: {
  authorizationUrl: string;
  complete: ReturnType<typeof useCompleteMcpOAuth>;
  connectionId: string;
  onDone(): void;
  title: string;
}) {
  const [redirectUrl, setRedirectUrl] = useState("");
  const { complete } = props;
  const fieldId = `toolbox-mcp-manual-oauth-${props.connectionId}`;

  return (
    <form
      className={toolboxInsetClass}
      onSubmit={(event) => {
        event.preventDefault();
        complete.mutate(
          { id: props.connectionId, redirectUrl: redirectUrl.trim() },
          { onSuccess: props.onDone },
        );
      }}
    >
      <p className="m-0 text-sm font-medium text-dashboard-text">
        Finish {props.title} sign-in
      </p>
      <ol className="m-0 grid gap-1 pl-4 text-xs text-dashboard-text-muted">
        <li>
          Sign in and approve access in the new tab — or{" "}
          <OutboundLink
            className={dashboardInlineLinkClass}
            href={props.authorizationUrl}
          >
            open {props.title} sign-in again
          </OutboundLink>
          .
        </li>
        <li>
          Your browser will redirect to a{" "}
          <span className="font-mono">http://127.0.0.1:1455/callback?…</span>{" "}
          page that cannot load. Copy the full URL from your address bar and
          paste it below.
        </li>
      </ol>
      <Field>
        <FieldLabel htmlFor={fieldId}>Redirect URL</FieldLabel>
        <Input
          autoComplete="off"
          className="font-mono"
          id={fieldId}
          onValueChange={setRedirectUrl}
          placeholder="http://127.0.0.1:1455/callback?code=...&state=..."
          required
          value={redirectUrl}
        />
        <FieldDescription>
          {props.title} only permits localhost OAuth redirects; once connected,
          token refreshes run automatically on the server.
        </FieldDescription>
      </Field>
      {complete.error ? (
        <InlineError>
          {toolboxErrorMessage(
            complete.error,
            `Could not finish ${props.title} sign-in.`,
          )}
        </InlineError>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={complete.isPending || !redirectUrl.trim()}
          type="submit"
        >
          {complete.isPending ? "Connecting…" : "Complete connection"}
        </Button>
        <Button
          disabled={complete.isPending}
          onClick={props.onDone}
          type="button"
          variant="ghost"
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
