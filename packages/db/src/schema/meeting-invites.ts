import { sql } from "drizzle-orm";
import { boolean, check, index, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { users } from "./auth";
import type { MeetingPlatform } from "./call-meetings";
import { organizations } from "./tenancy";

/**
 * Waits for an answer · goes · the person said no · skips this date · its link or organizer changed (a new card asks) ·
 * called off · couldn't go (`error`) · over.
 */
export type MeetingInviteState = "asked" | "going" | "no" | "skipped" | "changed" | "off" | "failed" | "past";

/**
 * A calendar event the workspace's right hand was put on, and what one person answered. A repeating event is one row,
 * on its next date. The yes holds for this person, workspace, event, organizer and link alone; `link_hash` is the
 * sha256 of the meeting's key, never its address.
 */
export const meetingInvites = pgTable(
  "meeting_invites",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** The one person asked. */
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    /** Its latest card; null: none yet for this date. */
    messageId: uuid(),
    /** This date's id in the calendar. */
    eventId: text().notNull(),
    /** The same for every date of a repeating event, and for whatever other organizer's event copies it. */
    icalUid: text().notNull(),
    organizer: text().notNull(),
    linkHash: text().notNull(),
    platform: text().$type<MeetingPlatform>().notNull(),
    /** Who the person is there. A guest's yes is for one date. */
    role: text().$type<"organizer" | "guest">().notNull(),
    /** A stranger's words. */
    title: text().notNull().default(""),
    startsAt: timestamp({ withTimezone: true }).notNull(),
    endsAt: timestamp({ withTimezone: true }).notNull(),
    repeats: boolean().notNull().default(false),
    state: text().$type<MeetingInviteState>().notNull().default("asked"),
    /** What makes it go: this event's yes, or the person's standing one (`organization_members.always_meetings_at`). */
    by: text().$type<"yes" | "always">(),
    error: jsonb().$type<{ code: string; params?: Record<string, unknown> }>(),
    /** The start the line just before it was said for. */
    soonFor: timestamp({ withTimezone: true }),
    /** The start it was sent for: set before it goes, so two workers never send it twice. */
    joinedFor: timestamp({ withTimezone: true }),
    /** The meeting it is in, or was, for this date (`call_meetings`). */
    meetingId: uuid(),
    askedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.orgId, t.userId, t.icalUid, t.organizer),
    index().on(t.eventId),
    check("meeting_invites_platform", sql`${t.platform} in ('meet', 'teams')`),
    check("meeting_invites_role", sql`${t.role} in ('organizer', 'guest')`),
    check(
      "meeting_invites_state",
      sql`${t.state} in ('asked', 'going', 'no', 'skipped', 'changed', 'off', 'failed', 'past')`,
    ),
    check("meeting_invites_by", sql`${t.by} in ('yes', 'always')`),
  ],
);
