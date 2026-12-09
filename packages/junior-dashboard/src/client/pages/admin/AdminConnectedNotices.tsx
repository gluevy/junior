import { X } from "lucide-react";
import { useSearchParams } from "react-router";

import { getDashboardAgentName } from "../../agentName";
import { StatusChip } from "../../components/StatusChip";
import { Card } from "../../components/layout/Card";
import { Button } from "../../components/ui/button";

/** Confirm the GitHub App install that sent the admin back here. */
export function GitHubConnectedNotice() {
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
 * Confirm the Remote MCP OAuth sign-in that sent the admin back here, in the
 * section that started it. The overview names the id of Sentry's hosted
 * server: a custom server may have the id `sentry-mcp` too.
 */
export function McpConnectedNotice(props: {
  section: "remote-mcp" | "sentry";
  sentryConnectionId?: string | undefined;
}) {
  const [params] = useSearchParams();
  if (params.get("mcp") !== "connected") return null;
  const id = params.get("id");
  const sentry = id !== null && id === props.sentryConnectionId;
  if (sentry !== (props.section === "sentry")) return null;
  return (
    <ConnectedNotice
      label={sentry ? "Sentry MCP connected" : "Remote MCP connected"}
      message={`${getDashboardAgentName()} can use its tools from the next turn.`}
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
