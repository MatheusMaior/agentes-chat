import { afterEach, beforeEach, expect, test } from "bun:test";
import { createMemoryRateLimiter } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import {
  answerSurfaceQuestion,
  claimLink,
  confirmLink,
  createConversationArtifact,
  insertMessage,
  listSurfaceDeliveries,
  lodiFor,
  mintLinkCode,
  openPersonAgentDm,
  proposeCalendarEvent,
  queueSurfaceDelivery,
  setSurface,
  takeDeliveries,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

const {
  agentQuestions,
  agentRuns,
  calendarEvents,
  calendarProposals,
  choiceAnswers,
  messages,
  pollVotes,
  polls,
  surfaceDeliveries,
} = schema;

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

const SENDER = "sender-5005";
const deps = () => ({ db: f.db, pubsub: f.pubsub, artifacts: f.artifactDeps });
const answerDeps = () => ({ ...deps(), rateLimiter: createMemoryRateLimiter() });

async function link(userId = f.owner.id, externalId = SENDER) {
  const { code } = await mintLinkCode(f.db, userId, f.org.id);
  const { link } = await claimLink({ db: f.db }, { externalId, display: "+1 555 0100", profileName: "Ana", code });
  await confirmLink({ db: f.db }, userId, link.id);
  await f.db.delete(surfaceDeliveries);
  return link.id;
}

async function lodi() {
  const agent = await lodiFor(f.db, f.org.id);
  if (!agent) throw new Error("no right hand");
  return agent;
}

/** A surface turn of the right hand: the person's message from the chat, and the run it started. */
async function turn(linkId: string, userId = f.owner.id) {
  const dm = await openPersonAgentDm(f.db, f.org.id, userId, (await lodi()).id);
  const asked = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: dm.id,
    author: { type: "person", userId },
    body: "help me decide",
    meta: { via: { kind: "surface", surface: "example chat", linkId } },
  });
  const [run] = await f.db
    .insert(agentRuns)
    .values({
      orgId: f.org.id,
      agentId: (await lodi()).id,
      channelId: dm.id,
      threadRootId: asked.id,
      triggerMessageId: asked.id,
      trigger: "dm",
      hop: 1,
      status: "running",
    })
    .returning();
  if (!run) throw new Error("no run");
  return run;
}

async function post(run: { id: string; channelId: string }, body: string, meta: Record<string, unknown>) {
  const m = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: run.channelId,
    author: { type: "agent", agentId: (await lodi()).id, runId: run.id, hop: 1 },
    body,
    meta,
  });
  expect(await queueSurfaceDelivery(f.db, f.org.id, m.id)).toBe(true);
  return m;
}

async function card(
  run: { id: string; channelId: string },
  content: Parameters<typeof createConversationArtifact>[3],
  body = "Pick one.",
) {
  const a = await createConversationArtifact(
    f.artifactDeps,
    { type: "agent", agentId: (await lodi()).id, channelId: run.channelId, threadId: null, runId: run.id },
    f.org.id,
    content,
  );
  return { a, m: await post(run, body, { artifacts: [{ id: a.id, version: 1, title: a.title }] }) };
}

async function questionOn(run: { id: string; channelId: string }, choices: string[] | null, forUserId?: string) {
  const [q] = await f.db
    .insert(agentQuestions)
    .values({
      orgId: f.org.id,
      runId: run.id,
      agentId: (await lodi()).id,
      channelId: run.channelId,
      toolUseId: crypto.randomUUID(),
      text: "Which format?",
      choices,
      requestedForUserId: forUserId ?? null,
      expiresAt: new Date(Date.now() + 3_600_000),
    })
    .returning();
  if (!q) throw new Error("no question");
  return { q, m: await post(run, "Which format?", { questionId: q.id }) };
}

const listed = async () => listSurfaceDeliveries(deps(), 50);
const answer = (questionId: string, option: string, externalId = SENDER) =>
  answerSurfaceQuestion(answerDeps(), { externalId, questionId, option }).then((a) => a.outcome);
