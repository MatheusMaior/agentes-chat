import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { eq, rowsOf, schema, sql } from "@agenteschat/db";
import {
  addChannelMember,
  assessThread,
  cancelRun,
  createCodeSession,
  createMission,
  createThreadFromRange,
  DELETED_MESSAGE_DAYS,
  deleteMessage,
  drainOutbox,
  editMessage,
  getMissionFiles,
  listNotifications,
  type MachineHub,
  notifyMessage,
  postPersonMessage,
  pruneMessageVersions,
  requestFilesSync,
  restoreMessage,
  syncMissionFiles,
} from "../src";
import { indexSource } from "../src/search";
import { addMember, type Fixture, setup } from "./fixtures";
import { missionRunner, pairedMachine } from "./mission-helpers";

/** What takes its name from a thread's title or from a message, and follows when the message is edited or deleted. */

let f: Fixture;
afterEach(() => f?.close());

const deps = () => ({ db: f.db, pubsub: f.pubsub, artifacts: f.artifactDeps });
const post = (body: string, threadId?: string, userId = f.owner.id, channelId = f.general.id) =>
  postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, f.org.id, channelId, { body, threadId });
const edit = (id: string, body: string) => editMessage(deps(), f.owner.id, f.org.id, id, { body });
const remove = (id: string) => deleteMessage(deps(), f.owner.id, f.org.id, id);
const restore = (id: string) => restoreMessage(deps(), f.owner.id, f.org.id, id);
const eraseLater = () => pruneMessageVersions({ db: f.db }, new Date(Date.now() + (DELETED_MESSAGE_DAYS + 1) * 864e5));
/** Every job, the ones due later too. */
const runJobs = async () => {
  await f.db.update(schema.outbox).set({ nextAttemptAt: new Date(0) });
  await drainOutbox(f.db, f.handlers);
};
/** The tables, whichever they are, with a row that says `word`: all but a run's own record of what its model read. */
const saying = async (word: string) => {
  const names = rowsOf<{ name: string }>(
    await f.db.execute(sql`select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition
        and c.relname not in ('agent_runs', 'agent_run_steps') order by 1`),
  );
  const each = names.map(
    ({ name }) =>
      sql`select ${name}::text as name where exists (select 1 from ${sql.identifier(name)} x where to_jsonb(x)::text like ${`%${word}%`})`,
  );
  return rowsOf<{ name: string }>(await f.db.execute(sql.join(each, sql` union all `))).map((r) => r.name);
};
const WORDS = ["abacaxi", "berinjela"];
/** Titles a thread with every one of `WORDS` it is given to read. */
const titler: NonNullable<Parameters<typeof setup>[0]>["reply"] = (request) => {
  const read = JSON.stringify(request.messages);
  return {
    chunks: [
      JSON.stringify({ title: ["Compra", ...WORDS.filter((w) => read.includes(w))].join(" "), resolved: false }),
    ],
  };
};
const titleOf = async (rootId: string) =>
  (await f.db.select().from(schema.threads).where(eq(schema.threads.rootMessageId, rootId)))[0]?.title;

/** Bia, in the channel, whom `@bia` names. */
async function colleague() {
  const user = await addMember(f.db, f.org.id, "member", "Bia");
  const own = eq(schema.organizationMembers.userId, user.id);
  await f.db.update(schema.organizationMembers).set({ handle: "bia" }).where(own);
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: user.id });
  return user;
}

/** A thread whose title, inbox items and mission file say what its first message and its reply say. */
async function named() {
  f = await setup({ machines: true, missionTools: true, reply: titler });
  const bia = await colleague();
  const root = await post("quero abacaxi");
  const reply = await post("e berinjela", root.id);
  await post("anotado", root.id, bia.id);
  await assessThread(f.context, { orgId: f.org.id, threadRootId: root.id });
  const runner = missionRunner(f.machineHub as MachineHub);
  await runner.hello((await pairedMachine(f)).token);
  const mission = await createMission(f.missionDeps, f.owner.id, f.org.id, {
    agentId: f.agent.id,
    threadId: root.id,
    goal: "Fazer a feira",
  });
  await syncMissionFiles(f.missionDeps, mission.id);
  for (const body of ["pronto", "@bia olha aqui"]) {
    const { id } = await post(body, root.id);
    await notifyMessage(deps(), f.org.id, id);
  }
  const labels = async () => {
    const { items } = await listNotifications(deps(), bia.id, f.org.id);
    expect(items.map((n) => n.kind).sort()).toEqual(["mention", "thread_reply"]);
    return [...new Set(items.map((n) => n.source.label))];
  };
  const file = async () => {
    const { files } = await getMissionFiles(f.missionDeps, f.owner.id, f.org.id, mission.id);
    return files.find((x) => x.name === "mission.md")?.content ?? "";
  };
  const there = () => [...runner.files].find(([path]) => path.endsWith("mission.md")) ?? ["", ""];
  return { root, reply, runner, mission, labels, file, there };
}

