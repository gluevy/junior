import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import type { Source } from "@sentry/junior-plugin-api";
import type { Actor } from "@/chat/actor";
import { routeAgentRunModel } from "@/chat/agent/model-routing";
import { buildParentMessage } from "@/chat/child-agents/parent-message";
import { readParentMessage } from "@/chat/child-agents/parent-message-input";
import { createEncryptedState } from "@/chat/encryption/state";
import { resolveProviderCredential } from "@/chat/pi/gateway-auth";
import {
  findGatewayModel,
  GATEWAY_PROVIDER,
  listSubscriptionModels,
  SUBSCRIPTION_PROVIDERS,
} from "@/chat/pi/gateway-models";
import {
  deleteSubscriptionCredential,
  listSubscriptionAuthStatus,
  resolveSubscriptionApiKey,
  saveSubscriptionCredential,
  SubscriptionCredentialMissingError,
} from "@/chat/pi/subscription-auth";
import {
  disconnectUserSubscription,
  PersonalModelSubscriptionRequiredError,
  readModelSubscriptionPolicy,
  readUserActiveModelOverride,
  saveModelSubscriptionPolicy,
  saveUserActiveModelOverride,
} from "@/chat/pi/subscription-policy";
import {
  completeAnthropicWebAuth,
  ModelSubscriptionSessionError,
  pollOpenAICodexWebAuth,
  startAnthropicWebAuth,
  startOpenAICodexWebAuth,
} from "@/chat/pi/subscription-web-oauth";
import {
  ensureGatewayModelId,
  gatewayFallbackModelId,
  refusalFallbackModelIdForRouting,
  resolveTurnModelRouting,
} from "@/chat/pi/turn-model-routing";
import { isHumanTurnRequester } from "@/turn-steps/requester";
import { useAppContext } from "../../../fixtures/app-context";
import { mswServer } from "../../../msw/server";
import { toolboxAppInput } from "../../../fixtures/toolbox-api";

// The dashboard is on, so the required-subscription reply links to it.
const testApp = useAppContext(() => {
  const input = toolboxAppInput();
  return { ...input, options: { ...input.options, dashboard: {} } };
});

const USER_A = "user-a";
const USER_B = "user-b";
const CLAUDE_MODEL = "anthropic:claude-opus-5-5";
const HOUR_MS = 3_600_000;

function webActor(userId: string): Actor {
  return { platform: "web", userId, email: `${userId}@example.com` };
}

function credential(access: string) {
  return {
    type: "oauth" as const,
    access,
    refresh: `${access}-refresh`,
    expires: Date.now() + HOUR_MS,
  };
}

function expiredCredential(access: string) {
  return { ...credential(access), expires: Date.now() - HOUR_MS };
}

const CLAUDE_TOKEN_URL = "https://platform.claude.com/v1/oauth/token";

// Hold Claude's token refresh open until the test releases it.
function holdClaudeRefresh(access: string) {
  let release!: () => void;
  let started!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const inFlight = new Promise<void>((resolve) => (started = resolve));
  mswServer.use(
    http.post(CLAUDE_TOKEN_URL, async () => {
      started();
      await released;
      return HttpResponse.json({
        access_token: access,
        refresh_token: `${access}-refresh`,
        expires_in: 3600,
      });
    }),
  );
  return { inFlight, release };
}

async function storedAccess(userId: string) {
  const app = testApp();
  const stored = await createEncryptedState(app, app.state).get(
    `junior:model-auth:user:${userId}:anthropic`,
  );
  return (stored as { access?: string } | undefined)?.access;
}

async function connectClaude(userId: string, access: string) {
  await saveSubscriptionCredential(testApp(), "anthropic", credential(access), {
    userId,
  });
}

// A deployment-wide credential from before personal subscriptions.
async function saveLegacyClaude(access: string) {
  const app = testApp();
  await createEncryptedState(app, app.state).set(
    "junior:model-auth:anthropic",
    credential(access),
  );
  await app.state.set("junior:model-auth:active_model", CLAUDE_MODEL);
}

