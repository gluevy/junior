/**
 * Read the DSN that Junior sends its own telemetry to. The Sentry Vercel
 * integration writes `NEXT_PUBLIC_SENTRY_DSN`, so a deployment that installs
 * it from the deploy button needs no other env var.
 */
export function readSentryDsn(env: NodeJS.ProcessEnv): string | undefined {
  return (
    env["SENTRY_DSN"]?.trim() ||
    env["NEXT_PUBLIC_SENTRY_DSN"]?.trim() ||
    undefined
  );
}
