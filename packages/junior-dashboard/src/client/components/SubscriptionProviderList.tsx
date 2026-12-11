import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { ZodType } from "zod";
import {
  disconnectModelSubscriptionResponseSchema,
  pollOpenAICodexSubscriptionResponseSchema,
  startModelSubscriptionAuthResponseSchema,
  type ModelSubscriptionProvider,
  type ModelSubscriptionProviderStatus,
  type StartModelSubscriptionAuthResponse,
} from "@sentry/junior/api/schema";
import { CopyButton } from "./CopyButton";
import { OutboundLink } from "./OutboundLink";
import { Card } from "./layout/Card";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { del, post } from "../http";
import { dashboardInlineLinkClass } from "../styles";

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function connectionDetail(provider: ModelSubscriptionProviderStatus): string {
  const parts = ["Connected"];
  if (provider.accountId) parts.push(provider.accountId);
  if (provider.expired) parts.push("refreshes on next turn");
  return parts.join(" · ");
}

/**
 * Connect, reconnect, or disconnect Claude and ChatGPT OAuth subscriptions.
 * Shared by Settings → Models (personal) and Admin → Models (workspace).
 */
export function SubscriptionProviderList<TComplete>(props: {
  allowed: boolean;
  basePath: string;
  completeSchema: ZodType<TComplete>;
  confirmDisconnect?: boolean;
  onComplete: (updated?: TComplete) => void;
  onError: (message: string | null) => void;
  providers: readonly ModelSubscriptionProviderStatus[];
}) {
  const {
    allowed,
    basePath,
    completeSchema,
    confirmDisconnect = false,
    onComplete,
    onError,
    providers,
  } = props;
  const [activeAuth, setActiveAuth] =
    useState<StartModelSubscriptionAuthResponse | null>(null);
  const [confirmingProvider, setConfirmingProvider] =
    useState<ModelSubscriptionProvider | null>(null);

  const startAuth = useMutation({
    mutationFn: (provider: ModelSubscriptionProvider) =>
      post(
        startModelSubscriptionAuthResponseSchema,
        `${basePath}/${encodeURIComponent(provider)}/start`,
        {},
      ),
    onMutate: () => {
      onError(null);
      setConfirmingProvider(null);
    },
    onSuccess: (started) => {
      setActiveAuth(started);
      if (started.flow === "copy_code") {
        window.open(started.authorizationUrl, "_blank", "noopener,noreferrer");
      }
    },
    onError: (cause) => onError(errorText(cause, "Could not start sign-in.")),
  });

  const disconnect = useMutation({
    mutationFn: (provider: ModelSubscriptionProvider) =>
      del(
        disconnectModelSubscriptionResponseSchema,
        `${basePath}/${encodeURIComponent(provider)}`,
      ),
    onMutate: () => {
      onError(null);
      setActiveAuth(null);
      setConfirmingProvider(null);
    },
    onSuccess: () => onComplete(),
    onError: (cause) => onError(errorText(cause, "Could not disconnect.")),
  });

  const rows = allowed
    ? providers
    : providers.filter((provider) => provider.connected);
  const busy = startAuth.isPending || disconnect.isPending;

  if (rows.length === 0) {
    return null;
  }

  return (
    <Card
      className="mb-0 divide-y divide-dashboard-border"
      padding="none"
      variant="raised"
    >
      {rows.map((provider) => (
        <ProviderRow
          activeAuth={
            activeAuth?.provider === provider.provider ? activeAuth : null
          }
          allowed={allowed}
          basePath={basePath}
          busy={busy}
          completeSchema={completeSchema}
          confirmingDisconnect={confirmingProvider === provider.provider}
          hasAnyActiveAuth={activeAuth !== null}
          key={provider.provider}
          onCancel={() => setActiveAuth(null)}
          onCancelDisconnect={() => setConfirmingProvider(null)}
          onConnect={() => startAuth.mutate(provider.provider)}
          onConnected={(updated) => {
            setActiveAuth(null);
            onComplete(updated);
          }}
          onDisconnect={() => {
            if (confirmDisconnect && confirmingProvider !== provider.provider) {
              setConfirmingProvider(provider.provider);
              return;
            }
            disconnect.mutate(provider.provider);
          }}
          onError={(message) => {
            setActiveAuth(null);
            onError(message);
          }}
          provider={provider}
        />
      ))}
    </Card>
  );
}

