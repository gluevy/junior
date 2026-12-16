import { getVercelOidcToken } from "@vercel/oidc";
import type { AppContext } from "@/app/context-types";
import { toOptionalTrimmed } from "@/chat/optional-string";
import { isSubscriptionProvider } from "@/chat/pi/gateway-models";
import { resolveSubscriptionApiKey } from "@/chat/pi/subscription-auth";

export type GatewayCredential = {
  mode: "oidc" | "api_key" | "oauth" | "none";
  token: string;
};

const UNAUTHENTICATED_GATEWAY_TOKEN = "unauthenticated";

export async function resolveGatewayCredential(
  apiKey: string | undefined,
): Promise<GatewayCredential> {
  try {
    const oidcToken = toOptionalTrimmed(await getVercelOidcToken());
    if (oidcToken) {
      return { mode: "oidc", token: oidcToken };
    }
  } catch {}

  const key = toOptionalTrimmed(apiKey);
  if (key) {
    return { mode: "api_key", token: key };
  }

  return { mode: "none", token: UNAUTHENTICATED_GATEWAY_TOKEN };
}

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
