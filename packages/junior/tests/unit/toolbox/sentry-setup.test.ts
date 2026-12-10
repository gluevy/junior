// Sentry setup edge cases: a token without Project read, an org change
// without a new token, and the DSN of the telemetry project.
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { readToolboxSentryApp } from "@/toolbox/records";
import { configureSentryIntegration } from "@/toolbox/sentry-setup";
import {
  connectSentryTelemetryProject,
  listSentryTelemetryProjects,
} from "@/toolbox/sentry-telemetry-setup";
import { useAppContext } from "../../fixtures/app-context";
import {
  restoreEnvAfterEach,
  toolboxAppInput,
} from "../../fixtures/toolbox-api";
import { mswServer } from "../../msw/server";

const testApp = useAppContext(toolboxAppInput);
const ADMIN = "admin@example.com";
restoreEnvAfterEach([
  "SENTRY_READ_TOKEN",
  "SENTRY_WEBHOOK_SECRET",
  "SENTRY_CLIENT_ID",
  "SENTRY_CLIENT_SECRET",
]);

function sentryOrgs(projects: () => Response) {
  mswServer.use(
    http.get("https://sentry.io/api/0/organizations/", () =>
      HttpResponse.json([{ slug: "acme", name: "Acme" }]),
    ),
    http.get("https://sentry.io/api/0/organizations/acme/projects/", projects),
  );
}

describe("configureSentryIntegration", () => {
  it("reports a token that cannot list projects instead of saving it", async () => {
    const app = testApp();
    sentryOrgs(() => new HttpResponse(null, { status: 403 }));
    await expect(
      configureSentryIntegration(app, {
        readToken: "no-project-read",
        connectedBy: ADMIN,
      }),
    ).rejects.toThrow('cannot list projects in "acme"');
    expect(app.config.pluginEnv["SENTRY_READ_TOKEN"]).toBeUndefined();
  });

  it("saves the token when only the project list is down", async () => {
    const app = testApp();
    sentryOrgs(() => new HttpResponse(null, { status: 503 }));
    const summary = await configureSentryIntegration(app, {
      readToken: "good-token",
      connectedBy: ADMIN,
    });
    expect(summary).toEqual({
      orgSlug: "acme",
      orgName: "Acme",
      projectsCount: undefined,
    });
  });

  it("drops the old org's details when the org changes without a new token", async () => {
    const app = testApp();
    sentryOrgs(() => HttpResponse.json([{ slug: "web" }]));
    await configureSentryIntegration(app, {
      readToken: "good-token",
      connectedBy: ADMIN,
    });
    expect(await readToolboxSentryApp(app)).toMatchObject({
      orgSlug: "acme",
      orgName: "Acme",
      projectsCount: 1,
    });

    // The same org keeps what was verified.
    await configureSentryIntegration(app, {
      orgSlug: "ACME",
      webhookSecret: "hook",
      connectedBy: ADMIN,
    });
    expect(await readToolboxSentryApp(app)).toMatchObject({
      orgSlug: "acme",
      orgName: "Acme",
      projectsCount: 1,
    });

    await configureSentryIntegration(app, {
      orgSlug: "other",
      webhookSecret: "hook-2",
      connectedBy: ADMIN,
    });
    const saved = await readToolboxSentryApp(app);
    expect(saved?.orgSlug).toBe("other");
    expect(saved?.orgName).toBeUndefined();
    expect(saved?.projectsCount).toBeUndefined();
  });
});

describe("connectSentryTelemetryProject", () => {
  const DSN = "https://public@o1.ingest.us.sentry.io/42";

  it("asks for a read token before it calls Sentry", async () => {
    const app = testApp();
    await expect(listSentryTelemetryProjects(app)).rejects.toThrow(
      "Save a Sentry read token first.",
    );
  });

  it("saves the public DSN of the first active key and keeps it", async () => {
    const app = testApp();
    sentryOrgs(() => HttpResponse.json([{ slug: "web", name: "Web" }]));
    mswServer.use(
      http.get("https://sentry.io/api/0/projects/acme/web/keys/", () =>
        HttpResponse.json([
          { isActive: false, dsn: { public: "https://old@x/1" } },
          { isActive: true, dsn: { public: DSN } },
        ]),
      ),
    );
    await configureSentryIntegration(app, {
      readToken: "good-token",
      connectedBy: ADMIN,
    });
    expect(await listSentryTelemetryProjects(app)).toEqual({
      orgSlug: "acme",
      projects: [{ slug: "web", name: "Web" }],
    });

    await connectSentryTelemetryProject(app, {
      projectSlug: "web",
      connectedBy: ADMIN,
    });
    const telemetry = { orgSlug: "acme", projectSlug: "web", dsn: DSN };
    expect((await readToolboxSentryApp(app))?.telemetry).toEqual(telemetry);

    // Saving other Sentry credentials keeps the telemetry project.
    await configureSentryIntegration(app, {
      webhookSecret: "hook",
      connectedBy: ADMIN,
    });
    expect((await readToolboxSentryApp(app))?.telemetry).toEqual(telemetry);
  });

  it("reports a project with no active key", async () => {
    const app = testApp();
    sentryOrgs(() => HttpResponse.json([{ slug: "web", name: "Web" }]));
    mswServer.use(
      http.get("https://sentry.io/api/0/projects/acme/web/keys/", () =>
        HttpResponse.json([]),
      ),
    );
    await configureSentryIntegration(app, {
      readToken: "good-token",
      connectedBy: ADMIN,
    });
    await expect(
      connectSentryTelemetryProject(app, {
        projectSlug: "web",
        connectedBy: ADMIN,
      }),
    ).rejects.toThrow('"web" has no active client key');
  });
});
