import type { PubSub } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import { runAuthority } from "./authority";
import { cancelRun } from "./cancel";
import { andList } from "./format";
import { type RunRow, runColumns } from "./run-state";
import { listsEveryTool } from "./tools/directory";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "./tools/types";
import {
  cleanPlan,
  cleanProgressNote,
  liveWorksHere,
  liveWorksNote,
  moveToBackground,
  NO_SUCH_WORK,
  POST_UPDATE_TOOL,
  postWorkUpdate,
  progressNoteCut,
  STEER_WORK_TOOL,
  STOP_WORK_TOOL,
  steerWork,
  WORK_IN_BACKGROUND_TOOL,
  WORK_LIMITS,
  workEligible,
  workRunId,
} from "./works";

const { agentRuns } = schema;

const refused = (content: string): ToolOutput => ({ content, isError: true });

/**
 * What a work's report holds. People read only the report and the progress lines: a plan or a text it asks them to
 * approve that stayed in its own notes never reaches them.
 */
const REPORT_LINE =
  "the result, what you checked, what is left. Anything you ask them to approve or review (a plan, a text) goes whole in the report itself, never only in your progress_note.";

/** What the run reads once it is background work: the same words on every brain (§0). */
export const movedNote = (minutes: number) =>
  `This is now background work (people were told). Keep going until it is done. Post short progress with ${POST_UPDATE_TOOL} (its progress_note keeps what's done, what's next and the key facts for you); your next update is due in ~${minutes} min. Your final message is your report: ${REPORT_LINE}`;

/**
 * What the run reads when the server moved it (the safety net): the people saw a line it didn't write, so its first
 * update says, at once and in its own words, what it is doing, and names the work when nothing could.
 */
export const autoMovedNote = (minutes: number, titled: boolean) =>
  `This took a while, so the server moved it to the background and told the people it goes on there. Keep going until it is done. Right away, post one line with ${POST_UPDATE_TOOL} saying in your own words what you are doing${titled ? "" : ", with `title`: a few words naming the work (it has no name yet)"}; after it, your next update is due in ~${minutes} min. Your final message is your report: ${REPORT_LINE}`;

export const queuedNote =
  "This is now background work (people were told), but it waits in line: enough of your work is already running. Stop here without a reply; you'll be resumed here by yourself when it starts.";

/** What a work that waited in line reads when its turn comes. */
export const workStartsNote = `Your background work's turn came: go on with it now. Post short progress with ${POST_UPDATE_TOOL}; your final message is your report: ${REPORT_LINE}`;

const planSchema = {
  type: "array",
  maxItems: WORK_LIMITS.planMax,
  description: "Your plan as steps; resend the whole list to change it.",
  items: {
    type: "object",
    properties: {
      // No maxLength: `cleanPlan` cuts a long step, where a refusal would lose the whole update.
      text: { type: "string", minLength: 1 },
      state: { type: "string", enum: ["todo", "doing", "done"] },
    },
    required: ["text"],
    additionalProperties: false,
  },
} as const;