const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: { code?: string }) => e.code,
  );

test("a question with choices goes out to tap, and a tap answers it as the person, once", async () => {
  const linkId = await link();
  const run = await turn(linkId);
  const { q, m } = await questionOn(run, ["PDF", "Sheet"]);
  const [d] = await listed();
  expect(d?.question).toEqual({
    id: m.id,
    title: "Which format?",
    options: [
      { id: "0", title: "PDF" },
      { id: "1", title: "Sheet" },
    ],
  });
  // Still there for a service that reads only these.
  expect(d?.choices).toEqual(["PDF", "Sheet"]);

  expect(await codeOf(answer(m.id, "2"))).toBe("surface.no_option");
  expect(await codeOf(answer(m.id, "1", "sender-unknown"))).toBe("surface.unlinked");
  expect(await answer(m.id, "1")).toBe("answered");
  const [row] = await f.db.select().from(agentQuestions).where(eq(agentQuestions.id, q.id));
  expect([row?.status, row?.answer, row?.answeredByUserId]).toEqual(["answered", "Sheet", f.owner.id]);
  expect(await answer(m.id, "0")).toBe("already_answered");
});

test("a tap on a question that ran out says closed, not already answered", async () => {
  const linkId = await link();
  const run = await turn(linkId);
  const { q, m } = await questionOn(run, ["PDF", "Sheet"]);
  await f.db.update(agentQuestions).set({ status: "expired" }).where(eq(agentQuestions.id, q.id));
  expect(await answer(m.id, "0")).toBe("closed");
});

test("no tap for a question with no choices, one for someone else, or one already answered", async () => {
  const bea = await addMember(f.db, f.org.id, "member", "bea");
  const linkId = await link();
  const run = await turn(linkId);
  await questionOn(run, null);
  await questionOn(run, ["Yes", "No"], bea.id);
  const { q } = await questionOn(run, ["Yes", "No"]);
  await f.db.update(agentQuestions).set({ status: "answered" }).where(eq(agentQuestions.id, q.id));
  expect((await listed()).map((d) => d.question)).toEqual([null, null, null]);
});

test("a tap is taken only from a sender the question was delivered to, and not once it fell back to the app", async () => {
  const bea = await addMember(f.db, f.org.id, "member", "bea");
  await link(bea.id, "sender-bea");
  const linkId = await link();
  const run = await turn(linkId);
  const { m } = await questionOn(run, ["PDF", "Sheet"]);
  expect(await codeOf(answer(m.id, "0", "sender-bea"))).toBe("surface.question_gone");
  expect(await codeOf(answer(crypto.randomUUID(), "0"))).toBe("surface.question_gone");
  const [d] = await listed();
  if (!d) throw new Error("not listed");
  await takeDeliveries(deps(), { sent: [], unsent: [d.id] });
  expect(await codeOf(answer(m.id, "0"))).toBe("surface.question_gone");
});

test("a tap on a question delivered over 7 days ago is refused, though its row is kept longer", async () => {
  const linkId = await link();
  const { m } = await questionOn(await turn(linkId), ["PDF", "Sheet"]);
  const deliveredAgo = (days: number) =>
    f.db
      .update(schema.surfaceDeliveries)
      .set({ createdAt: new Date(Date.now() - days * 24 * 3_600_000) })
      .where(eq(schema.surfaceDeliveries.messageId, m.id));
  await deliveredAgo(8);
  expect(await codeOf(answer(m.id, "0"))).toBe("surface.question_gone");
  await deliveredAgo(6);
  expect(await answer(m.id, "0")).toBe("answered");
});

