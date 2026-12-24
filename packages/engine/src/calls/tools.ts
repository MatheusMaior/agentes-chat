import { type VoiceService, VoiceServiceError, type VoiceWord } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, inArray, isNull, ne, schema, sql } from "@agenteschat/db";
import { getAgentCached } from "../agents";
import { agentUsesScreen, browserOnDesktop, openHandoffOn } from "../browser/handoff";
import { runBrowserProfile } from "../browser/profiles";
import { agentBrowserPage, openAgentBrowser } from "../browser/tools";
import { caches } from "../cache";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { clockOf } from "../format";
import { callWhenBack, type MachineCaller } from "../machine-hub";
import { getMachine } from "../machines";
import { typedPersonBehindCall } from "../requester";
import { machineScope, type RunRef, screenPersonOf, toolMachineId } from "../right-hand-seats";
import { REQUEST_PERMISSION_TOOL } from "../tools/permission";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "../tools/types";
import { untrustedBlock } from "../untrusted";
import { inviteByName } from "./bridge";
import {
  CALL_SCREEN_OFF_JOB,
  type CallsDeps,
  outsideMeetingOf,
  publishCall,
  screenStopped,
  setScreenBy,
} from "./calls";
import { callControls } from "./control";
import { callChannel, callTranscript, markedLine } from "./recap";

const { agents, agentRuns, calls, callParticipants, messages } = schema;

export const READ_CALL_TRANSCRIPT_TOOL = "read_call_transcript";

/**
 * What was said in a call (ADR 0298), for an agent that reads its conversation: the same reach as `read_conversation`
 * (`readable`), never more. The call's id is on its recap card.
 */
export function callTranscriptTool(readable: (ctx: ToolContext) => Promise<{ channels: string[] }>): ToolDefinition {
  return {
    name: READ_CALL_TRANSCRIPT_TOOL,
    description:
      "Read what was said in a call, line by line with who said it and when: `call_id` is on the call's recap card (`callId`).",
    scope: "context:read",
    inputSchema: {
      type: "object",
      properties: { call_id: { type: "string", maxLength: 36 } },
      required: ["call_id"],
      additionalProperties: false,
    },
    async execute(input, ctx) {
      const notFound = { content: "Not found, or not a call you can read.", isError: true };
      const callId = typeof input.call_id === "string" ? input.call_id.trim() : "";
      if (!/^[0-9a-f-]{36}$/i.test(callId)) return notFound;
      const channelId = await callChannel(ctx.db, ctx.orgId, callId);
      if (!channelId || !(await readable(ctx)).channels.includes(channelId)) return notFound;
      const lines = await callTranscript(ctx.db, ctx.orgId, callId);
      if (lines.length === 0) return { content: "Nothing was heard in this call." };
      const text = lines.map((l) => `[${clockOf(l.startMs / 1000)}] ${l.speaker}: ${markedLine(l)}`).join("\n");
      return { content: untrustedBlock("call transcript", text, 60_000) };
    },
  };
}

/**
 * How long an agent's screen stays on its tile in the call after its work there ended: people look at what it found
 * while it answers, then the tile goes back to its face by itself.
 */
export const SCREEN_KEPT_MS = 60_000;

/** The live call a run works for (its trigger is a `call_ask` notice to its own agent, still in the call), or null. */
export const callOfRun = async (db: Executor, run: Parameters<typeof askedCallOf>[1]) =>
  (await askedCallOf(db, run))?.id ?? null;

async function askedCallOf(db: Executor, run: { orgId: string; agentId: string; triggerMessageId: string }) {
  const ask = await caches.callAsks.getOrLoad(`${run.orgId}:${run.triggerMessageId}`, async () => {
    const [m] = await db
      .select({
        agentId: messages.authorAgentId,
        kind: sql<string | null>`${messages.meta}->'notice'->>'kind'`,
        callId: sql<string | null>`${messages.meta}->'notice'->'refs'->>'callId'`,
      })
      .from(messages)
      .where(and(eq(messages.id, run.triggerMessageId), eq(messages.orgId, run.orgId)));
    return m?.kind === "call_ask" && m.agentId && m.callId ? { callId: m.callId, agentId: m.agentId } : null;
  });
  if (ask?.agentId !== run.agentId) return null;
  return liveCallOf(db, run.orgId, run.agentId, { id: ask.callId });
}

