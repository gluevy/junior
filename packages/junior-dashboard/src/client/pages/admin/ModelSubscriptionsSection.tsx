import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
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
import { getDashboardAgentName } from "../../agentName";
import { AnchorHeading } from "../../components/layout/AnchorHeading";
import { Card } from "../../components/layout/Card";
import { CopyButton } from "../../components/CopyButton";
import { InlineError } from "../../components/InlineError";
import { OutboundLink } from "../../components/OutboundLink";
import { StatusChip } from "../../components/StatusChip";
import { Button } from "../../components/ui/button";
import { Field, FieldLabel } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { NativeSelect } from "../../components/ui/native-select";
import { del, fetchDashboardJson, post, put } from "../../http";
import { dashboardInlineLinkClass } from "../../styles";

const queryKey = ["dashboard", "model-subscriptions"] as const;
const PATH = "/api/model-subscriptions";

function providerStatusDetail(
  provider: ModelSubscriptionProviderStatus,
): string {
  if (!provider.connected) {
    return "Not connected. Connect to route agent turns through this subscription.";
  }
  const sourceLabel =
    provider.source === "env"
      ? "environment variable"
      : provider.source === "state"
        ? "encrypted deployment state"
        : "local CLI file";
  const parts = [`Connected via ${sourceLabel}`];
  if (provider.accountId) {
    parts.push(`account ${provider.accountId}`);
  }
  if (provider.expiresAt) {
    const expiry = new Date(provider.expiresAt).toLocaleString();
    parts.push(
      provider.expired
        ? `token refreshes on next turn (expired ${expiry})`
        : `refreshes after ${expiry}`,
    );
  }
  return `${parts.join(" · ")}.`;
}

/**
 * Let a Junior admin connect Claude Pro/Max or ChatGPT Plus/Pro OAuth
 * subscriptions and switch the active agent model without redeploying.
 */
export function ModelSubscriptionsSection() {
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      fetchDashboardJson(modelSubscriptionsResponseSchema, PATH, signal),
    retry: false,
  });

  return (
    <Card as="section" padding="md">
      <AnchorHeading
        anchor="model-subscriptions"
        className="m-0 font-display text-base font-medium text-dashboard-text"
        title="Model subscriptions"
      />
      <p className="mt-1 mb-4 text-sm text-dashboard-text-muted">
        By default, {getDashboardAgentName()} routes every model call through
        Vercel AI Gateway. Admins can connect a Claude or ChatGPT OAuth
        subscription for main agent turns while keeping embeddings, memory,
        reranking, Guardian, and web search on AI Gateway.
      </p>
      {query.data ? (
        <ModelSubscriptionsContent data={query.data} />
      ) : query.isError ? (
        <InlineError>
          Could not load model subscriptions. Try again.
        </InlineError>
      ) : (
        <p className="m-0 text-sm text-dashboard-text-muted">
          Loading model subscriptions…
        </p>
      )}
    </Card>
  );
}

