import { describe, expect, test } from "bun:test";
import { anchorShift, listMover, markDrawn, SCROLL_QUIET_MS, topInList } from "@/chat/anchor";

describe("the list holds its place without scroll anchoring", () => {
  test("a row above the top edge that grows from its placeholder moves the list by as much", () => {
    // Ended at 400 + 56 = 456, above scrollTop 1000: drawn at 320, everything under it went down 264.
    expect(anchorShift([{ top: 400, before: 56, after: 320 }], 1000)).toBe(264);
  });

  test("a row that shrinks above the edge pulls the list back", () => {
    expect(anchorShift([{ top: 400, before: 320, after: 56 }], 1000)).toBe(-264);
  });

  test("a row crossing the top edge, or under it, grows in place", () => {
    expect(anchorShift([{ top: 980, before: 56, after: 320 }], 1000)).toBe(0);
    expect(anchorShift([{ top: 1200, before: 56, after: 320 }], 1000)).toBe(0);
  });

  test("a row ending exactly at the edge counts as above it", () => {
    expect(anchorShift([{ top: 944, before: 56, after: 100 }], 1000)).toBe(44);
  });

  test("several at once, in any order: each is placed where it was before the rows above it grew", () => {
    // Before: A at 100 (56 tall), B at 900 (56 tall, ending at 956). A grew by 200, so B now sits at 1100.
    const rows = [
      { top: 1100, before: 56, after: 156 },
      { top: 100, before: 56, after: 256 },
    ];
    expect(anchorShift(rows, 1000)).toBe(300);
    // A third one that was under the edge stays out of it, even though it now reads as further down.
    expect(anchorShift([...rows, { top: 1400, before: 56, after: 500 }], 1000)).toBe(300);
  });

  test("nothing changed, nothing moves", () => {
    expect(anchorShift([], 1000)).toBe(0);
    expect(anchorShift([{ top: 10, before: 80, after: 80 }], 1000)).toBe(0);
  });
});

describe("where a row stands in its list", () => {
  test("its place in the content, whatever the list is scrolled to", () => {
    const box = (top: number) => ({ getBoundingClientRect: () => ({ top }) }) as unknown as HTMLElement;
    const list = Object.assign(box(100), { scrollTop: 900 });
    // On screen 40 px under the list's top edge, scrolled 900 down: 940 into its content.
    expect(topInList(list, box(140))).toBe(940);
  });
});