/** The live call (by id, in a conversation, or any) the agent is in now. */
async function liveCallOf(
  db: Executor,
  orgId: string,
  agentId: string,
  where?: { id: string } | { channelId: string },
) {
  const [live] = await db
    .select({ id: calls.id, channelId: calls.channelId, screenBy: callParticipants.screenBy })
    .from(calls)
    .innerJoin(
      callParticipants,
      and(
        eq(callParticipants.callId, calls.id),
        eq(callParticipants.agentId, agentId),
        eq(callParticipants.state, "in"),
      ),
    )
    .where(
      and(
        eq(calls.orgId, orgId),
        where && ("id" in where ? eq(calls.id, where.id) : eq(calls.channelId, where.channelId)),
        eq(calls.state, "live"),
      ),
    )
    .limit(1);
  return live ?? null;
}

/** Whether the agent is in a live call now, in any conversation. */
export const agentInCall = async (db: Executor, orgId: string, agentId: string) =>
  (await liveCallOf(db, orgId, agentId)) !== null;

/**
 * Whether people in a call can watch the agent's browser: its tile shows its desktop, so only a browser that runs
 * there. Asked of the computer its work in the call goes to, not the one its browser last ran on (a mission's, or one
 * it left), and never of a shared profile's browser, which no desktop shows.
 */
export const callScreenShows = async (at: CallScreenAt) => (await callScreenOff(at)) === null;

type CallScreenAt = { db: Database; orgId: string; agentId: string } & RunRef;

/** Why the agent's screen can't show in a call (`callScreenShows`), null when it can. */
export async function callScreenOff(at: CallScreenAt): Promise<CallScreenOff | null> {
  const { db, orgId, agentId, runId } = at;
  const agent = await getAgentCached(db, orgId, agentId);
  const machineId = await toolMachineId(db, agent, at);
  if (!machineId) return { why: "computer" };
  if (await browserOnDesktop(db, orgId, agentId, machineId)) {
    const profile = runId ? await runBrowserProfile(db, { orgId, agentId, runId }) : agent?.browserProfileId;
    return profile ? { why: "out_of_sight" } : null;
  }
  const machine = await getMachine(db, orgId, machineId);
  if (!machine?.executors?.desktop?.available) return { why: "out_of_sight" };
  if (!(await agentUsesScreen(db, orgId, agentId)) && !(await agentUsesScreen(db, orgId, agentId, "desktop"))) {
    return { why: "permission" };
  }
  return machine.access?.tools.desktop ? { why: "out_of_sight" } : { why: "switch", machineId };
}

/**
 * `permission`: it may use neither its browser nor its desktop, and its browser is enough (`showsDesktop`). `switch`:
 * the desktop is off on its computer. A person turns either on from a card in the chat. `computer`: it has none.
 * `out_of_sight`: a shared profile's browser, or a computer with no desktop to show.
 */
type CallScreenOff = { why: "permission" | "computer" | "out_of_sight" } | { why: "switch"; machineId: string };

/** The agent's desktop, and whether a window is open on it: undefined when its computer can't tell; null, no computer. */
async function desktopOf(hub: MachineCaller, at: CallScreenAt) {
  const agent = await getAgentCached(at.db, at.orgId, at.agentId);
  const machineId = await toolMachineId(at.db, agent, at);
  if (!machineId) return null;
  const scope = await machineScope(hub, at, machineId);
  const status = await callWhenBack(hub, machineId, () =>
    hub.call<"desktop.session.status">(machineId, { op: "desktop.session.status", agent: scope, windows: true }),
  );
  return { agent, machineId, scope, hasWindow: status.running ? status.hasWindow : false };
}

/**
 * Whether the agent's desktop has something for the call to see, its browser opened there when nothing is
 * (`opened`), so a screen someone asked for never shows an empty desktop. While a person is in control of it, what is
 * there is theirs: nothing opens over it.
 */
export async function somethingToShow(
  hub: MachineCaller | undefined,
  at: CallScreenAt,
): Promise<"there" | "opened" | null> {
  if (!hub) return "there";
  const desktop = await desktopOf(hub, at).catch(() => null);
  if (!desktop) return null;
  const { agent, machineId, scope, hasWindow } = desktop;
  if (hasWindow) return "there";
  const held = await openHandoffOn(at.db, at.orgId, at.agentId, "desktop", await screenPersonOf(at.db, at));
  if (held?.status === "active") return "there";
  if (!(await agentUsesScreen(at.db, at.orgId, at.agentId))) return hasWindow === false ? null : "there";
  if (!(await openAgentBrowser(hub, machineId, scope, agent?.browserAllowedDomains ?? null))) return null;
  return hasWindow === false ? "opened" : "there";
}

