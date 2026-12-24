import { afterEach, expect, test } from "bun:test";
import { asc, eq, inArray, schema } from "@agenteschat/db";
import { systemText } from "@agenteschat/providers";
import {
  approvalTarget,
  createChannel,
  createWithdrawRequestToolSource,
  decideApproval,
  drainOutbox,
  postPersonMessage,
  type ToolSource,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const WHY = "A pessoa pediu para responder o e-mail de feedback.";
const EMAIL = "3f2a9c1e-5b7d-4e8f-a1c2-d3e4f5a6b7c8";
const OTHER = "7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f";

const sent: string[] = [];
const mail: ToolSource = {
  name: "mail",
  tools: async () => [
    {
      name: "reply_to_received_email",
      description: "Reply to a received email",
      scope: "",
      sensitive: true,
      inputSchema: {
        type: "object",
        properties: { email_id: { type: "string" }, subject: { type: "string" }, text: { type: "string" } },
      },
      execute: async (input) => {
        sent.push((input as { text: string }).text);
        return { content: "sent" };
      },
    },
  ],
};

const reply = (emailId: string, text: string, subject = "Re: Feedback") => ({
  name: "reply_to_received_email",
  input: { email_id: emailId, subject, text, why: WHY },
});

/** What each model call got, in order: the old run's resume reads its replaced request there. */
const prompts: string[] = [];

async function twoAsks(second: string, subject?: string) {
  sent.length = 0;
  prompts.length = 0;
  f = await setup({
    toolSources: [mail],
    reply: (req, call) => {
      prompts.push(JSON.stringify(req));
      if (call === 1) return { chunks: ["Rascunho pronto."], toolUses: [reply(EMAIL, "Oi, Rita. Obrigado.")] };
      if (call === 2)
        return { chunks: ["Ajustei."], toolUses: [reply(second, "Oi, Rita. Obrigado pelo beta.", subject)] };
      // The replaced run, resumed: nothing left to say.
      return { chunks: [] };
    },
  });
  const post = (body: string, threadId?: string) =>
    postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body, threadId });
  const ask = await post("@dev responde o feedback que chegou");
  await drainOutbox(f.db, f.handlers);
  const events = f.listen(f.general.id);
  await post("@dev ajusta: agradece pelo beta", ask.id);
  await drainOutbox(f.db, f.handlers);
  const rows = await f.db.select().from(schema.approvals).orderBy(asc(schema.approvals.createdAt));
  const runs = await f.db.select().from(schema.agentRuns).orderBy(asc(schema.agentRuns.createdAt));
  return { rows, runs, events };
}

test("asked again in a later turn for the same email: the older request is replaced, the new one gets its own card at the bottom, and the old run ends quietly", async () => {
  const { rows, runs, events } = await twoAsks(EMAIL);
  const [old, fresh] = rows;
  if (!old || !fresh) throw new Error("two requests expected");
  expect(old.status).toBe("canceled");
  expect(old.supersededById).toBe(fresh.id);
  expect(fresh.status).toBe("pending");
  // Its own card, posted after the old one: the request to decide is the newest message, not the card above.
  expect(fresh.messageId).not.toBe(old.messageId);
  const cards = await f.db
    .select({ id: schema.messages.id, createdAt: schema.messages.createdAt })
    .from(schema.messages)
    .where(inArray(schema.messages.id, [old.messageId ?? "", fresh.messageId ?? ""]));
  const at = new Map(cards.map((c) => [c.id, c.createdAt.getTime()]));
  expect(at.get(fresh.messageId ?? "")).toBeGreaterThan(at.get(old.messageId ?? "") ?? Infinity);
  // The card heard the old one end, said as replaced.
  const decided = events.find((e) => e.type === "approval.decided") as
    | { approval?: { id: string; supersededById: string | null } }
    | undefined;
  expect(decided?.approval).toMatchObject({ id: old.id, supersededById: fresh.id });
  // The old run read it was replaced, not refused, and said nothing.
  const [first] = runs;
  expect(first?.status).toBe("done");
  expect(prompts[2]).toContain("Replaced by your newer request");
  expect(prompts[2]).not.toContain("refused this action");
  const said = await f.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.agentRunId, first?.id ?? ""));
  expect(said.filter((m) => typeof m.meta.approvalId !== "string").map((m) => m.body)).toEqual([]);
  // Approving the new one sends it once, the old text never.
  await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, fresh.id, { decision: "approve" });
  await drainOutbox(f.db, f.handlers);
  expect(sent).toEqual(["Oi, Rita. Obrigado pelo beta."]);
});

test.each([
  ["another email", OTHER, undefined],
  ["another subject to the same address", EMAIL, "Convite"],
])("%s is another action: both requests keep waiting, on one card", async (_, second, subject) => {
  const { rows } = await twoAsks(second, subject);
  expect(rows.map((r) => [r.status, r.supersededById])).toEqual([
    ["pending", null],
    ["pending", null],
  ]);
  expect(rows[1]?.messageId).toBe(rows[0]?.messageId);
});

/** One person message per step in one thread; each step's run asks for that step's emails (text: which step). */
async function turns(steps: string[][]) {
  sent.length = 0;
  let step = -1;
  let asked = -1;
  f = await setup({
    toolSources: [mail],
    reply: () => {
      // A replaced run, resumed, has nothing left to say.
      if (asked === step) return { chunks: [] };
      asked = step;
      return { chunks: ["Pronto."], toolUses: (steps[step] ?? []).map((id) => reply(id, `passo ${step + 1}`)) };
    },
  });
  let root: string | undefined;
  for (step = 0; step < steps.length; step++) {
    const posted = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: `@dev passo ${step + 1}`,
      threadId: root,
    });
    root ??= posted.id;
    await drainOutbox(f.db, f.handlers);
  }
  const rows = await f.db.select().from(schema.approvals).orderBy(asc(schema.approvals.createdAt));
  return rows.map((r) => ({
    email: (r.params as { email_id: string }).email_id === EMAIL ? "A" : "B",
    step: (r.params as { text: string }).text,
    status: r.status,
    card: r.messageId,
  }));
}

