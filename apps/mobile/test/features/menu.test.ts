import { describe, expect, test } from "bun:test";
import type { OrgSummary } from "@agenteschat/client";
import { CLOUD_SERVER } from "@agenteschat/client/lib/server";
import { en } from "@agenteschat/i18n/en";
import { featureKeysEn } from "../../src/features/i18n/keys.en";
import { type WorkRow, workRows } from "../../src/features/me/logic";
import { type ServerWorkspaces, workspacesOf } from "../../src/features/me/workspaces-logic";
import {
  ARM,
  armedAt,
  follow,
  goesThrough,
  lift,
  menuPlaces,
  menuWidth,
  menuWorkspaces,
  PLACES,
  placeName,
  progress,
  rowShift,
  rowShows,
  SHELF_START,
  START,
  STRIP,
  TITLE,
  titleScale,
  UNARM,
} from "../../src/features/menu/logic";
import { BAR_TABS, barHref } from "../../src/features/tabs/bar";

const NONE: ReadonlySet<WorkRow> = new Set();
const all = Object.keys(PLACES) as WorkRow[];

const org = (id: string, over: Partial<OrgSummary> = {}) =>
  ({ id, name: id, slug: id, role: "member", mode: "team", logo: null, accent: null, ...over }) as OrgSummary;

function group(ids: string[], over: Partial<Parameters<typeof workspacesOf>[0]> = {}): ServerWorkspaces {
  return workspacesOf({
    server: CLOUD_SERVER,
    current: true,
    orgs: ids.map((id) => org(id)),
    unread: [],
    failed: false,
    ...over,
  });
}

describe("the home sliding off the menu", () => {
  test("it leaves a strip of the home in sight, wide enough for its faces, and stops growing on a wide phone", () => {
    expect(menuWidth(360)).toBe(360 - STRIP);
    expect(menuWidth(402)).toBe(402 - STRIP);
    expect(menuWidth(440)).toBe(340);
    expect(menuWidth(1024)).toBe(340);
    // 20 of margin, the row's 50 picture, 8 past it.
    expect(STRIP).toBe(78);
    expect(menuWidth(0)).toBe(0);
  });

  test("it stands under the finger, gives a little past its place and never passes its own", () => {
    expect(follow(120, 324)).toBe(120);
    expect(follow(324, 324)).toBe(324);
    expect(follow(-40, 324)).toBe(0);
    const past = follow(424, 324);
    expect(past).toBeGreaterThan(324);
    expect(past).toBeLessThan(324 + 50);
    expect(follow(524, 324)).toBeGreaterThan(past);
  });

  test("on a shelf at its start the pull is taken no later than Android's scroll view takes a drag", () => {
    // ViewConfiguration's touch slop, 8: a tie is the gesture's, which hears the touch first.
    expect(SHELF_START.android).toBeLessThanOrEqual(8);
    // The iPhone's scroll view waits for the pull instead, so it starts there as anywhere on the home.
    expect(SHELF_START.ios).toBe(START.ios);
  });

  test("one line each way, with room to change one's mind", () => {
    expect(armedAt(ARM - 1, false)).toBe(false);
    expect(armedAt(ARM, false)).toBe(true);
    // Back a little: still through. Back past the second line: not anymore.
    expect(armedAt(ARM - 10, true)).toBe(true);
    expect(armedAt(UNARM - 1, true)).toBe(false);
  });

  test("a short flick goes through, a long pull let go moving back does not", () => {
    expect(goesThrough(40, 0, false)).toBe(false);
    expect(goesThrough(40, 700, false)).toBe(true);
    expect(goesThrough(200, 0, true)).toBe(true);
    expect(goesThrough(200, -1200, true)).toBe(false);
  });

  test("what is in the menu comes in behind the finger, each row a little later, and stands still once open", () => {
    expect(progress(162, 324)).toBe(0.5);
    expect(progress(-3, 324)).toBe(0);
    expect(progress(400, 324)).toBe(1);
    expect(progress(10, 0)).toBe(0);
    expect(rowShift(0, 0)).toBe(-20);
    expect(rowShift(0, 6)).toBeLessThan(rowShift(0, 0));
    expect(rowShift(1, 6)).toBe(0);
    expect(rowShows(0)).toBe(0);
    expect(rowShows(0.92)).toBe(1);
    expect(rowShows(1)).toBe(1);
  });

  test("the home's corners and edge are whole a few points in, and gone at rest", () => {
    expect(lift(0)).toBe(0);
    expect(lift(10)).toBe(0.5);
    expect(lift(300)).toBe(1);
  });

  test("the name folds with the list and never grows past its place", () => {
    expect(titleScale(-60)).toBe(1);
    expect(titleScale(0)).toBe(1);
    expect(titleScale(20)).toBeCloseTo((1 + TITLE.folded) / 2);
    expect(titleScale(900)).toBeCloseTo(TITLE.folded);
    // Folded it is still a bar's title (17 on iOS, 22 on Android) or a little over.
    expect(Math.round(28 * TITLE.size * TITLE.folded)).toBe(19);
  });
});

