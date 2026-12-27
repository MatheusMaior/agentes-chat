import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import { systemText } from "@agenteschat/providers";
import {
  ConflictError,
  consolidateItem,
  createAgent,
  getAgent,
  insertMessage,
  listNotifications,
  listProposals,
  MissingCredentialError,
  postPersonMessage,
  proposeChange,
  proposeFromItem,
  SETTLE_JOB,
  undoProposal,
} from "../src";
import { reviewLanguage, reviewLine, settleProposals } from "../src/context/proposal-review";
import {
  askedWords,
  decideProposal,
  leftOutByReview,
  NO_CHANNEL_REASON,
  proposeSkillChange,
  queueSettle,
  withdrawProposal,
} from "../src/context/proposals";
import { openRequestsOf } from "../src/open-requests";
import { addMember, setup as baseSetup, type Fixture } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

interface Verdict {
  apply: boolean;
  why: string;
  rule?: string;
  replaces?: string;
}
/** What the review answers for each change of the next call (`c1`, `c2`…). */
let verdicts: Verdict[] = [];
const isReview = (system: string) => system.includes("You look after how a team of AI agents is set up.");

const setup = () =>
  baseSetup({
    reply: (req) => {
      if (!isReview(systemText(req.system))) return { chunks: ["ok"] };
      const changes = verdicts.map((v, i) => ({ id: `c${i + 1}`, rule: "", replaces: "", ...v }));
      return { chunks: [JSON.stringify({ changes })] };
    },
  });

/** A verified lesson of the fixture's agent, seen twice: strong enough to be promoted. */
const lesson = async (content: string) => {
  const input = {
    orgId: f.org.id,
    kind: "lesson" as const,
    scopeType: "agent" as const,
    agentId: f.agent.id,
    subject: content,
    content,
    trust: "high" as const,
    evidence: [{ type: "human" as const, ref: crypto.randomUUID(), at: new Date().toISOString() }],
    confidence: 0.9,
  };
  await consolidateItem(f.db, input);
  return (await consolidateItem(f.db, input)).item;
};

const LONG_LESSON =
  "When the person asked for the weekly report on Monday, the agent wrote it in English and the person answered that every report for this team must be in Portuguese, including the tables.";

const settle = (ids: string[], origin: Parameters<typeof settleProposals>[1]["origin"]) =>
  settleProposals({ context: f.context }, { orgId: f.org.id, ids, origin });

const row = async (id: string) => {
  const [p] = await f.db.select().from(schema.contextProposals).where(eq(schema.contextProposals.id, id));
  return p;
};
const instructions = async () => (await getAgent(f.db, f.org.id, f.agent.id))?.instructions ?? "";

