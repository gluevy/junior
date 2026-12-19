import { useLocalStorage } from "@uidotdev/usehooks";

const WORKING_AGENTS_STORAGE_KEY = "junior:composer:working-agents";

/** Remember the choice on this device across Threads. */
export function useWorkingAgentsSetting() {
  return useLocalStorage<boolean>(WORKING_AGENTS_STORAGE_KEY, true);
}
