import { defineJuniorPlugins } from "@sentry/junior/plugins";
import { githubPlugin } from "@sentry/junior-github";
import { googlePlugin } from "@sentry/junior-google";
import { hexPlugin } from "@sentry/junior-hex";
import { linearPlugin } from "@sentry/junior-linear";
import { notionPlugin } from "@sentry/junior-notion";
import { sentryPlugin } from "@sentry/junior-sentry";
import { vercelPlugin } from "@sentry/junior-vercel";
import { configuredTrial } from "./shrapnel/plugin.ts";

export const plugins = defineJuniorPlugins([
  "@sentry/junior-agent-browser",
  "@sentry/junior-amplitude",
  "@sentry/junior-datadog",
  githubPlugin({
    botNameEnv: "GITHUB_APP_BOT_NAME",
    botEmailEnv: "GITHUB_APP_BOT_EMAIL",
  }),
  googlePlugin(),
  hexPlugin(),
  "@sentry/junior-laravel-cloud",
  linearPlugin(),
  notionPlugin(),
  sentryPlugin(),
  ...configuredTrial(),
  "@sentry/junior-stripe",
  vercelPlugin(),
]);
