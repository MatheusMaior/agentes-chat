import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PlanUsage, PlanWindow, RunnerAccountInfo } from "@agenteschat/adapters";
import { and, eq, isNull, schema } from "@agenteschat/db";
import { settlePlanNearLimits, storeOwnUsage, syncMachineAccounts } from "../src/machine-accounts";
import { noticeCategoryOf } from "../src/notice-prefs";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/** Who connected a plan hears once that its weekly or monthly limit is almost full, before work waits on it. */

let f: Fixture;
beforeEach(async () => {
  f = await setup();
});
afterEach(() => f.close());

const FIRST = "0193eeee-0000-4000-8000-000000000001";
const SECOND = "0193eeee-0000-4000-8000-000000000002";
const THIRD = "0193eeee-0000-4000-8000-000000000003";
const DAY = 86_400_000;
/** At midnight UTC: a second before it is another day. */
const FRIDAY = Math.floor(Date.now() / DAY) * DAY + 3 * DAY;
const window = (usedPercent: number, kind: PlanWindow["kind"] = "seven_day", resets = FRIDAY): PlanWindow => ({
  kind,
  usedPercent,
  resetsAt: new Date(resets).toISOString(),
});
const reading = (...windows: PlanWindow[]): PlanUsage => ({ windows, source: "turn", at: new Date().toISOString() });
const account = (usage: PlanUsage, id = FIRST, email = "ana@example.com"): RunnerAccountInfo => ({
  id,
  kind: "claude_code",
  loggedIn: true,
  email,
  plan: "max",
  usage,
});

const deps = () => ({ db: f.db, pubsub: f.pubsub });
const pair = async (userId = f.owner.id, name = "Box") =>
  (await pairMachine(deps(), userId, f.org.id, { name })).machineId;
const sync = (machineId: string, ...accounts: RunnerAccountInfo[]) =>
  syncMachineAccounts(deps(), f.org.id, machineId, accounts);

const rows = () => f.db.select().from(schema.notifications).where(eq(schema.notifications.kind, "plan_near_limit"));
const open = () =>
  f.db
    .select()
    .from(schema.notifications)
    .where(and(eq(schema.notifications.kind, "plan_near_limit"), isNull(schema.notifications.doneAt)));

test("89% says nothing, 90% tells who connected it once, and more use or a reset a second off says no more", async () => {
  const machineId = await pair();
  await sync(machineId, account(reading(window(89))));
  expect(await rows()).toHaveLength(0);
  await sync(machineId, account(reading(window(90))));
  const [row] = await open();
  expect(row).toMatchObject({
    userId: f.owner.id,
    waiting: false,
    actors: [],
    source: { machineId, accountId: FIRST },
    latest: {
      plan: "ana@example.com · Max",
      provider: "claude_code",
      percent: 90,
      window: "seven_day",
      resetsAt: new Date(FRIDAY).toISOString(),
    },
  });
  for (const w of [window(95), window(96, "seven_day", FRIDAY + 1000), window(100, "seven_day", FRIDAY - 1000)])
    await sync(machineId, account(reading(w)));
  expect(await rows()).toHaveLength(1);
  // It is for the inbox alone: no device rings.
  expect(noticeCategoryOf("plan_near_limit", false)).toBeNull();
  const pushes = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "push.send"));
  expect(pushes).toHaveLength(0);
});

test("the row is done once the limit renews, and the next period tells again", async () => {
  const machineId = await pair();
  await sync(machineId, account(reading(window(92))));
  expect(await open()).toHaveLength(1);
  await sync(machineId, account(reading(window(3, "seven_day", FRIDAY + 7 * DAY))));
  expect(await open()).toHaveLength(0);
  await sync(machineId, account(reading(window(91, "seven_day", FRIDAY + 7 * DAY))));
  expect(await rows()).toHaveLength(2);
  expect(await open()).toHaveLength(1);
});

