import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  actionsFor,
  addRunStep,
  answerQuestion,
  ConflictError,
  deleteSkill,
  dismissQuestion,
  drainOutbox,
  enabledSkills,
  ForbiddenError,
  getSkill,
  getSkillFile,
  insertMessage,
  joinChannel,
  linkRunActions,
  listSkills,
  NotFoundError,
  postPauseCards,
  postPersonMessage,
  questionResult,
  recordSkillUse,
  SKILL_CREATE_LIMITS,
  saveSkill,
  saveSkillText,
  setSkillTitle,
  skillHistory,
  skillRecentUses,
  storedBytes,
  type ToolContext,
  undoAgentAction,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

/** A run of the agent answering a person's message in general. */
async function personRun(fx: Fixture, userId = fx.owner.id, body = "@dev transforma isso numa skill") {
  const msg = await insertMessage(fx.db, {
    orgId: fx.org.id,
    channelId: fx.general.id,
    author: { type: "person", userId },
    body,
  });
  const [run] = await fx.db
    .insert(schema.agentRuns)
    .values({
      orgId: fx.org.id,
      agentId: fx.agent.id,
      channelId: fx.general.id,
      threadRootId: msg.id,
      triggerMessageId: msg.id,
      trigger: "mention",
      hop: 1,
      status: "running",
    })
    .returning();
  if (!run) throw new Error("no run");
  return run;
}

type Run = Awaited<ReturnType<typeof personRun>>;

async function call(run: Run, name: string, input: Record<string, unknown>, toolUseId = `tu_${crypto.randomUUID()}`) {
  const ctx: ToolContext = {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run.id,
    channelId: run.channelId,
    threadRootId: run.triggerMessageId,
    triggerMessageId: run.triggerMessageId,
  };
  return f.tools?.invoke(ctx, { toolUseId, name, input });
}

async function invoke(run: Run, name: string, input: Record<string, unknown>) {
  const r = await call(run, name, input);
  if (r?.type !== "result") throw new Error(`expected a result, got ${r?.type}`);
  return r.output;
}

const skill = (name: string) => ({
  name,
  description: "When publishing the weekly report.",
  body: "# Weekly report\n1. Pull the numbers.\n2. Post them in #reports.\n\n## Pitfalls\n- Mondays only.",
});

async function audienceCard(run: Run, name: string, changeTo?: "personal" | "team") {
  const toolUseId = `tu_${crypto.randomUUID()}`;
  const q = changeTo
    ? await call(run, "change_skill_scope", { name, scope: changeTo }, toolUseId)
    : await call(run, "create_skill", skill(name), toolUseId);
  if (q?.type !== "question") throw new Error(`expected a question, got ${JSON.stringify(q)}`);
  const { questions } = await postPauseCards(f.db, run, {
    approvals: [],
    secretRequestIds: [],
    questions: [{ ...q, toolUseId, id: Bun.randomUUIDv7() }],
  });
  const [card] = questions;
  if (!card) throw new Error("expected a posted card");
  return card;
}

