import type { CallAgentAi } from "@agenteschat/client";
import { callAiFor, callAiShort, callAiSilent } from "@agenteschat/client/lib/call-ai";
import { isHandMark, recapAiOf, sameSpeaker } from "@agenteschat/client/lib/call-card";
import { parseFaceEvent } from "@agenteschat/client/lib/call-faces";
import { capTiles, raisedHands } from "@agenteschat/client/lib/call-grid";
import { agentKeepsCallAwake } from "@agenteschat/client/lib/call-idle";
import { activityOf, type CallMarks, isAtWork, marksOf, NO_MARKS } from "@agenteschat/client/lib/call-room";
import { type CallSeatState, type CallSeats, callSeats, seatedIn } from "@agenteschat/client/lib/call-seat";
import { workAuraColors } from "@agenteschat/ui/agent/aura";
import { type AgentColorName, gradientOf } from "@agenteschat/ui/agent/engine";
import { isCameraReaction } from "@agenteschat/ui/camera/catalog";
import { callOffices, type OfficeView, officeWalks, type Walk } from "@agenteschat/ui/camera/office";
import type { RippleMode } from "@agenteschat/ui/sky/ripples";
import type { TFunction } from "i18next";
import type { Gaze } from "@/agent/AgentAvatar";
import { videoClock } from "../files/logic";
import type { RingHeard } from "./rings";
import type {
  AgentRoomState,
  CallMediaList,
  CallParticipant,
  CallRecapCard,
  CallTrack,
  CallView,
  Caption,
  FaceEvent,
  Layer,
  RecapOwner,
  TranscriptItem,
  VoiceOption,
} from "./types";

/**
 * The phone's call decisions as values (ADR 0297): who is on screen and how, when a lone person is asked "Still here?",
 * when a call rings here, what a recap card holds. The screens only draw what these answer.
 */

/** A lone person silent this long sees "Still here?" with a soft sound. */
export const IDLE_PROMPT_MS = 4 * 60_000;
/** The kind of the notification that asks it with the app away. */
export const STILL_HERE_KIND = "call_still_here";
/** And leaves the call at this. The server ends it soon after on its own. */
export const IDLE_LEAVE_MS = 5 * 60_000;
/** The server hears this device's activity at most this often. */
export const ACTIVITY_EVERY_MS = 30_000;

export const personIdentity = (userId: string) => `u:${userId}`;
export const agentIdentity = (agentId: string) => `a:${agentId}`;

/** A room identity (`u:<userId>`, `a:<agentId>`) as who it is; null for anything else. */
export function identityOf(identity: string): { kind: "person" | "agent"; id: string } | null {
  const m = /^([ua]):(.+)$/.exec(identity);
  if (!m?.[2]) return null;
  return { kind: m[1] === "u" ? "person" : "agent", id: m[2] };
}

export type IdlePhase = "awake" | "prompt" | "leave";

/**
 * How long joining may take before it fails, with a way to try again: the server's answer, then from the microphone to
 * the media connected. The requests have no deadline of their own, and a network that lets no media through would
 * leave the person in a silent call.
 */
export const JOIN_LIMIT_MS = 30_000;

/**
 * How this phone's call ended. `moved`: the person joined from another device, which took the seat; `lost`: it couldn't
 * reconnect, and nobody was there to try again.
 */
export type CallEnd = "left" | "idle" | "ended" | "failed" | "moved" | "removed" | "lost";

/** What the app's page and the one over the lock screen say of it, where the call's state stood. */
export const CALL_END_WORDS = {
  left: "mobile.phoneCall.endedTitle",
  ended: "mobile.phoneCall.endedTitle",
  idle: "mobile.phoneCall.endedIdle",
  moved: "mobile.phoneCall.movedText",
  removed: "mobile.phoneCall.endedRemoved",
  failed: "mobile.phoneCall.failedTitle",
  lost: "call.drop.lost",
} as const satisfies Record<CallEnd, string>;

/** Whether ending tells the server: not when it ended the call, nor when the person's other device has the seat now. */
export const endTellsServer = (end: CallEnd) => end !== "ended" && end !== "moved" && end !== "removed";

/**
 * Where a quiet call stands for this device. Only a lone person (any number of agents) is asked: two or more people stay
 * connected in silence.
 */
export function idlePhase(people: number, lastActiveAt: number, now: number): IdlePhase {
  if (people !== 1) return "awake";
  const quiet = now - lastActiveAt;
  if (quiet >= IDLE_LEAVE_MS) return "leave";
  return quiet >= IDLE_PROMPT_MS ? "prompt" : "awake";
}

/** Whether this device's speech or tap is worth telling the server now (at most once per 30 s). */
export const activityDue = (lastPostedAt: number | null, now: number) =>
  lastPostedAt === null || now - lastPostedAt >= ACTIVITY_EVERY_MS;