const waiting = (rows: Awaited<ReturnType<typeof turns>>) =>
  rows.filter((r) => r.status === "pending").map((r) => `${r.email} ${r.step}`);

test("asked again twice while another action waits on the first card: only the newest of each stays approvable", async () => {
  const rows = await turns([[EMAIL, OTHER], [EMAIL], [EMAIL]]);
  expect(waiting(rows)).toEqual(["B passo 1", "A passo 3"]);
  // The third ask replaced the second on its own card, and got a card of its own too, not the first one.
  const cards = new Set(rows.map((r) => r.card));
  expect(cards.size).toBe(3);
});

test("a turn that asks two actions again keeps them on one new card; asking one again later replaces only it", async () => {
  const rows = await turns([[EMAIL, OTHER], [EMAIL, OTHER], [OTHER]]);
  expect(waiting(rows)).toEqual(["A passo 2", "B passo 3"]);
  const second = rows.filter((r) => r.step === "passo 2");
  expect(second[0]?.card).toBe(second[1]?.card ?? "");
  expect(new Set(rows.map((r) => r.card)).size).toBe(3);
});

test("the person no longer wants it: the agent takes back what waits here, its card closes and the older run ends quietly", async () => {
  sent.length = 0;
  prompts.length = 0;
  const systems: string[] = [];
  f = await setup({
    askUser: true,
    toolSources: [mail, createWithdrawRequestToolSource()],
    reply: (req, call) => {
      prompts.push(JSON.stringify(req.messages));
      if (call === 1) return { chunks: ["Rascunho pronto."], toolUses: [reply(EMAIL, "Oi, Rita.")] };
      systems.push(systemText(req.system ?? ""));
      const id = /- ([0-9a-f-]{36}): /.exec(systems[0] ?? "")?.[1] ?? "";
      if (call === 2)
        return { chunks: [], toolUses: [{ name: "withdraw_request", input: { id, reason: "Ficou para amanhã" } }] };
      return { chunks: JSON.stringify(req.messages.at(-1)).includes("Withdrawn:") ? ["Ok, não envio."] : [] };
    },
  });
  const post = (body: string) =>
    postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body });
  const ask = await post("@dev responde o feedback que chegou");
  await drainOutbox(f.db, f.handlers);
  const [waits] = await f.db.select().from(schema.approvals);
  if (!waits) throw new Error("a request expected");
  // From another conversation it isn't offered, nor taken back by its id.
  const elsewhere = await createChannel(f.db, f.owner.id, f.org.id, { name: "random" });
  const source = createWithdrawRequestToolSource();
  const ctx = (agentId: string, channelId: string) => ({
    db: f.db,
    orgId: f.org.id,
    agentId,
    runId: crypto.randomUUID(),
    channelId,
    threadRootId: ask.id,
    triggerMessageId: ask.id,
  });
  expect(await source.tools(ctx(f.agent.id, elsewhere.id))).toEqual([]);
  const [tool] = await source.tools(ctx(f.agent.id, waits.channelId));
  for (const other of [ctx(f.agent.id, elsewhere.id), ctx(crypto.randomUUID(), waits.channelId)])
    expect((await tool?.execute({ id: waits.id }, other))?.content).toContain("No open request of yours");

  await post("@dev deixa pra lá, não responde");
  await drainOutbox(f.db, f.handlers);
  const [row] = await f.db.select().from(schema.approvals);
  expect(row).toMatchObject({ status: "canceled", decidedByUserId: null, reason: "Ficou para amanhã" });
  expect(prompts.some((p) => p.includes("You withdrew this request yourself"))).toBe(true);
  expect(sent).toEqual([]);
  const runs = await f.db.select().from(schema.agentRuns);
  expect(runs.map((r) => r.status)).toEqual(["done", "done"]);
});

test("an action's target: its ids and names, one level into a wrapped call; none, and nothing is ever replaced", () => {
  expect(approvalTarget({ email_id: EMAIL, text: "a" })).toBe(approvalTarget({ text: "b", email_id: EMAIL }));
  expect(approvalTarget({ email_id: EMAIL })).not.toBe(approvalTarget({ email_id: OTHER }));
  expect(approvalTarget({ name: "SEND", arguments: { to: "a@example.com", body: "x" } })).toBe(
    approvalTarget({ name: "SEND", arguments: { to: "a@example.com", body: "y" } }),
  );
  expect(approvalTarget({ month: "2026-11", revenue: 1 })).toBeNull();
  // The same place, another item in it.
  const items: [object, object, object][] = [
    [{ to: "ana@example.com" }, { subject: "Invoice 10" }, { subject: "Invoice 11" }],
    [{ owner: "acme", repo: "app" }, { title: "Login fails" }, { title: "Search is slow" }],
    [{ calendar_id: "team" }, { summary: "Planning" }, { summary: "Review" }],
    [{ spreadsheet_id: "s1" }, { range: "Sales!A1" }, { range: "Costs!A1" }],
  ];
  for (const [place, one, other] of items) {
    expect(approvalTarget({ ...place, ...one })).not.toBe(approvalTarget({ ...place, ...other }));
    expect(approvalTarget({ ...place, ...one, body: "a" })).toBe(approvalTarget({ ...place, ...one, body: "b" }));
  }
});
