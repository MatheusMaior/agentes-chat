import { type CallPace, type VoiceService, VoiceServiceError, type VoiceWord } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, isNull, ne, schema } from "@agenteschat/db";
import { getAgentCached } from "../agents";
import { agentUsesScreen, browserOnDesktop, endCallControls, openHandoffOn } from "../browser/handoff";
import { runBrowserProfile } from "../browser/profiles";
import { agentBrowserPage, openAgentBrowser } from "../browser/tools";
import { caches } from "../cache";
import { dmsSpent, oneMember } from "../chat-tools";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { clockOf } from "../format";
import { callWhenBack, type MachineCaller } from "../machine-hub";
import { getMachine } from "../machines";
import { setNoticePref } from "../notice-prefs";
import { place } from "../places";
import { typedPersonBehindCall } from "../requester";
import { machineScope, type RunRef, screenPersonOf, toolMachineId } from "../right-hand-seats";
import { REQUEST_PERMISSION_TOOL } from "../tools/permission";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "../tools/types";
import { untrustedBlock } from "../untrusted";
import { closedReasons, type NotCalled, RING_REASON_CHARS, startAgentCall } from "./agent-rings";
import { askedBeforeGuest, callAskBehind, otherWork } from "./asked";
import { type CallsEngine, inviteByName } from "./bridge";
import {
  agentCallsOn,
  CALL_SCREEN_OFF_JOB,
  type CallsDeps,
  callHere,
  callViewFor,
  outsideMeetingOf,
  publishCall,
  screenStopped,
  setScreenBy,
} from "./calls";
import { callControls, requireInCallWith } from "./control";
import { tellNow } from "./now";
import { changedAs, keepPace } from "./pace";
import { callChannel, callTranscript, markedLine } from "./recap";
import { CALL_PERSON_TOOL, INVITE_TO_CALL_TOOL } from "./tool-names";

const { agents, agentRuns, calls, callParticipants } = schema;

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
      if (!channelId) return notFound;
      // Whoever asked for this run in an outside meeting heard it, wherever the run is. A guest of a direct call reads
      // nothing of it: what was said before they came is the conversation's.
      const heard =
        (await callAskBehind(ctx.db, ctx))?.callId === callId &&
        (await outsideMeetingOf(ctx.db, { id: callId, orgId: ctx.orgId })) !== null;
      if (!heard && !(await readable(ctx)).channels.includes(channelId)) return notFound;
      const lines = await callTranscript(ctx.db, ctx.orgId, callId);
      if (lines.length === 0) return { content: "Nothing was heard in this call." };
      const text = lines
        .map((l) => {
          const who = l.name ? `${l.name}${l.outside ? " (not recognised)" : ""}` : l.speaker;
          return `[${clockOf(l.startMs / 1000)}] ${who}: ${markedLine(l)}`;
        })
        .join("\n");
      return { content: untrustedBlock("call transcript", text, 60_000) };
    },
  };
}

/**
 * How long an agent's screen stays on its tile in the call after its work there ended: people look at what it found
 * while it answers, then the tile goes back to its face by itself.
 */
export const SCREEN_KEPT_MS = 60_000;

/** The live call a run works for (`callAskBehind`), the agent still in it, or null. */
export const callOfRun = async (db: Executor, run: Parameters<typeof askedCallOf>[1]) =>
  (await askedCallOf(db, run))?.id ?? null;