/** Someone in the call's room, as the media server sees them now. */
export interface RoomMember {
  identity: string;
  speaking: boolean;
  mic: boolean;
  camera: boolean;
  /** An agent's slow state (`state`, `voice`), set by the voice service. */
  attributes: Readonly<Record<string, string>>;
  /** A raised hand, an agent quieted or showing its screen. */
  marks: CallMarks;
  /** A person sharing their screen. */
  screen?: boolean;
  /** A person whose voice stopped coming: their connection dropped, and is coming back or leaving. */
  reconnecting?: boolean;
}

/** `ai`: an agent whose AI can't answer this person now (`Tile.ai` says why). */
export type TileChip = "ai" | "thinking" | "working" | "ringing" | "connecting" | "sharing" | "reconnecting";

/** Being called, or on their way in: on screen, and not in the call yet. */
export const tileWaits = (tile: Pick<Tile, "chip">) => tile.chip === "ringing" || tile.chip === "connecting";

/**
 * Where the call's clock counts from (ms since the epoch): this phone's own connection, or the pick-up of a call it
 * placed, which comes later.
 */
export const clockStart = (line: Pick<CallSeats, "since">, joinedAt: number): number =>
  Math.max(joinedAt, line.since ? Date.parse(line.since) : 0);

/** Whom a call's one line is about now: someone else who speaks, or else an agent that thinks of its answer. */
export function onTheFloor(
  members: readonly RoomMember[],
  me: string,
): { kind: "person" | "agent"; id: string; does: "speaking" | "thinking" } | null {
  const others = members.filter((m) => m.identity !== me);
  const speaks = others.find((m) => m.speaking);
  const on = speaks ?? others.find((m) => activityOf(m.attributes.state) === "thinking");
  const who = on && identityOf(on.identity);
  return who ? { ...who, does: speaks ? "speaking" : "thinking" } : null;
}

/** Who the room has, for `callSeats`; null until it says. */
export const roomIdentities = (room: readonly RoomMember[]): ReadonlySet<string> | null =>
  room.length === 0 ? null : new Set(room.map((m) => m.identity));

export interface Tile {
  identity: string;
  kind: "person" | "agent";
  id: string;
  me: boolean;
  /** What the tile says under the name: an agent's state, someone being called or on their way in. */
  chip: TileChip | null;
  /** Why an agent's AI can't answer this person now, with the chip `ai`. */
  ai: CallAgentAi | null;
  speaking: boolean;
  /** A person with their microphone off. */
  muted: boolean;
  camera: boolean;
  /** An agent on its camera (on unless someone turned it off), and the room it changed to in this call, if any. */
  agentCamera: boolean;
  scene: string | null;
  /** An agent whose voice time for the month is used up: it still listens and answers in the chat. */
  capped: boolean;
  /** A raised hand: when it went up (ms), null while down. */
  hand: number | null;
  /** Someone else on a weak connection (mine has a notice of its own). */
  weak: boolean;
  /** An agent someone stopped from speaking: it still listens and answers in the chat. */
  quiet: boolean;
  /** An agent thinking or on a longer job from the call: its face wears its aura. */
  atWork: boolean;
  /** Showing a screen in the call: an agent its computer's (a tap opens it), a person theirs. */
  screen: boolean;
  /** Someone asked for that screen, or shares their own: it goes before one an agent's work opened by itself. */
  screenAsked: boolean;
  /** Who is in control of that computer from the call, if anyone. */
  controlledBy: string | null;
  /** Someone brought into a direct call without being in its conversation. */
  guest: boolean;
  /** An agent's office group from the server: with others of it on office rooms, they share an office on camera. */
  office: string | null;
}

/** The marks beside a tile's name, as on the web's tile: microphone off, a weak connection, and a camera that is on (an agent's drawn one too). */
export function nameMarks(tile: Tile): { micOff: boolean; weak: boolean; cameraOn: boolean } {
  return {
    weak: tile.weak,
    // Out of voice time keeps its own mark.
    micOff: tile.muted || tile.quiet || (callAiSilent(tile.ai) && !tile.speaking && !tile.capped),
    cameraOn: tile.camera || tile.agentCamera,
  };
}

/**
 * What a tile says under the name: who is in control of the agent's computer, why its AI can't answer, else its state,
 * someone being called, connecting or reconnecting. `viewer`: this phone's own identity in the call.
 */
export function chipText(
  t: TFunction,
  tile: Pick<Tile, "kind" | "chip" | "ai" | "controlledBy">,
  viewer: string,
  personOf: (id: string) => string | undefined,
  locale?: string,
): string | null {
  const by = tile.controlledBy;
  if (by) {
    if (personIdentity(by) === viewer) return t("browser.live.inControl");
    return t("desktop.sub.hidden", { person: personOf(by) || t("channel.unknownPerson") });
  }
  if (!tile.chip) return null;
  if (tile.chip === "ai") return tile.ai && callAiShort(t, tile.ai, locale);
  if (tile.chip === "ringing" || tile.chip === "connecting" || tile.chip === "reconnecting")
    return t(`call.${tile.chip}`);
  if (tile.chip === "sharing" && tile.kind === "person") return t("call.roster.screen");
  return t(`mobile.phoneCall.chip.${tile.chip}`);
}

