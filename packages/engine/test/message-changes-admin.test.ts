import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  addChannelMember,
  createIssue,
  createMission,
  deleteMessage,
  drainOutbox,
  editMessage,
  insertMessage,
  listMessages,
  type MachineHub,
  mayDelete,
  messageVersionsOf,
  openApprovalCard,
  openDm,
  postPersonMessage,
  restoreMessage,
} from "../src";
import { addMember, type Fixture, insertRuns, makeAdmin, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";
import { missionRunner, pairedMachine } from "./mission-helpers";
import { besideUncommitted } from "./uncommitted";

/** An administrator deletes in a channel what somebody else, an agent or an app wrote there (ADR 0336 §3). */

let f: Fixture;
let ana: { id: string };
let rui: { id: string };
const start = async (options: Parameters<typeof setup>[0] = {}) => {
  f = await setup(options);
  ana = await addMember(f.db, f.org.id, "member", "Ana");
  rui = await addMember(f.db, f.org.id, "admin", "Rui");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: ana.id });
};
beforeEach(() => start());
afterEach(() => f?.close());

const deps = () => ({ db: f.db, pubsub: f.pubsub, artifacts: f.artifactDeps });
type Extra = Partial<Parameters<typeof postPersonMessage>[4]>;
const post = (body: string, extra: Extra = {}, userId = f.owner.id, channelId = f.general.id) =>
  postPersonMessage({ db: f.db, pubsub: f.pubsub, files: f.artifactDeps }, userId, f.org.id, channelId, {
    body,
    ...extra,
  });
type Written = Partial<Parameters<typeof insertMessage>[1]> & { runId?: string | null };
const agentSays = (body: string, { runId = null, ...more }: Written = {}) =>
  insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "agent", agentId: f.agent.id, runId, hop: 0, stretchId: null },
    body,
    ...more,
  });
const appSays = (body: string) => agentSays(body, { author: { type: "app", appId: crypto.randomUUID() } as never });
const remove = (id: string, userId = rui.id) => deleteMessage(deps(), userId, f.org.id, id);
const restore = (id: string, userId = rui.id) => restoreMessage(deps(), userId, f.org.id, id);
const row = async (id: string) => {
  const [m] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, id));
  if (!m) throw new Error("no row");
  return m;
};
const run = async (status: "running" | "waiting_input" | "done" = "running") => {
  const [r] = await insertRuns(f, 1);
  if (!r) throw new Error("no run");
  await f.db.update(schema.agentRuns).set({ status }).where(eq(schema.agentRuns.id, r.id));
  return r;
};
const endRun = (id: string) => f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, id));
const soon = () => new Date(Date.now() + 3600_000);

