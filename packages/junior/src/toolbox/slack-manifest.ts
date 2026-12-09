/**
 * The Slack app manifest of this deployment, built from the canonical
 * `slack-manifest.yml` with this deployment's URLs and bot name, and the
 * Slack link that creates an app from it.
 */
import { isIP } from "node:net";
import { stringify as stringifyYaml } from "yaml";
import { LOOPBACK_HOSTNAMES } from "@/api/public-origin";
import { isPrivateIpv4, isPrivateIpv6 } from "@/chat/tool-support/web/network";

/** The Slack path that receives events, interactivity, and slash commands. */
export const SLACK_WEBHOOK_PATH = "/api/webhooks/slack";

/** Bot scopes of the Slack app. Keep in sync with `slack-manifest.yml`. */
export const SLACK_BOT_SCOPES = [
  "assistant:write",
  "app_mentions:read",
  "canvases:read",
  "canvases:write",
  "channels:history",
  "channels:join",
  "channels:read",
  "chat:write",
  "dnd:read",
  "files:read",
  "files:write",
  "groups:history",
  "groups:read",
  "im:history",
  "im:read",
  "im:write",
  "links:read",
  "links:write",
  "lists:read",
  "lists:write",
  "mpim:history",
  "mpim:read",
  "reactions:read",
  "reactions:write",
  "search:read.files",
  "search:read.public",
  "search:read.users",
  "team:read",
  "users:read",
  "users:read.email",
] as const;

/** Bot events of the Slack app. Keep in sync with `slack-manifest.yml`. */
export const SLACK_BOT_EVENTS = [
  "app_home_opened",
  "entity_details_requested",
  "assistant_thread_started",
  "assistant_thread_context_changed",
  "agent_session_stopped",
  "app_mention",
  "channel_created",
  "link_shared",
  "message.channels",
  "message.groups",
  "message.im",
  "message.mpim",
] as const;

// Slack limits for the app name and the bot display name.
const APP_NAME_MAX = 35;
const DISPLAY_NAME_MAX = 80;
// Slack keeps these names for itself and for mentions of many people.
const RESERVED_DISPLAY_NAMES = new Set([
  "channel",
  "everyone",
  "group",
  "here",
  "slack",
  "slackbot",
]);
const FALLBACK_DISPLAY_NAME = "bot";
// One RFC 1123 label, and a top-level domain of letters or punycode.
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TOP_LEVEL_DOMAIN = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
const HOSTNAME_MAX = 253;

/** A Slack app manifest, as Slack's "create from manifest" form takes it. */
export interface SlackAppManifest {
  display_information: { name: string };
  features: {
    app_home: {
      home_tab_enabled: boolean;
      messages_tab_enabled: boolean;
      messages_tab_read_only_enabled: boolean;
    };
    bot_user: { display_name: string; always_online: boolean };
    unfurl_domains?: string[];
  };
  oauth_config: { scopes: { bot: string[] } };
  settings: {
    event_subscriptions: { request_url: string; bot_events: string[] };
    interactivity: { is_enabled: boolean; request_url: string };
    socket_mode_enabled: boolean;
  };
}

/** What an Admin uses to create this deployment's Slack app. */
export interface SlackAppSetup {
  webhookUrl: string;
  /** Slack accepts only a public HTTPS request URL. */
  baseUrlReady: boolean;
  manifestJson: string;
  manifestYaml: string;
  /** Opens Slack's new-app dialog with the manifest filled in. */
  createAppUrl?: string;
}

/** The hostname of `url`, lowercase, without brackets or a final dot. */
function hostOf(url: URL): string {
  return url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
}

