import { useEffect, useState } from "react";
import type { ToolboxOverview } from "@sentry/junior/api/schema";

import { InlineError } from "../../components/InlineError";
import { OutboundLink } from "../../components/OutboundLink";
import { StatusChip } from "../../components/StatusChip";
import { Card } from "../../components/layout/Card";
import { Button, buttonVariants } from "../../components/ui/button";
import { Field, FieldLabel } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { GitHubRepositoryPicker } from "./GitHubRepositoryPicker";
import { DetailLine, LogoDownloadLink, SourceChip } from "./toolboxParts";
import {
  toolboxErrorMessage,
  useDisconnectToolboxProvider,
  useStartGitHubInstall,
  useStartGitHubManifest,
} from "./toolboxQueries";

type GitHubStatus = ToolboxOverview["github"];

/**
 * Run `reset` when the browser shows this page again from its back/forward
 * cache, as after Back from GitHub, so a "going to GitHub" state clears.
 */
function useResetOnPageShow(reset: () => void) {
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) reset();
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, [reset]);
}

const STATUS_CHIP = {
  connected: { label: "Connected", tone: "success" },
  app_created_needs_install: { label: "Needs install", tone: "warning" },
  not_configured: { label: "Not connected", tone: "neutral" },
} as const;

/** Where the GitHub App comes from and how far its setup got. */
export function GitHubStatusChips(props: { github: GitHubStatus }) {
  const { github } = props;
  const chip = STATUS_CHIP[github.status];
  return (
    <>
      {github.status === "not_configured" ? null : (
        <SourceChip source={github.source} />
      )}
      <StatusChip tone={chip.tone}>{chip.label}</StatusChip>
    </>
  );
}

/**
 * Create the deployment's GitHub App in one click, install it on an org, and
 * turn the org's repositories into Workspaces.
 */
export function GitHubToolboxSection(props: { github: GitHubStatus }) {
  const { github } = props;
  return (
    <Card padding="md">
      {github.status === "not_configured" ? (
        <CreateGitHubAppForm />
      ) : (
        <div className="grid gap-4">
          <GitHubAppDetails github={github} />
          {github.status === "connected" ? <GitHubRepositoryPicker /> : null}
        </div>
      )}
    </Card>
  );
}

function CreateGitHubAppForm() {
  const [org, setOrg] = useState("");
  const [appName, setAppName] = useState("");
  const start = useStartGitHubManifest();
  useResetOnPageShow(start.reset);
  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        // One manifest per click: a second submit would open a second App.
        if (start.isPending || start.isSuccess) return;
        // An empty field is left out of the request.
        start.mutate({
          org: org.trim() || undefined,
          appName: appName.trim() || undefined,
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="toolbox-github-org">
            GitHub organization (optional)
          </FieldLabel>
          <Input
            autoComplete="off"
            id="toolbox-github-org"
            onValueChange={setOrg}
            placeholder="my-org"
            value={org}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="toolbox-github-app-name">
            App name (optional)
          </FieldLabel>
          <Input
            autoComplete="off"
            id="toolbox-github-app-name"
            maxLength={34}
            onValueChange={setAppName}
            value={appName}
          />
        </Field>
      </div>
      <p className="m-0 text-xs text-dashboard-text-muted">
        Leave the organization empty to create the app on your personal account.
        GitHub asks you to confirm, then you install the app.
      </p>
      {start.isError ? (
        <InlineError>
          {toolboxErrorMessage(start.error, "Could not start GitHub setup.")}
        </InlineError>
      ) : null}
      <div>
        <Button disabled={start.isPending || start.isSuccess} type="submit">
          {start.isPending || start.isSuccess
            ? "Opening GitHub…"
            : "Create GitHub App"}
        </Button>
      </div>
    </form>
  );
}

/**
 * GitHub takes an App logo only in its settings page, not in the manifest
 * or the API, so offer the file and the page side by side.
 */
function GitHubAppLogo(props: {
  settingsUrl: string | undefined;
  appPageUrl: string | undefined;
}) {
  // An App saved before its owner was kept has no settings link. Its public
  // page links on to the settings for the App's owner.
  const link = props.settingsUrl
    ? { href: props.settingsUrl, label: "App settings" }
    : props.appPageUrl
      ? { href: props.appPageUrl, label: "App page" }
      : undefined;
  return (
    <div className="grid gap-1.5">
      <div className="flex flex-wrap gap-2">
        <LogoDownloadLink />
        {link ? (
          <OutboundLink
            className={buttonVariants({ variant: "ghost" })}
            href={link.href}
          >
            {link.label}
          </OutboundLink>
        ) : null}
      </div>
      <p className="m-0 text-xs text-dashboard-text-muted">
        Upload the logo in the App settings under Display information.
      </p>
    </div>
  );
}

function GitHubAppDetails(props: { github: GitHubStatus }) {
  const { github } = props;
  const disconnect = useDisconnectToolboxProvider("github");
  const install = useStartGitHubInstall();
  useResetOnPageShow(install.reset);
  const installing = install.isPending || install.isSuccess;
  return (
    <div className="grid gap-3">
      {github.status === "app_created_needs_install" && github.appSlug ? (
        <div className="grid gap-2">
          <p className="m-0 text-sm text-dashboard-text">
            The app exists. Install it on your organization to finish.
          </p>
          {install.isError ? (
            <InlineError>
              {toolboxErrorMessage(
                install.error,
                "Could not start the installation.",
              )}
            </InlineError>
          ) : null}
          <div>
            <Button
              disabled={installing}
              onClick={() => {
                if (!installing) install.mutate();
              }}
            >
              {installing ? "Opening GitHub…" : "Install GitHub App on org"}
            </Button>
          </div>
        </div>
      ) : null}
      <dl className="m-0 grid gap-1">
        {github.appSlug ? (
          <DetailLine label="App">
            {github.htmlUrl ? (
              <OutboundLink href={github.htmlUrl}>
                {github.appSlug}
              </OutboundLink>
            ) : (
              github.appSlug
            )}
          </DetailLine>
        ) : null}
        {github.accountLogin ? (
          <DetailLine label="Account">{github.accountLogin}</DetailLine>
        ) : null}
        {github.installationId ? (
          <DetailLine label="Installation">{github.installationId}</DetailLine>
        ) : null}
      </dl>
      <GitHubAppLogo
        appPageUrl={github.htmlUrl}
        settingsUrl={github.settingsUrl}
      />
      {disconnect.isError ? (
        <InlineError>
          {toolboxErrorMessage(disconnect.error, "Could not disconnect.")}
        </InlineError>
      ) : null}
      {github.hasToolboxOverrides ? (
        <div>
          <Button
            disabled={disconnect.isPending}
            onClick={() => disconnect.mutate()}
            variant="destructive"
          >
            Disconnect
          </Button>
        </div>
      ) : null}
    </div>
  );
}
