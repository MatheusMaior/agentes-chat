import { afterEach, expect, test } from "bun:test";
import { eq, rowsOf, schema, sql } from "@agenteschat/db";
import {
  addChannelMember,
  cancelRun,
  createAgent,
  createMission,
  createThreadFromRange,
  DELETED_MESSAGE_DAYS,
  deleteMessage,
  drainOutbox,
  editMessage,
  getMissionFiles,
  type MachineHub,
  notifyMessage,
  notifyReaction,
  postPersonMessage,
  pruneMessageVersions,
  requestFilesSync,
  restoreMessage,
  rewriteAllCopies,
  syncMissionFiles,
} from "../src";
import { handOffRequest, workRequest } from "../src/messages";
import { onMessageWhileWaiting } from "../src/waits";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";
import { missionRunner, pairedMachine } from "./mission-helpers";
import { besideUncommitted } from "./uncommitted";

/** What is written from a message read just before, while a person edits or deletes it (ADR 0336). */

let f: Fixture;
afterEach(() => f?.close());

type Extra = Partial<Parameters<typeof postPersonMessage>[4]>;
const deps = () => ({ db: f.db, pubsub: f.pubsub, artifacts: f.artifactDeps });
const post = (body: string, extra: Extra = {}, userId = f.owner.id, more: { judge?: never } = {}) =>
  postPersonMessage({ db: f.db, pubsub: f.pubsub, ...more }, userId, f.org.id, f.general.id, { body, ...extra });
const edit = (id: string, body: string) => editMessage(deps(), f.owner.id, f.org.id, id, { body });
const remove = (id: string) => deleteMessage(deps(), f.owner.id, f.org.id, id);
const beside = <T>(id: string, write: () => Promise<T>, change = (): Promise<unknown> => remove(id), by?: string[]) =>
  besideUncommitted(f.db, id, change, write, by);
const eraseLater = () => pruneMessageVersions({ db: f.db }, new Date(Date.now() + (DELETED_MESSAGE_DAYS + 1) * 864e5));
const colleague = async () => {
  const user = await addMember(f.db, f.org.id, "member", "Bia");
  await f.db
    .update(schema.organizationMembers)
    .set({ handle: "bia" })
    .where(eq(schema.organizationMembers.userId, user.id));
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: user.id });
  return user;
};
const row = async (id: string) => {
  const [m] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, id));
  if (!m) throw new Error("no row");
  return m;
};
/** The tables, whichever they are, with a row that says `word`. */
const saying = async (word: string) => {
  const names = rowsOf<{ name: string }>(
    await f.db.execute(sql`select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition order by 1`),
  );
  const each = names.map(
    ({ name }) =>
      sql`select ${name}::text as name where exists (select 1 from ${sql.identifier(name)} x where to_jsonb(x)::text like ${`%${word}%`})`,
  );
  return rowsOf<{ name: string }>(await f.db.execute(sql.join(each, sql` union all `))).map((r) => r.name);
};
/** A judge that takes its time: `change` lands before it says nothing. */
const slowJudge = (change: () => Promise<unknown>) => {
  const judge = {
    name: "slow",
    asked: 0,
    ask: async () => {
      if (judge.asked++ === 0) await change();
      throw new Error("no answer");
    },
  };
  return judge;
};

test("a reply and a quote sent while a judge reads them say what the quoted message says by then", async () => {
  f = await setup();
  const bia = await colleague();
  const ops = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Ops", handle: "ops", role: "Ops", instructions: "x", credentialId: f.agent.credentialId },
    { model: "claude-sonnet-5-5" },
  );
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: ops.id });
  const send = async (id: string, change: () => Promise<unknown>, passage: string) => {
    const judge = slowJudge(change);
    const sent = await post(
      `> ${passage}\n\n@dev @ops olhem`,
      { replyTo: id, quotes: [{ text: passage, messageId: id }] },
      bia.id,
      { judge: judge as never },
    );
    expect(judge.asked).toBeGreaterThan(0);
    // What the app that sent it is answered with, too.
    expect(sent.meta.replyTo).toEqual((await row(sent.id)).meta.replyTo);
    return (await row(sent.id)).meta as { replyTo: object; quotes: { source: object }[] };
  };
  const edited = await post("o prazo é sexta");
  const after = await send(edited.id, () => edit(edited.id, "o prazo é segunda"), "prazo é sexta");
  expect(after.replyTo).toMatchObject({ excerpt: "o prazo é segunda" });
  expect(after.quotes[0]?.source).toMatchObject({ editedSince: true });

  const said = await post("a senha do cofre: abacaxi");
  const meta = await send(said.id, () => remove(said.id), "a senha do cofre");
  expect(meta.replyTo).toMatchObject({ messageId: said.id, excerpt: "", authorName: "", deleted: true });
  expect(meta.quotes[0]?.source).toMatchObject({ deleted: true });
  expect(await saying("abacaxi")).toEqual(["message_versions"]);
  await drainOutbox(f.db, f.handlers);
  await eraseLater();
  expect(await saying("abacaxi")).toEqual([]);
});

