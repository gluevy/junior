import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  disconnectModelSubscriptionResponseSchema,
  modelSubscriptionsResponseSchema,
  pollOpenAICodexSubscriptionResponseSchema,
  startModelSubscriptionAuthResponseSchema,
  type ModelSubscriptionProvider,
  type ModelSubscriptionProviderStatus,
  type ModelSubscriptionsResponse,
  type StartModelSubscriptionAuthResponse,
} from "@sentry/junior/api/schema";
import { CopyButton } from "../../components/CopyButton";
import { FormNotice } from "../../components/FormNotice";
import { InlineError } from "../../components/InlineError";
import { OutboundLink } from "../../components/OutboundLink";
import { Card } from "../../components/layout/Card";
import { Button } from "../../components/ui/button";
import { Field, FieldDescription, FieldLabel } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { NativeSelect } from "../../components/ui/native-select";
import { del, fetchDashboardJson, post, put } from "../../http";
import { dashboardInlineLinkClass } from "../../styles";
import { SettingsSection } from "./SettingsPageLayout";

const queryKey = ["dashboard", "model-subscriptions"] as const;
const PATH = "/api/model-subscriptions";

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function connectionDetail(provider: ModelSubscriptionProviderStatus): string {
  const parts = ["Connected"];
  if (provider.accountId) parts.push(provider.accountId);
  if (provider.expired) parts.push("refreshes on your next turn");
  return parts.join(" · ");
}

/**
 * Let the signed-in person connect their own Claude or ChatGPT subscription
 * and pick the model that runs their own turns.
 */
export function PersonalModelSubscriptionsSection() {
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      fetchDashboardJson(modelSubscriptionsResponseSchema, PATH, signal),
    retry: false,
  });
  return (
    <SettingsSection
      anchor="models"
      description="Use your own Claude or ChatGPT subscription for your turns in Slack and the dashboard. It never runs anyone else's turns."
      title="Models"
    >
      {query.data ? (
        <SubscriptionsContent data={query.data} />
      ) : query.isError ? (
        <InlineError>Could not load your models. Try again.</InlineError>
      ) : (
        <p className="m-0 text-sm text-dashboard-text-muted" role="status">
          Loading your models…
        </p>
      )}
    </SettingsSection>
  );
}

