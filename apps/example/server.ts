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

// Allowed domains come from `JUNIOR_ALLOWED_DOMAINS`. The example sets no
// org defaults, so each deployment trusts only the domains that it names.
const { app } = await createApp({
  dashboard: {
    authRequired: exampleDashboardAuthRequired(),
    mockConversations: exampleDashboardMockConversations(),
  },
  plugins,
});

export default withExampleLivePreview(app);