function ProviderRow<TComplete>(props: {
  activeAuth: StartModelSubscriptionAuthResponse | null;
  allowed: boolean;
  basePath: string;
  busy: boolean;
  completeSchema: ZodType<TComplete>;
  confirmingDisconnect: boolean;
  hasAnyActiveAuth: boolean;
  onCancel: () => void;
  onCancelDisconnect: () => void;
  onConnect: () => void;
  onConnected: (updated?: TComplete) => void;
  onDisconnect: () => void;
  onError: (message: string) => void;
  provider: ModelSubscriptionProviderStatus;
}) {
  const { activeAuth, basePath, completeSchema, provider } = props;
  return (
    <div className="grid gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="m-0 text-sm font-medium text-dashboard-text">
            {provider.displayName}
          </p>
          {provider.connected ? (
            <p className="mt-0.5 mb-0 text-xs text-dashboard-text-muted">
              {connectionDetail(provider)}
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          {provider.connected && !activeAuth ? (
            props.confirmingDisconnect ? (
              <>
                <Button
                  aria-label={`Confirm disconnect ${provider.displayName}`}
                  disabled={props.busy}
                  onClick={props.onDisconnect}
                  type="button"
                  variant="destructive"
                >
                  Confirm disconnect
                </Button>
                <Button
                  disabled={props.busy}
                  onClick={props.onCancelDisconnect}
                  type="button"
                  variant="ghost"
                >
                  Cancel
                </Button>
              </>
            ) : (
              <Button
                aria-label={`Disconnect ${provider.displayName}`}
                disabled={props.busy || props.hasAnyActiveAuth}
                onClick={props.onDisconnect}
                type="button"
                variant="ghost"
              >
                Disconnect
              </Button>
            )
          ) : null}
          {props.allowed && !activeAuth && !props.confirmingDisconnect ? (
            <Button
              aria-label={`${provider.connected ? "Reconnect" : "Connect"} ${provider.displayName}`}
              disabled={props.busy}
              onClick={props.onConnect}
              type="button"
              variant="outline"
            >
              {provider.connected ? "Reconnect" : "Connect"}
            </Button>
          ) : null}
        </div>
      </div>
      {activeAuth?.flow === "copy_code" ? (
        <CopyCodeSignIn
          auth={activeAuth}
          basePath={basePath}
          completeSchema={completeSchema}
          onCancel={props.onCancel}
          onConnected={props.onConnected}
          onError={props.onError}
        />
      ) : null}
      {activeAuth?.flow === "device_code" ? (
        <DeviceCodeSignIn
          auth={activeAuth}
          basePath={basePath}
          onCancel={props.onCancel}
          onConnected={() => props.onConnected()}
          onError={props.onError}
        />
      ) : null}
    </div>
  );
}

function CopyCodeSignIn<TComplete>(props: {
  auth: Extract<StartModelSubscriptionAuthResponse, { flow: "copy_code" }>;
  basePath: string;
  completeSchema: ZodType<TComplete>;
  onCancel: () => void;
  onConnected: (updated: TComplete) => void;
  onError: (message: string) => void;
}) {
  const [code, setCode] = useState("");
  const complete = useMutation({
    mutationFn: () =>
      post(props.completeSchema, `${props.basePath}/anthropic/complete`, {
        sessionId: props.auth.sessionId,
        code: code.trim(),
      }),
    onSuccess: props.onConnected,
    onError: (cause) =>
      props.onError(errorText(cause, "Could not finish sign-in.")),
  });
  return (
    <form
      className="grid gap-3 rounded-md border border-dashboard-border-emphasis bg-dashboard-ink p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (code.trim()) complete.mutate();
      }}
    >
      <p className="m-0 text-xs text-dashboard-text-muted">
        Sign in on the{" "}
        <OutboundLink
          className={dashboardInlineLinkClass}
          href={props.auth.authorizationUrl}
        >
          Claude page
        </OutboundLink>{" "}
        that opened, then paste the code it shows.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="Claude authorization code"
          className="min-w-0 flex-1 font-mono text-xs"
          onValueChange={setCode}
          placeholder="code#state"
          value={code}
        />
        <Button disabled={complete.isPending || !code.trim()} type="submit">
          Finish
        </Button>
        <Button onClick={props.onCancel} type="button" variant="ghost">
          Cancel
        </Button>
      </div>
    </form>
  );
}

function DeviceCodeSignIn(props: {
  auth: Extract<StartModelSubscriptionAuthResponse, { flow: "device_code" }>;
  basePath: string;
  onCancel: () => void;
  onConnected: () => void;
  onError: (message: string) => void;
}) {
  const { auth, basePath } = props;
  // The parent passes new callbacks on each render; the poll keeps running.
  const callbacks = useRef(props);
  callbacks.current = props;
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const delayMs = Math.max(auth.intervalSeconds, 3) * 1000;
    const schedule = () => {
      if (cancelled) return;
      timer = window.setTimeout(() => {
        void post(
          pollOpenAICodexSubscriptionResponseSchema,
          `${basePath}/openai-codex/poll`,
          { sessionId: auth.sessionId },
        ).then(
          (result) => {
            if (cancelled) return;
            if (result.status === "connected") {
              callbacks.current.onConnected();
            } else {
              schedule();
            }
          },
          (cause: unknown) => {
            if (!cancelled) {
              callbacks.current.onError(errorText(cause, "Sign-in failed."));
            }
          },
        );
      }, delayMs);
    };
    schedule();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [auth, basePath]);
  return (
    <div className="grid gap-3 rounded-md border border-dashboard-border-emphasis bg-dashboard-ink p-3">
      <p className="m-0 text-xs text-dashboard-text-muted" role="status">
        Open{" "}
        <OutboundLink
          className={dashboardInlineLinkClass}
          href={auth.verificationUri}
        >
          {auth.verificationUri}
        </OutboundLink>
        , sign in to ChatGPT, and enter this code. This page updates when you
        approve.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <code className="rounded border border-dashboard-border-strong px-2.5 py-1 font-mono text-sm font-semibold tracking-wider text-dashboard-text">
          {auth.userCode}
        </code>
        <CopyButton getText={() => auth.userCode} label="Copy code" />
        <Button onClick={props.onCancel} type="button" variant="ghost">
          Cancel
        </Button>
      </div>
    </div>
  );
}
