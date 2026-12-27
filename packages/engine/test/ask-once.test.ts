import { afterEach, describe, expect, test } from "bun:test";
import { and, desc, eq, schema } from "@agenteschat/db";
import { type ModelRequest, systemText } from "@agenteschat/providers";
import {
  type Agent,
  addChannelMember,
  buildRunContext,
  cancelRun,
  continueRun,
  createAgent,
  createChannel,
  createFileArtifact,
  createThreadFromRange,
  deliverNoticeToRun,
  drainOutbox,
  ForbiddenError,
  insertMessage,
  learnRun,
  listArtifacts,
  openPersonAgentDm,
  postPersonMessage,
  removeChannelMember,
  ValidationError,
} from "../src";
import { catchUpText } from "../src/catch-up";
import { triageSnapshot } from "../src/catch-up-triage";
import { askedFromOutside } from "../src/outsider";
import { loadTalkerSnapshot } from "../src/talker-snapshot";
import { addMember, type Fixture, setup } from "./fixtures";

type Post = Parameters<typeof postPersonMessage>[4];

let f: Fixture;
let ada: Agent;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

/** The fixture's `@dev` is in #general; Ada isn't. */
async function start(options: Parameters<typeof setup>[0] = {}) {
  f = await setup({ reply: () => ({ chunks: ["The images are too big."] }), ...options });
  ada = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    {
      name: "Ada",
      handle: "ada",
      role: "Speed",
      instructions: "ADA-ONLY: watch page speed.",
      credentialId: f.credential.id,
      audienceMode: "everyone",
    },
    { model: "claude-sonnet-5-5" },
  );
}

const post = (input: Post, userId = f.owner.id, channelId = f.general.id) =>
  postPersonMessage(f, userId, f.org.id, channelId, input);
const ask = (input: Partial<Post> = {}, userId = f.owner.id) =>
  post({ body: "@ada why is this page slow?", askOnce: [ada.id], ...input }, userId);
const adasRuns = () =>
  f.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.agentId, ada.id))
    .orderBy(desc(schema.agentRuns.createdAt));
const adasRun = async () => {
  const [run] = await adasRuns();
  if (!run) throw new Error("Ada has no run");
  return run;
};
const settled = () => drainOutbox(f.db, f.handlers);
/** All the model read in Ada's last call: her own instructions are in no other agent's prompt. */
const read = () => {
  const request = f.provider.calls
    .map((c) => c.request)
    .filter((r) => systemText(r.system).includes("ADA-ONLY"))
    .at(-1);
  if (!request) throw new Error("Ada read nothing");
  return { text: `${systemText(request.system)}\n${JSON.stringify(request.messages)}`, request };
};
const toolNames = (request: ModelRequest) => (request.tools ?? []).map((t) => t.name);