describe("agents apply their improvements (ADR 0219)", () => {
  test("a lesson the memory keeps seeing becomes one short rule, applied by its agent, and its keeper hears it", async () => {
    f = await setup();
    const item = await lesson(LONG_LESSON);
    const p = await proposeFromItem(f.context, item);
    if (!p) throw new Error("not proposed");
    expect(p.status).toBe("pending");
    // Nobody is asked: the review is queued.
    const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, SETTLE_JOB));
    expect(jobs.map((j) => j.payload)).toEqual([{ ids: [p.id], origin: "memory" }]);

    verdicts = [
      { apply: true, why: "Os relatórios do time são em português.", rule: "Escreva relatórios em português." },
    ];
    expect(await settle([p.id], "memory")).toEqual({ applied: [p.id], left: [] });

    // The rule, not the lesson's whole text.
    const text = await instructions();
    expect(text).toBe("Answer briefly.\n\n- Escreva relatórios em português.");
    expect(text).not.toContain("weekly report");
    const done = await row(p.id);
    expect(done?.status).toBe("accepted");
    expect(done?.decidedByAgentId).toBe(f.agent.id);
    expect(done?.decidedByUserId).toBeNull();
    expect(done?.review).toBe("Os relatórios do time são em português.");
    // The lesson lives in the instructions now, not twice in the prompt.
    const [kept] = await f.db.select().from(schema.contextItems).where(eq(schema.contextItems.id, item.id));
    expect(kept?.status).toBe("archived");

    const audit = await f.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.orgId, f.org.id), eq(schema.auditLog.action, "proposal.accepted")));
    expect(audit.map((a) => [a.actorType, a.actorId, a.onBehalfOfUserId])).toEqual([["agent", f.agent.id, f.owner.id]]);

    const inbox = await listNotifications({ db: f.db }, f.owner.id, f.org.id);
    const notice = inbox.items.find((n) => n.kind === "proposal_applied");
    expect(notice?.waiting).toBe(false);
    expect(notice?.source.proposalId).toBe(p.id);

    // The history says who applied it and offers Desfazer.
    const [view] = await listProposals(f.db, f.owner.id, f.org.id, { ids: [p.id] });
    expect(view?.undoable).toBe(true);
  });

  test("a rule takes the place of the older line it names", async () => {
    f = await setup();
    await f.db
      .update(schema.agents)
      .set({ instructions: "Answer briefly.\n- Escreva relatórios em inglês." })
      .where(eq(schema.agents.id, f.agent.id));
    const p = await proposeFromItem(f.context, await lesson(LONG_LESSON));
    if (!p) throw new Error("not proposed");
    verdicts = [
      {
        apply: true,
        why: "O time trocou para português.",
        rule: "Escreva relatórios em português.",
        replaces: "Escreva relatórios em inglês.",
      },
    ];
    await settle([p.id], "memory");
    expect(await instructions()).toBe("Answer briefly.\n- Escreva relatórios em português.");
  });

  test("left out: nothing changes, the why stays on the row, and the lesson stays in memory", async () => {
    f = await setup();
    const item = await lesson(LONG_LESSON);
    const p = await proposeFromItem(f.context, item);
    if (!p) throw new Error("not proposed");
    verdicts = [{ apply: false, why: "Foi um pedido de uma vez só." }];
    expect(await settle([p.id], "memory")).toEqual({ applied: [], left: [p.id] });
    expect(await instructions()).toBe("Answer briefly.");
    const left = await row(p.id);
    expect(left?.status).toBe("rejected");
    expect(left?.review).toBe("Foi um pedido de uma vez só.");
    expect(left?.decidedByAgentId).toBe(f.agent.id);
    const [kept] = await f.db.select().from(schema.contextItems).where(eq(schema.contextItems.id, item.id));
    expect(kept?.status).toBe("active");
    // Never proposed again.
    expect(await proposeFromItem(f.context, kept as typeof item)).toBeNull();
  });

  test("a change someone asked for but can't make is applied as someone who may", async () => {
    f = await setup();
    const member = await addMember(f.db, f.org.id, "member", "Bia");
    const ada = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Ada", handle: "ada", role: "Dev", instructions: "Seja breve.", audienceMode: "everyone" },
      { model: "claude-sonnet-5-5" },
    );
    const { proposals } = await proposeChange(
      { db: f.db, pubsub: f.pubsub, judge: f.context.judge },
      {
        orgId: f.org.id,
        agentId: f.agent.id,
        target: "agent_instructions",
        agentIds: [ada.id],
        change: "Responda em português.",
        rationale: "",
        requesterId: member.id,
      },
    );
    const [p] = proposals;
    if (!p) throw new Error("not proposed");
    expect(p.canDecide).toBe(false);
    verdicts = [{ apply: true, why: "Ajuda o time." }];
    expect(await settle([p.id], "asked_other")).toEqual({ applied: [p.id], left: [] });
    expect((await getAgent(f.db, f.org.id, ada.id))?.instructions).toBe("Seja breve.\n\n- Responda em português.");
    // The member who asked can't put it back: who may make the change can.
    expect((await listProposals(f.db, member.id, f.org.id, { ids: [p.id] }))[0]?.undoable ?? false).toBe(false);
    expect((await listProposals(f.db, f.owner.id, f.org.id, { ids: [p.id] }))[0]?.undoable).toBe(true);
  });

  test("Desfazer puts the text back, the agent keeps it as a lesson, and the rule's lesson returns to memory", async () => {
    f = await setup();
    const item = await lesson(LONG_LESSON);
    const p = await proposeFromItem(f.context, item);
    if (!p) throw new Error("not proposed");
    verdicts = [{ apply: true, why: "Ajuda.", rule: "Escreva relatórios em português." }];
    await settle([p.id], "memory");

    const undone = await undoProposal({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, p.id);
    expect(undone.status).toBe("undone");
    expect(undone.undoneByUserId).toBe(f.owner.id);
    expect(await instructions()).toBe("Answer briefly.");
    const [back] = await f.db.select().from(schema.contextItems).where(eq(schema.contextItems.id, item.id));
    expect(back?.status).toBe("active");
    const refused = await f.db
      .select()
      .from(schema.contextItems)
      .where(and(eq(schema.contextItems.orgId, f.org.id), eq(schema.contextItems.kind, "lesson")));
    expect(refused.some((i) => i.content.includes("Escreva relatórios em português."))).toBe(true);
    await expect(undoProposal({ db: f.db }, f.owner.id, f.org.id, p.id)).rejects.toBeInstanceOf(ConflictError);
  });

  test("Desfazer refuses once the text changed since", async () => {
    f = await setup();
    const p = await proposeFromItem(f.context, await lesson(LONG_LESSON));
    if (!p) throw new Error("not proposed");
    verdicts = [{ apply: true, why: "Ajuda.", rule: "Escreva relatórios em português." }];
    await settle([p.id], "memory");
    await f.db.update(schema.agents).set({ instructions: "Outra coisa." }).where(eq(schema.agents.id, f.agent.id));
    const error = await undoProposal({ db: f.db }, f.owner.id, f.org.id, p.id).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).code).toBe("proposal.changed");
    expect(await instructions()).toBe("Outra coisa.");
  });

  test("without a review: a lesson stays in memory, the agent's own change applies as it was", async () => {
    f = await setup();
    const p = await proposeFromItem(f.context, await lesson(LONG_LESSON));
    if (!p) throw new Error("not proposed");
    const failing = {
      ...f.context,
      gateway: {
        ...f.context.gateway,
        complete: async () => {
          throw new Error("the model refused");
        },
      },
    };
    expect(await settleProposals({ context: failing }, { orgId: f.org.id, ids: [p.id], origin: "memory" })).toEqual({
      applied: [],
      left: [p.id],
    });
    expect(await instructions()).toBe("Answer briefly.");
  });

  test("the review reads what the person wrote, never the run's outside content, to tell their wish", async () => {
    f = await setup();
    const words = "Duda, a partir de agora comece cada revisão de PR dizendo o nível de risco, em uma linha.";
    const { proposals } = await proposeChange(
      { db: f.db, pubsub: f.pubsub, judge: f.context.judge },
      {
        orgId: f.org.id,
        agentId: f.agent.id,
        target: "agent_instructions",
        change: "Comece cada revisão de PR dizendo o nível de risco, em uma linha.",
        rationale: "",
        requesterId: f.owner.id,
      },
    );
    const [p] = proposals;
    if (!p) throw new Error("not proposed");
    await queueSettle(f.db, f.org.id, [p.id], "outside", words);
    const [job] = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, SETTLE_JOB));
    expect(job?.payload).toEqual({ ids: [p.id], origin: "outside", words });
    verdicts = [{ apply: true, why: "É o que a pessoa pediu." }];
    await settleProposals(
      { context: f.context },
      { orgId: f.org.id, ids: [p.id], origin: "outside", words: String(job?.payload.words) },
    );
    const review = f.provider.calls.find((c) => isReview(systemText(c.request.system)));
    const asked = (review?.request.messages ?? [])
      .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
      .join("\n");
    expect(asked).toContain(`What the person wrote: """${words}`);
    expect((await row(p.id))?.status).toBe("accepted");
  });

  test("a file attached to the request is part of the person's words, by its name", async () => {
    f = await setup();
    const trigger = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "make this a skill",
      meta: { artifacts: [{ id: crypto.randomUUID(), version: 1, title: "kit-main.zip" }] },
    });
    const words = await askedWords(f.db, { orgId: f.org.id, triggerMessageId: trigger.id }, f.owner.id);
    expect(words).toBe("make this a skill\n(Attached: kit-main.zip)");
  });

  test("a long skill rewrite reaches the review whole, and what it left out its owner applies in one tap", async () => {
    f = await setup();
    const steps = (n: number, how: string) =>
      Array.from({ length: n }, (_, i) => `${i + 1}. Open the invoice and check line ${i + 1} ${how}.`).join("\n");
    const before = `# invoice-check\n\nSign in through the old gateway.\n\n${steps(120, "against the order")}`;
    const after = `# invoice-check\n\nSign in through the new gateway at vpn2.example.com, never the old one.\n\n${steps(120, "against the order and the price list")}\n\nAt the end, post the totals in #finance.`;
    expect(after.length).toBeGreaterThan(8000);
    const [skill] = await f.db
      .insert(schema.skills)
      .values({
        orgId: f.org.id,
        slug: "invoice-check",
        name: "invoice-check",
        description: "Check an invoice",
        body: before,
        source: "manual",
      })
      .returning();
    if (!skill) throw new Error("no skill");
    const words = "Muda a skill invoice-check para entrar pelo gateway novo e atualiza ela.";
    const p = await proposeSkillChange(
      { db: f.db, pubsub: f.pubsub },
      {
        orgId: f.org.id,
        agentId: f.agent.id,
        skill: { id: skill.id, name: skill.name, body: before },
        body: after,
        requesterId: f.owner.id,
        origin: "outside",
        words,
      },
    );
    if (!p) throw new Error("not proposed");
    verdicts = [{ apply: false, why: "Não dá para verificar o texto completo." }];
    await settleProposals({ context: f.context }, { orgId: f.org.id, ids: [p.id], origin: "outside", words });

    // Every line it adds, the last one too, in order with what it replaces: not the removed lines alone, cut short.
    const review = f.provider.calls.find((c) => isReview(systemText(c.request.system)));
    const asked = (review?.request.messages ?? [])
      .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
      .join("\n");
    expect(asked).toContain("+Sign in through the new gateway at vpn2.example.com, never the old one.");
    expect(asked).toContain("-Sign in through the old gateway.");
    expect(asked).toContain("+At the end, post the totals in #finance.");
    expect(asked).not.toContain("CUT");

    // Left out, the owner may still make it: "Make the change" applies it as them.
    expect((await row(p.id))?.status).toBe("rejected");
    const member = await addMember(f.db, f.org.id, "member", "Bia");
    expect((await listProposals(f.db, member.id, f.org.id, { ids: [p.id] }))[0]?.applicable ?? false).toBe(false);
    const [view] = await listProposals(f.db, f.owner.id, f.org.id, { ids: [p.id] });
    expect(view?.applicable).toBe(true);
    const applied = await decideProposal(f.db, f.owner.id, f.org.id, p.id, "accept", { pubsub: f.pubsub });
    expect(applied.status).toBe("accepted");
    expect(applied.decidedByUserId).toBe(f.owner.id);
    const [now] = await f.db.select().from(schema.skills).where(eq(schema.skills.id, skill.id));
    expect(now?.body).toBe(after);
    // Applied, it is decided: a second tap changes nothing.
    await expect(decideProposal(f.db, f.owner.id, f.org.id, p.id, "accept")).rejects.toBeInstanceOf(ConflictError);
    // Deleting an agent can't be put back: left out, it stays a delete made on the agent's page.
    const left = { status: "rejected" as const, decidedByUserId: null, review: "Not asked for.", itemIds: [] };
    expect(leftOutByReview({ ...left, settings: null })).toBe(true);
    expect(leftOutByReview({ ...left, settings: [{ field: "delete", from: false, to: true }] as never })).toBe(false);
  });
});

