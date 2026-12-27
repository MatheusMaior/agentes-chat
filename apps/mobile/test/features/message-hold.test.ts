import { describe, expect, test } from "bun:test";
import { BITS, flightAt, RISE } from "../../src/features/chat/hold/flight";
import {
  albumActionsOf,
  albumWordOf,
  atRest,
  barCutAt,
  barFadeAt,
  HOLD_DEAD,
  HOLD_DELAY,
  HOLD_FEWEST,
  HOLD_FIRST,
  HOLD_GROUND,
  HOLD_VEIL,
  type HoldBox,
  type HoldPress,
  headBox,
  holdBehindOf,
  holdBlurAt,
  holdLiftOf,
  holdMenuOf,
  holdRowsFor,
  liftedBox,
  movedPast,
  onItsWay,
  PRESS_AFTER,
  placeHold,
  placeMore,
  pressOf,
  pressShift,
  restOf,
  targetAt,
  unionBox,
} from "../../src/features/chat/hold/logic";
import { PAGE_X } from "../../src/ui/page";

const keys = (list: { key: string }[]) => list.map((a) => a.key);
const actions = (...names: string[]) => names.map((key) => ({ key }));

describe("a held message's menu", () => {
  test("a text message: answer and keep first, in two groups of three, the rest behind More", () => {
    const menu = holdMenuOf(
      actions("reply", "forward", "thread", "copy", "select", "pin", "remind", "mission", "link", "dashboard", "agent"),
    );
    expect(menu.groups.map(keys)).toEqual([
      ["reply", "thread", "copy"],
      ["forward", "pin", "remind"],
    ]);
    expect(keys(menu.more)).toEqual(["mission", "select", "link", "dashboard", "agent"]);
  });

  test("an album's message: see them all and save them all under Reply, five before More, its caption's copy behind it", () => {
    const menu = holdMenuOf(
      actions("reply", "forward", "thread", "copy", "select", "pin", "remind", "mission", "link", "album", "save"),
    );
    expect(menu.groups.map(keys)).toEqual([
      ["reply", "album", "save"],
      ["thread", "forward"],
    ]);
    expect(keys(menu.more)).toEqual(["pin", "remind", "copy", "mission", "select", "link"]);
  });

  test("never a More that holds one action, never more than the first six before it", () => {
    const one = holdMenuOf(actions("reply", "thread", "copy", "pin", "remind", "mission", "link"));
    expect(one.more).toEqual([]);
    expect(one.groups.flat().map((a) => a.key)).toContain("link");
    const many = holdMenuOf(actions("reply", "thread", "copy", "pin", "resolve", "remind", "mission", "link", "agent"));
    expect(many.groups.flat()).toHaveLength(HOLD_FIRST);
    expect(keys(many.more)).toEqual(["mission", "link", "agent"]);
  });

  test("as few as asked before More, Reply always first", () => {
    const menu = holdMenuOf(actions("reply", "thread", "copy", "pin", "remind", "mission", "link"), HOLD_FEWEST);
    expect(menu.groups.map(keys)).toEqual([["reply", "thread", "copy"]]);
    expect(keys(menu.more)).toEqual(["pin", "remind", "mission", "link"]);
  });

  test("a message still on its way: its one action, one group, no More", () => {
    const menu = holdMenuOf(actions("copy"));
    expect(menu.groups.map(keys)).toEqual([["copy"]]);
    expect(menu.more).toEqual([]);
  });

  test("the album's actions: see them all from two, save from one", () => {
    expect(albumActionsOf(8)).toEqual(["album", "save"]);
    expect(albumActionsOf(2)).toEqual(["album", "save"]);
    expect(albumActionsOf(1)).toEqual(["save"]);
    expect(albumActionsOf(0)).toEqual([]);
  });

  test("See all names the album by what it holds", () => {
    const photo = { id: "a", title: "sunrise.jpg" };
    const video = { id: "b", title: "walk.mp4" };
    expect(albumWordOf([photo, photo])).toBe("seePhotos");
    expect(albumWordOf([video, video])).toBe("seeVideos");
    expect(albumWordOf([photo, video])).toBe("seeAll");
  });
});

