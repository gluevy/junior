/** Admin operations for the Remote MCP servers that the Toolbox adds. */
import { logInfo } from "@/chat/logging";
import {
  completeToolboxMcpOAuthFromUrl,
  deleteToolboxMcpOAuthGrant,
  disconnectToolboxMcpOAuth,
  mcpOAuthGrantMoves,
  SENTRY_MCP_PRESET_KEY,
  startSentryMcpOAuth,
  startToolboxMcpOAuth,
} from "@/toolbox/mcp-oauth";
import { findToolboxPreset } from "@/toolbox/presets";
import {
  deleteToolboxMcpConnection,
  hasToolboxMcpBearerToken,
  listToolboxMcpConnections,
  putToolboxMcpConnection,
  type ToolboxMcpConnection,
  uniqueToolboxMcpConnectionId,
} from "@/toolbox/records";
import { assertToolboxMcpUrl } from "@/toolbox/mcp-url";
import { hydrateToolbox } from "@/toolbox/hydrate";
import { ToolboxSetupError, withToolboxWrite } from "@/toolbox/store";
import {
  defineOperation,
  writeAnnotations,
  type SignedInOperation,
} from "../operation";
import {
  completeToolboxMcpOAuthBodySchema,
  deleteToolboxMcpConnectionResponseSchema,
  startSentryMcpOAuthBodySchema,
  startToolboxMcpOAuthResponseSchema,
  toolboxMcpConnectionParamsSchema,
  toolboxMcpOAuthBodySchema,
  toolboxOverviewSchema,
  upsertToolboxMcpConnectionBodySchema,
} from "../schema/toolbox";
import { assertAdmin } from "../viewer";
import {
  resolveToolboxOrigin,
  toolboxOverviewAfterWrite,
  toolboxStep,
} from "./setup-step";

const MAX_ID_LENGTH = 64;

/** Turn a title into a connection id: lowercase letters, digits, and `-`. */
export function toolboxMcpConnectionId(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_ID_LENGTH)
    .replace(/-+$/, "");
  return slug || "mcp";
}

/**
 * Return true when an edit moves a bearer server to another origin. The
 * stored token was meant for the old host, so the Admin must enter it again.
 */
export function mcpBearerTokenMovesOrigin(
  existing: Pick<ToolboxMcpConnection, "authMode" | "url"> | undefined,
  next: { authMode: ToolboxMcpConnection["authMode"]; url: string },
): boolean {
  return (
    existing !== undefined &&
    next.authMode === "bearer" &&
    new URL(next.url).origin !== new URL(existing.url).origin
  );
}

