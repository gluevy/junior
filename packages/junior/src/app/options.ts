// Public options accepted by `createApp()` and their `ConfigInput` mapping.
import type { BotModelConfig, RuntimeLimits } from "@/chat/config";
import type { ConfigInput } from "@/config";
import type { ExperimentalFeaturesConfig } from "@/chat/experimental";
import type { JuniorBuild } from "@/app/build";
import type { AppContext, JuniorAppPaths } from "@/app/context-types";
import type { MemoryOptions } from "@/chat/memory/registration";
import type { JuniorPluginSet } from "@/plugins";
import type {
  ConversationQueueMessage,
  ConversationWorkQueue,
} from "@/chat/task-execution/queue";
import type {
  PluginTaskQueueMessage,
  PluginTaskSendOptions,
} from "@/chat/plugins/task-queue";
import type {
  BackgroundCompactionMessage,
  BackgroundCompactionQueue,
} from "@/chat/services/background-compaction-queue";
import type { ConversationWorkCallbackOptions } from "@/chat/app/conversation-work";
import type { WaitUntilFn } from "@/handlers/types";
import type { SandboxProvider } from "@/chat/sandbox/provider";
import type { JuniorDashboardOptions } from "@/dashboard-routes";

export interface JuniorAppOptions extends BotModelConfig {
  /**
   * Embed the searchable events of a Conversation after each completed Turn,
   * so `searchConversationEvents` also matches its history by meaning. This
   * costs one embedding call per 32 new events. Disabled by default. Word
   * search works without it.
   */
  eventEmbeddings?: { enabled?: boolean };
  /**
   * Domains that may use Junior. Slack checks the email domain of the
   * author's Slack profile. Dashboard Google sign-in checks the `hd` claim of
   * the Google Workspace account. Defaults to `JUNIOR_ALLOWED_DOMAINS`.
   * Recommended. Dashboard auth requires at least one. Empty lets every
   * Slack workspace member use Junior.
   */
  allowedDomains?: string[];
  /**
   * The `juniorNitro()` build of this app. Defaults to the build that bundles
   * this server. With no build, such as in `nitro dev`, each Turn builds its
   * system prompt from the plugins and the app files.
   */
  build?: JuniorBuild;
  /** Authenticated dashboard mounted by core when configured. */
  dashboard?: JuniorDashboardOptions;
  /**
   * When true, installed plugins without a Toolbox override default to
   * enabled. Leave unset in production so unconfigured plugins stay disabled.
   */
  defaultPluginsEnabled?: boolean;
  /**
   * Opt into unstable product features. Experimental keys may change or be
   * removed without a stable migration path; leave unset in production unless
   * you are deliberately dogfooding a pre-stable surface.
   */
  experimental?: ExperimentalFeaturesConfig;
  /** Turn and conversation limits. Unset limits keep their defaults. */
  limits?: RuntimeLimits;
  /** Long-term Memory settings. Memory is always on. */
  memory?: MemoryOptions;
  /** Slack-specific overrides applied after env parsing. */
  slack?: {
    /** Slack emoji shown while Junior is processing. Defaults to `eyes`. */
    processingReactionEmoji?: string;
    /**
     * Slack emoji shown after a turn completes. Defaults to
     * `white_check_mark`.
     */
    completedReactionEmoji?: string;
    /**
     * Slack user IDs of bots that may start a Turn from a mention or DM. Bots
     * have no profile email, so `allowedDomains` blocks them otherwise.
     */
    allowedBotUserIds?: string[];
    /**
     * Join each public channel created after this is on. Existing channels
     * are not joined. The Slack app must subscribe to `channel_created`.
     * Defaults to `false`.
     */
    autoJoinNewChannels?: boolean;
  };
  /**
   * Install-wide provider defaults. Unregistered `provider.key` entries warn
   * at startup.
   */
  configDefaults?: Record<string, unknown>;
  /** Build the conversation worker's queue wiring from this app's context. */
  conversationWork?: (context: AppContext) => ConversationWorkCallbackOptions;
  /**
   * Replace the Vercel Queue transport for conversation work, for example
   * with an in-process queue. `consume` runs one message through this app's
   * worker. Every app route and worker sends to the returned queue.
   */
  conversationWorkQueue?: (
    consume: (
      message: ConversationQueueMessage,
      delivery: { messageId: string },
    ) => Promise<void>,
  ) => ConversationWorkQueue;
  /**
   * Replace the Vercel Queue transport for plugin tasks, for example with an
   * in-process queue. `consume` runs one task through this app's task runner.
   * Completed Slack turns send their plugin tasks to the returned queue.
   * Mailbox turns, such as web turns, run their plugin tasks in the worker
   * and do not use this queue.
   */
  pluginTaskQueue?: (
    consume: (
      message: PluginTaskQueueMessage,
      delivery?: { deliveryCount: number },
    ) => Promise<void>,
  ) => {
    send(
      message: PluginTaskQueueMessage,
      options?: PluginTaskSendOptions,
    ): Promise<void>;
  };
  /**
   * Replace the Vercel Queue transport for background compaction jobs, for
   * example with an in-process queue. `consume` runs one job.
   */
  backgroundCompactionQueue?: (
    consume: (message: BackgroundCompactionMessage) => Promise<void>,
  ) => BackgroundCompactionQueue;
  /**
   * Direct plugin set override. Usually omitted when `juniorNitro()` uses a
   * plugin module.
   */
  plugins?: JuniorPluginSet;
  /**
   * Directories of the app content. The built-in skills load before
   * `skillRoots`. Defaults to the app in the working directory: its `app/`
   * directory, with `skills/` and `plugins/` in it.
   */
  paths?: JuniorAppPaths;
  /** Vercel Queues settings. */
  queue?: {
    /**
     * Vercel Queues API base URL, such as `http://127.0.0.1:3100`, for a local
     * queue server in development or tests. Defaults to `JUNIOR_QUEUE_API_URL`.
     */
    apiUrl?: string | undefined;
  };
  /** Sandbox execution options. */
  sandbox?: {
    /**
     * Run sandboxes on this provider instead of the one that
     * `JUNIOR_SANDBOX_PROVIDER` selects, such as a local one in tests.
     */
    provider?: SandboxProvider | undefined;
    /**
     * vCPUs of each sandbox. Each vCPU adds 2 GB of memory. A Workspace vCPU
     * count wins over it, and it wins over `SANDBOX_VCPUS`.
     */
    vcpus?: number | undefined;
    /**
     * Egress domains allowed to carry Sentry trace propagation headers.
     * Entries may be exact domains or leading wildcard domains such as
     * `*.sentry.io`; wildcard entries match subdomains, not the apex domain.
     */
    egressTracePropagationDomains?: string[] | undefined;
  };
  /** The engine that runs Turns. Defaults to `JUNIOR_TURN_ENGINE`. */
  turnEngine?: "main" | "core" | undefined;
  waitUntil?: WaitUntilFn;
}

