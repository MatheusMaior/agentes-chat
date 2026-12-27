import { describe, expect, test } from "bun:test";
import {
  OPEN_WIKI_ACCESS,
  sameWikiAccess,
  type WikiAccess,
  wikiAccessDraft,
  wikiAccessLimited,
  wikiAccessOf,
  wikiBaseLevels,
  wikiImportOf,
  wikiRowCap,
  withAgentsLevel,
} from "../src/lib/wiki";

const none = { roleIds: [], userIds: [] };

describe("the wiki access form", () => {
  test("a row taken back to nothing is no change; another level is", () => {
    const draft = wikiAccessDraft(OPEN_WIKI_ACCESS);
    expect(sameWikiAccess(draft, { ...draft, users: { u: "none" } })).toBe(true);
    expect(sameWikiAccess(draft, { ...draft, users: { u: "edit" } })).toBe(false);
  });

  test("every shape survives a trip through the form", () => {
    const shapes: WikiAccess[] = [
      OPEN_WIKI_ACCESS,
      { ...OPEN_WIKI_ACCESS, audience: { roleIds: ["r"], userIds: ["u"] } },
      { ...OPEN_WIKI_ACCESS, editors: { roleIds: ["r"], userIds: [] } },
      {
        audience: { roleIds: ["r", "s"], userIds: [] },
        editors: { roleIds: ["r"], userIds: [] },
        agentIds: ["a", "b"],
        agentEditorIds: ["a"],
      },
      { ...OPEN_WIKI_ACCESS, agentIds: [] },
      { ...OPEN_WIKI_ACCESS, agentEditorIds: ["a"] },
    ];
    for (const shape of shapes) expect(wikiAccessOf(wikiAccessDraft(shape))).toEqual(shape);
  });

  test("levels read as a person would say them", () => {
    const d = wikiAccessDraft({
      audience: { roleIds: ["finance", "sales"], userIds: [] },
      editors: { roleIds: ["finance"], userIds: [] },
      agentIds: null,
      agentEditorIds: ["nina"],
    });
    expect(d.people).toBe("none");
    expect(d.roles).toEqual({ finance: "edit", sales: "view" });
    expect(d.agents).toBe("view");
    expect(d.agentRows).toEqual({ nina: "edit" });
  });

  test("a list where everyone chosen edits needs no editors' list", () => {
    const d = wikiAccessDraft({ ...OPEN_WIKI_ACCESS, audience: none });
    expect(wikiAccessOf({ ...d, roles: { r: "edit" } }).editors).toBeNull();
    expect(wikiAccessOf({ ...d, roles: { r: "edit", s: "view" } }).editors).toEqual({ roleIds: ["r"], userIds: [] });
  });

  test("a row switched off leaves the lists", () => {
    const d = wikiAccessDraft({ ...OPEN_WIKI_ACCESS, audience: { roleIds: ["r", "s"], userIds: [] } });
    expect(wikiAccessOf({ ...d, roles: { r: "edit", s: "none" } }).audience?.roleIds).toEqual(["r"]);
  });

  test("everyone can edit drops rows left behind", () => {
    const d = wikiAccessDraft({ ...OPEN_WIKI_ACCESS, audience: { roleIds: ["r"], userIds: [] } });
    expect(wikiAccessOf({ ...d, people: "edit" })).toEqual(OPEN_WIKI_ACCESS);
    expect(wikiAccessLimited(OPEN_WIKI_ACCESS)).toBe(false);
  });

  test("lowering every agent keeps the folder's writer editing, unless they were taken out", () => {
    const open = wikiAccessDraft(OPEN_WIKI_ACCESS);
    const lowered = withAgentsLevel(open, "view", "ada");
    expect(wikiAccessOf(lowered)).toEqual({ ...OPEN_WIKI_ACCESS, agentEditorIds: ["ada"] });
    expect(wikiAccessOf(withAgentsLevel(open, "none", "ada")).agentIds).toEqual(["ada"]);
    // Back to everyone editing, and lowered again after the row was taken out.
    expect(wikiAccessOf(withAgentsLevel(lowered, "edit", "ada"))).toEqual(OPEN_WIKI_ACCESS);
    const removed = { ...withAgentsLevel(lowered, "edit", "ada"), agentRows: { ada: "none" as const } };
    expect(wikiAccessOf(withAgentsLevel(removed, "view", "ada")).agentEditorIds).toEqual([]);
    // Already limited: the writer didn't edit before, so lowering further adds nobody.
    const limited = wikiAccessDraft({ ...OPEN_WIKI_ACCESS, agentEditorIds: [] });
    expect(withAgentsLevel(limited, "none", "ada").agentRows).toEqual({});
    expect(withAgentsLevel(open, "view", null).agentRows).toEqual({});
  });

  test("a limited folder caps what a page may offer", () => {
    expect(wikiBaseLevels("edit")).toEqual(["edit", "view", "none"]);
    expect(wikiBaseLevels("view")).toEqual(["view", "none"]);
    expect(wikiBaseLevels("none")).toEqual(["none"]);
    expect(wikiRowCap("edit", undefined)).toBe("edit");
    expect(wikiRowCap("view", undefined)).toBe("view");
    expect(wikiRowCap("view", "edit")).toBe("edit");
    expect(wikiRowCap("none", "view")).toBe("view");
    expect(wikiRowCap("none", undefined)).toBe("none");
  });
});

describe("an import's pages", () => {
  const page = (title: string, over: Record<string, string | null>) => ({ title, sourceType: "obsidian", ...over });
  test("by its id, or by vault for imports made before ids; none for a page that wasn't imported", () => {
    const pages = [
      page("A", { sourceName: "Vault", importId: "i1" }),
      page("B", { sourceName: "Vault", importId: "i1" }),
      page("C", { sourceName: "Vault", importId: "i2" }),
      page("D", { sourceName: "Vault", importId: null }),
      { title: "E", sourceType: null, sourceName: null, importId: null },
    ];
    expect(wikiImportOf(pages, pages[0] as (typeof pages)[number])).toMatchObject({
      name: "Vault",
      target: { importId: "i1" },
      pages: [{ title: "A" }, { title: "B" }],
    });
    expect(wikiImportOf(pages, pages[3] as (typeof pages)[number])).toMatchObject({
      target: { source: { type: "obsidian", name: "Vault" } },
      pages: [{ title: "D" }],
    });
    expect(wikiImportOf(pages, pages[4] as (typeof pages)[number])).toBeNull();
  });
});