async function askedCallOf(db: Executor, run: { orgId: string; agentId: string; triggerMessageId: string }) {
  const ask = await callAskBehind(db, run);
  return ask && liveCallOf(db, run.orgId, run.agentId, { id: ask.callId });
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

/** The call a run may act in: its conversation's, or the one its work was asked in (a guest's, in their own conversation). */
const callAt = async (ctx: ToolContext) =>
  (await liveCallOf(ctx.db, ctx.orgId, ctx.agentId, { channelId: ctx.channelId })) ?? (await askedCallOf(ctx.db, ctx));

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
async function tellOpenPage(deps: Pick<CallsDeps, "db" | "hub" | "voice">, at: CallScreenAt, callId: string) {
  if (!deps.hub || !(await agentUsesScreen(at.db, at.orgId, at.agentId))) return;
  const desktop = await desktopOf(deps.hub, at);
  const page = desktop && (await agentBrowserPage(deps.hub, desktop.machineId, desktop.scope));
  if (page) await tellNow(deps, { ...at, callId }, null, { page });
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
  // Asked before a guest came in, it is the conversation's: it never puts itself in front of them.
  if (await askedBeforeGuest(ctx.db, live.id, ctx)) {
    shownRuns.delete(ctx.runId);
    return;
  }
  if (!(await setScreenBy(ctx.db, live.id, ctx.agentId, "work"))) return;
  await voice.shareAgent(ctx.orgId, live.id, ctx.agentId, true);
  // Asked off while it was turning on.
  if (await screenStopped(ctx.db, live.id, ctx.agentId)) await voice.shareAgent(ctx.orgId, live.id, ctx.agentId, false);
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
  if (await otherWork(deps.db, input, true)) return;
  await deps.voice.shareAgent(input.orgId, input.callId, input.agentId, false);
  await setScreenBy(deps.db, input.callId, input.agentId, null);
}

/**
 * Anyone in the call takes an agent's screen off its tile, for everyone; it stays off until someone asks to see it
 * again. Nothing here asks its computer, so one that froze is no obstacle. Who had control of it there no longer has a
 * screen to do it on: it is handed back. What an outside meeting was shown goes with it.
 */
export async function stopAgentScreen(
  deps: CallsEngine,
  userId: string,
  orgId: string,
  callId: string,
  agentId: string,
) {
  const { call, channel, guest } = await callHere(deps, userId, orgId, callId);
  await requireInCallWith(deps.db, { orgId, callId: call.id, userId, agentId });
  await setScreenBy(deps.db, call.id, agentId, "stopped");
  await endCallControls(deps, call.id, { agentId }).catch(() => {});
  await deps.voice.shareAgent(orgId, call.id, agentId, false);
  // Here and not at the top: it loads this file.
  const { toldToHide } = await import("./meetings");
  await toldToHide(deps, { callId: call.id, identity: `a:${agentId}` });
  return callViewFor(deps.db, call, { userId, guest }, channel.kind);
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

export { CALL_PERSON_TOOL, INVITE_TO_CALL_TOOL } from "./tool-names";

export const SET_CALL_VOICE_TOOL = "set_call_voice";

const VOICE_KINDS = new Set(["feminine", "masculine"]);
const PACES = ["slower", "normal", "faster"] as const satisfies CallPace[];

/**
 * `set_call_voice` (ADR 0298): the agent changes its own voice in calls when someone asks ("fala com outra voz", "a
 * deeper voice"), saved as chosen, so no automatic pick takes it back, when who asked may change the agent; or how fast
 * it speaks, saved for them too and for anyone else in this call alone. Listed only in a run whose live call the agent
 * is in (`callAt`): its answer is then spoken in the new voice (`sayRunAnswer`).
 */
export function createCallVoiceToolSource(deps: CallsDeps): ToolSource {
  const { voice } = deps;
  /** Speaks at `pace` in this call from now on, and in every call when who asked may change the agent. */
  const setPace = async (ctx: ToolContext, callId: string | undefined, pace: CallPace) => {
    const asker = await typedPersonBehindCall(ctx);
    if (asker && (await keepPace(deps, asker, { orgId: ctx.orgId, agentId: ctx.agentId, pace })))
      return `Your pace in calls is now ${pace}.`;
    if (callId) await voice.agentNow(ctx.orgId, callId, ctx.agentId, { pace });
    return `You speak at the ${pace} pace in this call only: who asked can't change your settings.`;
  };
  const tool: ToolDefinition = {
    name: SET_CALL_VOICE_TOOL,
    description:
      "Change your own voice in calls, when someone asks ('fala com outra voz', 'change your voice', 'a deeper voice'). `like`: other (any voice but yours), feminine, masculine, or a word for how it should sound (clear, warm, bright, soft, steady, calm, crisp, deep, light, lively, gentle, bold). `pace`: how fast you speak, when they ask you to slow down or speed up. Give one of the two or both. Your reply after it is spoken in the new voice: ask them in a few words how it sounds.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        like: { type: "string", maxLength: 20 },
        pace: { type: "string", enum: [...PACES] },
      },
      additionalProperties: false,
    },
    describe: () => ({ title: "Change voice" }),
    async execute(input, ctx) {
      const like = String(input.like ?? "")
        .trim()
        .toLowerCase();
      const pace = PACES.find((p) => p === input.pace);
      if (!like && !pace) return { content: "Give `like`, `pace` or both.", isError: true };
      const live = await callAt(ctx);
      const paced = pace && (await setPace(ctx, live?.id, pace));
      if (paced && !like) return { content: paced };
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
      const asker = await typedPersonBehindCall(ctx);
      if (!asker || !(await changedAs(deps, asker, ctx, { voiceId: pick.id })))
        return {
          content: [paced, "Your voice wasn't changed: who asked can't change your settings. Say so in a few words."]
            .filter(Boolean)
            .join(" "),
          isError: true,
        };
      return {
        content: [paced, `Your voice in calls is now the ${pick.word} one. Ask them in a few words how it sounds.`]
          .filter(Boolean)
          .join(" "),
      };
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
      const live = await callAt(ctx);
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
      const live = await callAt(ctx);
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
      const live = await callAt(ctx);
      // In an outside meeting neither its voice nor its computer's screen is the workspace's to change.
      if (!live || (await outsideMeetingOf(ctx.db, { id: live.id, orgId: ctx.orgId }))) return [];
      return (await typedPersonBehindCall(ctx)) ? [tool, share, invite] : [tool, share];
    },
  };
}

