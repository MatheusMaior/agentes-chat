import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { users } from "./auth";
import { channels } from "./chat";
import { artifacts } from "./storage";
import { organizations } from "./tenancy";

/** Why an agent called someone (ADR 0298, "An agent calls a person"): kept with the call, which is what its limits count. */
export type AgentRing = {
  /** Whom it called. */
  personId: string;
  /** One line, shown while it rings: read on a locked screen. */
  reason: string;
  /** What it says first, or leaves written when nobody hears it. */
  message: string;
  /**
   * Who asked for the call in their own words; null: nobody did, and the agent says it is urgent, or text from outside may
   * have picked the words (`words`), so the limits of a call nobody asked for hold.
   */
  askedBy: string | null;
  /** Those words, only when they are the called person's own. */
  words?: string;
  /** What it is about, any of which rings once: the message its work began with and the one with those words, or `routine:<id>`. */
  matters: string[];
  /** The routine's firing it came from: one ring each. */
  firing?: string;
  runId: string;
  /** Goes on the message left as it is on what `send_dm` sends. */
  meta: Record<string, unknown>;
  /** When it rang; absent: the agent isn't in the call yet, or never was. */
  rungAt?: string;
  /** When its first words were given to the call to say; absent: they are still to be left written. */
  saidAt?: string;
  /** When they asked not to be called for this again; absent: they didn't, or took it back. */
  closedAt?: string;
  /** Just before the voice service got them: from then on they may have been heard, so they are never given again. */
  givenAt?: string;
  /** What had to be written of them is in the conversation, or nothing had to. */
  leftAt?: string;
};

/**
 * A call (ADR 0298): people and agents talking in a channel or DM, at most one live call per channel. The media goes
 * between the apps and the voice service; core keeps who is in it, when it last heard someone, and what it posted.
 */
export const calls = pgTable(
  "calls",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    channelId: uuid()
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    state: text().$type<"live" | "ended">().notNull().default("live"),
    startedByUserId: text().references(() => users.id, { onDelete: "set null" }),
    startedByAgentId: uuid().references(() => agents.id, { onDelete: "set null" }),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp({ withTimezone: true }),
    endReason: text().$type<"empty" | "idle" | "service" | "deleted" | "stale">(),
    /** Last time someone spoke or said they are still there: the idle end reads it. */
    lastActivityAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** An agent was in it at some point: only then is there a transcript and a recap. */
    hadAgent: boolean().notNull().default(false),
    recapMessageId: uuid(),
    /**
     * The live file on the call's stage: the one an agent in the call came into last, everyone following it there.
     * Cleared when that agent leaves the file or the call.
     */
    stageAgentId: uuid().references(() => agents.id, { onDelete: "set null" }),
    stageFileId: uuid().references(() => artifacts.id, { onDelete: "set null" }),
    /** When a guest last came in: what its agents heard and were asked before it is not for the guest. */
    freshAt: timestamp({ withTimezone: true }),
    /** An agent called a person: why, and how far it got. `startedByAgentId` is that agent. */
    agentRing: jsonb().$type<AgentRing>(),
  },
  (t) => [
    uniqueIndex("calls_one_live").on(t.channelId).where(sql`${t.state} = 'live'`),
    index("calls_agent_ring")
      .on(sql`(${t.agentRing}->>'personId')`, t.startedAt)
      .where(sql`${t.agentRing} is not null`),
    index().on(t.orgId, t.state),
    unique().on(t.orgId, t.id),
    foreignKey({ columns: [t.orgId, t.channelId], foreignColumns: [channels.orgId, channels.id] }).onDelete("cascade"),
    check("calls_state", sql`${t.state} in ('live', 'ended')`),
    check("calls_end_reason", sql`${t.endReason} in ('empty', 'idle', 'service', 'deleted', 'stale')`),
  ],
);

