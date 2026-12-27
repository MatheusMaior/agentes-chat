import { describe, expect, test } from "bun:test";
import type { WikiPageSummary } from "@agenteschat/client";
import { toggleTask } from "@agenteschat/client/lib/wiki";
import {
  continueReading,
  docBlocks,
  docRuns,
  foldersIn,
  isWikiSlug,
  parseRecents,
  RECENT_COUNT,
  searchWiki,
  suggestPages,
  wikiHome,
  wikiSlugOf,
  withoutTitleHeading,
  withRecent,
} from "../../src/features/wiki/logic";

const page = (title: string, over: Partial<WikiPageSummary> = {}): WikiPageSummary => ({
  id: title,
  slug: title.toLowerCase().replace(/\s+/g, "-"),
  title,
  folder: "",
  tags: [],
  updatedAt: "2026-10-01T10:00:00.000Z",
  updatedBy: { type: "person", id: "u1" },
  ...over,
});

describe("wiki home", () => {
  const pages = [
    page("Vendas", { folder: "Processos/Comercial" }),
    page("Glossário"),
    page("Deploy", { folder: "Engenharia", pinned: true }),
    page("Rituais", { folder: "Processos" }),
  ];

  test("no home or graph before the list has a page, even when the separately loaded graph has links", () => {
    expect(wikiHome([])).toBeNull();
    expect(wikiHome([], "Processos")).toBeNull();
  });

  test("pinned, the top folders with every page under them, then the pages at the root", () => {
    const home = wikiHome(pages);
    expect(home?.pinned.map((p) => p.title)).toEqual(["Deploy"]);
    expect(home?.folders).toEqual([
      { name: "Engenharia", path: "Engenharia", count: 1 },
      { name: "Processos", path: "Processos", count: 2 },
    ]);
    expect(home?.pages.map((p) => p.title)).toEqual(["Glossário"]);
  });

  test("a folder: its folders and its own pages, nothing pinned or recent", () => {
    const f = wikiHome(pages, "Processos");
    expect(f?.folders).toEqual([{ name: "Comercial", path: "Processos/Comercial", count: 1 }]);
    expect(f?.pages.map((p) => p.title)).toEqual(["Rituais"]);
    expect(f?.pinned).toEqual([]);
    expect(wikiHome(pages, "Sumiu")).toBeNull();
  });

  test("the latest edits only when the lists don't already show everything", () => {
    const few = Array.from({ length: RECENT_COUNT }, (_, i) => page(`P${i}`));
    expect(wikiHome(few)?.recent).toEqual([]);
    const many = Array.from({ length: RECENT_COUNT + 2 }, (_, i) =>
      page(`P${i}`, { updatedAt: `2026-10-0${i + 1}T10:00:00.000Z` }),
    );
    const recent = wikiHome(many)?.recent ?? [];
    expect(recent.length).toBe(RECENT_COUNT);
    expect(recent[0]?.title).toBe(`P${RECENT_COUNT + 1}`);
  });

  test("folders in use, for the shortcuts", () => {
    expect(foldersIn(pages)).toEqual(["Engenharia", "Processos", "Processos/Comercial"]);
  });
});

describe("wiki search", () => {
  const pages = [
    page("Como fazer deploy", { folder: "Engenharia" }),
    page("Onboarding", { excerpt: "Primeiro dia e o deploy de teste" }),
    page("Férias", { tags: ["rh"] }),
  ];

  test("every word, accents and case ignored; title hits first", () => {
    expect(searchWiki(pages, "DEPLOY").map((p) => p.title)).toEqual(["Como fazer deploy", "Onboarding"]);
    expect(searchWiki(pages, "ferias").map((p) => p.title)).toEqual(["Férias"]);
    expect(searchWiki(pages, "rh").map((p) => p.title)).toEqual(["Férias"]);
    expect(searchWiki(pages, "deploy engenharia").map((p) => p.title)).toEqual(["Como fazer deploy"]);
    expect(searchWiki(pages, "  ")).toEqual([]);
  });

  test("the editor's [[ suggestions: titles that start with it, then those that have it", () => {
    expect(suggestPages(pages, "o").map((p) => p.title)).toEqual(["Onboarding", "Como fazer deploy"]);
    expect(suggestPages(pages, "fer").map((p) => p.title)).toEqual(["Férias"]);
  });
});

