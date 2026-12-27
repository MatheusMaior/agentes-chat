import { describe, expect, test } from "bun:test";
import {
  codeAndBoldParts,
  detailsAt,
  firstMentioned,
  headingOf,
  INLINE,
  internalIds,
  parseMarkdown,
  readsAsPageTitle,
  tableAt,
  taskLines,
} from "../src/lib/markdown";

describe("mentions", () => {
  test("the first agent a text @mentions, as the backend reads it: any case, never an email", () => {
    const team = [{ handle: "theo" }, { handle: "Lia" }];
    expect(firstMentioned("oi @maria, e @LIA e @theo", team)).toBe(team[1]);
    expect(firstMentioned("@theo!", team)).toBe(team[0]);
    expect(firstMentioned("mande para lia@acme.com.br", team)).toBeUndefined();
    expect(firstMentioned("bom dia, time", team)).toBeUndefined();
  });

  test("an accented name mentions nobody by its first letters; a word in another script right after a handle does", () => {
    const team = [{ handle: "jo" }];
    for (const text of ["@João, pode ver?", "@João".normalize("NFD"), "@Joệ viu"])
      expect(firstMentioned(text, team)).toBeUndefined();
    for (const text of ["@joさん", "@jo你好", "@jo님", "@jo — viu", "“@jo”"])
      expect(firstMentioned(text, team)).toBe(team[0]);
  });
});

const TABLE = [
  "| Gatilho | Exibições | Compras | Taxa |",
  "|---|---|---|---|",
  "| `first_trip_soft` | 67 | 10 | ~15% |",
  "| generic | 435 | 29 | ~6,7% |",
].join("\n");

describe("tables", () => {
  test("a table right under a sentence is still a table (not swallowed by the paragraph)", () => {
    const blocks = parseMarkdown(`Usei a semana desde 18/10:\n${TABLE}\nO primeiro converte melhor.`, { breaks: true });
    expect(blocks.map((b) => b.type)).toEqual(["paragraph", "table", "paragraph"]);
    const table = blocks[1];
    expect(table?.type === "table" && table.rows).toEqual([
      ["`first_trip_soft`", "67", "10", "~15%"],
      ["generic", "435", "29", "~6,7%"],
    ]);
  });

  test("number columns align right; the separator's colons win", () => {
    expect(tableAt(TABLE.split("\n"), 0)?.table.align).toEqual(["left", "right", "right", "right"]);
    const marked = tableAt(["| a | b | c |", "|:---:|:---|---:|", "| x | 1 | y |"], 0);
    expect(marked?.table.align).toEqual(["center", "left", "right"]);
    expect(marked?.next).toBe(3);
  });

  test("an escaped pipe stays in its cell, also at the row's end", () => {
    const table = tableAt(["| Command | Does |", "|---|---|", "| `ls \\| wc` | counts |", "| a | b \\|"], 0)?.table;
    expect(table?.rows).toEqual([
      ["`ls | wc`", "counts"],
      ["a", "b |"],
    ]);
  });

  test("a line with pipes but no rule under it is text", () => {
    expect(tableAt(["a | b", "c | d"], 0)).toBeNull();
    expect(parseMarkdown("a | b\nc | d").map((b) => b.type)).toEqual(["paragraph"]);
  });
});

describe("collapsed details (ADR 0147)", () => {
  const text = [
    "Falta dar acesso ao repositório.",
    "<details>",
    "<summary>Detalhes</summary>",
    "",
    "<details><summary>Mais</summary>",
    "dentro",
    "</details>",
    "```",
    "</details>",
    "```",
    "</details>",
    "Depois.",
  ].join("\n");

  test("a block of its own, right under a sentence; one nested or fenced inside doesn't close it", () => {
    const blocks = parseMarkdown(text, { breaks: true, details: true });
    expect(blocks.map((b) => b.type)).toEqual(["paragraph", "details", "paragraph"]);
    expect(blocks[1]).toEqual({
      type: "details",
      summary: "Detalhes",
      body: "<details><summary>Mais</summary>\ndentro\n</details>\n```\n</details>\n```",
    });
  });

  test("off by default (an editor keeps the source as written), and unclosed it runs to the end", () => {
    expect(parseMarkdown(text).some((b) => b.type === "details")).toBe(false);
    expect(detailsAt(["<details>", "linha"], 0)).toEqual({
      details: { type: "details", summary: "", body: "linha" },
      next: 2,
    });
    expect(detailsAt(["<details open>"], 0)).toBeNull();
  });

  test("on one line, as the prompt shows it, or closed at the end of its last line", () => {
    const one = parseMarkdown(
      "Feito.\n\n<details><summary>Detalhes</summary> O GitHub respondeu 404. </details>\nDepois.",
      {
        breaks: true,
        details: true,
      },
    );
    expect(one.map((b) => b.type)).toEqual(["paragraph", "details", "paragraph"]);
    expect(one[1]).toEqual({ type: "details", summary: "Detalhes", body: "O GitHub respondeu 404." });
    expect(detailsAt(["<details>", "<summary>Mais</summary>", "linha", "fim</details>", "fora"], 0)).toEqual({
      details: { type: "details", summary: "Mais", body: "linha\nfim" },
      next: 4,
    });
    expect(
      detailsAt(["<details><summary>A</summary>", "<details><summary>B</summary>x</details>", "y</details>"], 0),
    ).toEqual({
      details: { type: "details", summary: "A", body: "<details><summary>B</summary>x</details>\ny" },
      next: 3,
    });
  });
});

