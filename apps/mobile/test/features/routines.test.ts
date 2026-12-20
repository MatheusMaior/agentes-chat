import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Routine, RoutineRun, RoutineScript } from "@agenteschat/client";
import {
  byAgent,
  cleanFilter,
  draftChanges,
  draftInput,
  draftOf,
  draftTrigger,
  everyMinutes,
  fixFor,
  futureRuns,
  HORIZON_AGENTS,
  hasFired,
  horizonAgents,
  horizonLanes,
  horizonPos,
  horizonRange,
  horizonTicks,
  inboxOf,
  isAtWork,
  isDoneOnce,
  isEventDriven,
  isPaused,
  laneTag,
  mailTrouble,
  nextLine,
  routineSections,
  routineTitle,
  ruleOf,
  runCaption,
  runScriptIcon,
  SCRIPT_ICON,
  scriptChoices,
  targetChoice,
  targetIcon,
  tickHours,
  toastParts,
  whenIcon,
  zoneOf,
} from "../../src/features/routines/logic";
import {
  defaultRule,
  fromApiRule,
  onceAt,
  onceRule,
  proposedRoutineWhen,
  type RecurrenceRule,
  ruleSentence,
  runLabel,
  toApiRule,
  upcomingLabels,
} from "../../src/features/routines/rule";
import { translator } from "./fixtures";

