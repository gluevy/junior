import { useState } from "react";
import type { ToolboxOverview } from "@sentry/junior/api/schema";

import { CopyButton } from "../../components/CopyButton";
import { InlineError } from "../../components/InlineError";
import { OutboundLink } from "../../components/OutboundLink";
import { StatusChip } from "../../components/StatusChip";
import { AnchorHeading } from "../../components/layout/AnchorHeading";
import { Card } from "../../components/layout/Card";
import { Button, buttonVariants } from "../../components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
} from "../../components/ui/collapsible";
import { Field, FieldDescription, FieldLabel } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { formatRelativeTime } from "../../time";
import {
  DetailLine,
  DisclosureTrigger,
  SourceChip,
  ToolboxTag,
  toolboxHeadingClass,
  toolboxInsetClass,
  toolboxRowClass,
} from "./toolboxParts";
import {
  toolboxErrorMessage,
  useConfigureSentry,
  useDisconnectMcpOAuth,
  useDisconnectToolboxProvider,
  useStartSentryMcpOAuth,
} from "./toolboxQueries";

type SentryStatus = ToolboxOverview["sentry"];
type SentryGuide = SentryStatus["guide"];
type SentryMcpOAuth = SentryStatus["mcpOAuth"];

const STATUS_CHIP = {
  connected: { label: "Connected", tone: "success" },
  partial: { label: "Partly set up", tone: "warning" },
  not_configured: { label: "Not connected", tone: "neutral" },
} as const;

const ORG_SEGMENT = /\/settings\/[^/]+\//;

/** Point a Sentry settings link at the org that the admin typed. */
function forOrg(url: string, orgSlug: string): string {
  const slug = orgSlug.trim();
  return slug
    ? url.replace(ORG_SEGMENT, `/settings/${encodeURIComponent(slug)}/`)
    : url;
}

/**
 * Connect Sentry in two steps: first one-click Sentry MCP OAuth so Junior can
 * read errors and traces right away, then optional inbound webhooks and tokens
 * with direct Sentry deep links for the full proactive alert flow.
 */
export function SentryToolboxSection(props: { sentry: SentryStatus }) {
  const { sentry } = props;
  const chip = STATUS_CHIP[sentry.status];
  const [orgSlug, setOrgSlug] = useState(sentry.orgSlug ?? "");
  const legacySource =
    sentry.status !== "not_configured" && !sentry.mcpOAuth.connected;
  return (
    <Card as="section" padding="md">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <AnchorHeading
          anchor="sentry"
          className={toolboxHeadingClass}
          title="Sentry"
        />
        <div className="flex items-center gap-3">
          {legacySource ? <SourceChip source={sentry.source} /> : null}
          <StatusChip tone={chip.tone}>{chip.label}</StatusChip>
        </div>
      </div>
      <p className="mt-1 mb-4 text-sm text-dashboard-text-muted">
        Start with Sentry MCP so Junior can inspect errors, traces, and Seer
        analysis in one click, then add an internal integration for proactive
        issue and metric-alert webhooks.
      </p>
      <div className="grid gap-5">
        <div className="grid gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="m-0 text-sm font-semibold text-dashboard-text">
              1. Sentry MCP (see errors &amp; traces)
            </h3>
            <ToolboxTag>1-click OAuth</ToolboxTag>
          </div>
          <SentryMcpPanel mcpOAuth={sentry.mcpOAuth} />
        </div>
        <div className="grid gap-3 border-t border-dashboard-border-subtle pt-4">
          <div className="grid gap-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="m-0 text-sm font-semibold text-dashboard-text">
                2. Full Junior flow (inbound alerts &amp; CLI tokens)
              </h3>
              <ToolboxTag>Optional</ToolboxTag>
            </div>
            <p className="m-0 text-xs text-dashboard-text-muted">
              Create a Sentry internal integration to let Sentry push new issues
              and metric alerts into Junior automatically, or add an OAuth app
              for per-user Sentry sign-in.
            </p>
          </div>
          {sentry.orgSlug ? (
            <dl className="m-0 grid gap-1">
              <DetailLine label="Organization">
                {sentry.orgName
                  ? `${sentry.orgName} (${sentry.orgSlug})`
                  : sentry.orgSlug}
              </DetailLine>
              {sentry.projectsCount === undefined ? null : (
                <DetailLine label="Projects">{sentry.projectsCount}</DetailLine>
              )}
            </dl>
          ) : null}
          <SentryDeepLinksPanel guide={sentry.guide} orgSlug={orgSlug} />
          <SentryCredentialsForm
            canDisconnect={sentry.hasToolboxOverrides}
            onOrgSlugChange={setOrgSlug}
            orgSlug={orgSlug}
          />
        </div>
      </div>
    </Card>
  );
}