test("a reply line that already asks is the question, read once over its options; one that doesn't, or a longer reply, stays above it", async () => {
  const linkId = await link();
  const run = await turn(linkId);
  const choices = (question: string) => ({
    title: "Indentation",
    content: {
      kind: "choices" as const,
      questions: [{ question, options: [{ label: "Tabs" }, { label: "Spaces" }] }],
    },
  });
  await card(run, choices("Which do you indent with?"), "Tabs or spaces for the new repo?");
  await card(run, choices("Tabs or spaces?"), "The linter accepts both.");
  await card(run, choices("Tabs or spaces?"), "Both pass the linter.\n\nShould I check the other repos too?");
  const [asks, says, aside] = await listed();
  expect([asks?.text, asks?.question?.title]).toEqual(["", "Tabs or spaces for the new repo?"]);
  expect([says?.text, says?.question?.title]).toEqual(["The linter accepts both.", "Tabs or spaces?"]);
  // A side question closing a longer reply doesn't take the card's place.
  expect([aside?.text, aside?.question?.title]).toEqual([
    "Both pass the linter.\n\nShould I check the other repos too?",
    "Tabs or spaces?",
  ]);
});

test("a choice card of one question: a tap is the person's own reply, as the card's answer in the app", async () => {
  const linkId = await link();
  const run = await turn(linkId);
  const { a, m } = await card(run, {
    title: "Next step",
    content: {
      kind: "choices",
      questions: [{ question: "What now?", options: [{ label: "Ship it" }, { label: "Wait a day" }] }],
    },
  });
  const several = await card(run, {
    title: "Two things",
    content: {
      kind: "choices",
      questions: [
        { question: "Color?", options: [{ label: "Red" }, { label: "Blue" }] },
        { question: "Size?", options: [{ label: "S" }, { label: "M" }] },
      ],
    },
  });
  const [one, two] = await listed();
  expect(one?.question).toEqual({
    id: m.id,
    title: "What now?",
    options: [
      { id: "0", title: "Ship it" },
      { id: "1", title: "Wait a day" },
    ],
  });
  expect(two?.question).toBeNull();
  expect(await codeOf(answer(several.m.id, "0"))).toBe("surface.question_gone");

  expect(await answer(m.id, "1")).toBe("answered");
  const [picked] = await f.db.select().from(choiceAnswers).where(eq(choiceAnswers.artifactId, a.id));
  expect([picked?.userId, picked?.picks]).toEqual([f.owner.id, [1]]);
  const [reply] = await f.db
    .select({ body: messages.body, meta: messages.meta })
    .from(messages)
    .where(and(eq(messages.orgId, f.org.id), eq(messages.authorUserId, f.owner.id)))
    .orderBy(schema.messages.createdAt)
    .offset(1);
  expect(reply?.body).toBe("What now? Wait a day");
  expect(reply?.meta.choiceReply).toMatchObject({ id: a.id });
  expect(reply?.meta.via).toEqual({ kind: "surface", surface: "example chat", linkId });
  expect(await answer(m.id, "0")).toBe("already_answered");

  // The run the reply starts answers on the surface, as one a typed message starts does.
  const [replyRow] = await f.db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.orgId, f.org.id), eq(messages.body, "What now? Wait a day")));
  const [next] = await f.db
    .insert(agentRuns)
    .values({
      orgId: f.org.id,
      agentId: (await lodi()).id,
      channelId: run.channelId,
      threadRootId: replyRow?.id ?? "",
      triggerMessageId: replyRow?.id ?? "",
      trigger: "dm",
      hop: 1,
      status: "running",
    })
    .returning();
  if (!next) throw new Error("no run");
  await post(next, "Waiting a day, then.", {});
});

test("a card's recommended option shows under its question, as what the agent went with on a go_on card, in the person's language", async () => {
  const linkId = await link();
  const run = await turn(linkId);
  const options = [{ label: "Light", recommended: true as const }, { label: "Dark" }];
  await card(run, { title: "Cover", content: { kind: "choices", questions: [{ question: "Which cover?", options }] } });
  await card(run, {
    title: "Cover",
    content: { kind: "choices", questions: [{ question: "Which cover?", options }], goOn: true },
  });
  const [plain, goOn] = await listed();
  expect(plain?.question?.title).toBe("Which cover?\nRecomendada: Light");
  expect(goOn?.question?.title).toBe("Which cover?\nSeguindo com esta: Light");
  expect(goOn?.question?.options.map((o) => o.title)).toEqual(["Light", "Dark"]);
});

