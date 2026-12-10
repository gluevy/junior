import { describe, expect, it } from "vitest";

import { areaForPath } from "../src/client/areas";
import {
  NAV_PAGES,
  navAreaPages,
  paletteNavPages,
} from "../src/client/navPages";

const ADMIN_SECTIONS = [
  NAV_PAGES.adminSetup,
  NAV_PAGES.adminVercel,
  NAV_PAGES.adminSlack,
  NAV_PAGES.adminGithub,
  NAV_PAGES.adminSentry,
  NAV_PAGES.adminRemoteMcp,
  NAV_PAGES.adminPlugins,
  NAV_PAGES.adminModels,
];

describe("paletteNavPages", () => {
  const paletteHas = (isAdmin: boolean, to: string) =>
    paletteNavPages({ email: "a@example.com", isAdmin, navItems: [] }).some(
      (page) => page.to === to,
    );

  it("lists the admin page and its sections only for an admin", () => {
    for (const page of [NAV_PAGES.admin, ...ADMIN_SECTIONS]) {
      expect(paletteHas(true, page.to)).toBe(true);
      expect(paletteHas(false, page.to)).toBe(false);
    }
  });

  it("no longer lists a separate Toolbox page", () => {
    expect(Object.keys(NAV_PAGES)).not.toContain("toolbox");
    expect(paletteHas(true, "/toolbox")).toBe(false);
  });
});

describe("Admin area", () => {
  it("lists the eight Admin sections in nav order", () => {
    expect(navAreaPages(NAV_PAGES.admin.to).map((page) => page.to)).toEqual([
      "/admin#setup",
      "/admin#vercel",
      "/admin#slack",
      "/admin#github",
      "/admin#sentry",
      "/admin#remote-mcp",
      "/admin#plugins",
      "/admin#models",
    ]);
  });

  it("gives /admin its own sidebar of sections only for a confirmed admin", () => {
    const area = areaForPath(
      NAV_PAGES.admin.to,
      { primary: [], profile: [] },
      false,
      true,
    );
    expect(area).toMatchObject({
      label: "Admin",
      root: NAV_PAGES.admin.to,
    });
    expect(area?.items.map((item) => item.to)).toEqual(
      ADMIN_SECTIONS.map((page) => page.to),
    );
    const nonAdminArea = areaForPath(
      NAV_PAGES.admin.to,
      { primary: [], profile: [] },
      false,
      false,
    );
    expect(nonAdminArea?.root).not.toBe(NAV_PAGES.admin.to);
    expect(
      nonAdminArea?.items.some((item) => item.to.startsWith("/admin")),
    ).toBe(false);
  });
});

describe("Settings area", () => {
  it("lists Models between Identities and MCP", () => {
    expect(navAreaPages(NAV_PAGES.settings.to).map((page) => page.to)).toEqual([
      "/settings#general",
      "/settings#interface",
      "/settings#api-tokens",
      "/settings#identities",
      "/settings#models",
      "/settings#mcp",
    ]);
  });

  it("lists Models in the palette for any signed-in viewer", () => {
    const pages = paletteNavPages({
      email: "a@example.com",
      isAdmin: false,
      navItems: [],
    });
    expect(pages.some((page) => page.to === NAV_PAGES.settingsModels.to)).toBe(
      true,
    );
  });
});
