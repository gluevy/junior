import {
  threadCardStatus,
  type OwnedObjectAnnotation,
} from "@sentry/junior/api/schema";

import type { Thread } from "../types";

/** Match only cards that Junior owns for Threads. */
export function isThreadCard(
  card: Pick<OwnedObjectAnnotation, "objectType" | "plugin">,
): boolean {
  return card.plugin === "junior" && card.objectType === "conversation";
}

/** Use the latest title and status when the feed includes this Thread. */
export function liveThreadCard(
  card: OwnedObjectAnnotation,
  threads: ReadonlyMap<string, Thread>,
): OwnedObjectAnnotation {
  const thread = isThreadCard(card) ? threads.get(card.key) : undefined;
  if (!thread) return card;
  return {
    ...card,
    label: thread.displayTitle,
    title: thread.displayTitle,
    status: threadCardStatus({
      archivedAt: thread.archivedAt,
      status: thread.treeState ?? thread.status,
    }),
  };
}
