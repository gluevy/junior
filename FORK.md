# Gluevy fork changes

This file records each change that `gluevy/junior` makes on top of
[`getsentry/junior`](https://github.com/getsentry/junior): what changed, why,
and if it should go upstream. Read it before you merge upstream into this fork
or send a change upstream.

Add or update an entry in the same pull request as the change. Newest first.

**Upstream status** values:

- **Candidate**: general enough to send upstream as is.
- **Needs rework**: useful upstream, but it has Gluevy defaults or shortcuts
  that must change first.
- **Fork-only**: Gluevy setup, or a fix for a problem that only this fork has.
- **Sent**: the upstream pull request is open or merged. Link it.

## Entries

### iOS CI runs only upstream

- **What:** The jobs in `ios.yml` and the TestFlight upload in
  `ios-beta.yml` run only in `getsentry/junior`.
- **Why:** They need `xcode-27` runners, which this fork does not have. No
  runner took the jobs, so `ci / required` failed on each pull request that
  changes `apps/ios`. Gluevy does not build the iOS app.
- **Upstream:** Fork-only.

### Sentry lint update

- **What** Merge [Sentry main through `977c1f977`](https://github.com/getsentry/junior/commit/977c1f977c227375dc7bdc071a9a0946a151c699).
  Use oxlint 1.98.0 and Sentry's cleanup in the CLI and Slack tests.
- **Why** Keep Gluevy on the same checks as Sentry for Junior 0.351.0.
- **Upstream** Fork-only. The lint change came from Sentry.

### Shrapnel trial on Cloudflare

- **What** At `/shrapnel`, a signed-in person can try four simulated SDK
  checks, answer a question and replay the result. Junior keeps a signed
  checkpoint for 24 hours after each change. The person can ask a Lead
  in a private web Thread to read the run with `shrapnel_trial`.
- **Why** Test the handoff without a repository, a Sandbox or a model
  call for the checks. Sending a Message still uses Junior's model.
- **Upstream** Fork-only. Only the Gluevy app with `SHRAPNEL_TRIAL_KEY`
  loads the trial. Remove the key and redeploy to turn it off.

### Working agents in the dashboard

- **What** Merge [Sentry main through `05b0dba7a`](https://github.com/getsentry/junior/commit/05b0dba7a2549a7a0af978944455b7fe8bf2965d).
  Open a working child from the message box. A Lead keeps its one status
  line and list of children. The pane header fits at its minimum width.
  The dashboard size check includes the new menu.
  Local dashboard tests use Mac shortcuts on a Mac. Mock user IDs work
  with the model subscription settings.
- **Why** Keep active work easy to reach. Avoid a second list on a Lead.
- **Upstream** Fork-only. The separate status line belongs to Gluevy.

### Sentry timer backoff

- **What** Merge [Sentry main through `ae1085916`](https://github.com/getsentry/junior/commit/ae1085916e61161475c30b60f7b3454a65b26123).
  A timer that repeatedly wakes its own Thread without a reply or new
  Message waits longer between checks. After 12 quiet wakes, Junior
  refuses to set another timer in that chain. The test measures the delay
  from the saved timer so that test run time cannot change the result.
- **Why** Limit model calls when nothing changes for the person.
- **Upstream** Fork-only. Keep Sentry's runtime and Gluevy's approved
  design text.

### Sentry main after 0.351.0

- **What** Merge [Sentry main through `b1dcec365`](https://github.com/getsentry/junior/commit/b1dcec3658cb51076994b44bc6e6a42772937eae).
  Child agents and MCP calls credit the Event author. The dashboard
  shows a started Thread once. Leads still fold the work into one row.
- **Why** Keep the Work owner and Gluevy's check for bot authors on the
  same message. Keep child starts out of the Lead's replies.
- **Upstream** Fork-only. The Lead still has its own child list.

### Junior 0.351.0

- **What** Merge [0.351.0](https://github.com/getsentry/junior/releases/tag/0.351.0)
  and [Sentry main through `18d2f1d82`](https://github.com/getsentry/junior/commit/18d2f1d82d293b0c954c0de2ae6015703dc6b523).
  Junior loads plugin sets without the runtime. Two indexes speed up the
  Thread outline and child list. The dashboard reads memories less often.
  Guardian reports a review timeout during a retry. A migration joins
  the Lead and index snapshots without changing the schema.
- **Why** Keep Gluevy current and align the Stripe and Laravel Cloud
  plugins with Junior. Keep the Lead opt-in.
- **Upstream** Fork-only. Sentry shipped the runtime changes.

### Sentry main after 0.350.1

- **What** Merge [Sentry main through `4854df5ee`](https://github.com/getsentry/junior/commit/4854df5ee6b08f081400c77cb8e77cb9156c4a95).
  The iOS client uses the REST API. Junior shares secret filters across
  logs and Sentry events. Nitro accepts Sentry upload options. Linear
  checks the team when a comment names an issue by UUID. During local
  development, core skips type declarations on each rebuild.
- **Why** Keep Gluevy current while we test the Lead on both Turn engines.
  The fork keeps its approved design text and JSDoc rule.
- **Upstream** Fork-only. Sentry already has the runtime changes.

### Lead replies in Spaces and Slack

- **What** A Lead posts only an explicit reply or a question. It tracks each
  person's Request, shows progress in one line, and sends a card answer
  back to the child that needs it. A Lead can read and delegate work.
  Existing Coordinator Spaces use this behavior. For a trial, create a
  **Private** Space with **Coordinator** on. Both Turn engines work.
  For Slack, use `setConfiguration` to set `lead.enabled` to `true` in a channel.
  Set it to `false` in the original Thread to turn it off. The setting
  only affects new Threads. A Lead does not forward files from children
  or act on a person's emoji reactions. The dashboard size check includes
  the new status line and child controls. The dashboard loads the Space
  page with the shell so the Thread and its side panel load together.
  A question card is ready within three rounds of API requests.
- **Why** People can follow work without a post for each start, check, or
  fix. The [local replay](prototypes/lead/index.html) compares ways to
  show the same work. See the [sources and local checks](prototypes/lead/observations.md).
- **Upstream** Needs rework. Test the opt-in flow in the fork before
  [getsentry/junior#5736](https://github.com/getsentry/junior/issues/5736).

### Junior 0.350.1

- **What** Merge [0.350.1](https://github.com/getsentry/junior/releases/tag/0.350.1).
  Keep the Gluevy plugins at the same version as Junior.
- **Why** This release drops the old database views. Deploy 0.350.0 first
  and use it as the oldest rollback target.
- **Upstream** Fork-only. The release comes from `57e93753e`.

### Junior 0.350.0

- **What** Merge [0.350.0](https://github.com/getsentry/junior/releases/tag/0.350.0).
  Keep Gluevy's plugins, Toolbox routes, model routing, and Event excerpts.
  Excerpts now use `readThreadEvent`. The fork keeps its short JSDoc rule,
  comment length check, and approved design text.
- **Why** Use the released Thread storage and Message reactions without
  changing the fork's tools or authoring rules.
- **Upstream** Fork-only. The release comes from `d1bf7a0b0`.

### Smaller Event requests and Code Mode schemas on demand

- **Why** Cut repeated input and cache writes with the same models and routing.
- **Event requests** [`e16fb6fdc`](https://github.com/gluevy/junior/commit/e16fb6fdce1af5a746542cd3204478e1874b47d7)
  adds `eventResume` to both Turn engines. When the model or provider changes
  after at least 50,000 input tokens, an Event can shorten older successful,
  read-only text results over 2,000 characters. It keeps the last two tool
  batches whole. Each excerpt points to `readThreadEvent`. Guardian and
  the next person keep the full History. Consecutive Events reuse the prefix.
  A worker can resume a saved tool step without adding the Event twice.
- **Code Mode** [`3234fd003`](https://github.com/gluevy/junior/commit/3234fd003e131ede734c14cd496322ed784f42da)
  changes `renderScriptTools` to reserve space for script-only declarations
  and list catalog names that fit. Junior can use `searchTools` for a missing
  schema and reuse it on the next Turn.
- **Upstream** Candidate after Gluevy trials. Each commit includes its tests.
  Both patches applied separately and together to `getsentry/junior` at
  `6b811cec9` and `0a0152522`. We ran the tests in Gluevy. Leave this file
  out of the port. The separate search eval fix (`b4f19426c`) replaces
  checks for the retired `searchConversations` tool.

| Task | Command |
| --- | --- |
| Example prompt on Gluevy `998172448` with local Postgres | `pnpm prompt-tokens --out /tmp/junior-base.json` |
| Example prompt with both changes | `pnpm prompt-tokens --base /tmp/junior-base.json` |
| Event recovery, compaction and tool exposure | `pnpm --filter @sentry/junior exec vitest run event-resume.test.ts intake-watch-events.test.ts context-compaction-retained-messages.test.ts tool-exposure.test.ts` |
| Live schema reuse on both engines (paid) | `pnpm --filter @sentry/junior-evals evals:integration evals/integration/agent/scripts.eval.ts -t "a script can use a catalog tool"` and repeat with `evals:integration:core` |
| Fetch both commits in a local upstream clone | `git fetch https://github.com/gluevy/junior.git 3234fd003e131ede734c14cd496322ed784f42da` |
| Apply both on a test branch, or pick either one | `git cherry-pick e16fb6fdc 3234fd003` |

The example prompt fell from 26,755 to 21,964 estimated tokens. In a separate
paid Watch trial, each engine read ten synthetic logs in five batches before
a simulated model change. One task asked for deploy status. The other also
asked for a random receipt in the middle of an old log. All four tasks
passed on each build. Mean input for the first Event request fell from
115,915 to 49,979 tokens. With cache reads and recovery calls, the estimated
agent cost for four Events fell from $2.01 to $0.74. Receipt recovery took
3.08 s before and 5.15 s after on average. Three Code Mode batching evals
failed on both builds.

### Upstream sync through 6b811cec9

- **What:** Merged `getsentry/junior` 0.344.0. The Thread stats report now
  comes from upstream's `getThreadStats` operation, which also asks for a
  viewer, so the fork's hand-written `/stats` route is gone. The dashboard
  keeps the fork's subscription spend text with upstream's Thread words. The
  Laravel Cloud and Stripe packages now match Junior 0.344.0.
- **Why:** Keep the fork compatible with upstream without losing Gluevy
  changes.
- **Upstream:** Fork-only.

### Test fixes for main

- **What:** The Toolbox MCP OAuth unit tests spy on the DNS lookup through
  `usePublicDnsLookup` instead of `vi.mock`. The compaction test that keeps
  the history below the background mark now starts at three quarters of the
  mark, not half.
- **Why:** Unit files share a worker, so `vi.mock` missed the DNS module when
  another file loaded it first, and the loopback tests failed on CI. The
  fork's system prompt and tools are above half the mark, so the compaction
  test could not build its history.
- **Upstream:** Fork-only.

### Upstream sync through 44b12c8f3

- **What:** Moved subscription routing and spend reports to the Thread API.
  Skill loading and Workspace switches use the Toolbox plugin settings.
  The Laravel Cloud and Stripe packages now match Junior 0.340.0.
- **Why:** Upstream renamed the API and added paths that load skills and
  switch Workspaces. They must respect the plugins that an Admin enabled.
- **Upstream:** Fork-only.

### Stripe CLI plugin

- **What:** The `@sentry/junior-stripe` plugin adds the Stripe CLI to the
  Sandbox. It uses one `STRIPE_RESTRICTED_KEY` that egress adds to requests
  to `api.stripe.com`. Its skill only reads. The `stripe` Toolbox preset
  now names it as the native plugin.
- **Why:** Gluevy takes payments through Stripe Connect. Without it, the
  agent cannot check a Stripe error, a connected account, or a webhook
  endpoint when it debugs a payment bug.
- **Where:** `packages/junior-stripe/`,
  `packages/junior/src/toolbox/presets.ts`, docs at `/extend/stripe-plugin/`,
  `apps/example`, and the release and CI package lists.
- **PR:** [#18](https://github.com/gluevy/junior/pull/18)
- **Upstream:** Candidate. Leave out the `apps/example` registration.

### Loopback OAuth fallback for Remote MCP servers (Laravel Cloud)

- **What:** When a Remote MCP server rejects Junior's deployment callback URL
  during dynamic client registration with `invalid_redirect_uri` (such as
  Laravel Cloud's `"redirect_uris.0 is not a permitted redirect domain."`),
  `startToolboxMcpOAuth` automatically retries registration using
  `http://127.0.0.1:1455/callback` and returns `callbackMode: "manual_url"`.
  Admin → Remote MCP opens the provider consent page in a new tab and shows an
  inline form to paste the redirected loopback URL back to
  `POST /api/toolbox/mcp/:id/oauth/complete`, which verifies state, owner,
  server id, and callback mode before completing the PKCE token exchange and
  storing the refreshable grant encrypted in deployment state. Known OAuth
  registration error codes map to fixed messages so raw provider error text is
  never echoed to the dashboard.
- **Why:** Hosted MCP servers like Laravel Cloud (`https://cloud.laravel.com/mcp`)
  restrict OAuth 2.1 dynamic client registration to an allowlist of known host
  apps plus loopback (`localhost`/`127.0.0.1`), blocking self-hosted Junior
  domains from using the standard browser redirect callback.
- **Where:** `packages/junior/src/toolbox/mcp-oauth.ts`,
  `packages/junior/src/api/toolbox/mcp-operations.ts`,
  `packages/junior/src/api/schema/{toolbox,../schema}.ts`,
  `packages/junior-dashboard/src/client/pages/toolbox/{toolboxQueries,McpConnectionForm,McpPresetsSection}.tsx`,
  and `packages/junior/tests/unit/toolbox/mcp-oauth-loopback.test.ts`.
- **Upstream:** Needs rework (depends on Toolbox Remote MCP OAuth).

### Workspace subscription fallback and hybrid/full auxiliary routing

- **What:** Workspace admins can connect a workspace-level Claude Pro/Max or
  ChatGPT Plus/Pro OAuth subscription (`junior:model-auth:workspace:<provider>`)
  and choose the routing level in Admin → Models: **Hybrid** (agent turns and
  compaction use personal or workspace subscriptions while auxiliary helpers
  stay on fast AI Gateway models, with a toggle that defaults Memory extraction
  to `fastModelId` instead of `AI_MODEL`) or **Full subscription** (also routes
  auxiliary `completeText`, `completeObject`, and `completeDecision` calls —
  including titles, catch-up, vision, Memory, Guardian, metadata, tool rerank,
  and reply decisions — through the workspace subscription via pi-ai JSON
  completion). Connecting a personal or workspace subscription auto-selects a
  default model when none is picked yet.
- **Why:** Non-human turns (Automations, webhooks, event wakes), unlinked Slack
  users, and Memory extraction (which defaulted to `AI_MODEL` Opus) still
  billed Vercel AI Gateway credits even when users had subscriptions connected,
  and connecting a subscription previously left users on AI Gateway until they
  manually saved a model override.
- **Where:** `packages/junior/src/chat/pi/{gateway-models,gateway-auth,subscription-auth,subscription-web-oauth,subscription-policy,turn-model-routing,auxiliary-routing,client}.ts`,
  `packages/junior/src/chat/{core-model,plugins/model,agent/index,services/background-compaction}.ts`,
  `packages/junior/src/turn-steps/{prompt,consumer,background-compaction}.ts`,
  `packages/junior/src/core/model/client.ts`,
  `packages/junior/src/api/{schema/model-subscriptions,schema/toolbox,model-subscriptions/operations}.ts`,
  `packages/junior/src/toolbox/report.ts`,
  `packages/junior-dashboard/src/client/{components/SubscriptionProviderList,pages/admin/AdminModelPolicySection,pages/settings/PersonalModelSubscriptionsSection}.tsx`,
  and unit tests.
- **PR:** [#17](https://github.com/gluevy/junior/pull/17)
- **Upstream:** Needs rework (depends on per-user model subscriptions).

### Child agents inherit personal model subscriptions

- **What:** Human-initiated child agent Turns (`source.kind === "parent_message"`
  with a `UserActor` and `authorIsBot !== true`) inherit the initiating person's
  personal model subscription in both the core engine (`isHumanTurnRequester`)
  and legacy engine (`isHumanAgentRun`). Allowlisted Slack bots propagate
  `authorIsBot: true` onto `ParentMessage` and persist `actorIsApp: true` on
  legacy Turn cursors (`turn-cursor.ts`, `checkpoint.ts`, `resume.ts`) so
  bot-spawned child agents stay on AI Gateway across initial runs and resumes
  even when `fallbackToGateway` is `false`. System/automation child agents and
  Watch/Event turns remain on AI Gateway. Only model routing reads
  `isHumanTurnRequester` / `isHumanAgentRun`; Guardian review, input provenance,
  skills, tool permissions, automated-turn limits, and non-bot partition hashes
  are unchanged.
- **Why:** Child agents spawned during an interactive human request previously
  billed AI Gateway at full Opus rates instead of the person's connected Claude
  or ChatGPT subscription.
- **Where:** `packages/junior/src/turn-steps/requester.ts`,
  `packages/junior/src/chat/agent/model-routing.ts`,
  `packages/junior/src/chat/child-agents/{parent-message-input,parent-message,types,create,spawn,message}.ts`,
  `packages/junior/src/turn-steps/{tool-context,ingress}.ts`,
  `packages/junior/src/chat/task-execution/{mailbox-turn,conversation-turn,turn-cursor,checkpoint}.ts`,
  `packages/junior/src/chat/agent/{index,resume}.ts`, and unit/component tests.
- **Upstream:** Needs rework (depends on per-user model subscriptions).

### Admin plugin enable/disable controls

- **What:** Installed plugins start disabled unless all required env vars are
  configured or a service account is connected (zero-env hosted MCP plugins
  like Hex and Notion start disabled). Admins toggle plugins in Admin →
  Plugins (`PUT /api/toolbox/plugins/:plugin/enabled`); clicking Enable on an
  unconfigured env-var plugin opens Configure with Save and enable. GitHub
  and Sentry are omitted from the generic Plugins list. Runtime skills, MCP,
  hooks, tools, system prompts, snapshot deps, active event catalog, routes,
  OAuth, and service accounts are gated on `isPluginEnabled`. The gate on
  plugin API apps forwards the dashboard auth context, so plugin apps such as
  Memory can read the viewer.
- **Why:** Installed zero-env plugins appeared "ready" in Admin with no way
  to disable or configure them and injected skills, prompts, and MCP servers
  into turns even when unused.
- **Where:** `packages/junior/src/toolbox/plugin-enablement.ts`,
  `packages/junior/src/api/toolbox/operations.ts`,
  `packages/junior-dashboard/src/client/pages/toolbox/PluginsToolboxSection.tsx`,
  and runtime plugin/MCP/hook/route/prompt/snapshot gates.
- **PR:** [#15](https://github.com/gluevy/junior/pull/15)
- **Upstream:** Needs rework.

### Workspace setup skill

- **What:** A bundled `write-workspace-setup` skill. It tells the agent how
  to write a Workspace setup script: read the repo's setup sources, run the
  script, run the repo's own check command, fix gaps, and save with
  `updateWorkspace`. The `setup_script` param of the Workspace tools points
  to it.
- **Why:** Junior runs a setup script before it captures a Workspace
  snapshot, but nothing told the agent how to write one. For `gluevy/web`
  the agent found the toolchain by hand: PHP 8.5 from `dnf`, Composer,
  Node 22, Playwright without `--with-deps`, and `gcc-c++` for the firmware
  tests. The skill keeps the Sandbox facts that it learned that way.
- **Where:** `packages/junior/skills/write-workspace-setup/`,
  `packages/junior/src/workspaces/tool-support.ts`, and the skill-list
  assertions in `tests/integration/parity/`.
- **PR:** [#14](https://github.com/gluevy/junior/pull/14)
- **Upstream:** Candidate.

### Laravel Cloud plugin and Toolbox preset

- **What:** The `@sentry/junior-laravel-cloud` plugin adds the Laravel
  Cloud CLI to the Sandbox. It uses one `LARAVEL_CLOUD_API_TOKEN` that
  egress adds to requests to `cloud.laravel.com`. The `laravel-cloud`
  Toolbox preset connects the Laravel Cloud MCP server with OAuth.
- **Why:** Gluevy runs on Laravel Cloud. Without either one, the agent
  cannot see deploys, logs, or environment config for the app that it
  changes.
- **Where:** `packages/junior-laravel-cloud/`,
  `packages/junior/src/toolbox/presets.ts`, docs at
  `/extend/laravel-cloud-plugin/`, `apps/example`, and the release and CI
  package lists.
- **PR:** [#13](https://github.com/gluevy/junior/pull/13)
- **Upstream:** Candidate. Leave out the `apps/example` registration.

### Comment-length fix in `config/trust.ts`

- **What:** Wrapped three JSDoc comments and removed their baseline entry.
- **Why:** A fork commit made the comments too long. The pre-push hook then
  failed on `main` for every branch.
- **PR:** [#13](https://github.com/gluevy/junior/pull/13),
  [#14](https://github.com/gluevy/junior/pull/14)
- **Upstream:** Fork-only.

### Lint fixes for fork commits

- **What:** Moved misplaced doc comments, wrapped long comments, and
  replaced an `as` cast with a type guard. Also removed a module flag in
  subscription auth. Later, wrapped two loopback OAuth comments and removed
  the bot name from two loopback OAuth error messages.
- **Why:** Fork commits broke checks that upstream passes, so the hooks
  failed for every branch.
- **PR:** [#12](https://github.com/gluevy/junior/pull/12)
- **Upstream:** Fork-only.

### One-click Vercel deploy and Vercel Toolbox access

- **What:** A deploy button that clones the repo, deploys `apps/example`,
  and provisions Postgres, Redis, and Blob. An Admin can connect a Vercel
  token in the Toolbox. The Toolbox then sets project env vars and
  redeploys. Setup asks for less: the Admin bootstrap needs no CLI.
- **Why:** A new Vercel deployment took about 12 manual steps across the
  CLI, Vercel, and other consoles. Junior reads some values, such as
  `SENTRY_DSN`, before the database loads, so the Toolbox env store cannot
  hold them. A Vercel integration needs one callback URL for every install,
  so the Admin pastes a token. (gluevy/junior#5)
- **Commits:** `914bfc68f`, `45c4be114`, `6c2dd5575`, `598cdcba2`,
  `4661a7e5e`, `f3e34b2f8`
- **Upstream:** Needs rework.

### Sentry telemetry from the Toolbox

- **What:** The Toolbox Sentry step is split into telemetry and plugin
  steps. The Toolbox finds the project DSN, gives it to the browser until
  the env sets one, and can set it on Vercel and redeploy. Junior reads
  `NEXT_PUBLIC_SENTRY_DSN` and `SENTRY_ORG` when `SENTRY_DSN` and
  `SENTRY_ORG_SLUG` are unset.
- **Why:** The Sentry Vercel integration writes the `NEXT_PUBLIC_` and
  `SENTRY_ORG` names. Feedback, reply ratings, browser traces, and Sentry
  links need the DSN and org, not only the plugin read token.
  (gluevy/junior#5, gluevy/junior#8)
- **Commits:** `616d8743c`, `cb737da23`, `1599e5454`, `07f83c18f`,
  `3dd8bcede`, `a210c041b`
- **Upstream:** Candidate for the env-var fallbacks. The Toolbox steps
  need rework.

### Toolbox onboarding hub, merged into Admin

- **What:** A Toolbox for one-click setup: GitHub App manifest, Slack app,
  Sentry, Remote MCP presets with OAuth 2.1 and DCR, and plugin env vars in
  an encrypted store. Later merged into `/admin` sections. `/toolbox`
  redirects there.
- **Why:** Connecting GitHub took 20+ manual clicks and 8 env vars, and
  there was no way to find org repos for Workspaces or connect other tools.
  (gluevy/junior#8)
- **Commits:** `7a4981f41`, `34fd8f56b`, `9cb949baf`, `c4b022d76`,
  `47b6a97c8`, `2fc8cb003`, `582e3abae`
- **Upstream:** Needs rework.

### Model subscriptions per user

- **What:** Claude and ChatGPT OAuth subscriptions through pi-ai, with an
  Admin login and a model switcher. Each user has their own subscription.
  The workspace sets the AI Gateway policy, and spend is split by user.
  pi-ai's bundled OAuth flows are registered for Nitro builds.
- **Why:** The commits do not say. Likely: people can use the Claude or
  ChatGPT plan that they already pay for in place of AI Gateway credit.
  The pi-ai fix resolves Sentry `JUNIOR-2`: lazy dynamic imports fail in
  Nitro `.mjs` bundles on Vercel.
- **Commits:** `6ce5f9aa8`, `ed906c5ac`, `13a2964df`, `3006693b8`,
  `6f9460b32`, `f9d72604a`, `83427b459`
- **Upstream:** Needs rework. The pi-ai registration fix is a Candidate.

### Example app defaults

- **What:** The example app no longer trusts `sentry.io`, sets
  `sentry.org`, or signs as `sentry-junior[bot]` by default. It reads
  `JUNIOR_ALLOWED_DOMAINS` when set.
- **Why:** A new org that deployed `apps/example` got Sentry's trust and
  identity. (gluevy/junior#1)
- **Commits:** `170138e49`, `ac36b0e7a`
- **Upstream:** Candidate.