describe("personal model subscription credentials", () => {
  it("returns each user's own token and never another user's", async () => {
    await connectClaude(USER_A, "token-a");

    await expect(
      resolveSubscriptionApiKey(testApp(), "anthropic", { userId: USER_A }),
    ).resolves.toBe("token-a");
    await expect(
      resolveSubscriptionApiKey(testApp(), "anthropic", { userId: USER_B }),
    ).rejects.toBeInstanceOf(SubscriptionCredentialMissingError);
    const statuses = await listSubscriptionAuthStatus(testApp(), {
      userId: USER_B,
    });
    expect(statuses.every((status) => status.source === "none")).toBe(true);
  });

  it("disconnects one user without touching another", async () => {
    await connectClaude(USER_A, "token-a");
    await connectClaude(USER_B, "token-b");

    await deleteSubscriptionCredential(testApp(), "anthropic", {
      userId: USER_A,
    });

    await expect(
      resolveSubscriptionApiKey(testApp(), "anthropic", { userId: USER_A }),
    ).rejects.toBeInstanceOf(SubscriptionCredentialMissingError);
    await expect(
      resolveSubscriptionApiKey(testApp(), "anthropic", { userId: USER_B }),
    ).resolves.toBe("token-b");
  });

  it("resolves concurrent requests of two users independently", async () => {
    await connectClaude(USER_A, "token-a");
    await connectClaude(USER_B, "token-b");

    const tokens = await Promise.all(
      [USER_A, USER_B, USER_A, USER_B].map(
        async (userId) =>
          (await resolveProviderCredential(testApp(), "anthropic", { userId }))
            .token,
      ),
    );
    expect(tokens).toEqual(["token-a", "token-b", "token-a", "token-b"]);
  });

  it("never runs a request on an unscoped shared credential", async () => {
    await saveLegacyClaude("legacy-token");

    await expect(
      resolveProviderCredential(testApp(), "anthropic"),
    ).rejects.toBeInstanceOf(SubscriptionCredentialMissingError);
    await expect(
      resolveProviderCredential(testApp(), "anthropic", { userId: USER_A }),
    ).rejects.toBeInstanceOf(SubscriptionCredentialMissingError);
  });
});

describe("personal credential refresh", () => {
  async function connectExpired(access: string) {
    await saveSubscriptionCredential(
      testApp(),
      "anthropic",
      expiredCredential(access),
      { userId: USER_A },
    );
  }

  it("never undoes a disconnect that races an in-flight refresh", async () => {
    await connectExpired("old-token");
    const refresh = holdClaudeRefresh("refreshed-token");

    const resolving = resolveSubscriptionApiKey(testApp(), "anthropic", {
      userId: USER_A,
    }).catch((error: unknown) => error);
    await refresh.inFlight;
    const disconnecting = disconnectUserSubscription(
      testApp(),
      USER_A,
      "anthropic",
    );
    refresh.release();
    await Promise.all([resolving, disconnecting]);

    expect(await storedAccess(USER_A)).toBeUndefined();
    await expect(
      resolveSubscriptionApiKey(testApp(), "anthropic", { userId: USER_A }),
    ).rejects.toBeInstanceOf(SubscriptionCredentialMissingError);
  });

  it("never overwrites a reconnect that races an in-flight refresh", async () => {
    await connectExpired("old-token");
    const refresh = holdClaudeRefresh("refreshed-token");

    const resolving = resolveSubscriptionApiKey(testApp(), "anthropic", {
      userId: USER_A,
    });
    await refresh.inFlight;
    const reconnecting = connectClaude(USER_A, "reconnected-token");
    refresh.release();
    await Promise.all([resolving, reconnecting]);

    expect(await storedAccess(USER_A)).toBe("reconnected-token");
    await expect(
      resolveSubscriptionApiKey(testApp(), "anthropic", { userId: USER_A }),
    ).resolves.toBe("reconnected-token");
  });

  // A write that lands while the refresh is in flight, as after a lost
  // lock lease, wins over the refreshed credential.
  it("checks the stored credential again before it saves a refresh", async () => {
    await connectExpired("old-token");
    const refresh = holdClaudeRefresh("refreshed-token");
    const key = `junior:model-auth:user:${USER_A}:anthropic`;

    const deleted = resolveSubscriptionApiKey(testApp(), "anthropic", {
      userId: USER_A,
    });
    await refresh.inFlight;
    await testApp().state.delete(key);
    refresh.release();
    await expect(deleted).rejects.toBeInstanceOf(
      SubscriptionCredentialMissingError,
    );
    expect(await storedAccess(USER_A)).toBeUndefined();

    await connectExpired("old-token");
    const second = holdClaudeRefresh("refreshed-again");
    const replaced = resolveSubscriptionApiKey(testApp(), "anthropic", {
      userId: USER_A,
    });
    await second.inFlight;
    const app = testApp();
    await createEncryptedState(app, app.state).set(
      key,
      credential("replaced-token"),
    );
    second.release();
    await expect(replaced).resolves.toBe("replaced-token");
    expect(await storedAccess(USER_A)).toBe("replaced-token");
  });

  it("keeps a picked model of another provider when one disconnects", async () => {
    const codexModel = `openai-codex:${listSubscriptionModels("openai-codex")[0]!.id}`;
    await connectClaude(USER_A, "token-a");
    await saveSubscriptionCredential(
      testApp(),
      "openai-codex",
      credential("codex-a"),
      { userId: USER_A },
    );
    await saveUserActiveModelOverride(testApp(), USER_A, codexModel);

    await disconnectUserSubscription(testApp(), USER_A, "anthropic");
    expect(await readUserActiveModelOverride(testApp(), USER_A)).toBe(
      codexModel,
    );

    await disconnectUserSubscription(testApp(), USER_A, "openai-codex");
    expect(await readUserActiveModelOverride(testApp(), USER_A)).toBeNull();
  });
});