/** Why nobody was rung, as the agent reads it. */
const notCalledWhy = (why: NotCalled, name: string, closedOn?: string): string =>
  ({
    may_not: `you can't ring ${name} from this work, whatever words you give`,
    not_asked:
      "nobody was found asking for it. `asked_words` takes the whole sentence that asked, exactly as who you work for wrote or said it to you, or as the routine that runs has it. To ring someone else, that message must name them",
    again: `you already called ${name} about this, and one ring is all there is`,
    together: `${name} is in a call with you now. Say it there`,
    off: "calls aren't on here now",
    person_off: `${name} takes calls from agents only when they ask for one, and work that read something from outside can't prove they did`,
    agent_off:
      "your settings let you call people only when they ask for it, and work that read something from outside can't prove they did",
    no_device: `nothing of ${name}'s can ring now`,
    busy: `${name} is in a call, or being called now`,
    already: `${name} was already called about this`,
    closed: `${name} asked not to be called for this again. Only they can take that back, with Undo on the line ${
      closedOn
        ? `about your call of ${closedOn}, in your conversation with them`
        : "that call left in their conversation with the agent who made it"
    }`,
    not_now: `${name} can't be called about this now`,
    night: `it is night where ${name} is`,
    urgent_limit: `agents already called ${name} as often today as they may unless surely asked to`,
    day_limit: `agents already called ${name} as often today as they may`,
    no_ai: `your AI can't answer ${name} in a call now`,
    voice_limit: "this workspace's voice time is used up",
    failed: "the call couldn't start",
  })[why];

/**
 * `call_person` (ADR 0298): the agent rings a person, who asked it to or whom something can't wait for. Whom, how often
 * and at what hour is `startAgentCall`'s; which work may use it at all, the run policy's. `calls`: read at each listing,
 * made after the tools.
 */
