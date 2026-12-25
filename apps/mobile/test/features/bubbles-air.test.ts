import { describe, expect, test } from "bun:test";
import { runAround, runPosition } from "@agenteschat/client/lib/chat";
import {
  bubbleAt,
  bubbleFaceAt,
  buildRows,
  type ChatRow,
  hangsUnder,
  PAUSE_MS,
  pausesSaid,
} from "../../src/features/chat/logic";
import { type Row, visibleTurn } from "../../src/features/chat/screen/rows";
import { message } from "./fixtures";

const at = (hh: number, mm: number, day = 18) => new Date(2026, 10, day, hh, mm).toISOString();
/** The rows as short words: "day" or "day+time" lines, and messages by id. */
const shape = (rows: ChatRow[]) => rows.map((r) => (r.kind === "day" ? (r.at ? "time" : "day") : r.message.id));

describe("a conversation of bubbles breathes", () => {
  test("the avatar moves to the last bubble, independently of the corner shape or reactions", () => {
    // A row alone in its turn keeps the face in its column too, a picture or a card with no bubble as well.
    expect(bubbleFaceAt("solo")).toBe("base");
    const messages = [
      message({ id: "one" }),
      message({ id: "two", reactions: [{ reaction: "👍", userIds: ["reader"], count: 1 }] }),
      message({ id: "three" }),
    ];
    const turns = buildRows(messages).filter((row) => row.kind === "message");
    expect(turns.map((row) => bubbleFaceAt(runPosition(row.grouped, Boolean(row.continued))))).toEqual([
      "space",
      "space",
      "base",
    ]);
  });

  test("four approval bubbles share a name and a final face, with each pair spaced under five minutes", () => {
    const author = { type: "agent", id: "ada" } as const;
    const cards = [0, 4, 8, 11].map((minute) =>
      message({
        id: String(minute),
        author,
        body: "",
        createdAt: at(15, minute),
        meta: { approvalId: `request-${minute}` },
      }),
    );
    const rows = buildRows(cards, undefined, "bubbles")
      .map(visibleTurn)
      .filter((row) => row.kind === "message");
    const positions = rows.map((r) => runPosition(r.grouped, Boolean(r.continued)));
    expect(positions).toEqual(["start", "mid", "mid", "end"]);
    expect(rows.filter((r) => !r.grouped)).toHaveLength(1);
    expect(positions.map((position) => bubbleFaceAt(position))).toEqual(["space", "space", "space", "base"]);
    const split: Row[] = [...rows.slice(0, 2), { kind: "unseen", key: "new" }, ...rows.slice(2)];
    expect(
      split
        .map(visibleTurn)
        .flatMap((row) => (row.kind === "message" ? [runPosition(row.grouped, Boolean(row.continued))] : [])),
    ).toEqual(["start", "end", "start", "end"]);
    // On a page they share one name too. Compact names each request.
    for (const style of ["comfortable", "left"] as const)
      expect(buildRows(cards, undefined, style).filter((row) => row.kind === "message" && !row.grouped)).toHaveLength(
        1,
      );
    expect(buildRows(cards, undefined, "compact").some((row) => row.kind === "message" && row.grouped)).toBe(false);
  });

  test("requests continue the words around them, respecting reactions, bylines, speaker changes and pauses", () => {
    const author = { type: "agent", id: "ada" } as const;
    const rows = buildRows(
      [
        message({ id: "words", author, createdAt: at(12, 0) }),
        message({
          id: "request",
          author,
          createdAt: at(12, 1),
          meta: { approvalId: "one" },
          reactions: [{ reaction: "👍", userIds: ["reader"], count: 1 }],
        }),
        message({ id: "more", author, createdAt: at(12, 2) }),
        message({ id: "later", author, createdAt: at(12, 7), meta: { approvalId: "two" } }),
        message({
          id: "for",
          author,
          createdAt: at(12, 8),
          meta: { approvalId: "three", agentDm: { fromChannelId: "c", byUserId: "p" } },
        }),
        message({ id: "someone", author: { type: "person", id: "p" }, createdAt: at(12, 9) }),
      ],
      undefined,
      "bubbles",
    ).filter((r) => r.kind === "message");
    expect(rows.map((r) => r.grouped)).toEqual([false, true, true, false, false, false]);
    const foot = (m: (typeof rows)[number]["message"]) => hangsUnder(m, false, undefined, "me");
    expect(
      rows.map((r) =>
        runAround(runPosition(r.grouped, Boolean(r.continued)), Boolean(r.above && foot(r.above)), foot(r.message)),
      ),
    ).toEqual(["start", "end", "solo", "solo", "solo", "solo"]);
  });

  test("a work card touches its introduction and, only when present, the next bubble", () => {
    for (const run of ["solo", "start", "mid", "end"] as const) expect(bubbleAt(run, 0, 1)).toBe(run);
    expect([bubbleAt("solo", 0, 2), bubbleAt("solo", 1, 2)]).toEqual(["start", "end"]);
    expect([bubbleAt("start", 0, 2), bubbleAt("start", 1, 2), bubbleAt("end", 0, 1)]).toEqual(["start", "mid", "end"]);
    expect([0, 1, 2].map((i) => bubbleAt("mid", i, 3))).toEqual(["mid", "mid", "mid"]);
    expect([0, 1, 2].map((i) => bubbleAt("end", i, 3))).toEqual(["mid", "mid", "end"]);
  });

  test("an unread marker breaks both facing corners and brings back the speaker on the next row", () => {
    const [first, second, third] = buildRows([
      message({ id: "one" }),
      message({ id: "two" }),
      message({ id: "three" }),
    ]).filter((row) => row.kind === "message");
    if (!first || !second || !third) throw new Error("missing message");
    const split: Row[] = [first, { kind: "unseen", key: "new" }, second, third];
    const rows = split.map(visibleTurn);
    expect(rows[0]).toMatchObject({ grouped: false, continued: false });
    expect(rows[2]).toMatchObject({ grouped: false, above: undefined, continued: true });
    expect(rows[3]).toBe(third);
    expect(first.continued).toBe(true);
    expect(second.grouped).toBe(true);
  });

  test("a group gives each speaker one byline, including an agent after a teammate", () => {
    const people = ["one", "two", "two", "one"].map((id, i) =>
      message({ id: String(i), author: { type: "person", id } }),
    );
    const agent = message({ id: "4", author: { type: "agent", id: "bot" } });
    const rows = buildRows([...people, agent, { ...agent, id: "5" }]).map(visibleTurn);
    expect(rows.flatMap((row) => (row.kind === "message" && !row.grouped ? [row.message.id] : []))).toEqual([
      "0",
      "1",
      "3",
      "4",
    ]);
  });

  test("a time line says when it picks up again: each day's first message and each after a pause", () => {
    const rows = buildRows(
      [
        message({ id: "a", createdAt: at(15, 29) }),
        message({ id: "b", createdAt: at(15, 30), author: { type: "agent", id: "ada" } }),
        // Under the pause: no line.
        message({ id: "c", createdAt: at(15, 40) }),
        // A pause: its line.
        message({ id: "d", createdAt: at(15, 55) }),
        // A new day: one line, with the time.
        message({ id: "e", createdAt: at(9, 2, 19) }),
      ],
      undefined,
      "bubbles",
    );
    expect(shape(rows)).toEqual(["time", "a", "b", "c", "time", "d", "time", "e"]);
    // The pause's line keeps its key as messages come (its message's), and nothing groups across it.
    const pause = rows[4];
    expect(pause?.kind === "day" && pause.key).toBe("at-d");
    const d = rows[5];
    expect(d?.kind === "message" && d.grouped).toBe(false);
    expect(PAUSE_MS).toBe(15 * 60_000);
  });

  test("the time line is the day and the time, quieter than a day's, only where no name says a turn's time", () => {
    const messages = [message({ id: "a", createdAt: at(15, 0) }), message({ id: "b", createdAt: at(17, 0) })];
    for (const style of ["bubbles", "compact", "left", "comfortable"] as const)
      for (const names of [true, false]) {
        // A page that names its speakers says the time beside each name. In a DM nobody is named.
        const page = style === "left" || style === "comfortable";
        expect(pausesSaid({ style, names })).toBe(!page || !names);
        const rows = buildRows(messages, undefined, style, pausesSaid({ style, names }));
        expect(shape(rows)).toEqual(page && names ? ["day", "a", "b"] : ["time", "a", "time", "b"]);
      }
  });
});