describe("who", () => {
  test("any message of a channel, by an administrator alone; brought back by who deleted it alone", async () => {
    const root = await post("assunto");
    const written = [
      await post("da Ana", {}, ana.id),
      await agentSays("do agente"),
      await appSays("do app"),
      await agentSays("na thread", { threadId: root.id }),
    ];
    const other = await addMember(f.db, f.org.id, "admin", "Bia");
    for (const { id } of written) {
      const was = await row(id);
      if (was.authorUserId !== ana.id) await expect(remove(id, ana.id)).rejects.toMatchObject({ code: "forbidden" });
      // Not in the channel, which an administrator reads all the same.
      await remove(id);
      expect(await row(id)).toMatchObject({ body: "", meta: {} });
      for (const who of [ana.id, other.id, f.owner.id])
        await expect(restore(id, who)).rejects.toMatchObject({ code: "forbidden" });
      // One who is no administrator anymore neither.
      expect(await restore(id)).toMatchObject({ id, body: was.body });
      expect(await row(id)).toEqual(was);
      await expect(editMessage(deps(), rui.id, f.org.id, id, { body: "outro" })).rejects.toMatchObject({
        code: "forbidden",
      });
    }
  });

  test("not in a DM of any kind, a task's conversation, nor what stands for something else", async () => {
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: rui.id });
    const withAgent = await openDm(f.db, rui.id, f.org.id, { agentId: f.agent.id });
    const withAna = await openDm(f.db, rui.id, f.org.id, { userId: ana.id });
    const issue = await createIssue(deps(), { type: "person", userId: rui.id }, f.org.id, { title: "Tarefa" });
    const [task] = await f.db
      .insert(schema.channels)
      .values({ orgId: f.org.id, name: "tarefa", kind: "task", visibility: "private" })
      .returning();
    await f.db
      .update(schema.issues)
      .set({ conversationChannelId: task?.id as string })
      .where(eq(schema.issues.id, issue.id));
    for (const m of [
      await agentSays("oi", { channelId: withAgent.id }),
      await post("oi", {}, ana.id, withAna.id),
      await agentSays("andamento", { channelId: task?.id as string }),
    ])
      await expect(remove(m.id)).rejects.toMatchObject({ code: "forbidden" });
    for (const key of ["threadStart", "missionStart", "taskConversation", "fileConversation", "codeSession"]) {
      const m = await agentSays("raiz", { meta: { [key]: { title: "x" } } });
      await expect(remove(m.id)).rejects.toMatchObject({ code: "message.not_deletable" });
    }
  });

  test("someone made an administrator, then not one anymore: neither delete nor Undo after that", async () => {
    const [first, second] = [await agentSays("um"), await agentSays("dois")];
    await expect(remove(first.id, ana.id)).rejects.toMatchObject({ code: "forbidden" });
    await makeAdmin(f.db, f.org.id, ana.id);
    await remove(first.id, ana.id);
    await f.db.delete(schema.organizationMemberRoles).where(eq(schema.organizationMemberRoles.userId, ana.id));
    await expect(restore(first.id, ana.id)).rejects.toMatchObject({ code: "forbidden" });
    await expect(remove(second.id, ana.id)).rejects.toMatchObject({ code: "forbidden" });
    expect(
      mayDelete({ authorType: "agent", authorUserId: null }, { userId: ana.id, administrator: true, kind: "code" }),
    ).toBe(false);
  });

  test("its writer deleted it once and brought it back: that gives them no way back from an administrator's delete", async () => {
    const m = await post("da Ana", {}, ana.id);
    await remove(m.id, ana.id);
    await restore(m.id, ana.id);
    await remove(m.id);
    await expect(restore(m.id, ana.id)).rejects.toMatchObject({ code: "forbidden" });
    expect(await row(m.id)).toMatchObject({ body: "", meta: {} });
    // The words of a deleted message are nobody's to read, its writer's and the administrator's included.
    for (const who of [ana.id, rui.id])
      await expect(messageVersionsOf(f.db, who, f.org.id, m.id)).rejects.toMatchObject({ code: "not_found" });
    expect((await restore(m.id)).body).toBe("da Ana");
  });

  test("two administrators at once: one delete, on record once, and its Undo is the first one's alone", async () => {
    const m = await agentSays("do agente");
    const other = await addMember(f.db, f.org.id, "admin", "Bia");
    await Promise.all([remove(m.id), remove(m.id, other.id)]);
    expect(await f.db.select({ by: schema.messageVersions.byUserId }).from(schema.messageVersions)).toEqual([
      { by: rui.id },
    ]);
    expect(await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "message.deleted"))).toHaveLength(
      1,
    );
    await expect(restore(m.id, other.id)).rejects.toMatchObject({ code: "forbidden" });
    expect((await restore(m.id)).body).toBe("do agente");
  });

  test("on record: who deleted it and whose it was, never the words; nobody is notified", async () => {
    const m = await agentSays("palavra secreta");
    await remove(m.id);
    const audit = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "message.deleted"));
    expect(audit).toMatchObject([
      {
        actorId: rui.id,
        targetId: m.id,
        details: { channelId: f.general.id, author: { type: "agent", id: f.agent.id } },
      },
    ]);
    expect(JSON.stringify(audit)).not.toContain("secreta");
    await drainOutbox(f.db, f.handlers);
    expect(await f.db.select().from(schema.notifications)).toEqual([]);
  });

  test("with replies its place says who wrote it and when, and nothing of its run", async () => {
    const r = await run("done");
    const m = await agentSays("raiz do agente", { runId: r.id, meta: { artifacts: [], consulted: [{ id: "x" }] } });
    await post("resposta", { threadId: m.id });
    await remove(m.id);
    const place = (await listMessages(f.db, ana.id, f.org.id, f.general.id)).find((x) => x.id === m.id);
    expect(place).toMatchObject({
      deleted: true,
      meta: {},
      agentRunId: null,
      author: { type: "agent", id: f.agent.id },
    });
    expect(JSON.stringify(place)).not.toContain("Rui");
  });
});