test("a reply sent beside a delete that hasn't committed waits for it, a later one of a long channel's job too", async () => {
  f = await setup();
  const said = await post("abacaxi");
  const sent = await beside(said.id, () => post("sim", { replyTo: said.id }));
  expect((await row(sent.id)).meta.replyTo).toMatchObject({ deleted: true, excerpt: "" });

  const other = await post("berinjela");
  const reply = await post("sim", { replyTo: other.id });
  const start = { at: new Date(Date.parse(other.createdAt) - 1000).toISOString(), id: other.id };
  await beside(other.id, () => rewriteAllCopies(f.db, f.org.id, other.id, start));
  expect((await row(reply.id)).meta.replyTo).toMatchObject({ deleted: true, excerpt: "" });
});

test("a message brought back beside the delete of the one it answers says that one is gone", async () => {
  f = await setup();
  const said = await post("abacaxi");
  const reply = await post("sim", { replyTo: said.id });
  await remove(reply.id);
  await beside(said.id, () => restoreMessage(deps(), f.owner.id, f.org.id, reply.id));
  expect((await row(reply.id)).meta.replyTo).toMatchObject({ deleted: true, excerpt: "" });
});

test("an agent's report quotes no request that is being deleted", async () => {
  f = await setup();
  const said = await post("@dev quero abacaxi");
  const workId = crypto.randomUUID();
  await f.db.execute(sql`alter table agent_runs drop constraint if exists agent_runs_work_id_agent_works_id_fk`);
  await f.db.update(schema.agentRuns).set({ workId }).where(eq(schema.agentRuns.triggerMessageId, said.id));
  const byWork = () => f.db.transaction((tx) => workRequest(tx, f.org.id, f.general.id, workId));
  expect(await byWork()).toMatchObject({ messageId: said.id, excerpt: "@dev quero abacaxi" });
  expect(await beside(said.id, byWork, undefined, [workId])).toBeNull();

  const asked = await post("quero berinjela", { meta: { handOffThread: true } });
  const byRoot = () => f.db.transaction((tx) => handOffRequest(tx, f.org.id, f.general.id, asked.id));
  expect(await byRoot()).toMatchObject({ messageId: asked.id });
  expect(await beside(asked.id, byRoot)).toBeNull();
});

test("a thread made from a range is named by what its first message says by then", async () => {
  f = await setup();
  const m = await post("quero abacaxi");
  const range = { orgId: f.org.id, channelId: f.general.id, firstMessageId: m.id, lastMessageId: m.id };
  const made = () => createThreadFromRange(deps(), f.owner.id, range);
  expect((await beside(m.id, made, () => edit(m.id, "quero berinjela"))).title).toBe("quero berinjela");
  expect((await beside(m.id, made)).title).toBe("Thread");
});

test("the note that a task was stopped names its thread as it is by then", async () => {
  f = await setup();
  const ask = await post("@dev quero abacaxi");
  const [run] = await f.db.select().from(schema.agentRuns);
  await beside(ask.id, () => cancelRun(deps(), f.owner.id, f.org.id, run?.id as string));
  const rows = await f.db.select().from(schema.messages);
  const note = rows.find((r) => (r.meta.notice as { kind?: string } | undefined)?.kind === "run_stopped");
  expect(note?.body).toContain("stopped your task");
  expect(note?.body).not.toContain("abacaxi");
  expect(JSON.stringify(note?.meta)).not.toContain("abacaxi");
});

