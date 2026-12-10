import { Hono } from "hono";
import { afterEach, beforeEach } from "vitest";
import type { User } from "@sentry/junior-plugin-api";
import { createJuniorApi } from "@/api";
import type { JuniorApiEnv } from "@/api/route";
import type { AppContext } from "@/app/context";
import type { InlinePluginManifestDefinition } from "@/chat/plugins/types";

/** The deployment origin of Toolbox test apps. */
export const TOOLBOX_ORIGIN = "https://junior.example.com";

export const TOOLBOX_ADMIN: User = {
  email: "admin@example.com",
  id: "admin-user",
  identities: [],
  isAdmin: true,
};

export const TOOLBOX_MEMBER: User = {
  email: "member@example.com",
  id: "member-user",
  identities: [],
};

/** A plugin that declares env vars under core prefixes, like the Vercel one. */
export const VERCEL_LIKE_PLUGIN: InlinePluginManifestDefinition = {
  manifest: {
    name: "vercel-like",
    displayName: "Vercel Like",
    description: "Declares env vars under the JUNIOR_ and VERCEL_ prefixes.",
    configKeys: [],
    envVars: {
      JUNIOR_VERCEL_TOKEN: {},
      VERCEL_WEBHOOK_SECRET: {},
      VERCEL_OIDC_TOKEN: {},
    },
  },
};

/** A zero-env-var hosted MCP plugin, like Hex or Notion. */
export const MCP_LIKE_PLUGIN: InlinePluginManifestDefinition = {
  manifest: {
    name: "mcp-like",
    displayName: "MCP Like",
    description: "Hosted MCP plugin with no host env vars.",
    configKeys: [],
    mcp: {
      transport: "http",
      url: "https://mcp.example.com/mcp",
    },
  },
};

/** Dedicated Toolbox plugin fixture for GitHub omission checks. */
export const GITHUB_LIKE_PLUGIN: InlinePluginManifestDefinition = {
  manifest: {
    name: "github",
    displayName: "GitHub",
    description: "Dedicated GitHub plugin.",
    configKeys: [],
    envVars: {
      GITHUB_APP_ID: {},
      GITHUB_APP_PRIVATE_KEY: {},
      GITHUB_INSTALLATION_ID: {},
    },
  },
};

/** The app context input of a Toolbox API test. */
export function toolboxAppInput() {
  return {
    defaultPluginsEnabled: false,
    env: {
      // Config requires a URL even when the test opens no database.
      DATABASE_URL:
        process.env["DATABASE_URL"] || "postgres://127.0.0.1:5432/junior",
    },
    options: { deployment: { configuredBaseUrl: TOOLBOX_ORIGIN } },
    pluginConfig: {
      inlineManifests: [
        VERCEL_LIKE_PLUGIN,
        MCP_LIKE_PLUGIN,
        GITHUB_LIKE_PLUGIN,
      ],
    },
  };
}

/**
 * Restore the given `process.env` vars after each test, since the Toolbox
 * writes them. Call it at file or describe scope.
 */
export function restoreEnvAfterEach(names: readonly string[]): void {
  let saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  });
  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
}

/** Serve the Junior API as `viewer`, or as nobody when it is null. */
export function createToolboxApi(
  app: AppContext,
  viewer: User | null = TOOLBOX_ADMIN,
) {
  const api = new Hono<JuniorApiEnv>();
  api.use("*", async (context, next) => {
    if (viewer) context.set("viewer", viewer);
    await next();
  });
  api.route("/", createJuniorApi({ app, waitUntil: () => undefined }));
  return (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("content-type", "application/json");
    return api.request(path, { ...init, headers });
  };
}