describe("fenced code", () => {
  test("a fence line with an info string beyond the language opens a block, never loops", () => {
    const blocks = parseMarkdown('Antes.\n```xxxxx {"a":1}\nresto\n```\nDepois.');
    expect(blocks).toEqual([
      { type: "paragraph", text: "Antes." },
      { type: "code", lang: "xxxxx", text: "resto" },
      { type: "paragraph", text: "Depois." },
    ]);
  });

  test("an unclosed fence with an info string runs to the end, as any unclosed block does", () => {
    expect(parseMarkdown('```json {"a":1}\nresto')).toEqual([{ type: "code", lang: "json", text: "resto" }]);
  });

  test("```ts closes and keeps its language", () => {
    expect(parseMarkdown("```ts\nconst a = 1;\n```")).toEqual([{ type: "code", lang: "ts", text: "const a = 1;" }]);
  });
});

test("a [[link]] to no page reads as a page's name; a bracketed sentence doesn't", () => {
  expect(readsAsPageTitle("Plano de férias")).toBe(true);
  expect(readsAsPageTitle("Processos/Onboarding#Primeiro dia")).toBe(true);
  expect(readsAsPageTitle("Ada está verificando os registros de recebimento e envio.")).toBe(false);
  expect(readsAsPageTitle("Isso já foi resolvido?")).toBe(false);
  expect(readsAsPageTitle("a".repeat(81))).toBe(false);
});

test("a title's `code` and **bold**, the rest as typed: no link or mention, nothing half marked", () => {
  expect(codeAndBoldParts("Corrigir `bun test` no **CI** de https://example.com @ana")).toEqual([
    { text: "Corrigir " },
    { text: "bun test", mark: "code" },
    { text: " no " },
    { text: "CI", mark: "bold" },
    { text: " de https://example.com @ana" },
  ]);
  expect(codeAndBoldParts("**Run `bun test`, see [docs](https://example.com)**")).toEqual([
    { text: "Run ", mark: "bold" },
    { text: "bun test", mark: "code" },
    { text: ", see [docs](https://example.com)", mark: "bold" },
  ]);
  expect(codeAndBoldParts("um ` sozinho e **meio")).toEqual([{ text: "um ` sozinho e **meio" }]);
  expect(codeAndBoldParts("vazio: ``")).toEqual([{ text: "vazio: ``" }]);
  expect(codeAndBoldParts("")).toEqual([]);
});

test("a typed name in a line stays as typed: its backticks neither mark it nor pair with the line's own", () => {
  expect(codeAndBoldParts("a`b is down. Run `doctor`.", ["a`b"])).toEqual([
    { text: "a`b" },
    { text: " is down. Run " },
    { text: "doctor", mark: "code" },
    { text: "." },
  ]);
  expect(codeAndBoldParts("`x` **y** and `x` again", ["`x` **y**", null, ""])).toEqual([
    { text: "`x` **y**" },
    { text: " and " },
    { text: "x", mark: "code" },
    { text: " again" },
  ]);
});

describe("lines that look like a block's start but open none", () => {
  test("are read as prose instead of stopping the parser for good", () => {
    for (const [text, types] of [
      ["```foo``` no começo", ["paragraph"]],
      ["Veja:\n```foo```\nfim", ["paragraph", "paragraph"]],
      ["````\ncódigo\n````", ["paragraph", "paragraph"]],
      ["# Título\u2028continua", ["paragraph"]],
    ] as const) {
      expect(parseMarkdown(text, { breaks: true, details: true }).map((b) => b.type)).toEqual([...types]);
    }
  });

  test("a fence with more after its language is still code", () => {
    for (const [open, lang] of [
      ['```ts title="a.ts"', "ts"],
      ["```c#", "c#"],
      ["```ts:src/a.ts", "ts"],
    ] as const) {
      const [block] = parseMarkdown(`${open}\nconst a = 1\n\`\`\``);
      expect(block?.type === "code" && block.lang).toBe(lang);
    }
  });
});