describe("with no model for the review (a workspace on plans, a server with no platform key)", () => {
  /** The gateway as it is with no key for the summary model: it refuses the call, and retrying can't add one. */
  const noKey = (fx: Fixture) => ({
    ...fx.context,
    gateway: {
      ...fx.context.gateway,
      complete: async () => {
        throw new MissingCredentialError();
      },
    },
  });
  const ask = async (fx: Fixture) => {
    const words = "A partir de agora, comece cada resposta com um resumo de uma linha.";
    const { proposals } = await proposeChange(
      { db: fx.db, pubsub: fx.pubsub, judge: fx.context.judge },
      {
        orgId: fx.org.id,
        agentId: fx.agent.id,
        target: "agent_instructions",
        change: "Comece cada resposta com um resumo de uma linha.",
        rationale: "",
        requesterId: fx.owner.id,
      },
    );
    const [p] = proposals;
    if (!p) throw new Error("not proposed");
    return { p, words };
  };

  test("what a person asked after outside content is weighed by the judge, and applied when it holds", async () => {
    f = await baseSetup({ judge: (kind) => (kind === "proposal_review" ? 0.9 : undefined) });
    const { p, words } = await ask(f);
    expect(
      await settleProposals({ context: noKey(f) }, { orgId: f.org.id, ids: [p.id], origin: "outside", words }),
    ).toEqual({ applied: [p.id], left: [] });
    expect(await instructions()).toContain("Comece cada resposta com um resumo de uma linha.");
    expect((await row(p.id))?.status).toBe("accepted");
    // The judge read the change and what the person wrote.
    const judged = (f.context.judge as unknown as { calls: { kind: string; state: Record<string, unknown> }[] }).calls;
    const call = judged.find((c) => c.kind === "proposal_review");
    expect(Object.keys(call?.state ?? {})).toEqual(["c1"]);
    expect(String(call?.state.c1)).toContain(`What the person wrote: """${words}`);
  });

  test("what the judge leaves out stays out; with no judge either it stays out, and nobody is told to get a key", async () => {
    f = await baseSetup({ judge: (kind) => (kind === "proposal_review" ? 0.1 : undefined) });
    const first = await ask(f);
    await settleProposals(
      { context: noKey(f) },
      { orgId: f.org.id, ids: [first.p.id], origin: "outside", words: first.words },
    );
    expect((await row(first.p.id))?.status).toBe("rejected");
    expect(await instructions()).toBe("Answer briefly.");

    f.close();
    f = await setup();
    const second = await ask(f);
    const neither = {
      ...noKey(f),
      judge: {
        name: "off",
        ask: async () => {
          throw new Error("judge: no Jev key");
        },
      },
    };
    await settleProposals(
      { context: neither },
      { orgId: f.org.id, ids: [second.p.id], origin: "outside", words: second.words },
    );
    const left = await row(second.p.id);
    expect(left?.status).toBe("rejected");
    // In the language of who asked, said to be: the apps show it as it is.
    expect(left?.review).toBe(reviewLine("pt-BR", "leftOut"));
    expect(left?.reviewLocale).toBe("pt-BR");
  });

  test("a long skill rewrite reaches the judge whole too: its blocks are made for the judge's size, not cut silently", async () => {
    f = await baseSetup({ judge: (kind) => (kind === "proposal_review" ? 0.9 : undefined) });
    const lines = (word: string) =>
      Array.from({ length: 700 }, (_, i) => `${i + 1}. ${word} the record number ${i + 1} and note it.`).join("\n");
    const before = lines("Check");
    const after = `${lines("Verify")}\nLast: send the summary to the owner.`;
    const [skill] = await f.db
      .insert(schema.skills)
      .values({
        orgId: f.org.id,
        slug: "records",
        name: "records",
        description: "Records",
        body: before,
        source: "manual",
      })
      .returning();
    if (!skill) throw new Error("no skill");
    const words = "Rewrite the records skill to verify instead of check.";
    const p = await proposeSkillChange(
      { db: f.db, pubsub: f.pubsub },
      {
        orgId: f.org.id,
        agentId: f.agent.id,
        skill: { id: skill.id, name: skill.name, body: before },
        body: after,
        requesterId: f.owner.id,
        origin: "outside",
        words,
      },
    );
    if (!p) throw new Error("not proposed");
    await settleProposals({ context: noKey(f) }, { orgId: f.org.id, ids: [p.id], origin: "outside", words });
    const judged = (f.context.judge as unknown as { calls: { kind: string; state: Record<string, unknown> }[] }).calls;
    const block = String(judged.find((c) => c.kind === "proposal_review")?.state.c1);
    expect(block).toContain("Last: send the summary to the owner.");
    expect(block.endsWith("</change>")).toBe(true);
  });
});