describe("a message pressed in before it lifts", () => {
  /** Where a point of `box` is drawn once pressed: scaled around the box's middle, then moved. */
  const drawn = (box: HoldBox, press: HoldPress, p: { x: number; y: number }) => {
    const by = pressShift(box, press);
    const mid = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    return { x: mid.x + press.scale * (p.x - mid.x) + by.x, y: mid.y + press.scale * (p.y - mid.y) + by.y };
  };
  /** The same box as drawn, where the system measures it with its scale. */
  const seen = (box: HoldBox, row: HoldBox, press: HoldPress): HoldBox => ({
    ...drawn(row, press, box),
    width: box.width * press.scale,
    height: box.height * press.scale,
  });
  const row = { x: 0, y: 200, width: 402, height: 120 };

  test("only under a finger that rests: past a tap, well before it lifts", () => {
    expect(PRESS_AFTER).toBeGreaterThanOrEqual(100);
    expect(HOLD_DELAY - PRESS_AFTER).toBeGreaterThanOrEqual(200);
  });

  test("its edges come in by the same few points whatever its size, a short one's by less", () => {
    const at = { x: 200, y: 250 };
    const comesIn = (box: HoldBox) => (1 - pressOf(box, at).scale) * Math.max(box.width, box.height);
    expect(comesIn(row)).toBeCloseTo(10);
    expect(comesIn({ ...row, height: 900 })).toBeCloseTo(10);
    expect(comesIn({ x: 300, y: 200, width: 82, height: 46 })).toBeCloseTo(4.1);
  });

  test("the words under the finger stay where they are, wherever it rests on a tall one", () => {
    const tall = { x: 0, y: -300, width: 402, height: 1400 };
    for (const finger of [
      { x: 30, y: -290 },
      { x: 380, y: 400 },
      { x: 200, y: 1090 },
    ]) {
      const p = drawn(tall, pressOf(tall, finger), finger);
      expect(p.x).toBeCloseTo(finger.x);
      expect(p.y).toBeCloseTo(finger.y);
    }
  });

  test("a finger on the row beside my bubble presses the bubble's edge, so it never slides toward it", () => {
    const bubble = { x: 300, y: 210, width: 82, height: 46 };
    expect(pressOf(bubble, { x: 20, y: 230 })).toEqual({ scale: 0.95, x: 300, y: 230 });
    expect(pressOf(bubble, { x: 340, y: 205 })).toEqual({ scale: 0.95, x: 340, y: 210 });
  });

  test("measured as it is drawn or as it is laid out, its boxes come back as they were at rest", () => {
    const bubble = { x: 96, y: 212, width: 286, height: 96 };
    const press = pressOf(bubble, { x: 250, y: 240 });
    const at = { x: press.x - row.x, y: press.y - row.y };
    for (const box of [row, bubble]) {
      const back = atRest(seen(box, row, press), seen(row, row, press), row.width, at);
      expect(back.x).toBeCloseTo(box.x);
      expect(back.y).toBeCloseTo(box.y);
      expect(back.width).toBeCloseTo(box.width);
      expect(back.height).toBeCloseTo(box.height);
      expect(atRest(box, row, row.width, at)).toEqual(box);
    }
    // The list moved under the finger meanwhile (a new message): where it is now, at rest.
    const moved = { ...row, y: row.y - 40 };
    const now = atRest(
      seen(moved, moved, { ...press, y: press.y - 40 }),
      seen(moved, moved, { ...press, y: press.y - 40 }),
      row.width,
      at,
    );
    expect(now.y).toBeCloseTo(160);
  });
});

