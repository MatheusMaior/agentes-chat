import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { channelTopic, orgTopic, PERMISSION_TOOL } from "@agenteschat/adapters";
import { eq, schema, sql } from "@agenteschat/db";
import {
  askStillOpen,
  autonomySettings,
  brakeWakes,
  callableAgents,
  costlyGate,
  costlyKind,
  createAgent,
  createRole,
  DIGEST_AFTER_MS,
  decideCostlyProposal,
  endsAsking,
  FOLLOW_UP_JOB,
  getMessage,
  insertMessage,
  type Judge,
  LATER_JOB,
  LATER_LOOKS,
  LATER_MAX_LOOKS,
  LOOP_MAX,
  type OutboxJob,
  pendingReturns,
  postAutonomyDigests,
  postPersonMessage,
  type RunAuthority,
  runPermissionPrompt,
  setMemberRoles,
  signatureOf,
  speakerFor,
  splitLastQuestion,
  type ToolDefinition,
  teammatesFor,
  UNREQUESTED_OPEN_PER_SLOT,
  updateAgent,
  wakeFollowUp,
} from "../src";
import { decideTurnEnd, type TurnEnd } from "../src/continuation";
import { addMember, type Fixture, setup } from "./fixtures";

/** Autonomy brakes (ADR 0131): proactive agents, bounded where nobody asked. */

setDefaultTimeout(60_000);

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const { agentRuns, autonomySignals, messages, outbox } = schema;

async function agentOf(name: string, handle: string, brakes: Record<string, unknown> = {}) {
  const a = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name, handle, role: "Dev", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId: a.id });
  if (Object.keys(brakes).length > 0)
    await f.db.update(schema.agents).set({ autonomyBrakes: brakes }).where(eq(schema.agents.id, a.id));
  return a;
}

/** The agent under test set to ask before costly work nobody asked for (the default is to go ahead). */
const askFirst = () =>
  f.db
    .update(schema.agents)
    .set({ autonomyBrakes: { costly: "ask" } })
    .where(eq(schema.agents.id, f.agent.id));

/**
 * An agent's message nobody asked for (no person at its root): an alert. `from`: the routine's background run that
 * posts it (`routineSource`); none, the agent's own, each top-level one its own conversation.
 */
const alert = (agentId: string, body: string, from: string | null = null) =>
  insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "agent", agentId, runId: from, hop: 1, stretchId: null },
    body,
  });

/** A monitoring routine's background run of `agentId`: the alerts it posts are all for that routine. */
async function routineSource(agentId: string) {
  const [routine] = await f.db
    .insert(schema.routines)
    .values({
      orgId: f.org.id,
      agentId,
      name: "Error monitor",
      prompt: "Report new errors.",
      target: { type: "channel", channelId: f.general.id },
      triggerType: "event",
      createdByUserId: f.owner.id,
    })
    .returning();
  if (!routine) throw new Error("no routine");
  const [fired] = await f.db
    .insert(schema.routineRuns)
    .values({
      orgId: f.org.id,
      routineId: routine.id,
      at: new Date(),
      trigger: "event",
      event: { type: "webhook.received" },
    })
    .returning();
  if (!fired) throw new Error("no routine run");
  const routineBrief = {
    routineId: routine.id,
    routineRunId: fired.id,
    name: "Error monitor",
    creatorUserId: f.owner.id,
    deliverTo: { channelId: f.general.id, threadId: null },
    access: "act",
    report: "when_new",
    trigger: "event",
    webhook: true,
    dueAt: new Date().toISOString(),
  };
  const brief = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "Error monitor",
    meta: { routineBrief, background: true },
  });
  const [run] = await f.db
    .insert(agentRuns)
    .values({
      orgId: f.org.id,
      agentId,
      channelId: f.general.id,
      threadRootId: brief.id,
      triggerMessageId: brief.id,
      trigger: "mention",
      hop: 1,
      background: true,
      status: "done",
    })
    .returning();
  if (!run) throw new Error("no run");
  return run.id;
}

/** A run of `agentId` working on `trigger`. */
async function working(agentId: string, triggerId: string, status: "running" | "done" = "running") {
  const [run] = await f.db
    .insert(agentRuns)
    .values({
      orgId: f.org.id,
      agentId,
      channelId: f.general.id,
      threadRootId: triggerId,
      triggerMessageId: triggerId,
      trigger: "mention",
      hop: 2,
      status,
    })
    .returning();
  if (!run) throw new Error("no run");
  return run;
}

const signalsOf = async (kind: string) => (await f.db.select().from(autonomySignals)).filter((s) => s.kind === kind);
const jobsOf = async (kind: string) => (await f.db.select().from(outbox)).filter((j) => j.kind === kind);
const fakeJudge = (noise: number): Judge => ({
  name: "fake",
  ask: async () => ({
    verdict: { choice: noise >= 0.5 ? "noise" : "work", probabilities: { noise, work: 1 - noise } },
  }),
});
const UNATTENDED: RunAuthority = { kind: "unattended", personId: null, reason: "agent" };

