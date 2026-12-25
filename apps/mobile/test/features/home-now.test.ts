import { describe, expect, test } from "bun:test";
import { light as lightTokens } from "@agenteschat/tokens";
import { contrastRatio } from "@agenteschat/tokens/accent";
import { nextRoutine, sortWaiting, upcomingDay, waitingCardOf } from "../../src/features/activity/logic";
import type { WorkItem } from "../../src/features/agents/logic";
import { indexRowStates } from "../../src/features/chats/now";
import type { WaitingKind } from "../../src/features/chats/waiting";
import { chatHref, notificationHref } from "../../src/features/links/logic";
import { appColors, appShadows, sheetColors, withAccent } from "../../src/ui/palette";
import { countStyle, weights } from "../../src/ui/type-scale";
import { at, notification } from "./fixtures";

const NOW = new Date(2026, 9, 17, 15, 0);

const work = (key: string, agentId: string, over: Partial<WorkItem> = {}): WorkItem => ({
  key,
  agentId,
  kind: "run",
  what: "Corrige o login com Google",
  channelId: "d1",
  threadId: null,
  where: { kind: "dm", name: null },
  missionId: null,
  plan: null,
  since: at(30),
  waiting: false,
  forAgentId: null,
  messageId: null,
  ...over,
});

/** An agent's DM, a channel and a thread, as the rows name them. */
const dm = (id: string, channelId: string) => ({
  kind: "dm" as const,
  channelId,
  with: { type: "agent" as const, id },
});
const room = (channelId: string) => ({ kind: "channel" as const, channelId });
const thread = (threadId: string) => ({ kind: "thread" as const, threadId });
/** Something that waits on me: who asks, where. */
const ask = (
  agentId: string | null,
  title: string,
  over: { kind?: WaitingKind; channelId?: string | null; threadId?: string | null } = {},
) => ({ agentId, title, kind: "approval" as WaitingKind, channelId: null, threadId: null, ...over });
const states = (waiting: ReturnType<typeof ask>[], items: WorkItem[] = [], listed: string[] = ["d1", "c1"]) =>
  indexRowStates({ work: items, waiting, listed: new Set(listed) });

describe("a conversation's row says what matters", () => {
  test("waiting on you wins over working; it carries the exact request and who asks", () => {
    const title = "Fazer merge do PR #128 em main";
    const state = states([ask("theo", title, { channelId: "d1" })], [work("r:1", "theo")]);
    expect(state(dm("theo", "d1"))).toEqual({ kind: "waiting", wait: "approval", title, agentId: "theo" });
  });

  test("a request made in a channel is on the channel's row, and on no other", () => {
    const state = states([ask("theo", "Publicar", { channelId: "c1" })]);
    expect(state(room("c1"))).toMatchObject({ kind: "waiting", title: "Publicar", agentId: "theo" });
    expect(state(dm("theo", "d1"))).toBeNull();
    expect(state(room("c2"))).toBeUndefined();
  });

  test("a request with no row of its own (a task's, a file's, a channel I left) stays on its agent's DM", () => {
    expect(states([ask("theo", "Pagar")])(dm("theo", "d1"))).toMatchObject({ title: "Pagar" });
    expect(states([ask("theo", "Pagar", { channelId: "c-left" })])(dm("theo", "d1"))).toMatchObject({ title: "Pagar" });
  });

  test("a request of a thread is on the thread's row too; a mission's thread says how far the mission is instead", () => {
    const state = states([
      ask("theo", "Trocar o preço", { channelId: "c1", threadId: "t1" }),
      ask("theo", "Lançamento", { kind: "mission", channelId: "c1", threadId: "t2" }),
    ]);
    expect(state(thread("t1"))).toMatchObject({ title: "Trocar o preço" });
    expect(state(thread("t2"))).toBeUndefined();
  });

  test("working: the item in this conversation first, else the agent's first", () => {
    const here = work("r:2", "nina", { channelId: "d2" });
    const elsewhere = work("r:3", "nina", { channelId: "c9" });
    const items = [elsewhere, here, work("r:4", "nina", { channelId: "d2" }), work("r:5", "nina", { channelId: "c9" })];
    const state = states([], items);
    expect(state(dm("nina", "d2"))).toEqual({ kind: "working", work: here });
    expect(state(dm("nina", "d7"))).toEqual({ kind: "working", work: elsewhere });
    expect(state(dm("nina", "c9"))).toBe(state(dm("nina", "d7")));
    expect(state(dm("nina", "d2"))).toBe(state(dm("nina", "d2")));
  });

  test("of several requests the first wins, on each row that says one", () => {
    const state = states(
      [
        ask(null, "Unassigned", { kind: "question", channelId: "c1" }),
        ask("theo", "Ready?", { kind: "question" }),
        ask("theo", "Send"),
      ],
      [work("r:1", "theo", { channelId: "c1" })],
    );
    expect(state(room("c1"))).toMatchObject({ title: "Unassigned", agentId: null });
    expect(state(dm("theo", "d1"))).toMatchObject({ wait: "question", title: "Ready?" });
    expect(state(dm("iris", "d3"))).toBeNull();
  });
});

