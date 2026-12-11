/**
 * AI Gateway credential resolution for every Junior model path.
 *
 * Prefer Vercel project OIDC so gateway usage attributes to the deploying
 * project. Fall back to the configured API key (`config.aiGateway.apiKey`, from
 * `AI_GATEWAY_API_KEY`) for local/CI and non-Vercel hosts.
 * Never cache resolved tokens: runtime OIDC rotates on each invocation.
 */
import { getVercelOidcToken } from "@vercel/oidc";
import type { AppContext } from "@/app/context-types";
import { toOptionalTrimmed } from "@/chat/optional-string";
import { isSubscriptionProvider } from "@/chat/pi/gateway-models";
import { resolveSubscriptionApiKey } from "@/chat/pi/subscription-auth";

export type GatewayCredential = {
  mode: "oidc" | "api_key" | "oauth" | "none";
  token: string;
};

// Sent when no credential resolves. Model clients refuse to send a request
// without a key, so this lets the request reach the gateway. The gateway, or
// an egress proxy that injects real credentials, then decides on auth.
const UNAUTHENTICATED_GATEWAY_TOKEN = "unauthenticated";

/**
 * Resolve the AI Gateway bearer credential.
 *
 * Order:
 * 1. Vercel OIDC via `@vercel/oidc` (request header `x-vercel-oidc-token`,
 *    then `VERCEL_OIDC_TOKEN`, with local refresh when needed)
 * 2. `apiKey`, the configured AI Gateway API key
 * 3. A placeholder token (`mode: "none"`), so auth fails on the server side
 */
export async function resolveGatewayCredential(
  apiKey: string | undefined,
): Promise<GatewayCredential> {
  try {
    const oidcToken = toOptionalTrimmed(await getVercelOidcToken());
    if (oidcToken) {
      return { mode: "oidc", token: oidcToken };
    }
  } catch {
    // OIDC is optional outside Vercel runtime/build contexts. Missing header,
    // missing env, or local refresh failure should fall through to API key.
  }

  const key = toOptionalTrimmed(apiKey);
  if (key) {
    return { mode: "api_key", token: key };
  }

  return { mode: "none", token: UNAUTHENTICATED_GATEWAY_TOKEN };
}

/** Resolve the bearer token string for Authorization headers and Pi getApiKey. */
export async function getGatewayApiKey(
  apiKey: string | undefined,
): Promise<string> {
  return (await resolveGatewayCredential(apiKey)).token;
}

/** Whose credentials one model request uses. */
export interface ProviderCredentialScope {
  /**
   * The Junior User whose personal subscription a subscription provider
   * uses. Each turn passes its own, so turns never share a token. Without
   * it or `workspace`, only the operator's env token or CLI file applies.
   */
  userId?: string | undefined;
  /** True when the request uses the Admin-connected workspace subscription. */
  workspace?: boolean | undefined;
}

/**
 * Resolve a credential for any pi-ai model provider: direct OAuth subscription
 * providers use the scope's OAuth tokens, while AI Gateway uses Vercel OIDC /
 * key.
 */
export async function resolveProviderCredential(
  app: Pick<AppContext, "config" | "state">,
  provider: string,
  scope: ProviderCredentialScope = {},
): Promise<GatewayCredential> {
  if (isSubscriptionProvider(provider)) {
    const token = await resolveSubscriptionApiKey(app, provider, {
      userId: scope.userId,
      workspace: scope.workspace,
    });
    return { mode: "oauth", token };
  }
  return await resolveGatewayCredential(app.config.aiGateway.apiKey);
}

/** Resolve the bearer token string for any pi-ai provider (`getApiKey`). */
export async function getProviderApiKey(
  app: Pick<AppContext, "config" | "state">,
  provider: string,
  scope: ProviderCredentialScope = {},
): Promise<string> {
  return (await resolveProviderCredential(app, provider, scope)).token;
}
