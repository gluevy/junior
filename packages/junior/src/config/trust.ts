// The trust group: who Junior accepts as the person they say they are.
// `chat/identities/trust` makes the decision with it.
import * as z from "zod";
import { parseEnvList } from "@/config/env-list";

/** The `createApp` settings that decide who is trusted. */
export const trustSchema = z
  .strictObject({
    /**
     * `createApp({ adminEmails })`. Unset falls back to `JUNIOR_ADMIN_EMAILS`.
     */
    adminEmails: z.array(z.string()).optional(),
    /**
     * `createApp({ slack: { allowedBotUserIds } })`: trusted without a
     * profile email.
     */
    allowedBotUserIds: z.array(z.string()).default([]),
    /**
     * `createApp({ allowedDomains })`. Unset falls back to
     * `JUNIOR_ALLOWED_DOMAINS`.
     */
    allowedDomains: z.array(z.string()).optional(),
  })
  .prefault({});

function normalizeList(values: readonly string[]): string[] {
  return [
    ...new Set(
      values.map((value) => value.trim().toLowerCase()).filter(Boolean),
    ),
  ];
}

/**
 * Resolve allowed domains and bootstrap admin emails from `createApp` options
 * or env. An empty allowed-domain list allows every domain.
 */
export function deriveTrust(
  trust: z.output<typeof trustSchema>,
  allowedDomainsEnv: string | undefined,
  allowedDomainsEnvName: string = "JUNIOR_ALLOWED_DOMAINS",
  adminEmailsEnv?: string,
) {
  return {
    adminEmails: normalizeList(
      trust.adminEmails ??
        parseEnvList("JUNIOR_ADMIN_EMAILS", adminEmailsEnv) ??
        [],
    ),
    allowedBotUserIds: trust.allowedBotUserIds,
    allowedDomains: normalizeList(
      trust.allowedDomains ??
        parseEnvList(allowedDomainsEnvName, allowedDomainsEnv) ??
        [],
    ),
  };
}
