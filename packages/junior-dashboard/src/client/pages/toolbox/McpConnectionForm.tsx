import { useState } from "react";
import type {
  ToolboxMcpConnection,
  ToolboxPreset,
} from "@sentry/junior/api/schema";

import { getDashboardAgentName } from "../../agentName";
import { InlineError } from "../../components/InlineError";
import { OutboundLink } from "../../components/OutboundLink";
import { Button } from "../../components/ui/button";
import { Field, FieldDescription, FieldLabel } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { NativeSelect } from "../../components/ui/native-select";
import { dashboardInlineLinkClass } from "../../styles";
import { toolboxInsetClass } from "./toolboxParts";
import {
  toolboxErrorMessage,
  useSaveAndConnectMcp,
  useUpsertMcpConnection,
} from "./toolboxQueries";

type AuthMode = ToolboxMcpConnection["authMode"];

const AUTH_MODES = [
  "bearer",
  "none",
  "oauth",
] as const satisfies readonly AuthMode[];

/** What the form starts from: a preset, a saved server, or nothing. */
export type McpDraft = {
  authMode: AuthMode;
  description?: string | undefined;
  enabled: boolean;
  /** Set when the draft edits a saved server. */
  hasBearerToken?: boolean;
  id?: string | undefined;
  preset?: ToolboxPreset | undefined;
  title: string;
  url: string;
};

/** A blank draft for a custom Remote MCP server. */
export const EMPTY_MCP_DRAFT: McpDraft = {
  authMode: "bearer",
  enabled: true,
  title: "",
  url: "",
};

/** Start a draft from a curated preset. */
export function draftFromPreset(preset: ToolboxPreset): McpDraft {
  return {
    authMode: preset.authMode,
    description: preset.description,
    enabled: true,
    preset,
    title: preset.title,
    url: preset.sourceUrl,
  };
}

/** Start a draft that edits a saved server. */
export function draftFromConnection(
  connection: ToolboxMcpConnection,
  presets: readonly ToolboxPreset[],
): McpDraft {
  return {
    authMode: connection.authMode,
    description: connection.description,
    enabled: connection.enabled,
    hasBearerToken: connection.hasBearerToken,
    id: connection.id,
    preset: presets.find((preset) => preset.key === connection.presetKey),
    title: connection.title,
    url: connection.url,
  };
}

function originOf(url: string): string | undefined {
  try {
    return new URL(url.trim()).origin;
  } catch {
    return undefined;
  }
}

