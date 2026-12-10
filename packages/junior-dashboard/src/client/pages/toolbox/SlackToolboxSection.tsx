import { useState } from "react";
import type { ToolboxOverview } from "@sentry/junior/api/schema";

import { CopyButton, useCopyText } from "../../components/CopyButton";
import { InlineError } from "../../components/InlineError";
import { OutboundLink } from "../../components/OutboundLink";
import { StatusChip } from "../../components/StatusChip";
import { Card } from "../../components/layout/Card";
import { Button, buttonVariants } from "../../components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
} from "../../components/ui/collapsible";
import { Field, FieldDescription } from "../../components/ui/field";
import {
  CopyRow,
  DetailLine,
  DisclosureTrigger,
  LogoDownloadLink,
  SecretField,
  SourceChip,
  toolboxInsetClass,
} from "./toolboxParts";
import {
  toolboxErrorMessage,
  useDisconnectToolboxProvider,
  useSaveSlack,
  useVerifySlack,
} from "./toolboxQueries";

type SlackStatus = ToolboxOverview["slack"];

const STATUS_CHIP = {
  connected: { label: "Connected", tone: "success" },
  partial: { label: "Partly set up", tone: "warning" },
  not_configured: { label: "Not connected", tone: "neutral" },
} as const;

const stepHeadingClass = "m-0 text-sm font-semibold text-dashboard-text";
const hintClass = "m-0 text-xs text-dashboard-text-muted";

/** Where the Slack credentials come from and whether both are set. */
export function SlackStatusChips(props: { slack: SlackStatus }) {
  const { slack } = props;
  const chip = STATUS_CHIP[slack.status];
  return (
    <>
      {slack.status === "not_configured" ? null : (
        <SourceChip source={slack.source} />
      )}
      <StatusChip tone={chip.tone}>{chip.label}</StatusChip>
    </>
  );
}

/**
 * Create the Slack app from a prefilled manifest in one click, then save
 * its signing secret and bot token, checked live with Slack.
 */
export function SlackToolboxSection(props: { slack: SlackStatus }) {
  const { slack } = props;
  // Kept here, since the first save swaps the setup view for the connected one.
  const [justSaved, setJustSaved] = useState(false);
  const onSaved = () => setJustSaved(true);
  return (
    <Card padding="md">
      {slack.status === "connected" ? (
        <SlackConnected justSaved={justSaved} onSaved={onSaved} slack={slack} />
      ) : (
        <SlackSetup onSaved={onSaved} slack={slack} />
      )}
    </Card>
  );
}

