import { useState } from "react";
import type { ToolboxOverview } from "@sentry/junior/api/schema";

import { InlineError } from "../../components/InlineError";
import { OutboundLink } from "../../components/OutboundLink";
import { StatusChip } from "../../components/StatusChip";
import { AnchorHeading } from "../../components/layout/AnchorHeading";
import { Card } from "../../components/layout/Card";
import { Button } from "../../components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
} from "../../components/ui/collapsible";
import { Field, FieldLabel } from "../../components/ui/field";
import { NativeSelect } from "../../components/ui/native-select";
import {
  CopyRow,
  DisclosureTrigger,
  toolboxHeadingClass,
  toolboxInsetClass,
} from "./toolboxParts";
import {
  toolboxErrorMessage,
  useConnectSentryTelemetry,
  useSentryTelemetryProjects,
} from "./toolboxQueries";

type SentryStatus = ToolboxOverview["sentry"];

/**
 * Junior's own Sentry telemetry: the deployment settings that feedback,
 * browser traces, and Sentry links need. The server reads `SENTRY_DSN` at
 * start, so only the deployment env can set it. The Toolbox finds the DSN.
 */
export function SentryTelemetrySection(props: { sentry: SentryStatus }) {
  const { missing, project, redeploys } = props.sentry.telemetry;
  const done = missing.length === 0;
  const canFind = props.sentry.envVars.some(
    (env) => env.name === "SENTRY_READ_TOKEN" && env.configured,
  );
  return (
    <Card as="section" padding="md">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <AnchorHeading
          anchor="sentry-telemetry"
          className={toolboxHeadingClass}
          title="Sentry telemetry"
        />
        {done ? (
          <StatusChip tone="success">Connected</StatusChip>
        ) : project ? (
          <StatusChip tone="warning">Needs redeploy</StatusChip>
        ) : (
          <StatusChip tone="neutral">Not set up</StatusChip>
        )}
      </div>
      <p className="m-0 mt-1 text-sm text-dashboard-text-muted">
        Turns on Send feedback, reply ratings, browser traces, Sentry
        conversation links, and Cache health.
      </p>
      {done ? null : (
        <div className="mt-4 grid gap-3">
          {project && missing.includes("SENTRY_DSN") ? (
            <>
              <CopyRow label="SENTRY_DSN" value={project.dsn} />
              <p className="m-0 text-xs text-dashboard-text-muted">
                Feedback and browser traces use this DSN now. Server telemetry
                starts after the redeploy.
              </p>
            </>
          ) : null}
          {project && missing.includes("SENTRY_ORG_SLUG") ? (
            <CopyRow label="SENTRY_ORG_SLUG" value={project.orgSlug} />
          ) : null}
          {project?.syncedToVercel ? (
            <p className="m-0 text-sm text-dashboard-text">
              Set on Vercel. It works once the redeploy finishes.
            </p>
          ) : redeploys && project ? (
            <p className="m-0 text-sm text-dashboard-text">
              Not set on Vercel yet. Pick a project below to set it on Vercel
              and redeploy, or set{" "}
              {missing.map((name, index) => (
                <span key={name}>
                  {index > 0 ? " and " : null}
                  <code className="font-mono text-xs">{name}</code>
                </span>
              ))}{" "}
              in your host&apos;s env and redeploy.
            </p>
          ) : redeploys ? null : (
            <p className="m-0 text-sm text-dashboard-text">
              Set{" "}
              {missing.map((name, index) => (
                <span key={name}>
                  {index > 0 ? " and " : null}
                  <code className="font-mono text-xs">{name}</code>
                </span>
              ))}{" "}
              in your host&apos;s env, then redeploy.
            </p>
          )}
          {canFind ? (
            <SentryProjectPicker
              current={project?.projectSlug}
              orgSlug={props.sentry.orgSlug}
              redeploys={redeploys}
              syncedToVercel={Boolean(project?.syncedToVercel)}
            />
          ) : (
            <p className="m-0 text-xs text-dashboard-text-muted">
              Save a Sentry read token above to find the DSN here.
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

function SentryProjectPicker(props: {
  current?: string;
  orgSlug?: string;
  redeploys: boolean;
  syncedToVercel: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState(props.current ?? "");
  const projects = useSentryTelemetryProjects(open);
  const connect = useConnectSentryTelemetry();
  const list = projects.data?.projects ?? [];
  const selected = picked || list[0]?.slug || "";
  const org = projects.data?.orgSlug ?? props.orgSlug;
  const error = projects.error ?? connect.error;
  return (
    <Collapsible onOpenChange={setOpen} open={open}>
      <DisclosureTrigger>
        {props.current
          ? props.redeploys && !props.syncedToVercel
            ? "Set on Vercel and redeploy"
            : "Change project"
          : "Find the DSN of a project"}
      </DisclosureTrigger>
      <CollapsibleContent className={`${toolboxInsetClass} mt-3`}>
        {projects.isPending ? (
          <p className="m-0 text-xs text-dashboard-text-muted">
            Loading projects…
          </p>
        ) : list.length === 0 && projects.isSuccess ? (
          <p className="m-0 text-xs text-dashboard-text-muted">
            No projects.{" "}
            {org ? (
              <OutboundLink
                href={`https://sentry.io/organizations/${encodeURIComponent(org)}/projects/new/`}
              >
                Create one in Sentry
              </OutboundLink>
            ) : null}
          </p>
        ) : list.length > 0 ? (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (selected) connect.mutate(selected);
            }}
          >
            <Field className="min-w-48 flex-1">
              <FieldLabel htmlFor="toolbox-sentry-project">Project</FieldLabel>
              <NativeSelect
                id="toolbox-sentry-project"
                onChange={(event) => setPicked(event.target.value)}
                value={selected}
              >
                {list.map((entry) => (
                  <option key={entry.slug} value={entry.slug}>
                    {entry.name === entry.slug
                      ? entry.slug
                      : `${entry.name} (${entry.slug})`}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Button disabled={connect.isPending || !selected} type="submit">
              {connect.isPending
                ? "Reading…"
                : props.redeploys
                  ? "Set and redeploy"
                  : "Get DSN"}
            </Button>
          </form>
        ) : null}
        {error ? (
          <InlineError>
            {toolboxErrorMessage(error, "Could not read Sentry projects.")}
          </InlineError>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  );
}
