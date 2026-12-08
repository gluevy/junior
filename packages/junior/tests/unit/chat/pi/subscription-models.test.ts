import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  GATEWAY_PROVIDER,
  isSubscriptionModelId,
  resolveGatewayModel,
} from "@/chat/pi/gateway-models";
import {
  listSubscriptionAuthStatus,
  resolveSubscriptionApiKey,
  saveSubscriptionCredential,
} from "@/chat/pi/subscription-auth";
import { readBotEnv } from "@/config/bot";

describe("direct OAuth subscription model resolution", () => {
  const tempDirs: string[] = [];
  const originalAuthFile = process.env["JUNIOR_MODEL_AUTH_FILE"];
  const originalAnthropicToken = process.env["JUNIOR_ANTHROPIC_OAUTH_TOKEN"];

  afterEach(() => {
    if (originalAuthFile === undefined) {
      delete process.env["JUNIOR_MODEL_AUTH_FILE"];
    } else {
      process.env["JUNIOR_MODEL_AUTH_FILE"] = originalAuthFile;
    }
    if (originalAnthropicToken === undefined) {
      delete process.env["JUNIOR_ANTHROPIC_OAUTH_TOKEN"];
    } else {
      process.env["JUNIOR_ANTHROPIC_OAUTH_TOKEN"] = originalAnthropicToken;
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves anthropic subscription models directly", () => {
    const model = resolveGatewayModel("anthropic:claude-opus-5-5");
    expect(model.provider).toBe("anthropic");
    expect(model.api).toBe("anthropic-messages");
    expect(model.id).toBe("claude-opus-5-5");
    expect(model.baseUrl).toBe("https://api.anthropic.com");
    expect(isSubscriptionModelId("anthropic:claude-opus-5-5")).toBe(true);
  });

  it("resolves openai-codex subscription models directly", () => {
    const model = resolveGatewayModel("openai-codex:gpt-6.1-sol");
    expect(model.provider).toBe("openai-codex");
    expect(model.api).toBe("openai-codex-responses");
    expect(model.id).toBe("gpt-6.1-sol");
    expect(model.baseUrl).toBe("https://chatgpt.com/backend-api");
    expect(isSubscriptionModelId("openai-codex:gpt-6.1-sol")).toBe(true);
  });

  it("keeps vercel-ai-gateway resolution unchanged for slash ids", () => {
    const model = resolveGatewayModel("anthropic/claude-opus-5.5");
    expect(model.provider).toBe(GATEWAY_PROVIDER);
    expect(model.api).toBe("anthropic-messages");
    expect(model.compat).toMatchObject({ sendSessionAffinityHeaders: true });
    expect(isSubscriptionModelId("anthropic/claude-opus-5.5")).toBe(false);
  });

  it("does not inherit a subscription AI_MODEL into AI_FAST_MODEL", () => {
    const bot = readBotEnv({ AI_MODEL: "openai-codex:gpt-6.1-sol" });
    expect(bot.modelId).toBe("openai-codex:gpt-6.1-sol");
    expect(bot.fastModelId).toBeUndefined();
  });

  it("reads and persists subscription OAuth credentials via local file fallback", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "junior-model-auth-"));
    tempDirs.push(dir);
    const modelAuthFile = path.join(dir, "model-auth.json");

    await saveSubscriptionCredential(
      undefined,
      "anthropic",
      {
        type: "oauth",
        access: "sk-ant-oat-test-token",
        refresh: "refresh-token",
        expires: Date.now() + 3_600_000,
      },
      { modelAuthFile },
    );

    const token = await resolveSubscriptionApiKey(undefined, "anthropic", {
      modelAuthFile,
    });
    expect(token).toBe("sk-ant-oat-test-token");

    const statuses = await listSubscriptionAuthStatus(undefined, {
      modelAuthFile,
    });
    const anthropic = statuses.find((item) => item.provider === "anthropic");
    expect(anthropic?.source).toBe("file");
    expect(anthropic?.expired).toBe(false);
  });

  it("resolves openai-codex OAuth credentials through bundled pi-ai loaders", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "junior-model-auth-"));
    tempDirs.push(dir);
    const modelAuthFile = path.join(dir, "model-auth.json");

    await saveSubscriptionCredential(
      undefined,
      "openai-codex",
      {
        type: "oauth",
        access: "codex-test-access-token",
        refresh: "codex-refresh-token",
        expires: Date.now() + 3_600_000,
        accountId: "acct_test",
      },
      { modelAuthFile },
    );

    const token = await resolveSubscriptionApiKey(undefined, "openai-codex", {
      modelAuthFile,
    });
    expect(token).toBe("codex-test-access-token");
  });
});
