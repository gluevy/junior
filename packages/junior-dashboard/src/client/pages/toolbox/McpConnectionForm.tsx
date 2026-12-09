import { useState } from "react";
import type {
  ToolboxMcpConnection,
  ToolboxPreset,
} from "@sentry/junior/api/schema";

import { InlineError } from "../../components/InlineError";
import { OutboundLink } from "../../components/OutboundLink";
import { Button } from "../../components/ui/button";
import { Field, FieldDescription, FieldLabel } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { NativeSelect } from "../../components/ui/native-select";
import { dashboardInlineLinkClass } from "../../styles";
import { toolboxInsetClass } from "./toolboxParts";
import { toolboxErrorMessage, useUpsertMcpConnection } from "./toolboxQueries";

type AuthMode = ToolboxMcpConnection["authMode"];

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
export function McpConnectionForm(props: { draft: McpDraft; onDone(): void }) {
  const { draft } = props;
  const [title, setTitle] = useState(draft.title);
  const [url, setUrl] = useState(draft.url);
  const [authMode, setAuthMode] = useState<AuthMode>(draft.authMode);
  const [bearerToken, setBearerToken] = useState("");
  const upsert = useUpsertMcpConnection();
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
        upsert.mutate(
          {
            id: draft.id,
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
          },
          { onSuccess: props.onDone },
        );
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
            onChange={(event) => setAuthMode(event.target.value as AuthMode)}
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
          ? "Saved in the Toolbox. Per-person OAuth sign-in for custom servers comes next."
          : "Active from the next agent turn."}
      </p>
      {upsert.isError ? (
        <InlineError>
          {toolboxErrorMessage(upsert.error, "Could not save the server.")}
        </InlineError>
      ) : null}
      <div className="flex gap-2">
        <Button disabled={upsert.isPending} type="submit">
          {editing ? "Save" : "Add server"}
        </Button>
        <Button onClick={props.onDone} type="button" variant="ghost">
          Cancel
        </Button>
      </div>
    </form>
  );
}