test("a vote of several options goes as words and its card: one tap would replace the other picks", async () => {
  const linkId = await link();
  const run = await turn(linkId);
  const { a, m } = await card(run, {
    title: "Toppings?",
    content: { kind: "poll", question: "Toppings?", options: ["Olives", "Basil"], multiple: true },
  });
  await f.db
    .insert(polls)
    .values({ artifactId: a.id, orgId: f.org.id, runId: run.id, closesAt: new Date(Date.now() + 3_600_000) });
  const [d] = await listed();
  expect(d?.question).toBeNull();
  expect(await codeOf(answer(m.id, "0"))).toBe("surface.question_gone");
});

test("a vote: a tap marks the person's option, and a closed vote takes none", async () => {
  const linkId = await link();
  const run = await turn(linkId);
  const { a, m } = await card(run, {
    title: "Lunch?",
    content: { kind: "poll", question: "Lunch?", options: ["Pizza", "Salad", "Soup"], multiple: false },
  });
  await f.db
    .insert(polls)
    .values({ artifactId: a.id, orgId: f.org.id, runId: run.id, closesAt: new Date(Date.now() + 3_600_000) });
  const [d] = await listed();
  expect(d?.question?.options.map((o) => o.title)).toEqual(["Pizza", "Salad", "Soup"]);
  expect(await answer(m.id, "2")).toBe("answered");
  const votes = await f.db.select().from(pollVotes).where(eq(pollVotes.artifactId, a.id));
  expect(votes.map((v) => [v.userId, v.option])).toEqual([[f.owner.id, 2]]);
  // The only person in the conversation voted: the vote closed.
  expect(await answer(m.id, "0")).toBe("closed");
});

test("a vote of two people: a second tap from an older list leaves the person's vote as it was", async () => {
  const linkId = await link();
  const run = await turn(linkId);
  const other = await addMember(f.db, f.org.id, "member", "Bruno");
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: run.channelId, userId: other.id });
  const { a, m } = await card(run, {
    title: "Lunch?",
    content: { kind: "poll", question: "Lunch?", options: ["Pizza", "Salad", "Soup"], multiple: false },
  });
  await f.db
    .insert(polls)
    .values({ artifactId: a.id, orgId: f.org.id, runId: run.id, closesAt: new Date(Date.now() + 3_600_000) });
  expect(await answer(m.id, "2")).toBe("answered");
  expect(await answer(m.id, "0")).toBe("already_answered");
  const votes = await f.db.select().from(pollVotes).where(eq(pollVotes.artifactId, a.id));
  expect(votes.map((v) => [v.userId, v.option])).toEqual([[f.owner.id, 2]]);
});

test("an event to confirm: in the person's language, confirmed by the one who asked", async () => {
  const linkId = await link();
  const run = await turn(linkId);
  const proposed = await proposeCalendarEvent(
    { db: f.db, pubsub: f.pubsub },
    {
      orgId: f.org.id,
      agentId: (await lodi()).id,
      runId: run.id,
      channelId: run.channelId,
      threadRootId: run.threadRootId,
      triggerMessageId: run.triggerMessageId,
    },
    {
      title: "Team sync",
      start: "2030-03-04T15:00:00Z",
      end: "2030-03-04T15:30:00Z",
      participants: [
        { type: "person", id: (await addMember(f.db, f.org.id, "member", "Bruno")).id },
        { type: "agent", id: f.agent.id },
      ],
    },
  );
  const [cardMessage] = await f.db
    .select()
    .from(messages)
    .where(and(eq(messages.orgId, f.org.id), eq(messages.body, "Event proposal: Team sync")));
  if (!cardMessage) throw new Error("no card");
  expect(await queueSurfaceDelivery(f.db, f.org.id, cardMessage.id)).toBe(true);
  const [d] = await listed();
  expect(d?.text).toBe("Proposta de evento: Team sync");
  expect(d?.question?.title.split("\n")[0]).toBe("Proposta de evento: Team sync");
  // All the app's card shows before "Confirmar e convidar": the start, the end and who is invited.
  expect(d?.question?.title.split("\n")[1]).toMatch(/2030.*15:00.*15:30.* · Bruno e Dev$/);
  expect(d?.question?.options).toEqual([
    { id: "confirm", title: "Confirmar e convidar" },
    { id: "dismiss", title: "Outro horário" },
  ]);
  expect(await codeOf(answer(cardMessage.id, "1"))).toBe("surface.no_option");
  expect(await answer(cardMessage.id, "confirm")).toBe("answered");
  const events = await f.db.select().from(calendarEvents).where(eq(calendarEvents.orgId, f.org.id));
  expect(events.map((e) => e.title)).toEqual(["Team sync"]);
  expect(await answer(cardMessage.id, "dismiss")).toBe("already_answered");
  expect(proposed.title).toBe("Team sync");
});