test("an inbox item written beside a change that hasn't committed is written again: the message, its thread's name, a reaction", async () => {
  f = await setup();
  const bia = await colleague();
  const said = await post("@bia e o abacaxi?");
  await beside(said.id, () => notifyMessage(deps(), f.org.id, said.id));
  expect(await f.db.select().from(schema.notifications)).toEqual([]);

  const root = await post("feira");
  const named = await post("e berinjela", { threadId: root.id });
  await f.db
    .insert(schema.threads)
    .values({ orgId: f.org.id, channelId: f.general.id, rootMessageId: root.id, title: "Compra", titleAuto: true })
    .onConflictDoUpdate({
      target: [schema.threads.orgId, schema.threads.rootMessageId],
      set: { title: "Compra berinjela", titleAuto: true },
    });
  const reply = await post("@bia olha", { threadId: root.id });
  await beside(named.id, () => notifyMessage(deps(), f.org.id, reply.id));
  const labels = async () => (await f.db.select().from(schema.notifications)).map((n) => n.source.label);
  expect(await labels()).toEqual(["feira"]);
  await f.db.delete(schema.notifications);

  const liked = await post("quero abacaxi");
  await f.db
    .insert(schema.messageReactions)
    .values({ orgId: f.org.id, messageId: liked.id, userId: bia.id, reaction: "+1" });
  const react = () => notifyReaction(deps(), { orgId: f.org.id, messageId: liked.id, userId: bia.id });
  await react();
  expect(await f.db.select().from(schema.notifications)).toMatchObject([{ latest: { quote: "quero abacaxi" } }]);
  await f.db.delete(schema.notifications);
  await beside(liked.id, react);
  expect(await f.db.select().from(schema.notifications)).toEqual([]);
});

test("the note of a browser help a message ended says what the message says once the judge has read it", async () => {
  f = await setup();
  await post("@dev começa");
  const [run] = await f.db.select().from(schema.agentRuns);
  if (!run) throw new Error("no run");
  const computer = await pairMachine(deps(), f.owner.id, f.org.id);
  const help = async (change: (id: string) => Promise<unknown>) => {
    const id = crypto.randomUUID();
    await f.db.insert(schema.browserHandoffs).values({
      id,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: run.id,
      machineId: computer.machineId,
      kind: "ask",
      status: "pending",
      instructions: "Entre na conta",
      expiresAt: new Date(Date.now() + 60_000),
    });
    const said = await post("pronto, a senha é abacaxi", { meta: { steeredRunIds: [run.id] } });
    const judge = {
      name: "slow",
      ask: async () => {
        await change(said.id);
        return { intent: { choice: "done", probabilities: { done: 1 } } };
      },
    };
    const waiting = {
      ...run,
      status: "waiting_input" as const,
      transcript: { pending: { calls: [{ name: "browser_ask_person", waitId: id }] } },
    };
    const told = await onMessageWhileWaiting(
      { ...deps(), judge: judge as never },
      waiting as never,
      await row(said.id),
    );
    expect(told).toEqual({ waitKind: "browser_handoff", outcome: "resolved" });
    const [ended] = await f.db.select().from(schema.browserHandoffs).where(eq(schema.browserHandoffs.id, id));
    return ended?.note;
  };
  expect(await help((id) => edit(id, "pronto"))).toBe("pronto");
  expect(await help(remove)).toBe("");
});

test("a mission's file written beside a delete that hasn't committed says none of it, on its computer too after the next sync", async () => {
  f = await setup({ machines: true, missionTools: true });
  const root = await post("quero abacaxi");
  await post("anotado", { threadId: root.id });
  const runner = missionRunner(f.machineHub as MachineHub);
  await runner.hello((await pairedMachine(f)).token);
  const mission = await createMission(f.missionDeps, f.owner.id, f.org.id, {
    agentId: f.agent.id,
    threadId: root.id,
    goal: "Fazer a feira",
  });
  const sync = () => syncMissionFiles(f.missionDeps, mission.id);
  const dirty = async () => (await f.db.select().from(schema.missions))[0]?.filesDirtyAt;
  await sync();
  // As it reads now: nothing more to write.
  expect(await dirty()).toBeNull();
  const [stored] = await f.db.select().from(schema.missions);
  await requestFilesSync(f.db, stored as never);
  await beside(root.id, async () => {
    await Bun.sleep(5);
    await sync();
  });
  const { files } = await getMissionFiles(f.missionDeps, f.owner.id, f.org.id, mission.id);
  expect(files.find((x) => x.name === "mission.md")?.content).not.toContain("abacaxi");
  expect(await dirty()).not.toBeNull();
  await sync();
  expect(JSON.stringify([...runner.files])).not.toContain("abacaxi");
});