describe("Atividade: cards and what comes next", () => {
  test("a request: its exact action, its deadline, Revisar", () => {
    const expiresAt = at(-40);
    const card = waitingCardOf(
      notification({ id: "n1", kind: "approval", latest: { title: "Fazer merge do PR #128 em main", expiresAt } }),
    );
    expect(card).toEqual({ kind: "approval", title: "Fazer merge do PR #128 em main", expiresAt, action: "review" });
  });

  test("a question: Responder, no deadline", () => {
    expect(
      waitingCardOf(notification({ id: "n2", kind: "agent_question", latest: { text: "Devolvo o reembolso?" } })),
    ).toEqual({ kind: "question", title: "Devolvo o reembolso?", expiresAt: null, action: "answer" });
  });

  test("someone asking to join: the newest name (no actor, not a member yet), Revisar, after the rest", () => {
    const join = notification({
      id: "j",
      kind: "join_request",
      waiting: true,
      actors: [],
      count: 2,
      latest: { title: "Ana Souza" },
      updatedAt: at(1),
    });
    expect(waitingCardOf(join)).toEqual({ kind: "join", title: "Ana Souza", expiresAt: null, action: "review" });
    const approval = notification({ id: "a", kind: "approval", waiting: true, updatedAt: at(30) });
    const question = notification({ id: "q", kind: "agent_question", waiting: true, updatedAt: at(60) });
    expect(sortWaiting([join, approval, question]).map((n) => n.id)).toEqual(["q", "a", "j"]);
  });

  test("an agent waiting for a secret: its name and what for, its deadline, Abrir (typed in its card), on top", () => {
    const expiresAt = at(-12);
    const secret = notification({
      id: "s",
      kind: "secret_request",
      waiting: true,
      actors: [{ type: "agent", id: "theo" }],
      source: { channelId: "c1", threadId: "t1", messageId: "m1" },
      latest: { title: "NPM_TOKEN", text: "publicar o pacote", expiresAt },
      updatedAt: at(90),
    });
    expect(waitingCardOf(secret)).toEqual({
      kind: "secret",
      title: "NPM_TOKEN · publicar o pacote",
      expiresAt,
      action: "open",
    });
    // Its conversation opens, at the thread it was asked in, at its card.
    expect(notificationHref(secret)).toBe(chatHref("c1", "t1", "m1"));
    const question = notification({ id: "q", kind: "agent_question", waiting: true, updatedAt: at(1) });
    const approval = notification({ id: "a", kind: "approval", waiting: true, updatedAt: at(2) });
    expect(sortWaiting([approval, question, secret]).map((n) => n.id)).toEqual(["s", "q", "a"]);
  });

  test("the next routine: active, ahead, the soonest", () => {
    const now = NOW.getTime();
    const r = (id: string, minutesAhead: number | null, active = true) => ({
      id,
      active,
      nextRunAt: minutesAhead === null ? null : at(-minutesAhead, NOW),
    });
    expect(nextRoutine([r("a", 180), r("b", 60), r("c", 10, false), r("d", null), r("e", -5)], now)?.id).toBe("b");
    expect(nextRoutine([r("c", 10, false)], now)).toBeNull();
  });

  test("when the next event is: today, tomorrow, later", () => {
    expect(upcomingDay(new Date(2026, 9, 17, 18, 0).toISOString(), NOW)).toBe("today");
    expect(upcomingDay(new Date(2026, 9, 18, 9, 0).toISOString(), NOW)).toBe("tomorrow");
    expect(upcomingDay(new Date(2026, 9, 21, 9, 0).toISOString(), NOW)).toBe("later");
  });
});

