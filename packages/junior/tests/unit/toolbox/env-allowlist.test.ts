import { afterEach, describe, expect, it } from "vitest";
import {
  assertToolboxEnvName,
  readPluginEnvOverrides,
  setPluginEnvOverrides,
  ToolboxSetupError,
} from "@/toolbox/store";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext(() => ({
  env: {
    DATABASE_URL:
      process.env["DATABASE_URL"] || "postgres://127.0.0.1:5432/junior",
  },
}));
const DECLARED = new Set([
  "JUNIOR_VERCEL_TOKEN",
  "VERCEL_WEBHOOK_SECRET",
  "JUNIOR_ENCRYPTION_KEYS",
  "VERCEL_OIDC_TOKEN",
]);
const TOUCHED_ENV = ["JUNIOR_VERCEL_TOKEN", "VERCEL_WEBHOOK_SECRET"];
const savedEnv = Object.fromEntries(
  TOUCHED_ENV.map((name) => [name, process.env[name]]),
);

afterEach(() => {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe("Toolbox env allowlist", () => {
  it("allows declared plugin env vars under core prefixes", async () => {
    const app = testApp();
    for (const name of ["JUNIOR_VERCEL_TOKEN", "VERCEL_WEBHOOK_SECRET"]) {
      expect(() => assertToolboxEnvName(name)).toThrow(ToolboxSetupError);
      expect(() => assertToolboxEnvName(name, DECLARED)).not.toThrow();
    }
    await setPluginEnvOverrides(
      app,
      { JUNIOR_VERCEL_TOKEN: "token", VERCEL_WEBHOOK_SECRET: "secret" },
      { allowedNames: DECLARED },
    );
    expect(await readPluginEnvOverrides(app)).toEqual({
      JUNIOR_VERCEL_TOKEN: "token",
      VERCEL_WEBHOOK_SECRET: "secret",
    });
    expect(app.config.pluginEnv["JUNIOR_VERCEL_TOKEN"]).toBe("token");
  });

  it("keeps core secrets blocked even when a plugin declares them", async () => {
    for (const name of [
      "JUNIOR_ENCRYPTION_KEYS",
      "JUNIOR_SECRET",
      "VERCEL_OIDC_TOKEN",
      "VERCEL_URL",
      "VERCEL_ENV",
      "SLACK_BOT_TOKEN",
      "SLACK_SIGNING_SECRET",
      "SLACK_APP_TOKEN",
    ]) {
      expect(() =>
        assertToolboxEnvName(name, new Set([...DECLARED, name])),
      ).toThrow(ToolboxSetupError);
    }
    await expect(
      setPluginEnvOverrides(
        testApp(),
        { JUNIOR_ENCRYPTION_KEYS: "k" },
        { allowedNames: DECLARED },
      ),
    ).rejects.toBeInstanceOf(ToolboxSetupError);
    expect(await readPluginEnvOverrides(testApp())).toEqual({});
  });
});
