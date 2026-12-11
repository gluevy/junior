# junior

**Junior is moving quickly. If you're interested in using it, we'd love to hear your feedback.**

Junior is a Slack bot runtime powered by Hono.

Use it to investigate issues, summarize context, and take action from Slack with connected tools.

## Deploy

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fgluevy%2Fjunior&root-directory=apps%2Fexample&project-name=junior&repository-name=junior&env=JUNIOR_ALLOWED_GOOGLE_WORKSPACE_DOMAINS%2CJUNIOR_ADMIN_EMAILS%2CJUNIOR_SECRET%2CCRON_SECRET%2CGOOGLE_CLIENT_ID%2CGOOGLE_CLIENT_SECRET%2CVERCEL_SANDBOX_KEEPALIVE_MS&envDefaults=%7B%22VERCEL_SANDBOX_KEEPALIVE_MS%22%3A%22900000%22%7D&envDescription=Google%20Workspace%20email%20domains%2C%20initial%20admin%20email%2C%20two%20random%20secrets%2C%20and%20Google%20OAuth%20client%20for%20sign-in.&envLink=https%3A%2F%2Fjunior.sentry.dev%2Fstart-here%2Fdeploy-to-vercel%2F%23deploy-with-one-click&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22neon%22%2C%22productSlug%22%3A%22neon%22%2C%22protocol%22%3A%22storage%22%7D%2C%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22upstash%22%2C%22productSlug%22%3A%22upstash-kv%22%2C%22protocol%22%3A%22storage%22%7D%2C%7B%22type%22%3A%22blob%22%2C%22access%22%3A%22private%22%7D%5D&integration-ids=oac_5lUsiANun1DEzgLg0NZx5Es3&skippable-integrations=1)

The button deploys `apps/example` with Postgres, Redis, and Blob storage.
[Deploy with one click](https://junior.sentry.dev/start-here/deploy-to-vercel/#deploy-with-one-click)
lists the values that it asks for and the steps after the first deploy.

## Documentation

Canonical docs live at **https://junior.sentry.dev/**.

Start here:

- [Quickstart](https://junior.sentry.dev/start-here/quickstart/)
- [Slack App Setup](https://junior.sentry.dev/start-here/slack-app-setup/)
- [Deploy on Vercel](https://junior.sentry.dev/start-here/deploy-to-vercel/)
- [Plugin setup](https://junior.sentry.dev/extend/)
- [Contributing](https://junior.sentry.dev/contribute/development/)

## Packages

| Package                        | Purpose                                                                      |
| ------------------------------ | ---------------------------------------------------------------------------- |
| `@sentry/junior`               | Core agent, Slack, and ACP runtime                                           |
| `@sentry/junior-plugin-api`    | Lightweight plugin API types and helpers                                     |
| `@sentry/junior-agent-browser` | Agent Browser plugin package for browser automation                          |
| `@sentry/junior-amplitude`     | Read-only Amplitude product analytics through Amplitude's hosted MCP server  |
| `@sentry/junior-cloudflare`    | Cloudflare plugin package for production operations                          |
| `@sentry/junior-dashboard`     | Authenticated dashboard package for Junior runtime diagnostics               |
| `@sentry/junior-datadog`       | Datadog plugin package for observability workflows through Datadog's Pup CLI |
| `@sentry/junior-excalidraw`    | Excalidraw+ diagrams, charts, boards, and slides through Excalidraw+'s MCP   |
| `@sentry/junior-figma`         | Read-only Figma frame, layout, and style lookups for design work             |
| `@sentry/junior-tts`           | Gemini narration through Vercel AI Gateway with a reusable voice preset      |
| `@sentry/junior-github`        | GitHub plugin package for issue workflows                                    |
| `@sentry/junior-google`        | Google Workspace plugin package for calendar, Docs, Sheets, Slides as Junior |
| `@sentry/junior-hex`           | Hex plugin package for data warehouse query workflows                        |
| `@sentry/junior-laravel-cloud` | Laravel Cloud deployments, logs, and environments through the Cloud CLI     |
| `@sentry/junior-linear`        | Linear plugin package for issue workflows                                    |
| `@sentry/junior-notion`        | Notion plugin package for page search workflows                              |
| `@sentry/junior-octolens`      | Octolens plugin package for social-listening workflows                       |
| `@sentry/junior-pagerduty`     | Read-only PagerDuty on-call, schedule, and incident lookups                  |
| `@sentry/junior-restream`      | Restream events, chat, analytics, and recordings through Restream's MCP      |
| `@sentry/junior-maintenance`   | Maintenance plugin package for updating and improving Junior apps            |
| `@sentry/junior-sentry`        | Sentry investigations and issue events                                       |
| `@sentry/junior-stripe`        | Stripe accounts, Connect, events, and webhooks through the Stripe CLI        |
| `@sentry/junior-vercel`        | Vercel plugin package for deployment monitoring and log investigations       |
| `@sentry/junior-vimeo`         | Private Vimeo uploads, file and thumbnail updates, and processing status     |
| `@sentry/junior-xdotcom`       | Read-only X post search, post lookup, and user timelines                     |
