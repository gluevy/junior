/**
 * Guided Sentry setup: the URLs and permissions to enter in Sentry, and a
 * live check of the org read token before Junior saves it.
 */
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { putToolboxSentryApp, readToolboxSentryApp } from "./records";
import {
  hydrateToolboxPluginEnv,
  ToolboxSetupError,
  withToolboxWrite,
  writePluginEnvOverrides,
} from "./store";

const SENTRY_API = "https://sentry.io/api/0";
// Sentry registers user OAuth apps per account, not per org.
const SENTRY_OAUTH_APPLICATIONS_URL =
  "https://sentry.io/settings/account/api/applications/";

type ToolboxApp = Pick<AppContext, "config" | "state" | "toolbox">;

/** Env vars that the Junior Sentry plugin reads. */
export const SENTRY_ENV_VARS = [
  "SENTRY_READ_TOKEN",
  "SENTRY_WEBHOOK_SECRET",
  "SENTRY_CLIENT_ID",
  "SENTRY_CLIENT_SECRET",
] as const;

/** User OAuth scopes that the Junior Sentry plugin requests. */
export const SENTRY_OAUTH_SCOPES = [
  "alerts:write",
  "event:write",
  "member:read",
  "org:read",
  "project:releases",
  "project:write",
  "team:write",
] as const;

const organizationsSchema = z.array(
  z.object({ slug: z.string(), name: z.string() }),
);
const projectsSchema = z.array(z.object({ slug: z.string() }));

/** What an Admin enters in Sentry to connect it to this deployment. */
export interface SentrySetupGuide {
  webhookUrl: string;
  oauthCallbackUrls: string[];
  internalIntegrationUrl: string;
  /** Where to register the OAuth app for per-user sign-in. */
  oauthApplicationUrl: string;
  readTokenPermissions: Array<{ resource: string; access: "read" }>;
  /** Webhook resources to enable on the internal integration. */
  webhookEvents: string[];
  /** How metric alerts reach Junior: an alert action, not a resource. */
  metricAlertSteps: string[];
  oauthScopes: string[];
  envVars: string[];
}

/** Build the Sentry setup guide for this deployment's origin. */
export function buildSentrySetupGuide(
  origin: string,
  orgSlug?: string,
): SentrySetupGuide {
  const base = origin.replace(/\/+$/, "");
  const org = encodeURIComponent(orgSlug?.trim() || "_");
  const settings = `https://sentry.io/settings/${org}/developer-settings`;
  return {
    webhookUrl: `${base}/api/webhooks/sentry`,
    oauthCallbackUrls: [
      `${base}/api/oauth/callback/sentry`,
      `${base}/api/service-accounts/sentry/callback`,
    ],
    internalIntegrationUrl: `${settings}/new-internal/`,
    oauthApplicationUrl: SENTRY_OAUTH_APPLICATIONS_URL,
    readTokenPermissions: [
      { resource: "Project", access: "read" },
      { resource: "Issue & Event", access: "read" },
      { resource: "Organization", access: "read" },
      { resource: "Release", access: "read" },
    ],
    webhookEvents: ["issue"],
    metricAlertSteps: [
      "In the same internal integration, enable Alert Rule Action.",
      "On each metric alert that the agent should receive, add the integration as a trigger action.",
    ],
    oauthScopes: [...SENTRY_OAUTH_SCOPES],
    envVars: [...SENTRY_ENV_VARS],
  };
}

/** Read one Sentry API path with `token`, as a Toolbox setup step. */
export async function sentryGet<T>(
  path: string,
  token: string,
  schema: z.ZodType<T>,
  deniedMessage = "Sentry rejected the read token. Check that it is valid and has Organization read access.",
): Promise<T> {
  const response = await fetch(`${SENTRY_API}${path}`, {
    headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status === 401 || response.status === 403) {
    throw new ToolboxSetupError(deniedMessage);
  }
  if (!response.ok) {
    throw new ToolboxSetupError(`Sentry returned ${response.status}.`, 502);
  }
  const parsed = schema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) {
    throw new ToolboxSetupError("Sentry returned an unexpected response.", 502);
  }
  return parsed.data;
}

