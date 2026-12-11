---
title: Stripe Plugin
description: Configure the Stripe CLI to read accounts, Connect, payments, events, and webhooks, and connect the Stripe MCP server from the Toolbox.
type: tutorial
prerequisites:
  - /extend/
related:
  - /concepts/security-and-authority/credentials-and-oauth/
  - /operate/security-hardening/
---

The Stripe plugin lets Slack users ask Junior about Stripe: why an API call failed, whether a connected account can take payments, what happened to a payment, and which webhooks Stripe sends. Junior runs the [Stripe CLI](https://docs.stripe.com/stripe-cli) in the Sandbox.

Stripe also has a remote MCP server. An admin adds it from the Toolbox with the **Stripe** preset. The plugin and the MCP server work alone or together.

## Install

Install the plugin package alongside `@sentry/junior`:

```bash
pnpm add @sentry/junior @sentry/junior-stripe
```

## Runtime setup

Add the package name to the plugin set exported from `plugins.ts`:

```ts title="plugins.ts"
import { defineJuniorPlugins } from "@sentry/junior";

export const plugins = defineJuniorPlugins(["@sentry/junior-stripe"]);
```

The plugin adds the `stripe` binary to the Sandbox snapshot. The install checks the release checksum.

## Config

Set the key in the Toolbox under **Credentials**, or in the deployment environment and redeploy.

### Environment variables

<details class="plugin-config">
<summary><code>STRIPE_RESTRICTED_KEY</code></summary>

Stripe restricted API key that the CLI uses.

- **Define:** Toolbox **Credentials**, or `STRIPE_RESTRICTED_KEY` in the deployment environment
- **Required:** Yes

Create the key in the Stripe Dashboard under **Developers > API keys > Create restricted key**:

- **Mode:** a live key (`rk_live_`) reads live data. A test key (`rk_test_`) reads test data. Junior sees only the key's mode.
- **Permissions:** **Read** for the resources Junior should see, such as Connect, Charges and Refunds, Payment Intents, Checkout Sessions, Events, and Webhook Endpoints. Give no write access.

</details>

## Auth model

- The CLI uses one deployment-level API key, not per-user OAuth.
- Junior keeps the real key on the host. The Sandbox gets `STRIPE_API_KEY=rk_host_managed_credential`.
- Sandbox requests to `api.stripe.com` that send the placeholder get `Authorization: Bearer <key>`. Requests without it, and browser requests, get no credential.
- The key's permissions in Stripe are the limit. The bundled skill also runs only reads.

## Stripe MCP server

The Toolbox **Stripe** preset connects `https://mcp.stripe.com` with a bearer token. Paste a restricted key with read access. Junior uses that one connection for the whole team. Guardian reviews each MCP tool call.

## What users can do

- Ask why a Stripe API call failed, from the error or a Sentry event.
- Check a connected account: charges, payouts, capabilities, and open requirements.
- Look up a payment intent, Checkout Session, refund, dispute, or payout.
- List recent events of a type, and the webhook endpoints with the events that they send.

## Verify

1. Set `STRIPE_RESTRICTED_KEY`.
2. Ask Junior in a channel: `Which Stripe account and mode do you see, and which webhook endpoints are enabled?`
3. Confirm the reply names the account ID, the mode, and each endpoint URL.

## Failure modes

- Key missing: the CLI gets `401`. Set the key in the Toolbox.
- `401 Unauthorized`: the key is invalid or revoked.
- `403` with `permission_error`: the restricted key has no read access to the resource.
- Platform settings, such as the Connect platform profile, and the Dashboard request log are not in the API. Junior says which Dashboard page to check.

## Next step

Review [Credentials & OAuth](/concepts/security-and-authority/credentials-and-oauth/) and [Security Hardening](/operate/security-hardening/).
