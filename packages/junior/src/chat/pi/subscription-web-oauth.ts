/**
 * Web OAuth flows for direct pi-ai subscriptions (Claude & ChatGPT). Each
 * pending session belongs to the User who started it, and only that User
 * can finish it. The credential is saved for that User only.
 */
import { createHash, randomBytes } from "node:crypto";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import {
  createEncryptedState,
  readEncryptedState,
} from "@/chat/encryption/state";
import {
  saveSubscriptionCredential,
  subscriptionOAuthCredentialSchema,
  type SubscriptionOAuthCredential,
} from "@/chat/pi/subscription-auth";

type WebAuthApp = Pick<AppContext, "config" | "state">;

const SESSION_KEY_PREFIX = "junior:model-auth-session";
const SESSION_TTL_MS = 15 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 30_000;

// Anthropic Claude Pro/Max public OAuth client.
const ANTHROPIC_CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
const ANTHROPIC_AUTHORIZE_URL = "https://claude.ai/oauth/authorize";
const ANTHROPIC_TOKEN_URL = "https://platform.claude.com/v1/oauth/token";
const ANTHROPIC_COPY_CODE_REDIRECT_URI =
  "https://platform.claude.com/oauth/code/callback";
const ANTHROPIC_SCOPES =
  "org:create_api_key user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload";

// OpenAI Codex (ChatGPT Plus/Pro) public OAuth client.
const OPENAI_CODEX_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const OPENAI_AUTH_BASE_URL = "https://auth.openai.com";
const OPENAI_TOKEN_URL = `${OPENAI_AUTH_BASE_URL}/oauth/token`;
const OPENAI_DEVICE_USER_CODE_URL = `${OPENAI_AUTH_BASE_URL}/api/accounts/deviceauth/usercode`;
const OPENAI_DEVICE_TOKEN_URL = `${OPENAI_AUTH_BASE_URL}/api/accounts/deviceauth/token`;
const OPENAI_DEVICE_VERIFICATION_URI = `${OPENAI_AUTH_BASE_URL}/codex/device`;
const OPENAI_DEVICE_REDIRECT_URI = `${OPENAI_AUTH_BASE_URL}/deviceauth/callback`;
const OPENAI_JWT_CLAIM_PATH = "https://api.openai.com/auth";

const webAuthScopeSchema = z
  .enum(["personal", "workspace"])
  .default("personal");
/** Whether a web OAuth sign-in stores a personal or workspace credential. */
export type WebAuthScope = z.infer<typeof webAuthScopeSchema>;

const anthropicSessionSchema = z.object({
  provider: z.literal("anthropic"),
  userId: z.string().min(1),
  scope: webAuthScopeSchema,
  verifier: z.string().min(1),
});

const openAICodexSessionSchema = z.object({
  provider: z.literal("openai-codex"),
  userId: z.string().min(1),
  scope: webAuthScopeSchema,
  deviceAuthId: z.string().min(1),
  userCode: z.string().min(1),
  intervalSeconds: z.number().nonnegative(),
});

const anthropicTokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().positive(),
});

const openAIDeviceUserCodeResponseSchema = z.object({
  device_auth_id: z.string().min(1),
  user_code: z.string().min(1),
  interval: z.union([z.number(), z.string()]),
});

const openAIDevicePollCompleteSchema = z.object({
  authorization_code: z.string().min(1),
  code_verifier: z.string().min(1),
});

const openAITokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().positive(),
});

function sessionKey(sessionId: string): string {
  return `${SESSION_KEY_PREFIX}:${sessionId}`;
}

/** Why a web sign-in session cannot be finished by this User. */
export class ModelSubscriptionSessionError extends Error {
  readonly status: 403 | 404;

  constructor(status: 403 | 404, message: string) {
    super(message);
    this.name = "ModelSubscriptionSessionError";
    this.status = status;
  }
}

// Read a pending session for its owner and scope. A session of another User
// or scope is refused without change, so its owner can still finish it.
async function readOwnedSession<
  T extends { userId: string; scope: WebAuthScope },
>(
  app: WebAuthApp,
  schema: z.ZodType<T>,
  userId: string,
  sessionId: string,
  expectedScope: WebAuthScope,
  expiredMessage: string,
): Promise<T> {
  const stored = await readEncryptedState(
    app,
    app.state,
    sessionKey(sessionId),
  );
  const parsed = stored ? schema.safeParse(stored.value) : undefined;
  if (!parsed?.success) {
    throw new ModelSubscriptionSessionError(404, expiredMessage);
  }
  if (parsed.data.userId !== userId) {
    throw new ModelSubscriptionSessionError(
      403,
      "This sign-in was started by another user.",
    );
  }
  if (parsed.data.scope !== expectedScope) {
    throw new ModelSubscriptionSessionError(
      403,
      "This sign-in session belongs to a different subscription scope.",
    );
  }
  return parsed.data;
}

function generatePkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

