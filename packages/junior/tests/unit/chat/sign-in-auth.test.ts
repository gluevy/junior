import { describe, expect, it } from "vitest";
import { loadConfig } from "@/config";
import { useConfig } from "../../fixtures/config";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();

const BASE_ENV = {
  DATABASE_URL: "postgres://localhost/junior",
  JUNIOR_SECRET: "test-secret-for-config-unit-tests",
};

describe("allowed domains", () => {
  it("reads JUNIOR_ALLOWED_DOMAINS as a JSON array or comma separated values", () => {
    let configured = useConfig(testApp(), {
      signIn: { allowedDomains: '["Sentry.io", "example.com"]' },
    });
    expect(configured.config.trust.allowedDomains).toEqual([
      "sentry.io",
      "example.com",
    ]);

    configured = useConfig(configured, {
      signIn: { allowedDomains: " sentry.io, example.com,SENTRY.io " },
    });
    expect(configured.config.trust.allowedDomains).toEqual([
      "sentry.io",
      "example.com",
    ]);
  });

  it("prefers JUNIOR_ALLOWED_GOOGLE_WORKSPACE_DOMAINS over JUNIOR_ALLOWED_DOMAINS", () => {
    const preferred = loadConfig({
      env: {
        ...BASE_ENV,
        JUNIOR_ALLOWED_DOMAINS: "legacy.example.com",
        JUNIOR_ALLOWED_GOOGLE_WORKSPACE_DOMAINS: "Gluevy.com, example.org",
      },
    });
    expect(preferred.trust.allowedDomains).toEqual([
      "gluevy.com",
      "example.org",
    ]);

    const fallback = loadConfig({
      env: {
        ...BASE_ENV,
        JUNIOR_ALLOWED_DOMAINS: "legacy.example.com",
        JUNIOR_ALLOWED_GOOGLE_WORKSPACE_DOMAINS: "   ",
      },
    });
    expect(fallback.trust.allowedDomains).toEqual(["legacy.example.com"]);

    expect(() =>
      loadConfig({
        env: {
          ...BASE_ENV,
          JUNIOR_ALLOWED_GOOGLE_WORKSPACE_DOMAINS: "[1]",
        },
      }),
    ).toThrow(
      "JUNIOR_ALLOWED_GOOGLE_WORKSPACE_DOMAINS must be a JSON string array",
    );
  });

  it("reads JUNIOR_ADMIN_EMAILS and falls back to KV_URL for Redis", () => {
    const configured = loadConfig({
      env: {
        ...BASE_ENV,
        JUNIOR_ADMIN_EMAILS:
          " Josh@Gluevy.com, admin@gluevy.com, josh@gluevy.com ",
        KV_URL: "rediss://upstash.example.com:6379",
      },
    });
    expect(configured.trust.adminEmails).toEqual([
      "josh@gluevy.com",
      "admin@gluevy.com",
    ]);
    expect(configured.state.redisUrl).toBe("rediss://upstash.example.com:6379");

    const explicitRedis = loadConfig({
      env: {
        ...BASE_ENV,
        KV_URL: "rediss://upstash.example.com:6379",
        REDIS_URL: "redis://explicit.example.com:6379",
      },
    });
    expect(explicitRedis.state.redisUrl).toBe(
      "redis://explicit.example.com:6379",
    );
  });

  it("prefers the createApp option over the env list", () => {
    const configured = useConfig(testApp(), {
      signIn: { allowedDomains: "example.com" },
      trust: { allowedDomains: ["Sentry.io"] },
    });
    expect(configured.config.trust.allowedDomains).toEqual(["sentry.io"]);
  });

  it("does not parse the env list when the createApp option is set", () => {
    const configured = useConfig(testApp(), {
      signIn: { allowedDomains: "[1]" },
      trust: { allowedDomains: ["Sentry.io"] },
    });
    expect(configured.config.trust.allowedDomains).toEqual(["sentry.io"]);
  });

  it("rejects an env list that is not a JSON string array", () => {
    expect(() =>
      useConfig(testApp(), { signIn: { allowedDomains: "[1]" } }),
    ).toThrow("JUNIOR_ALLOWED_DOMAINS must be a JSON string array");
  });
});