/** What an agent's tile sky draws (`RippleSky`): rings while it speaks, motes while it thinks, the field alone while it isn't there. */
export function rippleModeOf(tile: Tile): RippleMode {
  if (tile.speaking) return "speaking";
  if (tile.chip === "thinking" || tile.chip === "working") return "thinking";
  return tileWaits(tile) || tile.chip === "reconnecting" ? "quiet" : "listening";
}

/** Speaking shows as the ring and listening is the rest state: only what the face can't say gets a chip. */
function agentChip(member: RoomMember | undefined, ai: CallAgentAi | null): TileChip | null {
  if (!member) return null;
  if (ai) return "ai";
  const state = activityOf(member.attributes.state);
  if (member.speaking || state === "speaking") return null;
  if (state === "thinking" || state === "working") return state;
  if (member.marks.screen) return "sharing";
  return null;
}

/** A person in the call with their connection down or their screen shared. */
function personChip(member: RoomMember | undefined, me: boolean): TileChip | null {
  if (me || !member) return null;
  if (member.reconnecting) return "reconnecting";
  return member.screen ? "sharing" : null;
}

/**
 * The call's tiles: the server's roster (who is called, an agent's voice) met with the room's (who is connected,
 * speaking, on camera). Everyone in the room shows, and so do agents and people being called, as nothing but that; who
 * left, declined or missed it does not. In the server's order, so tiles keep their places as states change.
 */
export function tilesOf(call: CallView | undefined, room: readonly RoomMember[], meId: string): Tile[] {
  const byIdentity = new Map(room.map((m) => [m.identity, m]));
  const { seats } = callSeats(call, roomIdentities(room), meId);
  const seen = new Set<string>();
  const tiles: Tile[] = [];
  const add = (kind: "person" | "agent", id: string, p: CallParticipant | undefined) => {
    const identity = kind === "agent" ? agentIdentity(id) : personIdentity(id);
    if (seen.has(identity)) return;
    const me = kind === "person" && id === meId;
    const seat: CallSeatState = me ? "in" : (seats.get(identity) ?? "in");
    const called = seat === "calling" ? "ringing" : seat === "connecting" ? "connecting" : null;
    // In the room before they hear, they still look like anyone being called.
    const member = called ? undefined : byIdentity.get(identity);
    // Until this phone hears the room, the server's word is all there is.
    if (kind === "person" && room.length > 0 && !member && !me && !called) return;
    seen.add(identity);
    const voice = member?.attributes.voice ?? p?.voice ?? null;
    const ai = kind === "agent" && member && seat !== "back" ? callAiFor(p?.ai, meId) : null;
    const screen = Boolean(kind === "agent" ? member?.marks.screen : member?.screen);
    tiles.push({
      identity,
      kind,
      id,
      me,
      chip:
        called ??
        (seat === "back" ? "reconnecting" : kind === "agent" ? agentChip(member, ai) : personChip(member, me)),
      ai,
      speaking: Boolean(member?.speaking),
      muted: kind === "person" && Boolean(member) && !member?.mic,
      camera: kind === "person" && Boolean(member?.camera),
      agentCamera: kind === "agent" && Boolean(member?.marks.camera),
      scene: kind === "agent" ? (member?.marks.scene ?? null) : null,
      capped: kind === "agent" && voice === "capped",
      hand: member?.marks.hand ?? null,
      weak: kind === "person" && !me && Boolean(member?.marks.weak) && !member?.reconnecting,
      quiet: kind === "agent" && Boolean(member?.marks.quiet),
      atWork:
        kind === "agent" &&
        seat === "in" &&
        Boolean(member) &&
        !callAiSilent(ai) &&
        isAtWork(activityOf(member?.attributes.state)),
      screen,
      screenAsked: screen && (kind === "person" || p?.screenAsked === true),
      controlledBy: (member?.marks.screen && p?.controlledBy) || null,
      guest: kind === "person" && p?.guest === true,
      office: kind === "agent" ? (p?.office ?? null) : null,
    });
  };
  for (const p of call?.participants ?? []) {
    if (inCall(p) || p.state === "ringing") add(p.kind, p.id, p);
  }
  for (const m of room) {
    const who = identityOf(m.identity);
    if (who) add(who.kind, who.id, undefined);
  }
  return tiles;
}

/**
 * Whether a client's `calls` are the phone's own shape (the picture worlds' fakes): the shared client's name some
 * routes differently (`inviteAgent`, `voicePreviewUrl`) and have no `setAgentVoice`, so they never stand in.
 */
export const phoneCallsShape = (calls: unknown): boolean =>
  typeof (calls as { addAgent?: unknown } | null | undefined)?.addAgent === "function";

export type TileAction = "why" | "hand" | "quiet" | "camera" | "screen" | "mute" | "silence" | "profile" | "remove";

