import { afterEach, beforeEach, expect, test } from "bun:test";
import { createMemoryRateLimiter } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import {
  autoPostNote,
  buildRunContext,
  chartFileId,
  claimLink,
  confirmLink,
  createArtifact,
  createFileArtifact,
  createOrganization,
  deliverNoticeToRun,
  deliveryFile,
  drainOutbox,
  enableSvgRasterizer,
  fallBack,
  insertMessage,
  listDms,
  listSurfaceDeliveries,
  lodiFor,
  markChannelRead,
  mintLinkCode,
  openPersonAgentDm,
  postFromSurface,
  pruneSurfaceRows,
  queueSurfaceDelivery,
  queueSurfaceNudges,
  readMarkFor,
  removeLink,
  SURFACE_FALLBACK_JOB,
  SURFACE_WINDOW_MS,
  setNudge,
  setSurface,
  setSvgRasterizer,
  surfaceConversation,
  surfaceOfRun,
  switchLinkWorkspace,
  takeDeliveries,
  tellSurfaceMeeting,
  tellSurfaceVoiceDropped,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

const { surfaceDeliveries, surfaceLinks, notifications, outbox, channelReads, agentRuns, messages } = schema;

let f: Fixture;
beforeEach(async () => {
  f = await setup({ rightHand: true });
  setSurface({
    id: "example chat",
    name: "Example Chat",
    openUrl: "https://chat.example.com/open?text={text}",
    only: null,
  });
});
afterEach(async () => {
  setSurface(null);
  await f.close();
});

const SENDER = "sender-3003";
const deps = () => ({ db: f.db, pubsub: f.pubsub, artifacts: f.artifactDeps });

async function link(userId = f.owner.id, externalId = SENDER) {
  const { code } = await mintLinkCode(f.db, userId, f.org.id);
  const { link } = await claimLink({ db: f.db }, { externalId, display: "+1 555 0100", profileName: "Ana", code });
  const view = await confirmLink({ db: f.db }, userId, link.id);
  // The "linked" notice is not under test here.
  await f.db.delete(surfaceDeliveries);
  return view;
}

async function lodi() {
  const agent = await lodiFor(f.db, f.org.id);
  if (!agent) throw new Error("no right hand");
  return agent;
}

async function dmOf(userId = f.owner.id) {
  return openPersonAgentDm(f.db, f.org.id, userId, (await lodi()).id);
}

/** A person's message in their DM with the right hand: through the surface (with its link's mark) or the app. */
async function said(body: string, options: { via?: string; userId?: string; meta?: Record<string, unknown> } = {}) {
  const userId = options.userId ?? f.owner.id;
  const dm = await dmOf(userId);
  return insertMessage(f.db, {
    orgId: f.org.id,
    channelId: dm.id,
    author: { type: "person", userId },
    body,
    meta: {
      ...(options.via ? { via: { kind: "surface", surface: "example chat", linkId: options.via } } : {}),
      ...options.meta,
    },
  });
}

/** An ended run of the right hand on `trigger`. */
async function runOn(trigger: { id: string; channelId: string }) {
  const [run] = await f.db
    .insert(agentRuns)
    .values({
      orgId: f.org.id,
      agentId: (await lodi()).id,
      channelId: trigger.channelId,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "dm",
      hop: 1,
      status: "done",
    })
    .returning();
  if (!run) throw new Error("no run");
  return run;
}

/** The right hand's reply in that run, where it was asked unless `channelId` says otherwise, now unless `at` does. */
async function reply(
  run: { id: string; channelId: string },
  body: string,
  meta: Record<string, unknown> = {},
  channelId = run.channelId,
  at?: Date,
) {
  return insertMessage(f.db, {
    orgId: f.org.id,
    channelId,
    author: { type: "agent", agentId: (await lodi()).id, runId: run.id, hop: 1 },
    body,
    meta,
    ...(at ? { createdAt: at } : {}),
  });
}

/** A run of the right hand that no message of the person started: an agent's answer woke it in their DM. */
async function wokenRun(userId = f.owner.id) {
  const dm = await dmOf(userId);
  const news = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: dm.id,
    author: { type: "agent", agentId: (await lodi()).id, runId: null, hop: 1, stretchId: null },
    body: "ops answered",
    meta: { notice: { kind: "consult_reply" } },
  });
  return runOn(news);
}

const notificationsOf = (userId = f.owner.id) =>
  f.db
    .select()
    .from(notifications)
    .where(and(eq(notifications.orgId, f.org.id), eq(notifications.userId, userId)));
const deliveries = () => f.db.select().from(surfaceDeliveries);
const runHook = (messageId: string) =>
  f.handlers["notifications.message"]?.(
    {
      id: crypto.randomUUID(),
      orgId: f.org.id,
      kind: "notifications.message",
      payload: { messageId },
      attempts: 1,
      maxAttempts: 8,
    } as never,
    { finalAttempt: false },
  );

const errorOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
};

test("a surface message's reply from the right hand is one delivery, with no in-app notification or push", async () => {
  await link();
  const posted = await postFromSurface(
    {
      db: f.db,
      pubsub: f.pubsub,
      judge: f.context.judge,
      artifacts: f.artifactDeps,
      voice: null,
      rateLimiter: createMemoryRateLimiter(),
    },
    { externalId: SENDER, inboundId: "in-1", text: "What's on today?", files: [] },
  );
  await drainOutbox(f.db, f.handlers);
  const rows = await deliveries();
  expect(rows).toHaveLength(1);
  const [row] = rows;
  expect(row).toMatchObject({ kind: "reply", inReplyTo: posted.messageId, takenAt: null });
  const [answer] = await f.db
    .select()
    .from(messages)
    .where(and(eq(messages.orgId, f.org.id), eq(messages.id, row?.messageId ?? "")));
  expect(answer?.authorAgentId).toBe((await lodi()).id);
  expect((await notificationsOf()).filter((n) => n.kind === "agent_reply")).toEqual([]);
  expect(await f.db.select().from(outbox).where(eq(outbox.kind, "push.send"))).toEqual([]);
  const [job] = await f.db.select().from(outbox).where(eq(outbox.kind, SURFACE_FALLBACK_JOB));
  expect(job?.dedupeKey).toBe(`surface.fallback:${row?.id}`);
  expect((job?.nextAttemptAt.getTime() ?? 0) - Date.now()).toBeGreaterThan(4 * 60_000);
});