describe("asking means waiting (§1)", () => {
  test("a reply that ends asking is a question, whatever trails it", () => {
    expect(endsAsking("Achei o gargalo no parser.\n\nQuer que eu faça?")).toBe(true);
    expect(endsAsking("Shall I open the PR? 🙂")).toBe(true);
    expect(endsAsking("Feito: abri o PR #12.")).toBe(false);
    expect(endsAsking("Rodei isto:\n```\nwhy?\n```\nTudo certo.")).toBe(false);
  });

  test("a reply's closing question is lifted from it whole: its last sentence, without the emphasis around it", () => {
    expect(splitLastQuestion("Conferi tudo.\n\nValores batem. **Posso enviar assim?**")).toEqual({
      lead: "Conferi tudo.\n\nValores batem.",
      question: "Posso enviar assim?",
    });
    expect(splitLastQuestion("Posso enviar?")).toEqual({ lead: "", question: "Posso enviar?" });
    expect(splitLastQuestion("Feito: abri o PR #12.")).toBeNull();
    // A question before a closing code block has no sentence of its own to lift.
    expect(splitLastQuestion("Rodo isto?\n```\nbun test\n```")).toBeNull();
  });

  test("the controller ends the turn there: a judged promise never pushes it to go ahead", async () => {
    const turn: TurnEnd = {
      state: { count: 0 },
      kind: "conversation",
      executed: 3,
      bound: null,
      quiet: false,
      decided: null,
      unanswered: false,
      unreached: "",
      judged: "Dá pra acelerar instalando o hyperfine e rodando nos 40 arquivos. Quer que eu faça?",
      mission: false,
      wakesLater: async () => false,
      verdict: async () => "continue",
    };
    expect(await decideTurnEnd(turn)).toMatchObject({ outcome: "done", rule: "asked" });
    // Told to ask, its question still becomes the card.
    expect((await decideTurnEnd({ ...turn, state: { count: 0, askNudged: true, askPending: true } })).rule).not.toBe(
      "asked",
    );
    // A question that asks for a secret in the chat is still sent to the secure way.
    const secret = await decideTurnEnd({
      ...turn,
      judged: "Me manda o token do Sentry aqui?",
      verdict: async () => "secret",
    });
    expect(secret.rule).toBe("secret");
    // A question handed by mention to an agent the mention never reached is still handed over.
    const unreached = await decideTurnEnd({ ...turn, judged: "@bia, pode revisar?", unreached: "Use tell_agent." });
    expect(unreached.rule).toBe("unreached");
    // Its means left untried: still nudged to try them.
    const untried = await decideTurnEnd({
      ...turn,
      judged: "Qual é o endereço do servidor?",
      verdict: async () => "untried",
    });
    expect(untried.rule).toBe("untried");
  });

  test("a follow-up waits while the agent's question is unanswered", async () => {
    f = await setup();
    const asked = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "olha o benchmark",
    });
    const run = await working(f.agent.id, asked.id, "done");
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: asked.id,
      author: { type: "agent", agentId: f.agent.id, runId: run.id, hop: 1 },
      body: "Posso instalar as dependências e rodar tudo. Quer que eu faça?",
    });
    const thread = { ...run, threadRootId: asked.id, triggerMessageId: crypto.randomUUID() };
    expect(await askStillOpen(f.db, thread)).toBe(true);
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "pode sim",
      threadId: asked.id,
    });
    expect(await askStillOpen(f.db, thread)).toBe(false);
  });
});

test("§1: a follow-up of work nobody asked for, whose question is open, waits and looks again; it isn't canceled, and says it's held once", async () => {
  f = await setup();
  const trigger = await alert(f.agent.id, "Benchmark noturno ficou 30% mais lento");
  const run = await working(f.agent.id, trigger.id, "done");
  await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "agent", agentId: f.agent.id, runId: run.id, hop: 2 },
    body: "Posso instalar o hyperfine e rodar nos 40 arquivos. Quer que eu faça?",
  });
  const line = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 2, stretchId: null },
    body: "Rodar o benchmark",
    meta: {
      notice: {
        kind: "follow_up",
        text: "Rodar o benchmark",
        refs: { runId: run.id, at: new Date().toISOString(), about: "", state: "pending" },
      },
    },
  });
  const heard: string[] = [];
  f.pubsub.subscribe(channelTopic(f.general.id), (e) => {
    if (e.type === "message.created" && e.messageId === line.id) heard.push("line");
  });
  f.pubsub.subscribe(orgTopic(f.org.id), (e) => {
    const ev = (e as { event?: { type: string; agentId?: string } }).event;
    if (ev?.type === "agent.status" && ev.agentId === f.agent.id) heard.push("status");
  });
  expect(await wakeFollowUp(f, f.org.id, line.id)).toBeNull();
  const kept = await getMessage(f.db, f.org.id, line.id);
  expect((kept?.meta.notice as { refs?: { state?: string } } | undefined)?.refs?.state).toBe("pending");
  expect((await jobsOf(FOLLOW_UP_JOB)).map((j) => j.payload)).toEqual([{ messageId: line.id }]);
  expect((await f.db.select().from(agentRuns)).length).toBe(1);
  // Held at once: an open bar, the thread's chip and the lists hear it (the line, the agent's status), and say it waits
  // on an answer.
  expect(heard).toEqual(["line", "status"]);
  expect(await pendingReturns(f.db, f.owner.id, f.org.id)).toMatchObject([{ messageId: line.id, held: true }]);
  // Its next look, still unanswered: nothing new to hear.
  await wakeFollowUp(f, f.org.id, line.id);
  expect(heard).toEqual(["line", "status"]);
});