export function createCallPersonToolSource(calls: () => CallsEngine | undefined): ToolSource {
  const ring = (deps: CallsEngine): ToolDefinition => ({
    name: CALL_PERSON_TOOL,
    description:
      "Ring a person on their devices, to talk now. Two cases only. They asked you to call: copy the sentence that says so in `asked_words`. Or something can't wait until they next look at the chat: harm grows by the minute, and only they can decide or act. Everything else you write: news, finished work nobody asked to be called about, a question that can wait, a reminder, a greeting. You get one ring. If they don't answer, your `message` is left for them: don't write it again and don't call again. Someone other than who you work for: only when that person asked you to call them by name, in `asked_words`. To be called at an hour or every time something happens, set a reminder or a routine that says so. To bring someone into a call you are in: `invite_to_call`. Asked not to call them any more: `stop`.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        person: { type: "string", minLength: 1, maxLength: 200, description: "Their name, @handle or email." },
        reason: {
          type: "string",
          maxLength: RING_REASON_CHARS,
          description:
            "Why you call, in one line, in their language. It shows on a locked phone: nothing private in it.",
        },
        message: {
          type: "string",
          maxLength: 4000,
          description:
            "What you say first, in one or two sentences, in their language. Links and lists go under a line of only ---: they are written in the chat.",
        },
        asked_words: {
          type: "string",
          maxLength: 500,
          description:
            "The whole sentence that asked for this call, copied exactly. Leave it out only when it can't wait: the ring then says it is urgent.",
        },
        stop: {
          type: "boolean",
          description:
            "true: who you work for asked not to be called any more. Only for themselves, with `person` alone.",
        },
      },
      required: ["person"],
      additionalProperties: false,
    },
    describe: (input) =>
      input.stop === true
        ? { title: `Stop calling ${named(input)}` }
        : { title: `Call ${named(input)}`, detail: [input.reason, input.message].filter(Boolean).join("\n\n") },
    // It rings nobody: what they asked for themselves is done at once, whatever the agent asks before.
    looksOnly: (input) => input.stop === true,
    async execute(input, ctx) {
      const { to, refused } = await oneMember(ctx, named(input));
      if (refused) return { ...refused, data: { code: "call.incomplete" } };
      if (input.stop === true) {
        if ((await typedPersonBehindCall(ctx)) !== to.userId)
          return {
            content: `Nothing changed: only ${to.name} can stop the calls to them, in their own words, or in ${place("notifications")}.`,
            isError: true,
            data: { code: "call.stop" },
          };
        await setNoticePref(ctx.db, ctx.orgId, to.userId, "agentCalls", false);
        return {
          content: `Done: from now on agents here call ${to.name} only when they ask for a call. Say so in a few words, and that ${place("notifications")} turns it back on.`,
          data: { code: "call.stop" },
        };
      }
      const [reason, message, askedWords] = [input.reason, input.message, input.asked_words].map((v) =>
        typeof v === "string" ? v.trim() : "",
      );
      if (!reason || !message)
        return { content: "Give `reason` and `message`.", isError: true, data: { code: "call.incomplete" } };
      const spent = await dmsSpent(ctx);
      if (spent) return spent;
      const answer = await startAgentCall(deps, {
        orgId: ctx.orgId,
        runId: ctx.runId,
        personId: to.userId,
        reason,
        message,
        askedWords,
      });
      if (answer.called)
        return {
          content: `Calling ${to.name} now. They aren't in the call until they answer, so never say they are. If they don't, your message is left in your conversation with them: don't write it again and don't call again.`,
          data: { callId: answer.callId },
        };
      const { why, left, closedOn } = answer;
      return {
        content: `Not called: ${notCalledWhy(why, to.name, closedOn)}. ${
          why === "again"
            ? "What you called to say is with them: said in the call, or left in your conversation. Anything new, write it."
            : left
              ? `Your message is in your conversation with ${to.name}: don't write it again and don't call again.`
              : why === "together"
                ? "Nothing was written."
                : why === "may_not"
                  ? "Nothing was sent: say what matters where you answer."
                  : "Nothing was sent: if they need to know, write it."
        }`,
        isError: !left,
        data: { code: `call.${why}` },
      };
    },
  });
  return {
    name: "call-person",
    async tools(ctx, run) {
      const deps = calls();
      // With no run (a background task's own tools) there is nobody it works for.
      if (!deps || !ctx.runId || !(await agentCallsOn(deps, ctx.orgId))) return [];
      const tool = ring(deps);
      const agent = run && (await getAgentCached(ctx.db, ctx.orgId, ctx.agentId));
      const closed = agent ? await closedReasons(ctx.db, ctx.orgId, agent, await run.authority, ctx.channelId) : [];
      if (closed.length === 0) return [tool];
      const matters = closed.map((reason) => JSON.stringify(reason)).join(", ");
      return [
        {
          ...tool,
          description: `${tool.description} Who you work for asked not to be called again about: ${matters}. The same matter in other words is one of these too: write instead, unless they ask for a call.`,
        },
      ];
    },
  };
}

const named = (input: Record<string, unknown>) =>
  String(input.person ?? "")
    .trim()
    .replace(/^@/, "");