describe("wiki text", () => {
  const words = (text: string, kind: "text" | "bold" | "italic" = "text") => ({
    kind: "text" as const,
    inline: [{ kind, text }],
  });

  test("links apart from the words, with their labels; embeds as their names", () => {
    expect(docRuns("Veja [[Deploy]] e [[Processos/Vendas|vendas]].")).toEqual([
      words("Veja "),
      { kind: "link", title: "Deploy", label: { kind: "text", text: "Deploy" } },
      words(" e "),
      { kind: "link", title: "Processos/Vendas", label: { kind: "text", text: "vendas" } },
      words("."),
    ]);
    expect(docRuns("Em [[Deploy#Passos]]")).toEqual([
      words("Em "),
      { kind: "link", title: "Deploy#Passos", label: { kind: "text", text: "Deploy" } },
    ]);
    expect(docRuns("![[diagrama.png]]")).toEqual([words("diagrama.png", "italic")]);
  });

  test("a [[link]] inside bold or italic keeps the emphasis whole and takes it; in code it stays as typed", () => {
    for (const [mark, kind] of [
      ["**", "bold"],
      ["*", "italic"],
      ["_", "italic"],
    ] as const)
      expect(docRuns(`${mark}Read [[Deploy]] and [[my_page|this *one*]] first${mark} today`)).toEqual([
        words("Read ", kind),
        { kind: "link", title: "Deploy", label: { kind, text: "Deploy" } },
        words(" and ", kind),
        { kind: "link", title: "my_page", label: { kind, text: "this *one*" } },
        {
          kind: "text",
          inline: [
            { kind, text: " first" },
            { kind: "text", text: " today" },
          ],
        },
      ]);
    // Right after the mark that opens, and right before the one that closes.
    for (const [mark, kind] of [
      ["**", "bold"],
      ["*", "italic"],
      ["_", "italic"],
    ] as const) {
      const link = { kind: "link" as const, title: "Deploy", label: { kind, text: "Deploy" } };
      expect(docRuns(`${mark}[[Deploy]]${mark}`)).toEqual([link]);
      expect(docRuns(`${mark}[[Deploy]] is out${mark}`)).toEqual([link, words(" is out", kind)]);
    }
    // In a web link's own words it stays as typed, marked or not.
    expect(docRuns("[see **[[A]]** now](https://example.com)")).toEqual([
      {
        kind: "text",
        inline: [
          {
            kind: "link",
            text: "see [[A]] now",
            href: "https://example.com",
            words: [
              { kind: "text", text: "see " },
              { kind: "bold", text: "[[A]]" },
              { kind: "text", text: " now" },
            ],
          },
        ],
      },
    ]);
    expect(docRuns("https://example.com/[[A]] `[[B]]` [[C]]")).toEqual([
      { kind: "text", inline: [{ kind: "link", text: "https://example.com/", href: "https://example.com/" }] },
      { kind: "link", title: "A", label: { kind: "text", text: "A" } },
      {
        kind: "text",
        inline: [
          { kind: "text", text: " " },
          { kind: "code", text: "[[B]]" },
          { kind: "text", text: " " },
        ],
      },
      { kind: "link", title: "C", label: { kind: "text", text: "C" } },
    ]);
  });

  test("tables and rules are blocks of their own, also right under a sentence", () => {
    const blocks = docBlocks("Antes\n| PR | Estado |\n|---|---|\n| #75 | Aberto |\n\n---\n\nDepois");
    expect(blocks.map((b) => b.kind)).toEqual(["paragraph", "table", "rule", "paragraph"]);
    expect(blocks[1]).toMatchObject({ header: ["PR", "Estado"], rows: [["#75", "Aberto"]] });
  });

  test("blocks, with each task's line in the text", () => {
    const blocks = docBlocks("Intro\n\n## Passos\n- [x] Abrir o PR\n- [ ] Aprovar\n- solto\n```\ncode\n```");
    expect(blocks.map((b) => b.kind)).toEqual(["paragraph", "heading", "task", "task", "bullet", "code"]);
    expect(blocks[2]).toMatchObject({ kind: "task", done: true, line: 3 });
    expect(blocks[3]).toMatchObject({ kind: "task", done: false, line: 4 });
    expect(blocks[5]).toEqual({ kind: "code", text: "code" });
  });

  test("nested items and checklists sit under the item above them, and a tap ticks the box's own line", () => {
    const text = "1. Design\n   - [ ] sketch\n     - [x] colors\n2. Copy\n\nNotes";
    const blocks = docBlocks(text);
    expect(blocks.map((b) => (b.kind === "task" || b.kind === "bullet" ? [b.kind, b.level] : [b.kind]))).toEqual([
      ["bullet", 0],
      ["task", 1],
      ["task", 2],
      ["bullet", 0],
      ["paragraph"],
    ]);
    expect(toggleTask(text, 2)).toBe("1. Design\n   - [ ] sketch\n     - [ ] colors\n2. Copy\n\nNotes");
    expect(toggleTask("1. [ ] numbered", 0)).toBe("1. [x] numbered");
    expect(toggleTask(text, 0)).toBe(text);
  });

  test("slugs from the route", () => {
    expect(isWikiSlug("processos/onboarding")).toBe(true);
    expect(isWikiSlug("a b")).toBe(false);
    expect(wikiSlugOf("processos%2Fonboarding")).toBe("processos/onboarding");
    expect(wikiSlugOf("%E0")).toBeNull();
    expect(wikiSlugOf(undefined)).toBeNull();
  });
});