/**
 * What a tile's long press offers, as the web's ⋯ (in its order): my own hand on mine; why an agent's AI can't answer (a
 * tile showing its screen opens that on a tap); an agent I may talk to stopped
 * from speaking (or let speak), its camera off or on for everyone (once it is in), the screen it shows off for everyone,
 * muted for me, its profile and out of the call; a person muted for me, and for owners and admins their microphone off
 * for everyone (while it is on) and out of the call (the phone has no person's profile to open). In a direct call its
 * people take out a guest too, and a guest (`may.guest`: I am one) takes out nobody of theirs.
 */
export function tileActions(
  tile: Pick<Tile, "kind" | "me" | "muted" | "chip" | "screen" | "guest">,
  may: { talk: boolean; manage: boolean; guest: boolean },
): TileAction[] {
  if (tile.me) return ["hand"];
  if (tile.kind === "agent") {
    const why: TileAction[] = tile.chip === "ai" ? ["why"] : [];
    const shown: TileAction[] = [
      ...(tileWaits(tile) || tile.chip === "reconnecting" ? [] : (["camera"] as const)),
      ...(tile.screen ? (["screen"] as const) : []),
    ];
    return may.talk
      ? [...why, "quiet", ...shown, "silence", "profile", ...(may.guest ? [] : (["remove"] as const))]
      : [...why, ...shown, "silence", "profile"];
  }
  if (!may.manage) return tile.guest && !may.guest ? ["silence", "remove"] : ["silence"];
  return tile.muted ? ["silence", "remove"] : ["mute", "silence", "remove"];
}

/** People connected to the room (agents never count toward "alone"). */
export const peopleIn = (room: readonly RoomMember[]) => room.filter((m) => m.identity.startsWith("u:")).length;

/** An agent in the room speaking, thinking or at work for the call: as good as this person's own activity for idle. */
export const agentsBusy = (room: readonly RoomMember[]) =>
  room.some(
    (m) =>
      identityOf(m.identity)?.kind === "agent" &&
      agentKeepsCallAwake({ activity: activityOf(m.attributes.state), speaking: m.speaking }),
  );

/**
 * Whose screen takes the main place, from who shares in the order they started (`screenOrder`): the newest one someone
 * asked for, else the newest.
 */
export function mainScreen(order: readonly string[], tiles: readonly Tile[]): Tile | null {
  const sharing = order.flatMap((who) => tiles.find((x) => x.identity === who && x.screen) ?? []);
  return sharing.findLast((x) => x.screenAsked) ?? sharing.at(-1) ?? null;
}

/**
 * The screens the stage draws: the one in the main place, and one on its way there. A person's takes it at once; an
 * agent's only once its picture is up (`live`), opening out of sight until then, with whatever had the place before.
 */
export function stageScreens(
  order: readonly string[],
  tiles: readonly Tile[],
  live: readonly string[],
): { main: Tile | null; opening: Tile | null } {
  const next = mainScreen(order, tiles);
  const main = mainScreen(
    order.filter((who) => identityOf(who)?.kind === "person" || live.includes(who)),
    tiles,
  );
  return { main, opening: next === main ? null : next };
}

/** A phone's stage shows this many tiles at most: past it, the last place is a "+N" tile that opens who is in it. */
export const STAGE_CAP = 6;

/** The tiles a phone's stage shows: every one up to the cap; past it raised hands first, then whoever speaks. */
export function stageTiles(tiles: readonly Tile[]): { shown: Tile[]; more: Tile[] } {
  if (tiles.length <= STAGE_CAP) return { shown: [...tiles], more: [] };
  const rest = tiles.filter((x) => x.hand === null);
  return capTiles(
    [...raisedHands(tiles), ...rest.filter((x) => x.speaking), ...rest.filter((x) => !x.speaking)],
    STAGE_CAP,
  );
}

/** This call rings on this device: it is live and the server still has this person ringing. */
export function ringsHere(call: CallView | undefined, meId: string): boolean {
  if (call?.state !== "live") return false;
  return call.participants.some((p) => p.kind === "person" && p.id === meId && p.state === "ringing");
}

/** In the call, or handed a join and on the way in (a caller is joining until their media arrives). */
export const inCall = (p: Pick<CallParticipant, "state">) => p.state === "in" || p.state === "joining";

/** Who calls: the first one in the call who isn't this person (a person or an agent). */
export function callerOf(call: CallView | undefined, meId: string): CallParticipant | null {
  return call?.participants.find((p) => inCall(p) && !(p.kind === "person" && p.id === meId)) ?? null;
}

/** Faces the strip over the composer shows before "+N", as the web's call bar. */
export const STRIP_FACES = 5;

/** Who is in a live call, as the strip over the composer shows them: the first faces, and how many more. */
export function stripFaces(
  call: CallView,
  meId: string,
): { shown: { kind: "person" | "agent"; id: string }[]; more: number } {
  const all = seatedIn(call, meId).map(({ kind, id }) => ({ kind, id }));
  return { shown: all.slice(0, STRIP_FACES), more: Math.max(0, all.length - STRIP_FACES) };
}

/** I am in this call from another device (a computer, another phone): this phone isn't in it. */
export const inElsewhere = (call: CallView, meId: string, hereCallId: string | null) =>
  call.id !== hereCallId && call.participants.some((p) => p.kind === "person" && p.id === meId && inCall(p));

