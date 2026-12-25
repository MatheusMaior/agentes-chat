import { describe, expect, test } from "bun:test";
import { PEEK_AT, PEEK_RISE, PEEK_SIZE } from "../../src/features/chat/peek";
import {
  TEAM_PEEK_MAX,
  TEAM_PEEK_OVER_END,
  TEAM_PEEK_STEP,
  teamFacePose,
  teamPeekers,
  teamPeekSpan,
  teamRow,
  teamRowWidth,
} from "../../src/features/chats/team-peek";
import { BAR } from "../../src/features/tabs/bar";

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
  test("across the screen on the tab bar, all of them: the bar's straight top runs under the whole row", () => {
    for (const width of [744, 820, 1024]) expect(teamPeekSpan(width, false)).toEqual({ left: 0, right: 0, faces: 5 });
  });

  /** Where the drawn row stands on the field, from the screen's left: centered in its box, as `TeamPeek` lays it. */
  const drawn = (width: number) => {
    const span = teamPeekSpan(width, true);
    const left = span.left + (width - span.left - span.right - teamRowWidth(span.faces)) / 2;
    return { left, right: left + teamRowWidth(span.faces), faces: span.faces };
  };
  /** How much lower than its straight top the field's round end is, this far in over it (none on the straight top). */
  const drop = (over: number) => {
    const end = BAR.field / 2;
    return over <= 0 ? 0 : end - Math.sqrt(end * end - over * over);
  };

  test("on the bar's field, between its sides, in its middle", () => {
    // A face is drawn 38 wide in its 44 box (its body), so five stand 246 wide.
    expect(teamRowWidth(5)).toBeCloseTo(245.84, 2);
    for (const width of [320, 375, 390, 393, 402, 420, 440]) {
      const row = drawn(width);
      expect(row.left).toBeGreaterThan(BAR.side);
      expect(row.left).toBeCloseTo(width - row.right, 6);
    }
  });

  test("as many faces as the field's straight top holds, each cut on its edge: five on every phone but a narrow one", () => {
    expect([320, 375, 390, 402, 440].map((width) => drawn(width).faces)).toEqual([4, 5, 5, 5, 5]);
    for (const width of [320, 340, 360, 375, 440]) {
      const row = drawn(width);
      const flat = { left: BAR.side + BAR.field / 2, right: width - BAR.side - BAR.field / 2 };
      // At most a few points over a round end, where it is a third of a point lower: about a pixel.
      const over = Math.max(flat.left - row.left, row.right - flat.right);
      expect(over).toBeLessThanOrEqual(TEAM_PEEK_OVER_END);
      expect(drop(over)).toBeLessThan(1 / 3);
      // One more would reach over the round ends, its flat cut hanging over them.
      if (row.faces < TEAM_PEEK_MAX)
        expect(teamRowWidth(row.faces + 1)).toBeGreaterThan(flat.right - flat.left + 2 * TEAM_PEEK_OVER_END);
    }
  });
});
