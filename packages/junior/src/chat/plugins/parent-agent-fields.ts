import type { AppContext } from "@/app/context-types";
import type {
  ParentAgentField,
  PluginRegistration,
} from "@sentry/junior-plugin-api";
import { getEnabledRegistrations } from "@/chat/plugins/hooks/registry";
import { basePluginContext } from "@/chat/plugins/hook-context";

type RegisteredParentAgentField = {
  field: ParentAgentField;
  plugin: PluginRegistration;
};

export function parentAgentFields(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "plugins"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
    | "toolbox"
  >,
): Map<string, RegisteredParentAgentField> {
  return new Map(
    getEnabledRegistrations(app).flatMap((plugin) => {
      const field = plugin.hooks?.parentAgentField?.();
      return field ? [[plugin.manifest.name, { field, plugin }] as const] : [];
    }),
  );
}

export async function loadParentAgentFields(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "plugins"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
    | "toolbox"
  >,
  args: {
    conversationId: string;
    parentConversationId: string;
  },
): Promise<Record<string, unknown>> {
  const entries = await Promise.all(
    // oxlint-disable-next-line junior/bounded-fan-out -- One call for each registered plugin.
    [...parentAgentFields(app)].map(async ([name, { field, plugin }]) => {
      const value = await field.load({
        ...basePluginContext(app, plugin),
        threadId: args.conversationId,
        parentThreadId: args.parentConversationId,
      });
      return [name, value] as const;
    }),
  );
  return Object.fromEntries(entries.filter(([, value]) => value !== undefined));
}
