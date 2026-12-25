import type { VoiceAgentNow, VoiceAgentPause, VoiceService } from "@agenteschat/adapters";
import { and, desc, type Executor, eq, inArray, schema, sql } from "@agenteschat/db";
import { plainLine } from "@agenteschat/ui/markdown";
import { clipText } from "@agenteschat/ui/widgets/spec";
import { activityOf } from "../agent-status";
import { webAddress } from "../browser/handoff";
import type { ToolContext, ToolDefinition, ToolOutput } from "../tools/types";
import { hostOf } from "../vault/views";
import { WEB_FETCH_TOOL, WEB_SEARCH_TOOL } from "../web-tools";
import { askedBeforeGuest, callAskBehind } from "./asked";
import { outsideMeetingOf } from "./calls";
import { guestHere } from "./seats";
import { callOfRun } from "./tools";

const { agentQuestions, agentRuns, approvals, browserHandoffs, users } = schema;

/** The voice service hears of an agent's work at most this often: what changed meanwhile goes together. */
export const CALL_NOW_EVERY_MS = 2000;

type Voice = Pick<VoiceService, "agentNow">;
type RunContext = Pick<ToolContext, "db" | "orgId" | "agentId" | "runId" | "triggerMessageId">;

/** By run, what the call heard of its work and what it hears next; `timer` while it just heard. */
const runs = new Map<string, { sent: VoiceAgentNow; next: VoiceAgentNow; timer?: ReturnType<typeof setTimeout> }>();
const RUNS_MAX = 2000;

/**
 * Tells the call what the agent's work there is on (`run`; null: work nobody asked in it). While a guest hears the call,
 * nothing of what was asked before they came, and never the words of what it waits on. The work never waits on the
 * voice service hearing it.
 */
export async function tellNow(
  deps: { db: Executor; voice: Voice },
  at: { orgId: string; agentId: string; callId: string },
  run: { orgId: string; agentId: string; triggerMessageId: string } | null,
  now: VoiceAgentNow,
  clock = new Date(),
) {
  let { step, page, paused } = now;
  if (step || page) if (await askedBeforeGuest(deps.db, at.callId, run, clock)) step = page = undefined;
  if (paused?.text && (await guestHere(deps.db, at.callId, clock))) paused = { ...paused, text: null };
  const told: VoiceAgentNow = {
    ...(step === undefined ? {} : { step }),
    ...(page === undefined ? {} : { page }),
    ...(paused === undefined ? {} : { paused }),
  };
  if (Object.keys(told).length) void deps.voice.agentNow(at.orgId, at.callId, at.agentId, told).catch(() => {});
}

/** Tells the voice service what changed in the work of a run that was asked for in a live call. */
async function tell(voice: Voice, ctx: RunContext, now: VoiceAgentNow) {
  if (!ctx.runId) return;
  const callId = await callOfRun(ctx.db, ctx);
  // What it says of its work there, people from outside would hear.
  if (!callId || (await outsideMeetingOf(ctx.db, { id: callId, orgId: ctx.orgId }))) return;
  if (runs.size >= RUNS_MAX) runs.clear();
  const run = runs.get(ctx.runId) ?? { sent: {}, next: {} };
  runs.set(ctx.runId, run);
  Object.assign(run.next, now);
  if (run.timer) return;
  const send = async () => {
    run.timer = undefined;
    const { sent, next } = run;
    const changed: VoiceAgentNow = {
      ...(next.step === sent.step ? {} : { step: next.step }),
      ...(JSON.stringify(next.page) === JSON.stringify(sent.page) ? {} : { page: next.page }),
    };
    if (Object.keys(changed).length === 0) return;
    Object.assign(sent, changed);
    run.timer = setTimeout(() => void send().catch(() => {}), CALL_NOW_EVERY_MS);
    const { db, orgId, agentId, triggerMessageId } = ctx;
    await tellNow({ db, voice }, { orgId, agentId, callId }, { orgId, agentId, triggerMessageId }, changed);
  };
  await send();
}

