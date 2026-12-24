import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION, type PlanCredits, type PlanUsage } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import {
  type Brain,
  type BrainEvent,
  type BrainTurn,
  clearPlanLimits,
  createJobHandlers,
  createRoutine,
  drainOutbox,
  listMessages,
  type MachineStatus,
  openPersonAgentDm,
  postPersonMessage,
  runRoutineNow,
  setAgentBrain,
} from "../src";
import { computerBrainUnavailable } from "../src/brains/select";
import {
  listMachineAccounts,
  recheckStuckPlans,
  setAccountCredits,
  setOwnCredits,
  storeOwnUsage,
  syncMachineAccounts,
} from "../src/machine-accounts";
import type { MachineCaller } from "../src/machine-hub";
import { outOfOffice } from "../src/out-of-office";
import { REPARK_STEADY_MS, wakeOnRoom } from "../src/usage-pause";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/**
 * ADR 0118, addenda 2026-12-07 and 2026-12-09: past a ChatGPT plan's full window its owner's agents go on into its
 * credits, as Claude's go on into extra usage, once its owner turned them on (off by default). Never on a lent plan,
 * and a free account of the order comes first. `week` readings are of a plan with them on; `off` strips that.
 */

let f: Fixture;
afterEach(() => {
  clearPlanLimits();
  const fx: Fixture | undefined = f;
  f = undefined as unknown as Fixture;
  return fx?.close();
});

const OWN1 = "0193eeee-0000-4000-8000-00000000c001";
const OWN2 = "0193eeee-0000-4000-8000-00000000c002";
const RESET = new Date(Math.floor(Date.now() / 1000) * 1000 + 3 * 86_400_000).toISOString();
const week = (used: number, credits?: PlanCredits): PlanUsage => ({
  windows: [{ kind: "seven_day", usedPercent: used, resetsAt: RESET }],
  source: "turn",
  at: new Date().toISOString(),
  ...(credits ? { credits } : {}),
  creditsOn: true,
});
const off = ({ creditsOn: _, ...usage }: PlanUsage): PlanUsage => usage;
const SOME: PlanCredits = { left: true, balance: 1250 };
const NONE: PlanCredits = { left: false, balance: 0 };

const status = async (id: string): Promise<MachineStatus> => ({
  id,
  orgId: "org",
  name: "Box",
  online: true,
  execAllowed: true,
  os: "darwin",
  protocol: MACHINE_PROTOCOL_VERSION,
  executors: { codex: { version: "0.172.0", loggedIn: true }, detectedAt: new Date().toISOString() },
});

async function world(usages: Record<string, PlanUsage | null>, options: Parameters<typeof setup>[0] = {}) {
  f = await setup(options);
  const fx = f;
  const { machineId } = await pairMachine({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, {
    name: "Box",
    protocol: MACHINE_PROTOCOL_VERSION,
    exec: true,
  });
  await fx.db
    .update(schema.machines)
    .set({ executors: { codex: { version: "0.172.0", loggedIn: true }, detectedAt: new Date().toISOString() } })
    .where(eq(schema.machines.id, machineId));
  for (const [id, usage] of Object.entries(usages))
    await fx.db.insert(schema.machineAccounts).values({
      id,
      orgId: fx.org.id,
      machineId,
      kind: "codex",
      label: id.slice(-4),
      status: "active",
      createdBy: fx.owner.id,
      shared: true,
      usage,
      creditsOn: usage?.creditsOn === true,
    });
  await fx.db
    .update(schema.agents)
    .set({ machineId, brain: "codex", brainModel: null, brainAccountId: OWN1 })
    .where(eq(schema.agents.id, fx.agent.id));
  const usage = (id: string, next: PlanUsage) =>
    fx.db.update(schema.machineAccounts).set({ usage: next }).where(eq(schema.machineAccounts.id, id));
  return { fx, machineId, usage };
}

const answers: BrainEvent[] = [
  { type: "usage", input: 100, output: 10, source: "plan" },
  { type: "done", text: "Feito." },
];
// The runner's words for `usageLimitExceeded`: no reset of its own.
const refused: BrainEvent[] = [
  { type: "limit" },
  { type: "error", code: "plan_limit", message: "You’ve hit your usage limit.", worked: false },
];

function codex(fx: Fixture, script: (account: string | undefined, n: number) => BrainEvent[] = () => answers) {
  const seen: (string | undefined)[] = [];
  const brain: Brain = {
    kind: "codex",
    async *run(turn: BrainTurn) {
      seen.push(turn.account?.id);
      yield* script(turn.account?.id, seen.length - 1);
    },
  };
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: { codex: () => brain },
    machines: { status },
    planLimitGraceMs: 50,
  });
  return { seen, drain: () => drainOutbox(fx.db, handlers) };
}

