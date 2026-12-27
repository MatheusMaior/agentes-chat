import { expect, test } from "bun:test";
import {
  DRAFT_TTL_MS,
  type DraftFile,
  draftKeyOf,
  MAX_DRAFTS,
  readDraftBook,
  withDraft,
  withDraftFiles,
} from "../src/lib/composer-drafts";

const NOW = Date.parse("2026-11-02T12:00:00.000Z");

test("a thread's composer has its own draft; a channel's (or DM's) is the channel's", () => {
  expect(draftKeyOf("c1")).toBe("channel:c1");
  expect(draftKeyOf("c1", null)).toBe("channel:c1");
  expect(draftKeyOf("c1", "t1")).toBe("thread:t1");
});

test("a typed text is kept and read back; a blank one removes the entry", () => {
  let book = withDraft({}, "channel:c1", "half a thought", NOW);
  book = withDraft(book, "thread:t1", "reply", NOW);
  const read = readDraftBook(JSON.stringify(book), NOW + 1000);
  expect(read["channel:c1"]).toEqual({ text: "half a thought", at: NOW });
  expect(read["thread:t1"]?.text).toBe("reply");
  expect(withDraft(read, "channel:c1", "   ", NOW)["channel:c1"]).toBeUndefined();
});

test("nothing, broken JSON or the wrong shape read as an empty book; bad and blank entries are skipped", () => {
  expect(readDraftBook(null, NOW)).toEqual({});
  expect(readDraftBook("{oops", NOW)).toEqual({});
  expect(readDraftBook("[1,2]", NOW)).toEqual({});
  const raw = JSON.stringify({
    a: { text: "ok", at: NOW },
    b: { text: 3, at: NOW },
    c: { text: "  ", at: NOW },
    d: "text",
  });
  expect(Object.keys(readDraftBook(raw, NOW))).toEqual(["a"]);
});

test("old drafts expire", () => {
  const raw = JSON.stringify({
    old: { text: "old", at: NOW - DRAFT_TTL_MS - 1 },
    recent: { text: "new", at: NOW - 1 },
  });
  expect(Object.keys(readDraftBook(raw, NOW))).toEqual(["recent"]);
});

test("the book keeps only the most recent drafts", () => {
  let book = {};
  for (let i = 0; i < MAX_DRAFTS + 5; i++) book = withDraft(book, `channel:${i}`, `text ${i}`, NOW + i);
  const keys = Object.keys(book);
  expect(keys).toHaveLength(MAX_DRAFTS);
  expect(keys).not.toContain("channel:0");
  expect(keys).toContain(`channel:${MAX_DRAFTS + 4}`);
});

const PRINT: DraftFile = { id: "f-1", name: "print.png", size: 4 };

test("files waiting in a composer are kept with its text, each kept when the other changes", () => {
  let book = withDraftFiles({}, "channel:c1", [], [PRINT], NOW);
  expect(readDraftBook(JSON.stringify(book), NOW)["channel:c1"]).toEqual({ text: "", files: [PRINT], at: NOW });
  expect(readDraftBook(JSON.stringify(book), NOW + DRAFT_TTL_MS + 1)).toEqual({});
  book = withDraft(book, "channel:c1", "look", NOW + 1);
  expect(book["channel:c1"]).toEqual({ text: "look", files: [PRINT], at: NOW + 1 });
  expect(withDraft(book, "channel:c1", "", NOW + 2)["channel:c1"]).toEqual({ text: "", files: [PRINT], at: NOW + 2 });
  // Taking a file out makes the draft no younger.
  book = withDraftFiles(book, "channel:c1", [PRINT], [], NOW + 2);
  expect(book["channel:c1"]).toEqual({ text: "look", at: NOW + 1 });
  expect(withDraft(book, "channel:c1", "", NOW)["channel:c1"]).toBeUndefined();
});

test("two tabs on one conversation: each changes only the files it added or took out", () => {
  const notes: DraftFile = { id: "f-2", name: "notes.txt", size: 2 };
  const plan: DraftFile = { id: "f-3", name: "plan.pdf", size: 9 };
  const files = (book: ReturnType<typeof withDraftFiles>) => book["channel:c1"]?.files?.map((f) => f.id);
  const first = withDraftFiles({}, "channel:c1", [], [PRINT], NOW);
  // The second tab never saw the first one's file.
  const both = withDraftFiles(first, "channel:c1", [], [notes], NOW);
  expect(files(both)).toEqual(["f-1", "f-2"]);
  // The first tab sent its own; the second, which still lists it, adds one more: it doesn't come back.
  const sent = withDraftFiles(both, "channel:c1", [PRINT], [], NOW);
  expect(files(withDraftFiles(sent, "channel:c1", [PRINT, notes], [PRINT, notes, plan], NOW))).toEqual(["f-2", "f-3"]);
});

test("a stored file of the wrong shape is skipped; an entry left with nothing goes", () => {
  const raw = JSON.stringify({
    a: { text: "", files: [PRINT, { id: "f-2", name: "x" }], at: NOW },
    b: { text: "", files: [{ id: 3 }], at: NOW },
    c: { text: "", files: "print.png", at: NOW },
  });
  expect(readDraftBook(raw, NOW)).toEqual({ a: { text: "", files: [PRINT], at: NOW } });
});