describe("costly work an agent starts on its own, set to ask first, needs a go (§3)", () => {
  test("what counts as costly: opening a PR, installing packages", () => {
    expect(costlyKind(PERMISSION_TOOL, { tool_name: "Bash", input: { command: "gh pr create --fill" } })).toBe("pr");
    expect(costlyKind("Bash", { command: "cd app && npm install hyperfine" })).toBe("install");
    expect(costlyKind("github_create_pull_request", { repo: "acme/app" })).toBe("pr");
    expect(costlyKind("Bash", { command: "npm test" })).toBeNull();
    expect(costlyKind("read_file", { path: "README.md" })).toBeNull();
  });

  test("the first try posts one proposal card; go lets that run do it; the run hears each decision", async () => {
    f = await setup();
    await askFirst();
    const trigger = await alert(f.agent.id, "Erro novo em produção");
    const run = await working(f.agent.id, trigger.id);
    const at = {
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: run.id,
      channelId: f.general.id,
      threadRootId: trigger.id,
    };
    // A person's request never meets the gate.
    expect(await costlyGate(f, at, { kind: "person", personId: f.owner.id }, "pr", "gh pr create")).toBeNull();
    // Nor a routine's own run: its brief is its creator's go.
    expect(await costlyGate(f, at, { kind: "routine", personId: null, brief: null }, "pr", "gh pr create")).toBeNull();
    const first = await costlyGate(f, at, UNATTENDED, "pr", "gh pr create --title fix");
    expect(first?.code).toBe("autonomy.needs_go");
    expect((await costlyGate(f, at, UNATTENDED, "pr", "gh pr create --title fix"))?.code).toBe("autonomy.needs_go");
    const cards = (await f.db.select().from(messages)).filter(
      (m) => (m.meta as { actionCard?: { kind?: string } }).actionCard?.kind === "autonomy_proposal",
    );
    expect(cards).toHaveLength(1);
    const card = (cards[0]?.meta as { actionCard: { signalId: string; forUserId: string | null } } | undefined)
      ?.actionCard;
    if (!card) throw new Error("no card");
    // Nobody is behind the run: the agent's owner decides.
    expect(card.forUserId).toBe(f.owner.id);
    const outsider = await addMember(f.db, f.org.id, "member", "Rui");
    await expect(decideCostlyProposal(f, outsider.id, f.org.id, card.signalId, "go")).rejects.toThrow();
    await decideCostlyProposal(f, f.owner.id, f.org.id, card.signalId, "go");
    await expect(decideCostlyProposal(f, f.owner.id, f.org.id, card.signalId, "never")).rejects.toThrow();
    expect(await costlyGate(f, at, UNATTENDED, "pr", "gh pr create --title fix")).toBeNull();
    const notes = (await f.db.select().from(messages)).filter(
      (m) => (m.meta as { notice?: { kind?: string } }).notice?.kind === "proposal_result",
    );
    expect(notes.map((n) => n.body)).toEqual([expect.stringContaining("said go")]);
    expect(await signalsOf("pr")).toHaveLength(1);
  });

  test("what a source the workspace set up sends is asked-for work: no card, only the hourly PR cap", async () => {
    f = await setup();
    const trigger = await alert(f.agent.id, "Sentry: TypeError em checkout https://sentry.example.com/issues/7/");
    const run = await working(f.agent.id, trigger.id);
    const at = {
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: run.id,
      channelId: f.general.id,
      threadRootId: trigger.id,
    };
    await f.db
      .update(schema.agents)
      .set({ autonomyBrakes: { never: ["install"], maxPrsPerHour: 1 } })
      .where(eq(schema.agents.id, f.agent.id));
    for (const reason of ["routine_report", "routine"] as const) {
      const fed: RunAuthority = { kind: "unattended", personId: null, reason, brief: null };
      expect(await costlyGate(f, at, fed, "install", "npm install")).toBeNull();
      expect(await costlyGate(f, at, fed, "long", "step 41")).toBeNull();
    }
    const fed: RunAuthority = { kind: "unattended", personId: null, reason: "routine_report", brief: null };
    expect(await costlyGate(f, at, fed, "pr", "gh pr create a")).toBeNull();
    expect((await costlyGate(f, at, fed, "pr", "gh pr create b"))?.code).toBe("autonomy.pr_limit");
    expect(await signalsOf("proposal")).toHaveLength(0);
  });

  test("a go clicked after the asking run ended reaches the run it wakes: no second card", async () => {
    f = await setup();
    await askFirst();
    const trigger = await alert(f.agent.id, "Erro novo em produção");
    const run = await working(f.agent.id, trigger.id);
    const at = {
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: run.id,
      channelId: f.general.id,
      threadRootId: trigger.id,
    };
    expect((await costlyGate(f, at, UNATTENDED, "pr", "gh pr create"))?.code).toBe("autonomy.needs_go");
    await f.db.update(agentRuns).set({ status: "done" }).where(eq(agentRuns.id, run.id));
    const [proposal] = await signalsOf("proposal");
    await decideCostlyProposal(f, f.owner.id, f.org.id, proposal?.id ?? "", "go");
    const woken = (await f.db.select().from(agentRuns)).filter((r) => r.id !== run.id);
    expect(woken).toHaveLength(1);
    const next = woken[0];
    if (!next) throw new Error("no woken run");
    expect(await costlyGate(f, { ...at, runId: next.id }, UNATTENDED, "pr", "gh pr create")).toBeNull();
    const cards = (await f.db.select().from(messages)).filter(
      (m) => (m.meta as { actionCard?: { kind?: string } }).actionCard?.kind === "autonomy_proposal",
    );
    expect(cards).toHaveLength(1);
  });

  test("an agent that never asks gets no proposal card; what a person refused and the hourly cap still hold", async () => {
    f = await setup();
    await f.db
      .update(schema.agents)
      .set({ autonomyBrakes: { costly: "ask", never: ["install"], maxPrsPerHour: 1 } })
      .where(eq(schema.agents.id, f.agent.id));
    const trigger = await alert(f.agent.id, "Erro novo em produção");
    const run = await working(f.agent.id, trigger.id);
    const at = {
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: run.id,
      channelId: f.general.id,
      threadRootId: trigger.id,
    };
    expect(await costlyGate(f, at, UNATTENDED, "long", "step 41", true)).toBeNull();
    expect(await costlyGate(f, at, UNATTENDED, "pr", "gh pr create a", true)).toBeNull();
    expect((await costlyGate(f, at, UNATTENDED, "pr", "gh pr create b", true))?.code).toBe("autonomy.pr_limit");
    expect((await costlyGate(f, at, UNATTENDED, "install", "npm install", true))?.code).toBe("autonomy.never");
    expect(await signalsOf("proposal")).toHaveLength(0);
  });

  test("the person a card is for says go or not now; only the agent's owner or an admin says always or never", async () => {
    f = await setup();
    await askFirst();
    const trigger = await alert(f.agent.id, "Erro novo em produção");
    const run = await working(f.agent.id, trigger.id);
    const at = {
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: run.id,
      channelId: f.general.id,
      threadRootId: trigger.id,
    };
    const member = await addMember(f.db, f.org.id, "member", "Rui");
    await costlyGate(f, at, UNATTENDED, "pr", "gh pr create");
    // A card for a person who doesn't manage the agent (as a routine's creator would get).
    const [card] = (await f.db.select().from(messages)).filter(
      (m) => (m.meta as { actionCard?: { kind?: string } }).actionCard?.kind === "autonomy_proposal",
    );
    await f.db
      .update(messages)
      .set({ meta: sql`jsonb_set(${messages.meta}, '{actionCard,forUserId}', ${JSON.stringify(member.id)}::jsonb)` })
      .where(eq(messages.id, card?.id ?? ""));
    const [proposal] = await signalsOf("proposal");
    await expect(decideCostlyProposal(f, member.id, f.org.id, proposal?.id ?? "", "always")).rejects.toThrow();
    await expect(decideCostlyProposal(f, member.id, f.org.id, proposal?.id ?? "", "never")).rejects.toThrow();
    const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
    expect(autonomySettings(agent?.autonomyBrakes).go).toEqual([]);
    expect(await decideCostlyProposal(f, member.id, f.org.id, proposal?.id ?? "", "go")).toEqual({ state: "go" });
  });

  test("always and never are remembered on the agent; the hourly PR cap holds even with a go", async () => {
    f = await setup();
    await askFirst();
    const trigger = await alert(f.agent.id, "Sentry: TypeError em checkout");
    const run = await working(f.agent.id, trigger.id);
    const at = {
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: run.id,
      channelId: f.general.id,
      threadRootId: trigger.id,
    };
    await costlyGate(f, at, UNATTENDED, "install", "npm install left-pad");
    const [proposal] = await signalsOf("proposal");
    await decideCostlyProposal(f, f.owner.id, f.org.id, proposal?.id ?? "", "never");
    const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
    expect(autonomySettings(agent?.autonomyBrakes).never).toEqual(["install"]);
    const other = await working(f.agent.id, (await alert(f.agent.id, "outro")).id);
    expect((await costlyGate(f, { ...at, runId: other.id }, UNATTENDED, "install", "npm i x"))?.code).toBe(
      "autonomy.never",
    );

    await f.db
      .update(schema.agents)
      .set({ autonomyBrakes: { costly: "go", maxPrsPerHour: 2 } })
      .where(eq(schema.agents.id, f.agent.id));
    expect(await costlyGate(f, at, UNATTENDED, "pr", "gh pr create a")).toBeNull();
    expect(await costlyGate(f, at, UNATTENDED, "pr", "gh pr create b")).toBeNull();
    expect((await costlyGate(f, at, UNATTENDED, "pr", "gh pr create c"))?.code).toBe("autonomy.pr_limit");
  });

  test("through the Tool Gateway, on a computer brain's permission prompt too", async () => {
    // Claude Code's prompt tool, which would allow anything.
    const prompt: ToolDefinition = {
      name: PERMISSION_TOOL,
      description: "Permission prompt (fake)",
      scope: "",
      inputSchema: { type: "object" },
      execute: async () => ({ content: JSON.stringify({ behavior: "allow" }) }),
    };
    f = await setup({ toolSources: [{ name: "fake-prompt", tools: async () => [prompt] }] });
    await askFirst();
    const trigger = await alert(f.agent.id, "Sentry: erro antigo de freeze");
    const run = await working(f.agent.id, trigger.id);
    const tools = f.tools;
    if (!tools) throw new Error("no tools");
    const out = await tools.invoke(
      {
        db: f.db,
        orgId: f.org.id,
        agentId: f.agent.id,
        runId: run.id,
        channelId: f.general.id,
        threadRootId: trigger.id,
        triggerMessageId: trigger.id,
        bridge: { machineId: crypto.randomUUID() },
      },
      {
        toolUseId: "t1",
        name: PERMISSION_TOOL,
        input: { tool_name: "Bash", input: { command: "gh pr create --fill" } },
      },
    );
    if (out.type !== "result") throw new Error(`expected a result, got ${out.type}`);
    const answer = JSON.parse(out.output.content) as { behavior: string; code: string };
    expect(answer).toMatchObject({ behavior: "deny", code: "autonomy" });
    expect(await signalsOf("proposal")).toHaveLength(1);
  });

  test("a command the computer already refused is only recorded: no proposal, its steps say why", async () => {
    const prompt: ToolDefinition = {
      name: PERMISSION_TOOL,
      description: "Permission prompt",
      scope: "",
      inputSchema: { type: "object" },
      execute: async (input) => ({ content: runPermissionPrompt(input, { canRun: true }) }),
    };
    f = await setup({ toolSources: [{ name: "prompt", tools: async () => [prompt] }] });
    await askFirst();
    const trigger = await alert(f.agent.id, "Sentry: erro de build");
    const run = await working(f.agent.id, trigger.id);
    const tools = f.tools;
    if (!tools) throw new Error("no tools");
    const message = "This turn may only read.";
    const out = await tools.invoke(
      {
        db: f.db,
        orgId: f.org.id,
        agentId: f.agent.id,
        runId: run.id,
        channelId: f.general.id,
        threadRootId: trigger.id,
        triggerMessageId: trigger.id,
        bridge: { machineId: crypto.randomUUID() },
      },
      {
        toolUseId: "t1",
        name: PERMISSION_TOOL,
        input: {
          tool_name: "Bash",
          input: { command: "gh pr create --fill" },
          refused: { code: "policy", message },
        },
      },
    );
    if (out.type !== "result") throw new Error(`expected a result, got ${out.type}`);
    const answer = { behavior: "deny", message, code: "policy", refusal: "policy" };
    expect(JSON.parse(out.output.content)).toEqual(answer);
    expect(await signalsOf("proposal")).toHaveLength(0);
    const steps = await f.db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.runId, run.id));
    const result = steps.find((s) => s.kind === "tool_result");
    expect(steps.find((s) => s.kind === "tool_call")?.data).toMatchObject({
      name: PERMISSION_TOOL,
      input: { refused: { code: "policy" } },
    });
    expect(JSON.parse(String((result?.data as { content?: unknown })?.content))).toEqual(answer);
  });
});

