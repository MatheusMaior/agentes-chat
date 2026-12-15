import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema, sql } from "@agenteschat/db";
import {
  actOnTeamWeek,
  createScheduleToolSource,
  createSetupToolSource,
  createToolGateway,
  insertMessage,
  judgeCards,
  LODI_PREFS_DEFAULTS,
  leadFromFacts,
  notify,
  openPersonAgentDm,
  postTeamWeek,
  RIGHT_HAND,
  readLodiPrefs,
  SET_TEAM_WEEK_TOOL,
  setLodiPrefs,
  type TeamWeekCard,
  teamWeekCardOf,
  tellWeeklyCheckStopped,
  WEIGHT_LESS,
  type WeekFacts,
  wantedKind,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

/**
 * Lodi writes only what is worth the reader's time: no day card for work that only finished, one weekly message with
 * numbers from the server alone, and fewer cards for whoever leaves them unread.
 */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ZONE = "America/Sao_Paulo";
/** Friday 2026-11-06, 09:00 and 17:00 in São Paulo (UTC-3). */
const NINE = new Date("2026-11-06T12:00:00Z");
const FRIDAY = new Date("2026-11-06T20:00:00Z");
const day = (n: number) => new Date(NINE.getTime() + n * DAY);

const lodiOf = async (fx: Fixture) => {
  const [lodi] = await fx.db
    .select()
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, fx.org.id), eq(schema.agents.builtin, RIGHT_HAND)));
  if (!lodi) throw new Error("no right hand");
  return lodi;
};

async function inZone(fx: Fixture) {
  await fx.db
    .insert(schema.organizationSettings)
    .values({ orgId: fx.org.id, timezone: ZONE })
    .onConflictDoUpdate({ target: schema.organizationSettings.orgId, set: { timezone: ZONE } });
}

const cardOf = async (fx: Fixture, id: string) => {
  const [m] = await fx.db.select().from(schema.messages).where(eq(schema.messages.id, id));
  const card = teamWeekCardOf(m?.meta);
  if (!card) throw new Error("no card");
  return card;
};

/** A run of `userId`'s that ended as `status` at `at`. */
const ask = async (fx: Fixture, userId: string, at: Date, status: "done" | "failed") => {
  const m = await insertMessage(fx.db, {
    orgId: fx.org.id,
    channelId: fx.general.id,
    author: { type: "person", userId },
    body: "@dev faz isso",
    createdAt: at,
  });
  await fx.db.insert(schema.agentRuns).values({
    orgId: fx.org.id,
    agentId: fx.agent.id,
    channelId: fx.general.id,
    threadRootId: m.id,
    triggerMessageId: m.id,
    trigger: "mention",
    hop: 1,
    status,
    error: status === "failed" ? "stuck" : null,
    createdAt: at,
    updatedAt: at,
  });
};

const waits = (fx: Fixture, userId: string, key: string) =>
  notify(
    { db: fx.db, pubsub: fx.pubsub },
    {
      orgId: fx.org.id,
      userIds: [userId],
      kind: "agent_question",
      groupKey: key,
      waiting: true,
      actor: { type: "agent", id: fx.agent.id },
      source: {},
      latest: { text: "Which plan do I use?" },
    },
  );

/** The day's card for its slot, posted as if at that slot (the judging reads when each card went out). */
const postDay = async (fx: Fixture, userId: string, slot: Date) => {
  const id = await postTeamWeek({ db: fx.db, pubsub: fx.pubsub }, fx.org.id, {
    userId,
    slot: slot.toISOString(),
    period: "day",
  });
  if (id) await fx.db.update(schema.messages).set({ createdAt: slot }).where(eq(schema.messages.id, id));
  return id;
};

/** A card's rows of these kinds, as `judgeCards` reads them. */
const cardWith = (kinds: string[], acted: Partial<TeamWeekCard> = {}) =>
  ({ rows: kinds.map((kind, i) => ({ id: `${kind}:${i}`, kind })), done: {}, dismissedAt: null, ...acted }) as never;
const stamp = { byUserId: "u", at: "2026-11-06T12:00:00.000Z" };

