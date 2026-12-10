// The sign-in group: dashboard Google sign-in, and the domains that may use
// Junior.
import * as z from "zod";
import type { Env } from "@/config/fields";

/** Dashboard Google sign-in, and the domains that may use Junior. */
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
    /** Dashboard session secret, as given. */
    secret: z.string().optional(),
    /**
     * `JUNIOR_DASHBOARD_TRUSTED_ORIGINS` as set. Sign-in parses it when the
     * dashboard does not set `trustedOrigins`.
     */
    trustedOrigins: z.string().optional(),
  })
  .prefault({});

/** Read the sign-in group from env. */
export function readSignInEnv(env: Env) {
  // Fail on the removed name. Ignoring it would leave the domain list empty,
  // which lets every Slack workspace member in.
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
    // Deliberately untrimmed, and an empty BETTER_AUTH_SECRET does not fall
    // back to JUNIOR_SECRET. Changing either would change the signing key
    // for existing sessions.
    secret: env["BETTER_AUTH_SECRET"] ?? env["JUNIOR_SECRET"],
    trustedOrigins: env["JUNIOR_DASHBOARD_TRUSTED_ORIGINS"],
  };
}
