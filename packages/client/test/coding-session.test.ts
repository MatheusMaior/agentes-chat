import { expect, test } from "bun:test";
import { codingPicks, offerCodingSessions } from "../src/code/picks";
import {
  type CodingActivity,
  type CodingStep,
  codingQuestion,
  editedFiles,
  mergeActivity,
  noteOf,
  noteText,
  type OwnCodingSession,
  sentNotes,
  sessionFlow,
  sessionsNamed,
  traceColumns,
  traceDays,
} from "../src/code/session";

const at = (minutes: number) => new Date(new Date(2026, 4, 4, 9).getTime() + minutes * 60_000).toISOString();
const step = (position: number, kind: CodingStep["kind"], extra: Partial<CodingStep> = {}): CodingStep => ({
  position,
  kind,
  status: "done",
  label: kind === "say" || kind === "me" ? "" : "src/a.ts",
  change: null,
  additions: 0,
  deletions: 0,
  body: null,
  at: at(position),
  ...extra,
});
const activity = (steps: CodingStep[], extra: Partial<CodingActivity> = {}): CodingActivity => ({
  steps,
  words: [],
  after: steps.at(-1)?.position ?? -1,
  behind: false,
  state: "working",
  ...extra,
});

test("a step that was running is replaced by how it ended, and nothing new keeps the same reading", () => {
  const first = activity([step(1, "read"), step(2, "run", { status: "running" })], { after: 1 });
  const next = mergeActivity(first, activity([step(2, "run", { status: "failed" }), step(3, "say")]), 1);
  expect(next.steps.map((s) => [s.position, s.status])).toEqual([
    [1, "done"],
    [2, "failed"],
    [3, "done"],
  ]);
  expect(mergeActivity(next, activity([]), 3)).toBe(next);
});

test("a session of days fits the width it has, day by day, and never hides a failure", () => {
  const days = [0, 1, 2].flatMap((day) =>
    Array.from({ length: 230 }, (_, i) =>
      step(day * 1000 + i, i % 5 ? "read" : "edit", { additions: i % 5 ? 0 : 9, at: at(day * 1440 + i) }),
    ),
  );
  const failed = days[300] as CodingStep;
  failed.status = "failed";
  for (const cols of [40, 63, 96]) {
    const columns = traceColumns(days, cols);
    expect(columns.length).toBeLessThanOrEqual(cols);
    expect(columns.filter((c) => c === null)).toHaveLength(2);
    expect(columns.flatMap((c) => c?.steps ?? [])).toEqual(days);
    expect(columns.find((c) => c?.steps.includes(failed))?.cells.at(-1)).toBe("fail");
    expect(traceDays(columns)).toHaveLength(3);
  }
  // Two months in a phone's card: one line instead of a gap per day.
  const months = Array.from({ length: 600 }, (_, i) => step(i, "read", { at: at(i * 144) }));
  expect(traceColumns(months, 40)).not.toContain(null);
});

test("each turn reads as what was asked, the work and the app's last words, and yesterday is its own day", () => {
  const flow = sessionFlow({
    steps: [
      step(1, "me", { body: "Fix the login" }),
      step(2, "say", { body: "Let me look." }),
      step(3, "read"),
      step(4, "say", { body: "Fixed." }),
      step(1500, "edit"),
      step(1501, "say", { body: "Which one?", label: "Both" }),
      step(1502, "say", { body: "Done with both." }),
    ],
    words: [{ id: "w1", userId: "ana", text: "Now `@\u200bbob`'s page", at: at(1499) }],
  });
  const read = flow.map((day) =>
    day.parts.map((p) => (p.kind === "work" ? p.steps.map((s) => s.kind).join() : `${p.who}: ${p.text}`)),
  );
  expect(read).toEqual([
    ["person: Fix the login", "say,read", "app: Fixed."],
    ["person: Now `@bob`'s page", "edit", "app: Which one?", "person: Both", "app: Done with both."],
  ]);
});

test("an answer sent from the card isn't said twice", () => {
  const [day] = sessionFlow({
    steps: [step(1, "say", { body: "Which one?", label: "Both" }), step(3, "read")],
    words: [{ id: "w1", userId: "ana", text: "Both", at: at(2) }],
  });
  expect(day?.parts.filter((p) => p.kind === "talk")).toHaveLength(2);
});

test("a comment on a line goes out as text, comes back to its line, and is done when its turn ends", () => {
  const note = { path: "src/cart/total.ts", line: 12, text: "Use the cart's currency.\nAnd its locale." };
  expect(noteOf(noteText(note))).toEqual(note);
  expect(noteOf("`src/a.ts` is wrong")).toBeNull();
  const days = sessionFlow({ steps: [], words: [{ id: "n", userId: "ana", text: noteText(note), at: at(1) }] });
  expect(sentNotes(days, true).get(note.path)).toMatchObject([{ line: 12, done: false }]);
  expect(sentNotes(days, false).get(note.path)).toMatchObject([{ done: true }]);
});

test("options are the last lines, and a list in the middle of a question stays in it", () => {
  expect(codingQuestion("Which?\n• a\nor\n• Both carts\n• Only members")).toEqual({
    question: "Which?\n• a\nor",
    options: ["Both carts", "Only members"],
  });
  expect(codingQuestion("• alone")).toEqual({ question: "• alone", options: [] });
});

test("a file made here and edited after is still new, and an edit that failed changed nothing", () => {
  expect(
    editedFiles([
      step(1, "edit", { change: "create", additions: 10 }),
      step(2, "edit", { change: "edit", additions: 2, deletions: 1 }),
      step(3, "edit", { label: "src/b.ts", status: "failed", additions: 50 }),
    ]),
  ).toEqual([{ path: "src/a.ts", change: "create", additions: 12, deletions: 1 }]);
});

test("the @ menu keeps each app's sessions together, and a busy app never hides another's", () => {
  const of = (app: string, count: number) =>
    Array.from(
      { length: count },
      (_, i): OwnCodingSession => ({
        connectionId: app,
        id: `${app}-${i}`,
        handle: `${app}-${i}`,
        title: `Fix number ${i}`,
        project: "",
        state: "completed",
        updatedAt: at(i),
        app: { id: null, name: app, icon: null },
      }),
    );
  const mine = [...of("busy", 9), ...of("quiet", 2)];
  const ids = (query: string) => sessionsNamed(mine, query).map((s) => s.id);
  expect(ids("")).toEqual(["busy-0", "busy-1", "busy-2", "quiet-0", "quiet-1"]);
  expect(ids("number-1")).toEqual(["busy-1", "quiet-1"]);
});

test("two sessions of one title keep a name each, and a message says which of them it named", () => {
  const twin = (id: string): OwnCodingSession => ({
    connectionId: "c",
    id,
    handle: "fix-cart",
    title: "Fix cart",
    project: "acme/shop",
    state: "completed",
    updatedAt: at(0),
    app: { id: "t3", name: "T3 Code", icon: null },
  });
  expect(offerCodingSessions("org", [twin("a"), twin("b")]).map((s) => s.handle)).toEqual(["fix-cart", "fix-cart-2"]);
  // Found again by its words alone, it is still the second.
  expect(offerCodingSessions("org", [twin("b")])[0]?.handle).toBe("fix-cart-2");
  const named = (body: string) => codingPicks("org", body).map((p) => p.sessionId);
  expect(named("How is #fix-cart-2?")).toEqual(["b"]);
  expect(named("Is #fix-cart done, or #fix-carts?")).toEqual(["a"]);
  expect(named("@fix-cart")).toEqual([]);
});
