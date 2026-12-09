/**
 * The `fetch` that Toolbox Remote MCP clients use. An Admin saved the URL
 * after a public-host check, but DNS can change after that, and a server can
 * redirect. So every request checks its URL and resolved addresses again,
 * and refuses redirects.
 */
import {
  assertPublicUrl,
  type HostnameLookup,
} from "@/chat/tool-support/web/network";

/** Raised when a Toolbox MCP request targets a host it may not reach. */
export class ToolboxMcpUrlBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolboxMcpUrlBlockedError";
  }
}

function requestUrl(input: RequestInfo | URL): URL {
  if (input instanceof URL) return input;
  if (typeof input === "string") return new URL(input);
  return new URL(input.url);
}

/**
 * Wrap `baseFetch` so each request must be HTTPS to a host whose addresses
 * are all public right before it connects, with no redirect followed. The
 * connection resolves the name again, so a resolver that answers twice with
 * different addresses can still win the race; the check narrows that window
 * to one request instead of the life of the saved URL.
 */
export function createToolboxMcpFetch(
  baseFetch: typeof fetch,
  lookup: HostnameLookup,
): typeof fetch {
  return async (input, init) => {
    const url = requestUrl(input);
    if (url.protocol !== "https:") {
      throw new ToolboxMcpUrlBlockedError(
        "Toolbox MCP servers must use HTTPS.",
      );
    }
    try {
      await assertPublicUrl(url.toString(), lookup);
    } catch (error) {
      throw new ToolboxMcpUrlBlockedError(
        error instanceof Error && error.message
          ? error.message
          : "The Toolbox MCP server must resolve to a public host.",
      );
    }
    // A redirect could reach a private host that the check never saw.
    return await baseFetch(input, { ...init, redirect: "error" });
  };
}
