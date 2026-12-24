import { afterEach, describe, expect, test } from "bun:test";
import { ACCOUNTS_PROTOCOL } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import { type AiStatusDeps, applyAgentSetup, releaseAccountAgents } from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/**
 * An account's "Agentes" (ADR 0059, addendum 2026-12-08): an agent taken off an account goes where it would if the
 * account were removed, a preview says where first, and only who manages the account or the agent takes it off.
 */

let f: Fixture;
afterEach(() => {
  const fx: Fixture | undefined = f;
  f = undefined as unknown as Fixture;
  return fx?.close();
});

const WALTERS = "0193abab-0000-4000-8000-0000000000b1";
const WALTERS_2 = "0193abab-0000-4000-8000-0000000000b2";

async function world() {
  f = await setup();
  const fx = f;
  const { machineId } = await pairMachine({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, {
    name: "MacBook",
    protocol: ACCOUNTS_PROTOCOL,
  });
  const walter = await addMember(fx.db, fx.org.id, "member", "walter");
  const ana = await addMember(fx.db, fx.org.id, "member", "ana");
  const account = (id: string, createdBy: string) =>
    fx.db.insert(schema.machineAccounts).values({
      id,
      orgId: fx.org.id,
      machineId,
      kind: "claude_code",
      label: `Conta ${id.slice(-2)}`,
      status: "active",
      createdBy,
      shared: true,
    });
  await account(WALTERS, walter.id);
  const agent = async (handle: string, ownerUserId: string) => {
    const [row] = await fx.db
      .insert(schema.agents)
      .values({ orgId: fx.org.id, name: handle, handle, model: "claude-sonnet-4-5", ownerUserId })
      .returning();
    if (!row) throw new Error("no agent");
    await fx.db
      .update(schema.agents)
      .set({ brain: "claude_code", brainAccountId: WALTERS, machineId })
      .where(eq(schema.agents.id, row.id));
    return row.id;
  };
  const now = async (id: string) => {
    const [row] = await fx.db
      .select({ brain: schema.agents.brain, account: schema.agents.brainAccountId })
      .from(schema.agents)
      .where(eq(schema.agents.id, id));
    return row;
  };
  return { fx, walter, ana, account, agent, now, deps: { db: fx.db, pubsub: fx.pubsub } };
}

describe("an account's Agentes: taking agents off it", () => {
  test("a preview says where each goes and changes nothing; Salvar moves them as removing the account would", async () => {
    const { fx, walter, ana, account, agent, now, deps } = await world();
    const atlas = await agent("atlas", ana.id);
    const lia = await agent("lia", fx.owner.id);
    // Another of Walter's accounts of that kind on that computer: the next one in the order of use.
    await account(WALTERS_2, walter.id);
    const preview = await releaseAccountAgents(deps, walter.id, fx.org.id, WALTERS, {
      agentIds: [atlas, lia],
      preview: true,
    });
    expect(preview.map((r) => [r.agentId, r.status, r.to?.kind])).toEqual([
      [atlas, "moved", "account"],
      [lia, "moved", "account"],
    ]);
    expect(preview[0]?.to).toEqual({ kind: "account", accountId: WALTERS_2, name: "Conta b2" });
    expect(await now(atlas)).toEqual({ brain: "claude_code", account: WALTERS });

    const done = await releaseAccountAgents(deps, walter.id, fx.org.id, WALTERS, { agentIds: [atlas] });
    expect(done.map((r) => r.status)).toEqual(["moved"]);
    expect(await now(atlas)).toEqual({ brain: "claude_code", account: WALTERS_2 });
    const audits = await fx.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.action, "agent.brain"), eq(schema.auditLog.targetId, atlas)));
    expect(audits).toHaveLength(1);
  });

  test("with no other account: its owner's computer's own sign-in, else the API", async () => {
    const { fx, walter, ana, agent, now, deps } = await world();
    // The computer is the workspace owner's: Lia's owner signs in there, Atlas's doesn't.
    const atlas = await agent("atlas", ana.id);
    const lia = await agent("lia", fx.owner.id);
    const done = await releaseAccountAgents(deps, walter.id, fx.org.id, WALTERS, { agentIds: [atlas, lia] });
    expect(done.map((r) => r.to)).toEqual([{ kind: "api" }, { kind: "own" }]);
    expect(await now(atlas)).toEqual({ brain: "model", account: null });
    expect(await now(lia)).toEqual({ brain: "claude_code", account: null });
  });

  test("where nothing can think for it, it says so: no key, or its owner's computer signed out", async () => {
    const { fx, walter, ana, agent, deps } = await world();
    const atlas = await agent("atlas", ana.id);
    const lia = await agent("lia", fx.owner.id);
    const { credentialId, model } = fx.agent;
    await fx.db.update(schema.agents).set({ credentialId, model }).where(eq(schema.agents.id, atlas));
    let loggedIn = true;
    const status = async () => ({
      name: "MacBook",
      online: true,
      execAllowed: true,
      protocol: ACCOUNTS_PROTOCOL,
      executors: { claude: { version: "2.1.300", loggedIn } },
    });
    const ai = { gateway: fx.gateway, machines: { status } } as unknown as Omit<AiStatusDeps, "db">;
    const goes = async () =>
      (
        await releaseAccountAgents({ ...deps, ai }, walter.id, fx.org.id, WALTERS, {
          agentIds: [atlas, lia],
          preview: true,
        })
      ).map((r) => r.to?.kind);
    expect(await goes()).toEqual(["api", "own"]);
    loggedIn = false;
    await fx.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
    expect(await goes()).toEqual(["none", "none"]);
  });

  test("what an agent thought with before comes back whole, its model and effort too", async () => {
    const { fx, walter, agent, now, deps } = await world();
    const bia = await agent("bia", walter.id);
    const pinned = { brainModel: "sonnet", brainEffort: "high" };
    await fx.db.update(schema.agents).set(pinned).where(eq(schema.agents.id, bia));
    const [preview] = await releaseAccountAgents(deps, walter.id, fx.org.id, WALTERS, {
      agentIds: [bia],
      preview: true,
    });
    expect(preview).toEqual({ agentId: bia, status: "moved", to: { kind: "api" } });
    const [done] = await releaseAccountAgents(deps, walter.id, fx.org.id, WALTERS, { agentIds: [bia] });
    expect(await now(bia)).toEqual({ brain: "model", account: null });
    if (!done?.before) throw new Error("no before");
    const back = { setup: done.before, agentIds: [bia], remember: false };
    expect((await applyAgentSetup(deps, walter.id, fx.org.id, back)).map((r) => r.status)).toEqual(["applied"]);
    const [row] = await fx.db.select().from(schema.agents).where(eq(schema.agents.id, bia));
    expect(row).toMatchObject({ brain: "claude_code", brainAccountId: WALTERS, ...pinned });
  });

  test("only who manages the account, or owns or manages the agent, takes it off; others stay", async () => {
    const { fx, walter, ana, agent, now, deps } = await world();
    const atlas = await agent("atlas", ana.id);
    const bia = await agent("bia", walter.id);
    const [elsewhere] = await fx.db
      .insert(schema.agents)
      .values({ orgId: fx.org.id, name: "caio", handle: "caio", model: "claude-sonnet-4-5", ownerUserId: ana.id })
      .returning();
    if (!elsewhere) throw new Error("no agent");
    // Ana neither manages Walter's account nor Bia: only her own Atlas comes off it.
    const done = await releaseAccountAgents(deps, ana.id, fx.org.id, WALTERS, {
      agentIds: [atlas, bia, elsewhere.id],
    });
    expect(done.map((r) => [r.status, r.reason])).toEqual([
      ["moved", undefined],
      ["skipped", "not_allowed"],
      ["skipped", "not_on_account"],
    ]);
    expect(await now(bia)).toEqual({ brain: "claude_code", account: WALTERS });
  });
});