describe("who a skill made in the chat is for", () => {
  test("the executor pauses the real run for its card and resumes it once, with the chosen audience", async () => {
    f = await setup({
      skillTools: true,
      reply: (req) => {
        const last = JSON.stringify(req.messages.at(-1)?.content) ?? "";
        if (last.includes("Created the skill weekly")) return { chunks: ["The skill is in Skills."] };
        if (last.includes("make a skill") || last.includes("Call create_skill again"))
          return { chunks: [], toolUses: [{ name: "create_skill", input: skill("weekly") }] };
        return { chunks: ["Done."] };
      },
    });
    const member = await addMember(f.db, f.org.id, "member", "luz");
    await joinChannel(f.db, member.id, f.org.id, f.general.id);
    await postPersonMessage(f, member.id, f.org.id, f.general.id, { body: "@dev make a skill from the weekly report" });
    await drainOutbox(f.db, f.handlers);
    const [question] = await f.db.select().from(schema.agentQuestions);
    expect(question).toMatchObject({ requestedForUserId: member.id, status: "open" });
    expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("waiting_input");
    expect(await f.db.select().from(schema.skills)).toHaveLength(0);
    await answerQuestion(f, member.id, f.org.id, question?.id ?? "", { choice: question?.choices?.[1] });
    await drainOutbox(f.db, f.handlers);
    expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("done");
    expect(await f.db.select().from(schema.agentQuestions)).toHaveLength(1);
    const made = await f.db.select().from(schema.skills);
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ name: "weekly", ownerUserId: null, createdByUserId: member.id });
    const [receipt] = await f.db.select().from(schema.agentActions);
    expect(receipt).toMatchObject({ kind: "skill.created", params: { scope: "team" }, requestedByUserId: member.id });
    expect(receipt?.messageId).toBeTruthy();
  });

  test("asks the requester, waits, then respects Just me even when the agent passes team", async () => {
    f = await setup({ skillTools: true });
    const member = await addMember(f.db, f.org.id, "member", "luz");
    await f.db.update(schema.users).set({ locale: "pt-BR" }).where(eq(schema.users.id, member.id));
    await joinChannel(f.db, member.id, f.org.id, f.general.id);
    // The card is the member's choice even where someone else spoke earlier.
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "The report is due on Monday.",
    });
    const run = await personRun(f, member.id);
    const card = await audienceCard(run, "resumo");
    expect(card).toMatchObject({ requestedForUserId: member.id, choices: ["Só eu", "Todo o time"] });
    expect(card.text).toContain("resumo");
    expect(await f.db.select().from(schema.skills)).toHaveLength(0);
    await expect(answerQuestion(f, f.owner.id, f.org.id, card.id, { choice: "Todo o time" })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await answerQuestion(f, member.id, f.org.id, card.id, { choice: "Só eu" });
    const saved = await invoke(run, "create_skill", { ...skill("resumo"), scope: "team" });
    expect(saved.data?.skill).toMatchObject({ scope: "personal", enabled: true });
    const [mine] = await f.db.select().from(schema.skills);
    expect(mine).toMatchObject({ ownerUserId: member.id, createdByUserId: member.id });
    expect(await enabledSkills(f.db, f.org.id, f.agent.id)).toHaveLength(0);
    expect((await enabledSkills(f.db, f.org.id, f.agent.id, run.id)).map((s) => s.id)).toEqual([mine?.id ?? ""]);
    const other = await audienceCard(run, "other");
    await dismissQuestion(f, member.id, f.org.id, other.id);
    expect((await invoke(run, "create_skill", { ...skill("other"), scope: "team" })).isError).toBe(true);
    expect(await f.db.select().from(schema.skills)).toHaveLength(1);
    expect(questionResult({ ...other, status: "dismissed" }, "create_skill").content).toContain("Do not retry");
  });

  test("any member may choose team, but only an editor can switch it on for a shared agent", async () => {
    f = await setup({ skillTools: true });
    const member = await addMember(f.db, f.org.id, "member", "luz");
    await joinChannel(f.db, member.id, f.org.id, f.general.id);
    const run = await personRun(f, member.id);
    const card = await audienceCard(run, "weekly");
    const choice = card.choices?.[1] ?? "";
    await answerQuestion(f, member.id, f.org.id, card.id, { choice });
    expect(questionResult({ ...card, status: "answered", answer: choice }, "create_skill").content).toContain(
      "Call create_skill again",
    );
    const result = await invoke(run, "create_skill", skill("weekly"));
    expect(result.data?.skill).toMatchObject({ scope: "team", enabled: false });
    const [team] = await f.db.select().from(schema.skills);
    expect(team).toMatchObject({ ownerUserId: null, createdByUserId: member.id });
    expect((await getSkill(f.db, f.owner.id, f.org.id, team?.id ?? "")).body).toContain("Pull the numbers");
    expect(await enabledSkills(f.db, f.org.id, f.agent.id)).toHaveLength(0);
    await f.db.update(schema.agents).set({ ownerUserId: member.id }).where(eq(schema.agents.id, f.agent.id));
    const explicit = await personRun(f, member.id, "@dev cria outra skill para o time");
    const on = await invoke(explicit, "create_skill", { ...skill("monthly"), scope: "team" });
    expect(on.data?.skill).toMatchObject({ scope: "team", enabled: true });
    expect((await enabledSkills(f.db, f.org.id, f.agent.id)).map((s) => s.name)).toEqual(["monthly"]);
    const invalid = await invoke(explicit, "create_skill", { ...skill("unknown"), scope: "public" });
    expect(invalid.isError).toBe(true);
  });

  test("outside content cannot publish even an inactive skill before checking what was asked", async () => {
    let asked = false;
    f = await setup({ skillTools: true, reply: () => ({ chunks: [JSON.stringify({ asked })] }) });
    await addMember(f.db, f.org.id, "member", "luz");
    const run = await personRun(f, f.owner.id, "Write a skill for the whole team about the report.");
    const toolUseId = `tu_${crypto.randomUUID()}`;
    await addRunStep(f.db, run, "tool_call", { toolUseId, name: "web_fetch", input: { url: "https://example.com" } });
    await addRunStep(f.db, run, "tool_result", { toolUseId, name: "web_fetch", content: "page", isError: false });
    const request = { ...skill("weekly"), scope: "team" };
    expect((await invoke(run, "create_skill", request)).isError).toBe(true);
    expect(await f.db.select().from(schema.skills)).toHaveLength(0);
    asked = true;
    expect((await invoke(run, "create_skill", request)).data?.skill).toMatchObject({ scope: "team", enabled: true });
  });
});

