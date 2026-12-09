/** One Toolbox setup step: its public origin, its errors, and its answer. */
import type { AppContext } from "@/app/context-types";
import { hydrateToolbox } from "@/toolbox/hydrate";
import { buildToolboxOverview } from "@/toolbox/report";
import { ToolboxSetupError } from "@/toolbox/store";
import { throwApiError } from "../http";
import { LOOPBACK_HOSTNAMES } from "../public-origin";

type OverviewApp = Pick<
  AppContext,
  "catalog" | "config" | "sql" | "state" | "toolbox"
>;

// The statuses that Toolbox setup reports. Any other one reads as a 400.
const SETUP_STATUSES = [400, 403, 404, 409, 502] as const;

function originOf(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  try {
    const url = new URL(
      trimmed.startsWith("https://") || trimmed.startsWith("http://")
        ? trimmed
        : `https://${trimmed}`,
    );
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.origin
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The public origin that GitHub and Sentry call back. A configured base URL
 * wins, then a Vercel preview's own URL, then the production URL. The
 * dashboard may name its own origin, which counts only when no base URL is
 * known and it is loopback (local dev). Resolve it before a write, so a
 * missing origin never fails a step after it saved.
 */
export function resolveToolboxOrigin(
  app: Pick<AppContext, "config">,
  requested?: string,
): string {
  const { deployment } = app.config;
  const configured =
    originOf(deployment.configuredBaseUrl) ??
    originOf(deployment.previewUrl) ??
    originOf(deployment.baseUrl);
  const asked = originOf(requested);
  if (configured) return configured;
  if (asked && LOOPBACK_HOSTNAMES.includes(new URL(asked).hostname)) {
    return asked;
  }
  throwApiError(
    409,
    "Set JUNIOR_BASE_URL to this deployment's public URL before connecting tools.",
  );
}

/** Run one Toolbox step, and report a `ToolboxSetupError` as an API error. */
export async function toolboxStep<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ToolboxSetupError) {
      const status =
        SETUP_STATUSES.find((candidate) => candidate === error.status) ?? 400;
      throwApiError(status, error.message, error);
    }
    throw error;
  }
}

/**
 * Build the overview after a write, from freshly hydrated state. `origin`
 * comes from `resolveToolboxOrigin`, called before the write.
 */
export async function toolboxOverviewAfterWrite(
  app: OverviewApp,
  origin: string,
) {
  await hydrateToolbox(app, { force: true });
  return await buildToolboxOverview(app, origin);
}
