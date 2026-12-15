import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { movedOnKey, stoppedRunsKey, stoppedRunsOf } from "../../src/features/chat/stopped-runs";
import { chatScreenSource } from "./chat-screen-source";
import { message } from "./fixtures";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

const ada = { type: "agent" as const, id: "ada" };
const notice = (id: string, runId: string, reason: string | null = null) =>
  message({
    id,
    author: ada,
    meta: {
      notice: {
        kind: "run_stopped",
        text: "stopped",
        refs: { runId, byUserId: "me", byName: "Ana", label: "Fix the CI", was: "working", reason },
      },
    },
  });
const reply = (id: string, runId: string, meta: Record<string, unknown> = { canceled: { byUserId: "me" } }) =>
  message({ id, author: ada, agentRunId: runId, meta });

describe("one stop, one pill", () => {
  test("a stop notice whose stopped reply is here goes into that reply's pill", () => {
    const runs = stoppedRunsOf([reply("m1", "r1"), notice("n1", "r1", "wrong repo")]);
    expect([...runs.keys()]).toEqual(["r1"]);
    expect(runs.get("r1")?.notice).toMatchObject({ byUserId: "me", byName: "Ana", reason: "wrong repo" });
    expect(runs.get("r1")?.message.id).toBe("n1");
  });

  test("stopped while queued (no reply), or a reply that wasn't stopped: the notice keeps its own pill", () => {
    expect(stoppedRunsOf([notice("n1", "r1")]).size).toBe(0);
    expect(stoppedRunsOf([reply("m1", "r1", {}), notice("n1", "r1")]).size).toBe(0);
    // Media an agent posts after its reply carries the run too, but is never the reply.
    expect(stoppedRunsOf([reply("m2", "r1", { canceled: {}, mediaAfter: "m1" }), notice("n1", "r1")]).size).toBe(0);
    // A reply with no notice here has nothing to merge.
    expect(stoppedRunsOf([reply("m1", "r1")]).size).toBe(0);
  });

  test("the rows redraw when a reason is said, not on every message", () => {
    const before = stoppedRunsKey(stoppedRunsOf([reply("m1", "r1"), notice("n1", "r1")]));
    const person = message({ id: "x", author: { type: "person", id: "me" } });
    const more = stoppedRunsKey(stoppedRunsOf([reply("m1", "r1"), notice("n1", "r1"), person]));
    const said = stoppedRunsKey(stoppedRunsOf([reply("m1", "r1"), notice("n1", "r1", "why")]));
    expect(more).toBe(before);
    expect(said).not.toBe(before);
  });

  test("a stop whose agent went on offers no Continue: the list provides which, the row reads it", () => {
    expect(movedOnKey(new Set(["r2", "r1"]))).toBe(movedOnKey(new Set(["r1", "r2"])));
    expect(movedOnKey(new Set(["r1"]))).not.toBe(movedOnKey(new Set()));
    const screen = chatScreenSource();
    expect(screen).toContain("<StopsMovedOnContext.Provider value={stopsMoved}>");
    expect(screen).toContain("stopsMovedOn(");
    // Only a stop a person made (also through the right hand) or a run at its limit picks up again: never the system's.
    expect(src("features/chat/MessageRow.tsx")).toContain(
      "const open = Boolean(limit || by) && may && !continued && !busy && !movedOn;",
    );
  });

  test("the conversation's list provides the stops; the notice draws nothing while its reply has them", () => {
    expect(chatScreenSource()).toContain("<StoppedRunsContext.Provider value={stoppedRuns}>");
    const line = src("features/chat/StoppedLine.tsx");
    expect(line).toContain("const inReply = useStoppedRun(notice.runId);\n  if (inReply) return null;");
    expect(line).not.toContain("taskManager.stopped.told");
    const row = src("features/chat/MessageRow.tsx");
    expect(row).toContain("const stop = useStoppedRun(limit ? null : runId);");
    expect(row).toContain("<StopPill");
  });
});

