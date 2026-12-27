import { expect, test } from "bun:test";
import { parseMarkdown } from "@agenteschat/ui/markdown";
import {
  draftQuotes,
  forgetQuotes,
  insertQuote,
  MAX_QUOTES,
  passageOf,
  postedQuotes,
  QUOTE_CHARS,
  quoteLines,
  quotePassage,
  rememberQuote,
} from "../src/lib/quotes";

const ID = "0193b6a4-7c1e-7d2a-9f3b-1a2b3c4d5e6f";

test("a quote goes in on lines of its own, the caret on the line under it", () => {
  expect(insertQuote("", 0, "  Rodar na sexta  ")).toEqual({ text: "> Rodar na sexta\n", caret: 17 });
  // After words: a blank line first, so they stay a paragraph of their own.
  const one = insertQuote("Na quinta.", 10, "e-mail no sábado");
  expect(one.text).toBe("Na quinta.\n\n> e-mail no sábado\n");
  expect(one.caret).toBe(one.text.length);
  // Above an earlier comment: the words after the caret start the line under it.
  const above = insertQuote("> a\nNa quinta.", 0, "b");
  expect(above.text).toBe("> b\n> a\nNa quinta.");
  expect(above.caret).toBe(4);
  // A passage of several paragraphs stays one quote.
  expect(insertQuote("", 0, "um\n\n\n\ndois").text).toBe("> um\n>\n> dois\n");
});

test("quotes and comments read as quotes and paragraphs once sent", () => {
  let draft = insertQuote("", 0, "sexta de manhã").text;
  draft += "Na quinta.";
  draft = insertQuote(draft, draft.length, "10h de sábado").text;
  draft += "Segunda, 9h.";
  expect(parseMarkdown(draft, { breaks: true }).map((b) => b.type)).toEqual([
    "quote",
    "paragraph",
    "quote",
    "paragraph",
  ]);
});

test("a long passage is cut; an empty one changes nothing", () => {
  const long = quotePassage("a".repeat(QUOTE_CHARS + 50));
  expect(long.length).toBe(QUOTE_CHARS);
  expect(long.endsWith("…")).toBe(true);
  expect(insertQuote("oi", 2, "   ")).toEqual({ text: "oi", caret: 2 });
});

test("only the quotes still in the draft go, in the order they appear, at most MAX_QUOTES", () => {
  const key = "thread:t1";
  rememberQuote(key, "primeiro", { kind: "message", messageId: ID });
  rememberQuote(key, "apagado", { kind: "message", messageId: ID });
  rememberQuote(key, "do documento", { kind: "file", artifactId: ID });
  const body = "> do documento\nsim\n\n> primeiro\nnão";
  expect(draftQuotes(key, body).map((q) => q.text)).toEqual(["do documento", "primeiro"]);
  for (let i = 0; i < MAX_QUOTES + 5; i++) rememberQuote(key, `trecho ${i}`, { kind: "message", messageId: ID });
  const many = Array.from({ length: MAX_QUOTES + 5 }, (_, i) => `> trecho ${i}\n`).join("\n");
  expect(draftQuotes(key, many)).toHaveLength(MAX_QUOTES);
  forgetQuotes(key);
  expect(draftQuotes(key, body)).toEqual([]);
});

test("what the post carries: each passage with its source's id; a message still on its way is left out", () => {
  expect(
    postedQuotes({
      quotes: [
        { text: "a", source: { kind: "message", messageId: ID } },
        { text: "b", source: { kind: "file", artifactId: ID } },
        { text: "c", source: { kind: "message", messageId: "local-123" } },
      ],
    }),
  ).toEqual([
    { text: "a", messageId: ID },
    { text: "b", artifactId: ID },
  ]);
  expect(postedQuotes(undefined)).toEqual([]);
});

test("quote lines are another message's only while they say its passage", () => {
  const ada = { type: "agent", id: "a-1" };
  const from = { kind: "message", messageId: ID, threadId: "t-1", author: ada, authorName: "Ada" };
  const text = "- one\n\n  two";
  const meta = {
    quotes: [
      { text: "a file's words", source: { kind: "file", artifactId: ID, title: "Plan" } },
      // Not yet read by the server: no author.
      { text: "bare", source: { kind: "message", messageId: ID } },
      { text, source: from },
      { text: "gone", source: { ...from, deleted: true } },
      { text: "changed", source: { ...from, editedSince: true } },
    ],
  };
  const [block] = parseMarkdown(`${quoteLines(text)}\nAgreed.`, { breaks: true });
  const words = block?.type === "quote" ? block.lines.join("\n") : "";
  expect(passageOf(meta, words)).toEqual({
    text,
    messageId: ID,
    threadId: "t-1",
    author: ada,
    authorName: "Ada",
    edited: false,
    deleted: false,
  } as never);
  expect(passageOf(meta, "gone")).toMatchObject({ deleted: true });
  expect(passageOf(meta, "changed")).toMatchObject({ edited: true });
  for (const other of ["gone today", "a file's words", "bare", ""]) expect(passageOf(meta, other)).toBeNull();
  expect(passageOf(undefined, words)).toBeNull();
});
