// Slack app setup: the manifest, the encrypted credentials, and how they
// reach `app.config.slack` and the Slack adapter.
import { readFileSync } from "node:fs";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import * as z from "zod";
import {
  buildSlackAppManifest,
  buildSlackAppSetup,
  slackBotDisplayName,
} from "@/toolbox/slack-manifest";
import {
  checkSlackConnection,
  deleteToolboxSlack,
  hydrateToolboxSlack,
  readToolboxSlack,
  saveToolboxSlack,
} from "@/toolbox/slack-setup";
import { useAppContext } from "../../fixtures/app-context";
import { toolboxAppInput } from "../../fixtures/toolbox-api";
import { mswServer } from "../../msw/server";

const ADMIN = "admin@example.com";
const TOKEN = "xoxb-good-token";
const SECRET = "0123456789abcdef0123456789abcdef";
const NO_SLACK_ENV = {
  SLACK_BOT_TOKEN: undefined,
  SLACK_BOT_USER_TOKEN: undefined,
  SLACK_SIGNING_SECRET: undefined,
};

/** A Toolbox test app whose deployment env sets `slackEnv`. */
function slackApp(slackEnv: Record<string, string | undefined> = {}) {
  return () => {
    const input = toolboxAppInput();
    return { ...input, env: { ...input.env, ...NO_SLACK_ENV, ...slackEnv } };
  };
}

/** Answer `auth.test` for each token, and `bots.info` with an app id. */
function slackAuth(teams: Record<string, { team: string; user: string }>) {
  const seen: string[] = [];
  mswServer.use(
    http.post("https://slack.com/api/auth.test", ({ request }) => {
      const token = (request.headers.get("authorization") ?? "").replace(
        /^Bearer /,
        "",
      );
      seen.push(token);
      const match = teams[token];
      if (!match)
        return HttpResponse.json({ ok: false, error: "invalid_auth" });
      return HttpResponse.json({
        ok: true,
        team: match.team,
        team_id: `T-${match.team}`,
        user: match.user,
        user_id: `U-${match.user}`,
        bot_id: `B-${match.user}`,
      });
    }),
    http.post("https://slack.com/api/bots.info", () =>
      HttpResponse.json({ ok: true, bot: { app_id: "A123" } }),
    ),
  );
  return seen;
}

const manifestFileSchema = z.object({
  features: z.object({
    app_home: z.record(z.string(), z.boolean()),
    bot_user: z.object({ always_online: z.boolean() }),
  }),
  oauth_config: z.object({
    scopes: z.object({ bot: z.array(z.string()) }),
  }),
  settings: z.object({
    event_subscriptions: z.object({ bot_events: z.array(z.string()) }),
    interactivity: z.object({ is_enabled: z.boolean() }),
    socket_mode_enabled: z.boolean(),
  }),
});

describe("buildSlackAppManifest", () => {
  it("matches the scopes, events, and features of slack-manifest.yml", () => {
    const file = manifestFileSchema.parse(
      parseYaml(readFileSync("slack-manifest.yml", "utf8")),
    );
    const built = buildSlackAppManifest({
      origin: "https://junior.example.com",
      botName: "junior",
    });
    expect(built.oauth_config.scopes.bot).toEqual(file.oauth_config.scopes.bot);
    expect(built.settings.event_subscriptions.bot_events).toEqual(
      file.settings.event_subscriptions.bot_events,
    );
    expect(built.features.app_home).toEqual(file.features.app_home);
    expect(built.features.bot_user.always_online).toBe(
      file.features.bot_user.always_online,
    );
    expect(built.settings.interactivity.is_enabled).toBe(
      file.settings.interactivity.is_enabled,
    );
    expect(built.settings.socket_mode_enabled).toBe(
      file.settings.socket_mode_enabled,
    );
  });

  it("fills in this deployment's URLs and bot name", () => {
    const setup = buildSlackAppSetup({
      origin: "https://junior.example.com/",
      botName: "helper",
      botDisplayName: "helper-bot",
    });
    const manifest = JSON.parse(setup.manifestJson);
    expect(manifest).toMatchObject({
      display_information: { name: "helper" },
      features: {
        bot_user: { display_name: "helper-bot" },
        unfurl_domains: ["junior.example.com"],
      },
      settings: {
        event_subscriptions: {
          request_url: "https://junior.example.com/api/webhooks/slack",
        },
        interactivity: {
          request_url: "https://junior.example.com/api/webhooks/slack",
        },
      },
    });
    expect(parseYaml(setup.manifestYaml)).toEqual(manifest);
    expect(setup.webhookUrl).toBe(
      "https://junior.example.com/api/webhooks/slack",
    );
    expect(setup.baseUrlReady).toBe(true);
    const url = new URL(setup.createAppUrl ?? "");
    expect(url.origin + url.pathname).toBe("https://api.slack.com/apps");
    expect(url.searchParams.get("new_app")).toBe("1");
    expect(JSON.parse(url.searchParams.get("manifest_json") ?? "")).toEqual(
      manifest,
    );
    expect(setup.createAppUrl?.length).toBeLessThan(4000);
  });

  it("offers no create link or unfurl domain for a local origin", () => {
    for (const origin of [
      "http://localhost:3000",
      "https://127.0.0.1",
      "https://10.0.0.5",
      "https://172.20.1.1",
      "https://192.168.1.1",
      "https://192.0.2.1",
      "https://198.51.100.1",
      "https://203.0.113.1",
      "https://169.254.169.254",
      "https://0.0.0.0",
      "https://[::1]",
      "https://[::ffff:192.0.2.1]",
      "https://[2001:db8::1]",
      "https://[3fff::1]",
      "https://[fd00::1]",
      "https://[fe80::1]",
      "https://junior.local",
      "https://junior.internal",
      "https://junior",
    ]) {
      const setup = buildSlackAppSetup({ origin, botName: "junior" });
      expect(setup.baseUrlReady).toBe(false);
      expect(setup.createAppUrl).toBeUndefined();
      expect(JSON.parse(setup.manifestJson).features).not.toHaveProperty(
        "unfurl_domains",
      );
    }
  });
});