/**
 * The page already open on a screen that just went up, for the agent's spoken answers: opened before the call, or by a
 * person, no work of the agent's for the call says it (`callPage`).
 */
async function tellOpenPage(deps: Pick<CallsDeps, "hub" | "voice">, at: CallScreenAt, callId: string) {
  if (!deps.hub || !(await agentUsesScreen(at.db, at.orgId, at.agentId))) return;
  const desktop = await desktopOf(deps.hub, at);
  const page = desktop && (await agentBrowserPage(deps.hub, desktop.machineId, desktop.scope));
  if (page) await deps.voice.agentNow(at.orgId, callId, at.agentId, { page });
}

/**
 * The agent turned its screen on by itself, for someone who asked: its browser opens when its desktop has nothing on
 * it, and the screen goes off again when that fails. The agent reads why with its next answer
 * (`CALL_SCREEN_EMPTY_NOTE`).
 */
export async function showAskedScreen(
  deps: CallsDeps,
  call: { id: string; orgId: string; channelId: string },
  agentId: string,
) {
  const at = { db: deps.db, orgId: call.orgId, agentId, channelId: call.channelId };
  if (await somethingToShow(deps.hub, at)) return tellOpenPage(deps, at, call.id);
  // Asked off, shown by its work, or in a person's control meanwhile: that holds.
  const live = await liveCallOf(deps.db, call.orgId, agentId, { id: call.id });
  if (live?.screenBy !== "ask" || (await callControls(deps.db, call.id)).has(agentId)) return;
  await setScreenBy(deps.db, call.id, agentId, "empty");
  await deps.voice.shareAgent(call.orgId, call.id, agentId, false);
}

/** What the talker is told once its screen went off for having nothing on it (`screen_by` `empty`). */
export const CALL_SCREEN_EMPTY_NOTE =
  "Your screen isn't showing in this call: either your computer didn't answer, or nothing is open on it and your browser didn't open there. If someone asks to see it, say so in a few words, and pass on as work what they want to see: your screen shows by itself once it is open.";

/** What the talker is told while a card could turn its screen on: its work is what posts one. */
export const CALL_SCREEN_OFF_NOTE = {
  permission:
    "Your screen can't show in this call yet: you don't have the permission to use your browser. If someone asks to see it, never say it's impossible: say that permission is off, and pass it on as work to do. Your work puts a card in this call's chat that turns it on in one click, then shows your screen.",
  switch:
    "Your screen can't show in this call yet: the desktop is switched off on your computer. If someone asks to see it, never say it's impossible: say that switch is off, and pass it on as work to do. Your work puts a card in this call's chat that turns it on in one click.",
};

/** What the agent's own work reads when its screen can't show, with the switch its reply's card turns on. */
function screenOffAnswer(off: CallScreenOff): ToolOutput {
  if (off.why === "permission") {
    return {
      content: `Your screen can't show yet: you lack the permission browser:use, which is all it takes. Call ${REQUEST_PERMISSION_TOOL} now with permission "browser:use": a card in this conversation asks a person, and your work goes on once they decide; then call ${SHARE_CALL_SCREEN_TOOL} again. Never ask the person to try again.`,
      isError: true,
    };
  }
  if (off.why === "switch") {
    return {
      content:
        "Your screen can't show yet: the desktop is switched off on your computer. Say in one short sentence that it is off and that the card in this conversation turns it on.",
      isError: true,
      data: { toolOff: { machineId: off.machineId, tool: "desktop" } },
    };
  }
  return {
    content:
      off.why === "computer"
        ? "You have no computer, so there is no screen to show in calls. Say so in a few words."
        : "Your browser works out of sight, so your screen can't show in calls. Say so in a few words.",
    isError: true,
  };
}

/** What it reads when it would show a screen someone asked off (`stopped`). */
const SCREEN_STOPPED: ToolOutput = {
  content:
    "Someone asked you to stop showing your screen, so it stays off. Go on with your work without it. Only if someone asked to see it after that: call this again with asked_again: true.",
  isError: true,
};

/** What it reads when nothing is on its desktop to show, and its browser, if it may use one, didn't open there. */
const SCREEN_EMPTY: ToolOutput = {
  content:
    "Your screen isn't showing: either your computer didn't answer, or nothing is open on it and your browser didn't open there. Open what they want to see with your browser or your desktop: your screen shows by itself then. If that fails too, say in a few words what went wrong.",
  isError: true,
};

