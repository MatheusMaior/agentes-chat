import { afterEach, describe, expect, test } from "bun:test";
import { createMemoryRateLimiter } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  ASKED_FOR_ACTION,
  askedMeasureReport,
  askedSays,
  createFakeJudge,
  createJevJudge,
  createToolGateway,
  grantScopes,
  insertMessage,
  type Judge,
  jevMonth,
  listAudit,
  platformSpendThisMonth,
  type ToolContext,
  type ToolDefinition,
  usageReport,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

/**
 * Which cards the person's own words had already asked for, counted beside the card (ADR 0338). It decides nothing:
 * the card opens the same with any answer, or with none.
 */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const YES: Record<string, Record<string, number>> = {
  asked: { exact: 0.91234, part: 0.05, wait: 0 },
  harm: { none: 0.97 },
  differs: { yes: 0.02, no: 0.98 },
};

async function world(options: { judge?: Judge; off?: boolean; level?: "always" | "risky"; setToAsk?: boolean } = {}) {
  f = await setup();
  await f.db
    .update(schema.agents)
    .set({ approvalsLevel: options.level ?? "risky" })
    .where(eq(schema.agents.id, f.agent.id));
  const [connection] = await f.db
    .insert(schema.connectorConnections)
    .values({
      orgId: f.org.id,
      connector: "crm",
      label: "Crane CRM",
      toolPrefix: "crm",
      authType: "none",
      serverUrl: "https://crm.example.com",
    })
    .returning();
  if (!connection) throw new Error("no connection");
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: connection.id, scope: "crm:write" }]);
  const tool = (name: string): ToolDefinition => ({
    name,
    description: name,
    scope: "crm:write",
    connectionId: connection.id,
    connectorLabel: "Crane CRM",
    sensitive: true,
    ...(options.setToAsk ? { setToAsk: true } : {}),
    inputSchema: { type: "object", properties: {}, additionalProperties: true },
    execute: async () => ({ content: "ok" }),
  });
  const fake = createFakeJudge((kind, question) =>
    kind === "asked_measure" ? { probabilities: YES[question] ?? {} } : undefined,
  );
  const gateway = createToolGateway({
    sources: [{ name: "crm", tools: async () => ["crm_update_contact", "crm_delete_contact"].map(tool) }],
    ...(options.off ? {} : { askedMeasure: { judge: options.judge ?? fake, rateLimiter: createMemoryRateLimiter() } }),
  });
  let seq = 0;
  const opens = async (ctx: ToolContext, input: Record<string, unknown>, name = "crm_update_contact") => {
    const result = await gateway.invoke(ctx, {
      toolUseId: `call-${++seq}`,
      name,
      input: { why: "They asked for this change in the contact.", ...input },
    });
    if (result.type !== "approval") throw new Error(`expected a card, got ${JSON.stringify(result)}`);
    return result.approval;
  };
  return { opens, heard: fake.calls };
}

const say = (body: string, extra: Partial<Parameters<typeof insertMessage>[1]> = {}) =>
  insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body,
    ...extra,
  });

async function asks(body: string, extra: Parameters<typeof say>[1] = {}): Promise<ToolContext> {
  const { id } = await say(body, extra);
  const at = { orgId: f.org.id, agentId: f.agent.id, channelId: f.general.id, threadRootId: id, triggerMessageId: id };
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({ ...at, trigger: "mention", hop: 1, status: "running" })
    .returning();
  if (!run) throw new Error("no run");
  return { db: f.db, runId: run.id, ...at };
}

const rowOf = async (approvalId: string) =>
  (await f.db.select().from(schema.auditLog)).find((r) => r.details.approvalId === approvalId);
/** What was kept of the card, once it was: the card never waited for it. */
async function measured(approvalId: string) {
  for (let i = 0; i < 200; i++) {
    const kept = (await rowOf(approvalId))?.details.measured;
    if (kept) return kept;
    await Bun.sleep(10);
  }
  return null;
}
const settle = () => Bun.sleep(150);

