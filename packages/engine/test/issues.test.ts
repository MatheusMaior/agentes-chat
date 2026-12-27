import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { type ModelRequest, systemText } from "@agenteschat/providers";
import {
  addChannelMember,
  addRunStep,
  askAgentToImplement,
  buildRunContext,
  commentIssue,
  countIdleIssues,
  createAgent,
  createAgentRuns,
  createChannel,
  createIssue,
  createIssueProject,
  createIssueToolSource,
  createToolGateway,
  drainOutbox,
  ensureHomeBoard,
  executeRun,
  ForbiddenError,
  getIssue,
  grantScopes,
  insertMessage,
  issueFromMessage,
  issueWorkBrief,
  listIssueActivity,
  listIssues,
  NEW_AGENT_DEFAULTS,
  NotFoundError,
  openPersonAgentDm,
  openTaskConversation,
  postPersonMessage,
  type RoutineBrief,
  searchVisible,
  setCriterion,
  settleLinkedPull,
  setWorkIssueState,
  type ToolContext,
  transitionRun,
  updateIssue,
  ValidationError,
  type WorkActor,
} from "../src";
import { openRoutineRoom } from "../src/routine-room";
import { addMember, type Fixture, insertRuns, setup } from "./fixtures";
import { runContext } from "./mail-fixtures";

