import type { LookupAddress, LookupAllOptions } from "node:dns";
import dns from "node:dns/promises";
import { afterEach, beforeEach, type MockInstance, vi } from "vitest";

type LookupAll = (
  hostname: string,
  options: LookupAllOptions,
) => Promise<LookupAddress[]>;

/**
 * Resolve every hostname to one public address, so a test can name a made-up
 * Remote MCP host that passes the public-host check.
 */
export function usePublicDnsLookup(): void {
  // Spy on the shared module object: unit files share a worker without
  // isolation, so a `vi.mock` misses code that another file already loaded.
  let lookup: MockInstance<LookupAll> | undefined;
  beforeEach(() => {
    lookup = vi.spyOn(dns, "lookup") as MockInstance<LookupAll>;
    lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  });
  afterEach(() => {
    lookup?.mockRestore();
  });
}
