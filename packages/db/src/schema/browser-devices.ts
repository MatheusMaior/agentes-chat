import { boolean, foreignKey, index, pgTable, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { machines } from "./machines";
import { agentRuns } from "./runtime";
import { organizationMembers } from "./tenancy";

// A browser belongs to the person who paired it. It never has a machine token or a computer's capabilities.
export const browserDevices = pgTable(
  "browser_devices",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid().notNull(),
    ownerUserId: text().notNull(),
    name: text().notNull().default(""),
    /** A pairing secret until redeemed once, then the device's own token. Only their hashes ever live here. */
    tokenHash: text().notNull().unique(),
    pairExpiresAt: timestamp({ withTimezone: true }),
    lastSeenAt: timestamp({ withTimezone: true }),
    paused: boolean().notNull().default(false),
    /** The owner's computer it runs on, so the apps list it under that one; null: not known. Same org, checked on write. */
    machineId: uuid().references(() => machines.id, { onDelete: "set null" }),
    /** Its code was made in the desktop app: that is where the owner is signed in, so the extension opens that app. */
    desktopApp: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "browser_devices_owner_fk",
      columns: [t.orgId, t.ownerUserId],
      foreignColumns: [organizationMembers.orgId, organizationMembers.userId],
    }).onDelete("cascade"),
    unique().on(t.orgId, t.id),
    index().on(t.orgId, t.ownerUserId),
    index().on(t.pairExpiresAt),
  ],
);

export const browserDeviceGrants = pgTable(
  "browser_device_grants",
  {
    orgId: uuid().notNull(),
    deviceId: uuid().notNull(),
    agentId: uuid().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.deviceId, t.agentId] }),
    foreignKey({
      name: "browser_grants_device_fk",
      columns: [t.orgId, t.deviceId],
      foreignColumns: [browserDevices.orgId, browserDevices.id],
    }).onDelete("cascade"),
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
    index().on(t.orgId, t.agentId),
  ],
);

// A short-lived mailbox between replicas. One command per browser, deleted with its grant and after the call.
// UNLOGGED in the migration, as a browser picture is. A crash must never play back a click.
export const browserDeviceCalls = pgTable(
  "browser_device_calls",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid().notNull(),
    deviceId: uuid().notNull().unique(),
    agentId: uuid().notNull(),
    runId: uuid()
      .notNull()
      .references(() => agentRuns.id, { onDelete: "cascade" }),
    command: text().notNull(),
    state: text().$type<"pending" | "offered" | "started" | "done">().notNull().default("pending"),
    reply: text(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [
    foreignKey({
      name: "browser_calls_grant_fk",
      columns: [t.orgId, t.deviceId, t.agentId],
      foreignColumns: [browserDeviceGrants.orgId, browserDeviceGrants.deviceId, browserDeviceGrants.agentId],
    }).onDelete("cascade"),
    index().on(t.expiresAt),
    index().on(t.runId),
  ],
);
