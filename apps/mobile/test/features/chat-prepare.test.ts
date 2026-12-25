import { describe, expect, test } from "bun:test";
import { keys } from "@agenteschat/client";
import { QueryClient } from "@tanstack/react-query";
import { createFrameClock } from "../../src/agent/clock";
import { BLOCKS_KEPT, BLOCKS_KEPT_CHARS, blocksOf, CHAT_TEXT, PAGE_TEXT } from "../../src/features/chat/logic";
import { betweenGestures, idleModules, prepareRecent } from "../../src/features/chat/prepare-screen";
import { prepareOpenings, prepareRows } from "../../src/features/chat/row-text";
import {
  asksOverEnd,
  DIVIDER_KEY,
  dividerInPlace,
  openingDivider,
  openingRowSize,
  type Row,
  tailKeyOf,
  threadPageLoading,
  unreadKey,
} from "../../src/features/chat/screen/rows";
import { message, translator } from "./fixtures";

test("screen code is evaluated once across idle turns, never while away from the list", () => {
  const waiting = new Set<() => void>();
  const ran: number[] = [];
  const warm = idleModules([() => ran.push(1), () => ran.push(2), () => ran.push(3)]);
  const idle = (fn: () => void) => {
    waiting.add(fn);
    return () => waiting.delete(fn);
  };
  function turn() {
    for (const fn of [...waiting]) {
      waiting.delete(fn);
      fn();
    }
  }
  const leave = warm(idle);
  expect(ran).toEqual([]);
  turn();
  expect(ran).toEqual([1]);
  leave();
  turn();
  expect(ran).toEqual([1]);
  warm(idle);
  turn();
  expect(ran).toEqual([1, 2]);
  turn();
  warm(idle);
  expect(ran).toEqual([1, 2, 3]);
  expect(waiting.size).toBe(0);
});

test("on a page the conversation's last message says its time, whatever goes on under it", () => {
  const working = { kind: "wait", key: "wait" } as unknown as Row;
  const browser = { kind: "browser", key: "browser" } as unknown as Row;
  const said = (id: string): Row => ({ kind: "message", key: id, message: message({ id }), grouped: false });
  expect(tailKeyOf([])).toBeNull();
  expect(tailKeyOf([said("one"), said("two")])).toBe("two");
  // Its answer on the way, and a browser at work for it, leave it the last thing said.
  expect(tailKeyOf([said("one"), said("two"), working, browser])).toBe("two");
  // A card or an event after it is newer than what was said: nothing says a time there.
  expect(tailKeyOf([said("one"), { kind: "event", key: "event" } as unknown as Row])).toBeNull();
});

const reads = { t: await translator("pt-BR"), language: "pt-BR", myHandle: "ada", names: false };
const row = (i: number) => ({
  kind: "message" as const,
  key: String(i),
  message: message({ id: String(i), body: `**row ${i}**` }),
  grouped: false,
});

test("opening a moved question waits for the reply even when the cached root reports zero replies", () => {
  const root = { id: "root" };
  const read = { data: [root], isLoading: false, isFetching: true, isPlaceholderData: false };
  expect(threadPageLoading(read, 0, "question")).toBe(true);
  expect(threadPageLoading(read, undefined, "question")).toBe(true);
  expect(threadPageLoading(read, 0, null)).toBe(false);
  expect(threadPageLoading(read, 0, root.id)).toBe(false);
  expect(threadPageLoading({ ...read, isFetching: false }, 0, "gone")).toBe(false);
  expect(threadPageLoading({ ...read, data: [root, { id: "question" }] }, 1, "question")).toBe(false);
  expect(threadPageLoading({ ...read, isPlaceholderData: true }, 1, null)).toBe(true);
  expect(threadPageLoading({ ...read, isPlaceholderData: true }, 0, null)).toBe(false);
});