describe("one item is worked once, noise waits for a digest, repeats stop (§4–6)", () => {
  test("a person's message is never braked", async () => {
    f = await setup();
    const asked = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "Sentry: TypeError em checkout https://sentry.example.com/issues/42/",
    });
    const message = await getMessage(f.db, f.org.id, asked.id);
    if (!message) throw new Error("no message");
    const out = await brakeWakes({ db: f.db, judge: fakeJudge(1) }, message, [f.agent.id]);
    expect(out.wake).toEqual([f.agent.id]);
    expect(await f.db.select().from(autonomySignals)).toEqual([]);
  });

  test("the same alert while the agent is still on it joins that run instead of a second one", async () => {
    f = await setup();
    const ada = await agentOf("Ada", "ada");
    const body = "Sentry: TypeError em checkout https://sentry.example.com/issues/42/?ref=1";
    const monitor = await routineSource(f.agent.id);
    const one = await alert(f.agent.id, body, monitor);
    expect((await brakeWakes({ db: f.db, judge: fakeJudge(0) }, one, [ada.id])).wake).toEqual([ada.id]);
    const run = await working(ada.id, one.id);
    const again = await alert(
      f.agent.id,
      "Sentry: TypeError em checkout (3 events) https://sentry.example.com/issues/42",
      monitor,
    );
    const out = await brakeWakes({ db: f.db, judge: fakeJudge(0) }, again, [ada.id]);
    expect(out.held.get(ada.id)).toBe("linked");
    const [linked] = await signalsOf("linked");
    expect(linked?.runId).toBe(run.id);
    const [updated] = await f.db.select().from(agentRuns).where(eq(agentRuns.id, run.id));
    expect(updated?.pendingMessageIds?.length).toBe(1);
  });

  test("a burst of one alert starts one run: a wake whose run is still starting counts as open work", async () => {
    f = await setup();
    const ada = await agentOf("Ada", "ada");
    const body = "Sentry: TypeError em checkout https://sentry.example.com/issues/42/";
    const monitor = await routineSource(f.agent.id);
    const burst = await Promise.all([1, 2, 3].map(() => alert(f.agent.id, body, monitor)));
    const outs = await Promise.all(burst.map((m) => brakeWakes({ db: f.db, judge: fakeJudge(0) }, m, [ada.id])));
    expect(outs.filter((o) => o.wake.length > 0)).toHaveLength(1);
    expect(outs.filter((o) => o.held.get(ada.id) === "linked")).toHaveLength(2);
    expect(await signalsOf("wake")).toHaveLength(1);
  });

  test(`${LOOP_MAX} tries at one item in a day: it stops and a person hears it once`, async () => {
    f = await setup();
    const ada = await agentOf("Ada", "ada");
    const body = (n: number) => `Sentry: ANR freeze on main thread ${n}ms https://sentry.example.com/issues/7/`;
    for (let i = 0; i < LOOP_MAX; i++) {
      const m = await alert(f.agent.id, body(100 + i));
      expect((await brakeWakes({ db: f.db, judge: fakeJudge(0) }, m, [ada.id])).wake).toEqual([ada.id]);
      await working(ada.id, m.id, "done");
    }
    for (const n of [1, 2]) {
      const m = await alert(f.agent.id, body(200 + n));
      expect((await brakeWakes({ db: f.db, judge: fakeJudge(0) }, m, [ada.id])).held.get(ada.id)).toBe("loop");
    }
    const stops = (await f.db.select().from(messages)).filter(
      (m) => (m.meta as { bodyCode?: string }).bodyCode === "autonomy_loop",
    );
    expect(stops).toHaveLength(1);
    expect(stops[0]?.body).not.toContain("@");
  });

  test("noise goes to one digest an hour later, not to work, in its owner's language", async () => {
    f = await setup();
    const ada = await agentOf("Ada", "ada");
    await f.db.update(schema.users).set({ locale: "pt-BR" }).where(eq(schema.users.id, f.owner.id));
    for (const n of [1, 2, 3]) {
      const m = await alert(f.agent.id, `Sentry: ResizeObserver loop limit exceeded (${n})`);
      expect((await brakeWakes({ db: f.db, judge: fakeJudge(0.9) }, m, [ada.id])).held.get(ada.id)).toBe("digest");
    }
    expect(await postAutonomyDigests(f)).toBe(0);
    expect(await postAutonomyDigests(f, new Date(Date.now() + DIGEST_AFTER_MS + 1000))).toBe(1);
    const digests = (await f.db.select().from(messages)).filter(
      (m) => (m.meta as { bodyCode?: string }).bodyCode === "autonomy_digest",
    );
    expect(digests).toHaveLength(1);
    expect(digests[0]?.authorAgentId).toBe(ada.id);
    expect(digests[0]?.body).toContain("×3");
    expect(digests[0]?.body).toStartWith("3 alertas pareciam conhecidos ou inofensivos");
    expect(await postAutonomyDigests(f, new Date(Date.now() + 2 * DIGEST_AFTER_MS))).toBe(0);
  });

  test("several agents holding the same items in one conversation post one digest; other items still get theirs", async () => {
    f = await setup();
    const ada = await agentOf("Ada", "ada");
    const bia = await agentOf("Bia", "bia");
    const caio = await agentOf("Caio", "caio");
    const m = await alert(f.agent.id, "Sentry: ResizeObserver loop limit exceeded @ada @bia");
    const held = (await brakeWakes({ db: f.db, judge: fakeJudge(0.9) }, m, [ada.id, bia.id])).held;
    expect([held.get(ada.id), held.get(bia.id)]).toEqual(["digest", "digest"]);
    await brakeWakes({ db: f.db, judge: fakeJudge(0.9) }, await alert(f.agent.id, "Fila lenta @caio"), [caio.id]);
    expect(await postAutonomyDigests(f, new Date(Date.now() + DIGEST_AFTER_MS + 1000))).toBe(2);
    const digests = (await f.db.select().from(messages)).filter(
      (x) => (x.meta as { bodyCode?: string }).bodyCode === "autonomy_digest",
    );
    expect(digests.filter((d) => d.body.includes("ResizeObserver"))).toHaveLength(1);
    expect(digests.filter((d) => d.authorAgentId === caio.id)).toHaveLength(1);
    expect((await signalsOf("digest")).every((r) => r.doneAt)).toBe(true);
  });

  test("news an agent posts (a deploy note) is held without work and never counted as an alert in the digest", async () => {
    f = await setup();
    await f.db.update(schema.users).set({ locale: "en" }).where(eq(schema.users.id, f.owner.id));
    const ada = await agentOf("Ada", "ada");
    const newsJudge: Judge = {
      name: "fake",
      ask: async ({ state }) => {
        const choice = String(state.message).startsWith("Deploy feito") ? "news" : "noise";
        return { verdict: { choice, probabilities: { [choice]: 0.9 } } };
      },
    };
    const note = await alert(f.agent.id, "Deploy feito: o build 812 já está no ar, @ada.");
    expect((await brakeWakes({ db: f.db, judge: newsJudge }, note, [ada.id])).held.get(ada.id)).toBe("news");
    expect(await signalsOf("news")).toHaveLength(1);
    expect(await postAutonomyDigests(f, new Date(Date.now() + DIGEST_AFTER_MS + 1000))).toBe(0);
    const known = await alert(f.agent.id, "Sentry: ResizeObserver loop limit exceeded");
    expect((await brakeWakes({ db: f.db, judge: newsJudge }, known, [ada.id])).held.get(ada.id)).toBe("digest");
    expect(await postAutonomyDigests(f, new Date(Date.now() + DIGEST_AFTER_MS + 1000))).toBe(1);
    const [digest] = (await f.db.select().from(messages)).filter(
      (m) => (m.meta as { bodyCode?: string }).bodyCode === "autonomy_digest",
    );
    expect(digest?.body).toBe(
      "1 alert looked known or harmless, so I didn't work on it:\n• Sentry: ResizeObserver loop limit exceeded",
    );
  });

  test("a recovery note the judge calls news stays news; a freeze still reaches the digest", async () => {
    f = await setup();
    const ada = await agentOf("Ada", "ada");
    const allNews: Judge = {
      name: "fake",
      ask: async () => ({ verdict: { choice: "news", probabilities: { news: 0.9 } } }),
    };
    const recovered = await alert(f.agent.id, "A fila de relatórios destravou e voltou a andar, @ada.");
    expect((await brakeWakes({ db: f.db, judge: allNews }, recovered, [ada.id])).held.get(ada.id)).toBe("news");
    expect(await signalsOf("news")).toHaveLength(1);
    expect(await postAutonomyDigests(f, new Date(Date.now() + DIGEST_AFTER_MS + 1000))).toBe(0);
    const stuck = await alert(f.agent.id, "A fila de relatórios travou de novo, @ada.");
    expect((await brakeWakes({ db: f.db, judge: allNews }, stuck, [ada.id])).held.get(ada.id)).toBe("digest");
    expect(await postAutonomyDigests(f, new Date(Date.now() + DIGEST_AFTER_MS + 1000))).toBe(1);
  });

  test("a failure report the judge calls news still reaches the digest", async () => {
    f = await setup();
    const ada = await agentOf("Ada", "ada");
    const allNews: Judge = {
      name: "fake",
      ask: async () => ({ verdict: { choice: "news", probabilities: { news: 0.9 } } }),
    };
    const m = await alert(f.agent.id, "Sentry: TypeError in checkout https://sentry.example.com/issues/77/ @ada");
    expect((await brakeWakes({ db: f.db, judge: allNews }, m, [ada.id])).held.get(ada.id)).toBe("digest");
    expect(await signalsOf("news")).toHaveLength(0);
    expect(await signalsOf("wake")).toHaveLength(0);
    expect(await postAutonomyDigests(f, new Date(Date.now() + DIGEST_AFTER_MS + 1000))).toBe(1);
  });

  test("the digest and the loop stop are written in the language of the agent's owner", async () => {
    f = await setup();
    await f.db.update(schema.users).set({ locale: "pt-BR" }).where(eq(schema.users.id, f.owner.id));
    const ada = await agentOf("Ada", "ada");
    for (const n of [1, 2])
      await brakeWakes({ db: f.db, judge: fakeJudge(0.9) }, await alert(f.agent.id, `Fila lenta (${n})`), [ada.id]);
    await postAutonomyDigests(f, new Date(Date.now() + DIGEST_AFTER_MS + 1000));
    for (let i = 0; i <= LOOP_MAX; i++) {
      const m = await alert(f.agent.id, `Sentry: ANR freeze https://sentry.example.com/issues/9/ ${i}`);
      await brakeWakes({ db: f.db, judge: fakeJudge(0) }, m, [ada.id]);
      await working(ada.id, m.id, "done");
    }
    const bodies = Object.fromEntries(
      (await f.db.select().from(messages)).map((m) => [(m.meta as { bodyCode?: string }).bodyCode, m.body]),
    );
    expect(bodies.autonomy_digest).toBe(
      "2 alertas pareciam conhecidos ou inofensivos, então não trabalhei neles:\n• Fila lenta (1) ×2",
    );
    expect(bodies.autonomy_loop).toStartWith("Parei de trabalhar nisso por conta própria. Voltou 3 vezes em um dia");
  });

  test("an agent at its cap of unrequested work looks again later", async () => {
    f = await setup();
    const ada = await agentOf("Ada", "ada", { maxUnrequested: 1 });
    const first = await alert(f.agent.id, "Deploy falhou no job build-web");
    expect((await brakeWakes({ db: f.db, judge: fakeJudge(0) }, first, [ada.id])).wake).toEqual([ada.id]);
    await working(ada.id, first.id);
    const second = await alert(f.agent.id, "Fila de e-mails parada há 20 min");
    expect((await brakeWakes({ db: f.db, judge: fakeJudge(0) }, second, [ada.id])).held.get(ada.id)).toBe("later");
    const [later] = await jobsOf(LATER_JOB);
    expect(later?.payload).toMatchObject({ messageId: second.id, agentId: ada.id, look: 1 });
  });

  test("a run of work nobody asked for parked on a person or an approval holds no room: the next one starts", async () => {
    f = await setup();
    const ada = await agentOf("Ada", "ada", { maxUnrequested: 1 });
    const first = await alert(f.agent.id, "Deploy falhou no job build-web");
    expect((await brakeWakes({ db: f.db, judge: fakeJudge(0) }, first, [ada.id])).wake).toEqual([ada.id]);
    const parked = await working(ada.id, first.id);
    for (const status of ["waiting_input", "waiting_approval"] as const) {
      await f.db.update(agentRuns).set({ status }).where(eq(agentRuns.id, parked.id));
      const next = await alert(f.agent.id, `Fila de e-mails parada (${status})`);
      expect((await brakeWakes({ db: f.db, judge: fakeJudge(0) }, next, [ada.id])).wake).toEqual([ada.id]);
    }
  });

  test("parked runs of work nobody asked for still meet a ceiling: a burst of items can't each open a card", async () => {
    f = await setup();
    const ada = await agentOf("Ada", "ada", { maxUnrequested: 1 });
    const items = [
      "Deploy falhou",
      "Fila de e-mails parada",
      "Disco cheio",
      "Certificado expirando",
      "Backup atrasado",
    ];
    expect(items).toHaveLength(UNREQUESTED_OPEN_PER_SLOT);
    for (const body of items) {
      const item = await alert(f.agent.id, body);
      expect((await brakeWakes({ db: f.db, judge: fakeJudge(0) }, item, [ada.id])).wake).toEqual([ada.id]);
      const run = await working(ada.id, item.id);
      await f.db.update(agentRuns).set({ status: "waiting_approval" }).where(eq(agentRuns.id, run.id));
    }
    const next = await alert(f.agent.id, "Webhook de pagamentos falhando");
    expect((await brakeWakes({ db: f.db, judge: fakeJudge(0) }, next, [ada.id])).held.get(ada.id)).toBe("later");
  });

  test("work an agent handed on on purpose is never set aside as noise", async () => {
    f = await setup();
    const ada = await agentOf("Ada", "ada");
    const note = await alert(f.agent.id, "Sentry: ResizeObserver loop limit exceeded, veja se é o mesmo do checkout");
    const out = await brakeWakes({ db: f.db, judge: fakeJudge(0.9) }, note, [ada.id], { triage: false });
    expect(out.wake).toEqual([ada.id]);
    expect(await signalsOf("digest")).toHaveLength(0);
  });

  test("work held only for room is never digested as noise: past the hour it looks slower, after a day it starts", async () => {
    f = await setup();
    const ada = await agentOf("Ada", "ada", { maxUnrequested: 1 });
    const first = await alert(f.agent.id, "Deploy falhou no job build-web");
    await brakeWakes({ db: f.db, judge: fakeJudge(0) }, first, [ada.id]);
    await working(ada.id, first.id);
    const outage = await alert(f.agent.id, "Checkout fora do ar para todos os clientes");
    const at = (look: number) => brakeWakes({ db: f.db, judge: null }, outage, [ada.id], { look });
    expect((await at(LATER_LOOKS)).held.get(ada.id)).toBe("later");
    const slow = (await jobsOf(LATER_JOB)).find((j) => j.payload.look === LATER_LOOKS + 1);
    expect(slow?.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 10 * 60_000);
    expect((await at(LATER_MAX_LOOKS)).wake).toEqual([ada.id]);
    expect(await signalsOf("digest")).toHaveLength(0);
  });

  test("only alerts count as items: hand-offs and recurring reports with a dashboard link never link or stop", async () => {
    f = await setup();
    const ada = await agentOf("Ada", "ada");
    expect(signatureOf("@bob pode revisar?")?.alert).toBe(false);
    // Its title is posted for people to read: a long one is cut at a word, and says so.
    expect(signatureOf(`TypeError: ${"undefined ".repeat(40)}`)?.title).toMatch(/ undefined…$/);
    expect(signatureOf("Relatório de vendas — 14h: https://dash.example.com")?.alert).toBe(false);
    expect(signatureOf("Novo erro https://sentry.example.com/issues/42/")?.alert).toBe(true);
    expect(signatureOf("TypeError: x is undefined")?.alert).toBe(true);
    expect(signatureOf("Build travou no passo de testes")?.alert).toBe(true);
    expect(signatureOf("O build destravou sozinho")?.alert).toBe(false);
    expect(signatureOf("Unfreeze done: the release branch is open")?.alert).toBe(false);
    expect(signatureOf("An exceptional week for signups")?.alert).toBe(false);
    for (let i = 0; i < LOOP_MAX + 2; i++) {
      const m = await alert(f.agent.id, `@ada Relatório de vendas — ${8 + i}h: https://dash.example.com`);
      expect((await brakeWakes({ db: f.db, judge: fakeJudge(0) }, m, [ada.id])).wake).toEqual([ada.id]);
      // Still working on the first one: a new report is no duplicate of it.
      await working(ada.id, m.id, i === 0 ? "running" : "done");
    }
    expect(await signalsOf("loop")).toEqual([]);
    expect(await signalsOf("linked")).toEqual([]);
  });

  test("what one agent hands another never links or stops, whatever it links or says", async () => {
    f = await setup();
    const ada = await agentOf("Ada", "ada", { maxUnrequested: 5 });
    const said = [
      "@ada review this again, please: https://git.example.com/acme/shop/pull/42",
      "@ada the build failed on the tests step, take it from here",
    ];
    for (const body of said) {
      for (let i = 0; i < LOOP_MAX + 2; i++) {
        // The agent's own work, nobody behind it: each hand-off comes from a run of its own.
        const own = await alert(f.agent.id, "Checking the open reviews.");
        const from = await working(f.agent.id, own.id, "done");
        // Both ways it hands work on: a mention, and `tell_agent`, which skips the triage.
        for (const triage of [true, false]) {
          const m = await alert(f.agent.id, body, from.id);
          expect((await brakeWakes({ db: f.db, judge: fakeJudge(0) }, m, [ada.id], { triage })).held.size).toBe(0);
          // The first is still being worked on: the next one is no duplicate of it.
          await working(ada.id, m.id, i === 0 && triage ? "running" : "done");
        }
      }
    }
    expect(await signalsOf("loop")).toEqual([]);
    expect(await signalsOf("linked")).toEqual([]);
  });

  test("a routine's repeats still stop, said by itself or by the agent its report wakes; hand-offs are no tries", async () => {
    f = await setup();
    const ada = await agentOf("Ada", "ada");
    const body = "@ada TypeError in checkout https://errors.example.com/issues/42/";
    for (let i = 0; i < LOOP_MAX; i++) {
      const own = await alert(f.agent.id, "Checking the open errors.");
      const m = await alert(f.agent.id, body, (await working(f.agent.id, own.id, "done")).id);
      expect((await brakeWakes({ db: f.db, judge: fakeJudge(0) }, m, [ada.id])).held.size).toBe(0);
      await working(ada.id, m.id, "done");
    }
    const monitor = await routineSource(f.agent.id);
    const wokenByReport = async () => {
      const report = await insertMessage(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
        body: "The error is back.",
        meta: { notice: { kind: "routine_handoff", text: "The error is back.", refs: { runId: monitor } } },
      });
      return (await working(f.agent.id, report.id, "done")).id;
    };
    for (let i = 0; i <= LOOP_MAX; i++) {
      const m = await alert(f.agent.id, body, i % 2 === 0 ? monitor : await wokenByReport());
      const { held } = await brakeWakes({ db: f.db, judge: fakeJudge(0) }, m, [ada.id], { triage: false });
      expect(held.get(ada.id)).toBe(i < LOOP_MAX ? undefined : "loop");
      if (held.size === 0) await working(ada.id, m.id, "done");
    }
    expect(await signalsOf("loop")).toHaveLength(1);
  });

  test("a run its own follow-up woke hands work on as any other; the agent's cap still holds it", async () => {
    f = await setup();
    const ada = await agentOf("Ada", "ada", { maxUnrequested: 1 });
    const handOn = async () => {
      const wake = await insertMessage(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
        body: "Check the build.",
        meta: { notice: { kind: "follow_up", text: "Check the build.", refs: { wake: "1" } } },
      });
      const from = await working(f.agent.id, wake.id, "done");
      const m = await alert(f.agent.id, "@ada review this: https://git.example.com/acme/shop/pull/42", from.id);
      return { m, ...(await brakeWakes({ db: f.db, judge: fakeJudge(0) }, m, [ada.id], { triage: false })) };
    };
    for (let i = 0; i < LOOP_MAX + 2; i++) {
      const { m, held } = await handOn();
      expect(held.size).toBe(0);
      await working(ada.id, m.id, i === LOOP_MAX + 1 ? "running" : "done");
    }
    // One at work already, all its cap allows: the next waits, whoever sent it.
    expect((await handOn()).held.get(ada.id)).toBe("later");
    expect(await signalsOf("loop")).toEqual([]);
    expect(await signalsOf("linked")).toEqual([]);
  });

  test("signatures: the same issue link or the same line without its numbers", () => {
    const a = signatureOf("Sentry: TypeError x https://sentry.example.com/issues/42/?ref=a");
    const b = signatureOf("TypeError x again https://sentry.example.com/issues/42");
    expect(a?.key).toBe(b?.key);
    expect(signatureOf("Timeout after 3012ms in job 99")?.key).toBe(signatureOf("Timeout after 15ms in job 7")?.key);
    expect(signatureOf("@ada fix it")?.title).not.toContain("@");
  });
});

