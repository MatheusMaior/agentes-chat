import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { channelTopic, type RealtimeEvent, userTopic } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import { notify } from "@agenteschat/engine";
import { joinByInvitation, ORIGIN } from "./harness";
import { ask, begin, progress, publish, say, workConversation } from "./work-conversation";

setDefaultTimeout(30_000);
let f: Awaited<ReturnType<typeof workConversation>>;
beforeEach(async () => {
  f = await workConversation(ORIGIN);
});
afterEach(async () => {
  await f?.t.close();
});

const { agentRuns, agentQuestions, approvals, messages, threads } = schema;
const path = (runId: string) => `/runs/${runId}/work-thread`;
const move = (runId: string, inThread = true) => f.api(path(runId), { json: { inThread } });
const place = (runId: string, inThread = true) =>
  f.read<{
    messageIds: string[];
    threadAfterReturn?: { replyCount: number; idle: boolean } | null;
    work: {
      threadId: string | null;
      homeThreadId: string | null;
      anchorMessageId: string;
      question?: { messageId: string };
      approval?: { messageId: string };
    };
  }>(path(runId), { json: { inThread } });
const pending = async (messageId: string | null) => {
  const { items } = await f.read<{ items: { id: string; source: { messageId?: string; threadId?: string } }[] }>(
    "/waiting",
  );
  return items.filter((item) => item.source.messageId === messageId);
};
const listed = async () => (await f.read<{ threads: { id: string; title: string | null }[] }>("/threads")).threads;
const questions = () => f.t.db.select().from(agentQuestions).where(eq(agentQuestions.orgId, f.orgId));
async function current(title = "A campanha") {
  const job = (await f.jobs()).find((j) => j.title === title);
  if (!job) throw new Error("No work");
  const [run] = await f.t.db.select().from(agentRuns).where(eq(agentRuns.workId, job.id));
  if (!run) throw new Error("No run");
  return { job, run, root: job.anchorMessageId };
}
async function asking(channel: string, threadId?: string) {
  f.script(begin("A campanha"), ask("Qual cor?", ["Azul", "Verde"]));
  await f.send(channel, "@dev prepara a campanha", threadId);
  await f.drain();
  const [q] = await questions();
  if (!q?.messageId) throw new Error("No question");
  return { ...(await current()), q: { ...q, messageId: q.messageId } };
}

test("the first click takes the live DM question with it, a second click has no side effects", async () => {
  const { root, run, q, job } = await asking(f.dm);
  if (!job.requestedByUserId) throw new Error("No requester");
  const events: RealtimeEvent[] = [];
  await f.t.adapters.pubsub.subscribe(userTopic(f.orgId, job.requestedByUserId), (event) => events.push(event));
  expect(await f.threadRoots(f.dm)).toEqual([]);
  const [notice] = await pending(q.messageId);
  expect(notice).toBeDefined();
  const results = await Promise.all([place(run.id), place(run.id)]);
  expect(results.flatMap((result) => result.messageIds)).toEqual([q.messageId]);
  expect(await pending(q.messageId)).toMatchObject([{ id: notice?.id, source: { threadId: root } }]);
  expect(events.filter((event) => event.type === "notification.upserted")).toMatchObject([
    { alert: false, notification: { id: notice?.id, source: { threadId: root } } },
  ]);
  for (const result of results) {
    expect(result.work).toMatchObject({ threadId: root, homeThreadId: root, question: { messageId: q.messageId } });
  }
  expect(await f.threadRoots(f.dm)).toEqual([root]);
  const rows = await f.rows(f.dm);
  expect(rows.filter((m) => m.meta.questionId)).toMatchObject([
    { id: q.messageId, threadId: root, meta: { question: { threadId: root, id: q.id } } },
  ]);
  expect(rows.filter((m) => m.meta.longWork)).toMatchObject([{ id: root, threadId: null }]);
  expect(await questions()).toMatchObject([{ id: q.id, threadId: root, status: "open" }]);
  f.script(progress("Estou aplicando a cor."), say("A campanha está pronta."));
  await f.send(f.dm, "Azul", root);
  await f.drain();
  const done = await f.rows(f.dm);
  expect(done.filter((m) => m.meta.workUpdate).map((m) => m.threadId)).toEqual([root]);
  expect(done.filter((m) => m.meta.workEnd)).toMatchObject([{ threadId: root, body: "A campanha está pronta." }]);
  expect((await move(run.id, false)).status).toBe(409);
});

