import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ME_FALLBACK, ME_PAGES, meSplit } from "../../src/features/me/split";
import { hrefOfRoute } from "../../src/features/shared/split-store";

const MAIN = join(import.meta.dir, "../../app/(app)/(main,sheet)");

describe("Você in two panes (ADR 0212)", () => {
  test("its own pages, each a route of its own; Notificações while none is chosen, never pushed when it closes", () => {
    for (const page of ME_PAGES)
      expect({ page, route: existsSync(join(MAIN, `${page.slice(1)}.tsx`)) }).toEqual({ page, route: true });
    expect(ME_PAGES).toContain(ME_FALLBACK);
    expect(ME_FALLBACK).toBe("/me/notifications");
    // The workspaces, its settings, agents and work keep being pushed.
    for (const other of ["/me/workspaces", "/settings", "/issues", "/drive", "/team", "/me/members"])
      expect(ME_PAGES as readonly string[]).not.toContain(other);
    // A page pushed right over Você is taken back by its route's address.
    expect(hrefOfRoute({ name: "me/language" })).toBe("/me/language");
    meSplit.offer("org-me-a", ME_FALLBACK);
    expect(meSplit.shown("org-me-a")).toBe("/me/notifications");
    expect(meSplit.chosen("org-me-a")).toBeNull();
  });
});
