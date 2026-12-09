import { useState } from "react";
import type { ToolboxPlugin } from "@sentry/junior/api/schema";

import { InlineError } from "../../components/InlineError";
import { StatusChip } from "../../components/StatusChip";
import { AnchorHeading } from "../../components/layout/AnchorHeading";
import { Card } from "../../components/layout/Card";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Textarea } from "../../components/ui/textarea";
import {
  SourceChip,
  ToolboxTag,
  toolboxHeadingClass,
  toolboxInsetClass,
  toolboxRowClass,
} from "./toolboxParts";
import { toolboxErrorMessage, useUpdatePluginEnv } from "./toolboxQueries";

// PEM keys and certificates span lines, which a password input would drop.
const MULTILINE_ENV = /_PRIVATE_KEY$|_PEM$|_CERT$/;

const STATUS_CHIP = {
  connected: { label: "Connected", tone: "success" },
  ready: { label: "Ready", tone: "success" },
  partial: { label: "Partly set up", tone: "warning" },
  needs_setup: { label: "Needs setup", tone: "neutral" },
} as const;

/** List installed plugins and let an admin set the env vars each declares. */
export function PluginsToolboxSection(props: { plugins: ToolboxPlugin[] }) {
  return (
    <Card as="section" padding="md">
      <AnchorHeading
        anchor="plugins"
        className={toolboxHeadingClass}
        title="Plugins"
      />
      <p className="mt-1 mb-4 text-sm text-dashboard-text-muted">
        A value set here overrides the deployment env. Clear it to fall back.
      </p>
      {props.plugins.length === 0 ? (
        <p className="m-0 text-sm text-dashboard-text-muted">
          No plugin is installed.
        </p>
      ) : (
        <div className="grid gap-3">
          {props.plugins.map((plugin) => (
            <PluginRow key={plugin.name} plugin={plugin} />
          ))}
        </div>
      )}
    </Card>
  );
}

function PluginRow(props: { plugin: ToolboxPlugin }) {
  const { plugin } = props;
  const [open, setOpen] = useState(false);
  const chip = STATUS_CHIP[plugin.status];
  return (
    <div className={toolboxRowClass}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-dashboard-text">
              {plugin.displayName}
            </span>
            <StatusChip size="compact" tone={chip.tone}>
              {chip.label}
            </StatusChip>
            {plugin.hasOAuth ? <ToolboxTag>OAuth</ToolboxTag> : null}
            {plugin.hasMcp ? <ToolboxTag>MCP</ToolboxTag> : null}
          </div>
          <p className="mt-1 mb-0 text-xs text-dashboard-text-muted">
            {plugin.description}
          </p>
          {plugin.totalEnvCount > 0 ? (
            <p className="mt-1 mb-0 text-xs tabular-nums text-dashboard-text-muted">
              {plugin.configuredCount} / {plugin.totalEnvCount} env vars set
            </p>
          ) : null}
        </div>
        {plugin.envVars.length > 0 ? (
          <Button
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            variant="outline"
          >
            {open ? "Close" : "Configure"}
          </Button>
        ) : null}
      </div>
      {open ? (
        <PluginEnvEditor onDone={() => setOpen(false)} plugin={plugin} />
      ) : null}
    </div>
  );
}

function PluginEnvEditor(props: { onDone(): void; plugin: ToolboxPlugin }) {
  const { plugin } = props;
  const [values, setValues] = useState<Record<string, string>>({});
  const update = useUpdatePluginEnv();
  const typed = Object.fromEntries(
    Object.entries(values).filter(([, value]) => value.trim()),
  );

  return (
    <form
      className={toolboxInsetClass}
      onSubmit={(event) => {
        event.preventDefault();
        if (Object.keys(typed).length === 0) return;
        update.mutate(
          { plugin: plugin.name, values: typed },
          { onSuccess: () => setValues({}) },
        );
      }}
    >
      {plugin.envVars.map((envVar) => {
        const id = `toolbox-env-${plugin.name}-${envVar.name}`;
        return (
          <div className="grid gap-1.5" key={envVar.name}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                className="font-mono text-xs text-dashboard-text"
                htmlFor={id}
              >
                {envVar.name}
              </label>
              <SourceChip source={envVar.source} />
            </div>
            <div className="flex items-center gap-2">
              <EnvValueInput
                configured={envVar.configured}
                id={id}
                multiline={MULTILINE_ENV.test(envVar.name)}
                onChange={(value) =>
                  setValues({ ...values, [envVar.name]: value })
                }
                value={values[envVar.name] ?? ""}
              />
              {envVar.source === "toolbox" ? (
                <Button
                  disabled={update.isPending}
                  onClick={() =>
                    update.mutate({
                      plugin: plugin.name,
                      values: { [envVar.name]: null },
                    })
                  }
                  type="button"
                  variant="destructive"
                >
                  Clear
                </Button>
              ) : null}
            </div>
          </div>
        );
      })}
      {update.isError ? (
        <InlineError>
          {toolboxErrorMessage(update.error, "Could not save env vars.")}
        </InlineError>
      ) : null}
      <div className="flex gap-2">
        <Button
          disabled={update.isPending || Object.keys(typed).length === 0}
          type="submit"
        >
          Save
        </Button>
        <Button onClick={props.onDone} type="button" variant="ghost">
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** A secret value: one masked line, or a text area for PEM keys. */
function EnvValueInput(props: {
  configured: boolean;
  id: string;
  multiline: boolean;
  onChange(value: string): void;
  value: string;
}) {
  const placeholder = props.configured ? "Enter a new value" : "";
  if (props.multiline) {
    return (
      <Textarea
        autoComplete="off"
        className="min-h-0 min-w-0 flex-1 font-mono text-xs"
        id={props.id}
        onChange={(event) => props.onChange(event.target.value)}
        placeholder={placeholder}
        rows={4}
        spellCheck={false}
        value={props.value}
      />
    );
  }
  return (
    <Input
      autoComplete="off"
      className="min-w-0 flex-1 font-mono text-xs"
      id={props.id}
      onValueChange={props.onChange}
      placeholder={placeholder}
      type="password"
      value={props.value}
    />
  );
}