describe("web sign-in session ownership", () => {
  it("lets only the user who started a Claude sign-in finish it", async () => {
    const started = await startAnthropicWebAuth(testApp(), USER_A);
    mswServer.use(
      http.post("https://platform.claude.com/v1/oauth/token", () =>
        HttpResponse.json({
          access_token: "claude-token-a",
          refresh_token: "claude-refresh-a",
          expires_in: 3600,
        }),
      ),
    );

    const refused = await completeAnthropicWebAuth(
      testApp(),
      USER_B,
      started.sessionId,
      "code-from-b",
    ).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ModelSubscriptionSessionError);
    expect(refused).toMatchObject({ status: 403 });

    // The refusal left the session for its owner.
    await completeAnthropicWebAuth(
      testApp(),
      USER_A,
      started.sessionId,
      "code-from-a",
    );
    await expect(
      resolveSubscriptionApiKey(testApp(), "anthropic", { userId: USER_A }),
    ).resolves.toBe("claude-token-a");
    await expect(
      resolveSubscriptionApiKey(testApp(), "anthropic", { userId: USER_B }),
    ).rejects.toBeInstanceOf(SubscriptionCredentialMissingError);
  });

  it("refuses another user's ChatGPT device sign-in poll", async () => {
    mswServer.use(
      http.post(
        "https://auth.openai.com/api/accounts/deviceauth/usercode",
        () =>
          HttpResponse.json({
            device_auth_id: "device-a",
            user_code: "ABCD-1234",
            interval: 5,
          }),
      ),
      http.post(
        "https://auth.openai.com/api/accounts/deviceauth/token",
        () => new HttpResponse(null, { status: 403 }),
      ),
    );
    const started = await startOpenAICodexWebAuth(testApp(), USER_A);

    await expect(
      pollOpenAICodexWebAuth(testApp(), USER_B, started.sessionId),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      pollOpenAICodexWebAuth(testApp(), USER_A, started.sessionId),
    ).resolves.toEqual({ status: "pending" });
  });
});

