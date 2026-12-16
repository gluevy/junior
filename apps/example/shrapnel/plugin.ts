import {
  defineJuniorPlugin,
  type ApiRouteRegistrationHookContext,
  type PluginRouteApp,
} from "@sentry/junior-plugin-api";
import { trialTool } from "./tools/trial.ts";
import { trialPage } from "./page.ts";
import {
  runId,
  runTrial,
  move,
  TrialError,
  privateViewer,
  type Selection,
  type TrialConfig,
} from "./trial.ts";

const endpoint = "https://gluevy-junior-shrapnel.pages.dev/trial";
function json(value: unknown, status = 200) {
  return Response.json(value, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function selection(request: Request): Selection | undefined {
  const url = new URL(request.url);
  if (url.search) return;
  const [, id, version, choice, ...rest] = url.pathname.split("/");
  if (request.method === "POST" && url.pathname === "/start")
    return { action: "start" };
  if (!id || !runId.safeParse(id).success || rest.length > 0) return;
  if (request.method === "GET" && version === undefined)
    return { action: "replay", id };
  const action = move.safeParse(choice);
  if (
    request.method === "POST" &&
    action.success &&
    version &&
    /^[1-3]$/.test(version)
  ) {
    return { action: action.data, id, version: Number(version) };
  }
  return;
}

// The dashboard owns sign-in. Only the person's browser can answer this exercise.
function routes(
  config: TrialConfig,
  ctx: ApiRouteRegistrationHookContext,
): PluginRouteApp {
  return {
    async fetch(request, session) {
      const user = session?.auth.user;
      if (!user?.email || user.emailVerified !== true)
        return json({ error: "Sign in to start a trial." }, 401);
      if (
        request.method === "GET" &&
        new URL(request.url).pathname === "/session"
      )
        return json({ ready: true });
      if (
        request.method === "POST" &&
        (request.headers.get("origin") !== new URL(request.url).origin ||
          request.headers.get("x-shrapnel-trial") !== "1" ||
          request.headers.has("authorization"))
      ) {
        return json({ error: "Only the trial page can change a run." }, 403);
      }
      const event = selection(request);
      if (!event) return json({ error: "Unknown trial action." }, 404);
      const owner = await ctx.users.resolve(user.email);
      if (!owner) return json({ error: "Sign in to start a trial." }, 401);
      try {
        return json(
          await runTrial(config, ctx.cache, owner.id, event, request.signal),
        );
      } catch (error) {
        if (error instanceof TrialError)
          return json({ error: error.message }, error.status);
        throw error;
      }
    },
  };
}

/** Install the Cloudflare exercise only in the app configured for it. */
export function shrapnelTrial(config: TrialConfig) {
  return defineJuniorPlugin({
    manifest: {
      name: "shrapnel",
      displayName: "Shrapnel",
      description: "Replay a private four-service SDK trial on Cloudflare.",
      envVars: { SHRAPNEL_TRIAL_KEY: { exposeToCommandEnv: false } },
    },
    hooks: {
      routes: () => [{ method: "GET", path: "/shrapnel", handler: trialPage }],
      apiRoutes: (ctx) => routes(config, ctx),
      tools: () => ({ trial: trialTool(config) }),
      disabledTools(ctx): Record<string, string> {
        return privateViewer(ctx)
          ? {}
          : { trial: "Open a private web Thread to read your Shrapnel trial." };
      },
    },
  });
}

/** A deployment that has no trial key gets no extra routes or tools. */
export function configuredTrial() {
  const key = process.env.SHRAPNEL_TRIAL_KEY?.trim();
  return key && key.length >= 32 ? [shrapnelTrial({ endpoint, key })] : [];
}
