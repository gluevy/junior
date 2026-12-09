// The GitHub App install step of the Toolbox: the install state, the bot
// email, and a manifest conversion that fails part way.
import { generateKeyPairSync } from "node:crypto";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import {
  completeGitHubAppInstallation,
  completeGitHubAppManifest,
  startGitHubAppInstall,
  startGitHubAppManifest,
} from "@/toolbox/github-manifest";
import { readToolboxGitHubApp, saveToolboxGitHubApp } from "@/toolbox/records";
import { readPluginEnvOverrides, setPluginEnvOverrides } from "@/toolbox/store";
import { useAppContext } from "../../fixtures/app-context";
import {
  restoreEnvAfterEach,
  TOOLBOX_ORIGIN,
  toolboxAppInput,
} from "../../fixtures/toolbox-api";
import { mswServer } from "../../msw/server";

const testApp = useAppContext(toolboxAppInput);
const ADMIN = "admin@example.com";
restoreEnvAfterEach([
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
  "GITHUB_WEBHOOK_SECRET",
  "GITHUB_APP_BOT_NAME",
  "GITHUB_APP_BOT_EMAIL",
  "GITHUB_INSTALLATION_ID",
]);

function rsaPem(): string {
  return generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString();
}

function conversion(pem: string) {
  return http.post(
    "https://api.github.com/app-manifests/:code/conversions",
    () =>
      HttpResponse.json({
        id: 1234,
        slug: "acme-junior",
        name: "acme-junior",
        client_id: "Iv1.client",
        client_secret: "client-secret",
        pem,
        webhook_secret: "hook-secret",
        html_url: "https://github.com/apps/acme-junior",
      }),
  );
}

function installation(appId = 1234) {
  return http.get(
    "https://api.github.com/app/installations/:id",
    ({ params }) =>
      HttpResponse.json({
        id: Number(params["id"]),
        app_id: appId,
        account: { login: "acme", type: "Organization" },
      }),
  );
}

/** A Toolbox-created App with installation `current`, if any. */
async function connectedApp(current?: string) {
  const app = testApp();
  await setPluginEnvOverrides(app, {
    GITHUB_APP_ID: "1234",
    GITHUB_APP_PRIVATE_KEY: rsaPem(),
    GITHUB_INSTALLATION_ID: current ?? null,
  });
  await saveToolboxGitHubApp(app, {
    appId: "1234",
    appSlug: "acme-junior",
    appName: "acme-junior",
    htmlUrl: "https://github.com/apps/acme-junior",
    botName: "acme-junior[bot]",
    botEmail: "42+acme-junior[bot]@users.noreply.github.com",
    connectedAtMs: 1,
    connectedBy: ADMIN,
  });
  return app;
}

function stateOf(installUrl: string): string {
  return new URL(installUrl).searchParams.get("state")!;
}

describe("GitHub App bot email", () => {
  it("stores no id-less email, and resolves it at install with an installation token", async () => {
    const app = testApp();
    let botLookupAuth: string | null | undefined;
    mswServer.use(
      conversion(rsaPem()),
      // GitHub has not created the bot user yet.
      http.get("https://api.github.com/users/:login", ({ request }) => {
        botLookupAuth = request.headers.get("authorization");
        return botLookupAuth
          ? HttpResponse.json({ id: 42 })
          : HttpResponse.json({ message: "Not Found" }, { status: 404 });
      }),
      http.post(
        "https://api.github.com/app/installations/:id/access_tokens",
        () => HttpResponse.json({ token: "ghs_installation" }),
      ),
      installation(),
    );
    const { state } = await startGitHubAppManifest(app, {
      origin: TOOLBOX_ORIGIN,
      startedBy: ADMIN,
    });
    const created = await completeGitHubAppManifest(app, {
      code: "abc",
      state,
      viewerEmail: ADMIN,
    });
    expect(await readPluginEnvOverrides(app)).not.toHaveProperty(
      "GITHUB_APP_BOT_EMAIL",
    );
    expect((await readToolboxGitHubApp(app))?.botEmail).toBeUndefined();

    await completeGitHubAppInstallation(app, {
      installationId: "777",
      state: stateOf(created.installUrl),
      viewerEmail: ADMIN,
    });
    expect(botLookupAuth).toBe("Bearer ghs_installation");
    expect(app.config.pluginEnv["GITHUB_APP_BOT_EMAIL"]).toBe(
      "42+acme-junior[bot]@users.noreply.github.com",
    );
    expect((await readToolboxGitHubApp(app))?.botEmail).toBe(
      "42+acme-junior[bot]@users.noreply.github.com",
    );
  });
});