/** Each kind of card or note: how it is while something waits on it, and what settles it. */
type Kind = () => Promise<{ meta: Record<string, unknown>; settle: (id: string) => Promise<unknown>; more?: Written }>;
const onItself =
  (key: string, waits: Record<string, unknown>, settled: Record<string, unknown>): Kind =>
  async () => ({
    meta: { [key]: waits },
    settle: async (id) => {
      const { meta } = await row(id);
      await f.db
        .update(schema.messages)
        .set({ meta: { ...meta, [key]: { ...waits, ...settled } } })
        .where(eq(schema.messages.id, id));
    },
  });
const card = (kind: string, waits: Record<string, unknown>, settled: Record<string, unknown>) =>
  onItself("actionCard", { kind, ...waits }, settled);
const parkedOn =
  (meta: (runId: string) => Record<string, unknown>): Kind =>
  async () => {
    const r = await run("waiting_input");
    return { meta: meta(r.id), settle: () => endRun(r.id), more: { runId: r.id } };
  };
const artifactCard = async (kind: "choices" | "poll") => {
  const [a] = await f.db
    .insert(schema.artifacts)
    .values({
      orgId: f.org.id,
      kind,
      title: "Qual?",
      channelId: f.general.id,
      inDrive: false,
      createdByType: "agent",
      createdById: f.agent.id,
      updatedByType: "agent",
      updatedById: f.agent.id,
    })
    .returning();
  return a?.id as string;
};

