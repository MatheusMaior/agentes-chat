import { describe, expect, test } from "bun:test";
import { keys, type Message } from "@agenteschat/client";
import { QueryClient } from "@tanstack/react-query";
import {
  bodyKeyOf,
  buildRows,
  CHAT_TEXT,
  isPauseRow,
  mayBeCut,
  reportFactOf,
  reportRestOf,
} from "../../src/features/chat/logic";
import { answeredReport, isOnlyWords } from "../../src/features/chat/routine-report";
import { type Row, rowType, stackReports, wholeReports } from "../../src/features/chat/screen/rows";

// ADR 0259, addendum of 2026-12-22 on routines' reports: what one routine says in a day reads as one, a line for each
// of the earlier ones and the latest whole, and nothing that waits on a person ever hides behind a line.

const at = (time: string) => `2026-12-22T${time}:00.000Z`;
const report = (id: string, time: string, extra: Partial<Message> = {}): Message => ({
  id,
  channelId: "c",
  threadId: null,
  author: { type: "agent", id: "mel" },
  body: `Total de hoje: ${id}`,
  mentionedAgentIds: [],
  agentRunId: `run-${id}`,
  createdAt: at(time),
  editedAt: null,
  ...extra,
  meta: { routine: { id: "rt-1", name: "Novas assinaturas", noticeId: `n-${id}` }, work: { steps: 3 }, ...extra.meta },
});
const said = (id: string, time: string, extra: Partial<Message> = {}): Message => ({
  ...report(id, time),
  author: { type: "person", id: "ana" },
  agentRunId: null,
  ...extra,
  meta: extra.meta,
});

const never = () => false;
/** Each message's id and how it stands, in order. */
const stood = (rows: readonly Row[]) =>
  rows.flatMap((r) => (r.kind === "message" ? [`${r.message.id}:${r.stack ?? "whole"}`] : []));
const page = (messages: Message[], times = false) => buildRows(messages, undefined, "comfortable", times) as Row[];

describe("one routine's reports of a day", () => {
  test("the earlier ones are a line each under one name with the newest time, the latest is whole", () => {
    const rows = stackReports(page([report("1", "10:00"), report("2", "14:00"), report("3", "16:25")]), never);
    expect(stood(rows)).toEqual(["1:first", "2:line", "3:last"]);
    const [first, , last] = rows.filter((r) => r.kind === "message");
    expect(first?.headTime).toBe(at("16:25"));
    // The latest goes on under them: no name of its own again.
    expect(last?.grouped).toBe(true);
    expect(last?.above?.id).toBe("2");
    expect(rows.map(rowType)).toEqual(["day", "report-first", "report-line", expect.stringContaining("message-")]);
    // Every message keeps its row and its key: a search or a notification still lands on it.
    expect(rows.map((r) => r.key)).toEqual(
      page([report("1", "10:00"), report("2", "14:00"), report("3", "16:25")]).map((r) => r.key),
    );
  });

  test("a grown post counts by the last thing it said", () => {
    const body = "Total de hoje: 1\n\nTotal de hoje: 2";
    const grown = report("1", "10:00", {
      body,
      editedAt: at("12:30"),
      meta: { routineAdds: [{ at: at("12:30"), from: 18, len: body.length }] },
    });
    const rows = stackReports(page([report("0", "09:00"), grown]), never);
    expect(rows.find((r) => r.kind === "message")).toMatchObject({ headTime: at("12:30") });
  });

  test("a grown post is a line as long as it says where each of its reports starts", () => {
    const body = "Total de hoje: 1\n\nTotal de hoje: 2";
    const adds = { routineAdds: [{ at: at("12:30"), from: 18 }] };
    const grown = (meta: Record<string, unknown>) => report("1", "10:00", { body, editedAt: at("12:30"), meta });
    expect(stood(stackReports(page([grown(adds), report("2", "14:00")]), never))).toEqual(["1:first", "2:last"]);
    // Nobody knows where its newest words are: one line for all of it would hide them.
    expect(stood(stackReports(page([grown({}), report("2", "14:00"), report("3", "15:00")]), never))).toEqual([
      "1:whole",
      "2:first",
      "3:last",
    ]);
  });

  test("one alone, two routines, two agents and two days stay as they are", () => {
    for (const messages of [
      [report("1", "10:00")],
      [
        report("1", "10:00"),
        report("2", "11:00", { meta: { routine: { id: "rt-2", name: "Vendas", noticeId: "x" } } }),
      ],
      [report("1", "10:00"), report("2", "11:00", { author: { type: "agent", id: "tito" } })],
      [report("1", "10:00"), report("2", "10:00", { createdAt: "2026-12-23T18:00:00.000Z" })],
    ]) {
      const rows = page(messages);
      // The very same rows: nothing is drawn again.
      expect(stackReports(rows, never)).toBe(rows);
    }
  });

  test("anything said between them starts them over", () => {
    const rows = stackReports(
      page([
        report("1", "10:00"),
        report("2", "11:00"),
        said("oi", "12:00"),
        report("3", "13:00"),
        report("4", "14:00"),
      ]),
      never,
    );
    expect(stood(rows)).toEqual(["1:first", "2:last", "oi:whole", "3:first", "4:last"]);
  });

  test("a DM's lines of the time between two of them go, and the one before them stays", () => {
    const rows = page([said("oi", "08:00"), report("1", "10:00"), report("2", "14:00")], true);
    expect(rows.filter(isPauseRow)).toHaveLength(2);
    const next = stackReports(rows, never);
    expect(next.map((r) => (r.kind === "message" ? r.message.id : r.kind))).toEqual(["day", "oi", "day", "1", "2"]);
  });

  test("one that waits on somebody, brought a file or was answered is never a line", () => {
    for (const extra of [
      { actions: [{ id: "a" }] as unknown as NonNullable<Message["actions"]> },
      { reactions: [{ emoji: "👍", count: 1, mine: false }] as unknown as NonNullable<Message["reactions"]> },
      { pinned: { at: at("10:01") } as unknown as NonNullable<Message["pinned"]> },
      { mentionedAgentIds: ["tito"] },
      { meta: { artifacts: ["art-1"] } },
      { meta: { somethingNew: true } },
    ] satisfies Partial<Message>[]) {
      const rows = stackReports(page([report("1", "10:00", extra), report("2", "11:00"), report("3", "12:00")]), never);
      expect([Object.keys(extra), stood(rows)]).toEqual([Object.keys(extra), ["1:whole", "2:first", "3:last"]]);
    }
    // As the latest it is whole anyway, with what it brought.
    const last = stackReports(
      page([report("1", "10:00"), report("2", "11:00", { meta: { artifacts: ["a"] } })]),
      never,
    );
    expect(stood(last)).toEqual(["1:first", "2:last"]);
  });

  test("one in front of the reader stays whole when the routine says the next one", () => {
    const before = stackReports(page([report("1", "10:00"), report("2", "11:00")]), never);
    expect(wholeReports(before)).toEqual(["2"]);
    const seen = new Set(wholeReports(before));
    const after = stackReports(page([report("1", "10:00"), report("2", "11:00"), report("3", "12:00")]), (m) =>
      seen.has(m.id),
    );
    expect(stood(after)).toEqual(["1:first", "2:last", "3:whole"]);
    // Come back to later, both of the older ones are lines.
    expect(
      stood(stackReports(page([report("1", "10:00"), report("2", "11:00"), report("3", "12:00")]), never)),
    ).toEqual(["1:first", "2:line", "3:last"]);
  });
});

