import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  backGrows,
  centredRoom,
  materialBarTitleRoom,
  materialPanePill,
  NAME_MARK_ROOM,
  PILL,
  PILL_INSET,
  pillChrome,
  pillRoom,
} from "../src/features/chat/pill-room";
import { wordCut } from "../src/ui/word-cut";

test("iOS 26: the pill stops before the right buttons' glass group, as measured on a 430-point iPhone", () => {
  // An agent's DM with its tasks counted (a 57-point view), its computer and "…": the group measured 179 points (231 to
  // 410; 177 by the sum), and the pill starts at 84 (20 + 44 + 20). It gets 129 points; the old sum gave it 190, so it
  // ran under the group.
  expect(pillRoom(430, 1, 57, true)).toBe(129);
  // The computer and "…" only, and "…" alone.
  expect(pillRoom(430, 1, 0, true)).toBe(202);
  expect(pillRoom(430, 0, 0, true)).toBe(262);
  // A narrow phone with everything in the bar: never below its face and a few letters.
  expect(pillRoom(375, 1, 57, true)).toBe(96);
});

test("iOS before 26: 44-point buttons side by side, the counted views as wide as they measure", () => {
  expect(pillRoom(400, 1, 0, false)).toBe(204);
  expect(pillRoom(400, 1, 60, false)).toBe(144);
});

test("the pill: a bar button's height, its face 8 from three edges, the name 8 after it and 16 from the end", () => {
  expect(PILL.height).toBe(44);
  expect(PILL_INSET * 2 + PILL.lead).toBe(PILL.height);
  expect(pillChrome({ lead: true, mark: false })).toBe(8 + 28 + 8 + 16);
  // A private channel's lock sits right after the name, inside the same ends.
  expect(pillChrome({ lead: true, mark: true })).toBe(8 + 28 + 8 + 16 + NAME_MARK_ROOM);
  // With no face the words keep the same room at both ends.
  expect(pillChrome({ lead: false, mark: false })).toBe(32);
  // A name of two letters is still a finger's target.
  expect(PILL.min).toBeGreaterThanOrEqual(44);
});

describe("the room UIKit centres a title in: the wider side mirrored, 2 points of air on each side", () => {
  // The phones' widths: a 375-point one, 390, 393, 402, 420 and 440.
  const phones = [375, 390, 393, 402, 420, 440];

  test("one item a side (back · pill · '…'): W − 172, room for a face, a name and its line on every phone", () => {
    expect(phones.map((w) => centredRoom(w, 1, 1))).toEqual([203, 218, 221, 230, 248, 268]);
  });

  test("two on the wider side, either side: W − 292, under the pill's 96 on a 375-point phone", () => {
    expect(phones.map((w) => centredRoom(w, 1, 2))).toEqual([83, 98, 101, 110, 128, 148]);
    expect(phones.map((w) => centredRoom(w, 2, 1))).toEqual([83, 98, 101, 110, 128, 148]);
    expect(phones.map((w) => centredRoom(w, 2, 2))).toEqual([83, 98, 101, 110, 128, 148]);
    // Where a second item stops fitting: 388 points.
    expect(centredRoom(388, 1, 2)).toBe(96);
    expect(centredRoom(387, 1, 2)).toBe(95);
  });

  test("three items: a sliver on the widest phones only, never below zero; each item more costs 120 points", () => {
    expect(phones.map((w) => centredRoom(w, 1, 3))).toEqual([0, 0, 0, 0, 8, 28]);
    expect(centredRoom(430, 1, 1) - centredRoom(430, 1, 2)).toBe(120);
    expect(centredRoom(430, 1, 2) - centredRoom(430, 1, 3)).toBe(120);
  });

  test("iOS before 26 keeps its own numbers under the same rule: 16 from the edge, 44 a button, 16 to the title", () => {
    expect(centredRoom(390, 1, 1, false)).toBe(234);
    expect(centredRoom(390, 1, 2, false)).toBe(146);
  });

  test("a count beside the back arrow takes its room from both sides, so the pill stays in the middle", () => {
    expect([null, "3", "12", "99+"].map(backGrows)).toEqual([0, 18, 28, 38]);
    for (const count of ["3", "12", "99+"]) {
      expect(centredRoom(402, 1, 1, true, backGrows(count))).toBe(centredRoom(402, 1, 1) - 2 * backGrows(count));
      // A name of a dozen letters still fits whole beside its face on a 390-point phone.
      const words = centredRoom(390, 1, 1, true, backGrows(count)) - pillChrome({ lead: true, mark: false });
      expect(words).toBeGreaterThan(78);
    }
    // The wider side counts, whichever it is.
    expect(centredRoom(402, 1, 2, true, backGrows("3"))).toBe(centredRoom(402, 1, 2));
  });
});