describe("an agent asked once from outside the channel", () => {
  test("answers that message in the channel and stays out of it", async () => {
    await start();
    await ask();
    await settled();
    const run = await adasRun();
    expect(run.status).toBe("done");
    const [answer] = await f.db.select().from(schema.messages).where(eq(schema.messages.agentRunId, run.id));
    expect(answer).toMatchObject({ body: "The images are too big.", channelId: f.general.id, threadId: null });
    const members = await f.db
      .select()
      .from(schema.channelMembers)
      .where(and(eq(schema.channelMembers.channelId, f.general.id), eq(schema.channelMembers.agentId, ada.id)));
    expect(members).toEqual([]);
    // The next mention is only words again.
    await post({ body: "@ada and this one?" });
    await settled();
    expect(await adasRuns()).toHaveLength(1);
  });

  test("without the ask, her name in a message starts nothing", async () => {
    await start();
    await ask({ askOnce: undefined });
    expect(await adasRuns()).toEqual([]);
  });

  test("reads the message, and nothing else of the channel", async () => {
    await start({ contextTools: true });
    await f.db.update(schema.channels).set({ topic: "TOPIC-SECRET" }).where(eq(schema.channels.id, f.general.id));
    await addMember(f.db, f.org.id, "member", "caio").then((u) =>
      addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: u.id }).catch(() => {}),
    );
    const earlier = await post({ body: "EARLIER-SECRET", quiet: true });
    await post({ body: "ELSEWHERE-SECRET", threadId: earlier.id, quiet: true });
    await f.db.insert(schema.contextItems).values({
      orgId: f.org.id,
      kind: "note",
      scopeType: "agent",
      scopeId: ada.id,
      agentId: ada.id,
      channelIds: [f.general.id],
      content: "MEMORY-SECRET about why the page is slow",
      pinned: true,
    });
    await ask();
    await post({ body: "LATER-SECRET", quiet: true });
    await settled();
    const { text } = read();
    expect(text).toContain("why is this page slow?");
    expect(text).toContain("which you are not in");
    for (const secret of ["EARLIER", "ELSEWHERE", "MEMORY", "LATER", "TOPIC"])
      expect(text).not.toContain(`${secret}-SECRET`);
    expect(text).not.toContain("@dev");
    expect(text).not.toContain("caio");
  });

  test("asked in a thread, reads that thread whole", async () => {
    await start();
    await post({ body: "OTHER-SECRET", quiet: true });
    const root = await post({ body: "The page is live", quiet: true });
    await post({ body: "It has forty pictures", threadId: root.id, quiet: true });
    await ask({ threadId: root.id });
    await settled();
    const { text } = read();
    expect(text).toContain("The page is live");
    expect(text).toContain("It has forty pictures");
    expect(text).not.toContain("OTHER-SECRET");
  });

  test("asked in a thread made from the channel's talk, reads only what is in the thread", async () => {
    await start();
    const first = await post({ body: "RANGE-SECRET", quiet: true });
    const last = await post({ body: "RANGE-SECRET too", quiet: true });
    const thread = await createThreadFromRange(f, f.owner.id, {
      orgId: f.org.id,
      channelId: f.general.id,
      firstMessageId: first.id,
      lastMessageId: last.id,
      title: "Speed",
    });
    await ask({ threadId: thread.id });
    await settled();
    expect(read().text).not.toContain("RANGE-SECRET");
  });

  test("what another agent did in the channel stays out of what she reads", async () => {
    await start();
    await post({ body: "@dev check it" });
    await settled();
    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, f.agent.id));
    if (!run) throw new Error("no run");
    await f.db.insert(schema.agentRunSteps).values({
      orgId: f.org.id,
      runId: run.id,
      seq: 900,
      kind: "tool_result",
      data: { name: "read_file", content: "STEP-SECRET", isError: false },
    });
    const [reply] = await f.db.select().from(schema.messages).where(eq(schema.messages.agentRunId, run.id));
    // Quoting that agent's answer shows what was quoted, not what its run did.
    await ask({ replyTo: reply?.id });
    await settled();
    expect(read().text).not.toContain("STEP-SECRET");
  });

  /** A tool's result in a run of hers. */
  const did = (runId: string, content: string) =>
    f.db.insert(schema.agentRunSteps).values({
      orgId: f.org.id,
      runId,
      seq: 900,
      kind: "tool_result",
      data: { name: "send_email", content, isError: false },
    });

  test("her own other runs in the channel stay out too: another's ask, or her time as a member", async () => {
    await start();
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id }).catch(() => {});
    await ask({}, bia.id);
    await settled();
    await did((await adasRun()).id, "BIA-SECRET");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: ada.id });
    await post({ body: "@ada send it" });
    await settled();
    await did((await adasRun()).id, "MEMBER-SECRET");
    await post({ body: "@ada delete the page" });
    const held = await adasRun();
    await f.db.insert(schema.approvals).values({
      orgId: f.org.id,
      agentId: ada.id,
      runId: held.id,
      channelId: f.general.id,
      threadRootId: held.threadRootId,
      toolUseId: "tu_1",
      tool: "delete_page",
      scope: "",
      params: {},
      actionHash: "hash",
      title: "HELD-SECRET",
      status: "pending",
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    await f.db.update(schema.agentRuns).set({ status: "waiting_approval" }).where(eq(schema.agentRuns.id, held.id));
    const prompt = async (run: typeof held) => {
      const context = await buildRunContext(f.db, run, ada, { maxMessages: 30, toolsAvailable: true });
      return JSON.stringify(context);
    };
    await ask();
    const asMember = await adasRun();
    expect(asMember.id).not.toBe(held.id);
    const member = await prompt(asMember);
    for (const own of ["MEMBER", "HELD"]) expect(member).toContain(`${own}-SECRET`);
    await removeChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: ada.id });
    const outside = await prompt(asMember);
    for (const own of ["BIA", "MEMBER", "HELD"]) expect(outside).not.toContain(`${own}-SECRET`);
  });

  test("asked again while she works, she answers each message in a run of its own, with the replies under it", async () => {
    await start();
    const first = await ask();
    const second = await ask({ body: "@ada and the shop page?" });
    const runs = await adasRuns();
    expect(runs.map((r) => r.triggerMessageId).sort()).toEqual([first.id, second.id].sort());
    const reply = await post({ body: "only on phones", threadId: second.id });
    const pending = async (id: string) => (await adasRuns()).find((r) => r.triggerMessageId === id)?.pendingMessageIds;
    expect(await pending(second.id)).toEqual([reply.id]);
    expect(await pending(first.id)).toEqual([]);
  });

  test("what comes of her run after it ended wakes no other one", async () => {
    await start();
    await ask();
    await settled();
    const notice = { kind: "proposal_result" as const, from: "Your card", text: "Go on with it.", refs: {} };
    const run = await adasRun();
    const told = () => f.db.transaction((tx) => deliverNoticeToRun(tx, run, notice));
    expect((await told()).runs).toEqual([]);
    expect(await adasRuns()).toHaveLength(1);
    // In the channel, she goes on with it.
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: ada.id });
    expect((await told()).runs).toHaveLength(1);
  });

  test("a later message there never reaches her while she works, a reply under hers does", async () => {
    await start();
    const asked = await ask();
    await post({ body: "and the shop page too" });
    expect((await adasRun()).pendingMessageIds).toEqual([]);
    const reply = await post({ body: "only on phones", threadId: asked.id });
    expect((await adasRun()).pendingMessageIds).toEqual([reply.id]);
    expect(await adasRuns()).toHaveLength(1);
  });

  test("back after a wait, or answering while she works, she is told nothing said in the channel", async () => {
    await start();
    const asked = await ask();
    const run = await adasRun();
    await post({ body: "LATER-SECRET", quiet: true });
    const under = await post({ body: "Only on phones", threadId: asked.id, quiet: true });
    const trigger = { createdAt: new Date(asked.createdAt), meta: {} };
    const back = await catchUpText(f.db, run, trigger, { since: Date.now() - 60_000, why: "budget", mayPass: false });
    const checked = JSON.stringify(await triageSnapshot(f.db, run, trigger, "Ada", Date.now() - 60_000));
    const [message] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, under.id));
    const talked = JSON.stringify(
      await loadTalkerSnapshot(f.db, {
        run,
        agent: ada,
        message: message as NonNullable<typeof message>,
        live: false,
        waited: null,
        now: new Date(),
      }),
    );
    for (const text of [back, checked, talked]) expect(text).not.toContain("LATER-SECRET");
    expect(back).toContain("Only on phones");
  });

  test("the channel's files aren't listed for her", async () => {
    await start();
    await createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      channelId: f.general.id,
      title: "plan.txt",
      name: "plan.txt",
      bytes: new TextEncoder().encode("plan"),
      contentType: "text/plain",
    });
    const listed = async (agentId: string) =>
      (
        await listArtifacts(f.db, { type: "agent", agentId, channelId: f.general.id }, f.org.id, {
          requesterUserId: f.owner.id,
        })
      ).map((a) => a.title);
    expect(await listed(f.agent.id)).toEqual(["plan.txt"]);
    expect(await listed(ada.id)).toEqual([]);
  });

  test("she isn't given tools whose result would come back to her later", async () => {
    await start({ followUps: true, workTools: true, askAgent: true, contextTools: true, blockTools: true });
    await ask();
    await post({ body: "@dev and you?" });
    await settled();
    const names = toolNames(read().request);
    const later = "ask_agent ask_choices follow_up show_block start_poll tell_agent work_in_background".split(" ");
    expect(names).toContain("search_context");
    expect(names.filter((n) => later.includes(n))).toEqual([]);
    const devs = f.provider.calls.map((c) => c.request).find((r) => systemText(r.system).includes("Answer briefly."));
    expect(toolNames(devs as ModelRequest).filter((n) => later.includes(n))).toEqual(later);
  });

  test("she can't react to a message of the channel, only to one of the thread", async () => {
    await start({
      react: true,
      reply: (req) =>
        JSON.stringify(req.messages.at(-1)).includes("tool_result")
          ? { chunks: ["Done."] }
          : { chunks: [], toolUses: [{ name: "react", input: { emoji: "👍", to: "@dev" } }] },
    });
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
      body: "DEV-SECRET",
    });
    await ask();
    await settled();
    expect(await f.db.select().from(schema.messageReactions)).toEqual([]);
    expect(read().text).not.toContain("DEV-SECRET");
  });

  test("she learns from the thread, not from the channel", async () => {
    await start();
    await post({ body: "EARLIER-SECRET", quiet: true });
    await ask();
    await settled();
    const before = f.provider.calls.length;
    await learnRun(f.context, { orgId: f.org.id, runId: (await adasRun()).id });
    const learning = JSON.stringify(f.provider.calls.slice(before).map((c) => c.request));
    expect(learning).toContain("why is this page slow?");
    expect(learning).not.toContain("EARLIER-SECRET");
  });

  test("each ask thinks in a session of its own, never the channel's", async () => {
    await start();
    await ask();
    await settled();
    const first = await adasRun();
    await ask();
    const second = await adasRun();
    const session = async (run: typeof first) =>
      JSON.stringify((await buildRunContext(f.db, run, ada, { maxMessages: 30 })).sessionPrompt);
    const outside = [await session(first), await session(second)];
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: ada.id });
    expect(new Set([...outside, await session(second)]).size).toBe(3);
  });

  test("an agent taken out of the channel with a run in line reads as little", async () => {
    await start();
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: ada.id });
    await post({ body: "EARLIER-SECRET", quiet: true });
    await post({ body: "@ada why is this page slow?" });
    const run = await adasRun();
    expect(await askedFromOutside(f.db, run)).toBe(false);
    await removeChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: ada.id });
    expect(await askedFromOutside(f.db, run)).toBe(true);
    await settled();
    expect(read().text).not.toContain("EARLIER-SECRET");
  });
});