describe("Slack manifest hardening", () => {
  it("names no unfurl domain for a public IP or an invalid hostname", () => {
    for (const origin of ["https://1.1.1.1", "https://[2606:4700::1111]"]) {
      const setup = buildSlackAppSetup({ origin, botName: "junior" });
      expect(setup.baseUrlReady).toBe(true);
      expect(JSON.parse(setup.manifestJson).features).not.toHaveProperty(
        "unfurl_domains",
      );
    }
    for (const origin of [
      "https://-bad.example.com",
      "https://bad-.example.com",
      "https://junior.example.c0m",
      "https://under_score.example.com",
    ]) {
      const manifest = buildSlackAppManifest({ origin, botName: "junior" });
      expect(manifest.features.unfurl_domains).toBeUndefined();
    }
    expect(
      buildSlackAppManifest({
        origin: "https://Junior.Example.COM.",
        botName: "junior",
      }).features.unfurl_domains,
    ).toEqual(["junior.example.com"]);
  });

  it("keeps the bot display name to what Slack accepts", () => {
    expect(slackBotDisplayName("Helper Bot!")).toBe("helper-bot");
    expect(slackBotDisplayName("  junior.dev_1 ")).toBe("junior.dev_1");
    for (const reserved of ["Slackbot", "here", "@channel", "everyone"]) {
      expect(slackBotDisplayName(reserved)).toBe("bot");
    }
    expect(slackBotDisplayName("!!!")).toBe("bot");
    expect(slackBotDisplayName("a".repeat(120))).toHaveLength(80);
    expect(
      buildSlackAppManifest({
        origin: "https://junior.example.com",
        botName: "junior",
        botDisplayName: "slackbot",
      }).features.bot_user.display_name,
    ).toBe("bot");
  });
});