describe("the event pill", () => {
  test("centred, no frame, no fill and no hairlines, as the web's; what opens text is an action", () => {
    const pill = src("ui/EventPill.tsx");
    expect(pill).toContain('pill: { alignSelf: "stretch", alignItems: "center", gap: 4 },');
    expect(pill).not.toMatch(/frame: \{[^}]*(backgroundColor|borderWidth)/);
    expect(pill).not.toContain("styles.rule");
    expect(pill).toContain('<Icon name="right" size={12} color={c.faint} />');
    expect(pill).toContain('turned: { transform: [{ rotate: "90deg" }] }');
    expect(src("ui/index.ts")).toContain('} from "./EventPill";');
  });

  test("inside a message it starts where the words start, its actions under it from the same edge, as the web's", () => {
    const pill = src("ui/EventPill.tsx");
    expect(pill).toContain("const start = startProp ?? inMessage;");
    expect(pill).toContain('start: { alignItems: "flex-start" },');
    expect(pill).toContain("mainStart: { paddingLeft: 0 },");
    expect(pill).toContain('underStart: { alignItems: "flex-start", marginLeft: -UNDER_SLOP_X },');
    expect(pill).toContain('wrapStart: { justifyContent: "flex-start" },');
    // Every part of a message row, never a line standing alone in the conversation (`EventLine`).
    const row = src("features/chat/MessageRow.tsx");
    expect(row).toContain("<EventPillStart.Provider value>");
    expect(src("features/chat/EventLine.tsx")).not.toContain("EventPillStart");
  });

  test("actions under the sentence keep the room the sentence has over it: 7 from the frame's edge (#8)", () => {
    const pill = src("ui/EventPill.tsx");
    expect(pill).toContain("const MAIN_Y = 6;");
    expect(pill).toMatch(/main: \{[^}]*paddingVertical: MAIN_Y,/);
    expect(pill).toMatch(/under: \{[^}]*paddingBottom: 1,/);
    expect(pill).toContain("const ACTION_UNDER_H = 28;");
    expect(pill).toContain("actionUnder: { paddingHorizontal: 0, minHeight: ACTION_UNDER_H,");
  });

  test("first under the name (a stopped reply with no words), its sentence sits where the words would start", () => {
    const pill = src("ui/EventPill.tsx");
    const row = src("features/chat/MessageRow.tsx");
    expect(row).toMatch(/who: \{[^}]*marginBottom: NAME_GAP,/);
    // The row asks only for the stopped line, never in Compacta, nor under a part drawn before it.
    expect(row).toContain("value={stopUnderName ? (bubbled ? 0 : rhythm.part - NAME_GAP) : null}");
    const when = row.slice(row.indexOf("const stopUnderName ="), row.indexOf("const nameOrWords ="));
    for (const not of ["!compact", "!words", "!pinLine", "!media", "!captioned", "!workFold", "!spilled", "!inBubble"])
      expect(when).toContain(not);
    // It pays back the row's extra gap and the frame's room over its sentence (MAIN_Y): the sentence lands NAME_GAP
    // under the name, or a bubble's edge under a byline.
    expect(pill).toContain("over === null ? null : { marginTop: -(over + MAIN_Y) }");
  });

  test("a sentence that wraps keeps its mark and its time on its first line, not between two lines (#8)", () => {
    const pill = src("ui/EventPill.tsx");
    // The row tops its parts; the mark sits where the eye reads the words' first line, the time is one such line.
    expect(pill).toMatch(/main: \{\s*flexDirection: "row",\s*alignItems: "flex-start",/);
    // The words are the small variant with no size of their own, so they grow with the person's text size.
    expect(pill).toContain('color={markColor ?? c.faint} variant="small" />');
    expect(pill).not.toContain("fontSize");
  });

  test("a sentence that takes more than a line puts its actions under it, centred", () => {
    const pill = src("ui/EventPill.tsx");
    // More than a line beside the actions (the sentence's row past one line of the small text), or too little room
    // left for it: under.
    expect(pill).toContain("const wraps = (main.current?.offsetHeight ?? 0) - 2 * MAIN_Y > line * 1.5;");
    expect(pill).toContain("if (wraps || room - beside < ACT_TEXT_MIN) setUnder(true);");
    expect(pill).toContain("const stacked = list.length > 0 && under;");
    expect(pill).toContain('under: { alignItems: "center",');
  });

  test("beside or under is decided before the pill is drawn, never after it showed one way (no jump)", () => {
    const pill = src("ui/EventPill.tsx");
    // Read from the layout in a layout effect (in step with the commit), not from events that come after the paint.
    const decide = pill.slice(pill.indexOf("useLayoutEffect(() => {"), pill.indexOf("const markNode ="));
    expect(decide).toContain("pill.current?.offsetWidth");
    expect(decide).toContain("acts.current?.offsetWidth");
    expect(decide).toContain("main.current?.offsetHeight");
    expect(pill).not.toContain("onTextLayout");
    expect(pill).not.toContain("setActionsWidth");
  });

  test("an action is a finger's 44 beside the sentence and under it, and lights only once the press holds", () => {
    const pill = src("ui/EventPill.tsx");
    expect(pill).toContain("const ACTION_H = 30;");
    expect(pill).toContain("hitSlop={under ? UNDER_SLOP : BESIDE_SLOP}");
    expect(pill).toContain("const BESIDE_SLOP = { top: (TOUCH - ACTION_H) / 2, bottom: (TOUCH - ACTION_H) / 2 };");
    expect(pill).toMatch(
      /const UNDER_SLOP = \{\s*top: \(TOUCH - ACTION_UNDER_H\) \/ 2,\s*bottom: \(TOUCH - ACTION_UNDER_H\) \/ 2,/,
    );
    expect(pill).toMatch(/actions: \{[^}]*minHeight: ACTION_H \}/);
    expect(30 + 2 * ((44 - 30) / 2)).toBe(44);
    expect(28 + 2 * ((44 - 28) / 2)).toBe(44);
    // The words under the sentence reach half the room to the next one: their targets never overlap.
    expect(pill).toContain("const UNDER_SLOP_X = 8;");
    expect(pill).toContain('slotUnder: { flexDirection: "row", marginHorizontal: UNDER_SLOP_X },');
    expect(pill).toContain("unstable_pressDelay={PRESS_DELAY}");
  });

  test("the automatic lines use it: notices, stops, decided requests, the task taken, the speed fallback", () => {
    for (const file of [
      "features/chat/EventLine.tsx",
      "features/chat/StoppedLine.tsx",
      "features/chat/asks.tsx",
      "features/chat/issue-work.tsx",
    ])
      expect(src(file)).toContain("<EventPill");
    // No more " · " chains with the time in the notice line. A return has no line here (the dock holds it), so no
    // "Cancel" either.
    const line = src("features/chat/EventLine.tsx");
    expect(line).toContain("time={when.time(message.createdAt)}");
    expect(line).not.toContain("followUpCancel");
    expect(line).not.toContain('" · "');
  });

  test("a decided approval is one line in the stream: who decided and what, its date, Cancel as an action, the reason", () => {
    const cards = src("features/chat/cards.tsx");
    const answer = cards.slice(
      cards.indexOf("function useApprovalAnswer("),
      cards.indexOf("function ApprovalGroupAsk("),
    );
    expect(answer).toContain("words: decisionOutcome(t, a, meId, (id) => dir.memberById.get(id)?.name)");
    // When it ended: its decision's time, or an expired one's deadline (expiring records no decision).
    expect(answer).toContain("const endedAt = approvalEndedAt(a);");
    expect(answer).toContain("time: endedAt ? when.short(endedAt) : undefined");
    expect(answer).toContain('label={t("approval.ahead.cancel")}');
    expect(answer).toContain('t("approval.reasonLine", { reason: a.reason })');
    // Decided, it stays its card, alone or with the others of its card: how it ended in the buttons' place, no pill.
    expect(cards).not.toContain("<AskDone");
    expect(cards).toContain("answer={answer}");
    const inline = cards.slice(cards.indexOf("function ApprovalInline("), cards.indexOf("const celebrated"));
    expect(inline).toContain("items.map((item) => asOfNow(item))");
    expect(inline).toContain("useExpired(cardDeadline(current))");
    expect(inline).toContain("if (current.length > 1) return <ApprovalGroupAsk items={current} />");
    expect(inline).toContain("return <ApprovalAsk approval={asOfNow(a)} />");
    // The card stops telling the conversation it waits.
    const asks = src("features/chat/asks.tsx");
    expect(asks).toContain("{pillWords(answer.time ? ");
    expect(asks).toContain("if (!store || !card || ended) return;");
    expect(asks).not.toContain("LinearTransition");
    expect(asks).toContain("<LayoutAnimationConfig skipEntering>");
  });
});

describe("a request still waiting, as a pill", () => {
  test("waiting: the words in ink; primary: the kit's small button, as on the web", () => {
    const pill = src("ui/EventPill.tsx");
    expect(pill).toContain('tone={waiting ? "ink" : "ink2"}');
    // One look for the viewer's next step: no amber tint of its own, the kit's button (AgentReceipts' look too).
    expect(pill).not.toContain("c.amber");
    expect(pill).toMatch(/<Button\s+variant="secondary"\s+size="sm"/);
    // A press beside the sentence is a rounded plate, never a square block.
    expect(pill).toContain("borderRadius: Math.round(ACTION_H * 0.3),");
  });

  test("for the viewer, the breathing square the requests already use; for someone else, a quiet icon", () => {
    const asks = src("features/chat/asks.tsx");
    const start = asks.indexOf("export function AskWaiting(");
    const waiting = asks.slice(start, asks.indexOf("\nfunction ", start));
    expect(waiting).toContain("<EventPill\n        waiting");
    expect(waiting).toContain("<WaitMark />");
    expect(waiting).toMatch(/forMe \? \([\s\S]*<WaitMark \/>[\s\S]*\) : \(\s*mark\s*\)/);
  });

  test("the cards that waited in a box with a button are waiting pills now, the main action tinted", () => {
    for (const file of [
      "features/ai/NoAiCard.tsx",
      "features/ai/StretchCard.tsx",
      "features/ai/OfferCard.tsx",
      "features/ai/CostlyProposalCard.tsx",
      "features/ai/UsagePauseCard.tsx",
      "features/usage/people.tsx",
      "features/outages/WaitCard.tsx",
    ]) {
      const text = src(file);
      expect([file, text.includes("<AskWaiting")]).toEqual([file, true]);
      expect([file, text.includes("<AskDone")]).toEqual([file, true]);
    }
    // The right hand's connect card is the request card's note, with a kit button.
    const intro = src("features/right-hand/Intro.tsx");
    expect(intro).toContain("<AskNote");
    expect(intro).not.toContain("<AskWaiting");
    // A computer coming back waits for no one here: never the viewer's mark, never a tinted action.
    const outage = src("features/outages/WaitCard.tsx");
    expect(outage).toContain("forMe={false}");
    expect(outage).not.toContain("primary");
    // No box with a button left in them.
    for (const file of ["features/ai/StretchCard.tsx", "features/ai/CostlyProposalCard.tsx"])
      expect([file, src(file).includes("<Button")]).toEqual([file, false]);
  });
});