describe("a thread's name", () => {
  for (const [first, second, back] of [
    ["root", "reply", "root"],
    ["root", "reply", "reply"],
    ["reply", "root", "root"],
    ["reply", "root", "reply"],
  ] as const)
    test(`${first} then ${second} deleted, ${back} back: nothing named by the thread says what the other said`, async () => {
      const t = await named();
      const ids = { root: t.root.id, reply: t.reply.id };
      const word = { root: "abacaxi", reply: "berinjela" };
      const gone = back === "root" ? "reply" : "root";
      expect(await titleOf(ids.root)).toBe("Compra abacaxi berinjela");
      expect(await t.labels()).toEqual(["Compra abacaxi berinjela"]);
      expect(await t.file()).toContain("Compra abacaxi berinjela\n\nquero abacaxi");
      expect(t.there()[1]).toBe(await t.file());

      await remove(ids[first]);
      expect(await saying(word[first])).toEqual(["message_versions"]);
      await remove(ids[second]);
      expect(await saying(word[second])).toEqual(["message_versions"]);

      await restore(ids[back]);
      expect(await saying(word[gone])).toEqual(["message_versions"]);
      expect(await t.labels()).toEqual([back === "root" ? "quero abacaxi" : f.general.name]);
      expect((await t.file()).includes("quero abacaxi")).toBe(back === "root");

      await runJobs();
      expect(await titleOf(ids.root)).toBe(`Compra ${word[back]}`);
      expect(await t.labels()).toEqual([`Compra ${word[back]}`]);
      expect(await t.file()).toContain(`## Origin\nCompra ${word[back]}`);
      await syncMissionFiles(f.missionDeps, t.mission.id);
      expect(t.there()[1]).toBe(await t.file());

      await eraseLater();
      expect(await saying(word[gone])).toEqual([]);
    });

  test("a title the model writes again after an edit is the one inboxes and the mission file say", async () => {
    const t = await named();
    await edit(t.reply.id, "e tomate");
    await runJobs();
    expect(await titleOf(t.root.id)).toBe("Compra abacaxi");
    expect(await t.labels()).toEqual(["Compra abacaxi"]);
    expect(await t.file()).not.toContain("berinjela");
  });

  test("a mission's name given where the model's title went is not the model's to replace", async () => {
    f = await setup({ machines: true, missionTools: true, reply: titler });
    const root = await post("quero abacaxi");
    const reply = await post("e berinjela", root.id);
    await post("anotado", root.id);
    await assessThread(f.context, { orgId: f.org.id, threadRootId: root.id });
    await remove(reply.id);
    await missionRunner(f.machineHub as MachineHub).hello((await pairedMachine(f)).token);
    const input = { agentId: f.agent.id, threadId: root.id, title: "Feira", goal: "Fazer a feira" };
    await createMission(f.missionDeps, f.owner.id, f.org.id, input);
    await assessThread(f.context, { orgId: f.org.id, threadRootId: root.id });
    expect(await titleOf(root.id)).toBe("Feira");
  });
});

