import type { BotNames } from "@/chat/bot-name";
import type { AppContext } from "@/app/context-types";
import type { Platform } from "@sentry/junior-plugin-api";
import { getEnabledRegistrations } from "@/chat/plugins/hooks/registry";
import {
  readPersonality,
  readSystemPromptFiles,
  type SystemPromptFiles,
} from "@/chat/prompt";
import type { PromptMode } from "@/chat/system-prompt-rules";
import {
  buildModeSections,
  buildPluginSections,
  renderPluginSectionFromContributions,
} from "@/chat/system-prompt-table";
import { isPluginEnabled } from "@/toolbox/plugin-enablement";

/**
 * Give the system prompt of every Turn on this deployment for one platform
 * and Prompt mode. A `juniorNitro()` build reads it from the table that the
 * build made, filtering plugin contributions to enabled plugins. With no
 * build, such as in `nitro dev`, the CLI and tests, it builds the sections
 * from enabled plugins and `files`, which default to `app.paths.home`.
 */
export async function buildDeploymentSystemPrompt(
  app: Pick<
    AppContext,
    | "builtSystemPrompts"
    | "catalog"
    | "config"
    | "paths"
    | "plugins"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
    | "toolbox"
  >,
  platform: Platform,
  mode: PromptMode,
  bot: BotNames,
  files?: SystemPromptFiles,
): Promise<string> {
  const built = app.builtSystemPrompts;
  const sections = built
    ? built.pluginContributions
      ? [
          ...built.systemPrompts[platform][mode].filter(
            (section) => section.name !== "plugins",
          ),
          ...renderPluginSectionFromContributions(
            built.pluginContributions[platform].filter((contribution) =>
              isPluginEnabled(app, contribution.pluginName),
            ),
          ),
        ]
      : built.systemPrompts[platform][mode]
    : buildModeSections({
        platform,
        mode,
        bot,
        pluginSections: await buildPluginSections(
          getEnabledRegistrations(app),
          platform,
        ),
        files: files ?? readSystemPromptFiles(app.paths.home),
      });
  return sections.map((section) => section.text).join("\n\n");
}

/**
 * Give the personality that this deployment's system prompt holds: from the
 * build, or with no build, from `SOUL.md` in `app.paths.home`.
 */
export function readDeploymentPersonality(
  app: Pick<AppContext, "builtSystemPrompts" | "paths">,
): string {
  const built = app.builtSystemPrompts;
  return built ? built.personality : readPersonality(app.paths.home);
}