describe("what of the row is lifted", () => {
  const row = { x: 0, y: 300, width: 390, height: 80 };
  const bubble = { x: 52, y: 320, width: 220, height: 60 };
  const files = { x: 52, y: 380, width: 260, height: 200 };

  test("the bubble and the files together", () => {
    expect(unionBox(bubble, files)).toEqual({ x: 52, y: 320, width: 260, height: 260 });
    expect(unionBox(null, files)).toEqual(files);
    expect(unionBox(null, null)).toBeNull();
  });

  const theirs = { row, content: bubble, head: null, bare: false, mine: false, emptyTop: 0 };
  const whole = { top: 0, head: 0, reach: 0 };

  test("someone's bubble without the face beside it; mine whole, lined up with its own sides", () => {
    expect(holdLiftOf(theirs)).toEqual({ anchor: { left: 52, right: 272 }, crop: { start: 52, end: 0 }, ...whole });
    const mine = { ...theirs, content: { x: 150, y: 320, width: 224, height: 60 }, mine: true };
    expect(holdLiftOf(mine)).toEqual({ anchor: { left: 150, right: 374 }, crop: { start: 0, end: 0 }, ...whole });
    expect(liftedBox(row, holdLiftOf(mine))).toEqual(row);
    const bare = { ...theirs, content: null };
    expect(holdLiftOf(bare)).toEqual({ anchor: { left: 0, right: 390 }, crop: { start: 0, end: 0 }, ...whole });
  });

  test("never the gap above the row, in any look: the reactions sit as close over it as the menu under it", () => {
    expect(holdLiftOf({ ...theirs, emptyTop: 16 }).top).toBe(16);
    expect(holdLiftOf({ ...theirs, bare: true, emptyTop: 16 }).top).toBe(16);
    // A gap the row can't have (measured before a resize) never takes the whole of it.
    expect(holdLiftOf({ ...theirs, emptyTop: 200 }).top).toBe(79);
    expect(holdLiftOf({ ...theirs, emptyTop: -4 }).top).toBe(0);
  });

  test("a bubble measured past the row's edges stays inside it", () => {
    const wide = { x: -10, y: 320, width: 500, height: 60 };
    const lift = holdLiftOf({ ...theirs, content: wide });
    expect(lift).toEqual({ anchor: { left: 0, right: 390 }, crop: { start: 0, end: 0 }, ...whole });
  });

  test("a page's words on a ground that reaches past them, clear of the row's sides, its cards lined up with it", () => {
    const page = { ...theirs, content: null, bare: true, emptyTop: 16 };
    const lift = holdLiftOf(page);
    expect(lift.anchor).toEqual({ left: HOLD_GROUND.side, right: 390 - HOLD_GROUND.side });
    // The words are the row under its gap: 316 to 380.
    expect(liftedBox(row, lift)).toEqual({ x: 8, y: 304, width: 374, height: 64 + 24 });
    // The page's margin is 20: the words stand as far from the ground's sides as from its top and its foot.
    expect(PAGE_X - HOLD_GROUND.side).toBe(HOLD_GROUND.reach);
  });

  test("the line that names who said them stays behind, where it is", () => {
    const head = { x: 20, y: 316, width: 350, height: 36 };
    const lift = holdLiftOf({ ...theirs, content: null, bare: true, emptyTop: 16, head });
    expect(lift.top).toBe(52);
    expect(liftedBox(row, lift).y).toBe(352 - HOLD_GROUND.reach);
    expect(headBox(row, lift)).toEqual({ x: 0, y: 316, width: 390, height: 36 });
    // In bubbles the name goes with its bubble.
    expect(holdLiftOf({ ...theirs, emptyTop: 16, head }).head).toBe(0);
  });

  test("half under the conversation's bar, it comes out from under it; in full view, nothing of it is ever cut", () => {
    const edge = { at: 100, reach: 24 };
    const way = [0, 0.1, 0.5, 1];
    /** How much of its top is cut on its way from its row (`from`) to its place (`to`). */
    const cut = (from: number, to: number) =>
      way.map((out) => Math.max(0, barCutAt(edge.at, out) - (from + (to - from) * out)));
    expect(cut(60, 140)).toEqual([40, 22, 0, 0]);
    // The highest it may go, with no reactions over it.
    expect(cut(100, 67)).toEqual([0, 0, 0, 0]);
    // The page's colour over what is right under the bar, only on one that stands there.
    const [first = 0, ...rest] = way.map((out) => barFadeAt(edge, 60, out));
    expect([first, rest[0] !== undefined && rest[0] < first, rest.at(-1)]).toEqual([1, true, 0]);
    expect(way.map((out) => barFadeAt(edge, 300, out))).toEqual([0, 0, 0, 0]);
  });
});