let f: Fixture;
afterEach(async () => {
  // Some tests don't set up a database: close each one once.
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const person = (userId: string) => ({ type: "person" as const, userId });
const ISSUES = ["issues:read", "issues:write"].map((scope) => ({ connectionId: null, scope }));

describe("issues", () => {
  test("numbers per org, criteria, activity for every change, comments, search", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const ana = person(f.owner.id);
    const first = await createIssue(deps, ana, f.org.id, {
      title: "Login quebra no Safari",
      description: "Ao clicar em entrar, nada acontece.",
      criteria: ["Funciona no Safari 17", "Teste automatizado"],
      priority: "high",
      dueDate: "2026-10-20",
      labels: ["Bug", "bug", " web "],
    });
    const second = await createIssue(deps, ana, f.org.id, { title: "Outra" });
    expect([first.number, second.number]).toEqual([1, 2]);
    expect(first).toMatchObject({ status: "todo", priority: "high", labels: ["bug", "web"], dueDate: "2026-10-20" });
    expect(first.criteria.map((c) => [c.text, c.done])).toEqual([
      ["Funciona no Safari 17", false],
      ["Teste automatizado", false],
    ]);
    await expect(createIssue(deps, ana, f.org.id, { title: "x", dueDate: "20/10/2026" })).rejects.toBeInstanceOf(
      ValidationError,
    );

    await updateIssue(deps, ana, f.org.id, first.id, {
      status: "in_review",
      assignees: [{ type: "agent", id: f.agent.id }],
    });
    const checked = await setCriterion(deps, ana, f.org.id, first.id, first.criteria[0]?.id ?? "", true);
    expect(checked.criteria[0]?.done).toBe(true);
    await commentIssue(deps, ana, f.org.id, first.id, "Reproduzi no iPhone também.");
    const activity = await listIssueActivity(f.db, ana, f.org.id, first.id);
    expect(activity.map((a) => a.event ?? a.kind)).toEqual([
      "created",
      "status_changed",
      "assigned",
      "criterion_checked",
    ]);
    // The comment is a reply in the task's conversation (ADR 0145), not an activity row.
    expect((await getIssue(f.db, ana, f.org.id, { id: first.id })).conversation?.count).toBe(1);
    expect(activity[1]?.text).toBe("changed the status to In review");
    expect(activity[1]).toMatchObject({ textCode: "status_changed", textParams: { status: "in_review" } });

    expect((await listIssues(f.db, ana, f.org.id, { q: "safari" })).map((i) => i.number)).toEqual([1]);
    expect((await listIssues(f.db, ana, f.org.id, { q: "#2" })).map((i) => i.number)).toEqual([2]);
    expect((await getIssue(f.db, ana, f.org.id, { number: 1 })).assignees).toEqual([{ type: "agent", id: f.agent.id }]);

    await drainOutbox(f.db, f.handlers);
    const hits = await searchVisible(f.context, {
      orgId: f.org.id,
      text: "Safari",
      visibleChannelIds: [f.general.id],
      kinds: ["issue"],
    });
    expect(hits.map((h) => h.sourceId)).toContain(first.id);
  });

  test("title, description and criteria edited in place: a kept criterion keeps its check", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const ana = person(f.owner.id);
    const issue = await createIssue(deps, ana, f.org.id, {
      title: "Botão some no iPhone",
      criteria: ["Aparece com o teclado", "Funciona no SE", "Nada muda no Android"],
    });
    const [keep, drop, rename] = issue.criteria;
    await setCriterion(deps, ana, f.org.id, issue.id, keep?.id ?? "", true);
    const edited = await updateIssue(deps, ana, f.org.id, issue.id, {
      title: "Botão Pagar some no iPhone SE",
      description: "O teclado cobre o botão.",
      criteria: [
        { id: keep?.id, text: "Aparece com o teclado" },
        { id: rename?.id, text: "Nada muda no Android nem na web" },
        { text: "  Testado no iPhone 15  " },
        { text: "   " },
      ],
    });
    expect(edited.title).toBe("Botão Pagar some no iPhone SE");
    expect(edited.description).toBe("O teclado cobre o botão.");
    expect(edited.criteria.map((c) => [c.text, c.done])).toEqual([
      ["Aparece com o teclado", true],
      ["Nada muda no Android nem na web", false],
      ["Testado no iPhone 15", false],
    ]);
    expect(edited.criteria[0]?.id).toBe(keep?.id ?? "");
    expect(edited.criteria[1]?.id).toBe(rename?.id ?? "");
    expect(edited.criteria.some((c) => c.id === drop?.id)).toBe(false);
    // The same list again changes nothing and logs nothing.
    await updateIssue(deps, ana, f.org.id, issue.id, {
      criteria: edited.criteria.map((c) => ({ id: c.id, text: c.text })),
    });
    const activity = await listIssueActivity(f.db, ana, f.org.id, issue.id);
    expect(activity.map((a) => a.event)).toEqual([
      "created",
      "criterion_checked",
      "renamed",
      "description_changed",
      "criteria_changed",
    ]);
    expect(activity.at(-1)).toMatchObject({ text: "edited the acceptance criteria", textCode: "criteria_changed" });
  });

  test('"Transformar em issue" keeps the visibility of a private channel', async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const secret = await createChannel(f.db, f.owner.id, f.org.id, { name: "secret", visibility: "private" });
    const message = await postPersonMessage(deps, f.owner.id, f.org.id, secret.id, {
      body: "Bug no pagamento\nDetalhes",
    });
    const issue = await issueFromMessage(deps, f.owner.id, f.org.id, message.id);
    expect(issue).toMatchObject({ title: "Bug no pagamento", channelId: secret.id });
    expect(issue.source).toEqual({ type: "message", channelId: secret.id, messageId: message.id });
    await expect(getIssue(f.db, person(bia.id), f.org.id, { id: issue.id })).rejects.toBeInstanceOf(NotFoundError);
    expect(await listIssues(f.db, person(bia.id), f.org.id)).toEqual([]);

    const open = await postPersonMessage(deps, f.owner.id, f.org.id, f.general.id, { body: "Melhorar o onboarding" });
    const fromGeneral = await issueFromMessage(deps, f.owner.id, f.org.id, open.id, { title: "Onboarding" });
    expect(fromGeneral.channelId).toBeNull(); // public origin: the whole org sees it
    expect((await listIssues(f.db, person(bia.id), f.org.id)).map((i) => i.id)).toEqual([fromGeneral.id]);
  });

  test("asking an agent to implement: work in the task's conversation, instructions only in the run's context", async () => {
    let step = 0;
    let system = "";
    f = await setup({
      issueTools: true,
      reply: (req: ModelRequest) => {
        step++;
        system = JSON.stringify(req.system);
        if (step === 1 && system.includes("# Your task: issue #1")) {
          return {
            chunks: [],
            toolUses: [{ name: "comment_issue", input: { issue: "#1", text: "Comecei: reproduzi o bug." } }],
          };
        }
        return { chunks: ["Corrigido no PR #7."] };
      },
    });
    await grantScopes(f.db, f.org.id, f.agent.id, ISSUES);
    const deps = { db: f.db, pubsub: f.pubsub };
    const issue = await createIssue(deps, person(f.owner.id), f.org.id, {
      title: "Login quebra",
      description: "Safari não entra.",
      criteria: ["Funciona no Safari"],
    });
    const asked = await askAgentToImplement(deps, f.owner.id, f.org.id, issue.id, f.agent.id);
    expect(asked.assignees).toEqual([{ type: "agent", id: f.agent.id }]);

    // The task's conversation: its root and the start inside its thread; nothing in #general or a DM.
    const at = asked.conversation;
    if (!at) throw new Error("no conversation");
    const all = await f.db.select().from(schema.messages);
    expect(all.every((m) => m.channelId === at.channelId)).toBe(true);
    const root = all.find((m) => m.id === at.rootId);
    expect(root?.meta).toMatchObject({ taskConversation: { issueId: issue.id, number: 1, title: "Login quebra" } });
    const start = all.find((m) => m.threadId === root?.id && m.authorType === "person");
    expect(start?.meta).toMatchObject({ issueId: issue.id, bodyCode: "issue_work_start" });
    for (const m of [root, start]) {
      expect(m?.body).not.toContain(issue.id);
      expect(m?.body).not.toContain("comment_issue");
      expect(m?.body).not.toContain("Safari não entra");
    }
    const [run] = await f.db.select().from(schema.agentRuns);
    expect(run).toMatchObject({ channelId: at.channelId, threadRootId: root?.id, triggerMessageId: start?.id });

    await drainOutbox(f.db, f.handlers);
    // The run read its task from the issue (description, criteria, where it works).
    expect(system).toContain("Safari não entra.");
    expect(system).toContain("1. [ ] Funciona no Safari");
    expect(system).toContain("the task's own conversation");
    // Progress (`comment_issue`) and the reply are both replies in the conversation, once each.
    const replies = (await f.db.select().from(schema.messages)).filter((m) => m.authorType === "agent");
    expect(replies.map((m) => [m.channelId, m.threadId, m.body])).toEqual([
      [at.channelId, root?.id ?? "", "Comecei: reproduzi o bug."],
      [at.channelId, root?.id ?? "", "Corrigido no PR #7."],
    ]);
    const activity = await listIssueActivity(f.db, person(f.owner.id), f.org.id, issue.id);
    expect(activity.filter((a) => a.kind === "comment")).toEqual([]);
    const askedEvent = activity.find((a) => a.event === "agent_asked");
    expect(askedEvent?.textParams).toMatchObject({ threadId: root?.id });
  });

  test("asking to implement an issue from a channel message: one line there, a private issue still works", async () => {
    let system = "";
    let step = 0;
    f = await setup({
      issueTools: true,
      reply: (req: ModelRequest) => {
        step++;
        system = JSON.stringify(req.system);
        if (step === 1)
          return { chunks: [], toolUses: [{ name: "comment_issue", input: { issue: "#1", text: "Vou olhar." } }] };
        return { chunks: ["Feito."] };
      },
    });
    await grantScopes(f.db, f.org.id, f.agent.id, ISSUES);
    const deps = { db: f.db, pubsub: f.pubsub };
    // A private channel the agent is not in: the issue keeps its visibility.
    const secret = await createChannel(f.db, f.owner.id, f.org.id, { name: "secreto", visibility: "private" });
    const said = await postPersonMessage(deps, f.owner.id, f.org.id, secret.id, { body: "Checkout quebra" });
    const issue = await issueFromMessage(deps, f.owner.id, f.org.id, said.id);
    expect(issue.channelId).toBe(secret.id);
    await drainOutbox(f.db, f.handlers);
    const before = (await f.db.select().from(schema.messages)).length;
    await askAgentToImplement(deps, f.owner.id, f.org.id, issue.id, f.agent.id);
    const added = (await f.db.select().from(schema.messages)).slice(before);
    const line = added.filter((m) => m.channelId === secret.id);
    expect(line).toHaveLength(1);
    expect(line[0]).toMatchObject({ authorType: "agent", authorAgentId: f.agent.id, threadId: null });
    expect(line[0]?.meta).toMatchObject({ issueTaken: { issueId: issue.id, number: 1 }, bodyCode: "issue_taken" });
    expect(added.filter((m) => m.channelId === f.general.id)).toEqual([]);
    await drainOutbox(f.db, f.handlers);
    // Nobody answered the line; the agent (not in #secreto) still read and commented the issue in its conversation.
    const runs = await f.db.select().from(schema.agentRuns);
    expect(runs).toHaveLength(1);
    expect(system).toContain("# Your task: issue #1");
    // From the task's conversation the agent sees the private issue, so it's among its open tasks there.
    expect(system).toContain("- #1 Checkout quebra (in_progress)");
    const at = (await getIssue(f.db, person(f.owner.id), f.org.id, { id: issue.id })).conversation;
    const replies = (await f.db.select().from(schema.messages))
      .filter((m) => m.authorType === "agent" && m.channelId === at?.channelId)
      .map((m) => m.body);
    expect(replies).toEqual(["Vou olhar.", "Feito."]);
  });

  test("asking to implement a manual issue posts nothing in channels; an agent the person can't talk to refuses", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const issue = await createIssue(deps, person(f.owner.id), f.org.id, { title: "Sem origem" });
    const asked = await askAgentToImplement(deps, f.owner.id, f.org.id, issue.id, f.agent.id);
    const channelsWithMessages = new Set((await f.db.select().from(schema.messages)).map((m) => m.channelId));
    expect([...channelsWithMessages]).toEqual([asked.conversation?.channelId ?? ""]);
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    await f.db
      .update(schema.agents)
      .set({ audienceMode: "owner", ownerUserId: f.owner.id })
      .where(eq(schema.agents.id, f.agent.id));
    await expect(askAgentToImplement(deps, bia.id, f.org.id, issue.id, f.agent.id)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  test("a visible handoff in review replaces a false stall only while it is open", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const actor = person(f.owner.id);
    const create = async (title: string) => {
      const task = await createIssue(deps, actor, f.org.id, { title });
      return updateIssue(deps, actor, f.org.id, task.id, {
        status: "in_progress",
        assignees: [{ type: "agent", id: f.agent.id }],
      });
    };
    const parent = await create("Parent");
    const child = await create("Handoff");
    const other = await addMember(f.db, f.org.id, "member", "other");
    await f.db
      .update(schema.issues)
      .set({ conversationChannelId: f.general.id })
      .where(eq(schema.issues.id, parent.id));
    await f.db.insert(schema.agentWorks).values({
      orgId: f.org.id,
      channelId: f.general.id,
      agentId: f.agent.id,
      issueId: child.id,
      how: "handed",
      status: "done",
      anchorMessageId: Bun.randomUUIDv7(),
      ownThread: true,
      title: "Handoff",
      lastUpdateAt: new Date(),
    });
    const read = (who = actor) => getIssue(f.db, who, f.org.id, { id: parent.id });
    expect((await read()).work?.state).toBe("stalled");
    await f.db
      .update(schema.issues)
      .set({ status: "in_review", restricted: true, audienceUserIds: [f.owner.id] })
      .where(eq(schema.issues.id, child.id));
    expect(await read()).toMatchObject({
      work: null,
      downstream: [{ number: child.number, agentId: f.agent.id, state: "in_review" }],
    });
    expect((await read(person(other.id))).downstream).toBeUndefined();
    // Handed over and being worked on, it counts too.
    await f.db.update(schema.issues).set({ status: "in_progress" }).where(eq(schema.issues.id, child.id));
    await askAgentToImplement(deps, f.owner.id, f.org.id, child.id, f.agent.id);
    expect((await read()).downstream).toMatchObject([{ number: child.number, state: "running" }]);
    await f.db.update(schema.issues).set({ status: "done" }).where(eq(schema.issues.id, child.id));
    expect((await read()).work?.state).toBe("stalled");
    const step = await createIssue(deps, actor, f.org.id, { title: "Step", parentIssueId: parent.id });
    await askAgentToImplement(deps, f.owner.id, f.org.id, step.id, f.agent.id);
    expect((await read()).downstream?.[0]).toMatchObject({ number: step.number, state: "running" });
    // Waiting for an answer it says so, but not paused with every other agent.
    const waits = (transcript: Record<string, unknown>) =>
      f.db
        .update(schema.agentRuns)
        .set({ status: "waiting_input", transcript })
        .where(eq(schema.agentRuns.issueId, step.id));
    await waits({});
    expect((await read()).downstream?.[0]?.state).toBe("waiting_input");
    await waits({ waitingForBrain: { code: "agents_paused" } });
    expect((await read()).downstream?.[0]?.state).toBe("running");
    await askAgentToImplement(deps, f.owner.id, f.org.id, parent.id, f.agent.id);
    expect((await read()).work?.state).toBe("running");
  });

  test("the issue follows the agent's work: in progress when it starts, working while the run lives, stalled after, review with a PR", async () => {
    let step = 0;
    f = await setup({
      issueTools: true,
      reply: (req: ModelRequest) => {
        step++;
        if (step === 1 && JSON.stringify(req.system).includes("# Your task: issue #1"))
          return { chunks: [], toolUses: [{ name: "update_issue", input: { issue: "#1", done_criteria: [1] } }] };
        return { chunks: ["Plano escrito; falta o teste."] };
      },
    });
    await grantScopes(f.db, f.org.id, f.agent.id, ISSUES);
    const deps = { db: f.db, pubsub: f.pubsub };
    const issue = await createIssue(deps, person(f.owner.id), f.org.id, {
      title: "Frete lento",
      criteria: ["Responde em 2 s", "Tem teste"],
    });
    expect(issue.work).toBeNull();

    // Asked: the run is queued, so the agent is working and the status moved by itself.
    const asked = await askAgentToImplement(deps, f.owner.id, f.org.id, issue.id, f.agent.id);
    expect(asked.status).toBe("in_progress");
    expect(asked.work).toMatchObject({ agentId: f.agent.id, state: "running" });
    expect(asked.work?.background).toBeUndefined();
    const runs = await f.db.select().from(schema.agentRuns);
    expect(runs.map((r) => r.issueId)).toEqual([issue.id]);
    // A routine's run on it says so: stopped, that one can't be continued.
    await f.db.update(schema.agentRuns).set({ background: true });
    const routines = await getIssue(f.db, person(f.owner.id), f.org.id, { id: issue.id });
    expect(routines.work).toMatchObject({ state: "running", background: true });
    await f.db.update(schema.agentRuns).set({ background: false });

    // The run ends without a PR: still in progress with the agent, nothing alive → stalled.
    await drainOutbox(f.db, f.handlers);
    const after = await getIssue(f.db, person(f.owner.id), f.org.id, { id: issue.id });
    expect(after.status).toBe("in_progress");
    expect(after.work?.state).toBe("stalled");
    expect(after.work?.steps.map((s) => s.tool)).toEqual(["update_issue"]);
    // The agent checked the first criterion; it remembers who.
    expect(after.criteria.map((c) => [c.done, c.doneBy?.type ?? null])).toEqual([
      [true, "agent"],
      [false, null],
    ]);
    const moved = (await listIssueActivity(f.db, person(f.owner.id), f.org.id, issue.id)).filter(
      (a) => a.event === "status_changed",
    );
    expect(moved.map((a) => [a.textParams?.status, a.auto ?? false])).toEqual([["in_progress", true]]);

    // A linked PR moves it to review on its own; in review, an ended run is not "stalled".
    const reviewed = await updateIssue(deps, person(f.owner.id), f.org.id, issue.id, {
      addPullRequest: { number: 7, url: "https://github.com/acme/app/pull/7" },
    });
    expect(reviewed.status).toBe("in_review");
    expect(reviewed.work).toBeNull();
    const last = (await listIssueActivity(f.db, person(f.owner.id), f.org.id, issue.id)).at(-1);
    expect(last).toMatchObject({ event: "status_changed", auto: true, textParams: { status: "in_review" } });
  });

  test("the agent's steps: a permission check says its command and whether it was refused or waits", async () => {
    f = await setup({ issueTools: true });
    await grantScopes(f.db, f.org.id, f.agent.id, ISSUES);
    const deps = { db: f.db, pubsub: f.pubsub };
    const issue = await createIssue(deps, person(f.owner.id), f.org.id, { title: "Testes lentos" });
    await askAgentToImplement(deps, f.owner.id, f.org.id, issue.id, f.agent.id);
    const [run] = await f.db.select().from(schema.agentRuns);
    if (!run) throw new Error("no run");
    const check = async (input: Record<string, unknown>, answer?: Record<string, unknown>) => {
      const toolUseId = crypto.randomUUID();
      await addRunStep(f.db, run, "tool_call", { toolUseId, name: "permission_prompt", input });
      if (answer)
        await addRunStep(f.db, run, "tool_result", {
          toolUseId,
          name: "permission_prompt",
          isError: false,
          content: JSON.stringify(answer),
        });
    };
    const pending = (id: string) => ({ status: "pending", request_id: id });
    await check(
      { tool_name: "Bash", input: { command: "npm test", description: "Run the unit tests" } },
      {
        behavior: "allow",
      },
    );
    await check(
      { tool_name: "Bash", input: { command: "rm -rf /etc/agentes" } },
      { behavior: "deny", code: "outside" },
    );
    // Waited on a person who said no (asked twice while the card was open): the runner asking again brings the
    // answer, and adds no step.
    await check({ tool_name: "Bash", input: { command: "npm publish" } }, pending("req-1"));
    await check({ tool_name: "Bash", input: { command: "npm publish" } }, pending("req-1"));
    await check({ request_id: "req-1" }, pending("req-1"));
    await check({ request_id: "req-1" }, { behavior: "deny", code: "person" });
    // Waited on a person who said yes.
    await check({ tool_name: "Bash", input: { command: "npm version patch" } }, pending("req-2"));
    await check({ request_id: "req-2" }, { behavior: "allow" });
    // Still waiting.
    await check({ tool_name: "Bash", input: { command: "git -C /w push origin fix" } }, pending("req-3"));
    await check({ request_id: "req-3" }, pending("req-3"));
    const read = await getIssue(f.db, person(f.owner.id), f.org.id, { id: issue.id });
    expect(read.work?.steps.map((s) => [s.detail, s.outcome ?? null])).toEqual([
      ["Run the unit tests", null],
      ["rm /etc/agentes", "refused"],
      ["npm publish", "refused"],
      ["npm publish", "refused"],
      ["npm version patch", null],
      ["git push origin", "waiting"],
    ]);
  });

  test("every run of the assignee in the task's conversation works on it: a reply there, a computer task's end; a run elsewhere doesn't", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const issue = await createIssue(deps, person(f.owner.id), f.org.id, { title: "Frete lento" });
    const at = (await askAgentToImplement(deps, f.owner.id, f.org.id, issue.id, f.agent.id)).conversation;
    await drainOutbox(f.db, f.handlers);
    if (!at) throw new Error("no conversation");
    const dm = { id: at.channelId };
    const root = { id: at.rootId };
    const runOf = async (messageId: string) =>
      (await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, messageId)))[0];
    // Moved back to "to do": the next run in its thread starts the work again.
    await updateIssue(deps, person(f.owner.id), f.org.id, issue.id, { status: "todo" });

    const reply = await postPersonMessage(deps, f.owner.id, f.org.id, dm.id, {
      body: "@dev e aí?",
      threadId: root.id,
    });
    await drainOutbox(f.db, f.handlers);
    expect((await runOf(reply.id))?.issueId).toBe(issue.id);
    expect((await getIssue(f.db, person(f.owner.id), f.org.id, { id: issue.id })).status).toBe("in_progress");

    // A task on its computer ended: the notice lands in that thread and wakes the agent there.
    const notice = await f.db.transaction(async (tx) => {
      const message = await insertMessage(tx, {
        orgId: f.org.id,
        channelId: dm.id,
        threadId: root.id,
        author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
        body: 'Task "Rodar os testes" finished on mac after 2 min.',
        meta: { machineTask: { id: crypto.randomUUID(), title: "Rodar os testes", status: "done" } },
      });
      await createAgentRuns(tx, message, [f.agent.id], "mention");
      return message;
    });
    await drainOutbox(f.db, f.handlers);
    expect((await runOf(notice.id))?.issueId).toBe(issue.id);

    const elsewhere = await postPersonMessage(deps, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
    await drainOutbox(f.db, f.handlers);
    expect(await runOf(elsewhere.id)).toMatchObject({ status: "done", issueId: null });
  });

  test("an issue handed to another agent: a run of the first one in its conversation doesn't hide the new one's work", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const issue = await createIssue(deps, person(f.owner.id), f.org.id, { title: "Frete lento" });
    const at = (await askAgentToImplement(deps, f.owner.id, f.org.id, issue.id, f.agent.id)).conversation;
    await drainOutbox(f.db, f.handlers);
    if (!at) throw new Error("no conversation");
    const dm = { id: at.channelId };
    const root = { id: at.rootId };
    const qa = await createAgent(f.db, f.owner.id, f.org.id, { name: "QA", handle: "qa" }, NEW_AGENT_DEFAULTS);
    // QA's run stays queued, so it is live: only the reply below runs.
    const handed = await askAgentToImplement(deps, f.owner.id, f.org.id, issue.id, qa.id);
    expect(handed.work).toMatchObject({ agentId: qa.id, state: "running" });
    // Dev is taken off it: the task is QA's alone.
    await updateIssue(deps, person(f.owner.id), f.org.id, issue.id, { assignees: [{ type: "agent", id: qa.id }] });

    const reply = await postPersonMessage(deps, f.owner.id, f.org.id, dm.id, { body: "@dev e aí?", threadId: root.id });
    const runOf = async () =>
      (await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, reply.id)))[0];
    await executeRun(f.jobDeps, (await runOf())?.id ?? "", { finalAttempt: true });
    expect(await runOf()).toMatchObject({ agentId: f.agent.id, status: "done", issueId: null });
    const work = (await getIssue(f.db, person(f.owner.id), f.org.id, { id: issue.id })).work;
    expect(work).toMatchObject({ agentId: qa.id, state: "running", runId: handed.work?.runId });
  });

  test("a run's context lists the agent's open tasks, latest activity first; not closed, others' or hidden ones; none for a routine", async () => {
    f = await setup({ issueTools: true });
    const deps = { db: f.db, pubsub: f.pubsub };
    let asked = "";
    const ask = async (body: string) => {
      asked = (await postPersonMessage(deps, f.owner.id, f.org.id, f.general.id, { body })).id;
      await drainOutbox(f.db, f.handlers);
      return systemText(f.provider.calls.at(-1)?.request.system ?? "");
    };
    expect(await ask("@dev bom dia")).not.toContain("# Your open tasks");

    const mine: WorkActor = { type: "agent", id: f.agent.id };
    const make = (title: string, assignee: WorkActor, criteria: string[] = []) =>
      createIssue(deps, person(f.owner.id), f.org.id, { title, assignees: [assignee], criteria });
    const older = await make("Frete lento", mine, ["Responde em 2 s", "Tem teste"]);
    const newer = await make("Login quebra", mine);
    for (const [title, status] of [
      ["Já feito", "done"],
      ["Desistimos", "canceled"],
    ] as const) {
      await updateIssue(deps, person(f.owner.id), f.org.id, (await make(title, mine)).id, { status });
    }
    const qa = await createAgent(f.db, f.owner.id, f.org.id, { name: "QA", handle: "qa" }, NEW_AGENT_DEFAULTS);
    await make("Do QA", { type: "agent", id: qa.id });
    // From a private channel the agent isn't in: it keeps that channel's visibility.
    const secret = await createChannel(f.db, f.owner.id, f.org.id, { name: "secreto", visibility: "private" });
    const said = await postPersonMessage(deps, f.owner.id, f.org.id, secret.id, { body: "Cofre aberto" });
    const hidden = await issueFromMessage(deps, f.owner.id, f.org.id, said.id);
    await updateIssue(deps, person(f.owner.id), f.org.id, hidden.id, { assignees: [mine] });
    await updateIssue(deps, person(f.owner.id), f.org.id, older.id, { status: "in_progress" });
    await setCriterion(deps, person(f.owner.id), f.org.id, older.id, older.criteria[0]?.id ?? "", true);
    const at = (id: string, minutesAgo: number) =>
      f.db
        .update(schema.issues)
        .set({ updatedAt: new Date(Date.now() - minutesAgo * 60_000) })
        .where(eq(schema.issues.id, id));
    await at(older.id, 5);
    await at(newer.id, 1);

    const listed =
      "# Your open tasks\nIssues assigned to you, latest activity first:\n- #2 Login quebra (todo)\n- #1 Frete lento (in_progress, criteria 1/2)";
    // Reading issues only, like every new agent: the list, and nothing about tools it doesn't have.
    const reading = await ask("@dev e agora?");
    expect(reading).toContain(listed);
    expect(reading).not.toContain("keep that task updated");
    for (const title of ["Já feito", "Desistimos", "Do QA", "Cofre aberto"]) expect(reading).not.toContain(title);
    await grantScopes(f.db, f.org.id, f.agent.id, ISSUES);
    expect(await ask("@dev e agora?")).toContain(
      `${listed}\nWhen what you're doing belongs to one of them, keep that task updated as you go: a short progress comment (\`comment_issue\`) and each criterion as you meet it (\`update_issue\`); its status moves on its own.`,
    );
    // A routine's run keeps to its own task.
    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, asked));
    if (!run) throw new Error("no run");
    const routine = await buildRunContext(f.db, run, f.agent, { maxMessages: 30, routine: true });
    expect(systemText(routine.system)).not.toContain("# Your open tasks");
  });

  test("a comment can carry the author's Drive files; they link to the issue; someone else's can't be attached", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const issue = await createIssue(deps, person(f.owner.id), f.org.id, { title: "Tela quebra no Safari" });
    const file = async (by: string, title: string) => {
      const [row] = await f.db
        .insert(schema.artifacts)
        .values({
          orgId: f.org.id,
          kind: "file",
          title,
          // A Drive file is made shared with everyone (ADR 0157, amendment 2026-11-17).
          share: "everyone",
          createdByType: "person",
          createdById: by,
          updatedByType: "person",
          updatedById: by,
        })
        .returning();
      return row?.id ?? "";
    };
    const mine = await file(f.owner.id, "print.png");
    const comment = await commentIssue(deps, person(f.owner.id), f.org.id, issue.id, "", { attachmentIds: [mine] });
    expect(comment.attachments).toEqual([{ id: mine, title: "print.png" }]);
    expect((await getIssue(f.db, person(f.owner.id), f.org.id, { id: issue.id })).artifacts.map((a) => a.id)).toEqual([
      mine,
    ]);
    const other = await addMember(f.db, f.org.id, "member", "Ana");
    const theirs = await file(other.id, "deles.pdf");
    await expect(
      commentIssue(deps, person(f.owner.id), f.org.id, issue.id, "olha", { attachmentIds: [theirs] }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  test("a new issue can carry the author's Drive files: linked, on the created event and in the agent's brief", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const file = async (by: string, title: string) => {
      const [row] = await f.db
        .insert(schema.artifacts)
        .values({
          orgId: f.org.id,
          kind: "file",
          title,
          // A Drive file is made shared with everyone (ADR 0157, amendment 2026-11-17).
          share: "everyone",
          createdByType: "person",
          createdById: by,
          updatedByType: "person",
          updatedById: by,
        })
        .returning();
      return row?.id ?? "";
    };
    const shot = await file(f.owner.id, "print-checkout.png");
    const log = await file(f.owner.id, "log-pagamento.txt");
    const issue = await createIssue(deps, person(f.owner.id), f.org.id, {
      title: "Botão de pagar some no celular",
      attachmentIds: [shot, log],
    });
    expect(issue.artifacts.map((a) => a.id)).toEqual([shot, log]);
    const created = (await listIssueActivity(f.db, person(f.owner.id), f.org.id, issue.id)).find(
      (a) => a.event === "created",
    );
    expect(created?.attachments).toEqual([
      { id: shot, title: "print-checkout.png" },
      { id: log, title: "log-pagamento.txt" },
    ]);
    const brief = await issueWorkBrief(f.db, f.org.id, issue.id);
    expect(brief).toContain("## Files attached to the issue");
    expect(brief).toContain(`- print-checkout.png (artifact ${shot})`);
    // Someone else's file can't ride along on a new issue either.
    const other = await addMember(f.db, f.org.id, "member", "Ana");
    const theirs = await file(other.id, "deles.pdf");
    await expect(
      createIssue(deps, person(f.owner.id), f.org.id, { title: "Outra", attachmentIds: [theirs] }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  test("update_issue and create_issue set the assignees: me, a handle, an empty list; an unknown name fails", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const ctx = {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: crypto.randomUUID(),
      channelId: f.general.id,
      threadRootId: crypto.randomUUID(),
      triggerMessageId: crypto.randomUUID(),
    };
    const tools = await createIssueToolSource(f.artifactDeps).tools(ctx);
    const run = (name: string, input: Record<string, unknown>) => {
      const tool = tools.find((t) => t.name === name);
      if (!tool) throw new Error(`no ${name}`);
      return tool.execute(input, ctx);
    };
    const issue = await createIssue(deps, person(f.owner.id), f.org.id, {
      title: "N+1 no offline-map",
      assignees: [{ type: "person", id: f.owner.id }],
    });
    const mine = await run("update_issue", { issue: `#${issue.number}`, assignees: ["me"] });
    expect(mine.isError).toBeUndefined();
    // The agent reads who it is, not an id.
    expect(mine.content).toContain("(assignee: @dev (you))");
    expect((await getIssue(f.db, person(f.owner.id), f.org.id, { id: issue.id })).assignees).toEqual([
      { type: "agent", id: f.agent.id },
    ]);
    await run("update_issue", { issue: issue.id, assignees: [] });
    expect((await getIssue(f.db, person(f.owner.id), f.org.id, { id: issue.id })).assignees).toEqual([]);
    // A task that isn't there, or not one it may see, reads the same: how to find one.
    for (const ref of ["#9999", crypto.randomUUID(), "o do cache"]) {
      const gone = await run("list_issues", { issue: ref });
      expect(gone.isError).toBe(true);
      expect(gone.content).toContain(`no task "${ref}" that you can see here`);
    }
    const failed = await run("update_issue", { issue: issue.id, assignees: ["@nobody"] });
    expect(failed.isError).toBe(true);
    expect(failed.content).toContain("Nobody called");

    const created = await run("create_issue", { title: "Contar o rate limit uma vez", assignees: ["@dev"] });
    const [row] = (await listIssues(f.db, person(f.owner.id), f.org.id, { q: "rate limit" })).filter(
      (i) => i.title === "Contar o rate limit uma vez",
    );
    expect(created.isError).toBeUndefined();
    expect(row?.assignees).toEqual([{ type: "agent", id: f.agent.id }]);
  });

  test("an assignee agent that sets its task back to todo keeps it there; touching it otherwise starts it", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const ctx = {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: crypto.randomUUID(),
      channelId: f.general.id,
      threadRootId: crypto.randomUUID(),
      triggerMessageId: crypto.randomUUID(),
    };
    const tools = await createIssueToolSource(f.artifactDeps).tools(ctx);
    const run = (name: string, input: Record<string, unknown>) => {
      const tool = tools.find((t) => t.name === name);
      if (!tool) throw new Error(`no ${name}`);
      return tool.execute(input, ctx);
    };
    const issue = await createIssue(deps, person(f.owner.id), f.org.id, {
      title: "Trocar o cache de sessões",
      assignees: [{ type: "agent", id: f.agent.id }],
    });
    const status = async () => (await getIssue(f.db, person(f.owner.id), f.org.id, { id: issue.id })).status;
    await run("update_issue", { issue: issue.id, priority: "high" });
    expect(await status()).toBe("in_progress");
    await run("update_issue", { issue: issue.id, status: "todo" });
    expect(await status()).toBe("todo");
  });

  test("assigning a task to another agent says it doesn't start it, and how to hand it the job", async () => {
    f = await setup();
    await createAgent(f.db, f.owner.id, f.org.id, { name: "Bia", handle: "bia" }, { model: "claude-sonnet-5-5" });
    const ctx = {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: crypto.randomUUID(),
      channelId: f.general.id,
      threadRootId: crypto.randomUUID(),
      triggerMessageId: crypto.randomUUID(),
    };
    const tools = await createIssueToolSource(f.artifactDeps).tools(ctx);
    const run = async (name: string, input: Record<string, unknown>) =>
      (await tools.find((t) => t.name === name)?.execute(input, ctx))?.content ?? "";
    const created = await run("create_issue", { title: "Revisar o contrato", assignees: ["@bia"] });
    expect(created).toContain("Assigning doesn't tell @bia or start its work");
    expect(created).toContain("tell_agent");
    const [issue] = await listIssues(f.db, person(f.owner.id), f.org.id, { q: "contrato" });
    const ref = `#${issue?.number}`;
    // The same assignee kept, a change of its own, or the agent itself: nothing to hand over.
    expect(await run("update_issue", { issue: ref, priority: "high" })).not.toContain("tell_agent");
    expect(await run("update_issue", { issue: ref, assignees: ["me"] })).not.toContain("tell_agent");
    expect(await run("update_issue", { issue: ref, assignees: ["@bia"] })).toContain(
      "Assigning doesn't tell @bia or start its work",
    );
    expect(await run("update_issue", { issue: ref, assignees: ["@bia"], status: "in_progress" })).not.toContain(
      "tell_agent",
    );
  });

  test("list_issues shows each due date, so a late-tasks routine reads them from the list", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const ctx = {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: crypto.randomUUID(),
      channelId: f.general.id,
      threadRootId: crypto.randomUUID(),
      triggerMessageId: crypto.randomUUID(),
    };
    await createIssue(deps, person(f.owner.id), f.org.id, { title: "Com prazo", dueDate: "2026-10-20" });
    await createIssue(deps, person(f.owner.id), f.org.id, { title: "Sem prazo" });
    const list = (await createIssueToolSource(f.artifactDeps).tools(ctx)).find((t) => t.name === "list_issues");
    const { content } = (await list?.execute({}, ctx)) ?? { content: "" };
    expect(content).toContain("Com prazo due 2026-10-20 id=");
    expect(content).toMatch(/Sem prazo id=/);
  });

  test("update_issue links only an https pull request; any other address is refused", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const ctx = {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: crypto.randomUUID(),
      channelId: f.general.id,
      threadRootId: crypto.randomUUID(),
      triggerMessageId: crypto.randomUUID(),
    };
    const tools = await createIssueToolSource(f.artifactDeps).tools(ctx);
    const update = tools.find((t) => t.name === "update_issue");
    if (!update) throw new Error("no update_issue");
    const issue = await createIssue(deps, person(f.owner.id), f.org.id, { title: "Corrigir o login" });
    for (const url of ["javascript:alert(1)//pull/3", "data:text/html,x/pull/3", "http://example.com/pull/3"]) {
      const refused = await update.execute({ issue: issue.id, pull_request_url: url, pull_request_number: 3 }, ctx);
      expect(refused.isError).toBe(true);
      expect(refused.content).toContain("https://");
    }
    expect((await getIssue(f.db, person(f.owner.id), f.org.id, { id: issue.id })).pullRequests).toEqual([]);
    const pr = "https://github.com/acme/app/pull/3";
    const linked = await update.execute({ issue: issue.id, pull_request_url: pr }, ctx);
    expect(linked.isError).toBeUndefined();
    expect((await getIssue(f.db, person(f.owner.id), f.org.id, { id: issue.id })).pullRequests).toMatchObject([
      { number: 3, url: pr },
    ]);
    await expect(
      updateIssue(deps, person(f.owner.id), f.org.id, issue.id, {
        addPullRequest: { number: 4, url: "javascript:alert(1)" },
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  /** A task in review with these pull requests linked by the agent, and what a merge or a close of one leaves. */
  async function inReview(numbers: number[], input: { criteria?: string[] } = {}) {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const owner = person(f.owner.id);
    const agent = { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id, runId: crypto.randomUUID() };
    const url = (n: number) => `https://github.com/acme/app/pull/${n}`;
    const task = await createIssue(deps, owner, f.org.id, { title: "Fix the login", ...input });
    for (const n of numbers) {
      await updateIssue(deps, agent, f.org.id, task.id, { addPullRequest: { number: n, url: url(n) } });
    }
    return {
      deps,
      owner,
      agent,
      task,
      url,
      settle: (n: number, state: "merged" | "closed" | "open" = "merged", actor: WorkActor | null = null) =>
        settleLinkedPull(deps, f.org.id, { url: url(n), state }, { actor, login: "octocat" }),
      read: () => getIssue(f.db, owner, f.org.id, { id: task.id }),
      /** The history's rows about merges and the move to done. */
      said: async () =>
        (await listIssueActivity(f.db, owner, f.org.id, task.id)).filter(
          (a) => a.event?.startsWith("pr_merged") || a.textParams?.status === "done",
        ),
    };
  }

  test("a merged pull request closes its task in review once, and the history says who merged it", async () => {
    const { deps, owner, task, settle, read, said } = await inReview([7]);
    expect((await read()).status).toBe("in_review");
    await settle(7, "merged", { type: "person", id: f.owner.id });
    expect(await read()).toMatchObject({ status: "done", pullRequests: [{ number: 7, state: "merged" }] });
    const author = { type: "person", id: f.owner.id };
    expect(await said()).toMatchObject([
      { textCode: "pr_merged", textParams: { number: "7" }, author },
      { textCode: "status_changed", textParams: { status: "done" }, author, auto: true },
    ]);
    expect((await said())[0]?.textParams).not.toHaveProperty("login");

    // The same merge told again leaves a task someone reopened as it is.
    await updateIssue(deps, owner, f.org.id, task.id, { status: "in_review" });
    await settle(7);
    expect((await read()).status).toBe("in_review");
    expect(await said()).toHaveLength(2);
  });

  test("merged by someone who is nobody's here: the history keeps their GitHub name beside who linked it", async () => {
    const { settle, said } = await inReview([7]);
    await settle(7);
    const outside = { author: { type: "agent", id: f.agent.id }, textParams: { login: "octocat" } };
    expect(await said()).toMatchObject([
      { textCode: "pr_merged", text: "merged PR #7 (octocat on GitHub)", ...outside },
      { textCode: "status_changed", ...outside },
    ]);
  });

  test("a merge with a criterion or a sub-task still open leaves the task in review and says why", async () => {
    const { deps, owner, task, settle, read, said } = await inReview([7, 8, 9], { criteria: ["Tests", "Docs"] });
    const step = await createIssue(deps, owner, f.org.id, { title: "Step", parentIssueId: task.id });
    const dropped = await createIssue(deps, owner, f.org.id, { title: "Dropped", parentIssueId: task.id });
    await updateIssue(deps, owner, f.org.id, dropped.id, { status: "canceled" });
    await settle(7);
    for (const c of task.criteria) await setCriterion(deps, owner, f.org.id, task.id, c.id, true);
    await settle(8);
    expect((await read()).status).toBe("in_review");
    expect(await said()).toMatchObject([
      { textCode: "pr_merged_open_criteria", textParams: { number: "7", count: "2", status: "in_review" } },
      { textCode: "pr_merged_open_steps", textParams: { number: "8", count: "1", status: "in_review" } },
    ]);
    await updateIssue(deps, owner, f.org.id, step.id, { status: "done" });
    await settle(9);
    expect((await read()).status).toBe("done");
  });

  test("another open pull request, or work stopped on something, keeps the task in review; a closed one doesn't", async () => {
    const { task, settle, read, said } = await inReview([7, 8, 9, 10]);
    await settle(7);
    expect(await said()).toMatchObject([{ textCode: "pr_merged_open", textParams: { status: "in_review" } }]);
    // Closed without merging: nothing said, and the task never closes for it.
    await settle(8, "closed");
    await settle(9, "closed");
    expect(await said()).toHaveLength(1);
    expect(await read()).toMatchObject({ status: "in_review", pullRequests: [{}, { state: "closed" }, {}, {}] });
    await f.db
      .update(schema.issues)
      .set({ blocked: { reason: "paused", since: new Date().toISOString() } })
      .where(eq(schema.issues.id, task.id));
    await settle(10);
    expect((await said()).at(-1)?.textCode).toBe("pr_merged_open");
    await f.db.update(schema.issues).set({ blocked: null }).where(eq(schema.issues.id, task.id));
    // Closed, opened again and then merged. What GitHub says of a merged one after that came late.
    await settle(9, "open");
    expect((await read()).pullRequests[2]).not.toHaveProperty("state");
    await settle(9);
    expect((await read()).status).toBe("done");
    for (const late of ["closed", "open"] as const) await settle(9, late);
    expect((await read()).pullRequests[2]).toMatchObject({ state: "merged" });
  });

  test("a merge leaves a task that isn't in review where it is, and a link made again keeps that it merged", async () => {
    const { deps, owner, agent, task, url, settle, read, said } = await inReview([7]);
    await updateIssue(deps, owner, f.org.id, task.id, { status: "in_progress" });
    await settle(7);
    expect(await read()).toMatchObject({ status: "in_progress", pullRequests: [{ number: 7, state: "merged" }] });
    // Its history says it, once.
    await settle(7);
    expect((await said()).map((a) => a.textCode)).toEqual(["pr_merged"]);
    await updateIssue(deps, agent, f.org.id, task.id, { addPullRequest: { number: 7, url: url(7) } });
    await updateIssue(deps, agent, f.org.id, task.id, { addPullRequest: { number: 8, url: url(8) } });
    await settle(8);
    expect((await read()).status).toBe("done");
  });

  test("work still going on the task holds it in review at the merge, and closes it when it ends", async () => {
    const { deps, owner, task, settle, read, said } = await inReview([7, 8]);
    const [work] = await f.db
      .insert(schema.agentWorks)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        anchorMessageId: crypto.randomUUID(),
        ownThread: false,
        title: "Fix the login",
        status: "live",
        how: "agent",
        lastUpdateAt: new Date(),
        issueId: task.id,
      })
      .returning();
    if (!work) throw new Error("no work");
    const end = async () => {
      await f.db.update(schema.agentWorks).set({ status: "done" }).where(eq(schema.agentWorks.id, work.id));
      await setWorkIssueState(deps, work, { ended: "done" });
      return (await read()).status;
    };
    // Another pull request is still open when the work ends: it stays, as before any merge.
    await settle(7);
    expect(await end()).toBe("in_review");
    await f.db.update(schema.agentWorks).set({ status: "live" }).where(eq(schema.agentWorks.id, work.id));
    await settle(8);
    await setWorkIssueState(deps, work, { update: "Merged. Now updating the docs." });
    expect((await read()).status).toBe("in_review");
    expect((await said()).map((a) => a.textCode)).toEqual(["pr_merged_open", "pr_merged_open"]);
    expect(await end()).toBe("done");
    expect((await said()).at(-1)).toMatchObject({ textCode: "status_changed", auto: true });
    expect(await said()).toHaveLength(3);
    // Put back in review by a person: more work ending there leaves it to them.
    await updateIssue(deps, owner, f.org.id, task.id, { status: "in_review" });
    expect(await end()).toBe("in_review");
  });

  test("a merge while the agent asked for the task still works on it: the task waits for the rest of that work", async () => {
    const { deps, owner, agent, task, url, settle, read, said } = await inReview([]);
    await askAgentToImplement(deps, f.owner.id, f.org.id, task.id, f.agent.id);
    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.issueId, task.id));
    const runId = run?.id ?? "";
    await transitionRun(f.db, runId, "queued", "running");
    const link = (n: number) =>
      updateIssue(deps, { ...agent, runId }, f.org.id, task.id, { addPullRequest: { number: n, url: url(n) } });
    await link(12);
    await settle(12, "merged", { type: "person", id: f.owner.id });
    expect((await read()).status).toBe("in_review");
    // Its second pull request, from the same run: still open when the run ends.
    await link(13);
    await transitionRun(f.db, runId, "running", "done");
    await drainOutbox(f.db, f.handlers);
    expect((await read()).status).toBe("in_review");
    await settle(13, "merged", { type: "person", id: f.owner.id });
    expect((await read()).status).toBe("done");
    expect((await said()).map((a) => a.textCode)).toEqual(["pr_merged_open", "pr_merged", "status_changed"]);

    // Put back in review by a person: a run that ends there leaves it to them.
    await updateIssue(deps, owner, f.org.id, task.id, { status: "in_review" });
    const [later] = await insertRuns(f, 1);
    const laterId = later?.id ?? "";
    await f.db
      .update(schema.agentRuns)
      .set({ issueId: task.id, status: "running" })
      .where(eq(schema.agentRuns.id, laterId));
    await transitionRun(f.db, laterId, "running", "done");
    await drainOutbox(f.db, f.handlers);
    expect((await read()).status).toBe("in_review");
  });

  test("a run still on the task at the merge closes it when it ends, once; one that failed or was stopped doesn't", async () => {
    const { deps, owner, task, settle, read, said } = await inReview([1, 2, 3, 4]);
    await updateIssue(deps, owner, f.org.id, task.id, { assignees: [{ type: "agent", id: f.agent.id }] });
    const conversation = await openTaskConversation(f.db, person(f.owner.id), f.org.id, task.id);
    const [linked, asked, failed, stopped] = await insertRuns(f, 4);
    if (!linked || !asked || !failed || !stopped) throw new Error("no runs");
    const set = (id: string, values: Partial<typeof schema.agentRuns.$inferInsert>) =>
      f.db.update(schema.agentRuns).set(values).where(eq(schema.agentRuns.id, id));
    for (const r of [linked, failed, stopped]) await set(r.id, { issueId: task.id });
    // Asked in the task's conversation, and not linked to the task until it starts.
    await set(asked.id, { channelId: conversation.channelId });
    const ends = async (id: string, to: "done" | "failed" | "canceled") => {
      if (to !== "canceled") await set(id, { status: "running" });
      await transitionRun(f.db, id, to === "canceled" ? "queued" : "running", to);
      await drainOutbox(f.db, f.handlers);
      return (await read()).status;
    };
    // Each way of being at work holds it.
    await set(linked.id, { status: "waiting_approval" });
    for (const n of [1, 2, 3]) await settle(n);
    await ends(failed.id, "failed");
    await ends(stopped.id, "canceled");
    expect(await ends(linked.id, "done")).toBe("in_review");
    await set(asked.id, { status: "waiting_input" });
    await settle(4);
    expect((await said()).map((a) => a.textCode)).toEqual(Array(4).fill("pr_merged_open"));
    // Started, it is linked to the task.
    await set(asked.id, { issueId: task.id });
    expect(await ends(asked.id, "done")).toBe("done");
    expect((await said()).slice(4)).toMatchObject([
      { textCode: "status_changed", auto: true, author: { type: "agent", id: f.agent.id } },
    ]);

    // Nothing else is left but what failed or was stopped: that ends no work, so the task waits for a person.
    for (const to of ["failed", "canceled"] as const) {
      await f.close();
      const again = await inReview([1]);
      const [run] = await insertRuns(f, 1);
      await f.db.update(schema.agentRuns).set({ issueId: again.task.id });
      await again.settle(1);
      await transitionRun(f.db, run?.id ?? "", "queued", to);
      await drainOutbox(f.db, f.handlers);
      expect((await again.read()).status).toBe("in_review");
    }
  });

  test("work that failed holds the task until a later run on it ends done", async () => {
    const { task, settle, read } = await inReview([1]);
    const since = new Date(Date.now() - 60_000).toISOString();
    await f.db
      .update(schema.issues)
      .set({ blocked: { reason: "failed", since } })
      .where(eq(schema.issues.id, task.id));
    await settle(1);
    expect((await read()).status).toBe("in_review");
    const [run] = await insertRuns(f, 1);
    const id = run?.id ?? "";
    await f.db.update(schema.agentRuns).set({ issueId: task.id, status: "running" }).where(eq(schema.agentRuns.id, id));
    await transitionRun(f.db, id, "running", "done");
    await drainOutbox(f.db, f.handlers);
    expect(await read()).toMatchObject({ status: "done", blocked: null });
  });

  test("an agent the task isn't assigned to, answering in its conversation, doesn't hold it", async () => {
    const { task, settle, read } = await inReview([1]);
    const conversation = await openTaskConversation(f.db, person(f.owner.id), f.org.id, task.id);
    const nova = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Nova", handle: "nova" },
      { model: f.agent.model },
    );
    const [run] = await insertRuns(f, 1);
    await f.db
      .update(schema.agentRuns)
      .set({ agentId: nova.id, channelId: conversation.channelId, status: "running" })
      .where(eq(schema.agentRuns.id, run?.id ?? ""));
    await settle(1);
    expect((await read()).status).toBe("done");
  });

  test("a close and a reopening told out of order leave the pull request as GitHub had it last", async () => {
    const { deps, agent, task, url, read } = await inReview([7]);
    const tell = async (state: "closed" | "open", at?: string) => {
      await settleLinkedPull(deps, f.org.id, { url: url(7), state, at });
      return (await read()).pullRequests[0]?.state;
    };
    // Reopened before its close was heard: that close is older.
    expect(await tell("open", "2026-06-01T10:05:00Z")).toBeUndefined();
    expect(await tell("closed", "2026-06-01T10:00:00Z")).toBeUndefined();
    // Linked again, it still knows.
    await updateIssue(deps, agent, f.org.id, task.id, { addPullRequest: { number: 7, url: url(7) } });
    expect(await tell("closed", "2026-06-01T10:00:00Z")).toBeUndefined();
    expect(await tell("closed", "2026-06-01T10:10:00Z")).toBe("closed");
    expect(await tell("open", "2026-06-01T10:05:00Z")).toBe("closed");
    // Within one second, or with no time told, what comes last counts.
    expect(await tell("open", "2026-06-01T10:10:00Z")).toBeUndefined();
    expect(await tell("closed")).toBe("closed");
    expect((await read()).pullRequests[0]).not.toHaveProperty("at");
  });

  test("any address of a pull request is that pull request: linked once, closed by its merge", async () => {
    const { deps, agent, task, settle, read } = await inReview([]);
    for (const url of [
      "https://github.com/Acme/App/pull/7/files",
      "https://www.github.com/acme/app/pull/7",
      "https://github.com/acme/APP/pull/7/#discussion_r1",
    ])
      await updateIssue(deps, agent, f.org.id, task.id, { addPullRequest: { number: 7, url } });
    expect((await read()).pullRequests).toMatchObject([{ number: 7, url: "https://github.com/acme/APP/pull/7" }]);
    // Links saved as they were typed, twice.
    const links = ["https://github.com/Acme/App/pull/7/files", "https://github.com/acme/app/pull/7/"];
    await f.db
      .update(schema.issues)
      .set({ pullRequests: links.map((url) => ({ number: 7, url, openedBy: null })) })
      .where(eq(schema.issues.id, task.id));
    await settle(70);
    expect((await read()).status).toBe("in_review");
    await settle(7);
    expect(await read()).toMatchObject({ status: "done", pullRequests: [{ state: "merged" }, { state: "merged" }] });
  });

  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
  /** As if nothing changed on the task for this long. */
  const leave = (id: string, days = 47) =>
    f.db
      .update(schema.issues)
      .set({ updatedAt: daysAgo(days) })
      .where(eq(schema.issues.id, id));
  const idleSince = async (id: string) =>
    (await getIssue(f.db, person(f.owner.id), f.org.id, { id })).idleSince?.slice(0, 10) ?? null;
  const day = (days: number) => daysAgo(days).toISOString().slice(0, 10);

  test("a task nobody touched for 30 days is idle until something changes or is said on it; a closed one never", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const owner = person(f.owner.id);
    const task = await createIssue(deps, owner, f.org.id, { title: "Photos for the help center" });
    await leave(task.id, 29);
    expect(await idleSince(task.id)).toBeNull();
    await leave(task.id);
    expect(await idleSince(task.id)).toBe(day(47));

    // Said in its conversation, which leaves the task's own row as it was.
    const at = await openTaskConversation(f.db, owner, f.org.id, task.id);
    const said = await postPersonMessage(deps, f.owner.id, f.org.id, at.channelId, {
      body: "Soon",
      threadId: at.rootId,
    });
    await leave(task.id);
    expect(await idleSince(task.id)).toBeNull();
    await f.db
      .update(schema.messages)
      .set({ createdAt: daysAgo(35) })
      .where(eq(schema.messages.id, said.id));
    expect(await idleSince(task.id)).toBe(day(35));

    await updateIssue(deps, owner, f.org.id, task.id, { priority: "high" });
    expect(await idleSince(task.id)).toBeNull();
    await updateIssue(deps, owner, f.org.id, task.id, { status: "done" });
    await leave(task.id);
    expect(await idleSince(task.id)).toBeNull();
  });

  test("a task something holds isn't idle: work on it, one it waits on, an open sub-task", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const owner = person(f.owner.id);
    const task = await createIssue(deps, owner, f.org.id, { title: "Compare hosting prices" });
    const other = await createIssue(deps, owner, f.org.id, { title: "Ask for the quotes" });
    const set = async (values: Partial<typeof schema.issues.$inferInsert>, id = task.id) => {
      await f.db.update(schema.issues).set(values).where(eq(schema.issues.id, id));
      await leave(task.id);
      return (await idleSince(task.id)) !== null;
    };
    expect(await set({ blocked: { reason: "paused", since: daysAgo(47).toISOString() } })).toBe(false);
    expect(await set({ blocked: null })).toBe(true);
    expect(await set({ afterIssueId: other.id })).toBe(false);
    expect(await set({ afterIssueId: null })).toBe(true);
    expect(await set({ parentIssueId: task.id }, other.id)).toBe(false);
    expect(await set({ status: "done" }, other.id)).toBe(true);

    // An agent's: waiting on someone, then stopped halfway, which its card says on its own.
    await updateIssue(deps, owner, f.org.id, task.id, { assignees: [{ type: "agent", id: f.agent.id }] });
    await insertRuns(f, 1);
    const run = (status: "waiting_input" | "failed") => f.db.update(schema.agentRuns).set({ status, issueId: task.id });
    await run("waiting_input");
    expect(await set({ status: "todo" })).toBe(false);
    await run("failed");
    expect(await set({ status: "todo" })).toBe(true);
    expect(await set({ status: "in_progress" })).toBe(false);

    // A run in its conversation, linked to no task yet, and background work.
    const { channelId } = await openTaskConversation(f.db, owner, f.org.id, task.id);
    await f.db.update(schema.agentRuns).set({ status: "running", issueId: null, channelId });
    expect(await set({ status: "todo" })).toBe(false);
    await f.db.update(schema.agentRuns).set({ status: "done" });
    const work = (status: "live" | "done") => ({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      anchorMessageId: crypto.randomUUID(),
      ownThread: false,
      title: "Compare hosting prices",
      status,
      how: "agent" as const,
      lastUpdateAt: new Date(),
      issueId: task.id,
    });
    await f.db.insert(schema.agentWorks).values(work("done"));
    expect(await set({ status: "todo" })).toBe(true);
    await f.db.insert(schema.agentWorks).values(work("live"));
    expect(await set({ status: "todo" })).toBe(false);
  });

  test("what a merge left open holds a task in review, and a merge on another task is a change", async () => {
    const { deps, owner, task, settle } = await inReview([7], { criteria: ["Docs"] });
    await leave(task.id);
    expect(await idleSince(task.id)).toBe(day(47));
    await settle(7);
    await leave(task.id);
    expect(await idleSince(task.id)).toBeNull();
    // What held it is resolved, which closes nothing by itself: it is in review with nobody on it.
    await setCriterion(deps, owner, f.org.id, task.id, task.criteria[0]?.id ?? "", true);
    await leave(task.id);
    expect(await idleSince(task.id)).toBe(day(47));
    await setCriterion(deps, owner, f.org.id, task.id, task.criteria[0]?.id ?? "", false);
    await leave(task.id);
    expect(await idleSince(task.id)).toBeNull();
    // Moved by someone since: nothing of the merge holds it anymore.
    await updateIssue(deps, owner, f.org.id, task.id, { status: "todo" });
    await leave(task.id);
    expect(await idleSince(task.id)).toBe(day(47));

    const url = "https://github.com/acme/app/pull/8";
    const other = await createIssue(deps, owner, f.org.id, { title: "Fix the signup" });
    await updateIssue(deps, owner, f.org.id, other.id, { addPullRequest: { number: 8, url } });
    await updateIssue(deps, owner, f.org.id, other.id, { status: "todo" });
    await leave(other.id);
    await settle(8);
    expect(await idleSince(other.id)).toBeNull();
  });

  test("another open pull request holds a task a merge left in review, until it is closed too", async () => {
    const { task, settle, read } = await inReview([7, 8]);
    await settle(7);
    await leave(task.id);
    expect(await idleSince(task.id)).toBeNull();
    await settle(8, "closed");
    await leave(task.id);
    expect((await read()).status).toBe("in_review");
    expect(await idleSince(task.id)).toBe(day(47));
    await settle(8, "open");
    await leave(task.id);
    expect(await idleSince(task.id)).toBeNull();
  });

  test("idle tasks are counted past the list's cap, in one project or all, and only the ones the person sees", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    const project = await createIssueProject(deps, f.owner.id, f.org.id, { name: "Site" });
    const mine = await createIssue(deps, person(f.owner.id), f.org.id, {
      title: "Only mine",
      projectId: project.id,
      audience: { mode: "people", userIds: [f.owner.id] },
    });
    await leave(mine.id, 90);
    await createIssue(deps, person(f.owner.id), f.org.id, { title: "Fresh" });
    await f.db.insert(schema.issues).values(
      Array.from({ length: 205 }, (_, k) => ({
        orgId: f.org.id,
        number: 1_000 + k,
        title: `Old ${k}`,
        createdByType: "person",
        createdById: f.owner.id,
        updatedAt: daysAgo(60),
      })),
    );
    expect(await listIssues(f.db, person(f.owner.id), f.org.id)).toHaveLength(200);
    const idle = await listIssues(f.db, person(f.owner.id), f.org.id, { idle: true });
    expect(idle).toHaveLength(206);
    expect(idle.every((i) => i.idleSince)).toBe(true);
    // Past its own cap too, the longest untouched are the ones it keeps.
    const [oldest] = await listIssues(f.db, person(f.owner.id), f.org.id, { idle: true, limit: 1 });
    expect(oldest?.title).toBe("Only mine");
    expect(await countIdleIssues(f.db, f.owner.id, f.org.id)).toBe(206);
    expect(await countIdleIssues(f.db, f.owner.id, f.org.id, project.id)).toBe(1);
    expect(await countIdleIssues(f.db, f.owner.id, f.org.id, "none")).toBe(205);
    expect(await countIdleIssues(f.db, bia.id, f.org.id)).toBe(205);
  });

  test("a deleted message makes no task", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const message = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: person(f.owner.id),
      body: "Look at the login",
    });
    await f.db.update(schema.messages).set({ deletedAt: new Date() }).where(eq(schema.messages.id, message.id));
    await expect(issueFromMessage(deps, f.owner.id, f.org.id, message.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  test("a GitHub link: an agent sets and removes it, and only a GitHub issue or PR address goes in", async () => {
    f = await setup({ issueTools: true, reply: () => ({ chunks: ["ok"] }) });
    const deps = { db: f.db, pubsub: f.pubsub };
    const ctx = {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: crypto.randomUUID(),
      channelId: f.general.id,
      threadRootId: crypto.randomUUID(),
      triggerMessageId: crypto.randomUUID(),
    };
    const tools = await createIssueToolSource(f.artifactDeps).tools(ctx);
    const tool = (name: string) => {
      const found = tools.find((t) => t.name === name);
      if (!found) throw new Error(name);
      return found;
    };
    const url = "https://github.com/acme/app/issues/12";
    const made = await tool("create_issue").execute({ title: "Sync", github_url: url }, ctx);
    expect(made.isError).toBeUndefined();
    const read = async () => getIssue(f.db, person(f.owner.id), f.org.id, { number: 1 });
    expect((await read()).githubUrl).toBe(url);

    const refused = await tool("update_issue").execute({ issue: "#1", github_url: "javascript:alert(1)" }, ctx);
    expect(refused.isError).toBe(true);
    for (const bad of [
      "https://evil.example/acme/app/issues/1",
      "https://github.com/acme/app",
      "http://github.com/a/b/pull/1",
    ]) {
      await expect(
        updateIssue(deps, person(f.owner.id), f.org.id, (await read()).id, { githubUrl: bad }),
      ).rejects.toBeInstanceOf(ValidationError);
    }

    const pr = "https://github.com/acme/app/pull/40/files";
    await tool("update_issue").execute({ issue: "#1", github_url: pr }, ctx);
    expect((await read()).githubUrl).toBe(pr);
    await tool("update_issue").execute({ issue: "#1", github_url: "" }, ctx);
    expect((await read()).githubUrl).toBeNull();
    // Setting what is already there says nothing in the activity.
    const issue = await read();
    await updateIssue(deps, person(f.owner.id), f.org.id, issue.id, { githubUrl: null });
    const said = (await listIssueActivity(f.db, person(f.owner.id), f.org.id, issue.id)).filter(
      (a) => a.event === "github_link",
    );
    expect(said.map((a) => a.textCode).sort()).toEqual(["github_linked", "github_unlinked"]);
  });

  test("a new agent creates tasks with no card, updates what it can see of others' and never what it can't", async () => {
    f = await setup({ issueTools: true, reply: () => ({ chunks: ["ok"] }) });
    const { id: agentId } = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Lia", handle: "lia" },
      NEW_AGENT_DEFAULTS,
    );
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId });
    const deps = { db: f.db, pubsub: f.pubsub };
    const secret = await createChannel(f.db, f.owner.id, f.org.id, { name: "secret", visibility: "private" });
    const hidden = await createIssue(deps, person(f.owner.id), f.org.id, { title: "Segredo", channelId: secret.id });
    const theirs = await createIssue(deps, person(f.owner.id), f.org.id, {
      title: "Da Ana",
      assignees: [{ type: "person", id: f.owner.id }],
    });
    const ctx = { ...(await runContext(f)), agentId };
    await f.db.update(schema.agentRuns).set({ agentId }).where(eq(schema.agentRuns.id, ctx.runId));
    // Someone who is no administrator asked: an administrator's run reaches what they reach.
    const plain = await addMember(f.db, f.org.id, "member", "plain");
    await f.db
      .update(schema.messages)
      .set({ authorUserId: plain.id })
      .where(eq(schema.messages.id, ctx.triggerMessageId ?? ""));
    const call = (name: string, input: Record<string, unknown>) =>
      f.tools?.invoke(ctx, { toolUseId: crypto.randomUUID(), name, input });

    expect(await call("create_issue", { title: "Revisar o onboarding" })).toMatchObject({
      type: "result",
      output: { content: expect.stringContaining("Created #") },
    });
    expect(await f.db.select().from(schema.approvals)).toEqual([]);
    expect(await call("update_issue", { issue: theirs.id, status: "in_progress" })).toMatchObject({
      type: "result",
      output: { content: expect.stringContaining("Updated #") },
    });
    expect(await call("comment_issue", { issue: theirs.id, text: "Comecei." })).toMatchObject({
      output: { content: `Commented on #${theirs.number}.` },
    });
    expect((await getIssue(f.db, person(f.owner.id), f.org.id, { id: theirs.id })).assignees).toMatchObject([
      { id: f.owner.id },
    ]);
    expect(await call("update_issue", { issue: hidden.id, status: "done" })).toMatchObject({
      output: { isError: true },
    });
    expect((await getIssue(f.db, person(f.owner.id), f.org.id, { id: hidden.id })).status).toBe("todo");
  });

  test("closing someone's task while unassigning it reads as a change on the receipt, never as an assignment", async () => {
    f = await setup({ issueTools: true, reply: () => ({ chunks: ["ok"] }) });
    await grantScopes(f.db, f.org.id, f.agent.id, ISSUES);
    const theirs = await createIssue({ db: f.db, pubsub: f.pubsub }, person(f.owner.id), f.org.id, {
      title: "Da Ana",
      assignees: [{ type: "person", id: f.owner.id }],
    });
    await f.tools?.invoke(await runContext(f), {
      toolUseId: crypto.randomUUID(),
      name: "update_issue",
      input: { issue: theirs.id, status: "canceled", assignees: [] },
    });
    expect(await f.db.select().from(schema.agentActions)).toMatchObject([
      { kind: "issue.updated", after: { status: "canceled", assignees: [] } },
    ]);
  });

  test("an agent without issues:write can't create issues; one in another channel can't see private ones", async () => {
    f = await setup({
      issueTools: true,
      reply: (req: ModelRequest) =>
        JSON.stringify(req.messages.at(-1)?.content).includes("tool_result")
          ? { chunks: ["ok"] }
          : { chunks: [], toolUses: [{ name: "create_issue", input: { title: "Nova" } }] },
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev abre" });
    await drainOutbox(f.db, f.handlers);
    expect(await f.db.select().from(schema.issues)).toEqual([]);

    const secret = await createChannel(f.db, f.owner.id, f.org.id, { name: "secret", visibility: "private" });
    await addChannelMember(f.db, f.owner.id, f.org.id, secret.id, { agentId: f.agent.id });
    const deps = { db: f.db, pubsub: f.pubsub };
    const hidden = await createIssue(deps, person(f.owner.id), f.org.id, { title: "Segredo", channelId: secret.id });
    const inGeneral = { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id };
    const inSecret = { type: "agent" as const, agentId: f.agent.id, channelId: secret.id };
    await expect(getIssue(f.db, inGeneral, f.org.id, { id: hidden.id })).rejects.toBeInstanceOf(NotFoundError);
    expect((await getIssue(f.db, inSecret, f.org.id, { id: hidden.id })).title).toBe("Segredo");
    const githubUrl = "https://github.com/acme/app/issues/1";
    await expect(updateIssue(deps, inGeneral, f.org.id, hidden.id, { githubUrl })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect((await getIssue(f.db, inSecret, f.org.id, { id: hidden.id })).githubUrl).toBeNull();
  });
});

describe("a routine reporting to its creator's own DM finds the tasks only they see", () => {
  /** A run of `@dev`'s routine `creator` made, in the routine's own room (ADR 0053 §4), as a firing starts it. */
  async function routineRun(creator: string, deliverTo: string, brief: Partial<RoutineBrief> = {}) {
    const routineId = crypto.randomUUID();
    const room = await openRoutineRoom(f.db, f.org.id, f.agent.id, routineId);
    const full: RoutineBrief = {
      routineId,
      routineRunId: crypto.randomUUID(),
      name: "Tarefas do dia",
      creatorUserId: creator,
      deliverTo: { channelId: deliverTo, threadId: null },
      access: "act",
      report: "when_new",
      trigger: "schedule",
      dueAt: new Date().toISOString(),
      ...brief,
    };
    const trigger = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: room.id,
      author: { type: "person", userId: creator },
      body: "Veja as tarefas.",
      meta: { routineBrief: full, background: true },
    });
    const [run] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: room.id,
        threadRootId: trigger.id,
        triggerMessageId: trigger.id,
        trigger: "mention",
        background: true,
        hop: 1,
        status: "running",
      })
      .returning();
    if (!run) throw new Error("no run");
    return {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: run.id,
      channelId: room.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
    } satisfies ToolContext;
  }
  async function use(ctx: ToolContext, name: string, input: Record<string, unknown>) {
    const gateway = createToolGateway({ sources: [createIssueToolSource(f.artifactDeps)] });
    const res = await gateway.invoke(ctx, { toolUseId: `tu_${crypto.randomUUID()}`, name, input });
    if (res.type !== "result") throw new Error(`not a result: ${res.type}`);
    return res.output as { content: string; isError?: boolean };
  }
  /** Whether a run finds task `number` by number, by words, and can comment on it. */
  async function finds(ctx: ToolContext, number: number) {
    const byNumber = await use(ctx, "list_issues", { issue: `#${number}` });
    const byWords = await use(ctx, "list_issues", { query: "Conciliar" });
    const comment = await use(ctx, "comment_issue", { issue: `#${number}`, text: "Ainda aberta." });
    return [!byNumber.isError, byWords.content.includes("Conciliar"), !comment.isError];
  }
  async function start() {
    f = await setup();
    await grantScopes(f.db, f.org.id, f.agent.id, ISSUES);
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    const dm = await openPersonAgentDm(f.db, f.org.id, bia.id, f.agent.id);
    return { bia, dm };
  }

  test("a later run finds, by number and by words, and comments on the task an earlier run made for its creator", async () => {
    const { bia, dm } = await start();
    const first = await routineRun(bia.id, dm.id);
    const made = await use(first, "create_issue", { title: "Conciliar o banco", visible_to: "requester" });
    expect(made.isError).toBeUndefined();
    const [task] = await f.db.select().from(schema.issues);
    expect(task?.restricted).toBe(true);
    expect(task?.audienceUserIds).toEqual([bia.id]);
    expect(await finds(await routineRun(bia.id, dm.id), task?.number ?? 0)).toEqual([true, true, true]);
  });

  test("a routine reporting to a channel, a DM another person reads, or whose creator left still doesn't", async () => {
    const { bia, dm } = await start();
    const deps = { db: f.db, pubsub: f.pubsub };
    const audience = { mode: "people" as const, userIds: [bia.id] };
    const task = await createIssue(deps, person(bia.id), f.org.id, { title: "Conciliar o banco", audience });
    const none = [false, false, false];
    // Reported where others read it: what it says of the task reaches them.
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
    expect(await finds(await routineRun(bia.id, f.general.id), task.number)).toEqual(none);
    // Caio's own private routine never reads Bia's task.
    const caio = await addMember(f.db, f.org.id, "member", "Caio");
    const shared = await openPersonAgentDm(f.db, f.org.id, caio.id, f.agent.id);
    expect(await finds(await routineRun(caio.id, shared.id), task.number)).toEqual(none);
    // Nor Bia's, reported to a DM Caio reads too.
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: shared.id, userId: bia.id });
    expect(await finds(await routineRun(bia.id, shared.id), task.number)).toEqual(none);
    // Bia's routine fed by a webhook's calls or reported to the Drive reads for nobody.
    expect(await finds(await routineRun(bia.id, dm.id, { webhook: true }), task.number)).toEqual(none);
    expect(await finds(await routineRun(bia.id, dm.id, { toDrive: true }), task.number)).toEqual(none);
    // Nor a widget's refresh, even on her own Home, which the right hand's widgets read for her.
    const home = await ensureHomeBoard(deps, f.org.id, bia.id);
    const [widget] = await f.db
      .insert(schema.dashboardWidgets)
      .values({ orgId: f.org.id, dashboardId: home.id, agentId: f.agent.id, title: "Tarefas", createdByUserId: bia.id })
      .returning();
    const onHome = { widget: { widgetId: widget?.id ?? "", dashboardId: home.id } };
    expect(await finds(await routineRun(bia.id, dm.id, onHome), task.number)).toEqual(none);
    // Nor her DM once she has left the workspace.
    await f.db.delete(schema.organizationMembers).where(eq(schema.organizationMembers.userId, bia.id));
    expect(await finds(await routineRun(bia.id, dm.id), task.number)).toEqual(none);
  });
});
