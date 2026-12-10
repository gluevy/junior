/**
 * Toolbox records apart from plugin env: connected App metadata and Remote
 * MCP connections. Metadata holds no secrets. MCP bearer tokens are stored
 * apart, one encrypted key per connection.
 */
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import {
  readToolboxValue,
  TOOLBOX_KEY_PREFIX,
  withToolboxWrite,
  writeToolboxValue,
  type ToolboxUnreadable,
} from "./store";

const GITHUB_APP_KEY = `${TOOLBOX_KEY_PREFIX}:github-app`;
const SENTRY_APP_KEY = `${TOOLBOX_KEY_PREFIX}:sentry-app`;
const MCP_CONNECTIONS_KEY = `${TOOLBOX_KEY_PREFIX}:mcp-connections`;

type ToolboxApp = Pick<AppContext, "config" | "state" | "toolbox">;

export const toolboxGitHubAppSchema = z.object({
  appId: z.string().min(1),
  appSlug: z.string().min(1),
  appName: z.string().min(1),
  htmlUrl: z.string().min(1),
  /** The account that owns the App, where its settings live. */
  ownerLogin: z.string().optional(),
  ownerType: z.string().optional(),
  installationId: z.string().optional(),
  accountLogin: z.string().optional(),
  accountType: z.string().optional(),
  repositorySelection: z.string().optional(),
  botName: z.string().min(1),
  /** `<id>+<slug>[bot]@users.noreply.github.com`, once the bot id is known. */
  botEmail: z.string().min(1).optional(),
  connectedAtMs: z.number(),
  connectedBy: z.string(),
});

export const toolboxSentryAppSchema = z.object({
  orgSlug: z.string().optional(),
  orgName: z.string().optional(),
  projectsCount: z.number().optional(),
  /** The project that Junior's own telemetry goes to, and its DSN. */
  telemetry: z
    .object({
      orgSlug: z.string().min(1),
      projectSlug: z.string().min(1),
      dsn: z.string().min(1),
      /** True only after Vercel saved the env vars and started a redeploy. */
      syncedToVercel: z.boolean().optional(),
    })
    .optional(),
  connectedAtMs: z.number(),
  connectedBy: z.string(),
});

export const toolboxMcpConnectionSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  presetKey: z.string().optional(),
  title: z.string().min(1),
  description: z.string().optional(),
  url: z.string().url(),
  authMode: z.enum(["oauth", "bearer", "none"]),
  enabled: z.boolean(),
  connectedAtMs: z.number(),
  connectedBy: z.string(),
});

export type ToolboxGitHubApp = z.infer<typeof toolboxGitHubAppSchema>;
export type ToolboxSentryApp = z.infer<typeof toolboxSentryAppSchema>;
export type ToolboxMcpConnection = z.infer<typeof toolboxMcpConnectionSchema>;

function mcpSecretKey(id: string): string {
  return `${TOOLBOX_KEY_PREFIX}:mcp-secret:${id}`;
}

/** Read the connected GitHub App metadata. */
export async function readToolboxGitHubApp(
  app: ToolboxApp,
): Promise<ToolboxGitHubApp | undefined> {
  return await readToolboxValue(app, GITHUB_APP_KEY, toolboxGitHubAppSchema);
}

/** Write the GitHub App metadata. Call inside `withToolboxWrite`. */
export async function putToolboxGitHubApp(
  app: ToolboxApp,
  value: ToolboxGitHubApp,
): Promise<void> {
  await writeToolboxValue(
    app,
    GITHUB_APP_KEY,
    toolboxGitHubAppSchema.parse(value),
  );
}

/** Save the connected GitHub App metadata. */
export async function saveToolboxGitHubApp(
  app: ToolboxApp,
  value: ToolboxGitHubApp,
): Promise<void> {
  await withToolboxWrite(app, () => putToolboxGitHubApp(app, value));
}

/** Forget the connected GitHub App metadata. */
export async function deleteToolboxGitHubApp(app: ToolboxApp): Promise<void> {
  await withToolboxWrite(app, async () => {
    await app.state.delete(GITHUB_APP_KEY);
  });
}

/** Read the connected Sentry integration metadata. */
export async function readToolboxSentryApp(
  app: ToolboxApp,
): Promise<ToolboxSentryApp | undefined> {
  return await readToolboxValue(app, SENTRY_APP_KEY, toolboxSentryAppSchema);
}

