import { initSentry } from "@sentry/junior/instrumentation";

initSentry();

const [
  { createApp },
  { exampleDashboardAuthRequired, exampleDashboardMockConversations },
  { plugins },
  { withExampleLivePreview },
] = await Promise.all([
  import("@sentry/junior"),
  import("./dashboard.ts"),
  import("./plugins.ts"),
  import("./live-preview.ts"),
]);

const hasAllowedDomainsEnv = Boolean(
  process.env["JUNIOR_ALLOWED_DOMAINS"]?.trim(),
);
const appOptions: Parameters<typeof createApp>[0] = {
  dashboard: {
    authRequired: exampleDashboardAuthRequired(),
    mockConversations: exampleDashboardMockConversations(),
  },
  plugins,
  configDefaults: {
    "sentry.org": "sentry",
  },
};
if (!hasAllowedDomainsEnv) {
  appOptions.allowedDomains = ["sentry.io"];
}

const { app } = await createApp(appOptions);

export default withExampleLivePreview(app);
