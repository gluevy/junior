import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import {
  modelSubscriptionPolicyResponseSchema,
  type AuxiliaryRoutingMode,
  type ModelSubscriptionPolicyInput,
  type ModelSubscriptionPolicyResponse,
} from "@sentry/junior/api/schema";
import { FormNotice } from "../../components/FormNotice";
import { InlineError } from "../../components/InlineError";
import { SubscriptionProviderList } from "../../components/SubscriptionProviderList";
import { AnchorHeading } from "../../components/layout/AnchorHeading";
import { Card } from "../../components/layout/Card";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "../../components/ui/field";
import { NativeSelect } from "../../components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "../../components/ui/radio-group";
import { fetchDashboardJson, put } from "../../http";
import { NAV_PAGES } from "../../navPages";
import { dashboardInlineLinkClass } from "../../styles";

const queryKey = ["dashboard", "model-subscription-policy"] as const;
const PATH = "/api/model-subscriptions/policy";
const WORKSPACE_PATH = "/api/model-subscriptions/workspace";

type Fallback = "gateway" | "required";

/** Let an admin set workspace model subscriptions and routing levels. */
export function AdminModelPolicySection() {
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      fetchDashboardJson(modelSubscriptionPolicyResponseSchema, PATH, signal),
    retry: false,
  });
  return (
    <Card as="section" padding="md">
      <AnchorHeading
        anchor="model-policy"
        className="m-0 font-display text-base font-medium text-dashboard-text"
        title="Workspace model policy"
      />
      {query.data ? (
        <PolicyForm data={query.data} />
      ) : query.isError ? (
        <InlineError>Could not load the model policy. Try again.</InlineError>
      ) : (
        <p className="mt-1 mb-0 text-sm text-dashboard-text-muted">
          Loading the model policy…
        </p>
      )}
    </Card>
  );
}

