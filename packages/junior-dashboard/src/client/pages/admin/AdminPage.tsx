import type { ReactNode } from "react";
import type { ToolboxOverview } from "@sentry/junior/api/schema";
import type { PluginUserPageLink } from "@sentry/junior-plugin-api";

import { getDashboardAgentName } from "../../agentName";
import { InlineError } from "../../components/InlineError";
import { NAV_PAGES } from "../../navPages";
import {
  GitHubStatusChips,
  GitHubToolboxSection,
} from "../toolbox/GitHubToolboxSection";
import { McpPresetsSection } from "../toolbox/McpPresetsSection";
import { PluginsToolboxSection } from "../toolbox/PluginsToolboxSection";
import {
  SentryStatusChips,
  SentryToolboxSection,
} from "../toolbox/SentryToolboxSection";
import { SentryTelemetrySection } from "../toolbox/SentryTelemetrySection";
import {
  SlackStatusChips,
  SlackToolboxSection,
} from "../toolbox/SlackToolboxSection";
import {
  toolboxErrorMessage,
  useToolboxOverview,
} from "../toolbox/toolboxQueries";
import {
  VercelStatusChips,
  VercelToolboxSection,
} from "../toolbox/VercelToolboxSection";
import {
  GitHubConnectedNotice,
  McpConnectedNotice,
} from "./AdminConnectedNotices";
import { AdminPageLayout, AdminSection } from "./AdminPageLayout";
import { AdminPluginPages } from "./AdminPluginPages";
import { AdminSetupChecklist } from "./AdminSetupChecklist";
import { CacheWarmingSection } from "./CacheWarmingSection";
import { GatewayProvidersSection } from "./GatewayProvidersSection";
import { AdminModelPolicySection } from "./AdminModelPolicySection";
import {
  ServiceAccountsSection,
  useServiceAccounts,
} from "./ServiceAccountsSection";

/**
 * Set up the deployment as a Junior admin, on one page whose pane lists its
 * sections: setup left, Vercel, Slack, GitHub, Sentry, Remote MCP, plugins, and
 * models.
 *
 * The server hides admin pages and service accounts from other viewers and
 * refuses their requests, so this page only arranges them.
 */
export function AdminPage(props: { pages: PluginUserPageLink[] }) {
  const agentName = getDashboardAgentName();
  const adminPages = props.pages.filter((page) => page.navigation === "admin");
  const serviceAccounts = useServiceAccounts();
  const overview = useToolboxOverview();
  // Each Toolbox section waits on the one overview read.
  const withOverview = (render: (data: ToolboxOverview) => ReactNode) =>
    overview.data ? (
      render(overview.data)
    ) : overview.isError ? (
      <InlineError>
        {toolboxErrorMessage(overview.error, "Could not load this section.")}
      </InlineError>
    ) : (
      <p className="m-0 text-sm text-dashboard-text-muted">Loading…</p>
    );
  const sentryConnectionId = overview.data?.sentry.mcpOAuth.connectionId;

  return (
    <AdminPageLayout
      description={
        <>
          Setup that only admins can see. Change who is an admin with{" "}
          <code>junior admin grant &lt;email&gt;</code> and{" "}
          <code>junior admin revoke &lt;email&gt;</code>.
        </>
      }
    >
      <AdminSection
        page={NAV_PAGES.adminSetup}
        description={`What is left before ${agentName} can work for your team. Each step links to its section.`}
      >
        {withOverview((data) => (
          <AdminSetupChecklist steps={data.onboardingSteps} />
        ))}
      </AdminSection>
      <AdminSection
        page={NAV_PAGES.adminVercel}
        aside={<VercelStatusChips />}
        description="Some steps set deployment env vars and redeploy. They need a Vercel token with access to this project."
      >
        <VercelToolboxSection />
      </AdminSection>
      <AdminSection
        page={NAV_PAGES.adminSlack}
        aside={
          overview.data ? (
            <SlackStatusChips slack={overview.data.slack} />
          ) : null
        }
        description={`The Slack app that ${agentName} answers in. Create it from a filled-in manifest, then connect it here.`}
      >
        {withOverview((data) => (
          <SlackToolboxSection slack={data.slack} />
        ))}
      </AdminSection>
      <AdminSection
        page={NAV_PAGES.adminGithub}
        aside={
          overview.data ? (
            <GitHubStatusChips github={overview.data.github} />
          ) : null
        }
        description={`A GitHub App lets ${agentName} read code, open pull requests, and work in Workspaces for the repositories you pick.`}
      >
        <GitHubConnectedNotice />
        {withOverview((data) => (
          <GitHubToolboxSection github={data.github} />
        ))}
      </AdminSection>
      <AdminSection
        page={NAV_PAGES.adminSentry}
        aside={
          overview.data ? (
            <SentryStatusChips sentry={overview.data.sentry} />
          ) : null
        }
        description={`Connect Sentry MCP so ${agentName} can inspect errors, traces, and Seer analysis, then add an internal integration for proactive alerts.`}
      >
        {withOverview((data) => (
          <>
            <McpConnectedNotice
              section="sentry"
              sentryConnectionId={sentryConnectionId}
            />
            <SentryToolboxSection sentry={data.sentry} />
            <SentryTelemetrySection sentry={data.sentry} />
          </>
        ))}
      </AdminSection>
      <AdminSection
        page={NAV_PAGES.adminRemoteMcp}
        description={`Give ${agentName} tools from any Remote MCP server, from the catalog or by URL.`}
      >
        {withOverview((data) => (
          <>
            <McpConnectedNotice
              section="remote-mcp"
              sentryConnectionId={sentryConnectionId}
            />
            <McpPresetsSection
              connections={data.mcpConnections}
              presets={data.presets}
            />
          </>
        ))}
      </AdminSection>
      <AdminSection
        page={NAV_PAGES.adminPlugins}
        description="Credentials, shared accounts, and setup pages of installed plugins."
      >
        {withOverview((data) => (
          <PluginsToolboxSection plugins={data.plugins} />
        ))}
        <ServiceAccountsSection accountsQuery={serviceAccounts} />
        <AdminPluginPages pages={adminPages} />
      </AdminSection>
      <AdminSection
        page={NAV_PAGES.adminModels}
        description={`The models ${agentName} runs on, the providers AI Gateway may use, and cache warming.`}
      >
        <AdminModelPolicySection />
        <GatewayProvidersSection />
        <CacheWarmingSection />
      </AdminSection>
    </AdminPageLayout>
  );
}