const KINDS: Record<string, Kind> = {
  "an approval": async () => {
    const r = await run("done");
    return {
      meta: {},
      more: { runId: r.id },
      settle: () => f.db.update(schema.approvals).set({ status: "approved" }),
    };
  },
  "a question": async () => {
    const r = await run("done");
    const [q] = await f.db
      .insert(schema.agentQuestions)
      .values({
        orgId: f.org.id,
        runId: r.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        toolUseId: "t",
        text: "Qual?",
        expiresAt: soon(),
      })
      .returning();
    return {
      meta: { questionId: q?.id },
      settle: () => f.db.update(schema.agentQuestions).set({ status: "answered" }),
    };
  },
  "a request for a secret": async () => {
    const r = await run("done");
    const [s] = await f.db
      .insert(schema.secretRequests)
      .values({
        orgId: f.org.id,
        runId: r.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        toolUseId: "t",
        requestedForUserId: ana.id,
        name: "FAKE_TOKEN",
        purpose: "teste",
        targetKind: "env",
        publicKey: "fake",
        expiresAt: soon(),
      })
      .returning();
    return {
      meta: { secretRequestId: s?.id },
      settle: () => f.db.update(schema.secretRequests).set({ status: "canceled" }),
    };
  },
  "an event to confirm": async () => {
    const [p] = await f.db
      .insert(schema.calendarProposals)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        requesterUserId: ana.id,
        channelId: f.general.id,
        title: "Reunião",
        startAt: soon(),
        endAt: soon(),
      })
      .returning();
    return {
      meta: { calendarProposalId: p?.id },
      settle: () => f.db.update(schema.calendarProposals).set({ status: "dismissed" }),
    };
  },
  "a person's turn in its browser": async () => {
    const { machineId } = await pairMachine(deps(), f.owner.id, f.org.id);
    const r = await run("done");
    return {
      meta: { browserHandoff: { status: "pending", machineId, runId: r.id } },
      settle: (id) =>
        f.db.update(schema.browserHandoffs).set({ status: "done" }).where(eq(schema.browserHandoffs.id, id)),
    };
  },
  "a folder to allow on a computer": async () => {
    const { machineId } = await pairMachine(deps(), f.owner.id, f.org.id);
    const requests = schema.machineAccessRequests;
    const [asked] = await f.db
      .insert(requests)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        machineId,
        channelId: f.general.id,
        path: "/tmp/feira",
        expiresAt: soon(),
      })
      .returning();
    return {
      meta: { machineAccess: { requestId: asked?.id, path: "/tmp/feira", decision: "pending" } },
      settle: () => f.db.update(requests).set({ status: "denied" }),
    };
  },
  "options to pick": async () => {
    const id = await artifactCard("choices");
    return {
      meta: { artifacts: [{ id, version: 1, title: "Qual?" }], asksOnCard: true },
      settle: () =>
        f.db.insert(schema.choiceAnswers).values({ artifactId: id, orgId: f.org.id, userId: ana.id, picks: [0] }),
    };
  },
  "a vote": async () => {
    const id = await artifactCard("poll");
    await f.db
      .insert(schema.polls)
      .values({ artifactId: id, orgId: f.org.id, runId: crypto.randomUUID(), closesAt: soon() });
    return {
      meta: { artifacts: [{ id, version: 1, title: "Qual?" }], asksOnCard: true },
      settle: () => f.db.update(schema.polls).set({ closedAt: new Date() }),
    };
  },
  "a change to memory or settings to decide": async () => {
    const [p] = await f.db
      .insert(schema.contextProposals)
      .values({
        orgId: f.org.id,
        target: "org_context",
        baseHash: "h",
        rationale: "r",
        proposedText: "x",
        diff: "",
      } as never)
      .returning();
    return {
      meta: { memoryUpdates: [{ action: "proposed", itemId: p?.id, text: "x" }] },
      settle: () => f.db.update(schema.contextProposals).set({ status: "rejected" }),
    };
  },
  "a session started in a coding app": async () => {
    const [t] = await f.db
      .insert(schema.codingTasks)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        runId: crypto.randomUUID(),
        requestKey: "k",
        provider: "cursor",
        targetId: crypto.randomUUID(),
        projectId: "p",
        project: "p",
        title: "x",
        state: "working",
      } as never)
      .returning();
    return {
      meta: { codingTask: { id: t?.id } },
      settle: () => f.db.update(schema.codingTasks).set({ state: "completed" }),
    };
  },
  "long work's line": async () => ({
    meta: {},
    settle: () => f.db.update(schema.agentWorks).set({ status: "done", finishedAt: new Date() }),
  }),
  "a new agent to create": card(
    "agent_proposal",
    { state: "pending", expiresAt: soon().toISOString() },
    { state: "denied" },
  ),
  "a team to create": card(
    "team_proposal",
    { state: "creating", expiresAt: soon().toISOString() },
    { state: "created" },
  ),
  "a team file to install": card("agent_package", { state: "pending" }, { state: "declined" }),
  "a change in the workspace": card("workspace_action", { state: "pending" }, { state: "applied" }),
  "a costly step to allow": card("autonomy_proposal", { state: "open" }, { state: "not_now" }),
  "a person at their month's limit": card("person_limit", { state: "limited" }, { state: "raised" }),
  "an app to connect": card("connect_app", { params: {} }, { connectedAt: new Date().toISOString() }),
  "a proxy to save": card("proxy_setup", { params: {} }, { savedAt: new Date().toISOString() }),
  "a skill to install": async () => ({
    meta: { actionCard: { kind: "install_skill", params: {} } },
    settle: () => f.db.update(schema.notifications).set({ doneAt: new Date() }),
  }),
  "a code session to start": onItself("codeSuggestion", { status: "pending" }, { status: "declined" }),
  "an outside meeting it is in": onItself("callMeeting", { state: "in" }, { state: "ended" }),
  "a call being summed up": onItself("callRecap", { state: "writing" }, { state: "posted" }),
  "a recording being saved": onItself("callRecording", { state: "processing" }, { state: "ready" }),
  "a follow-up set for later": onItself(
    "notice",
    { kind: "follow_up", refs: { state: "pending" } },
    { refs: { state: "done" } },
  ),
  "work paused on its plan": parkedOn((runId) => ({ actionCard: { kind: "usage_paused", state: "paused", runId } })),
  "an answer due when its plan resets": parkedOn((runId) => ({ usageWait: { runId } })),
  "another turn that note took in": parkedOn((runId) => ({
    usageWait: { runId: crypto.randomUUID(), runIds: [runId] },
  })),
  "a wait for a device": parkedOn((runId) => ({ deviceWait: { runId, state: "waiting" } })),
  "a wait for its computer": parkedOn(() => ({ brainUnavailable: { code: "machine_offline" } })),
  "a wait for the internet": parkedOn(() => ({ noInternet: { key: "k" } })),
};