/**
 * Check a Sentry read token live. Returns the org that it reads: the one
 * named by `orgSlug`, or its only org.
 */
export async function verifySentryReadToken(
  token: string,
  orgSlug?: string,
): Promise<{ orgSlug: string; orgName: string; projectsCount?: number }> {
  const orgs = await sentryGet("/organizations/", token, organizationsSchema);
  const wanted = orgSlug?.trim().toLowerCase();
  const org = wanted
    ? orgs.find((entry) => entry.slug.toLowerCase() === wanted)
    : orgs[0];
  if (!org) {
    throw new ToolboxSetupError(
      wanted
        ? `The read token cannot read the Sentry organization "${orgSlug}".`
        : "The read token cannot read any Sentry organization.",
    );
  }
  // A permission error means the token is missing Project read. Only an
  // outage of the project list leaves the count unknown.
  const projects = await sentryGet(
    `/organizations/${encodeURIComponent(org.slug)}/projects/`,
    token,
    projectsSchema,
    `The read token cannot list projects in "${org.slug}". Grant it Project read access.`,
  ).catch((error: unknown) => {
    if (error instanceof ToolboxSetupError && error.status === 502) {
      return undefined;
    }
    throw error;
  });
  return {
    orgSlug: org.slug,
    orgName: org.name,
    projectsCount: projects?.length,
  };
}

/**
 * Save the Sentry credentials that the Admin entered. A read token is
 * checked live first, and it names the org that Junior records.
 */
export async function configureSentryIntegration(
  app: ToolboxApp,
  input: {
    orgSlug?: string;
    readToken?: string;
    webhookSecret?: string;
    clientId?: string;
    clientSecret?: string;
    connectedBy: string;
  },
): Promise<{ orgSlug?: string; orgName?: string; projectsCount?: number }> {
  const readToken = input.readToken?.trim();
  const verified = readToken
    ? await verifySentryReadToken(readToken, input.orgSlug)
    : undefined;
  const updates: Record<string, string> = {};
  if (readToken) updates["SENTRY_READ_TOKEN"] = readToken;
  if (input.webhookSecret?.trim()) {
    updates["SENTRY_WEBHOOK_SECRET"] = input.webhookSecret.trim();
  }
  if (input.clientId?.trim())
    updates["SENTRY_CLIENT_ID"] = input.clientId.trim();
  if (input.clientSecret?.trim()) {
    updates["SENTRY_CLIENT_SECRET"] = input.clientSecret.trim();
  }
  if (Object.keys(updates).length === 0) {
    throw new ToolboxSetupError("Enter at least one Sentry credential.");
  }

  const summary = await withToolboxWrite(app, async () => {
    await writePluginEnvOverrides(app, updates);
    const current = await readToolboxSentryApp(app);
    const typedOrg = input.orgSlug?.trim() || undefined;
    // Verified details describe one org. A new org without a new token
    // keeps none of the old org's details.
    const keepsOrg =
      !typedOrg || typedOrg.toLowerCase() === current?.orgSlug?.toLowerCase();
    const next = verified
      ? verified
      : keepsOrg
        ? {
            orgSlug: current?.orgSlug ?? typedOrg,
            orgName: current?.orgName,
            projectsCount: current?.projectsCount,
          }
        : { orgSlug: typedOrg, orgName: undefined, projectsCount: undefined };
    const nextOrg = next.orgSlug?.toLowerCase();
    const currentOrg = current?.orgSlug?.toLowerCase();
    const telemetryOrg = current?.telemetry?.orgSlug.toLowerCase();
    const orgChanged =
      Boolean(nextOrg) &&
      ((Boolean(currentOrg) && nextOrg !== currentOrg) ||
        (Boolean(telemetryOrg) && nextOrg !== telemetryOrg));
    await putToolboxSentryApp(app, {
      ...current,
      ...next,
      telemetry: orgChanged ? undefined : current?.telemetry,
      connectedAtMs: Date.now(),
      connectedBy: input.connectedBy,
    });
    return next;
  });
  await hydrateToolboxPluginEnv(app, { force: true });
  return summary;
}
