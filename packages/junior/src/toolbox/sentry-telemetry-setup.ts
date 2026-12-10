/**
 * Find the DSN of the Sentry project that Junior's own telemetry goes to.
 * The org read token reads it, because the project keys endpoint accepts
 * `project:read`. The server reads `SENTRY_DSN` only from the deployment env.
 */
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { putToolboxSentryApp, readToolboxSentryApp } from "./records";
import { sentryGet } from "./sentry-setup";
import {
  hydrateToolboxPluginEnv,
  ToolboxSetupError,
  withToolboxWrite,
} from "./store";
import {
  readToolboxVercelStatus,
  redeployVercelProduction,
  setVercelProjectEnv,
} from "./vercel-project";

type ToolboxApp = Pick<AppContext, "config" | "state" | "toolbox">;

const projectsSchema = z.array(
  z.object({ slug: z.string(), name: z.string() }),
);
const keysSchema = z.array(
  z.object({ isActive: z.boolean(), dsn: z.object({ public: z.string() }) }),
);

async function readTokenAndOrg(
  app: ToolboxApp,
): Promise<{ token: string; orgSlug: string }> {
  await hydrateToolboxPluginEnv(app);
  const token = app.config.pluginEnv["SENTRY_READ_TOKEN"]?.trim();
  if (!token) {
    throw new ToolboxSetupError("Save a Sentry read token first.", 409);
  }
  const orgSlug =
    (await readToolboxSentryApp(app))?.orgSlug ??
    app.config.deployment.sentryOrgSlug;
  if (!orgSlug) {
    throw new ToolboxSetupError(
      "Save the Sentry organization slug first.",
      409,
    );
  }
  return { token, orgSlug };
}

/** List the projects in the connected Sentry org. Sentry returns one page. */
export async function listSentryTelemetryProjects(app: ToolboxApp): Promise<{
  orgSlug: string;
  projects: Array<{ slug: string; name: string }>;
}> {
  const { token, orgSlug } = await readTokenAndOrg(app);
  const projects = await sentryGet(
    `/organizations/${encodeURIComponent(orgSlug)}/projects/`,
    token,
    projectsSchema,
    `The read token cannot list projects in "${orgSlug}". Grant it Project read access.`,
  );
  return {
    orgSlug,
    projects: projects
      .map(({ slug, name }) => ({ slug, name }))
      .sort((a, b) => a.slug.localeCompare(b.slug)),
  };
}

/**
 * Read the public DSN of one project's first active client key, and save it
 * with the project as the Toolbox telemetry project. With Vercel access, also
 * set it on the Vercel project and redeploy, which finishes the step.
 */
export async function connectSentryTelemetryProject(
  app: ToolboxApp,
  input: { projectSlug: string; connectedBy: string },
): Promise<void> {
  const { token, orgSlug } = await readTokenAndOrg(app);
  const project = encodeURIComponent(input.projectSlug);
  const keys = await sentryGet(
    `/projects/${encodeURIComponent(orgSlug)}/${project}/keys/?status=active`,
    token,
    keysSchema,
    `The read token cannot read the keys of "${input.projectSlug}". Grant it Project read access.`,
  );
  const dsn = keys.find((key) => key.isActive)?.dsn.public;
  if (!dsn) {
    throw new ToolboxSetupError(
      `"${input.projectSlug}" has no active client key. Add one in Sentry.`,
    );
  }
  // Save with `syncedToVercel: false` first so browser telemetry works right
  // away and any failed Vercel write never leaves a stale synced flag behind.
  await withToolboxWrite(app, async () => {
    const current = await readToolboxSentryApp(app);
    await putToolboxSentryApp(app, {
      ...current,
      telemetry: {
        orgSlug,
        projectSlug: input.projectSlug,
        dsn,
        syncedToVercel: false,
      },
      connectedAtMs: current?.connectedAtMs ?? Date.now(),
      connectedBy: current?.connectedBy ?? input.connectedBy,
    });
  });
  // The server reads these at start, so only a redeploy gives them to it.
  if ((await readToolboxVercelStatus(app)).connected) {
    await setVercelProjectEnv(app, {
      SENTRY_DSN: dsn,
      SENTRY_ORG_SLUG: orgSlug,
    });
    await redeployVercelProduction(app);
    await withToolboxWrite(app, async () => {
      const current = await readToolboxSentryApp(app);
      if (
        current?.telemetry?.orgSlug === orgSlug &&
        current.telemetry.projectSlug === input.projectSlug &&
        current.telemetry.dsn === dsn
      ) {
        await putToolboxSentryApp(app, {
          ...current,
          telemetry: { ...current.telemetry, syncedToVercel: true },
        });
      }
    });
  }
}

/**
 * Read the DSN that the Toolbox found, for the browser of a deployment whose
 * env sets no `SENTRY_DSN`. Feedback and browser traces work before the
 * redeploy that gives the server the DSN.
 */
export async function readToolboxSentryDsn(
  app: ToolboxApp,
): Promise<string | undefined> {
  return (await readToolboxSentryApp(app))?.telemetry?.dsn;
}
