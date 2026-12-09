import { describe, expect, it } from "vitest";

import { NAV_PAGES, paletteNavPages } from "../src/client/navPages";

describe("paletteNavPages", () => {
  const paletteHas = (isAdmin: boolean, to: string) =>
    paletteNavPages({ email: "a@example.com", isAdmin, navItems: [] }).some(
      (page) => page.to === to,
    );

  it("lists the admin pages only for an admin", () => {
    for (const page of [NAV_PAGES.admin, NAV_PAGES.toolbox]) {
      expect(paletteHas(true, page.to)).toBe(true);
      expect(paletteHas(false, page.to)).toBe(false);
    }
  });
});