describe("learning from what the person does with the cards", () => {
  test("three cards left alone slow the pace a step and weigh their kinds down. Blocking kinds stay", () => {
    const ignored = [1, 2, 3].map((n) => ({
      at: `2026-11-0${n}T12:00:00.000Z`,
      card: cardWith(["howto", "stuck"]),
      read: n === 2,
    }));
    const { prefs, slowed } = judgeCards(LODI_PREFS_DEFAULTS, ignored);
    expect(slowed).toBe(true);
    expect(prefs).toMatchObject({ pace: "two_days", ignored: 0, judged: "2026-11-03T12:00:00.000Z" });
    expect(prefs.weights).toEqual({ howto: -3, stuck: -3 });
    // Weighed down, a suggestion leaves the cards. What blocks work stays until the person taps "Less of this".
    expect(wantedKind(prefs.weights, "howto")).toBe(false);
    expect(wantedKind(prefs.weights, "stuck")).toBe(true);
    // An agent stopped at its budget blocks work too.
    expect(wantedKind({ budget: -3 }, "budget")).toBe(true);
    expect(wantedKind({ stuck: WEIGHT_LESS }, "stuck")).toBe(false);

    // A card read and acted on raises the kind applied and starts the count again.
    const acted = judgeCards(prefs, [
      { at: "2026-11-04T12:00:00.000Z", card: cardWith(["howto"], { done: { "howto:0": stamp } }), read: true },
    ]);
    expect(acted.prefs).toMatchObject({ ignored: 0, pace: "two_days", weights: { howto: -2, stuck: -3 } });
    expect(acted.slowed).toBe(false);

    // Kept daily: it never slows by itself again. "Less of this" stays where the person put it.
    const kept = judgeCards({ ...LODI_PREFS_DEFAULTS, keepDaily: true, weights: { routine: WEIGHT_LESS } }, [
      ...ignored.map((c) => ({ ...c, card: cardWith(["routine"]) })),
    ]);
    expect(kept.prefs).toMatchObject({ pace: "daily", ignored: 3, weights: { routine: WEIGHT_LESS } });
    expect(kept.slowed).toBe(false);
  });

  test("at a slower pace only what waits on the person posts on an off day, and Lodi says it slowed down once", async () => {
    f = await setup({ rightHand: true });
    await inZone(f);
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    // Three days with something new waiting on her, three cards she never opens.
    for (const n of [0, 1, 2]) {
      await waits(f, bia.id, `question:${n}`);
      expect(await postDay(f, bia.id, day(n))).not.toBeNull();
    }
    // Two days on, those three are judged: the pace slows to every two days, and Lodi says so in one line.
    await ask(f, bia.id, new Date(day(4).getTime() - HOUR), "failed");
    expect(await postDay(f, bia.id, day(4))).not.toBeNull();
    expect((await readLodiPrefs(f.db, f.org.id, bia.id)).prefs).toMatchObject({ pace: "two_days", ignored: 0 });
    const lodi = await lodiOf(f);
    const dm = await openPersonAgentDm(f.db, f.org.id, bia.id, lodi.id);
    const lines = await f.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.channelId, dm.id), sql`${schema.messages.meta}->>'bodyCode' = 'lodi_slowed'`));
    expect(lines).toHaveLength(1);
    // Its one way out: "Keep it daily", sent as her own message.
    const chips = (lines[0]?.meta as { replyChips?: { choices: string[] } } | undefined)?.replyChips;
    expect(chips?.choices).toHaveLength(1);

    // The next day is off at this pace: a failure waits for the next card, something waiting on her does not.
    await ask(f, bia.id, new Date(day(5).getTime() - HOUR), "failed");
    expect(await postDay(f, bia.id, day(5))).toBeNull();
    await waits(f, bia.id, "question:9");
    expect(await postDay(f, bia.id, day(5))).not.toBeNull();

    // "Keep it daily" asks Lodi for the pace back.
    await setLodiPrefs(f.db, f.org.id, bia.id, { weights: { stalled: WEIGHT_LESS } });
    const trigger = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "person", userId: bia.id },
      body: "Manter diário",
    });
    const [r] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: lodi.id,
        channelId: dm.id,
        threadRootId: trigger.id,
        triggerMessageId: trigger.id,
        trigger: "dm",
        hop: 0,
        status: "running",
      })
      .returning();
    const gateway = createToolGateway({ sources: [createSetupToolSource({ pubsub: f.pubsub })] });
    const res = await gateway.invoke(
      {
        db: f.db,
        orgId: f.org.id,
        agentId: lodi.id,
        runId: r?.id ?? "",
        channelId: dm.id,
        threadRootId: trigger.id,
        triggerMessageId: trigger.id,
      },
      { toolUseId: "tu_1", name: SET_TEAM_WEEK_TOOL, input: { as_before: true } },
    );
    if (res.type !== "result") throw new Error(res.type);
    expect((await readLodiPrefs(f.db, f.org.id, bia.id)).prefs).toMatchObject({
      pace: "daily",
      keepDaily: true,
      weights: { stalled: 0 },
    });
    expect(f.provider.calls).toHaveLength(0);
  });

  test('"Less of this" stops that kind of row for its reader, and the row says so', async () => {
    f = await setup({ rightHand: true });
    await inZone(f);
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await ask(f, bia.id, new Date(NINE.getTime() - HOUR), "failed");
    const id = (await postDay(f, bia.id, NINE)) as string;
    const card = await cardOf(f, id);
    const row = [...card.rows, ...(card.moreRows ?? [])].find((r) => r.kind === "stuck");
    if (!row) throw new Error("no stuck row");
    const after = await actOnTeamWeek({ db: f.db, pubsub: f.pubsub }, bia.id, f.org.id, id, {
      rowId: row.id,
      less: true,
    });
    expect(Object.keys(after.less ?? {})).toEqual([row.id]);
    expect(Object.keys(after.skipped ?? {})).toEqual([row.id]);
    expect(after.done).toEqual({});
    expect((await readLodiPrefs(f.db, f.org.id, bia.id)).prefs.weights).toEqual({ stuck: WEIGHT_LESS });
    // Another failure the next day posts nothing. Something waiting on her does, with no stuck row on it.
    await ask(f, bia.id, new Date(day(1).getTime() - HOUR), "failed");
    expect(await postDay(f, bia.id, day(1))).toBeNull();
    await waits(f, bia.id, "question:1");
    const next = await cardOf(f, (await postDay(f, bia.id, day(1))) as string);
    expect([...next.rows, ...(next.moreRows ?? [])].map((r) => r.kind)).toEqual(["waiting"]);
  });
});

