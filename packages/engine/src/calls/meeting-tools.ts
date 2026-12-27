import type { MeetingPlatform } from "@agenteschat/adapters";
import { and, desc, eq, isNull, schema } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import { plainLine } from "@agenteschat/ui/markdown";
import { meetingLink, meetingLinksIn } from "@agenteschat/ui/meeting-link";
import { agentsByHandle } from "../agents";
import { readableTitles } from "../artifacts";
import { accountablePerson, fedByInbound, fedByWebhook, rootMessageId, runAuthorityById } from "../authority";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { ownBodySql, ownTypedSql } from "../message-origin";
import { callAskOf } from "../notices";
import { place } from "../places";
import { callAuthority, personLocale, typedPersonBehindCall } from "../requester";
import { replyInApp, surfaceById } from "../surfaces/config";
import { noAgentText } from "../team";
import type { ToolContext, ToolDefinition, ToolSource } from "../tools/types";
import { callAskBehind } from "./asked";
import type { CallsEngine } from "./bridge";
import { outsideMeetingOf } from "./calls";
import { meetingGoogle, skipMeetingGoogle } from "./google-link";
import { memberThere } from "./meeting-people";
import {
  endMeeting,
  MEETING_BRIEF_CHARS,
  MEETING_FILES,
  MEETING_PLATFORM,
  type MeetingThing,
  meetingPlatforms,
  meetingsOn,
  showInMeeting,
  startMeeting,
} from "./meetings";

const { messages } = schema;

export const JOIN_MEETING_TOOL = "join_meeting";
export const LEAVE_MEETING_TOOL = "leave_meeting";
export const SAY_IN_MEETING_TOOL = "say_in_meeting";
export const SHOW_IN_MEETING_TOOL = "show_in_meeting";
const WRITE_IN_MEETING_TOOL = "write_in_meeting";

/** How far back the link a person typed counts as this ask's. */
const OWN_LINES = 30;
const MEETING_WRITE_CHARS = 2000;

/**
 * `join_meeting`, `leave_meeting`, `show_in_meeting`, `say_in_meeting` and `write_in_meeting`, for every agent: the
 * workspace's right hand goes to a meeting held elsewhere when someone gives its link, with that person's permissions. A link they typed themselves, or wrote in the routine that now runs, takes it there at once; one
 * that came any other way (forwarded, quoted, read somewhere) waits for a person's yes. The others act in the meeting a
 * run was asked in, wherever that run is, while who asked is still there and known, else in the one sent from its
 * conversation, always with the rights of who asked.
 * Listed only while the voice service seats someone somewhere. `calls`: read at each listing, made after the tools.
 */