describe("where the row of a held message rests once a reaction made it taller or shorter", () => {
  const was = { x: 0, y: 500, width: 390, height: 80 };
  const taller = { ...was, height: 116 };
  test("in a list at its end or near it, which goes to its end: up by what it gained, down by what it lost", () => {
    expect(restOf(was, taller, 0)).toEqual({ ...taller, y: 464 });
    expect(restOf(was, taller, 50)).toEqual({ ...taller, y: 414 });
    expect(restOf(taller, was, 0)).toEqual({ ...was, y: 536 });
  });

  test("in a list read farther up its top stays; as tall as before, it is where it reads", () => {
    expect(restOf(was, taller, null)).toEqual(taller);
    // The keyboard went down meanwhile.
    expect(restOf(was, { ...was, y: 620 }, 0).y).toBe(620);
  });

  test("it is on its way until it is there, whichever way that is, or was taken past it", () => {
    const on = (rest: number, ...now: number[]) => now.map((y) => onItsWay(was.y, y, rest));
    expect(on(464, 500, 480, 464.5, 464, 420)).toEqual([true, true, false, false, false]);
    expect(on(536, 500, 520, 535.5, 536, 560)).toEqual([true, true, false, false, false]);
    expect(on(500, 500)).toEqual([false]);
  });
});

describe("what the screens under the menu do", () => {
  test("the iPhone's own material, Android's live blur from 12 on, a veil alone before it", () => {
    expect(holdBehindOf("ios", Number("26.1.2"))).toBe("material");
    expect(holdBehindOf("android", 35)).toBe("blur");
    expect(holdBehindOf("android", 31)).toBe("blur");
    expect(holdBehindOf("android", 30)).toBe("veil");
  });

  test("with no blur under it, the veil hides more of the conversation", () => {
    for (const scheme of ["light", "dark"] as const)
      expect(HOLD_VEIL.veil[scheme]).toBeGreaterThan(2 * HOLD_VEIL.blur[scheme] - 0.1);
  });

  test("they blur as the menu comes in, and nothing is asked of them while no message is held", () => {
    expect(holdBlurAt(0)).toEqual([]);
    const [half] = holdBlurAt(0.5);
    const [whole] = holdBlurAt(1);
    expect(half?.blur).toBeGreaterThan(0);
    expect(half?.blur).toBeLessThan(whole?.blur ?? 0);
    expect(holdBlurAt(1.2)).toEqual(holdBlurAt(1));
  });
});

