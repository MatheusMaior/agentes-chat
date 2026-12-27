import { sql } from "drizzle-orm";
import { index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { users } from "./auth";
import { machines } from "./machines";
import { organizations } from "./tenancy";

/**
 * A plugin installed for one agent (ADR 0280): a program on that agent's computer, signed in to one account, set up
 * from the connector store in one flow. Telegram's has no program: the server talks to its bot.
 *
 * `status`: `installing` (the server is doing a step), `waiting` (a person has something to do: `step` says what),
 * `ready`, `broken` (it was ready and a check failed: `error` says why), `failed` (the install stopped). `step` is
 * the recipe's step the flow is on (`program`, `configure`, `scan`, `signIn`, `ask`, `check`).
 * `detail`: what the screen shows for that step, never a key (the code to scan or type, the sign-in link, the address
 * to invite: read only by who started the install, `maySignIn`), replaced at every step. `vaultItemIds`: the Vault keys the install saved, removed with it.
 */
export const agentPlugins = pgTable(
  "agent_plugins",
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
    /** The recipe's id (`whatsapp`, `x-api`, `telegram`, `app-store-connect`, `google-play`). */
    plugin: text().notNull(),
    /** The computer the program is on; null for Telegram's, and before one was picked. */
    machineId: uuid().references(() => machines.id, { onDelete: "set null" }),
    status: text().notNull().default("installing"),
    step: text(),
    detail: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    /** The account it is signed in to, as people know it (`+55 11 9…`, `@acme`, `3 apps`). */
    account: text(),
    /** Why it stopped or broke: a code the apps say in people's words. */
    error: text(),
    /** The Telegram connection it made (ADR 0170), removed with it. */
    connectionId: uuid(),
    vaultItemIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    /** The program's version it installed. */
    version: text(),
    /**
     * The SHA-256 of the credential its computer asks us for short-lived tokens with, when the recipe's key stays in
     * the Vault and we sign them (App Store Connect's); removing the install takes it back.
     */
    tokenHash: text(),
    installedByUserId: text().references(() => users.id, { onDelete: "set null" }),
    /** The replica driving its install now holds it until then (a step on the computer at a time). */
    leaseUntil: timestamp({ withTimezone: true }),
    checkedAt: timestamp({ withTimezone: true }),
    readyAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex().on(t.agentId, t.plugin), index().on(t.orgId)],
);
