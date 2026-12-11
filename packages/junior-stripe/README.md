# @sentry/junior-stripe

Stripe accounts, Connect, payments, events, and webhooks for Junior through
the Stripe CLI.

```bash
pnpm add @sentry/junior @sentry/junior-stripe
```

```ts
import { defineJuniorPlugins } from "@sentry/junior";

export const plugins = defineJuniorPlugins(["@sentry/junior-stripe"]);
```

Setup and configuration: https://junior.sentry.dev/extend/stripe-plugin/
