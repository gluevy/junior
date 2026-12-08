// The AI Gateway group: the API key that model calls send when Vercel OIDC is
// unavailable.
import * as z from "zod";
import type { Env } from "@/config/fields";

/** The env var of the AI Gateway API key. */
export const AI_GATEWAY_API_KEY_ENV = "AI_GATEWAY_API_KEY";
export const JUNIOR_ANTHROPIC_OAUTH_TOKEN_ENV = "JUNIOR_ANTHROPIC_OAUTH_TOKEN";
export const JUNIOR_OPENAI_CODEX_OAUTH_TOKEN_ENV =
  "JUNIOR_OPENAI_CODEX_OAUTH_TOKEN";
export const JUNIOR_MODEL_AUTH_FILE_ENV = "JUNIOR_MODEL_AUTH_FILE";

/** AI Gateway and direct OAuth subscription model settings. */
export const aiGatewaySchema = z
  .strictObject({
    /** API key for local, CI, and non-Vercel hosts. Vercel OIDC wins. */
    apiKey: z.string().optional(),
    /** Optional direct Anthropic OAuth access token override. */
    anthropicOAuthToken: z.string().optional(),
    /** Optional direct OpenAI Codex OAuth access token override. */
    openaiCodexOAuthToken: z.string().optional(),
    /** Optional local CLI model auth credential file path override. */
    modelAuthFile: z.string().optional(),
  })
  .prefault({});

/** Read the AI Gateway group from env. */
export function readAiGatewayEnv(env: Env) {
  return {
    apiKey: env[AI_GATEWAY_API_KEY_ENV]?.trim() || undefined,
    anthropicOAuthToken:
      env[JUNIOR_ANTHROPIC_OAUTH_TOKEN_ENV]?.trim() || undefined,
    openaiCodexOAuthToken:
      env[JUNIOR_OPENAI_CODEX_OAUTH_TOKEN_ENV]?.trim() || undefined,
    modelAuthFile: env[JUNIOR_MODEL_AUTH_FILE_ENV]?.trim() || undefined,
  };
}
