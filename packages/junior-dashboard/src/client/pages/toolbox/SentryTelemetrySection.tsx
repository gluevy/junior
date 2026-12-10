import type { ToolboxOverview } from "@sentry/junior/api/schema";

import { StatusChip } from "../../components/StatusChip";
import { AnchorHeading } from "../../components/layout/AnchorHeading";
import { Card } from "../../components/layout/Card";
import { toolboxHeadingClass } from "./toolboxParts";

type SentryStatus = ToolboxOverview["sentry"];

/**
 * Junior's own Sentry telemetry: the deployment settings that feedback,
 * browser traces, and Sentry links need. The server reads `SENTRY_DSN` at
 * start, so only the deployment env can set it.
 */
export function SentryTelemetrySection(props: { sentry: SentryStatus }) {
  const { missing } = props.sentry.telemetry;
  const done = missing.length === 0;
  return (
    <Card as="section" padding="md">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <AnchorHeading
          anchor="sentry-telemetry"
          className={toolboxHeadingClass}
          title="Sentry telemetry"
        />
        <StatusChip tone={done ? "success" : "neutral"}>
          {done ? "Connected" : "Not set up"}
        </StatusChip>
      </div>
      <p className="m-0 mt-1 text-sm text-dashboard-text-muted">
        Turns on Send feedback, reply ratings, browser traces, Sentry
        conversation links, and Cache health.
      </p>
      {done ? null : (
        <p className="m-0 mt-3 text-sm text-dashboard-text">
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
    </Card>
  );
}