describe("the review's why reaches people in their language, with no internal names (ADR 0219)", () => {
  /** A member (who reads the app in Portuguese, as the tests' people do) and an agent in no channel. */
  const people = async (fx: Fixture) => {
    const member = await addMember(fx.db, fx.org.id, "member", "Rui");
    const bia = await createAgent(
      fx.db,
      fx.owner.id,
      fx.org.id,
      { name: "Bia", handle: "bia", role: "Suporte", instructions: "Seja breve.", audienceMode: "everyone" },
      { model: "claude-sonnet-5-5" },
    );
    return { member, bia };
  };
  /** The right hand's kind of fix, as the week's card makes it: Bia into #general, for whoever reads the card. */
  const intoGeneral = async (fx: Fixture, agentId: string, requesterId: string) => {
    const [p] = await fx.db
      .insert(schema.contextProposals)
      .values({
        orgId: fx.org.id,
        target: "agent_settings",
        agentId,
        proposedByAgentId: fx.agent.id,
        requestedByUserId: requesterId,
        baseHash: "",
        proposedText: "",
        diff: "",
        settings: [{ field: "channel_add", channelId: fx.general.id, from: null, to: true }],
        rationale: NO_CHANNEL_REASON,
      })
      .returning();
    if (!p) throw new Error("no proposal");
    return p;
  };
  const speaks = (fx: Fixture, userId: string, locale: string | null) =>
    fx.db.update(schema.users).set({ locale }).where(eq(schema.users.id, userId));

  test("its instructions and schema ask for one plain sentence in a named language, never a tool's or field's id", async () => {
    f = await setup();
    const { member, bia } = await people(f);
    const p = await intoGeneral(f, bia.id, member.id);
    verdicts = [
      { apply: false, why: "Ninguém pediu para colocar a Bia no #general, então fica para quem cuida dela." },
    ];
    expect(await settle([p.id], "agent")).toEqual({ applied: [], left: [p.id] });

    const review = f.provider.calls.find((c) => isReview(systemText(c.request.system)));
    const system = systemText(review?.request.system ?? "");
    expect(system).toContain("written in the language its change's `Language of why` line names");
    expect(system).toContain("Never write the name or id of a tool, a setting or a field, code, JSON");
    // The old rule took the language of a text a settings change doesn't have: English, with the setting's id.
    expect(system).not.toContain("in the language the current text (or the lesson) is written in, with no code");
    const answer = review?.request.outputSchema as
      | { properties: { changes: { items: { properties: { why: { description?: string } } } } } }
      | undefined;
    const whyField = answer?.properties.changes.items.properties.why;
    expect(whyField?.description).toContain("`Language of why`");
    expect(whyField?.description).toContain("no tool, setting or field name or id");

    // The change reads in people's words, in the language of who the card is for.
    const asked = (review?.request.messages ?? [])
      .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
      .join("\n");
    expect(asked).toContain("Language of why: pt-BR, Portuguese (Brazil)");
    expect(asked).toContain("Its seat in #general: not in it → in it, answering without being mentioned");
    expect(asked).not.toContain("channel_add");
    expect(asked).not.toContain(f.general.id);

    // Stored with the language it was written in: the apps show it to people.
    const left = await row(p.id);
    expect(left?.review).toBe("Ninguém pediu para colocar a Bia no #general, então fica para quem cuida dela.");
    expect(left?.reviewLocale).toBe("pt-BR");
  });

  test("whose language: who asked, else who looks after the agent, else the workspace's first owner", async () => {
    f = await setup();
    const { member, bia } = await people(f);
    await speaks(f, member.id, "es");
    const asked = { orgId: f.org.id, agentId: bia.id, requestedByUserId: member.id };
    expect(await reviewLanguage(f.db, asked)).toBe("es");
    // Nobody asked: who looks after Bia, its owner.
    expect(await reviewLanguage(f.db, { ...asked, requestedByUserId: null })).toBe("pt-BR");
    // A workspace-wide change: the workspace's first owner, the same person here.
    await speaks(f, f.owner.id, "fr");
    expect(await reviewLanguage(f.db, { orgId: f.org.id, agentId: null, requestedByUserId: null })).toBe("fr");
    // Whoever chose no language is passed over; with nobody who did, English.
    await speaks(f, f.owner.id, null);
    expect(await reviewLanguage(f.db, { ...asked, requestedByUserId: null })).toBe("en");
  });

  test("with nothing to review it, someone who can make it is asked; the server's own lines exist in each language", async () => {
    f = await setup();
    const { member, bia } = await people(f);
    const p = await intoGeneral(f, bia.id, member.id);
    const neither = {
      ...f.context,
      gateway: {
        ...f.context.gateway,
        complete: async () => {
          throw new MissingCredentialError();
        },
      },
      judge: {
        name: "off",
        ask: async () => {
          throw new Error("judge: no Jev key");
        },
      },
    };
    await settleProposals({ context: neither }, { orgId: f.org.id, ids: [p.id], origin: "asked_other" });
    // Nothing can review what she can't make herself: whoever can is asked, and makes it with one button.
    expect(await row(p.id)).toMatchObject({ status: "pending", review: null });
    expect((await row(p.id))?.askedAt).not.toBeNull();
    const [theirs] = await listProposals(f.db, f.owner.id, f.org.id, { ids: [p.id] });
    expect(theirs).toMatchObject({ canDecide: true, applicable: true });
    // Every line the server writes has its own words in each language.
    for (const line of ["noAnswer", "leftOut", "ruleRefused", "noRule", "nobodyMay", "notApplied"] as const) {
      expect(reviewLine("en", line)).not.toContain("proposals.");
      expect({ line, same: reviewLine("pt-BR", line) === reviewLine("en", line) }).toEqual({ line, same: false });
    }
  });
});

