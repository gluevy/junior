import { describe, expect, it } from "vitest";
import type { User } from "@sentry/junior-plugin-api";
import { createEncryptedState } from "@/chat/encryption/state";
import { saveSubscriptionCredential } from "@/chat/pi/subscription-auth";
import { startAnthropicWebAuth } from "@/chat/pi/subscription-web-oauth";
import { useAppContext } from "../../fixtures/app-context";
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
  allowPersonalSubscriptions: boolean;
  fallbackToGateway: boolean;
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
    expect(
      (await member(`${PATH}/policy/legacy/anthropic`, { method: "DELETE" }))
        .status,
    ).toBe(403);
  });

  it("lists and removes legacy shared credentials", async () => {
    const app = testApp();
    await createEncryptedState(app, app.state).set(
      "junior:model-auth:openai-codex",
      {
        type: "oauth",
        access: "legacy",
        refresh: "legacy-refresh",
        expires: Date.now() + 3_600_000,
      },
    );
    const admin = createToolboxApi(app, TOOLBOX_ADMIN);

    const before = await (await admin(`${PATH}/policy`)).json();
    expect(before).toMatchObject({
      allowPersonalSubscriptions: true,
      fallbackToGateway: true,
      defaultModelId: app.config.bot.modelId,
      legacySharedProviders: ["openai-codex"],
    });

    const removed = await admin(`${PATH}/policy/legacy/openai-codex`, {
      method: "DELETE",
    });
    expect(await removed.json()).toMatchObject({ legacySharedProviders: [] });
  });

  it("saves the policy", async () => {
    await setPolicy({
      allowPersonalSubscriptions: true,
      fallbackToGateway: false,
    });

    const member = await createToolboxApi(testApp(), TOOLBOX_MEMBER)(PATH);
    expect(await member.json()).toMatchObject({
      policy: { allowPersonalSubscriptions: true, fallbackToGateway: false },
    });
  });
});