/** Who was asked into a call and where they are in it: a person (`userId`) or an agent (`agentId`). */
export const callParticipants = pgTable(
  "call_participants",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    callId: uuid()
      .notNull()
      .references(() => calls.id, { onDelete: "cascade" }),
    kind: text().$type<"person" | "agent">().notNull(),
    userId: text().references(() => users.id, { onDelete: "cascade" }),
    agentId: uuid().references(() => agents.id, { onDelete: "cascade" }),
    state: text().$type<"ringing" | "joining" | "in" | "left" | "declined" | "missed">().notNull(),
    /** Agents only: `capped` once the workspace's voice time for the month is used up (it still listens). */
    voice: text().$type<"on" | "capped">(),
    /** Agents only: why its AI can't answer in the call now (`CallAgentAi` in the engine's `calls/types.ts`); null: it can. */
    ai: jsonb().$type<{ code: string; reason?: string; resetsAt?: string; people?: string[] }>(),
    /**
     * What their device last said while they are in the call (null: not said yet, or they left), so the sidebar shows
     * it to people outside the call too: the room itself tells only the people in it.
     */
    micOn: boolean(),
    cameraOn: boolean(),
    screenOn: boolean(),
    /**
     * Agents only, why its screen shows: `ask` stays until someone stops it, `work` (its work in the call opened it)
     * leaves a while after that work ends. `stopped`: someone asked it off, so its work never turns it on again, only a
     * new ask does. Null: off, or the voice service turned it on, which stays too.
     */
    screenBy: text().$type<"ask" | "work" | "stopped" | "empty">(),
    invitedByUserId: text().references(() => users.id, { onDelete: "set null" }),
    /** People only, brought into a direct conversation's live call from outside it: they get the call and nothing else of it. */
    guest: boolean().notNull().default(false),
    joinedAt: timestamp({ withTimezone: true }),
    /** Null in a guest's `left` seat: they pressed Leave, so they come back as someone new. One who dropped may be back. */
    leftAt: timestamp({ withTimezone: true }),
    /**
     * People only: out because nothing was heard of their device, not by a Leave nor taken out, so that device comes
     * back by itself. False again once they take a seat, leave, decline or are taken out.
     */
    dropped: boolean().notNull().default(false),
    /**
     * People only: the media session of the device that last took the seat, after the one it replaced (its answer may
     * have been lost, and then the device still names the older). One not in here is of a device whose seat another took.
     */
    mediaSessions: text().array(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("call_participants_person").on(t.callId, t.userId).where(sql`${t.kind} = 'person'`),
    uniqueIndex("call_participants_agent").on(t.callId, t.agentId).where(sql`${t.kind} = 'agent'`),
    check(
      "call_participants_who",
      sql`(${t.kind} = 'person') = (${t.userId} is not null) and (${t.kind} = 'agent') = (${t.agentId} is not null)`,
    ),
    check("call_participants_kind", sql`${t.kind} in ('person', 'agent')`),
    check("call_participants_state", sql`${t.state} in ('ringing', 'joining', 'in', 'left', 'declined', 'missed')`),
    check("call_participants_voice", sql`${t.voice} in ('on', 'capped')`),
  ],
);

/**
 * What was said in a call, one row per finished phrase, as the voice service heard it. Only calls with an agent have
 * them. `speaker` is `u:<userId>` or `a:<agentId>`; the start time makes a resent phrase a no-op.
 */
export const callUtterances = pgTable(
  "call_utterances",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    callId: uuid()
      .notNull()
      .references(() => calls.id, { onDelete: "cascade" }),
    speaker: text().notNull(),
    /** Who said it as an outside meeting's page names them, whose sound is one speaker (`u:meet_<id>`). */
    speakerName: text(),
    userId: text().references(() => users.id, { onDelete: "cascade" }),
    agentId: uuid().references(() => agents.id, { onDelete: "set null" }),
    startMs: integer().notNull(),
    endMs: integer().notNull(),
    text: text().notNull(),
    lang: text(),
    /** `cut` (an agent's line cut short: its text is what played), `hand` or `hand_down` (a hand going up or down). */
    mark: text(),
  },
  (t) => [unique().on(t.callId, t.speaker, t.startMs), index().on(t.callId, t.startMs)],
);

/**
 * A recording of a call: a hidden viewer of the call's own screen, run by the voice service, films it and uploads the
 * video straight to the workspace's bucket. At most one live (`starting`, `recording`) per call. `token_hash` is the
 * sha256 of the viewer's secret, cleared once it stops; the reserved `blob_key` becomes the Drive file when it lands.
 */
export const callRecordings = pgTable(
  "call_recordings",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    callId: uuid()
      .notNull()
      .references(() => calls.id, { onDelete: "cascade" }),
    state: text().$type<"starting" | "recording" | "processing" | "ready" | "failed">().notNull(),
    startedByUserId: text().references(() => users.id, { onDelete: "set null" }),
    /** The agent that started it when a person asked it to aloud; `startedByUserId` is still who asked. */
    startedByAgentId: uuid().references(() => agents.id, { onDelete: "set null" }),
    stoppedByUserId: text().references(() => users.id, { onDelete: "set null" }),
    stopReason: text().$type<"person" | "call_ended" | "max_length">(),
    failReason: text().$type<"no_start" | "recorder" | "upload" | "disk" | "storage">(),
    tokenHash: text(),
    captions: boolean().notNull().default(true),
    theme: text().$type<"light" | "dark">().notNull().default("dark"),
    locale: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp({ withTimezone: true }),
    stoppedAt: timestamp({ withTimezone: true }),
    readyAt: timestamp({ withTimezone: true }),
    durationMs: integer(),
    sizeBytes: bigint({ mode: "number" }),
    storageConfigId: uuid(),
    blobKey: text(),
    artifactId: uuid().references(() => artifacts.id, { onDelete: "set null" }),
    messageId: uuid(),
  },
  (t) => [
    uniqueIndex("call_recordings_one_live").on(t.callId).where(sql`${t.state} in ('starting', 'recording')`),
    index().on(t.orgId, t.callId),
    foreignKey({ columns: [t.orgId, t.callId], foreignColumns: [calls.orgId, calls.id] }).onDelete("cascade"),
    check("call_recordings_state", sql`${t.state} in ('starting', 'recording', 'processing', 'ready', 'failed')`),
    check("call_recordings_stop_reason", sql`${t.stopReason} in ('person', 'call_ended', 'max_length')`),
    check("call_recordings_fail_reason", sql`${t.failReason} in ('no_start', 'recorder', 'upload', 'disk', 'storage')`),
    check("call_recordings_theme", sql`${t.theme} in ('light', 'dark')`),
  ],
);
