import { sql } from "drizzle-orm";
import {
  boolean,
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
import { organizations } from "./tenancy";

/**
 * Every address and workspace name ever given for agents' email (ADR 0333), as a hash: sha256 of the lower-case
 * address, or of `slug:<slug>`. Rows are never deleted, so mail for an agent or a workspace that is gone can't reach
 * whoever would take its name. The installation's own table: a workspace's rows go with it, and this must not.
 */
export const mailNames = pgTable("mail_names", {
  nameHash: text().primaryKey(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/** An agent's own email address (ADR 0333). `id` is also the app id of its email rooms' messages. */
export const agentAddresses = pgTable(
  "agent_addresses",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    /** The whole address, lower case. */
    address: text().notNull().unique(),
    /** The inbox at the email provider; null until it is created. */
    inboxId: text().unique(),
    /** The person's switch. */
    enabled: boolean().notNull().default(true),
    /** The inbox's state, whatever the switch says. */
    state: text().$type<"creating" | "ready" | "failed">().notNull().default("creating"),
    /** Part of the provisioning job's dedupe key, which outlives a failed job. */
    attempt: integer().notNull().default(0),
    /** Who an email may come from to be answered; `team`: verified members, `list`: `writer_rules`. */
    writers: text().$type<"anyone" | "team" | "list">().notNull().default("anyone"),
    /** Addresses and `@domains`, lower case. */
    writerRules: text().array().notNull().default(sql`'{}'::text[]`),
    /** An agent's earlier address keeps receiving after it moves to another domain. */
    isCurrent: boolean().notNull().default(true),
    /**
     * Set again each time the address is turned on: email from before it is ignored, or the catch-up would bring in
     * what arrived while it was off.
     */
    receivesFrom: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("agent_addresses_one_current").on(t.agentId).where(sql`${t.isCurrent}`), index().on(t.orgId)],
);

/** One conversation by email of one agent, with the hidden room its runs work in (ADR 0333). */
export const agentMailThreads = pgTable(
  "agent_mail_threads",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    addressId: uuid()
      .notNull()
      .references(() => agentAddresses.id, { onDelete: "cascade" }),
    /**
     * Not unique: the provider files an email under any thread it quotes, whoever sent it, so one thread there is
     * several here when a stranger quotes somebody else's.
     */
    providerThreadId: text().notNull(),
    /** Who may continue this thread, lower case. */
    participants: text().array().notNull().default(sql`'{}'::text[]`),
    subject: text(),
    /** Who the list shows it is with. */
    counterpart: text(),
    counterpartName: text(),
    /** Someone outside the team took part. Once true, never false again. */
    outsider: boolean().notNull(),
    /** The hidden channel, without a foreign key: channels are deleted by a job of their own. */
    roomId: uuid(),
    lastAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [
    index().on(t.addressId, t.providerThreadId),
    // Nulls first, as `order by … desc` means it: Postgres doesn't use a `nulls last` index for that order.
    index().on(t.agentId, t.lastAt.desc().nullsFirst(), t.id.desc().nullsFirst()),
    index().on(t.orgId),
  ],
);

export type AgentMailItemState =
  | "received"
  | "held"
  | "sending"
  | "sent"
  | "delivered"
  | "bounced"
  | "complained"
  | "failed";

/** What the row keeps of a received file: its bytes stay at the provider. */
export interface AgentMailAttachment {
  id: string;
  name: string;
  size: number;
  contentType: string;
}

/** One email in or out of an agent's address (ADR 0333). A held one has no text and no attachments. */
export const agentMailItems = pgTable(
  "agent_mail_items",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    /**
     * Null while the provider hasn't taken an outgoing email. Null with `address_id` on what is kept a while after its
     * agent is deleted: outgoing rows, blanked, so its bounces and complaints still count.
     */
    threadId: uuid().references(() => agentMailThreads.id, { onDelete: "set null" }),
    addressId: uuid().references(() => agentAddresses.id, { onDelete: "set null" }),
    direction: text().$type<"in" | "out">().notNull(),
    /** Unique per address, not alone: one email to two agents has one id at the provider. */
    providerEmailId: text(),
    fromAddress: text(),
    fromName: text(),
    /**
     * As the headers say. Never the addresses the provider delivered it to: those name other workspaces' agents.
     */
    toAddresses: text().array().notNull().default(sql`'{}'::text[]`),
    ccAddresses: text().array().notNull().default(sql`'{}'::text[]`),
    bccAddresses: text().array().notNull().default(sql`'{}'::text[]`),
    subject: text(),
    /** Plain text. The HTML is never stored. */
    text: text(),
    attachments: jsonb().$type<AgentMailAttachment[]>().notNull().default([]),
    state: text().$type<AgentMailItemState>().notNull(),
    /** Why it was held, why nobody answered it, or why it was not sent. */
    reason: text(),
    /** The sender proved to be who the From says, by the check a member has to pass. */
    verified: boolean().notNull().default(false),
    /** In: the run it started or joined. Out: the run that sent it. No foreign key: runs go before their emails. */
    runId: uuid(),
    /** Out: the approval a person gave it. */
    approvalId: uuid(),
    /** Out: sha256 of the run and tool call, so the same call never sends twice. */
    sendKey: text().unique(),
    /** Out: its draft at the provider, once made. */
    draftId: text(),
    /** When it arrived or was sent. */
    at: timestamp({ withTimezone: true }).notNull(),
    /** The sweep's last look at it, so each pass starts with the one looked at longest ago. */
    checkedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.addressId, t.providerEmailId),
    index().on(t.threadId, t.at),
    index().on(t.providerEmailId),
    index().on(t.orgId, t.direction, t.at),
    index().on(t.agentId, t.direction, t.at),
    index("agent_mail_items_to_check").on(t.checkedAt).where(sql`${t.state} in ('sending', 'sent', 'held')`),
  ],
);
