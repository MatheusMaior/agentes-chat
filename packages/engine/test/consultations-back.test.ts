import { afterEach, describe, expect, test } from "bun:test";
import { asc, eq, inArray, ne, schema, sql } from "@agenteschat/db";
import { type ModelRequest, systemText } from "@agenteschat/providers";
import type { FakeReply } from "@agenteschat/providers/testing";
import {
  type AgentRun,
  answerQuestion,
  CONSULTATION_HUNG_MS,
  CONSULTATION_TTL_MS,
  cancelRun,
  consultationConversation,
  consultationsIn,
  createAgent,
  createAgentRuns,
  createArtifact,
  createIssue,
  deleteAgent,
  deleteIssue,
  deliverNoticeToRun,
  drainOutbox,
  endWork,
  enqueue,
  expireConsultations,
  grantScopes,
  handOffsFrom,
  insertMessage,
  type JobHandlers,
  LATER_JOB,
  listMessages,
  onConsultedRunFinished,
  openAgentDm,
  openDm,
  postPersonMessage,
  releaseInbox,
  reportHandOffs,
  sendNote,
  startNoteRun,
  type ToolContext,
  taskNotice,
  wakesLater,
} from "../src";
import { answer, consultationHelpers, consultReply, inAgentDm, lastText } from "./consultation-fixtures";
import { type Fixture, setup } from "./fixtures";
import { ALL_GITHUB_SCOPES, fakeGithub } from "./tool-fixtures";

/**
 * A chain of agents asking each other as it stops, waits for room, or comes back by itself.
 */

let f: Fixture;

afterEach(async () => {
  await f?.machineHub?.stop();
  await f?.close();
});

const { post, consultations, runs, addInfra } = consultationHelpers(() => f);

describe("stopping a chain, at its edges (ADR 0128)", () => {
  /** @dev asked @infra, whose run never ran. */
  async function asked() {
    const infra = await addInfra();
    const handlers: JobHandlers = {
      ...f.handlers,
      "agent_run.execute": async (job, ctx) => {
        const [run] = await f.db
          .select({ agentId: schema.agentRuns.agentId })
          .from(schema.agentRuns)
          .where(eq(schema.agentRuns.id, String(job.payload.runId)));
        if (run?.agentId === infra.id) return;
        await f.handlers["agent_run.execute"]?.(job, ctx);
      },
    };
    await post("@dev deploy staging");
    await drainOutbox(f.db, handlers);
    const all = await runs();
    const target = all.find((r) => r.agentId === infra.id);
    const asker = all.find((r) => r.agentId === f.agent.id);
    if (!target || !asker) throw new Error("no runs");
    return { infra, handlers, target, asker };
  }

  test("the task a run asked of an agent was on is deleted: who asked hears it now, not when the question expires", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("never sent")) });
    const { target } = await asked();
    const issue = await createIssue({ db: f.db }, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Deploy",
    });
    await f.db.update(schema.agentRuns).set({ issueId: issue.id }).where(eq(schema.agentRuns.id, target.id));

    await deleteIssue({ db: f.db, pubsub: f.pubsub, hub: null } as never, f.owner.id, f.org.id, issue.id);

    expect((await runs()).find((r) => r.id === target.id)?.status).toBe("canceled");
    expect((await consultations())[0]).toMatchObject({ status: "failed" });
  });

  test("the run asked ended as the stop came: what it asked still stops, and its agent reads that", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("never sent")) });
    const { infra, target, asker } = await asked();
    expect((await runs()).find((r) => r.id === asker.id)?.status).toBe("done");

    const out = await cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, asker.id, { chain: true });

    expect(out.status).toBe("done");
    expect((await runs()).find((r) => r.id === target.id)?.status).toBe("canceled");
    const told = await f.db
      .select({ body: schema.messages.body })
      .from(schema.messages)
      .where(
        sql`${schema.messages.meta}->'notice'->>'kind' = 'run_stopped' and ${schema.messages.channelId} = ${f.general.id}`,
      );
    expect(told[0]?.body).toContain(`What you asked of @${infra.handle} stopped with it`);
  });

  test("nothing left to stop under a run that ended: it says so", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("never sent")) });
    const { asker, target } = await asked();
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, target.id));
    await f.db.update(schema.agentConsultations).set({ status: "answered" });
    await expect(
      cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, asker.id, { chain: true }),
    ).rejects.toMatchObject({ code: "run_finished" });
  });

  test("a helper someone else's ask still waits on goes on, and so does what it asked", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("never sent")) });
    const { target, asker } = await asked();
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, asker.id));
    const [ask] = await consultations();
    if (!ask) throw new Error("no ask");
    // Another run of @dev waits on @infra's run too, and that run asked @dev's other run something.
    const other = Bun.randomUUIDv7();
    await f.db
      .insert(schema.agentRuns)
      .values({ ...asker, id: other, triggerMessageId: ask.messageId, status: "running" });
    const row = (over: Partial<typeof ask>) => ({
      ...ask,
      id: Bun.randomUUIDv7(),
      messageId: Bun.randomUUIDv7(),
      ...over,
    });
    await f.db
      .insert(schema.agentConsultations)
      .values([
        row({ askerRunId: other, waitId: `async:${Bun.randomUUIDv7()}` }),
        row({ askerRunId: target.id, targetRunId: other, waitId: `async:${Bun.randomUUIDv7()}` }),
      ]);

    await cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, asker.id, { chain: true });

    const after = await runs();
    expect(after.find((r) => r.id === asker.id)?.status).toBe("canceled");
    expect(after.find((r) => r.id === target.id)?.status).not.toBe("canceled");
    expect(after.find((r) => r.id === other)?.status).toBe("running");
    expect((await consultations()).filter((c) => c.status === "open")).toHaveLength(2);
  });
});

describe("a hand-off held for room (ADR 0131 §7)", () => {
  /** @dev's note to @infra the brakes deferred: its row has no run, and the look that starts it is in the outbox. */
  async function deferred() {
    const infra = await addInfra();
    await post("@dev oi");
    await drainOutbox(f.db, f.handlers);
    const [asker] = await runs();
    if (!asker) throw new Error("no run");
    const sent = await sendNote(f.db, {
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: asker.id,
      hop: 1,
      targetAgentId: infra.id,
      body: "Olha os bugs novos.",
      chain: [f.agent.id],
      deferStart: true,
    });
    if (!sent) throw new Error("not sent");
    await enqueue(f.db, {
      orgId: f.org.id,
      kind: LATER_JOB,
      payload: { messageId: sent.message.id, agentId: infra.id, look: 1 },
      dedupeKey: `${LATER_JOB}:${sent.message.id}:${infra.id}:1`,
      runAt: new Date(Date.now() + 3600_000),
    });
    return { infra, asker, sent };
  }

  test("it stays open while its wake waits, so the asker never hears it was lost and the run answers it", async () => {
    f = await setup({ askAgent: true, reply: () => ({ chunks: ["ok"] }) });
    const { infra, asker, sent } = await deferred();
    expect((await handOffsFrom(f.db, asker))[0]).toMatchObject({ target: null, parked: true });

    const sweep = new Date(Date.now() + CONSULTATION_TTL_MS + 1000);
    expect(await expireConsultations({ db: f.db }, sweep)).toBe(0);
    const [row] = await consultations();
    expect(row?.status).toBe("open");
    expect(row?.expiresAt.getTime()).toBeGreaterThan(sweep.getTime());

    await startNoteRun(f.db, sent.message, infra.id);
    const run = (await runs()).find((r) => r.agentId === infra.id);
    expect((await consultations())[0]).toMatchObject({ status: "open", targetRunId: run?.id });
  });

  test("it holds up no other hand-off: what came back is reported, naming the one that waits", async () => {
    f = await setup({ askAgent: true, reply: () => ({ chunks: ["ok"] }) });
    const { infra, asker } = await deferred();
    const [held] = await consultations();
    if (!held) throw new Error("no row");
    await f.db.insert(schema.agentConsultations).values({
      ...held,
      id: Bun.randomUUIDv7(),
      messageId: Bun.randomUUIDv7(),
      status: "answered",
      answer: "Feito.",
      answeredAt: new Date(),
    });

    const reported = await reportHandOffs({ db: f.db, pubsub: f.pubsub }, asker);

    expect(reported).toHaveLength(1);
    const meta = reported[0]?.message.meta as { notice?: { refs: Record<string, string> } } | undefined;
    expect(meta?.notice?.refs.pending).toBe(`@${infra.handle}`);
  });

  test("past the limit it ends with why, and its wake never starts a run whose answer would go nowhere", async () => {
    f = await setup({ askAgent: true, reply: () => ({ chunks: ["ok"] }) });
    await deferred();
    const sweep = new Date(Date.now() + CONSULTATION_HUNG_MS + 1000);
    expect(await expireConsultations({ db: f.db }, sweep)).toBe(1);
    const [row] = await consultations();
    expect(row?.status).toBe("failed");
    expect(row?.answer).toContain("it never got to start for over 2 hours");
    const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, LATER_JOB));
    expect(jobs).toEqual([]);
  });
});