describe("a left-out change never stays waiting on a click", () => {
  const leftOut = async (change: string) => {
    const ada = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      {
        name: "Ada",
        handle: `ada${Math.random().toString(36).slice(2, 6)}`,
        role: "Dev",
        instructions: "Seja breve.",
        audienceMode: "everyone",
      },
      { model: "claude-sonnet-5-5" },
    );
    const { proposals } = await proposeChange(
      { db: f.db, pubsub: f.pubsub, judge: f.context.judge },
      {
        orgId: f.org.id,
        agentId: f.agent.id,
        target: "agent_instructions",
        agentIds: [ada.id],
        change,
        rationale: "",
        requesterId: f.owner.id,
      },
    );
    const [p] = proposals;
    if (!p) throw new Error("not proposed");
    verdicts = [{ apply: false, why: "Ninguém pediu isso." }];
    expect(await settle([p.id], "asked_other")).toEqual({ applied: [], left: [p.id] });
    return p.id;
  };
  const view = async (id: string) => (await listProposals(f.db, f.owner.id, f.org.id, { ids: [id] }))[0];

  test("whoever may make it dismisses it: it ends as their refusal and stops asking them", async () => {
    f = await setup();
    const id = await leftOut("Responda em francês.");
    expect((await view(id))?.applicable).toBe(true);
    const dismissed = await decideProposal(f.db, f.owner.id, f.org.id, id, "reject", { pubsub: f.pubsub });
    expect(dismissed).toMatchObject({ status: "rejected", decidedByUserId: f.owner.id });
    expect((await view(id))?.applicable).toBe(false);
    await expect(decideProposal(f.db, f.owner.id, f.org.id, id, "accept")).rejects.toBeInstanceOf(ConflictError);
  });

  test("the agent that proposed it lists it as open and withdraws it", async () => {
    f = await setup();
    const id = await leftOut("Responda em alemão.");
    const message = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev retire a proposta",
    });
    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, message.id));
    if (!run) throw new Error("missing run");
    const open = await openRequestsOf(f.db, run);
    expect(open.map((r) => [r.id, r.kind])).toEqual([[id, "change"]]);
    // Another agent can't take it back.
    expect(await withdrawProposal({ db: f.db, pubsub: f.pubsub }, crypto.randomUUID(), id)).toBe(false);
    expect(await withdrawProposal({ db: f.db, pubsub: f.pubsub }, f.agent.id, id)).toBe(true);
    expect(await openRequestsOf(f.db, run)).toEqual([]);
    expect((await view(id))?.applicable).toBe(false);
    expect(await row(id)).toMatchObject({ status: "rejected", decidedByAgentId: f.agent.id, review: null });
  });
});