function ModelSubscriptionsContent(props: {
  data: ModelSubscriptionsResponse;
}) {
  const { data } = props;
  const queryClient = useQueryClient();
  const [activeAuth, setActiveAuth] =
    useState<StartModelSubscriptionAuthResponse | null>(null);
  const [anthropicCode, setAnthropicCode] = useState("");
  const [selectedModel, setSelectedModel] = useState(
    data.activeModelOverride ?? "",
  );
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    setSelectedModel(data.activeModelOverride ?? "");
  }, [data.activeModelOverride]);

  const startAuth = useMutation({
    mutationFn: (provider: ModelSubscriptionProvider) =>
      post(
        startModelSubscriptionAuthResponseSchema,
        `${PATH}/${encodeURIComponent(provider)}/start`,
        {},
      ),
    onMutate: () => {
      setAuthError(null);
      setAnthropicCode("");
    },
    onSuccess: (started) => {
      setActiveAuth(started);
      if (started.flow === "copy_code") {
        window.open(started.authorizationUrl, "_blank", "noopener,noreferrer");
      }
    },
    onError: (error) => {
      setAuthError(
        error instanceof Error ? error.message : "Could not start sign-in.",
      );
    },
  });

  const completeAnthropic = useMutation({
    mutationFn: (input: { sessionId: string; code: string }) =>
      post(
        modelSubscriptionsResponseSchema,
        `${PATH}/anthropic/complete`,
        input,
      ),
    onMutate: () => setAuthError(null),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKey, updated);
      setActiveAuth(null);
      setAnthropicCode("");
    },
    onError: (error) => {
      setAuthError(
        error instanceof Error ? error.message : "Could not finish sign-in.",
      );
    },
  });

  const disconnect = useMutation({
    mutationFn: (provider: ModelSubscriptionProvider) =>
      del(
        disconnectModelSubscriptionResponseSchema,
        `${PATH}/${encodeURIComponent(provider)}`,
      ),
    onMutate: () => setAuthError(null),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey, exact: true });
    },
    onError: (error) => {
      setAuthError(
        error instanceof Error ? error.message : "Could not disconnect.",
      );
    },
  });

  const updateActiveModel = useMutation({
    mutationFn: (modelId: string | null) =>
      put(modelSubscriptionsResponseSchema, `${PATH}/active-model`, {
        modelId,
      }),
    onMutate: () => setAuthError(null),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKey, updated);
    },
    onError: (error) => {
      setAuthError(
        error instanceof Error ? error.message : "Could not save model.",
      );
    },
  });

  useEffect(() => {
    if (!activeAuth || activeAuth.flow !== "device_code") {
      return;
    }
    let cancelled = false;
    const intervalMs = Math.max(activeAuth.intervalSeconds, 3) * 1000;
    const sessionId = activeAuth.sessionId;
    const pollOnce = async () => {
      try {
        const result = await post(
          pollOpenAICodexSubscriptionResponseSchema,
          `${PATH}/openai-codex/poll`,
          { sessionId },
        );
        if (cancelled) return;
        if (result.status === "connected") {
          setActiveAuth(null);
          void queryClient.invalidateQueries({ queryKey, exact: true });
        }
      } catch (error) {
        if (cancelled) return;
        setAuthError(
          error instanceof Error ? error.message : "Device sign-in failed.",
        );
        setActiveAuth(null);
      }
    };
    const timer = window.setInterval(() => {
      void pollOnce();
    }, intervalMs);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeAuth, queryClient]);

  const connectedProviders = data.providers.filter(
    (provider) => provider.connected,
  );
  const currentSavedModel = data.activeModelOverride ?? "";
  const modelChanged = selectedModel !== currentSavedModel;
  const busy =
    startAuth.isPending ||
    completeAnthropic.isPending ||
    disconnect.isPending ||
    updateActiveModel.isPending;

  return (
    <div className="grid gap-4">
      <div className="grid gap-3">
        {data.providers.map((provider) => {
          const isAuthOpen = activeAuth?.provider === provider.provider;
          return (
            <div
              className="grid gap-3 rounded-md border border-dashboard-border-strong p-3"
              key={provider.provider}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-sm text-dashboard-text">
                      {provider.displayName}
                    </span>
                    <StatusChip
                      tone={provider.connected ? "success" : "neutral"}
                    >
                      {provider.connected ? "Connected" : "Not connected"}
                    </StatusChip>
                  </div>
                  <p className="mt-1 mb-0 text-xs text-dashboard-text-muted">
                    {providerStatusDetail(provider)}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {provider.connected && provider.source !== "env" ? (
                    <Button
                      disabled={busy}
                      onClick={() => disconnect.mutate(provider.provider)}
                      type="button"
                      variant="outline"
                    >
                      Disconnect
                    </Button>
                  ) : null}
                  {provider.source !== "env" ? (
                    <Button
                      disabled={busy}
                      onClick={() => startAuth.mutate(provider.provider)}
                      type="button"
                      variant={provider.connected ? "outline" : "default"}
                    >
                      {provider.connected ? "Reconnect" : "Connect"}
                    </Button>
                  ) : null}
                </div>
              </div>

              {isAuthOpen && activeAuth.flow === "copy_code" ? (
                <form
                  className="grid gap-3 rounded-md border border-dashboard-border-emphasis bg-dashboard-ink p-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!anthropicCode.trim()) return;
                    completeAnthropic.mutate({
                      sessionId: activeAuth.sessionId,
                      code: anthropicCode.trim(),
                    });
                  }}
                >
                  <p className="m-0 text-xs text-dashboard-text-muted">
                    1. Sign in via{" "}
                    <OutboundLink
                      className={dashboardInlineLinkClass}
                      href={activeAuth.authorizationUrl}
                    >
                      Claude OAuth
                    </OutboundLink>{" "}
                    (opened in a new tab).
                    <br />
                    2. Copy the code shown by Claude and paste it below.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      aria-label="Claude authorization code"
                      className="min-w-0 flex-1 font-mono text-xs"
                      onValueChange={setAnthropicCode}
                      placeholder="Paste code#state from Claude"
                      value={anthropicCode}
                    />
                    <Button
                      disabled={busy || !anthropicCode.trim()}
                      type="submit"
                    >
                      Finish sign-in
                    </Button>
                    <Button
                      disabled={busy}
                      onClick={() => setActiveAuth(null)}
                      type="button"
                      variant="ghost"
                    >
                      Cancel
                    </Button>
                  </div>
                </form>
              ) : null}

              {isAuthOpen && activeAuth.flow === "device_code" ? (
                <div className="grid gap-3 rounded-md border border-dashboard-border-emphasis bg-dashboard-ink p-3">
                  <p className="m-0 text-xs text-dashboard-text-muted">
                    1. Open{" "}
                    <OutboundLink
                      className={dashboardInlineLinkClass}
                      href={activeAuth.verificationUri}
                    >
                      {activeAuth.verificationUri}
                    </OutboundLink>{" "}
                    and sign into ChatGPT.
                    <br />
                    2. Enter this one-time code—this page updates automatically
                    once approved:
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="rounded border border-dashboard-border-strong px-2.5 py-1 font-mono text-sm font-semibold tracking-wider text-dashboard-text">
                      {activeAuth.userCode}
                    </code>
                    <CopyButton
                      getText={() => activeAuth.userCode}
                      label="Copy code"
                    />
                    <Button
                      onClick={() => setActiveAuth(null)}
                      type="button"
                      variant="ghost"
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="grid gap-3 rounded-md border border-dashboard-border-strong p-3">
        <Field>
          <FieldLabel htmlFor="admin-active-agent-model">
            Active agent model
          </FieldLabel>
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect
              className="min-w-0 flex-1"
              disabled={busy}
              id="admin-active-agent-model"
              onChange={(event) => setSelectedModel(event.target.value)}
              value={selectedModel}
            >
              <option value="">
                Default — Vercel AI Gateway ({data.defaultModelId})
              </option>
              {connectedProviders.map((provider) => (
                <optgroup key={provider.provider} label={provider.displayName}>
                  {provider.models.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.name} ({model.id})
                    </option>
                  ))}
                </optgroup>
              ))}
            </NativeSelect>
            <Button
              disabled={busy || !modelChanged}
              onClick={() => updateActiveModel.mutate(selectedModel || null)}
              type="button"
            >
              Save model
            </Button>
          </div>
        </Field>
        <p className="m-0 text-xs text-dashboard-text-muted">
          Connect a subscription above to unlock its models here. Applies
          immediately on the next agent turn without redeploying.
        </p>
      </div>

      {authError ? <InlineError>{authError}</InlineError> : null}
    </div>
  );
}
