import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import {
  AGENT_QUALITY_JOB,
  AGENT_QUALITY_STAGGER_MS,
  actOnTeamWeek,
  agentPerformance,
  createOutboxPump,
  enqueue,
  enqueueAgentQuality,
  insertMessage,
  KIND_MAX_CONCURRENCY,
  measureAgentQuality,
  postTeamWeek,
  type QualityNumbers,
  qualityFlag,
  qualityWeekOf,
  qualityWeeks,
  RIGHT_HAND,
  teamWeekCardOf,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const DAY = 86_400_000;
const WEEK = 7 * DAY;

const week = (over: Partial<QualityNumbers> = {}): QualityNumbers => ({
  runs: 20,
  failed: 1,
  replySeconds: 60,
  approvalsAsked: 4,
  approvalsRefused: 0,
  setbacks: 0,
  redoAsks: 1,
  costNanoUsd: 2_000_000_000,
  tasksClosed: 4,
  ...over,
});

describe("the flag", () => {
  test("nothing while it works as usual, nor without two weeks of work to tell its usual", () => {
    expect(qualityFlag(week(), [week(), week(), week(), week()])).toBeNull();
    const empty = week({ runs: 0, failed: 0, replySeconds: null, approvalsAsked: 0, tasksClosed: 0, redoAsks: 0 });
    expect(qualityFlag(week({ redoAsks: 9 }), [week(), empty, empty, empty])).toBeNull();
  });

  test("redo asks far over its usual ask for a change to its instructions, failures for its settings", () => {
    expect(qualityFlag(week({ redoAsks: 7 }), [week(), week(), week({ redoAsks: 2 }), week()])).toEqual({
      measure: "redo",
      now: 7,
      usual: 1,
      fix: "instructions",
    });
    expect(qualityFlag(week({ failed: 10 }), [week(), week()])).toMatchObject({ measure: "failed", fix: "settings" });
    // Two more than a usual of zero is not worth a line: it takes three.
    expect(qualityFlag(week({ redoAsks: 2 }), [week({ redoAsks: 0 }), week({ redoAsks: 0 })])).toBeNull();
  });

  test("cost per task is flagged only when the amount is worth a line", () => {
    const cheap = week({ costNanoUsd: 40_000_000 });
    expect(qualityFlag(week({ costNanoUsd: 400_000_000 }), [cheap, cheap, cheap])).toBeNull();
    expect(qualityFlag(week({ costNanoUsd: 6_000_000_000 }), [week(), week(), week()])).toMatchObject({
      measure: "cost",
      fix: "settings",
    });
  });

  test("the measure furthest off its usual is the one shown", () => {
    const flag = qualityFlag(week({ redoAsks: 4, failed: 15 }), [week(), week(), week()]);
    expect(flag?.measure).toBe("failed");
  });
});

describe("the weekly pass", () => {
  const lodiOf = async (fx: Fixture) => {
    const [lodi] = await fx.db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, fx.org.id), eq(schema.agents.builtin, RIGHT_HAND)));
    if (!lodi) throw new Error("no right hand");
    return lodi;
  };

  /** A run of its, then its reply and the person's answer to it in #general. */
  const exchange = async (fx: Fixture, at: Date, answer: string) => {
    await fx.db.insert(schema.agentRuns).values({
      orgId: fx.org.id,
      agentId: fx.agent.id,
      channelId: fx.general.id,
      threadRootId: crypto.randomUUID(),
      triggerMessageId: crypto.randomUUID(),
      trigger: "mention",
      hop: 1,
      status: "done",
      createdAt: at,
      finishedAt: new Date(at.getTime() + 30_000),
    });
    await insertMessage(fx.db, {
      orgId: fx.org.id,
      channelId: fx.general.id,
      author: { type: "agent", agentId: fx.agent.id, runId: null, hop: 1, stretchId: null },
      body: "Here is the post.",
      createdAt: new Date(at.getTime() + 30_000),
    });
    await insertMessage(fx.db, {
      orgId: fx.org.id,
      channelId: fx.general.id,
      author: { type: "person", userId: fx.owner.id },
      body: answer,
      createdAt: new Date(at.getTime() + 60_000),
    });
  };

  test("measures each agent once a week with no model call, and its owner's next card shows the outlier once", async () => {
    f = await setup({ rightHand: true });
    await f.db.update(schema.agents).set({ ownerUserId: f.owner.id }).where(eq(schema.agents.id, f.agent.id));
    const now = new Date();
    const end = new Date(`${qualityWeekOf(now)}T00:00:00Z`);
    // Four usual weeks: five posts each, one sent back. This week: five, four of them sent back.
    for (let w = 0; w < 5; w++)
      for (let i = 0; i < 5; i++) {
        const at = new Date(end.getTime() - w * WEEK - (i + 1) * DAY + 3_600_000);
        const redo = w === 0 ? i < 4 : i === 0;
        await exchange(f, at, redo ? "Refaz esse post, por favor, ficou formal demais" : "Ótimo, obrigado");
      }

    expect(await enqueueAgentQuality(f.db, now)).toBe(1);
    // Queued once: the next tick finds its job.
    expect(await enqueueAgentQuality(f.db, now)).toBe(0);
    const [job] = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, AGENT_QUALITY_JOB));
    const flag = await measureAgentQuality(f.db, f.org.id, job?.payload ?? {});
    expect(flag).toEqual({ measure: "redo", now: 4, usual: 1, fix: "instructions" });
    const [kept] = await f.db.select().from(schema.agentQualityWeeks);
    expect(kept).toMatchObject({ agentId: f.agent.id, week: qualityWeekOf(now) });
    expect(kept?.numbers).toMatchObject({ runs: 5, redoAsks: 4, replySeconds: 30 });

    const slot = new Date(now.getTime() + 60_000);
    const id = await postTeamWeek({ db: f.db, pubsub: f.pubsub }, f.org.id, {
      userId: f.owner.id,
      slot: slot.toISOString(),
      period: "day",
    });
    const [m] = await f.db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.id, id as string));
    const card = teamWeekCardOf(m?.meta);
    const row = card?.moreRows?.find((r) => r.kind === "quality");
    expect(row).toEqual({
      id: `quality:${f.agent.id}:${qualityWeekOf(now)}`,
      kind: "quality",
      agentId: f.agent.id,
      measure: "redo",
      now: 4,
      usual: 1,
      fix: "instructions",
    });
    // Never in `rows`: builds from before it would not know the kind.
    expect(card?.rows.some((r) => (r.kind as string) === "quality")).toBe(false);

    // Applied, the person asks the right hand in their DM with it, in their own words.
    await actOnTeamWeek({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, id as string, {
      rowId: row?.id as string,
      text: "Propose a change to its instructions",
    });
    const lodi = await lodiOf(f);
    const asked = await f.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.channelId, m?.channelId as string), eq(schema.messages.authorUserId, f.owner.id)));
    expect(asked.map((a) => a.body)).toEqual(["Propose a change to its instructions"]);
    expect(lodi.id).toBe(m?.authorAgentId as string);

    // The next day's card does not say it again.
    const next = await postTeamWeek({ db: f.db, pubsub: f.pubsub }, f.org.id, {
      userId: f.owner.id,
      slot: new Date(slot.getTime() + DAY).toISOString(),
      period: "day",
    });
    if (next) {
      const [n] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, next));
      expect(teamWeekCardOf(n?.meta)?.moreRows?.some((r) => r.kind === "quality")).toBe(false);
    }

    // The page's numbers: the last seven days against the usual, the same flag.
    const perf = await agentPerformance(f.db, f.org.id, f.agent.id, end);
    expect(perf.week).toMatchObject({ runs: 5, redoAsks: 4 });
    expect(perf.usual.redo).toBe(1);
    expect(perf.flag?.measure).toBe("redo");
  });

  test("staggers 23 agents, caps concurrency across retries without duplicating/losing results or delaying other work", async () => {
    f = await setup();
    const now = new Date();
    const week = qualityWeekOf(now);
    const end = new Date(`${week}T00:00:00Z`);
    const runAt = new Date(end.getTime() - DAY);

    // Seed 23 active agents (f.agent + 22 additional) with work in the measured week.
    const extraAgents = await f.db
      .insert(schema.agents)
      .values(
        Array.from({ length: 22 }, (_, i) => ({
          orgId: f.org.id,
          name: `Agent ${i + 2}`,
          handle: `agent-${i + 2}`,
          model: f.agent.model,
        })),
      )
      .returning();
    const allAgents = [f.agent, ...extraAgents];
    expect(allAgents).toHaveLength(23);

    await f.db.insert(schema.agentRuns).values(
      allAgents.map((a) => ({
        orgId: f.org.id,
        agentId: a.id,
        channelId: f.general.id,
        threadRootId: crypto.randomUUID(),
        triggerMessageId: crypto.randomUUID(),
        trigger: "mention" as const,
        hop: 1,
        status: "done" as const,
        createdAt: runAt,
        finishedAt: new Date(runAt.getTime() + 10_000),
      })),
    );

    // Enqueueing schedules all 23 agents with staggered nextAttemptAt and is idempotent on repeat ticks.
    expect(await enqueueAgentQuality(f.db, now)).toBe(23);
    expect(await enqueueAgentQuality(f.db, now)).toBe(0);

    const queued = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, AGENT_QUALITY_JOB));
    expect(queued).toHaveLength(23);
    const times = queued.map((j) => j.nextAttemptAt.getTime()).sort((a, b) => a - b);
    expect(times[0]).toBe(now.getTime());
    expect(times[22]).toBe(now.getTime() + 22 * AGENT_QUALITY_STAGGER_MS);
    for (let i = 1; i < times.length; i++) {
      expect((times[i] ?? 0) - (times[i - 1] ?? 0)).toBe(AGENT_QUALITY_STAGGER_MS);
    }

    // Force all 23 jobs due now (simulating burst/simultaneous retries) and fail the first attempt of 11 of them.
    const dueNow = new Date(now.getTime() - 1_000);
    await f.db.update(schema.outbox).set({ nextAttemptAt: dueNow }).where(eq(schema.outbox.kind, AGENT_QUALITY_JOB));

    const cap = KIND_MAX_CONCURRENCY[AGENT_QUALITY_JOB] ?? 2;
    let liveQuality = 0;
    let peakQuality = 0;
    const failedOnce = new Set<string>();
    const otherDone: string[] = [];

    const pump = createOutboxPump(
      f.db,
      {
        [AGENT_QUALITY_JOB]: async (job) => {
          liveQuality++;
          peakQuality = Math.max(peakQuality, liveQuality);
          try {
            await Bun.sleep(15);
            const agentId = String(job.payload.agentId ?? "");
            if (job.attempts === 1 && !failedOnce.has(agentId) && failedOnce.size < 11) {
              failedOnce.add(agentId);
              throw Object.assign(new Error("transient timeout"), { retryable: true });
            }
            await measureAgentQuality(f.db, f.org.id, job.payload);
          } finally {
            liveQuality--;
          }
        },
        "message.posted": async (job) => {
          otherDone.push(`quick:${job.payload.n}`);
        },
        "agent_run.execute": async (job) => {
          otherDone.push(`long:${job.payload.n}`);
        },
      },
      { workerId: "w-quality", maxInFlight: 12, quickSlots: 4 },
    );

    // Enqueue other quick and long jobs alongside the 23 due agent_quality.week jobs.
    await enqueue(f.db, { orgId: f.org.id, kind: "message.posted", payload: { n: 1 }, runAt: dueNow });
    await enqueue(f.db, { orgId: f.org.id, kind: "agent_run.execute", payload: { n: 1 }, runAt: dueNow });

    // First pump claims both non-quality jobs immediately plus at most `cap` quality jobs.
    const firstClaimed = await pump.pump();
    expect(firstClaimed).toBe(2 + cap);
    await pump.idle();
    expect(otherDone.sort()).toEqual(["long:1", "quick:1"]);

    // Drain remaining quality jobs and retries (fast-forwarding retry backoff).
    let safety = 0;
    while (safety++ < 60) {
      await f.db
        .update(schema.outbox)
        .set({ nextAttemptAt: new Date(Date.now() - 1000) })
        .where(and(eq(schema.outbox.kind, AGENT_QUALITY_JOB), eq(schema.outbox.status, "pending")));
      const started = await pump.pump();
      await pump.idle();
      if (started === 0) break;
    }

    expect(peakQuality).toBeLessThanOrEqual(cap);
    expect(failedOnce.size).toBe(11);

    const results = await f.db.select().from(schema.agentQualityWeeks);
    expect(results).toHaveLength(23);
    expect(new Set(results.map((r) => r.agentId)).size).toBe(23);
    const outboxRows = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, AGENT_QUALITY_JOB));
    expect(outboxRows.every((r) => r.status === "done")).toBe(true);
  }, 30_000);

  test("preserves 12-language REDO detection and ignores agent replies containing REDO words", async () => {
    f = await setup();
    const now = new Date();
    const end = new Date(`${qualityWeekOf(now)}T00:00:00Z`);
    const samples = [
      "Please redo this", // EN
      "Pode refazer de novo", // PT
      "Hazlo otra vez por favor", // ES
      "Peux-tu refaire cela ?", // FR
      "Bitte nochmal machen", // DE
      "Puoi rifare questo?", // IT
      "Doe het opnieuw", // NL
      "Zrób to jeszcze raz", // PL
      "Пожалуйста, переделай это", // RU
      "Bunu tekrar yap lütfen", // TR
      "Tolong ulangi lagi", // ID
      "もう一度やり直してください", // JA/CJK
    ];

    for (let i = 0; i < samples.length; i++) {
      const at = new Date(end.getTime() - 2 * DAY + i * 120_000);
      await exchange(f, at, samples[i] as string);
    }

    // Agent message containing REDO words followed by a non-redo person reply must NOT be counted.
    const noiseAt = new Date(end.getTime() - DAY);
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
      body: "I can redo this or try again if needed. Refazer de novo.",
      createdAt: noiseAt,
    });
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "Looks good, thanks!",
      createdAt: new Date(noiseAt.getTime() + 10_000),
    });

    const [currentWeek] = await qualityWeeks(f.db, f.org.id, f.agent.id, end, 1);
    expect(currentWeek?.redoAsks).toBe(samples.length);
  });
});
