import { type Database, eq, schema, sql } from "@agenteschat/db";

const { messages, threads } = schema;

/**
 * Runs `write` beside `change` (an edit or a delete of `messageId`) as another connection's that has done all its work
 * and not committed: what `write` reads says the message and its thread's title as they were, until a statement of it
 * that holds one of the two (`for share`, `for update`, by its id or by `reachedBy`) has to wait for the change, and
 * sees it. PGlite has one connection, so no two transactions ever run at once there.
 */
export async function besideUncommitted<T>(
  db: Database,
  messageId: string,
  change: () => Promise<unknown>,
  write: () => Promise<T>,
  reachedBy: string[] = [],
): Promise<T> {
  const state = async () => {
    const [m] = await db.select().from(messages).where(eq(messages.id, messageId));
    if (!m) throw new Error("no message");
    const [t] = await db
      .select()
      .from(threads)
      .where(eq(threads.rootMessageId, m.threadId ?? m.id));
    return { m, t };
  };
  type State = Awaited<ReturnType<typeof state>>;
  const statements = ({ m, t }: State) => [
    sql`update messages set body = ${m.body}, meta = ${JSON.stringify(m.meta)}::jsonb,
      edited_at = ${m.editedAt?.toISOString() ?? null}::timestamptz,
      deleted_at = ${m.deletedAt?.toISOString() ?? null}::timestamptz where id = ${m.id}::uuid`,
    ...(t ? [sql`update threads set title = ${t.title}, title_auto = ${t.titleAuto} where id = ${t.id}::uuid`] : []),
  ];
  const before = await state();
  const its = new Set<unknown>([messageId, before.m.threadId ?? messageId, ...reachedBy]);
  await change();
  const after = await state();
  for (const q of statements(before)) await db.execute(q);

  let committed = false;
  // The class every select is of: also the ones of a transaction, which runs the commit itself.
  const select = Object.getPrototypeOf(db.select().from(messages)) as { for: (...args: unknown[]) => unknown };
  const base = Object.hasOwn(select, "for") ? select : (Object.getPrototypeOf(select) as typeof select);
  const own = base.for;
  type Query = PromiseLike<unknown> & { toSQL: () => { params: unknown[] } };
  base.for = function (this: { session: { execute: (q: unknown) => Promise<unknown> } }, ...args: unknown[]) {
    const query = own.apply(this, args) as Query;
    if (!query.toSQL().params.some((p) => its.has(p))) return query;
    const commit = async () => {
      if (committed) return;
      committed = true;
      for (const q of statements(after)) await this.session.execute(q);
    };
    return commit().then(() => query);
  } as typeof base.for;
  try {
    return await write();
  } finally {
    base.for = own;
    if (!committed) for (const q of statements(after)) await db.execute(q);
  }
}