test("the turn follows the latest person message the run read: a steered surface message counts, and the reverse", async () => {
  const { id: linkId } = await link();
  const fromApp = await said("from the app");
  const appRun = await runOn(fromApp);
  const steered = await said("and from the surface", { via: linkId, meta: { steeredRunIds: [appRun.id] } });
  expect(await surfaceOfRun(f.db, f.org.id, appRun.id)).toEqual({
    userId: f.owner.id,
    messageId: steered.id,
    linkId,
  });
  expect(await queueSurfaceDelivery(f.db, f.org.id, (await reply(appRun, "Done.")).id)).toBe(true);

  const fromSurface = await said("from the surface", { via: linkId });
  const surfaceRun = await runOn(fromSurface);
  await said("then from the app", { meta: { steeredRunIds: [surfaceRun.id] } });
  expect(await surfaceOfRun(f.db, f.org.id, surfaceRun.id)).toBeNull();
  const answer = await reply(surfaceRun, "Sure.");
  await runHook(answer.id);
  expect(await deliveries()).toHaveLength(1);
  expect((await notificationsOf()).map((n) => n.kind)).toContain("agent_reply");
});

test("two apps in the same minute: the last talk on the surface holds the answer that went there, not the app's", async () => {
  const { id: linkId } = await link();
  const inChat = await runOn(await said("how is the price list?", { via: linkId }));
  const inApp = await runOn(await said("how is the guest list?"));
  await runHook((await reply(inApp, "The guest list is late.")).id);
  await runHook((await reply(inChat, "The price list is ready.")).id);
  const run = await runOn(await said("and that one?", { via: linkId }));
  const { system } = await buildRunContext(f.db, run, await lodi(), { maxMessages: 30 });
  const block = system.find((b) => b.text.startsWith("# The last talk on Example Chat"))?.text;
  expect(block).toContain(
    '"how is the price list?"\n- You, 0 min ago: "The price list is ready."\nYou two last talked elsewhere',
  );
  expect(block).not.toContain("the guest list");
  expect(block).not.toContain("The guest list");
});

test("progress lines, quiet notices and replies outside the DM are never delivered, nor notified as replies", async () => {
  const { id: linkId } = await link();
  const run = await runOn(await said("check the build", { via: linkId }));
  const progress = await reply(run, "Still on it", { workUpdate: { id: crypto.randomUUID(), seq: 1 } });
  const quiet = await reply(run, "Stopped", { notice: { kind: "run_stopped" } });
  for (const m of [progress, quiet]) {
    expect(await queueSurfaceDelivery(f.db, f.org.id, m.id)).toBe(false);
    await runHook(m.id);
  }
  expect(await notificationsOf()).toEqual([]);
  const inChannel = await reply(run, "Posted in general", {}, f.general.id);
  expect(await queueSurfaceDelivery(f.db, f.org.id, inChannel.id)).toBe(false);
  expect(await deliveries()).toEqual([]);
});

test("unlinked before the hook, or with the bridge off: the usual notification", async () => {
  const view = await link();
  const run = await runOn(await said("hi", { via: view.id }));
  await removeLink({ db: f.db }, f.owner.id, view.id);
  await runHook((await reply(run, "Hello")).id);
  expect(await deliveries()).toEqual([]);
  expect((await notificationsOf()).map((n) => n.kind)).toEqual(["agent_reply"]);

  const again = await link();
  const second = await runOn(await said("hi again", { via: again.id }));
  setSurface(null);
  expect(await queueSurfaceDelivery(f.db, f.org.id, (await reply(second, "Hello again")).id)).toBe(false);
});

test("the listed view: text, files, a GIF, a question's card with its choices, an approval's card, the quoted message", async () => {
  const { id: linkId } = await link();
  const asked = await said("send me the report", { via: linkId });
  const run = await runOn(asked);
  const dm = await dmOf();
  const file = await createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
    title: "report.pdf",
    name: "report.pdf",
    bytes: new TextEncoder().encode("%PDF-1.4 example"),
    contentType: "application/pdf",
    channelId: dm.id,
  });
  const withFile = await reply(run, "Here it is.", {
    artifacts: [{ id: file.id, version: 1, title: "report.pdf" }],
    media: { kind: "gif", provider: "giphy", id: "gif-1", title: "Wave", width: 10, height: 10 },
  });
  const [question] = await f.db
    .insert(schema.agentQuestions)
    .values({
      orgId: f.org.id,
      runId: run.id,
      agentId: (await lodi()).id,
      channelId: dm.id,
      toolUseId: "tool-1",
      text: "Which format?",
      choices: ["PDF", "Sheet"],
      expiresAt: new Date(Date.now() + 3_600_000),
    })
    .returning();
  const asking = await reply(run, "Which format?", { questionId: question?.id });
  const approving = await reply(run, "May I send it to Bea?", { approvalId: crypto.randomUUID() });
  for (const m of [withFile, asking, approving]) expect(await queueSurfaceDelivery(f.db, f.org.id, m.id)).toBe(true);

  const listed = await listSurfaceDeliveries(deps(), 50);
  expect(listed.map((d) => d.messageId)).toEqual([withFile.id, asking.id, approving.id]);
  expect(listed[0]).toMatchObject({
    kind: "reply",
    linkId,
    externalId: SENDER,
    orgId: f.org.id,
    orgName: "Acme",
    locale: "pt-BR",
    inReplyTo: asked.id,
    text: "Here it is.",
    files: [{ id: file.id, name: "report.pdf", contentType: "application/pdf", size: 16 }],
    media: { kind: "gif", id: "gif-1", title: "Wave" },
    card: null,
    choices: null,
  });
  expect(listed[1]?.card?.kind).toBe("question");
  expect(listed[1]?.card?.url).toContain(`m=${asking.id}`);
  expect(listed[1]?.choices).toEqual(["PDF", "Sheet"]);
  expect(listed[2]?.card?.kind).toBe("approval");
  expect(await listSurfaceDeliveries(deps(), 1)).toHaveLength(1);
});