test("an event that invites nobody but the one who asked: its button only confirms", async () => {
  const linkId = await link();
  const run = await turn(linkId);
  await proposeCalendarEvent(
    { db: f.db, pubsub: f.pubsub },
    {
      orgId: f.org.id,
      agentId: (await lodi()).id,
      runId: run.id,
      channelId: run.channelId,
      threadRootId: run.threadRootId,
      triggerMessageId: run.triggerMessageId,
    },
    // Who asked makes the event: naming them invites nobody.
    {
      title: "Focus time",
      start: "2030-03-04T15:00:00Z",
      end: "2030-03-04T15:30:00Z",
      participants: [{ type: "person", id: f.owner.id }],
      location: "https://meet.google.com/abc-defg-hij",
    },
  );
  const [cardMessage] = await f.db
    .select()
    .from(messages)
    .where(and(eq(messages.orgId, f.org.id), eq(messages.body, "Event proposal: Focus time")));
  if (!cardMessage) throw new Error("no card");
  expect(await queueSurfaceDelivery(f.db, f.org.id, cardMessage.id)).toBe(true);
  const [d] = await listed();
  // Where it is, as the app's card says it: the meeting, never its link.
  expect(d?.question?.title).toContain(" · Google Meet");
  expect(JSON.stringify(d)).not.toContain("abc-defg-hij");
  expect(d?.question?.options).toEqual([
    { id: "confirm", title: "Confirmar" },
    { id: "dismiss", title: "Outro horário" },
  ]);
  expect(await answer(cardMessage.id, "confirm")).toBe("answered");
  const events = await f.db.select().from(calendarEvents).where(eq(calendarEvents.orgId, f.org.id));
  expect(events.map((e) => e.title)).toEqual(["Focus time"]);
});

test("an event someone else asked for is not the linked admin's to decide from the chat", async () => {
  const linkId = await link();
  const run = await turn(linkId);
  await proposeCalendarEvent(
    { db: f.db, pubsub: f.pubsub },
    {
      orgId: f.org.id,
      agentId: (await lodi()).id,
      runId: run.id,
      channelId: run.channelId,
      threadRootId: run.threadRootId,
      triggerMessageId: run.triggerMessageId,
    },
    { title: "Team sync", start: "2030-03-04T15:00:00Z", end: "2030-03-04T15:30:00Z", participants: [] },
  );
  const other = await addMember(f.db, f.org.id, "member", "Bruno");
  await f.db.update(calendarProposals).set({ requesterUserId: other.id });
  const [cardMessage] = await f.db
    .select()
    .from(messages)
    .where(and(eq(messages.orgId, f.org.id), eq(messages.body, "Event proposal: Team sync")));
  if (!cardMessage) throw new Error("no card");
  expect(await queueSurfaceDelivery(f.db, f.org.id, cardMessage.id)).toBe(true);
  expect(await codeOf(answer(cardMessage.id, "confirm"))).toBe("surface.question_gone");
  expect(await f.db.select().from(calendarEvents).where(eq(calendarEvents.orgId, f.org.id))).toEqual([]);
});