const ask = (fx: Fixture, body = "@dev oi") =>
  postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, { body });
const runs = (fx: Fixture) => fx.db.select().from(schema.agentRuns).orderBy(schema.agentRuns.createdAt);
const waits = async (fx: Fixture) =>
  (await runs(fx)).map((r) => {
    const wait = (r.transcript as { waitingForBrain?: { code: string; resetsAt?: string } }).waitingForBrain;
    return r.status === "waiting_input" ? [wait?.code, wait?.resetsAt] : r.status;
  });
const isOut = async (fx: Fixture) => {
  const list = await fx.db.select().from(schema.agents).where(eq(schema.agents.id, fx.agent.id));
  return (await outOfOffice(fx.db, fx.org.id, list)).has(fx.agent.id);
};

async function scheduledSlot(fx: Fixture) {
  const deps = { db: fx.db, pubsub: fx.pubsub, context: fx.context };
  const routine = await createRoutine(deps, fx.owner.id, fx.org.id, {
    name: "Deploys",
    agentId: fx.agent.id,
    prompt: "Check the deploys.",
    target: { type: "channel", channelId: fx.general.id },
    trigger: { type: "schedule", phrase: "todo dia às 8h" },
  });
  await runRoutineNow(deps, fx.owner.id, fx.org.id, routine.id);
  await fx.db
    .update(schema.routineRuns)
    .set({ trigger: "schedule" })
    .where(eq(schema.routineRuns.routineId, routine.id));
}

test("a full week with credits left: replies and a routine's slot go on, and the agent isn't out", async () => {
  const { fx } = await world({ [OWN1]: week(100, SOME) });
  const { seen, drain } = codex(fx);
  expect(await isOut(fx)).toBe(false);
  await ask(fx);
  await drain();
  await scheduledSlot(fx);
  await drain();
  expect(seen).toEqual([OWN1, OWN1]);
  expect(await waits(fx)).toEqual(["done", "done"]);
});

test("no credits: nothing is tried, and the run waits for the week's own reset", async () => {
  const { fx } = await world({ [OWN1]: week(100, NONE) });
  const { seen, drain } = codex(fx);
  expect(await isOut(fx)).toBe(true);
  await ask(fx);
  await drain();
  expect(seen).toEqual([]);
  expect(await waits(fx)).toEqual([["plan_limit", RESET]]);
});

test("a lent plan's credits are never spent: replies and long work wait for its reset", async () => {
  const { fx, machineId } = await world({ [OWN1]: week(100, SOME) });
  const lender = await addMember(fx.db, fx.org.id, "member", "walter");
  await fx.db.update(schema.machineAccounts).set({ createdBy: lender.id }).where(eq(schema.machineAccounts.id, OWN1));
  await fx.db.update(schema.agents).set({ brainAccountLentBy: lender.id }).where(eq(schema.agents.id, fx.agent.id));
  const { seen, drain } = codex(fx);
  await ask(fx);
  await scheduledSlot(fx);
  await drain();
  expect(seen).toEqual([]);
  expect(await waits(fx)).toEqual([
    ["plan_limit", RESET],
    ["plan_limit", RESET],
  ]);
  // How many credits are left is their owner's alone.
  const seenBy = async (viewer: string) =>
    (await listMachineAccounts({ db: fx.db }, fx.org.id, machineId, viewer))[0]?.usage?.credits;
  expect(await seenBy(lender.id)).toEqual(SOME);
  expect(await seenBy(fx.owner.id)).toEqual({ left: true });
});

test("another plan of the same person with allowance comes before the credits; refused there, the run comes back to them", async () => {
  const { fx } = await world({ [OWN1]: week(100, SOME), [OWN2]: week(60, NONE) });
  const { seen, drain } = codex(fx, (account) => (account === OWN2 ? refused : answers));
  await ask(fx);
  await drain();
  expect(seen).toEqual([OWN2, OWN1]);
  expect(await waits(fx)).toEqual(["done"]);
});

test("its own plan with no credits, another of the same person's with some: the run goes on there", async () => {
  const { fx } = await world({ [OWN1]: week(100, NONE), [OWN2]: week(100, SOME) });
  const { seen, drain } = codex(fx);
  await ask(fx);
  await scheduledSlot(fx);
  await drain();
  expect(seen).toEqual([OWN2, OWN2]);
  expect(await waits(fx)).toEqual(["done", "done"]);
});

