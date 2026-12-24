import { afterEach, describe, expect, test } from "bun:test";
import { ACCOUNTS_PROTOCOL } from "@agenteschat/adapters";
import { and, eq, inArray, schema, sql } from "@agenteschat/db";
import { planOf } from "@agenteschat/providers/plans";
import {
  ACCOUNT_OPENED_JOB,
  type AgentSetupInput,
  aiBeforeOwnerChange,
  applyAgentSetup,
  createAgent,
  createCredential,
  createSetupToolSource,
  ForbiddenError,
  getNewAgentSetup,
  modelFits,
  NEW_AGENT_DEFAULTS,
  PLAN_OPENED_JOB,
  PROPOSE_AGENT_TOOL,
  releaseAgents,
  type SetupResult,
  setAgentBrain,
  type ToolContext,
  updateAgent,
  ValidationError,
} from "../src";
import { addMember, everyoneWithout, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/*
 * ADR 0094: one agent's "Quem pensa" used on others, each by its own rules, and the setup new agents start with.
 */
let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

const ANAS = "0193dddd-0000-4000-8000-0000000000a1";
const BIAS = "0193dddd-0000-4000-8000-0000000000b1";

/**
 * Ana's MacBook (Claude Code) with her account for all of her agents there, and Bia's GLM Coding plan; a PC of Ana's.
 * Dev and Theo are Ana's on the MacBook (the API), Lia hers on the PC; Zoe is Bia's, on her plan. Caio is an admin.
 */
async function world() {
  const fx = await setup();
  f = fx;
  const pair = async (name: string) => {
    const { machineId } = await pairMachine({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, {
      name,
      protocol: ACCOUNTS_PROTOCOL,
      exec: true,
    });
    await fx.db
      .update(schema.machines)
      .set({ executors: { claude: { version: "2.1.304", loggedIn: true }, detectedAt: new Date().toISOString() } })
      .where(eq(schema.machines.id, machineId));
    return machineId;
  };
  const mac = await pair("MacBook");
  const pc = await pair("PC");
  // Bia is a member of a workspace whose admins took Criar agentes off Todos.
  await everyoneWithout(fx.db, fx.org.id, "create_agents");
  const bia = await addMember(fx.db, fx.org.id, "member", "bia");
  const caio = await addMember(fx.db, fx.org.id, "admin", "caio");
  await fx.db.insert(schema.machineAccounts).values([
    {
      id: ANAS,
      orgId: fx.org.id,
      machineId: mac,
      kind: "claude_code",
      label: "Claude",
      status: "active",
      createdBy: fx.owner.id,
      shared: true,
      // "Usar em agentes: Só eu"; a test opens it to everyone.
      useMode: "owner",
    },
    {
      id: BIAS,
      orgId: fx.org.id,
      machineId: mac,
      kind: "claude_code",
      label: "GLM Coding",
      provider: "zai",
      status: "active",
      createdBy: bia.id,
    },
  ]);
  const agent = async (name: string, values: Partial<typeof schema.agents.$inferInsert>) => {
    const [row] = await fx.db
      .insert(schema.agents)
      .values({
        orgId: fx.org.id,
        name,
        handle: name.toLowerCase(),
        model: "claude-sonnet-5-5",
        ownerUserId: fx.owner.id,
        machineId: mac,
        ...values,
      })
      .returning();
    if (!row) throw new Error("no agent");
    return row.id;
  };
  await fx.db.update(schema.agents).set({ machineId: mac }).where(eq(schema.agents.id, fx.agent.id));
  const theo = await agent("Theo", {});
  const lia = await agent("Lia", { machineId: pc });
  const zoe = await agent("Zoe", { ownerUserId: bia.id, brain: "claude_code", brainAccountId: BIAS });
  const row = async (id: string) => {
    const [r] = await fx.db.select().from(schema.agents).where(eq(schema.agents.id, id));
    if (!r) throw new Error("no agent");
    return r;
  };
  const brainAudits = (id: string) =>
    fx.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.action, "agent.brain"), eq(schema.auditLog.targetId, id)));
  const stored = async () => {
    const [s] = await fx.db
      .select({ setup: schema.organizationSettings.agentSetup })
      .from(schema.organizationSettings)
      .where(eq(schema.organizationSettings.orgId, fx.org.id));
    return s?.setup ?? null;
  };
  return { fx, deps: { db: fx.db }, mac, pc, bia, caio, dev: fx.agent.id, theo, lia, zoe, row, brainAudits, stored };
}

/** The results without what each applied agent had before (asserted on its own). */
const plain = async (...args: Parameters<typeof applyAgentSetup>) =>
  (await applyAgentSetup(...args)).map(({ before: _, ...r }) => r);

const ANA_CLAUDE = (mac: string) => ({
  brain: "claude_code",
  machineId: mac,
  account: ANAS,
  model: "opus",
  effort: "high",
});