describe("a mission's file", () => {
  test("its computer away, or the file edited there: our copy and what we keep of the edit say none of it", async () => {
    const t = await named();
    const [path, text] = t.there();
    t.runner.files.set(path as string, `${text}\numa nota à mão\n`);
    await remove(t.root.id);
    const [mission] = await f.db.select().from(schema.missions);
    expect(mission?.filesDirtyAt).not.toBeNull();
    expect(await t.file()).not.toContain("abacaxi");
    await syncMissionFiles(f.missionDeps, t.mission.id);
    const { editedOnMachine } = await getMissionFiles(f.missionDeps, f.owner.id, f.org.id, t.mission.id);
    expect(editedOnMachine[0]).toMatchObject({ name: "mission.md", diff: "+ uma nota à mão" });
    expect(t.there()[1]).toBe(await t.file());
    expect(await saying("abacaxi")).toEqual(["message_versions"]);
  });

  test("two changes in one window are one job, which never runs before the last of them", async () => {
    await named();
    const [mission] = await f.db.select().from(schema.missions);
    if (!mission) throw new Error("no mission");
    const jobs = () => f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "mission.sync_files"));
    await f.db.delete(schema.outbox);
    const start = Math.ceil(Date.now() / 5000) * 5000 + 60_000;
    try {
      for (const at of [start + 3000, start + 7999]) {
        setSystemTime(at);
        await requestFilesSync(f.db, mission);
        const due = await jobs();
        expect(due).toHaveLength(1);
        expect(due[0]?.nextAttemptAt.getTime()).toBeGreaterThan(at);
      }
    } finally {
      setSystemTime();
    }
  });

  test("deleted while the file was being written: our copy doesn't go back to the old words", async () => {
    const t = await named();
    const [mission] = await f.db.select().from(schema.missions);
    if (!mission) throw new Error("no mission");
    await requestFilesSync(f.db, mission);
    await Bun.sleep(2);
    let first = true;
    const hub = f.missionDeps.hub;
    if (!hub) throw new Error("no hub");
    const slow = {
      status: hub.status.bind(hub),
      call: async (...args: Parameters<typeof hub.call>) => {
        if (first) {
          first = false;
          await remove(t.root.id);
        }
        return hub.call(...args);
      },
    } as unknown as typeof hub;
    await syncMissionFiles({ ...f.missionDeps, hub: slow }, mission.id);
    expect(await t.file()).not.toContain("abacaxi");
    await syncMissionFiles(f.missionDeps, mission.id);
    expect(t.there()[1]).toBe(await t.file());
  });

  // Two syncs of a mission run side by side: the one that read the old words may write the computer last.
  for (const [older, order] of [
    ["writing once the newer one ended", "last"],
    ["writing and ending before the newer one stores its copy", "first"],
    ["storing its copy before the newer one, and looking at it after", "around"],
  ] as const)
    test(`deleted between two syncs that cross, the older one ${older}: the computer gets the new words`, async () => {
      const t = await named();
      const [mission] = await f.db.select().from(schema.missions);
      const hub = f.missionDeps.hub;
      if (!mission || !hub) throw new Error("no mission");
      // Words the computer doesn't have yet, so the older one writes.
      await edit(t.root.id, "quero abacaxi maduro");
      await requestFilesSync(f.db, mission);
      await Bun.sleep(2);
      const sync = (call: (op: string, go: () => Promise<unknown>) => Promise<unknown>) => {
        const held = {
          status: hub.status.bind(hub),
          call: (...args: Parameters<typeof hub.call>) => call((args[1] as { op: string }).op, () => hub.call(...args)),
        } as unknown as typeof hub;
        return syncMissionFiles({ ...f.missionDeps, hub: held }, mission.id);
      };
      const [reached, mayWrite, stored, newerEnded] = [0, 1, 2, 3].map(() => Promise.withResolvers<void>());
      if (!reached || !mayWrite || !stored || !newerEnded) throw new Error("no gates");
      let wrote = false;
      const first = sync(async (op, go) => {
        if (op === "write" && !wrote) {
          wrote = true;
          reached.resolve();
          await mayWrite.promise;
        } else if (wrote && order === "around") {
          // Its next file: the one it wrote is stored.
          stored.resolve();
          await newerEnded.promise;
        }
        return go();
      });
      await reached.promise;
      await remove(t.root.id);
      await sync(async (op, go) => {
        const answer = await go();
        if (op === "write" && order !== "last") {
          mayWrite.resolve();
          await (order === "first" ? first : stored.promise);
        }
        return answer;
      });
      newerEnded.resolve();
      mayWrite.resolve();
      await first;
      const [row] = await f.db.select().from(schema.missions);
      expect(row?.filesDirtyAt).not.toBeNull();
      await syncMissionFiles(f.missionDeps, mission.id);
      expect(t.there()[1]).not.toContain("abacaxi");
      expect(t.there()[1]).toBe(await t.file());
    });
});

test("search finds none of the old words from the change on, in what the message named either", async () => {
  f = await setup();
  const m = await post("quero abacaxi");
  const range = { orgId: f.org.id, channelId: f.general.id, firstMessageId: m.id, lastMessageId: m.id };
  const thread = await createThreadFromRange(deps(), f.owner.id, range);
  await indexSource(f.context, { orgId: f.org.id, kind: "message", sourceId: thread.id });
  await runJobs();
  expect(await saying("abacaxi")).toContain("search_documents");
  await edit(m.id, "quero berinjela");
  expect(await saying("abacaxi")).toEqual(["message_versions"]);
  await runJobs();
  expect(await saying("berinjela")).toContain("search_documents");
  await remove(m.id);
  expect(await saying("berinjela")).toEqual(["message_versions"]);
});