describe("a shift waits for a touch scroll to go quiet (iOS stops momentum on a scrollTop write)", () => {
  // Safari unless told otherwise: the test DOM's `CSS.supports` says yes to everything.
  const setup = (anchors = false) => {
    let now = 0;
    const timers: { at: number; run: () => void }[] = [];
    const on = new Map<string, (e: Event) => void>();
    const vars = new Map<string, string>();
    const list = {
      scrollTop: 1000,
      dataset: {} as DOMStringMap,
      style: { setProperty: (k: string, v: string) => vars.set(k, v), removeProperty: (k: string) => vars.delete(k) },
      addEventListener: (type: string, run: (e: Event) => void) => on.set(type, run),
      getBoundingClientRect: () => ({ top: 100 }),
    };
    const el = list as unknown as HTMLElement;
    const move = listMover(el, {
      now: () => now,
      later: (run, ms) => timers.push({ at: now + ms, run }),
      anchorsScroll: () => anchors,
    });
    const fire = (type: string, touches = 0) => on.get(type)?.({ touches: { length: touches } } as unknown as Event);
    const wait = (ms: number) => {
      now += ms;
      for (let t = timers.find((x) => x.at <= now); t; t = timers.find((x) => x.at <= now)) {
        timers.splice(timers.indexOf(t), 1);
        t.run();
      }
    };
    return { list, el, move, fire, wait, vars };
  };

  test("with no finger on the list (wheel, trackpad, keys) it scrolls at once", () => {
    const { list, move, wait } = setup();
    move.by(264);
    expect(list.scrollTop).toBe(1264);
    move.by(-64);
    expect(list.scrollTop).toBe(1200);
    wait(500);
    expect(list.scrollTop).toBe(1200);
  });

  test("during a drag and its momentum it is held on the rows, then handed to scrollTop once quiet", () => {
    const { list, el, move, fire, wait, vars } = setup();
    fire("touchstart", 1);
    move.by(200);
    move.by(64);
    expect(list.scrollTop).toBe(1000);
    expect(move.held).toBe(264);
    expect(list.dataset.anchorHeld).toBe("");
    expect(vars.get("--anchor-held")).toBe("-264px");
    // A held shift counts where rows stand: a row 40px under the list's top edge.
    const row = { getBoundingClientRect: () => ({ top: 140 }) } as unknown as HTMLElement;
    expect(topInList(el, row)).toBe(1000 + 40 + 264);

    fire("scroll");
    fire("touchend");
    // Momentum: scroll events keep coming after the finger lifts.
    for (let i = 0; i < 10; i++) {
      wait(16);
      fire("scroll");
    }
    wait(SCROLL_QUIET_MS - 1);
    expect(list.scrollTop).toBe(1000);
    wait(1);
    expect(list.scrollTop).toBe(1264);
    expect(move.held).toBe(0);
    expect(list.dataset.anchorHeld).toBeUndefined();
    expect(vars.has("--anchor-held")).toBe(false);
    // Quiet again: back to moving at once.
    move.by(10);
    expect(list.scrollTop).toBe(1274);
  });

  test("a finger held still keeps holding, however long", () => {
    const { list, move, fire, wait } = setup();
    fire("touchstart", 1);
    move.by(50);
    wait(2000);
    expect(list.scrollTop).toBe(1000);
    // Two fingers, one lifted: still a finger down.
    fire("touchend", 1);
    wait(2000);
    expect(list.scrollTop).toBe(1000);
    fire("touchend");
    wait(SCROLL_QUIET_MS);
    expect(list.scrollTop).toBe(1050);
  });

  test("a new touch during the wait holds on until it too goes quiet", () => {
    const { list, move, fire, wait } = setup();
    fire("touchstart", 1);
    move.by(30);
    fire("touchend");
    wait(50);
    fire("touchstart", 1);
    move.by(20);
    wait(SCROLL_QUIET_MS);
    expect(list.scrollTop).toBe(1000);
    fire("touchcancel");
    wait(SCROLL_QUIET_MS);
    expect(list.scrollTop).toBe(1050);
  });

  test("the translate comes off before scrollTop takes the shift: scrollTop is clamped to the untranslated rows", () => {
    const { list, move, fire, wait } = setup();
    let top = list.scrollTop;
    const heldAtWrite: (string | undefined)[] = [];
    Object.defineProperty(list, "scrollTop", {
      get: () => top,
      set: (v: number) => {
        heldAtWrite.push(list.dataset.anchorHeld);
        top = v;
      },
    });
    fire("touchstart", 1);
    move.by(300);
    fire("touchend");
    wait(SCROLL_QUIET_MS);
    expect(top).toBe(1300);
    expect(heldAtWrite).toEqual([undefined]);
  });

  test("where the browser anchors scroll itself, a touch holds nothing back", () => {
    const { list, move, fire } = setup(true);
    fire("touchstart", 1);
    move.by(120);
    expect(list.scrollTop).toBe(1120);
    expect(move.held).toBe(0);
  });

  test("one mover per list", () => {
    const { el, move } = setup();
    expect(listMover(el)).toBe(move);
  });
});

describe("only rows the browser has drawn keep the place", () => {
  const browser = globalThis as { ContentVisibilityAutoStateChangeEvent?: unknown };
  const fakeList = () => {
    const on = new Map<string, (e: Event) => void>();
    const list = {
      dataset: {} as DOMStringMap,
      addEventListener: (type: string, run: (e: Event) => void) => on.set(type, run),
      removeEventListener: (type: string) => on.delete(type),
    };
    return { list, on, el: list as unknown as HTMLElement };
  };

  test("a row is marked once drawn, never while skipped, and the list anchors on those alone", () => {
    browser.ContentVisibilityAutoStateChangeEvent = class {};
    try {
      const { list, on, el } = fakeList();
      const stop = markDrawn(el);
      expect(list.dataset.anchorDrawn).toBe("");
      let writes = 0;
      let sized: string | undefined;
      const row = {
        dataset: {
          get sized() {
            return sized;
          },
          set sized(value: string | undefined) {
            writes++;
            sized = value;
          },
        },
      };
      const change = (skipped: boolean) =>
        on.get("contentvisibilityautostatechange")?.({ skipped, target: row } as unknown as Event);
      change(true);
      expect(row.dataset.sized).toBeUndefined();
      change(false);
      expect(row.dataset.sized).toBe("");
      change(true);
      change(false);
      expect(writes).toBe(1);
      stop?.();
      expect(on.size).toBe(0);
    } finally {
      delete browser.ContentVisibilityAutoStateChangeEvent;
    }
  });

  test("a browser that never says which rows it drew anchors on any row", () => {
    const { list, on, el } = fakeList();
    expect(markDrawn(el)).toBeUndefined();
    expect(list.dataset.anchorDrawn).toBeUndefined();
    expect(on.size).toBe(0);
  });
});
