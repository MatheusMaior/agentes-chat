import { describe, expect, test } from "bun:test";
import {
  albumActionsOf,
  albumWordOf,
  HOLD_DEAD,
  HOLD_FEWEST,
  HOLD_FIRST,
  holdLiftOf,
  holdMenuOf,
  holdRowsFor,
  movedPast,
  placeHold,
  targetAt,
  unionBox,
} from "../../src/features/chat/hold/logic";

const keys = (list: { key: string }[]) => list.map((a) => a.key);
const actions = (...names: string[]) => names.map((key) => ({ key }));

describe("a held message's menu", () => {
  test("a text message: answer and keep first, in two groups of three, the rest behind More", () => {
    const menu = holdMenuOf(
      actions("reply", "thread", "copy", "select", "pin", "remind", "mission", "link", "dashboard", "agent"),
    );
    expect(menu.groups.map(keys)).toEqual([
      ["reply", "thread", "copy"],
      ["pin", "remind", "mission"],
    ]);
    expect(keys(menu.more)).toEqual(["select", "link", "dashboard", "agent"]);
  });

  test("an album's message: see them all and save them all under Reply, five before More, its caption's copy behind it", () => {
    const menu = holdMenuOf(
      actions("reply", "thread", "copy", "select", "pin", "remind", "mission", "link", "agent", "album", "save"),
    );
    expect(menu.groups.map(keys)).toEqual([
      ["reply", "album", "save"],
      ["thread", "pin"],
    ]);
    expect(keys(menu.more)).toEqual(["remind", "copy", "mission", "select", "link", "agent"]);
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

describe("what of the row is lifted", () => {
  const row = { x: 0, y: 300, width: 390, height: 80 };
  const bubble = { x: 52, y: 320, width: 220, height: 60 };
  const files = { x: 52, y: 380, width: 260, height: 200 };

  test("the bubble and the files together", () => {
    expect(unionBox(bubble, files)).toEqual({ x: 52, y: 320, width: 260, height: 260 });
    expect(unionBox(null, files)).toEqual(files);
    expect(unionBox(null, null)).toBeNull();
  });

  test("someone's bubble without the face beside it; mine whole; the other looks' row whole", () => {
    expect(holdLiftOf(row, bubble, true, false, 0)).toEqual({ anchor: { left: 52, right: 272 }, crop: 52, top: 0 });
    const mineBubble = { x: 150, y: 320, width: 224, height: 60 };
    expect(holdLiftOf(row, mineBubble, true, true, 0)).toEqual({ anchor: { left: 150, right: 374 }, crop: 0, top: 0 });
    expect(holdLiftOf(row, bubble, false, false, 0)).toEqual({ anchor: { left: 0, right: 390 }, crop: 0, top: 0 });
    expect(holdLiftOf(row, null, true, false, 0)).toEqual({ anchor: { left: 0, right: 390 }, crop: 0, top: 0 });
  });

  test("never the gap above the row, in any look: the reactions sit as close over it as the menu under it", () => {
    expect(holdLiftOf(row, bubble, true, false, 16).top).toBe(16);
    expect(holdLiftOf(row, null, false, false, 16).top).toBe(16);
    // A gap the row can't have (measured before a resize) never takes the whole of it.
    expect(holdLiftOf(row, bubble, true, false, 200).top).toBe(79);
    expect(holdLiftOf(row, bubble, true, false, -4).top).toBe(0);
  });

  test("a bubble measured past the row's edges stays inside it", () => {
    const wide = { x: -10, y: 320, width: 500, height: 60 };
    expect(holdLiftOf(row, wide, true, false, 0)).toEqual({ anchor: { left: 0, right: 390 }, crop: 0, top: 0 });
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