/** What a kind keeps by the message's id, once there is one. */
const tie = async (name: string, id: string) => {
  const m = await row(id);
  if (name === "an approval")
    await f.db.insert(schema.approvals).values({
      orgId: f.org.id,
      runId: m.agentRunId,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: id,
      messageId: id,
      toolUseId: "t",
      tool: "send_email",
      scope: "mail:write",
      params: {},
      actionHash: "h",
      title: "Enviar",
      expiresAt: soon(),
    });
  if (name === "a person's turn in its browser") {
    const { machineId, runId } = m.meta.browserHandoff as { machineId: string; runId: string };
    await f.db.insert(schema.browserHandoffs).values({
      id,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId,
      machineId,
      kind: "ask",
      status: "pending",
      instructions: "Entre na conta",
      expiresAt: soon(),
    });
  }
  if (name === "long work's line")
    await f.db.insert(schema.agentWorks).values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      anchorMessageId: id,
      ownThread: false,
      title: "x",
      status: "live",
      how: "agent",
      lastUpdateAt: new Date(),
    });
  if (name === "a skill to install")
    await f.db.insert(schema.notifications).values({
      orgId: f.org.id,
      userId: ana.id,
      kind: "change_request",
      waiting: true,
      groupKey: `change_request:card:${id}`,
      source: { messageId: id },
    });
};

describe("while it still waits for someone", () => {
  for (const [name, kind] of Object.entries(KINDS))
    test(`${name}: refused, then deleted and brought back as it was`, async () => {
      const { meta, settle, more } = await kind();
      const m = await agentSays("um cartão", { ...more, meta });
      await tie(name, m.id);
      await expect(remove(m.id)).rejects.toMatchObject({ code: "message.waiting" });
      expect((await row(m.id)).body).toBe("um cartão");
      await settle(m.id);
      const was = await row(m.id);
      await remove(m.id);
      expect(await row(m.id)).toMatchObject({ body: "" });
      await restore(m.id);
      expect(await row(m.id)).toEqual(was);
    });

  test("the note of an outage, while its run is parked on it, and the reply a run is ending on", async () => {
    const r = await run("waiting_input");
    const note = await agentSays("Volto já", { runId: r.id });
    await f.db
      .update(schema.agentRuns)
      .set({ transcript: { outage: { noteId: note.id } } as never })
      .where(eq(schema.agentRuns.id, r.id));
    await expect(remove(note.id)).rejects.toMatchObject({ code: "message.waiting" });
    // What it said on the way is nobody's to wait for, and it is told.
    const line = await agentSays("Um momento", { runId: r.id });
    await remove(line.id);
    await endRun(r.id);
    await remove(note.id);
  });

  test("a card nobody pressed waits as long as it stays in the inbox, and an offer nothing is held by not at all", async () => {
    const old = await agentSays("conecte", {
      meta: { actionCard: { kind: "connect_app", params: {} } },
      createdAt: new Date(Date.now() - 8 * 86_400_000),
    });
    await remove(old.id);
    for (const kind of ["connect_ai", "invite_people", "open_page", "voice_setup", "update_skills", "member_changes"]) {
      const offer = await agentSays("ofereço", { meta: { actionCard: { kind, params: {} } } });
      await remove(offer.id);
    }
    // A person's own message was never held by this rule.
    const theirs = await post("meu", { meta: { codeSuggestion: { status: "pending" } } }, ana.id);
    await remove(theirs.id);
  });
});