test("five hours never, a month as a week, and each closes alone", async () => {
  const machineId = await pair();
  await sync(machineId, account(reading(window(99, "five_hour", Date.now() + 3600_000))));
  expect(await rows()).toHaveLength(0);
  await sync(machineId, account(reading(window(93), window(94, "monthly", FRIDAY + 9 * DAY))));
  expect((await open()).map((r) => r.latest.window).sort()).toEqual(["monthly", "seven_day"]);
  await sync(machineId, account(reading(window(1), window(94, "monthly", FRIDAY + 9 * DAY))));
  expect((await open()).map((r) => r.latest.window)).toEqual(["monthly"]);
});

test("a limit with no reset said, or one already past, tells nobody", async () => {
  const machineId = await pair();
  await sync(machineId, account(reading({ kind: "seven_day", usedPercent: 95 })));
  await sync(machineId, account(reading(window(96, "seven_day", Date.now() - 1000))));
  expect(await rows()).toHaveLength(0);
});

test("one account signed in on two computers is told once; another account has its own row", async () => {
  const [here, there] = [await pair(), await pair(f.owner.id, "Laptop")];
  await sync(here, account(reading(window(91))));
  await sync(there, account(reading(window(91)), SECOND));
  expect(await rows()).toHaveLength(1);
  await sync(there, account(reading(window(91)), THIRD, "work@example.com"));
  expect(await rows()).toHaveLength(2);
});

test("a computer's own sign-in tells whoever connected the computer, while they are in the workspace", async () => {
  const caio = await addMember(f.db, f.org.id, "member", "caio");
  const machineId = await pair(caio.id);
  await storeOwnUsage(deps(), f.org.id, machineId, { codex: reading(window(90)) });
  await storeOwnUsage(deps(), f.org.id, machineId, { codex: reading(window(97)) });
  expect((await open()).map((r) => [r.userId, r.latest.plan, r.latest.provider])).toEqual([
    [caio.id, "ChatGPT", "codex"],
  ]);
  await f.db.delete(schema.organizationMembers).where(eq(schema.organizationMembers.userId, caio.id));
  await storeOwnUsage(deps(), f.org.id, machineId, { claude_code: reading(window(95)) });
  expect(await rows()).toHaveLength(1);
});

const said = async () => (await open()).map((r) => [r.latest.window, r.latest.percent]);
const markDone = () => f.db.update(schema.notifications).set({ doneAt: new Date(), doneByUser: true });

test("a computer whose last reading is of a week now over doesn't close this week's row", async () => {
  const [here, laptop] = [await pair(), await pair(f.owner.id, "Laptop")];
  await sync(laptop, account(reading(window(92, "seven_day", FRIDAY - 7 * DAY)), SECOND));
  await sync(here, account(reading(window(91))));
  await sync(laptop, account(reading(window(93)), SECOND));
  expect(await said()).toEqual([["seven_day", 91]]);
});

test("a turn that names only some limits says nothing of the others", async () => {
  const machineId = await pair();
  await sync(machineId, account(reading(window(40), window(92, "seven_day_opus"))));
  await sync(machineId, account(reading(window(40))));
  expect(await said()).toEqual([["seven_day_opus", 92]]);
  await sync(machineId, account(reading(window(41), window(94, "seven_day_opus"))));
  expect(await rows()).toHaveLength(1);
});

test("a limit that had room for a moment brings its row back, unless its person marked it done", async () => {
  const machineId = await pair();
  for (const used of [90, 84]) await sync(machineId, account(reading(window(used))));
  expect(await open()).toHaveLength(0);
  await sync(machineId, account(reading(window(95))));
  expect(await said()).toEqual([["seven_day", 95]]);
  await markDone();
  for (const used of [84, 96]) await sync(machineId, account(reading(window(used))));
  expect(await open()).toHaveLength(0);
  expect(await rows()).toHaveLength(1);
});

