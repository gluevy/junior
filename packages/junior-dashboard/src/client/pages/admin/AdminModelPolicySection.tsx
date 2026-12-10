import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import {
  modelSubscriptionPolicyResponseSchema,
  type ModelSubscriptionPolicy,
  type ModelSubscriptionPolicyResponse,
  type ModelSubscriptionProvider,
} from "@sentry/junior/api/schema";
import { FormNotice } from "../../components/FormNotice";
import { InlineError } from "../../components/InlineError";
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
import { RadioGroup, RadioGroupItem } from "../../components/ui/radio-group";
import { del, fetchDashboardJson, put } from "../../http";
import { NAV_PAGES } from "../../navPages";
import { dashboardInlineLinkClass } from "../../styles";

const queryKey = ["dashboard", "model-subscription-policy"] as const;
const PATH = "/api/model-subscriptions/policy";

const PROVIDER_NAMES: Readonly<Record<ModelSubscriptionProvider, string>> = {
  anthropic: "Anthropic (Claude Pro/Max)",
  "openai-codex": "OpenAI (ChatGPT Plus/Pro)",
};

type Fallback = "gateway" | "required";

const fallbackOptions: {
  description: string;
  label: string;
  value: Fallback;
}[] = [
  {
    description: "Their turns run on the workspace default model.",
    label: "Fall back to Vercel AI Gateway",
    value: "gateway",
  },
  {
    description:
      "Their turns stop with a link to Settings → Models until they connect one.",
    label: "Require a personal subscription",
    value: "required",
  },
];

/**
 * Let an admin set the workspace policy for personal model subscriptions
 * and remove legacy workspace-shared subscription credentials.
 */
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
  const save = useMutation({
    mutationFn: (policy: ModelSubscriptionPolicy) =>
      put(modelSubscriptionPolicyResponseSchema, PATH, policy),
    onMutate: () => setError(null),
    onSuccess: (updated) => queryClient.setQueryData(queryKey, updated),
    onError: (cause) =>
      setError(cause instanceof Error ? cause.message : "Could not save."),
  });
  const removeLegacy = useMutation({
    mutationFn: (provider: ModelSubscriptionProvider) =>
      del(
        modelSubscriptionPolicyResponseSchema,
        `${PATH}/legacy/${encodeURIComponent(provider)}`,
      ),
    onMutate: () => setError(null),
    onSuccess: (updated) => queryClient.setQueryData(queryKey, updated),
    onError: (cause) =>
      setError(cause instanceof Error ? cause.message : "Could not remove."),
  });
  const policy: ModelSubscriptionPolicy = {
    allowPersonalSubscriptions: data.allowPersonalSubscriptions,
    fallbackToGateway: data.fallbackToGateway,
  };
  const busy = save.isPending || removeLegacy.isPending;
  const allowed = policy.allowPersonalSubscriptions;

  return (
    <div className="mt-4 grid gap-5">
      <Field orientation="horizontal">
        <Checkbox
          aria-describedby="allow-personal-subscriptions-help"
          checked={allowed}
          disabled={busy}
          id="allow-personal-subscriptions"
          onCheckedChange={(checked) =>
            save.mutate({ ...policy, allowPersonalSubscriptions: checked })
          }
        />
        <FieldContent>
          <FieldLabel htmlFor="allow-personal-subscriptions">
            Allow personal model subscriptions
          </FieldLabel>
          <FieldDescription id="allow-personal-subscriptions-help">
            People connect their own Claude Pro/Max or ChatGPT Plus/Pro in
            Settings → Models. It runs only their own turns.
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
            save.mutate({ ...policy, fallbackToGateway: value === "gateway" })
          }
          value={!allowed || policy.fallbackToGateway ? "gateway" : "required"}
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
        <p className="m-0 text-xs text-dashboard-text-muted">
          Background, Automation, and webhook turns always use Vercel AI Gateway
          ({data.defaultModelId}).
        </p>
      </div>

      {data.legacySharedProviders.length > 0 ? (
        <FormNotice title="Legacy workspace-shared subscriptions">
          <p className="m-0">
            These credentials were shared by the whole workspace. Turns no
            longer use them. Disconnect them; people connect their own instead.
          </p>
          <ul className="mt-3 mb-0 grid list-none gap-2 p-0">
            {data.legacySharedProviders.map((provider) => (
              <li
                className="flex flex-wrap items-center justify-between gap-2"
                key={provider}
              >
                <span className="text-dashboard-text">
                  {PROVIDER_NAMES[provider]}
                </span>
                <Button
                  aria-label={`Disconnect legacy ${PROVIDER_NAMES[provider]}`}
                  disabled={busy}
                  onClick={() => removeLegacy.mutate(provider)}
                  type="button"
                  variant="outline"
                >
                  Disconnect
                </Button>
              </li>
            ))}
          </ul>
        </FormNotice>
      ) : null}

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
