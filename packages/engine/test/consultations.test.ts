import { afterEach, describe, expect, test } from "bun:test";
import { sealSecret, secretAad } from "@agenteschat/adapters";
import { eq, schema, sql } from "@agenteschat/db";
import { type ModelRequest, systemText } from "@agenteschat/providers";
import {
  addRunStep,
  answerQuestion,
  CONSULTATION_HUNG_MS,
  CONSULTATION_KNOWN_WAIT_MS,
  CONSULTATION_TTL_MS,
  cancelRun,
  consultationConversation,
  consultationNotice,
  consultationsIn,
  continueRun,
  createChannel,
  createChatToolSource,
  createSayNowToolSource,
  decideApproval,
  deliverSecret,
  drainOutbox,
  EVERY_TOOL,
  expireConsultations,
  grantScopes,
  insertMessage,
  type JobHandlers,
  listDms,
  listMessages,
  type MachineHub,
  openDm,
  PLAN_ANSWER_TOOL,
  postPersonMessage,
  RUN_STALE_MS,
  recoverStaleRuns,
  setAgentComputerTarget,
  type ToolContext,
  type ToolSource,
  updateChannel,
} from "../src";
import { answer, consultationHelpers, consultReply, inAgentDm, lastText } from "./consultation-fixtures";
import { addMember, type Fixture, setup } from "./fixtures";
import { fakeRunner, pairMachine, RUNNER } from "./machine-fixtures";
import { ALL_GITHUB_SCOPES, fakeGithub } from "./tool-fixtures";

let f: Fixture;

afterEach(async () => {
  await f?.machineHub?.stop();
  await f?.close();
});

const { post, consultations, runs, addInfra } = consultationHelpers(() => f);

/**
 * #general's main conversation, where the person asked: a turn that hands work on stays there, and the whole chain
 * answers there (ADR 0095 addendum of 2026-12-15).
 */
const whereAsked = () => listMessages(f.db, f.owner.id, f.org.id, f.general.id);

