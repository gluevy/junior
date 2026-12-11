import { describe, expect, it, vi } from "vitest";
import * as z from "zod";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { resolveAuxiliarySubscriptionTarget } from "@/chat/pi/auxiliary-routing";
import {
  completeDecision,
  completeObject,
  supportsSubscriptionDecisions,
} from "@/chat/pi/client";
import { resolveProviderCredential } from "@/chat/pi/gateway-auth";
import { fastSubscriptionModelId } from "@/chat/pi/gateway-models";
import {
  resolveSubscriptionApiKey,
  saveSubscriptionCredential,
  SubscriptionCredentialMissingError,
} from "@/chat/pi/subscription-auth";
import {
  disconnectWorkspaceSubscription,
  PersonalModelSubscriptionRequiredError,
  readModelSubscriptionPolicy,
  saveModelSubscriptionPolicy,
} from "@/chat/pi/subscription-policy";
import {
  refusalFallbackModelIdForRouting,
  resolveTurnModelRouting,
} from "@/chat/pi/turn-model-routing";
import { createPluginModel } from "@/chat/plugins/model";
import { backgroundCompactionApiKey } from "@/chat/services/background-compaction";
import { modelCalls, setModelRules } from "../../../fixtures/ai-emulator";
import { installGateway } from "../../../fixtures/ai-gateway";
import { useAppContext } from "../../../fixtures/app-context";
import { toolboxAppInput } from "../../../fixtures/toolbox-api";

const testApp = useAppContext(() => {
  const input = toolboxAppInput();
  return { ...input, options: { ...input.options, dashboard: {} } };
});

const CLAUDE_MAIN = "anthropic:claude-opus-5-5";
const CLAUDE_FAST = fastSubscriptionModelId("anthropic")!;
const USER_A = "user-a";
const HOUR_MS = 3_600_000;

function credential(access: string) {
  return {
    type: "oauth" as const,
    access,
    refresh: `${access}-refresh`,
    expires: Date.now() + HOUR_MS,
  };
}

