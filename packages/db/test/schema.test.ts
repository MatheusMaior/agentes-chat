import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type Database, ensureMessagePartitions, rowsOf, schema, sql } from "../src";
import { createTestDatabase } from "./pglite";

let db: Database;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await createTestDatabase());
});
afterEach(() => close());

async function seed() {
  const [org] = await db.insert(schema.organizations).values({ name: "Acme" }).returning();
  if (!org) throw new Error("no org");
  const [channel] = await db.insert(schema.channels).values({ orgId: org.id, name: "general" }).returning();
  if (!channel) throw new Error("no channel");
  return { org, channel };
}

describe("migrations", () => {
  test("pgvector is enabled", async () => {
    const rows = rowsOf<{ d: number }>(await db.execute(sql`select '[1,2,3]'::vector <-> '[1,2,4]'::vector as d`));
    expect(Number(rows[0]?.d)).toBeCloseTo(1);
  });

  test("every tenant-owned table has org_id", async () => {
    // The exempt tables are the installation's own, not a tenant's: accounts and sign-in, the waiting lists, push (a
    // Live Activity's broadcast channels too) and telemetry, the installation's settings and secrets, and `hosts`, the
    // extra hostnames the server answers on (ADR 0194), which belong to its operator, `server_processes` and
    // `server_tasks`, its processes' own vitals and work, `rate_limits`, its endpoints' counts, and
    // `site_icons`, public websites' icons. `managed_captcha_policy` is one installation-wide row, never a tenant's,
    // `cli_releases` the coding CLIs' vendor releases every computer may be sent, and `learned_models` the models' public
    // prices.
    const rows = rowsOf<{ table_name: string }>(
      await db.execute(sql`
        select t.table_name from information_schema.tables t
        where t.table_schema = 'public' and t.table_type = 'BASE TABLE'
          and t.table_name not like 'messages\\_%'
          and t.table_name not in ('users', 'sessions', 'accounts', 'verifications', 'organizations', 'waitlist_entries', 'partner_waitlist_entries', 'push_devices', 'live_activity_devices', 'live_activity_channels', 'instance_telemetry', 'instance_secrets', 'instance_push', 'push_relay_instances', 'signup_settings', 'claude_auth_settings', 'early_access_invitations', 'oauth_app_clients', 'hosts', 'server_processes', 'server_tasks', 'rate_limits', 'site_icons', 'managed_captcha_policy', 'cli_releases', 'learned_models')
          and not exists (
            select 1 from information_schema.columns c
            where c.table_name = t.table_name and c.column_name = 'org_id'
          )`),
    );
    expect(rows.map((r) => r.table_name)).toEqual([]);
  });

  // Deleting a workspace deletes its runs by the ten thousand, and Postgres looks each one up in every table that
  // points at it: without an index, one read of the whole table per run.
  test("every foreign key to agent_runs has an index", async () => {
    const rows = rowsOf<{ name: string }>(
      await db.execute(sql`
        select c.conrelid::regclass || '.' || a.attname as name
        from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
        where c.contype = 'f' and c.confrelid = 'agent_runs'::regclass and cardinality(c.conkey) = 1
          and not exists (
            select 1 from pg_index i
            where i.indrelid = c.conrelid and i.indkey[0] = c.conkey[1]
              and (i.indpred is null or pg_get_expr(i.indpred, i.indrelid) = '(' || a.attname || ' IS NOT NULL)')
          )`),
    );
    expect(rows.map((r) => r.name)).toEqual([]);
  });
});

describe("agents", () => {
  test("a new agent asks only for what is risky", async () => {
    const { org } = await seed();
    const [agent] = await db
      .insert(schema.agents)
      .values({ orgId: org.id, name: "Dev", handle: "dev", model: "claude-sonnet-5-5" })
      .returning();
    expect(agent?.approvalsLevel).toBe("risky");
    const rows = rowsOf<{ is_nullable: string }>(
      await db.execute(sql`
        select is_nullable from information_schema.columns
        where table_name = 'agents' and column_name = 'approvals_level'`),
    );
    expect(rows[0]?.is_nullable).toBe("NO");
  });
});

describe("messages partitioning", () => {
  test("messages is range-partitioned with monthly partitions and a default", async () => {
    const parts = rowsOf<{ name: string }>(
      await db.execute(sql`
        select c.relname as name from pg_inherits i
        join pg_class c on c.oid = i.inhrelid
        join pg_class p on p.oid = i.inhparent
        where p.relname = 'messages' order by 1`),
    );
    const names = parts.map((p) => p.name);
    expect(names).toContain("messages_default");
    const now = new Date();
    const thisMonth = `messages_${now.getUTCFullYear()}_${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
    expect(names).toContain(thisMonth);
    expect(names.length).toBe(4); // default + current + 2 ahead
  });

  test("ensureMessagePartitions is idempotent", async () => {
    expect(await ensureMessagePartitions(db)).toBe(0);
    expect(await ensureMessagePartitions(db, 3)).toBe(1);
  });

  test("rows land in the partition of their month; far-off rows in the default", async () => {
    const { org, channel } = await seed();
    const base = { orgId: org.id, channelId: channel.id, authorType: "person" as const, body: "hi" };
    await db.insert(schema.messages).values([{ ...base }, { ...base, createdAt: new Date("2001-01-01T00:00:00Z") }]);
    const rows = rowsOf<{ part: string; n: number }>(
      await db.execute(
        sql`select tableoid::regclass::text as part, count(*)::int as n from messages group by 1 order by 1`,
      ),
    );
    expect(rows.find((r) => r.part === "messages_default")?.n).toBe(1);
    expect(rows.filter((r) => r.part !== "messages_default").map((r) => r.n)).toEqual([1]);
  });

  test("message ids are time-ordered UUIDv7", async () => {
    const { org, channel } = await seed();
    const base = { orgId: org.id, channelId: channel.id, authorType: "person" as const, body: "x" };
    const [a] = await db.insert(schema.messages).values(base).returning();
    const [b] = await db.insert(schema.messages).values(base).returning();
    expect(a?.id.at(14)).toBe("7");
    expect((a?.id ?? "") < (b?.id ?? "")).toBe(true);
  });
});

describe("constraints", () => {
  test("a message author is either a person or an agent", async () => {
    const { org, channel } = await seed();
    const [agent] = await db
      .insert(schema.agents)
      .values({ orgId: org.id, name: "Dev", handle: "dev", model: "claude-sonnet-5-5" })
      .returning();
    await expect(
      Promise.resolve(
        db.insert(schema.messages).values({
          orgId: org.id,
          channelId: channel.id,
          authorType: "person",
          authorAgentId: agent?.id,
          body: "x",
        }),
      ),
    ).rejects.toThrow();
  });

  test("a channel member is exactly one of person or agent", async () => {
    const { org, channel } = await seed();
    await expect(
      Promise.resolve(db.insert(schema.channelMembers).values({ orgId: org.id, channelId: channel.id })),
    ).rejects.toThrow();
  });

  test("a channel membership can't cross organizations", async () => {
    const { channel } = await seed();
    const [other] = await db.insert(schema.organizations).values({ name: "Other" }).returning();
    const [agent] = await db
      .insert(schema.agents)
      .values({ orgId: other?.id ?? "", name: "Spy", handle: "spy", model: "claude-sonnet-5-5" })
      .returning();
    await expect(
      Promise.resolve(
        db.insert(schema.channelMembers).values({ orgId: other?.id ?? "", channelId: channel.id, agentId: agent?.id }),
      ),
    ).rejects.toThrow();
  });
});