describe("who may ask once, and where", () => {
  test("only who could add the agent to the channel", async () => {
    await start();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id }).catch(() => {});
    await expect(ask({}, bia.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await adasRuns()).toEqual([]);
    // The same message without the ask goes.
    await ask({ askOnce: undefined }, bia.id);
  });

  test("only in a channel", async () => {
    await start();
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    await expect(
      post({ body: "@ada why is this page slow?", askOnce: [ada.id] }, f.owner.id, dm.id),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  test("a reply under a message of one picture goes to its comments, where the ask counts for nothing", async () => {
    await start();
    const room = await createChannel(f.db, f.owner.id, f.org.id, { name: "launch", visibility: "private" });
    const picture = await createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      channelId: room.id,
      title: "page.png",
      name: "page.png",
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      contentType: "image/png",
    });
    const root = await post({ body: "", attachments: [picture.id] }, f.owner.id, room.id);
    const sent = await post(
      { body: "@ada why is this page slow?", askOnce: [ada.id], threadId: root.id },
      f.owner.id,
      room.id,
    );
    expect(sent.channelId).not.toBe(room.id);
    expect(await adasRuns()).toEqual([]);
  });

  test("an agent the message doesn't name, or one of the channel, is no ask", async () => {
    await start();
    await ask({ body: "why is this page slow?" });
    expect(await adasRuns()).toEqual([]);
    await ask({ body: "@dev why is this page slow?", askOnce: [f.agent.id, ada.id] });
    await settled();
    expect(await adasRuns()).toEqual([]);
    const devs = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, f.agent.id));
    expect(devs).toHaveLength(1);
  });

  for (const visibility of ["public", "private"] as const)
    test(`the small judgments around her run read no more than she does (${visibility} channel)`, async () => {
      const judged: { kind: string; text: string }[] = [];
      const judge = (kind: string, _id: string, state: Record<string, unknown>) => {
        judged.push({ kind, text: JSON.stringify(state) });
        return undefined;
      };
      await start({ judge, toolsOnDemand: true, contextTools: true });
      const room = await createChannel(f.db, f.owner.id, f.org.id, { name: "launch", visibility });
      const say = (input: Post) => post(input, f.owner.id, room.id);
      await say({ body: "EARLIER-SECRET", quiet: true });
      await say({ body: "@ada why is this page slow?", askOnce: [ada.id] });
      await settled();
      expect((await adasRun()).status).toBe("done");
      const kinds = new Set(judged.map((j) => j.kind));
      for (const kind of ["ask_kind", "tool_groups", "agent_media"]) expect(kinds).toContain(kind);
      expect(judged.filter((j) => j.text.includes("SECRET")).map((j) => j.kind)).toEqual([]);
    });

  test("stopped and continued, she reads as little", async () => {
    let release = () => {};
    const hold = new Promise<void>((ok) => {
      release = ok;
    });
    await start({
      reply: (_: ModelRequest, call: number) =>
        call === 1 ? { chunks: ["Looking at it. ", "Never said."], hold } : { chunks: ["The images are too big."] },
    });
    await post({ body: "EARLIER-SECRET", quiet: true });
    await ask();
    const drained = settled();
    while (f.provider.calls.length === 0) await Bun.sleep(5);
    const first = await adasRun();
    await cancelRun(f, f.owner.id, f.org.id, first.id);
    release();
    await drained;
    await post({ body: "LATER-SECRET", quiet: true });
    const { runId } = await continueRun(f, f.owner.id, f.org.id, first.id);
    await settled();
    expect(await adasRun()).toMatchObject({ id: runId, status: "done" });
    const { text } = read();
    expect(text).toContain("why is this page slow?");
    expect(text).not.toContain("SECRET");
  });

  test("a reply under the ask while her run waits on an approval gets an answer of its own, from the thread alone", async () => {
    await start();
    await post({ body: "EARLIER-SECRET", quiet: true });
    const asked = await ask();
    await settled();
    const first = await adasRun();
    await f.db.update(schema.agentRuns).set({ status: "waiting_approval" }).where(eq(schema.agentRuns.id, first.id));
    await post({ body: "Use the staging copy", threadId: asked.id });
    await settled();
    const [second, ...rest] = await adasRuns();
    expect(rest.map((r) => r.id)).toEqual([first.id]);
    expect(second).toMatchObject({ status: "done", threadRootId: asked.id });
    const { text } = read();
    expect(text).toContain("Use the staging copy");
    expect(text).not.toContain("EARLIER-SECRET");
    // Nothing said in the channel itself does.
    await post({ body: "And the header?" });
    await settled();
    expect(await adasRuns()).toHaveLength(2);
  });
});