describe("Toolbox Slack credentials", () => {
  const testApp = useAppContext(slackApp());

  it("checks the token, saves it encrypted, and hydrates the config", async () => {
    const app = testApp();
    const seen = slackAuth({ [TOKEN]: { team: "Acme", user: "junior" } });
    const saved = await saveToolboxSlack(app, {
      botToken: ` ${TOKEN} `,
      signingSecret: SECRET,
      savedByEmail: ADMIN,
    });
    expect(seen).toEqual([TOKEN]);
    expect(saved).toMatchObject({
      teamId: "T-Acme",
      teamName: "Acme",
      botUserId: "U-junior",
      botName: "junior",
      appId: "A123",
    });
    const raw = JSON.stringify(await app.state.get("junior:toolbox:slack"));
    expect(raw).not.toContain(TOKEN);
    expect(raw).not.toContain(SECRET);
    expect(app.config.slack.botToken).toBe(TOKEN);
    expect(app.config.slack.signingSecret).toBe(SECRET);
  });

  it("rejects a token that is not a bot token or that Slack rejects", async () => {
    const app = testApp();
    slackAuth({});
    await expect(
      saveToolboxSlack(app, {
        botToken: "xoxp-user-token",
        signingSecret: SECRET,
        savedByEmail: ADMIN,
      }),
    ).rejects.toThrow("must start with xoxb-");
    await expect(
      saveToolboxSlack(app, {
        botToken: "xoxb-revoked",
        signingSecret: SECRET,
        savedByEmail: ADMIN,
      }),
    ).rejects.toThrow("Slack rejected the bot token (invalid_auth)");
    await expect(
      saveToolboxSlack(app, { signingSecret: SECRET, savedByEmail: ADMIN }),
    ).rejects.toThrow("Enter the bot token too.");
    expect(await readToolboxSlack(app)).toBeUndefined();
    expect(app.config.slack.botToken).toBeUndefined();
  });

  it("shows fixed messages for Slack errors, never Slack's own text", async () => {
    const app = testApp();
    mswServer.use(
      http.post("https://slack.com/api/auth.test", () =>
        HttpResponse.json({ ok: false, error: "<b>surprise</b>" }),
      ),
    );
    const failure = saveToolboxSlack(app, {
      botToken: TOKEN,
      signingSecret: SECRET,
      savedByEmail: ADMIN,
    });
    await expect(failure).rejects.toMatchObject({
      message: "Slack could not check the bot token. Try again.",
      status: 502,
    });
    mswServer.use(
      http.post("https://slack.com/api/auth.test", () =>
        HttpResponse.json({ ok: false, error: "token_revoked" }),
      ),
    );
    await expect(
      saveToolboxSlack(app, {
        botToken: TOKEN,
        signingSecret: SECRET,
        savedByEmail: ADMIN,
      }),
    ).rejects.toMatchObject({
      message: expect.stringContaining("Reinstall the app"),
      status: 400,
    });
  });

  it("refuses a Slack response larger than its byte cap", async () => {
    const app = testApp();
    mswServer.use(
      http.post("https://slack.com/api/auth.test", () =>
        HttpResponse.json({ ok: true, padding: "x".repeat(70 * 1024) }),
      ),
    );
    await expect(
      saveToolboxSlack(app, {
        botToken: TOKEN,
        signingSecret: SECRET,
        savedByEmail: ADMIN,
      }),
    ).rejects.toThrow("Slack returned an unexpected response.");
    expect(await readToolboxSlack(app)).toBeUndefined();
  });

  it("updates one field and keeps the other", async () => {
    const app = testApp();
    slackAuth({ [TOKEN]: { team: "Acme", user: "junior" } });
    await saveToolboxSlack(app, {
      botToken: TOKEN,
      signingSecret: SECRET,
      savedByEmail: ADMIN,
    });
    await saveToolboxSlack(app, {
      signingSecret: "new-secret",
      savedByEmail: ADMIN,
    });
    expect(await readToolboxSlack(app)).toMatchObject({
      botToken: TOKEN,
      signingSecret: "new-secret",
      teamName: "Acme",
    });
    expect(app.config.slack.signingSecret).toBe("new-secret");
  });

  it("rebuilds the Slack adapter when the credentials change", async () => {
    const app = testApp();
    slackAuth({
      [TOKEN]: { team: "Acme", user: "junior" },
      "xoxb-rotated": { team: "Acme", user: "junior" },
    });
    expect(() => app.slackAdapter()).toThrow("SLACK_SIGNING_SECRET");
    await saveToolboxSlack(app, {
      botToken: TOKEN,
      signingSecret: SECRET,
      savedByEmail: ADMIN,
    });
    const first = app.slackAdapter();
    expect(app.slackAdapter()).toBe(first);
    await saveToolboxSlack(app, {
      botToken: "xoxb-rotated",
      savedByEmail: ADMIN,
    });
    expect(app.slackAdapter()).not.toBe(first);
  });

  it("restores the deployment values when the credentials are removed", async () => {
    const app = testApp();
    slackAuth({ [TOKEN]: { team: "Acme", user: "junior" } });
    await saveToolboxSlack(app, {
      botToken: TOKEN,
      signingSecret: SECRET,
      savedByEmail: ADMIN,
    });
    await deleteToolboxSlack(app);
    expect(await readToolboxSlack(app)).toBeUndefined();
    expect(app.config.slack.botToken).toBeUndefined();
    expect(app.config.slack.signingSecret).toBeUndefined();
    expect(await checkSlackConnection(app)).toEqual({
      ok: false,
      error: "No Slack bot token is set.",
    });
  });
});