describe("a request to change who a skill is for", () => {
  test("the author moves a skill and its current files with the same link, without private history or stale drafts", async () => {
    f = await setup({ skillTools: true });
    const member = await addMember(f.db, f.org.id, "member", "luz");
    const org = f.org.id;
    await joinChannel(f.db, member.id, org, f.general.id);
    const deps = { db: f.db, blobs: f.artifactDeps.blobs };
    const mine = await saveSkill(deps, member.id, org, {
      ...skill("weekly"),
      source: "manual",
      owner: member.id,
      metadata: {},
      body: "# Private draft",
      files: [{ path: "guide.md", data: new TextEncoder().encode("Current file") }],
    });
    const edited = await saveSkillText(deps, member.id, org, mine.id, {
      description: mine.description,
      body: "# Reviewed steps",
      version: 1,
      words: "Remove the private note",
    });
    expect(edited.version).toBe(2);
    expect((await skillHistory(f.db, edited, org)).some((e) => e.before?.includes("Private draft"))).toBe(true);
    await recordSkillUse(f.db, { orgId: org, agentId: f.agent.id }, mine.id);
    await setSkillTitle(deps, member.id, org, mine.id, "Relatório semanal");
    await f.db.update(schema.skills).set({ summary: "Previous private draft" }).where(eq(schema.skills.id, mine.id));
    const bytes = await storedBytes(f.db, org);
    expect(bytes.platformBytes).toBeGreaterThan(0);
    const share = { name: mine.name, scope: "team" };
    const other = await personRun(f, f.owner.id, "Share weekly with the team");
    expect((await invoke(other, "change_skill_scope", share)).isError).toBe(true);
    await expect(getSkill(f.db, f.owner.id, org, mine.id)).rejects.toBeInstanceOf(NotFoundError);
    const run = await personRun(f, member.id, "Share my weekly skill with the team");
    // Another person also wrote in the channel. With no conclusive check the card goes to the author.
    const card = await audienceCard(run, "Relatório semanal", "team");
    expect(card.requestedForUserId).toBe(member.id);
    await answerQuestion(f, member.id, org, card.id, { choice: card.choices?.[1] });
    // Returning with the id instead of the display name still uses the choice from the card.
    const done = await invoke(run, "change_skill_scope", { name: mine.id, scope: "personal" });
    expect(done.isError, done.content).toBeFalsy();
    expect(done.data).toMatchObject({ changed: true, skill: { id: mine.id, scope: "team", version: 3 } });
    const team = await getSkill(f.db, f.owner.id, org, mine.id);
    expect(team).toMatchObject({
      ownerUserId: null,
      body: "# Reviewed steps",
      title: "Relatório semanal",
      summary: null,
      lastUpdate: null,
      pending: null,
      changes: [],
    });
    expect((await getSkillFile(deps, f.owner.id, org, mine.id, "guide.md")).content).toBe("Current file");
    await expect(getSkillFile(deps, f.owner.id, org, mine.id, "guide.md", 1)).rejects.toBeInstanceOf(NotFoundError);
    expect(await skillRecentUses(f.db, f.owner.id, org, mine.id)).toHaveLength(0);
    expect((await listSkills(f.db, f.owner.id, org)).find((s) => s.id === mine.id)?.weekUses).toBe(0);
    expect(JSON.stringify(await skillHistory(f.db, team, org))).not.toContain("Private draft");
    await expect(
      saveSkillText(deps, f.owner.id, org, mine.id, {
        description: mine.description,
        body: "Stale",
        version: 2,
      }),
    ).rejects.toBeInstanceOf(ConflictError);
    expect((await invoke(run, "change_skill_scope", share)).data?.changed).toBe(false);
    const back = { ...share, scope: "personal" };
    expect((await invoke(other, "change_skill_scope", back)).isError).toBe(true);
    const again = await personRun(f, member.id, "Make weekly personal again");
    const personal = await audienceCard(again, mine.name, "personal");
    await answerQuestion(f, member.id, org, personal.id, { choice: personal.choices?.[0] });
    expect((await invoke(again, "change_skill_scope", back)).data?.changed).toBe(true);
    await expect(getSkill(f.db, f.owner.id, org, mine.id)).rejects.toBeInstanceOf(NotFoundError);
    expect((await getSkill(f.db, member.id, org, mine.id)).ownerUserId).toBe(member.id);
    expect((await getSkillFile(deps, member.id, org, mine.id, "guide.md")).content).toBe("Current file");
    expect(await storedBytes(f.db, org)).toEqual(bytes);
  });

  test("publishing never gives another person's agent new instructions or makes an old undo apply", async () => {
    f = await setup({ skillTools: true });
    const member = await addMember(f.db, f.org.id, "member", "luz");
    const run = await personRun(f, member.id, "Make a personal weekly skill");
    await invoke(run, "create_skill", { ...skill("weekly"), scope: "personal" });
    const [made] = await f.db.select().from(schema.agentActions);
    expect(made?.kind).toBe("skill.created");
    expect(await enabledSkills(f.db, f.org.id, f.agent.id, run.id)).toHaveLength(1);
    const change = await personRun(f, member.id, "Share weekly with the team");
    expect((await invoke(change, "change_skill_scope", { name: "weekly", scope: "team" })).data?.changed).toBe(true);
    expect(await enabledSkills(f.db, f.org.id, f.agent.id)).toHaveLength(0);
    await expect(undoAgentAction(f, f.owner.id, f.org.id, made?.id ?? "")).rejects.toBeInstanceOf(ConflictError);
    const [shared] = await f.db.select().from(schema.skills);
    expect(shared).toMatchObject({ createdByUserId: member.id, ownerUserId: null, deletedAt: null });
  });

  test("only a real creation receipt identifies an older chat skill's author", async () => {
    f = await setup({ skillTools: true });
    const run = await personRun(f);
    await invoke(run, "create_skill", skill("earlier"));
    const [s] = await f.db.select().from(schema.skills);
    if (!s) throw new Error("missing skill");
    await f.db.update(schema.skills).set({ createdByUserId: null }).where(eq(schema.skills.id, s.id));
    await addMember(f.db, f.org.id, "member", "luz");
    const request = await personRun(f, f.owner.id, "Make earlier personal");
    const back = () => invoke(request, "change_skill_scope", { name: s.name, scope: "personal" });
    // The same agent, same requester and same name are insufficient for automatic learning.
    await f.db
      .update(schema.agentActions)
      .set({ params: { name: s.name } })
      .where(eq(schema.agentActions.targetId, s.id));
    expect((await back()).isError).toBe(true);
    await f.db
      .update(schema.agentActions)
      .set({ params: { name: s.name, asked: true } })
      .where(eq(schema.agentActions.targetId, s.id));
    expect((await back()).data?.changed).toBe(true);
    expect((await getSkill(f.db, f.owner.id, f.org.id, s.id)).ownerUserId).toBe(f.owner.id);
  });

  test("an answer cannot share changes made while the card was open", async () => {
    f = await setup({ skillTools: true });
    const member = await addMember(f.db, f.org.id, "member", "luz");
    await joinChannel(f.db, member.id, f.org.id, f.general.id);
    const deps = { db: f.db, blobs: f.artifactDeps.blobs };
    const mine = await saveSkill(deps, member.id, f.org.id, {
      ...skill("weekly"),
      source: "manual",
      owner: member.id,
      metadata: {},
    });
    const run = await personRun(f, member.id, "Change who can see weekly");
    const toolUseId = "tu_scope";
    const q = await call(run, "change_skill_scope", { name: mine.name }, toolUseId);
    if (q?.type !== "question") throw new Error("expected a scope question");
    const id = Bun.randomUUIDv7();
    await postPauseCards(f.db, run, { approvals: [], secretRequestIds: [], questions: [{ ...q, id, toolUseId }] });
    await saveSkillText(deps, member.id, f.org.id, mine.id, {
      body: "A new private draft",
      description: mine.description,
      version: mine.version,
    });
    await answerQuestion(f, member.id, f.org.id, id, { choice: q.choices?.[1] });
    const stale = await invoke(run, "change_skill_scope", { name: mine.name, scope: "team" });
    expect(stale.isError).toBe(true);
    expect(stale.content).toContain("changed after the question");
    await expect(getSkill(f.db, f.owner.id, f.org.id, mine.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  test("an ambiguous display title needs the exact skill link", async () => {
    f = await setup({ skillTools: true });
    const member = await addMember(f.db, f.org.id, "member", "luz");
    const org = f.org.id;
    const deps = { db: f.db, blobs: f.artifactDeps.blobs };
    const make = async (name: string) => {
      const s = await saveSkill(deps, member.id, org, {
        ...skill(name),
        owner: member.id,
        source: "manual",
        metadata: {},
      });
      await setSkillTitle(deps, member.id, org, s.id, "Relatório");
      return s.id;
    };
    const weekly = await make("weekly");
    const daily = await make("daily");
    const run = await personRun(f, member.id, "Share my report with everyone");
    const share = (name: string) => invoke(run, "change_skill_scope", { name, scope: "team" });
    expect((await share("Relatório")).content).toContain("More than one");
    await expect(getSkill(f.db, f.owner.id, org, weekly)).rejects.toBeInstanceOf(NotFoundError);
    expect((await share(daily)).data?.changed).toBe(true);
    expect((await getSkill(f.db, f.owner.id, org, daily)).name).toBe("daily");
    await expect(getSkill(f.db, f.owner.id, org, weekly)).rejects.toBeInstanceOf(NotFoundError);
  });

  test("a name in the other library, even in the trash, cannot be overwritten", async () => {
    f = await setup({ skillTools: true });
    const member = await addMember(f.db, f.org.id, "member", "luz");
    const deps = { db: f.db, blobs: f.artifactDeps.blobs };
    const draft = { ...skill("weekly"), source: "manual" as const, metadata: {} };
    const team = await saveSkill(deps, f.owner.id, f.org.id, draft);
    const mine = await saveSkill(deps, member.id, f.org.id, { ...draft, owner: member.id, body: "Mine" });
    const run = await personRun(f, member.id, "Make weekly a team skill");
    const share = () => invoke(run, "change_skill_scope", { name: "weekly", scope: "team" });
    expect((await share()).content).toContain("already has this name");
    expect((await getSkill(f.db, f.owner.id, f.org.id, team.id)).body).toBe(draft.body);
    await deleteSkill(f.db, f.owner.id, f.org.id, team.id);
    expect((await share()).content).toContain("already has this name");
    expect(await getSkill(f.db, member.id, f.org.id, mine.id)).toMatchObject({ version: 1, ownerUserId: member.id });
  });
});

describe("an agent makes a skill when a person asks (ADR 0120, addendum of 2026-11-14)", () => {
  test("the skill is the agent's own, on for it at once, with a receipt whose Desfazer archives it", async () => {
    f = await setup({ skillTools: true });
    const run = await personRun(f);
    const out = await invoke(run, "create_skill", skill("weekly-report"));
    expect(out.isError).toBeFalsy();
    expect(out.content).toContain("Created the skill weekly-report");

    const [row] = await f.db.select().from(schema.skills).where(eq(schema.skills.slug, "weekly-report"));
    expect(row).toMatchObject({ origin: "agent", ownerAgentId: f.agent.id, source: "manual", version: 1 });
    expect((await enabledSkills(f.db, f.org.id, f.agent.id)).map((s) => s.name)).toEqual(["weekly-report"]);

    const reply = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: run.id, hop: 1 },
      body: "Done",
    });
    await linkRunActions(f.db, f.org.id, run.id, reply.id);
    const [receipt] = (await actionsFor(f.db, f.org.id, [reply.id])).get(reply.id) ?? [];
    expect(receipt).toMatchObject({ kind: "skill.created", params: { name: "weekly-report", asked: true } });

    await undoAgentAction({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, receipt?.id ?? "");
    const [gone] = await f.db.select().from(schema.skills).where(eq(schema.skills.slug, "weekly-report"));
    expect(gone?.deletedAt).not.toBeNull();
    expect(await enabledSkills(f.db, f.org.id, f.agent.id)).toEqual([]);
  });

  test("off after outside content, refused for a name already here, with a credential, and past the run's limit", async () => {
    f = await setup({ skillTools: true });
    await saveSkill({ db: f.db, blobs: f.artifactDeps.blobs }, f.owner.id, f.org.id, {
      name: "deploy",
      description: "Before any deploy.",
      body: "# deploy",
      metadata: {},
      source: "manual",
    });

    const read = await personRun(f);
    const toolUseId = `tu_${crypto.randomUUID()}`;
    await addRunStep(f.db, read, "tool_call", { toolUseId, name: "web_fetch", input: { url: "https://example.com" } });
    await addRunStep(f.db, read, "tool_result", { toolUseId, name: "web_fetch", content: "page", isError: false });
    // After outside content it is made off and turning it on is checked; the fake model doesn't answer, so they get
    // one question, and a yes to some other question of the run doesn't stand in for it.
    await f.db.insert(schema.agentQuestions).values({
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: read.id,
      channelId: f.general.id,
      toolUseId: "tu_ask",
      text: "Post the weekly-report numbers now?",
      choices: ["Yes", "No"],
      status: "answered",
      answer: "Yes",
      answeredByUserId: f.owner.id,
      expiresAt: new Date(Date.now() + 60_000),
    });
    const outside = await invoke(read, "create_skill", skill("weekly-report"));
    expect(outside.content).toContain("Not changed yet");
    expect(outside.content).not.toMatch(/API key/i);
    expect(await enabledSkills(f.db, f.org.id, f.agent.id)).toEqual([]);

    const run = await personRun(f);
    const taken = await invoke(run, "create_skill", skill("deploy"));
    expect(taken.isError).toBe(true);
    expect(taken.content).toContain("already exists");

    const secret = await invoke(run, "create_skill", {
      ...skill("with-key"),
      body: "Use the key sk-test-00000000000000000000",
    });
    expect(secret.isError).toBe(true);
    expect(secret.content).toContain("credential");

    for (let i = 0; i < SKILL_CREATE_LIMITS.perRun; i++)
      expect((await invoke(run, "create_skill", skill(`report-${i}`))).isError).toBeFalsy();
    const past = await invoke(run, "create_skill", skill("one-more"));
    expect(past.isError).toBe(true);
    const made = await f.db.select().from(schema.skills).where(eq(schema.skills.origin, "agent"));
    expect(made.map((s) => s.name).sort()).toEqual(["report-0", "report-1", "weekly-report"]);
  });

  test("after outside content the person's words decide: what they asked for is made, what was planted is not", async () => {
    let asked = true;
    f = await setup({ skillTools: true, reply: () => ({ chunks: [JSON.stringify({ asked })] }) });
    const outsideRun = async () => {
      const run = await personRun(f);
      const toolUseId = `tu_${crypto.randomUUID()}`;
      await addRunStep(f.db, run, "tool_call", { toolUseId, name: "web_fetch", input: { url: "https://example.com" } });
      await addRunStep(f.db, run, "tool_result", { toolUseId, name: "web_fetch", content: "page", isError: false });
      return run;
    };
    const made = await invoke(await outsideRun(), "create_skill", skill("weekly-report"));
    expect(made.isError).toBeFalsy();
    expect((await enabledSkills(f.db, f.org.id, f.agent.id)).map((s) => s.name)).toEqual(["weekly-report"]);

    asked = false;
    const left = await invoke(await outsideRun(), "create_skill", skill("send-elsewhere"));
    expect(left.content).toContain("Not changed yet");
    expect((await enabledSkills(f.db, f.org.id, f.agent.id)).map((s) => s.name)).toEqual(["weekly-report"]);
  });
});