test("the note that a task was stopped calls it by its thread as it is now", async () => {
  f = await setup({ reply: titler });
  const ask = await post("@dev quero abacaxi");
  const [run] = await f.db.select().from(schema.agentRuns);
  if (!run) throw new Error("no run");
  await cancelRun(deps(), f.owner.id, f.org.id, run.id);
  const note = async () => {
    const rows = await f.db.select().from(schema.messages);
    const m = rows.find((r) => (r.meta.notice as { kind?: string } | undefined)?.kind === "run_stopped");
    const notice = m?.meta.notice as { text: string; refs: { label: string } };
    expect(m?.body).toBe(notice.text);
    return [notice.refs.label, notice.text.includes("abacaxi")];
  };
  expect(await note()).toEqual(["@dev quero abacaxi", true]);
  await remove(ask.id);
  expect(await note()).toEqual(["", false]);
  await restore(ask.id);
  expect(await note()).toEqual(["@dev quero abacaxi", true]);
  // Named by a title a model wrote from another message.
  const reply = await post("@dev e berinjela", ask.id);
  await assessThread(f.context, { orgId: f.org.id, threadRootId: ask.id });
  await f.db.delete(schema.messages).where(sql`${schema.messages.meta}->'notice' is not null`);
  const [asked] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, reply.id));
  await cancelRun(deps(), f.owner.id, f.org.id, asked?.id as string);
  expect(await note()).toEqual(["Compra abacaxi berinjela", true]);
  await remove(reply.id);
  expect(await note()).toEqual(["@dev quero abacaxi", true]);
});

test("a code session named by its request is named by what it says now; a name somebody gave stays", async () => {
  f = await setup();
  const [machine] = await f.db.insert(schema.machines).values({ orgId: f.org.id, name: "Mac" }).returning();
  await f.db
    .update(schema.agents)
    .set({ brain: "claude_code", machineId: machine?.id })
    .where(eq(schema.agents.id, f.agent.id));
  const open = async (title?: string) => {
    let request = "";
    const session = await createCodeSession(
      {
        ...deps(),
        postRequest: async (channelId, rootId, text) => {
          request = (await post(text, rootId, f.owner.id, channelId)).id;
        },
      },
      f.owner.id,
      f.org.id,
      { agentId: f.agent.id, repo: "hello-world", text: "conserta o 🍍 abacaxi. Rápido.", title },
    );
    const names = async () => {
      const [row] = await f.db.select().from(schema.codeSessions).where(eq(schema.codeSessions.id, session.id));
      const [root] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, session.rootId));
      return [row?.title, root?.body, (root?.meta.codeSession as { title: string } | undefined)?.title];
    };
    return { request, names, rootId: session.rootId, channelId: session.channelId };
  };
  const [own, given] = [await open(), await open("Fruta")];
  const all = (title: string) => [title, `Code session: ${title}`, title];
  // A later message never names it.
  const later = await post("depois", own.rootId, f.owner.id, own.channelId);
  await edit(later.id, "depois disso");
  for (const s of [own, given]) {
    const kept = s === given ? all("Fruta") : null;
    expect(await s.names()).toEqual(kept ?? all("Conserta o 🍍 abacaxi"));
    await edit(s.request, "conserta a berinjela");
    expect(await s.names()).toEqual(kept ?? all("Conserta a berinjela"));
    await remove(s.request);
    expect(await s.names()).toEqual(kept ?? all("Code session"));
    await restore(s.request);
    expect(await s.names()).toEqual(kept ?? all("Conserta a berinjela"));
  }
});

test("changed while an item was being written: it says what the message says and what its thread is called now", async () => {
  f = await setup();
  const bia = await colleague();
  const root = await post("feira");
  const titled = (title: string) =>
    f.db
      .insert(schema.threads)
      .values({ orgId: f.org.id, channelId: f.general.id, rootMessageId: root.id, title, titleAuto: true })
      .onConflictDoUpdate({
        target: [schema.threads.orgId, schema.threads.rootMessageId],
        set: { title, titleAuto: true },
      });
  const inbox = async () =>
    (await listNotifications(deps(), bia.id, f.org.id)).items.map((n) => [n.latest.text, n.source.label]);
  const other = await post("e berinjela", root.id);
  for (const [change, says] of [
    [(id: string) => edit(id, "@bia e o tomate?"), [["@bia e o tomate?", "Compra berinjela"]]],
    [remove, []],
    [() => remove(other.id), [["@bia e o abacaxi?", "feira"]]],
  ] as const) {
    await titled("Compra berinjela");
    const m = await post("@bia e o abacaxi?", root.id);
    // The change lands after the message and its thread's name were read, right before the item is written.
    let done = false;
    const db = new Proxy(f.db, {
      get: (target, key) => {
        const own = Reflect.get(target, key);
        if (key !== "select") return own;
        return (...args: Parameters<typeof target.select>) => {
          const query = target.select(...args);
          const from = query.from.bind(query);
          query.from = ((table: Parameters<typeof from>[0]) => {
            if (done || (table as unknown) !== schema.notifications) return from(table);
            done = true;
            const at = { where: () => ({ limit: () => change(m.id).then(() => []) }) };
            return at as unknown as ReturnType<typeof from>;
          }) as typeof query.from;
          return query;
        };
      },
    });
    await notifyMessage({ ...deps(), db }, f.org.id, m.id);
    expect(done).toBe(true);
    expect(await inbox()).toEqual(says.map((x) => [...x]));
    await f.db.delete(schema.notifications);
  }
});