/** What each verb of a screen's tools does, by the step's `do` or the tool's own name (`browser_click`). */
const DOING: Readonly<Record<string, string>> = {
  open: "opening a page",
  back: "going back",
  click: "clicking",
  double_click: "clicking",
  right_click: "clicking",
  hover: "moving the pointer",
  drag: "dragging",
  focus: "switching windows",
  fill: "filling in fields",
  type_secret: "filling in fields",
  type: "typing",
  select: "choosing options",
  check: "ticking boxes",
  uncheck: "ticking boxes",
  press: "pressing keys",
  scroll: "scrolling",
  upload: "uploading a file",
  wait: "waiting for the page",
  read: "reading the page",
  screenshot: "looking at the page",
};
const DOING_ON_DESKTOP: Readonly<Record<string, string>> = {
  ...DOING,
  open: "opening an app",
  wait: "waiting for the screen",
  read: "reading the screen",
  screenshot: "looking at the screen",
};
const STEP_VERBS = 3;

const hostIn = (address: unknown) => {
  const url = typeof address === "string" && webAddress(address);
  return url ? hostOf(url) : null;
};

/**
 * What a tool does as it starts, and where: its verbs and the site, never an address past its host, nor what is typed,
 * pressed or looked for. `page`: the host its browser was last on.
 */
function stepOf(tool: ToolDefinition, input: Record<string, unknown>, page: string | undefined): string | undefined {
  const act = activityOf(tool);
  if (!act) {
    if (tool.connectionId) return undefined;
    if (tool.name === WEB_SEARCH_TOOL) return "Searching the web";
    if (tool.name !== WEB_FETCH_TOOL) return undefined;
    const pages = Array.isArray(input.urls) ? input.urls : [];
    if (pages.length > 1) return `Reading ${pages.length} web pages`;
    const site = hostIn(input.url ?? pages[0]);
    return site ? `Reading a page in ${site}` : undefined;
  }
  if (act.kind === "connector") return `${act.text}: ${tool.name.replace(/[_-]+/g, " ").trim()}`;
  const [, screen, verb] = /^(browser|desktop)_(\w+)$/.exec(tool.name) ?? [];
  if (!screen || !verb) return act.text;
  const steps: Record<string, unknown>[] = Array.isArray(input.steps)
    ? input.steps.filter((s) => s && typeof s === "object")
    : [{ ...input, do: verb }];
  const words = screen === "browser" ? DOING : DOING_ON_DESKTOP;
  const doing = [...new Set(steps.flatMap((s) => words[String(s.do)] ?? []))].slice(0, STEP_VERBS);
  if (doing.length === 0) return act.text;
  const said = new Intl.ListFormat("en").format(doing);
  const opens = steps.find((s) => s.do === "open");
  const site = opens ? hostIn(opens.url ?? opens.target) : page;
  const where = screen === "desktop" ? "on the computer" : `in ${site ?? "the browser"}`;
  return `${said[0]?.toUpperCase()}${said.slice(1)} ${where}`;
}

/** A tool starts: the step (`stepOf`). One that says nothing leaves the last. */
export async function callStep(
  voice: Voice,
  ctx: RunContext,
  tool: ToolDefinition,
  input: Record<string, unknown> = {},
) {
  const step = stepOf(tool, input, runs.get(ctx.runId ?? "")?.next.page?.host)?.slice(0, 100);
  if (step) await tell(voice, ctx, { step });
}

/** A browser tool ended: the page its browser is on now (null, none). */
export async function callPage(voice: Voice, ctx: RunContext, output: ToolOutput) {
  const tab = output.browser?.tab;
  if (tab !== undefined) await tell(voice, ctx, { page: tab });
}

/** The run ended or waits on a person: nothing more of it is said. */
export function forgetCallRun(runId: string) {
  clearTimeout(runs.get(runId)?.timer);
  runs.delete(runId);
}