test("bringing back the only question leaves no empty thread and never removes a named discussion", async () => {
  const { root, run } = await asking(f.dm);
  const returns: RealtimeEvent[] = [];
  await f.t.adapters.pubsub.subscribe(channelTopic(f.dm), (event) => {
    if (event.type === "thread.updated" && event.change === "returned") returns.push(event);
  });
  await place(run.id);
  expect(await listed()).toMatchObject([{ id: root, title: "A campanha" }]);
  expect((await place(run.id, false)).threadAfterReturn).toBeNull();
  expect(returns).toMatchObject([{ threadId: root, threadAfterReturn: null }]);
  expect(await listed()).toEqual([]);
  expect(await f.threadRoots(f.dm)).toEqual([]);
  await f.t.db.insert(threads).values({ orgId: f.orgId, channelId: f.dm, rootMessageId: root, title: "Plano do time" });
  await place(run.id);
  expect((await place(run.id, false)).threadAfterReturn).toEqual({ replyCount: 0, idle: true });
  expect(returns).toHaveLength(2);
  expect(returns[1]).toMatchObject({ threadAfterReturn: { replyCount: 0, idle: true } });
  expect(await listed()).toMatchObject([{ id: root, title: "Plano do time" }]);
});

async function recentThreads(channelId: string) {
  const { places } = await f.read<{ places: { channelId: string; threadId: string | null }[] }>("/recents");
  return places.filter((p) => p.channelId === channelId).map((p) => p.threadId);
}

async function recentTitle(root: string) {
  const { places } = await f.read<{ places: { threadId: string | null; title: string | null }[] }>("/recents");
  return places.find((p) => p.threadId === root)?.title;
}

test("recents follows the job back even after a late read, but keeps a named thread", async () => {
  const { root, run, job } = await asking(f.dm);
  if (!job.requestedByUserId) throw new Error("No requester");
  const visits: RealtimeEvent[] = [];
  await f.t.adapters.pubsub.subscribe(userTopic(f.orgId, job.requestedByUserId), (event) => {
    if (event.type === "place.visited") visits.push(event);
  });
  const visit = async () => expect((await f.api(`/threads/${root}/read`, { json: {} })).status).toBe(204);
  await place(run.id);
  expect(visits).toHaveLength(0);
  await visit();
  expect(visits).toHaveLength(1);
  expect(await recentThreads(f.dm)).toEqual([root]);
  expect(await recentTitle(root)).toBe("A campanha");
  await place(run.id, false);
  await place(run.id, false);
  // Home has only the user's subscription. Re-announce the actual visit once, at the same time.
  expect(visits).toHaveLength(2);
  expect(visits[1]).toEqual(visits[0]);
  expect(await recentThreads(f.dm)).toEqual([null]);
  await visit();
  expect(await recentThreads(f.dm)).toEqual([null]);

  await place(run.id);
  await visit();
  expect(await recentThreads(f.dm)).toEqual([root]);
  await f.t.db.insert(threads).values({ orgId: f.orgId, channelId: f.dm, rootMessageId: root, title: "Plano do time" });
  await place(run.id, false);
  expect(await recentThreads(f.dm)).toEqual([root]);
  expect(await recentTitle(root)).toBe("Plano do time");
});

test("agent-only notices do not keep a returned job in open threads or recent conversations", async () => {
  const { root, run } = await asking(f.dm);
  await place(run.id);
  expect((await f.api(`/threads/${root}/read`, { json: {} })).status).toBe(204);
  await f.t.db.insert(messages).values({
    orgId: f.orgId,
    channelId: f.dm,
    threadId: root,
    authorType: "agent",
    authorAgentId: f.agentId,
    body: "Internal note",
    meta: { notice: { kind: "agent_note" } },
  });
  expect((await place(run.id, false)).threadAfterReturn).toBeNull();
  expect(await listed()).toEqual([]);
  expect(await recentThreads(f.dm)).toEqual([null]);
});