test("a reading that swings around the line leaves the row as it is", async () => {
  const machineId = await pair();
  await sync(machineId, account(reading(window(90))));
  const before = await rows();
  for (const used of [89, 90, 86, 91, 85, 90]) await sync(machineId, account(reading(window(used))));
  expect(await rows()).toEqual(before);
  // A model's row stays while the whole plan's week only comes near the line.
  await sync(machineId, account(reading(window(60), window(92, "seven_day_opus"))));
  await sync(machineId, account(reading(window(87), window(93, "seven_day_opus"))));
  expect(await said()).toEqual([["seven_day_opus", 92]]);
});

test("the row stays while the plan is still there under its other name", async () => {
  const [here, there] = [await pair(), await pair(f.owner.id, "Laptop")];
  // Told as a computer's own sign-in, which goes with the computer; the account stays on the other.
  await storeOwnUsage(deps(), f.org.id, here, { claude_code: reading(window(95)) });
  await sync(there, account(reading(window(95))));
  await f.db.update(schema.machines).set({ deletedAt: new Date() }).where(eq(schema.machines.id, here));
  expect(await settlePlanNearLimits(deps())).toBe(0);
  // Then the account goes too, and it is that computer's own sign-in.
  await storeOwnUsage(deps(), f.org.id, there, { claude_code: reading(window(95)) });
  await sync(there);
  expect(await settlePlanNearLimits(deps())).toBe(0);
  expect(await said()).toEqual([["seven_day", 95]]);
  // Another plan of the same maker with room says nothing for it.
  await f.db.update(schema.machines).set({ executors: {} }).where(eq(schema.machines.id, there));
  await sync(there, account(reading(window(10)), THIRD, "work@example.com"));
  expect(await settlePlanNearLimits(deps())).toBe(1);
});

test("a reset no period can have tells nobody, and a row stored with one stops no other", async () => {
  const machineId = await pair();
  const never = { ...window(95), resetsAt: "+010000-01-01T00:00:00Z" };
  await sync(machineId, account(reading(never)));
  expect(await rows()).toHaveLength(0);
  await sync(machineId, account(reading(window(95))));
  await sync(machineId, account(reading(window(95))), account(reading(window(95)), THIRD, "work@example.com"));
  const [first] = await open();
  await f.db
    .update(schema.notifications)
    .set({ latest: { ...first?.latest, resetsAt: never.resetsAt } })
    .where(eq(schema.notifications.id, first?.id as string));
  expect(await settlePlanNearLimits(deps())).toBe(1);
  expect(await open()).toHaveLength(1);
});

test("an account told before its organization is known has one row, and no row's key says whose it is", async () => {
  const machineId = await pair();
  await sync(machineId, account(reading(window(91))));
  await sync(machineId, { ...account(reading(window(89))), providerOrgId: "org-1" } as RunnerAccountInfo);
  await sync(machineId, { ...account(reading(window(92))), providerOrgId: "org-1" } as RunnerAccountInfo);
  expect(await rows()).toHaveLength(1);
  expect((await rows())[0]?.groupKey).not.toContain("ana");
  await sync(machineId, { ...account(reading(window(20))), providerOrgId: "org-1" } as RunnerAccountInfo);
  expect(await open()).toHaveLength(0);
});

test("the whole plan's week is told after a model's, and takes its place", async () => {
  const machineId = await pair();
  await sync(machineId, account(reading(window(60), window(91, "seven_day_opus"))));
  await sync(machineId, account(reading(window(97), window(100, "seven_day_opus"))));
  expect(await said()).toEqual([["seven_day", 97]]);
});

test("a plan's week that swings around the line leaves a model's unsaid until it has room itself", async () => {
  const machineId = await pair();
  const both = (week: number, opus = 93) => account(reading(window(week), window(opus, "seven_day_opus")));
  await sync(machineId, both(91));
  const before = await rows();
  expect(before.map((r) => r.latest.window)).toEqual(["seven_day"]);
  for (const week of [89, 91, 89, 90, 86]) {
    await sync(machineId, both(week));
    expect(await rows()).toEqual(before);
  }
  // A turn that names the model's week alone says nothing of the plan's.
  await sync(machineId, account(reading(window(94, "seven_day_opus"))));
  expect(await rows()).toEqual(before);
  await sync(machineId, both(86));
  await sync(machineId, both(84));
  expect(await said()).toEqual([["seven_day_opus", 93]]);
});