/** Write the Sentry integration metadata. Call inside `withToolboxWrite`. */
export async function putToolboxSentryApp(
  app: ToolboxApp,
  value: ToolboxSentryApp,
): Promise<void> {
  await writeToolboxValue(
    app,
    SENTRY_APP_KEY,
    toolboxSentryAppSchema.parse(value),
  );
}

/** Save the connected Sentry integration metadata. */
export async function saveToolboxSentryApp(
  app: ToolboxApp,
  value: ToolboxSentryApp,
): Promise<void> {
  await withToolboxWrite(app, () => putToolboxSentryApp(app, value));
}

/** Forget the connected Sentry integration metadata. */
export async function deleteToolboxSentryApp(app: ToolboxApp): Promise<void> {
  await withToolboxWrite(app, async () => {
    await app.state.delete(SENTRY_APP_KEY);
  });
}

const MAX_CONNECTION_ID_LENGTH = 64;

/**
 * Return `base`, or `base-2`, `base-3`, and so on: the first id that is not
 * in `taken`. Each stays within the connection id length.
 */
export function uniqueToolboxMcpConnectionId(
  base: string,
  taken: ReadonlySet<string>,
): string {
  if (!taken.has(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const tail = `-${suffix}`;
    const candidate = `${base.slice(0, MAX_CONNECTION_ID_LENGTH - tail.length)}${tail}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** List the Remote MCP connections that Admins added in the Toolbox. */
export async function listToolboxMcpConnections(
  app: ToolboxApp,
  options: { unreadable?: ToolboxUnreadable } = {},
): Promise<ToolboxMcpConnection[]> {
  return (
    (await readToolboxValue(
      app,
      MCP_CONNECTIONS_KEY,
      z.array(toolboxMcpConnectionSchema),
      options,
    )) ?? []
  );
}

/**
 * Add or replace one connection in `current`, the list read in the same
 * `withToolboxWrite`. The bearer token is written first, so a failed list
 * write never pairs the new URL with the old token. `undefined` keeps the
 * stored token, and `null` or a non-bearer mode removes it.
 */
export async function putToolboxMcpConnection(
  app: ToolboxApp,
  current: readonly ToolboxMcpConnection[],
  connection: ToolboxMcpConnection,
  bearerToken?: string | null,
): Promise<void> {
  const parsed = toolboxMcpConnectionSchema.parse(connection);
  if (bearerToken === null || parsed.authMode !== "bearer") {
    await app.state.delete(mcpSecretKey(parsed.id));
  } else if (bearerToken !== undefined) {
    await writeToolboxValue(app, mcpSecretKey(parsed.id), bearerToken);
  }
  const next = current.filter((entry) => entry.id !== parsed.id);
  next.push(parsed);
  await writeToolboxValue(app, MCP_CONNECTIONS_KEY, next);
}

/** Add or replace one Remote MCP connection, with its optional bearer token. */
export async function saveToolboxMcpConnection(
  app: ToolboxApp,
  connection: ToolboxMcpConnection,
  bearerToken?: string | null,
): Promise<void> {
  await withToolboxWrite(app, async () => {
    const current = await listToolboxMcpConnections(app, {
      unreadable: "throw",
    });
    await putToolboxMcpConnection(app, current, connection, bearerToken);
  });
}

/** Remove one Remote MCP connection and its bearer token. */
export async function deleteToolboxMcpConnection(
  app: ToolboxApp,
  id: string,
): Promise<boolean> {
  return await withToolboxWrite(app, async () => {
    const current = await listToolboxMcpConnections(app, {
      unreadable: "throw",
    });
    const next = current.filter((entry) => entry.id !== id);
    await writeToolboxValue(app, MCP_CONNECTIONS_KEY, next);
    await app.state.delete(mcpSecretKey(id));
    return next.length !== current.length;
  });
}

/** Read one Remote MCP bearer token. Only connect code may call it. */
export async function readToolboxMcpBearerToken(
  app: ToolboxApp,
  id: string,
): Promise<string | undefined> {
  return await readToolboxValue(app, mcpSecretKey(id), z.string().min(1));
}

/** Report whether one Remote MCP connection has a stored bearer token. */
export async function hasToolboxMcpBearerToken(
  app: ToolboxApp,
  id: string,
): Promise<boolean> {
  return Boolean(await readToolboxMcpBearerToken(app, id));
}
