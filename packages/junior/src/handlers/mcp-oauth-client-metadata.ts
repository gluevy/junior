import type { AppContext } from "@/app/context-types";
import {
  getMcpOAuthCallbackPath,
  getMcpOAuthClientMetadataPath,
} from "@/chat/mcp/oauth";
import { createClientMetadata } from "@/chat/mcp/oauth-provider";
import { isPluginEnabled } from "@/toolbox/plugin-enablement";

/**
 * Serve the Client ID Metadata Document of Junior's OAuth client for one
 * MCP provider. An authorization server without dynamic registration reads
 * it to learn the client's name and callback.
 */
export function GET(
  app: Pick<AppContext, "catalog" | "config" | "toolbox">,
  provider: string,
): Response {
  const baseUrl = app.config.deployment.baseUrl;
  if (
    !baseUrl ||
    !isPluginEnabled(app, provider) ||
    !app.catalog.getDefinition(provider)?.manifest.mcp
  ) {
    return new Response("Not Found", { status: 404 });
  }
  return Response.json(
    {
      client_id: `${baseUrl}${getMcpOAuthClientMetadataPath(provider)}`,
      ...createClientMetadata(
        app,
        `${baseUrl}${getMcpOAuthCallbackPath(provider)}`,
      ),
    },
    { headers: { "cache-control": "public, max-age=3600" } },
  );
}
