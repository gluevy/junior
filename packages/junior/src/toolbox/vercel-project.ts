/**
 * Toolbox access to this deployment's Vercel project. The OIDC token cannot
 * write project env vars, and a Vercel integration needs one callback URL for
 * every install, so an Admin pastes an access token. It stays on the server.
 */
import { getVercelOidcToken } from "@vercel/oidc";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import {
  readToolboxValue,
  TOOLBOX_KEY_PREFIX,
  ToolboxSetupError,
  withToolboxWrite,
  writeToolboxValue,
} from "./store";

const VERCEL_API = "https://api.vercel.com";
const VERCEL_ACCESS_KEY = `${TOOLBOX_KEY_PREFIX}:vercel-access`;
const ENV_NAME_PATTERN = /^[A-Z][A-Z0-9_]*$/;
// Vercel builds read project env vars for these targets. Local development
// reads `.env` files instead.
const ENV_TARGETS = ["production", "preview"];

type ToolboxApp = Pick<AppContext, "config" | "state" | "toolbox">;

const vercelAccessSchema = z.object({
  token: z.string().min(1),
  projectId: z.string().min(1),
  projectName: z.string().min(1),
  teamId: z.string().optional(),
  connectedAtMs: z.number(),
  connectedBy: z.string(),
});

type VercelAccess = z.infer<typeof vercelAccessSchema>;

/** What the Toolbox shows about Vercel access. Never the token. */
export interface ToolboxVercelStatus {
  connected: boolean;
  projectName?: string;
  connectedBy?: string;
}

/** The production deployment that a redeploy started. */
export interface VercelRedeploy {
  deploymentId: string;
  url: string;
}

// The OIDC token names the project and its owner. Junior only reads the
// claims to find its own project; Vercel checks the access token.
const oidcClaimsSchema = z.object({
  project_id: z.string().min(1),
  owner_id: z.string().min(1),
});

async function readProjectScope(): Promise<{
  projectId: string;
  teamId?: string;
}> {
  let token: string;
  try {
    token = await getVercelOidcToken();
  } catch {
    throw new ToolboxSetupError(
      "Cannot find this Vercel project. Turn on OIDC federation in Project Settings → Security, and redeploy.",
      409,
    );
  }
  const payload = token.split(".")[1] ?? "";
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    decoded = undefined;
  }
  const claims = oidcClaimsSchema.safeParse(decoded);
  if (!claims.success) {
    throw new ToolboxSetupError(
      "The Vercel OIDC token does not name a project.",
      409,
    );
  }
  return {
    projectId: claims.data.project_id,
    // A personal account owns its projects without a team.
    ...(claims.data.owner_id.startsWith("team_")
      ? { teamId: claims.data.owner_id }
      : undefined),
  };
}