/** Add or update one Remote MCP server, with its optional bearer token. */
export const upsertToolboxMcpConnectionOperation = defineOperation({
  name: "upsertToolboxMcpConnection",
  description:
    "Add or update a Remote MCP server that the agent can use. Bearer tokens are stored encrypted and never returned.",
  input: upsertToolboxMcpConnectionBodySchema,
  output: toolboxOverviewSchema,
  annotations: writeAnnotations,
  run: async (viewer, input, { app }) => {
    assertAdmin(viewer);
    const callbackOrigin = resolveToolboxOrigin(app, input.origin);
    return await toolboxStep(async () => {
      if (input.presetKey && !findToolboxPreset(input.presetKey)) {
        throw new ToolboxSetupError(`Unknown preset "${input.presetKey}".`);
      }
      if (input.bearerToken?.includes("${")) {
        throw new ToolboxSetupError("The bearer token cannot contain `${`.");
      }
      // DNS checks run before the lock. Everything that reads the saved
      // list runs inside it, so two edits cannot pick one id or token.
      const url = await assertToolboxMcpUrl(input.url);
      const id = await withToolboxWrite(app, async () => {
        const connections = await listToolboxMcpConnections(app, {
          unreadable: "throw",
        });
        const existing = input.id
          ? connections.find((entry) => entry.id === input.id)
          : undefined;
        if (input.id && !existing) {
          throw new ToolboxSetupError("Remote MCP server not found.", 404);
        }
        // Only the hosted Sentry MCP connection may take its id, so the
        // Sentry setup never finds a custom server titled "Sentry MCP".
        const taken = new Set(connections.map((entry) => entry.id));
        if (input.presetKey !== SENTRY_MCP_PRESET_KEY) {
          taken.add(SENTRY_MCP_PRESET_KEY);
        }
        const id =
          existing?.id ??
          uniqueToolboxMcpConnectionId(
            toolboxMcpConnectionId(input.presetKey ?? input.title),
            taken,
          );
        const movesOrigin = mcpBearerTokenMovesOrigin(existing, {
          authMode: input.authMode,
          url,
        });
        if (movesOrigin && !input.bearerToken) {
          throw new ToolboxSetupError(
            "The server URL moved to another host. Enter the bearer token for the new host.",
          );
        }
        const keepsToken =
          input.bearerToken === undefined &&
          existing !== undefined &&
          (await hasToolboxMcpBearerToken(app, id));
        // Check every input before anything is deleted, so a failed edit
        // keeps a working OAuth grant.
        if (input.authMode === "bearer" && !input.bearerToken && !keepsToken) {
          throw new ToolboxSetupError(
            "Enter the bearer token for this server.",
          );
        }
        // An OAuth grant belongs to its exact URL. A new id may also reuse
        // the name of a removed server, whose grant must not carry over.
        if (
          existing === undefined ||
          mcpOAuthGrantMoves(existing, { authMode: input.authMode, url })
        ) {
          await deleteToolboxMcpOAuthGrant(app, id);
        }
        await putToolboxMcpConnection(
          app,
          connections,
          {
            id,
            presetKey: input.presetKey,
            title: input.title,
            description: input.description || undefined,
            url,
            authMode: input.authMode,
            enabled: input.enabled,
            connectedAtMs: existing?.connectedAtMs ?? Date.now(),
            connectedBy: existing?.connectedBy ?? viewer.email,
          },
          input.bearerToken,
        );
        return id;
      });
      logInfo("dashboard.toolbox.mcp_connection_saved", {
        "app.toolbox.mcp_connection_id": id,
        "app.toolbox.mcp_auth_mode": input.authMode,
      });
      return {
        ...(await toolboxOverviewAfterWrite(app, callbackOrigin)),
        savedConnectionId: id,
      };
    });
  },
  api: { method: "PUT", path: "/api/toolbox/mcp" },
});

/** Remove one Remote MCP server and its bearer token. */
export const deleteToolboxMcpConnectionOperation = defineOperation({
  name: "deleteToolboxMcpConnection",
  description:
    "Remove a Remote MCP server and its stored bearer token or OAuth grant.",
  input: toolboxMcpConnectionParamsSchema,
  output: deleteToolboxMcpConnectionResponseSchema,
  annotations: {
    destructiveHint: true,
    idempotentHint: true,
    readOnlyHint: false,
  },
  run: async (viewer, { id }, { app }) => {
    assertAdmin(viewer);
    await toolboxStep(async () => {
      await deleteToolboxMcpConnection(app, id);
      await deleteToolboxMcpOAuthGrant(app, id);
      await hydrateToolbox(app, { force: true });
    });
    logInfo("dashboard.toolbox.mcp_connection_deleted", {
      "app.toolbox.mcp_connection_id": id,
    });
    return { disconnected: true as const };
  },
  api: { method: "DELETE", path: "/api/toolbox/mcp/:id" },
});

/** Start an Admin's one-click OAuth sign-in for one saved OAuth server. */
export const startToolboxMcpOAuthOperation = defineOperation({
  name: "startToolboxMcpOAuth",
  description:
    "Start the OAuth sign-in that connects a saved OAuth Remote MCP server for the whole team. Returns the provider sign-in URL.",
  input: toolboxMcpOAuthBodySchema,
  output: startToolboxMcpOAuthResponseSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: async (viewer, { id, origin }, { app }) => {
    assertAdmin(viewer);
    const callbackOrigin = resolveToolboxOrigin(app, origin);
    const started = await toolboxStep(() =>
      startToolboxMcpOAuth(app, {
        id,
        origin: callbackOrigin,
        startedBy: viewer.email,
      }),
    );
    logInfo("dashboard.toolbox.mcp_oauth_started", {
      "app.toolbox.mcp_connection_id": id,
    });
    return started;
  },
  api: { method: "POST", path: "/api/toolbox/mcp/:id/oauth/start" },
});