describe("turn model routing", () => {
  const defaultModel = () => testApp().config.bot.modelId;

  async function route(userId: string, isHumanTurn = true) {
    return await resolveTurnModelRouting(testApp(), {
      actor: webActor(userId),
      isHumanTurn,
    });
  }

  async function connectAndPick(userId: string) {
    await connectClaude(userId, `token-${userId}`);
    await saveUserActiveModelOverride(testApp(), userId, CLAUDE_MODEL);
  }

  it("defaults to allowing subscriptions with AI Gateway fallback", async () => {
    expect(await readModelSubscriptionPolicy(testApp())).toEqual({
      allowPersonalSubscriptions: true,
      fallbackToGateway: true,
      workspaceModelId: null,
      auxiliaryRouting: "gateway",
      workspaceAuxiliaryModelId: null,
      useFastMemoryModel: true,
    });
  });

  it("runs a person's turn on their own subscription, others on AI Gateway", async () => {
    await connectAndPick(USER_A);

    expect(await route(USER_A)).toEqual({
      modelId: CLAUDE_MODEL,
      subscriptionUserId: USER_A,
    });
    expect(await route(USER_B)).toEqual({ modelId: defaultModel() });
  });

  it("uses AI Gateway for background turns, even of a subscriber", async () => {
    await connectAndPick(USER_A);

    expect(await route(USER_A, false)).toEqual({ modelId: defaultModel() });
  });

  it("uses AI Gateway when admins turn personal subscriptions off", async () => {
    await connectAndPick(USER_A);
    await saveModelSubscriptionPolicy(testApp(), {
      allowPersonalSubscriptions: false,
      fallbackToGateway: false,
    });

    expect(await route(USER_A)).toEqual({ modelId: defaultModel() });
    expect(await route(USER_B)).toEqual({ modelId: defaultModel() });
  });

  it("requires a subscription for person turns when fallback is off", async () => {
    await connectAndPick(USER_A);
    await saveModelSubscriptionPolicy(testApp(), {
      allowPersonalSubscriptions: true,
      fallbackToGateway: false,
    });

    expect(await route(USER_A)).toMatchObject({ subscriptionUserId: USER_A });
    const refused = await route(USER_B).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(PersonalModelSubscriptionRequiredError);
    expect(String(refused)).toContain("/settings#models");
    expect(await route(USER_B, false)).toEqual({ modelId: defaultModel() });
  });

  it("ignores a picked model whose subscription was disconnected", async () => {
    await connectAndPick(USER_A);
    await deleteSubscriptionCredential(testApp(), "anthropic", {
      userId: USER_A,
    });

    expect(await route(USER_A)).toEqual({ modelId: defaultModel() });
  });

  it("runs every non-person turn on a real AI Gateway model when AI_MODEL is a subscription", async () => {
    await connectAndPick(USER_A);
    await saveModelSubscriptionPolicy(testApp(), {
      allowPersonalSubscriptions: true,
      fallbackToGateway: false,
    });
    const base = testApp();
    const app = {
      ...base,
      config: {
        ...base.config,
        bot: { ...base.config.bot, modelId: CLAUDE_MODEL },
      },
    };

    const routed = await resolveTurnModelRouting(app, {
      actor: webActor(USER_A),
      isHumanTurn: false,
    });

    expect(routed).toEqual({ modelId: "anthropic/claude-opus-5.5" });
    expect(findGatewayModel(routed.modelId)?.provider).toBe(GATEWAY_PROVIDER);
    for (const provider of SUBSCRIPTION_PROVIDERS) {
      for (const model of listSubscriptionModels(provider)) {
        const fallback = gatewayFallbackModelId({
          config: {
            ...base.config,
            bot: { ...base.config.bot, modelId: `${provider}:${model.id}` },
          },
        });
        expect(findGatewayModel(fallback)?.provider).toBe(GATEWAY_PROVIDER);
      }
    }
  });

  describe("an allowlisted Slack bot", () => {
    const slackSource: Source = {
      kind: "slack",
      teamId: "T123",
      channelId: "C123",
      visibility: "public",
    };
    const slackBot: Actor = {
      platform: "slack",
      userId: "U0BOT",
      teamId: "T123",
    };

    async function requireSubscriptions() {
      await saveModelSubscriptionPolicy(testApp(), {
        allowPersonalSubscriptions: true,
        fallbackToGateway: false,
      });
    }

    it("is not a human turn in the core engine", async () => {
      await requireSubscriptions();
      const requester = { actor: slackBot, source: slackSource };

      expect(isHumanTurnRequester(requester)).toBe(true);
      const bot = { ...requester, authorIsBot: true as const };
      expect(isHumanTurnRequester(bot)).toBe(false);
      expect(
        await resolveTurnModelRouting(testApp(), {
          actor: slackBot,
          isHumanTurn: isHumanTurnRequester(bot),
        }),
      ).toEqual({ modelId: defaultModel() });
    });

    it("runs on AI Gateway in the legacy engine", async () => {
      await requireSubscriptions();

      expect(
        await routeAgentRunModel(
          testApp(),
          { source: slackSource, actorIsApp: true },
          slackBot,
          "medium",
        ),
      ).toEqual({ routing: { modelId: defaultModel() } });
      const person = await routeAgentRunModel(
        testApp(),
        {
          source: { kind: "web", conversationId: "c1", visibility: "private" },
        },
        webActor(USER_B),
        "medium",
      );
      expect(person).toHaveProperty("outcome");
    });
  });

  describe("child agents (parent_message)", () => {
    const parentSource: Source = { kind: "parent_message" };
    const slackBot: Actor = {
      platform: "slack",
      userId: "U0BOT",
      teamId: "T123",
    };

    it("inherits the initiating person's personal subscription in both engines", async () => {
      await connectAndPick(USER_A);

      const coreRequester = { actor: webActor(USER_A), source: parentSource };
      expect(isHumanTurnRequester(coreRequester)).toBe(true);
      expect(
        await resolveTurnModelRouting(testApp(), {
          actor: coreRequester.actor,
          isHumanTurn: isHumanTurnRequester(coreRequester),
        }),
      ).toEqual({
        modelId: CLAUDE_MODEL,
        subscriptionUserId: USER_A,
      });

      expect(
        await routeAgentRunModel(
          testApp(),
          { source: parentSource },
          webActor(USER_A),
          "medium",
        ),
      ).toEqual({
        routing: {
          modelId: CLAUDE_MODEL,
          subscriptionUserId: USER_A,
        },
      });
    });

    it("keeps bot, automation, and event turns on AI Gateway", async () => {
      await saveModelSubscriptionPolicy(testApp(), {
        allowPersonalSubscriptions: true,
        fallbackToGateway: false,
      });

      // Bot-initiated child agent propagates authorIsBot and stays on Gateway.
      const botParentMessage = buildParentMessage({
        actor: slackBot,
        actorIdentityId: "bot-identity",
        authorIsBot: true,
        childConversationId: "child-1",
        idempotencyKey: "turn-1:tool-1",
        nowMs: 1_700_000_000_000,
        parentConversationId: "parent-1",
        parentToolCallId: "tool-1",
        text: "Investigate",
      });
      const parent = readParentMessage(botParentMessage);
      if (!parent) throw new Error("Expected a parent message");
      expect(parent.actorIdentityId).toBe("bot-identity");
      const botChild = { ...parent, source: parentSource };
      expect(isHumanTurnRequester(botChild)).toBe(false);
      expect(
        await resolveTurnModelRouting(testApp(), {
          actor: botChild.actor,
          isHumanTurn: isHumanTurnRequester(botChild),
        }),
      ).toEqual({ modelId: defaultModel() });
      expect(
        await routeAgentRunModel(
          testApp(),
          { source: parentSource, actorIsApp: parent.authorIsBot },
          parent.actor,
          "medium",
        ),
      ).toEqual({ routing: { modelId: defaultModel() } });

      // System/automation child agent stays on AI Gateway.
      const systemActor: Actor = { platform: "system", name: "automation" };
      expect(
        isHumanTurnRequester({ actor: systemActor, source: parentSource }),
      ).toBe(false);
      expect(
        await routeAgentRunModel(
          testApp(),
          { source: parentSource },
          systemActor,
          "medium",
        ),
      ).toEqual({ routing: { modelId: defaultModel() } });

      // Watch/event turns stay on AI Gateway.
      const eventSource: Source = {
        kind: "event",
        eventKey: "evt-1",
        eventType: "workspace_snapshot.failed",
        identifier: "ws-1",
        namespace: "junior",
      };
      expect(
        isHumanTurnRequester({ actor: webActor(USER_A), source: eventSource }),
      ).toBe(false);
    });
  });

  it("routes no one without a verified user", async () => {
    await connectAndPick(USER_A);

    expect(
      await resolveTurnModelRouting(testApp(), {
        actor: { platform: "system", name: "heartbeat" },
        isHumanTurn: true,
      }),
    ).toEqual({ modelId: defaultModel() });
  });

  it("maps direct subscription refusal fallbacks to AI Gateway on gateway turns", () => {
    const gatewayFallback = refusalFallbackModelIdForRouting(
      "anthropic:claude-opus-5-5",
      {},
    );
    expect(gatewayFallback).toBeTruthy();
    expect(findGatewayModel(gatewayFallback!)?.provider).toBe(GATEWAY_PROVIDER);
    expect(ensureGatewayModelId("anthropic:claude-opus-5-5")).toBe(
      gatewayFallback,
    );
    expect(
      refusalFallbackModelIdForRouting("anthropic:claude-opus-5-5", {
        subscriptionUserId: USER_A,
      }),
    ).toBe("anthropic:claude-opus-5-5");
    expect(refusalFallbackModelIdForRouting(undefined, {})).toBeNull();
  });
});