/**
 * The home's live calls: the ones I'm in on another device first, then the other channels' calls with someone in; never
 * this phone's, nor a DM's I'm not in (it rang me), nor an outside meeting, which nobody joins. A DM's I am a guest in
 * stays: its conversation is on no list of mine, so this is the way back in.
 */
export const HOME_CALLS = 3;
export function homeCalls(
  calls: readonly CallView[] | undefined,
  meId: string,
  hereCallId: string | null,
): { call: CallView; elsewhere: boolean }[] {
  const live = (calls ?? []).filter(
    (c) => c.state === "live" && !c.meetingId && c.id !== hereCallId && c.participants.some(inCall),
  );
  return live
    .map((call) => ({ call, elsewhere: inElsewhere(call, meId, hereCallId) }))
    .filter((c) => c.elsewhere || c.call.kind !== "dm" || c.call.guest)
    .sort((a, b) => Number(b.elsewhere) - Number(a.elsewhere))
    .slice(0, HOME_CALLS);
}

/** The live call in a conversation, if any. */
export const liveCallIn = (calls: readonly CallView[] | undefined, channelId: string) =>
  calls?.find((c) => c.channelId === channelId && c.state === "live") ?? null;

/** The ring a call itself tells of, for this person (`ringsHere`): no name of its own, nor an end. */
export function ringOfCall(call: CallView, orgId: string, meId: string): RingHeard {
  const caller = callerOf(call, meId);
  return {
    callId: call.id,
    orgId,
    orgName: "",
    ...(call.guest ? {} : { channelId: call.channelId }),
    kind: call.kind,
    from: caller && { kind: caller.kind, id: caller.id, name: "", image: null },
  };
}

/** The first day of the next month (UTC), when a workspace's voice time comes back. */
export function voiceBackOn(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

/**
 * The voices as the picker names them: their word, and a number when two share one ("Warm", "Warm 2"), in the
 * service's order.
 */
export function voiceLabels(voices: readonly VoiceOption[]): { id: string; word: string; nth: number | null }[] {
  const counts = new Map<string, number>();
  return voices.map((v) => {
    const n = (counts.get(v.word) ?? 0) + 1;
    counts.set(v.word, n);
    return { id: v.id, word: v.word, nth: n > 1 ? n : null };
  });
}

export const VOICE_WORDS = [
  "clear",
  "warm",
  "bright",
  "soft",
  "steady",
  "calm",
  "crisp",
  "deep",
  "light",
  "lively",
  "gentle",
  "bold",
] as const;
export type VoiceWord = (typeof VOICE_WORDS)[number];
export const isVoiceWord = (word: string): word is VoiceWord => (VOICE_WORDS as readonly string[]).includes(word);

/** The preview's language: the person's, among the three the voices speak, else English. */
export function previewLang(locale: string): "en" | "pt" | "es" {
  const base = locale.toLowerCase().slice(0, 2);
  return base === "pt" || base === "es" ? base : "en";
}

/** Where an agent looks on this phone: at the viewer ("you"), at someone else's tile ("aside"), or nowhere special. */
export function gazeOf(to: string | null, viewer: string, self: string): "you" | "aside" | undefined {
  if (!to || to === self) return undefined;
  return to === viewer ? "you" : "aside";
}

/** Where a face looks: at its raised hand, up and to its right as on the web, while it waits to speak. */
export function faceGaze(handUp: boolean, speaking: boolean, gaze: Gaze | undefined): Gaze | undefined {
  return handUp && !speaking ? "hand" : gaze;
}

/** A face event read from its JSON text; null for anything else. */
export function faceEventOf(text: string): FaceEvent | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object") return null;
  const e = v as Record<string, unknown>;
  if (e.k === "gaze" && (e.to === null || typeof e.to === "string")) return { k: "gaze", to: e.to };
  if (e.k === "nod" && typeof e.amp === "number") return { k: "nod", amp: e.amp };
  if (e.k === "speak" && (e.p === "pre" || e.p === "start" || e.p === "end")) return { k: "speak", p: e.p };
  if (e.k === "expr" && e.e === "happy" && typeof e.ms === "number") return { k: "expr", e: "happy", ms: e.ms };
  if (e.k === "react" && isCameraReaction(e.r)) return { k: "react", r: e.r };
  if (e.k === "walk") {
    const w = parseFaceEvent(e);
    return w?.k === "walk" ? w : null;
  }
  return null;
}

/** A caption read from its JSON text; null for anything else. */
export function captionOf(text: string): Caption | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object") return null;
  const c = v as Record<string, unknown>;
  if (typeof c.id !== "string" || typeof c.speaker !== "string" || typeof c.text !== "string") return null;
  return {
    id: c.id,
    speaker: c.speaker,
    text: c.text.slice(0, 500),
    final: c.final === true,
    lang: typeof c.lang === "string" ? c.lang : null,
  };
}

