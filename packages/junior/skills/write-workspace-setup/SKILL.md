---
name: write-workspace-setup
description: Write, fix, or review the setup script of a Workspace so its repositories can build, test, and run their own checks in the Sandbox. Gives the sources to read, the Sandbox base image facts, how to prove the script works, and what to report. Use when a Workspace has no setup script, when a repo's tests or CI command fail in the Sandbox because a tool or dependency is missing, or when asked how a Workspace is set up. Do not use to change a repository's own code or CI files.
---

# Write a Workspace setup script

A Workspace setup script installs what the repositories need after checkout: language runtimes, system packages, dependencies, browsers, and repo-local config. Junior runs it once per snapshot build, so a good script makes every later Sandbox ready to test on the first command.

## Rules

- Derive every step from the repository. Do not install a tool that no repo file asks for.
- The script runs with no provider credentials. It can reach public registries, such as npm, Packagist, PyPI, Docker Hub, and the OS package repos. It cannot reach private repos or APIs.
- Junior runs the script with `bash -euo pipefail` from the Workspace root. Reach a checkout as `$JUNIOR_WORKSPACE_ROOT/<checkout_path>`, with the `checkout_path` that `listWorkspaces` shows.
- Make each step safe to run again: check before you install.
- Pin to the versions that the repo pins. When it pins none, use the version its CI or production uses.
- Side effects: `updateWorkspace` replaces the whole recipe. Read the recipe first and keep its repos, name, and vCPU count unless the person asked to change them.

## Sandbox facts

- Amazon Linux 2023, x86_64. Use `sudo dnf install -y`. There is no `apt-get`.
- Node 24 is the default. Docker and passwordless `sudo` work.
- Agent commands run in non-login shells with `/vercel/runtimes/node24/bin` first on PATH, so `/etc/profile.d` changes and links in `/usr/local/bin` do not change the default `node`. When a repo needs another Node version, install it at a fixed path, such as `/opt/node22`, and name that path in the report so the agent prepends it to PATH.
- Playwright: run `playwright install chromium` without `--with-deps`. `--with-deps` needs `apt-get` and fails.
- Default size is 2 vCPUs and about 4 GB of memory. Parallel test runners and type-aware linters on a large repo can run out of memory. Ask for more vCPUs when the proof run shows it.

## Workflow

1. Read the repo's own setup sources, in this order: `AGENTS.md` and `CLAUDE.md`, the contributing guide, setup scripts (such as `scripts/setup*`, `bin/setup`, `Makefile`), CI workflows, version files (`.node-version`, `.nvmrc`, `.tool-versions`, `composer.json` platform, `engines`), and any `Dockerfile` or `compose.yaml`.
2. Find the repo's proof command: the one command its docs or CI run to check a change, such as `scripts/ci`, `make test`, or `pnpm test`.
3. Draft the script. Order: system packages, runtimes, package managers, dependency installs, browsers, local env files (`cp .env.example .env`), repo git config (such as `core.hooksPath`), and container images that tests pull.
4. Run the script in the current Sandbox. Fix each failure and run it again.
5. Run the proof command. A failure from a missing tool, such as `command not found`, is a setup gap: add the tool and run again. A failure that is also on the default branch is a repo bug: report it, and do not install around it.
6. Save the script with `updateWorkspace`. When the person did not ask for the change, show the script and ask before you save it.

## Report

- One line on what the script installs.
- The proof command and its result, with each failure that remains and why.
- Each change to the recipe, such as vCPUs.
