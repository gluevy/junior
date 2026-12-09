import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

import { StatusChip, type StatusChipTone } from "../../components/StatusChip";
import { CollapsibleTrigger } from "../../components/ui/collapsible";
import { dashboardDisclosureChevronClass } from "../../styles";

/** The heading style of every Toolbox section. */
export const toolboxHeadingClass =
  "m-0 font-display text-base font-medium text-dashboard-text";

/** The bordered box of one connector, preset, or plugin row. */
export const toolboxRowClass =
  "grid gap-3 rounded-md border border-dashboard-border-strong p-3";

/** The inset box of an open editor or guide inside a row. */
export const toolboxInsetClass =
  "grid gap-3 rounded-md border border-dashboard-border-emphasis bg-dashboard-ink p-3";

const SOURCE_LABEL = {
  toolbox: "Set in Toolbox",
  env: "Deployment env",
  none: "Not set",
} as const;

/** Name where a value comes from: the Toolbox, the deployment env, or nowhere. */
export function SourceChip(props: { source: keyof typeof SOURCE_LABEL }) {
  const tone: StatusChipTone =
    props.source === "toolbox"
      ? "accent"
      : props.source === "env"
        ? "info"
        : "neutral";
  return (
    <StatusChip size="compact" tone={tone}>
      {SOURCE_LABEL[props.source]}
    </StatusChip>
  );
}

/** A small text tag, such as OAuth or MCP, beside a name. */
export function ToolboxTag(props: { children: ReactNode }) {
  return (
    <span className="rounded-md border border-dashboard-border-strong px-1.5 py-0.5 font-sans text-xs text-dashboard-text-muted">
      {props.children}
    </span>
  );
}

/** One label and value line in a connector's details. */
export function DetailLine(props: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap gap-x-2 text-sm">
      <dt className="text-dashboard-text-muted">{props.label}</dt>
      <dd className="m-0 min-w-0 break-all font-mono text-dashboard-text">
        {props.children}
      </dd>
    </div>
  );
}

/** The trigger of a `Collapsible` panel, with a chevron that turns open. */
export function DisclosureTrigger(props: { children: ReactNode }) {
  return (
    <CollapsibleTrigger className="group flex w-fit cursor-pointer items-center gap-1 border-0 bg-transparent p-0 font-sans text-sm text-dashboard-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-dashboard-focus">
      <ChevronRight
        aria-hidden="true"
        className={dashboardDisclosureChevronClass}
      />
      {props.children}
    </CollapsibleTrigger>
  );
}