describe("where the message, its reactions and its menu go", () => {
  const screen = { width: 390, height: 844 };
  const clear = { top: 59 + 8, bottom: 34 + 8 };
  const base = {
    screen,
    clear,
    anchor: { left: 52, right: 272 },
    mine: false,
    reactions: { width: 340, height: 52 },
    menu: { width: 260, height: 330 },
    gap: 8,
    side: 8,
  };

  test("a message with room around it stays where it was", () => {
    const at = placeHold({ ...base, row: { x: 0, y: 200, width: 390, height: 80 } });
    expect(at.rowY).toBe(200);
    expect(at.shown).toBe(80);
    expect(at.reactions).toEqual({ x: 42, y: 200 - 60 });
    expect(at.menu).toEqual({ x: 52, y: 288 });
  });

  test("near the bottom it rises just enough for its menu, near the top it drops just enough for its reactions", () => {
    const low = placeHold({ ...base, row: { x: 0, y: 700, width: 390, height: 80 } });
    expect(low.rowY + low.shown + 8 + 330).toBe(844 - 42);
    const high = placeHold({ ...base, row: { x: 0, y: 40, width: 390, height: 80 } });
    expect(high.rowY).toBe(67 + 60);
    expect(high.reactions.y).toBe(67);
  });

  test("one too tall shows its start between its reactions and its menu", () => {
    const at = placeHold({ ...base, row: { x: 0, y: 100, width: 390, height: 900 } });
    expect(at.rowY).toBe(67 + 60);
    expect(at.shown).toBe(844 - 42 - 338 - 127);
    expect(at.menu.y).toBe(at.rowY + at.shown + 8);
  });

  test("mine line up with its bubble's end, every part kept on the screen", () => {
    const at = placeHold({
      ...base,
      mine: true,
      anchor: { left: 150, right: 374 },
      row: { x: 0, y: 300, width: 390, height: 80 },
    });
    expect(at.menu.x).toBe(374 - 260);
    expect(at.reactions.x).toBe(374 - 340);
    const narrow = placeHold({
      ...base,
      screen: { width: 320, height: 640 },
      row: { x: 0, y: 200, width: 320, height: 80 },
    });
    expect(narrow.reactions.x).toBe(8);
  });

  test("a message still on its way has no reactions above it", () => {
    const at = placeHold({ ...base, reactions: { width: 0, height: 0 }, row: { x: 0, y: 40, width: 390, height: 80 } });
    expect(at.rowY).toBe(67);
  });
});

describe("where More opens", () => {
  const base = {
    screen: { width: 390, height: 844 },
    clear: { top: 59 + 8, bottom: 34 + 8 },
    menu: { x: 52, y: 288, width: 260, height: 330 },
    mine: false,
    gap: 8,
    side: 8,
  };

  test("over the menu's foot, a gap in from its side and up from its foot, at its own width", () => {
    expect(placeMore({ ...base, more: { width: 300, height: 200 } })).toEqual({ x: 60, y: 288 + 330 - 200 - 8 });
  });

  test("mine: a gap in from the menu's end", () => {
    const menu = { x: 114, y: 288, width: 260, height: 330 };
    expect(placeMore({ ...base, mine: true, menu, more: { width: 280, height: 200 } }).x).toBe(114 + 260 - 8 - 280);
  });

  test("wider than the room past the menu's side, it stays on the screen", () => {
    expect(placeMore({ ...base, more: { width: 340, height: 200 } }).x).toBe(390 - 8 - 340);
    const menu = { x: 8, y: 288, width: 260, height: 330 };
    expect(placeMore({ ...base, mine: true, menu, more: { width: 340, height: 200 } }).x).toBe(8);
  });

  test("taller than the menu: from the menu's top down to the clear foot, then rising over the message", () => {
    expect(placeMore({ ...base, more: { width: 280, height: 400 } }).y).toBe(288);
    expect(placeMore({ ...base, more: { width: 280, height: 600 } }).y).toBe(844 - 42 - 600);
    expect(placeMore({ ...base, more: { width: 280, height: 900 } }).y).toBe(67);
  });
});

describe("the finger dragged from the hold", () => {
  const targets = [
    { key: "react:👍", x: 50, y: 100, width: 42, height: 42 },
    { key: "reply", x: 50, y: 300, width: 260, height: 44 },
  ];

  test("picks what it is over, nothing between", () => {
    expect(targetAt(targets, 60, 110)).toBe("react:👍");
    expect(targetAt(targets, 300, 343)).toBe("reply");
    expect(targetAt(targets, 300, 344)).toBeNull();
    expect(targetAt([], 0, 0)).toBeNull();
  });

  test("only once it moved past the dead zone: the menu can open under a finger that never moved", () => {
    expect(movedPast({ x: 0, y: 0 }, { x: 6, y: 7 }, HOLD_DEAD)).toBe(false);
    expect(movedPast({ x: 0, y: 0 }, { x: 6, y: 8 }, HOLD_DEAD)).toBe(true);
    expect(movedPast({ x: 0, y: 0 }, { x: 0, y: HOLD_DEAD }, HOLD_DEAD)).toBe(true);
  });

  test("the UI thread's checks read only their arguments: a default parameter's constant never reaches it", () => {
    // A worklet carries what its body names, not what a default parameter reads (a finger dragged from a held
    // message once crashed on `HOLD_DEAD`): every parameter is one the caller passes.
    expect(movedPast.length).toBe(3);
    expect(targetAt.length).toBe(3);
  });
});