/** A call's running time as a clock: "4:07", "1:02:09". */
export const callClock = (ms: number) => videoClock(ms / 1000);

/** A dropped call's look on its tiles: the loader while it reconnects, a mark once it gave up, nothing otherwise. */
export const callDropOf = (status: string): "trying" | "lost" | undefined =>
  status === "reconnecting" ? "trying" : status === "lost" ? "lost" : undefined;

/**
 * What the call's page and its bar say instead of the clock: a call still joining, dropped, or waiting while the phone is
 * on another one never reads as one going on as usual. The words' key, or null for the clock.
 */
export const callDropWords = (
  status: string,
  onHold = false,
):
  | "mobile.phoneCall.otherCall"
  | "mobile.phoneCall.connecting"
  | "mobile.phoneCall.reconnecting"
  | "call.drop.lost"
  | null =>
  onHold
    ? "mobile.phoneCall.otherCall"
    : status === "connecting"
      ? "mobile.phoneCall.connecting"
      : status === "reconnecting"
        ? "mobile.phoneCall.reconnecting"
        : status === "lost"
          ? "call.drop.lost"
          : null;

/** Minutes a call lasted, at least one. */
export const callMinutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));

const str = (v: unknown, max = 4000): string | null => (typeof v === "string" ? v.slice(0, max) : null);
const owner = (v: unknown): RecapOwner | null => {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  return (o.kind === "person" || o.kind === "agent") && typeof o.id === "string" ? { kind: o.kind, id: o.id } : null;
};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** `meta.callRecap` of a message, checked; null when it has none or it isn't one. */
export function callRecapOf(meta: unknown): CallRecapCard | null {
  if (!meta || typeof meta !== "object") return null;
  const r = (meta as Record<string, unknown>).callRecap;
  if (!r || typeof r !== "object") return null;
  const c = r as Record<string, unknown>;
  const callId = str(c.callId, 100);
  if (c.v !== 1 || !callId) return null;
  return {
    v: 1,
    callId,
    title: str(c.title, 200) ?? "",
    startedAt: str(c.startedAt, 40) ?? "",
    endedAt: str(c.endedAt, 40) ?? "",
    durationMs: typeof c.durationMs === "number" ? c.durationMs : 0,
    participants: list(c.participants).flatMap((p) => {
      const o = owner(p);
      const name = p && typeof p === "object" ? str((p as Record<string, unknown>).name, 200) : null;
      return o ? [{ ...o, name: name ?? "" }] : [];
    }),
    actionItems: list(c.actionItems).flatMap((a) => {
      if (!a || typeof a !== "object") return [];
      const o = a as Record<string, unknown>;
      const id = str(o.id, 100);
      const text = str(o.text);
      if (!id || !text) return [];
      return [
        {
          id,
          text,
          owner: owner(o.owner),
          due: str(o.due, 40),
          taskNumber: typeof o.taskNumber === "number" ? o.taskNumber : null,
        },
      ];
    }),
    decisions: list(c.decisions).flatMap((d) => (typeof d === "string" && d ? [d] : [])),
    sections: list(c.sections).flatMap((s) => {
      if (!s || typeof s !== "object") return [];
      const o = s as Record<string, unknown>;
      const text = str(o.text);
      return text ? [{ title: str(o.title, 200) ?? "", text, atMs: typeof o.atMs === "number" ? o.atMs : null }] : [];
    }),
    words: typeof c.words === "number" ? c.words : 0,
    outsiders: list(c.outsiders).flatMap((p) => {
      const name = p && typeof p === "object" ? str((p as Record<string, unknown>).name, 200) : null;
      return name ? [{ name }] : [];
    }),
    state: c.state === "writing" || c.state === "tasks_made" || c.state === "failed" ? c.state : "posted",
    ...recapAiOf(c.ai),
    ...(c.outside === true ? { outside: true } : {}),
  };
}

/** "Make tasks" shows while the recap's items have none yet, and only when it has items. */
export const mayMakeTasks = (card: CallRecapCard) => card.state === "posted" && card.actionItems.length > 0;

/**
 * A tile's 2-wide edge: the speaker's own tone while speaking (an agent's colour, a person's ink), a raised hand's
 * tones while a hand is up (an agent's own, a person's amber, as on the web's tile), else the line.
 */
export function tileRing(
  speaking: boolean,
  hand: boolean,
  color: AgentColorName | undefined,
  dark: boolean,
  colors: { ink: string; line: string },
): string {
  if (speaking) return color ? gradientOf(color)[0] : colors.ink;
  if (!hand) return colors.line;
  const tones = workAuraColors(color ?? "amber", dark);
  return dark ? tones.mid : tones.glow;
}

/** The transcript's lines merged by speaker: one speaker's consecutive pieces read as one paragraph. */
export function transcriptParagraphs(items: readonly TranscriptItem[]): TranscriptItem[] {
  const out: TranscriptItem[] = [];
  for (const it of [...items].sort((a, b) => a.startMs - b.startMs)) {
    const last = out.at(-1);
    if (last && !isHandMark(last) && !isHandMark(it) && sameSpeaker(last, it) && it.startMs - last.endMs < 4000)
      out[out.length - 1] = { ...last, endMs: it.endMs, text: `${last.text} ${it.text}` };
    else out.push({ ...it });
  }
  return out;
}

