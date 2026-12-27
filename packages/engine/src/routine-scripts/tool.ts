import { and, count, eq, schema, sql } from "@agenteschat/db";
import { routineBriefOfRun } from "../background";
import { cutText } from "../format";
import type { Judge } from "../judge";
import type { RoutineBrief } from "../routine-brief";
import type { ToolGateway } from "../tools/gateway";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "../tools/types";
import { untrustedBlock } from "../untrusted";
import { agentReport, compareReports } from "./compare";
import { scriptWork } from "./guards";
import { scriptRepair } from "./repair";
import { handedOver, scriptableBrief, scriptableRoutine, scriptHost } from "./run";
import { checkScript, runScript, SCRIPT_LIMITS, ScriptError, type ScriptRun } from "./sandbox";
import {
  askable,
  latestScript,
  liveScript,
  PROMOTE_AFTER,
  type RoutineScriptRow,
  requiresAgent,
  SENT_BACK_HOLD,
  saveScript,
  sentBackLately,
} from "./store";
import {
  firingWidget,
  notesApart,
  ownUpdate,
  type ScriptWidget,
  shownBefore,
  widgetData,
  widgetDataDiff,
} from "./widget";

/**
 * `propose_routine_script` (ADR 0317 §3): a routine's agent writes the routine's work as a script from one of its own
 * firings. The script runs at once as a trial, its reads real and its message held back; one that works is saved in
 * shadow with the trial's state as its start. Where the agent posted on that firing, a report of the trial must say
 * the same (`compareReports`, told the script's memory started empty). A widget's (its addendum) is tried against the
 * agent's own update of that firing: its data must be the same. Three tries a run.
 */

const { routines, agentRunSteps } = schema;

export const PROPOSE_SCRIPT_TOOL = "propose_routine_script";
export const TRIES_PER_RUN = 3;

const IDENT = /^[A-Za-z_$][\w$]*$/;

/**
 * The reads a script's code names: `tools.name`, `tools["name"]`, and names taken out of `tools` (`const { a, b } =
 * tools`, `({ tools: { a } })`). A name only reached another way is missing from its tools: calling it fails with why.
 */