describe("numbered lists", () => {
  test("blank lines between items keep one list, so its numbers go on", () => {
    expect(parseMarkdown("1. a\n\n2. b\n\n3. c")).toEqual([{ type: "list", ordered: true, items: ["a", "b", "c"] }]);
    expect(parseMarkdown("1. **a**\n\n   detail\n\n2. b")).toEqual([
      { type: "list", ordered: true, items: ["**a** detail", "b"] },
    ]);
    // Another kind of list or prose after the blank still ends it.
    expect(parseMarkdown("1. a\n\n- b").map((b) => b.type === "list" && b.ordered)).toEqual([true, false]);
    expect(parseMarkdown("1. a\n\nfim").map((b) => b.type)).toEqual(["list", "paragraph"]);
  });

  test("an indented code block, quote or table after a blank stays a block, and the next item keeps its number", () => {
    for (const detail of ["   ```bash\n   npm i\n   ```", "   > note", "   | x | y |\n   |---|---|\n   | 1 | 2 |"]) {
      const blocks = parseMarkdown(`1. Install:\n\n${detail}\n\n2. Run`);
      expect(blocks.map((b) => b.type)).toEqual([
        "list",
        detail.includes("```") ? "code" : detail.includes(">") ? "quote" : "table",
        "list",
      ]);
      expect(blocks[2]).toEqual({ type: "list", ordered: true, start: 2, items: ["Run"] });
    }
  });

  test("a list that starts past 1 keeps its first number", () => {
    expect(parseMarkdown("intro\n3. c\n4. d")).toEqual([
      { type: "paragraph", text: "intro" },
      { type: "list", ordered: true, start: 3, items: ["c", "d"] },
    ]);
  });
});

describe("nested lists", () => {
  test("an item indented under another nests in it, whatever its marker; back out at the margin", () => {
    const [list] = parseMarkdown("- a\n  - b\n    1. c\n  - d\n- e");
    expect(list).toEqual({
      type: "list",
      ordered: false,
      items: ["a", "b", "c", "d", "e"],
      nest: [
        { level: 0, ordered: false },
        { level: 1, ordered: false },
        { level: 2, ordered: true },
        { level: 1, ordered: false },
        { level: 0, ordered: false },
      ],
    });
    // Under a number, its own width ("1. ") in: three columns.
    const [steps] = parseMarkdown("1. Step\n   - [ ] part\n2. Next");
    expect(steps?.type === "list" && steps.nest?.map((n) => n.level)).toEqual([0, 1, 0]);
    // A flat list stays as it always was, with no `nest`.
    expect(parseMarkdown("- a\n- b")).toEqual([{ type: "list", ordered: false, items: ["a", "b"] }]);
  });

  test("each task box's line, in the order the text draws them, checklists anywhere", () => {
    const text = [
      "## Design", // 0
      "- [ ] sketch", // 1
      "- [x] review", // 2
      "  - [ ] nested", // 3
      "", // 4
      "Copy:", // 5
      "1. [ ] draft", // 6
      "```", // 7
      "- [ ] in code", // 8
      "```", // 9
      "<details><summary>More</summary>", // 10
      "- [ ] hidden", // 11
      "</details>", // 12
    ].join("\n");
    expect(taskLines(text)).toEqual([1, 2, 3, 6]);
  });
});

describe("long lines", () => {
  test("a heading's level and title, without the marks that close it", () => {
    expect(headingOf("## Notes ##")).toEqual({ level: 2, title: "Notes" });
    expect(headingOf("### Plan #")).toEqual({ level: 3, title: "Plan" });
    expect(headingOf("# Título  ")).toEqual({ level: 1, title: "Título" });
    // A word's own mark stays.
    expect(headingOf("## Notes on C#")).toEqual({ level: 2, title: "Notes on C#" });
    expect(headingOf("## C# ##")).toEqual({ level: 2, title: "C#" });
    expect(headingOf("#NoSpace")).toBeNull();
    expect(headingOf("####### seven")).toBeNull();
  });

  test("a very long line is read in linear time", () => {
    const blank = "\t".repeat(100_000);
    const started = performance.now();
    expect(parseMarkdown(`# a${blank}a`)[0]).toEqual({ type: "heading", level: 1, text: `a${blank}a` });
    expect(tableAt(["a | b", `${blank}x`], 0)).toBeNull();
    expect(tableAt(["a | b", "--- | ---", `+${blank}x | 1`], 0)?.table.align).toEqual(["left", "right"]);
    parseMarkdown(`<details>\n<summary></summary>${"</summary>x".repeat(10_000)}\r`);
    // Brackets and addresses nothing closes.
    expect("[".repeat(100_000).match(INLINE)).toBeNull();
    expect("[a](".repeat(25_000).match(INLINE)).toBeNull();
    // An embedded picture's address is a link's whole, however long; many that nothing closes cost their length.
    const picture = `[Logo](data:image/png;base64,${"iVBORw0KGgo".repeat(2_000)}==)`;
    expect(`!${picture} of the orchard`.match(INLINE)?.[4]).toBe(picture);
    expect("[a](data:image/png;base64,".repeat(4_000).match(INLINE)).toBeNull();
    expect(`${"[".repeat(1_000)}a](data:image/png;base64,${"A".repeat(400_000)}`.match(INLINE)).toBeNull();
    // A line separator, as documents paste it, ends no line here.
    expect(parseMarkdown(`<details>${blank}x\u2028y`, { details: true })[0]?.type).toBe("details");
    expect(internalIds(`id${blank}x`)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