describe("opening directly on the unread line", () => {
  const before = message({ id: "before", createdAt: "2026-12-01T11:00:00Z" });
  const mine = message({ id: "mine", author: { type: "person", id: "me" }, createdAt: "2026-12-01T11:01:00Z" });
  const reply = message({ id: "reply", author: { type: "agent", id: "a1" }, createdAt: "2026-12-01T11:02:00Z" });
  const list = [before, mine, reply];
  const rows = list.map((message, i) => ({ ...row(i), message }));
  const marker: Row = { key: DIVIDER_KEY, kind: "unseen" };
  const shown = [...rows.slice(0, 2), marker, ...rows.slice(2)];
  const start = { at: before.createdAt };

  test("skip my own row, use the row key even if it isn't the message id, keep space below the bar", () => {
    const key = unreadKey(rows, list, start, "me");
    expect(key).toBe("2");
    expect(openingDivider(shown, key, 112)).toEqual({ index: 2, viewOffset: 112, viewPosition: 0 });
    expect(unreadKey(rows, list, { at: null }, "me")).toBe("0");
    expect(openingDivider([marker, ...rows], "0", 8)?.index).toBe(0);
  });

  test("a missing or moved row never anchors the wrong conversation page", () => {
    expect(unreadKey(rows, list.slice(0, 2), start, "me")).toBeNull();
    expect(unreadKey(rows.slice(0, 2), list, start, "me")).toBeNull();
    expect(openingDivider(rows, "2", 96)).toBeNull();
    expect(openingDivider(shown, null, 96)).toBeNull();
    expect(openingDivider(shown, "1", 96)).toBeNull();
  });

  test("skip a second scroll only if the initial position is visible and still correct", () => {
    const target = openingDivider(shown, "2", 112);
    if (!target) throw Error("missing read point");
    const state = { start: 1, end: 3, indexByKey: (key: string) => shown.findIndex((r) => r.key === key) };
    expect(dividerInPlace(target, "2", 112, state)).toBe(true);
    expect(dividerInPlace(target, "2", 96, state)).toBe(false);
    expect(dividerInPlace(target, "1", 112, state)).toBe(false);
    expect(dividerInPlace(target, "2", 112, { ...state, start: 3 })).toBe(false);
    expect(dividerInPlace(target, "2", 112, { ...state, end: 1 })).toBe(false);
    expect(dividerInPlace(target, "2", 112, { ...state, indexByKey: () => undefined })).toBe(false);
  });
});

describe("a request sure to be out of view as a conversation opens at its end", () => {
  const look = {
    style: "comfortable" as const,
    tone: "light" as const,
    fill: null,
    names: true,
    faces: true,
    text: PAGE_TEXT.md,
  };
  const at = { room: 600, width: 390, fontScale: 1, meId: "me", look };
  const said = (id: string, body: string, over: Partial<Row> = {}): Row =>
    ({ kind: "message", key: id, message: message({ id, body }), grouped: false, ...over }) as Row;
  const ask = (id: string, messageId: string) => ({ id, messageId });
  // Two lines each on a phone, a name over them and the air of a turn.
  const after = (n: number, over?: Partial<Row>) =>
    Array.from({ length: n }, (_, i) => said(`after${i}`, "Ficou pronto agora. ".repeat(4), over));

  test("what came after it fills the room by itself, or the look at the placed list says", () => {
    const asked = said("asks", "Posso fazer o merge?");
    expect(asksOverEnd([ask("a1", "asks")], [asked, ...after(8)], at)).toEqual(["a1"]);
    expect(asksOverEnd([ask("a1", "asks")], [asked, ...after(3)], at)).toEqual([]);
    expect(asksOverEnd([ask("a1", "asks")], [...after(8), asked], at)).toEqual([]);
    // A larger room or smaller words show more of the conversation.
    expect(asksOverEnd([ask("a1", "asks")], [asked, ...after(8)], { ...at, room: 1200 })).toEqual([]);
    expect(asksOverEnd([ask("a1", "asks")], [asked, ...after(3)], { ...at, fontScale: 2 })).toEqual(["a1"]);
  });

  test("each request by its own message, and one with no message here is never said", () => {
    const rows = [said("one", "Pode?"), ...after(8), said("two", "E este?")];
    expect(asksOverEnd([ask("a1", "one"), ask("a2", "one"), ask("b", "two"), ask("c", "gone")], rows, at)).toEqual([
      "a1",
      "a2",
    ]);
    expect(asksOverEnd([], rows, at)).toEqual([]);
  });

  test("a row counts for the least it can take: what isn't drawn as words counts for nothing", () => {
    const asked = said("asks", "Posso fazer o merge?");
    const link = Array.from({ length: 6 }, (_, i) => said(`l${i}`, `[nota](https://example.com/${"x".repeat(900)})`));
    expect(asksOverEnd([ask("a1", "asks")], [asked, ...link], at)).toEqual([]);
    // Lines of a report and events are short whatever they hold, and what an agent is doing comes and goes.
    expect(asksOverEnd([ask("a1", "asks")], [asked, ...after(20, { stack: "line" } as Partial<Row>)], at)).toEqual([]);
    const events = after(20).map((r) =>
      r.kind === "message" ? { ...r, message: { ...r.message, meta: { bodyCode: "call_recap" } } } : r,
    );
    expect(asksOverEnd([ask("a1", "asks")], [asked, ...events], at)).toEqual([]);
    const live = Array.from({ length: 20 }, (_, i) => ({ kind: "wait", key: `w${i}` }) as unknown as Row);
    expect(asksOverEnd([ask("a1", "asks")], [asked, ...live], at)).toEqual([]);
    // One endless message may show only its start.
    expect(asksOverEnd([ask("a1", "asks")], [asked, said("long", "a ".repeat(20_000))], at)).toEqual([]);
  });
});

