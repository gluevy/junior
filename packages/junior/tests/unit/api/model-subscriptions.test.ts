import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import type { User } from "@sentry/junior-plugin-api";
import { defaultSubscriptionModelId } from "@/chat/pi/gateway-models";
import { saveSubscriptionCredential } from "@/chat/pi/subscription-auth";
import { startAnthropicWebAuth } from "@/chat/pi/subscription-web-oauth";
import { useAppContext } from "../../fixtures/app-context";
import { mswServer } from "../../msw/server";
import {
  createToolboxApi,
  TOOLBOX_ADMIN,
  TOOLBOX_MEMBER,
  toolboxAppInput,
} from "../../fixtures/toolbox-api";

const testApp = useAppContext(() => toolboxAppInput());

const OTHER_MEMBER: User = {
  email: "other@example.com",
  id: "other-user",
  identities: [],
};
const CLAUDE_MODEL = "anthropic:claude-opus-5-5";
const PATH = "/api/model-subscriptions";

function json(body: unknown): RequestInit {
  return { body: JSON.stringify(body) };
}

async function connectClaude(user: User) {
  await saveSubscriptionCredential(
    testApp(),
    "anthropic",
    {
      type: "oauth",
      access: `token-${user.id}`,
      refresh: `refresh-${user.id}`,
      expires: Date.now() + 3_600_000,
    },
    { userId: user.id },
  );
}

async function setPolicy(policy: {
  allowPersonalSubscriptions?: boolean;
  fallbackToGateway?: boolean;
  workspaceModelId?: string | null;
  auxiliaryRouting?: "gateway" | "subscription";
  workspaceAuxiliaryModelId?: string | null;
  useFastMemoryModel?: boolean;
}) {
  const response = await createToolboxApi(testApp(), TOOLBOX_ADMIN)(
    `${PATH}/policy`,
    { method: "PUT", ...json(policy) },
  );
  expect(response.status).toBe(200);
}

describe("personal model subscriptions API", () => {
  it("shows each viewer only their own subscriptions", async () => {
    await connectClaude(TOOLBOX_MEMBER);

    const mine = await createToolboxApi(testApp(), TOOLBOX_MEMBER)(PATH);
    const theirs = await createToolboxApi(testApp(), OTHER_MEMBER)(PATH);

    expect(await mine.json()).toMatchObject({
      policy: { allowPersonalSubscriptions: true, fallbackToGateway: true },
      providers: expect.arrayContaining([
        expect.objectContaining({ provider: "anthropic", connected: true }),
      ]),
    });
    const other = await theirs.json();
    expect(
      other.providers.every((p: { connected: boolean }) => !p.connected),
    ).toBe(true);
  });

  it("saves a picked model only for a connected provider", async () => {
    const member = createToolboxApi(testApp(), TOOLBOX_MEMBER);
    const before = await member(`${PATH}/active-model`, {
      method: "PUT",
      ...json({ modelId: CLAUDE_MODEL }),
    });
    expect(before.status).toBe(400);

    await connectClaude(TOOLBOX_MEMBER);
    const after = await member(`${PATH}/active-model`, {
      method: "PUT",
      ...json({ modelId: CLAUDE_MODEL }),
    });
    expect(after.status).toBe(200);
    expect(await after.json()).toMatchObject({
      activeModelOverride: CLAUDE_MODEL,
    });
    const other = await createToolboxApi(testApp(), OTHER_MEMBER)(PATH);
    expect(await other.json()).toMatchObject({ activeModelOverride: null });
  });

  it("refuses to finish another viewer's sign-in", async () => {
    const started = await startAnthropicWebAuth(testApp(), TOOLBOX_MEMBER.id);

    const response = await createToolboxApi(testApp(), OTHER_MEMBER)(
      `${PATH}/anthropic/complete`,
      {
        method: "POST",
        ...json({ sessionId: started.sessionId, code: "code" }),
      },
    );

    expect(response.status).toBe(403);
  });

  it("blocks new connections when admins turn subscriptions off, but keeps disconnect", async () => {
    await connectClaude(TOOLBOX_MEMBER);
    const member = createToolboxApi(testApp(), TOOLBOX_MEMBER);
    await member(`${PATH}/active-model`, {
      method: "PUT",
      ...json({ modelId: CLAUDE_MODEL }),
    });
    await setPolicy({
      allowPersonalSubscriptions: false,
      fallbackToGateway: true,
    });

    const start = await member(`${PATH}/anthropic/start`, { method: "POST" });
    expect(start.status).toBe(403);
    const pick = await member(`${PATH}/active-model`, {
      method: "PUT",
      ...json({ modelId: CLAUDE_MODEL }),
    });
    expect(pick.status).toBe(403);
    const clear = await member(`${PATH}/active-model`, {
      method: "PUT",
      ...json({ modelId: null }),
    });
    expect(clear.status).toBe(403);

    const disconnect = await member(`${PATH}/anthropic`, {
      method: "DELETE",
    });
    expect(disconnect.status).toBe(200);
    const after = await (await member(PATH)).json();
    expect(after).toMatchObject({ activeModelOverride: null });
    expect(
      after.providers.every((p: { connected: boolean }) => !p.connected),
    ).toBe(true);
  });

  it("refuses to clear a subscriber's model to AI Gateway when the workspace has no fallback", async () => {
    await connectClaude(TOOLBOX_MEMBER);
    const member = createToolboxApi(testApp(), TOOLBOX_MEMBER);
    await member(`${PATH}/active-model`, {
      method: "PUT",
      ...json({ modelId: CLAUDE_MODEL }),
    });
    await setPolicy({
      allowPersonalSubscriptions: true,
      fallbackToGateway: false,
    });

    const clear = await member(`${PATH}/active-model`, {
      method: "PUT",
      ...json({ modelId: null }),
    });

    expect(clear.status).toBe(400);
    expect(await (await member(PATH)).json()).toMatchObject({
      activeModelOverride: CLAUDE_MODEL,
    });
  });
});