test("the credits run out: the note says so with the week's reset", async () => {
  const { fx, usage } = await world({ [OWN1]: week(100, SOME) });
  const { drain } = codex(fx, () => refused);
  await ask(fx);
  await usage(OWN1, week(100, { left: true, balance: 2 }));
  await drain();
  const said = await listMessages(fx.db, fx.owner.id, fx.org.id, fx.general.id);
  const note = said.find((m) => m.meta.bodyCode === "plan_limit_wait");
  expect(note?.meta.usageWait).toMatchObject({ resetsAt: RESET, creditsEnded: true });
  expect(note?.body).toContain("Os créditos do ChatGPT também acabaram.");
});

test("credits bought while work waits wake it; the same reading after a refusal doesn't", async () => {
  const { fx, machineId, usage } = await world({ [OWN1]: week(100, NONE) });
  const { seen, drain } = codex(fx, () => refused);
  await ask(fx);
  await drain();
  const now = Date.now() + 60_000;
  const bought = { ...week(100, SOME), at: new Date(now).toISOString() };
  await usage(OWN1, bought);
  const wake = (prev: PlanUsage) => wakeOnRoom(fx.db, fx.org.id, machineId, "codex", OWN1, bought, now, prev);
  expect(await wake(week(100, NONE))).toHaveLength(1);
  await fx.db.update(schema.outbox).set({ nextAttemptAt: new Date() }).where(eq(schema.outbox.status, "pending"));
  await drain();
  expect(seen).toEqual([OWN1]);
  expect(await wake(bought)).toEqual([]);
  // Another replica never saw the refusal, past the re-park's quiet time: the wait itself says it was refused on
  // these credits, and only credits that come since wake it.
  clearPlanLimits();
  const later = Date.now() + REPARK_STEADY_MS + 60_000;
  const again = { ...bought, at: new Date(later).toISOString() };
  const wakeLater = (prev: PlanUsage) => wakeOnRoom(fx.db, fx.org.id, machineId, "codex", OWN1, again, later, prev);
  expect(await wakeLater(bought)).toEqual([]);
  expect(await wakeLater(week(100, NONE))).toHaveLength(1);
});

test("a runner that doesn't read credits: a full week is tried once, and a refusal holds with the week's reset", async () => {
  const { fx, machineId } = await world({ [OWN1]: week(100) });
  const { seen, drain } = codex(fx, () => refused);
  // Until a turn says so, it isn't shown as having room.
  expect(await isOut(fx)).toBe(true);
  await ask(fx);
  await drain();
  await scheduledSlot(fx);
  await drain();
  expect(seen).toEqual([OWN1]);
  expect(await waits(fx)).toEqual([
    ["plan_limit", RESET],
    ["plan_limit", RESET],
  ]);
  // A refusal with no reset of its own holds until the week's, not only for the unknown reset's half hour.
  const hour = Date.now() + 3_600_000;
  const account = { id: OWN1, label: "c001", status: "active" as const };
  const at = await status(machineId);
  const held = computerBrainUnavailable("codex", machineId, at, hour, account, true, week(100), undefined, true);
  expect(held?.code).toBe("plan_limit");
  // A fresh process's sweep doesn't ask again what was refused.
  clearPlanLimits();
  const hub = { status, call: async () => ({}) } as unknown as Pick<MachineCaller, "call" | "status">;
  await recheckStuckPlans({ db: fx.db, hub }, Date.now());
  await drain();
  expect(seen).toEqual([OWN1]);
});

test("a runner that doesn't read credits: work already parked is tried once by the sweep, and goes on", async () => {
  const { fx } = await world({ [OWN1]: week(100, NONE) });
  const { seen, drain } = codex(fx);
  await ask(fx);
  await drain();
  expect(seen).toEqual([]);
  await fx.db
    .update(schema.machineAccounts)
    .set({ usage: week(100) })
    .where(eq(schema.machineAccounts.id, OWN1));
  const hub = { status, call: async () => ({}) } as unknown as Pick<MachineCaller, "call" | "status">;
  await recheckStuckPlans({ db: fx.db, hub }, Date.now());
  await drain();
  expect(seen).toEqual([OWN1]);
  expect(await waits(fx)).toEqual(["done"]);
});

test("Lodi answers a person on their own plan's credits", async () => {
  const { fx } = await world({ [OWN1]: week(100, SOME) }, { rightHand: true });
  const [lodi] = await fx.db
    .select()
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, fx.org.id), eq(schema.agents.builtin, "right_hand")));
  if (!lodi) throw new Error("no right hand");
  await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, lodi.id, { brain: "codex", account: OWN1 });
  const { seen, drain } = codex(fx);
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, lodi.id);
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body: "oi" });
  await drain();
  expect(seen).toEqual([OWN1]);
});

