import * as z from "zod";
import type { Env } from "@/config/fields";

export const signInSchema = z
  .strictObject({
    /** `JUNIOR_ADMIN_EMAILS` as set. The trust group parses it. */
    adminEmails: z.string().optional(),
    /**
     * `JUNIOR_ALLOWED_GOOGLE_WORKSPACE_DOMAINS` or `JUNIOR_ALLOWED_DOMAINS` as
     * set. The trust group parses it when the `createApp` option is unset.
     */
    allowedDomains: z.string().optional(),
    /** Env var name that supplied `allowedDomains`, for error messages. */
    allowedDomainsEnvName: z
      .enum([
        "JUNIOR_ALLOWED_DOMAINS",
        "JUNIOR_ALLOWED_GOOGLE_WORKSPACE_DOMAINS",
      ])
      .default("JUNIOR_ALLOWED_DOMAINS"),
    /** Whether the dashboard requires sign-in when `dashboard.authRequired` is unset. */
    dashboardAuthRequired: z.boolean().default(true),
    googleClientId: z.string().optional(),
    googleClientSecret: z.string().optional(),
    secret: z.string().optional(),
    trustedOrigins: z.string().optional(),
  })
  .prefault({});

export function readSignInEnv(env: Env) {
  if (env["JUNIOR_DASHBOARD_GOOGLE_DOMAINS"]?.trim()) {
    throw new Error(
      "JUNIOR_DASHBOARD_GOOGLE_DOMAINS was removed; set JUNIOR_ALLOWED_DOMAINS instead",
    );
  }
  const hasWorkspaceDomains = Boolean(
    env["JUNIOR_ALLOWED_GOOGLE_WORKSPACE_DOMAINS"]?.trim(),
  );
  const allowedDomainsEnvName:
    | "JUNIOR_ALLOWED_DOMAINS"
    | "JUNIOR_ALLOWED_GOOGLE_WORKSPACE_DOMAINS" = hasWorkspaceDomains
    ? "JUNIOR_ALLOWED_GOOGLE_WORKSPACE_DOMAINS"
    : "JUNIOR_ALLOWED_DOMAINS";
  return {
    adminEmails: env["JUNIOR_ADMIN_EMAILS"],
    allowedDomains: hasWorkspaceDomains
      ? env["JUNIOR_ALLOWED_GOOGLE_WORKSPACE_DOMAINS"]
      : env["JUNIOR_ALLOWED_DOMAINS"],
    allowedDomainsEnvName,
    dashboardAuthRequired:
      env["JUNIOR_DASHBOARD_AUTH_REQUIRED"]?.trim() !== "false",
    googleClientId: env["GOOGLE_CLIENT_ID"],
    googleClientSecret: env["GOOGLE_CLIENT_SECRET"],
    secret: env["BETTER_AUTH_SECRET"] ?? env["JUNIOR_SECRET"],
    trustedOrigins: env["JUNIOR_DASHBOARD_TRUSTED_ORIGINS"],
  };
}