describe("what the menu lists", () => {
  const everything = (at: Parameters<typeof menuPlaces>[0]) => {
    const { first, more } = menuPlaces(at);
    return [...first, ...more];
  };

  test("the places the bar at the foot of the tabs doesn't have, the most opened in sight", () => {
    expect(menuPlaces({ personal: false, gone: NONE }).first).toEqual([
      "issues",
      "threads",
      "calendar",
      "dashboards",
      "store",
      "members",
    ]);
    const inBar = new Set(BAR_TABS.map((tab) => barHref(tab)));
    for (const place of all) expect({ place, inBar: inBar.has(PLACES[place].href) }).toEqual({ place, inBar: false });
  });

  test("everything Você's work has is here once, in sight or under More", () => {
    for (const personal of [true, false]) {
      const listed = everything({ personal, gone: NONE });
      expect(new Set(listed).size).toBe(listed.length);
      expect(new Set(listed)).toEqual(new Set(workRows(personal)));
    }
  });

  test("a personal workspace has its team in place of the members", () => {
    expect(everything({ personal: true, gone: NONE })).not.toContain("members");
    expect(menuPlaces({ personal: true, gone: NONE }).first).toContain("team");
  });

  test("a place with nothing in it isn't listed", () => {
    const gone = new Set<WorkRow>(["archived", "code", "skills"]);
    for (const place of gone) expect(everything({ personal: false, gone })).not.toContain(place);
  });

  test("each says the word it has elsewhere in the app", () => {
    const words: unknown = { ...en, mobile: featureKeysEn };
    const said = (key: string) =>
      key.split(".").reduce<unknown>((tree, part) => (tree as Record<string, unknown> | undefined)?.[part], words);
    for (const place of all)
      expect({ place, said: typeof said(PLACES[place].label) }).toEqual({ place, said: "string" });
    // No two rows read the same.
    const labels = all.map((place) => said(PLACES[place].label));
    expect(new Set(labels).size).toBe(labels.length);
  });
});

describe("the workspaces in the menu", () => {
  test("one list in each server's own order, the open one known by its place too", () => {
    const { rows, rest } = menuWorkspaces(
      [group(["a", "b"]), group(["b"], { server: "https://chat.example.com", current: false })],
      "b",
    );
    expect(rows.map((w) => w.org.id)).toEqual(["a", "b", "b"]);
    expect(rows.map((w) => w.here)).toEqual([false, true, false]);
    expect(new Set(rows.map((w) => w.key)).size).toBe(3);
    expect(rest).toBe(0);
  });

  test("a long list gives way to See all, never the workspace you are in", () => {
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const near = menuWorkspaces([group(ids)], "b");
    expect(near.rows.map((w) => w.org.id)).toEqual(["a", "b", "c", "d", "e"]);
    expect(near.rest).toBe(3);
    const far = menuWorkspaces([group(ids)], "h");
    expect(far.rows.map((w) => w.org.id)).toEqual(["a", "b", "c", "d", "h"]);
    expect(far.rest).toBe(3);
    // Six stand whole: a row saying "see 1 more" would take the room of the one it hides.
    expect(menuWorkspaces([group(ids.slice(0, 6))], "a").rest).toBe(0);
  });

  test("See all says what is unread in the ones it stands for, and only in them", () => {
    const ids = ["a", "b", "c", "d", "e", "f", "g"];
    const unread = [
      { orgId: "a", unread: 5 },
      { orgId: "f", unread: 2 },
      { orgId: "g", unread: 1 },
    ];
    expect(menuWorkspaces([group(ids, { unread })], "a").unread).toBe(3);
    // The one open takes the last row, and the one it stands in for is hidden in its place.
    expect(menuWorkspaces([group(ids, { unread })], "g").unread).toBe(2);
    expect(menuWorkspaces([group(ids.slice(0, 6), { unread })], "a").unread).toBe(0);
  });

  test("a server that doesn't answer keeps its place in the menu when nothing of it is known", () => {
    const down = group([], { server: "https://chat.example.com", current: false, failed: true });
    const { rows, silent } = menuWorkspaces([group(["a"]), down], "a");
    expect(rows.map((w) => w.org.id)).toEqual(["a"]);
    expect(silent.map((g) => g.host)).toEqual(["chat.example.com"]);
    // Known from before, its workspaces are the rows, faded: no line of its own.
    const quiet = group(["b"], { server: "https://chat.example.com", current: false, failed: true });
    expect(menuWorkspaces([group(["a"]), quiet], "a")).toMatchObject({ rows: [{}, {}], silent: [] });
  });

  test("another account of mine with no workspace yet has its own line, once it says so", () => {
    const other = { place: "https://agentes.chat#2", current: false, several: true };
    expect(menuWorkspaces([group(["a"]), group([], other)], "a").bare.map((g) => g.place)).toEqual([other.place]);
    expect(menuWorkspaces([group(["a"]), group([], { ...other, unknown: true })], "a").bare).toEqual([]);
  });

  test("where one lives is said only once there is more than one place", () => {
    const cloud = group(["a"]);
    const own = group(["b"], { server: "https://chat.example.com", current: false });
    expect(placeName(cloud, 1, "Cloud")).toBeNull();
    expect(placeName(cloud, 2, "Cloud")).toBe("Cloud");
    expect(placeName(own, 2, "Cloud")).toBe("chat.example.com");
    const second = group(["c"], { several: true, email: "duda@example.com", current: false });
    expect(placeName(second, 2, "Cloud")).toBe("Cloud · duda@example.com");
  });
});