const NOTE = { contact_id: "c-88", note: "Wants a demo in January" };
const ORDER = 'add the note "wants a demo in January" to the contact of Mara Quill';

describe("a card of a connected app's action", () => {
  test("keeps the answers beside the card, no word of anyone's, and the audit page doesn't show them", async () => {
    const w = await world();
    const card = await w.opens(await asks(ORDER), NOTE);
    expect(card.status).toBe("pending");
    expect(await measured(card.id)).toEqual({ ...YES, asked: { exact: 0.912, part: 0.05, wait: 0 } });
    expect(w.heard).toHaveLength(1);
    expect(w.heard[0]).toMatchObject({
      calibrated: true,
      questions: ASKED_FOR_ACTION,
      state: {
        typed: [ORDER],
        call: { app: "Crane CRM", action: "crm_update_contact", parameters: NOTE },
        texts: { note: "typed" },
      },
    });
    const { rows } = await listAudit(f.db, f.owner.id, f.org.id, {});
    const shown = rows.find((r) => r.details.approvalId === card.id);
    expect(shown?.details.input).toEqual(NOTE);
    expect(shown?.details).not.toHaveProperty("measured");
  });

  test("opens before the judge answers, and a failing one leaves nothing behind", async () => {
    let fail = (_: Error) => {};
    const judge: Judge = { name: "slow", ask: () => new Promise((_, reject) => (fail = reject)) };
    const w = await world({ judge });
    const card = await w.opens(await asks(ORDER), NOTE);
    await settle();
    fail(new Error("down"));
    await settle();
    expect((await rowOf(card.id))?.details).not.toHaveProperty("measured");
  });

  test("says which rule would have kept it, with the answers where there are words to read", async () => {
    const w = await world();
    const ctx = await asks(ORDER);
    const kept = async (input: Record<string, unknown>, name?: string) =>
      measured((await w.opens(ctx, input, name)).id);
    expect(await kept({ ...NOTE, email: "someone@example.net" })).toEqual(expect.objectContaining({ rule: "address" }));
    expect(await kept({ contact_id: "4915550100200" })).toEqual(
      expect.objectContaining({ rule: "number", harm: YES.harm }),
    );
    expect(await kept(NOTE, "crm_delete_contact")).toEqual(expect.objectContaining({ rule: "high_risk" }));
    expect(w.heard).toHaveLength(3);
    // The request's other cards of this app are told, so the same thing twice reads as done.
    expect(w.heard[1]?.state.done_already).toEqual([
      expect.objectContaining({ action: "crm_update_contact", ended: "waits for a yes" }),
    ]);
    expect(await kept({ note: "word ".repeat(2000) })).toEqual({ rule: "long" });
    await f.db.update(schema.approvals).set({ status: "refused" });
    expect(await kept(NOTE)).toEqual(expect.objectContaining({ rule: "refused" }));
  });

  test("five questions a minute; the cards that need none take none of them", async () => {
    const w = await world();
    const shared = await asks(ORDER);
    const bo = await addMember(f.db, f.org.id, "member", "bo");
    await say("change the phone too", {
      author: { type: "person", userId: bo.id },
      meta: { steeredRunIds: [shared.runId] },
    });
    for (let i = 0; i < 6; i++)
      expect(await measured((await w.opens(shared, { ...NOTE, contact_id: `s-${i}` })).id)).toEqual({ rule: "who" });
    const ctx = await asks(ORDER);
    for (let i = 0; i < 5; i++) {
      const card = await w.opens(ctx, { ...NOTE, contact_id: `c-${i}` });
      expect(await measured(card.id)).toHaveProperty("asked");
    }
    const sixth = await w.opens(ctx, { ...NOTE, contact_id: "c-89" });
    await settle();
    expect((await rowOf(sixth.id))?.details).not.toHaveProperty("measured");
    expect(w.heard).toHaveLength(5);
  });

  test("a key in what they typed, before or for it, is never sent", async () => {
    const w = await world();
    const key = `sk-ant-api03-${"EXAMPLE0".repeat(12)}`;
    const typed = await asks(`${ORDER}, the key is ${key}`);
    expect(await measured((await w.opens(typed, NOTE)).id)).toEqual({ rule: "credential" });
    // Typed earlier in the conversation, it goes nowhere with the next order either.
    expect(await measured((await w.opens(await asks(ORDER), { ...NOTE, contact_id: "c-90" })).id)).toEqual({
      rule: "credential",
    });
    expect(w.heard).toHaveLength(0);
  });

  test("an old order, words a button wrote, someone who doesn't decide, and a location they shared", async () => {
    const w = await world();
    const old = await asks(ORDER);
    await f.db
      .update(schema.messages)
      .set({ createdAt: new Date(Date.now() - 25 * 3_600_000) })
      .where(eq(schema.messages.id, old.triggerMessageId));
    expect(await measured((await w.opens(old, NOTE)).id)).toEqual({ rule: "unsaid" });
    const button = await asks(ORDER, { meta: { untyped: true } });
    expect(await measured((await w.opens(button, { ...NOTE, contact_id: "c-90" })).id)).toEqual({ rule: "unsaid" });
    expect(w.heard).toHaveLength(0);

    const bo = await addMember(f.db, f.org.id, "member", "bo");
    const theirs = await asks(ORDER, { author: { type: "person", userId: bo.id } });
    await f.db.insert(schema.agentQuestions).values({
      orgId: f.org.id,
      runId: theirs.runId ?? "",
      agentId: f.agent.id,
      channelId: f.general.id,
      toolUseId: "where",
      text: "Where are you?",
      kind: "location",
      status: "answered",
      answer: "12.34567, -98.76543",
      answeredByUserId: bo.id,
      answeredAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    });
    const kept = await measured((await w.opens(theirs, { ...NOTE, contact_id: "c-91" })).id);
    expect(kept).toEqual(expect.objectContaining({ rule: "approver", harm: YES.harm }));
    expect(JSON.stringify(w.heard)).not.toContain("12.34567");
  });

  test("an admin's own ask, and a request someone else wrote into", async () => {
    const w = await world({ setToAsk: true });
    const ctx = await asks(ORDER);
    expect(await measured((await w.opens(ctx, NOTE)).id)).toEqual(expect.objectContaining({ rule: "set_to_ask" }));
    const bo = await addMember(f.db, f.org.id, "member", "bo");
    await say("change the phone too", {
      author: { type: "person", userId: bo.id },
      meta: { steeredRunIds: [ctx.runId] },
    });
    expect(await measured((await w.opens(ctx, { ...NOTE, contact_id: "c-90" })).id)).toEqual({ rule: "who" });
    expect(w.heard).toHaveLength(1);
  });

  test("nothing is asked or kept when off, at another level, or in a confidential thread", async () => {
    for (const options of [{ off: true }, { level: "always" as const }, { confidential: true }]) {
      const w = await world(options);
      const ctx = await asks(ORDER);
      if ("confidential" in options) ctx.confidential = true;
      const card = await w.opens(ctx, NOTE);
      await settle();
      expect((await rowOf(card.id))?.details).not.toHaveProperty("measured");
      expect(w.heard).toHaveLength(0);
      await f.close();
    }
    f = undefined as unknown as Fixture;
  });
});

