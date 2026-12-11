import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
  modelSubscriptionsResponseSchema,
  type ModelSubscriptionsResponse,
} from "@sentry/junior/api/schema";
import { FormNotice } from "../../components/FormNotice";
import { InlineError } from "../../components/InlineError";
import { SubscriptionProviderList } from "../../components/SubscriptionProviderList";
import { Card } from "../../components/layout/Card";
import { Button } from "../../components/ui/button";
import { Field, FieldDescription, FieldLabel } from "../../components/ui/field";
import { NativeSelect } from "../../components/ui/native-select";
import { fetchDashboardJson, put } from "../../http";
import { SettingsSection } from "./SettingsPageLayout";

const queryKey = ["dashboard", "model-subscriptions"] as const;
const PATH = "/api/model-subscriptions";

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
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
  const gatewayFallback = data.policy.fallbackToGateway;
  const required = allowed && !gatewayFallback && !data.activeModelOverride;
  const workspaceFallbackLabel =
    data.workspaceFallbackModelId &&
    data.workspaceFallbackModelId !== data.defaultModelId
      ? `Workspace subscription · ${data.workspaceFallbackModelId}`
      : `Workspace default (AI Gateway) · ${data.defaultModelId}`;

  return (
    <div className="grid gap-4">
      {!allowed ? (
        <p className="m-0 text-sm text-dashboard-text-muted" role="status">
          Your workspace admins turned off personal subscriptions.
        </p>
      ) : null}
      {required ? (
        <FormNotice title="Your workspace requires a personal subscription">
          Connect Claude or ChatGPT to run turns.
        </FormNotice>
      ) : null}

      <SubscriptionProviderList
        allowed={allowed}
        basePath={PATH}
        completeSchema={modelSubscriptionsResponseSchema}
        onComplete={(updated) => {
          if (updated) queryClient.setQueryData(queryKey, updated);
          else refresh();
        }}
        onError={setError}
        providers={data.providers}
      />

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
                {/* Without workspace fallback, a turn with no subscription
                    model fails, so the default is not a choice. */}
                {gatewayFallback ? (
                  <option value="">{workspaceFallbackLabel}</option>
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
