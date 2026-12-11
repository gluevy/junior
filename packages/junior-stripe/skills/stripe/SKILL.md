---
name: stripe
description: Inspect Stripe with the `stripe` CLI. Use when users ask about a Stripe API error, the platform account, Connect connected accounts and their requirements or capabilities, charges, payment intents, Checkout Sessions, refunds, disputes, payouts, events, or webhook endpoints. Do not use it for Stripe code changes in a repository, Laravel Cashier code, or Sentry issues.
---

# Stripe

Use the `stripe` CLI in the Sandbox to read Stripe.

## Run the CLI

- `STRIPE_API_KEY` holds a placeholder. Junior swaps in the real key on requests to `api.stripe.com`. Do not run `stripe login`, pass `--api-key`, or set the key yourself.
- The key's mode decides what you see: a live key reads live data, a test key reads test data. Do not pass `--live`. Check the mode with `stripe get /v1/account` and the `livemode` field of any object.
- Prefer `stripe get <path>` with `-d` parameters, and pipe the JSON through `jq`. Keep only the fields that the answer needs.
- Add `--stripe-account acct_...` to read an object that belongs to a connected account.
- Run `stripe <resource> --help` before a command that you have not used in this Turn.
- With `curl`, send `-u "$STRIPE_API_KEY:"` to `https://api.stripe.com`. A request without it gets no credential.

## Workflow

1. Resolve the target: an object ID from the request, the thread, or a Sentry event. Without an ID, list with a filter, such as `-d email=...` or `-d limit=10`.
2. Pick the most direct read.

| Question                                    | Command                                                                    |
| ------------------------------------------- | -------------------------------------------------------------------------- |
| Which platform account and mode             | `stripe get /v1/account`                                                   |
| Can a connected account take payments       | `stripe get /v1/accounts/acct_...`: `charges_enabled`, `payouts_enabled`, `capabilities`, `requirements` |
| Which connected accounts exist              | `stripe get /v1/accounts -d limit=20`                                      |
| What happened to a payment                  | `stripe get /v1/payment_intents/pi_... --stripe-account acct_...`          |
| Recent events of a type                     | `stripe get /v1/events -d type=account.updated -d limit=10`                |
| Which webhooks exist and what they send     | `stripe get /v1/webhook_endpoints`: `url`, `status`, `enabled_events`      |
| Why a webhook failed                        | `stripe get /v1/events/evt_...`: `pending_webhooks`, then the endpoint     |

3. Report the answer first: the status, the blocking requirement, or the error. Link to the object in the Stripe Dashboard, such as `https://dashboard.stripe.com/connect/accounts/acct_...`, with `/test` after the host for a test object.

## Limits

- The API does not show platform settings, such as the Connect platform profile, or the Dashboard request log. When an error points there, such as `You must complete your platform profile`, say which Dashboard page to check and who must act.
- Junior only reads Stripe. Do not run `post`, `delete`, `trigger`, `listen`, `fixtures`, or a resource `create`, `update`, or `cancel` command, even when the key allows it. Tell the user to make the change in the Dashboard.
- Never print an API key, a webhook signing secret, or full card or bank details.

## Errors

- `401`: the key is missing, wrong, or revoked. Tell the person who manages Junior's credentials. Do not retry.
- `403` with `permission_error`: the restricted key lacks read access to this resource. Name the resource that failed.
- `404` on an object of a connected account: retry once with `--stripe-account acct_...`.
- `429`: wait briefly and retry once.
