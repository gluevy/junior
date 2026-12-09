// What keeps a Toolbox Remote MCP server on public hosts and its token on
// the host it was saved for.
import { describe, expect, it, vi } from "vitest";
import { mcpBearerTokenMovesOrigin } from "@/api/toolbox/mcp-operations";
import {
  createToolboxMcpFetch,
  ToolboxMcpUrlBlockedError,
} from "@/toolbox/mcp-fetch";
import {
  isToolboxMcpDefinition,
  isToolboxMcpProviderOf,
  toolboxMcpClientOptions,
  toolboxMcpDefinition,
} from "@/toolbox/mcp-runtime";
import { assertToolboxMcpUrl } from "@/toolbox/mcp-url";
import { saveToolboxMcpConnection } from "@/toolbox/records";
import { ToolboxSetupError } from "@/toolbox/store";
import { useAppContext } from "../../fixtures/app-context";
import { createToolboxApi, toolboxAppInput } from "../../fixtures/toolbox-api";

const testApp = useAppContext(toolboxAppInput);

const BASE = {
  title: "Docs",
  url: "https://mcp.example.com/mcp",
  enabled: true,
  connectedAtMs: 1,
  connectedBy: "admin@example.com",
};

describe("Toolbox MCP private address ranges", () => {
  it("rejects special-use IPv4 and IPv6 addresses", async () => {
    for (const host of [
      "100.64.0.1",
      "100.127.255.254",
      "198.18.0.1",
      "198.19.255.254",
      "224.0.0.1",
      "239.255.255.250",
      "255.255.255.255",
      "[::]",
      "[64:ff9b::a00:1]",
      "[64:ff9b::1.1.1.1]",
      "[2002:a00:1::1]",
      "[::ffff:10.0.0.1]",
      "[::ffff:a00:1]",
      "[ff02::1]",
      "[fe80::1]",
    ]) {
      await expect(
        assertToolboxMcpUrl(`https://${host}/mcp`),
      ).rejects.toBeInstanceOf(ToolboxSetupError);
    }
  });

  it("accepts the public neighbours of those ranges", async () => {
    for (const host of [
      "100.63.255.254",
      "100.128.0.1",
      "198.20.0.1",
      "223.255.255.254",
      "[2606:4700:4700::1111]",
    ]) {
      await expect(assertToolboxMcpUrl(`https://${host}/mcp`)).resolves.toBe(
        `https://${host}/mcp`,
      );
    }
  });
});

describe("createToolboxMcpFetch", () => {
  it("checks resolved addresses on every request and refuses redirects", async () => {
    const baseFetch = vi.fn<typeof fetch>(async () => new Response("ok"));
    let addresses = [{ address: "1.1.1.1", family: 4 }];
    const toolboxFetch = createToolboxMcpFetch(
      baseFetch,
      async () => addresses,
    );

    const response = await toolboxFetch("https://mcp.example.com/mcp", {
      method: "POST",
    });
    expect(await response.text()).toBe("ok");
    expect(baseFetch.mock.calls[0]?.[1]).toMatchObject({
      method: "POST",
      redirect: "error",
    });

    // The name now resolves to the deployment's own network.
    addresses = [{ address: "10.0.0.5", family: 4 }];
    await expect(
      toolboxFetch(new URL("https://mcp.example.com/mcp")),
    ).rejects.toBeInstanceOf(ToolboxMcpUrlBlockedError);
    await expect(
      toolboxFetch(new Request("http://mcp.example.com/mcp")),
    ).rejects.toBeInstanceOf(ToolboxMcpUrlBlockedError);
    expect(baseFetch).toHaveBeenCalledTimes(1);
  });
});

describe("Toolbox MCP provider identity", () => {
  it("matches by the toolbox- name, not by the last hydration", () => {
    const app = testApp();
    const definition = toolboxMcpDefinition(
      { ...BASE, id: "docs", authMode: "none" },
      undefined,
    )!;
    // Not hydrated into `app.toolbox`, as after a newer hydration.
    expect(isToolboxMcpDefinition(app, definition)).toBe(true);
    expect(isToolboxMcpProviderOf(app, "toolbox-docs")).toBe(true);
    expect(isToolboxMcpProviderOf(app, "vercel-like")).toBe(false);
    for (const plugin of app.catalog.getMcpProviders()) {
      expect(isToolboxMcpDefinition(app, plugin)).toBe(false);
    }
  });

  it("gives Toolbox providers the checked fetch and no person OAuth", () => {
    const app = testApp();
    const personAuth = vi.fn(() => undefined);
    const options = toolboxMcpClientOptions(app, personAuth);
    const toolbox = toolboxMcpDefinition({
      ...BASE,
      id: "docs",
      authMode: "none",
    })!;
    const other = {
      ...toolbox,
      manifest: { ...toolbox.manifest, name: "docs" },
    };
    void options.authProviderFactory?.(toolbox);
    expect(personAuth).not.toHaveBeenCalled();
    void options.authProviderFactory?.(other);
    expect(personAuth).toHaveBeenCalledWith(other);
    expect(options.fetchForProvider?.(toolbox)).toBeTypeOf("function");
    expect(options.fetchForProvider?.(other)).toBeUndefined();
  });
});

describe("Toolbox MCP bearer token origin", () => {
  it("needs a new token when a bearer server moves to another origin", () => {
    const existing = {
      authMode: "bearer" as const,
      url: "https://a.example.com/mcp",
    };
    expect(
      mcpBearerTokenMovesOrigin(existing, {
        authMode: "bearer",
        url: "https://a.example.com/v2/mcp",
      }),
    ).toBe(false);
    expect(
      mcpBearerTokenMovesOrigin(existing, {
        authMode: "bearer",
        url: "https://b.example.com/mcp",
      }),
    ).toBe(true);
    expect(
      mcpBearerTokenMovesOrigin(existing, {
        authMode: "none",
        url: "https://b.example.com/mcp",
      }),
    ).toBe(false);
    expect(
      mcpBearerTokenMovesOrigin(undefined, {
        authMode: "bearer",
        url: "https://b.example.com/mcp",
      }),
    ).toBe(false);
  });

  it("rejects an edit that sends the saved token to a new host", async () => {
    const app = testApp();
    await saveToolboxMcpConnection(
      app,
      { ...BASE, id: "docs", url: "https://1.1.1.1/mcp", authMode: "bearer" },
      "saved-token",
    );
    const request = createToolboxApi(app);
    const response = await request("/api/toolbox/mcp", {
      method: "PUT",
      body: JSON.stringify({
        id: "docs",
        title: "Docs",
        url: "https://8.8.8.8/mcp",
        authMode: "bearer",
      }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error:
        "The server URL moved to another host. Enter the bearer token for the new host.",
    });
  });
});
