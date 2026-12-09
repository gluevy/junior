// How the Toolbox store keeps saved secrets: no expiry, no silent wipe of a
// value it cannot read, and one hydration at a time per app.
import { describe, expect, it, vi } from "vitest";
import { resolveToolboxOrigin } from "@/api/toolbox/setup-step";
import { createEncryptedState } from "@/chat/encryption/state";
import { loadConfig } from "@/config";
import {
  listToolboxMcpConnections,
  saveToolboxMcpConnection,
} from "@/toolbox/records";
import {
  hydrateToolboxPluginEnv,
  readPluginEnvOverrides,
  setPluginEnvOverrides,
  ToolboxSetupError,
} from "@/toolbox/store";
import { useAppContext } from "../../fixtures/app-context";
import { restoreEnvAfterEach } from "../../fixtures/toolbox-api";

const testApp = useAppContext(() => ({
  env: {
    DATABASE_URL:
      process.env["DATABASE_URL"] || "postgres://127.0.0.1:5432/junior",
  },
}));
restoreEnvAfterEach(["TOOLBOX_TEST_NEW", "TOOLBOX_TEST_OTHER"]);

// An envelope from a key that this deployment does not have.
const FOREIGN_ENVELOPE = "jenc:v1:retired-key:AAAA.BBBB.CCCC";

describe("Toolbox storage", () => {
  it("saves records with no expiry", async () => {
    const app = testApp();
    const set = vi.spyOn(app.state, "set");
    await setPluginEnvOverrides(app, { TOOLBOX_TEST_NEW: "value" });
    await saveToolboxMcpConnection(
      app,
      {
        id: "docs",
        title: "Docs",
        url: "https://1.1.1.1/mcp",
        authMode: "bearer",
        enabled: true,
        connectedAtMs: 1,
        connectedBy: "admin@example.com",
      },
      "token",
    );
    const toolboxWrites = set.mock.calls.filter(
      ([key]) =>
        String(key).startsWith("junior:toolbox:") &&
        !String(key).startsWith("junior:toolbox:write"),
    );
    expect(toolboxWrites.map(([key]) => key)).toEqual(
      expect.arrayContaining([
        "junior:toolbox:plugin-env",
        "junior:toolbox:rev",
        "junior:toolbox:mcp-connections",
        "junior:toolbox:mcp-secret:docs",
      ]),
    );
    for (const [key, , ttl] of toolboxWrites) {
      expect({ key, ttl }).toEqual({ key, ttl: undefined });
    }
  });

  it("refuses to overwrite saved values that it cannot read", async () => {
    const app = testApp();
    await app.state.set("junior:toolbox:plugin-env", FOREIGN_ENVELOPE);
    await app.state.set("junior:toolbox:mcp-connections", FOREIGN_ENVELOPE);

    // Reads go on without them.
    expect(await readPluginEnvOverrides(app)).toEqual({});
    expect(await listToolboxMcpConnections(app)).toEqual([]);

    await expect(
      setPluginEnvOverrides(app, { TOOLBOX_TEST_NEW: "value" }),
    ).rejects.toMatchObject({ name: "ToolboxSetupError", status: 409 });
    await expect(
      saveToolboxMcpConnection(app, {
        id: "docs",
        title: "Docs",
        url: "https://1.1.1.1/mcp",
        authMode: "none",
        enabled: true,
        connectedAtMs: 1,
        connectedBy: "admin@example.com",
      }),
    ).rejects.toBeInstanceOf(ToolboxSetupError);
    expect(await app.state.get("junior:toolbox:plugin-env")).toBe(
      FOREIGN_ENVELOPE,
    );
    expect(await app.state.get("junior:toolbox:mcp-connections")).toBe(
      FOREIGN_ENVELOPE,
    );
  });

  it("blocks the dashboard Google sign-in credentials", async () => {
    for (const name of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]) {
      await expect(
        setPluginEnvOverrides(testApp(), { [name]: "x" }),
      ).rejects.toBeInstanceOf(ToolboxSetupError);
    }
  });
});

describe("hydrateToolboxPluginEnv", () => {
  it("never applies an older read over a newer one", async () => {
    const app = testApp();
    await setPluginEnvOverrides(app, {
      TOOLBOX_TEST_NEW: "first",
      TOOLBOX_TEST_OTHER: "kept",
    });
    // Another instance removes one override.
    await createEncryptedState(app, app.state).set(
      "junior:toolbox:plugin-env",
      { TOOLBOX_TEST_OTHER: "kept" },
    );
    await app.state.set("junior:toolbox:rev", "other-instance");

    const get = vi.spyOn(app.state, "get");
    await Promise.all([
      hydrateToolboxPluginEnv(app, { force: true }),
      hydrateToolboxPluginEnv(app, { force: true }),
      hydrateToolboxPluginEnv(app),
    ]);
    // Two forced runs read the store in turn; the plain call joins one.
    expect(
      get.mock.calls.filter(([key]) => key === "junior:toolbox:plugin-env"),
    ).toHaveLength(2);
    expect(process.env["TOOLBOX_TEST_NEW"]).toBeUndefined();
    expect("TOOLBOX_TEST_NEW" in app.config.pluginEnv).toBe(false);
    expect(process.env["TOOLBOX_TEST_OTHER"]).toBe("kept");
    expect(app.toolbox.envHydration).toBeUndefined();
  });
});

describe("resolveToolboxOrigin", () => {
  const BASE_ENV = {
    DATABASE_URL: "postgres://127.0.0.1:5432/junior",
    JUNIOR_ENCRYPTION_KEYS: `k1:${Buffer.alloc(32, 1).toString("base64")}`,
    VERCEL_PROJECT_PRODUCTION_URL: "junior-prod.vercel.app",
    VERCEL_URL: "junior-abc.vercel.app",
  };
  const origin = (env: Record<string, string>) =>
    resolveToolboxOrigin({ config: loadConfig({ env }) });

  it("prefers the base URL, then a preview's own URL, then production", () => {
    expect(
      origin({
        ...BASE_ENV,
        VERCEL_ENV: "preview",
        JUNIOR_BASE_URL: "https://junior.example.com/",
      }),
    ).toBe("https://junior.example.com");
    expect(origin({ ...BASE_ENV, VERCEL_ENV: "preview" })).toBe(
      "https://junior-abc.vercel.app",
    );
    expect(origin({ ...BASE_ENV, VERCEL_ENV: "production" })).toBe(
      "https://junior-prod.vercel.app",
    );
  });
});