test("a channel job can return with its next question, preserving the answered one in the thread", async () => {
  const { root, run, q } = await asking(f.channelId);
  await place(run.id);
  f.script(ask("Qual destino?", ["Site", "Perfil"]));
  await f.read(`/questions/${q.id}/answer`, { json: { choice: "Verde" } });
  await f.drain();
  const next = (await questions()).find((a) => a.id !== q.id);
  if (!next?.messageId) throw new Error("No next question");
  expect(next.threadId).toBe(root);
  expect((await f.api(`/threads/${root}/read`, { json: {} })).status).toBe(204);
  expect(await pending(next.messageId)).toMatchObject([{ source: { threadId: root } }]);
  const results = await Promise.all([place(run.id, false), place(run.id, false)]);
  expect(results.find((r) => r.messageIds.length)?.threadAfterReturn).toEqual({ replyCount: 1, idle: true });
  expect(await listed()).toMatchObject([{ id: root, title: "A campanha", replyCount: 1, needsYou: false }]);
  for (const result of results) {
    expect(result.work).toMatchObject({ threadId: null, homeThreadId: null, question: { messageId: next.messageId } });
  }
  expect(await recentThreads(f.channelId)).toEqual([root]);
  expect(await recentTitle(root)).toBe("A campanha");
  const notices = await pending(next.messageId);
  expect(notices.length).toBe(1);
  expect(notices[0]?.source.threadId).toBeUndefined();
  const before = await f.rows(f.channelId);
  expect(before.find((m) => m.id === q.messageId)?.threadId).toBe(root);
  expect(before.find((m) => m.id === next.messageId)?.threadId).toBeNull();
  f.script(say("Segue o material para o site."));
  await f.read(`/questions/${next.id}/answer`, { json: { choice: "Site" } });
  await f.drain();
  expect((await f.rows(f.channelId)).filter((m) => m.meta.workEnd)).toMatchObject([{ threadId: null }]);
  expect(await f.threadRoots(f.channelId)).toEqual([root]);
  expect(await listed()).toMatchObject([{ id: root, title: "A campanha" }]);
});

test("returning one job does not clear a second pending question in its thread", async () => {
  const { root, run, q } = await asking(f.channelId);
  await place(run.id);
  f.script(begin("A compra"), ask("Quantos ingressos?", ["Um", "Dois"]));
  const request = await f.send(f.channelId, "@dev prepara também a compra dos ingressos", root);
  await f.drain();
  expect((await f.rows(f.channelId)).find((m) => m.id === request.id)?.meta.answersQuestionId).toBeUndefined();
  expect((await questions()).find((a) => a.id === q.id)).toMatchObject({ threadId: root, status: "open" });
  const other = (await questions()).find((a) => a.id !== q.id);
  expect(other).toMatchObject({ threadId: root, status: "open" });
  const result = await place(run.id, false);
  expect(result.messageIds).toEqual([q.messageId]);
  expect(result.threadAfterReturn?.idle).toBe(false);
  const [thread] = await listed();
  expect(thread).toMatchObject({ id: root, needsYou: true, replyCount: result.threadAfterReturn?.replyCount });
  expect((await questions()).find((a) => a.id === other?.id)).toMatchObject({ threadId: root, status: "open" });
});

test("a moved question still accepts its typed option and a direct reply to the next question", async () => {
  const { root, run, q } = await asking(f.dm);
  await place(run.id);
  f.script(ask("Qual é o objetivo da campanha?", []));
  await f.send(f.dm, "aZuL", root);
  await f.drain();
  expect((await questions()).find((a) => a.id === q.id)).toMatchObject({ status: "answered", answer: "aZuL" });
  const next = (await questions()).find((a) => a.id !== q.id);
  if (!next?.messageId) throw new Error("No second question");
  f.script(say("A campanha da feira está pronta."));
  const answer = "Divulgar a feira.";
  await f.read(`/channels/${f.dm}/messages`, { json: { threadId: root, body: answer, replyTo: next.messageId } });
  await f.drain();
  expect((await questions()).find((a) => a.id === next.id)).toMatchObject({ status: "answered", answer });
  expect((await f.rows(f.dm)).filter((m) => m.meta.workEnd)).toMatchObject([{ threadId: root, agentRunId: run.id }]);
});

