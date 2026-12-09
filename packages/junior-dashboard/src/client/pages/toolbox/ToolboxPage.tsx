import { CircleCheck, CircleDashed, X } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import type { ToolboxOverview } from "@sentry/junior/api/schema";

import { InlineError } from "../../components/InlineError";
import { StatusChip } from "../../components/StatusChip";
import { Card } from "../../components/layout/Card";
import { PageHeader } from "../../components/layout/PageHeader";
import { AnchorHeading } from "../../components/layout/AnchorHeading";
import { Button } from "../../components/ui/button";
import { NAV_PAGES } from "../../navPages";
import {
  dashboardContainerClass,
  dashboardInlineLinkClass,
} from "../../styles";
import { GitHubToolboxSection } from "./GitHubToolboxSection";
import { McpPresetsSection } from "./McpPresetsSection";
import { PluginsToolboxSection } from "./PluginsToolboxSection";
import { SentryToolboxSection } from "./SentryToolboxSection";
import { toolboxHeadingClass } from "./toolboxParts";
import { toolboxErrorMessage, useToolboxOverview } from "./toolboxQueries";

type OnboardingStep = ToolboxOverview["onboardingSteps"][number];

// Where each setup step is done: a section of this page, or the Admin page.
const STEP_ANCHOR: Record<OnboardingStep["key"], string | undefined> = {
  model: undefined,
  github_app: "github",
  workspaces: "github",
  sentry: "sentry",
  tools: "mcp-catalog",
};

/**
 * Let a Junior admin connect GitHub, Sentry, plugin credentials, and Remote
 * MCP servers in one place, with a checklist of what setup is left.
 */
export function ToolboxPage() {
  const overview = useToolboxOverview();
  return (
    <div className={`${dashboardContainerClass} px-4 py-8 md:px-8`}>
      <section className="mx-auto grid w-full max-w-3xl gap-6">
        <PageHeader
          description="Connect GitHub, Sentry, plugins, and Remote MCP servers without a redeploy."
          title="Toolbox"
        />
        <GitHubConnectedNotice />
        <McpConnectedNotice
          sentryConnectionId={overview.data?.sentry.mcpOAuth.connectionId}
        />
        {overview.data ? (
          <>
            <SetupChecklist steps={overview.data.onboardingSteps} />
            <GitHubToolboxSection github={overview.data.github} />
            <SentryToolboxSection sentry={overview.data.sentry} />
            <PluginsToolboxSection plugins={overview.data.plugins} />
            <McpPresetsSection
              connections={overview.data.mcpConnections}
              presets={overview.data.presets}
            />
          </>
        ) : overview.isError ? (
          <InlineError>
            {toolboxErrorMessage(
              overview.error,
              "Could not load the Toolbox. Try again.",
            )}
          </InlineError>
        ) : (
          <p className="m-0 text-sm text-dashboard-text-muted">
            Loading the Toolbox…
          </p>
        )}
      </section>
    </div>
  );
}

/** Confirm the GitHub App install that sent the admin back here. */
function GitHubConnectedNotice() {
  const [params] = useSearchParams();
  if (params.get("github") !== "connected") return null;
  return (
    <ConnectedNotice
      label="GitHub App installed"
      message="Pick repositories below to make them Workspaces."
      params={["github"]}
    />
  );
}

/**
 * Confirm the Remote MCP OAuth sign-in that sent the admin back here. The
 * overview names the id of Sentry's hosted server: a custom server may have
 * the id `sentry-mcp` too.
 */
function McpConnectedNotice(props: { sentryConnectionId?: string }) {
  const [params] = useSearchParams();
  if (params.get("mcp") !== "connected") return null;
  const id = params.get("id");
  const sentry = id !== null && id === props.sentryConnectionId;
  return (
    <ConnectedNotice
      label={sentry ? "Sentry MCP connected" : "Remote MCP connected"}
      message="The agent can use its tools from the next turn."
      params={["mcp", "id"]}
    />
  );
}

/** A dismissible success notice. Dismiss drops its query `params`. */
function ConnectedNotice(props: {
  label: string;
  message: string;
  params: readonly string[];
}) {
  const [params, setParams] = useSearchParams();
  return (
    <Card padding="sm" variant="raised">
      <div className="flex items-center gap-3">
        <StatusChip tone="success">{props.label}</StatusChip>
        <p className="m-0 min-w-0 flex-1 text-sm text-dashboard-text-muted">
          {props.message}
        </p>
        <Button
          aria-label="Dismiss"
          onClick={() => {
            const next = new URLSearchParams(params);
            for (const name of props.params) next.delete(name);
            setParams(next, { replace: true });
          }}
          size="icon"
          variant="ghost"
        >
          <X aria-hidden="true" size={16} />
        </Button>
      </div>
    </Card>
  );
}

function SetupChecklist(props: { steps: OnboardingStep[] }) {
  const done = props.steps.filter((step) => step.done).length;
  return (
    <Card as="section" padding="md">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <AnchorHeading
          anchor="setup"
          className={toolboxHeadingClass}
          title="Setup"
        />
        <span className="text-sm tabular-nums text-dashboard-text-muted">
          {done} / {props.steps.length} complete
        </span>
      </div>
      <ol className="m-0 mt-4 grid list-none gap-2 p-0">
        {props.steps.map((step) => {
          const anchor = STEP_ANCHOR[step.key];
          const Icon = step.done ? CircleCheck : CircleDashed;
          return (
            <li className="flex items-center gap-2.5 text-sm" key={step.key}>
              <Icon
                aria-hidden="true"
                className={
                  step.done
                    ? "shrink-0 text-emerald-300"
                    : "shrink-0 text-dashboard-text-faint"
                }
                size={16}
              />
              <Link
                className={dashboardInlineLinkClass}
                to={
                  anchor
                    ? { hash: `#${anchor}` }
                    : `${NAV_PAGES.admin.to}#model-subscriptions`
                }
              >
                {step.title}
              </Link>
              <span className="sr-only">{step.done ? "Done" : "To do"}</span>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}
