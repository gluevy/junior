// How Slack credentials saved in the Toolbox stay safe at the edges: a read
// with a rotated key never brings back a removed record, and Slack ingress
// refuses requests when it cannot confirm the Toolbox signing secret.
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import { createEncryptionKeyring } from "@/chat/encryption/keyring";
import { encryptSecret } from "@/chat/encryption/secret";
import { hydrateToolbox } from "@/toolbox/hydrate";
import {
  deleteToolboxSlack,
  hydrateToolboxSlack,
  hydrateToolboxSlackForIngress,
  readToolboxSlack,
  saveToolboxSlack,
} from "@/toolbox/slack-setup";
import { useAppContext } from "../../fixtures/app-context";
import { toolboxAppInput } from "../../fixtures/toolbox-api";
import { mswServer } from "../../msw/server";

const ADMIN = "admin@example.com";
const TOKEN = "xoxb-good-token";
const SECRET = "0123456789abcdef0123456789abcdef";
const SLACK_KEY = "junior:toolbox:slack";
const NO_SLACK_ENV = {
  SLACK_BOT_TOKEN: undefined,
  SLACK_BOT_USER_TOKEN: undefined,
  SLACK_SIGNING_SECRET: undefined,
};
// Two keys: `new` encrypts, `old` only decrypts, as after a rotation.
const ROTATED_KEYS = {
  JUNIOR_ENCRYPTION_KEYS: [
    `new:${Buffer.alloc(32, 7).toString("base64")}`,
    `old:${Buffer.alloc(32, 9).toString("base64")}`,
  ].join(","),
  JUNIOR_ENCRYPTION_KEY_ID: "new",
};

function slackApp(slackEnv: Record<string, string | undefined> = {}) {
  return () => {
    const input = toolboxAppInput();
    return {
      ...input,
      env: { ...input.env, ...NO_SLACK_ENV, ...ROTATED_KEYS, ...slackEnv },
    };
  };
}

function acceptToken() {
  mswServer.use(
    http.post("https://slack.com/api/auth.test", () =>
      HttpResponse.json({
        ok: true,
        team: "Acme",
        team_id: "T1",
        user: "junior",
        user_id: "U1",
        bot_id: "B1",
      }),
    ),
    http.post("https://slack.com/api/bots.info", () =>
      HttpResponse.json({ ok: true, bot: { app_id: "A1" } }),
    ),
  );
}

describe("Toolbox Slack record under a rotated key", () => {
  const testApp = useAppContext(slackApp());

  /** Store the Slack record as the retired `old` key encrypted it. */
  async function storeWithOldKey(app: ReturnType<typeof testApp>) {
    const oldKeyring = createEncryptionKeyring({
      ...app.config.encryption,
      activeKeyId: "old",
    });
    const record = {
      botToken: TOKEN,
      signingSecret: SECRET,
      savedAtMs: 1,
      savedByEmail: ADMIN,
    };
    await app.state.set(
      SLACK_KEY,
      encryptSecret(app, JSON.stringify(record), SLACK_KEY, oldKeyring),
    );
  }

  it("resaves a stale record with the active key", async () => {
    const app = testApp();
    await storeWithOldKey(app);
    expect(await readToolboxSlack(app)).toMatchObject({ botToken: TOKEN });
    expect(String(await app.state.get(SLACK_KEY))).toMatch(/^jenc:v1:new:/);
  });

  it("does not bring back a record that a Disconnect removed mid-read", async () => {
    const app = testApp();
    await storeWithOldKey(app);
    const state = app.state;
    const get = state.get.bind(state);
    let raced = false;
    // The Admin disconnects right after this read decrypts the old record.
    vi.spyOn(state, "get").mockImplementation(async (key: string) => {
      const value = await get(key);
      if (key === SLACK_KEY && !raced) {
        raced = true;
        await deleteToolboxSlack(app);
      }
      return value;
    });
    expect(await readToolboxSlack(app)).toMatchObject({ botToken: TOKEN });
    expect(raced).toBe(true);
    expect(await get(SLACK_KEY)).toBeNull();
    expect(await readToolboxSlack(app)).toBeUndefined();
  });

  it("skips resaving when the write lock expires before the write", async () => {
    const app = testApp();
    await storeWithOldKey(app);
    const set = vi.spyOn(app.state, "set");
    vi.spyOn(app.state, "extendLock").mockResolvedValue(false);
    expect(await readToolboxSlack(app)).toMatchObject({ botToken: TOKEN });
    // Only the initial setup write ran; the fenced resave aborted cleanly.
    expect(set).not.toHaveBeenCalled();
    expect(String(await app.state.get(SLACK_KEY))).toMatch(/^jenc:v1:old:/);
  });
});

