import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { OrgSummary } from "@agenteschat/client";
import { SETTINGS_SECTIONS, visibleSections } from "../../src/features/settings/logic";
import {
  ACCOUNT_PAGE,
  ADVANCED_PAGE,
  SETTINGS_PAGES,
  settingsFallback,
  settingsSplit,
} from "../../src/features/settings/split";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src/features", path), "utf8");
const MAIN = join(import.meta.dir, "../../app/(app)/(main,sheet)");

/** A route's file for an address, an index's included (`/settings/roles` is `settings/roles/index.tsx`). */
const routeFile = (href: string) =>
  [join(MAIN, `${href.slice(1)}.tsx`), join(MAIN, href.slice(1), "index.tsx")].find((f) => existsSync(f));

const member = { id: "o1", name: "Team", role: "member", mode: "team", permissions: ["read"] } as unknown as OrgSummary;

describe("the workspace's settings in two panes (ADR 0212)", () => {
  test("every row's page is a route of its own; a personal workspace's Your account and Advanced too", () => {
    expect(SETTINGS_PAGES).toEqual([...SETTINGS_SECTIONS.map((s) => s.href), ACCOUNT_PAGE, ADVANCED_PAGE]);
    for (const page of SETTINGS_PAGES)
      expect({ page, route: routeFile(page) !== undefined }).toEqual({ page, route: true });
    // Deleting and resetting stay flows of their own.
    expect(SETTINGS_PAGES).not.toContain("/settings/delete");
    expect(SETTINGS_PAGES).not.toContain("/settings/reset");
  });

  test("with none chosen, the list's first row stands beside it; it is never the choice", () => {
    expect(settingsFallback(true, member)).toBe("/me/account");
    expect(settingsFallback(false, member)).toBe(visibleSections(member)[0]?.href ?? null);
    settingsSplit.offer("org-settings-a", "/settings/general");
    expect(settingsSplit.shown("org-settings-a")).toBe("/settings/general");
    expect(settingsSplit.chosen("org-settings-a")).toBeNull();
    settingsSplit.choose("org-settings-a", "/settings/roles");
    expect(settingsSplit.chosen("org-settings-a")).toBe("/settings/roles");
  });

  test("every page has its view beside the list, the one its route draws", () => {
    const screen = src("settings/SettingsScreen.tsx");
    // Every page has its view, as its route renders it (the audit with no agent, AI and usage on its accounts).
    for (const page of SETTINGS_PAGES) {
      const file = routeFile(page);
      const route = file ? readFileSync(file, "utf8") : "";
      const view = /return <(\w+)[ />]/.exec(route)?.[1];
      expect({ page, view: screen.includes(`"${page}": () => <${view}`) }).toEqual({ page, view: true });
    }
  });
});