describe("Toolbox Slack credentials beside deployment env", () => {
  const envApp = useAppContext(
    slackApp({ SLACK_BOT_TOKEN: "xoxb-env", SLACK_SIGNING_SECRET: "env" }),
  );

  it("keeps the env values and checks the env token", async () => {
    const app = envApp();
    const seen = slackAuth({ "xoxb-env": { team: "Env", user: "bot" } });
    await expect(
      saveToolboxSlack(app, {
        botToken: TOKEN,
        signingSecret: SECRET,
        savedByEmail: ADMIN,
      }),
    ).rejects.toMatchObject({ status: 409 });
    await hydrateToolboxSlack(app, { force: true });
    expect(app.config.slack.botToken).toBe("xoxb-env");
    expect(await checkSlackConnection(app)).toMatchObject({
      ok: true,
      teamName: "Env",
      botName: "bot",
    });
    expect(seen).toEqual(["xoxb-env"]);
  });
});

describe("Toolbox Slack credentials beside one env value", () => {
  const partialApp = useAppContext(slackApp({ SLACK_SIGNING_SECRET: "env" }));

  it("saves only the bot token when env sets the signing secret", async () => {
    const app = partialApp();
    const seen = slackAuth({ [TOKEN]: { team: "Acme", user: "junior" } });
    await saveToolboxSlack(app, { botToken: TOKEN, savedByEmail: ADMIN });
    expect(seen).toEqual([TOKEN]);
    const stored = await readToolboxSlack(app);
    expect(stored).toMatchObject({ botToken: TOKEN, teamName: "Acme" });
    expect(stored).not.toHaveProperty("signingSecret");
    expect(app.config.slack.signingSecret).toBe("env");
    expect(app.config.slack.botToken).toBe(TOKEN);

    // A secret entered for the env-owned field is never saved.
    await saveToolboxSlack(app, {
      botToken: TOKEN,
      signingSecret: SECRET,
      savedByEmail: ADMIN,
    });
    expect(await readToolboxSlack(app)).not.toHaveProperty("signingSecret");
    expect(app.config.slack.signingSecret).toBe("env");
    await expect(
      saveToolboxSlack(app, { signingSecret: SECRET, savedByEmail: ADMIN }),
    ).rejects.toThrow("Enter the bot token.");
  });

  it("fills only the field that the env leaves unset", async () => {
    const app = partialApp();
    slackAuth({ [TOKEN]: { team: "Acme", user: "junior" } });
    await saveToolboxSlack(app, {
      botToken: TOKEN,
      signingSecret: SECRET,
      savedByEmail: ADMIN,
    });
    expect(app.config.slack.signingSecret).toBe("env");
    expect(app.config.slack.botToken).toBe(TOKEN);
    await deleteToolboxSlack(app);
    expect(app.config.slack.signingSecret).toBe("env");
    expect(app.config.slack.botToken).toBeUndefined();
  });
});

describe("Toolbox Slack credentials beside an env bot token", () => {
  const partialApp = useAppContext(slackApp({ SLACK_BOT_TOKEN: "xoxb-env" }));

  it("saves only the signing secret and checks the env token", async () => {
    const app = partialApp();
    const seen = slackAuth({
      "xoxb-env": { team: "Env", user: "bot" },
      [TOKEN]: { team: "Acme", user: "junior" },
    });
    const saved = await saveToolboxSlack(app, {
      signingSecret: SECRET,
      savedByEmail: ADMIN,
    });
    expect(saved.verifiedIdentity?.appId).toBe("A123");
    // A token entered beside it would never apply, so it is not checked.
    await saveToolboxSlack(app, {
      botToken: TOKEN,
      signingSecret: SECRET,
      savedByEmail: ADMIN,
    });
    expect(seen).toEqual(["xoxb-env", "xoxb-env"]);
    const stored = await readToolboxSlack(app);
    expect(stored).toMatchObject({ signingSecret: SECRET });
    expect(stored).not.toHaveProperty("botToken");
    expect(stored).not.toHaveProperty("teamId");
    expect(app.config.slack.botToken).toBe("xoxb-env");
    expect(app.config.slack.signingSecret).toBe(SECRET);
  });

  it("refuses a save when the env token fails its check", async () => {
    const app = partialApp();
    slackAuth({});
    await expect(
      saveToolboxSlack(app, { signingSecret: SECRET, savedByEmail: ADMIN }),
    ).rejects.toThrow("Slack rejected the bot token (invalid_auth)");
    expect(await readToolboxSlack(app)).toBeUndefined();
  });

  it("ignores inherited Object properties in Slack error codes", async () => {
    const app = partialApp();
    mswServer.use(
      http.post("https://slack.com/api/auth.test", () =>
        HttpResponse.json({ ok: false, error: "constructor" }),
      ),
    );
    await expect(
      saveToolboxSlack(app, { signingSecret: SECRET, savedByEmail: ADMIN }),
    ).rejects.toMatchObject({
      message: "Slack could not check the bot token. Try again.",
      status: 502,
    });
  });
});