/** The one-click Sentry MCP OAuth connection: connect, reconnect, or drop it. */
function SentryMcpPanel(props: { mcpOAuth: SentryMcpOAuth }) {
  const { mcpOAuth } = props;
  const start = useStartSentryMcpOAuth();
  const disconnect = useDisconnectMcpOAuth();
  // The browser leaves for Sentry on success, so keep the button busy.
  const busy = start.isPending || start.isSuccess || disconnect.isPending;
  const error = start.error ?? disconnect.error;
  const connectedBy = [
    mcpOAuth.connectedBy ? `by ${mcpOAuth.connectedBy}` : undefined,
    mcpOAuth.connectedAtMs === undefined
      ? undefined
      : formatRelativeTime(mcpOAuth.connectedAtMs),
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <div className={toolboxRowClass}>
      {mcpOAuth.connected ? (
        <div className="grid gap-1">
          <span className="flex flex-wrap items-center gap-2">
            <StatusChip tone="success">Connected</StatusChip>
            <ToolboxTag>Sentry MCP</ToolboxTag>
          </span>
          {connectedBy ? (
            <span className="text-xs text-dashboard-text-muted">
              Connected {connectedBy}
            </span>
          ) : null}
        </div>
      ) : (
        <p className="m-0 text-sm text-dashboard-text-muted">
          Sign in to Sentry once. The agent uses this connection for the whole
          team.
        </p>
      )}
      {error ? (
        <InlineError>
          {toolboxErrorMessage(error, "Could not connect Sentry.")}
        </InlineError>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {mcpOAuth.connected ? (
          <>
            <Button
              disabled={busy}
              onClick={() => start.mutate()}
              variant="outline"
            >
              {start.isPending || start.isSuccess
                ? "Opening Sentry…"
                : "Reconnect"}
            </Button>
            <Button
              disabled={busy || !mcpOAuth.connectionId}
              onClick={() => {
                if (mcpOAuth.connectionId) {
                  disconnect.mutate(mcpOAuth.connectionId);
                }
              }}
              variant="destructive"
            >
              Disconnect
            </Button>
          </>
        ) : (
          <Button disabled={busy} onClick={() => start.mutate()}>
            {start.isPending || start.isSuccess
              ? "Opening Sentry…"
              : "Connect Sentry"}
          </Button>
        )}
      </div>
    </div>
  );
}

function CopyRow(props: { label: string; value: string }) {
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

function SentryDeepLinksPanel(props: { guide: SentryGuide; orgSlug: string }) {
  const { guide } = props;
  const [callbackUrl, serviceAccountCallbackUrl] = guide.oauthCallbackUrls;
  return (
    <div className={toolboxInsetClass}>
      <div className="flex flex-wrap gap-2">
        <OutboundLink
          className={buttonVariants({ variant: "outline" })}
          href={forOrg(guide.internalIntegrationUrl, props.orgSlug)}
        >
          Create Sentry internal integration
        </OutboundLink>
        <OutboundLink
          className={buttonVariants({ variant: "outline" })}
          href={guide.oauthApplicationUrl}
        >
          Create Sentry OAuth app
        </OutboundLink>
      </div>
      <CopyRow label="Webhook URL" value={guide.webhookUrl} />
      <Collapsible>
        <DisclosureTrigger>
          Required permissions, callback URLs &amp; metric alerts
        </DisclosureTrigger>
        <CollapsibleContent className="mt-3 grid gap-3">
          {callbackUrl ? (
            <CopyRow label="OAuth callback URL" value={callbackUrl} />
          ) : null}
          {serviceAccountCallbackUrl ? (
            <CopyRow
              label="Service account callback URL"
              value={serviceAccountCallbackUrl}
            />
          ) : null}
          <dl className="m-0 grid gap-1 text-xs">
            <GuideList
              label="Read token permissions"
              values={guide.readTokenPermissions.map(
                (permission) => `${permission.resource}: Read`,
              )}
            />
            <GuideList label="Webhook events" values={guide.webhookEvents} />
            <GuideList label="OAuth scopes" values={guide.oauthScopes} />
          </dl>
          <div className="grid gap-1 text-xs">
            <span className="text-dashboard-text-muted">Metric alerts</span>
            <ol className="m-0 grid gap-0.5 pl-4 text-dashboard-text">
              {guide.metricAlertSteps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

function GuideList(props: { label: string; values: string[] }) {
  return (
    <div className="flex flex-wrap gap-x-2">
      <dt className="text-dashboard-text-muted">{props.label}</dt>
      <dd className="m-0 font-mono text-dashboard-text">
        {props.values.join(", ")}
      </dd>
    </div>
  );
}

function SentryCredentialsForm(props: {
  canDisconnect: boolean;
  onOrgSlugChange(value: string): void;
  orgSlug: string;
}) {
  const [readToken, setReadToken] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const configure = useConfigureSentry();
  const disconnect = useDisconnectToolboxProvider("sentry");
  const filled = (value: string) => (value.trim() ? value.trim() : undefined);
  const error = configure.error ?? disconnect.error;

  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        configure.mutate(
          {
            orgSlug: filled(props.orgSlug),
            readToken: filled(readToken),
            webhookSecret: filled(webhookSecret),
            clientId: filled(clientId),
            clientSecret: filled(clientSecret),
          },
          {
            onSuccess: () => {
              setReadToken("");
              setWebhookSecret("");
              setClientSecret("");
            },
          },
        );
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <SecretField
          id="toolbox-sentry-org"
          label="Organization slug"
          onChange={props.onOrgSlugChange}
          plain
          value={props.orgSlug}
        />
        <SecretField
          description="Checked with Sentry before it is saved."
          id="toolbox-sentry-read-token"
          label="Read token"
          onChange={setReadToken}
          value={readToken}
        />
        <SecretField
          id="toolbox-sentry-webhook-secret"
          label="Webhook secret"
          onChange={setWebhookSecret}
          value={webhookSecret}
        />
      </div>
      <Collapsible>
        <DisclosureTrigger>OAuth client (optional)</DisclosureTrigger>
        <CollapsibleContent className="mt-3 grid gap-3 sm:grid-cols-2">
          <SecretField
            id="toolbox-sentry-client-id"
            label="Client ID"
            onChange={setClientId}
            plain
            value={clientId}
          />
          <SecretField
            id="toolbox-sentry-client-secret"
            label="Client secret"
            onChange={setClientSecret}
            value={clientSecret}
          />
        </CollapsibleContent>
      </Collapsible>
      <p className="m-0 text-xs text-dashboard-text-muted">
        Leave a field empty to keep its saved value.
      </p>
      {error ? (
        <InlineError>
          {toolboxErrorMessage(error, "Could not save Sentry.")}
        </InlineError>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button disabled={configure.isPending} type="submit">
          {configure.isPending ? "Verifying…" : "Save and verify"}
        </Button>
        {props.canDisconnect ? (
          <Button
            disabled={disconnect.isPending}
            onClick={() => disconnect.mutate()}
            type="button"
            variant="destructive"
          >
            Disconnect
          </Button>
        ) : null}
      </div>
    </form>
  );
}

function SecretField(props: {
  description?: string;
  id: string;
  label: string;
  onChange(value: string): void;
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
        type={props.plain ? "text" : "password"}
        value={props.value}
      />
      {props.description ? (
        <FieldDescription>{props.description}</FieldDescription>
      ) : null}
    </Field>
  );
}