/** A conversation offers a call: calls are on for the workspace, and it is a DM or a voice channel (never a thread). */
export const offersCall = (o: { available: boolean; thread: boolean; dm: boolean; voice: boolean }) =>
  o.available && !o.thread && (o.dm || o.voice);

/** A ringing call's notification answered from its Answer button: the call's screen answers it as it opens. */
export function answerHref(href: string | null, kind: string | undefined, action: string): string | null {
  return href && kind === "call_incoming" && action === "answer" ? `${href}?answer=1` : href;
}

/** How often the media connection's levels are read for who is speaking. */
export const LEVEL_EVERY_MS = 250;
/** A level above this is someone speaking (0..1, as the connection reports it). */
export const SPEAKING_LEVEL = 0.03;
/** Speaking holds this long after the last loud reading, so a breath doesn't flicker the ring. */
export const SPEAKING_HOLD_MS = 300;

/** The camera layer a tile asks for: a quarter for a small tile, half for a large one. */
export const videoLayerFor = (width: number): Layer => (width < 200 ? "q" : "h");

const TRACK_NAMES = new Set(["mic", "camera", "screen"]);
const LAYERS = new Set(["f", "h", "q"]);
const ACTIVITIES = new Set<string>(["listening", "addressed", "thinking", "working", "speaking"]);
const NO_ATTRIBUTES: Readonly<Record<string, string>> = {};
const OVER = new Set(["call.ended", "call.not_found"]);

/** A media request refused because the call is over. Being out of it (`call.not_in`) isn't: `sfu.ts` says what that is. */
export const callIsOver = (error: unknown) =>
  typeof (error as { code?: unknown } | null)?.code === "string" && OVER.has((error as { code: string }).code);

const trackOf = (v: unknown): CallTrack | null => {
  if (!v || typeof v !== "object") return null;
  const t = v as Record<string, unknown>;
  if (typeof t.identity !== "string" || typeof t.name !== "string" || !TRACK_NAMES.has(t.name)) return null;
  if (typeof t.gen !== "number") return null;
  const layers = Array.isArray(t.layers)
    ? t.layers.filter((l): l is Layer => typeof l === "string" && LAYERS.has(l))
    : [];
  return { identity: t.identity, name: t.name as CallTrack["name"], gen: t.gen, muted: t.muted === true, layers };
};

/** `call.media` for this call, from the person's own events (untrusted data): the call's media list, else null. */
export function callMediaListOf(event: unknown, callId: string): CallMediaList | null {
  if (!event || typeof event !== "object") return null;
  const e = event as Record<string, unknown>;
  if (e.type !== "call.media" || e.callId !== callId || !e.list || typeof e.list !== "object") return null;
  const l = e.list as Record<string, unknown>;
  if (typeof l.version !== "number" || !Array.isArray(l.members) || !Array.isArray(l.tracks)) return null;
  return {
    version: l.version,
    members: l.members.filter((m): m is string => typeof m === "string"),
    tracks: l.tracks.map(trackOf).filter((t): t is CallTrack => t !== null),
    ...(l.marks && typeof l.marks === "object" ? { marks: l.marks as CallMediaList["marks"] } : {}),
  };
}

/** What the call's room says, as the screens take it: faces and captions as their text, an agent's slow state. */
export type RoomSignal =
  | { from: string; kind: "face" | "captions"; text: string }
  | { from: string; kind: "activity"; activity: AgentRoomState };

/** `call.room` for this call (untrusted data): its events, an unknown one dropped. */
export function roomSignalsOf(event: unknown, callId: string): RoomSignal[] {
  if (!event || typeof event !== "object") return [];
  const e = event as Record<string, unknown>;
  if (e.type !== "call.room" || e.callId !== callId || !Array.isArray(e.events)) return [];
  const out: RoomSignal[] = [];
  for (const v of e.events) {
    if (!v || typeof v !== "object") continue;
    const r = v as Record<string, unknown>;
    if (typeof r.from !== "string") continue;
    if (r.kind === "face" && r.face && typeof r.face === "object")
      out.push({ from: r.from, kind: "face", text: JSON.stringify(r.face) });
    else if (r.kind === "caption" && r.caption && typeof r.caption === "object")
      out.push({ from: r.from, kind: "captions", text: JSON.stringify(r.caption) });
    else if (r.kind === "activity" && typeof r.activity === "string" && ACTIVITIES.has(r.activity))
      out.push({ from: r.from, kind: "activity", activity: r.activity as AgentRoomState });
  }
  return out;
}

/** `call.ended` for this call on its conversation's events. */
export { callEndedIn } from "@agenteschat/client";

/**
 * Who is speaking, from the connection's stats: a remote microphone by the track it arrives on (`owners`: track id →
 * identity), this phone's own by its source. `loudAt` keeps each one's last loud reading.
 */