test("what the count costs is the server's: in none of the workspace's usage, nor its AI for the month", async () => {
  const fetcher = (async (_url: string, init?: RequestInit) => {
    const { questions } = JSON.parse(String(init?.body)) as { questions: Record<string, unknown> };
    const answers = Object.fromEntries(Object.keys(questions).map((q) => [q, { probabilities: YES[q] }]));
    return Response.json({ model: "jev-1", answers, usage: { input_tokens: 1000, cost: 0.25 } });
  }) as unknown as typeof fetch;
  let gateway: Parameters<typeof createJevJudge>[0]["gateway"] | undefined;
  const jev = createJevJudge({
    key: "tk",
    gateway: { recordExternalUsage: async (usage) => gateway?.recordExternalUsage(usage) ?? null },
    fetch: fetcher,
  });
  const w = await world({ judge: jev });
  gateway = f.gateway;
  const ctx = await asks(ORDER);
  expect(await measured((await w.opens(ctx, NOTE)).id)).toMatchObject({ harm: YES.harm });
  expect(await f.db.select().from(schema.usageRecords)).toMatchObject([
    { orgId: f.org.id, agentId: null, runId: null, billedTo: "server", requestedModel: "asked_measure" },
  ]);
  expect(await platformSpendThisMonth(f.db, f.org.id)).toBe(0);
  const report = await usageReport(f.db, f.owner.id, f.org.id);
  expect(report).toMatchObject({ totalNanoUsd: 0, byKind: [], platformBilled: { calls: 0, costNanoUsd: 0 } });
  expect(report.agents.map((a) => a.calls)).toEqual(report.agents.map(() => 0));
  // Whoever runs the server still sees it among Jev's.
  expect(await jevMonth(f.db)).toEqual({ decisions: 1, costNanoUsd: 250_000_000 });

  // The workspace's own judgments count as they did.
  await jev.ask({
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: ctx.runId ?? undefined,
    kind: "stop_request",
    state: {},
    questions: { asked: ASKED_FOR_ACTION.asked },
  });
  expect(await platformSpendThisMonth(f.db, f.org.id)).toBe(0.25);
});

