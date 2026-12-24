import { sql } from "drizzle-orm";
import {
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { users } from "./auth";
import { calls } from "./calls";
import { machines } from "./machines";
import { agentRuns } from "./runtime";
import { organizations } from "./tenancy";

/**
 * A person's turn on one of an agent's screens (ADR 0040 §6): the agent
 * asked (`ask`, from `browser_ask_person`, its run suspended) or a person
 * watching took over (`takeover`). One record per handoff: who, when, the
 * result. Frames and what the person typed are never stored.
 */
export const browserHandoffs = pgTable(
  "browser_handoffs",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid().notNull(),
    /** The run waiting on it (`ask`); null for a take over outside a run. */
    runId: uuid().references(() => agentRuns.id, { onDelete: "set null" }),
    machineId: uuid().notNull(),
    /** Which screen: the machine protocol's `ScreenKind` (this package can't import it). */
    screen: text().$type<"browser" | "desktop">().notNull().default("browser"),
    kind: text().$type<"ask" | "takeover">().notNull(),
    /** What the agent asked for, in its words ("Sign in to Stripe with the shop's test account"). */
    instructions: text().notNull().default(""),
    /**
     * `pending` (nobody opened it), `active` (a person in control), then `done | failed | expired | cancelled`, or
     * `withdrawn` (the agent no longer needs it, `withdraw_request`).
     */
    status: text()
      .$type<"pending" | "active" | "done" | "failed" | "expired" | "cancelled" | "withdrawn">()
      .notNull()
      .default("pending"),
    /** Who it was asked of (whoever asked for the work, else the agent's owner). */
    requestedForUserId: text().references(() => users.id, { onDelete: "set null" }),
    /** Who is (or was) in control. */
    controllerUserId: text().references(() => users.id, { onDelete: "set null" }),
    /**
     * On the right hand, whose seat's screen this is (ADR 0175): each person's seat is another screen, so its handoffs
     * are kept and read per person. Null for its shared seat's screen, and for every other agent, whose screen is one.
     */
    seatUserId: text().references(() => users.id, { onDelete: "cascade" }),
    /**
     * The live call its desktop was taken from: the people in that call who may watch it see it while a person is in
     * control. Null: private, nobody else sees the screen meanwhile.
     */
    callId: uuid().references(() => calls.id, { onDelete: "set null" }),
    /** The person's note when it failed ("it asked for Ana's phone code"). */
    note: text(),
    /**
     * While `pending`: the agent's deadline (nobody opened it). While
     * `active`: there is no deadline; this is how long control survives the
     * controller's live view going away (pushed while they watch).
     */
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    /**
     * When the agent read its page after a person had control (ended). Until
     * then its other browser tools refuse: the page changed under it.
     */
    pageReadAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
    foreignKey({ columns: [t.orgId, t.machineId], foreignColumns: [machines.orgId, machines.id] }),
    index().on(t.orgId, t.status),
    index().on(t.agentId, t.status),
    index().on(t.callId).where(sql`${t.callId} is not null`),
    index().on(t.runId).where(sql`${t.runId} is not null`),
    // One open handoff per screen (an agent's, or on the right hand each person's seat's and its shared seat's): two
    // people (or a person and the agent) can't race in.
    uniqueIndex("browser_handoffs_one_open_screen")
      .on(t.agentId, t.screen, sql`coalesce(${t.seatUserId}, '')`)
      .where(sql`${t.status} in ('pending', 'active')`),
  ],
);

/**
 * The last picture of an agent's browser (ADR 0040 §22), what its computer's card shows when nothing is live: one row
 * per agent, replaced each time, never of a page with a secret on it. UNLOGGED (by hand in its migration): a crash
 * loses the pictures and nothing else, and they take no room in the WAL or a physical backup.
 */
export const agentPictures = pgTable(
  "agent_pictures",
  {
    agentId: uuid().primaryKey(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** The computer it was taken on: an agent on another one now has no picture. */
    machineId: uuid().notNull(),
    /** A JPEG, base64, as the apps take it. */
    data: text().notNull(),
    width: integer().notNull(),
    height: integer().notNull(),
    capturedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade")],
);

/**
 * A browser profile (ADR 0110): a named Chrome on one computer that the workspace logs in to once and lends to the
 * agents granted it. One driver at a time: the turn (`held_*`) is taken or renewed by every command in one
 * statement that also checks the grant, and held either by an agent's run or by a person in control.
 */
export const browserProfiles = pgTable(
  "browser_profiles",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** The computer it lives on; set once (moving it is creating it again there). */
    machineId: uuid().notNull(),
    name: text().notNull(),
    createdBy: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp({ withTimezone: true }),
    /** The run holding the turn, with its agent; null while free or while a person holds it. */
    heldByRunId: uuid(),
    heldByAgentId: uuid(),
    /** The person in control (Fazer login); agents wait while they hold it. */
    heldByUserId: text(),
    /** The turn ends then unless renewed (2 minutes after an agent's last command). */
    heldUntil: timestamp({ withTimezone: true }),
    heldSince: timestamp({ withTimezone: true }),
    /** When an agent last drove it ("Fechado · usado há 2 dias"). */
    lastUsedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    unique().on(t.orgId, t.id),
    foreignKey({ columns: [t.orgId, t.machineId], foreignColumns: [machines.orgId, machines.id] }).onDelete("cascade"),
    // Names are unique among the workspace's live profiles, ignoring case.
    uniqueIndex("browser_profiles_name").on(t.orgId, sql`lower(${t.name})`).where(sql`${t.deletedAt} is null`),
    index().on(t.heldByRunId),
  ],
);

/** Which agents may use a profile. A grant is never cached: the turn statement reads it on every command. */
export const browserProfileGrants = pgTable(
  "browser_profile_grants",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    profileId: uuid().notNull(),
    agentId: uuid().notNull(),
    grantedBy: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.profileId, t.agentId] }),
    foreignKey({
      columns: [t.orgId, t.profileId],
      foreignColumns: [browserProfiles.orgId, browserProfiles.id],
    }).onDelete("cascade"),
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
    index().on(t.agentId),
  ],
);