test("an approval moves without approving anything or posting another request", async () => {
  f.script(begin("A campanha"), publish());
  await f.send(f.dm, "Publica quando eu aprovar");
  await f.drain();
  const { run, root } = await current();
  const [approval] = await f.t.db.select().from(approvals).where(eq(approvals.runId, run.id));
  if (!approval?.messageId) throw new Error("No approval");
  const result = await place(run.id);
  expect(result.work).toMatchObject({
    threadId: root,
    homeThreadId: root,
    approval: { messageId: approval.messageId },
  });
  expect((await f.rows(f.dm)).filter((m) => m.meta.approvalId)).toMatchObject([
    { id: approval.messageId, threadId: root },
  ]);
  expect(await pending(approval.messageId)).toMatchObject([{ source: { threadId: root } }]);
  expect(f.executed).toEqual([]);
  f.script(say("Publicação concluída."));
  await f.read(`/approvals/${approval.id}/approve`, { json: {} });
  await f.drain();
  expect(f.executed).toEqual([42]);
  expect((await f.rows(f.dm)).filter((m) => m.meta.workEnd)).toMatchObject([{ threadId: root }]);
});

test("a shared approval never moves one run's decision out from under another", async () => {
  f.script(begin("A campanha"), publish());
  await f.send(f.dm, "Publica quando eu aprovar");
  await f.drain();
  const { run } = await current();
  const [approval] = await f.t.db.select().from(approvals).where(eq(approvals.runId, run.id));
  if (!approval?.messageId) throw new Error("No approval");
  f.script(begin("Outra publicação"), ask("Posso preparar?", ["Sim", "Não"]));
  await f.send(f.dm, "Prepara também o anúncio de amanhã");
  await f.drain();
  const { run: other } = await current("Outra publicação");
  await f.t.db.insert(approvals).values({ ...approval, id: Bun.randomUUIDv7(), runId: other.id });
  expect((await move(run.id)).status).toBe(409);
  expect((await current()).job.homeThreadId).toBeNull();
  expect((await f.rows(f.dm)).find((row) => row.id === approval.messageId)?.threadId).toBeNull();
  const shared = await f.t.db.select().from(approvals).where(eq(approvals.messageId, approval.messageId));
  expect(shared.map((row) => row.threadRootId)).toEqual([approval.threadRootId, approval.threadRootId]);
  expect(f.executed).toEqual([]);
});

test("only the person who asked can move it, and another job stays in the main conversation", async () => {
  const member = await joinByInvitation(f.t, f.owner, f.orgId, "colleague@example.com");
  const { run, q, root } = await asking(f.channelId);
  const denied = await member(`/api/app/organizations/${f.orgId}${path(run.id)}`, { json: { inThread: true } });
  expect(denied.status).toBe(404);
  expect((await f.api(path(run.id), { json: { inThread: "yes" } })).status).toBe(400);
  expect((await move(Bun.randomUUIDv7())).status).toBe(404);
  expect(await f.threadRoots(f.channelId)).toEqual([]);
  f.script(begin("As capas"), ask("Qual cor das capas?", ["Azul", "Verde"]));
  await f.send(f.channelId, "@dev prepara também as capas");
  await f.drain();
  await place(run.id);
  const both = await questions();
  expect(both.find((card) => card.id === q.id)?.threadId).toBe(root);
  expect(both.find((card) => card.id !== q.id)?.threadId).toBeNull();
  f.script(say("Ajustei as capas."));
  await f.send(f.channelId, "Azul");
  await f.drain();
  expect((await questions()).find((card) => card.id === q.id)?.status).toBe("open");
  expect((await f.rows(f.channelId)).filter((m) => m.meta.workEnd)).toMatchObject([{ threadId: null }]);
});

test("a task already in a deliberate thread stays there, never opens a nested one", async () => {
  const first = await f.send(f.channelId, "Aqui fica a revisão.");
  const { run } = await asking(f.channelId, first.id);
  expect((await move(run.id)).status).toBe(409);
  expect((await move(run.id, false)).status).toBe(409);
  expect(await f.threadRoots(f.channelId)).toEqual([first.id]);
});