describe("Slack ingress hydration", () => {
  const testApp = useAppContext(slackApp());

  it("refuses requests once the TTL passes and the store fails", async () => {
    const app = testApp();
    acceptToken();
    await saveToolboxSlack(app, {
      botToken: TOKEN,
      signingSecret: SECRET,
      savedByEmail: ADMIN,
    });
    expect(await hydrateToolboxSlackForIngress(app)).toBe(true);

    // Within the TTL the cached secret applies with no store read.
    vi.spyOn(app.state, "get").mockRejectedValue(new Error("store down"));
    expect(await hydrateToolboxSlackForIngress(app)).toBe(true);

    // Past it, the secret may have been removed, so ingress fails closed.
    app.toolbox.slack!.checkedAtMs = 0;
    expect(await hydrateToolboxSlackForIngress(app)).toBe(false);
  });

  it("drops a removed signing secret past TTL even if revision did not move", async () => {
    const app = testApp();
    acceptToken();
    await saveToolboxSlack(app, {
      botToken: TOKEN,
      signingSecret: SECRET,
      savedByEmail: ADMIN,
    });
    expect(app.config.slack.signingSecret).toBe(SECRET);

    // Delete the record directly without bumping the shared Toolbox revision.
    await app.state.delete(SLACK_KEY);
    app.toolbox.slack!.checkedAtMs = 0;
    expect(await hydrateToolboxSlackForIngress(app)).toBe(true);
    expect(app.config.slack.signingSecret).toBeUndefined();
    expect(app.config.slack.botToken).toBeUndefined();
  });

  it("waits for Slack hydration when another Toolbox part fails", async () => {
    const app = testApp();
    acceptToken();
    await saveToolboxSlack(app, {
      botToken: TOKEN,
      signingSecret: SECRET,
      savedByEmail: ADMIN,
    });
    await deleteToolboxSlack(app);
    const state = app.state;
    const get = state.get.bind(state);
    vi.spyOn(state, "get").mockImplementation(async (key: string) => {
      if (key === "junior:toolbox:plugin-env") throw new Error("store down");
      return await get(key);
    });
    await expect(hydrateToolbox(app, { force: true })).rejects.toThrow(
      "store down",
    );
    expect(app.toolbox.slackHydration).toBeUndefined();
    expect(app.config.slack.signingSecret).toBeUndefined();
  });
});

describe("Slack ingress hydration beside an env signing secret", () => {
  const testApp = useAppContext(slackApp({ SLACK_SIGNING_SECRET: "env" }));

  it("keeps verifying with the env secret when the store fails", async () => {
    const app = testApp();
    acceptToken();
    await saveToolboxSlack(app, { botToken: TOKEN, savedByEmail: ADMIN });
    await hydrateToolboxSlack(app, { force: true });
    vi.spyOn(app.state, "get").mockRejectedValue(new Error("store down"));
    app.toolbox.slack!.checkedAtMs = 0;
    expect(await hydrateToolboxSlackForIngress(app)).toBe(true);
    expect(app.config.slack.signingSecret).toBe("env");
  });
});