describe("one weekly message, its numbers from the server", () => {
  const facts: WeekFacts = {
    thisWeek: { runsFailed: 120, waitingOnYou: 2 },
    lastWeek: { runsFailed: 100 },
    change: { runsFailed: 20 },
    rows: [{ kind: "budget", agent: "Nina2", stops: 2, fromUsd: 50, toUsd: 75 }],
  };

  test("a sentence with a number the sheet doesn't hold is cut, whatever its format", () => {
    expect(
      leadFromFacts(
        "Nina2 stopped 2 times at her budget, now $75. The team finished 999 runs. Failures fell by 2; good. About 1,240 people signed up.",
        facts,
      ),
    ).toBe("Nina2 stopped 2 times at her budget, now $75. Failures fell by 2, good.");
    expect(leadFromFacts("The team finished 120 runs, 20 more than last week.", facts)).toBe(
      "The team finished 120 runs, 20 more than last week.",
    );
    expect(leadFromFacts("Cerca de 3,5 mil execuções.", facts)).toBeNull();
    expect(leadFromFacts("", facts)).toBeNull();
    // A unit or counter right after a number doesn't hide it, in any script.
    expect(leadFromFacts("The team finished 120 runs. Agents worked 17h and saved 20k.", facts)).toBe(
      "The team finished 120 runs.",
    );
    expect(leadFromFacts("今週は120回の実行が完了しました。合計99件のタスクが進みました。", facts)).toBe(
      "今週は120回の実行が完了しました。",
    );
    expect(leadFromFacts("이번 주 실행 120회 완료. 작업 99개가 끝났습니다.", facts)).toBe("이번 주 실행 120회 완료.");
    expect(leadFromFacts("本周完成了９９次运行。", facts)).toBeNull();
    // Digits in a name from the sheet are no number it says.
    expect(leadFromFacts("Nina2 hit her budget.", facts)).toBe("Nina2 hit her budget.");
  });

  test("the week's card leads with what the model wrote from the sheet, its invented numbers cut", async () => {
    f = await setup({ rightHand: true });
    await inZone(f);
    // An agent in no channel for days: a row on the admin's card.
    await f.db.insert(schema.agents).values({
      orgId: f.org.id,
      name: "Radar",
      handle: "radar",
      role: "News",
      instructions: "",
      model: "claude-sonnet-5-5",
      ownerUserId: f.owner.id,
      createdAt: new Date(FRIDAY.getTime() - 5 * DAY),
    });
    const sheets: WeekFacts[] = [];
    const id = await postTeamWeek(
      {
        db: f.db,
        pubsub: f.pubsub,
        writeLead: async ({ facts }) => {
          sheets.push(facts);
          return "Radar is in no channel, so nobody talks to it. The team finished 999 runs.";
        },
      },
      f.org.id,
      { userId: f.owner.id, slot: FRIDAY.toISOString(), period: "week" },
    );
    const card = await cardOf(f, id as string);
    expect(card.lead).toBe("Radar is in no channel, so nobody talks to it.");
    expect(sheets).toHaveLength(1);
    // Never how much work got done: only what failed, and what waits.
    expect(sheets[0]?.lastWeek).toEqual({ runsFailed: 0 });
    expect(JSON.stringify(sheets[0])).not.toContain("runsFinished");
    expect(sheets[0]?.rows).toEqual([expect.objectContaining({ kind: "channel", agent: "Radar", channel: "general" })]);
    expect(JSON.stringify(sheets[0])).not.toContain(f.org.id);
  });

  test("a person whose weekly check stopped hears it in their DM with Lodi", async () => {
    f = await setup({ rightHand: true });
    await lodiOf(f);
    const said = await tellWeeklyCheckStopped({ db: f.db, pubsub: f.pubsub }, f.org.id, { userId: f.owner.id });
    const [m] = await f.db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.id, said ?? ""));
    expect(m?.meta).toMatchObject({ bodyCode: "weekly_check_stopped" });
  });

  test("Lodi offers to change the weekly report already there instead of adding a second", async () => {
    f = await setup({ rightHand: true });
    const lodi = await lodiOf(f);
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, lodi.id);
    const trigger = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "person", userId: f.owner.id },
      body: "me manda um relatório toda sexta",
    });
    const [r] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: lodi.id,
        channelId: dm.id,
        threadRootId: trigger.id,
        triggerMessageId: trigger.id,
        trigger: "dm",
        hop: 0,
        status: "running",
      })
      .returning();
    const ctx = {
      db: f.db,
      orgId: f.org.id,
      agentId: lodi.id,
      runId: r?.id ?? "",
      channelId: dm.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
    };
    const all = await createScheduleToolSource({ pubsub: f.pubsub, context: f.context }).tools(ctx);
    const create = all.find((t) => t.name === "create_routine");
    if (!create) throw new Error("no create_routine");
    // The owner gets the weekly card here: a weekly report is offered as a change, not added.
    const weekly = await create.execute({ prompt: "Relatório da semana.", schedule: "toda sexta às 17h" }, ctx);
    expect(weekly.content).toContain("Not created");
    expect(weekly.content).toContain("built-in weekly card");
    // A daily one is no second weekly report.
    const daily = await create.execute({ prompt: "Resumo de vendas.", schedule: "todo dia às 8h" }, ctx);
    expect(daily.isError).toBeFalsy();
    expect(daily.content).toContain("Created routine");
    // Asked for both, it is made.
    const both = await create.execute(
      { prompt: "Relatório da semana.", schedule: "toda sexta às 17h", also_new: true },
      ctx,
    );
    expect(both.content).toContain("Created routine");
    // Now that one is there too, and named.
    await setLodiPrefs(f.db, f.org.id, f.owner.id, { weekOff: true });
    const again = await create.execute({ prompt: "Outro relatório.", schedule: "toda segunda às 9h" }, ctx);
    expect(again.content).toContain("Not created");
    expect(again.content).toContain("routine ");
    expect(again.content).not.toContain("built-in weekly card");
  });
});
