import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PEEK_AT, PEEK_RISE, PEEK_SIZE } from "../../src/features/chat/peek";
import {
  TEAM_PEEK_MAX,
  TEAM_PEEK_OVER_END,
  TEAM_PEEK_STEP,
  teamFacePose,
  teamPeekers,
  teamPeekFloor,
  teamPeekSpan,
  teamRow,
  teamRowWidth,
} from "../../src/features/chats/team-peek";
import {
  TOOLBAR_FOOT,
  TOOLBAR_ITEMS,
  TOOLBAR_MARGIN,
  TOOLBAR_SPACING,
  TOOLBAR_TOP,
  toolbarField,
} from "../../src/ui/toolbar-glass";

const src = (file: string) => readFileSync(join(import.meta.dir, "../../src", file), "utf8");

const dm = (id: string, type = "agent") => ({ kind: "dm", with: { type, id } });
const channel = { kind: "channel" };

describe("who peeks at the end of Conversas", () => {
  test("the right hand first, then the agents of the latest conversations, each once", () => {
    const rows = [dm("ada"), channel, dm("ana", "person"), dm("bia"), dm("ada"), dm("cris")];
    expect(teamPeekers("rh", rows, new Set())).toEqual(["rh", "ada", "bia", "cris"]);
  });

  test("never a hidden agent, at most five, nobody without agents", () => {
    const rows = ["a", "b", "c", "d", "e", "f", "g"].map((id) => dm(id));
    expect(teamPeekers(null, rows, new Set(["b"]))).toEqual(["a", "c", "d", "e", "f"]);
    expect(teamPeekers(null, rows, new Set())).toHaveLength(TEAM_PEEK_MAX);
    expect(teamPeekers(null, [channel, dm("ana", "person")], new Set())).toEqual([]);
  });
});

describe("the row", () => {
  test("the first face in the middle, the next ones out from it, the left side first", () => {
    expect(teamRow(["rh", "a", "b", "c", "d"])).toEqual([
      { id: "c", rank: 2 },
      { id: "a", rank: 1 },
      { id: "rh", rank: 0 },
      { id: "b", rank: 1 },
      { id: "d", rank: 2 },
    ]);
    expect(teamRow(["rh", "a", "b", "c"]).map((f) => f.id)).toEqual(["b", "rh", "a", "c"]);
    expect(teamRow(["rh"])).toEqual([{ id: "rh", rank: 0 }]);
    expect(teamRow([])).toEqual([]);
  });
});

describe("where each face stands", () => {
  const down = PEEK_SIZE;
  const up = PEEK_SIZE - PEEK_RISE;

  test("out of sight at rest; the middle starts first, each step out later", () => {
    expect(teamFacePose(0, 0, 2, false)).toEqual({ y: down, opacity: 0 });
    expect(teamFacePose(TEAM_PEEK_STEP, 0, 2, false).y).toBeLessThan(down);
    expect(teamFacePose(TEAM_PEEK_STEP, 1, 2, false).y).toBe(down);
  });

  test("the outermost arrives exactly as the pull reaches the tap's line, whatever the row's size", () => {
    for (const last of [0, 1, 2]) {
      expect(teamFacePose(PEEK_AT, last, last, false).y).toBe(up);
      expect(teamFacePose(PEEK_AT - 1, last, last, false).y).toBeGreaterThan(up);
    }
    // Past the line it stays up.
    expect(teamFacePose(PEEK_AT + 40, 2, 2, false)).toEqual({ y: up, opacity: 1 });
  });

  test("reduced motion: none moves, each only fades in where it arrives", () => {
    expect(teamFacePose(0, 0, 2, true)).toEqual({ y: up, opacity: 0 });
    expect(teamFacePose(PEEK_AT, 2, 2, true)).toEqual({ y: up, opacity: 1 });
  });
});

