import { createHmac, randomBytes } from "node:crypto";
import type {
  PluginCache,
  ToolRegistrationHookContext,
} from "@sentry/junior-plugin-api";
import * as z from "zod";

export const runId = z.string().regex(/^[a-f0-9]{16}$/);
export const move = z.enum(["skip", "wait", "pass", "fail", "resolve"]);
const checkpoint = z.string().min(1).max(16384);
const record = z.strictObject({ version: z.int().min(1).max(4), checkpoint });
const service = z.strictObject({
  name: z.enum(["ingest-api", "billing", "notifier", "search"]),
  status: z.enum(["Green", "Red", "Blocked", "Running", "Skipped"]),
  detail: z.string().max(150),
});
export const trialFields = {
  status: z.enum(["question", "waiting", "complete"]),
  finding: z.string().max(500),
  launched: z.int().min(0).max(4),
  services: z.array(service).length(4),
};
const response = z.strictObject({
  checkpoint,
  view: z.strictObject(trialFields),
});
export type TrialConfig = { endpoint: string; key: string };

/** Limit the trial to a person's private dashboard Thread. */
export function privateViewer(ctx: ToolRegistrationHookContext) {
  if (
    ctx.source.kind !== "web" ||
    ctx.source.visibility !== "private" ||
    ctx.actor?.platform !== "web" ||
    ctx.destination.platform !== "local" ||
    !ctx.threadId ||
    ctx.threadId !== ctx.source.conversationId
  )
    return;
  return ctx.actor.userId;
}

export type Selection =
  | { id: string; action: z.infer<typeof move>; version: number }
  | { id: string; action: "replay" }
  | { action: "start" };
export class TrialError extends Error {
  readonly status: 404 | 409;
  constructor(status: 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

function stale(): never {
  throw new TrialError(
    409,
    "This run changed. Reload it to see the latest checks.",
  );
}

/** Run a fixed exercise. Only the opaque run name and its signed evidence leave the host. */
export async function runTrial(
  config: TrialConfig,
  cache: PluginCache,
  owner: string,
  event: Selection,
  signal?: AbortSignal,
) {
  const id =
    event.action === "start" ? randomBytes(8).toString("hex") : event.id;
  const run = createHmac("sha256", config.key)
    .update(JSON.stringify(["trial", owner, id]))
    .digest("hex")
    .slice(0, 32);
  const cacheKey = "trial:" + run;
  const existing =
    event.action === "start"
      ? undefined
      : record.optional().parse(await cache.get(cacheKey));
  if (event.action !== "start" && !existing)
    throw new TrialError(
      404,
      "No such trial for your account. Check the run ID or start another trial.",
    );
  if ("version" in event && event.version !== existing?.version) stale();
  const timeout = AbortSignal.timeout(8000);
  const result = await fetch(config.endpoint, {
    method: "POST",
    headers: {
      authorization: "Bearer " + config.key,
      "content-type": "application/json",
    },
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    body: JSON.stringify({
      run,
      action: event.action,
      checkpoint: existing?.checkpoint,
    }),
  });
  if (!result.ok) {
    await result.arrayBuffer();
    if (result.status === 409) stale();
    throw new Error("Shrapnel trial returned HTTP " + result.status);
  }
  const next = response.parse(await result.json());
  const version =
    (existing?.version ?? 0) + (event.action === "replay" ? 0 : 1);
  if (event.action === "replay") {
    if (next.checkpoint !== existing?.checkpoint)
      throw new Error("Shrapnel replay changed the checkpoint");
  } else {
    // Do not let an old tab replace a decision saved while Cloudflare was working.
    let stored = false;
    await cache.update(cacheKey, (current) => {
      if (record.optional().parse(current)?.checkpoint !== existing?.checkpoint)
        stale();
      stored = true;
      return {
        value: record.parse({ version, checkpoint: next.checkpoint }),
        ttlMs: 24 * 60 * 60 * 1000,
      };
    });
    if (!stored) stale();
  }
  return { id, version, view: next.view };
}