describe("who an agent may call (§8)", () => {
  test("its list, nobody, or only its own project", async () => {
    f = await setup();
    const ada = await agentOf("Ada", "ada", { project: "app-mobile" });
    const kai = await agentOf("Kai", "kai", { project: "site" });
    const rio = await agentOf("Rio", "rio");
    const caller = await agentOf("Theo", "theo", { project: "app-mobile" });
    expect(await callableAgents(f.db, f.org.id, caller.id, [ada.id, kai.id, rio.id])).toEqual(
      new Set([ada.id, rio.id]),
    );
    await f.db
      .update(schema.agents)
      .set({ autonomyBrakes: { callAgents: "some", callAgentIds: [kai.id], otherProjects: true } })
      .where(eq(schema.agents.id, caller.id));
    expect(await callableAgents(f.db, f.org.id, caller.id, [ada.id, kai.id])).toEqual(new Set([kai.id]));
    const team = (await f.db.select().from(schema.agents)).map((a) => ({ ...a, groupName: null }));
    const listed = teammatesFor(team, caller.id, f.owner.id, new Set(), await speakerFor(f.db, f.org.id, f.owner.id));
    expect(listed.map((a) => a.handle)).toEqual(["kai"]);
  });

  test("an agent's mention of an agent it may not call wakes nobody and tells it why", async () => {
    // The mention needs Ada: without the setting it would wake her.
    f = await setup({ judge: (kind) => (kind === "mention_needs_nothing" ? 0 : undefined) });
    const ada = await agentOf("Ada", "ada");
    await f.db
      .update(schema.agents)
      .set({ autonomyBrakes: { callAgents: "none" } })
      .where(eq(schema.agents.id, f.agent.id));
    const asked = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev revisa o PR",
    });
    const [run] = await f.db.select().from(agentRuns).where(eq(agentRuns.triggerMessageId, asked.id));
    if (!run) throw new Error("no run");
    const mention = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: asked.id,
      author: { type: "agent", agentId: f.agent.id, runId: run.id, hop: 1 },
      body: "@ada pode olhar o outro repositório?",
    });
    await f.handlers["message.posted"]?.(
      { orgId: f.org.id, payload: { messageId: mention.id } } as unknown as OutboxJob,
      {
        finalAttempt: false,
      },
    );
    expect((await f.db.select().from(agentRuns)).filter((r) => r.agentId === ada.id)).toEqual([]);
    const told = (await f.db.select().from(messages)).filter(
      (m) => (m.meta as { notice?: { kind?: string } }).notice?.kind === "wake_skipped",
    );
    expect(told.map((m) => m.body)).toEqual([expect.stringContaining("call ada")]);
    expect(told[0]?.meta).toMatchObject({ notice: { refs: { agentHandles: "ada", reason: "callable" } } });
  });

  test("only the settings people set are stored, normalized: the rest follows the defaults", async () => {
    f = await setup();
    const saved = await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, {
      autonomyBrakes: { maxUnrequested: 99, callAgents: "none" },
    });
    // A default that changes later still reaches this agent.
    expect(saved.autonomyBrakes).toEqual({ maxUnrequested: 20, callAgents: "none" });
    expect(autonomySettings(saved.autonomyBrakes)).toMatchObject({
      maxUnrequested: 20,
      callAgents: "none",
      costly: "go",
    });
    const again = await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { autonomyBrakes: { costly: "ask" } });
    expect(autonomySettings(again.autonomyBrakes)).toMatchObject({
      maxUnrequested: 20,
      callAgents: "none",
      costly: "ask",
    });
  });

  test("brakes given at creation are stored as on an edit; only who manages agents sets them", async () => {
    f = await setup();
    const defaults = { model: f.agent.model };
    const made = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      {
        name: "Bia",
        handle: "bia",
        autonomyBrakes: { maxUnrequested: 99, callAgents: "some", callAgentIds: [f.agent.id] },
      },
      defaults,
    );
    expect(made.autonomyBrakes).toEqual({ maxUnrequested: 20, callAgents: "some", callAgentIds: [f.agent.id] });
    const member = await addMember(f.db, f.org.id, "member", "Caio");
    const makers = await createRole(f.db, f.owner.id, f.org.id, { name: "Makers", permissions: ["create_agents"] });
    await setMemberRoles(f.db, f.owner.id, f.org.id, member.id, [makers.id]);
    // Who may create agents may not, by that alone, choose whom they may call.
    await expect(
      createAgent(
        f.db,
        member.id,
        f.org.id,
        { name: "Edu", handle: "edu", autonomyBrakes: { callAgents: "none" } },
        defaults,
      ),
    ).rejects.toThrow(/brakes/);
    const edu = await createAgent(f.db, member.id, f.org.id, { name: "Edu", handle: "edu" }, defaults);
    expect(edu.autonomyBrakes).toEqual({});
  });
});