function fakeAssistantMessage(text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "anthropic-messages",
    provider: "anthropic",
    model: "claude-haiku-5-5",
    usage: {
      input: 100,
      output: 20,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 120,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

describe("workspace subscription credentials and turn routing", () => {
  it("isolates workspace credentials from personal and unscoped reads", async () => {
    const app = testApp();
    await saveSubscriptionCredential(app, "anthropic", credential("ws-token"), {
      workspace: true,
    });
    await saveSubscriptionCredential(
      app,
      "anthropic",
      credential("personal-token"),
      { userId: USER_A },
    );

    await expect(
      resolveSubscriptionApiKey(app, "anthropic", { workspace: true }),
    ).resolves.toBe("ws-token");
    await expect(
      resolveSubscriptionApiKey(app, "anthropic", { userId: USER_A }),
    ).resolves.toBe("personal-token");
    // Unscoped read still never returns workspace or personal credentials.
    await expect(
      resolveSubscriptionApiKey(app, "anthropic"),
    ).rejects.toBeInstanceOf(SubscriptionCredentialMissingError);
  });

  it("routes non-human and fallback human turns to workspace subscription when configured", async () => {
    const app = testApp();
    await saveSubscriptionCredential(app, "anthropic", credential("ws-token"), {
      workspace: true,
    });
    await saveModelSubscriptionPolicy(app, {
      allowPersonalSubscriptions: true,
      fallbackToGateway: true,
      workspaceModelId: CLAUDE_MAIN,
      auxiliaryRouting: "gateway",
      workspaceAuxiliaryModelId: null,
      useFastMemoryModel: true,
    });

    // Non-human turn uses workspace subscription.
    expect(
      await resolveTurnModelRouting(app, {
        actor: { platform: "system", name: "automation" },
        isHumanTurn: false,
      }),
    ).toEqual({ modelId: CLAUDE_MAIN, workspaceSubscription: true });

    // Human turn without personal subscription falls back to workspace sub.
    expect(
      await resolveTurnModelRouting(app, {
        actor: { platform: "web", userId: USER_A, email: "a@example.com" },
        isHumanTurn: true,
      }),
    ).toEqual({ modelId: CLAUDE_MAIN, workspaceSubscription: true });

    // Refusal fallback stays a subscription model on workspace sub turns.
    expect(
      refusalFallbackModelIdForRouting("anthropic:claude-sonnet-5-5", {
        workspaceSubscription: true,
      }),
    ).toBe("anthropic:claude-sonnet-5-5");

    // Background compaction resolves workspace credential when flagged.
    await expect(
      backgroundCompactionApiKey(app, "anthropic", undefined, true),
    ).resolves.toBe("ws-token");

    // Required personal policy still rejects non-subscribed human turns.
    await saveModelSubscriptionPolicy(app, {
      allowPersonalSubscriptions: true,
      fallbackToGateway: false,
      workspaceModelId: CLAUDE_MAIN,
      auxiliaryRouting: "gateway",
      workspaceAuxiliaryModelId: null,
      useFastMemoryModel: true,
    });
    await expect(
      resolveTurnModelRouting(app, {
        actor: { platform: "web", userId: USER_A, email: "a@example.com" },
        isHumanTurn: true,
      }),
    ).rejects.toBeInstanceOf(PersonalModelSubscriptionRequiredError);
    // Automations still use workspace subscription when humans require one.
    expect(
      await resolveTurnModelRouting(app, {
        actor: { platform: "system", name: "automation" },
        isHumanTurn: false,
      }),
    ).toEqual({ modelId: CLAUDE_MAIN, workspaceSubscription: true });
  });

  it("clears workspace model picks on disconnect", async () => {
    const app = testApp();
    await saveSubscriptionCredential(app, "anthropic", credential("ws-token"), {
      workspace: true,
    });
    await saveModelSubscriptionPolicy(app, {
      allowPersonalSubscriptions: true,
      fallbackToGateway: true,
      workspaceModelId: CLAUDE_MAIN,
      auxiliaryRouting: "subscription",
      workspaceAuxiliaryModelId: CLAUDE_FAST,
      useFastMemoryModel: true,
    });

    await disconnectWorkspaceSubscription(app, "anthropic");

    expect(await readModelSubscriptionPolicy(app)).toMatchObject({
      workspaceModelId: null,
      workspaceAuxiliaryModelId: null,
    });
    expect(await resolveAuxiliarySubscriptionTarget(app)).toBeUndefined();
  });
});

describe("hybrid vs full auxiliary LLM routing", () => {
  it("routes Memory to fastModelId in hybrid mode and respects useFastMemoryModel toggle", async () => {
    await installGateway();
    await setModelRules([{ reply: [{ type: "text", text: '{"ok":true}' }] }]);
    const app = testApp();
    const schema = z.object({ ok: z.boolean() });

    // Default hybrid policy has useFastMemoryModel: true.
    await createPluginModel(
      app.config,
      "memory",
      { structuredModel: "default" },
      { app },
    ).completeObject({ prompt: "extract", schema });
    expect((await modelCalls()).map((call) => call.model)).toEqual([
      app.config.bot.fastModelId,
    ]);

    // Turning useFastMemoryModel off restores host default model.
    await saveModelSubscriptionPolicy(app, {
      allowPersonalSubscriptions: true,
      fallbackToGateway: true,
      workspaceModelId: null,
      auxiliaryRouting: "gateway",
      workspaceAuxiliaryModelId: null,
      useFastMemoryModel: false,
    });
    await createPluginModel(
      app.config,
      "memory",
      { structuredModel: "default" },
      { app },
    ).completeObject({ prompt: "extract", schema });
    expect((await modelCalls()).map((call) => call.model)).toEqual([
      app.config.bot.fastModelId,
      app.config.bot.modelId,
    ]);
  });

  it("resolves fast or explicit workspace auxiliary models in full subscription mode", async () => {
    const app = testApp();
    await saveSubscriptionCredential(app, "anthropic", credential("ws-token"), {
      workspace: true,
    });
    await saveModelSubscriptionPolicy(app, {
      allowPersonalSubscriptions: true,
      fallbackToGateway: true,
      workspaceModelId: CLAUDE_MAIN,
      auxiliaryRouting: "subscription",
      workspaceAuxiliaryModelId: null,
      useFastMemoryModel: true,
    });

    expect(await resolveAuxiliarySubscriptionTarget(app)).toEqual({
      modelId: CLAUDE_FAST,
      scope: { workspace: true },
    });

    await saveModelSubscriptionPolicy(app, {
      allowPersonalSubscriptions: true,
      fallbackToGateway: true,
      workspaceModelId: CLAUDE_MAIN,
      auxiliaryRouting: "subscription",
      workspaceAuxiliaryModelId: "anthropic:claude-sonnet-5-5",
      useFastMemoryModel: true,
    });

    expect(await resolveAuxiliarySubscriptionTarget(app)).toEqual({
      modelId: "anthropic:claude-sonnet-5-5",
      scope: { workspace: true },
    });
  });

  it("executes completeObject and completeDecision through subscription streams with type, confidence, and scaled budget", async () => {
    const app = testApp();
    await saveSubscriptionCredential(app, "anthropic", credential("ws-token"), {
      workspace: true,
    });
    const streamSpy = vi.fn((_model, _context, options) => ({
      result: async () => {
        expect(options?.apiKey).toBe("ws-token");
        // Leading bracketed prose before the real JSON object still parses.
        return fakeAssistantMessage('[note] ```json\n{"ok": true}\n```');
      },
    }));

    const objResult = await completeObject({
      gatewayApiKey: undefined,
      resolveApiKey: (provider) =>
        resolveProviderCredential(app, provider, { workspace: true }),
      stream: streamSpy,
      modelId: CLAUDE_FAST,
      schema: z.object({ ok: z.boolean() }).transform((v) => ({ ...v })),
      prompt: "Check JSON",
    });
    expect(objResult.object).toEqual({ ok: true });
    expect(streamSpy).toHaveBeenCalledTimes(1);

    // Fenced JSON array containing objects validates as an array.
    const arrResult = await completeObject({
      gatewayApiKey: undefined,
      resolveApiKey: (provider) =>
        resolveProviderCredential(app, provider, { workspace: true }),
      stream: vi.fn(() => ({
        result: async () =>
          fakeAssistantMessage('```json\n[{"ok": true}, {"ok": false}]\n```'),
      })),
      modelId: CLAUDE_FAST,
      schema: z.array(z.object({ ok: z.boolean() })),
      prompt: "Check JSON array",
    });
    expect(arrResult.object).toEqual([{ ok: true }, { ok: false }]);

    let capturedMaxTokens: number | undefined;
    const decisionStream = vi.fn((_model, _context, options) => {
      capturedMaxTokens = options?.maxTokens;
      return {
        result: async () =>
          fakeAssistantMessage(
            '{"route":{"choice":"reply","confidence":0.42}}',
          ),
      };
    });
    const decResult = await completeDecision({
      gatewayApiKey: undefined,
      resolveApiKey: (provider) =>
        resolveProviderCredential(app, provider, { workspace: true }),
      stream: decisionStream,
      modelId: CLAUDE_FAST,
      state: "User asked a direct follow-up",
      questions: {
        route: {
          type: "choice",
          instructions: "Pick route",
          criteria: {
            reply: "Answer the user",
            stay_quiet: "Do not interrupt",
          },
        },
      },
    });
    expect(decResult.answers.route).toEqual({
      type: "choice",
      choice: "reply",
      probabilities: { reply: 0.42 },
    });
    expect(capturedMaxTokens).toBeGreaterThanOrEqual(256);

    // Omitted confidence and extra keys do not break subscription decisions.
    const noConfidenceStream = vi.fn(() => ({
      result: async () =>
        fakeAssistantMessage('{"route":{"choice":"reply"},"extra":true}'),
    }));
    const noConfResult = await completeDecision({
      gatewayApiKey: undefined,
      resolveApiKey: (provider) =>
        resolveProviderCredential(app, provider, { workspace: true }),
      stream: noConfidenceStream,
      modelId: CLAUDE_FAST,
      state: "User asked a direct follow-up",
      questions: {
        route: {
          type: "choice",
          instructions: "Pick route",
          criteria: {
            reply: "Answer the user",
            stay_quiet: "Do not interrupt",
          },
        },
      },
    });
    expect(noConfResult.answers.route).toEqual({
      type: "choice",
      choice: "reply",
    });

    // Non-choice questions are not routed to the subscription adapter.
    expect(
      supportsSubscriptionDecisions({
        region: { type: "box", instructions: "Locate region" },
      }),
    ).toBe(false);
  });

  it("respects explicit plugin structuredModelId even in full subscription mode", async () => {
    await installGateway();
    await setModelRules([{ reply: [{ type: "text", text: '{"ok":true}' }] }]);
    const app = testApp();
    await saveSubscriptionCredential(app, "anthropic", credential("ws-token"), {
      workspace: true,
    });
    await saveModelSubscriptionPolicy(app, {
      workspaceModelId: CLAUDE_MAIN,
      auxiliaryRouting: "subscription",
    });

    await createPluginModel(
      app.config,
      "memory",
      { structuredModelId: "openai/gpt-6-luna" },
      { app },
    ).completeObject({
      prompt: "extract",
      schema: z.object({ ok: z.boolean() }),
    });

    expect((await modelCalls()).map((call) => call.model)).toEqual([
      "openai/gpt-6-luna",
    ]);
  });
});