test("Android's title in a pane stands in the pane's middle, by Material's numbers, and clear of the buttons when short of room", () => {
  // "…" alone (a 48-point button 4 from the edge, the title's 4 before it: 56 at the end): 368 wide, 40 past the
  // 16-point keyline, so 56 from either edge.
  expect(materialPanePill(480, 0, 0)).toEqual({ room: 368, shift: 40 });
  // The computer and "…", then with the agent's tasks counted first (a 57-point view).
  expect(materialPanePill(480, 1, 0)).toEqual({ room: 272, shift: 88 });
  expect(materialPanePill(480, 1, 57)).toEqual({ room: 158, shift: 145 });
  // A narrow pane with everything in the bar: its face and a few letters, ending where the buttons' room starts
  // (360 - 161) rather than centred under them.
  expect(materialPanePill(360, 1, 57)).toEqual({ room: 96, shift: 87 });
  const pill = readFileSync(join(import.meta.dir, "../src/features/chat/HeaderPill.tsx"), "utf8");
  const bar = pill.slice(pill.indexOf("function BarTitle("), pill.indexOf("const styles = StyleSheet.create("));
  expect(bar).toContain("const box = pane ? materialPanePill(pane.width, extraActions, leadRoom) : null;");
  expect(bar).toContain(
    "style={box ? [styles.centred, { width: box.room, marginLeft: box.shift }] : { maxWidth: room ?? undefined }}",
  );
});

test("Android's title in its own bar ends before the bar's buttons, however long its words", () => {
  // A thread's first words on a 412-point phone with "⋮" alone: from 56 (right past the back arrow) to 56 from the
  // end (a 48-point button 4 from the edge, 4 before it). The native bar laid such a title out under "⋮".
  expect(materialBarTitleRoom(412, 0, 0)).toBe(300);
  // The computer besides "⋮", then the agent's tasks counted first (a 57-point view).
  expect(materialBarTitleRoom(412, 1, 0)).toBe(252);
  expect(materialBarTitleRoom(412, 1, 57)).toBe(195);
  // A narrow phone with everything on the bar: never under its face and a few letters.
  expect(materialBarTitleRoom(320, 2, 80)).toBe(96);
  // No such thing as fewer than no buttons besides "⋮", nor a view narrower than nothing.
  expect(materialBarTitleRoom(412, -1, -10)).toBe(materialBarTitleRoom(412, 0, 0));
});

test("a title too long for the bar is cut after its last whole word, never inside one or after a space", () => {
  // The lines its words wrap to an "…" narrower than the room: the first one, and "…" right after it.
  expect(wordCut(["@ada can you look at the ", "release notes today"])).toBe("@ada can you look at the…");
  expect(wordCut(["@bento which branch is ", "it on?"])).toBe("@bento which branch is…");
  // No comma, colon or dash left hanging before "…".
  expect(wordCut(["Ada, Bento, ", "Caio"])).toBe("Ada, Bento…");
  expect(wordCut(["Deploy: ", "the release notes"])).toBe("Deploy…");
  // Words that fit stay whole; a first line with nothing to keep is the system's own cut.
  expect(wordCut(["Fix the login"])).toBeNull();
  expect(wordCut([])).toBeNull();
  expect(wordCut([" ", "words"])).toBeNull();
  // One word longer than the room (a link) breaks inside itself: what fits of it, then "…".
  expect(wordCut(["https://example.com/a/very", "/long/path"])).toBe("https://example.com/a/very…");
});