async function member(orgId: string, name: string, handle: string) {
  const user = await addMember(f.db, orgId, "member", name);
  await f.db
    .update(schema.organizationMembers)
    .set({ handle })
    .where(and(eq(schema.organizationMembers.orgId, orgId), eq(schema.organizationMembers.userId, user.id)));
}

test("the listed text names the workspace's people by name, not handle; a name two share keeps its @", async () => {
  const { id: linkId } = await link();
  for (const [name, handle] of [
    ["Nick", "nick"],
    ["Bea", "bea"],
    ["bea", "bea-2"],
    ["Érica", "erica"],
    ["érica".normalize("NFD"), "erica-2"],
  ] as const) {
    await member(f.org.id, name, handle);
  }
  // Another workspace's twin of a name, and its holder of a handle, change nothing here.
  const [other] = await f.db.insert(schema.organizations).values({ name: "Other" }).returning();
  const otherId = other?.id ?? "";
  await member(otherId, "Nick", "nick-2");
  await member(otherId, "Zed", "zed");
  const run = await runOn(await said("ask Nick", { via: linkId }));
  const answer = await reply(run, "Pedi ao @nick para abrir o example.com, e à @bea, @erica e @zed também.");
  expect(await queueSurfaceDelivery(f.db, f.org.id, answer.id)).toBe(true);
  const [listed] = await listSurfaceDeliveries(deps(), 50);
  expect(listed?.text).toBe("Pedi ao Nick para abrir o example.com, e à @bea, @erica e @zed também.");
});

test("listed after the link ended: closed as fallback and notified in the app; after the person left: dropped", async () => {
  const view = await link();
  const run = await runOn(await said("hi", { via: view.id }));
  await queueSurfaceDelivery(f.db, f.org.id, (await reply(run, "Hello")).id);
  await removeLink({ db: f.db }, f.owner.id, view.id);
  expect(await listSurfaceDeliveries(deps(), 50)).toEqual([]);
  expect((await deliveries()).map((d) => d.outcome)).toEqual(["fallback"]);
  expect((await notificationsOf()).map((n) => n.kind)).toEqual(["agent_reply"]);

  const bea = await addMember(f.db, f.org.id, "member", "bea");
  const beaLink = await link(bea.id, "sender-bea");
  const beaRun = await runOn(await said("oi", { via: beaLink.id, userId: bea.id }));
  await queueSurfaceDelivery(f.db, f.org.id, (await reply(beaRun, "Oi")).id);
  await f.db
    .delete(schema.organizationMembers)
    .where(and(eq(schema.organizationMembers.orgId, f.org.id), eq(schema.organizationMembers.userId, bea.id)));
  expect(await listSurfaceDeliveries(deps(), 50)).toEqual([]);
  expect((await deliveries()).map((d) => d.outcome)).toEqual(["dropped"]);
  expect(await notificationsOf(bea.id)).toEqual([]);
});

test("taken: sent marks the DM read up to the reply, unsent notifies in the app, the same ids again are late", async () => {
  const { id: linkId } = await link();
  const run = await runOn(await said("two things", { via: linkId }));
  const first = await reply(run, "First");
  const second = await reply(run, "Second");
  await queueSurfaceDelivery(f.db, f.org.id, first.id);
  await queueSurfaceDelivery(f.db, f.org.id, second.id);
  const [a, b] = (await listSurfaceDeliveries(deps(), 50)).map((d) => d.id);
  if (!a || !b) throw new Error("not listed");

  expect(await takeDeliveries(deps(), { sent: [a], unsent: [b] })).toEqual({ sent: 1, unsent: 1, late: [] });
  const [read] = await f.db
    .select()
    .from(channelReads)
    .where(and(eq(channelReads.channelId, first.channelId), eq(channelReads.userId, f.owner.id)));
  expect(read?.lastReadAt.getTime()).toBe(readMarkFor(first).getTime());
  expect((await notificationsOf()).map((n) => n.kind)).toEqual(["agent_reply"]);
  expect(await takeDeliveries(deps(), { sent: [a], unsent: [b] })).toEqual({ sent: 0, unsent: 0, late: [a, b] });
  expect(await listSurfaceDeliveries(deps(), 50)).toEqual([]);
});

const unreadOf = async (channelId: string) =>
  (await listDms(f.db, f.owner.id, f.org.id)).find((d) => d.channelId === channelId)?.unread;

/** Takes the delivery of `message` as sent. */
async function sent(message: { id: string }) {
  await queueSurfaceDelivery(f.db, f.org.id, message.id);
  const row = (await deliveries()).find((d) => d.messageId === message.id);
  if (!row) throw new Error("not queued");
  await takeDeliveries(deps(), { sent: [row.id], unsent: [] });
}

