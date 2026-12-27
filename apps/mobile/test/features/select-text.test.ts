import { describe, expect, test } from "bun:test";
import { LIST_DEPTH_INDENT, PAGE_TEXT_RHYTHM, TEXT_RHYTHM } from "../../src/features/chat/logic";
import {
  quotedPassage,
  selectableText,
  selectWordsOf,
  WORDS_LIST_INDENT,
  WORDS_QUOTE_INDENT,
} from "../../src/features/chat/select-words";

/** Where `part` starts in `text`, and where it ends. */
const at = (text: string, part: string) => {
  const start = text.indexOf(part);
  return { start, end: start + part.length };
};

describe("Select text, in a sheet of its own", () => {
  test("the words as one text, their marks as runs over it", () => {
    const words = selectWordsOf("Hi **Ana**, see [the plan](https://example.com) and `npm test`.");
    expect(words.text).toBe("Hi Ana, see the plan and npm test.");
    expect(words.runs).toEqual([
      { ...at(words.text, "Ana"), bold: true },
      { ...at(words.text, "the plan"), link: true },
      { ...at(words.text, "npm test"), mono: true, plate: true, size: "code" },
    ]);
    expect(words.paragraphs).toEqual([{ start: 0, end: words.text.length, gap: 0, indent: 0, line: "body" }]);
  });

  test("a link and code in bold keep both marks", () => {
    const words = selectWordsOf("**See [the plan](https://example.com), run `npm test`**");
    expect(words.text).toBe("See the plan, run npm test");
    expect(words.runs).toEqual([
      { ...at(words.text, "See "), bold: true },
      { ...at(words.text, "the plan"), bold: true, link: true },
      { ...at(words.text, ", run "), bold: true },
      { ...at(words.text, "npm test"), bold: true, mono: true, plate: true, size: "code" },
    ]);
  });

  test("each block a paragraph, the room above it a conversation's (`blockGap`)", () => {
    const words = selectWordsOf(
      "## Resumo\nFechamos três decisões:\n1. A capa\n2. O lançamento\n\nSe atrasar, avisamos.",
    );
    expect(words.text).toBe("Resumo\nFechamos três decisões:\n1.\tA capa\n2.\tO lançamento\nSe atrasar, avisamos.");
    expect(words.paragraphs.map((p) => [words.text.slice(p.start, p.end), p.gap])).toEqual([
      ["Resumo", 0],
      ["Fechamos três decisões:", TEXT_RHYTHM.underHeading],
      ["1.\tA capa", TEXT_RHYTHM.intoList],
      ["2.\tO lançamento", TEXT_RHYTHM.item],
      ["Se atrasar, avisamos.", TEXT_RHYTHM.block],
    ]);
    // A heading in the ink, a step over the words; a list's marks quiet.
    expect(words.runs[0]).toEqual({ ...at(words.text, "Resumo"), bold: true, size: "heading", tone: "ink" });
    expect(words.paragraphs[0]?.line).toBe("heading");
    expect(words.runs.filter((r) => r.tone === "faint").map((r) => words.text.slice(r.start, r.end))).toEqual([
      "1.",
      "2.",
    ]);
  });

  test("a page's words keep a page's room between them, inside a closed block's words too", () => {
    const gaps = selectWordsOf(
      "## Resumo\nTrês decisões:\n- A capa\n- O preço\n\n<details><summary>Mais</summary>\n\n- Um\n- Dois\n\n</details>",
      true,
    ).paragraphs.map((p) => p.gap);
    const page = PAGE_TEXT_RHYTHM;
    expect(gaps).toEqual([0, page.underHeading, page.intoList, page.item, page.block, page.intoList, page.item]);
  });

  test("a list's items hang from their marks, their words in one column whatever the widest mark", () => {
    const items = Array.from({ length: 10 }, (_, i) => `${i + 1}. item`).join("\n");
    const words = selectWordsOf(items);
    expect(words.paragraphs).toHaveLength(10);
    for (const p of words.paragraphs) {
      expect(p).toMatchObject({ indent: WORDS_LIST_INDENT, marker: "10.", hang: true });
    }
    expect(selectWordsOf("- one\n- two").paragraphs.map((p) => p.marker)).toEqual(["•", "•"]);
  });

  test("nested list markers and their words are indented together", () => {
    const words = selectWordsOf("- Parent\n  9. Child\n  10. Another child\n- Sibling\n  0. Restart");
    expect(words.text).toBe("•\tParent\n9.\tChild\n10.\tAnother child\n•\tSibling\n0.\tRestart");
    const root = { indent: WORDS_LIST_INDENT, marker: "•", hang: true };
    const child = { indent: WORDS_LIST_INDENT + LIST_DEPTH_INDENT, markerIndent: LIST_DEPTH_INDENT, hang: true };
    expect(words.paragraphs).toMatchObject([
      root,
      { ...child, marker: "10." },
      { ...child, marker: "10." },
      root,
      { ...child, marker: "0." },
    ]);
  });

  test("a line break inside a block keeps its indent, with no room of its own", () => {
    const words = selectWordsOf("Before\n\n> one\n> two\n\nplain\nsoft break");
    expect(words.paragraphs.map((p) => [words.text.slice(p.start, p.end), p.gap, p.indent])).toEqual([
      ["Before", 0, 0],
      ["one", TEXT_RHYTHM.block, WORDS_QUOTE_INDENT],
      ["two", 0, WORDS_QUOTE_INDENT],
      ["plain", TEXT_RHYTHM.block, 0],
      ["soft break", 0, 0],
    ]);
    const code = selectWordsOf("```\nconst a = 1;\nconst b = 2;\n```");
    expect(code.paragraphs.map((p) => [p.gap, p.line])).toEqual([
      [0, "code"],
      [0, "code"],
    ]);
    expect(code.runs).toEqual([{ start: 0, end: code.text.length, mono: true, size: "code" }]);
  });

  test("a quote in from the edge and quieter, a table's rows on lines of their own", () => {
    const quote = selectWordsOf("> quoted line\n\nAfter");
    expect(quote.paragraphs[0]).toMatchObject({ indent: WORDS_QUOTE_INDENT, line: "body" });
    expect(quote.runs).toEqual([{ ...at(quote.text, "quoted line"), tone: "muted" }]);
    const table = selectWordsOf("| a | b |\n|---|---|\n| 1 | 2 |");
    expect(table.text).toBe("a · b\n1 · 2");
    expect(table.paragraphs.map((p) => p.gap)).toEqual([0, TEXT_RHYTHM.item]);
    expect(table.runs.filter((r) => r.bold).map((r) => table.text.slice(r.start, r.end))).toEqual(["a", "b"]);
  });

  test("a passage quoted from it reads as the field takes it", () => {
    expect(quotedPassage("1.\tA capa\n2.\tO lançamento ")).toBe("1. A capa\n2. O lançamento");
  });

  test("a build without the text view shows the words as plain text: blocks apart, list marks kept", () => {
    expect(selectableText("Hi **Ana**, see [the plan](https://example.com).\n\n- one\n- two")).toBe(
      "Hi Ana, see the plan.\n\n• one\n• two",
    );
    expect(selectableText("1. first\n2. second")).toBe("1. first\n2. second");
    expect(selectableText("- Parent\n  3. Child\n- Sibling")).toBe("• Parent\n  3. Child\n• Sibling");
    expect(selectableText("## Title\nWords under it")).toBe("Title\n\nWords under it");
    expect(selectableText("```\nconst a = 1;\n```")).toBe("const a = 1;");
    expect(selectableText("   ")).toBe("");
  });
});
