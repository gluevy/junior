/** Check the URL of a Remote MCP server that an Admin adds in the Toolbox. */
import {
  assertPublicUrl,
  systemHostnameLookup,
} from "@/chat/tool-support/web/network";
import { ToolboxSetupError } from "./store";

/**
 * Return the normalized URL when it is HTTPS, carries no credentials, and
 * names a public host. Junior connects from the server, so a private or
 * loopback host would reach the deployment's own network.
 */
export async function assertToolboxMcpUrl(rawUrl: string): Promise<string> {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new ToolboxSetupError("Enter a valid MCP server URL.");
  }
  if (url.protocol !== "https:") {
    throw new ToolboxSetupError("The MCP server URL must use HTTPS.");
  }
  if (url.username || url.password) {
    throw new ToolboxSetupError(
      "Put credentials in the bearer token, not in the MCP server URL.",
    );
  }
  try {
    await assertPublicUrl(url.toString(), systemHostnameLookup);
  } catch (error) {
    throw new ToolboxSetupError(
      error instanceof Error && error.message
        ? error.message
        : "The MCP server URL must name a public host.",
    );
  }
  url.hash = "";
  return url.toString();
}