test("a request never joins a card that is being deleted: it would wait where nobody sees it", async () => {
  const r = await run("done");
  const m = await agentSays("um cartão", { runId: r.id });
  await tie("an approval", m.id);
  const asked = (status: "approved" | "pending") => f.db.update(schema.approvals).set({ status });
  const joins = () =>
    openApprovalCard(f.db, {
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: m.id,
      runId: r.id,
      exceptId: crypto.randomUUID(),
    });
  expect(await joins()).toBe(m.id);
  const settledAndDeleted = async () => {
    await asked("approved");
    await remove(m.id);
    await asked("pending");
  };
  expect(await besideUncommitted(f.db, m.id, settledAndDeleted, joins)).toBeNull();
});

describe("a mission's cards", () => {
  test("its plan, a decision, a review, a delivery, a command and a failed setup: refused while the mission is open", async () => {
    await f.close();
    await start({ machines: true, missionTools: true });
    const runner = missionRunner(f.machineHub as MachineHub);
    await runner.hello((await pairedMachine(f)).token);
    const root = await post("vamos começar");
    const { id: missionId } = await createMission(f.missionDeps, f.owner.id, f.org.id, {
      agentId: f.agent.id,
      threadId: root.id,
      goal: "Fazer a feira",
    });
    const status = (s: "proposed" | "paused" | "active" | "done") =>
      f.db.update(schema.missions).set({ status: s }).where(eq(schema.missions.id, missionId));
    const says = (key: string, more = {}) =>
      agentSays("cartão", { threadId: root.id, meta: { [key]: { missionId, ...more } } });
    const waits = (id: string) => expect(remove(id)).rejects.toMatchObject({ code: "message.waiting" });
    const base = { orgId: f.org.id, missionId };

    await status("proposed");
    const plan = await says("missionPlan");
    await waits(plan.id);
    await status("active");
    await remove(plan.id);

    const decision = await says("missionDecision");
    await f.db
      .insert(schema.missionDecisions)
      .values({ ...base, messageId: decision.id, question: "?", options: ["a"] });
    await waits(decision.id);
    await f.db.update(schema.missionDecisions).set({ status: "taken" });
    await remove(decision.id);

    const review = await says("missionReview");
    await f.db.insert(schema.missionReviews).values({ ...base, messageId: review.id, title: "x" });
    await waits(review.id);
    await f.db.update(schema.missionReviews).set({ status: "approved" });
    await remove(review.id);

    const promptId = crypto.randomUUID();
    const command = await says("missionCommand", { id: promptId });
    await f.db.insert(schema.missionEvents).values({ ...base, kind: "command_prompt", data: { promptId } });
    await waits(command.id);
    await f.db
      .insert(schema.missionEvents)
      .values({ ...base, kind: "command_decided", data: { promptId, decision: "deny" }, createdAt: soon() });
    await remove(command.id);

    await status("paused");
    const failed = await says("missionSetup", { state: "failed" });
    await waits(failed.id);
    await status("active");
    await remove(failed.id);

    const delivery = await says("missionDelivery");
    await f.db.insert(schema.missionDeliveries).values({ ...base, messageId: delivery.id });
    await waits(delivery.id);
    await status("done");
    await remove(delivery.id);
  });
});
