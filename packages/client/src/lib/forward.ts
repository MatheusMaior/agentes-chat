import type { TFunction } from "i18next";
import type { Agent, Channel, DirectMessage, Member, Message, OrgSummary } from "../api/types";
import { artifactRefs } from "./artifacts";
import { startsDm, writesDm } from "./audience";
import { messageMediaOf, textOrMedia } from "./media";
import { quoteExcerpt } from "./reply";
import { norm } from "./tool-review";
import { voiceOf } from "./voice";

/** `meta.forwarded` (ADR 0337): a message passed on from another conversation, as it was, beside the sender's own words. */
export interface Forwarded {
  messageId: string;
  author: { type: "person" | "agent" | "app"; id: string | null };
  authorName: string;
  /** Empty when it was only a file, a GIF or a sticker: those are the new message's own. */
  body: string;
  /** ISO; empty when the server didn't say. */
  createdAt: string;
  /** It was a voice message: `body` is what was said, never shown in a list (ADR 0100). */
  voice?: true;
  /** It was deleted since (ADR 0336): no words, no name and no files, only `channel.quoteGone`. */
  deleted?: true;
}

/** The most conversations one message goes to at once. */
export const MAX_FORWARD_PLACES = 10;

export function forwardedOf(meta: Record<string, unknown> | null | undefined): Forwarded | null {
  const f = meta?.forwarded as Partial<Forwarded> | undefined;
  if (!f || typeof f !== "object" || typeof f.body !== "string") return null;
  const author = f.author;
  return {
    messageId: typeof f.messageId === "string" ? f.messageId : "",
    author:
      author && (author.type === "person" || author.type === "agent" || author.type === "app")
        ? { type: author.type, id: typeof author.id === "string" ? author.id : null }
        : { type: "person", id: null },
    authorName: typeof f.authorName === "string" ? f.authorName : "",
    body: f.body,
    createdAt: typeof f.createdAt === "string" ? f.createdAt : "",
    ...(f.voice === true ? { voice: true as const } : {}),
    ...(f.deleted === true ? { deleted: true as const } : {}),
  };
}

/**
 * What a message is when it isn't someone's words: a card with its own state, a line the server wrote, or a
 * confidential one (ADR 0190). `bodyCode`, `notice` and `confidential` the server refuses too.
 */
const NOT_WORDS = [
  "confidential",
  "notice",
  "bodyCode",
  "callMissed",
  "callRecap",
  "callRecording",
  "approvalId",
  "proposalId",
  "question",
  "secretRequest",
  "browserHandoff",
  "codingTask",
  "issueWork",
  "missionPlan",
  "missionDecision",
  "missionReview",
  "missionDelivery",
  "missionCommand",
  "missionSetup",
  "noAi",
  "actionCard",
  "deviceWait",
] as const;

/** Whether "Encaminhar" is offered: a sent message with something of its own to pass on. */
export function canForward(m: Pick<Message, "body" | "meta" | "local">): boolean {
  const meta = m.meta ?? {};
  if (m.local || NOT_WORDS.some((key) => meta[key] !== undefined && meta[key] !== null && meta[key] !== false)) {
    return false;
  }
  return (
    m.body.trim() !== "" ||
    Boolean(forwardedOf(meta)?.body) ||
    artifactRefs(meta).some((f) => !f.deleted) ||
    messageMediaOf(meta) !== null ||
    voiceOf(meta) !== null
  );
}

/** Whose words go when `m` is passed on: of one that only passes another on, whoever wrote that one first. */
export function forwardAuthor(m: Pick<Message, "author" | "body" | "meta">) {
  const carried = m.body.trim() ? null : forwardedOf(m.meta);
  return { author: carried?.author ?? m.author, name: carried?.authorName ?? "" };
}

/** What goes, in one line: its words, or what it is (a photo's name, "GIF", a voice message). */
export const forwardExcerpt = (t: TFunction, m: Pick<Message, "body" | "meta">) =>
  quoteExcerpt(textOrMedia(t, m.body, m.meta) || (artifactRefs(m.meta).find((f) => !f.deleted)?.title ?? ""));

/** A conversation a message can go to; one with somebody not talked to yet has no `channelId` until it is sent. */
export interface ForwardPlace {
  key: string;
  kind: "channel" | "person" | "agent";
  /** The channel's, person's or agent's id. */
  id: string;
  name: string;
  /** An agent's role. */
  about?: string;
  channelId?: string;
}

/**
 * Where a message can go, the latest talked in first: my channels where I may post and my DMs, then the people and
 * agents I have no DM with yet, by name. Never the conversation it is in.
 */
export function forwardPlaces(input: {
  org: OrgSummary;
  me: string;
  /** The conversation the message is in. */
  from: string;
  channels: readonly Channel[];
  dms: readonly DirectMessage[];
  members: readonly Member[];
  agents: readonly Agent[];
}): ForwardPlace[] {
  const { org, me, from, channels, dms, members, agents } = input;
  const agentById = new Map(agents.map((a) => [a.id, a]));
  const about = (a: Agent | undefined) => (a?.role?.trim() ? { about: a.role.trim() } : {});
  const recent = [
    ...channels
      .filter((c) => c.isMember && c.can?.post !== false)
      .map((c) => ({
        at: c.lastMessage?.createdAt ?? "",
        place: { key: c.id, kind: "channel" as const, id: c.id, name: c.name, channelId: c.id },
      })),
    ...dms
      .filter((d) => d.with.type === "person" || writesDm(org, agentById.get(d.with.id)))
      .map((d) => ({
        at: d.lastMessage?.createdAt ?? "",
        place: {
          key: d.with.id,
          kind: d.with.type,
          id: d.with.id,
          name: d.with.name,
          channelId: d.channelId,
          ...(d.with.type === "agent" ? about(agentById.get(d.with.id)) : {}),
        },
      })),
  ]
    .filter((p) => p.place.channelId !== from)
    .sort((a, b) => b.at.localeCompare(a.at));
  const talked = new Set(dms.map((d) => d.with.id));
  const others: ForwardPlace[] = [
    ...members
      .filter((m) => m.userId !== me && !talked.has(m.userId))
      .map((m) => ({ key: m.userId, kind: "person" as const, id: m.userId, name: m.name })),
    ...agents
      .filter((a) => !talked.has(a.id) && startsDm(org, a))
      .map((a) => ({ key: a.id, kind: "agent" as const, id: a.id, name: a.name, ...about(a) })),
  ].sort((a, b) => a.name.localeCompare(b.name));
  return [...recent.map((p) => p.place), ...others];
}

/** The places whose name holds what was typed, accents and case aside; all of them with nothing typed. */
export function matchPlaces(places: readonly ForwardPlace[], query: string): ForwardPlace[] {
  const words = norm(query.trim().replace(/^[#@]/, ""));
  return words ? places.filter((p) => norm(p.name).includes(words)) : [...places];
}

/** "#eng", "Ana": a place as a sentence names it. */
export const placeName = (p: ForwardPlace) => (p.kind === "channel" ? `#${p.name}` : p.name);
