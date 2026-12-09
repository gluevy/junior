/**
 * The browser callbacks of the Toolbox: the GitHub App setup and the Remote
 * MCP OAuth sign-in. A provider sends the Admin's browser here, so each one
 * answers with a redirect or an HTML page, which an operation cannot express. They run as dashboard-authenticated host routes:
 * a signed-out Admin signs in and comes back to the same callback.
 */
import type { User } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { escapeHtml } from "@/api/html";
import type { AppContext } from "@/app/context-types";
import { logInfo, logWarn } from "@/chat/logging";
import { dashboardPagePath, type AuthenticatedRoute } from "@/dashboard-routes";
import { htmlCallbackResponse } from "@/handlers/oauth-html";
import {
  completeGitHubAppInstallation,
  completeGitHubAppManifest,
  TOOLBOX_GITHUB_INSTALL_CALLBACK_PATH,
  TOOLBOX_GITHUB_MANIFEST_CALLBACK_PATH,
} from "@/toolbox/github-manifest";
import {
  completeToolboxMcpOAuth,
  SENTRY_MCP_PRESET_KEY,
  TOOLBOX_MCP_OAUTH_CALLBACK_PATH,
} from "@/toolbox/mcp-oauth";
import { ToolboxSetupError } from "@/toolbox/store";

export {
  TOOLBOX_GITHUB_INSTALL_CALLBACK_PATH,
  TOOLBOX_GITHUB_MANIFEST_CALLBACK_PATH,
  TOOLBOX_MCP_OAUTH_CALLBACK_PATH,
};

type ToolboxApp = Pick<AppContext, "catalog" | "config" | "state" | "toolbox">;

const manifestCallbackSchema = z.object({
  code: z.string().trim().min(1).max(256),
  state: z.string().trim().min(1).max(256),
});

const installCallbackSchema = z.object({
  installation_id: z
    .string()
    .trim()
    .regex(/^[1-9]\d{0,19}$/),
  // GitHub passes on the `state` of a Toolbox-started install.
  state: z.string().trim().min(1).max(256).optional(),
});

interface CallbackPage {
  botName: string;
  /** The dashboard's Admin page, where Toolbox setup lives. */
  adminPath: string;
}

function page(
  { botName, adminPath }: CallbackPage,
  title: string,
  message: string,
  status = 400,
) {
  return htmlCallbackResponse(escapeHtml(title), escapeHtml(message), status, {
    botName,
    // oxlint-disable-next-line junior/no-hand-built-prompt-tags -- HTML page markup, not a prompt tag.
    footerMessage: `<a href="${escapeHtml(adminPath)}">Return to Admin</a> and start again.`,
  });
}

function redirect(location: string): Response {
  return new Response(null, {
    status: 302,
    headers: { "Cache-Control": "no-store", Location: location },
  });
}

function query(request: Request): Record<string, string> {
  return Object.fromEntries(new URL(request.url).searchParams);
}

type FailureEvent =
  | "dashboard.toolbox.github_app_creation.failed"
  | "dashboard.toolbox.github_app_installation.failed"
  | "dashboard.toolbox.mcp_oauth.failed";

/** Run one callback step for an Admin, and show a setup error as a page. */
async function adminCallback(
  target: CallbackPage,
  user: User,
  failure: { title: string; event: FailureEvent },
  run: () => Promise<Response>,
): Promise<Response> {
  if (user.isAdmin !== true) {
    return page(target, failure.title, "Only admins can do this.", 403);
  }
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof ToolboxSetupError)) throw error;
    logWarn(failure.event, { "exception.message": error.message });
    return page(target, failure.title, error.message);
  }
}

/**
 * Create the Admin-only browser callbacks of the Toolbox. `basePath` is
 * the dashboard's, so setup returns to the section of its Admin page that
 * started it.
 */
export function createToolboxCallbackRoutes(
  app: ToolboxApp,
  options: { basePath?: string | undefined } = {},
): AuthenticatedRoute[] {
  const target: CallbackPage = {
    botName: app.config.bot.name,
    adminPath: dashboardPagePath(options.basePath, "admin"),
  };
  const manifestFailure = {
    title: "GitHub App setup failed",
    event: "dashboard.toolbox.github_app_creation.failed",
  } as const;
  const installFailure = {
    title: "GitHub App installation failed",
    event: "dashboard.toolbox.github_app_installation.failed",
  } as const;
  const mcpOAuthFailure = {
    title: "Remote MCP sign-in failed",
    event: "dashboard.toolbox.mcp_oauth.failed",
  } as const;
  return [
    {
      method: "GET",
      path: TOOLBOX_GITHUB_MANIFEST_CALLBACK_PATH,
      handler: (request, user) =>
        adminCallback(target, user, manifestFailure, async () => {
          const input = manifestCallbackSchema.safeParse(query(request));
          if (!input.success) {
            throw new ToolboxSetupError(
              "GitHub did not return a setup code. Start again from Admin.",
            );
          }
          const result = await completeGitHubAppManifest(app, {
            ...input.data,
            viewerEmail: user.email,
          });
          logInfo("dashboard.toolbox.github_app_created", {
            "app.toolbox.github_app_slug": result.appSlug,
          });
          // Go straight on to installing the new App, with a fresh state.
          return redirect(result.installUrl);
        }),
    },
    {
      method: "GET",
      path: TOOLBOX_GITHUB_INSTALL_CALLBACK_PATH,
      handler: (request, user) =>
        adminCallback(target, user, installFailure, async () => {
          const input = installCallbackSchema.safeParse(query(request));
          if (!input.success) {
            throw new ToolboxSetupError(
              "GitHub did not return an installation id. Install the App again from Admin.",
            );
          }
          const result = await completeGitHubAppInstallation(app, {
            installationId: input.data.installation_id,
            state: input.data.state,
            viewerEmail: user.email,
          });
          logInfo("dashboard.toolbox.github_app_installed", {
            "app.toolbox.github_account": result.accountLogin ?? "",
          });
          return redirect(`${target.adminPath}?github=connected#github`);
        }),
    },
    {
      method: "GET",
      path: TOOLBOX_MCP_OAUTH_CALLBACK_PATH,
      handler: (request, user) =>
        adminCallback(target, user, mcpOAuthFailure, async () => {
          const result = await completeToolboxMcpOAuth(app, {
            callback: new URL(request.url).searchParams,
            viewerEmail: user.email,
          });
          logInfo("dashboard.toolbox.mcp_oauth_connected", {
            "app.toolbox.mcp_connection_id": result.connectionId,
          });
          // Sentry's hosted server is set up in the Sentry section.
          const section =
            result.presetKey === SENTRY_MCP_PRESET_KEY
              ? "sentry"
              : "remote-mcp";
          return redirect(
            `${target.adminPath}?mcp=connected&id=${encodeURIComponent(result.connectionId)}#${section}`,
          );
        }),
    },
  ];
}
