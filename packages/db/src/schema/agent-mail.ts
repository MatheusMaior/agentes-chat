import { sql } from "drizzle-orm";
import {
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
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
import { organizationMembers, organizations } from "./tenancy";

/**
 * Every address and workspace name ever given for agents' email (ADR 0333), as a hash: sha256 of the lower-case
 * address, or of `slug:<slug>`. Rows are never deleted, so mail for an agent or a workspace that is gone can't reach
 * whoever would take its name. The installation's own table: a workspace's rows go with it, and this must not. Of a
 * workspace's own domain, `domain:<name>`: someone asked for it once, so whoever asks next proves it is theirs.
 */
export const mailNames = pgTable("mail_names", {
  nameHash: text().primaryKey(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/** One DNS record of a workspace's own domain, as the person has to add it. */
export interface AgentMailDomainRecord {
  type: "TXT" | "MX";
  /** The whole name. */
  name: string;
  /** Without the quotes a zone file puts around text. */
  value: string;
  /** An MX record's. */
  priority: number | null;
  purpose: "sign" | "return" | "receive" | "policy" | "proof";
  /** Recommended, and never waited for. */
  optional: boolean;
  /** As of the last check. */
  found: boolean;
  /**
   * On the one for receiving: another mail server that gets the domain's email first, or as often. Its MX record has to
   * go before the domain works, also with ours `found`. `.` is a record that says the domain takes no email.
   */
  conflict?: string;
}

/**
 * The domain a workspace's agents may have their addresses on, in place of the server's own (ADR 0333). Who owns one is
 * decided by DNS: a `pending` row gives no right to it and keeps nobody else out.
 */
export const agentMailDomains = pgTable(
  "agent_mail_domains",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .unique()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** Lower case, punycode. */
    domain: text().notNull(),
    /** Its id at the email provider. Workspaces waiting for one name share it. */
    providerId: text(),
    /**
     * Set before the provider is asked for the name, and false again once it refused or ours was let go: only then is one
     * found there ours. False with a `providerId`: found there after an ask that got no answer, so it may be somebody
     * else's until the `proof` is in its DNS.
     */
    asked: boolean().notNull().default(false),
    /** `broken`: it was ready and its records are gone. `expired`: never finished, or broken for too long: its records are no good any more. */
    state: text().$type<"pending" | "ready" | "broken" | "expired">().notNull().default("pending"),
    /** The agents' addresses are on it. */
    inUse: boolean().notNull().default(false),
    /**
     * Another workspace asked for this name too, now or before, or it may be somebody else's at the provider (`asked`):
     * the `proof` has to be in its DNS. Never false again.
     */
    needsProof: boolean().notNull().default(false),
    proof: text().notNull(),
    /** The DNS zone it is in. */
    zone: text().notNull(),
    /** That zone's name servers, as of the last check that got an answer. */
    nameServers: text().array(),
    /** The proof's own is not among them. Null until the provider has the domain. */
    records: jsonb().$type<AgentMailDomainRecord[]>(),
    proofFound: boolean().notNull().default(false),
    createdBy: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** When a pending one is given up: the provider deletes a domain it never verified. */
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    checkedAt: timestamp({ withTimezone: true }),
    nextCheckAt: timestamp({ withTimezone: true }).notNull(),
    /** A ready one's first check in a row that failed. */
    failingSince: timestamp({ withTimezone: true }),
    readyAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex("agent_mail_domains_one_holder").on(t.domain).where(sql`${t.state} in ('ready', 'broken')`),
    index().on(t.domain),
  ],
);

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
    /** The workspace's own domain it is on; null: the server's. Never deleted with it: its conversations would be. */
    domainId: uuid().references(() => agentMailDomains.id),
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
  (t) => [
    uniqueIndex("agent_addresses_one_current").on(t.agentId).where(sql`${t.isCurrent}`),
    index().on(t.orgId),
    index().on(t.domainId).where(sql`${t.domainId} is not null`),
  ],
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

/**
 * What the row keeps of a file: a received one's bytes stay at the provider, and one that was sent is a file of the
 * Drive, its id with the format it went as (`<id>.pdf`).
 */
export interface AgentMailAttachment {
  id: string;
  name: string;
  size: number;
  contentType: string;
  /** Only on a sent one: the state of the file that went (`SentFile.pin` in the engine). */
  pin?: string;
}

/**
 * What an email a person put in Spam says, kept out of `text` and `attachments`: a held email has neither, so nothing
 * that reads emails can show one, and only what lets it out again, or shows it to a person who asks, looks here.
 */
export interface AgentMailSetAside {
  text: string | null;
  attachments: AgentMailAttachment[];
  /** What had become of it before; absent on one that was held as it came in, which nothing has read yet. */
  was?: { reason: string | null };
  /** The runs whose work on it a move to Spam ended (ADR 0333): once it is back, one of its own goes on with it. */
  owedBy?: string[];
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
     * Null while a new outgoing email is on its way. Null with `address_id` on what is kept a while after its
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
    /** In: where its sender wants answers. Never followed by itself: an answer goes to who wrote. */
    replyTo: text().array().notNull().default(sql`'{}'::text[]`),
    subject: text(),
    /** Plain text. The HTML is never stored. */
    text: text(),
    attachments: jsonb().$type<AgentMailAttachment[]>().notNull().default([]),
    state: text().$type<AgentMailItemState>().notNull(),
    /** Why it was held (`person`: someone here did), why nobody answered it, or why it was not sent. */
    reason: text(),
    /** Only on one held for `person`. */
    setAside: jsonb().$type<AgentMailSetAside>(),
    /** The sender proved to be who the From says, by the check a member has to pass. */
    verified: boolean().notNull().default(false),
    /**
     * In: what the provider's screening said of it, as its codes (`override`, `credential_lure`…): of one it let through
     * after setting it aside, also why it had. Ours: `not_addressed`, its To does not name the agent, and
     * `left_out`, who decides for the agent is told of it. Shown as words of ours, so a code nobody here knows says
     * nothing. Out: which of its To and Cc were from outside as it left.
     */
    flags: text().array().notNull().default(sql`'{}'::text[]`),
    /**
     * In: whose account here has the address in its From, proven or not. Out: an account it went to, when only the
     * workspace's own got it. Nobody else from outside ever sees either. No foreign key: it stays so once that person
     * has left.
     */
    memberId: text(),
    /**
     * The workspace's own words: In: from a member or one of its agents, by its From. Out: it went to nobody else, or
     * answers such an email. An outside collaborator's are not, though they have an account.
     */
    internal: boolean().notNull().default(false),
    /** Out: the email it answers. No foreign key: that one may be deleted first. */
    answersId: uuid(),
    /**
     * In: the run it started or joined, or the later one at work on it that a move to Spam ended. Out: the run that sent
     * it. No foreign key: runs go before their emails.
     */
    runId: uuid(),
    /** Out: the approval a person gave it. */
    approvalId: uuid(),
    /** Out: sha256 of the run, the tool call and what it asked to send, so the same call never sends twice. */
    sendKey: text().unique(),
    /** Out: its draft at the provider, once made. */
    draftId: text(),
    /** When it arrived or was sent. */
    at: timestamp({ withTimezone: true }).notNull(),
    /**
     * In: when it came into the folder it is in, by the database's clock and with the workspace's email locked, so a
     * later one is always newer. What is newer than a person's `read_at` is unread to them. Null is read by everyone.
     */
    storedAt: timestamp({ withTimezone: true }),
    /** The sweep's last look at it, so each pass starts with the one looked at longest ago. */
    checkedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.addressId, t.providerEmailId),
    index().on(t.threadId, t.at),
    index().on(t.providerEmailId),
    index().on(t.orgId, t.direction, t.at),
    index().on(t.agentId, t.direction, t.at),
    // Whether someone got an email from here, or wrote one, ever: looked up for each recipient of each send.
    index("agent_mail_items_recipients")
      .using("gin", sql`(${t.toAddresses} || ${t.ccAddresses} || ${t.bccAddresses})`)
      .where(sql`${t.direction} = 'out'`),
    index("agent_mail_items_senders").on(t.orgId, t.fromAddress).where(sql`${t.direction} = 'in'`),
    // The provider keeps one unsent draft per email answered: a second answer would take the first one's place.
    uniqueIndex("agent_mail_items_one_answer").on(t.answersId).where(sql`${t.state} = 'sending'`),
    // What each person hasn't read, counted every time a list is: from here alone, never the emails' texts.
    index("agent_mail_items_unread")
      .on(t.agentId, t.storedAt, t.threadId, t.state)
      .where(sql`${t.storedAt} is not null`),
    // From a request that waits to the email it is about, among all the agent ever got.
    index().on(t.runId).where(sql`${t.runId} is not null`),
    // The inbox a page at a time, by the newest email of each conversation, whoever wrote it.
    index("agent_mail_items_newest").on(t.agentId, t.at, t.id).where(sql`${t.state} <> 'held'`),
    // Spam, which is a few emails among all an agent got.
    index("agent_mail_items_held").on(t.agentId, t.at).where(sql`${t.state} = 'held'`),
    index("agent_mail_items_to_check").on(t.checkedAt).where(sql`${t.state} in ('sending', 'sent', 'held')`),
  ],
);

/**
 * Up to when a person has read one conversation of an agent's email. No row: nothing of it since they joined. `unread`:
 * they marked it unread, whatever `read_at` says.
 */
export const agentMailReads = pgTable(
  "agent_mail_reads",
  {
    orgId: uuid().notNull(),
    threadId: uuid()
      .notNull()
      .references(() => agentMailThreads.id, { onDelete: "cascade" }),
    userId: text().notNull(),
    readAt: timestamp({ withTimezone: true }),
    unread: boolean().notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.threadId, t.userId] }),
    index().on(t.orgId, t.userId),
    foreignKey({
      name: "agent_mail_reads_member_fk",
      columns: [t.orgId, t.userId],
      foreignColumns: [organizationMembers.orgId, organizationMembers.userId],
    }).onDelete("cascade"),
  ],
);

/** Whose emails to an agent go to Spam as they arrive: a person moved one of theirs there. */
export const agentMailSpamSenders = pgTable(
  "agent_mail_spam_senders",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    /** Lower case. */
    address: text().notNull(),
    /** Who moved it. */
    userId: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.agentId, t.address] }), index().on(t.orgId)],
);