test("an inaccessible destination and a deleted card leave all pending rows untouched", async () => {
  const { run, root, q } = await asking(f.dm);
  await f.t.db.insert(threads).values({ orgId: f.orgId, channelId: f.dm, rootMessageId: root, state: "archived" });
  expect((await move(run.id)).status).toBe(409);
  await f.t.db.update(threads).set({ state: "open" }).where(eq(threads.rootMessageId, root));
  if (!q.messageId) throw new Error("No question card");
  await f.t.db.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, q.messageId));
  expect((await move(run.id)).status).toBe(409);
  expect((await current()).job.homeThreadId).toBeNull();
  expect((await current()).run.threadRootId).toBe(run.threadRootId);
  expect((await questions())[0]?.threadId).toBeNull();
});

test("an answer already streaming finishes once in the chosen thread and keeps the same run", async () => {
  const release = Promise.withResolvers<void>();
  f.script(begin("A campanha"), { chunks: ["A versão final está pronta."], hold: release.promise });
  await f.send(f.dm, "Prepara a campanha");
  const draining = f.t.drain();
  try {
    for (let i = 0; i < 300 && f.remaining() > 0; i++) await Bun.sleep(20);
    expect(f.remaining()).toBe(0);
    const { run, root } = await current();
    expect((await place(run.id)).work.homeThreadId).toBe(root);
  } finally {
    release.resolve();
    await draining;
  }
  await f.drain();
  const { run, root } = await current();
  expect((await f.rows(f.dm)).filter((m) => m.meta.workEnd)).toMatchObject([{ agentRunId: run.id, threadId: root }]);
  expect(await f.threadRoots(f.dm)).toEqual([root]);
});

test("choosing a destination while queued never starts a fourth job or changes its place in line", async () => {
  for (const i of [1, 2, 3]) {
    f.script(begin(`Revisão ${i}`), ask(`Aprova a revisão ${i}?`, ["Sim", "Não"]));
    await f.send(f.dm, `Prepara a revisão ${i}`);
    await f.drain();
  }
  f.script(begin("A campanha"));
  await f.send(f.dm, "Prepara também a campanha");
  await f.drain();
  const { job, root, run } = await current();
  expect(job.status).toBe("queued");
  expect((await place(run.id)).work).toMatchObject({
    runId: run.id,
    threadId: root,
    homeThreadId: root,
    state: "queued",
    queuePosition: 1,
  });
  expect((await f.rows(f.dm)).some((m) => m.threadId === root)).toBe(false);
  expect(await place(run.id, false)).toMatchObject({ threadAfterReturn: null, messageIds: [] });
  expect((await listed()).some((entry) => entry.id === root)).toBe(false);
  expect((await place(run.id)).work).toMatchObject({ threadId: root, state: "queued", queuePosition: 1 });
  const first = await current("Revisão 1");
  f.script(say("A campanha estava na fila e agora está pronta."));
  await f.read(`/runs/${first.run.id}/cancel`, { json: {} });
  await f.drain();
  expect((await current()).job.status).toBe("done");
  expect((await f.rows(f.dm)).filter((m) => m.threadId === root)).toMatchObject([
    { agentRunId: run.id, body: "A campanha estava na fila e agora está pronta." },
  ]);
});

test("a request with its own discussion cannot be moved under another root", async () => {
  const { q, job, run } = await asking(f.channelId);
  if (!q.messageId || !job.requestedByUserId) throw new Error("No question");
  await f.t.db.insert(messages).values({
    orgId: f.orgId,
    channelId: f.channelId,
    threadId: q.messageId,
    authorType: "person",
    authorUserId: job.requestedByUserId,
    body: "A note in a separate discussion",
  });
  expect((await move(run.id)).status).toBe(409);
  expect((await current()).job.homeThreadId).toBeNull();
  expect((await questions())[0]?.threadId).toBeNull();
  expect(await f.threadRoots(f.channelId)).toEqual([q.messageId]);
});