describe("tell_agent: what comes of work handed off comes back by itself (ADR 0095)", () => {
  /** The judge reads each note's reply as one its sender needs (a result), unless told otherwise. */
  const notesMatter = (kind: string) => (kind === "note_reply" ? 0.9 : undefined);
  /** Whose model call it is: its prompt says which agent it is, never what anyone wrote. */
  const youAre = (req: ModelRequest, name: string) =>
    systemText(req.system).includes(`You are ${name} (@${name.toLowerCase()})`);
  /** What came of work handed off, as it reaches the sender's conversation. */
  const notesBack = async () =>
    (await f.db.select().from(schema.messages).orderBy(asc(schema.messages.createdAt), asc(schema.messages.id))).filter(
      (m) => {
        const n = m.meta.notice as { kind?: string; refs?: Record<string, string> } | undefined;
        return n?.kind === "consult_reply" && n.refs?.kind === "note";
      },
    );
  const refsOf = (m: { meta: Record<string, unknown> }) => (m.meta.notice as { refs: Record<string, string> }).refs;
  const runsOf = async (agentId: string) => (await runs()).filter((r) => r.agentId === agentId);
  const ended = (runId: string) =>
    f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, runId));

  async function addAgent(name: string) {
    return createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name, handle: name.toLowerCase(), role: "Operations", credentialId: f.credential.id },
      { model: "claude-sonnet-5-5" },
    );
  }

  /** A run of @dev in #general on Ana's message, and the context its tools get. */
  async function devRun(body: string) {
    const trigger = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body,
    });
    const [run] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: trigger.id,
        triggerMessageId: trigger.id,
        trigger: "mention",
        hop: 1,
        stretchId: trigger.id,
      })
      .returning();
    if (!run) throw new Error("no run");
    return run;
  }
  const ctxOf = (run: AgentRun): ToolContext => ({
    db: f.db,
    orgId: run.orgId,
    agentId: run.agentId,
    runId: run.id,
    channelId: run.channelId,
    threadRootId: run.threadRootId,
    triggerMessageId: run.triggerMessageId,
  });
  const tell = (run: AgentRun, agent: string, message: string, more: Record<string, unknown> = {}) => {
    if (!f.tools) throw new Error("no tools");
    return f.tools.invoke(ctxOf(run), {
      toolUseId: `tu_${crypto.randomUUID()}`,
      name: "tell_agent",
      input: { agent, message, ...more },
    });
  };
  const ask = (run: AgentRun, agent: string, question: string) => {
    if (!f.tools) throw new Error("no tools");
    return f.tools.invoke(ctxOf(run), {
      toolUseId: `tu_${crypto.randomUUID()}`,
      name: "ask_agent",
      input: { agent, question },
    });
  };
  /** The run another agent's note started (or joined). */
  const runFor = async (c: { targetRunId: string | null } | undefined) => {
    const [run] = await f.db
      .select()
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.id, c?.targetRunId ?? ""));
    if (!run) throw new Error("no run for the note");
    return run;
  };
  /** `run` is done with `body`, its last message there, as its end commits (before its end hook). */
  const endsWith = async (run: AgentRun, body: string) => {
    const said = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: run.channelId,
      author: { type: "agent", agentId: run.agentId, runId: run.id, hop: run.hop },
      body,
    });
    await f.db
      .update(schema.agentRuns)
      .set({ status: "done", replyMessageId: said.id })
      .where(eq(schema.agentRuns.id, run.id));
  };
  /** The end hook of a run in an agents' DM (`executor.ts` runs it after the end commits). */
  const endHook = (run: AgentRun, status: "done" | "failed" | "canceled" = "done", error?: string) =>
    onConsultedRunFinished({ db: f.db, pubsub: f.pubsub, judge: f.context.judge }, run, status, error);
  /** `agent` answered `run`'s note with `body`: its last message there, and its run ends. */
  const answered = async (run: AgentRun, body: string) => {
    await endsWith(run, body);
    return endHook(run);
  };

  /**
   * @dev hands `notes` off in one turn when a person asks, says so in a line, and once what came of them is back,
   * tells the person; each colleague answers with `says[name]`.
   */
  const handing =
    (notes: { agent: string; message: string }[], says: Record<string, (req: ModelRequest) => FakeReply>) =>
    (req: ModelRequest): FakeReply => {
      for (const [name, say] of Object.entries(says)) if (youAre(req, name)) return say(req);
      const last = lastText(req);
      if (last.includes("did with the work you handed it")) return answer("Pronto, voltou tudo.");
      if (last.includes("tool_result")) return answer("Passei adiante; te conto quando voltar.");
      return { chunks: [], toolUses: notes.map((n) => ({ name: "tell_agent", input: n })) };
    };

  /** These agents' runs wait (their jobs are kept) until `release` lets them go, one agent at a time. */
  function holding(...agentIds: string[]) {
    const released = new Set<string>();
    const held = new Map<string, string>();
    const handlers: JobHandlers = {
      ...f.handlers,
      "agent_run.execute": async (job, ctx) => {
        const runId = String(job.payload.runId);
        const [run] = await f.db
          .select({ agentId: schema.agentRuns.agentId })
          .from(schema.agentRuns)
          .where(eq(schema.agentRuns.id, runId));
        if (run && agentIds.includes(run.agentId) && !released.has(runId)) {
          held.set(runId, run.agentId);
          return;
        }
        await f.handlers["agent_run.execute"]?.(job, ctx);
      },
    };
    const release = async (agentId: string) => {
      for (const [runId, of] of held) {
        if (of !== agentId || released.has(runId)) continue;
        released.add(runId);
        await enqueue(f.db, {
          orgId: f.org.id,
          kind: "agent_run.execute",
          payload: { runId },
          dedupeKey: `test:release:${runId}`,
        });
      }
      await drainOutbox(f.db, handlers);
    };
    return { handlers, release };
  }

  test("a note is a row on the run it starts and on the run at work it joins; the conversation hears it as a note", async () => {
    f = await setup({ askAgent: true });
    const infra = await addInfra();
    const events = f.listen(f.general.id);
    const dev = await devRun("@dev avisa o infra do deploy");
    await tell(dev, "@infra", "O deploy de staging terminou: confere a taxa de erro.");
    const [first] = await consultations();
    const [started] = await runsOf(infra.id);
    expect(first).toMatchObject({
      kind: "note",
      askerRunId: dev.id,
      targetAgentId: infra.id,
      targetRunId: started?.id,
      status: "open",
      question: "O deploy de staging terminou: confere a taxa de erro.",
      chain: [f.agent.id],
    });
    // Its run there for Ana takes the next note at its next step: that row waits on it too.
    await tell(dev, "@infra", "E confere a fila de jobs.");
    const second = (await consultations()).find((c) => c.id !== first?.id);
    expect(second).toMatchObject({ kind: "note", targetRunId: started?.id });
    expect(await runsOf(infra.id)).toHaveLength(1);
    await Bun.sleep(5);
    expect(events.filter((e) => e.type === "agent.consulting")).toEqual([
      expect.objectContaining({ kind: "note", runId: dev.id, consultedAgentId: infra.id }),
      expect.objectContaining({ kind: "note", runId: dev.id, consultedAgentId: infra.id }),
    ]);
  });

  test("what came of it reaches the person as the colleague's own report; the sender only notes it, waking nobody", async () => {
    f = await setup({
      askAgent: true,
      judge: notesMatter,
      reply: handing([{ agent: "@infra", message: "O deploy terminou: confere a taxa de erro." }], {
        Infra: () => answer("Taxa de erro em 0,1%, normal."),
      }),
    });
    const infra = await addInfra();
    await post("@dev avisa o infra que o deploy terminou");
    await drainOutbox(f.db, f.handlers);

    const [row] = await consultations();
    expect(row).toMatchObject({ kind: "note", status: "answered", answer: "Taxa de erro em 0,1%, normal." });
    expect(row?.reportedAt).toBeInstanceOf(Date);
    const [back, ...more] = await notesBack();
    expect(more).toEqual([]);
    expect(back).toMatchObject({ channelId: f.general.id, authorAgentId: f.agent.id });
    // On the record for the sender's next turn, waking nobody: the person already read it from Infra.
    expect(back?.meta.notice).toMatchObject({
      kind: "consult_reply",
      from: "@infra",
      refs: { kind: "note", status: "answered", consultationId: row?.id, runId: row?.askerRunId },
    });
    expect(refsOf(back as { meta: Record<string, unknown> }).wake).toBeUndefined();
    expect(await runsOf(f.agent.id)).toHaveLength(1);
    // Infra's report lands in the main conversation, where the person asked, once and as its own: no copy of it
    // comes back from a thread (ADR 0095 addendum of 2026-12-15).
    const main = await listMessages(f.db, f.owner.id, f.org.id, f.general.id);
    const report = main.find((m) => m.author.type === "agent" && m.author.id === infra.id);
    expect(report?.body).toBe("Taxa de erro em 0,1%, normal.");
    expect(report?.meta.handedReport).toBeDefined();
    expect(report?.agentRunId).toBe(row?.targetRunId);
    expect(main.filter((m) => m.body === report?.body)).toHaveLength(1);
    expect(main.some((m) => m.meta.handOffResult)).toBe(false);
    const talk = await consultationConversation(f.db, f.org.id, f.general.id, row?.id ?? "");
    expect(talk?.messages.filter((m) => m.body === report?.body)).toHaveLength(1);
    // Nothing woke Infra again to read anything.
    expect(await runsOf(infra.id)).toHaveLength(1);
    // The model calls: Dev's turn (the hand-off, then its line) and Infra's answer. No relay turn reads the result.
    const asked = f.provider.calls.map((c) => JSON.stringify(c.request.messages));
    expect(asked.filter((m) => m.includes("did with the work you handed it"))).toEqual([]);
    expect(asked).toHaveLength(3);
  });

  for (const goesOn of [true, false]) {
    test(`the coordinator wakes and ${goesOn ? "finishes the job" : "passes"}: exactly one result in the DM`, async () => {
      const hand = handing([{ agent: "@infra", message: "Check the error rate." }], {
        Infra: () => answer("The error rate is 0.1%."),
      });
      f = await setup({
        askAgent: true,
        judge: (kind) => (kind === "hand_off_next" ? 0.9 : notesMatter(kind)),
        reply: (req) =>
          lastText(req).includes("did with the work you handed it")
            ? answer(goesOn ? "All checks passed. I published the release." : "NO_REPLY")
            : hand(req),
      });
      await addInfra();
      const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
      const request = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, dm.id, {
        body: "Check the release with infra.",
      });
      await drainOutbox(f.db, f.handlers);
      expect(await runsOf(f.agent.id)).toHaveLength(2);
      // All of it in the DM's main conversation, where the person asked: Infra's report once, the coordinator's answer
      // once when it has one, and nothing returned from a thread.
      const main = await listMessages(f.db, f.owner.id, f.org.id, dm.id);
      const said = main.filter((m) => m.author.type === "agent" && !m.meta.notice).map((m) => m.body);
      expect(main[0]?.id).toBe(request.id);
      expect(said.filter((b) => b === "The error rate is 0.1%.")).toHaveLength(1);
      expect(said.filter((b) => b === "All checks passed. I published the release.")).toHaveLength(goesOn ? 1 : 0);
      if (goesOn) expect(main.at(-1)?.body).toBe("All checks passed. I published the release.");
      expect(main.some((m) => m.meta.handOffResult)).toBe(false);
      const threaded = await f.db.select().from(schema.messages).where(eq(schema.messages.channelId, dm.id));
      expect(threaded.filter((m) => m.threadId !== null)).toEqual([]);
    });
  }

  test("a bare acknowledgement closes as told: no notice and no run", async () => {
    f = await setup({
      askAgent: true,
      judge: (kind) => (kind === "note_reply" ? 0.1 : undefined),
      reply: handing([{ agent: "@infra", message: "O deploy terminou." }], { Infra: () => answer("Combinado.") }),
    });
    await addInfra();
    await post("@dev avisa o infra que o deploy terminou");
    await drainOutbox(f.db, f.handlers);
    const [row] = await consultations();
    expect(row).toMatchObject({ status: "answered", answer: "Combinado." });
    expect(row?.reportedAt).toBeInstanceOf(Date);
    expect(await notesBack()).toEqual([]);
    expect(await runsOf(f.agent.id)).toHaveLength(1);
  });

  test("two notes of news in one turn: the heads-up reads as delivered in the conversation's list, never as unfinished", async () => {
    f = await setup({ askAgent: true, judge: notesMatter });
    const infra = await addInfra();
    const ops = await addAgent("Ops");
    const dev = await devRun("@dev avisa o infra e o ops dos ids do lote");
    await tell(dev, "@infra", "Os ids do lote são 11, 12 e 13.");
    await tell(dev, "@ops", "Para saber: os ids do lote de ontem são 21 e 22.", { heads_up: true });
    await answered(await runFor((await consultations())[0]), "Anotado.");

    const list = await consultationsIn(f.db, f.org.id, f.general.id);
    expect(list.find((c) => c.consultedAgentId === infra.id)).toMatchObject({
      status: "answered",
      answer: "Anotado.",
      closeReason: null,
    });
    // No run of Ops: the note went in as it was written, with nothing to answer.
    expect(list.find((c) => c.consultedAgentId === ops.id)).toMatchObject({
      status: "answered",
      answer: null,
      consultedRunId: null,
      closeReason: "delivered",
      failure: null,
    });
    expect(await runsOf(ops.id)).toHaveLength(0);
  });

  test("a hand-off its colleague's run ended without replying to: no reply, never delivered, and the sender hears it", async () => {
    f = await setup({ askAgent: true, judge: notesMatter });
    const infra = await addInfra();
    const dev = await devRun("@dev passa o lote ao infra");
    await ended(dev.id);
    await tell(dev, "@infra", "Processa o lote 11 e me diz quantos falharam.");
    const run = await runFor((await consultations())[0]);
    // Its run ends done with no message of its own.
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, run.id));
    await endHook(run);
    const [row] = await consultations();
    expect(row).toMatchObject({ status: "failed", answer: "no reply", closeReason: "no_reply" });
    const [back, ...more] = await notesBack();
    expect(more).toEqual([]);
    expect(refsOf(back as { meta: Record<string, unknown> })).toMatchObject({ status: "failed", wake: "1" });
    expect(await runsOf(f.agent.id)).toHaveLength(2);
    expect((await consultationsIn(f.db, f.org.id, f.general.id))[0]).toMatchObject({
      consultedAgentId: infra.id,
      status: "failed",
      closeReason: "no_reply",
      failure: null,
    });
  });

  test("a note whose colleague's run failed or was stopped says how, with the run's own reason", async () => {
    f = await setup({ askAgent: true, judge: notesMatter });
    const infra = await addInfra();
    const ops = await addAgent("Ops");
    const dev = await devRun("@dev passa o lote ao infra e ao ops");
    await ended(dev.id);
    await tell(dev, "@infra", "Processa o lote 11.");
    await tell(dev, "@ops", "Confere o lote 11 depois.");
    const rows = await consultations();
    const infraRun = await runFor(rows.find((c) => c.targetAgentId === infra.id));
    await f.db
      .update(schema.agentRuns)
      .set({ status: "failed", error: "no_ai" })
      .where(eq(schema.agentRuns.id, infraRun.id));
    await endHook(infraRun, "failed", "no_ai");
    const opsRun = await runFor(rows.find((c) => c.targetAgentId === ops.id));
    await cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, opsRun.id);
    // Stopped by the system, not a person: its failure, never "stopped on purpose".
    const rio = await addAgent("Rio");
    await tell(dev, "@rio", "Arquiva o lote 11.");
    const rioRun = await runFor((await consultations()).find((c) => c.targetAgentId === rio.id));
    await f.db
      .update(schema.agentRuns)
      .set({ status: "canceled", error: "agent_archived" })
      .where(eq(schema.agentRuns.id, rioRun.id));
    await endHook(rioRun, "canceled", "agent_archived");

    const list = await consultationsIn(f.db, f.org.id, f.general.id);
    expect(list.find((c) => c.consultedAgentId === infra.id)).toMatchObject({
      status: "failed",
      closeReason: "run_failed",
      failure: { errorCode: "run.no_ai" },
    });
    expect(list.find((c) => c.consultedAgentId === ops.id)).toMatchObject({
      status: "failed",
      closeReason: "stopped",
      failure: { errorCode: "run.canceled", errorParams: { byUserId: f.owner.id } },
    });
    expect(list.find((c) => c.consultedAgentId === rio.id)).toMatchObject({
      status: "failed",
      closeReason: "run_failed",
      failure: { errorCode: "run.agent_archived" },
    });
  });

  test("a note whose colleague's run failed on a plan that answers only its owner comes back as a sentence, never the code", async () => {
    f = await setup({ askAgent: true, judge: notesMatter });
    await addInfra();
    const dev = await devRun("@dev passa o lote ao infra");
    await ended(dev.id);
    await tell(dev, "@infra", "Processa o lote 11.");
    const infraRun = await runFor((await consultations())[0]);
    await f.db
      .update(schema.agentRuns)
      .set({ status: "failed", error: "plan_not_shared" })
      .where(eq(schema.agentRuns.id, infraRun.id));
    await endHook(infraRun, "failed", "plan_not_shared");
    const [closed] = await consultations();
    expect(closed?.status).toBe("failed");
    expect(closed?.answer).toContain(
      "@infra thinks with an AI plan that doesn't answer the person you are helping, and its owner didn't let it answer this time.",
    );
    expect(closed?.answer).not.toContain("plan_not_shared");
  });

  test("two notes of one turn come back together: the first close writes nothing, the second notes both, waking nobody", async () => {
    f = await setup({
      askAgent: true,
      judge: notesMatter,
      reply: handing(
        [
          { agent: "@infra", message: "Confere a taxa de erro do deploy." },
          { agent: "@ops", message: "Confere a fila de jobs." },
        ],
        { Infra: () => answer("Taxa de erro normal."), Ops: () => answer("Fila vazia.") },
      ),
    });
    const infra = await addInfra();
    const ops = await addAgent("Ops");
    const { handlers, release } = holding(infra.id, ops.id);
    await post("@dev confere o deploy com o infra e o ops");
    await drainOutbox(f.db, handlers);
    expect((await consultations()).map((c) => c.status)).toEqual(["open", "open"]);

    await release(infra.id);
    // Each report reaches the person as its colleague's own, where they asked, as it ends.
    const reported = async () =>
      (await listMessages(f.db, f.owner.id, f.org.id, f.general.id))
        .filter((m) => m.author.type === "agent" && m.meta.handedReport)
        .map((m) => [m.author.id, m.body]);
    expect(await reported()).toEqual([[infra.id, "Taxa de erro normal."]]);
    // Ops still on it: the sender's record waits for both.
    expect((await consultations()).find((c) => c.targetAgentId === infra.id)?.status).toBe("answered");
    expect(await notesBack()).toEqual([]);
    expect(await runsOf(f.agent.id)).toHaveLength(1);

    await release(ops.id);
    const back = await notesBack();
    expect(await reported()).toEqual([
      [infra.id, "Taxa de erro normal."],
      [ops.id, "Fila vazia."],
    ]);
    const main = await listMessages(f.db, f.owner.id, f.org.id, f.general.id);
    expect(main.some((m) => m.meta.handOffResult)).toBe(false);
    // Each reported to the person itself (its handed work): the sender is not woken to relay them.
    expect(back.map((m) => [refsOf(m).agentId, refsOf(m).wake ?? null])).toEqual([
      [infra.id, null],
      [ops.id, null],
    ]);
    expect(await runsOf(f.agent.id)).toHaveLength(1);
  });

  test("a hand-off that ended with nothing posted home wakes the sender once; one that reported home only adds to it", async () => {
    f = await setup({ askAgent: true, judge: notesMatter });
    await addInfra();
    await addAgent("Ops");
    const dev = await devRun("@dev confere com o infra e o ops");
    await ended(dev.id);
    await tell(dev, "@infra", "Confere a taxa de erro.");
    await tell(dev, "@ops", "Confere a fila.");
    const [toInfra, toOps] = await consultations();
    // Ops's work never reached the person (as when it waited for room): its failure is Dev's to tell.
    await f.db.delete(schema.agentWorks).where(eq(schema.agentWorks.consultationId, toOps?.id ?? ""));
    const infraRun = await runFor(toInfra);
    const said = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: infraRun.channelId,
      author: { type: "agent", agentId: infraRun.agentId, runId: infraRun.id, hop: infraRun.hop },
      body: "Taxa normal.",
      meta: { workEnd: { id: infraRun.workId, status: "done" } },
    });
    await f.db
      .update(schema.agentRuns)
      .set({ status: "done", replyMessageId: said.id })
      .where(eq(schema.agentRuns.id, infraRun.id));
    await endWork({ db: f.db, pubsub: f.pubsub }, await runFor(toInfra), "done");
    await endHook(infraRun);
    const opsRun = await runFor(toOps);
    await f.db.update(schema.agentRuns).set({ status: "failed" }).where(eq(schema.agentRuns.id, opsRun.id));
    await endHook(opsRun, "failed", "boom");
    const back = await notesBack();
    expect(back.map((m) => refsOf(m).wake ?? null)).toEqual([null, "1"]);
    expect(await runsOf(f.agent.id)).toHaveLength(2);
  });

  test("closes and claims interleaved: both closes commit before either claim, and the sender still wakes once", async () => {
    f = await setup({ askAgent: true });
    await addInfra();
    await addAgent("Ops");
    const dev = await devRun("@dev confere com o infra e o ops");
    await ended(dev.id);
    await tell(dev, "@infra", "Confere a taxa de erro.");
    await tell(dev, "@ops", "Confere a fila.");
    await f.db
      .update(schema.agentConsultations)
      .set({ status: "answered", answer: "Tudo certo.", answeredAt: new Date() });
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(ne(schema.agentRuns.agentId, f.agent.id));
    const [asker] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, dev.id));
    if (!asker) throw new Error("no run");
    const first = await reportHandOffs({ db: f.db, pubsub: f.pubsub }, asker);
    const second = await reportHandOffs({ db: f.db, pubsub: f.pubsub }, asker);
    expect(first).toHaveLength(2);
    expect(first.flatMap((d) => d.runs)).toHaveLength(1);
    expect(second).toEqual([]);
    expect(await notesBack()).toHaveLength(2);
  });

  test("files a colleague saved quietly come back with the result, and the sender's reply carries those the person sees", async () => {
    f = await setup({ askAgent: true, reply: () => answer("Aqui está o plano.") });
    const infra = await addInfra();
    const dev = await devRun("@dev pede o plano de testes ao infra");
    await ended(dev.id);
    await tell(dev, "@infra", "Escreve o plano de testes.");
    const [note] = await consultations();
    const infraRun = await runFor(note);
    const save = (title: string) =>
      createArtifact(
        f.artifactDeps,
        { type: "agent", agentId: infra.id, channelId: infraRun.channelId, runId: infraRun.id },
        f.org.id,
        { title, content: { kind: "document", markdown: "Versão 1." } },
      );
    // Filed in a Drive folder, on no message: one where the person reads, one left in the agents' conversation.
    const plan = await save("Plano de testes");
    const hidden = await save("Rascunho");
    await f.db
      .update(schema.artifacts)
      .set({ channelId: infraRun.channelId })
      .where(eq(schema.artifacts.id, hidden.id));
    await f.db
      .update(schema.agentConsultations)
      .set({ status: "answered", answer: "Plano pronto, na pasta Relatórios.", answeredAt: new Date() });
    await ended(infraRun.id);
    const [asker] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, dev.id));
    if (!asker) throw new Error("no run");

    const [delivered] = await reportHandOffs({ db: f.db, pubsub: f.pubsub }, asker);
    expect(delivered?.message.meta.handOffFiles).toEqual([{ id: plan.id, version: 1, title: "Plano de testes" }]);
    // The sender reads them by name and id, and that they go with its reply.
    expect(delivered && taskNotice(delivered.message, true)).toContain(`"Plano de testes" (artifact ${plan.id})`);
    expect(delivered?.runs).toHaveLength(1);
    await drainOutbox(f.db, f.handlers);

    const reply = (await listMessages(f.db, f.owner.id, f.org.id, f.general.id)).find(
      (m) => m.body === "Aqui está o plano.",
    );
    expect((reply?.meta.artifacts as { id: string }[] | undefined)?.map((a) => a.id)).toEqual([plan.id]);
  });

  test("a result that lands in another conversation keeps only the files everyone reading there sees", async () => {
    f = await setup({ askAgent: true });
    const infra = await addInfra();
    const dev = await devRun("@dev pede o plano de testes ao infra");
    await ended(dev.id);
    await tell(dev, "@infra", "Escreve o plano de testes.");
    const infraRun = await runFor((await consultations())[0]);
    const save = (title: string) =>
      createArtifact(
        f.artifactDeps,
        { type: "agent", agentId: infra.id, channelId: infraRun.channelId, runId: infraRun.id },
        f.org.id,
        { title, content: { kind: "document", markdown: "Versão 1." } },
      );
    const plan = await save("Plano de testes");
    const hidden = await save("Rascunho");
    await f.db
      .update(schema.artifacts)
      .set({ channelId: infraRun.channelId })
      .where(eq(schema.artifacts.id, hidden.id));
    const [asker] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, dev.id));
    if (!asker) throw new Error("no run");
    // Checked for the agents' conversation, where both pass; it lands in the channel, where one does not.
    const delivered = await deliverNoticeToRun(
      f.db,
      { ...asker, channelId: infraRun.channelId },
      { kind: "consult_reply", text: "Plano pronto." },
      {
        wake: false,
        home: { channelId: f.general.id, threadId: null },
        files: [
          { id: plan.id, version: 1, title: "Plano de testes" },
          { id: hidden.id, version: 1, title: "Rascunho" },
        ],
      },
    );
    expect(delivered.message.channelId).toBe(f.general.id);
    expect(delivered.message.meta.handOffFiles).toEqual([{ id: plan.id, version: 1, title: "Plano de testes" }]);
  });

  test("another agent's note to a run waiting on a person's answer waits there, kept, and its sender hears so once", async () => {
    f = await setup({
      askAgent: true,
      askUser: true,
      judge: notesMatter,
      reply: (req) => {
        if (!inAgentDm(req)) return answer("ok");
        const picked = /The person answered: (\w+)/.exec(lastText(req));
        if (picked) return answer(`Watching the ${picked[1]} metrics and the error rate.`);
        return {
          chunks: [],
          toolUses: [
            {
              name: "ask_user",
              input: {
                why: "The note doesn't say which deploy finished, and the metrics to watch depend on it.",
                question: "Which deploy?",
                choices: ["staging", "production"],
              },
            },
          ],
        };
      },
    });
    await addInfra();
    const dev = await devRun("@dev tell infra the deploy finished");
    await tell(dev, "@infra", "The deploy finished.");
    await drainOutbox(f.db, f.handlers);
    const [first] = await consultations();
    const waiting = await runFor(first);
    expect(waiting.status).toBe("waiting_input");
    const [q] = await f.db.select().from(schema.agentQuestions);
    await f.db
      .update(schema.agentQuestions)
      .set({ requestedForUserId: f.owner.id })
      .where(eq(schema.agentQuestions.id, q?.id ?? ""));

    expect(await tell(dev, "@infra", "Also watch the error rate.")).toMatchObject({
      output: {
        content: expect.stringContaining(
          `@infra is waiting on ${f.owner.name}'s answer to a question it asked, so this waits behind it`,
        ),
      },
    });
    const asked = await f.tools?.invoke(ctxOf(dev), {
      toolUseId: `tu_${crypto.randomUUID()}`,
      name: "ask_agent",
      input: { agent: "@infra", question: "Which region was it?" },
    });
    expect(asked).toMatchObject({
      output: { content: expect.stringContaining(`waiting on ${f.owner.name}'s answer`) },
    });
    const [, note, question] = await consultations();
    expect(note).toMatchObject({ status: "open", targetRunId: waiting.id });
    expect(question).toMatchObject({ status: "open", targetRunId: waiting.id });
    expect((await runFor(note)).pendingMessageIds).toEqual([note?.messageId ?? "", question?.messageId ?? ""]);

    // Never failed as stuck while the person hasn't answered: only the question's own deadline moves it.
    expect(await expireConsultations({ db: f.db }, new Date(Date.now() + 3 * CONSULTATION_HUNG_MS))).toBe(0);
    expect((await consultations()).map((c) => c.status)).toEqual(["open", "open", "open"]);

    await answerQuestion({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, q?.id ?? "", { choice: "staging" });
    await drainOutbox(f.db, f.handlers);
    expect((await consultations()).map((c) => [c.status, c.answer])).toEqual([
      ["answered", "Watching the staging metrics and the error rate."],
      ["answered", "Watching the staging metrics and the error rate."],
      ["answered", "Watching the staging metrics and the error rate."],
    ]);
  });

  test("a note to a run that waits on nothing says nothing of a wait", async () => {
    f = await setup({ askAgent: true, judge: notesMatter, reply: () => answer("ok") });
    await addInfra();
    expect(await tell(await devRun("@dev tell infra"), "@infra", "The deploy finished.")).toMatchObject({
      output: { content: expect.not.stringContaining("is waiting on") },
    });
  });

  test("a colleague waiting on a person holds up no other result: entering the wait lets them come back", async () => {
    const github = fakeGithub();
    f = await setup({
      askAgent: true,
      judge: notesMatter,
      toolSources: [github.source],
      reply: handing(
        [
          { agent: "@infra", message: "Faz o merge do PR #7." },
          { agent: "@ops", message: "Confere a fila de jobs." },
        ],
        {
          Infra: (req) =>
            lastText(req).includes("tool_result")
              ? answer("Merged.")
              : {
                  chunks: [],
                  toolUses: [
                    {
                      name: "github_merge_pr",
                      input: {
                        repo: "acme/app",
                        pr: 7,
                        why: "The checks passed and the change was reviewed: this action finishes what was asked.",
                      },
                    },
                  ],
                },
          Ops: () => answer("Fila vazia."),
        },
      ),
    });
    const infra = await addInfra();
    const ops = await addAgent("Ops");
    await grantScopes(f.db, f.org.id, infra.id, ALL_GITHUB_SCOPES);
    const { handlers, release } = holding(infra.id, ops.id);
    await post("@dev faz o deploy com o infra e o ops");
    await drainOutbox(f.db, handlers);
    await release(ops.id);
    // Ops is back and Infra hasn't started: Ops's result waits.
    expect(await notesBack()).toEqual([]);

    await release(infra.id);
    expect((await runsOf(infra.id))[0]?.status).toBe("waiting_approval");
    const back = await notesBack();
    expect(back.map((m) => refsOf(m).agentId)).toEqual([ops.id]);
    expect((await consultations()).find((c) => c.targetAgentId === infra.id)?.status).toBe("open");
    // Ops reported to the person itself: written for Dev's record, waking nobody.
    expect(refsOf(back[0] as { meta: Record<string, unknown> }).wake).toBeUndefined();
    expect(await runsOf(f.agent.id)).toHaveLength(1);
    // Its approval card is where the person asked.
    const [approval] = await f.db.select().from(schema.approvals);
    expect(approval).toMatchObject({ agentId: infra.id, channelId: f.general.id, status: "pending" });
  });

  test("an agent that handed part on answers once with both parts, and no run starts between agents to read it", async () => {
    f = await setup({
      askAgent: true,
      judge: notesMatter,
      reply: handing([{ agent: "@infra", message: "Cuida do deploy de staging." }], {
        Infra: (req) =>
          lastText(req).includes("tool_result")
            ? answer("Deploy ok; passei a fila ao Ops.")
            : {
                chunks: [],
                toolUses: [
                  { name: "tell_agent", input: { agent: "@ops", message: "Limpa a fila de jobs de staging." } },
                ],
              },
        Ops: () => answer("Fila limpa."),
      }),
    });
    const infra = await addInfra();
    const ops = await addAgent("Ops");
    const { handlers, release } = holding(ops.id);
    await post("@dev pede ao infra para cuidar do deploy");
    await drainOutbox(f.db, handlers);
    const parent = (await consultations()).find((c) => c.targetAgentId === infra.id);
    expect((await runsOf(infra.id))[0]?.status).toBe("done");
    // Infra's own report reaches the person as it ends, where they asked; Ops's comes as Ops ends.
    const reported = async () =>
      (await listMessages(f.db, f.owner.id, f.org.id, f.general.id))
        .filter((m) => m.author.type === "agent" && m.meta.handedReport)
        .map((m) => [m.author.id, m.body]);
    expect(await reported()).toEqual([[infra.id, "Deploy ok; passei a fila ao Ops."]]);
    // Its reply joins as it closes: nothing came back to Dev yet.
    expect(parent).toMatchObject({ status: "open", answer: null });
    expect((await consultationsIn(f.db, f.org.id, f.general.id)).find((c) => c.id === parent?.id)?.waiting).toBe(
      "agents",
    );
    expect(await notesBack()).toEqual([]);

    await release(ops.id);
    expect((await consultations()).find((c) => c.id === parent?.id)).toMatchObject({
      status: "answered",
      answer: "Deploy ok; passei a fila ao Ops.\n\n[@ops, to whom @infra handed part of it]: Fila limpa.",
    });
    const back = await notesBack();
    expect(back.map((m) => [m.channelId, refsOf(m).agentId])).toEqual([[f.general.id, infra.id]]);
    expect(await runsOf(infra.id)).toHaveLength(1);
    expect(await runsOf(ops.id)).toHaveLength(1);
    expect(await reported()).toEqual([
      [infra.id, "Deploy ok; passei a fila ao Ops."],
      [ops.id, "Fila limpa."],
    ]);
    expect((await listMessages(f.db, f.owner.id, f.org.id, f.general.id)).some((m) => m.meta.handOffResult)).toBe(
      false,
    );
    // Infra and Ops each reported to the person themselves: Dev is not woken to relay it.
    expect(await runsOf(f.agent.id)).toHaveLength(1);
  });

  test("an agent that handed part on goes on once when what came back needs a step from it, and that run's reply goes back", async () => {
    let woken = "";
    f = await setup({
      askAgent: true,
      judge: (kind) => (kind === "note_reply" || kind === "handed_back_next" ? 0.9 : undefined),
      reply: handing([{ agent: "@infra", message: "Cuida do deploy de staging." }], {
        Infra: (req) => {
          if (!lastText(req).includes("this came back"))
            return lastText(req).includes("tool_result")
              ? answer("Deploy feito; pedi ao Ops para checar a fila.")
              : {
                  chunks: [],
                  toolUses: [{ name: "tell_agent", input: { agent: "@ops", message: "Checa a fila de staging." } }],
                };
          woken = lastText(req);
          return answer("Destravei os 3 jobs; staging no ar.");
        },
        Ops: () => answer("3 jobs travados na fila."),
      }),
    });
    const infra = await addInfra();
    const ops = await addAgent("Ops");
    const { handlers, release } = holding(ops.id);
    await post("@dev pede ao infra para cuidar do deploy");
    await drainOutbox(f.db, handlers);
    const parent = (await consultations()).find((c) => c.targetAgentId === infra.id);
    expect(parent).toMatchObject({ status: "open", answer: null });

    await release(ops.id);
    const infraRuns = await runsOf(infra.id);
    expect(infraRuns).toHaveLength(2);
    const [first, again] = infraRuns.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    // It goes on in the agents' DM where it answered, and that run is the one that answers.
    expect(again?.channelId).toBe(first?.channelId);
    expect((await consultations()).find((c) => c.id === parent?.id)).toMatchObject({
      status: "answered",
      targetRunId: again?.id,
      answer:
        "Destravei os 3 jobs; staging no ar.\n\n[@ops, to whom @infra handed part of it]: 3 jobs travados na fila.",
    });
    const judged = (f.context.judge as unknown as { calls: { kind: string }[] }).calls;
    expect(judged.map((c) => c.kind)).toContain("handed_back_next");
    // It is told to act and answer in full, not to report to people as after a person's hand-off.
    expect(woken).toContain("instead of your earlier one");
    expect(woken).not.toContain("Tell the people here");
  });

  test("a closer the judge says no to leaves what a concurrent wake took to the run it woke", async () => {
    let moveTo: (() => Promise<void>) | null = null;
    let armed = false;
    f = await setup({
      askAgent: true,
      judge: (kind) => {
        if (kind === "handed_back_next") armed = true;
        return kind === "note_reply" ? 0.9 : kind === "handed_back_next" ? 0.1 : undefined;
      },
      reply: handing([{ agent: "@infra", message: "Cuida do deploy de staging." }], {
        Infra: (req) =>
          lastText(req).includes("tool_result")
            ? answer("Deploy feito; pedi ao Ops para checar a fila.")
            : { chunks: [], toolUses: [{ name: "tell_agent", input: { agent: "@ops", message: "Checa a fila." } }] },
        Ops: () => answer("3 jobs travados na fila."),
      }),
    });
    const infra = await addInfra();
    const ops = await addAgent("Ops");
    const { handlers, release } = holding(ops.id);
    await post("@dev pede ao infra para cuidar do deploy");
    await drainOutbox(f.db, handlers);
    const parent = (await consultations()).find((c) => c.targetAgentId === infra.id);
    const [opsRun] = await runsOf(ops.id);
    // Another colleague's close, judged yes at the same moment, moves what is owed to the run it woke between this
    // closer's read and its close (as `goOnBetween` does under the asker's lock).
    moveTo = () =>
      f.db
        .update(schema.agentConsultations)
        .set({ targetRunId: opsRun?.id })
        .where(eq(schema.agentConsultations.id, parent?.id ?? ""))
        .then(() => {});
    const realTransaction = f.db.transaction.bind(f.db);
    f.db.transaction = (async (...args: Parameters<typeof realTransaction>) => {
      if (armed && moveTo) {
        const move = moveTo;
        moveTo = null;
        await move();
      }
      return realTransaction(...args);
    }) as typeof f.db.transaction;
    await release(ops.id);
    f.db.transaction = realTransaction;

    expect(armed).toBe(true);
    expect(moveTo).toBeNull();
    // Still open for the run that took it: that run's reply goes back, not the earlier one.
    expect((await consultations()).find((c) => c.id === parent?.id)).toMatchObject({
      status: "open",
      targetRunId: opsRun?.id,
    });
  });

  test("an agent that goes on with what came back and fails still sends up what its colleagues sent back, with why", async () => {
    f = await setup({
      askAgent: true,
      judge: (kind) => (kind === "note_reply" || kind === "handed_back_next" ? 0.9 : undefined),
      reply: handing([{ agent: "@infra", message: "Cuida do deploy de staging." }], {
        Infra: (req) =>
          lastText(req).includes("this came back")
            ? { chunks: [], failMidStream: { error: "model_error", retryable: false, inputTokens: null } }
            : lastText(req).includes("tool_result")
              ? answer("Deploy feito; pedi ao Ops para checar a fila.")
              : {
                  chunks: [],
                  toolUses: [{ name: "tell_agent", input: { agent: "@ops", message: "Checa a fila de staging." } }],
                },
        Ops: () => answer("3 jobs travados na fila."),
      }),
    });
    const infra = await addInfra();
    const ops = await addAgent("Ops");
    const { handlers, release } = holding(ops.id);
    await post("@dev pede ao infra para cuidar do deploy");
    await drainOutbox(f.db, handlers);
    await release(ops.id);
    const infraRuns = (await runsOf(infra.id)).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    expect(infraRuns.map((r) => r.status)).toEqual(["done", "failed"]);
    const parent = (await consultations()).find((c) => c.targetAgentId === infra.id);
    expect(parent?.status).toBe("failed");
    expect(parent?.answer).toContain("[@ops, to whom @infra handed part of it]: 3 jobs travados na fila.");
  });

  test("what comes back while the agent that handed it on still works is read at its next step, and joins its answer even if it ends first", async () => {
    f = await setup({ askAgent: true, judge: notesMatter });
    const infra = await addInfra();
    await addAgent("Ops");
    const dev = await devRun("@dev pede ao infra");
    await ended(dev.id);
    await tell(dev, "@infra", "Cuida do deploy de staging.");
    const toInfra = (await consultations())[0];
    const infraRun = await runFor(toInfra);
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, infraRun.id));
    await tell(infraRun, "@ops", "Limpa a fila de jobs.");
    const toOps = (await consultations()).find((c) => c.askerRunId === infraRun.id);
    await answered(await runFor(toOps), "Fila limpa.");

    const [after] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, infraRun.id));
    const pending = await f.db
      .select()
      .from(schema.messages)
      .where(inArray(schema.messages.id, after?.pendingMessageIds ?? []));
    expect(pending.map((m) => (m.meta.notice as { kind?: string } | undefined)?.kind)).toEqual(["consult_reply"]);
    const line = "[@ops, to whom @infra handed part of it]: Fila limpa.";
    expect((await consultations()).find((c) => c.id === toInfra?.id)).toMatchObject({ status: "open", answer: line });

    // It ends after its last look at its inbox: what came back still goes with its answer, and no run starts to read it.
    await answered(infraRun, "Deploy feito.");
    await releaseInbox(f.db, f.pubsub, infraRun, { reason: "done" });
    expect((await consultations()).find((c) => c.id === toInfra?.id)).toMatchObject({
      status: "answered",
      answer: `Deploy feito.\n\n${line}`,
    });
    expect(await runsOf(infra.id)).toHaveLength(1);
    expect((await notesBack()).filter((m) => m.channelId === f.general.id)).toHaveLength(1);
  });

  test("what comes back between the end of the run that handed it on and that run's end hook joins its reply", async () => {
    f = await setup({ askAgent: true, judge: notesMatter });
    await addInfra();
    await addAgent("Ops");
    const dev = await devRun("@dev pede ao infra");
    await ended(dev.id);
    await tell(dev, "@infra", "Cuida do deploy de staging.");
    const toInfra = (await consultations())[0];
    const infraRun = await runFor(toInfra);
    await tell(infraRun, "@ops", "Limpa a fila de jobs.");
    const toOps = (await consultations()).find((c) => c.askerRunId === infraRun.id);
    await endsWith(infraRun, "Deploy feito; passei a fila ao Ops.");
    await answered(await runFor(toOps), "Fila limpa.");
    await endHook(infraRun);
    expect((await consultations()).find((c) => c.id === toInfra?.id)).toMatchObject({
      status: "answered",
      answer: "Deploy feito; passei a fila ao Ops.\n\n[@ops, to whom @infra handed part of it]: Fila limpa.",
    });
    expect(await notesBack()).toHaveLength(1);
  });

  test("a heads-up to an agent outside the request starts no work, neither holds the verdict going up nor joins it", async () => {
    f = await setup({ askAgent: true, judge: notesMatter });
    const infra = await addInfra();
    const qa = await addAgent("QA");
    const ops = await addAgent("Ops");
    const dev = await devRun("@dev pede ao infra para revisar o PR");
    await ended(dev.id);
    await tell(dev, "@infra", "Revisa o PR 7 com o QA.");
    const toInfra = (await consultations())[0];
    const infraRun = await runFor(toInfra);
    await tell(infraRun, "@qa", "Revisa o PR 7.");
    await endsWith(infraRun, "Pedi a revisão ao QA.");
    await endHook(infraRun);
    const toQa = (await consultations()).find((c) => c.targetAgentId === qa.id);
    const qaRun = await runFor(toQa);
    const told = await tell(qaRun, "@ops", "O PR 7 foi aprovado.", { heads_up: true });
    expect(JSON.stringify(told)).toContain("news only");
    await answered(qaRun, "Aprovado.");

    // Delivered as it was written: no run of Ops, nothing open, nothing to come back.
    expect((await consultations()).find((c) => c.targetAgentId === ops.id)).toMatchObject({
      status: "answered",
      targetRunId: null,
    });
    expect(await runsOf(ops.id)).toHaveLength(0);
    expect((await consultations()).find((c) => c.id === toInfra?.id)).toMatchObject({
      status: "answered",
      answer: "Pedi a revisão ao QA.\n\n[@qa, to whom @infra handed part of it]: Aprovado.",
    });
    expect((await notesBack()).map((m) => [m.channelId, refsOf(m).agentId])).toEqual([[f.general.id, infra.id]]);
    expect(await runsOf(qa.id)).toHaveLength(1);
  });

  test("the same words handed to several agents in one turn: the first works on it, the others are only told", async () => {
    f = await setup({ askAgent: true, judge: notesMatter });
    const infra = await addInfra();
    const ops = await addAgent("Ops");
    const dev = await devRun("@dev avisa o time do deploy");
    await ended(dev.id);
    await tell(dev, "@infra", "O deploy de hoje saiu, confiram.");
    const copy = await tell(dev, "@ops", "O deploy de hoje saiu, confiram!");
    expect(JSON.stringify(copy)).toContain("one agent does a job");
    const rows = await consultations();
    expect(rows.find((c) => c.targetAgentId === infra.id)?.status).toBe("open");
    expect(rows.find((c) => c.targetAgentId === ops.id)).toMatchObject({ status: "answered", targetRunId: null });
    expect(await runsOf(ops.id)).toHaveLength(0);
  });

  test("without heads_up, a note from a run answering another agent is part of its answer", async () => {
    f = await setup({ askAgent: true, judge: notesMatter });
    await addInfra();
    const ops = await addAgent("Ops");
    const dev = await devRun("@dev pede ao infra");
    await ended(dev.id);
    await tell(dev, "@infra", "Cuida do deploy.");
    const toInfra = (await consultations())[0];
    const infraRun = await runFor(toInfra);
    await tell(infraRun, "@ops", "O deploy saiu.");
    await answered(infraRun, "Deploy feito.");
    expect((await consultations()).find((c) => c.id === toInfra?.id)?.status).toBe("open");
    await answered(await runFor((await consultations()).find((c) => c.targetAgentId === ops.id)), "Anotado.");
    expect((await consultations()).find((c) => c.id === toInfra?.id)).toMatchObject({
      status: "answered",
      answer: "Deploy feito.\n\n[@ops, to whom @infra handed part of it]: Anotado.",
    });
  });

  test("two parts handed on that come back at once both join the answer", async () => {
    f = await setup({ askAgent: true, judge: notesMatter });
    await addInfra();
    const ops = await addAgent("Ops");
    const qa = await addAgent("QA");
    const dev = await devRun("@dev pede ao infra");
    await ended(dev.id);
    await tell(dev, "@infra", "Cuida do deploy de staging.");
    const toInfra = (await consultations())[0];
    const infraRun = await runFor(toInfra);
    await tell(infraRun, "@ops", "Limpa a fila de jobs.");
    await tell(infraRun, "@qa", "Roda os testes de fumaça.");
    await answered(infraRun, "Deploy feito.");
    const partOf = async (agentId: string) => runFor((await consultations()).find((c) => c.targetAgentId === agentId));
    const [opsRun, qaRun] = [await partOf(ops.id), await partOf(qa.id)];
    await Promise.all([answered(opsRun, "Fila limpa."), answered(qaRun, "Testes verdes.")]);
    const parent = (await consultations()).find((c) => c.id === toInfra?.id);
    expect(parent?.status).toBe("answered");
    expect(parent?.answer?.split("\n\n").sort()).toEqual([
      "Deploy feito.",
      "[@ops, to whom @infra handed part of it]: Fila limpa.",
      "[@qa, to whom @infra handed part of it]: Testes verdes.",
    ]);
    expect(await notesBack()).toHaveLength(1);
  });

  test("a part too long to join the answer whole says it was cut", async () => {
    f = await setup({ askAgent: true, judge: notesMatter });
    await addInfra();
    const ops = await addAgent("Ops");
    const dev = await devRun("@dev pede ao infra");
    await ended(dev.id);
    await tell(dev, "@infra", "Cuida do deploy de staging.");
    const infraRun = await runFor((await consultations())[0]);
    await tell(infraRun, "@ops", "Limpa a fila de jobs.");
    const opsRun = await runFor((await consultations()).find((c) => c.targetAgentId === ops.id));
    await answered(opsRun, "Fila limpa. ".repeat(1500));
    const joined = (await consultations()).find((c) => c.targetAgentId === infraRun.agentId)?.answer;
    expect(joined).toStartWith("[@ops, to whom @infra handed part of it]: Fila limpa.");
    expect(joined).toEndWith("…");
  });

  test("people read a part handed on as that agent's words, and not one that couldn't be done; the agent reads both", async () => {
    f = await setup({ askAgent: true, judge: notesMatter });
    await addInfra();
    const ops = await addAgent("Ops");
    const qa = await addAgent("QA");
    const dev = await devRun("@dev pede ao infra");
    await ended(dev.id);
    await tell(dev, "@infra", "Cuida do deploy de staging.");
    const toInfra = (await consultations())[0];
    const infraRun = await runFor(toInfra);
    await tell(infraRun, "@ops", "Limpa a fila de jobs.");
    await tell(infraRun, "@qa", "Roda os testes de fumaça.");
    await answered(infraRun, "Deploy feito.");
    const partOf = async (agentId: string) => runFor((await consultations()).find((c) => c.targetAgentId === agentId));
    await answered(await partOf(ops.id), "Fila limpa.");
    const qaRun = await partOf(qa.id);
    await f.db.update(schema.agentRuns).set({ status: "failed" }).where(eq(schema.agentRuns.id, qaRun.id));
    await endHook(qaRun, "failed", "model_error");

    const shown = "Deploy feito.\n\nops: Fila limpa.";
    const listed = (await consultationsIn(f.db, f.org.id, f.general.id)).find((c) => c.id === toInfra?.id);
    expect(listed).toMatchObject({ status: "answered", answer: shown });
    const [back, ...more] = await notesBack();
    expect(more).toEqual([]);
    expect(back?.meta.notice).toMatchObject({
      refs: { answer: shown },
      text: expect.stringContaining(
        "Deploy feito.\n\n[@ops, to whom @infra handed part of it]: Fila limpa.\n\n[@qa, to whom @infra handed part of it]: couldn't: model_error",
      ),
    });
  });

  test("colleagues whose runs both ended before either row closed: the sender still wakes once", async () => {
    f = await setup({ askAgent: true, judge: notesMatter });
    const infra = await addInfra();
    const ops = await addAgent("Ops");
    const dev = await devRun("@dev confere com o infra e o ops");
    await ended(dev.id);
    await tell(dev, "@infra", "Confere a taxa de erro.");
    await tell(dev, "@ops", "Confere a fila.");
    const runOf = async (agentId: string) => runFor((await consultations()).find((c) => c.targetAgentId === agentId));
    const [infraRun, opsRun] = [await runOf(infra.id), await runOf(ops.id)];
    // Both are done about together: each row closes only after its end hook's judge call.
    await endsWith(infraRun, "Taxa de erro normal.");
    await endsWith(opsRun, "Fila vazia.");
    await endHook(infraRun);
    expect(await notesBack()).toEqual([]);
    await endHook(opsRun);
    expect((await notesBack()).map((m) => [refsOf(m).agentId, refsOf(m).wake ?? null])).toEqual([
      [infra.id, null],
      [ops.id, "1"],
    ]);
    expect(await runsOf(f.agent.id)).toHaveLength(2);
  });

  test("a note that joined a run at work and wasn't read when it failed goes to a run of its own, whose answer comes back", async () => {
    f = await setup({ askAgent: true, judge: notesMatter });
    await addInfra();
    const dev = await devRun("@dev pede ao infra");
    await ended(dev.id);
    await tell(dev, "@infra", "Confere a taxa de erro.");
    const [first] = await consultations();
    const working = await runFor(first);
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, working.id));
    await tell(dev, "@infra", "E confere a fila de jobs.");
    const joined = (await consultations()).find((c) => c.id !== first?.id);
    expect(joined?.targetRunId).toBe(working.id);
    // The executor's `fail`: failed, its end hook, then its unread messages get a run of their own.
    await f.db.update(schema.agentRuns).set({ status: "failed" }).where(eq(schema.agentRuns.id, working.id));
    await endHook(working, "failed", "model_error");
    const released = await releaseInbox(f.db, f.pubsub, working, { reason: "failed" });
    const own = await runFor({ targetRunId: released?.runId ?? null });
    expect((await consultations()).find((c) => c.id === joined?.id)).toMatchObject({
      status: "open",
      targetRunId: own.id,
    });
    expect(await notesBack()).toEqual([]);
    await answered(own, "Fila vazia: 0 jobs.");
    const rowOf = async (id?: string) => (await consultations()).find((c) => c.id === id);
    expect(await rowOf(first?.id)).toMatchObject({ status: "failed", answer: "model_error" });
    expect(await rowOf(joined?.id)).toMatchObject({ status: "answered", answer: "Fila vazia: 0 jobs." });
    expect((await notesBack()).map((m) => refsOf(m).status)).toEqual(["failed", "answered"]);
  });

  test("a note that joined a run at work after its last look at its inbox goes to a run of its own, not into that run's answer", async () => {
    f = await setup({ askAgent: true, judge: notesMatter });
    await addInfra();
    const dev = await devRun("@dev pede ao infra");
    await ended(dev.id);
    await tell(dev, "@infra", "Confere a taxa de erro.");
    const [first] = await consultations();
    const working = await runFor(first);
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, working.id));
    await tell(dev, "@infra", "E confere a fila de jobs.");
    const joined = (await consultations()).find((c) => c.id !== first?.id);
    const rowOf = async (id?: string) => (await consultations()).find((c) => c.id === id);
    // It ends with its answer to the first: its end hook, then what it didn't read gets a run of its own.
    await answered(working, "Taxa de erro normal.");
    expect(await rowOf(first?.id)).toMatchObject({ status: "answered", answer: "Taxa de erro normal." });
    expect(await rowOf(joined?.id)).toMatchObject({ status: "open" });
    const released = await releaseInbox(f.db, f.pubsub, working, { reason: "done" });
    const own = await runFor({ targetRunId: released?.runId ?? null });
    expect(await rowOf(joined?.id)).toMatchObject({ status: "open", targetRunId: own.id });
    await answered(own, "Fila vazia: 0 jobs.");
    expect(await rowOf(joined?.id)).toMatchObject({ status: "answered", answer: "Fila vazia: 0 jobs." });
    expect((await notesBack()).map((m) => [refsOf(m).consultationId, refsOf(m).wake ?? null])).toEqual([
      [first?.id, null],
      [joined?.id, "1"],
    ]);
  });

  test("a note that joined a run at work and wasn't read when it paused on an approval goes to a run of its own; the rest wait for it", async () => {
    const github = fakeGithub();
    let dev: AgentRun | undefined;
    let joining: Promise<unknown> | undefined;
    f = await setup({
      askAgent: true,
      judge: notesMatter,
      toolSources: [github.source],
      reply: (req) => {
        if (youAre(req, "Ops")) return answer("Deploy conferido.");
        if (!youAre(req, "Infra")) return answer("Pronto.");
        if (lastText(req).includes("E confere a fila")) return answer("Fila vazia: 0 jobs.");
        // The second note comes in while it thinks, after its last look at its inbox.
        joining ??= tell(dev as AgentRun, "@infra", "E confere a fila de jobs.");
        return {
          chunks: ["Fazendo o merge."],
          hold: joining,
          toolUses: [
            {
              name: "github_merge_pr",
              input: {
                repo: "acme/app",
                pr: 7,
                why: "The checks passed and the change was reviewed: this action finishes what was asked.",
              },
            },
          ],
        };
      },
    });
    const infra = await addInfra();
    const ops = await addAgent("Ops");
    await grantScopes(f.db, f.org.id, infra.id, ALL_GITHUB_SCOPES);
    const { handlers, release } = holding(infra.id);
    dev = await devRun("@dev faz o deploy com o infra e o ops");
    await ended(dev.id);
    await tell(dev, "@infra", "Faz o merge do PR #7.");
    await tell(dev, "@ops", "Confere o deploy.");
    await drainOutbox(f.db, handlers);
    expect(await notesBack()).toEqual([]);

    await release(infra.id);
    const infraRuns = await runsOf(infra.id);
    const paused = infraRuns.find((r) => r.status === "waiting_approval");
    const own = infraRuns.find((r) => r.status === "queued");
    const rowOf = async (question: string) => (await consultations()).find((c) => c.question === question);
    expect(await rowOf("Faz o merge do PR #7.")).toMatchObject({ status: "open", targetRunId: paused?.id });
    expect(await rowOf("E confere a fila de jobs.")).toMatchObject({ status: "open", targetRunId: own?.id });
    // That note is being worked on again: Ops's result waits for it.
    expect(await notesBack()).toEqual([]);

    await release(infra.id);
    expect(await rowOf("E confere a fila de jobs.")).toMatchObject({
      status: "answered",
      answer: "Fila vazia: 0 jobs.",
    });
    const back = await notesBack();
    expect(back.map((m) => [refsOf(m).agentId, refsOf(m).wake ?? null, refsOf(m).pending ?? null])).toEqual([
      [ops.id, null, null],
      [infra.id, "1", "@infra"],
    ]);
    const read = f.provider.calls.map((c) => lastText(c.request)).find((t) => t.includes("Fila vazia: 0 jobs."));
    expect(read).toContain("Still out, waiting on a person or a computer: @infra.");
    expect(await rowOf("Faz o merge do PR #7.")).toMatchObject({ status: "open" });
  });

  test("between agents, only what this run handed on keeps its promise, not what another run there handed on", async () => {
    f = await setup({ askAgent: true, judge: notesMatter });
    await addInfra();
    await addAgent("Ops");
    const dev = await devRun("@dev pede ao infra");
    await ended(dev.id);
    await tell(dev, "@infra", "Cuida do deploy de staging.");
    const first = await runFor((await consultations())[0]);
    await tell(first, "@ops", "Limpa a fila de jobs.");
    await ended(first.id);
    const again = await devRun("@dev pede ao infra outra coisa");
    await ended(again.id);
    await tell(again, "@infra", "Atualiza o certificado do staging.");
    const second = await runFor((await consultations()).find((c) => c.askerRunId === again.id));
    expect(second.id).not.toBe(first.id);
    expect(await wakesLater(f.db, second)).toBe(false);
    await tell(second, "@ops", "Renova o certificado do balanceador.");
    expect(await wakesLater(f.db, second)).toBe(true);
  });

  test("an agent that fails after handing part on: what it owed fails at once, and what comes back later wakes nobody", async () => {
    f = await setup({ askAgent: true, judge: notesMatter });
    const infra = await addInfra();
    await addAgent("Ops");
    const dev = await devRun("@dev pede ao infra");
    await ended(dev.id);
    await tell(dev, "@infra", "Cuida do deploy de staging.");
    const toInfra = (await consultations())[0];
    const infraRun = await runFor(toInfra);
    await tell(infraRun, "@ops", "Limpa a fila de jobs.");
    const toOps = (await consultations()).find((c) => c.askerRunId === infraRun.id);
    await f.db.update(schema.agentRuns).set({ status: "failed" }).where(eq(schema.agentRuns.id, infraRun.id));
    await onConsultedRunFinished({ db: f.db, pubsub: f.pubsub }, infraRun, "failed", "model_error");
    expect((await consultations()).find((c) => c.id === toInfra?.id)).toMatchObject({
      status: "failed",
      answer: "model_error",
    });
    const [failed] = await notesBack();
    expect(failed?.meta.notice).toMatchObject({ refs: { status: "failed" } });
    expect(failed?.meta.notice).toMatchObject({ text: expect.stringMatching(/^It couldn't finish \(model_error;/) });
    expect(await runsOf(f.agent.id)).toHaveLength(2);

    await answered(await runFor(toOps), "Fila limpa.");
    expect(await runsOf(infra.id)).toHaveLength(1);
    expect(await runsOf(f.agent.id)).toHaveLength(2);
  });

  test("nothing expires while a colleague is at it, waiting on a person or on what it handed on; one nobody started does", async () => {
    f = await setup({ askAgent: true });
    const infra = await addInfra();
    const ops = await addAgent("Ops");
    const qa = await addAgent("QA");
    const max = await addAgent("Max");
    const events = f.listen(f.general.id);
    const dev = await devRun("@dev confere tudo do deploy");
    await ended(dev.id);
    for (const handle of ["@infra", "@ops", "@qa", "@max"]) await tell(dev, handle, `Confere o deploy (${handle}).`);
    const rowOf = async (agentId: string) => (await consultations()).find((c) => c.targetAgentId === agentId);
    const status = (run: AgentRun, s: AgentRun["status"]) =>
      f.db.update(schema.agentRuns).set({ status: s }).where(eq(schema.agentRuns.id, run.id));
    await status(await runFor(await rowOf(infra.id)), "running");
    await status(await runFor(await rowOf(ops.id)), "waiting_approval");
    const qaRun = await runFor(await rowOf(qa.id));
    await ask(qaRun, "@infra", "Quanto tempo o deploy levou?");
    await status(qaRun, "done");
    // Max's run was held by the stretch: nobody started it.
    await f.db
      .update(schema.agentConsultations)
      .set({ targetRunId: null })
      .where(eq(schema.agentConsultations.targetAgentId, max.id));
    await Bun.sleep(5);
    const mark = events.length;

    const later = new Date(Date.now() + CONSULTATION_TTL_MS + 1000);
    expect(await expireConsultations({ db: f.db, pubsub: f.pubsub }, later)).toBe(1);
    for (const agentId of [infra.id, ops.id, qa.id]) {
      const row = await rowOf(agentId);
      expect(row?.status).toBe("open");
      expect(row?.expiresAt.getTime()).toBeGreaterThan(later.getTime());
    }
    expect((await rowOf(max.id))?.status).toBe("expired");
    expect((await runs()).some((r) => r.status === "canceled")).toBe(false);
    await Bun.sleep(5);
    expect(events.slice(mark)).toContainEqual(expect.objectContaining({ type: "agent.consultation", runId: dev.id }));
    // QA still waits on what it handed on: Max's "never got to it" waits to go out with the rest.
    expect(await notesBack()).toEqual([]);
  });

  test("a note sent before notes were rows still comes back as before; one with a row never comes back that way", async () => {
    f = await setup({
      askAgent: true,
      judge: notesMatter,
      reply: (req) => (youAre(req, "Infra") ? answer("Taxa de erro normal.") : answer("ok")),
    });
    const infra = await addInfra();
    const dev = await devRun("@dev avisa o infra");
    await ended(dev.id);
    const dm = await openAgentDm(f.db, f.org.id, f.agent.id, infra.id);
    const legacy = () =>
      f.db.select().from(schema.messages).where(sql`${schema.messages.meta}->'notice'->>'kind' = 'agent_note'`);
    await f.db.transaction(async (tx) => {
      const m = await insertMessage(tx, {
        orgId: f.org.id,
        channelId: dm.id,
        author: { type: "agent", agentId: f.agent.id, runId: dev.id, hop: dev.hop },
        body: "O deploy terminou.",
        meta: { agentNote: { runId: dev.id } },
      });
      await createAgentRuns(tx, m, [infra.id], "dm");
    });
    await drainOutbox(f.db, f.handlers);
    expect((await legacy()).map((m) => m.channelId)).toEqual([f.general.id]);

    // A note with a row whose row is already closed (it expired): its run's end adds nothing.
    await tell(dev, "@infra", "E a fila?");
    await f.db
      .update(schema.agentConsultations)
      .set({ status: "expired", answeredAt: new Date(), reportedAt: new Date() });
    await drainOutbox(f.db, f.handlers);
    expect(await legacy()).toHaveLength(1);
  });

  test("stopping or deleting the agent at work closes what it owed as failed; the person reads the ends, the sender notes them", async () => {
    f = await setup({
      askAgent: true,
      judge: notesMatter,
      reply: handing(
        [
          { agent: "@infra", message: "Confere a taxa de erro." },
          { agent: "@ops", message: "Confere a fila." },
        ],
        {},
      ),
    });
    const infra = await addInfra();
    const ops = await addAgent("Ops");
    const { handlers } = holding(infra.id, ops.id);
    await post("@dev confere o deploy com o infra e o ops");
    await drainOutbox(f.db, handlers);
    const [infraRun] = await runsOf(infra.id);
    await cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, infraRun?.id ?? "");
    // Ops is still on its part: nothing goes out yet.
    expect(await notesBack()).toEqual([]);
    await deleteAgent({ db: f.db, pubsub: f.pubsub, hub: f.machineHub }, f.owner.id, f.org.id, ops.id);
    expect((await consultations()).map((c) => [c.status, c.answer])).toEqual([
      ["failed", expect.stringContaining("stopped it on purpose")],
      ["failed", "agent_archived"],
    ]);
    await drainOutbox(f.db, handlers);
    expect(await expireConsultations({ db: f.db }, new Date(Date.now() + CONSULTATION_TTL_MS + 1000))).toBe(0);
    await drainOutbox(f.db, handlers);
    expect((await notesBack()).map((m) => refsOf(m).status)).toEqual(["failed", "failed"]);
    // Each work posted its end where the person asked: nothing for Dev to relay.
    expect(await runsOf(f.agent.id)).toHaveLength(1);
  });
});