describe("a picked reaction on its way to its pill", () => {
  /** From the capsule to a pill under the message, or, near the screen's foot, one over it. */
  const ways = [
    { dx: -120, dy: 210 },
    { dx: 90, dy: -60 },
    { dx: 0, dy: 8 },
  ];

  test("it leaves the capsule where it stood, at the size it had there, and ends on the pill at the pill's size", () => {
    for (const { dx, dy } of ways) {
      for (const leaves of [1, 1.25]) {
        const out = flightAt(0, dx, dy, leaves);
        expect(out.x).toBeCloseTo(0);
        expect(out.y).toBeCloseTo(0);
        expect(out.scale).toBeCloseTo(leaves);
      }
      const end = flightAt(1, dx, dy, 1);
      expect(end.x).toBeCloseTo(dx);
      expect(end.y).toBeCloseTo(dy);
      expect(28 * end.scale).toBeCloseTo(15);
    }
  });

  test("it rises clear of both ends, then only falls, in one unbroken way", () => {
    for (const { dx, dy } of ways) {
      const way = Array.from({ length: 101 }, (_, i) => flightAt(i / 100, dx, dy, 1));
      const top = Math.min(...way.map((p) => p.y));
      expect(top).toBeCloseTo(Math.min(0, dy) - 26);
      const at = way.findIndex((p) => p.y === top);
      expect(at / 100).toBeCloseTo(RISE, 1);
      for (const [i, p] of way.entries()) {
        const before = way[i - 1];
        if (!before) continue;
        if (i <= at) expect(p.y).toBeLessThanOrEqual(before.y);
        else expect(p.y).toBeGreaterThanOrEqual(before.y);
        // No jump where the two halves meet, nor anywhere else.
        expect(Math.hypot(p.x - before.x, p.y - before.y)).toBeLessThan(16);
      }
    }
  });

  test("its pixels leave all around, never as one ring", () => {
    const reach = BITS.map((b) => Math.round(Math.hypot(b.x, b.y)));
    expect(BITS).toHaveLength(12);
    expect(new Set(reach).size).toBeGreaterThan(2);
    for (const side of [
      BITS.filter((b) => b.x > 0),
      BITS.filter((b) => b.x < 0),
      BITS.filter((b) => b.y > 0),
      BITS.filter((b) => b.y < 0),
    ])
      expect(side.length).toBeGreaterThanOrEqual(5);
  });
});

describe("how many actions the menu shows for the message to stay in sight", () => {
  const text = actions("reply", "thread", "copy", "select", "pin", "remind", "mission", "link", "agent");
  const album = actions("reply", "thread", "copy", "pin", "remind", "mission", "link", "album", "save");
  // Android's menu: rows of 48, 8 above and under them, a divider of 1 with 8 around it.
  const menu = { row: 48, pad: 8, rule: 17 };
  const at = (list: { key: string }[], message: number) =>
    holdRowsFor({ actions: list, room: 680, reactions: 56, message, gap: 8, menu });

  test("a short message: the most it may show, six, or five with an album", () => {
    expect(at(text, 60)).toBe(HOLD_FIRST);
    expect(at(album, 60)).toBe(HOLD_FIRST - 1);
  });

  test("a taller one gives up rows to More, one at a time, Reply's group the last to go", () => {
    // Six and More: 8 + 7 rows of 48 + 2 dividers of 17 + 8 = 386, what 680 leaves past the capsule, 222 and the gaps.
    expect(at(text, 222)).toBe(6);
    expect(at(text, 223)).toBe(5);
    expect(at(album, 290)).toBe(4);
  });

  test("never under three: a message taller than that shows its start", () => {
    expect(at(text, 600)).toBe(HOLD_FEWEST);
    expect(at(album, 2000)).toBe(HOLD_FEWEST);
  });
});