describe("GitHub App manifest conversion", () => {
  it("keeps the setup session when the conversion fails", async () => {
    const app = testApp();
    const { state } = await startGitHubAppManifest(app, {
      origin: TOOLBOX_ORIGIN,
      startedBy: ADMIN,
    });
    mswServer.use(
      http.post(
        "https://api.github.com/app-manifests/:code/conversions",
        () => HttpResponse.json({ message: "Bad gateway" }, { status: 502 }),
        { once: true },
      ),
    );
    await expect(
      completeGitHubAppManifest(app, {
        code: "abc",
        state,
        viewerEmail: ADMIN,
      }),
    ).rejects.toThrow("GitHub returned 502");
    expect(await readPluginEnvOverrides(app)).toEqual({});

    // The same state still finishes setup once GitHub answers.
    mswServer.use(
      conversion(rsaPem()),
      http.get("https://api.github.com/users/:login", () =>
        HttpResponse.json({ id: 42 }),
      ),
    );
    await completeGitHubAppManifest(app, {
      code: "abc",
      state,
      viewerEmail: ADMIN,
    });
    expect(app.config.pluginEnv["GITHUB_APP_ID"]).toBe("1234");
    await expect(
      completeGitHubAppManifest(app, {
        code: "abc",
        state,
        viewerEmail: ADMIN,
      }),
    ).rejects.toThrow("expired or is invalid");
  });
});

describe("GitHub App install state", () => {
  it("records a first installation or refreshes the current one without state", async () => {
    mswServer.use(installation());
    const app = await connectedApp();
    await completeGitHubAppInstallation(app, {
      installationId: "777",
      viewerEmail: ADMIN,
    });
    // GitHub's own settings page sends no state when access changes.
    await completeGitHubAppInstallation(app, {
      installationId: "777",
      viewerEmail: ADMIN,
    });
    expect(app.config.pluginEnv["GITHUB_INSTALLATION_ID"]).toBe("777");
  });

  it("replaces a connected installation only with a state this Admin started", async () => {
    mswServer.use(installation());
    const app = await connectedApp("777");
    await expect(
      completeGitHubAppInstallation(app, {
        installationId: "888",
        viewerEmail: ADMIN,
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      completeGitHubAppInstallation(app, {
        installationId: "888",
        state: "forged",
        viewerEmail: ADMIN,
      }),
    ).rejects.toThrow("expired or is invalid");

    const { installUrl } = await startGitHubAppInstall(app, {
      startedBy: ADMIN,
    });
    expect(installUrl).toMatch(
      /^https:\/\/github\.com\/apps\/acme-junior\/installations\/new\?state=/,
    );
    await expect(
      completeGitHubAppInstallation(app, {
        installationId: "888",
        state: stateOf(installUrl),
        viewerEmail: "other@example.com",
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(app.config.pluginEnv["GITHUB_INSTALLATION_ID"]).toBe("777");

    await completeGitHubAppInstallation(app, {
      installationId: "888",
      state: stateOf(installUrl),
      viewerEmail: ADMIN,
    });
    expect(app.config.pluginEnv["GITHUB_INSTALLATION_ID"]).toBe("888");
    // The state is single use.
    await expect(
      completeGitHubAppInstallation(app, {
        installationId: "999",
        state: stateOf(installUrl),
        viewerEmail: ADMIN,
      }),
    ).rejects.toThrow("expired or is invalid");
  });
});
