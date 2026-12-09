import { describe, expect, it, vi } from "vitest";
import {
  hydrateToolboxMcpProviders,
  isToolboxMcpDefinition,
  mcpProvidersWithToolbox,
  toolboxMcpDefinition,
  toolboxMcpProviders,
} from "@/toolbox/mcp-runtime";
import { assertToolboxMcpUrl } from "@/toolbox/mcp-url";
import { saveToolboxMcpConnection } from "@/toolbox/records";
import {
  TOOLBOX_HYDRATION_TTL_MS,
  ToolboxSetupError,
  writeToolboxValue,
} from "@/toolbox/store";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext(() => ({
  env: {
    DATABASE_URL:
      process.env["DATABASE_URL"] || "postgres://127.0.0.1:5432/junior",
  },
}));

const BASE = {
  title: "Docs",
  url: "https://mcp.example.com/mcp",
  enabled: true,
  connectedAtMs: 1,
  connectedBy: "admin@example.com",
};

describe("toolboxMcpDefinition", () => {
  it("builds a provider with a static bearer header", () => {
    const definition = toolboxMcpDefinition(
      { ...BASE, id: "docs", authMode: "bearer" },
      "token-1",
    );
    expect(definition?.manifest).toMatchObject({
      name: "toolbox-docs",
      displayName: "Docs",
      mcp: {
        transport: "http",
        url: BASE.url,
        headers: { Authorization: "Bearer token-1" },
      },
    });
    expect(
      toolboxMcpDefinition({ ...BASE, id: "open", authMode: "none" })?.manifest
        .mcp?.headers,
    ).toBeUndefined();
  });

  it("skips disabled, OAuth, tokenless, and templated connections", () => {
    expect(
      toolboxMcpDefinition({
        ...BASE,
        id: "a",
        authMode: "none",
        enabled: false,
      }),
    ).toBeUndefined();
    expect(
      toolboxMcpDefinition({ ...BASE, id: "b", authMode: "oauth" }),
    ).toBeUndefined();
    expect(
      toolboxMcpDefinition({ ...BASE, id: "c", authMode: "bearer" }),
    ).toBeUndefined();
    expect(
      toolboxMcpDefinition(
        { ...BASE, id: "d", authMode: "bearer" },
        "${SENTRY_AUTH_TOKEN}",
      ),
    ).toBeUndefined();
  });
});

describe("hydrateToolboxMcpProviders", () => {
  it("adds enabled connections after the catalog providers", async () => {
    const app = testApp();
    await saveToolboxMcpConnection(
      app,
      { ...BASE, id: "docs", authMode: "bearer" },
      "token-1",
    );
    await saveToolboxMcpConnection(app, {
      ...BASE,
      id: "people",
      authMode: "oauth",
    });
    expect(toolboxMcpProviders(app)).toEqual([]);

    await hydrateToolboxMcpProviders(app);
    expect(toolboxMcpProviders(app).map((p) => p.manifest.name)).toEqual([
      "toolbox-docs",
    ]);
    const all = mcpProvidersWithToolbox(app);
    expect(all.at(-1)?.manifest.name).toBe("toolbox-docs");
    expect(all.length).toBe(app.catalog.getMcpProviders().length + 1);
    expect(
      all.map((plugin) => isToolboxMcpDefinition(app, plugin)).at(-1),
    ).toBe(true);
    expect(
      app.catalog
        .getMcpProviders()
        .some((plugin) => isToolboxMcpDefinition(app, plugin)),
    ).toBe(false);
  });

  it("sees its own writes at once and another instance's after the TTL", async () => {
    const app = testApp();
    const names = () => toolboxMcpProviders(app).map((p) => p.manifest.name);
    await hydrateToolboxMcpProviders(app);
    await saveToolboxMcpConnection(app, {
      ...BASE,
      id: "open",
      authMode: "none",
    });
    await hydrateToolboxMcpProviders(app);
    expect(names()).toEqual(["toolbox-open"]);

    // Another instance removes it and bumps the shared revision.
    await writeToolboxValue(app, "junior:toolbox:mcp-connections", []);
    await app.state.set("junior:toolbox:rev", "other-instance");
    await hydrateToolboxMcpProviders(app);
    expect(names()).toEqual(["toolbox-open"]);

    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + TOOLBOX_HYDRATION_TTL_MS + 1);
    try {
      await hydrateToolboxMcpProviders(app);
    } finally {
      vi.restoreAllMocks();
    }
    expect(names()).toEqual([]);
  });
});

// Literal addresses and blocked names need no DNS lookup.
describe("assertToolboxMcpUrl", () => {
  it("accepts a public HTTPS URL", async () => {
    await expect(assertToolboxMcpUrl("https://1.1.1.1/mcp#x")).resolves.toBe(
      "https://1.1.1.1/mcp",
    );
  });

  it("rejects HTTP, credentials, and private hosts", async () => {
    for (const url of [
      "http://1.1.1.1/mcp",
      "https://user:pass@1.1.1.1/mcp",
      "https://localhost/mcp",
      "https://127.0.0.1/mcp",
      "https://10.0.0.5/mcp",
      "https://[::1]/mcp",
      "https://mcp.internal/mcp",
      "not a url",
    ]) {
      await expect(assertToolboxMcpUrl(url)).rejects.toBeInstanceOf(
        ToolboxSetupError,
      );
    }
  });
});