test("a sent reply reads as read in the app, and the agent's next message still counts", async () => {
  const { id: linkId } = await link();
  const run = await runOn(await said("hi", { via: linkId }));
  const answer = await reply(run, "Hello");
  expect(await unreadOf(answer.channelId)).toBe(1);
  await sent(answer);
  expect(await unreadOf(answer.channelId)).toBe(0);
  // A message from the reply's own millisecond would read under the mark, which is one past it.
  await Bun.sleep(2);
  await reply(run, "One more thing");
  expect(await unreadOf(answer.channelId)).toBe(1);
});

test("what the agent posted after the reply but before the reply was sent still counts", async () => {
  const { id: linkId } = await link();
  const run = await runOn(await said("hi", { via: linkId }));
  const answer = await reply(run, "Hello");
  await Bun.sleep(2);
  await reply(run, "One more thing");
  await sent(answer);
  expect(await unreadOf(answer.channelId)).toBe(1);
});

test("a sent reply that kept an earlier place than its post reads as read", async () => {
  const { id: linkId } = await link();
  const run = await runOn(await said("hi", { via: linkId }));
  const answer = await reply(run, "Hello");
  const placed = new Date(answer.createdAt.getTime() - 2 * 60_000);
  await f.db.update(messages).set({ createdAt: placed }).where(eq(messages.id, answer.id));
  expect(await unreadOf(answer.channelId)).toBe(1);
  await sent({ id: answer.id });
  expect(await unreadOf(answer.channelId)).toBe(0);
});

test("a sent reply never moves the read mark back", async () => {
  const { id: linkId } = await link();
  const run = await runOn(await said("hi", { via: linkId }));
  const answer = await reply(run, "Hello");
  await queueSurfaceDelivery(f.db, f.org.id, answer.id);
  const later = new Date(answer.createdAt.getTime() + 60_000);
  await markChannelRead(f.db, f.owner.id, f.org.id, answer.channelId, later);
  const [row] = await deliveries();
  await takeDeliveries(deps(), { sent: [row?.id ?? ""], unsent: [] });
  const [read] = await f.db
    .select()
    .from(channelReads)
    .where(and(eq(channelReads.channelId, answer.channelId), eq(channelReads.userId, f.owner.id)));
  expect(read?.lastReadAt.getTime()).toBe(later.getTime());
});

test("the fallback job notifies once; a later taken is late, and after a taken the job does nothing", async () => {
  const { id: linkId } = await link();
  const run = await runOn(await said("hi", { via: linkId }));
  await queueSurfaceDelivery(f.db, f.org.id, (await reply(run, "One")).id);
  await queueSurfaceDelivery(f.db, f.org.id, (await reply(run, "Two")).id);
  const [one, two] = (await deliveries()).map((d) => d.id);
  if (!one || !two) throw new Error("no deliveries");

  await fallBack(deps(), one);
  expect((await notificationsOf()).map((n) => [n.kind, n.count])).toEqual([["agent_reply", 1]]);
  expect(await takeDeliveries(deps(), { sent: [one], unsent: [] })).toEqual({ sent: 0, unsent: 0, late: [one] });

  await takeDeliveries(deps(), { sent: [two], unsent: [] });
  await fallBack(deps(), two);
  expect((await notificationsOf()).map((n) => [n.kind, n.count])).toEqual([["agent_reply", 1]]);
  expect((await deliveries()).map((d) => d.outcome).sort()).toEqual(["fallback", "sent"]);
});

test("rows older than five minutes are not listed, and pruning keeps a week of deliveries and 90 days of replies", async () => {
  const { id: linkId } = await link();
  const run = await runOn(await said("hi", { via: linkId }));
  await queueSurfaceDelivery(f.db, f.org.id, (await reply(run, "Hello")).id);
  await f.db.update(surfaceDeliveries).set({ createdAt: new Date(Date.now() - 6 * 60_000) });
  expect(await listSurfaceDeliveries(deps(), 50)).toEqual([]);
  expect(await pruneSurfaceRows(f.db)).toBe(0);
  await f.db.insert(surfaceDeliveries).values({ orgId: f.org.id, linkId, kind: "nudge" });
  const aged = (days: number) =>
    f.db.update(surfaceDeliveries).set({ createdAt: new Date(Date.now() - days * 24 * 3600_000) });
  await aged(8);
  expect(await pruneSurfaceRows(f.db)).toBe(1);
  expect((await deliveries()).map((d) => d.kind)).toEqual(["reply"]);
  await aged(89);
  expect(await pruneSurfaceRows(f.db)).toBe(0);
  await aged(91);
  expect(await pruneSurfaceRows(f.db)).toBe(1);
});

test("a file's bytes only for a file of that delivery's reply", async () => {
  const { id: linkId } = await link();
  const run = await runOn(await said("the file", { via: linkId }));
  const dm = await dmOf();
  const store = (name: string) =>
    createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: name,
      name,
      bytes: new TextEncoder().encode(`bytes of ${name}`),
      contentType: "text/plain",
      channelId: dm.id,
    });
  const mine = await store("notes.txt");
  const other = await store("other.txt");
  await queueSurfaceDelivery(
    f.db,
    f.org.id,
    (await reply(run, "Here", { artifacts: [{ id: mine.id, version: 1, title: "notes.txt" }] })).id,
  );
  const [row] = await deliveries();
  const file = await deliveryFile(deps(), row?.id ?? "", mine.id);
  expect(new TextDecoder().decode(file.body)).toBe("bytes of notes.txt");
  expect(file).toMatchObject({ name: "notes.txt", size: 18 });
  expect(await errorOf(deliveryFile(deps(), row?.id ?? "", other.id))).toBe("surface.file_gone");
  expect(await errorOf(deliveryFile(deps(), crypto.randomUUID(), mine.id))).toBe("surface.file_gone");
  await removeLink({ db: f.db }, f.owner.id, linkId);
  expect(await errorOf(deliveryFile(deps(), row?.id ?? "", mine.id))).toBe("surface.file_gone");
});

