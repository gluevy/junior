import type { AttachmentStorage } from "@/chat/attachments/storage";
import type { SlackAdapter } from "@chat-adapter/slack";
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { AgentSandbox } from "@/chat/agent/sandbox";
import type { ToolPlan } from "@/chat/agent/tools";
import type { ChatConfig } from "@/chat/config";
import type { AppStores } from "@/chat/db";
import type { EventTaskFacts } from "@/chat/events/watch-creator";
import type { GatewayProviderCopies } from "@/chat/gateway-providers/routing";
import type { PluginCatalogRuntime } from "@/chat/plugins/registry";
import type { ActiveMcpCatalogSummary } from "@/chat/tool-support/skill/mcp-tool-summary";
import type { QueueProvider } from "@/queue/contract";
import type { SandboxProvider } from "@/chat/sandbox/provider";
import type { SkillDiscoveryCache } from "@/chat/skills";
import type { BuiltSystemPrompts } from "@/chat/system-prompt-table";
import type { SlackTeamDomainCache } from "@/chat/slack/team-domain";
import type { SlackUserCache } from "@/chat/slack/user";
import type { AppState } from "@/chat/state/adapter";
import type { ClaimedTurn } from "@/core/turn/state";
import type { JuniorSqlExecutor } from "@/db/db";
import type { ToolboxRuntimeState } from "@/toolbox/runtime-state";

export interface JuniorAppPaths {
  cwd: string;
  home: string;
  skillRoots: string[];
  pluginRoots: string[];
}

export interface AppPaths extends JuniorAppPaths {
  skillRoots: string[];
}

export interface Clock {
  now(): number;
}

export interface AppContext {
  builtSystemPrompts: BuiltSystemPrompts | undefined;
  config: ChatConfig;
  paths: AppPaths;
  sql: JuniorSqlExecutor;
  stores: AppStores;
  state: AppState;
  queue: QueueProvider;
  attachmentStorage: AttachmentStorage;
  sandboxProvider: SandboxProvider;
  plugins: PluginRegistration[];
  catalog: PluginCatalogRuntime;
  clock: Clock;
  slackAdapter(): SlackAdapter;
  slackTeamDomains: SlackTeamDomainCache;
  slackBotTeamIds: Map<string, Promise<string>>;
  slackUsers: SlackUserCache;
  skillDiscovery: SkillDiscoveryCache;
  gatewayProviderCopies: GatewayProviderCopies;
  conversationTitles: Map<string, Promise<string | undefined>>;
  /**
   * The tool plan of each core Turn step, by its claim, so the step's prompt
   * reads the tools and active MCP catalogs that the step built. A step
   * attempt gets a new claim.
   */
  /** What this app hydrated from the Toolbox. */
  toolbox: ToolboxRuntimeState;
  stepToolPlans: WeakMap<
    ClaimedTurn,
    ToolPlan & {
      lead: boolean;
      activeMcpCatalogs: ActiveMcpCatalogSummary[];
      repliesOnWeb: boolean;
      sandbox:
        | Pick<AgentSandbox, "captureRepositoryInstructions" | "sandboxRef">
        | undefined;
      /**
       * The task facts that the prompt shows for each snapshot ready Event
       * that the step switched for, by input id.
       */
      switchedEvents: ReadonlyMap<string, EventTaskFacts>;
    }
  >;
  close(): Promise<void>;
}