describe("the report", () => {
  test("only a yes to every question counts, and a rule stops it", () => {
    expect(askedSays(YES)).toBe(true);
    expect(askedSays({ ...YES, asked: { exact: 0.4, part: 0.45, wait: 0.05 } })).toBe(true);
    expect(askedSays({ ...YES, asked: { exact: 0.79 } })).toBe(false);
    expect(askedSays({ ...YES, asked: { exact: 0.85, wait: 0.1 } })).toBe(false);
    expect(askedSays({ ...YES, harm: { none: 0.7, money: 0.3 } })).toBe(false);
    expect(askedSays({ ...YES, differs: { yes: 0.5 } })).toBe(false);
    expect(askedSays({ rule: "who" })).toBe(false);
  });

  test("counts by kind of action what would have gone, and what people pressed", async () => {
    const w = await world();
    const ctx = await asks(ORDER);
    const free = await w.opens(ctx, NOTE);
    const gone = await w.opens(ctx, NOTE, "crm_delete_contact");
    await Promise.all([measured(free.id), measured(gone.id)]);
    // No answer about it: a card, and the rule that kept it, but not one Jev measured.
    const secret = await w.opens(ctx, { ...NOTE, note: `sk-ant-api03-${"EXAMPLE0".repeat(12)}` });
    expect(await measured(secret.id)).toEqual({ rule: "credential" });
    await f.db.update(schema.approvals).set({ status: "approved" }).where(eq(schema.approvals.id, free.id));
    const since = new Date(Date.now() - 60_000);
    const none = { refused: 0, approved: 0 };
    const rows = await askedMeasureReport(f.db, { since, orgId: f.org.id });
    expect(rows.sort((a, b) => a.kind.localeCompare(b.kind))).toEqual([
      { ...none, kind: "delete", cards: 1, measured: 1, yes: 1, passes: 0, rules: { high_risk: 1 } },
      { ...none, kind: "update", cards: 2, measured: 1, yes: 1, passes: 1, approved: 1, rules: { credential: 1 } },
    ]);
    expect(await askedMeasureReport(f.db, { since: new Date(Date.now() + 60_000) })).toEqual([]);
  });
});