function parseAuthorizationInput(input: string): {
  code?: string;
  state?: string;
} {
  const value = input.trim();
  if (!value) {
    return {};
  }
  try {
    const url = new URL(value);
    const code = url.searchParams.get("code") ?? undefined;
    const state = url.searchParams.get("state") ?? undefined;
    return { code, state };
  } catch {
    // Not a full URL; fall through to code#state or raw code parsing.
  }
  if (value.includes("#")) {
    const [code, state] = value.split("#", 2);
    return {
      code: code?.trim() || undefined,
      state: state?.trim() || undefined,
    };
  }
  if (value.includes("code=")) {
    const params = new URLSearchParams(value);
    return {
      code: params.get("code") ?? undefined,
      state: params.get("state") ?? undefined,
    };
  }
  return { code: value };
}

const openAIJwtPayloadSchema = z.looseObject({
  [OPENAI_JWT_CLAIM_PATH]: z
    .looseObject({
      chatgpt_account_id: z.string().min(1).optional(),
    })
    .optional(),
});

const openAIDeviceErrorSchema = z.looseObject({
  error: z
    .union([z.string(), z.looseObject({ code: z.string().optional() })])
    .optional(),
});

const SAFE_OAUTH_ERROR_CODE_RE = /^[a-z0-9._-]{1,64}$/i;

function extractSafeOAuthErrorCode(bodyText: string): string | undefined {
  try {
    const parsed = openAIDeviceErrorSchema.safeParse(JSON.parse(bodyText));
    if (!parsed.success) return undefined;
    const raw =
      typeof parsed.data.error === "object"
        ? parsed.data.error.code
        : parsed.data.error;
    const trimmed = raw?.trim();
    return trimmed && SAFE_OAUTH_ERROR_CODE_RE.test(trimmed)
      ? trimmed
      : undefined;
  } catch {
    return undefined;
  }
}

function formatOAuthHttpError(
  label: string,
  status: number,
  bodyText: string,
): string {
  const code = extractSafeOAuthErrorCode(bodyText);
  return code ? `${label} (${status}: ${code}).` : `${label} (${status}).`;
}
function extractOpenAIAccountId(accessToken: string): string | undefined {
  const parts = accessToken.split(".");
  if (parts.length !== 3 || !parts[1]) {
    return undefined;
  }
  try {
    const parsed = openAIJwtPayloadSchema.safeParse(
      JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")),
    );
    return parsed.success
      ? parsed.data[OPENAI_JWT_CLAIM_PATH]?.chatgpt_account_id
      : undefined;
  } catch {
    return undefined;
  }
}

export interface StartedAnthropicWebAuth {
  flow: "copy_code";
  provider: "anthropic";
  sessionId: string;
  authorizationUrl: string;
}

export interface StartedOpenAICodexWebAuth {
  flow: "device_code";
  provider: "openai-codex";
  sessionId: string;
  verificationUri: string;
  userCode: string;
  intervalSeconds: number;
}

export type StartedModelSubscriptionAuth =
  | StartedAnthropicWebAuth
  | StartedOpenAICodexWebAuth;

/** Start a copy-code PKCE OAuth session for Claude Pro/Max. */
export async function startAnthropicWebAuth(
  app: WebAuthApp,
  userId: string,
  scope: WebAuthScope = "personal",
): Promise<StartedAnthropicWebAuth> {
  const { verifier, challenge } = generatePkce();
  const sessionId = randomBytes(16).toString("base64url");
  const secrets = createEncryptedState(app, app.state);
  await secrets.set(
    sessionKey(sessionId),
    { provider: "anthropic", userId, scope, verifier },
    SESSION_TTL_MS,
  );

  const authParams = new URLSearchParams({
    code: "true",
    client_id: ANTHROPIC_CLIENT_ID,
    response_type: "code",
    redirect_uri: ANTHROPIC_COPY_CODE_REDIRECT_URI,
    scope: ANTHROPIC_SCOPES,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: verifier,
  });
  return {
    flow: "copy_code",
    provider: "anthropic",
    sessionId,
    authorizationUrl: `${ANTHROPIC_AUTHORIZE_URL}?${authParams.toString()}`,
  };
}