function PolicyForm({ data }: { data: ModelSubscriptionPolicyResponse }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [selectedWorkspaceModel, setSelectedWorkspaceModel] = useState(
    data.workspaceModelId ?? "",
  );
  const [selectedAuxModel, setSelectedAuxModel] = useState(
    data.workspaceAuxiliaryModelId ?? "",
  );

  useEffect(() => {
    setSelectedWorkspaceModel(data.workspaceModelId ?? "");
  }, [data.workspaceModelId]);

  useEffect(() => {
    setSelectedAuxModel(data.workspaceAuxiliaryModelId ?? "");
  }, [data.workspaceAuxiliaryModelId]);

  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey, exact: true });

  const save = useMutation({
    mutationFn: (patch: ModelSubscriptionPolicyInput) =>
      put(modelSubscriptionPolicyResponseSchema, PATH, patch),
    onMutate: () => setError(null),
    onSuccess: (updated) => queryClient.setQueryData(queryKey, updated),
    onError: (cause) =>
      setError(cause instanceof Error ? cause.message : "Could not save."),
  });

  const busy = save.isPending;
  const allowed = data.allowPersonalSubscriptions;
  const connectedWorkspace = data.workspaceProviders.filter(
    (provider) => provider.connected,
  );
  const connectedModelIds = new Set(
    connectedWorkspace.flatMap((provider) =>
      provider.models.map((model) => model.id),
    ),
  );
  const effectiveWorkspaceModel =
    data.workspaceModelId && connectedModelIds.has(data.workspaceModelId)
      ? data.workspaceModelId
      : null;
  const effectiveAuxModel =
    data.workspaceAuxiliaryModelId &&
    connectedModelIds.has(data.workspaceAuxiliaryModelId)
      ? data.workspaceAuxiliaryModelId
      : null;
  const fallbackTarget = effectiveWorkspaceModel
    ? `workspace subscription (${effectiveWorkspaceModel})`
    : `Vercel AI Gateway (${data.defaultModelId})`;

  const fallbackOptions: {
    description: string;
    label: string;
    value: Fallback;
  }[] = [
    {
      description: `Their turns run on the ${fallbackTarget}.`,
      label: "Use workspace default",
      value: "gateway",
    },
    {
      description:
        "Their turns stop with a link to Settings → Models until they connect one.",
      label: "Require a personal subscription",
      value: "required",
    },
  ];

  const auxiliaryOptions: {
    description: string;
    label: string;
    value: AuxiliaryRoutingMode;
  }[] = [
    {
      description:
        "Agent turns and compaction use subscriptions; background helpers (titles, memory, Guardian, metadata, vision, decisions) use configured AI Gateway models to protect subscription limits.",
      label: "Hybrid (AI Gateway for helpers)",
      value: "gateway",
    },
    {
      description:
        "Route auxiliary LLM helpers through the workspace subscription too. Only embeddings, reranking, web search, image generation, and transcription use AI Gateway.",
      label: "Full subscription",
      value: "subscription",
    },
  ];

  return (
    <div className="mt-4 grid gap-6">
      <div className="grid gap-4">
        <Field orientation="horizontal">
          <Checkbox
            aria-describedby="allow-personal-subscriptions-help"
            checked={allowed}
            disabled={busy}
            id="allow-personal-subscriptions"
            onCheckedChange={(checked) =>
              save.mutate({ allowPersonalSubscriptions: checked })
            }
          />
          <FieldContent>
            <FieldLabel htmlFor="allow-personal-subscriptions">
              Allow personal model subscriptions
            </FieldLabel>
            <FieldDescription id="allow-personal-subscriptions-help">
              People connect their own Claude Pro/Max or ChatGPT Plus/Pro in
              Settings → Models. It runs only their own turns and child agents.
            </FieldDescription>
          </FieldContent>
        </Field>

        <div className="grid gap-3">
          <p
            className="m-0 text-sm font-medium text-dashboard-text"
            id="model-fallback-label"
          >
            When a person has no personal subscription
          </p>
          <RadioGroup<Fallback>
            aria-labelledby="model-fallback-label"
            className="grid gap-3"
            disabled={busy || !allowed}
            onValueChange={(value) =>
              save.mutate({ fallbackToGateway: value === "gateway" })
            }
            value={!allowed || data.fallbackToGateway ? "gateway" : "required"}
          >
            {fallbackOptions.map((option) => (
              <Field key={option.value} orientation="horizontal">
                <RadioGroupItem
                  aria-describedby={`model-fallback-${option.value}-help`}
                  id={`model-fallback-${option.value}`}
                  value={option.value}
                />
                <FieldContent>
                  <FieldLabel htmlFor={`model-fallback-${option.value}`}>
                    {option.label}
                  </FieldLabel>
                  <FieldDescription id={`model-fallback-${option.value}-help`}>
                    {option.description}
                  </FieldDescription>
                </FieldContent>
              </Field>
            ))}
          </RadioGroup>
        </div>
      </div>

      <div className="grid gap-3 border-t border-dashboard-border pt-5">
        <div>
          <h3 className="m-0 text-sm font-medium text-dashboard-text">
            Workspace subscription
          </h3>
          <p className="mt-0.5 mb-0 text-xs text-dashboard-text-muted">
            Optional shared subscription for Automations, webhooks, background
            turns, and people without a personal subscription.
          </p>
        </div>

        <SubscriptionProviderList
          allowed
          basePath={WORKSPACE_PATH}
          completeSchema={modelSubscriptionPolicyResponseSchema}
          confirmDisconnect
          onComplete={(updated) => {
            if (updated) queryClient.setQueryData(queryKey, updated);
            else refresh();
          }}
          onError={setError}
          providers={data.workspaceProviders}
        />

        <Field>
          <FieldLabel htmlFor="workspace-fallback-model">
            Workspace fallback model
          </FieldLabel>
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect
              aria-describedby="workspace-fallback-model-help"
              className="min-w-0 flex-1"
              disabled={busy}
              id="workspace-fallback-model"
              onChange={(event) =>
                setSelectedWorkspaceModel(event.target.value)
              }
              value={
                selectedWorkspaceModel &&
                connectedModelIds.has(selectedWorkspaceModel)
                  ? selectedWorkspaceModel
                  : ""
              }
            >
              <option value="">
                Vercel AI Gateway · {data.defaultModelId}
              </option>
              {connectedWorkspace.map((provider) => (
                <optgroup key={provider.provider} label={provider.displayName}>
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
                busy ||
                ((selectedWorkspaceModel || null) === effectiveWorkspaceModel &&
                  data.workspaceModelId === effectiveWorkspaceModel)
              }
              onClick={() =>
                save.mutate({
                  workspaceModelId:
                    selectedWorkspaceModel &&
                    connectedModelIds.has(selectedWorkspaceModel)
                      ? selectedWorkspaceModel
                      : null,
                })
              }
              type="button"
              variant="outline"
            >
              Save
            </Button>
          </div>
          <FieldDescription id="workspace-fallback-model-help">
            Used for Automations, webhooks, and non-subscribed human turns.
          </FieldDescription>
        </Field>
      </div>

      <div className="grid gap-3 border-t border-dashboard-border pt-5">
        <p
          className="m-0 text-sm font-medium text-dashboard-text"
          id="auxiliary-routing-label"
        >
          Auxiliary LLM routing
        </p>
        <RadioGroup<AuxiliaryRoutingMode>
          aria-labelledby="auxiliary-routing-label"
          className="grid gap-3"
          disabled={busy}
          onValueChange={(value) => save.mutate({ auxiliaryRouting: value })}
          value={data.auxiliaryRouting}
        >
          {auxiliaryOptions.map((option) => (
            <Field key={option.value} orientation="horizontal">
              <RadioGroupItem
                aria-describedby={`auxiliary-routing-${option.value}-help`}
                id={`auxiliary-routing-${option.value}`}
                value={option.value}
              />
              <FieldContent>
                <FieldLabel htmlFor={`auxiliary-routing-${option.value}`}>
                  {option.label}
                </FieldLabel>
                <FieldDescription id={`auxiliary-routing-${option.value}-help`}>
                  {option.description}
                </FieldDescription>
              </FieldContent>
            </Field>
          ))}
        </RadioGroup>

        {data.auxiliaryRouting === "gateway" ? (
          <Field orientation="horizontal">
            <Checkbox
              aria-describedby="fast-memory-model-help"
              checked={data.useFastMemoryModel}
              disabled={busy}
              id="fast-memory-model"
              onCheckedChange={(checked) =>
                save.mutate({ useFastMemoryModel: checked })
              }
            />
            <FieldContent>
              <FieldLabel htmlFor="fast-memory-model">
                Use fast model for memory extraction
              </FieldLabel>
              <FieldDescription id="fast-memory-model-help">
                Runs background memory extraction on {data.fastModelId} instead
                of {data.defaultModelId} unless AI_MEMORY_MODEL is set.
              </FieldDescription>
            </FieldContent>
          </Field>
        ) : connectedWorkspace.length === 0 ? (
          <FormNotice title="Connect a workspace subscription">
            Full subscription routing needs a connected workspace Claude or
            ChatGPT subscription above. Until one is connected, auxiliary calls
            fall back to AI Gateway.
          </FormNotice>
        ) : (
          <Field>
            <FieldLabel htmlFor="workspace-auxiliary-model">
              Auxiliary subscription model
            </FieldLabel>
            <div className="flex flex-wrap items-center gap-2">
              <NativeSelect
                className="min-w-0 flex-1"
                disabled={busy}
                id="workspace-auxiliary-model"
                onChange={(event) => setSelectedAuxModel(event.target.value)}
                value={
                  selectedAuxModel && connectedModelIds.has(selectedAuxModel)
                    ? selectedAuxModel
                    : ""
                }
              >
                <option value="">Auto (fast subscription model)</option>
                {connectedWorkspace.map((provider) => (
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
                  busy ||
                  ((selectedAuxModel || null) === effectiveAuxModel &&
                    data.workspaceAuxiliaryModelId === effectiveAuxModel)
                }
                onClick={() =>
                  save.mutate({
                    workspaceAuxiliaryModelId:
                      selectedAuxModel &&
                      connectedModelIds.has(selectedAuxModel)
                        ? selectedAuxModel
                        : null,
                  })
                }
                type="button"
                variant="outline"
              >
                Save
              </Button>
            </div>
          </Field>
        )}
      </div>

      <Link
        className={`${dashboardInlineLinkClass} text-sm`}
        to={NAV_PAGES.settingsModels.to}
      >
        Manage your personal model subscriptions
      </Link>

      {error ? <InlineError>{error}</InlineError> : null}
    </div>
  );
}