/** Browser tools whose work leaves no page on the desktop by itself. */
const NO_PAGE_TOOLS = new Set(["browser_close", "browser_profile", "browser_ask_person"]);

/** Whether a tool that just worked left something to see on the agent's desktop, as far as its computer can tell. */
async function leftSomethingToSee(at: CallScreenAt, tool: string, seen: { hub?: MachineCaller; output?: ToolOutput }) {
  const offDesktop = seen.output?.browser?.offDesktop === true;
  if (tool.startsWith("browser_") && !NO_PAGE_TOOLS.has(tool) && !offDesktop) return true;
  if (!seen.hub) return !offDesktop;
  const hasWindow = (await desktopOf(seen.hub, at).catch(() => null))?.hasWindow;
  return hasWindow ?? !offDesktop;
}

/** What it reads when it would take away a screen a person controls in the call. */
const SCREEN_CONTROLLED: ToolOutput = {
  content:
    "Someone in the call is in control of your computer, so its screen stays until they hand it back. If they want it off now, say in a few words that they can hand it back first.",
  isError: true,
};

/** Runs whose screen went on already, so the next tool call reads nothing. */
const shownRuns = caches.callScreens;

/**
 * A run's browser or desktop tool just worked: when that run is work asked out loud in a call, the agent's tile there
 * shows its computer, so the tile follows the computer rather than what the agent said it would do. Once per run, and
 * never a screen someone asked off (only a new ask shows that one again) nor a desktop with nothing on it.
 */
export async function callScreenInUse(
  voice: Pick<VoiceService, "shareAgent">,
  ctx: Pick<ToolContext, "db" | "orgId" | "agentId" | "channelId" | "runId" | "triggerMessageId">,
  tool: string,
  seen: { hub?: MachineCaller; output?: ToolOutput } = {},
) {
  if (!ctx.runId || shownRuns.get(ctx.runId)) return;
  shownRuns.set(ctx.runId, true);
  const live = await askedCallOf(ctx.db, ctx);
  // Never to people from outside: what is on that screen is the workspace's.
  if (!live || live.screenBy === "stopped" || (await outsideMeetingOf(ctx.db, { ...live, orgId: ctx.orgId }))) return;
  if ((!tool.startsWith("desktop_") && !(await callScreenShows(ctx))) || !(await leftSomethingToSee(ctx, tool, seen))) {
    // Out of sight now, or nothing open: it may still go on to its desktop, or back from a profile to its own browser.
    shownRuns.delete(ctx.runId);
    return;
  }
  if (!(await setScreenBy(ctx.db, live.id, ctx.agentId, "work"))) return;
  await voice.shareAgent(ctx.orgId, live.id, ctx.agentId, true);
  // Asked off while it was turning on.
  if (await screenStopped(ctx.db, live.id, ctx.agentId)) await voice.shareAgent(ctx.orgId, live.id, ctx.agentId, false);
}

/** The runs an ask out loud in this call started, for a `where` over `agent_runs`. */
export const askedIn = (orgId: string, callId: string) =>
  sql`exists (select 1 from ${messages} m where m.id = ${agentRuns.triggerMessageId} and m.org_id = ${orgId}::uuid
    and m.meta->'notice'->>'kind' = 'call_ask' and m.meta->'notice'->'refs'->>'callId' = ${callId})`;

/** Whether the agent has another run at work in the conversation; with `callId`, one asked for in that call. */
export async function otherWork(
  db: Executor,
  run: { orgId: string; agentId: string; channelId: string; runId: string },
  callId?: string,
): Promise<boolean> {
  const [busy] = await db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.orgId, run.orgId),
        eq(agentRuns.agentId, run.agentId),
        eq(agentRuns.channelId, run.channelId),
        ne(agentRuns.id, run.runId),
        inArray(agentRuns.status, ["queued", "running"]),
        callId ? askedIn(run.orgId, callId) : undefined,
      ),
    )
    .limit(1);
  return busy !== undefined;
}

/**
 * The `call.screen_off` job, `SCREEN_KEPT_MS` after an agent's work for the call ended or began to wait: the screen that
 * work opened leaves its tile, unless work of its in that conversation runs (that one's end turns it off). One someone
 * asked for stays, and one a person controls in the call does until they hand it back (`callControlChanged`). Work that
 * goes on after its wait shows it again.
 */