describe("a report's words alone", () => {
  test("what is drawn beside the words, or not known here, keeps it whole", () => {
    expect(isOnlyWords(report("1", "10:00"))).toBe(true);
    expect(isOnlyWords(report("1", "10:00", { meta: { readOutside: true, viaRoutine: true } }))).toBe(true);
    expect(isOnlyWords(report("1", "10:00", { meta: { memoryUpdates: [] } }))).toBe(false);
    expect(isOnlyWords(report("1", "10:00", { local: "pending" }))).toBe(false);
  });
});

test("the routine's own report is found by its notice, in the channel or in the thread it is read from", () => {
  const notice = (id: string, text: string): Message => ({
    ...report(id, "09:59"),
    id,
    body: "",
    meta: { notice: { kind: "routine_handoff", text } },
  });
  const qc = new QueryClient();
  const answer = report("1", "10:00");
  expect(answeredReport(qc, "org", answer)).toBeNull();
  qc.setQueryData(keys.messages("org", "c"), [notice("n-1", "7 assinaturas hoje")]);
  expect(answeredReport(qc, "org", answer)).toBe("7 assinaturas hoje");
  expect(answeredReport(qc, "org", said("oi", "10:01"))).toBeNull();
});

test("gone to, a message opens whole when it may be showing only its start", () => {
  const plain = (body: string) => said("x", "10:00", { body });
  expect(mayBeCut(plain("Combinado, te mando até as 18h"))).toBe(false);
  expect(mayBeCut(plain("Uma linha comprida. ".repeat(20)))).toBe(true);
  expect(mayBeCut(plain(Array.from({ length: 20 }, (_, i) => `- ${i}`).join("\n")))).toBe(true);
  // A report folds what follows its news, however short.
  expect(mayBeCut(report("1", "10:00"))).toBe(true);
});

test("the routine's own report opens each time it is asked for, after it was closed too", () => {
  const closed = bodyKeyOf(true, false, 1);
  expect(bodyKeyOf(true, true, 1)).not.toBe(closed);
  // Closed in the row, whose key is still the first ask's: the second one draws it anew.
  expect(bodyKeyOf(true, true, 2)).not.toBe(bodyKeyOf(true, true, 1));
  // Nothing opened: the row stays the one it is.
  expect(bodyKeyOf(false, false, 0)).toBe(bodyKeyOf(false, true, 3));
});

test("a report's facts and what follows them are a point under the words, at every step of the text", () => {
  for (const text of Object.values(CHAT_TEXT)) {
    expect(reportFactOf(text)).toEqual({ fontSize: text.fontSize - 1, lineHeight: text.lineHeight - 4 });
    expect(reportRestOf(text).fontSize).toBe(reportFactOf(text).fontSize);
    expect(reportRestOf(text).lineHeight).toBeGreaterThan(reportFactOf(text).lineHeight);
  }
});