describe("model subscription policy API", () => {
  it("is for admins only", async () => {
    const member = createToolboxApi(testApp(), TOOLBOX_MEMBER);

    expect((await member(`${PATH}/policy`)).status).toBe(403);
    expect(
      (
        await member(`${PATH}/policy`, {
          method: "PUT",
          ...json({
            allowPersonalSubscriptions: false,
            fallbackToGateway: true,
          }),
        })
      ).status,
    ).toBe(403);
  });

  it("reads the default policy", async () => {
    const app = testApp();
    const admin = createToolboxApi(app, TOOLBOX_ADMIN);

    const report = await (await admin(`${PATH}/policy`)).json();
    expect(report).toMatchObject({
      allowPersonalSubscriptions: true,
      fallbackToGateway: true,
      workspaceModelId: null,
      auxiliaryRouting: "gateway",
      workspaceAuxiliaryModelId: null,
      useFastMemoryModel: true,
      defaultModelId: app.config.bot.modelId,
      fastModelId: app.config.bot.fastModelId,
      workspaceProviders: expect.arrayContaining([
        expect.objectContaining({ provider: "anthropic", connected: false }),
        expect.objectContaining({ provider: "openai-codex", connected: false }),
      ]),
    });
  });

  it("saves the policy", async () => {
    await setPolicy({
      allowPersonalSubscriptions: true,
      fallbackToGateway: false,
      auxiliaryRouting: "subscription",
      useFastMemoryModel: false,
    });

    const member = await createToolboxApi(testApp(), TOOLBOX_MEMBER)(PATH);
    expect(await member.json()).toMatchObject({
      policy: {
        allowPersonalSubscriptions: true,
        fallbackToGateway: false,
        auxiliaryRouting: "subscription",
        useFastMemoryModel: false,
      },
    });
  });

  it("auto-selects a default model on personal and workspace Claude connect and enforces admin scope", async () => {
    mswServer.use(
      http.post("https://platform.claude.com/v1/oauth/token", () =>
        HttpResponse.json({
          access_token: "claude-access-token",
          refresh_token: "claude-refresh-token",
          expires_in: 3600,
        }),
      ),
    );
    const member = createToolboxApi(testApp(), TOOLBOX_MEMBER);
    const admin = createToolboxApi(testApp(), TOOLBOX_ADMIN);

    // Personal connect auto-selects default model.
    const personalStart = await (
      await member(`${PATH}/anthropic/start`, { method: "POST" })
    ).json();
    const personalDone = await member(`${PATH}/anthropic/complete`, {
      method: "POST",
      ...json({ sessionId: personalStart.sessionId, code: "auth-code" }),
    });
    expect(personalDone.status).toBe(200);
    expect(await personalDone.json()).toMatchObject({
      activeModelOverride: defaultSubscriptionModelId("anthropic"),
    });

    // Non-admin cannot touch workspace subscription endpoints.
    expect(
      (await member(`${PATH}/workspace/anthropic/start`, { method: "POST" }))
        .status,
    ).toBe(403);

    // Admin connects workspace Claude and gets auto-selected workspaceModelId.
    const wsStart = await (
      await admin(`${PATH}/workspace/anthropic/start`, { method: "POST" })
    ).json();
    // Workspace session cannot be completed on personal endpoint.
    const crossScope = await admin(`${PATH}/anthropic/complete`, {
      method: "POST",
      ...json({ sessionId: wsStart.sessionId, code: "auth-code" }),
    });
    expect(crossScope.status).toBe(403);

    const wsDone = await admin(`${PATH}/workspace/anthropic/complete`, {
      method: "POST",
      ...json({ sessionId: wsStart.sessionId, code: "auth-code" }),
    });
    expect(wsDone.status).toBe(200);
    expect(await wsDone.json()).toMatchObject({
      workspaceModelId: defaultSubscriptionModelId("anthropic"),
      workspaceProviders: expect.arrayContaining([
        expect.objectContaining({ provider: "anthropic", connected: true }),
      ]),
    });

    // Partial PUT preserves omitted workspaceModelId and auxiliaryRouting.
    await setPolicy({ auxiliaryRouting: "subscription" });
    await setPolicy({
      allowPersonalSubscriptions: true,
      fallbackToGateway: false,
    });
    expect(await (await admin(`${PATH}/policy`)).json()).toMatchObject({
      allowPersonalSubscriptions: true,
      fallbackToGateway: false,
      workspaceModelId: defaultSubscriptionModelId("anthropic"),
      auxiliaryRouting: "subscription",
    });

    // Rejects picking an unconnected workspace provider model.
    const badPick = await admin(`${PATH}/policy`, {
      method: "PUT",
      ...json({
        workspaceModelId: "openai-codex:gpt-6.1-sol",
      }),
    });
    expect(badPick.status).toBe(400);

    // Upstream OAuth errors do not echo raw provider bodies to the browser.
    mswServer.use(
      http.post("https://platform.claude.com/v1/oauth/token", () =>
        HttpResponse.json(
          { error: "invalid_grant", secret_echo: "super-sensitive-value" },
          { status: 400 },
        ),
      ),
    );
    const failStart = await (
      await admin(`${PATH}/workspace/anthropic/start`, { method: "POST" })
    ).json();
    const failDone = await admin(`${PATH}/workspace/anthropic/complete`, {
      method: "POST",
      ...json({ sessionId: failStart.sessionId, code: "bad-code" }),
    });
    expect(failDone.status).toBe(400);
    const failBody = JSON.stringify(await failDone.json());
    expect(failBody).toContain("invalid_grant");
    expect(failBody).not.toContain("super-sensitive-value");

    // Disconnecting clears workspace model picks for that provider.
    const disconnect = await admin(`${PATH}/workspace/anthropic`, {
      method: "DELETE",
    });
    expect(disconnect.status).toBe(200);
    expect(await (await admin(`${PATH}/policy`)).json()).toMatchObject({
      workspaceModelId: null,
      workspaceAuxiliaryModelId: null,
    });
  });
});
