import { describe, expect, test } from "bun:test";
import { light as lightTokens } from "@agenteschat/tokens";
import { contrastRatio } from "@agenteschat/tokens/accent";
import { nextRoutine, sortWaiting, upcomingDay, waitingCardOf } from "../../src/features/activity/logic";
import type { WorkItem } from "../../src/features/agents/logic";
import { indexAgentRows } from "../../src/features/chats/now";
import { chatHref, notificationHref } from "../../src/features/links/logic";
import { appColors, appShadows } from "../../src/ui/palette";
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

describe("an agent's row says what matters", () => {
  test("waiting on you wins over working; it carries the exact request", () => {
    const state = indexAgentRows(
      [work("r:1", "theo")],
      [{ agentId: "theo", kind: "approval", title: "Fazer merge do PR #128 em main" }],
    )("theo", "d1");
    expect(state).toEqual({ kind: "waiting", wait: "approval", title: "Fazer merge do PR #128 em main" });
  });

  test("working: the item in this conversation first, else the agent's first", () => {
    const here = work("r:2", "nina", { channelId: "d2" });
    const elsewhere = work("r:3", "nina", { channelId: "c9" });
    const state = indexAgentRows(
      [elsewhere, here, work("r:4", "nina", { channelId: "d2" }), work("r:5", "nina", { channelId: "c9" })],
      [],
    );
    expect(state("nina", "d2")).toEqual({ kind: "working", work: here });
    expect(state("nina", "d7")).toEqual({ kind: "working", work: elsewhere });
    expect(state("nina", "c9")).toBe(state("nina", "d7"));
    expect(state("nina", "d2")).toBe(state("nina", "d2"));
  });

  test("agents sharing a channel keep their own priority and the first request wins", () => {
    const active = work("r:2", "nina", { channelId: "c1" });
    const state = indexAgentRows(
      [work("r:1", "theo", { channelId: "c1" }), active],
      [
        { agentId: null, kind: "question", title: "Unassigned" },
        { agentId: "theo", kind: "question", title: "Ready?" },
        { agentId: "theo", kind: "approval", title: "Send" },
      ],
    );
    expect(state("theo", "c1")).toEqual({ kind: "waiting", wait: "question", title: "Ready?" });
    expect(state("nina", "c1")).toEqual({ kind: "working", work: active });
    expect(state("iris", "c1")).toBeNull();
  });

  test("nothing to say: null (the last message shows)", () => {
    expect(
      indexAgentRows([work("r:1", "theo")], [{ agentId: "theo", kind: "question", title: "?" }])("iris", "d3"),
    ).toBe(null);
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
  test("light: white lists, grouped gray apart, darker secondary text, amber for waiting", () => {
    const c = appColors("light");
    expect(c.bg).toBe("#ffffff");
    expect(c.raised).toBe("#ffffff");
    expect(c.grouped).toBe("#f2f2f7");
    expect(c.muted).toBe("#48484d");
    // Small words in amber keep 4.5:1 on the white page and on the grouped gray.
    expect(contrastRatio(c.amber, c.bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(c.amber, c.grouped)).toBeGreaterThanOrEqual(4.5);
    // What it doesn't change stays the tokens' (the agent blue, danger).
    expect(c.agent).toBe(lightTokens.agent);
    expect(c.danger).toBe(lightTokens.danger);
  });

  test("dark stays the tokens' (grouped is the background)", () => {
    const c = appColors("dark");
    expect(c.grouped).toBe(c.bg);
    expect(c.bubble).toBe(c.raised);
    expect(appShadows("dark").e1.length).toBeGreaterThan(0);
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