test("a plan's week marked done speaks for a model's too, while it is near the line", async () => {
  const machineId = await pair();
  const both = (week: number) => account(reading(window(week), window(93, "seven_day_opus")));
  await sync(machineId, both(91));
  await markDone();
  for (const week of [89, 91, 89]) await sync(machineId, both(week));
  expect(await rows()).toHaveLength(1);
  await sync(machineId, both(80));
  expect(await said()).toEqual([["seven_day_opus", 93]]);
});

test("a model's week that fills while the plan's only comes near the line is told", async () => {
  const machineId = await pair();
  await sync(machineId, account(reading(window(87), window(88, "seven_day_opus"))));
  await sync(machineId, account(reading(window(87), window(91, "seven_day_opus"))));
  expect(await said()).toEqual([["seven_day_opus", 91]]);
});

test("the row stays the account's as its logins come and go, and a reset a second off elsewhere is the same one", async () => {
  const [here, there, third] = [await pair(), await pair(f.owner.id, "Laptop"), await pair(f.owner.id, "Third")];
  await sync(here, account(reading(window(50))));
  await sync(there, account(reading(window(91)), SECOND));
  await sync(here);
  await sync(third, account(reading(window(92, "seven_day", FRIDAY - 1000)), THIRD));
  expect(await rows()).toHaveLength(1);
  await sync(there, account(reading(window(2, "seven_day", FRIDAY + 7 * DAY)), SECOND));
  expect(await open()).toHaveLength(0);
});

test("one own sign-in on several computers, and as an account, is one row; another plan, by its reset, has its own", async () => {
  const [here, there, third] = [await pair(), await pair(f.owner.id, "Laptop"), await pair(f.owner.id, "Third")];
  await storeOwnUsage(deps(), f.org.id, here, { claude_code: reading(window(91)) });
  await storeOwnUsage(deps(), f.org.id, there, { claude_code: reading(window(92, "seven_day", FRIDAY - 1000)) });
  await sync(here, account(reading(window(91))));
  expect(await rows()).toHaveLength(1);
  await storeOwnUsage(deps(), f.org.id, third, { claude_code: reading(window(91, "seven_day", FRIDAY + DAY / 4)) });
  expect(await rows()).toHaveLength(2);
});

test("an account told first covers the same plan as a computer's own sign-in", async () => {
  const machineId = await pair();
  await sync(machineId, account(reading(window(91))));
  await storeOwnUsage(deps(), f.org.id, machineId, { claude_code: reading(window(91)) });
  expect(await rows()).toHaveLength(1);
});

test("the row is done once its reset passes with no new reading, or the plan is on no computer anymore", async () => {
  const [here, there] = [await pair(), await pair(f.owner.id, "Laptop")];
  await sync(here, account(reading(window(91))));
  await sync(there, account(reading(window(91)), SECOND));
  await storeOwnUsage(deps(), f.org.id, there, { codex: reading(window(92)) });
  expect(await settlePlanNearLimits(deps())).toBe(0);
  await sync(here);
  expect(await settlePlanNearLimits(deps())).toBe(0);
  await sync(there);
  expect(await settlePlanNearLimits(deps())).toBe(1);
  expect((await open()).map((r) => r.latest.plan)).toEqual(["ChatGPT"]);
  // Signed in again with the limit still almost full.
  await sync(there, account(reading(window(93)), SECOND));
  expect(await open()).toHaveLength(2);
  await f.db.update(schema.machines).set({ deletedAt: new Date() });
  expect(await settlePlanNearLimits(deps())).toBe(2);
  // The same account on this computer paired again: its row moves here with the reading it had.
  const again = await pair(f.owner.id, "Laptop again");
  await sync(again, account(reading(window(93)), SECOND));
  expect(await open()).toHaveLength(1);
  expect(await settlePlanNearLimits(deps(), new Date(FRIDAY + 1000))).toBe(1);
  expect(await open()).toHaveLength(0);
});