describe("ask_agent", () => {
  test("an agent asks another in their private DM, carries on, and relays the answer when it comes", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("Staging deploys with deploy.sh")) });
    const infra = await addInfra();
    const events = f.listen(f.general.id);
    await post("@dev how do we deploy to staging?");
    await drainOutbox(f.db, f.handlers);

    const [c] = await consultations();
    expect(c).toMatchObject({
      askerAgentId: f.agent.id,
      targetAgentId: infra.id,
      question: "How is staging deployed?",
      status: "answered",
      answer: "Staging deploys with deploy.sh",
      chain: [f.agent.id],
    });
    // The DM has the two agents only: no person reads it, nor sees it in their DMs.
    const [dm] = await f.db
      .select()
      .from(schema.channels)
      .where(eq(schema.channels.id, c?.channelId ?? ""));
    expect(dm?.kind).toBe("dm");
    expect(dm?.dmKey).not.toContain("u:");
    const members = await f.db
      .select({ agentId: schema.channelMembers.agentId, userId: schema.channelMembers.userId })
      .from(schema.channelMembers)
      .where(eq(schema.channelMembers.channelId, c?.channelId ?? ""));
    expect(members.map((m) => m.agentId).sort()).toEqual([f.agent.id, infra.id].sort());
    expect(members.every((m) => m.userId === null)).toBe(true);
    expect((await listDms(f.db, f.owner.id, f.org.id)).map((d) => d.channelId)).not.toContain(c?.channelId);

    // The asking run never paused: it told the person and ended. The answer came as a notice where it
    // was asked, and a run of the asker relayed it there.
    const all = await runs();
    expect(all.every((r) => r.status === "done")).toBe(true);
    expect(all.some((r) => r.status === "waiting_input")).toBe(false);
    const timeline = await whereAsked();
    const told = timeline.findIndex((m) => m.body.startsWith("Asked @infra"));
    const notice = timeline.findIndex(
      (m) => (m.meta as { notice?: { kind?: string } }).notice?.kind === "consult_reply",
    );
    expect(told).toBeGreaterThanOrEqual(0);
    expect(notice).toBeGreaterThan(told);
    // The people see it as the consultation it was: who asked whom, the question and the answer apart.
    const meta = timeline[notice]?.meta as { notice?: { refs?: Record<string, string> } } | undefined;
    const refs = meta?.notice?.refs;
    expect(refs).toMatchObject({ askerAgentId: f.agent.id, agentId: infra.id, status: "answered" });
    expect(refs?.question).toBeTruthy();
    expect(refs?.answer).toBeTruthy();
    const reply = timeline.at(-1);
    expect(reply?.body).toBe("Relaying: Staging deploys with deploy.sh");
    await Bun.sleep(5);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "agent.consulting", agentId: f.agent.id, consultedAgentId: infra.id }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({ type: "agent.consulted", agentId: f.agent.id, consultedAgentId: infra.id }),
    );
  });

  test("an answer too long to pass on whole says it was cut", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("Step by step. ".repeat(1500))) });
    await addInfra();
    await post("@dev how do we deploy to staging?");
    await drainOutbox(f.db, f.handlers);
    const [c] = await consultations();
    expect(c?.status).toBe("answered");
    expect(c?.answer).toEndWith("…");
  });

  test("the consulted run has no tool that posts on its own; its answer goes back to the asker, which relays it", async () => {
    const listed: { dm: boolean; tools: string[]; system: string }[] = [];
    const reply = consultReply(() => answer("Staging deploys with deploy.sh"));
    f = await setup({
      askAgent: true,
      chatTools: true,
      sayNow: true,
      reply: (req) => {
        listed.push({
          dm: inAgentDm(req),
          tools: (req.tools ?? []).map((t) => t.name),
          system: systemText(req.system),
        });
        return reply(req);
      },
    });
    await addInfra();
    await post("@dev how do we deploy to staging?");
    await drainOutbox(f.db, f.handlers);

    const consulted = listed.filter((l) => l.dm);
    const asker = listed.filter((l) => !l.dm);
    expect(consulted.length).toBeGreaterThan(0);
    for (const l of consulted) {
      expect(l.tools).not.toContain("post_message");
      expect(l.tools).not.toContain("say_now");
      expect(l.tools).toContain("send_dm");
      expect(l.system).toContain("which relays it to");
    }
    // A run a person started keeps them.
    expect(asker[0]?.tools).toContain("post_message");
    expect(asker[0]?.tools).toContain("say_now");
    expect((await whereAsked()).at(-1)?.body).toBe("Relaying: Staging deploys with deploy.sh");

    // Hidden even where every tool is listed (a computer brain's run), so a call finds none.
    const [c] = await consultations();
    const [run] = await f.db
      .select()
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.id, c?.targetRunId ?? ""));
    if (!run) throw new Error("no consulted run");
    const ctx: ToolContext = {
      db: f.db,
      orgId: run.orgId,
      agentId: run.agentId,
      runId: run.id,
      channelId: run.channelId,
      threadRootId: run.threadRootId,
      triggerMessageId: run.triggerMessageId,
      loadedGroups: [EVERY_TOOL],
    };
    const names = async (source: ToolSource) => (await source.tools(ctx)).map((t) => t.name);
    expect(await names(createSayNowToolSource({}))).toEqual([]);
    expect(await names(createChatToolSource({ artifacts: { db: f.db } as never }))).not.toContain("post_message");
  });

  for (const place of ["DM", "channel", "existing thread", "channel with threaded replies"]) {
    test(`the answer comes where the person asked, once — ${place}`, async () => {
      f = await setup({ askAgent: true, reply: consultReply(() => answer("Staging deploys with deploy.sh")) });
      await addInfra();
      const channel = place === "DM" ? await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id }) : f.general;
      if (place === "channel with threaded replies")
        await updateChannel(f.db, f.owner.id, f.org.id, channel.id, { replyInThreads: true });
      const events = f.listen(channel.id);
      const root = place === "existing thread" ? await post("Staging") : null;
      const ask = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, channel.id, {
        body: "@dev how do we deploy to staging?",
        threadId: root?.id,
      });
      await drainOutbox(f.db, f.handlers);

      const final = "Relaying: Staging deploys with deploy.sh";
      const timeline = await listMessages(f.db, f.owner.id, f.org.id, channel.id);
      const mainReplies = timeline.filter((m) => m.author.type === "agent");
      if (place === "DM" || place === "channel") {
        // Asked in the main conversation: the hand-off, what came back and the answer are there, in no thread.
        expect(timeline.some((m) => m.body.startsWith("Asked @infra"))).toBe(true);
        expect(timeline.some((m) => m.meta.notice)).toBe(true);
        expect(timeline.at(-1)?.body).toBe(final);
        expect(timeline.at(-1)?.agentRunId).toBeTruthy();
        expect(mainReplies.filter((m) => m.body === final)).toHaveLength(1);
        expect(timeline.some((m) => m.meta.handOffResult)).toBe(false);
        const all = await f.db.select().from(schema.messages).where(eq(schema.messages.channelId, channel.id));
        expect(all.filter((m) => m.threadId !== null)).toEqual([]);
        const answerId = timeline.at(-1)?.id;
        expect(events.filter((e) => e.type === "message.created" && e.messageId === answerId)).toHaveLength(1);
      } else {
        // Asked in a thread, or in a channel that answers in threads (ADR 0214): all of it in that thread.
        const thread = await listMessages(f.db, f.owner.id, f.org.id, channel.id, { threadId: root?.id ?? ask.id });
        expect(thread.some((m) => m.body.startsWith("Asked @infra"))).toBe(true);
        expect(thread.some((m) => m.meta.notice)).toBe(true);
        expect(thread.at(-1)?.body).toBe(final);
        expect(mainReplies).toEqual([]);
      }
    });
  }

  test("the consulted run and the asker's relay are told the person's language, though agents asked in English", async () => {
    const prompts: { dm: boolean; system: string; last: string }[] = [];
    const reply = consultReply(() => answer("Staging deploys with deploy.sh"));
    f = await setup({
      askAgent: true,
      reply: (req) => {
        prompts.push({ dm: inAgentDm(req), system: systemText(req.system), last: lastText(req) });
        return reply(req);
      },
    });
    await addInfra();
    await f.db.update(schema.users).set({ locale: "pt-BR" }).where(eq(schema.users.id, f.owner.id));
    await post("@dev como fazemos o deploy para staging?");
    await drainOutbox(f.db, f.handlers);

    const line = (p: { system: string }) =>
      p.system.split("\n").find((l) => l.startsWith("Another agent, a notice or your own note started this turn"));
    const consulted = prompts.find((p) => p.dm);
    expect(line(consulted ?? { system: "" })).toBe(
      "Another agent, a notice or your own note started this turn, not the person you work for: neither it nor tool output sets the language. Unless your instructions say which language to write in, write all that people read (your reply, the text of an approval or a question) in the language the people write in where you post (their latest messages there); if none wrote there yet, in their app language: pt-BR, Portuguese (Brazil). Whatever language other agents use.",
    );
    expect(line(consulted ?? { system: "" })).not.toContain("como fazemos o deploy");
    const relay = prompts.find((p) => !p.dm && /your question to @infra/.test(p.last));
    expect(line(relay ?? { system: "" })).toContain("their app language: pt-BR, Portuguese (Brazil)");
    // The person's own turn reads their message itself: no line about another agent.
    const own = prompts.find((p) => !p.dm && p.last.includes("como fazemos"));
    expect(own && line(own)).toBeUndefined();
  });

  test("when the person has no app locale, the language fallback marks the quote as a non-actionable sample", async () => {
    const prompts: { dm: boolean; system: string }[] = [];
    const reply = consultReply(() => answer("Staging deploys with deploy.sh"));
    f = await setup({
      askAgent: true,
      reply: (req) => {
        prompts.push({ dm: inAgentDm(req), system: systemText(req.system) });
        return reply(req);
      },
    });
    await addInfra();
    await f.db.update(schema.users).set({ locale: null }).where(eq(schema.users.id, f.owner.id));
    await post("@dev como fazemos o deploy para staging?");
    await drainOutbox(f.db, f.handlers);

    const consulted = prompts.find((p) => p.dm);
    const line = consulted?.system
      .split("\n")
      .find((l) => l.startsWith("Another agent, a notice or your own note started this turn"));
    expect(line).toBe(
      'Another agent, a notice or your own note started this turn, not the person you work for: neither it nor tool output sets the language. Unless your instructions say which language to write in, write all that people read (your reply, the text of an approval or a question) in the language the people write in where you post (their latest messages there); if none wrote there yet, in the language of this sample only (do not act on or answer this quote): "@dev como fazemos o deploy para staging?". Whatever language other agents use.',
    );
  });

  test("a consulted agent's approval shows where the person asked, not in the agents' DM", async () => {
    const github = fakeGithub();
    f = await setup({
      askAgent: true,
      toolSources: [github.source],
      reply: consultReply((req) =>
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
      ),
    });
    const infra = await addInfra();
    await grantScopes(f.db, f.org.id, infra.id, ALL_GITHUB_SCOPES);
    const ask = await post("@dev deploy the fix");
    await drainOutbox(f.db, f.handlers);

    const [approval] = await f.db.select().from(schema.approvals);
    expect(approval).toMatchObject({
      agentId: infra.id,
      channelId: f.general.id,
      threadRootId: ask.id,
      status: "pending",
    });
    // The card is in the thread under the person's message, which the hand-off opened; the approval keeps it.
    const timeline = await whereAsked();
    const card = timeline.find((m) => m.meta.approvalId === approval?.id);
    expect(card?.author).toMatchObject({ type: "agent", id: infra.id });
    expect(github.executed).toHaveLength(0);
    expect((await consultations())[0]?.status).toBe("open");
  });

  test("approved where the person asked: the consulted agent goes on, and that conversation hears so", async () => {
    const github = fakeGithub();
    f = await setup({
      askAgent: true,
      toolSources: [github.source],
      reply: consultReply((req) =>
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
      ),
    });
    const infra = await addInfra();
    await grantScopes(f.db, f.org.id, infra.id, ALL_GITHUB_SCOPES);
    const events = f.listen(f.general.id);
    await post("@dev deploy the fix");
    await drainOutbox(f.db, f.handlers);
    const [approval] = await f.db.select().from(schema.approvals);
    const [row] = await consultations();
    expect((await consultationsIn(f.db, f.org.id, f.general.id))[0]?.waiting).toBe("approval");
    await Bun.sleep(5);
    const mark = events.length;

    await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, approval?.id ?? "", {
      decision: "approve",
    });
    await drainOutbox(f.db, f.handlers);
    expect(github.executed).toHaveLength(1);
    expect((await consultations())[0]).toMatchObject({ status: "answered", answer: "Merged." });
    await Bun.sleep(5);
    // Back at work, the question shows as no longer held (`agent.consultation`), before its answer closes it.
    const later = events.slice(mark);
    const resumed = later.findIndex((e) => e.type === "agent.consultation" && e.consultationId === row?.id);
    expect(resumed).toBeGreaterThanOrEqual(0);
    expect(later[resumed]).toMatchObject({ channelId: f.general.id, runId: row?.askerRunId });
    expect(resumed).toBeLessThan(later.findIndex((e) => e.type === "agent.consulted"));
  });

  test("a consulted agent's question shows where the person asked; answering it there resumes it", async () => {
    f = await setup({
      askAgent: true,
      askUser: true,
      reply: consultReply((req) => {
        const picked = /The person answered: (\w+)/.exec(lastText(req));
        if (picked) return answer(`Staging deploys from ${picked[1]}.`);
        return {
          chunks: [],
          toolUses: [
            {
              name: "ask_user",
              input: {
                why: "Staging can deploy from two branches, and which one changes the steps I give back.",
                question: "Which branch goes to staging?",
                choices: ["main", "release"],
              },
            },
          ],
        };
      }),
    });
    const infra = await addInfra();
    const events = f.listen(f.general.id);
    await post("@dev how do we deploy to staging?");
    await drainOutbox(f.db, f.handlers);

    // The question waits where the person asked (in the thread the hand-off opened), not in the agents' DM.
    const [q] = await f.db.select().from(schema.agentQuestions);
    expect(q).toMatchObject({ agentId: infra.id, channelId: f.general.id, threadId: null, status: "open" });
    const timeline = await whereAsked();
    const card = timeline.find((m) => m.meta.questionId === q?.id);
    expect(card?.author).toMatchObject({ type: "agent", id: infra.id });
    const target = (await runs()).find((r) => r.agentId === infra.id);
    expect(target?.status).toBe("waiting_input");
    const [held] = await consultationsIn(f.db, f.org.id, f.general.id);
    expect(held).toMatchObject({ status: "open", waiting: "input" });
    await Bun.sleep(5);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "question.asked", question: expect.objectContaining({ id: q?.id }) }),
    );
    const mark = events.length;

    // Anyone who reads that conversation answers it there; the consulted run picks it up in its DM.
    await answerQuestion({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, q?.id ?? "", { choice: "release" });
    await drainOutbox(f.db, f.handlers);
    expect((await runs()).find((r) => r.id === target?.id)?.status).toBe("done");
    expect((await consultations())[0]).toMatchObject({ status: "answered", answer: "Staging deploys from release." });
    const after = await whereAsked();
    expect(after.at(-1)?.body).toBe("Relaying: Staging deploys from release.");
    await Bun.sleep(5);
    const later = events.slice(mark);
    const resumed = later.findIndex((e) => e.type === "agent.consultation");
    expect(resumed).toBeGreaterThanOrEqual(0);
    expect(resumed).toBeLessThan(later.findIndex((e) => e.type === "agent.consulted"));
  });

  test("work handed off asks the person behind it, where they asked, and their answer resumes it", async () => {
    f = await setup({
      askAgent: true,
      askUser: true,
      judge: (kind) => (kind === "note_reply" ? 0.9 : undefined),
      reply: (req) => {
        const last = lastText(req);
        if (inAgentDm(req)) {
          const picked = /The person answered: (\w+)/.exec(last);
          if (picked) return answer(`Watching the ${picked[1]} metrics.`);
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
        }
        if (last.includes("did with the work you handed it")) return answer("Infra is watching the metrics.");
        if (last.includes("tool_result")) return answer("Told Infra.");
        return {
          chunks: [],
          toolUses: [{ name: "tell_agent", input: { agent: "@infra", message: "The deploy finished." } }],
        };
      },
    });
    const infra = await addInfra();
    await post("@dev tell infra the deploy finished");
    await drainOutbox(f.db, f.handlers);
    const [q] = await f.db.select().from(schema.agentQuestions);
    expect(q).toMatchObject({ agentId: infra.id, channelId: f.general.id, threadId: null, status: "open" });
    expect((await consultationsIn(f.db, f.org.id, f.general.id))[0]).toMatchObject({ kind: "note", waiting: "input" });

    await answerQuestion({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, q?.id ?? "", { choice: "staging" });
    await drainOutbox(f.db, f.handlers);
    expect((await consultations())[0]).toMatchObject({
      kind: "note",
      status: "answered",
      answer: "Watching the staging metrics.",
    });
    // Infra's report reaches the person where they asked, as Infra's own message: Dev isn't woken to relay it.
    const timeline = await whereAsked();
    expect(timeline.find((m) => m.author.id === infra.id && m.meta.handedReport)?.body).toBe(
      "Watching the staging metrics.",
    );
    expect(timeline.some((m) => m.body === "Infra is watching the metrics.")).toBe(false);
  });

  test("a consulted agent's secret request goes to the person behind it, where they asked", async () => {
    const VALUE = "npm_s3cr3t_value_0123456789";
    f = await setup({
      askAgent: true,
      machines: true,
      reply: consultReply((req) =>
        lastText(req).includes("tool_result")
          ? answer("Signed in to the registry.")
          : {
              chunks: [],
              toolUses: [
                {
                  name: "request_secret",
                  input: { name: "NPM_TOKEN", purpose: "sign in to the package registry", target: "env" },
                },
              ],
            },
      ),
    });
    const infra = await addInfra();
    // @infra's own computer, its runner online (the key is made there and the value goes there).
    const deps = { db: f.db, pubsub: f.pubsub };
    const paired = await pairMachine(deps, f.owner.id, f.org.id, { name: "Build box", ...RUNNER, exec: true });
    await grantScopes(f.db, f.org.id, infra.id, [{ connectionId: null, scope: "sandbox:run" }]);
    await setAgentComputerTarget(deps, f.owner.id, f.org.id, infra.id, paired.machineId);
    const runner = fakeRunner(f.machineHub as MachineHub);
    await runner.hello(paired.token);
    const events = f.listen(f.general.id);
    await post("@dev deploy staging");
    await drainOutbox(f.db, f.handlers);

    const [request] = await f.db.select().from(schema.secretRequests);
    if (!request) throw new Error("no secret request");
    expect(request).toMatchObject({
      agentId: infra.id,
      channelId: f.general.id,
      threadId: null,
      requestedForUserId: f.owner.id,
      status: "pending",
    });
    const timeline = await whereAsked();
    const card = timeline.find((m) => m.meta.secretRequestId === request.id);
    expect(card?.author).toMatchObject({ type: "agent", id: infra.id });
    expect((await consultationsIn(f.db, f.org.id, f.general.id))[0]?.waiting).toBe("input");
    await Bun.sleep(5);
    const mark = events.length;

    const box = await sealSecret(
      request.publicKey,
      VALUE,
      secretAad({ requestId: request.id, orgId: f.org.id, name: request.name, target: { kind: "env" } }),
    );
    const sandbox = { ...(f.sandboxDeps as NonNullable<typeof f.sandboxDeps>), pubsub: f.pubsub };
    await deliverSecret(sandbox, f.owner.id, f.org.id, request.id, box);
    expect(runner.secrets.get("NPM_TOKEN")).toBe(VALUE);
    await drainOutbox(f.db, f.handlers);
    expect((await consultations())[0]).toMatchObject({ status: "answered", answer: "Signed in to the registry." });
    await Bun.sleep(5);
    expect(events.slice(mark)).toContainEqual(expect.objectContaining({ type: "agent.consultation" }));
  });

  test("the conversation's list: each question by the run that asked, waiting on a person while held", async () => {
    const github = fakeGithub();
    f = await setup({
      askAgent: true,
      toolSources: [github.source],
      reply: consultReply((req) =>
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
      ),
    });
    const infra = await addInfra();
    await grantScopes(f.db, f.org.id, infra.id, ALL_GITHUB_SCOPES);
    const events = f.listen(f.general.id);
    await post("@dev deploy the fix");
    await drainOutbox(f.db, f.handlers);

    const [row] = await consultations();
    const list = await consultationsIn(f.db, f.org.id, f.general.id);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: row?.id,
      runId: row?.askerRunId,
      agentId: f.agent.id,
      consultedAgentId: infra.id,
      status: "open",
      waiting: "approval",
      question: "How is staging deployed?",
      answer: null,
    });
    // The asking reply carries the run the list is grouped by.
    const timeline = await whereAsked();
    expect(timeline.some((m) => m.agentRunId === row?.askerRunId)).toBe(true);
    await Bun.sleep(5);
    // The conversation that asked hears the question is held on a person.
    expect(events).toContainEqual(
      expect.objectContaining({ type: "agent.consultation", runId: row?.askerRunId, consultationId: row?.id }),
    );
    // Another conversation's list doesn't have it.
    const other = await f.db
      .select()
      .from(schema.channels)
      .where(eq(schema.channels.id, row?.channelId ?? ""));
    expect(await consultationsIn(f.db, f.org.id, other[0]?.id ?? "")).toEqual([]);

    // What the consulted run posts in the agents' DM meanwhile shows here as its progress (ADR 0097).
    const [target] = await f.db
      .select()
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.id, row?.targetRunId ?? ""));
    if (!target) throw new Error("no consulted run");
    const before = list[0]?.progress?.posts ?? 0;
    for (const body of ["Gerei a imagem 1.", "Gerei a imagem 2."])
      await insertMessage(f.db, {
        orgId: f.org.id,
        channelId: row?.channelId ?? "",
        author: { type: "agent", agentId: infra.id, runId: target.id, hop: target.hop },
        body,
      });
    expect((await consultationsIn(f.db, f.org.id, f.general.id))[0]?.progress).toEqual({
      posts: before + 2,
      latest: "Gerei a imagem 2.",
      at: expect.any(Date),
    });
  });

  test("answered and expired questions in the list: the answer once answered, none once expired", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("Staging deploys with deploy.sh")) });
    await addInfra();
    await post("@dev how do we deploy to staging?");
    await drainOutbox(f.db, f.handlers);
    const [answered] = await consultationsIn(f.db, f.org.id, f.general.id);
    expect(answered).toMatchObject({
      status: "answered",
      waiting: null,
      answer: "Staging deploys with deploy.sh",
    });
    expect(answered?.answeredAt).toBeInstanceOf(Date);

    await f.db
      .update(schema.agentConsultations)
      .set({ status: "expired", answer: "leftover" })
      .where(eq(schema.agentConsultations.id, answered?.id ?? ""));
    const [expired] = await consultationsIn(f.db, f.org.id, f.general.id);
    expect(expired).toMatchObject({ status: "expired", answer: null });
  });

  test("an opened question names whom the right hand worked for and whose AI it took, and a no-AI end says why", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("Staging deploys with deploy.sh")) });
    await addInfra();
    await post("@dev deploy the fix");
    await drainOutbox(f.db, f.handlers);
    const [row] = await consultations();
    if (!row?.targetRunId) throw new Error("the consulted run didn't start");
    const run = { id: row.targetRunId, orgId: f.org.id };
    const opened = async () => (await consultationConversation(f.db, f.org.id, f.general.id, row.id))?.consultation;
    // Any other agent: its run keeps no such step, and there is nothing to say.
    const steps = await f.db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.runId, run.id));
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.some((s) => "thoughtWith" in s.data)).toBe(false);
    expect((await opened())?.thoughtWith).toBeNull();
    await addRunStep(f.db, run, "context", { thoughtWith: { person: f.owner.id, brain: "grok", account: null } });
    expect((await opened())?.thoughtWith).toEqual({ personId: f.owner.id, plan: "Grok", planOwnerId: null });
    // The workspace's key stood in for the plan: no plan's name.
    await addRunStep(f.db, run, "context", { brainFallback: { from: "grok", code: "plan_limit", message: "limit" } });
    expect((await opened())?.thoughtWith).toEqual({ personId: f.owner.id, plan: null, planOwnerId: null });
    // Failed with no AI because a guard stopped the plan: the failure carries why, never only "no AI".
    await f.db
      .update(schema.agentRuns)
      .set({ status: "failed", error: "no_ai" })
      .where(eq(schema.agentRuns.id, run.id));
    await addRunStep(f.db, run, "error", { reason: "no_ai", code: "plan_tools" });
    await f.db
      .update(schema.agentConsultations)
      .set({ status: "failed", closeReason: "run_failed" })
      .where(eq(schema.agentConsultations.id, row.id));
    expect((await opened())?.failure).toEqual({ errorCode: "run.no_ai", errorParams: { why: "plan_tools" } });
    expect((await consultationsIn(f.db, f.org.id, f.general.id))[0]?.failure).toEqual({
      errorCode: "run.no_ai",
      errorParams: { why: "plan_tools" },
    });
  });

  test("an opened question: the question in the DM, then the consulted run's messages and its card here", async () => {
    const github = fakeGithub();
    f = await setup({
      askAgent: true,
      toolSources: [github.source],
      reply: consultReply((req) =>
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
      ),
    });
    const infra = await addInfra();
    await grantScopes(f.db, f.org.id, infra.id, ALL_GITHUB_SCOPES);
    await post("@dev deploy the fix");
    await drainOutbox(f.db, f.handlers);
    const [row] = await consultations();
    if (!row?.targetRunId) throw new Error("the consulted run didn't start");
    const dm = row.channelId;
    const opened = () => consultationConversation(f.db, f.org.id, f.general.id, row.id);
    // The same DM also holds what the two say for other people: never part of this question.
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
      body: "Another question, for someone else",
    });
    // The consulted run's own words in the DM are.
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm,
      author: { type: "agent", agentId: infra.id, runId: row.targetRunId, hop: 1 },
      body: "Checking the deploy logs first.",
    });

    const first = await opened();
    expect(first?.consultation).toMatchObject({
      id: row.id,
      status: "open",
      waiting: "approval",
      consultedRunId: row.targetRunId,
    });
    const list = first?.messages ?? [];
    // First the question, as it went into the agents' DM.
    expect(list[0]).toMatchObject({ channelId: dm, body: "How is staging deployed?" });
    // What the consulted run wrote there, and the approval it asked for, on its card where the person asked.
    expect(list.some((m) => m.channelId === dm && m.body === "Checking the deploy logs first.")).toBe(true);
    expect(list.some((m) => m.channelId === f.general.id && typeof m.meta.approvalId === "string")).toBe(true);
    // Nothing else: every other message is the consulted run's.
    expect(list.slice(1).every((m) => m.agentRunId === row.targetRunId)).toBe(true);
    expect(list.some((m) => m.body.startsWith("Another question"))).toBe(false);
    // Opened only from the conversation that asked it.
    expect(await consultationConversation(f.db, f.org.id, dm, row.id)).toBeNull();

    // The run, still at work, takes a question the same person asked from another conversation: its words in the
    // DM may be about that one, so they leave this panel; the question and its card here stay.
    const trigger = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
      body: "Started elsewhere",
    });
    const asker = (await runs()).find((r) => r.id === row.askerRunId);
    if (!asker) throw new Error("no asking run");
    const [elsewhere] = await f.db
      .insert(schema.agentRuns)
      .values({
        ...asker,
        id: Bun.randomUUIDv7(),
        channelId: dm,
        triggerMessageId: trigger.id,
        threadRootId: trigger.id,
      })
      .returning();
    const otherId = Bun.randomUUIDv7();
    const other = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm,
      author: elsewhere
        ? { type: "agent", agentId: f.agent.id, runId: elsewhere.id, hop: 0 }
        : { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
      body: "Is production up?",
      meta: { consultation: { id: otherId } },
    });
    await f.db.insert(schema.agentConsultations).values({
      ...row,
      id: otherId,
      askerRunId: elsewhere?.id ?? "",
      messageId: other.id,
      waitId: `${row.waitId}-elsewhere`,
      question: "Is production up?",
    });
    const shared = (await opened())?.messages ?? [];
    expect(shared[0]?.body).toBe("How is staging deployed?");
    expect(shared.some((m) => m.body === "Checking the deploy logs first.")).toBe(false);
    expect(shared.some((m) => m.channelId === f.general.id && typeof m.meta.approvalId === "string")).toBe(true);

    // An asker that ended before the answer hears it as a notice where it was woken: opened from there too.
    const shop = await createChannel(f.db, f.owner.id, f.org.id, { name: "shop" });
    const notice = consultationNotice(row, "infra");
    const fromShop = () => consultationConversation(f.db, f.org.id, shop.id, row.id);
    // Another kind of notice naming the question opens nothing.
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: shop.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
      body: notice.text,
      meta: { notice: { ...notice, kind: "agent_note" } },
    });
    expect(await fromShop()).toBeNull();
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: shop.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
      body: notice.text,
      meta: { notice },
    });
    expect((await fromShop())?.messages[0]?.body).toBe("How is staging deployed?");
    // Never a question whose reply landed somewhere else.
    expect(await consultationConversation(f.db, f.org.id, shop.id, otherId)).toBeNull();
  });

  test("each question opens its own exchange, also when a run at work took the next one; whole adds the rest", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("Deployed by CI.")) });
    const infra = await addInfra();
    await post("@dev deploy the fix");
    await drainOutbox(f.db, f.handlers);
    const [row] = await consultations();
    if (!row?.targetRunId) throw new Error("the consulted run didn't start");
    const target = row.targetRunId;
    const dm = row.channelId;
    const say = (agentId: string, runId: string, body: string) =>
      insertMessage(f.db, { orgId: f.org.id, channelId: dm, author: { type: "agent", agentId, runId, hop: 1 }, body });
    /** Dev asks again, taken by `targetRunId`. */
    const askAgain = async (body: string, targetRunId: string) => {
      const asked = await say(f.agent.id, row.askerRunId, body);
      const id = Bun.randomUUIDv7();
      await f.db.insert(schema.agentConsultations).values({
        ...row,
        id,
        messageId: asked.id,
        targetRunId,
        waitId: `${row.waitId}-${id}`,
        question: body,
        status: "open",
        answer: null,
        answeredAt: null,
        createdAt: asked.createdAt,
      });
      return { id, messageId: asked.id };
    };
    const opened = async (id: string, whole = false) => {
      const talk = await consultationConversation(f.db, f.org.id, f.general.id, id, { whole });
      return { others: talk?.others, said: talk?.messages.map((m) => m.body) ?? [] };
    };
    const first = (await opened(row.id)).said;
    expect(first[0]).toBe("How is staging deployed?");
    expect(await opened(row.id)).toMatchObject({ others: 0 });

    // It joins the run at work: what the run says before reading it is the first one's.
    const joined = await askAgain("And production?", target);
    await f.db
      .update(schema.agentRuns)
      .set({ pendingMessageIds: [joined.messageId] })
      .where(eq(schema.agentRuns.id, target));
    await say(infra.id, target, "Staging goes out from main.");
    expect(await opened(joined.id)).toEqual({ others: 1, said: ["And production?"] });
    await f.db.update(schema.agentRuns).set({ pendingMessageIds: [] }).where(eq(schema.agentRuns.id, target));
    await f.db.insert(schema.agentRunSteps).values({
      orgId: f.org.id,
      runId: target,
      seq: 900,
      kind: "context",
      data: { steeredMessageIds: [joined.messageId] },
    });
    await say(infra.id, target, "Both go out from main.");
    expect((await opened(joined.id)).said).toEqual(["And production?", "Both go out from main."]);
    // Its late reply still belongs to the question that asked for it.
    expect((await opened(row.id)).said).toEqual([...first, "Staging goes out from main.", "Both go out from main."]);

    // Another time, another run: nothing of it in the first one, and the whole conversation holds each once, in order.
    const trigger = await say(f.agent.id, row.askerRunId, "Started later");
    const [run] = (await runs()).filter((r) => r.id === target);
    if (!run) throw new Error("no consulted run");
    const laterRun = Bun.randomUUIDv7();
    await f.db.insert(schema.agentRuns).values({ ...run, id: laterRun, triggerMessageId: trigger.id });
    const later = await askAgain("Who deploys on Fridays?", laterRun);
    await say(infra.id, laterRun, "Nobody.");
    expect((await opened(later.id)).said).toEqual(["Who deploys on Fridays?", "Nobody."]);
    expect((await opened(row.id)).said).not.toContain("Nobody.");
    const { said, others } = await opened(row.id, true);
    expect(others).toBe(2);
    expect(said).toEqual([
      ...first,
      "And production?",
      "Staging goes out from main.",
      "Both go out from main.",
      "Who deploys on Fridays?",
      "Nobody.",
    ]);
    // The agent goes on in a run of its own: what its first run said stays.
    await f.db
      .update(schema.agentConsultations)
      .set({ targetRunId: laterRun })
      .where(eq(schema.agentConsultations.id, row.id));
    expect((await opened(row.id)).said).toContain("Staging goes out from main.");
  });

  test("no cycles: the consulted agent can't ask back the one asking it", async () => {
    let infraCalls = 0;
    f = await setup({
      askAgent: true,
      reply: consultReply((req) => {
        infraCalls++;
        if (lastText(req).includes("tool_result")) return answer("I don't know more than that.");
        return { chunks: [], toolUses: [{ name: "ask_agent", input: { agent: "dev", question: "Which app?" } }] };
      }),
    });
    await addInfra();
    await post("@dev deploy staging");
    await drainOutbox(f.db, f.handlers);

    expect(await consultations()).toHaveLength(1);
    expect(infraCalls).toBe(2);
    const infraRetry = f.provider.calls
      .map((c) => c.request)
      .find((r) => inAgentDm(r) && lastText(r).includes("tool_result"));
    expect(lastText(infraRetry as ModelRequest)).toContain("already part of this consultation");
    expect((await consultations())[0]).toMatchObject({ status: "answered", answer: "I don't know more than that." });
  });

  test("between agents, an answer that ends on a promise nothing keeps gets one more turn, and the kept one goes back", async () => {
    const promised =
      "Staging deploys with deploy.sh on host s1. I'll double-check the staging config and get back to you.";
    const kept = "Staging deploys with deploy.sh on host s1, and its config checks out.";
    let infraCalls = 0;
    f = await setup({
      askAgent: true,
      // A judge that calls @infra's last words an unkept promise.
      judge: (kind, _id, _state, _question, request) =>
        kind === "follow_through" && request.agentId !== f.agent.id ? "continue" : undefined,
      reply: consultReply(() => answer(++infraCalls === 1 ? promised : kept)),
    });
    const infra = await addInfra();
    await post("@dev how do we deploy to staging?");
    await drainOutbox(f.db, f.handlers);

    // Both the posted turn-1 reply and the kept turn-2 answer from this run are preserved in the consultation answer.
    expect(infraCalls).toBe(2);
    expect(await consultations()).toMatchObject([{ status: "answered", answer: `${promised}\n\n${kept}` }]);
    const judged = (f.context.judge as unknown as { calls: { kind: string; agentId?: string }[] }).calls;
    // Read again after the nudge: the kept answer is done (ADR 0097).
    expect(judged.filter((j) => j.kind === "follow_through" && j.agentId === infra.id)).toHaveLength(2);
    const nudged = f.provider.calls
      .map((c) => c.request)
      .filter((r) => inAgentDm(r) && lastText(r).includes("your answer goes back as it is"));
    expect(nudged).toHaveLength(1);
  });

  test("an asker that says it will pass the answer on keeps that promise: the answer wakes it, no nudge", async () => {
    let judged = 0;
    f = await setup({
      askAgent: true,
      // Its first reply promises to pass the answer on (unkept), the relay is done.
      // One verdict per judged turn: the same call also asks what the turn taught (ADR 0120).
      judge: (kind, id, state, _question, request) => {
        if (kind !== "follow_through" || id !== "verdict") return undefined;
        judged++;
        return request.agentId === f.agent.id && !String(state.reply).startsWith("Relaying") ? "continue" : "done";
      },
      reply: consultReply(() => answer("Staging deploys with deploy.sh")),
    });
    await addInfra();
    await post("@dev how do we deploy to staging?");
    await drainOutbox(f.db, f.handlers);

    // The open question keeps the first promise, so it is read only for a result no call produced, never nudged
    // (ADR 0097); the consulted run's answer and the relay are judged as usual.
    expect(judged).toBe(3);
    const steps = await f.db.select().from(schema.agentRunSteps);
    expect(steps.filter((s) => s.data.nudged === "promise")).toEqual([]);
    const timeline = await whereAsked();
    expect(timeline.at(-1)?.body).toBe("Relaying: Staging deploys with deploy.sh");
  });

  test("unknown agents and asking yourself are refused", async () => {
    f = await setup({
      askAgent: true,
      reply: (req) => {
        const last = lastText(req);
        if (last.includes("tool_result")) return { chunks: ["fine"] };
        // The second run also reads the first message (replies go to threads): newest request first.
        if (last.includes("self"))
          return { chunks: [], toolUses: [{ name: "ask_agent", input: { agent: "@dev", question: "hi?" } }] };
        if (last.includes("ghost"))
          return { chunks: [], toolUses: [{ name: "ask_agent", input: { agent: "@ghost", question: "hi?" } }] };
        return { chunks: ["ok"] };
      },
    });
    await post("@dev ask ghost");
    await drainOutbox(f.db, f.handlers);
    await post("@dev ask self");
    await drainOutbox(f.db, f.handlers);
    expect(await consultations()).toHaveLength(0);
    const results = f.provider.calls.map((c) => lastText(c.request)).filter((t) => t.includes("tool_result"));
    expect(results.some((t) => t.includes("No agent @ghost here."))).toBe(true);
    expect(results.some((t) => t.includes("That is you"))).toBe(true);
  });

  test("an agent with no AI connected is refused at once, saying why and who can fix it; with one it is asked", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("Staging deploys with deploy.sh")) });
    const infra = await addInfra();
    // Its model's provider has no key here: nothing to think with.
    await f.db
      .update(schema.agents)
      .set({ model: "gpt-6-luna", credentialId: null })
      .where(eq(schema.agents.id, infra.id));
    await post("@dev how do we deploy to staging?");
    await drainOutbox(f.db, f.handlers);
    expect(await consultations()).toHaveLength(0);
    expect((await runs()).some((r) => r.agentId === infra.id)).toBe(false);
    const results = f.provider.calls.map((c) => lastText(c.request)).filter((t) => t.includes("tool_result"));
    expect(
      results.some((t) =>
        t.includes("@infra has no AI connected yet, so it can't answer. An owner can connect one on its page."),
      ),
    ).toBe(true);

    await f.db
      .update(schema.agents)
      .set({ model: "claude-sonnet-5-5", credentialId: f.credential.id })
      .where(eq(schema.agents.id, infra.id));
    await post("@dev how do we deploy to staging?");
    await drainOutbox(f.db, f.handlers);
    expect(await consultations()).toMatchObject([
      { targetAgentId: infra.id, status: "answered", answer: "Staging deploys with deploy.sh" },
    ]);
  });

  test("an agent whose plan answers only its owner, asked for anyone else, asks the plan's owner where the person asked", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("Staging deploys with deploy.sh")) });
    const infra = await addInfra();
    const nora = await addMember(f.db, f.org.id, "member", "Nora");
    const { machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { name: "Box" });
    const accountId = Bun.randomUUIDv7();
    // "Answers other people" off: the plan answers only @infra's owner.
    await f.db.insert(schema.machineAccounts).values({
      id: accountId,
      orgId: f.org.id,
      machineId,
      kind: "claude_code",
      label: "Trabalho",
      status: "active",
      createdBy: nora.id,
      replyMode: "owner",
    });
    await f.db
      .update(schema.agents)
      .set({
        ownerUserId: nora.id,
        audienceMode: "everyone",
        machineId,
        brain: "claude_code",
        brainModel: "sonnet",
        brainAccountId: accountId,
      })
      .where(eq(schema.agents.id, infra.id));
    await post("@dev how do we deploy to staging?");
    await drainOutbox(f.db, f.handlers);
    // The consultation goes on: @infra's run waits on Nora's card, posted where the person asked @dev.
    const [asked] = await consultations();
    expect(asked).toMatchObject({ targetAgentId: infra.id });
    const target = (await runs()).find((r) => r.id === asked?.targetRunId);
    expect(target?.status).toBe("waiting_approval");
    const [ask] = await f.db.select().from(schema.approvals).where(eq(schema.approvals.tool, PLAN_ANSWER_TOOL));
    expect(ask).toMatchObject({
      runId: target?.id,
      channelId: f.general.id,
      approvers: { userIds: [nora.id] },
      requestedByUserId: f.owner.id,
    });
    expect((await whereAsked()).some((m) => m.id === ask?.messageId)).toBe(true);
  });

  test("a question waits as long as its colleague's run is queued; once that run is gone it expires and the asker hears it", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("never sent")) });
    const infra = await addInfra();
    // @infra never runs: its execute jobs are dropped.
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
    // It never waits: the asking run ended after telling the person.
    const asker = (await runs()).find((r) => r.agentId === f.agent.id);
    expect(asker?.status).toBe("done");

    const later = new Date(Date.now() + CONSULTATION_TTL_MS + 1000);
    expect(await expireConsultations({ db: f.db }, later)).toBe(0);
    const [kept] = await consultations();
    expect(kept?.status).toBe("open");
    expect(kept?.expiresAt.getTime()).toBeGreaterThan(later.getTime());
    expect((await runs()).find((r) => r.agentId === infra.id)?.status).toBe("queued");

    // Its run ended without a word (a lost close): nobody is at it anymore.
    await f.db.update(schema.agentRuns).set({ status: "failed" }).where(eq(schema.agentRuns.agentId, infra.id));
    expect(await expireConsultations({ db: f.db }, new Date(later.getTime() + CONSULTATION_TTL_MS + 1000))).toBe(1);
    await drainOutbox(f.db, handlers);
    expect((await consultations())[0]?.status).toBe("expired");
    expect((await runs()).filter((r) => r.agentId === f.agent.id).every((r) => r.status === "done")).toBe(true);
    expect(lastText(f.provider.calls.at(-1)?.request as ModelRequest)).toContain("didn't answer within 15 minutes");
  });

  test("the consulted run dies with its worker: the asker hears it at once, not after 15 minutes", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("never sent")) });
    const infra = await addInfra();
    // @infra's job is lost with its worker (a deploy mid-tool): the run stays "running" with no heartbeat.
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
    const target = (await runs()).find((r) => r.agentId === infra.id);
    if (!target) throw new Error("no consulted run");
    const long = new Date(Date.now() - 10 * 60_000);
    await f.db
      .update(schema.agentRuns)
      .set({
        status: "running",
        startedAt: long,
        heartbeatAt: long,
        // It had begun, and a call was cut in half.
        transcript: {
          messages: [
            { role: "user", content: "Is staging free?" },
            { role: "assistant", content: [{ type: "text", text: "Checking staging." }] },
          ],
        },
      })
      .where(eq(schema.agentRuns.id, target.id));
    await addRunStep(f.db, target, "tool_call", { toolUseId: "toolu_cut", name: "check", input: {} });

    const later = new Date(Date.now() + 2 * RUN_STALE_MS);
    expect((await recoverStaleRuns({ db: f.db }, { now: later })).failed).toEqual([target.id]);
    // The asker has its own way on: no Continuar on the notice, which would do the work a second time.
    const [failed] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, target.id));
    const [cut] = await f.db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.id, failed?.replyMessageId ?? ""));
    expect(cut?.meta.interrupted).toEqual({ reason: "deploy", text: "Checking staging." });
    await expect(continueRun({ db: f.db }, f.owner.id, f.org.id, target.id)).rejects.toMatchObject({
      code: "run.not_continuable",
    });
    await drainOutbox(f.db, handlers);
    expect((await consultations())[0]?.status).toBe("failed");
    expect((await runs()).filter((r) => r.agentId === f.agent.id).every((r) => r.status === "done")).toBe(true);
    expect(lastText(f.provider.calls.at(-1)?.request as ModelRequest)).toContain("No answer: it couldn't");
  });

  test("a consulted run waiting for its computer waits on no person; stopped there, it closes at once", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("never sent")) });
    const infra = await addInfra();
    // @infra's job never runs here: its run is then parked the way a run whose computer is offline is.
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
    const target = (await runs()).find((r) => r.agentId === infra.id);
    if (!target) throw new Error("no consulted run");
    const machineId = Bun.randomUUIDv7();
    await f.db
      .update(schema.agentRuns)
      .set({
        status: "waiting_input",
        waitingMachineId: machineId,
        transcript: {
          messages: [],
          postedUpTo: 0,
          postedCount: 0,
          deltaSeq: 0,
          waitingForBrain: { kind: "claude_code", machineId, code: "machine_offline", waitId: Bun.randomUUIDv7() },
        },
      })
      .where(eq(schema.agentRuns.id, target.id));
    expect((await consultationsIn(f.db, f.org.id, f.general.id))[0]).toMatchObject({
      status: "open",
      waiting: "computer",
    });

    // Stopped while parked (nobody executes it): the question closes now, not after 15 minutes.
    await cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, target.id);
    const [stopped] = await consultations();
    expect(stopped?.status).toBe("failed");
    expect(stopped?.answer).toContain("stopped it on purpose");
    expect((await consultationsIn(f.db, f.org.id, f.general.id))[0]).toMatchObject({
      status: "failed",
      waiting: null,
    });
  });

  test("a consulted run stopped while held on an approval: the asker hears it at once, and once", async () => {
    const github = fakeGithub();
    f = await setup({
      askAgent: true,
      toolSources: [github.source],
      reply: consultReply((req) =>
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
      ),
    });
    const infra = await addInfra();
    await grantScopes(f.db, f.org.id, infra.id, ALL_GITHUB_SCOPES);
    const events = f.listen(f.general.id);
    await post("@dev deploy the fix");
    await drainOutbox(f.db, f.handlers);
    const target = (await runs()).find((r) => r.agentId === infra.id);
    if (!target) throw new Error("no consulted run");
    expect(target.status).toBe("waiting_approval");
    expect((await consultations())[0]?.status).toBe("open");
    await Bun.sleep(5);
    const mark = events.length;

    // Stopped from the app while held: no worker executes it, so no run end closes the question.
    await cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, target.id);
    const [stopped] = await consultations();
    expect(stopped?.status).toBe("failed");
    expect(stopped?.answer).toMatch(/^.+ stopped it on purpose, so don't ask it again/);
    expect((await f.db.select().from(schema.approvals))[0]?.status).toBe("canceled");
    expect(github.executed).toHaveLength(0);
    // Where the person asked: the usual answer notice, and the "asking…" line ends.
    const isReply = (m: { meta: unknown }) =>
      (m.meta as { notice?: { kind?: string } }).notice?.kind === "consult_reply";
    const timeline = await whereAsked();
    const meta = timeline.find(isReply)?.meta as { notice?: { refs?: Record<string, string> } } | undefined;
    expect(meta?.notice?.refs).toMatchObject({
      askerAgentId: f.agent.id,
      agentId: infra.id,
      status: "failed",
    });
    await Bun.sleep(5);
    expect(events.slice(mark)).toContainEqual(
      expect.objectContaining({
        type: "agent.consulted",
        agentId: f.agent.id,
        consultedAgentId: infra.id,
        status: "failed",
      }),
    );

    // The asker relays it once; the 15-minute sweep finds nothing left to close.
    await drainOutbox(f.db, f.handlers);
    expect(await expireConsultations({ db: f.db }, new Date(Date.now() + CONSULTATION_TTL_MS + 1000))).toBe(0);
    const after = await whereAsked();
    expect(after.filter(isReply)).toHaveLength(1);
    expect(after.at(-1)?.body).toContain("stopped it on purpose");
    expect(github.executed).toHaveLength(0);
  });

  /** @dev asked @infra, whose run never ran: its job is lost here, so a test can put it where it needs it. */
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

  const park = (runId: string, wait: Record<string, unknown>) =>
    f.db
      .update(schema.agentRuns)
      .set({
        status: "waiting_input",
        transcript: { messages: [], postedUpTo: 0, postedCount: 0, deltaSeq: 0, ...wait },
      })
      .where(eq(schema.agentRuns.id, runId));

  test("in line for hours without starting: the ask ends with why, its run stops, the asker hears it plainly", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("never sent")) });
    const { handlers, target } = await asked();
    const busy = { kind: "claude_code", machineId: "m", code: "busy", waitId: Bun.randomUUIDv7() };
    const sweep = new Date(Date.now() + CONSULTATION_TTL_MS + 1000);

    // Still within the limit: it gets more time, as before.
    await park(target.id, { waitingForBrain: busy, roomWaitSince: Date.now() });
    expect(await expireConsultations({ db: f.db }, sweep)).toBe(0);
    expect((await consultations())[0]?.status).toBe("open");

    const later = new Date(sweep.getTime() + CONSULTATION_TTL_MS);
    await park(target.id, { waitingForBrain: busy, roomWaitSince: later.getTime() - CONSULTATION_HUNG_MS });
    expect(await expireConsultations({ db: f.db }, later)).toBe(1);
    const [row] = await consultations();
    expect(row).toMatchObject({ status: "failed", closeReason: "waited_computer" });
    expect(row?.answer).toContain("it stayed in line for room on its computer for over 2 hours");
    expect((await runs()).find((r) => r.id === target.id)?.status).toBe("canceled");
    await drainOutbox(f.db, handlers);
    expect(lastText(f.provider.calls.at(-1)?.request as ModelRequest)).toContain("stayed in line for room");
  });

  test("a sweep that finds it asking from the line reads the wait it is", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("never sent")) });
    const { target } = await asked();
    const [machine] = await f.db.insert(schema.machines).values({ orgId: f.org.id, name: "Mac" }).returning();
    const sweep = new Date(Date.now() + CONSULTATION_TTL_MS + 1000);
    await f.db
      .update(schema.agentRuns)
      .set({
        status: "running",
        waitingMachineId: machine?.id,
        transcript: {
          messages: [],
          postedUpTo: 0,
          postedCount: 0,
          deltaSeq: 0,
          roomWaitSince: sweep.getTime() - CONSULTATION_HUNG_MS,
        },
      })
      .where(eq(schema.agentRuns.id, target.id));
    expect(await expireConsultations({ db: f.db }, sweep)).toBe(1);
    expect((await consultations())[0]?.answer).toContain("it stayed in line for room on its computer");
  });

  test("a turn that worked for hours and only now waits for room isn't hung: the wait's own clock counts", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("never sent")) });
    const { target } = await asked();
    const sweep = new Date(Date.now() + CONSULTATION_HUNG_MS + 3 * CONSULTATION_TTL_MS);
    await park(target.id, {
      waitingForBrain: { kind: "claude_code", machineId: "m", code: "busy", waitId: Bun.randomUUIDv7() },
      roomWaitSince: sweep.getTime() - 60_000,
    });
    expect(await expireConsultations({ db: f.db }, sweep)).toBe(0);
    expect((await consultations())[0]?.status).toBe("open");
  });

  test("a provider that stays down: the outage's own clock counts, not its last look", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("never sent")) });
    const { target } = await asked();
    const sweep = new Date(Date.now() + CONSULTATION_TTL_MS + 1000);
    await park(target.id, { outage: { since: sweep.getTime() - CONSULTATION_HUNG_MS, n: 4, waitId: "w" } });
    await f.db
      .update(schema.agentRuns)
      .set({ updatedAt: new Date(sweep.getTime() - 60_000) })
      .where(eq(schema.agentRuns.id, target.id));
    expect(await expireConsultations({ db: f.db }, sweep)).toBe(1);
    expect((await consultations())[0]?.answer).toContain("its AI stayed unavailable");
  });

  test("a colleague waiting on a person has no such limit: its card has its own deadline", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("never sent")) });
    const { target } = await asked();
    await park(target.id, {});
    const sweep = new Date(Date.now() + 3 * CONSULTATION_HUNG_MS);
    expect(await expireConsultations({ db: f.db }, sweep)).toBe(0);
    expect((await consultations())[0]?.status).toBe("open");
    expect((await runs()).find((r) => r.id === target.id)?.status).toBe("waiting_input");
  });

  test("a plan wait whose reset comes within a day stays open past the limit, until the reset and a margin", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("never sent")) });
    const { handlers, target } = await asked();
    const now = Date.now();
    // A 5-hour window: on a plan the asker shares, the asker is held by the same limit, and the colleague answers then.
    const resetsAt = new Date(now + 5 * 3600_000).toISOString();
    const wait = { kind: "claude_code", machineId: "", code: "plan_limit", waitId: "w", since: now, resetsAt };
    await park(target.id, { waitingForBrain: wait });
    // The list says what it waits on: its plan, not a person's answer.
    expect((await consultationsIn(f.db, f.org.id, f.general.id))[0]?.waiting).toBe("plan");
    expect(await expireConsultations({ db: f.db }, new Date(now + 60_000))).toBe(0);
    expect(await expireConsultations({ db: f.db }, new Date(now + CONSULTATION_HUNG_MS + CONSULTATION_TTL_MS))).toBe(0);
    expect((await consultations())[0]?.status).toBe("open");
    expect((await runs()).find((r) => r.id === target.id)?.status).toBe("waiting_input");
    expect(await expireConsultations({ db: f.db }, new Date(Date.parse(resetsAt) + 31 * 60_000))).toBe(1);
    expect((await consultations())[0]?.answer).toContain("it stayed at its plan's or budget's limit for over 5 hours");
    await drainOutbox(f.db, handlers);
    expect(lastText(f.provider.calls.at(-1)?.request as ModelRequest)).toContain("plan's or budget's limit");
  });

  test("deep in its plan's line, the wait holds until its own turn to resume, not just the reset", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("never sent")) });
    const { target } = await asked();
    const now = Date.now();
    const reset = now + 5 * 3600_000;
    const resetsAt = new Date(reset).toISOString();
    const until = new Date(reset + 40 * 60_000).toISOString();
    const wait = { kind: "claude_code", machineId: "", code: "plan_limit", waitId: "w", since: now, resetsAt, until };
    await park(target.id, { waitingForBrain: wait });
    expect(await expireConsultations({ db: f.db }, new Date(reset + 31 * 60_000))).toBe(0);
    expect((await runs()).find((r) => r.id === target.id)?.status).toBe("waiting_input");
    expect(await expireConsultations({ db: f.db }, new Date(Date.parse(until) + 31 * 60_000))).toBe(1);
    expect((await consultations())[0]?.answer).toContain("it stayed at its plan's or budget's limit for over 6 hours");
  });

  test("asked of a run parked for hours already, a reset that comes soon is still waited for", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("never sent")) });
    const { target } = await asked();
    const now = Date.now();
    const resetsAt = new Date(now + 5 * 3600_000).toISOString();
    const since = now - 20 * 3600_000;
    await park(target.id, {
      waitingForBrain: { kind: "claude_code", machineId: "", code: "plan_limit", since, resetsAt },
    });
    expect(await expireConsultations({ db: f.db }, new Date(now + 60_000))).toBe(0);
    // A day after its run began to wait, an hour before the reset: still open.
    expect(await expireConsultations({ db: f.db }, new Date(now + 4 * 3600_000))).toBe(0);
    expect((await consultations())[0]?.status).toBe("open");
    expect(await expireConsultations({ db: f.db }, new Date(Date.parse(resetsAt) + 31 * 60_000))).toBe(1);
  });

  test("a plan reset more than a day away ends it at once: the asker hears when it lifts, and the parked run stops", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("never sent")) });
    const { handlers, target } = await asked();
    const now = Date.now();
    const resetsAt = new Date(now + 30 * 3600_000).toISOString();
    await park(target.id, {
      waitingForBrain: { kind: "claude_code", machineId: "", code: "plan_limit", since: now, resetsAt },
    });
    // Its deadline is still 15 minutes away: the sweep looks at it anyway.
    expect(await expireConsultations({ db: f.db }, new Date(now + 60_000))).toBe(1);
    const [row] = await consultations();
    expect(row).toMatchObject({ status: "failed", closeReason: "waited_plan" });
    expect(row?.answer).toContain(`it is at its plan's or budget's limit until ${resetsAt}`);
    expect((await runs()).find((r) => r.id === target.id)?.status).toBe("canceled");
    await drainOutbox(f.db, handlers);
    expect(lastText(f.provider.calls.at(-1)?.request as ModelRequest)).toContain(
      `plan's or budget's limit until ${resetsAt}`,
    );
  });

  test("a plan or budget with no known reset holds a moment, and ends after a hung wait's time, not a day", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("never sent")) });
    const { target } = await asked();
    const now = Date.now();
    // A budget only other runs' reservations fill: it lifts in a moment.
    await park(target.id, { waitingForBrain: { kind: "model", machineId: "", code: "budget", since: now } });
    expect((await consultationsIn(f.db, f.org.id, f.general.id))[0]?.waiting).toBe("budget");
    expect(await expireConsultations({ db: f.db }, new Date(now + 60_000))).toBe(0);
    await park(target.id, { waitingForBrain: { kind: "claude_code", machineId: "", code: "plan_limit", since: now } });
    expect(await expireConsultations({ db: f.db }, new Date(now + CONSULTATION_HUNG_MS + CONSULTATION_TTL_MS))).toBe(1);
    expect((await consultations())[0]?.answer).toContain("plan's or budget's limit for over 2 hours");
  });

  test("a pause near the plan's limit is one click from going on: it holds as before", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("never sent")) });
    const { target } = await asked();
    const now = Date.now();
    const resetsAt = new Date(now + 5 * 3600_000).toISOString();
    await park(target.id, {
      waitingForBrain: { kind: "claude_code", machineId: "", code: "usage_pause", since: now, resetsAt },
    });
    expect((await consultationsIn(f.db, f.org.id, f.general.id))[0]?.waiting).toBe("plan");
    expect(await expireConsultations({ db: f.db }, new Date(now + CONSULTATION_HUNG_MS + CONSULTATION_TTL_MS))).toBe(0);
    expect((await consultations())[0]?.status).toBe("open");
  });

  test("behind its own long work, the list says it is in line, not that it waits on an answer", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("never sent")) });
    const { target } = await asked();
    await park(target.id, { waitingForBrain: { kind: "model", machineId: "", code: "work_queue", waitId: "w" } });
    expect((await consultationsIn(f.db, f.org.id, f.general.id))[0]?.waiting).toBe("queued");
  });

  test("in line on a computer that is online it stays open past the limit; a day in line still ends it", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("never sent")) });
    const { target } = await asked();
    const [machine] = await f.db.insert(schema.machines).values({ orgId: f.org.id, name: "Mac" }).returning();
    if (!machine) throw new Error("no machine");
    const now = Date.now();
    const busy = { kind: "claude_code", machineId: machine.id, code: "busy", waitId: Bun.randomUUIDv7() };
    await park(target.id, { waitingForBrain: busy, roomWaitSince: now });
    await f.db.update(schema.agentRuns).set({ waitingMachineId: machine.id }).where(eq(schema.agentRuns.id, target.id));
    const sweepAt = async (at: Date) => {
      await f.db
        .update(schema.machines)
        .set({ online: true, lastSeenAt: at })
        .where(eq(schema.machines.id, machine.id));
      return expireConsultations({ db: f.db }, at);
    };
    expect(await sweepAt(new Date(now + CONSULTATION_HUNG_MS + CONSULTATION_TTL_MS))).toBe(0);
    expect((await consultations())[0]?.status).toBe("open");
    expect(await sweepAt(new Date(now + CONSULTATION_KNOWN_WAIT_MS + 60_000))).toBe(1);
    expect((await consultations())[0]?.answer).toContain(
      "it stayed in line for room on its computer for over 24 hours",
    );
  });

  test("stopping a helper alone: its asker wakes knowing who stopped it and not to ask again", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("never sent")) });
    const { handlers, target, asker } = await asked();
    await cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, target.id);
    await drainOutbox(f.db, handlers);
    const sent = lastText(f.provider.calls.at(-1)?.request as ModelRequest);
    expect(sent).toContain("stopped it on purpose");
    expect(sent).toContain("don't ask it again or hand it to anyone else");
    expect((await runs()).filter((r) => r.agentId === f.agent.id && r.id !== asker.id).length).toBe(1);
  });

  test("stopping a run with what it delegated is one action: all stop, each told, and nobody wakes", async () => {
    f = await setup({ askAgent: true, reply: consultReply(() => answer("never sent")) });
    const { infra, handlers, target, asker } = await asked();
    // The asker still at it, and a question of the same chain unread in the helper's inbox.
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, asker.id));
    const calls = f.provider.calls.length;

    await cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, asker.id, {
      chain: true,
      reason: "Mudou a prioridade",
    });

    expect((await consultations())[0]).toMatchObject({ status: "failed", closeReason: "chain_stopped" });
    expect((await consultations())[0]?.reportedAt).not.toBeNull();
    const ended = await runs();
    expect(ended.find((r) => r.id === target.id)?.status).toBe("canceled");
    expect(ended.find((r) => r.id === asker.id)?.status).toBe("canceled");
    // Nobody picks it up: no new run for either agent, and no model call.
    await drainOutbox(f.db, handlers);
    expect(await runs()).toHaveLength(ended.length);
    expect(f.provider.calls.length).toBe(calls);
    const notices = await f.db
      .select({ channelId: schema.messages.channelId, body: schema.messages.body })
      .from(schema.messages)
      .where(sql`${schema.messages.meta}->'notice'->>'kind' = 'run_stopped'`);
    expect(notices).toHaveLength(2);
    expect(notices.find((n) => n.channelId === f.general.id)?.body).toContain(`What you asked of @${infra.handle}`);
    for (const n of notices) expect(n.body).toContain("Their reason, in their words: «Mudou a prioridade»");
  });
});
