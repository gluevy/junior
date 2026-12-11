---
title: Laravel Cloud Plugin
description: Configure the Laravel Cloud CLI for deployments, logs, environments, and commands, and connect the Laravel Cloud MCP server from the Toolbox.
type: tutorial
prerequisites:
  - /extend/
related:
  - /concepts/security-and-authority/credentials-and-oauth/
  - /operate/security-hardening/
---

The Laravel Cloud plugin lets Slack users ask Junior about Laravel Cloud applications: deploy status, why a deploy failed, environment logs and metrics, variables, and resources. Junior runs the [Laravel Cloud CLI](https://cloud.laravel.com/docs/api/cli) in the Sandbox.

Laravel Cloud also has a remote MCP server. An admin adds it from the Toolbox with the **Laravel Cloud** preset. The plugin and the MCP server work alone or together.

## Install

Install the plugin package alongside `@sentry/junior`:

```bash
pnpm add @sentry/junior @sentry/junior-laravel-cloud
```

## Runtime setup

Add the package name to the plugin set exported from `plugins.ts`:

```ts title="plugins.ts"
import { defineJuniorPlugins } from "@sentry/junior";

export const plugins = defineJuniorPlugins(["@sentry/junior-laravel-cloud"]);
```

The plugin adds `@laravel/cloud-cli` to the Sandbox snapshot.

## Config

Set the token in the Toolbox under **Credentials**, or in the deployment environment and redeploy.

### Environment variables

<details class="plugin-config">
<summary><code>LARAVEL_CLOUD_API_TOKEN</code></summary>

Laravel Cloud API token that the CLI uses.

- **Define:** Toolbox **Credentials**, or `LARAVEL_CLOUD_API_TOKEN` in the deployment environment
- **Required:** Yes

Create the token in Cloud under **Organization settings > API tokens**. A new token has full access to the organization. Scope it down:

- **Permissions:** read applications, environments, deployments, logs, metrics, and commands. Add deploy or command permissions only where Junior should make changes.
- **Resource scoping:** limit writes to the environments Junior may change, such as staging.

</details>

## Auth model

- The CLI uses one deployment-level API token, not per-user OAuth.
- Junior keeps the real token on the host. The Sandbox gets `LARAVEL_CLOUD_TOKEN=host_managed_credential`.
- Sandbox requests to `cloud.laravel.com` that send the placeholder get `Authorization: Bearer <token>`. Requests without it, and browser requests, get no credential.
- The token's scope in Cloud is the limit. The bundled skill also asks before a production write and does not run deletes.

## Laravel Cloud MCP server

The Toolbox **Laravel Cloud** preset connects `https://cloud.laravel.com/mcp` with OAuth. The admin who clicks **Save & Connect** picks an access level for each Cloud organization: **Read only**, **Read and write**, or **Full access**. Junior uses that one connection for the whole team. Guardian reviews each MCP tool call.

To keep every MCP connection read-only, enable **Settings > API and MCP > Read-only connections** in the Cloud organization.

## What users can do

- Ask which deploy is live and whether the last one passed.
- Ask why a deploy failed and get the failing build or deploy step.
- Read environment logs and metrics for a time window.
- List variables (values stay masked), databases, caches, buckets, and failed jobs.
- Deploy, or run a command, on an environment that the token allows.

## Verify

1. Set `LARAVEL_CLOUD_API_TOKEN`.
2. Ask Junior in a channel: `What was the last Laravel Cloud deploy for <app> production, and did it pass?`
3. Confirm the reply names the deployment, its status, and its commit.

## Failure modes

- Token missing: the CLI gets `401`. Set the token in the Toolbox.
- `401 Unauthorized`: the token is invalid, expired, or revoked.
- `403 Forbidden`: the token's permissions or resource scope do not cover the request.
- Self-hosted or Private Cloud on another host: the manifest covers only `cloud.laravel.com`.

## Next step

Review [Credentials & OAuth](/concepts/security-and-authority/credentials-and-oauth/) and [Security Hardening](/operate/security-hardening/).