describe("sizing the first viewport of a chat", () => {
  const phone = { width: 390, height: 844 };
  const bubbles = { style: "bubbles", text: null } as const;
  const history = (body: string) =>
    Array.from({ length: 32 }, (_, i) => ({ ...row(i), message: message({ id: String(i), body }) }));
  const small = history("ok");
  const replies = history("A paragraph of an answer. ".repeat(8));

  test("short messages, short chats and views without a measured size keep the usual allocation", () => {
    expect(openingRowSize(small, phone, 1, bubbles)).toBe(72);
    expect(openingRowSize(replies.slice(-3), phone, 1, bubbles)).toBe(72);
    expect(openingRowSize(replies, null, 1, bubbles)).toBe(72);
    expect(openingRowSize([], phone, 1, bubbles)).toBe(72);
    expect(openingRowSize(replies, { ...phone, height: 0 }, 1, bubbles)).toBe(72);
  });

  test("only the tail changes the opening, including explicit line breaks, text size and available width", () => {
    const size = openingRowSize(replies, phone, 1, bubbles);
    expect(size).toBeGreaterThan(144);
    expect(openingRowSize([...replies, ...small], phone, 1, bubbles)).toBe(72);
    expect(openingRowSize([...small, ...replies], phone, 1, bubbles)).toBe(size);
    expect(openingRowSize(history("one\ntwo\nthree\nfour"), phone, 1, bubbles)).toBeGreaterThan(72);
    expect(openingRowSize(replies, { ...phone, width: 720 }, 1, bubbles)).toBeLessThan(size);
    expect(openingRowSize(replies, phone, 1.3, bubbles)).toBeGreaterThan(size);
    expect(openingRowSize(replies, phone, 1, { ...bubbles, text: CHAT_TEXT.xs })).toBeLessThan(size);
  });

  test("a page's words run wider than a bubble's, so the same reply is expected shorter", () => {
    const text = CHAT_TEXT.md;
    const page = openingRowSize(replies, phone, 1, { style: "comfortable", text });
    expect(page).toBeLessThan(openingRowSize(replies, phone, 1, { style: "bubbles", text }));
  });

  test("huge replies and markers keep room for other rows, even with accessibility text", () => {
    const old: Row = {
      ...row(0),
      get message(): never {
        throw Error("read outside the viewport");
      },
    };
    const big = history("x".repeat(100_000));
    const size = openingRowSize([old, ...big], phone, 3, bubbles);
    expect(size).toBe(240);
    expect(openingRowSize([...big, { kind: "unseen", key: "unread" }], phone, 1, bubbles)).toBeLessThan(size);
    expect(openingRowSize([old, ...small], { ...phone, height: 2000 }, 1, bubbles)).toBe(72);
  });

  test("sample the unread viewport first, then fill above it when the last messages fit", () => {
    const size = openingRowSize(replies, phone, 1, bubbles);
    expect(openingRowSize([...small, ...replies, ...small], phone, 1, bubbles, small.length)).toBe(size);
    expect(openingRowSize([...small, ...replies], phone, 1, bubbles, 0)).toBe(72);
    expect(openingRowSize([...replies, ...small.slice(-1)], phone, 1, bubbles, replies.length)).toBeGreaterThan(72);
  });
});

function idleQueue() {
  const pending = new Set<() => void>();
  const idle = (run: () => void) => {
    pending.add(run);
    return () => pending.delete(run);
  };
  const flush = () => {
    for (const run of pending) {
      pending.delete(run);
      run();
    }
  };
  return { idle, flush, pending };
}

