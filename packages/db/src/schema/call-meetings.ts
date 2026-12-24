import { sql } from "drizzle-orm";
import { check, foreignKey, index, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { users } from "./auth";
import { calls } from "./calls";
import { artifacts } from "./storage";
import { organizations } from "./tenancy";

/** Something asked in the meeting that Lodi doesn't answer by itself, as said there: its sender decides. */
export type MeetingAsk = { id: string; text: string; at: string };
/** A file, or the screen of the agent `id`, that people in a meeting may be shown; `by`: whose rights it is shown with. */
export type MeetingShowable = { kind: "file" | "screen"; id: string; by: string };
export type MeetingPlatform = "meet" | "teams";
export type MeetingState = "starting" | "waiting" | "in" | "ended";
export type MeetingReason =
  | "not_admitted"
  | "refused_by_host"
  | "refused_by_platform"
  | "sign_in_needed"
  | "check_needed"
  | "bots_blocked"
  | "removed"
  | "meeting_ended"
  | "asked_to_leave"
  | "alone"
  | "quiet"
  | "time_limit"
  | "lost"
  | "page_changed"
  | "left";

/**
 * The workspace's right hand in a meeting held elsewhere (Google Meet, Teams), as a call of its own: the voice service
 * seats it there, and the meeting's sound is the member `u:meet_<id>` of that call. `link_enc` is the meeting's address
 * (it may carry the passcode), kept a little past an end the sender may ask again from; `token_hash`, the sha256 of its
 * page's secret, is cleared at the end.
 */
export const callMeetings = pgTable(
  "call_meetings",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    callId: uuid().notNull(),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    byUserId: text().references(() => users.id, { onDelete: "set null" }),
    platform: text().$type<MeetingPlatform>().notNull(),
    linkEnc: jsonb().$type<{ ciphertext: string; wrappedDataKey: string; kekId: string }>(),
    /** What the agent is told of the meeting, and the files it reads for it: all it knows there. */
    brief: text().notNull().default(""),
    fileIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    state: text().$type<MeetingState>().notNull().default("starting"),
    /** Why it ended; null until then. */
    reason: text().$type<MeetingReason>(),
    tokenHash: text(),
    /** The file someone who may share it let the meeting see; null: none. */
    shownFileId: uuid().references(() => artifacts.id, { onDelete: "set null" }),
    /** The agent whose screen the meeting sees; null: none. At most one of the two is set. */
    shownAgentId: uuid().references(() => agents.id, { onDelete: "set null" }),
    /**
     * What anyone there may ask to see: named as Lodi was sent, or shown since by someone of the workspace, and not
     * stopped by one. What is shown now is always in it.
     */
    mayShow: jsonb().$type<MeetingShowable[]>().notNull().default([]),
    /** What waits for its sender's yes or no, oldest first; none once it ended. */
    asks: jsonb().$type<MeetingAsk[]>().notNull().default([]),
    /** Every ask taken in this meeting, decided ones too: the voice service may send one twice. */
    askIds: text().array().notNull().default(sql`'{}'::text[]`),
    /** Its card in the call's conversation. */
    messageId: uuid(),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** When it got in and could hear the meeting. */
    joinedAt: timestamp({ withTimezone: true }),
    /** When `state` last changed. */
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    unique().on(t.orgId, t.callId),
    index().on(t.orgId, t.startedAt),
    foreignKey({ columns: [t.orgId, t.callId], foreignColumns: [calls.orgId, calls.id] }).onDelete("cascade"),
    check("call_meetings_platform", sql`${t.platform} in ('meet', 'teams')`),
    check("call_meetings_state", sql`${t.state} in ('starting', 'waiting', 'in', 'ended')`),
    check(
      "call_meetings_reason",
      sql`${t.reason} in ('not_admitted', 'refused_by_host', 'refused_by_platform', 'sign_in_needed', 'check_needed', 'bots_blocked', 'removed', 'meeting_ended', 'asked_to_leave', 'alone', 'quiet', 'time_limit', 'lost', 'page_changed', 'left')`,
    ),
  ],
);
