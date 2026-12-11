---
name: laravel-cloud
description: Inspect and operate Laravel Cloud with the `cloud` CLI. Use when users ask about Laravel Cloud applications, environments, deployments, build or deploy logs, environment logs, metrics, environment variables, databases, caches, queues, domains, or running a command or tinker on a Cloud environment. Do not use it for GitHub code changes, Vercel deployments, or Sentry issues.
---

# Laravel Cloud

Use the `cloud` CLI in the Sandbox to read and operate Laravel Cloud.

## Run the CLI

- `LARAVEL_CLOUD_TOKEN` holds a placeholder. Junior swaps in the real token on requests to `cloud.laravel.com`. Do not run `cloud auth`, `cloud auth:token`, or set the token yourself.
- Pass `--json` and pipe through `jq`. JSON mode turns off prompts. Keep only the fields the answer needs.
- Run `cloud <command> --help` before a command you have not used in this Turn.
- In a repository with `.cloud/config.json`, commands use its application and organization. Otherwise start with `cloud application:list --json`.
- With `curl`, send `-H "Authorization: Bearer $LARAVEL_CLOUD_TOKEN"` to `https://cloud.laravel.com/api`. A request without that header gets no credential.

## Workflow

1. Resolve the target: application, then environment. Use names or IDs from the request or the thread first. If several match, list them and ask which one.
2. Pick the most direct command.

| Question                              | Command                                                   |
| ------------------------------------- | --------------------------------------------------------- |
| Which apps and environments exist     | `application:list`, `environment:list`                    |
| How an environment is configured      | `environment:get`, `instance:list`                        |
| Recent deploys and their status       | `deployment:list`, `deployment:get`                       |
| Why a deploy failed                   | `deployment:logs`                                         |
| Errors or requests in production      | `environment:logs`                                        |
| CPU, memory, or traffic               | `environment:metrics --period=<1h\|6h\|24h\|7d>`          |
| Which variables are set               | `environment:variables --json` (values stay masked)       |
| Databases, caches, buckets            | `database-cluster:list`, `cache:list`, `bucket:list`      |
| Failed jobs                           | `managed-queue:failed-jobs`                               |
| Output of a one-off command           | `command:list`, `command:get`                             |

3. Report the answer first: status, the failing step, the error line, or the value. Link to the Cloud dashboard when the output has a URL. Do not dump raw JSON.

## Changes

- A write changes real infrastructure. Run one only when the user asks for that exact change and names the environment.
- Never pass `--show-sensitive`. Never print a variable value, a secret, or a password.
- Before a write to a production environment, say what will change and ask for confirmation.
- `environment:delete`, `application:delete`, database deletes, and `environment:stop` need `--force` in the Sandbox. Do not run them. Tell the user to do it in Cloud.
- `deploy`, `command:run`, and `tinker --code` run against the live environment. Prefer a staging environment when the user does not name one.

## Errors

- `401`: the deployment token is missing, expired, or revoked. Tell the person who manages Junior's credentials. Do not retry.
- `403`: the token's scope does not cover this endpoint or environment. Name the command that failed. Do not guess at the missing permission.
- `429`: wait briefly and retry once.