describe("preparing messages during idle time", () => {
  test("each page as it comes in, without fetching anything or watching other workspaces", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, structuralSharing: false } } });
    const { idle, flush, pending } = idleQueue();
    const seen = new Set<string>();
    const page = (org: string, channel: string, id: string) => {
      qc.setQueryData(keys.messages(org, channel), [
        {
          ...message({ id }),
          get body() {
            seen.add(id);
            return id;
          },
        },
      ]);
    };
    page("home", "a", "cached");
    const leave = prepareRecent(qc, "home", ["a", "b", "c", "d"], reads, idle);
    expect(qc.getQueryCache().getAll()).toHaveLength(1);
    flush();
    expect([...seen]).toEqual(["cached"]);
    page("elsewhere", "b", "other");
    page("home", "z", "unrelated");
    expect(pending.size).toBe(0);
    page("home", "b", "second");
    page("home", "a", "news");
    expect(pending.size).toBe(1);
    expect([...seen]).toEqual(["cached"]);
    flush();
    expect([...seen].sort()).toEqual(["cached", "news", "second"]);
    page("home", "d", "fourth");
    leave();
    page("home", "d", "changed-again");
    expect(pending.size).toBe(0);
    flush();
    expect(seen.size).toBe(3);
    qc.clear();
  });

  test("a fling pauses the queue, the next idle turn resumes it and blur cancels either wait", () => {
    const { idle, flush, pending } = idleQueue();
    let tick: (() => void) | undefined;
    const clock = createFrameClock(25, {
      now: () => 0,
      setInterval(fn) {
        tick = fn;
        return 1;
      },
      clearInterval() {
        tick = undefined;
      },
    });
    const schedule = betweenGestures(clock, idle);
    let calls = 0;
    const run = () => calls++;
    schedule(run);
    const stop = clock.holdIdle();
    flush();
    expect(pending.size).toBe(0);
    expect(clock.running).toBe(false);
    clock.setPaused(true);
    stop();
    expect(clock.running).toBe(false);
    clock.setPaused(false);
    tick?.();
    expect(calls).toBe(0);
    expect(clock.running).toBe(false);
    expect(pending.size).toBe(1);
    const landed = clock.hold();
    flush();
    landed();
    tick?.();
    flush();
    expect(calls).toBe(1);

    const release = clock.holdIdle();
    const leave = schedule(run);
    flush();
    leave();
    release();
    expect(clock.running).toBe(false);
    const cancelIdle = schedule(run);
    cancelIdle();
    flush();
    expect(calls).toBe(1);
  });

  test("an opening reads only a short tail of each cached page, newest first, skipping thread replies", () => {
    const touched = new Set<number>();
    const page = (start: number) =>
      Array.from({ length: 80 }, (_, i) => ({
        ...row(start + i).message,
        threadId: i === 78 ? "thread" : null,
        get body() {
          touched.add(start + i);
          return "**hello**";
        },
      }));
    const { idle, flush } = idleQueue();
    prepareOpenings([page(0), page(100)], reads, idle);
    expect(touched.size).toBe(0);
    flush();
    expect([...touched].slice(0, 2)).toEqual([79, 77]);
    expect(touched.has(67)).toBe(false);
    expect(touched.has(178)).toBe(false);
    expect(touched.has(179)).toBe(true);
    expect(touched.size).toBe(22);
  });

  test("leaving home cancels preparation before any words are read", () => {
    const { idle, flush, pending } = idleQueue();
    let readsOfBody = 0;
    const sample = {
      ...row(1).message,
      get body() {
        readsOfBody++;
        return "hi";
      },
    };
    const cancel = prepareOpenings([[sample]], reads, idle);
    expect(pending.size).toBe(1);
    cancel();
    flush();
    expect(readsOfBody).toBe(0);
  });

  test("history longer than the text cache never evicts the rows about to show", () => {
    const messages = Array.from({ length: BLOCKS_KEPT + 50 }, (_, i) => row(i));
    const last = messages.at(-1)?.message;
    if (!last) throw new Error("Expected a latest message");
    const prepared = blocksOf(last.body);
    const { idle, flush } = idleQueue();
    prepareRows(messages, reads, idle);
    flush();
    expect(blocksOf(last.body)).toBe(prepared);
  });

  test("a jump before the first idle slice warms both sides of the new position, ignoring distant history", () => {
    const touched = new Set<number>();
    const rows = Array.from({ length: 2000 }, (_, i) => {
      const item = row(i);
      return {
        ...item,
        get message() {
          touched.add(i);
          return item.message;
        },
      };
    });
    let first = 1990;
    const { idle, flush } = idleQueue();
    prepareRows(rows, reads, idle, () => first);
    expect(touched.size).toBe(0);
    first = 600;
    flush();
    expect(touched.has(600)).toBe(true);
    expect(touched.has(590)).toBe(true);
    expect(touched.has(610)).toBe(true);
    expect(touched.has(1990)).toBe(false);
    expect(touched.size).toBeLessThan(100);
  });

  test("no speculative work on an empty page or a body too big to cache", () => {
    const { idle, flush, pending } = idleQueue();
    prepareRows([], reads, idle);
    expect(pending.size).toBe(0);
    const huge = row(0);
    huge.message.body = "a".repeat(BLOCKS_KEPT_CHARS + 1);
    let parsed = false;
    Object.defineProperty(huge.message, "meta", {
      get: () => {
        parsed = true;
        return null;
      },
    });
    prepareRows([huge], reads, idle);
    flush();
    expect(parsed).toBe(false);
  });

  test("a drag or a screen losing focus can cancel pending work", () => {
    const { idle, flush, pending } = idleQueue();
    const cancel = prepareRows([row(1)], reads, idle);
    expect(pending.size).toBe(1);
    cancel();
    expect(pending.size).toBe(0);
    flush();
  });
});