describe("where the row stands at the foot", () => {
  /** An iPhone's bottom safe area under the toolbar: the home indicator's room (the iPhone 17's), or none (the SE). */
  const INDICATOR = 34;
  const NONE = 0;
  /** Where a face shows, over the screen's bottom edge, for a pull: from the box's bottom edge up to the face's top. */
  const shown = (floor: number, pull: number, rank: number) => ({
    from: floor,
    to: floor + PEEK_SIZE - teamFacePose(pull, rank, 2, false).y,
  });
  /** The toolbar's glass in the Simulator's pictures (iOS 26.5 and 27.2), over the screen's bottom edge. */
  const glass = { from: 28, to: 76 };

  test("inside a tab, on the tab bar's top, where the tab's bottom safe area ends; over the work-along strip", () => {
    expect(teamPeekFloor(83, 0, false)).toBe(83);
    expect(teamPeekFloor(83, 48, false)).toBe(131);
  });

  test("on the iPhone's bottom toolbar, on the top of its glass, which the system places from the screen's edge", () => {
    // 48 tall, from 28 to 76 over the screen's bottom edge on the iPhones with a home indicator and on the SE alike.
    expect(TOOLBAR_ITEMS).toBe(48);
    expect([TOOLBAR_FOOT, TOOLBAR_TOP]).toEqual([glass.from, glass.to]);
    for (const inset of [INDICATOR, NONE]) expect(teamPeekFloor(inset, 0, true)).toBe(glass.to);
    // At the safe area's edge the faces stood up inside the glass's band, seen through the field and cut by the button;
    // 42 over the safe area did too on the SE, whose glass doesn't stand on its inset.
    for (const floor of [INDICATOR, NONE + 42]) {
      expect(shown(floor, PEEK_AT, 0).from).toBeGreaterThan(glass.from);
      expect(shown(floor, PEEK_AT, 0).to).toBeLessThan(glass.to);
    }
    // Now the box's bottom edge, where every face is cut, is the glass's top; each face rises from it with the pull,
    // never higher than its head over it, so what shows of a face is always over the glass.
    const floor = teamPeekFloor(NONE, 0, true);
    const tops = new Map<number, number>();
    for (let pull = 0; pull <= PEEK_AT + 40; pull += 4)
      for (const rank of [0, 1, 2]) {
        const { to } = shown(floor, pull, rank);
        expect(to).toBeGreaterThanOrEqual(tops.get(rank) ?? glass.to);
        expect(to).toBeLessThanOrEqual(glass.to + PEEK_RISE);
        tops.set(rank, to);
      }
    expect(shown(floor, PEEK_AT, 2)).toEqual({ from: glass.to, to: glass.to + PEEK_RISE });
    // Nothing at the toolbar is laid out from the bottom safe area any more: the fade and the work line's capsule too.
    expect(src("ui/ToolbarFade.tsx")).not.toContain("useSafeAreaInsets");
    expect(src("features/work-along/WorkAlong.tsx")).toContain("{ bottom: TOOLBAR_RISE }");
  });

  test("across the screen on the tab bar, all of them: the bar's straight top runs under the whole row", () => {
    for (const width of [375, 402, 440]) expect(teamPeekSpan(width, false)).toEqual({ left: 0, right: 0, faces: 5 });
  });

  /** Where the drawn row stands on the toolbar, from the screen's left: centered in its box, as `TeamPeek` lays it. */
  const drawn = (width: number) => {
    const span = teamPeekSpan(width, true);
    const left = span.left + (width - span.left - span.right - teamRowWidth(span.faces)) / 2;
    return { left, right: left + teamRowWidth(span.faces), faces: span.faces };
  };
  /** How much lower than its straight top the field's round end is, this far in over it (none on the straight top). */
  const drop = (over: number) => {
    const end = TOOLBAR_ITEMS / 2;
    return over <= 0 ? 0 : end - Math.sqrt(end * end - over * over);
  };

  test("on the toolbar, over the search field, never over the places button or the room beside it", () => {
    // The field in the Simulator's pictures (iOS 26.5 and 27.2): after the button and 12 of room, to 28 from the side,
    // on the iPhone SE, 17e, 17 and the largest iPhone.
    expect([TOOLBAR_MARGIN, TOOLBAR_SPACING]).toEqual([28, 12]);
    expect([375, 390, 402, 440].map((width) => toolbarField(width))).toEqual([
      { left: 88, right: 347, flat: { left: 112, right: 323 } },
      { left: 88, right: 362, flat: { left: 112, right: 338 } },
      { left: 88, right: 374, flat: { left: 112, right: 350 } },
      { left: 88, right: 412, flat: { left: 112, right: 388 } },
    ]);
    expect(teamPeekSpan(402, true)).toEqual({ left: 88, right: 28, faces: 5 });
    // A face is drawn 38 wide in its 44 box (its body), so five stand 246 wide.
    expect(teamRowWidth(5)).toBeCloseTo(245.84, 2);
    for (const width of [375, 390, 393, 402, 420, 440]) {
      const row = drawn(width);
      const field = toolbarField(width);
      expect(row.left).toBeGreaterThan(TOOLBAR_MARGIN + TOOLBAR_ITEMS + TOOLBAR_SPACING);
      expect(row.left - field.left).toBeCloseTo(field.right - row.right, 6);
    }
  });

  test("as many faces as the field's straight top holds: each one cut on its edge, the right hand always", () => {
    // iPhone SE and mini, 17e, 16, 17, Air, the largest: five on the 17's width and up, four under it.
    const widths = [375, 390, 393, 402, 420, 440];
    expect(widths.map((width) => drawn(width).faces)).toEqual([4, 4, 4, 5, 5, 5]);
    for (const width of widths) {
      const row = drawn(width);
      const { flat } = toolbarField(width);
      // At most a few points over a round end, where it is a third of a point lower: about a pixel.
      const over = Math.max(flat.left - row.left, row.right - flat.right);
      expect(over).toBeLessThanOrEqual(TEAM_PEEK_OVER_END);
      expect(drop(over)).toBeLessThan(1 / 3);
      // One more would reach over the round ends, its flat cut hanging over them.
      if (row.faces < TEAM_PEEK_MAX)
        expect(teamRowWidth(row.faces + 1)).toBeGreaterThan(flat.right - flat.left + 2 * TEAM_PEEK_OVER_END);
    }
    // Where five reached over the ends on the 17e, the outermost hung over them by more than two points.
    const { flat } = toolbarField(390);
    expect(drop((teamRowWidth(5) - (flat.right - flat.left)) / 2)).toBeGreaterThan(2);
    // The faces kept are the first ones: the right hand, then the latest conversations' agents.
    const peek = src("features/chats/TeamPeek.tsx");
    expect(peek).toContain('teamRow(agents ? agents.split(" ").slice(0, span.faces) : [])');
  });
});