function SubscriptionsContent({ data }: { data: ModelSubscriptionsResponse }) {
  const queryClient = useQueryClient();
  const [activeAuth, setActiveAuth] =
    useState<StartModelSubscriptionAuthResponse | null>(null);
  const [selectedModel, setSelectedModel] = useState(
    data.activeModelOverride ?? "",
  );
  const [error, setError] = useState<string | null>(null);
  const allowed = data.policy.allowPersonalSubscriptions;

  useEffect(() => {
    setSelectedModel(data.activeModelOverride ?? "");
  }, [data.activeModelOverride]);

  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey, exact: true });

  const startAuth = useMutation({
    mutationFn: (provider: ModelSubscriptionProvider) =>
      post(
        startModelSubscriptionAuthResponseSchema,
        `${PATH}/${encodeURIComponent(provider)}/start`,
        {},
      ),
    onMutate: () => setError(null),
    onSuccess: (started) => {
      setActiveAuth(started);
      if (started.flow === "copy_code") {
        window.open(started.authorizationUrl, "_blank", "noopener,noreferrer");
      }
    },
    onError: (cause) => setError(errorText(cause, "Could not start sign-in.")),
  });

  const disconnect = useMutation({
    mutationFn: (provider: ModelSubscriptionProvider) =>
      del(
        disconnectModelSubscriptionResponseSchema,
        `${PATH}/${encodeURIComponent(provider)}`,
      ),
    onMutate: () => setError(null),
    onSuccess: refresh,
    onError: (cause) => setError(errorText(cause, "Could not disconnect.")),
  });

  const saveModel = useMutation({
    mutationFn: (modelId: string | null) =>
      put(modelSubscriptionsResponseSchema, `${PATH}/active-model`, {
        modelId,
      }),
    onMutate: () => setError(null),
    onSuccess: (updated) => queryClient.setQueryData(queryKey, updated),
    onError: (cause) => setError(errorText(cause, "Could not save model.")),
  });

  const connected = data.providers.filter((provider) => provider.connected);
  // With personal subscriptions off, only a saved token needs a row, so
  // its owner can still remove it.
  const rows = allowed ? data.providers : connected;
  const busy = startAuth.isPending || disconnect.isPending;
  const gatewayFallback = data.policy.fallbackToGateway;
  const required = allowed && !gatewayFallback && !data.activeModelOverride;

  return (
    <div className="grid gap-4">
      {!allowed ? (
        <p className="m-0 text-sm text-dashboard-text-muted" role="status">
          Your workspace admins run every turn on Vercel AI Gateway, so personal
          subscriptions are off.
        </p>
      ) : null}
      {required ? (
        <FormNotice title="Your workspace requires a personal subscription">
          Connect Claude or ChatGPT and pick its model to run turns.
        </FormNotice>
      ) : null}

      {rows.length > 0 ? (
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
              busy={busy}
              key={provider.provider}
              onCancel={() => setActiveAuth(null)}
              onConnect={() => startAuth.mutate(provider.provider)}
              onConnected={(updated) => {
                setActiveAuth(null);
                if (updated) queryClient.setQueryData(queryKey, updated);
                else refresh();
              }}
              onDisconnect={() => disconnect.mutate(provider.provider)}
              onError={(message) => {
                setActiveAuth(null);
                setError(message);
              }}
              provider={provider}
            />
          ))}
        </Card>
      ) : null}

      {allowed ? (
        <Card className="mb-0" padding="md" variant="raised">
          <Field>
            <FieldLabel htmlFor="personal-active-model">
              Active model
            </FieldLabel>
            <div className="flex flex-wrap items-center gap-2">
              <NativeSelect
                aria-describedby="personal-active-model-help"
                className="min-w-0 flex-1"
                disabled={saveModel.isPending}
                id="personal-active-model"
                onChange={(event) => setSelectedModel(event.target.value)}
                value={selectedModel}
              >
                {/* Without AI Gateway fallback, a turn with no subscription
                    model fails, so the default is not a choice. */}
                {gatewayFallback ? (
                  <option value="">
                    Workspace default (AI Gateway) · {data.defaultModelId}
                  </option>
                ) : (
                  <option disabled value="">
                    Select a connected subscription model
                  </option>
                )}
                {connected.map((provider) => (
                  <optgroup
                    key={provider.provider}
                    label={provider.displayName}
                  >
                    {provider.models.map((model) => (
                      <option key={model.id} value={model.id}>
                        {model.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </NativeSelect>
              <Button
                disabled={
                  saveModel.isPending ||
                  selectedModel === (data.activeModelOverride ?? "") ||
                  (!gatewayFallback && !selectedModel)
                }
                onClick={() => saveModel.mutate(selectedModel || null)}
                type="button"
                variant="outline"
              >
                Save
              </Button>
            </div>
            <FieldDescription id="personal-active-model-help">
              {connected.length > 0
                ? "Applies to your next turn."
                : "Connect a subscription to choose one of its models."}
            </FieldDescription>
          </Field>
        </Card>
      ) : null}

      {error ? <InlineError>{error}</InlineError> : null}
    </div>
  );
}

function ProviderRow(props: {
  activeAuth: StartModelSubscriptionAuthResponse | null;
  allowed: boolean;
  busy: boolean;
  onCancel: () => void;
  onConnect: () => void;
  onConnected: (updated?: ModelSubscriptionsResponse) => void;
  onDisconnect: () => void;
  onError: (message: string) => void;
  provider: ModelSubscriptionProviderStatus;
}) {
  const { activeAuth, provider } = props;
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
          {provider.connected ? (
            <Button
              aria-label={`Disconnect ${provider.displayName}`}
              disabled={props.busy}
              onClick={props.onDisconnect}
              type="button"
              variant="ghost"
            >
              Disconnect
            </Button>
          ) : null}
          {props.allowed && !activeAuth ? (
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
          onCancel={props.onCancel}
          onConnected={props.onConnected}
          onError={props.onError}
        />
      ) : null}
      {activeAuth?.flow === "device_code" ? (
        <DeviceCodeSignIn
          auth={activeAuth}
          onCancel={props.onCancel}
          onConnected={() => props.onConnected()}
          onError={props.onError}
        />
      ) : null}
    </div>
  );
}

function CopyCodeSignIn(props: {
  auth: Extract<StartModelSubscriptionAuthResponse, { flow: "copy_code" }>;
  onCancel: () => void;
  onConnected: (updated: ModelSubscriptionsResponse) => void;
  onError: (message: string) => void;
}) {
  const [code, setCode] = useState("");
  const complete = useMutation({
    mutationFn: () =>
      post(modelSubscriptionsResponseSchema, `${PATH}/anthropic/complete`, {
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
  onCancel: () => void;
  onConnected: () => void;
  onError: (message: string) => void;
}) {
  const { auth } = props;
  // The parent passes new callbacks on each render; the poll keeps running.
  const callbacks = useRef(props);
  callbacks.current = props;
  useEffect(() => {
    let cancelled = false;
    const timer = window.setInterval(
      () => {
        void post(
          pollOpenAICodexSubscriptionResponseSchema,
          `${PATH}/openai-codex/poll`,
          { sessionId: auth.sessionId },
        ).then(
          (result) => {
            if (!cancelled && result.status === "connected") {
              callbacks.current.onConnected();
            }
          },
          (cause: unknown) => {
            if (!cancelled) {
              callbacks.current.onError(errorText(cause, "Sign-in failed."));
            }
          },
        );
      },
      Math.max(auth.intervalSeconds, 3) * 1000,
    );
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [auth]);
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