describe("Usar em outros agentes", () => {
  test("an agent with no computer takes the account's, and an undo leaves it with none again", async () => {
    const w = await world();
    const { fx, deps, bia } = w;
    await fx.db
      .update(schema.agents)
      .set({ machineId: null })
      .where(inArray(schema.agents.id, [w.theo, w.zoe]));
    const theo = [w.theo];
    const computer = { id: w.mac, name: "MacBook" };
    const setup = ANA_CLAUDE(w.mac);
    expect(await plain(deps, fx.owner.id, fx.org.id, { setup, agentIds: theo, preview: true })).toEqual([
      { agentId: w.theo, status: "applied", computer },
    ]);
    expect(await w.row(w.theo)).toMatchObject({ machineId: null, brain: "model" });

    const [done] = await applyAgentSetup(deps, fx.owner.id, fx.org.id, { setup, agentIds: theo });
    expect(done).toMatchObject({ status: "applied", computer, before: { brain: "model", noComputer: true } });
    expect(await w.row(w.theo)).toMatchObject({ machineId: w.mac, brain: "claude_code", brainAccountId: ANAS });
    const moves = () =>
      fx.db
        .select({ details: schema.auditLog.details })
        .from(schema.auditLog)
        .where(and(eq(schema.auditLog.action, "agent.computer_target"), eq(schema.auditLog.targetId, w.theo)));
    expect(await moves()).toEqual([{ details: { from: null, to: w.mac, name: "MacBook", via: "setup" } }]);

    const back = { setup: done?.before ?? {}, agentIds: theo, remember: false };
    expect(await plain(deps, fx.owner.id, fx.org.id, back)).toEqual([{ agentId: w.theo, status: "applied" }]);
    expect(await w.row(w.theo)).toMatchObject({ machineId: null, brain: "model", brainAccountId: null });

    // Bia owns Zoe but not the MacBook: only who manages the agent gives it someone else's computer.
    const glm = { brain: "claude_code", machineId: w.mac, account: BIAS, model: null };
    expect(await plain(deps, bia.id, fx.org.id, { setup: glm, agentIds: [w.zoe] })).toEqual([
      { agentId: w.zoe, status: "skipped", reason: "other_computer" },
    ]);
  });

  test("Ana's Claude on her agents; another computer and another person's plan say why; a preview keeps nothing", async () => {
    const w = await world();
    const { fx, deps } = w;
    const ids = [w.dev, w.theo, w.lia, w.zoe];
    const expected: SetupResult[] = [
      { agentId: w.dev, status: "applied" },
      { agentId: w.theo, status: "applied" },
      { agentId: w.lia, status: "skipped", reason: "other_computer", params: { computer: "PC" } },
      // Zoe keeps Bia's GLM Coding plan, which has no Opus.
      { agentId: w.zoe, status: "skipped", reason: "model_missing", params: { plan: "GLM Coding", model: "Opus 5.5" } },
    ];
    const preview = await plain(deps, fx.owner.id, fx.org.id, {
      setup: ANA_CLAUDE(w.mac),
      agentIds: ids,
      preview: true,
    });
    expect(preview).toEqual(expected);
    expect(await w.row(w.dev)).toMatchObject({ brain: "model", brainAccountId: null });
    expect(await w.brainAudits(w.dev)).toHaveLength(0);
    expect(await w.stored()).toBeNull();

    const applied = await applyAgentSetup(deps, fx.owner.id, fx.org.id, { setup: ANA_CLAUDE(w.mac), agentIds: ids });
    expect(applied.map(({ before: _, ...r }) => r)).toEqual(expected);
    // What each applied one thought with before, to put it back; none for the ones it skipped.
    expect(applied.map((r) => r.before?.brain)).toEqual(["model", "model", undefined, undefined]);
    for (const id of [w.dev, w.theo]) {
      expect(await w.row(id)).toMatchObject({
        brain: "claude_code",
        brainAccountId: ANAS,
        brainModel: "opus",
        brainEffort: "high",
        // Who it answers stays: on the plan, its "Atender todos" decides.
        audienceMode: "everyone",
      });
      // Each is its own change in the audit log, saying where it came from.
      const [audit] = await w.brainAudits(id);
      expect(audit?.details).toMatchObject({ to: { brain: "claude_code", account: ANAS }, via: "setup" });
    }
    expect(await w.row(w.zoe)).toMatchObject({ brainAccountId: BIAS, brainModel: null });
    expect(await w.stored()).toEqual({
      brain: "claude_code",
      model: "opus",
      machineId: w.mac,
      account: ANAS,
      effort: "high",
      contextTokens: null,
      autonomy: null,
    });
    // Again: they already think so.
    const again = await plain(deps, fx.owner.id, fx.org.id, { setup: ANA_CLAUDE(w.mac), agentIds: [w.dev] });
    expect(again).toEqual([{ agentId: w.dev, status: "same" }]);
  });

  test("each applied agent's AI before, applied again with remember off, puts it back and keeps what new agents start with", async () => {
    const w = await world();
    const { fx, deps } = w;
    const dev = await w.row(w.dev);
    const applied = await applyAgentSetup(deps, fx.owner.id, fx.org.id, {
      setup: ANA_CLAUDE(w.mac),
      agentIds: [w.dev],
    });
    const before = applied[0]?.before;
    expect(before).toEqual({
      brain: "model",
      model: dev.model,
      key: dev.credentialId,
      contextTokens: dev.contextTokens,
    });
    const remembered = await w.stored();
    if (!before) throw new Error("no before");
    const undone = await plain(deps, fx.owner.id, fx.org.id, {
      setup: before,
      agentIds: [w.dev],
      remember: false,
    });
    expect(undone.map((r) => r.status)).toEqual(["applied"]);
    expect(await w.row(w.dev)).toMatchObject({ brain: "model", model: dev.model, credentialId: dev.credentialId });
    expect(await w.stored()).toEqual(remembered);
  });

  test("Desfazer puts back the speed and the Autonomia the setup changed, also on an agent whose AI stayed", async () => {
    const w = await world();
    const { fx, deps } = w;
    const use = (setup: AgentSetupInput, remember?: boolean) =>
      applyAgentSetup(deps, fx.owner.id, fx.org.id, {
        setup,
        agentIds: [w.dev],
        ...(remember === undefined ? {} : { remember }),
      });
    await use(ANA_CLAUDE(w.mac));
    const was = await w.row(w.dev);
    const [fast] = await use({ ...ANA_CLAUDE(w.mac), speed: "fast", autonomy: "never" });
    expect(await w.row(w.dev)).toMatchObject({ brainSpeed: "fast", missionCommandApproval: "never" });
    expect(fast?.before).toMatchObject({ brain: "claude_code", speed: was.brainSpeed, autonomy: "low_risk_auto" });
    if (!fast?.before) throw new Error("no before");
    await use(fast.before, false);
    expect(await w.row(w.dev)).toMatchObject({ brainSpeed: was.brainSpeed, missionCommandApproval: "low_risk_auto" });
    // Only its Autonomia changed: Desfazer has that to put back too.
    const [autonomyOnly] = await use({ ...ANA_CLAUDE(w.mac), autonomy: "always" });
    expect(autonomyOnly).toMatchObject({ status: "same", before: { autonomy: "low_risk_auto" } });
    if (!autonomyOnly?.before) throw new Error("no before");
    await use(autonomyOnly.before, false);
    expect(await w.row(w.dev)).toMatchObject({ missionCommandApproval: "low_risk_auto" });
  });

  test("Desfazer puts back an agent that answered its owner alone as such, never opening it to others", async () => {
    const w = await world();
    const { fx, deps } = w;
    const use = (setup: AgentSetupInput) =>
      applyAgentSetup(deps, fx.owner.id, fx.org.id, { setup, agentIds: [w.theo], remember: false });
    await use({ ...ANA_CLAUDE(w.mac), onlyOwner: true });
    expect(await w.row(w.theo)).toMatchObject({ brain: "claude_code", audienceMode: "owner" });
    const [opened] = await use({ ...ANA_CLAUDE(w.mac), onlyOwner: false });
    expect((await w.row(w.theo)).audienceMode).not.toBe("owner");
    expect(opened?.before).toMatchObject({ brain: "claude_code", onlyOwner: true });
    if (!opened?.before) throw new Error("no before");
    await use(opened.before);
    expect(await w.row(w.theo)).toMatchObject({ audienceMode: "owner" });
    // One that answered others goes back without the switch: opening a plan to others is its owner's to do.
    await use({ ...ANA_CLAUDE(w.mac), onlyOwner: false });
    const [open] = await use({ ...ANA_CLAUDE(w.mac), model: "sonnet" });
    expect(open?.before).toMatchObject({ brain: "claude_code" });
    expect(open?.before).not.toHaveProperty("onlyOwner");
  });

  test("Desfazer puts an agent on its computer's own sign-in back answering others, and says when one isn't back", async () => {
    const w = await world();
    const { fx, deps } = w;
    const use = (setup: AgentSetupInput, agentIds = [w.theo], remember?: false) =>
      applyAgentSetup(deps, fx.owner.id, fx.org.id, { setup, agentIds, ...(remember === false ? { remember } : {}) });
    await use({ ...ANA_CLAUDE(w.mac), account: null, onlyOwner: false });
    expect(await w.row(w.theo)).toMatchObject({ brain: "claude_code", brainAccountId: null, audienceMode: "everyone" });
    const [api] = await use({ brain: "model", model: "claude-opus-5-5", key: fx.credential.id });
    expect(await w.row(w.theo)).toMatchObject({ brain: "model", audienceMode: "everyone" });
    expect(api?.before).toMatchObject({ brain: "claude_code", account: null, onlyOwner: false });
    if (!api?.before) throw new Error("no before");
    const [back] = await use(api.before, [w.theo], false);
    expect(back?.status).toBe("applied");
    expect(back).not.toHaveProperty("differs");
    expect(await w.row(w.theo)).toMatchObject({ brain: "claude_code", brainAccountId: null, audienceMode: "everyone" });
    // Zoe keeps Bia's plan: it took the rest, its account isn't back.
    const [zoe] = await use({ ...ANA_CLAUDE(w.mac), model: "sonnet" }, [w.zoe], false);
    expect(zoe).toMatchObject({ status: "applied", keeps: { account: "GLM Coding" }, differs: true });
  });

  test("Desfazer counts an agent put back on a plan lent to it by someone other than its owner as back", async () => {
    const w = await world();
    const { fx, deps, caio, bia } = w;
    await fx.db.update(schema.machineAccounts).set({ shared: true }).where(eq(schema.machineAccounts.id, BIAS));
    await fx.db
      .update(schema.agents)
      .set({ ownerUserId: caio.id, brainAccountLentBy: bia.id })
      .where(eq(schema.agents.id, w.zoe));
    const was = await w.row(w.zoe);
    const [sonnet] = await applyAgentSetup(deps, fx.owner.id, fx.org.id, {
      setup: { ...ANA_CLAUDE(w.mac), model: "sonnet" },
      agentIds: [w.zoe],
    });
    expect(sonnet).toMatchObject({ status: "applied", keeps: { account: "GLM Coding" } });
    if (!sonnet?.before) throw new Error("no before");
    const [back] = await plain(deps, fx.owner.id, fx.org.id, {
      setup: sonnet.before,
      agentIds: [w.zoe],
      remember: false,
    });
    expect(back?.status).toBe("applied");
    expect(back).not.toHaveProperty("differs");
    expect(await w.row(w.zoe)).toMatchObject({
      brainAccountId: BIAS,
      brainModel: was.brainModel,
      brainEffort: was.brainEffort,
    });
  });

  test("a new owner sends an agent off a plan that isn't theirs; with its owner back, the AI from before puts it back", async () => {
    const w = await world();
    const { fx, deps, caio, bia } = w;
    const zoe = await w.row(w.zoe);
    const moved = await updateAgent(fx.db, caio.id, fx.org.id, w.zoe, { ownerUserId: caio.id });
    expect(moved).toMatchObject({ brain: "model", brainAccountId: null });
    const before = aiBeforeOwnerChange(zoe, moved);
    expect(before).toMatchObject({ brain: "claude_code", machineId: w.mac, account: BIAS });
    if (!before) throw new Error("no before");
    // Its owner back: that change leaves its AI (the API) as it is, nothing more to put back.
    const owned = await updateAgent(fx.db, caio.id, fx.org.id, w.zoe, { ownerUserId: bia.id });
    expect(aiBeforeOwnerChange(moved, owned)).toBeNull();
    const [back] = await plain(deps, caio.id, fx.org.id, { setup: before, agentIds: [w.zoe], remember: false });
    expect(back?.status).toBe("applied");
    expect(await w.row(w.zoe)).toMatchObject({ ownerUserId: bia.id, brain: "claude_code", brainAccountId: BIAS });
    // An agent on the API keeps it with any owner: nothing to put back.
    const dev = await w.row(w.dev);
    expect(
      aiBeforeOwnerChange(dev, await updateAgent(fx.db, caio.id, fx.org.id, w.dev, { ownerUserId: bia.id })),
    ).toBeNull();
  });

  test("Velocidade goes to the agents picked, never into what new agents start with; left out, each keeps its own", async () => {
    const w = await world();
    const setup = { ...ANA_CLAUDE(w.mac), speed: "fast" };
    const ids = [w.dev];
    await plain(w.deps, w.fx.owner.id, w.fx.org.id, { setup, agentIds: ids });
    expect(await w.row(w.dev)).toMatchObject({ brainSpeed: "fast" });
    expect(await w.stored()).not.toHaveProperty("speed");
    expect(await plain(w.deps, w.fx.owner.id, w.fx.org.id, { setup, agentIds: ids })).toEqual([
      { agentId: w.dev, status: "same" },
    ]);
    await plain(w.deps, w.fx.owner.id, w.fx.org.id, { setup: ANA_CLAUDE(w.mac), agentIds: ids });
    expect(await w.row(w.dev)).toMatchObject({ brainSpeed: "fast" });
    await expect(
      applyAgentSetup(w.deps, w.fx.owner.id, w.fx.org.id, { setup: { ...setup, speed: "turbo" }, agentIds: ids }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  test("a model the other plan has: the agent keeps its owner's plan and takes the rest", async () => {
    const w = await world();
    const sonnet = { ...ANA_CLAUDE(w.mac), model: "sonnet", contextTokens: 400_000 };
    const [zoe] = await plain(w.deps, w.fx.owner.id, w.fx.org.id, { setup: sonnet, agentIds: [w.zoe] });
    expect(zoe).toEqual({ agentId: w.zoe, status: "applied", keeps: { account: "GLM Coding" } });
    expect(await w.row(w.zoe)).toMatchObject({
      brainAccountId: BIAS,
      brainModel: "sonnet",
      brainEffort: "high",
      contextTokens: 400_000,
    });
    // Nobody took it whole: new agents don't start with it.
    expect(await w.stored()).toBeNull();
  });

  test("a plan everyone may use goes to every agent picked at once, whoever owns it, as one agent at a time does", async () => {
    const w = await world();
    const { fx, deps, caio } = w;
    await fx.db.update(schema.machineAccounts).set({ useMode: "everyone" }).where(eq(schema.machineAccounts.id, ANAS));
    // Theo is nobody's; Zoe is Bia's and thinks with Bia's plan.
    await fx.db.update(schema.agents).set({ ownerUserId: null }).where(eq(schema.agents.id, w.theo));
    const setup = { ...ANA_CLAUDE(w.mac), model: null };
    const ids = [w.dev, w.theo, w.zoe];
    for (const preview of [true, false])
      expect(await plain(deps, caio.id, fx.org.id, { setup, agentIds: ids, preview })).toEqual(
        ids.map((agentId) => ({ agentId, status: "applied" as const })),
      );
    for (const id of ids) expect(await w.row(id)).toMatchObject({ brain: "claude_code", brainAccountId: ANAS });
  });

  test("only the account changes: each agent keeps its model, effort and context where the new one runs it", async () => {
    const w = await world();
    const { fx, deps } = w;
    // Ana's second Claude and a GLM Coding plan of hers: Dev thinks with the first, Theo with the plan, both pinned.
    const SECOND = "0193dddd-0000-4000-8000-0000000000a2";
    const PLAN = "0193dddd-0000-4000-8000-0000000000a3";
    const claude = {
      orgId: fx.org.id,
      machineId: w.mac,
      kind: "claude_code" as const,
      status: "active" as const,
      createdBy: fx.owner.id,
      shared: true,
    };
    await fx.db.insert(schema.machineAccounts).values([
      { ...claude, id: SECOND, label: "Personal" },
      { ...claude, id: PLAN, label: "GLM Coding", provider: "zai" },
    ]);
    const own = { brain: "claude_code" as const, brainModel: "sonnet", brainEffort: "high", contextTokens: 400_000 };
    const set = (id: string, brainAccountId: string) =>
      fx.db
        .update(schema.agents)
        .set({ ...own, brainAccountId })
        .where(eq(schema.agents.id, id));
    await set(w.dev, SECOND);
    await set(w.theo, PLAN);
    const setup = { ...ANA_CLAUDE(w.mac), model: null, effort: null, accountOnly: true };
    const ids = [w.dev, w.theo, w.zoe];
    const done = await applyAgentSetup(deps, fx.owner.id, fx.org.id, { setup, agentIds: ids });
    expect(done.map(({ before: _, ...r }) => r)).toEqual([
      { agentId: w.dev, status: "applied" },
      { agentId: w.theo, status: "applied" },
      // Bia's Zoe has a plan of hers: there is no rest of a setup to take.
      { agentId: w.zoe, status: "skipped", reason: "account_owner", params: { owner: "ana" } },
    ]);
    expect(await w.row(w.dev)).toMatchObject({ ...own, brainAccountId: ANAS });
    // Another plan's models aren't Claude's: Theo starts on the default, with the effort and the context it had.
    expect(await w.row(w.theo)).toMatchObject({ ...own, brainAccountId: ANAS, brainModel: null });
    expect(await plain(deps, fx.owner.id, fx.org.id, { setup, agentIds: [w.dev] })).toEqual([
      { agentId: w.dev, status: "same" },
    ]);
    const before = done[1]?.before;
    if (!before) throw new Error("no before");
    await plain(deps, fx.owner.id, fx.org.id, { setup: before, agentIds: [w.theo], remember: false });
    expect(await w.row(w.theo)).toMatchObject({ ...own, brainAccountId: PLAN });
    await expect(
      applyAgentSetup(deps, fx.owner.id, fx.org.id, { setup: { ...setup, accountOnly: false }, agentIds: ids }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  test("only the key changes: an agent keeps its model where the key runs it, else it goes to Automático", async () => {
    const w = await world();
    const { fx, deps } = w;
    const key = (provider: "openai" | "anthropic", label: string) =>
      createCredential(fx.db, fx.keyWrapper, fx.owner.id, fx.org.id, { provider, label, apiKey: `sk-${label}` });
    const other = await key("openai", "ChatGPT");
    const second = await key("anthropic", "Claude 2");
    const use = (key: string) =>
      plain(deps, fx.owner.id, fx.org.id, {
        setup: { brain: "model", model: "auto", key, accountOnly: true },
        agentIds: [w.theo],
      });
    await fx.db.update(schema.agents).set({ contextTokens: 200_000 }).where(eq(schema.agents.id, w.theo));
    expect(await use(second.id)).toEqual([{ agentId: w.theo, status: "applied" }]);
    const kept = { brain: "model", model: "claude-sonnet-5-5", contextTokens: 200_000 };
    expect(await w.row(w.theo)).toMatchObject({ ...kept, credentialId: second.id });
    expect(await use(second.id)).toEqual([{ agentId: w.theo, status: "same" }]);
    expect(await use(other.id)).toEqual([{ agentId: w.theo, status: "applied" }]);
    expect(await w.row(w.theo)).toMatchObject({ ...kept, model: "auto", credentialId: other.id });
  });

  test("an agent on another computer, or a setup whose computer is gone, takes nothing", async () => {
    const w = await world();
    await w.fx.db.update(schema.agents).set({ brain: "claude_code" }).where(eq(schema.agents.id, w.lia));
    const use = (setup: Record<string, unknown>) =>
      applyAgentSetup(w.deps, w.fx.owner.id, w.fx.org.id, { setup, agentIds: [w.lia] });
    expect(await use(ANA_CLAUDE(w.mac))).toEqual([
      { agentId: w.lia, status: "skipped", reason: "other_computer", params: { computer: "PC" } },
    ]);
    expect(await use({ ...ANA_CLAUDE(w.mac), machineId: "0193dddd-0000-4000-8000-00000000dead" })).toEqual([
      { agentId: w.lia, status: "skipped", reason: "failed" },
    ]);
    expect(await w.row(w.lia)).toMatchObject({ brain: "claude_code", brainModel: null, brainEffort: null });
    // Nobody took it: new agents don't start with it.
    expect(await w.stored()).toBeNull();
  });

  test("who may: a member only their own agents, an API model only admins, one agent's sign-in for one", async () => {
    const w = await world();
    const { fx, deps, bia, caio } = w;
    const api = { brain: "model", model: "claude-opus-5-5", key: fx.credential.id };
    expect(await plain(deps, bia.id, fx.org.id, { setup: api, agentIds: [w.dev, w.zoe] })).toEqual([
      { agentId: w.dev, status: "skipped", reason: "not_allowed" },
      { agentId: w.zoe, status: "skipped", reason: "admins_only" },
    ]);
    // Nothing taken, nothing kept for new agents.
    expect(await w.stored()).toBeNull();
    // An admin changes the model and key of anyone's agent; Zoe leaves Bia's plan for the API.
    expect(await plain(deps, caio.id, fx.org.id, { setup: api, agentIds: [w.zoe] })).toEqual([
      { agentId: w.zoe, status: "applied" },
    ]);
    expect(await w.row(w.zoe)).toMatchObject({
      brain: "model",
      model: "claude-opus-5-5",
      credentialId: fx.credential.id,
    });
    expect(await w.stored()).toEqual({
      brain: "model",
      model: "claude-opus-5-5",
      key: fx.credential.id,
      contextTokens: null,
      autonomy: null,
    });

    // Ana keeps her plan to her own agents: an admin gives it to hers (Theo), never to Bia's Zoe.
    const byAdmin = (setup: AgentSetupInput) =>
      applyAgentSetup(deps, caio.id, fx.org.id, { setup, agentIds: [w.theo, w.zoe], preview: true });
    expect(await byAdmin(ANA_CLAUDE(w.mac))).toEqual([
      { agentId: w.theo, status: "applied" },
      { agentId: w.zoe, status: "skipped", reason: "account_owner", params: { owner: "ana" } },
    ]);
    // So does the MacBook's own sign-in: she connected it.
    expect(await byAdmin({ ...ANA_CLAUDE(w.mac), account: null })).toEqual([
      { agentId: w.theo, status: "applied" },
      { agentId: w.zoe, status: "skipped", reason: "account_owner", params: { owner: "ana" } },
    ]);
    expect(await plain(deps, fx.owner.id, fx.org.id, { setup: ANA_CLAUDE(w.mac), agentIds: [w.zoe] })).toEqual([
      { agentId: w.zoe, status: "skipped", reason: "account_owner", params: { owner: "ana" } },
    ]);

    // A sign-in made for one agent thinks for that one: Theo can't share Dev's.
    await fx.db.update(schema.machineAccounts).set({ shared: false }).where(eq(schema.machineAccounts.id, ANAS));
    // In the order asked: the first one takes it, also in a preview.
    const first = (agentIds: string[]) =>
      applyAgentSetup(deps, fx.owner.id, fx.org.id, { setup: ANA_CLAUDE(w.mac), agentIds, preview: true });
    expect(await first([w.theo, w.dev])).toEqual([
      { agentId: w.theo, status: "applied" },
      { agentId: w.dev, status: "skipped", reason: "account_single", params: { agent: "Theo" } },
    ]);
    expect(await first([w.dev, w.theo])).toEqual([
      { agentId: w.dev, status: "applied" },
      { agentId: w.theo, status: "skipped", reason: "account_single", params: { agent: "Dev" } },
    ]);
    await setAgentBrain(deps, fx.owner.id, fx.org.id, w.dev, { brain: "claude_code", account: ANAS });
    expect(await plain(deps, fx.owner.id, fx.org.id, { setup: ANA_CLAUDE(w.mac), agentIds: [w.dev, w.theo] })).toEqual([
      { agentId: w.dev, status: "applied" },
      { agentId: w.theo, status: "skipped", reason: "account_single", params: { agent: "Dev" } },
    ]);
  });
});

describe("Usar em outros agentes on someone else's plan (ADR 0059 §5)", () => {
  // On a plan account its "Atender todos" opens (`ACCOUNT_OPENED_JOB`); on a computer's own sign-in, the agent.
  const planJobs = (w: Awaited<ReturnType<typeof world>>) =>
    w.fx.db
      .select()
      .from(schema.outbox)
      .where(inArray(schema.outbox.kind, [PLAN_OPENED_JOB, ACCOUNT_OPENED_JOB]));

  test("an admin letting more people talk to Ana's agent on her plan: the preview says so, and Ana gets an email", async () => {
    const w = await world();
    const { fx, deps, caio } = w;
    const open = { ...ANA_CLAUDE(w.mac), onlyOwner: false };
    const use = (userId: string, setup: AgentSetupInput, preview?: boolean) =>
      plain(deps, userId, fx.org.id, { setup, agentIds: [w.theo], ...(preview ? { preview } : {}) });
    expect(await use(caio.id, open, true)).toEqual([{ agentId: w.theo, status: "applied", opensPlan: true }]);
    // The MacBook's own sign-in is Ana's plan too: she connected it.
    expect(await use(caio.id, { ...open, account: null }, true)).toEqual([
      { agentId: w.theo, status: "applied", opensPlan: true },
    ]);
    // Only its owner, or Ana herself: nothing to ask.
    expect(await use(caio.id, { ...open, onlyOwner: true }, true)).toEqual([{ agentId: w.theo, status: "applied" }]);
    expect(await use(fx.owner.id, open, true)).toEqual([{ agentId: w.theo, status: "applied" }]);
    expect(await planJobs(w)).toHaveLength(0);
    expect(await use(caio.id, open)).toEqual([{ agentId: w.theo, status: "applied", opensPlan: true }]);
    expect(await planJobs(w)).toHaveLength(1);
  });
});

describe("new agents start with the last setup", () => {
  test("the last Quem pensa saved or used on others, as it stands; only for whoever creates agents", async () => {
    const w = await world();
    const { fx, deps, bia, caio } = w;
    expect(await getNewAgentSetup(deps, fx.owner.id, fx.org.id)).toBeNull();
    // A Quem pensa saved is the person's latest choice.
    await setAgentBrain(deps, fx.owner.id, fx.org.id, w.dev, {
      brain: "claude_code",
      account: ANAS,
      model: "opus",
      effort: "high",
    });
    // Where it thinks carries over; the model and effort start on Automático, never the other agent's pin.
    expect(await getNewAgentSetup(deps, fx.owner.id, fx.org.id)).toEqual({
      brain: "claude_code",
      model: "auto",
      key: null,
      contextTokens: null,
      computer: { machineId: w.mac, name: "MacBook" },
      account: {
        id: ANAS,
        label: "Claude",
        named: false,
        email: null,
        plan: null,
        provider: null,
        mine: true,
        free: true,
      },
      ownSignIn: true,
      effort: "auto",
      autonomy: null,
    });
    // Anyone else sees whose it is: a plan thinks only for its owner's agents.
    expect((await getNewAgentSetup(deps, caio.id, fx.org.id))?.account).toMatchObject({ mine: false });
    await expect(getNewAgentSetup(deps, bia.id, fx.org.id)).rejects.toBeInstanceOf(ForbiddenError);

    // An API model chosen for an agent on the API is a choice too.
    await updateAgent(fx.db, fx.owner.id, fx.org.id, w.theo, { model: "claude-haiku-5-5" });
    expect(await getNewAgentSetup(deps, fx.owner.id, fx.org.id)).toEqual({
      brain: "model",
      model: "auto",
      key: null,
      contextTokens: null,
      autonomy: null,
    });
    // Used on others, the setup itself.
    await plain(deps, fx.owner.id, fx.org.id, { setup: ANA_CLAUDE(w.mac), agentIds: [w.theo] });
    expect((await getNewAgentSetup(deps, fx.owner.id, fx.org.id))?.account?.id).toBe(ANAS);
    // Its account gone, there is nothing to start with.
    await releaseAgents(fx.db, fx.org.id, [ANAS]);
    await fx.db.delete(schema.machineAccounts).where(eq(schema.machineAccounts.id, ANAS));
    expect(await getNewAgentSetup(deps, fx.owner.id, fx.org.id)).toBeNull();
  });

  test("Criar agente's own pick counts: a fixed model or a key, not Automático, not an import's model", async () => {
    const w = await world();
    const { fx } = w;
    const make = (handle: string, model?: string, remember = true) =>
      createAgent(
        fx.db,
        fx.owner.id,
        fx.org.id,
        { name: handle, handle, ...(model ? { model } : {}) },
        NEW_AGENT_DEFAULTS,
        {
          remember,
        },
      );
    await make("eva");
    expect(await w.stored()).toBeNull();
    await make("ivo", "claude-haiku-5-5");
    expect(await w.stored()).toEqual({
      brain: "model",
      model: "claude-haiku-5-5",
      key: null,
      contextTokens: null,
      autonomy: null,
    });
    await make("rui", "claude-opus-5-5", false);
    expect((await w.stored())?.model).toBe("claude-haiku-5-5");
  });

  test("set only by whoever creates agents, and on the API only by an admin", async () => {
    const w = await world();
    const { fx, deps, bia } = w;
    const glm = { brain: "claude_code", machineId: w.mac, account: BIAS, model: null, effort: "high" };
    // Bia can't create agents: her own agent takes her plan, new agents don't start with it.
    expect(await plain(deps, bia.id, fx.org.id, { setup: glm, agentIds: [w.zoe] })).toEqual([
      { agentId: w.zoe, status: "applied" },
    ]);
    expect(await w.stored()).toBeNull();
    // Once she may (but isn't an admin), her plan counts, and an API model she picks doesn't.
    await fx.db
      .update(schema.orgRoles)
      .set({ permissions: sql`array_append(${schema.orgRoles.permissions}, 'create_agents')` })
      .where(and(eq(schema.orgRoles.orgId, fx.org.id), eq(schema.orgRoles.kind, "everyone")));
    await setAgentBrain(deps, bia.id, fx.org.id, w.zoe, { effort: "max" });
    expect(await w.stored()).toMatchObject({ brain: "claude_code", account: BIAS, effort: "max" });
    await createAgent(
      fx.db,
      bia.id,
      fx.org.id,
      { name: "Ivo", handle: "ivo", model: "claude-haiku-5-5" },
      NEW_AGENT_DEFAULTS,
      {
        remember: true,
      },
    );
    expect(await w.stored()).toMatchObject({ brain: "claude_code", account: BIAS });
  });
});

describe("the Autonomia goes with the setup", () => {
  const autonomyAudits = (w: Awaited<ReturnType<typeof world>>, id: string) =>
    w.fx.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.action, "agent.mission_command_approval"), eq(schema.auditLog.targetId, id)));

  test("the preview says each agent's change; one that can't take the AI still takes the Autonomia", async () => {
    const w = await world();
    const { fx, deps } = w;
    await fx.db
      .update(schema.agents)
      .set({ missionCommandApproval: "always" })
      .where(inArray(schema.agents.id, [w.theo, w.lia]));
    const setup = { ...ANA_CLAUDE(w.mac), autonomy: "never" };
    const ids = [w.dev, w.theo, w.lia, w.zoe];
    const onPc = { agentId: w.lia, status: "skipped", reason: "other_computer", params: { computer: "PC" } } as const;
    const expected: SetupResult[] = [
      { agentId: w.dev, status: "applied", autonomy: { from: "low_risk_auto", to: "never" } },
      { agentId: w.theo, status: "applied", autonomy: { from: "always", to: "never" } },
      { ...onPc, autonomy: { from: "always", to: "never" } },
      {
        agentId: w.zoe,
        status: "skipped",
        reason: "model_missing",
        params: { plan: "GLM Coding", model: "Opus 5.5" },
        autonomy: { from: "low_risk_auto", to: "never" },
      },
    ];
    expect(await plain(deps, fx.owner.id, fx.org.id, { setup, agentIds: ids, preview: true })).toEqual(expected);
    expect(await w.row(w.dev)).toMatchObject({ missionCommandApproval: null });
    expect(await autonomyAudits(w, w.dev)).toHaveLength(0);

    expect(await plain(deps, fx.owner.id, fx.org.id, { setup, agentIds: ids })).toEqual(expected);
    for (const id of ids) {
      expect(await w.row(id)).toMatchObject({ missionCommandApproval: "never" });
      // Set by the editor of one agent's Autonomia, audited as its own change.
      const [audit] = await autonomyAudits(w, id);
      expect(audit?.details).toMatchObject({ to: "never", via: "setup" });
    }
    // Lia and Zoe keep their AI.
    expect(await w.row(w.lia)).toMatchObject({ brain: "model", machineId: w.pc });
    expect(await w.row(w.zoe)).toMatchObject({ brainAccountId: BIAS, brainModel: null });
    expect(await w.stored()).toMatchObject({ account: ANAS, autonomy: "never" });
    expect(await getNewAgentSetup(deps, fx.owner.id, fx.org.id)).toMatchObject({ autonomy: "never" });
    // Only the Autonomia taken is not a setup new agents start with.
    const always = { ...setup, autonomy: "always" };
    expect(await plain(deps, fx.owner.id, fx.org.id, { setup: always, agentIds: [w.lia] })).toEqual([
      { ...onPc, autonomy: { from: "never", to: "always" } },
    ]);
    expect(await w.stored()).toMatchObject({ autonomy: "never" });

    // Already thinking this way, it takes the Autonomia alone.
    await fx.db.update(schema.agents).set({ missionCommandApproval: "always" }).where(eq(schema.agents.id, w.dev));
    expect(await plain(deps, fx.owner.id, fx.org.id, { setup, agentIds: [w.dev] })).toEqual([
      { agentId: w.dev, status: "same", autonomy: { from: "always", to: "never" } },
    ]);
    expect(await plain(deps, fx.owner.id, fx.org.id, { setup, agentIds: [w.dev] })).toEqual([
      { agentId: w.dev, status: "same" },
    ]);
    // Left out of the setup, each keeps its own; the default is no Autonomia for new agents to start with.
    expect(await plain(deps, fx.owner.id, fx.org.id, { setup: ANA_CLAUDE(w.mac), agentIds: [w.dev] })).toEqual([
      { agentId: w.dev, status: "same" },
    ]);
    await plain(deps, fx.owner.id, fx.org.id, {
      setup: { ...setup, autonomy: "low_risk_auto" },
      agentIds: [w.dev],
    });
    expect(await w.stored()).toMatchObject({ autonomy: "low_risk_auto" });
    expect(await getNewAgentSetup(deps, fx.owner.id, fx.org.id)).toMatchObject({ autonomy: null });
  });

  test("one that already thinks so on its own account takes the Autonomia, and new agents don't start with it", async () => {
    const w = await world();
    const { fx, deps } = w;
    // Zoe already thinks this way, on Bia's plan; Dev takes all of it.
    const setup = { ...ANA_CLAUDE(w.mac), model: null, effort: null, autonomy: "never" };
    expect(await plain(deps, fx.owner.id, fx.org.id, { setup, agentIds: [w.zoe, w.dev] })).toEqual([
      { agentId: w.zoe, status: "same", autonomy: { from: "low_risk_auto", to: "never" } },
      { agentId: w.dev, status: "applied", autonomy: { from: "low_risk_auto", to: "never" } },
    ]);
    expect(await w.stored()).toMatchObject({ account: ANAS, autonomy: "never" });
    // Zoe alone: her Autonomia changes, the setup new agents start with doesn't.
    await plain(deps, fx.owner.id, fx.org.id, { setup: { ...setup, autonomy: "always" }, agentIds: [w.zoe] });
    expect(await w.row(w.zoe)).toMatchObject({ brainAccountId: BIAS, missionCommandApproval: "always" });
    expect(await w.stored()).toMatchObject({ account: ANAS, autonomy: "never" });
  });

  test("only where the person may set it by hand: a member on their own agents, an admin on anyone's", async () => {
    const w = await world();
    const { fx, deps, bia, caio } = w;
    const glm = {
      brain: "claude_code",
      machineId: w.mac,
      account: BIAS,
      model: null,
      effort: "high",
      autonomy: "never",
    };
    expect(await plain(deps, bia.id, fx.org.id, { setup: glm, agentIds: [w.dev, w.zoe] })).toEqual([
      { agentId: w.dev, status: "skipped", reason: "not_allowed" },
      { agentId: w.zoe, status: "applied", autonomy: { from: "low_risk_auto", to: "never" } },
    ]);
    expect(await w.row(w.dev)).toMatchObject({ missionCommandApproval: null });
    expect(await w.row(w.zoe)).toMatchObject({ missionCommandApproval: "never" });
    const api = { brain: "model", model: "claude-opus-5-5", autonomy: "always" };
    expect(await plain(deps, caio.id, fx.org.id, { setup: api, agentIds: [w.zoe] })).toEqual([
      { agentId: w.zoe, status: "applied", autonomy: { from: "never", to: "always" } },
    ]);
    expect(await w.row(w.zoe)).toMatchObject({ missionCommandApproval: "always" });
    // Bia's own agent takes it even where its AI can't; Ana's takes nothing from her.
    const onPc = { brain: "claude_code", machineId: w.pc, account: null, autonomy: "never" };
    expect(await plain(deps, bia.id, fx.org.id, { setup: onPc, agentIds: [w.dev, w.zoe] })).toEqual([
      { agentId: w.dev, status: "skipped", reason: "not_allowed" },
      {
        agentId: w.zoe,
        status: "skipped",
        reason: "other_computer",
        params: { computer: "MacBook" },
        autonomy: { from: "always", to: "never" },
      },
    ]);
    expect(await w.row(w.dev)).toMatchObject({ missionCommandApproval: null });
    await expect(
      applyAgentSetup(deps, caio.id, fx.org.id, { setup: { ...api, autonomy: "sometimes" }, agentIds: [w.zoe] }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  test("a new agent starts with an Autonomia only from an admin or its own owner", async () => {
    const w = await world();
    const { fx, bia } = w;
    await fx.db
      .update(schema.orgRoles)
      .set({ permissions: sql`array_append(${schema.orgRoles.permissions}, 'create_agents')` })
      .where(and(eq(schema.orgRoles.orgId, fx.org.id), eq(schema.orgRoles.kind, "everyone")));
    const make = (by: string, handle: string, ownerUserId?: string | null) =>
      createAgent(
        fx.db,
        by,
        fx.org.id,
        {
          name: handle,
          handle,
          model: "claude-haiku-5-5",
          ...(ownerUserId !== undefined ? { ownerUserId } : {}),
          autonomy: "never",
        },
        NEW_AGENT_DEFAULTS,
        { remember: true },
      );
    expect((await make(bia.id, "ivo")).missionCommandApproval).toBe("never");
    // Someone else's agent, or nobody's: she couldn't set it there by hand.
    await expect(make(bia.id, "rui", fx.owner.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(make(bia.id, "lua", null)).rejects.toBeInstanceOf(ForbiddenError);
    const eva = await make(fx.owner.id, "eva", bia.id);
    expect(eva.missionCommandApproval).toBe("never");
    const [created] = await fx.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.action, "agent.created"), eq(schema.auditLog.targetId, eva.id)));
    expect(created?.details).toMatchObject({ autonomy: "never" });
    // Created on a model picked, it is the last setup, with its Autonomia.
    expect(await w.stored()).toMatchObject({ model: "claude-haiku-5-5", autonomy: "never" });
  });
});

test("a setup's model fits Claude's own sign-in when it is a name the CLI lists, never on a coding plan", () => {
  expect(modelFits("claude_code", "zephyr", undefined)).toBe(true);
  expect(modelFits("claude_code", "claude-opus-4-8", undefined)).toBe(true);
  expect(modelFits("claude_code", "zephyr", planOf("zai"))).toBe(false);
  expect(modelFits("claude_code", "deepseek-v4.1-flash", undefined)).toBe(false);
});

test("a proposed agent's role may say what it does in full, not a word or two", async () => {
  // The tools depend on whose run it is (the right hand gets one more, ADR 0137): an ordinary agent's.
  const fx = await setup();
  f = fx;
  const tools = await createSetupToolSource({}).tools({
    db: fx.db,
    orgId: fx.org.id,
    agentId: fx.agent.id,
  } as ToolContext);
  const props = tools.find((t) => t.name === PROPOSE_AGENT_TOOL)?.inputSchema.properties as
    | Record<string, { maxLength?: number; description?: string }>
    | undefined;
  expect(props?.role?.maxLength).toBe(200);
  expect(props?.role?.description).not.toMatch(/few words|Designer\)/);
});
