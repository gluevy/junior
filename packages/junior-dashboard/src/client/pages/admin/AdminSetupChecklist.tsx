import { CircleCheck, CircleDashed } from "lucide-react";
import { Link } from "react-router";
import type { ToolboxOverview } from "@sentry/junior/api/schema";

import { Card } from "../../components/layout/Card";
import {
  Collapsible,
  CollapsibleContent,
} from "../../components/ui/collapsible";
import { NAV_PAGES } from "../../navPages";
import { dashboardInlineLinkClass } from "../../styles";
import { DisclosureTrigger } from "../toolbox/toolboxParts";

type OnboardingStep = ToolboxOverview["onboardingSteps"][number];

// The Admin section where each setup step is done.
const STEP_SECTION: Record<OnboardingStep["key"], string> = {
  vercel: NAV_PAGES.adminVercel.to,
  slack: NAV_PAGES.adminSlack.to,
  model: NAV_PAGES.adminModels.to,
  github_app: NAV_PAGES.adminGithub.to,
  workspaces: NAV_PAGES.adminGithub.to,
  sentry_telemetry: NAV_PAGES.adminSentry.to,
  sentry: NAV_PAGES.adminSentry.to,
  tools: NAV_PAGES.adminRemoteMcp.to,
};

/**
 * List what setup is left, each step linking to its section. Once every
 * step is done, fold the list into one line that day-to-day admins skip.
 */
export function AdminSetupChecklist(props: { steps: OnboardingStep[] }) {
  const { steps } = props;
  const done = steps.filter((step) => step.done).length;
  if (done === steps.length) {
    return (
      <Card padding="sm">
        <Collapsible>
          <DisclosureTrigger>
            All {steps.length} setup steps complete
          </DisclosureTrigger>
          <CollapsibleContent className="mt-3">
            <StepList steps={steps} />
          </CollapsibleContent>
        </Collapsible>
      </Card>
    );
  }
  return (
    <Card padding="md">
      <p className="m-0 text-sm tabular-nums text-dashboard-text-muted">
        {done} of {steps.length} complete
      </p>
      <StepList className="mt-4" steps={steps} />
    </Card>
  );
}

function StepList(props: { className?: string; steps: OnboardingStep[] }) {
  return (
    <ol className={`m-0 grid list-none gap-2 p-0 ${props.className ?? ""}`}>
      {props.steps.map((step) => {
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
              to={STEP_SECTION[step.key]}
            >
              {step.title}
            </Link>
            <span className="sr-only">{step.done ? "Done" : "To do"}</span>
          </li>
        );
      })}
    </ol>
  );
}