test("moving multiple requests carries the secret form, never exposes its value, and catches a late notice", async () => {
  const { run, root, q, job } = await asking(f.dm);
  const requestedForUserId = job.requestedByUserId;
  if (!requestedForUserId || !q.messageId) throw new Error("No requester");
  const { db } = f.t;
  const orgId = f.orgId;
  const id = Bun.randomUUIDv7();
  const messageId = Bun.randomUUIDv7();
  await db.insert(messages).values({
    id: messageId,
    orgId,
    channelId: f.dm,
    authorType: "agent",
    authorAgentId: f.agentId,
    agentRunId: run.id,
    meta: { secretRequestId: id },
    body: "Share a code",
  });
  await db.insert(schema.secretRequests).values({
    id,
    orgId,
    agentId: f.agentId,
    runId: run.id,
    channelId: f.dm,
    toolUseId: "test_code",
    requestedForUserId,
    messageId,
    name: "DEMO_CODE",
    purpose: "Sign in",
    targetKind: "env",
    publicKey: "public-test-key",
    typedUsername: "private-input@example.com",
    expiresAt: new Date(Date.now() + 60_000),
  });
  const moved = await place(run.id);
  expect(moved.messageIds.sort()).toEqual([messageId, q.messageId].sort());
  const secret = (await f.rows(f.dm)).find((row) => row.id === messageId);
  expect(secret).toMatchObject({ threadId: root, meta: { secretRequest: { id, threadId: root, status: "pending" } } });
  expect(JSON.stringify(secret?.meta)).not.toContain("private-input@example.com");
  // A notifier that started before the move still holds the main conversation as its source.
  await notify(
    { db },
    {
      orgId,
      kind: "secret_request",
      userIds: [requestedForUserId],
      waiting: true,
      groupKey: `secret_request:${id}`,
      source: { channelId: f.dm, dmId: f.dm, messageId },
      latest: { title: "Share a code" },
    },
  );
  expect(await pending(messageId)).toMatchObject([{ source: { threadId: root } }]);
  await place(run.id, false);
  expect((await pending(messageId))[0]?.source).not.toHaveProperty("threadId");
  expect((await f.rows(f.dm)).find((row) => row.id === messageId)).toMatchObject({
    threadId: null,
    meta: { secretRequest: { id, threadId: null, status: "pending" } },
  });
});

test("a worker that started asking before two moves posts exactly one question at the last destination", async () => {
  const release = Promise.withResolvers<void>();
  f.script(begin("A campanha"), { ...ask("Qual cor?", ["Azul", "Verde"]), chunks: [""], hold: release.promise });
  await f.send(f.dm, "Prepara a campanha");
  const draining = f.t.drain();
  try {
    for (let i = 0; i < 300 && f.remaining() > 0; i++) await Bun.sleep(20);
    expect(f.remaining()).toBe(0);
    const { run, root } = await current();
    await place(run.id);
    expect((await f.rows(f.dm)).filter((row) => row.threadId === root)).toEqual([]);
    expect(await listed()).toMatchObject([{ id: root, title: "A campanha" }]);
    await place(run.id, false);
    expect(await listed()).toEqual([]);
  } finally {
    release.resolve();
    await draining;
  }
  await f.drain();
  expect(await questions()).toMatchObject([{ threadId: null, status: "open" }]);
  const cards = (await f.rows(f.dm)).filter((row) => row.meta.questionId);
  expect(cards).toMatchObject([{ threadId: null }]);
  expect((await pending(cards[0]?.id ?? null))[0]?.source).not.toHaveProperty("threadId");
});

test("stop and continue stay in the selected thread while the previous worker is still closing", async () => {
  const release = Promise.withResolvers<void>();
  f.script(begin("A campanha"), { chunks: ["Ainda trabalhando."], hold: release.promise });
  await f.send(f.dm, "Prepara a campanha");
  const draining = f.t.drain();
  let thread: string | undefined;
  try {
    for (let i = 0; i < 300 && f.remaining() > 0; i++) await Bun.sleep(20);
    expect(f.remaining()).toBe(0);
    const { run, root } = await current();
    thread = root;
    await place(run.id);
    await f.read(`/runs/${run.id}/cancel`, { json: {} });
    expect((await move(run.id, false)).status).toBe(409);
    f.script(say("A campanha está pronta."));
    await f.read(`/runs/${run.id}/continue`, { json: {} });
  } finally {
    release.resolve();
    await draining;
  }
  await f.drain();
  const reports = (await f.rows(f.dm)).filter((row) => row.meta.workEnd || row.meta.canceled);
  expect(reports.map((row) => row.threadId)).toEqual([thread, thread]);
  expect(reports[1]?.body).toBe("A campanha está pronta.");
});