function SlackSetup(props: { slack: SlackStatus; onSaved(): void }) {
  const { slack } = props;
  return (
    <div className="grid gap-5">
      <div className="grid gap-3">
        <div className="grid gap-1">
          <h3 className={stepHeadingClass}>1. Create and install the app</h3>
          <p className={hintClass}>
            {slack.createAppUrl
              ? "Slack opens with every scope, event, and request URL filled in. Create the app, then click Install to Workspace under OAuth & Permissions. Ignore any unverified Request URL warning until step 3."
              : "Slack needs a public HTTPS URL. Set JUNIOR_BASE_URL, or paste the manifest once this deployment is public."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {slack.createAppUrl ? (
            <OutboundLink
              className={buttonVariants()}
              href={slack.createAppUrl}
            >
              Create Slack app
            </OutboundLink>
          ) : null}
          <CopyManifestButton yaml={slack.manifestYaml} />
          <LogoDownloadLink />
        </div>
        <p className={hintClass}>
          Upload the logo under Basic Information, in Display Information.
        </p>
      </div>
      <div className="grid gap-3 border-t border-dashboard-border-subtle pt-4">
        <div className="grid gap-1">
          <h3 className={stepHeadingClass}>2. Paste credentials</h3>
          <p className={hintClass}>
            Copy the Signing Secret (not Client Secret or Verification Token)
            and the Bot User OAuth Token from the new app.
          </p>
        </div>
        {slack.signingSecretFromEnv || slack.botTokenFromEnv ? (
          <p className={hintClass}>
            The deployment env sets one value. Enter only the other here.
          </p>
        ) : null}
        <SlackCredentialsForm
          keepsSaved={slack.hasToolboxOverrides}
          onSaved={props.onSaved}
          primary
          slack={slack}
        />
        <p className={hintClass}>
          3. After saving, click Retry in Slack Event Subscriptions so Slack
          verifies the Request URL and starts sending events.
        </p>
      </div>
    </div>
  );
}

function CopyManifestButton(props: { yaml: string }) {
  const { copy, disabled, label } = useCopyText({
    getText: () => props.yaml,
    label: "Copy manifest",
  });
  return (
    <Button
      disabled={disabled}
      onClick={() => void copy()}
      type="button"
      variant="outline"
    >
      {label}
    </Button>
  );
}

/**
 * Slack checks the Request URL once, when the manifest creates the app, and
 * Junior cannot answer before it has the signing secret. So the Admin asks
 * Slack to check again in Event Subscriptions, or no events arrive.
 */
function RequestUrlStep(props: { slack: SlackStatus; emphasis: boolean }) {
  const { slack, emphasis } = props;
  const link = (
    <OutboundLink
      className={emphasis ? buttonVariants() : undefined}
      href={slack.eventSubscriptionsUrl}
    >
      Open Event Subscriptions
    </OutboundLink>
  );
  if (!emphasis) {
    return (
      <p className={hintClass}>
        No events arriving? Click Retry or Verify next to the Request URL in
        Event Subscriptions. {link}
      </p>
    );
  }
  return (
    <div className={toolboxInsetClass} role="status">
      <div className="grid gap-1">
        <h3 className={stepHeadingClass}>Next: verify the Request URL</h3>
        <p className={hintClass}>
          With the signing secret saved, Slack's check can pass now. In Event
          Subscriptions, click Retry or Verify next to the Request URL, then
          Save Changes, so events start to arrive.
        </p>
      </div>
      <div>{link}</div>
    </div>
  );
}

function SlackConnected(props: {
  slack: SlackStatus;
  justSaved: boolean;
  onSaved(): void;
}) {
  const { slack } = props;
  const verify = useVerifySlack();
  const disconnect = useDisconnectToolboxProvider("slack");
  const fromEnv = slack.source === "env";
  const result = verify.data;
  return (
    <div className="grid gap-4">
      {props.justSaved ? <RequestUrlStep emphasis slack={slack} /> : null}
      <dl className="m-0 grid gap-1">
        {slack.teamName || slack.teamId ? (
          <DetailLine label="Workspace">
            {slack.teamName ?? slack.teamId}
          </DetailLine>
        ) : null}
        {slack.botName || slack.botUserId ? (
          <DetailLine label="Bot">
            {slack.botName
              ? `@${slack.botName}${slack.botUserId ? ` (${slack.botUserId})` : ""}`
              : slack.botUserId}
          </DetailLine>
        ) : null}
      </dl>
      <CopyRow label="Request URL" value={slack.webhookUrl} />
      {props.justSaved ? null : (
        <RequestUrlStep emphasis={false} slack={slack} />
      )}
      {fromEnv ? (
        <p className={hintClass}>
          Deployment env vars set these credentials. Change them there.
        </p>
      ) : null}
      {result?.ok ? (
        <p className="m-0 text-sm text-dashboard-text-muted">
          Connected to {result.teamName ?? result.teamId} as @
          {result.botName ?? result.botUserId}.
        </p>
      ) : null}
      {result && !result.ok ? <InlineError>{result.error}</InlineError> : null}
      {verify.isError || disconnect.isError ? (
        <InlineError>
          {toolboxErrorMessage(
            verify.error ?? disconnect.error,
            "Could not reach Slack.",
          )}
        </InlineError>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={verify.isPending}
          onClick={() => verify.mutate()}
          variant="outline"
        >
          {verify.isPending ? "Checking…" : "Verify connection"}
        </Button>
        <LogoDownloadLink />
        {slack.appSettingsUrl ? (
          <OutboundLink
            className={buttonVariants({ variant: "ghost" })}
            href={slack.appSettingsUrl}
          >
            App settings
          </OutboundLink>
        ) : null}
        {slack.hasToolboxOverrides ? (
          <Button
            disabled={disconnect.isPending}
            onClick={() => {
              // An old check result must not outlive the credentials.
              verify.reset();
              disconnect.mutate();
            }}
            variant="destructive"
          >
            Disconnect
          </Button>
        ) : null}
      </div>
      <Collapsible>
        <DisclosureTrigger>App manifest</DisclosureTrigger>
        <CollapsibleContent className="mt-3 grid gap-2">
          <p className={hintClass}>
            To update an existing app, paste this under App Manifest in the
            Slack app settings.
          </p>
          <div className="flex items-start gap-1">
            <pre className="m-0 max-h-72 min-w-0 flex-1 overflow-auto rounded-md border border-dashboard-border-emphasis bg-dashboard-ink p-3 font-mono text-xs text-dashboard-text">
              {slack.manifestYaml}
            </pre>
            <CopyButton
              getText={() => slack.manifestYaml}
              label="Copy manifest"
            />
          </div>
        </CollapsibleContent>
      </Collapsible>
      {fromEnv ? null : (
        <Collapsible>
          <DisclosureTrigger>Replace credentials</DisclosureTrigger>
          <CollapsibleContent className="mt-3">
            <SlackCredentialsForm
              keepsSaved
              onSaved={() => {
                // The old check named the replaced credentials.
                verify.reset();
                props.onSaved();
              }}
              primary={false}
              slack={slack}
            />
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
}

/** A credential that the deployment env sets, so the form does not ask. */
function EnvManagedField(props: { label: string; envName: string }) {
  return (
    <Field>
      {/* No input, so a plain name, not a label for a control. */}
      <span className="text-sm font-semibold text-dashboard-text">
        {props.label}
      </span>
      <p className="m-0 text-sm text-dashboard-text-muted">
        Managed by deployment env
      </p>
      <FieldDescription>
        {props.envName} sets it. Change it there.
      </FieldDescription>
    </Field>
  );
}

function SlackCredentialsForm(props: {
  slack: SlackStatus;
  /** The Toolbox saved values, so an empty field keeps one. */
  keepsSaved: boolean;
  /** Show Save as the view's primary action. */
  primary: boolean;
  onSaved(): void;
}) {
  const { signingSecretFromEnv, botTokenFromEnv } = props.slack;
  const [signingSecret, setSigningSecret] = useState("");
  const [botToken, setBotToken] = useState("");
  const [checked, setChecked] = useState(false);
  const save = useSaveSlack();
  const token = botToken.trim();
  const secret = signingSecret.trim();
  const tokenError =
    !botTokenFromEnv && checked && token && !token.startsWith("xoxb-")
      ? "The bot token starts with xoxb-."
      : undefined;
  const secretWarning =
    !signingSecretFromEnv && secret && !/^[a-f0-9]{32}$/i.test(secret)
      ? "Slack signing secrets are usually 32 hex characters. Double-check you copied Signing Secret under Basic Information → App Credentials, not Verification Token or a bot token."
      : undefined;
  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        setChecked(true);
        if (!botTokenFromEnv && token && !token.startsWith("xoxb-")) return;
        save.mutate(
          {
            // Env wins over a field it sets, so the form never sends one.
            signingSecret: signingSecretFromEnv
              ? undefined
              : signingSecret.trim() || undefined,
            botToken: botTokenFromEnv ? undefined : token || undefined,
          },
          {
            onSuccess: () => {
              setSigningSecret("");
              setBotToken("");
              setChecked(false);
              props.onSaved();
            },
          },
        );
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {signingSecretFromEnv ? (
          <EnvManagedField
            envName="SLACK_SIGNING_SECRET"
            label="Signing secret"
          />
        ) : (
          <SecretField
            description="Basic Information → App Credentials → Signing Secret (32-char hex — not Client Secret or Verification Token)."
            id="toolbox-slack-signing-secret"
            label="Signing secret"
            onChange={setSigningSecret}
            value={signingSecret}
          />
        )}
        {botTokenFromEnv ? (
          <EnvManagedField
            envName="SLACK_BOT_TOKEN"
            label="Bot User OAuth Token"
          />
        ) : (
          <SecretField
            description="OAuth & Permissions, after you install the app."
            id="toolbox-slack-bot-token"
            label="Bot User OAuth Token"
            onChange={setBotToken}
            placeholder="xoxb-…"
            value={botToken}
          />
        )}
      </div>
      {props.keepsSaved ? (
        <p className={hintClass}>
          Leave a field empty to keep its saved value.
        </p>
      ) : null}
      {secretWarning ? <p className={hintClass}>{secretWarning}</p> : null}
      {tokenError ? <InlineError>{tokenError}</InlineError> : null}
      {save.isError ? (
        <InlineError>
          {toolboxErrorMessage(save.error, "Could not save Slack.")}
        </InlineError>
      ) : null}
      <div>
        <Button
          disabled={save.isPending}
          type="submit"
          variant={props.primary ? "default" : "outline"}
        >
          {save.isPending ? "Verifying…" : "Save and verify"}
        </Button>
      </div>
    </form>
  );
}
