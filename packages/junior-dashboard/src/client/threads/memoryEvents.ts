import type { ThreadReportEvent } from "@sentry/junior/api/schema";

const MEMORY_PLUGIN = "memory";

/** Share the memory capture check with the transcript. */
export function isMemoryCaptureEvent(part: {
  name: string;
  namespace: string;
}): boolean {
  return part.namespace === MEMORY_PLUGIN && part.name === "memories_captured";
}

function canChangeMemories({ data }: ThreadReportEvent): boolean {
  switch (data.type) {
    case "structured_event":
      return isMemoryCaptureEvent(data);
    case "turn_context":
      return data.pluginName === MEMORY_PLUGIN && data.kind === "recall";
    case "turn_lifecycle":
      return true;
    default:
      return false;
  }
}

/** Limit refreshes to Events that can change the Thread's memories. */
export function newestMemoryChangeSeq(
  events: readonly ThreadReportEvent[] | undefined,
): number {
  let newest = -1;
  for (const event of events ?? []) {
    if (event.seq > newest && canChangeMemories(event)) newest = event.seq;
  }
  return newest;
}
