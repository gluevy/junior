import * as z from "zod";

export const modelSubscriptionProviderSchema = z.enum([
  "anthropic",
  "openai-codex",
]);

export type ModelSubscriptionProvider = z.infer<
  typeof modelSubscriptionProviderSchema
>;

export const modelSubscriptionModelOptionSchema = z
  .object({
    id: z.string(),
    name: z.string(),
  })
  .strict();

/** One provider of the viewer's own personal subscriptions. */
export const modelSubscriptionProviderStatusSchema = z
  .object({
    provider: modelSubscriptionProviderSchema,
    displayName: z.string(),
    connected: z.boolean(),
    expiresAt: z.number().optional(),
    expired: z.boolean().optional(),
    accountId: z.string().optional(),
    models: z.array(modelSubscriptionModelOptionSchema),
  })
  .strict();

/** What the workspace allows for personal model subscriptions. */
export const modelSubscriptionPolicySchema = z
  .object({
    allowPersonalSubscriptions: z.boolean(),
    fallbackToGateway: z.boolean(),
  })
  .strict();

/** The viewer's own model subscriptions under the workspace policy. */
export const modelSubscriptionsResponseSchema = z
  .object({
    defaultModelId: z.string(),
    activeModelOverride: z.string().nullable(),
    policy: modelSubscriptionPolicySchema,
    providers: z.array(modelSubscriptionProviderStatusSchema),
  })
  .strict();

/** The workspace policy as admins see it. */
export const modelSubscriptionPolicyResponseSchema = z
  .object({
    allowPersonalSubscriptions: z.boolean(),
    fallbackToGateway: z.boolean(),
    defaultModelId: z.string(),
    /** Providers with a legacy deployment-wide credential to remove. */
    legacySharedProviders: z.array(modelSubscriptionProviderSchema),
  })
  .strict();

export const modelSubscriptionProviderParamsSchema = z
  .object({
    provider: modelSubscriptionProviderSchema,
  })
  .strict();

export const startModelSubscriptionAuthResponseSchema = z.discriminatedUnion(
  "flow",
  [
    z
      .object({
        flow: z.literal("copy_code"),
        provider: z.literal("anthropic"),
        sessionId: z.string(),
        authorizationUrl: z.string().url(),
      })
      .strict(),
    z
      .object({
        flow: z.literal("device_code"),
        provider: z.literal("openai-codex"),
        sessionId: z.string(),
        verificationUri: z.string().url(),
        userCode: z.string(),
        intervalSeconds: z.number(),
      })
      .strict(),
  ],
);

export const completeAnthropicSubscriptionBodySchema = z
  .object({
    sessionId: z.string().min(1),
    code: z.string().min(1),
  })
  .strict();

export const pollOpenAICodexSubscriptionBodySchema = z
  .object({
    sessionId: z.string().min(1),
  })
  .strict();

export const pollOpenAICodexSubscriptionResponseSchema = z
  .object({
    status: z.enum(["pending", "connected"]),
  })
  .strict();

export const disconnectModelSubscriptionResponseSchema = z
  .object({
    disconnected: z.literal(true),
  })
  .strict();

export const updateActiveModelBodySchema = z
  .object({
    modelId: z.string().min(1).nullable(),
  })
  .strict();

export type ModelSubscriptionPolicy = z.infer<
  typeof modelSubscriptionPolicySchema
>;
export type ModelSubscriptionPolicyResponse = z.infer<
  typeof modelSubscriptionPolicyResponseSchema
>;
export type ModelSubscriptionProviderStatus = z.infer<
  typeof modelSubscriptionProviderStatusSchema
>;
export type ModelSubscriptionsResponse = z.infer<
  typeof modelSubscriptionsResponseSchema
>;
export type StartModelSubscriptionAuthResponse = z.infer<
  typeof startModelSubscriptionAuthResponseSchema
>;