/** Add or edit one Remote MCP server. */
export function McpConnectionForm(props: {
  draft: McpDraft;
  onDone(): void;
  onManualOAuth?: (started: { authorizationUrl: string; id: string }) => void;
}) {
  const { draft } = props;
  const [title, setTitle] = useState(draft.title);
  const [url, setUrl] = useState(draft.url);
  const [authMode, setAuthMode] = useState<AuthMode>(draft.authMode);
  const [bearerToken, setBearerToken] = useState("");
  // The id of the server once saved. A failed sign-in start leaves the
  // server saved, so the next submit updates it instead of adding another.
  const [savedId, setSavedId] = useState(draft.id);
  const upsert = useUpsertMcpConnection();
  const saveAndConnect = useSaveAndConnectMcp(setSavedId, props.onManualOAuth);
  // The browser leaves for the provider on redirect success, so stay busy.
  const redirecting =
    saveAndConnect.isSuccess &&
    saveAndConnect.data?.callbackMode !== "manual_url";
  const busy = upsert.isPending || saveAndConnect.isPending || redirecting;
  const error = upsert.error ?? saveAndConnect.error;
  const body = () => ({
    id: savedId,
    presetKey: draft.preset?.key,
    title: title.trim(),
    description: draft.description,
    url: url.trim(),
    authMode,
    enabled: draft.enabled,
    // Without a new token, the saved one stays.
    bearerToken:
      authMode === "bearer" && bearerToken.trim()
        ? bearerToken.trim()
        : undefined,
  });
  const save = () => upsert.mutate(body(), { onSuccess: props.onDone });
  const connects = authMode === "oauth" && draft.enabled;
  const guide = draft.preset?.connectionGuide;
  const editing = draft.id !== undefined;
  // A saved token belongs to its host. Moving the server elsewhere needs
  // a new one, or the old host's token would go to the new host.
  const movedOrigin =
    editing &&
    authMode === "bearer" &&
    originOf(url) !== undefined &&
    originOf(url) !== originOf(draft.url);
  const keepsToken =
    Boolean(draft.hasBearerToken) &&
    draft.authMode === "bearer" &&
    !movedOrigin;

  return (
    <form
      className={toolboxInsetClass}
      onSubmit={(event) => {
        event.preventDefault();
        // Submitting an enabled OAuth server saves it and starts its
        // sign-in. A disabled one gives no tools, so it only saves.
        if (connects) saveAndConnect.mutate(body());
        else save();
      }}
    >
      <p className="m-0 text-sm font-medium text-dashboard-text">
        {editing
          ? `Edit ${draft.title}`
          : draft.preset
            ? `Add ${draft.preset.title}`
            : "Add custom Remote MCP"}
      </p>
      {guide ? (
        <div className="grid gap-1 text-xs text-dashboard-text-muted">
          <ol className="m-0 grid gap-0.5 pl-4">
            {guide.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          {guide.tokenUrl ? (
            <OutboundLink
              className={dashboardInlineLinkClass}
              href={guide.tokenUrl}
            >
              {guide.tokenUrlLabel ?? "Create a token"}
            </OutboundLink>
          ) : null}
        </div>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="toolbox-mcp-title">Title</FieldLabel>
          <Input
            id="toolbox-mcp-title"
            maxLength={80}
            onValueChange={setTitle}
            required
            value={title}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="toolbox-mcp-auth">Authentication</FieldLabel>
          <NativeSelect
            id="toolbox-mcp-auth"
            onChange={(event) => {
              const mode = AUTH_MODES.find(
                (entry) => entry === event.target.value,
              );
              if (mode) setAuthMode(mode);
            }}
            value={authMode}
          >
            <option value="bearer">Bearer token</option>
            <option value="none">None</option>
            <option value="oauth">OAuth</option>
          </NativeSelect>
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor="toolbox-mcp-url">Server URL</FieldLabel>
        <Input
          className="font-mono"
          id="toolbox-mcp-url"
          onValueChange={setUrl}
          placeholder="https://"
          required
          type="url"
          value={url}
        />
      </Field>
      {authMode === "bearer" ? (
        <Field>
          <FieldLabel htmlFor="toolbox-mcp-token">Bearer token</FieldLabel>
          <Input
            autoComplete="off"
            className="font-mono"
            id="toolbox-mcp-token"
            onValueChange={setBearerToken}
            required={!keepsToken}
            type="password"
            value={bearerToken}
          />
          {movedOrigin ? (
            <FieldDescription>
              The URL moved to another host. Enter the token for the new host.
            </FieldDescription>
          ) : keepsToken ? (
            <FieldDescription>
              Leave empty to keep the saved token.
            </FieldDescription>
          ) : null}
        </Field>
      ) : null}
      <p className="m-0 text-xs text-dashboard-text-muted">
        {authMode === "oauth"
          ? `Sign in once as an Admin. ${getDashboardAgentName()} registers its own OAuth client, and the agent uses this connection for the whole team.`
          : "Active from the next agent turn."}
      </p>
      {error ? (
        <InlineError>
          {toolboxErrorMessage(error, "Could not save the server.")}
        </InlineError>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {connects ? (
          <>
            <Button disabled={busy} type="submit">
              {saveAndConnect.isPending || redirecting
                ? "Opening sign-in…"
                : "Save & Connect"}
            </Button>
            <Button
              disabled={busy}
              onClick={(event) => {
                // Check the required fields as a submit would.
                if (event.currentTarget.form?.reportValidity() !== false) {
                  save();
                }
              }}
              type="button"
              variant="outline"
            >
              Save only
            </Button>
          </>
        ) : (
          <Button disabled={busy} type="submit">
            {editing ? "Save" : "Add server"}
          </Button>
        )}
        <Button onClick={props.onDone} type="button" variant="ghost">
          Cancel
        </Button>
      </div>
    </form>
  );
}
