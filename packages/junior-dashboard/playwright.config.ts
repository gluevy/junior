import { defineConfig, devices } from "@playwright/test";

// Match the host keys that Playwright sends for ControlOrMeta.
const { userAgent, ...desktop } = devices["Desktop Chrome"];
const chrome = {
  ...desktop,
  ...(process.platform === "darwin" ? undefined : { userAgent }),
  ...(process.env["GITHUB_ACTIONS"] ? { channel: "chrome" } : undefined),
};

export default defineConfig({
  testDir: "./e2e",
  outputDir: "../../.playwright/junior-dashboard",
  timeout: 30_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: true,
  forbidOnly: Boolean(process.env["CI"]),
  retries: process.env["CI"] ? 1 : 0,
  ...(process.env["GITHUB_ACTIONS"] ? { workers: 4 } : undefined),
  ...(process.env["CI"] ? { maxFailures: 10 } : undefined),
  reporter: process.env["CI"] ? [["github"], ["list"]] : "list",
  use: {
    ...chrome,
    colorScheme: "dark",
    contextOptions: { reducedMotion: "reduce" },
    launchOptions: {
      args: ["--disable-partial-raster"],
    },
    trace: "retain-on-failure",
  },
});