/** Config values that createApp options and the build set over env. */
export function appConfigInput(
  options: JuniorAppOptions | undefined,
  build: JuniorBuild | undefined,
): ConfigInput {
  const dashboard = options?.dashboard ?? build?.dashboard;
  return {
    bot: {
      modelId: options?.modelId,
      decisionModelId: options?.decisionModelId,
      embeddingModelId: options?.embeddingModelId,
      fastModelId: options?.fastModelId,
      rerankingModelId: options?.rerankingModelId,
      guardianModelId: options?.guardianModelId,
      imageGenerationModelId: options?.imageGenerationModelId,
      transcriptionModelId: options?.transcriptionModelId,
      visionModelId: options?.visionModelId,
      webSearchModelId: options?.webSearchModelId,
      refusalFallbackModelId: options?.refusalFallbackModelId,
      name: build?.botName,
      slackUserName: build?.botSlackName,
    },
    configDefaults: options?.configDefaults,
    dashboard: dashboard && {
      basePath: dashboard.basePath,
      baseURL: dashboard.baseURL,
      disabled: dashboard.disabled,
    },
    deployment: {
      configuredBaseUrl: dashboard?.baseURL?.trim() || undefined,
    },
    eventEmbeddings: options?.eventEmbeddings,
    experimental: options?.experimental,
    functionMaxDurationSeconds: build?.functionMaxDurationSeconds,
    limits: options?.limits,
    memory: {
      disableExtraction: options?.memory?.disableExtraction,
      disableRecall: options?.memory?.disableRecall,
      modelId: options?.memory?.modelId?.trim() || undefined,
    },
    queue: { apiUrl: options?.queue?.apiUrl },
    sandbox: { vcpus: options?.sandbox?.vcpus },
    slack: {
      completedReactionEmoji: options?.slack?.completedReactionEmoji,
      processingReactionEmoji: options?.slack?.processingReactionEmoji,
    },
    trust: {
      allowedBotUserIds: options?.slack?.allowedBotUserIds,
      allowedDomains: options?.allowedDomains,
    },
    turnEngine: options?.turnEngine,
  };
}