describe("Continuar lendo", () => {
  test("the last page opened goes first, once, per workspace, and only pages that still exist show", () => {
    let r = withRecent({}, "acme", "a");
    r = withRecent(r, "acme", "b");
    r = withRecent(r, "acme", "a");
    r = withRecent(r, "other", "z");
    expect(r).toEqual({ acme: ["a", "b"], other: ["z"] });
    const pages = [page("A", { slug: "a" }), page("B", { slug: "b" }), page("C", { slug: "c" })];
    expect(continueReading(pages, ["gone", "b", "a", "c"], 2).map((p) => p.slug)).toEqual(["b", "a"]);
  });

  test("what storage holds is read safely", () => {
    expect(parseRecents(null)).toEqual({});
    expect(parseRecents("not json")).toEqual({});
    expect(parseRecents("[1,2]")).toEqual({});
    expect(parseRecents('{"acme":["a",3,"b"],"x":"y"}')).toEqual({ acme: ["a", "b"], x: [] });
  });
});

describe("the title once", () => {
  test("the body's first heading goes when it is the title again, its line kept blank", () => {
    const body = "\n# Product Overview\n\nText\n- [ ] task";
    const out = withoutTitleHeading(body, "product overview");
    expect(out).toBe("\n\n\nText\n- [ ] task");
    expect(out.split("\n")).toHaveLength(body.split("\n").length);
  });

  test("a different first heading, or text first, stays", () => {
    expect(withoutTitleHeading("# Other\nText", "Product")).toBe("# Other\nText");
    expect(withoutTitleHeading("Intro\n# Product", "Product")).toBe("Intro\n# Product");
  });

  test("a very long first line is read in linear time", () => {
    const body = `# a${"\t".repeat(100_000)}a\nText`;
    const started = performance.now();
    expect(withoutTitleHeading(body, "Product")).toBe(body);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