/** The run these tools act on, null for one they don't. `claimed`: its row, when its executor just claimed it. */
async function runOf(ctx: ToolContext, claimed?: RunRow) {
  if (!ctx.runId || ctx.background || ctx.bridge?.taskId) return null;
  const [run] = claimed
    ? [claimed]
    : await ctx.db
        .select(runColumns)
        .from(agentRuns)
        .where(and(eq(agentRuns.id, ctx.runId), eq(agentRuns.orgId, ctx.orgId), eq(agentRuns.agentId, ctx.agentId)));
  return run && !run.background ? run : null;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** Whether the run may move to the background now (`work_in_background` would take it). */
export async function workMayStart(ctx: ToolContext, claimed: RunRow) {
  const run = await runOf(ctx, claimed);
  return run !== null && !run.workId && (await workEligible(ctx.db, run));
}

/**
 * Long work's tools (ADR 0121), the same on every brain (the bridge lists them to Claude Code, Codex and Cursor):
 * `work_in_background` and `post_update` for a person's run in a conversation people read, `steer_work` and
 * `stop_work` for a run there while it reaches some of the agent's background work (`liveWorksHere`: its own where it
 * answers, and the ones its person asked for elsewhere). They act only on the run's own work (`self` in the run policy).
 * A call finds all four whatever is listed (`ListedFor.calling`): the work may have ended, or the run moved to the
 * background itself, since the agent was told of them.
 */
export function createWorkToolSource(deps: { pubsub?: PubSub }): ToolSource {
  const move: ToolDefinition = {
    name: WORK_IN_BACKGROUND_TOOL,
    description: `Move what you are doing to the background, so this conversation is free again and the people can ask you other things meanwhile. Use it first for anything that takes more than ~2 minutes or several rounds of tools; never for a quick answer. \`say\`: one short line in their language that you're on it, without a time: the line under it shows when the next update comes, and when it finished. \`title\`: a few words naming the work. \`card\`: true when it is substantial (likely over ~15 min, a plan of 3 or more steps, or a deliverable someone will look at: a pull request, a document, a report, a migration, a data import): it goes on the Tasks board; \`card_issue\` links an issue you already have instead. Then keep working: post progress with ${POST_UPDATE_TOOL}, and your final message is your report.`,
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: WORK_LIMITS.titleMax },
        say: { type: "string", minLength: 1, maxLength: WORK_LIMITS.sayMax },
        next_update_minutes: { type: "integer", minimum: WORK_LIMITS.nextMin, maximum: WORK_LIMITS.nextMax },
        plan: planSchema,
        card: { type: "boolean" },
        card_issue: { type: "integer", minimum: 1 },
        description: { type: "string", maxLength: 4000, description: "What the card says, when there is a card." },
      },
      required: ["title", "say"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: "Work in the background", detail: str(input.title) }),
    async execute(input, ctx) {
      const run = await runOf(ctx);
      if (!run)
        return refused(
          "Only a conversation's run can go to the background: keep working here and answer when it's done.",
        );
      if (run.workId) return refused("This is already background work: keep going, and post_update when it's time.");
      if (!(await workEligible(ctx.db, run)))
        return refused("This conversation can't hold background work (no person asked here): just answer.");
      const next = typeof input.next_update_minutes === "number" ? input.next_update_minutes : WORK_LIMITS.nextDefault;
      const cardIssue = typeof input.card_issue === "number" ? input.card_issue : undefined;
      const moved = await moveToBackground({ db: ctx.db, pubsub: deps.pubsub }, run.id, {
        how: "agent",
        title: str(input.title),
        say: str(input.say),
        nextUpdateMin: next,
        plan: cleanPlan(input.plan),
        ...(cardIssue !== undefined ? { card: cardIssue } : input.card === true ? { card: true } : {}),
        ...(typeof input.description === "string" ? { description: input.description } : {}),
      });
      if (!moved) return refused("This run already moved or ended.");
      const minutes = moved.work.nextUpdateAt
        ? Math.round((moved.work.nextUpdateAt.getTime() - Date.now()) / 60_000)
        : next;
      return {
        content: moved.queued ? queuedNote : movedNote(minutes),
        data: { work: { id: moved.work.id, anchorMessageId: moved.anchor.id, queued: moved.queued } },
      };
    },
  };
  const update: ToolDefinition = {
    name: POST_UPDATE_TOOL,
    description: `Only in background work (after ${WORK_IN_BACKGROUND_TOOL}): post one short progress line where people follow it (what's done, what's next), at most every 5 minutes. \`next_update_minutes\` (5–20, default 10) is your next promise: keep it. \`plan\` replaces your plan's steps. \`important\` for a blocker, an early result or a changed plan (still at most one a minute). \`title\` names the work only when you were told it has no name. Plain text, no markdown, no mentions.`,
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        // Cut to `WORK_LIMITS.updateMax` by `postWorkUpdate`, never refused.
        text: { type: "string", minLength: 1 },
        // Clamped to 5–20 by `postWorkUpdate`, never refused: an agent's "30" means "later", not a wrong call.
        next_update_minutes: { type: "number" },
        plan: planSchema,
        important: { type: "boolean" },
        // Cut to `WORK_LIMITS.titleMax` by `postWorkUpdate`; a work that has a title keeps it.
        title: { type: "string" },
      },
      required: ["text"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: "Progress update", detail: str(input.text) }),
    async execute(input, ctx) {
      const run = await runOf(ctx);
      if (!run) return { content: "Not posted: this run isn't background work. Say it in your reply." };
      const note = cleanProgressNote(input.progress_note);
      const out = await postWorkUpdate({ db: ctx.db, pubsub: deps.pubsub }, run.id, {
        text: str(input.text),
        ...(typeof input.next_update_minutes === "number" ? { nextUpdateMin: input.next_update_minutes } : {}),
        plan: cleanPlan(input.plan),
        important: input.important === true,
        ...(typeof input.title === "string" ? { title: input.title } : {}),
        progressNote: note,
      });
      const cut = progressNoteCut(input.progress_note);
      if (!out.ok) return out.quiet ? { content: `${out.reason}${cut}` } : refused(`${out.reason}${cut}`);
      const due = out.work.nextUpdateAt?.toISOString().slice(11, 16);
      return {
        content: `Posted.${note ? " Note saved." : ""}${due ? ` Your next update is due at ${due} UTC.` : ""} Keep working.${cut}`,
      };
    },
  };
  const { required: _text, ...updateSchema } = update.inputSchema;
  /**
   * `post_update` once the run is background work: it also keeps the progress note. Only there, so every other turn's
   * tools stay as they were (the list changes at the move anyway).
   */
  const updateInWork: ToolDefinition = {
    ...update,
    description: `${update.description} \`progress_note\`: your own note, never shown to people (what they must approve goes in your report), replacing the last one: what's done, what's next, and the key facts you would need if your earlier steps were gone (ids, paths, links, numbers, decisions). You read it again when this work goes on later. Send \`progress_note\` without \`text\` to save it alone, with no line for people.`,
    inputSchema: {
      ...updateSchema,
      // Cut to `WORK_LIMITS.noteMax` (`cleanProgressNote`), never refused.
      properties: { ...(updateSchema.properties as Record<string, unknown>), progress_note: { type: "string" } },
    },
  };
  /**
   * No `required` and no length: a call that names no work is answered by the tool, with the works there are, where the
   * schema's refusal would ask for an id that may not exist.
   */
  const workIdSchema = {
    type: "object",
    properties: { work_id: { type: "string" } },
    additionalProperties: false,
  } as const;
  const steer: ToolDefinition = {
    name: STEER_WORK_TOOL,
    description:
      'Pass the person\'s message on, unchanged, to your background work it is about (by its id in "# Your background work here"). From who asked for the work, the work reads it as their words at its next step and keeps going; from anyone else, it runs once the work ends or is stopped, as them. Then tell them which in one short line, in their language. It takes only work_id: their message goes on as they wrote it, with no words of yours.',
    scope: "",
    inputSchema: workIdSchema,
    describe: () => ({ title: "Pass on to background work" }),
    async execute(input, ctx) {
      const run = await runOf(ctx);
      if (!run) return refused("Only a conversation's run can pass a message on: do what this run asks here.");
      if (run.workId)
        return refused(
          "Not passed on: this run is background work itself, so what the people wrote to it is yours to do here. Keep going, and say what came of it in your report.",
        );
      const out = await steerWork({ db: ctx.db, pubsub: deps.pubsub }, run, str(input.work_id));
      if (!out.ok)
        return refused(
          out.gone
            ? `${out.reason} ${await liveWorksNote(ctx.db, run, str(input.work_id))} Nothing took their message: unless it is about one of those, do what it asks yourself in this run (${WORK_IN_BACKGROUND_TOOL} first if it takes long), or answer it.`
            : out.reason,
        );
      const kept = out.kept.length
        ? `${andList(out.kept)} didn't ask for this work, so it doesn't take it: what they asked runs once it ends or is stopped, as them, with their own access, and a correction to it becomes their own step after it. Tell them so in one short line.`
        : "";
      const pause = out.paused;
      const passed =
        out.delivered === 0
          ? ""
          : !pause
            ? "Passed on: the work reads it now."
            : `Passed on, but that work is ${pause.words}: it reads this only when it goes on. ${pause.room ? `You have room now: if it can't wait, do it here in this run and stop that work with ${STOP_WORK_TOOL}; otherwise tell them it waits until then.` : `${pause.how ? `${pause.how} ` : ""}Tell them it waits until then.`}`;
      return {
        content: [passed, kept].filter(Boolean).join(" "),
        ...(out.delivered === 1 && !kept && { data: { steeredWork: str(input.work_id) } }),
      };
    },
  };
  const stop: ToolDefinition = {
    name: STOP_WORK_TOOL,
    description:
      'Stop one of your background works here (by its id in "# Your background work here") when the person asks you to. Only who asked for it, your owner or an admin may stop it.',
    scope: "",
    inputSchema: workIdSchema,
    describe: () => ({ title: "Stop background work" }),
    async execute(input, ctx) {
      const run = await runOf(ctx);
      if (!run)
        return refused("Only a conversation's run can stop background work: say in your result what should stop.");
      if (run.workId && run.workId === str(input.work_id))
        return refused("This run is that work: to end it, stop here and make your final message its report.");
      const personId = (await runAuthority(ctx.db, run)).personId;
      if (!personId) return refused("No person asked for this stop.");
      const target = await workRunId(ctx.db, run, str(input.work_id), personId);
      if (!target)
        return refused(
          `Nothing was stopped: ${NO_SUCH_WORK} It may have ended, or the person's message replies to another one. ${await liveWorksNote(ctx.db, run, str(input.work_id))} If none is the one they mean, tell them it isn't running.`,
        );
      try {
        await cancelRun({ db: ctx.db, pubsub: deps.pubsub }, personId, run.orgId, target, { tell: false });
      } catch (error) {
        return refused(
          (error as { code?: string }).code === "run.cancel_forbidden"
            ? "Only who asked for that work, your owner or an admin can stop it: say so."
            : "It couldn't be stopped now (it may have just ended).",
        );
      }
      return { content: "Stopped. Its end is posted where it was asked." };
    },
  };
  return {
    name: "work",
    async tools(ctx, listed) {
      if (listed?.calling) return [move, updateInWork, steer, stop];
      const run = await runOf(ctx, listed?.claimed);
      // A run that lists every tool has them all whatever the run is: each says why when it doesn't apply.
      if (listsEveryTool(ctx)) return [move, run?.workId ? updateInWork : update, steer, stop];
      if (!run) return [];
      const out: ToolDefinition[] = [];
      if (run.workId) out.push(updateInWork);
      else if (await workEligible(ctx.db, run)) out.push(move, update);
      if (!run.workId) {
        const authority = await (listed?.authority ?? runAuthority(ctx.db, run));
        if ((await liveWorksHere(ctx.db, run, authority?.personId)).length > 0) out.push(steer, stop);
      }
      return out;
    },
  };
}