async function vercelRequest<T>(
  access: Pick<VercelAccess, "token" | "teamId">,
  path: string,
  schema: z.ZodType<T>,
  init: {
    method?: string;
    query?: Record<string, string>;
    body?: unknown;
  } = {},
): Promise<T> {
  const url = new URL(path, VERCEL_API);
  for (const [name, value] of Object.entries(init.query ?? {})) {
    url.searchParams.set(name, value);
  }
  if (access.teamId) url.searchParams.set("teamId", access.teamId);
  const response = await fetch(url, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${access.token}`,
      ...(init.body === undefined
        ? undefined
        : { "Content-Type": "application/json" }),
    },
    ...(init.body === undefined
      ? undefined
      : { body: JSON.stringify(init.body) }),
    signal: AbortSignal.timeout(20_000),
  });
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const error = z
      .object({ error: z.object({ message: z.string() }) })
      .safeParse(body);
    const reason = error.success ? `: ${error.data.error.message}` : "";
    throw new ToolboxSetupError(
      `Vercel returned ${response.status}${reason}.`,
      response.status === 401 || response.status === 403 ? 403 : 502,
    );
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ToolboxSetupError("Vercel returned an unexpected response.", 502);
  }
  return parsed.data;
}

async function readVercelAccess(
  app: ToolboxApp,
): Promise<VercelAccess | undefined> {
  return await readToolboxValue(app, VERCEL_ACCESS_KEY, vercelAccessSchema);
}

async function requireVercelAccess(app: ToolboxApp): Promise<VercelAccess> {
  const access = await readVercelAccess(app);
  if (!access) {
    throw new ToolboxSetupError(
      "Connect Vercel in the Toolbox before this step.",
      409,
    );
  }
  return access;
}

/** Report whether the Toolbox can write this deployment's Vercel project. */
export async function readToolboxVercelStatus(
  app: ToolboxApp,
): Promise<ToolboxVercelStatus> {
  const access = await readVercelAccess(app);
  return access
    ? {
        connected: true,
        projectName: access.projectName,
        connectedBy: access.connectedBy,
      }
    : { connected: false };
}

/**
 * Check that `token` can read this deployment's Vercel project, then save
 * it. Vercel does not report a token's write scopes, so a token that can read
 * but not write fails on the first write instead.
 */
export async function connectToolboxVercel(
  app: ToolboxApp,
  input: { token: string; connectedBy: string },
): Promise<ToolboxVercelStatus> {
  const scope = await readProjectScope();
  const token = input.token.trim();
  const project = await vercelRequest(
    { token, teamId: scope.teamId },
    `/v9/projects/${encodeURIComponent(scope.projectId)}`,
    z.object({ id: z.string(), name: z.string() }),
  );
  const access: VercelAccess = {
    token,
    projectId: project.id,
    projectName: project.name,
    ...(scope.teamId ? { teamId: scope.teamId } : undefined),
    connectedAtMs: Date.now(),
    connectedBy: input.connectedBy,
  };
  await withToolboxWrite(app, () =>
    writeToolboxValue(app, VERCEL_ACCESS_KEY, access),
  );
  return await readToolboxVercelStatus(app);
}

/** Forget the stored Vercel token. Project env vars that it wrote stay. */
export async function disconnectToolboxVercel(app: ToolboxApp): Promise<void> {
  await withToolboxWrite(app, async () => {
    await app.state.delete(VERCEL_ACCESS_KEY);
  });
}

/**
 * Create or replace project env vars for production and preview builds, then
 * call `redeployVercelProduction`. Only for values read before the database
 * loads, such as `SENTRY_DSN`; other values belong in the Toolbox env store.
 * Throws a `ToolboxSetupError` (409) when no Admin connected Vercel.
 */
export async function setVercelProjectEnv(
  app: ToolboxApp,
  values: Record<string, string>,
): Promise<void> {
  const entries = Object.entries(values);
  for (const [name, value] of entries) {
    if (!ENV_NAME_PATTERN.test(name) || !value.trim()) {
      throw new ToolboxSetupError(
        `Env var "${name}" needs an uppercase name and a value.`,
      );
    }
  }
  if (entries.length === 0) return;
  const access = await requireVercelAccess(app);
  const result = await vercelRequest(
    access,
    `/v10/projects/${encodeURIComponent(access.projectId)}/env`,
    z.object({
      failed: z
        .array(
          z.object({
            error: z.object({
              key: z.string().optional(),
              message: z.string(),
            }),
          }),
        )
        .default([]),
    }),
    {
      method: "POST",
      query: { upsert: "true" },
      body: entries.map(([key, value]) => ({
        key,
        value,
        type: "encrypted",
        target: ENV_TARGETS,
      })),
    },
  );
  const failure = result.failed[0];
  if (failure) {
    throw new ToolboxSetupError(
      `Vercel did not save ${failure.error.key ?? "an env var"}: ${failure.error.message}`,
      502,
    );
  }
}

const projectProductionSchema = z.object({
  targets: z
    .object({
      production: z
        .object({ id: z.string().min(1).optional() })
        .nullable()
        .optional(),
    })
    .optional(),
});

async function currentProductionDeploymentId(
  access: VercelAccess,
): Promise<string | undefined> {
  // After an instant rollback, `targets.production.id` is the deployment
  // serving traffic; the newest READY build would re-ship the rollback.
  const project = await vercelRequest(
    access,
    `/v9/projects/${encodeURIComponent(access.projectId)}`,
    projectProductionSchema,
  );
  if (project.targets?.production?.id) return project.targets.production.id;
  const listed = await vercelRequest(
    access,
    "/v6/deployments",
    z.object({ deployments: z.array(z.object({ uid: z.string() })) }),
    {
      query: {
        projectId: access.projectId,
        target: "production",
        state: "READY",
        limit: "1",
      },
    },
  );
  return listed.deployments[0]?.uid;
}

/**
 * Rebuild the current production deployment with the latest project env
 * vars. It is live when its build ends. Throws a `ToolboxSetupError` (409)
 * when no Admin connected Vercel or no production deployment is ready.
 */
export async function redeployVercelProduction(
  app: ToolboxApp,
): Promise<VercelRedeploy> {
  const access = await requireVercelAccess(app);
  const deploymentId = await currentProductionDeploymentId(access);
  if (!deploymentId) {
    throw new ToolboxSetupError(
      "The Vercel project has no ready production deployment to rebuild.",
      409,
    );
  }
  const created = await vercelRequest(
    access,
    "/v13/deployments",
    z.object({ id: z.string(), url: z.string() }),
    {
      method: "POST",
      query: { forceNew: "1" },
      body: {
        name: access.projectName,
        project: access.projectId,
        deploymentId,
        target: "production",
      },
    },
  );
  return { deploymentId: created.id, url: `https://${created.url}` };
}
