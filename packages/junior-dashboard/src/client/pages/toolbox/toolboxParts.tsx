import { ChevronRight, Download } from "lucide-react";
import type { ReactNode } from "react";

import { CopyButton } from "../../components/CopyButton";
import { StatusChip, type StatusChipTone } from "../../components/StatusChip";
import { buttonVariants } from "../../components/ui/button";
import { CollapsibleTrigger } from "../../components/ui/collapsible";
import { Field, FieldDescription, FieldLabel } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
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

/**
 * The 512px app logo that the dashboard serves at
 * `DASHBOARD_INSTALL_ICON_PATH`, for an Admin to upload to GitHub or Slack.
 */
export const APP_LOGO_PATH = "/_junior/dashboard/icon-512.png";

/** A quiet link that downloads the app logo. */
export function LogoDownloadLink() {
  return (
    <a
      className={buttonVariants({ variant: "outline" })}
      download="junior-logo.png"
      href={APP_LOGO_PATH}
    >
      <Download aria-hidden="true" size={14} />
      Download logo
    </a>
  );
}

const SOURCE_LABEL = {
  toolbox: "Saved in Admin",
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

/** A labeled value, such as a URL, with a copy button. */
export function CopyRow(props: { label: string; value: string }) {
  return (
    <div className="grid gap-0.5">
      <span className="text-xs text-dashboard-text-muted">{props.label}</span>
      <div className="flex min-w-0 items-center gap-1">
        <code className="min-w-0 flex-1 break-all font-mono text-xs text-dashboard-text">
          {props.value}
        </code>
        <CopyButton getText={() => props.value} label={`Copy ${props.label}`} />
      </div>
    </div>
  );
}

/** A credential input. Secrets stay masked. */
export function SecretField(props: {
  description?: string;
  id: string;
  label: string;
  onChange(value: string): void;
  placeholder?: string;
  /** Show the value, for identifiers that are not secret. */
  plain?: boolean;
  value: string;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={props.id}>{props.label}</FieldLabel>
      <Input
        autoComplete="off"
        className="font-mono"
        id={props.id}
        onValueChange={props.onChange}
        placeholder={props.placeholder}
        type={props.plain ? "text" : "password"}
        value={props.value}
      />
      {props.description ? (
        <FieldDescription>{props.description}</FieldDescription>
      ) : null}
    </Field>
  );
}