export function namedTools(code: string): string[] {
  const names = new Set<string>();
  for (const m of code.matchAll(/\btools\s*(?:\?\.|\.)\s*([A-Za-z_$][\w$]*)/g)) if (m[1]) names.add(m[1]);
  for (const m of code.matchAll(/\btools\s*\[\s*(["'`])([A-Za-z0-9_-]{1,64})\1\s*\]/g)) if (m[2]) names.add(m[2]);
  const taken = [
    ...code.matchAll(/\{([^{}]*)\}\s*=\s*(?:await\s+)?tools\b/g),
    ...code.matchAll(/\btools\s*:\s*\{([^{}]*)\}/g),
  ];
  for (const m of taken) {
    for (const part of (m[1] ?? "").split(",")) {
      const key =
        part
          .split(/[:=]/)[0]
          ?.trim()
          .replace(/^\.\.\./, "") ?? "";
      const quoted = /^(["'])([A-Za-z0-9_-]{1,64})\1$/.exec(key);
      if (quoted?.[2]) names.add(quoted[2]);
      else if (IDENT.test(key)) names.add(key);
    }
  }
  return [...names].sort();
}

interface ScriptRoutine {
  brief: RoutineBrief;
  routine: typeof routines.$inferSelect;
  routineId: string;
  /** Its live script, if any. */
  live: RoutineScriptRow | null;
  /** A widget's routine: its widget. */
  widget: ScriptWidget | null;
}

/**
 * The routine a run may write a script for: a scheduled routine's own firing (scheduled or run by hand; a widget's on
 * its schedule only), its people allowing scripts as it fired. `given`: the firing's brief, when the caller holds it.
 */
async function routineOfScript(ctx: ToolContext, given?: RoutineBrief): Promise<ScriptRoutine | null> {
  if (!ctx.background || !ctx.runId || ctx.confidential) return null;
  const brief =
    given ?? (await routineBriefOfRun(ctx.db, { orgId: ctx.orgId, triggerMessageId: ctx.triggerMessageId }));
  if (!brief || !scriptableBrief(brief, ["schedule", "manual"])) return null;
  const [routine] = await ctx.db
    .select()
    .from(routines)
    .where(and(eq(routines.orgId, ctx.orgId), eq(routines.id, brief.routineId)));
  if (!routine || !scriptableRoutine(routine, ctx.agentId) || scriptWork(routine) !== brief.scriptWork) return null;
  const widget = await firingWidget(ctx.db, ctx.orgId, routine, brief);
  if (widget === false) return null;
  return { brief, routine, routineId: routine.id, live: await liveScript(ctx.db, ctx.orgId, routine.id), widget };
}

/**
 * Why this firing may not write the routine's script, or null when it may: it may when the routine has none, or when
 * its active script handed this very firing over or failed it. While one proves itself in shadow or is rechecked, the
 * agent's own firing is the measure, and a routine a person sent back stays the agent's for `SENT_BACK_HOLD`. Either
 * way the tool isn't even listed (and its long description costs nothing there).
 */
async function refusal(ctx: ToolContext, routine: ScriptRoutine): Promise<string | null> {
  if (!routine.live)
    return sentBackLately(await latestScript(ctx.db, ctx.orgId, routine.routineId), new Date())
      ? `A person sent this routine back to you less than ${SENT_BACK_HOLD / 86_400_000} days ago: it stays yours, so do this firing as always and write no script.`
      : null;
  if (routine.live.status === "active" && (await handedOver(ctx.db, ctx.orgId, ctx.runId)) !== null) return null;
  return "This routine's script is proving itself against your firings: do this one yourself, as always, and write no other now.";
}

/**
 * Whether this firing is offered the tool (ADR 0317 §3), so that a routine's ordinary firing lists exactly what it did
 * before scripts: a firing its active script handed over or failed (to write a better one, as `scriptContext` tells it;
 * the script may have been retired by that very failure), or, on a routine with none, the firing its agent is asked in
 * (`askable` as it starts). Never while a script proves itself: the agent's firing is the measure. A widget a script
 * may not redo is never offered one.
 */
async function offeredIn(ctx: ToolContext, routine: ScriptRoutine): Promise<boolean> {
  if (routine.widget && !routine.widget.eligible) return false;
  if (routine.live && routine.live.status !== "active") return false;
  if ((await handedOver(ctx.db, ctx.orgId, ctx.runId)) !== null) return true;
  if (routine.live) return false;
  const now = new Date();
  if (await askable(ctx.db, routine.routine, now)) return true;
  const fingerprint = routine.widget?.fingerprint ?? null;
  return (await scriptRepair(ctx.db, routine.routine, fingerprint, ctx.runId, now, "offer")) !== null;
}

/** Which tool a firing is offered: a routine's, or a widget's (its own words). */
export type ScriptOffer = "routine" | "widget";

/**
 * Whether this firing is offered the tool, and which (`offeredIn`, then `refusal`), decided by the executor once as the
 * firing starts, after its script's turn (`runRoutineScript`), and kept on its steps (`scriptOffer`) for the whole run,
 * the question's turn included: every listing and call after that reads the step, a computer brain's too. A firing its
 * people allow no script in (`RoutineBrief.scripts`) reads nothing here.
 */
export async function scriptOffer(ctx: ToolContext, brief: RoutineBrief): Promise<ScriptOffer | null> {
  const routine = await routineOfScript(ctx, brief);
  if (!routine || !(await offeredIn(ctx, routine))) return null;
  if ((await refusal(ctx, routine)) !== null) return null;
  return routine.widget ? "widget" : "routine";
}

/** This firing's offer as its steps keep it (`scriptOffer`): null when it has none. */
async function offerOf(ctx: ToolContext): Promise<ScriptOffer | null> {
  const [step] = await ctx.db
    .select({ offer: sql<string | null>`${agentRunSteps.data}->>'scriptOffer'` })
    .from(agentRunSteps)
    .where(
      and(
        eq(agentRunSteps.orgId, ctx.orgId),
        eq(agentRunSteps.runId, ctx.runId),
        eq(agentRunSteps.kind, "context"),
        sql`${agentRunSteps.data} ? 'scriptOffer'`,
      ),
    )
    .limit(1);
  return step?.offer === "routine" || step?.offer === "widget" ? step.offer : null;
}

/** Calls of this tool in this run so far, the current one included (the gateway records a call before it runs). */
async function triesIn(ctx: ToolContext) {
  const [row] = await ctx.db
    .select({ n: count() })
    .from(agentRunSteps)
    .where(
      and(
        eq(agentRunSteps.orgId, ctx.orgId),
        eq(agentRunSteps.runId, ctx.runId),
        eq(agentRunSteps.kind, "tool_call"),
        sql`${agentRunSteps.data}->>'name' = ${PROPOSE_SCRIPT_TOOL}`,
      ),
    );
  return Number(row?.n ?? 0);
}

/**
 * What the script made of what it read (its logs, the message it would post, its note, its reason, how it failed, its
 * data), for the agent: outside text, in the envelope every such text reaches a model in (ADR 0053), as the routine
 * block of a firing it handed over says it (`scriptContext`).
 */
const fromScript = (what: string, text: string, max: number) => untrustedBlock(`script ${what}`, text, max);

/** What the trial's calls and logs were, for the agent. */
function trail(calls: string[], logs: string[]) {
  const counted = new Map<string, number>();
  for (const c of calls) counted.set(c, (counted.get(c) ?? 0) + 1);
  const callLine = counted.size
    ? `Calls: ${[...counted].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join(", ")}.`
    : "No calls.";
  return logs.length ? `${callLine}\nLogs:\n${fromScript("logs", logs.join("\n"), 6000)}` : callLine;
}

/** How the trial ended, in a line. */
function endingLine(ended: ScriptRun["ending"]) {
  if (ended.kind === "report") return `It would have posted:\n${fromScript("message", ended.message, 2000)}`;
  if (ended.kind === "silent")
    return `It stayed silent${ended.note ? `: ${fromScript("note", ended.note, 500)}` : "."}`;
  if (ended.kind === "update") return "It gave the same data as your update.";
  return `It handed the firing to you: ${fromScript("reason", ended.reason, 400)}`;
}

/** Why a widget gets no script, for its agent. */
function widgetRefusal(widget: ScriptWidget): string {
  const { row } = widget;
  if (row.alertEnabled)
    return "This widget's alert is on: whether an update deserves an alert is your call each time, so it gets no script. Finish now.";
  if (row.format === "text" || row.kind === "text")
    return "A text widget's sentences are yours on each update: it gets no script. Finish now.";
  if (row.spec === null || row.kind === null || row.draft)
    return "This widget has no data of its own yet: it gets a script once it is updated on its schedule. Finish now.";
  return "A verified read already repeats this widget's number between your updates: it gets no script. Finish now.";
}

/** Its description, made when the source is (it reads the sandbox's limits, which load with it). */
const description =
  () => `Write this routine's work as a script that does its scheduled firings without you, when the work is mechanical: the same reads every time and a clear rule for what is news. Call it once this firing's work is done. The script is a JavaScript module whose default export does one firing:

export default async function ({ tools, state, report, silent, escalate, ai, now, dueAt, lastRunAt }) {
  const { issues } = (await tools.list_issues({ state: "open" })).json();
  const seen = new Set(state.seen ?? []);
  const fresh = issues.filter((i) => !seen.has(i.id));
  state.seen = issues.map((i) => i.id);
  if (fresh.length === 0) return silent(issues.length + " open, none new");
  return report("New issues:\\n" + fresh.map((i) => "- " + i.title).join("\\n"));
}

- tools.<name>(args): your reads only (never a write), by their listed names; each answers { text, data, json() } and throws when the tool fails.
- state: an object you change in place, kept between firings that end well. It starts as this trial leaves it.
- End with report(message) (posted as-is where the routine reports, as your hand_off would), silent(note) (nothing new: the note is the record) or escalate(reason, facts) (this firing needs you: you run with them).
- A routine made to wait for one thing: escalate when it happens, so you tell the people and end the routine. A script can't end it.
- It need not do every firing. One that stays silent when nothing changed and hands you the rest (escalate, with what it read) already spares you most of a routine that seldom has news, and is right for one whose news needs your judgment or an action.
- silent() tells the people nothing changed, so only after reading what it needed: when it can't read or find what it looks for (a field missing, an answer of another shape), it escalates.
- Await every call and inspect at least one source response (.text, .data or .json()). A failed read or an unfinished call hands the work back to you.
- ai.choose(question, choices, facts) uses a model for one fixed choice. Prefer a rule where possible.
- console.log lines come back here. No network, timers or imports; ${SCRIPT_LIMITS.cpuMs / 1000} s of CPU (${SCRIPT_LIMITS.sliceMs} ms at most between calls), ${SCRIPT_LIMITS.memoryBytes / 2 ** 20} MiB and ${SCRIPT_LIMITS.calls} calls a firing.
It runs once now as a trial, its reads real and its message held back: if you posted on this firing and it reports, its message must say what yours said (the same facts and numbers; its state starts empty, so only what memory of earlier firings gives may differ), or it isn't saved. Then it runs beside you on the next ${PROMOTE_AFTER} scheduled firings and takes over once it agreed with you each time: silent when you were, saying what you posted when you posted, or handing over a firing you had news or an action in; a difference or a failure sends the routine back to you. ${TRIES_PER_RUN} tries a run. summary: what it does, in a sentence for the people who read the routine, in their language.`;

/** A widget's description (ADR 0317, widgets): the same tool, its script ending in the widget's update. */
const widgetDescription =
  () => `Write this widget's update as a script that does its scheduled updates without you, when the update is mechanical: the same reads every time and its data worked out from them by a rule, any note included. Call it once this run's update is done. The script is a JavaScript module whose default export does one update:

export default async function ({ tools, state, update, escalate, ai, shown, now, dueAt, lastRunAt }) {
  const { issues } = (await tools.list_issues({ state: "open" })).json();
  const count = {};
  for (const i of issues) count[i.label] = (count[i.label] ?? 0) + 1;
  const rows = Object.entries(count).sort((a, b) => b[1] - a[1]).slice(0, 8);
  return update({ kind: "rank", rows: rows.map(([label, value]) => ({ label, value })), unit: "issues" }, issues.length + " open issues");
}

- tools.<name>(args): your reads only (never a write, never your browser), by their listed names; each answers { text, data, json() } and throws when the tool fails.
- shown: the data the widget showed before this update (your last one), or null.
- state: an object you change in place, kept between updates that end well. It starts as this trial leaves it.
- End with update(data, summary) (the widget's new data, of its kind, exactly as you give update_widget, and a one-line summary for its history) or escalate(reason, facts) (this update needs you: you run with them).
- When it can't read or find what it needs (a field missing, an answer of another shape), it escalates: it never updates from what it couldn't read.
- Await every call and inspect at least one source response (.text, .data or .json()). A failed read or an unfinished call hands the work back to you.
- ai.choose(question, choices, facts) uses a model for one fixed choice. Prefer a rule where possible.
- console.log lines come back here. No network, timers or imports; ${SCRIPT_LIMITS.cpuMs / 1000} s of CPU (${SCRIPT_LIMITS.sliceMs} ms at most between calls), ${SCRIPT_LIMITS.memoryBytes / 2 ** 20} MiB and ${SCRIPT_LIMITS.calls} calls an update.
It runs once now as a trial, its reads real and its data held back: they must be the data you just gave update_widget (the same words, a note that says the same, the same numbers to within half a percent), or it isn't saved. Then it runs beside you on the next ${PROMOTE_AFTER} scheduled updates and takes over once its data matched yours each time; a difference or a failure sends the widget back to you. ${TRIES_PER_RUN} tries a run. summary: what it does, in a sentence for the people who read the routine, in their language.`;

export function createRoutineScriptToolSource(deps: {
  tools: () => ToolGateway | undefined;
  judge?: Judge;
}): ToolSource {
  const tool: ToolDefinition = {
    name: PROPOSE_SCRIPT_TOOL,
    description: description(),
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", minLength: 1, maxLength: SCRIPT_LIMITS.codeChars },
        summary: { type: "string", minLength: 1, maxLength: SCRIPT_LIMITS.summaryChars },
      },
      required: ["code", "summary"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: "Propose a script for this routine", detail: String(input.summary ?? "") }),
    async execute(input, ctx): Promise<ToolOutput> {
      const code = String(input.code ?? "");
      const summary = String(input.summary ?? "").trim();
      const routine = await routineOfScript(ctx);
      if (!routine)
        return {
          content:
            "Only a routine on a schedule, reporting in a conversation, gets a script, from its own run and while its people allow one: do this firing as always.",
          isError: true,
        };
      if (routine.live?.sourceRunId === ctx.runId)
        return { content: "This run already saved the routine's script: finish this firing now.", isError: true };
      const refused = await refusal(ctx, routine);
      if (refused) return { content: refused, isError: true };
      const { widget } = routine;
      if (widget && !widget.eligible) return { content: widgetRefusal(widget), isError: true };
      if (await requiresAgent(ctx.db, ctx.orgId, ctx.runId))
        return {
          content: "This firing did work a read-only script cannot repeat. Keep doing it yourself.",
          isError: true,
        };
      const tries = await triesIn(ctx);
      if (tries > TRIES_PER_RUN)
        return {
          content: `That was the last of this run's ${TRIES_PER_RUN} tries: finish now. A later firing may write one again.`,
          isError: true,
        };
      const left = TRIES_PER_RUN - tries;
      const again = left > 0 ? ` Fix it and call ${PROPOSE_SCRIPT_TOOL} again (${left} left in this run).` : "";
      if (!summary) return { content: "Say in `summary` what it does, for the people.", isError: true };
      // A widget's script is tried against this run's own update: it must give the same data.
      const yours = widget
        ? await ownUpdate(ctx.db, ctx.orgId, widget.row.id, routine.brief.routineRunId, ctx.runId)
        : null;
      if (widget && !yours)
        return {
          content:
            "Update the widget first with update_widget, as on every update: the script's trial must give the same data, so there is nothing to try it against yet.",
          isError: true,
        };
      try {
        await checkScript(code);
      } catch (error) {
        const why = (error instanceof ScriptError ? error.message : String(error)).replace(/\.+$/, "");
        // The shape again: an agent fixing a failed script in a hurry wrote bare statements, with a top-level return
        // or await, and the error alone didn't say what a script is.
        const shape = widget
          ? "export default async function ({ tools, state, update, escalate }) { … }"
          : "export default async function ({ tools, state, report, silent, escalate }) { … }";
        return {
          content: `The script doesn't load: ${why}. Its module's default export does the work, and nothing is awaited outside it: \`${shape}\`.${again}`,
          isError: true,
          data: { script: "invalid" },
        };
      }
      const gateway = deps.tools();
      if (!gateway) return { content: "Scripts can't run on this server right now.", isError: true };
      const names = namedTools(code);
      const { host, sealed, missing } = await scriptHost({ tools: gateway, judge: deps.judge }, ctx, names);
      if (missing.length > 0)
        return {
          content: `These aren't reads you may use here: ${missing.join(", ")}. A script only reads, with your tools by their listed names; anything else is yours (escalate).${again}`,
          isError: true,
          data: { script: "tools" },
        };
      let ran: ScriptRun;
      try {
        ran = await runScript(code, {
          state: {},
          times: { now: new Date().toISOString(), dueAt: routine.brief.dueAt, lastRunAt: null },
          host,
          ...(widget
            ? { widget: { shown: await shownBefore(ctx.db, ctx.orgId, widget.row.id, routine.brief.routineRunId) } }
            : {}),
        });
      } catch (error) {
        if (sealed())
          return {
            content:
              "A result it read is confidential: a routine whose reads are confidential stays yours. Finish this firing as usual.",
            isError: true,
          };
        const e = error instanceof ScriptError ? error : new ScriptError("script.threw", String(error));
        return {
          content: `The trial failed (${e.code}): ${fromScript("error", e.message, 600)}\n${trail(e.calls, e.logs)}${again}`,
          isError: true,
          data: { script: e.code },
        };
      }
      if (ctx.confidential)
        return { content: "A result it read is confidential: this routine stays yours.", isError: true };
      if (!ran.readSource)
        return {
          content: `The trial must finish a source read and inspect its .text, .data or .json() on every firing.${again}`,
          isError: true,
          data: { script: "no_read" },
        };
      if (widget && yours) {
        const ended = ran.ending;
        if (ended.kind !== "update")
          return {
            content: `The trial didn't update the widget${ended.kind === "escalate" ? `: it handed the update to you, ${fromScript("reason", ended.reason, 300)}` : ""}. On an update like this one, the script must give the widget's data.\n${trail(ran.calls, ran.logs)}${again}`,
            isError: true,
            data: { script: "ending" },
          };
        const checked = widgetData(widget.row, ended.data);
        if (!checked.ok)
          return {
            content: `The trial's data aren't valid for this widget: ${fromScript("data", checked.error, 600)}\n${trail(ran.calls, ran.logs)}${again}`,
            isError: true,
            data: { script: "script.data" },
          };
        const differs = widgetDataDiff(checked.spec, yours);
        // The same data under a note in other words: the judge's to weigh, as in shadow.
        const notes = notesApart(checked.spec as unknown as Record<string, unknown>, yours);
        const sameNote =
          notes &&
          (await compareReports(deps.judge, {
            orgId: ctx.orgId,
            agentId: ctx.agentId,
            runId: ctx.runId,
            script: notes.mine,
            agent: notes.theirs,
          })) === "agreed";
        if (differs.length > 0 && !sameNote)
          return {
            content: `The trial's data aren't the ones you gave update_widget (the script's vs yours):\n${fromScript("data", differs.map((d) => `- ${d}`).join("\n"), 3000)}\nA script that takes over must give what you would: the same words and numbers, and a note that says the same. If your update needs judgment a rule can't repeat, write no script.\n${trail(ran.calls, ran.logs)}${again}`,
            isError: true,
            data: { script: "differs" },
          };
      }
      // A routine's report against what its agent posted on this firing, if it did (a note to itself is no message).
      const posted = !widget ? await agentReport(ctx.db, ctx.orgId, ctx.runId) : null;
      if (posted && ran.ending.kind === "silent")
        return {
          content: `The trial stayed silent on a firing where you reported news. Have it report that change or hand the decision to you.${again}`,
          isError: true,
          data: { script: "differs" },
        };
      if (posted && !posted.woke && ran.ending.kind === "report") {
        const said = await compareReports(deps.judge, {
          orgId: ctx.orgId,
          agentId: ctx.agentId,
          runId: ctx.runId,
          script: ran.ending.message,
          agent: posted.message,
          firstRun: true,
        });
        if (said === "disagreed")
          return {
            content: `The trial's message doesn't say what you posted on this firing. The script's:\n${fromScript("message", ran.ending.message, 1000)}\nYours:\n${cutText(posted.message, 1000)}\nA script that takes over must post what you would: the same facts and numbers. Its state started empty in this trial, so only what memory of earlier firings gives may differ. If your report needs judgment a rule can't repeat, write no script.\n${trail(ran.calls, ran.logs)}${again}`,
            isError: true,
            data: { script: "differs" },
          };
      }
      const saved = await saveScript(ctx.db, {
        orgId: ctx.orgId,
        routineId: routine.routineId,
        agentId: ctx.agentId,
        code,
        summary,
        tools: names,
        state: ran.state,
        sourceRunId: ctx.runId,
        work: scriptWork(routine.routine),
        replaces: routine.live?.id ?? null,
        widgetFingerprint: widget?.fingerprint ?? null,
      });
      // An edit, a switch or a replacement invalidated the trial.
      if (!saved)
        return {
          content: `This ${widget ? "widget" : "routine"} or its habit changed during the trial. Nothing was saved. Finish this run without another proposal.`,
          isError: true,
          data: { script: "off" },
        };
      const firings = widget ? "scheduled updates" : "scheduled firings";
      return {
        content: [
          `Trial: ${endingLine(ran.ending)}`,
          trail(ran.calls, ran.logs),
          `Saved. It runs beside you on the next ${PROMOTE_AFTER} ${firings} with its ${widget ? "data" : "message"} held back, and does them without you once it agreed with you each time. Nothing of it reaches you meanwhile: do those ${widget ? "updates" : "firings"} as always. Finish this one now.`,
        ].join("\n\n"),
        data: { routineScript: { id: saved.id, ending: ran.ending.kind, calls: ran.calls.length, ms: ran.ms } },
      };
    },
  };
  const forWidget: ToolDefinition = {
    ...tool,
    description: widgetDescription(),
    describe: (input) => ({ title: "Propose a script for this widget", detail: String(input.summary ?? "") }),
  };
  return {
    name: PROPOSE_SCRIPT_TOOL,
    /**
     * Listed in the firing the executor offered it in (`scriptOffer`) and nowhere else. The brief comes with the
     * gateway's own read of the run (`ListedFor`): a run that isn't a firing its people allow scripts in lists nothing
     * and reads nothing, on every listing and call. Without that read (an approved action's call), never: nobody
     * approves this tool.
     */
    tools: async (ctx, run) => {
      if (!run || !ctx.background || !ctx.runId || ctx.confidential) return [];
      const authority = await run.authority.catch(() => null);
      if (authority?.kind !== "routine" || !scriptableBrief(authority.brief, ["schedule", "manual"])) return [];
      const offer = await offerOf(ctx).catch(() => null);
      return offer === "widget" ? [forWidget] : offer === "routine" ? [tool] : [];
    },
  };
}
