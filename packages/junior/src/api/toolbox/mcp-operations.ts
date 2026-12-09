/** Admin operations for the Remote MCP servers that the Toolbox adds. */
import { logInfo } from "@/chat/logging";
import { findToolboxPreset } from "@/toolbox/presets";
import {
  deleteToolboxMcpConnection,
  hasToolboxMcpBearerToken,
  listToolboxMcpConnections,
  putToolboxMcpConnection,
  type ToolboxMcpConnection,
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
  deleteToolboxMcpConnectionResponseSchema,
  toolboxMcpConnectionParamsSchema,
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

function uniqueId(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const tail = `-${suffix}`;
    const candidate = `${base.slice(0, MAX_ID_LENGTH - tail.length)}${tail}`;
    if (!taken.has(candidate)) return candidate;
  }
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
        const id =
          existing?.id ??
          uniqueId(
            toolboxMcpConnectionId(input.presetKey ?? input.title),
            new Set(connections.map((entry) => entry.id)),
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
        if (input.authMode === "bearer" && !input.bearerToken && !keepsToken) {
          throw new ToolboxSetupError(
            "Enter the bearer token for this server.",
          );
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
      return await toolboxOverviewAfterWrite(app, callbackOrigin);
    });
  },
  api: { method: "PUT", path: "/api/toolbox/mcp" },
});

/** Remove one Remote MCP server and its bearer token. */
export const deleteToolboxMcpConnectionOperation = defineOperation({
  name: "deleteToolboxMcpConnection",
  description: "Remove a Remote MCP server and its stored bearer token.",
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
      await hydrateToolbox(app, { force: true });
    });
    logInfo("dashboard.toolbox.mcp_connection_deleted", {
      "app.toolbox.mcp_connection_id": id,
    });
    return { disconnected: true as const };
  },
  api: { method: "DELETE", path: "/api/toolbox/mcp/:id" },
});

/** Every Admin operation for Toolbox Remote MCP servers. */
export const toolboxMcpOperations: readonly SignedInOperation[] = [
  upsertToolboxMcpConnectionOperation,
  deleteToolboxMcpConnectionOperation,
];