describe("the native look", () => {
  test("light: white lists, grouped gray apart, small words readable on both", () => {
    const c = appColors("light");
    expect(c.bg).toBe("#ffffff");
    expect(c.raised).toBe("#ffffff");
    expect(c.grouped).toBe("#f2f2f7");
    for (const words of [c.muted, c.faint, c.amber])
      for (const behind of [c.bg, c.grouped, c.sunken])
        expect({ words, behind, ok: contrastRatio(words, behind) >= 4.5 }).toEqual({ words, behind, ok: true });
    // What it doesn't change stays the tokens' (the agent blue, danger).
    expect(c.agent).toBe(lightTokens.agent);
    expect(c.danger).toBe(lightTokens.danger);
  });

  test("dark: a black page, each step up from it told apart, small words readable on every one", () => {
    const c = appColors("dark");
    const sheet = sheetColors(c, "dark");
    expect(c.bg).toBe("#000000");
    expect(c.grouped).toBe(c.bg);
    // A card off the page, a picture's place off both, a bubble of someone else's off a card.
    expect(contrastRatio(c.raised, c.bg)).toBeGreaterThan(1.15);
    expect(contrastRatio(c.sunken, c.bg)).toBeGreaterThan(1.05);
    expect(contrastRatio(c.raised, c.sunken)).toBeGreaterThan(1.05);
    expect(contrastRatio(c.raised2, c.raised)).toBeGreaterThan(1.05);
    for (const words of [c.muted, c.faint, c.amber])
      for (const behind of [c.bg, c.sunken, c.raised, c.raised2, sheet.raised])
        expect({ words, behind, ok: contrastRatio(words, behind) >= 4.5 }).toEqual({ words, behind, ok: true });
  });

  test("my bubble on the page: the workspace's color, quiet in both themes, my words and a link readable on it", () => {
    for (const scheme of ["light", "dark"] as const)
      for (const accent of [null, "#f97316", "#a21caf", "#65a30d", "#ffff00"]) {
        const c = withAccent(appColors(scheme), scheme, accent);
        expect(contrastRatio(c.ink, c.bubble)).toBeGreaterThanOrEqual(10);
        expect(contrastRatio(c.agent, c.bubble)).toBeGreaterThanOrEqual(4);
        // Off the page, and never a block of color.
        expect(contrastRatio(c.bubble, c.bg)).toBeGreaterThan(1.02);
        expect(contrastRatio(c.bubble, c.bg)).toBeLessThan(1.7);
      }
  });

  test("light elevations are a hairline and a short shadow", () => {
    expect(appShadows("light").e1.at(-1)?.spread).toBe(0.5);
  });

  test("counts: system font, semibold, tabular figures (no Doto)", () => {
    const s = countStyle(14);
    expect(s).toEqual({ fontSize: 14, lineHeight: 17, fontWeight: weights.semibold, fontVariant: ["tabular-nums"] });
    expect("fontFamily" in s).toBe(false);
  });
});