test("off by default: a full week with credits left waits for its reset, and nothing is tried", async () => {
  const { fx, machineId } = await world({ [OWN1]: off(week(100, SOME)) });
  const { seen, drain } = codex(fx);
  expect(await isOut(fx)).toBe(true);
  await ask(fx);
  await drain();
  expect(seen).toEqual([]);
  expect(await waits(fx)).toEqual([["plan_limit", RESET]]);
  expect((await listMachineAccounts({ db: fx.db }, fx.org.id, machineId, fx.owner.id))[0]?.creditsOn).toBe(false);
});

test("off: a runner that doesn't read credits isn't tried past the full week either", async () => {
  const { fx } = await world({ [OWN1]: off(week(100)) });
  const { seen, drain } = codex(fx);
  await ask(fx);
  await drain();
  expect(seen).toEqual([]);
  expect(await waits(fx)).toEqual([["plan_limit", RESET]]);
});

test("only the person who connected the plan turns its credits on, and the work waiting goes on", async () => {
  const { fx, machineId } = await world({ [OWN1]: off(week(100, SOME)) });
  const { seen, drain } = codex(fx);
  await ask(fx);
  await drain();
  expect(seen).toEqual([]);
  const admin = await addMember(fx.db, fx.org.id, "admin", "ada");
  const deps = { db: fx.db, pubsub: fx.pubsub };
  expect(await setAccountCredits(deps, admin.id, fx.org.id, OWN1, true).catch((e) => e.code)).toBe("account.not_owner");
  expect(await setAccountCredits(deps, fx.owner.id, fx.org.id, OWN1, true)).toEqual({ on: true });
  const [row] = await fx.db.select().from(schema.machineAccounts).where(eq(schema.machineAccounts.id, OWN1));
  expect(row?.creditsOn).toBe(true);
  expect(row?.usage?.creditsOn).toBe(true);
  await fx.db.update(schema.outbox).set({ nextAttemptAt: new Date() }).where(eq(schema.outbox.status, "pending"));
  await drain();
  expect(seen).toEqual([OWN1]);
  expect(await waits(fx)).toEqual(["done"]);
  // The computer's next reading of it keeps the switch's stamp.
  await syncMachineAccounts(deps, fx.org.id, machineId, [
    { id: OWN1, kind: "codex", loggedIn: true, shared: true, usage: off(week(100, NONE)) },
  ]);
  const [read] = await fx.db.select().from(schema.machineAccounts).where(eq(schema.machineAccounts.id, OWN1));
  expect(read?.usage).toMatchObject({ credits: NONE, creditsOn: true });
  // Off again: the stored reading loses its stamp.
  await setAccountCredits(deps, fx.owner.id, fx.org.id, OWN1, false);
  const [after] = await fx.db.select().from(schema.machineAccounts).where(eq(schema.machineAccounts.id, OWN1));
  expect(after?.creditsOn).toBe(false);
  expect(after?.usage?.creditsOn).toBeUndefined();
  expect((await listMachineAccounts(deps, fx.org.id, machineId, fx.owner.id))[0]?.creditsOn).toBe(false);
});

test("a computer's own ChatGPT sign-in: off until its pairer turns it on, and its readings carry the switch", async () => {
  const { fx, machineId } = await world({ [OWN1]: null });
  const deps = { db: fx.db, pubsub: fx.pubsub };
  const own = async () => {
    const [m] = await fx.db.select().from(schema.machines).where(eq(schema.machines.id, machineId));
    return m;
  };
  await storeOwnUsage(deps, fx.org.id, machineId, { codex: off(week(100, SOME)) });
  expect((await own())?.executors.ownUsage?.codex?.creditsOn).toBeUndefined();
  const other = await addMember(fx.db, fx.org.id, "admin", "ada");
  expect(await setOwnCredits(deps, other.id, fx.org.id, machineId, true).catch((e) => e.code)).toBe(
    "account.not_owner",
  );
  await setOwnCredits(deps, fx.owner.id, fx.org.id, machineId, true);
  expect((await own())?.ownCreditsOn).toBe(true);
  expect((await own())?.executors.ownUsage?.codex?.creditsOn).toBe(true);
  // A new reading from the computer keeps the switch's stamp.
  await storeOwnUsage(deps, fx.org.id, machineId, { codex: off(week(100, NONE)) });
  expect((await own())?.executors.ownUsage?.codex).toMatchObject({ credits: NONE, creditsOn: true });
  await setOwnCredits(deps, fx.owner.id, fx.org.id, machineId, false);
  expect((await own())?.executors.ownUsage?.codex?.creditsOn).toBeUndefined();
});
