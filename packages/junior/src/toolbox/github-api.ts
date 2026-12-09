/** GitHub REST calls that Toolbox setup makes as the GitHub App. */
import { createPrivateKey, createSign } from "node:crypto";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { hydrateToolboxPluginEnv, ToolboxSetupError } from "./store";

const GITHUB_API = "https://api.github.com";

type ToolboxApp = Pick<AppContext, "config" | "state" | "toolbox">;

function githubHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  return headers;
}

/** Call the GitHub REST API and parse the JSON response. */
export async function githubRequest<T>(
  path: string,
  schema: z.ZodType<T>,
  options: { method?: string; token?: string } = {},
): Promise<T> {
  const response = await fetch(`${GITHUB_API}${path}`, {
    method: options.method ?? "GET",
    headers: githubHeaders(options.token),
    signal: AbortSignal.timeout(20_000),
  });
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const message = z.object({ message: z.string() }).safeParse(body);
    throw new ToolboxSetupError(
      `GitHub returned ${response.status}${message.success ? `: ${message.data.message}` : ""}.`,
      response.status === 404 ? 404 : 502,
    );
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ToolboxSetupError("GitHub returned an unexpected response.", 502);
  }
  return parsed.data;
}

function base64Url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

/** Sign a short-lived RS256 GitHub App JWT. */
export function createGitHubAppJwt(
  appId: string,
  privateKeyPem: string,
): string {
  let key;
  try {
    key = createPrivateKey({
      key: privateKeyPem.replace(/\\n/g, "\n"),
      format: "pem",
    });
  } catch {
    throw new ToolboxSetupError(
      "GITHUB_APP_PRIVATE_KEY is not a PEM-encoded RSA private key.",
    );
  }
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64Url(
    JSON.stringify({ iat: now - 60, exp: now + 9 * 60, iss: appId }),
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  signer.end();
  return `${header}.${payload}.${base64Url(signer.sign(key))}`;
}

/** Read the App credentials from the hydrated plugin env. */
export async function requireGitHubAppCredentials(
  app: ToolboxApp,
  options: { installation?: boolean } = {},
): Promise<{ appId: string; privateKey: string; installationId?: string }> {
  await hydrateToolboxPluginEnv(app);
  const env = app.config.pluginEnv;
  const appId = env["GITHUB_APP_ID"]?.trim();
  const privateKey = env["GITHUB_APP_PRIVATE_KEY"]?.trim();
  const installationId = env["GITHUB_INSTALLATION_ID"]?.trim();
  if (!appId || !privateKey) {
    throw new ToolboxSetupError("Create the GitHub App first.", 409);
  }
  if (options.installation && !installationId) {
    throw new ToolboxSetupError("Install the GitHub App first.", 409);
  }
  return { appId, privateKey, installationId: installationId || undefined };
}

const installationTokenSchema = z.object({ token: z.string().min(1) });

/** Mint a short-lived installation token, signed as the App. */
export async function createGitHubInstallationToken(
  credentials: { appId: string; privateKey: string },
  installationId: string,
): Promise<string> {
  const { token } = await githubRequest(
    `/app/installations/${encodeURIComponent(installationId)}/access_tokens`,
    installationTokenSchema,
    {
      method: "POST",
      token: createGitHubAppJwt(credentials.appId, credentials.privateKey),
    },
  );
  return token;
}
