import type { AppContext } from "@/app/context-types";
import {
  CORE_EVENT_NAMESPACE,
  eventCatalogEntry,
  type EventCatalog,
} from "@/chat/events/catalog";
import { agentEvents } from "@/conversations/watch-events";
import { workspaceSnapshotEvents } from "@/chat/sandbox/snapshot/events";
import {
  SLACK_EVENT_NAMESPACE,
  slackChannelMessageEvents,
} from "@/chat/slack/channel-message-events";
import { isPluginEnabled } from "@/toolbox/plugin-enablement";

/**
 * Installed event registrations for rendering historical Automations,
 * Watches, and Inbox items, even after a plugin is disabled.
 */
export function buildEventCatalog(
  app: Pick<AppContext, "config" | "plugins">,
): EventCatalog {
  return buildCatalogForPlugins(app.config.bot.name, app.plugins);
}

/**
 * Enabled event registrations for search, guidance, tool schemas, and new
 * Automations or Watches. Disabled plugins are omitted.
 */
export function buildEnabledEventCatalog(
  app: Pick<AppContext, "catalog" | "config" | "plugins" | "toolbox">,
): EventCatalog {
  return buildCatalogForPlugins(
    app.config.bot.name,
    app.plugins.filter((plugin) => isPluginEnabled(app, plugin.manifest.name)),
  );
}

function buildCatalogForPlugins(
  botName: string,
  plugins: AppContext["plugins"],
): EventCatalog {
  const snapshot = workspaceSnapshotEvents();
  const agent = agentEvents();
  const catalog: Record<string, EventCatalog[string]> = {
    [CORE_EVENT_NAMESPACE]: eventCatalogEntry({
      displayName: botName,
      resourceTypes: [
        ...snapshot.resourceTypes,
        ...agent.resourceTypes,
        {
          type: "timer",
          supportedEvents: ["timer.fired"],
          suggestedEvents: [],
        },
      ],
      events: {
        ...snapshot.events,
        ...agent.events,
        "timer.fired": { reach: "resource" },
      },
      limits: {
        ...snapshot.limits,
        ...agent.limits,
        timer: {
          automation: false,
          watch: false,
          watchUnavailableMessage: "Use watchTimer to create a timer Watch.",
        },
      },
    }),
    [SLACK_EVENT_NAMESPACE]: eventCatalogEntry({
      ...slackChannelMessageEvents(),
      displayName: "Slack",
    }),
  };
  for (const plugin of plugins) {
    const registration = plugin.events;
    if (!registration || registration.isEnabled?.() === false) {
      continue;
    }
    if (
      plugin.manifest.name === CORE_EVENT_NAMESPACE ||
      plugin.manifest.name === SLACK_EVENT_NAMESPACE
    ) {
      throw new Error(
        `Plugin "${plugin.manifest.name}" cannot register events; that namespace is reserved for core events`,
      );
    }
    catalog[plugin.manifest.name] = eventCatalogEntry({
      ...registration,
      displayName: plugin.manifest.displayName,
    });
  }
  return catalog;
}