/** Complete the Claude Pro/Max sign-in that `userId` started. */
export async function completeAnthropicWebAuth(
  app: WebAuthApp,
  userId: string,
  sessionId: string,
  codeInput: string,
  scope: WebAuthScope = "personal",
): Promise<SubscriptionOAuthCredential> {
  const session = await readOwnedSession(
    app,
    anthropicSessionSchema,
    userId,
    sessionId,
    scope,
    "Sign-in session expired. Start connecting Claude again.",
  );
  const parsed = parseAuthorizationInput(codeInput);
  if (parsed.state && parsed.state !== session.verifier) {
    throw new Error(
      "OAuth state mismatch. Copy the full code shown by Claude.",
    );
  }
  if (!parsed.code) {
    throw new Error("Paste the authorization code shown by Claude.");
  }

  const response = await fetch(ANTHROPIC_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      grant_type: "authorization_code",
      client_id: ANTHROPIC_CLIENT_ID,
      code: parsed.code,
      state: parsed.state ?? session.verifier,
      redirect_uri: ANTHROPIC_COPY_CODE_REDIRECT_URI,
      code_verifier: session.verifier,
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const bodyText = await response.text();
  if (!response.ok) {
    throw new Error(
      formatOAuthHttpError(
        "Claude token exchange failed",
        response.status,
        bodyText,
      ),
    );
  }
  const tokenData = anthropicTokenResponseSchema.parse(JSON.parse(bodyText));
  const credential = subscriptionOAuthCredentialSchema.parse({
    type: "oauth",
    access: tokenData.access_token,
    refresh: tokenData.refresh_token,
    expires: Date.now() + tokenData.expires_in * 1000 - 5 * 60 * 1000,
  });

  await saveSubscriptionCredential(
    app,
    "anthropic",
    credential,
    session.scope === "workspace"
      ? { workspace: true }
      : { userId: session.userId },
  );
  await app.state.delete(sessionKey(sessionId));
  return credential;
}

/** Start a device-code OAuth session for ChatGPT Plus/Pro (OpenAI Codex). */
export async function startOpenAICodexWebAuth(
  app: WebAuthApp,
  userId: string,
  scope: WebAuthScope = "personal",
): Promise<StartedOpenAICodexWebAuth> {
  const response = await fetch(OPENAI_DEVICE_USER_CODE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: OPENAI_CODEX_CLIENT_ID }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    const bodyText = await response.text().catch(() => "");
    throw new Error(
      formatOAuthHttpError(
        "OpenAI device code request failed",
        response.status,
        bodyText,
      ),
    );
  }
  const parsed = openAIDeviceUserCodeResponseSchema.parse(
    await response.json(),
  );
  const rawInterval =
    typeof parsed.interval === "string"
      ? Number(parsed.interval.trim())
      : parsed.interval;
  const intervalSeconds =
    Number.isFinite(rawInterval) && rawInterval > 0 ? rawInterval : 5;

  const sessionId = randomBytes(16).toString("base64url");
  const secrets = createEncryptedState(app, app.state);
  await secrets.set(
    sessionKey(sessionId),
    {
      provider: "openai-codex",
      userId,
      scope,
      deviceAuthId: parsed.device_auth_id,
      userCode: parsed.user_code,
      intervalSeconds,
    },
    SESSION_TTL_MS,
  );

  return {
    flow: "device_code",
    provider: "openai-codex",
    sessionId,
    verificationUri: OPENAI_DEVICE_VERIFICATION_URI,
    userCode: parsed.user_code,
    intervalSeconds,
  };
}

/** Poll once for the ChatGPT sign-in that `userId` started; save on done. */
export async function pollOpenAICodexWebAuth(
  app: WebAuthApp,
  userId: string,
  sessionId: string,
  scope: WebAuthScope = "personal",
): Promise<
  | { status: "pending" }
  | { status: "connected"; credential: SubscriptionOAuthCredential }
> {
  const session = await readOwnedSession(
    app,
    openAICodexSessionSchema,
    userId,
    sessionId,
    scope,
    "Sign-in session expired. Start connecting ChatGPT again.",
  );

  const pollResponse = await fetch(OPENAI_DEVICE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      device_auth_id: session.deviceAuthId,
      user_code: session.userCode,
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (pollResponse.status === 403 || pollResponse.status === 404) {
    return { status: "pending" };
  }
  if (!pollResponse.ok) {
    const bodyText = await pollResponse.text().catch(() => "");
    const errorCode = extractSafeOAuthErrorCode(bodyText);
    if (
      errorCode === "deviceauth_authorization_pending" ||
      errorCode === "slow_down"
    ) {
      return { status: "pending" };
    }
    throw new Error(
      formatOAuthHttpError(
        "OpenAI device authorization failed",
        pollResponse.status,
        bodyText,
      ),
    );
  }

  const deviceResult = openAIDevicePollCompleteSchema.parse(
    await pollResponse.json(),
  );
  const tokenResponse = await fetch(OPENAI_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: OPENAI_CODEX_CLIENT_ID,
      code: deviceResult.authorization_code,
      code_verifier: deviceResult.code_verifier,
      redirect_uri: OPENAI_DEVICE_REDIRECT_URI,
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!tokenResponse.ok) {
    const bodyText = await tokenResponse.text().catch(() => "");
    throw new Error(
      formatOAuthHttpError(
        "OpenAI token exchange failed",
        tokenResponse.status,
        bodyText,
      ),
    );
  }
  const tokenData = openAITokenResponseSchema.parse(await tokenResponse.json());
  const accountId = extractOpenAIAccountId(tokenData.access_token);
  const rawCredential: Record<string, unknown> = {
    type: "oauth",
    access: tokenData.access_token,
    refresh: tokenData.refresh_token,
    expires: Date.now() + tokenData.expires_in * 1000,
  };
  if (accountId) {
    rawCredential["accountId"] = accountId;
  }
  const credential = subscriptionOAuthCredentialSchema.parse(rawCredential);

  await saveSubscriptionCredential(
    app,
    "openai-codex",
    credential,
    session.scope === "workspace"
      ? { workspace: true }
      : { userId: session.userId },
  );
  await app.state.delete(sessionKey(sessionId));
  return { status: "connected", credential };
}