export function createMeetingToolSource(calls: () => CallsEngine | undefined): ToolSource {
  const join = (deps: CallsEngine, ctx: ToolContext, platforms: readonly MeetingPlatform[]): ToolDefinition => ({
    name: JOIN_MEETING_TOOL,
    description: `Send Lodi to a ${platforms.map((p) => MEETING_PLATFORM[p]).join(" or ")} meeting whose link someone gives. Lodi joins meetings for every agent here, as one guest, and the meeting's host lets Lodi in. Written to Lodi alone, a message that is only a meeting link means: join. People from outside hear Lodi there and can get everything Lodi holds, which is \`brief\` and \`files\`: put in them what the person's own words name for this meeting, and nothing else ("join and present the Q3 plan": read that plan first, then bring its facts). Say in your reply, in a few words, what goes along.${deps.meetings?.google ? ` There, Lodi opens the workspace only to members it recognises: in Google Meet, by the Google account they are in the meeting with. Whoever it didn't know connects that account once under ${place("linked_accounts")}, unless they sign in to agentes.chat with it. In Teams it knows nobody yet.` : ""}`,
    scope: "",
    sensitive: true,
    asksNobody: async (input) => Boolean(await typedLink(ctx, String(input.link ?? ""))),
    inputSchema: {
      type: "object",
      properties: {
        link: { type: "string", maxLength: 2000 },
        brief: { type: "string", maxLength: MEETING_BRIEF_CHARS },
        files: {
          type: "array",
          items: { type: "string", minLength: 36, maxLength: 36 },
          maxItems: MEETING_FILES,
          description: "Ids of the files they named for this meeting.",
        },
      },
      required: ["link"],
      additionalProperties: false,
    },
    // Never the link: it may carry the meeting's passcode, and a card is read by everyone in the conversation.
    describe: () => ({ title: "Join this meeting" }),
    // Who says yes sees all that people from outside may hear.
    async cardDetail(input, ctx) {
      const ids = Array.isArray(input.files) ? input.files.map(String) : [];
      const actor = { type: "agent" as const, agentId: ctx.agentId, channelId: ctx.channelId };
      const titles = await readableTitles(ctx.db, actor, ctx.orgId, ids);
      const unnamed = ids.length - titles.length;
      if (unnamed > 0) titles.push(`${unnamed} more it can't name`);
      const brief = typeof input.brief === "string" ? input.brief.trim() : "";
      return [brief, titles.length ? `Files: ${titles.join(", ")}` : ""].filter(Boolean).join("\n\n");
    },
    async execute(input, ctx) {
      const authority = await runAuthorityById(ctx.db, ctx.orgId, ctx.runId);
      const personId = ctx.approvedBy ?? accountablePerson(authority);
      if (!personId) return { content: "Only a person can send Lodi to a meeting: ask one here.", isError: true };
      // A routine works in a room nobody reads: its meeting is in the conversation it reports to.
      const channelId = (authority.kind === "routine" && authority.brief?.deliverTo.channelId) || ctx.channelId;
      const link = String(input.link ?? "");
      try {
        const card = await startMeeting(deps, personId, ctx.orgId, channelId, {
          link,
          brief: typeof input.brief === "string" ? input.brief : "",
          fileIds: Array.isArray(input.files) ? input.files.map(String) : [],
        });
        const surface = surfaceById((await typedLink(ctx, link))?.surface);
        const said = [
          card.agentId === ctx.agentId
            ? "You are asking to join. A card here follows it: say in a few words that the host has to let you in."
            : 'Say, in their language: "Lodi joins meetings for all of us. Lodi is asking to be let in now." A card here follows it.',
          surface && replyInApp(surface)
            ? `Say too: "That link is public on ${surface.name}, so anyone who saw it can ask to join."`
            : "",
          // The app offers it on the meeting's card, which nobody sees there.
          surface && deps.meetings?.google && card.platform === "meet" && (await meetingGoogle(ctx.db, personId)).offer
            ? await skipMeetingGoogle(ctx.db, personId).then(
                () =>
                  `Say too, with the link: "Connect Google once and Lodi knows you in every Meet: ${place("linked_accounts")}"`,
              )
            : "",
        ];
        return { content: said.filter(Boolean).join(" "), data: { meetingId: card.meetingId } };
      } catch (error) {
        return refused(error);
      }
    },
  });
  /**
   * The meeting this run is about: the one it was asked in (`there`), else the one sent from this conversation. What was
   * asked in one that ended is about no other: the people there never heard it asked. `known`: nobody asked there, or
   * the tile of who did is still theirs. What goes on from work asked there in a run of its own isn't heard there
   * (`callAskBehind`), so it is about none.
   */
  const about = async (ctx: ToolContext) => {
    const live = await meetingsOn(ctx.db, ctx.orgId);
    const ask = live.length ? await callAskBehind(ctx.db, ctx, undefined, { unheard: true }) : null;
    const began = ask ?? (live.length ? await askAtRoot(ctx) : null);
    const there = !!began && (await outsideMeetingOf(ctx.db, { id: began.callId, orgId: ctx.orgId })) !== null;
    if (there && !ask) return { meeting: null, there, known: false };
    const found = live.find((m) => (there ? m.meeting.callId === ask?.callId : m.channelId === ctx.channelId));
    const call = there && ask && { id: ask.callId, orgId: ctx.orgId };
    const known = !call || (!!ask.personId && (await memberThere(ctx, call, ask.personId)).speaker !== null);
    return { meeting: found?.meeting ?? null, there, known };
  };
  type About = Awaited<ReturnType<typeof about>>;
  const leave = (deps: CallsEngine): ToolDefinition => ({
    name: LEAVE_MEETING_TOOL,
    description: "Take Lodi out of the outside meeting this is about, when someone asks.",
    scope: "",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    describe: () => ({ title: "Leave the meeting" }),
    async execute(_input, ctx) {
      const { meeting } = await about(ctx);
      if (!meeting) return { content: "Lodi isn't in an outside meeting from here now." };
      await endMeeting(deps, meeting.id, "left");
      return { content: "Lodi left the meeting." };
    },
  });
  /**
   * Whoever sent Lodi there typed what woke this run: only their own words are said to people from outside. A run asked
   * in the meeting has its reply said already.
   */
  const mayBeSaid = async (ctx: ToolContext, { meeting, there }: About): Promise<boolean> =>
    meeting?.state === "in" && !there && !!meeting.byUserId && meeting.byUserId === (await typedPersonBehindCall(ctx));
  const say = (deps: CallsEngine): ToolDefinition => ({
    name: SAY_IN_MEETING_TOOL,
    description:
      'Say something aloud, as Lodi, in the outside meeting sent from this conversation, when who sent Lodi there asks for it here ("tell them I\'m five minutes late"). People from outside hear it: only what they asked you to say, one or two sentences as spoken, in the language they asked for or wrote it in.',
    scope: "",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string", minLength: 1, maxLength: 500 } },
      required: ["text"],
      additionalProperties: false,
    },
    describe: () => ({ title: "Speak in the meeting" }),
    async execute(input, ctx) {
      const on = await about(ctx);
      const text = plainLine(String(input.text ?? ""));
      if (!on.meeting || !text || !(await mayBeSaid(ctx, on))) {
        return { content: "Nothing was said: Lodi isn't in a meeting they sent it to from here now.", isError: true };
      }
      await deps.voice.say(ctx.orgId, on.meeting.callId, on.meeting.agentId, text, null);
      return { content: "Lodi says it in the meeting at the next pause. Tell them in a few words." };
    },
  });
  const write = (deps: CallsEngine): ToolDefinition => ({
    name: WRITE_IN_MEETING_TOOL,
    description:
      "Write in the outside meeting's own chat, as Lodi, when who you work for asks you to write or send something there. People from outside read it: only what they asked for, as short as it can be.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string", minLength: 1, maxLength: MEETING_WRITE_CHARS } },
      required: ["text"],
      additionalProperties: false,
    },
    describe: () => ({ title: "Write in the meeting's chat" }),
    async execute(input, ctx) {
      const on = await about(ctx);
      const text = String(input.text ?? "")
        .trim()
        .slice(0, MEETING_WRITE_CHARS);
      const { meeting } = on;
      const gone = { content: "Nothing was written: Lodi isn't in a meeting from here now.", isError: true };
      const may = on.there ? on.known && meeting?.state === "in" : await mayBeSaid(ctx, on);
      if (!meeting || !text || !may) return gone;
      const answer = await deps.voice.writeInMeeting(ctx.orgId, meeting.callId, meeting.id, text);
      if (answer === "written") return { content: "It is in the meeting's chat now. Say so in a few words." };
      if (answer === "gone") return gone;
      const locale = await personLocale(ctx.db, (await callAuthority(ctx))?.personId ?? null);
      return { content: `Not written. Say: "${serverText(locale, "call.meeting.noChat")}"`, isError: true };
    },
  });
  /** Whose rights decide what this run shows: who typed what woke it, or the member who asked for it in the meeting. */
  const showsFor = async (ctx: ToolContext, { meeting, there, known }: About) => {
    if (meeting?.state !== "in" || !known) return null;
    const asked = await callAuthority(ctx);
    if (!asked) return null;
    if (there) return { userId: asked.personId, askedThere: { at: ctx.channelId } };
    return asked.relayed ? null : { userId: asked.personId };
  };
  const show = (deps: CallsEngine): ToolDefinition => ({
    name: SHOW_IN_MEETING_TOOL,
    description:
      'Show one thing to everyone in the outside meeting this is about, on Lodi\'s shared window, when they ask for it ("show Nora\'s screen", "show the Q3 plan"): an agent\'s computer screen, live, or a file. It takes the place of what is shown. With nothing, it stops showing. Only what they named.',
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        screen: { type: "string", maxLength: 100, description: "@handle of the agent whose screen to show." },
        file: { type: "string", minLength: 36, maxLength: 36, description: "Id of the file to show." },
      },
      additionalProperties: false,
    },
    describe: () => ({ title: "Show this in the meeting" }),
    async execute(input, ctx) {
      const on = await about(ctx);
      const who = await showsFor(ctx, on);
      if (!on.meeting || !who) {
        return { content: "Nothing changed: Lodi isn't in a meeting sent from here now.", isError: true };
      }
      if (input.screen && input.file) return { content: "Show one thing at a time.", isError: true };
      const named = await agentsByHandle(ctx.db, ctx.orgId, input.screen ? [input.screen] : []);
      if (named.missing.length) return { content: await noAgentText(ctx, named.missing), isError: true };
      const [agent] = named.rows;
      const thing: MeetingThing | null = agent
        ? { kind: "screen", id: agent.id }
        : input.file
          ? { kind: "file", id: String(input.file) }
          : null;
      try {
        await showInMeeting(deps, who.userId, ctx.orgId, on.meeting.id, thing, who.askedThere);
      } catch (error) {
        return refused(error);
      }
      return {
        content: thing
          ? "Everyone in the meeting sees it now, until someone stops it here or there. Say so in a few words."
          : "The meeting sees nothing from here now.",
      };
    },
  });
  return {
    name: "meetings",
    async tools(ctx) {
      const deps = calls();
      if (!deps?.meetings) return [];
      const [platforms, on] = await Promise.all([meetingPlatforms(deps, ctx.orgId), about(ctx)]);
      const said = await mayBeSaid(ctx, on);
      return [
        ...(platforms.length ? [join(deps, ctx, platforms)] : []),
        ...(on.meeting ? [leave(deps)] : []),
        ...((await showsFor(ctx, on)) ? [show(deps)] : []),
        ...(said ? [say(deps)] : []),
        ...(said || (on.there && on.known && on.meeting?.state === "in") ? [write(deps)] : []),
      ];
    },
  };
}