export async function callScreenIdle(
  deps: { db: Executor; voice: Pick<VoiceService, "shareAgent"> },
  input: { orgId: string; callId: string; agentId: string; runId: string },
) {
  const [own] = await deps.db.select({ s: agentRuns.status }).from(agentRuns).where(eq(agentRuns.id, input.runId));
  // It went on after its wait.
  if (own?.s === "queued" || own?.s === "running") return;
  // Whoever takes the screen off, now or at the end of other work, this run shows it again when it goes on.
  shownRuns.delete(input.runId);
  const live = await liveCallOf(deps.db, input.orgId, input.agentId, { id: input.callId });
  if (live?.screenBy !== "work" || (await callControls(deps.db, live.id)).has(input.agentId)) return;
  if (await otherWork(deps.db, { ...input, channelId: live.channelId })) return;
  await deps.voice.shareAgent(input.orgId, input.callId, input.agentId, false);
  await setScreenBy(deps.db, input.callId, input.agentId, null);
}

/** Queued once a run's work for the call is over, or waits (`wait`: which one): its screen goes off a moment later. */
export const callScreenOffJob = (
  input: { orgId: string; callId: string; agentId: string; runId: string; wait?: string },
  now: Date,
) => ({
  orgId: input.orgId,
  kind: CALL_SCREEN_OFF_JOB,
  payload: { callId: input.callId, agentId: input.agentId, runId: input.runId },
  dedupeKey: `${CALL_SCREEN_OFF_JOB}:${input.runId}${input.wait ? `:${input.wait}` : ""}`,
  runAt: new Date(now.getTime() + SCREEN_KEPT_MS),
  maxAttempts: 3,
});

export const SHARE_CALL_SCREEN_TOOL = "share_call_screen";

export const INVITE_TO_CALL_TOOL = "invite_to_call";

export const SET_CALL_VOICE_TOOL = "set_call_voice";

const VOICE_KINDS = new Set(["feminine", "masculine"]);

/**
 * `set_call_voice` (ADR 0298): the agent changes its own voice in calls when someone asks ("fala com outra voz", "a
 * deeper voice"), saved as chosen, so no automatic pick takes it back. Listed only in a run in a conversation whose live
 * call the agent is in: its answer is then spoken in the new voice (`sayRunAnswer`).
 */