const SP = "America/Sao_Paulo";
const NOW = new Date("2026-10-28T15:00:00.000Z");
const later = (ms: number) => new Date(NOW.getTime() + ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const daily = {
  type: "schedule" as const,
  rule: { freq: "daily" as const, interval: 1, times: ["09:00"], timezone: SP, start: "2026-10-01" },
  cron: "0 9 * * *",
  timezone: SP,
  description: "Every day at 09:00",
};

function routine(over: Partial<Routine> & { id: string }): Routine {
  return {
    name: "Resumo do dia",
    agentId: "dev",
    prompt: "Resuma o que aconteceu no canal.",
    target: { type: "channel", channelId: "c1" },
    trigger: daily,
    active: true,
    nextRunAt: null,
    createdAt: "2026-10-01T12:00:00.000Z",
    access: "read",
    report: "when_new",
    pausedReason: null,
    failuresInRow: 0,
    state: "active",
    waitingFor: null,
    brain: { kind: "model", machineName: null },
    health: { ok: 0, silent: 0, failed: 0, skipped: 0, missed: 0, total: 0 },
    canSeeDetails: true,
    canManage: true,
    lastRun: null,
    recentRuns: [],
    usage: { runs: 0, tokens: 0, costNanoUsd: 0, billedTo: "api" },
    ...over,
  };
}

function run(over: Partial<RoutineRun> & Pick<RoutineRun, "id" | "at" | "status">): RoutineRun {
  return { code: null, summary: "", brain: null, link: null, finishedAt: null, ...over };
}

const once = (at: string) => ({ type: "once" as const, at, timezone: SP, description: "" });
const event = { type: "event" as const, event: "github.pr_opened" as const };
const email = { type: "email" as const, accountId: "m1", folder: "INBOX", filter: {} };
const webhook = { type: "webhook" as const, url: "https://app.agentes.test/api/hooks/x", signed: false };

describe("what a routine is", () => {
  test("a title: the name, or the first line of a prompt it was named with", () => {
    expect(routineTitle({ name: "Resumo diário", prompt: "Resuma o dia" })).toBe("Resumo diário");
    const chat = "Primeira linha curta\nsegunda linha com mais detalhes";
    expect(routineTitle({ name: chat, prompt: chat })).toBe("Primeira linha curta");
    const words = (n: number) => Array.from({ length: n }, () => "abcdefghi").join(" ");
    expect(routineTitle({ name: words(7), prompt: words(7) })).toBe(`${words(6)}…`);
    // A name over 80 characters is cut too, whatever the prompt.
    expect(routineTitle({ name: words(9), prompt: "x" })).toBe(`${words(6)}…`);
  });

  test("every N minutes, kept as a cron", () => {
    expect(everyMinutes("*/30 * * * *")).toBe(30);
    expect(everyMinutes(" */15 * * * * ")).toBe(15);
    expect(everyMinutes("* * * * *")).toBe(1);
    expect(everyMinutes("0 9 * * 1")).toBeNull();
  });

  test("live, paused, a one-off that ran, at work, a mailbox in trouble", () => {
    const fired = routine({ id: "o", trigger: once(later(-DAY)), active: false });
    expect([hasFired(fired), isDoneOnce(fired), isPaused(fired)]).toEqual([true, true, false]);
    // While its run works, a fired one-off is still live.
    expect(isDoneOnce({ ...fired, state: "running" })).toBe(false);
    expect(isPaused(routine({ id: "p", active: false }))).toBe(true);
    const states: Routine["state"][] = ["running", "waiting_person", "waiting_computer", "failing"];
    expect(states.map((state) => isAtWork({ state }))).toEqual([true, true, true, false]);
    expect(mailTrouble(routine({ id: "e", trigger: { ...email, status: "needs_reconnect" } }))).toBe("needs_reconnect");
    expect(mailTrouble(routine({ id: "e", trigger: { ...email, status: "active" } }))).toBeNull();
    expect(mailTrouble(routine({ id: "s" }))).toBeNull();
  });

  test("icons: where it delivers and what starts it", () => {
    expect(targetIcon({ type: "channel", channelId: "c1" })).toBe("hash");
    expect(targetIcon({ type: "dm" })).toBe("chat");
    expect(targetIcon({ type: "conversation", channelId: "c1", threadId: "t1" })).toBe("reply");
    expect(targetIcon({ type: "conversation", channelId: "c1", threadId: null })).toBe("hash");
    expect(targetIcon({ type: "artifact" })).toBe("doc");
    expect(whenIcon(routine({ id: "a", trigger: event }))).toBe("bolt");
    expect(whenIcon(routine({ id: "a", trigger: email }))).toBe("mail");
    const reminder = { type: "conversation" as const, channelId: "c1", threadId: null, reminder: true };
    expect(whenIcon(routine({ id: "a", trigger: once(later(HOUR)), target: reminder }))).toBe("bell");
    expect(whenIcon(routine({ id: "a", trigger: once(later(HOUR)) }))).toBe("clock");
    expect(whenIcon(routine({ id: "a" }))).toBe("clock");
  });
});

describe("its script (ADR 0317)", () => {
  const script = (over: Partial<RoutineScript> = {}): RoutineScript => ({
    id: "s1",
    status: "active",
    summary: "Lista os erros do Sentry das últimas 24 horas",
    agreements: 3,
    needed: 3,
    finished: 12,
    escalated: 1,
    createdAt: "2026-10-01T12:00:00.000Z",
    promotedAt: "2026-10-04T12:00:00.000Z",
    lastRunAt: null,
    retired: null,
    ...over,
  });

  test("its code for who reads the routine; the way back for who changes it, by what the script is doing", () => {
    /** A routine whose people turned habits on (off by default). */
    const choices = (over: Partial<Routine> = {}) => scriptChoices(routine({ id: "a", scriptsAllowed: true, ...over }));
    expect(choices()).toBeNull();
    expect(choices({ script: script() })).toMatchObject({ read: true, back: "undo" });
    // While it is tested beside the agent, the way back stops the test.
    expect(choices({ script: script({ status: "shadow", promotedAt: null }) })).toMatchObject({
      read: true,
      back: "stopTest",
    });
    // Back with the agent already: nothing to send back.
    const retired = script({
      status: "retired",
      retired: { reason: "failing", at: NOW.toISOString(), byUserId: null },
    });
    expect(choices({ script: retired })).toMatchObject({ read: true, back: null });
    // Who only reads the routine never sends it back; who may not read its instructions never sees the code.
    expect(choices({ canManage: false, script: script() })).toMatchObject({ read: true, back: null });
    expect(choices({ canSeeDetails: false, script: script({ summary: null }) })).toMatchObject({
      read: false,
      back: "undo",
    });
  });

  test("Pode virar hábito, off by default: the switch where a habit fits; off, no habit and nothing to send back", () => {
    const fits = { id: "a", scriptsAllowed: false, scriptable: true } as const;
    const none = { script: null, read: false, back: null };
    expect(scriptChoices(routine(fits))).toEqual({ ...none, toggle: true, allowed: false });
    expect(scriptChoices(routine({ ...fits, scriptsAllowed: true }))).toEqual({ ...none, toggle: true, allowed: true });
    // Turned off with a habit: none shown, nothing to send back.
    expect(scriptChoices(routine({ ...fits, script: script() }))).toEqual({ ...none, toggle: true, allowed: false });
    // Who only reads it sees nothing of habits off; where none fits, neither does anyone.
    expect(scriptChoices(routine({ ...fits, canManage: false }))).toBeNull();
    expect(scriptChoices(routine({ ...fits, scriptable: false }))).toBeNull();
  });

  test("icons: tested, doing the runs, back with the agent; a run done without AI apart from the rest", () => {
    expect(SCRIPT_ICON).toEqual({ shadow: "code", active: "bolt", retired: "undo" });
    expect(runScriptIcon({ mode: "active", outcome: "report" })).toBe("bolt");
    expect(runScriptIcon({ mode: "active", outcome: "silent" })).toBe("bolt");
    expect(runScriptIcon({ mode: "active", outcome: "silent", choices: 1 })).toBe("code");
    expect(runScriptIcon({ mode: "active", outcome: "report", choices: 2 })).toBe("code");
    expect(runScriptIcon({ mode: "active", outcome: "escalate" })).toBe("code");
    expect(runScriptIcon({ mode: "shadow", outcome: "report", verdict: "agreed" })).toBe("code");
    expect(runScriptIcon({ mode: "recheck", outcome: "error" })).toBe("code");
  });
});

describe("the list", () => {
  const a = routine({ id: "a", name: "Resumo do dia" });
  const b = routine({ id: "b", name: "Backup", agentId: "infra", active: false });
  const c = routine({ id: "c", name: "Revisar PRs", trigger: event });
  const d = routine({ id: "d", name: "Lembrete", agentId: "infra", trigger: once(later(-DAY)), active: false });
  const e = routine({ id: "e", name: "Faturas", agentId: "infra", trigger: email });
  const list = [a, b, c, d, e];
  const whenOf = (r: Routine) => r.trigger.type;
  const ids = (rs: Routine[]) => rs.map((r) => r.id);

  test("everything: live, paused and the one-offs that ran apart, with the counts", () => {
    const s = routineSections(list, { status: "all", agentId: null, query: "" }, whenOf);
    expect([ids(s.live), ids(s.paused), ids(s.done)]).toEqual([["a", "c", "e"], ["b"], ["d"]]);
    expect(s.counts).toEqual({ all: 4, active: 3, paused: 1, event: 2 });
    expect(s.filtered).toBe(false);
  });

  test("a status narrows the groups, not the counts", () => {
    const s = routineSections(list, { status: "event", agentId: null, query: "" }, whenOf);
    expect([ids(s.live), ids(s.paused)]).toEqual([["c", "e"], []]);
    expect(s.counts.all).toBe(4);
    expect(s.filtered).toBe(true);
    expect(ids(routineSections(list, { status: "paused", agentId: null, query: "" }, whenOf).paused)).toEqual(["b"]);
  });

  test("an agent and a search narrow everything, the counts too", () => {
    const s = routineSections(list, { status: "all", agentId: "infra", query: "" }, whenOf);
    expect([ids(s.live), ids(s.paused), ids(s.done)]).toEqual([["e"], ["b"], ["d"]]);
    expect(s.counts).toEqual({ all: 2, active: 1, paused: 1, event: 1 });
    expect(ids(routineSections(list, { status: "all", agentId: null, query: " BACKUP " }, whenOf).paused)).toEqual([
      "b",
    ]);
    // The "when" in words is searched too.
    expect(ids(routineSections(list, { status: "all", agentId: null, query: "email" }, whenOf).live)).toEqual(["e"]);
  });

  test("broken by agent as the web reads them: one section each, A to Z, live before paused in each", () => {
    const names: Record<string, string> = { dev: "Theo", infra: "Ana" };
    const s = routineSections(list, { status: "all", agentId: null, query: "" }, whenOf);
    const groups = byAgent([...s.live, ...s.paused], (id) => names[id] ?? id, "pt-BR");
    expect(groups.map((g) => [g.agentId, ids(g.routines)])).toEqual([
      ["infra", ["e", "b"]],
      ["dev", ["a", "c"]],
    ]);
    // Accents and case aside, as a phone's lists sort names.
    const sorted = byAgent([a, b], (id) => (id === "dev" ? "álvaro" : "Bia"), "pt-BR");
    expect(sorted.map((g) => g.agentId)).toEqual(["dev", "infra"]);
    expect(byAgent([], () => "")).toEqual([]);
  });
});

describe("the row's lines", () => {
  test("the next run: within the hour, within 20 hours, else the day", () => {
    const at = (ms: number) => nextLine(routine({ id: "r", nextRunAt: later(ms) }), NOW);
    expect(at(30_000)).toEqual({ kind: "soon" });
    expect(at(MIN)).toEqual({ kind: "soon" });
    expect(at(10 * MIN + 5_000)).toEqual({ kind: "minutes", minutes: 10 });
    expect(at(2 * HOUR + 10 * MIN)).toEqual({ kind: "hours", h: 2, m: 10 });
    expect(at(3 * HOUR)).toEqual({ kind: "hours", h: 3, m: 0 });
    expect(at(25 * HOUR)).toEqual({ kind: "at", iso: later(25 * HOUR) });
    expect(nextLine(routine({ id: "r" }), NOW)).toEqual({ kind: "none" });
  });

  test("the detail skips a date it already lists but keeps countdowns and other dates", () => {
    const far = later(25 * HOUR);
    const r = routine({ id: "r", nextRunAt: far });
    expect(nextLine(r, NOW, [far.replace("Z", "+00:00")])).toEqual({ kind: "none" });
    expect(nextLine(r, NOW, [later(26 * HOUR)])).toEqual({ kind: "at", iso: far });
    expect(nextLine({ ...r, nextRunAt: later(HOUR) }, NOW, [later(HOUR)])).toMatchObject({ kind: "hours" });
    expect(nextLine({ ...r, active: false }, NOW, [far])).toEqual({ kind: "paused" });
  });

  test("working, a one-off that ran or was cancelled, paused, an event's week", () => {
    expect(nextLine(routine({ id: "r", state: "running", nextRunAt: later(HOUR) }), NOW)).toEqual({ kind: "running" });
    const ran = run({ id: "x", at: later(-HOUR), status: "reported" });
    const fired = routine({ id: "o", trigger: once(later(-HOUR)), active: false, lastRun: ran });
    expect(nextLine(fired, NOW)).toEqual({ kind: "fired", at: ran.at });
    expect(nextLine({ ...fired, lastRun: null }, NOW)).toEqual({ kind: "canceled" });
    expect(nextLine(routine({ id: "p", active: false, nextRunAt: later(HOUR) }), NOW)).toEqual({ kind: "paused" });
    const recentRuns = [
      run({ id: "1", at: later(-HOUR), status: "reported" }),
      run({ id: "2", at: later(-2 * DAY), status: "silent" }),
      run({ id: "3", at: later(-8 * DAY), status: "reported" }),
    ];
    expect(nextLine(routine({ id: "ev", trigger: event, recentRuns }), NOW)).toEqual({ kind: "event", week: 2 });
    expect(nextLine(routine({ id: "em", trigger: email }), NOW)).toEqual({ kind: "email", week: 0 });
  });

  test("the runs' caption", () => {
    expect(runCaption(routine({ id: "r", state: "running" }))).toEqual({ kind: "running" });
    expect(runCaption(routine({ id: "r" }))).toEqual({ kind: "never" });
    const t0 = later(-3 * HOUR);
    const t1 = later(-2 * HOUR);
    const t2 = later(-HOUR);
    const silent = [
      run({ id: "3", at: t2, status: "silent" }),
      run({ id: "2", at: t1, status: "silent" }),
      run({ id: "1", at: t0, status: "reported" }),
    ];
    expect(runCaption(routine({ id: "r", recentRuns: silent }))).toEqual({ kind: "silentOf", count: 2, total: 3 });
    const stopped = [run({ id: "2", at: t1, status: "canceled" }), run({ id: "1", at: t0, status: "reported" })];
    expect(runCaption(routine({ id: "r", recentRuns: stopped }))).toEqual({ kind: "stopped", at: t1 });
    expect(runCaption(routine({ id: "r", recentRuns: [run({ id: "1", at: t0, status: "failed" })] }))).toEqual({
      kind: "last",
      status: "failed",
      at: t0,
    });
    // A run still at work isn't the last one; without recent runs, the last run.
    const working = [run({ id: "2", at: t1, status: "queued" }), run({ id: "1", at: t0, status: "reported" })];
    expect(runCaption(routine({ id: "r", recentRuns: working }))).toEqual({ kind: "last", status: "ok", at: t0 });
    expect(runCaption(routine({ id: "r", lastRun: run({ id: "1", at: t0, status: "superseded" }) }))).toEqual({
      kind: "last",
      status: "skipped",
      at: t0,
    });
  });

  test("a long toast: its first sentence as the title, the rest under it", () => {
    expect(toastParts("Rotina pausada. Ela não roda até você ligar de novo.")).toEqual({
      title: "Rotina pausada.",
      subtitle: "Ela não roda até você ligar de novo.",
    });
    expect(toastParts("Rotina apagada.")).toEqual({ title: "Rotina apagada." });
  });
});

describe("the form", () => {
  const today = new Date(2026, 9, 28, 15);

  test("where it delivers, as the form's choice", () => {
    expect(targetChoice({ type: "channel", channelId: "c9" })).toBe("c9");
    expect(targetChoice({ type: "dm" })).toBe("dm");
    expect(targetChoice({ type: "artifact" })).toBe("artifact");
    expect(targetChoice({ type: "conversation", channelId: "c1", threadId: "t1" })).toBe("keep");
    expect(targetChoice(undefined)).toBe("");
  });

  test("a new routine: weekly on today's weekday at 09:00, in my zone, read only, speaking when there is news", () => {
    const d = draftOf(undefined, SP, today);
    expect(d.rule).toEqual({
      freq: "weekly",
      interval: 1,
      byWeekday: ["WE"],
      times: ["09:00"],
      timezone: SP,
      start: "2026-10-28",
    });
    expect([d.kind, d.event, d.active, d.report]).toEqual(["schedule", "sentry.issue_created", true, "when_new"]);
    const input = draftInput({ ...d, agentId: "dev", target: "c1", prompt: "  Resuma o dia  ", name: " " });
    expect(input).toEqual({
      agentId: "dev",
      prompt: "Resuma o dia",
      target: { type: "channel", channelId: "c1" },
      trigger: { type: "schedule", rule: toApiRule(d.rule) },
      report: "when_new",
    });
    expect(draftInput({ ...d, agentId: "dev", target: "dm", prompt: "x", name: " Bom dia " }).name).toBe("Bom dia");
  });

  test("what starts it, as the API takes it", () => {
    const d = draftOf(undefined, SP, today);
    expect(draftTrigger({ ...d, kind: "event", event: "deploy.succeeded" })).toEqual({
      type: "event",
      event: "deploy.succeeded",
    });
    const mail = { accountId: "m1", folder: "", filter: { subject: " fatura ", from: [] } };
    expect(draftTrigger({ ...d, kind: "email", email: mail })).toEqual({
      type: "email",
      accountId: "m1",
      folder: "INBOX",
      filter: { subject: "fatura" },
    });
    // A one-off: its instant in its zone (São Paulo is UTC−3).
    expect(draftTrigger({ ...d, rule: onceRule("2026-11-02T12:00:00.000Z", SP) })).toEqual({
      type: "once",
      at: "2026-11-02T12:00:00.000Z",
      timezone: SP,
    });
  });

  test("editing sends only what changed", () => {
    const r = routine({ id: "r" });
    const saved = JSON.stringify(toApiRule(ruleOf(r, SP, today)));
    const d = draftOf(r, SP, today);
    expect(draftChanges(r, d, saved)).toEqual({});
    expect(draftChanges(r, { ...d, name: "  Novo nome " }, saved)).toEqual({ name: "Novo nome" });
    expect(draftChanges(r, { ...d, target: "dm" }, saved)).toEqual({ target: { type: "dm" } });
    expect(draftChanges(r, { ...d, active: false, report: "always" }, saved)).toEqual({
      active: false,
      report: "always",
    });
    const later10 = { ...d.rule, times: ["10:00"] };
    expect(draftChanges(r, { ...d, rule: later10 }, saved)).toEqual({
      trigger: { type: "schedule", rule: toApiRule(later10) },
    });
    expect(draftChanges(r, { ...d, kind: "event" }, saved)).toEqual({
      trigger: { type: "event", event: "sentry.issue_created" },
    });
    // A GitHub pull request routine sends its filters, and its filters alone count as a change of its trigger.
    const pr = routine({ id: "pr", trigger: { type: "event", event: "github.pr_comment", github: d.github } });
    const prDraft = draftOf(pr, SP, today);
    expect(draftChanges(pr, prDraft, saved)).toEqual({});
    const narrowed = { ...prDraft.github, repos: ["octo-org/app"], maxRunsPerPr: 2 };
    expect(draftChanges(pr, { ...prDraft, github: narrowed }, saved)).toEqual({
      trigger: { type: "event", event: "github.pr_comment", github: narrowed },
    });
    // A prompt the viewer can't see is never sent.
    const hidden = routine({ id: "h", prompt: null });
    expect(draftChanges(hidden, draftOf(hidden, SP, today), saved)).toEqual({});
  });

  test("a chat-made routine keeps its conversation", () => {
    const chat = routine({ id: "k", target: { type: "conversation", channelId: "c1", threadId: "t1" } });
    const saved = JSON.stringify(toApiRule(ruleOf(chat, SP, today)));
    expect(draftOf(chat, SP, today).target).toBe("keep");
    expect(draftChanges(chat, draftOf(chat, SP, today), saved)).toEqual({});
  });

  test("a webhook routine: what starts it, never a zone, and only a switch to or from it is a change", () => {
    const d = draftOf(undefined, SP, today);
    expect(draftTrigger({ ...d, kind: "webhook" })).toEqual({ type: "webhook" });
    const r = routine({ id: "w", trigger: webhook });
    const saved = JSON.stringify(toApiRule(ruleOf(r, SP, today)));
    const form = draftOf(r, SP, today);
    expect(form.kind).toBe("webhook");
    expect(zoneOf(r)).toBe("");
    expect(draftChanges(r, form, saved)).toEqual({});
    expect(draftChanges(routine({ id: "s" }), { ...form, kind: "webhook" }, saved)).toMatchObject({
      trigger: { type: "webhook" },
    });
    expect(whenIcon(r)).toBe("globe");
    expect(isEventDriven(r)).toBe(true);
    expect(nextLine(r, NOW)).toEqual({ kind: "webhook", week: 0 });
  });

  test("a one-off and an email routine left as they were change nothing", () => {
    const one = routine({ id: "o", trigger: once("2026-11-02T12:00:00.000Z") });
    const saved = JSON.stringify(toApiRule(ruleOf(one, SP, today)));
    expect(draftChanges(one, draftOf(one, SP, today), saved)).toEqual({});
    const mail = routine({ id: "m", trigger: email });
    const d = draftOf(mail, SP, today);
    expect(draftChanges(mail, d, saved)).toEqual({});
    expect(draftChanges(mail, { ...d, email: { ...d.email, filter: { subject: "fatura" } } }, saved)).toEqual({
      trigger: { type: "email", accountId: "m1", folder: "INBOX", filter: { subject: "fatura" } },
    });
  });

  test("a one-off that already ran, saved as it was, sends no time: the server's instant has seconds", () => {
    // Fired at 12:03:27 (made with "em 10 minutos"); the form shows 12:03.
    const fired = routine({ id: "o", active: false, trigger: once("2026-10-20T12:03:27.512Z") });
    const saved = JSON.stringify(toApiRule(ruleOf(fired, SP, today)));
    const d = draftOf(fired, SP, today);
    expect(draftChanges(fired, d, saved)).toEqual({});
    expect(draftChanges(fired, { ...d, name: "Lembrete" }, saved)).toEqual({ name: "Lembrete" });
    // Moved to another minute: sent.
    const moved = { ...d.rule, times: ["12:30"] };
    expect(draftChanges(fired, { ...d, rule: moved }, saved)).toEqual({ trigger: draftTrigger({ ...d, rule: moved }) });
  });

  test("a cron (every 15 minutes) changes only with a phrase read into a rule, never to the form's placeholder", () => {
    const cron = routine({
      id: "c",
      trigger: { type: "schedule", rule: null, cron: "*/15 * * * *", timezone: "UTC", description: "Every 15 minutes" },
    });
    const saved = JSON.stringify(toApiRule(ruleOf(cron, "UTC", today)));
    // Read in UTC, the form starts in my zone: still nothing to send.
    const d = draftOf(cron, SP, today);
    expect(draftChanges(cron, d, saved)).toEqual({});
    expect(draftChanges(cron, { ...d, name: "Checagem" }, saved)).toEqual({ name: "Checagem" });
    const typed = { ...d.rule, freq: "daily" as const, times: ["08:00"] };
    expect(draftChanges(cron, { ...d, rule: typed }, saved, true)).toEqual({
      trigger: { type: "schedule", rule: toApiRule(typed) },
    });
  });

  test("the mailbox's inbox and the filters that say something", () => {
    expect(
      inboxOf([
        { id: "Clientes", name: "Clientes" },
        { id: "x", name: "Entrada", role: "inbox" },
      ]),
    ).toBe("x");
    expect(inboxOf([{ id: "inbox", name: "Inbox" }])).toBe("inbox");
    expect(inboxOf(undefined)).toBe("INBOX");
    expect(cleanFilter({ from: [], subject: "  ", text: " fatura " })).toEqual({ text: "fatura" });
    expect(cleanFilter({ from: ["@acme.com"] })).toEqual({ from: ["@acme.com"] });
  });
});

describe("the horizon", () => {
  test("lanes: active routines on the clock, not a one-off that already ran", () => {
    const list = [
      routine({ id: "a" }),
      routine({ id: "b", active: false }),
      routine({ id: "c", trigger: event }),
      routine({ id: "d", trigger: once(later(-DAY)), active: false }),
      routine({ id: "f", trigger: once(later(HOUR)) }),
    ];
    expect(horizonLanes(list).map((r) => r.id)).toEqual(["a", "f"]);
  });

  test("the calendar is asked from this hour on, once an hour", () => {
    expect(horizonRange(new Date("2026-10-28T15:42:00.000Z"))).toEqual({
      from: "2026-10-28T15:00:00.000Z",
      to: "2026-10-29T12:00:00.000Z",
    });
  });

  test("a routine's coming runs: the calendar's within the window, else its next run", () => {
    const to = new Date(NOW.getTime() + 20 * HOUR);
    const slots = [
      { routineId: "r", at: later(3 * HOUR) },
      { routineId: "r", at: later(HOUR) },
      { routineId: "r", at: later(-HOUR) },
      { routineId: "r", at: later(25 * HOUR) },
      { routineId: "other", at: later(2 * HOUR) },
    ];
    expect(futureRuns({ id: "r", nextRunAt: null }, slots, NOW, to)).toEqual([later(HOUR), later(3 * HOUR)]);
    expect(futureRuns({ id: "s", nextRunAt: later(5 * HOUR) }, [], NOW, to)).toEqual([later(5 * HOUR)]);
    expect(futureRuns({ id: "s", nextRunAt: later(30 * HOUR) }, [], NOW, to)).toEqual([]);
  });

  test("the scale: every three hours, off the edges and away from now", () => {
    const from = new Date(NOW.getTime() - 4 * HOUR);
    const to = new Date(NOW.getTime() + 20 * HOUR);
    const ticks = horizonTicks(from, to, NOW);
    expect(ticks.length).toBeGreaterThan(4);
    for (const k of ticks) {
      expect(k.pos).toBeGreaterThanOrEqual(0.03);
      expect(k.pos).toBeLessThanOrEqual(0.97);
      expect(Math.abs(k.at.getTime() - NOW.getTime())).toBeGreaterThanOrEqual(1.2 * HOUR);
      expect(k.at.getMinutes()).toBe(0);
      expect(k.at.getHours() % 3).toBe(0);
      expect(k.day).toBe(k.at.getHours() === 0);
      expect(k.pos).toBeCloseTo(horizonPos(k.at, from, to), 10);
    }
    expect(horizonPos(NOW, from, to)).toBeCloseTo(4 / 24, 10);
    // On a phone's track the labels need room: a 300-point track over a day steps every six hours, each label clear.
    const every = tickHours(300, from, to, 56);
    expect(every).toBe(6);
    const wide = horizonTicks(from, to, NOW, every);
    for (const [a, b] of wide.slice(1).map((k, i) => [wide[i], k] as const))
      expect(((b?.pos ?? 0) - (a?.pos ?? 0)) * 300).toBeGreaterThanOrEqual(56);
    for (const k of wide) expect(k.at.getHours() % 6).toBe(0);
    expect(tickHours(1000, from, to, 56)).toBe(3);
  });

  test("full clock labels have room on compact phones at large text sizes", () => {
    const from = new Date(NOW.getTime() - 4 * HOUR);
    const to = new Date(NOW.getTime() + 20 * HOUR);
    for (const width of [234, 280, 320, 600]) {
      const ticks = horizonTicks(from, to, NOW, tickHours(width, from, to, 84), 84 / width);
      expect(ticks.length).toBeGreaterThan(0);
      let end = 0;
      for (const tick of ticks) {
        expect(tick.pos * width - 42).toBeGreaterThanOrEqual(end);
        end = tick.pos * width + 42;
        expect(end).toBeLessThanOrEqual(width);
      }
    }
  });

  test("a lane's tag: minutes within the hour, else the time; none while the agent works", () => {
    expect(laneTag(later(30 * MIN), false, NOW)).toEqual({ kind: "soon", minutes: 30 });
    expect(laneTag(later(10_000), false, NOW)).toEqual({ kind: "soon", minutes: 1 });
    expect(laneTag(later(3 * HOUR), false, NOW)).toEqual({ kind: "at", at: later(3 * HOUR) });
    expect(laneTag(undefined, false, NOW)).toBeNull();
    expect(laneTag(later(HOUR), true, NOW)).toBeNull();
  });

  test("one lane per agent: at work first, then the soonest; the next run named, with what runs with it", () => {
    const from = new Date(NOW.getTime() - 4 * HOUR);
    const soon = routine({ id: "s", agentId: "infra", name: "Backup" });
    const also = routine({ id: "t", agentId: "infra", name: "Limpeza" });
    const late = routine({ id: "l", agentId: "dev", name: "Resumo" });
    const busy = routine({ id: "b", agentId: "ops", state: "running" });
    const quiet = routine({ id: "q", agentId: "quiet" });
    const ran = routine({
      id: "r",
      agentId: "past",
      recentRuns: [run({ id: "x", at: later(-HOUR), status: "reported" })],
    });
    const future: Record<string, string[]> = {
      s: [later(HOUR), later(5 * HOUR)],
      t: [later(HOUR + 10 * MIN)],
      l: [later(3 * HOUR)],
    };
    const { agents, idle } = horizonAgents([late, soon, also, busy, quiet, ran], (r) => future[r.id] ?? [], from, NOW);
    expect(agents.map((x) => x.agentId)).toEqual(["ops", "infra", "dev", "past"]);
    // An agent with nothing in the window has no lane.
    expect(idle).toBe(1);
    const infra = agents[1];
    expect(infra?.next?.routine.id).toBe("s");
    expect(infra?.next?.together).toBe(1);
    expect(infra?.future).toEqual([later(HOUR), later(HOUR + 10 * MIN), later(5 * HOUR)]);
    expect(agents[3]?.past.map((x) => x.at)).toEqual([later(-HOUR)]);
    expect(agents[0]?.running).toBe(true);
    expect(HORIZON_AGENTS).toBeLessThanOrEqual(5);
  });
});

describe("the rule in words (the web's sentence, on the phone)", () => {
  const base: RecurrenceRule = { freq: "weekly", interval: 1, times: ["09:00"], timezone: SP, start: "2026-10-12" };
  const now = new Date(2026, 9, 15);

  test("the sentence, with and without the zone", async () => {
    const t = await translator("pt-BR");
    expect(ruleSentence(t, "pt-BR", { ...base, interval: 2, byWeekday: ["MO", "WE"], until: "2026-12-31" }, now)).toBe(
      "A cada 2 semanas, seg e qua, às 09:00 (horário de Brasília), até 31/12",
    );
    const weekdays: RecurrenceRule = {
      ...base,
      freq: "daily",
      byWeekday: ["MO", "TU", "WE", "TH", "FR"],
      times: ["18:00"],
    };
    expect(ruleSentence(t, "pt-BR", weekdays, now)).toBe("De segunda a sexta, às 18:00 (horário de Brasília)");
    expect(ruleSentence(t, "pt-BR", { ...base, freq: "monthly", byWeekday: ["TU"], bySetPos: 2 }, now)).toBe(
      "Todo mês na 2ª terça-feira, às 09:00 (horário de Brasília)",
    );
    expect(ruleSentence(t, "pt-BR", { ...base, freq: "hourly", interval: 6, times: ["06:00"] }, now, false)).toBe(
      "A cada 6 horas, a partir das 06:00",
    );
    expect(ruleSentence(t, "pt-BR", defaultRule(SP, new Date(2026, 9, 28, 15)), now, false)).toBe(
      "Toda semana, qua, às 09:00",
    );
  });

  test("its times in the reader's language's clock, as the web's", async () => {
    const t = await translator("en");
    const monthly: RecurrenceRule = { ...base, freq: "monthly", byMonthDay: [1], times: ["08:00", "17:30"] };
    expect(ruleSentence(t, "en", monthly, now, false)).toBe("Every month on day 1, at 8:00 AM and 5:30 PM");
    const third: RecurrenceRule = { ...base, freq: "monthly", byWeekday: ["TU"], bySetPos: 3 };
    expect(ruleSentence(t, "en", third, now, false)).toBe("Every month on the 3rd Tuesday, at 9:00 AM");
  });

  test("a proposed agent's routine: its rule in words, else the schedule as the agent wrote it", async () => {
    const t = await translator("pt-BR");
    const routine = {
      name: "E-mails do dia",
      prompt: "Resume a caixa de entrada.",
      schedule: "todo dia ao meio-dia",
      rule: { freq: "daily" as const, interval: 1, times: ["12:00"], timezone: SP },
      cron: "0 12 * * *",
      timezone: SP,
      description: "Every day, at 12:00 (Brasília time)",
      report: "when_new" as const,
      access: "read" as const,
    };
    expect(proposedRoutineWhen(t, "pt-BR", routine, now)).toBe("Todos os dias, às 12:00 (horário de Brasília)");
    expect(proposedRoutineWhen(t, "pt-BR", { ...routine, rule: null, schedule: "*/15 9-18 * * 1-5" }, now)).toBe(
      "*/15 9-18 * * 1-5",
    );
  });

  test("the API's rule and back give the same rule (the rule is what's sent, never a phrase)", () => {
    const rules: RecurrenceRule[] = [
      { ...base, interval: 2, byWeekday: ["MO", "WE"] },
      { ...base, freq: "daily", byWeekday: ["MO", "TU", "WE", "TH", "FR"], times: ["08:30"] },
      { ...base, freq: "monthly", byMonthDay: [15] },
      { ...base, freq: "monthly", byWeekday: ["TU"], bySetPos: 2 },
      { ...base, freq: "daily", interval: 3 },
    ];
    for (const r of rules) expect(toApiRule(fromApiRule(toApiRule(r), base.start))).toEqual(toApiRule(r));
    const nth = fromApiRule({ freq: "monthly", byWeekday: ["2TU"], times: ["09:00"], timezone: SP }, "2026-10-01");
    expect(nth).toMatchObject({ byWeekday: ["TU"], bySetPos: 2, start: "2026-10-01" });
    expect(toApiRule(nth).byWeekday).toEqual(["2TU"]);
    expect(toApiRule({ ...base, freq: "yearly", start: "2026-03-15" })).toMatchObject({
      byMonth: [3],
      byMonthDay: [15],
    });
  });

  test("the next runs in the rule's zone; a one-off's moment and back", () => {
    expect(upcomingLabels("pt-BR", { ...base, freq: "daily" }, new Date("2026-10-12T10:00:00-03:00"), 2)).toEqual([
      "ter, 13 out · 09:00",
      "qua, 14 out · 09:00",
    ]);
    expect(runLabel("pt-BR", "2026-10-20T12:00:00.000Z", SP)).toBe("ter, 20 out · 09:00");
    const one = onceRule("2026-11-02T12:00:00.000Z", SP);
    expect(one).toEqual({ freq: "once", interval: 1, times: ["09:00"], timezone: SP, start: "2026-11-02" });
    expect(onceAt(one)).toBe("2026-11-02T12:00:00.000Z");
  });
});

test("a run's Abrir na conversa keeps off the Ver mais right above it: no slop on top", () => {
  const screen = readFileSync(join(import.meta.dir, "../../src/features/routines/RoutineScreen.tsx"), "utf8");
  // A paused routine's Resume stays on its screen; only Pause goes in the bar's menu.
  expect(screen).toContain('key="resume"');
  expect(screen).toContain("r.canManage && r.active && !hasFired(r)");
  const open = screen.slice(0, screen.indexOf(`t("routines.openInChat")`));
  expect(open.slice(open.lastIndexOf("<Pressable"))).toContain("hitSlop={{ bottom: 13, left: 13, right: 13 }}");
});

test("Nova rotina's templates: one row pushes the search, by area, and picking one fills the draft", async () => {
  // The screens are components the tests can't render: what they wire in, as text.
  const read = (f: string) => Bun.file(new URL(`../../src/features/routines/${f}`, import.meta.url).pathname).text();
  const [form, picker] = await Promise.all([read("RoutineForm.tsx"), read("TemplatePicker.tsx")]);
  expect(form).toContain("<TemplatePicker value={template?.value} onPick={pickTemplate} />");
  // The person's own words are never written over unasked, and a part in brackets holds "Criar" back.
  expect(form).toContain("if (!ownWords(d.prompt, template)) return applyTemplate(o);");
  expect(form).toContain("!unfilled &&");
  expect(form).toContain('t("routines.presets.fillBlank")');
  expect(form).toContain("rule: templateRule(picked, x.rule)");
  expect(form).not.toContain("PRESETS");
  expect(picker).toContain("routineTemplateOptions(t, catalog)");
  // A screen pushed over the form, never a sheet: the app's picker, by area, with its search.
  expect(picker).toContain("openOptionPick({");
  expect(picker).toContain('router.push("/option-pick")');
  expect(picker).toContain("group: o.group");
  expect(picker).not.toContain("<Sheet");
  // An app not connected yet has its way there, the app store, as a mailbox does.
  expect(picker).toContain('router.push("/connectors/store")');
});

test('a routine\'s runs line shows its words whole: it wraps, never ends in a "…" that hides them', async () => {
  const screen = await Bun.file(
    new URL("../../src/features/routines/RoutineScreen.tsx", import.meta.url).pathname,
  ).text();
  expect(screen.slice(screen.indexOf("<RunStrip"))).not.toMatch(/numberOfLines=\{1\}[^>]*>\s*\{words\.caption/);
});

describe("Rotinas on the phone, as the web reads them", () => {
  const read = (f: string) => readFileSync(join(import.meta.dir, "../../src/features/routines", f), "utf8");

  test("the list is broken by agent: a section each, its face and name as the head, standard grouped rows", () => {
    const list = read("RoutinesScreen.tsx");
    expect(list).toContain("byAgent([...sections.live, ...sections.paused], nameOf, i18n.language)");
    expect(list).toContain("<AgentSection");
    expect(list).toContain("<MediaRow");
    expect(list).toContain("size={MEDIA_ROW.row.face}");
    expect(list).toContain("<GroupedRow");
    // No oversized rows: no list face at 52 and no title of its own size.
    expect(list).not.toContain("size={52}");
    expect(list).not.toContain("<ListRow");
    // Its one-offs that ran fold under "Concluídos", with the lists' own fold.
    expect(list).toContain("<CollapsibleSection");
    // A list that didn't load says so with Retry, not with its own words and button.
    expect(list).toContain("<LoadFailed onRetry");
  });

  test("the horizon has one lane per agent, each tagged with its next run's time and routine", () => {
    const horizon = read("RoutineHorizon.tsx");
    expect(horizon).toContain("horizonAgents(scheduled, futureOf, from, at)");
    expect(horizon).toContain('t("routines.horizon.showAll")');
    expect(horizon).toContain("routineTitle(next.routine)");
  });

  test("the form picks on pushed screens, never a list opened in place in its card", () => {
    const form = read("RoutineForm.tsx");
    expect(form).toContain("openAgentPick({");
    expect(form).toContain('router.push("/agent-pick")');
    expect(form).toContain("everyone: true");
    expect(form).toContain('router.push("/option-pick")');
    expect(form).toContain("closeAgentPick();");
    expect(form).toContain("closeOptionPick();");
    for (const inPlace of ['open === "agent"', 'open === "target"', 'open === "mailbox"', 'open === "folder"'])
      expect({ inPlace, found: form.includes(inPlace) }).toEqual({ inPlace, found: false });
    // What starts it is a row of the "when" card picked in the app's picker: five segments ran off a phone.
    expect(form).toContain("onPress={pickKind}");
    expect(form).not.toContain("<Segmented");
    // Labels over their fields are the kit's stacked field.
    expect(form).toContain("<GroupedField stacked");
    expect(form).not.toContain("function StackedField");
  });

  test("phone parity: a webhook run's calls on its line, and the service's own secret pasted", () => {
    expect(read("RoutineScreen.tsx")).toContain("useRoutineRunCalls(orgId, r.id, open ? x.id : null)");
    expect(read("RoutineScreen.tsx")).toContain("runCallText(c)");
    const card = read("WebhookCard.tsx");
    expect(card).toContain('t("routines.webhook.pasteSecret")');
    expect(card).toContain("{ paste: value.trim() }");
    expect(card).toContain("secureTextEntry");
  });

  test("phone parity: Vem de um sistema nosso, a switch only its creator turns on, with why for everyone else", async () => {
    const card = read("WebhookCard.tsx");
    expect(card).toContain('label={t("routines.webhook.trustedSwitch")}');
    expect(card).toContain('text: t("routines.webhook.trustedSwitchHelp")');
    expect(card).toContain("const trustable = canChangeHookTrust(r, meId);");
    expect(card).toContain('{ status: t("routines.webhook.trustedCreatorOnly") }');
    expect(card).toContain("disabled={save.isPending || !trustable}");
    expect(card).toContain('patch: { trigger: { type: "webhook", trusted: !data.trusted } }');
    const t = await translator("pt-BR");
    expect(t("routines.webhook.trustedSwitch")).toBe("Vem de um sistema nosso");
    expect(t("routines.webhook.trustedCreatorOnly")).toBe("Só quem criou a rotina pode ligar.");
  });

  test("a routine's screen: the system's menu in its bar, its actions as rows, its state in words", () => {
    const screen = read("RoutineScreen.tsx");
    expect(screen).toContain("{...(menu ? { actions: [menu] } : {})}");
    expect(screen).not.toContain("SheetHostProvider");
    expect(screen).not.toContain("<Chip");
    expect(screen).not.toContain("ActivityIndicator");
    expect(screen).toContain("<MissingScreen");
    const menu = read("hooks.tsx");
    expect(menu).toContain("menu: items,");
    expect(menu).toContain("chooseAction(");
    expect(menu).not.toContain("useSheet");
  });

  test("a new routine, a move to another agent and a copy: only for an agent that answers who sets up its routines", () => {
    // A routine asks its agent on its creator's behalf: the server makes one, moves one or copies one only for who may
    // make one for that agent (`createsRoutinesFor`, ADR 0085 addendum of 2026-11-17); editing keeps the routine's own.
    const form = read("RoutineForm.tsx");
    expect(form).toContain("dir.agents.filter((a) => createsRoutinesFor(a) || a.id === routine?.agentId)");
    expect(form).not.toContain("managesRoutinesOf");
    // "Duplicate" goes by the agent, not by the routine's own `canManage` (its creator still edits it).
    expect(read("hooks.tsx")).toContain("if (!widget && createsRoutinesFor(dir.agentById.get(r.agentId)))");
    // The routine an agent's proposal left to make, the same.
    expect(readFileSync(join(import.meta.dir, "../../src/features/agents/ProposalCard.tsx"), "utf8")).toContain(
      'createsRoutinesFor(dir.agentById.get(card.agentId ?? ""))',
    );
  });

  test("a paused routine's Take over only for who may make one for its agent; its other fixes for who changes it", () => {
    // Taking it over makes it mine: the server's create check (`takeOverRoutine`, ADR 0053 §6.2; ADR 0085 addendum of
    // 2026-11-17). A named editor its agent doesn't answer still changes it, never takes it over.
    const orphan = routine({ id: "r1", active: false, pausedReason: "creator_left" });
    const editorOnly = { canManageRoutines: true, canTalk: false };
    const answers = { canManageRoutines: true, canTalk: true };
    expect(fixFor(orphan, answers)).toBe("take_over");
    expect(fixFor(orphan, editorOnly)).toBeNull();
    expect(fixFor(orphan, undefined)).toBeNull();
    expect(fixFor(routine({ id: "r2", active: false, pausedReason: "failing" }), editorOnly)).toBe("resume");
    expect(fixFor({ ...orphan, canManage: false }, answers)).toBeNull();
    expect(read("RoutineScreen.tsx")).toContain("const fix = fixFor(r, dir.agentById.get(r.agentId));");
  });
});