test("a reply's chart is one more file of its delivery, a PNG read by its derived id; not drawn, it is text", async () => {
  expect(await enableSvgRasterizer()).toBe(true);
  try {
    const { id: linkId } = await link();
    const run = await runOn(await said("how were sales?", { via: linkId }));
    const chart = (title: string) =>
      `\`\`\`chart\n${JSON.stringify({ type: "bar", title, labels: ["North", "South"], series: [{ values: [1200, 800] }] })}\n\`\`\``;
    const body = `North leads.\n\n${chart("Sales/region")}`;
    const message = await reply(run, body);
    await queueSurfaceDelivery(f.db, f.org.id, message.id);
    const [view] = await listSurfaceDeliveries(deps(), 10);
    const id = chartFileId(message.id, 0);
    expect(view?.text).toBe(body);
    expect(view?.files).toEqual([{ id, name: "Sales region.png", contentType: "image/png", size: expect.any(Number) }]);
    const [row] = await deliveries();
    const file = await deliveryFile(deps(), row?.id ?? "", id);
    expect(file).toMatchObject({ name: "Sales region.png", contentType: "image/png", size: view?.files[0]?.size });
    expect(file.body.byteLength).toBe(file.size);
    expect([...file.body.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    // Listed again, it is the same file.
    expect((await listSurfaceDeliveries(deps(), 10))[0]?.files).toEqual(view?.files ?? []);

    // An id of no chart of this message: another place in it, another message's chart, any other id.
    for (const other of [chartFileId(message.id, 1), chartFileId(crypto.randomUUID(), 0), crypto.randomUUID()]) {
      expect(await errorOf(deliveryFile(deps(), row?.id ?? "", other))).toBe("surface.file_gone");
    }
    expect(await errorOf(deliveryFile(deps(), crypto.randomUUID(), id))).toBe("surface.file_gone");

    setSvgRasterizer(null);
    const plain = await reply(run, chart("Not drawn"));
    await queueSurfaceDelivery(f.db, f.org.id, plain.id);
    const undrawn = (await listSurfaceDeliveries(deps(), 10)).find((d) => d.messageId === plain.id);
    expect(undrawn?.files).toEqual([]);
    // In the person's language: the fixture's owner reads Portuguese.
    expect(undrawn?.text).toBe("**Not drawn**\n\n- North · 1.200\n- South · 800");
    const [, second] = await deliveries();
    expect(await errorOf(deliveryFile(deps(), second?.id ?? "", chartFileId(plain.id, 0)))).toBe("surface.file_gone");

    // The first reply's picture is still its file, until the link ends.
    expect((await deliveryFile(deps(), row?.id ?? "", id)).size).toBe(file.size);
    await removeLink({ db: f.db }, f.owner.id, linkId);
    expect(await errorOf(deliveryFile(deps(), row?.id ?? "", id))).toBe("surface.file_gone");
  } finally {
    setSvgRasterizer(null);
  }
});

test("the notifications.message job run twice for one reply makes one delivery and one fallback job", async () => {
  const { id: linkId } = await link();
  const run = await runOn(await said("what's on today?", { via: linkId }));
  const answer = await reply(run, "Two meetings.");
  await runHook(answer.id);
  await runHook(answer.id);
  expect(await deliveries()).toHaveLength(1);
  expect(await f.db.select().from(outbox).where(eq(outbox.kind, SURFACE_FALLBACK_JOB))).toHaveLength(1);
  expect((await notificationsOf()).filter((n) => n.kind === "agent_reply")).toEqual([]);
});

test("a reply carrying a document has a card that opens the document itself, not the message", async () => {
  const { id: linkId } = await link();
  const run = await runOn(await said("the weekly report, please", { via: linkId }));
  const dm = await dmOf();
  const doc = await createArtifact(
    f.artifactDeps,
    { type: "agent", agentId: (await lodi()).id, channelId: dm.id },
    f.org.id,
    { title: "Weekly report", content: { kind: "document", markdown: "All good." } },
  );
  const answer = await reply(run, "Here is the report.", { artifacts: [{ id: doc.id, version: 1, title: doc.title }] });
  expect(await queueSurfaceDelivery(f.db, f.org.id, answer.id)).toBe(true);
  const [listed] = await listSurfaceDeliveries(deps(), 10);
  expect(listed).toMatchObject({ text: "Here is the report.", files: [] });
  expect(listed?.card?.kind).toBe("artifact");
  expect(listed?.card?.url).toEndWith(`/org/${f.org.id}/drive?artifact=${doc.id}`);
});

test("a dropped voice note from the surface: the right hand says so in the person's language, delivered there", async () => {
  const { id: linkId } = await link();
  await tellSurfaceVoiceDropped(deps(), {
    orgId: f.org.id,
    userId: f.owner.id,
    via: { kind: "surface", surface: "example chat", linkId },
  });
  const [listed] = await listSurfaceDeliveries(deps(), 10);
  // It answers the voice note, which is no message: never read as something the right hand said by itself.
  expect(listed).toMatchObject({ kind: "reply", linkId, inReplyTo: null, unprompted: false });
  expect(listed?.text).toBe("Não consegui entender esse áudio. Pode mandar de novo ou escrever?");
  // Reading the conversation back, the right hand is told what the line was, so it doesn't apologise for it.
  const [line] = await f.db
    .select()
    .from(messages)
    .where(and(eq(messages.orgId, f.org.id), eq(messages.id, listed?.messageId ?? "")));
  expect(autoPostNote(line ?? {})).toContain(
    "an automatic notice that a voice note of theirs had no words that could be made out. Nothing went wrong on your side: never apologise for it or call it your mistake",
  );
  // Another link's clip, or one with no link now, tells nobody on the surface.
  await tellSurfaceVoiceDropped(deps(), {
    orgId: f.org.id,
    userId: f.owner.id,
    via: { kind: "surface", surface: "example chat", linkId: crypto.randomUUID() },
  });
  expect(await deliveries()).toHaveLength(1);
});

test("after a switch to another workspace, a reply from the one before is still delivered, under its own name", async () => {
  const view = await link();
  expect((await listSurfaceDeliveries(deps(), 10)).map((d) => d.workspaces)).toEqual([]);
  const run = await runOn(await said("quanto vendemos?", { via: view.id }));
  const early = await reply(run, "Estou vendo");
  await queueSurfaceDelivery(f.db, f.org.id, early.id);
  expect((await listSurfaceDeliveries(deps(), 10)).map((d) => [d.orgName, d.workspaces])).toEqual([["Acme", 1]]);

  const { organization: beta } = await createOrganization(f.db, f.owner.id, { name: "Beta", context: "Beta." });
  await switchLinkWorkspace({ db: f.db }, { userId: f.owner.id }, view.id, beta.id);
  // One queued before the switch and one posted after it: both go out, each naming the workspace it is from.
  const late = await reply(run, "Vendemos 42");
  await runHook(late.id);
  expect(await notificationsOf()).toEqual([]);
  const listed = await listSurfaceDeliveries(deps(), 10);
  expect(listed.map((d) => [d.messageId, d.linkId, d.orgId, d.orgName, d.workspaces])).toEqual([
    [early.id, view.id, f.org.id, "Acme", 2],
    [late.id, view.id, f.org.id, "Acme", 2],
  ]);

  // No longer a member of the workspace the reply is from: not queued, and what was queued is dropped.
  await f.db
    .delete(schema.organizationMembers)
    .where(and(eq(schema.organizationMembers.orgId, f.org.id), eq(schema.organizationMembers.userId, f.owner.id)));
  expect(await queueSurfaceDelivery(f.db, f.org.id, (await reply(run, "Mais uma")).id)).toBe(false);
  expect(await listSurfaceDeliveries(deps(), 10)).toEqual([]);
  expect((await deliveries()).map((d) => d.outcome)).toEqual(["dropped", "dropped"]);
});

test("a reply to a message from a link since replaced stays in the app, whichever workspace the new link answers in", async () => {
  const old = await link();
  const run = await runOn(await said("quanto vendemos?", { via: old.id }));
  await removeLink({ db: f.db }, f.owner.id, old.id);
  const other = await link(f.owner.id, "sender-4004");
  expect(other.id).not.toBe(old.id);
  expect(await queueSurfaceDelivery(f.db, f.org.id, (await reply(run, "Vendemos 42")).id)).toBe(false);

  const { organization: beta } = await createOrganization(f.db, f.owner.id, { name: "Beta", context: "Beta." });
  await switchLinkWorkspace({ db: f.db }, { userId: f.owner.id }, other.id, beta.id);
  await runHook((await reply(run, "E 7 devolvidos")).id);
  expect(await deliveries()).toEqual([]);
  expect((await notificationsOf()).map((n) => n.kind)).toEqual(["agent_reply"]);
});

test("a linked notice or a nudge from the workspace the link left is closed, never sent", async () => {
  const view = await link();
  const { organization: beta } = await createOrganization(f.db, f.owner.id, { name: "Beta", context: "Beta." });
  await f.db.insert(surfaceDeliveries).values([
    { orgId: f.org.id, linkId: view.id, kind: "linked" },
    { orgId: f.org.id, linkId: view.id, kind: "nudge" },
  ]);
  await f.db.insert(notifications).values({
    orgId: f.org.id,
    userId: f.owner.id,
    kind: "agent_reply",
    groupKey: `test:${crypto.randomUUID()}`,
  });
  await switchLinkWorkspace({ db: f.db }, { userId: f.owner.id }, view.id, beta.id);
  expect(await listSurfaceDeliveries(deps(), 10, { nudges: true })).toEqual([]);
  expect((await deliveries()).map((d) => d.outcome)).toEqual(["fallback", "fallback"]);
});

test("a voice note dropped after a switch: the line still goes out, from the workspace it was sent to", async () => {
  const view = await link();
  const { organization: beta } = await createOrganization(f.db, f.owner.id, { name: "Beta", context: "Beta." });
  await switchLinkWorkspace({ db: f.db }, { userId: f.owner.id }, view.id, beta.id);
  await tellSurfaceVoiceDropped(deps(), {
    orgId: f.org.id,
    userId: f.owner.id,
    via: { kind: "surface", surface: "example chat", linkId: view.id },
  });
  const [listed] = await listSurfaceDeliveries(deps(), 10);
  expect(listed).toMatchObject({ kind: "reply", linkId: view.id, orgId: f.org.id, orgName: "Acme", workspaces: 2 });
});

test("what the right hand posts later by itself goes out unprompted while the person's last message came from the surface", async () => {
  const { id: linkId } = await link();
  const asked = await said("have ops open example.com and tell me the title", { via: linkId });
  const promise = await reply(await runOn(asked), "I asked ops. I'll send it here when it answers.");
  await runHook(promise.id);
  const result = await reply(await wokenRun(), "The title is Example Domain.");
  await runHook(result.id);
  // The job retried: still one row for the message.
  await runHook(result.id);

  const listed = await listSurfaceDeliveries(deps(), 10, { unprompted: true });
  expect(listed.map((d) => [d.messageId, d.inReplyTo, d.unprompted])).toEqual([
    [promise.id, asked.id, false],
    [result.id, null, true],
  ]);
  expect(listed[1]).toMatchObject({ kind: "reply", linkId, externalId: SENDER, text: "The title is Example Domain." });
  expect(await f.db.select().from(outbox).where(eq(outbox.kind, SURFACE_FALLBACK_JOB))).toHaveLength(2);
  expect(await notificationsOf()).toEqual([]);
  expect(await f.db.select().from(outbox).where(eq(outbox.kind, "push.send"))).toEqual([]);
});

test("a service that doesn't ask for unprompted replies is listed none: they stay open and fall back to the app", async () => {
  const { id: linkId } = await link();
  const posted = await postFromSurface(
    {
      db: f.db,
      pubsub: f.pubsub,
      judge: f.context.judge,
      artifacts: f.artifactDeps,
      voice: null,
      rateLimiter: createMemoryRateLimiter(),
    },
    { externalId: SENDER, inboundId: "in-1", text: "Have ops find the title", files: [] },
  );
  await drainOutbox(f.db, f.handlers);
  const [asking] = await f.db
    .select()
    .from(agentRuns)
    .where(eq(agentRuns.triggerMessageId, posted.messageId ?? ""));
  if (!asking) throw new Error("no run");
  await f.db.transaction((tx) =>
    deliverNoticeToRun(tx, asking, { kind: "consult_reply", text: "The title is Example Domain.", from: "@ops" }),
  );
  await drainOutbox(f.db, f.handlers);
  // The line about a dropped voice note answers no message either, and no run posted it: an answer, listed to all.
  await tellSurfaceVoiceDropped(deps(), {
    orgId: f.org.id,
    userId: f.owner.id,
    via: { kind: "surface", surface: "example chat", linkId },
  });

  const asks = await listSurfaceDeliveries(deps(), 10, { unprompted: true });
  expect(asks.map((d) => d.unprompted)).toEqual([false, true, false]);
  const later = asks[1]?.id ?? "";
  const plain = await listSurfaceDeliveries(deps(), 10);
  expect(plain.map((d) => [d.id === later, d.unprompted])).toEqual([
    [false, false],
    [false, false],
  ]);
  expect((await listSurfaceDeliveries(deps(), 10, { nudges: true })).map((d) => d.id)).not.toContain(later);
  // Nor counted in the listing's limit: the answer posted after it still comes.
  expect((await listSurfaceDeliveries(deps(), 2)).map((d) => d.id)).toEqual(plain.map((d) => d.id));
  // Not closed by being left out: a service that asks still gets it.
  const row = async () => (await deliveries()).find((d) => d.id === later);
  expect((await row())?.takenAt).toBeNull();

  // Never taken, its five minutes end as any unsent delivery's do: closed as a fallback, for the app to tell.
  await fallBack(deps(), later);
  expect((await row())?.outcome).toBe("fallback");
  expect(await listSurfaceDeliveries(deps(), 10, { unprompted: true })).toHaveLength(2);
});

test("an agent's answer that comes later wakes the right hand, and what that run says goes out unprompted", async () => {
  await link();
  const posted = await postFromSurface(
    {
      db: f.db,
      pubsub: f.pubsub,
      judge: f.context.judge,
      artifacts: f.artifactDeps,
      voice: null,
      rateLimiter: createMemoryRateLimiter(),
    },
    { externalId: SENDER, inboundId: "in-1", text: "Have ops find the title", files: [] },
  );
  await drainOutbox(f.db, f.handlers);
  const [asking] = await f.db
    .select()
    .from(agentRuns)
    .where(eq(agentRuns.triggerMessageId, posted.messageId ?? ""));
  if (!asking) throw new Error("no run");
  // As a consultation's answer reaches the run that asked once it ended: a notice in its DM that starts a run.
  const woke = await f.db.transaction((tx) =>
    deliverNoticeToRun(tx, asking, { kind: "consult_reply", text: "The title is Example Domain.", from: "@ops" }),
  );
  expect(woke.runs).toHaveLength(1);
  await drainOutbox(f.db, f.handlers);

  const listed = await listSurfaceDeliveries(deps(), 10, { unprompted: true });
  expect(listed.map((d) => [d.inReplyTo, d.unprompted])).toEqual([
    [posted.messageId, false],
    [null, true],
  ]);
  const [line] = await f.db
    .select({ runId: messages.agentRunId })
    .from(messages)
    .where(and(eq(messages.orgId, f.org.id), eq(messages.id, listed[1]?.messageId ?? "")));
  expect(line?.runId).toBe(woke.runs[0]?.id ?? "");
});

test("unprompted never goes out when the person last wrote in the app, or their last surface message is past the window", async () => {
  const { id: linkId } = await link();
  await said("from the surface", { via: linkId });
  const run = await wokenRun();
  const inWindow = await reply(
    run,
    "Here is the result.",
    {},
    run.channelId,
    new Date(Date.now() + SURFACE_WINDOW_MS - 60_000),
  );
  const pastWindow = await reply(
    run,
    "And one more.",
    {},
    run.channelId,
    new Date(Date.now() + SURFACE_WINDOW_MS + 60_000),
  );
  expect(await surfaceConversation(f.db, f.org.id, inWindow)).toEqual({ userId: f.owner.id, linkId });
  expect(await surfaceConversation(f.db, f.org.id, pastWindow)).toBeNull();
  expect(await queueSurfaceDelivery(f.db, f.org.id, pastWindow.id)).toBe(false);
  expect(await queueSurfaceDelivery(f.db, f.org.id, inWindow.id)).toBe(true);
  await f.db.delete(surfaceDeliveries);

  await said("now from the app");
  const inApp = await reply(await wokenRun(), "Another result.");
  expect(await surfaceConversation(f.db, f.org.id, inApp)).toBeNull();
  await runHook(inApp.id);
  expect(await deliveries()).toEqual([]);
});

test("unprompted goes where the conversation was when the message was posted, whatever the person wrote before its job ran", async () => {
  const { id: linkId } = await link();
  await said("from the app");
  const postedInApp = await reply(await wokenRun(), "Result one.");
  await said("now from the surface", { via: linkId });
  const postedOnSurface = await reply(await wokenRun(), "Result two.");
  await said("back in the app");
  // Both jobs run late, after the person moved twice.
  await runHook(postedInApp.id);
  await runHook(postedOnSurface.id);
  expect((await deliveries()).map((d) => d.messageId)).toEqual([postedOnSurface.id]);
});

test("unprompted never goes out for another person's DM, a channel, a message from before the link or a link since replaced", async () => {
  // Posted before the sender was linked: a job that runs late finds the person on the surface since, and keeps it in.
  const before = await reply(await wokenRun(), "Posted before the link.");
  const view = await link();
  await said("oi", { via: view.id });
  expect(await queueSurfaceDelivery(f.db, f.org.id, before.id)).toBe(false);

  // Bea is not linked: what the right hand tells her never reaches the owner's sender.
  const bea = await addMember(f.db, f.org.id, "member", "bea");
  await said("oi", { userId: bea.id });
  const forBea = await reply(await wokenRun(bea.id), "Bea, your report is ready.");
  expect(await queueSurfaceDelivery(f.db, f.org.id, forBea.id)).toBe(false);
  // Linked and on the surface herself: hers goes to her sender, never the owner's.
  const beaLink = await link(bea.id, "sender-bea");
  await said("oi de novo", { userId: bea.id, via: beaLink.id });
  const alsoForBea = await reply(await wokenRun(bea.id), "And the numbers.");
  expect(await queueSurfaceDelivery(f.db, f.org.id, alsoForBea.id)).toBe(true);
  expect(
    (await listSurfaceDeliveries(deps(), 10, { unprompted: true })).map((d) => [d.messageId, d.externalId]),
  ).toEqual([[alsoForBea.id, "sender-bea"]]);
  await f.db.delete(surfaceDeliveries);

  const ownerRun = await wokenRun();
  const inChannel = await reply(ownerRun, "Posted in general", {}, f.general.id);
  expect(await queueSurfaceDelivery(f.db, f.org.id, inChannel.id)).toBe(false);

  // The same account linked from another sender since: that one never wrote here.
  await link(f.owner.id, "sender-new");
  const afterRelink = await reply(ownerRun, "For the old sender.");
  await runHook(afterRelink.id);
  expect(await deliveries()).toEqual([]);
});

test("unprompted, a card that waits on the person and a progress line stay in the app", async () => {
  const { id: linkId } = await link();
  await said("oi", { via: linkId });
  const run = await wokenRun();
  const cards = [
    await reply(run, "May I send it to Bea?", { approvalId: crypto.randomUUID() }),
    await reply(run, "Which format?", { questionId: crypto.randomUUID() }),
    await reply(run, "I need the key.", { secretRequestId: crypto.randomUUID() }),
    await reply(run, "Paused this work.", { actionCard: { kind: "usage_paused", state: "paused" } }),
    await reply(run, "I can't think right now.", { noAi: { reason: "no_credential" } }),
    await reply(run, "Still on it", { workUpdate: { id: crypto.randomUUID(), seq: 1 } }),
  ];
  for (const m of cards) expect(await queueSurfaceDelivery(f.db, f.org.id, m.id)).toBe(false);
  expect(await deliveries()).toEqual([]);
  // Answering a surface turn, the same lines still go out: the person asked there and hears why nothing came.
  const turn = await runOn(await said("and now?", { via: linkId }));
  expect(
    await queueSurfaceDelivery(
      f.db,
      f.org.id,
      (await reply(turn, "I can't think right now.", { noAi: { reason: "no_credential" } })).id,
    ),
  ).toBe(true);
});

test("the reminder never also fires for what went out unprompted: nothing is left unread in the app", async () => {
  const { id: linkId } = await link();
  await setNudge(f.db, f.owner.id, linkId, { quietFrom: 0, quietTo: 0 });
  await f.db.update(surfaceLinks).set({ lastSeenAt: new Date() }).where(eq(surfaceLinks.id, linkId));
  await said("tell me when ops is done", { via: linkId });
  const result = await reply(await wokenRun(), "Ops is done.");
  await runHook(result.id);
  expect((await deliveries()).map((d) => d.messageId)).toEqual([result.id]);
  expect(await notificationsOf()).toEqual([]);
  const later = new Date(Date.now() + 5 * 3_600_000);
  expect(await queueSurfaceNudges(f.db, later)).toBe(0);

  // The link is otherwise due one: an in-app notification, as a delivery that could not be sent leaves, brings it.
  await f.db
    .insert(notifications)
    .values({ orgId: f.org.id, userId: f.owner.id, kind: "agent_reply", groupKey: "test:unsent" });
  expect(await queueSurfaceNudges(f.db, later)).toBe(1);
});

test("how an outside meeting goes is said on the surface, while the conversation it was sent from is there", async () => {
  const { id: linkId } = await link();
  const dm = await dmOf();
  const tell = (userId = f.owner.id) =>
    tellSurfaceMeeting(deps(), { orgId: f.org.id, channelId: dm.id, userId }, (l) => `in ${l}`);
  await said("join this", {});
  await tell();
  expect(await deliveries()).toEqual([]);

  await said("join this", { via: linkId });
  await tell();
  // Someone else's meeting is none of theirs.
  await tell(crypto.randomUUID());
  const rows = await deliveries();
  expect(rows.map((r) => [r.kind, r.linkId, r.inReplyTo])).toEqual([["reply", linkId, null]]);
  const posted = await f.db
    .select()
    .from(messages)
    .where(and(eq(messages.channelId, dm.id), eq(messages.authorType, "agent")));
  const lines = posted.filter((m) => m.meta.bodyCode === "surfaceMeeting");
  expect(lines.map((m) => m.body.startsWith("in "))).toEqual([true]);
  expect(autoPostNote(lines[0] ?? {})).toContain("how the outside meeting they sent you to goes");
});