const PAUSE_CHARS = 300;

/** What a waiting run waits on a person for; null when nothing of it does (its plan, its computer, a wait just over). */
async function pauseOf(
  db: Executor,
  callId: string,
  run: { id: string; calls: { waitId?: string; secretRequestId?: string; result?: unknown }[] | null },
): Promise<VoiceAgentPause | null> {
  const [handoffs, [question], [approval]] = await Promise.all([
    db
      .select({
        id: browserHandoffs.id,
        status: browserHandoffs.status,
        callId: browserHandoffs.callId,
        asks: browserHandoffs.instructions,
        controller: browserHandoffs.controllerUserId,
        name: users.name,
      })
      .from(browserHandoffs)
      .leftJoin(users, eq(users.id, browserHandoffs.controllerUserId))
      .where(eq(browserHandoffs.runId, run.id)),
    db
      .select({ kind: agentQuestions.kind, text: agentQuestions.text })
      .from(agentQuestions)
      .where(and(eq(agentQuestions.runId, run.id), eq(agentQuestions.status, "open")))
      .orderBy(desc(agentQuestions.createdAt))
      .limit(1),
    db
      .select({ id: approvals.id })
      .from(approvals)
      .where(and(eq(approvals.runId, run.id), eq(approvals.status, "pending")))
      .limit(1),
  ]);
  const held = handoffs.find((h) => h.status === "active" && h.controller);
  // A control taken outside this call is that person's own: nobody here is told who.
  if (held)
    return {
      on: "control",
      text: held.name && held.callId === callId ? clipText(plainLine(held.name), PAUSE_CHARS) : null,
    };
  if (question?.kind === "question") return { on: "question", text: clipText(plainLine(question.text), PAUSE_CHARS) };
  const help = handoffs.find((h) => h.status === "pending" || h.status === "active");
  if (help) return { on: "other", text: clipText(plainLine(help.asks), PAUSE_CHARS) || null };
  if (approval) return { on: "approval", text: null };
  const waits = run.calls?.some(
    (c) => !c.result && (c.secretRequestId || (c.waitId && !handoffs.some((h) => h.id === c.waitId))),
  );
  return question || waits ? { on: "other", text: null } : null;
}

/**
 * The person the agent's work for a call waits on now (`run`'s, or any work asked there), read anew each time: told
 * late, or with other work of its still waiting, it stays true.
 */
export async function pausedWork(
  db: Executor,
  call: { id: string; orgId: string },
  run: { id: string; agentId: string },
): Promise<VoiceAgentPause | null> {
  const waiting = await db
    .select({
      id: agentRuns.id,
      orgId: agentRuns.orgId,
      agentId: agentRuns.agentId,
      triggerMessageId: agentRuns.triggerMessageId,
      calls: sql<Parameters<typeof pauseOf>[2]["calls"]>`${agentRuns.transcript}->'pending'->'calls'`,
    })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.orgId, call.orgId),
        eq(agentRuns.agentId, run.agentId),
        inArray(agentRuns.status, ["waiting_approval", "waiting_input"]),
      ),
    )
    .orderBy(desc(agentRuns.createdAt))
    .limit(20);
  for (const w of waiting) {
    if (w.id !== run.id && (await callAskBehind(db, w))?.callId !== call.id) continue;
    const pause = await pauseOf(db, call.id, w);
    if (pause) return pause;
  }
  return null;
}

/** A run asked for in a call went on after a wait, or one of the things it waits on is over: the call hears what is left. */
export async function callPauseChanged(
  deps: { db: Executor; voice: Voice },
  run: { id: string; orgId: string; agentId: string; triggerMessageId: string },
) {
  const id = await callOfRun(deps.db, run);
  if (!id || (await outsideMeetingOf(deps.db, { id, orgId: run.orgId }))) return;
  const paused = await pausedWork(deps.db, { id, orgId: run.orgId }, run);
  await tellNow(deps, { ...run, callId: id }, run, { paused });
}
