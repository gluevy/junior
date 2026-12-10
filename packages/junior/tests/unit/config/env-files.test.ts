import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadCliEnvFiles } from "@/cli/env";
import { createEnvFileLoader } from "@/env/files";
import { loadJuniorTestEnvFiles } from "../../fixtures/env";

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

describe("createEnvFileLoader", () => {
  it("lets later files override earlier values", () => {
    const env: NodeJS.ProcessEnv = {};
    const applyEnvFile = createEnvFileLoader(env);
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "junior-env-file-"));
    const baseEnv = path.join(tempRoot, ".env");
    const localEnv = path.join(tempRoot, ".env.local");

    writeFile(baseEnv, ["ENV_FILE_PRECEDENCE=base", ""].join("\n"));
    writeFile(localEnv, ["ENV_FILE_PRECEDENCE=local", ""].join("\n"));

    applyEnvFile(baseEnv);
    applyEnvFile(localEnv);

    expect(env["ENV_FILE_PRECEDENCE"]).toBe("local");
  });

  it("preserves an existing shell value", () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "junior-env-file-"));
    const envFile = path.join(tempRoot, ".env.local");

    writeFile(envFile, ["ENV_FILE_EXISTING=file", ""].join("\n"));
    const env: NodeJS.ProcessEnv = { ENV_FILE_EXISTING: "shell" };
    const applyEnvFile = createEnvFileLoader(env);

    applyEnvFile(envFile);

    expect(env["ENV_FILE_EXISTING"]).toBe("shell");
  });
});

describe("loadJuniorTestEnvFiles", () => {
  it("loads example env files as defaults before local overrides", () => {
    const workspaceRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), "junior-workspace-env-"),
    );
    const exampleRoot = path.join(workspaceRoot, "apps/example");

    writeFile(
      path.join(exampleRoot, ".env.example"),
      ["ENV_FILE_DEFAULT=example", ""].join("\n"),
    );
    writeFile(
      path.join(exampleRoot, ".env.local"),
      ["ENV_FILE_DEFAULT=local", ""].join("\n"),
    );

    const env: NodeJS.ProcessEnv = {};
    loadJuniorTestEnvFiles({ env, workspaceRoot, packageRoots: [] });

    expect(env["ENV_FILE_DEFAULT"]).toBe("local");
  });

  it("does not let later example files override existing defaults", () => {
    const workspaceRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), "junior-workspace-env-"),
    );
    const exampleRoot = path.join(workspaceRoot, "apps/example");
    const packageRoot = path.join(workspaceRoot, "packages/junior");

    writeFile(
      path.join(exampleRoot, ".env.example"),
      ["ENV_FILE_DEFAULT=example", ""].join("\n"),
    );
    writeFile(
      path.join(packageRoot, ".env.example"),
      ["ENV_FILE_DEFAULT=", ""].join("\n"),
    );

    const env: NodeJS.ProcessEnv = {};
    loadJuniorTestEnvFiles({ env, workspaceRoot, packageRoots: [packageRoot] });

    expect(env["ENV_FILE_DEFAULT"]).toBe("example");
  });
});

describe("loadCliEnvFiles", () => {
  it("preserves deployment KV_URL instead of loading .env.example REDIS_URL", () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "junior-cli-env-"));
    writeFile(path.join(tempRoot, "package.json"), "{}");
    writeFile(
      path.join(tempRoot, ".env.example"),
      ["REDIS_URL=redis://localhost:6382", ""].join("\n"),
    );

    const saved = {
      KV_URL: process.env["KV_URL"],
      NODE_ENV: process.env["NODE_ENV"],
      REDIS_URL: process.env["REDIS_URL"],
      VERCEL_ENV: process.env["VERCEL_ENV"],
      JUNIOR_STATE_ADAPTER: process.env["JUNIOR_STATE_ADAPTER"],
    };
    try {
      delete process.env["NODE_ENV"];
      delete process.env["REDIS_URL"];
      delete process.env["JUNIOR_STATE_ADAPTER"];
      process.env["VERCEL_ENV"] = "production";
      process.env["KV_URL"] = "rediss://upstash.example.com:6379";

      loadCliEnvFiles(tempRoot);

      expect(process.env["REDIS_URL"]).toBe(
        "rediss://upstash.example.com:6379",
      );
      expect(process.env["JUNIOR_STATE_ADAPTER"]).toBeUndefined();
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
  });
});