export function createCallVoiceToolSource(deps: CallsDeps): ToolSource {
  const { voice } = deps;
  const tool: ToolDefinition = {
    name: SET_CALL_VOICE_TOOL,
    description:
      "Change your own voice in calls, when someone asks ('fala com outra voz', 'change your voice', 'a deeper voice'). `like`: other (any voice but yours), feminine, masculine, or a word for how it should sound (clear, warm, bright, soft, steady, calm, crisp, deep, light, lively, gentle, bold). Your reply after it is spoken in the new voice: ask them in a few words how it sounds.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: { like: { type: "string", maxLength: 20 } },
      required: ["like"],
      additionalProperties: false,
    },
    describe: () => ({ title: "Change voice" }),
    async execute(input, ctx) {
      const like = String(input.like ?? "")
        .trim()
        .toLowerCase();
      const [me] = await ctx.db
        .select({ voiceId: agents.voiceId })
        .from(agents)
        .where(and(eq(agents.orgId, ctx.orgId), eq(agents.id, ctx.agentId)));
      const others = (await voice.voices(ctx.orgId)).filter((v) => v.id !== me?.voiceId);
      const byKind = VOICE_KINDS.has(like);
      const fits = others.filter((v) => (byKind ? v.kind === like : v.word === like));
      // A word it doesn't know ("other", "nova"): any voice but its own.
      const pool = byKind || fits.length ? fits : others;
      if (pool.length === 0)
        return { content: "No other voice sounds like that here. Say so, in a few words.", isError: true };
      const taken = new Set(
        (
          await ctx.db
            .select({ voiceId: agents.voiceId })
            .from(agents)
            .where(and(eq(agents.orgId, ctx.orgId), ne(agents.id, ctx.agentId), isNull(agents.archivedAt)))
        ).map((a) => a.voiceId),
      );
      // A voice no other agent here has, while there is one.
      const pick = pool.find((v) => !taken.has(v.id)) ?? (pool[0] as VoiceWord);
      await ctx.db
        .update(agents)
        .set({ voiceId: pick.id, voiceSource: "chosen" })
        .where(and(eq(agents.orgId, ctx.orgId), eq(agents.id, ctx.agentId)));
      return { content: `Your voice in calls is now the ${pick.word} one. Ask them in a few words how it sounds.` };
    },
  };
  // `share_call_screen`: its computer on its tile, or off it when someone asks it to stop sharing or close it all.
  const share: ToolDefinition = {
    name: SHARE_CALL_SCREEN_TOOL,
    description:
      "Show your computer's screen on your tile in this call (show: true), or stop showing it (show: false) when someone asks you to stop sharing, close it, or when you're done showing it. A screen you show stays until you stop it. Your screen also shows by itself while your work for the call uses your browser or desktop, and that one leaves a minute after the work ends. Once stopped it stays off, whatever you work on, until someone asks to see it again (asked_again: true). When work in your browser or desktop follows, call it in the same step as that work, never before it.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: { show: { type: "boolean" }, asked_again: { type: "boolean" } },
      required: ["show"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: input.show === false ? "Stop sharing screen" : "Share screen" }),
    async execute(input, ctx) {
      const show = input.show !== false;
      const live = await liveCallOf(ctx.db, ctx.orgId, ctx.agentId, { channelId: ctx.channelId });
      if (!live) return { content: "You aren't in a call in this conversation now.", isError: true };
      if (!show && (await callControls(ctx.db, live.id)).has(ctx.agentId)) return SCREEN_CONTROLLED;
      const again = input.asked_again === true;
      if (show && live.screenBy === "stopped" && !again) return SCREEN_STOPPED;
      const off = show ? await callScreenOff(ctx) : null;
      if (off) return screenOffAnswer(off);
      const there = show ? await somethingToShow(deps.hub, ctx) : null;
      if (show && !there) return SCREEN_EMPTY;
      // The reason first: the voice service's word that it is on comes back while this still runs.
      if (!(await setScreenBy(ctx.db, live.id, ctx.agentId, show ? "ask" : "stopped", !show || again)))
        return SCREEN_STOPPED;
      await voice.shareAgent(ctx.orgId, live.id, ctx.agentId, show);
      // Not waited for: the browser may be busy with its other work.
      if (there === "there") void tellOpenPage(deps, ctx, live.id).catch(() => {});
      // One on already changes nothing at the voice service, so nothing else tells the apps it was asked for.
      if (show && live.screenBy !== "ask") {
        const [call] = await ctx.db.select().from(calls).where(eq(calls.id, live.id));
        if (call?.state === "live") await publishCall(deps, call, "call.updated");
      }
      return {
        content: show
          ? there === "opened"
            ? "Your screen shows in the call now, on your browser's start page: nothing was open on it. Open what they want to see."
            : "Your screen shows in the call now, with what is open on it."
          : "Your screen no longer shows in the call.",
      };
    },
  };
  // `invite_to_call`: as whoever asked for this run in their own words, never as the agent; no such person, no tool.
  const invite: ToolDefinition = {
    name: INVITE_TO_CALL_TOOL,
    description:
      "Call a person or an agent of the workspace into this call, by name, when someone asked for it. It acts as the person who asked, with their permissions. Say you are calling them, never that they are here.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", minLength: 1, maxLength: 200 } },
      required: ["name"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: `Invite ${String(input.name ?? "")} to the call` }),
    async execute(input, ctx) {
      const live = await liveCallOf(ctx.db, ctx.orgId, ctx.agentId, { channelId: ctx.channelId });
      if (!live) return { content: "You aren't in a call in this conversation now.", isError: true };
      const userId = await typedPersonBehindCall(ctx);
      if (!userId) return { content: "Nobody asked for this in the call, so nobody was called.", isError: true };
      try {
        const { name } = await inviteByName(deps, userId, { orgId: ctx.orgId, id: live.id }, String(input.name ?? ""));
        return { content: `Calling ${name} now. They aren't in the call until they answer.` };
      } catch (error) {
        // What the person may not do, or a name that is nobody's or already there: the agent says it.
        if (error instanceof VoiceServiceError) return { content: "It couldn't be done right now.", isError: true };
        if (
          error instanceof ForbiddenError ||
          error instanceof NotFoundError ||
          error instanceof ConflictError ||
          error instanceof ValidationError
        )
          return { content: error.message, isError: true };
        throw error;
      }
    },
  };
  return {
    name: "call-voice",
    async tools(ctx) {
      const live = await liveCallOf(ctx.db, ctx.orgId, ctx.agentId, { channelId: ctx.channelId });
      // In an outside meeting neither its voice nor its computer's screen is the workspace's to change.
      if (!live || (await outsideMeetingOf(ctx.db, { id: live.id, orgId: ctx.orgId }))) return [];
      return (await typedPersonBehindCall(ctx)) ? [tool, share, invite] : [tool, share];
    },
  };
}
