import type { BotNames } from "@/chat/bot-name";
import type { Platform, PluginRegistration } from "@sentry/junior-plugin-api";
import { getPluginSystemPromptContributions } from "@/chat/plugins/system-prompt-hook";
import type { PluginPromptContributionContext } from "@/chat/plugins/prompt";
import {
  buildCoreSystemPromptSections,
  buildPluginSystemPromptContributions,
  readSystemPromptFilesForBuild,
  type SystemPromptFiles,
  type SystemPromptSection,
} from "@/chat/prompt";
import type { PromptMode } from "@/chat/system-prompt-rules";

// A build imports this module, so it must not import `@/chat/config` or
// anything else that reads runtime configuration when it loads.

/** The system prompt sections of every platform and Prompt mode. */
export type SystemPromptTable = Record<
  Platform,
  Record<PromptMode, SystemPromptSection[]>
>;

/** Per-plugin system prompt contributions, for runtime filtering. */
export type BuiltPluginSystemPrompts = Record<
  Platform,
  PluginPromptContributionContext[]
>;

/** What `#junior/system-prompts` exports. */
export type BuiltSystemPrompts = {
  systemPrompts: SystemPromptTable;
  /** The `SOUL.md` text that the personality section holds. */
  personality: string;
  /**
   * Plugin `systemPrompt` contributions, kept per plugin so disabled ones drop
   * at runtime.
   */
  pluginContributions?: BuiltPluginSystemPrompts | undefined;
};

/** Block 9: render pre-collected plugin contributions as a section, if any. */
export function renderPluginSectionFromContributions(
  contributions: readonly PluginPromptContributionContext[],
): SystemPromptSection[] {
  const text = buildPluginSystemPromptContributions([...contributions]);
  return text ? [{ name: "plugins", text }] : [];
}

/** Block 9: the guidance of `plugins` for one platform, if they give any. */
export async function buildPluginSections(
  plugins: readonly PluginRegistration[],
  platform: Platform,
): Promise<SystemPromptSection[]> {
  return renderPluginSectionFromContributions(
    await getPluginSystemPromptContributions(plugins, platform),
  );
}

/** The core blocks for one platform and Prompt mode, then `pluginSections`. */
export function buildModeSections(args: {
  platform: Platform;
  mode: PromptMode;
  bot: BotNames;
  pluginSections: SystemPromptSection[];
  files: SystemPromptFiles;
}): SystemPromptSection[] {
  return [
    ...buildCoreSystemPromptSections(
      args.platform,
      args.mode,
      args.bot,
      args.files,
    ),
    ...args.pluginSections,
  ];
}

async function buildPlatformSections(
  plugins: readonly PluginRegistration[],
  platform: Platform,
  bot: BotNames,
  files: SystemPromptFiles,
): Promise<{
  contributions: PluginPromptContributionContext[];
  modes: Record<PromptMode, SystemPromptSection[]>;
}> {
  const contributions = await getPluginSystemPromptContributions(
    plugins,
    platform,
  );
  const pluginSections = renderPluginSectionFromContributions(contributions);
  const sections = (mode: PromptMode) =>
    buildModeSections({ platform, mode, bot, pluginSections, files });
  return {
    contributions,
    modes: {
      automation: sections("automation"),
      child_agent: sections("child_agent"),
      conversation: sections("conversation"),
      lead: sections("lead"),
      thread: sections("thread"),
    },
  };
}

/**
 * Build the system prompt sections of every platform and Prompt mode: the
 * core blocks with `bot` and the `SOUL.md` and `WORLD.md` in `home`,
 * then the guidance of `plugins`. `juniorNitro` runs it once at build. A
 * plugin hook that fails, a `SOUL.md` or `WORLD.md` that exists but can't be
 * read, or an empty `SOUL.md` throws an error that names it.
 */
export async function buildSystemPrompts(
  plugins: readonly PluginRegistration[],
  bot: BotNames,
  home: string,
): Promise<BuiltSystemPrompts> {
  const files = readSystemPromptFilesForBuild(home);
  const [slack, local] = await Promise.all([
    buildPlatformSections(plugins, "slack", bot, files),
    buildPlatformSections(plugins, "local", bot, files),
  ]);
  return {
    systemPrompts: { slack: slack.modes, local: local.modes },
    personality: files.soul,
    pluginContributions: {
      slack: slack.contributions,
      local: local.contributions,
    },
  };
}
