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

/** Where auxiliary LLM helpers (memory, guardian, titles, vision) run. */
export const auxiliaryRoutingModeSchema = z.enum(["gateway", "subscription"]);
export type AuxiliaryRoutingMode = z.infer<typeof auxiliaryRoutingModeSchema>;

/** What the workspace allows and routes for model subscriptions. */
export const modelSubscriptionPolicySchema = z
  .object({
    allowPersonalSubscriptions: z.boolean(),
    fallbackToGateway: z.boolean(),
    workspaceModelId: z.string().nullable().default(null),
    auxiliaryRouting: auxiliaryRoutingModeSchema.default("gateway"),
    workspaceAuxiliaryModelId: z.string().nullable().default(null),
    useFastMemoryModel: z.boolean().default(true),
  })
  .strict();

/** Partial update payload for PUT /api/model-subscriptions/policy. */
export const modelSubscriptionPolicyUpdateSchema = z
  .object({
    allowPersonalSubscriptions: z.boolean().optional(),
    fallbackToGateway: z.boolean().optional(),
    workspaceModelId: z.string().nullable().optional(),
    auxiliaryRouting: auxiliaryRoutingModeSchema.optional(),
    workspaceAuxiliaryModelId: z.string().nullable().optional(),
    useFastMemoryModel: z.boolean().optional(),
  })
  .strict();

/** The viewer's own model subscriptions under the workspace policy. */
export const modelSubscriptionsResponseSchema = z
  .object({
    defaultModelId: z.string(),
    /** Effective fallback model (connected workspace sub or defaultModelId). */
    workspaceFallbackModelId: z.string().optional(),
    activeModelOverride: z.string().nullable(),
    policy: modelSubscriptionPolicySchema,
    providers: z.array(modelSubscriptionProviderStatusSchema),
  })
  .strict();

/** The workspace policy and workspace subscriptions as admins see them. */
export const modelSubscriptionPolicyResponseSchema = z
  .object({
    allowPersonalSubscriptions: z.boolean(),
    fallbackToGateway: z.boolean(),
    workspaceModelId: z.string().nullable(),
    auxiliaryRouting: auxiliaryRoutingModeSchema,
    workspaceAuxiliaryModelId: z.string().nullable(),
    useFastMemoryModel: z.boolean(),
    defaultModelId: z.string(),
    fastModelId: z.string(),
    workspaceProviders: z.array(modelSubscriptionProviderStatusSchema),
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

export type ModelSubscriptionPolicy = z.output<
  typeof modelSubscriptionPolicySchema
>;
export type ModelSubscriptionPolicyInput = z.input<
  typeof modelSubscriptionPolicyUpdateSchema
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