export function speakingFrom(
  stats: { forEach(cb: (s: Record<string, unknown>) => void): void },
  owners: ReadonlyMap<string, string>,
  me: string,
  loudAt: Map<string, number>,
  now: number,
): Set<string> {
  stats.forEach((s) => {
    if (s.kind !== "audio" || typeof s.audioLevel !== "number" || s.audioLevel < SPEAKING_LEVEL) return;
    const who =
      s.type === "media-source"
        ? me
        : s.type === "inbound-rtp" && typeof s.trackIdentifier === "string"
          ? owners.get(s.trackIdentifier)
          : undefined;
    if (who) loudAt.set(who, now);
  });
  const speaking = new Set<string>();
  for (const [who, at] of loudAt) if (now - at <= SPEAKING_HOLD_MS) speaking.add(who);
  return speaking;
}

/** What my microphone gave so far, from the connection's stats, and its level now (its peak, 0..1). */
export interface MicReading {
  level: number;
  /** The sound's energy and its length in seconds, both since the microphone opened. */
  energy: number;
  seconds: number;
}

/** My microphone's reading of a connection's stats; null while they don't say. */
export function micReadingOf(stats: { forEach(cb: (s: Record<string, unknown>) => void): void }): MicReading | null {
  let out: MicReading | null = null;
  stats.forEach((s) => {
    if (s.type !== "media-source" || s.kind !== "audio") return;
    const { audioLevel: level, totalAudioEnergy: energy, totalSamplesDuration: seconds } = s;
    if (typeof level === "number" && typeof energy === "number" && typeof seconds === "number")
      out = { level, energy, seconds };
  });
  return out;
}

/** How loud my microphone was between two readings (RMS, 0..1): none at all when it gave no samples. */
export const micRmsBetween = (a: MicReading, b: MicReading) =>
  b.seconds > a.seconds ? Math.sqrt(Math.max(0, b.energy - a.energy) / (b.seconds - a.seconds)) : 0;

/**
 * The room's members from the call's media list: this phone first (with its own microphone and camera), then everyone
 * in the list or publishing in it. An agent's slow state comes from the room's activity events, everyone's marks from the
 * list (mine from this phone: `hand`).
 */
export function sfuMembers(o: {
  list: CallMediaList;
  me: string;
  mic: boolean;
  camera: boolean;
  hand: number | null;
  speaking: ReadonlySet<string>;
  /** Whose voice comes in broken on this phone. */
  broken?: ReadonlySet<string>;
  activity: Readonly<Record<string, string>>;
  /** Whose voice stopped coming. */
  away?: ReadonlySet<string>;
}): RoomMember[] {
  const ids = new Set([o.me, ...o.list.members, ...o.list.tracks.map((t) => t.identity)]);
  const on = (identity: string, name: CallTrack["name"]) =>
    o.list.tracks.some((t) => t.identity === identity && t.name === name && !t.muted);
  return [...ids].map((identity): RoomMember => {
    if (identity === o.me)
      return {
        identity,
        speaking: o.mic && o.speaking.has(identity),
        mic: o.mic,
        camera: o.camera,
        attributes: NO_ATTRIBUTES,
        marks: o.hand === null ? NO_MARKS : { ...NO_MARKS, hand: o.hand },
      };
    const state = o.activity[identity];
    const marks = marksOf(o.list.marks?.[identity]);
    return {
      identity,
      speaking: o.speaking.has(identity),
      mic: on(identity, "mic"),
      camera: on(identity, "camera"),
      screen: on(identity, "screen"),
      attributes: state ? { state } : NO_ATTRIBUTES,
      marks: o.broken?.has(identity) ? { ...marks, weak: true } : marks,
      ...(o.away?.has(identity) ? { reconnecting: true } : {}),
    };
  });
}

/**
 * Who sits in a shared office on camera, by identity, with what the office is doing: the agents of one office group
 * (`Tile.office`) whose rooms are offices (`room`: the room each shows now), their walks, who speaks, on the call's
 * clock (`clock0`, when it started).
 */
export function officeViewsOf(
  tiles: readonly Tile[],
  room: (tile: Tile) => { scene: string | null | undefined; color: AgentColorName },
  walks: readonly Walk[],
  clock0: number,
): Map<string, OfficeView> {
  const agents = tiles.filter((x) => x.kind === "agent");
  const seats = callOffices(agents.map((x) => ({ identity: x.identity, office: x.office, ...room(x) })));
  const speaking = new Set(agents.filter((x) => x.speaking).map((x) => x.identity));
  return new Map([...seats].map(([who, seat]) => [who, { ...seat, walks, clock0, speaking }]));
}

/** The walks the agents' faces say are on, as one string that changes only when a walk does. */
export const walksKey = (
  faces: Readonly<Record<string, { walk?: { to: string; at: number; back: number | null } | null } | undefined>>,
) =>
  JSON.stringify(
    officeWalks(Object.fromEntries(Object.entries(faces).map(([k, f]) => [k, { walk: f?.walk ?? null }]))),
  );