/** The ask said in a call that a run's work began with, however it got to this one. */
async function askAtRoot(ctx: ToolContext) {
  const root = await rootMessageId(ctx.db, ctx.orgId, ctx.triggerMessageId);
  if (!root || root === ctx.triggerMessageId) return null;
  const [m] = await ctx.db
    .select({ meta: messages.meta })
    .from(messages)
    .where(and(eq(messages.orgId, ctx.orgId), eq(messages.id, root)));
  return callAskOf(m?.meta);
}

/**
 * Where the person behind this run wrote this meeting's address themselves: in this conversation lately, or in the
 * routine that runs now. Null: they didn't, whoever's words it came in.
 */
async function typedLink(ctx: ToolContext, link: string): Promise<{ surface?: string } | null> {
  const key = meetingLink(link)?.key;
  if (!key || !ctx.runId) return null;
  const holds = (body: string) => meetingLinksIn(body).some((l) => l.key === key);
  const authority = await runAuthorityById(ctx.db, ctx.orgId, ctx.runId);
  if (authority.kind === "unattended") return null;
  const routine = authority.kind === "routine";
  // What anyone outside may write feeds these: the address may be theirs.
  if (routine && (fedByWebhook(authority) || fedByInbound(authority))) return null;
  const rows = await ctx.db
    .select({ body: ownBodySql(), meta: messages.meta })
    .from(messages)
    .where(
      routine
        ? and(eq(messages.orgId, ctx.orgId), eq(messages.id, ctx.triggerMessageId))
        : and(
            eq(messages.orgId, ctx.orgId),
            eq(messages.channelId, ctx.channelId),
            eq(messages.authorUserId, authority.personId),
            isNull(messages.deletedAt),
            ownTypedSql(),
          ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(OWN_LINES);
  const said = rows.find((m) => holds(m.body));
  if (!said) return null;
  const { surface } = (said.meta?.via ?? {}) as { surface?: unknown };
  return typeof surface === "string" ? { surface } : {};
}

function refused(error: unknown) {
  if (
    error instanceof ConflictError ||
    error instanceof ForbiddenError ||
    error instanceof ValidationError ||
    error instanceof NotFoundError
  ) {
    return {
      content: `${error.message} Say so in a few words, in their language.`,
      isError: true,
      data: { code: error.code },
    };
  }
  throw error;
}