/** True for RFC 5737 (IPv4) and RFC 3849 / RFC 9637 (IPv6) documentation IPs. */
function isDocumentationIp(host: string, ipType: 4 | 6): boolean {
  if (ipType === 4) {
    return (
      host.startsWith("192.0.2.") ||
      host.startsWith("198.51.100.") ||
      host.startsWith("203.0.113.") ||
      host.startsWith("192.0.0.")
    );
  }
  const lowered = host.toLowerCase().split("%")[0] ?? "";
  // IPv4-mapped (::ffff:a.b.c.d or ::ffff:xxxx:yyyy) — check embedded IPv4.
  const mappedDotted = lowered.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mappedDotted?.[1]) return isDocumentationIp(mappedDotted[1], 4);
  const mappedHex = lowered.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex?.[1] && mappedHex[2]) {
    const hi = Number.parseInt(mappedHex[1], 16);
    const lo = Number.parseInt(mappedHex[2], 16);
    const ipv4 = `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
    return isDocumentationIp(ipv4, 4);
  }
  // 2001:db8::/32 (RFC 3849) and 3fff::/20 (RFC 9637: 3fff:0000..3fff:0fff).
  if (/^2001:0*db8(?::|$)/.test(lowered)) return true;
  const rfc9637 = lowered.match(/^3fff(?::([0-9a-f]{1,4})|::|$)/);
  if (rfc9637) {
    const second = rfc9637[1] ? Number.parseInt(rfc9637[1], 16) : 0;
    if (second <= 0x0fff) return true;
  }
  return false;
}

/**
 * True for a host that Slack cannot reach from the internet: a loopback,
 * private, link-local, or reserved address, a local name, or a single label.
 */
function isPrivateHost(host: string): boolean {
  if (
    LOOPBACK_HOSTNAMES.includes(host) ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }
  const ipType = isIP(host);
  if (ipType === 4) return isPrivateIpv4(host) || isDocumentationIp(host, 4);
  if (ipType === 6) return isPrivateIpv6(host) || isDocumentationIp(host, 6);
  return !host.includes(".");
}

/** True when Slack can reach `url`: HTTPS on a public host. */
function isPublicHttps(url: URL): boolean {
  return url.protocol === "https:" && !isPrivateHost(hostOf(url));
}

/** True for a public RFC 1123 hostname with a top-level domain, not an IP. */
function isPublicHostname(host: string): boolean {
  if (host.length > HOSTNAME_MAX || isIP(host) !== 0) return false;
  if (isPrivateHost(host)) return false;
  const labels = host.split(".");
  const tld = labels.at(-1) ?? "";
  return (
    labels.length >= 2 &&
    labels.every((label) => HOST_LABEL.test(label)) &&
    TOP_LEVEL_DOMAIN.test(tld)
  );
}

/** Slack unfurls only named public domains, never an IP or a local host. */
function unfurlDomain(url: URL): string | undefined {
  const host = hostOf(url);
  return isPublicHostname(host) ? host : undefined;
}

/**
 * The bot display name that Slack accepts: lowercase letters, digits,
 * periods, hyphens, and underscores, and not a name Slack keeps.
 */
export function slackBotDisplayName(name: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, DISPLAY_NAME_MAX)
    .replace(/[._-]+$/, "");
  if (!cleaned || RESERVED_DISPLAY_NAMES.has(cleaned)) {
    return FALLBACK_DISPLAY_NAME;
  }
  return cleaned;
}

/** Build the Slack app manifest for this deployment's origin and bot. */
export function buildSlackAppManifest(input: {
  origin: string;
  botName: string;
  botDisplayName?: string;
}): SlackAppManifest {
  const origin = new URL(input.origin);
  const requestUrl = `${origin.origin}${SLACK_WEBHOOK_PATH}`;
  const domain = unfurlDomain(origin);
  const displayName = slackBotDisplayName(
    input.botDisplayName?.trim() || input.botName,
  );
  return {
    display_information: { name: input.botName.slice(0, APP_NAME_MAX) },
    features: {
      app_home: {
        home_tab_enabled: true,
        messages_tab_enabled: true,
        messages_tab_read_only_enabled: false,
      },
      bot_user: {
        display_name: displayName,
        always_online: true,
      },
      ...(domain ? { unfurl_domains: [domain] } : undefined),
    },
    oauth_config: { scopes: { bot: [...SLACK_BOT_SCOPES] } },
    settings: {
      event_subscriptions: {
        request_url: requestUrl,
        bot_events: [...SLACK_BOT_EVENTS],
      },
      interactivity: { is_enabled: true, request_url: requestUrl },
      socket_mode_enabled: false,
    },
  };
}

/** Build the Slack app setup: the manifest and the link that uses it. */
export function buildSlackAppSetup(input: {
  origin: string;
  botName: string;
  botDisplayName?: string;
}): SlackAppSetup {
  const manifest = buildSlackAppManifest(input);
  const origin = new URL(input.origin);
  const baseUrlReady = isPublicHttps(origin);
  // Compact JSON keeps the link short. Slack reads it from the query.
  const compact = encodeURIComponent(JSON.stringify(manifest));
  return {
    webhookUrl: manifest.settings.event_subscriptions.request_url,
    baseUrlReady,
    manifestJson: JSON.stringify(manifest, null, 2),
    manifestYaml: stringifyYaml(manifest),
    ...(baseUrlReady
      ? {
          createAppUrl: `https://api.slack.com/apps?new_app=1&manifest_json=${compact}`,
        }
      : undefined),
  };
}