/** Complete a loopback OAuth sign-in from the pasted redirect URL. */
export const completeToolboxMcpOAuthOperation = defineOperation({
  name: "completeToolboxMcpOAuth",
  description:
    "Finish a loopback Remote MCP OAuth sign-in using the redirect URL copied from the Admin's browser address bar.",
  input: completeToolboxMcpOAuthBodySchema,
  output: toolboxOverviewSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: async (viewer, { id, origin, redirectUrl }, { app }) => {
    assertAdmin(viewer);
    const callbackOrigin = resolveToolboxOrigin(app, origin);
    return await toolboxStep(async () => {
      await completeToolboxMcpOAuthFromUrl(app, {
        id,
        redirectUrl,
        viewerEmail: viewer.email,
      });
      logInfo("dashboard.toolbox.mcp_oauth_completed", {
        "app.toolbox.mcp_connection_id": id,
      });
      return await toolboxOverviewAfterWrite(app, callbackOrigin);
    });
  },
  api: { method: "POST", path: "/api/toolbox/mcp/:id/oauth/complete" },
});

/** Forget the OAuth grant of one saved server, and keep the server. */
export const disconnectToolboxMcpOAuthOperation = defineOperation({
  name: "disconnectToolboxMcpOAuth",
  description:
    "Remove the stored OAuth grant of a Remote MCP server. The server stays saved and can be connected again.",
  input: toolboxMcpOAuthBodySchema,
  output: toolboxOverviewSchema,
  annotations: {
    destructiveHint: true,
    idempotentHint: true,
    readOnlyHint: false,
  },
  run: async (viewer, { id, origin }, { app }) => {
    assertAdmin(viewer);
    const callbackOrigin = resolveToolboxOrigin(app, origin);
    return await toolboxStep(async () => {
      await disconnectToolboxMcpOAuth(app, id);
      logInfo("dashboard.toolbox.mcp_oauth_disconnected", {
        "app.toolbox.mcp_connection_id": id,
      });
      return await toolboxOverviewAfterWrite(app, callbackOrigin);
    });
  },
  api: { method: "POST", path: "/api/toolbox/mcp/:id/oauth/disconnect" },
});

/** Add Sentry's hosted MCP server if needed and start its OAuth sign-in. */
export const startSentryMcpOAuthOperation = defineOperation({
  name: "startSentryMcpOAuth",
  description:
    "Add Sentry's hosted MCP server to the Toolbox if needed, then start the OAuth sign-in that connects it for the whole team.",
  input: startSentryMcpOAuthBodySchema,
  output: startToolboxMcpOAuthResponseSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: async (viewer, { origin }, { app }) => {
    assertAdmin(viewer);
    const callbackOrigin = resolveToolboxOrigin(app, origin);
    const { authorizationUrl, callbackMode, connectionId } = await toolboxStep(
      () =>
        startSentryMcpOAuth(app, {
          origin: callbackOrigin,
          startedBy: viewer.email,
        }),
    );
    logInfo("dashboard.toolbox.mcp_oauth_started", {
      "app.toolbox.mcp_connection_id": connectionId,
    });
    return { authorizationUrl, callbackMode };
  },
  api: { method: "POST", path: "/api/toolbox/sentry/mcp/start" },
});

/** Every Admin operation for Toolbox Remote MCP servers. */
export const toolboxMcpOperations: readonly SignedInOperation[] = [
  upsertToolboxMcpConnectionOperation,
  deleteToolboxMcpConnectionOperation,
  startToolboxMcpOAuthOperation,
  completeToolboxMcpOAuthOperation,
  disconnectToolboxMcpOAuthOperation,
  startSentryMcpOAuthOperation,
];
