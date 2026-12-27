import { afterEach, describe, expect, test } from "bun:test";
import { userTopic } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  archiveAgent,
  consolidateItem,
  consolidateOrg,
  createAgent,
  decideProposal,
  itemWords,
  listAgentScopes,
  listNotifications,
  listProposals,
  orgOverview,
  proposeChange,
  proposeFromItem,
  queueSettle,
  receiptLine,
  setAgentEditors,
  setAgentScopes,
  updateAgent,
} from "../src";
import { swapCarried } from "../src/context/proposals";
import { addMember, type Fixture, queuedReviews, settleQueued, setup, withReview } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

const REFUSED = "A person refused this change; don't propose it again: ";

const teammate = (handle: string) =>
  createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: handle, handle, role: "Dev", instructions: "Seja breve.", audienceMode: "everyone" },
    { model: "claude-sonnet-5-5" },
  );

const propose = (agentIds: string[], change: string, requesterId = f.owner.id) =>
  proposeChange(
    { db: f.db, pubsub: f.pubsub, judge: f.context.judge },
    {
      orgId: f.org.id,
      agentId: f.agent.id,
      target: "agent_instructions",
      agentIds,
      change,
      rationale: "",
      requesterId,
    },
  );

/** A verified lesson of the fixture's agent, strong enough to become a proposal. */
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

const rows = () => f.db.select().from(schema.contextProposals);
const open = async () => (await rows()).filter((p) => p.status === "pending");

describe("a refusal", () => {
  test("teaches the agent and never comes back as a proposal, however often it is refused", async () => {
    f = await setup();
    const ada = await teammate("ada");
    const lia = await teammate("lia");
    const { proposals } = await propose([ada.id, lia.id], "Remover o sistema antigo.");
    for (const p of proposals) await decideProposal(f.db, f.owner.id, f.org.id, p.id, "reject");
    await consolidateOrg(f.context, f.org.id);

    const [taught] = await f.db.select().from(schema.contextItems).where(eq(schema.contextItems.kind, "lesson"));
    expect(taught).toMatchObject({ agentId: f.agent.id, status: "active", recurrence: 2 });
    expect(await open()).toEqual([]);
    const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
    expect(agent?.instructions).not.toContain("refused");
  });

  test("of an approval is no rule to propose either", async () => {
    f = await setup();
    const item = await lesson('"Fazer deploy" was refused by a person.');
    expect(await proposeFromItem(f, item)).toBeNull();
  });

  test("a change a person refused isn't proposed again from another memory", async () => {
    f = await setup();
    const first = await proposeFromItem(f, await lesson("Sempre responder em português."));
    await decideProposal(f.db, f.owner.id, f.org.id, first?.id ?? "", "reject");
    const again = await lesson("Sempre responder em português.");
    expect(await proposeFromItem(f, { ...again, proposedAt: null })).toBeNull();
    expect(await open()).toEqual([]);
  });
});

describe("what people read of the server's own lessons", () => {
  test("only the words it is about, and how they came", async () => {
    f = await setup();
    const of = (content: string) => itemWords({ content });
    expect(of(`${REFUSED}## Learned - Remover o sistema antigo.`)).toEqual({
      text: "Remover o sistema antigo.",
      how: "refused",
    });
    expect(of(`${REFUSED}- ${REFUSED}- Remover o sistema antigo.`)).toEqual({
      text: "Remover o sistema antigo.",
      how: "refused",
    });
    expect(of(`${REFUSED}role: Designer`)).toEqual({ text: "Designer", how: "refused" });
    expect(of(`${REFUSED}removing "Seja breve."`)).toEqual({ text: "Seja breve.", how: "refused" });
    expect(of('"Fazer deploy" was refused by a person.')).toEqual({ text: "Fazer deploy", how: "refused" });
    expect(of('"Fazer deploy" was refused: hoje não')).toEqual({ text: "Fazer deploy: hoje não", how: "refused" });
    expect(of('A person corrected "O build roda no CI": Roda no Buildkite.')).toEqual({
      text: "Roda no Buildkite.",
      how: "corrected",
    });
    expect(of("Prefere respostas curtas.")).toEqual({ text: "Prefere respostas curtas.", how: null });
  });

  test("a correction's chat receipt says the person's words", async () => {
    f = await setup();
    const correction = {
      title: "",
      content: 'A person corrected "O build roda no CI": Roda no Buildkite.',
      kind: "lesson" as const,
      agentId: "a",
      scopeType: "agent" as const,
      createdByKind: "person" as const,
      evidence: [{ type: "human" as const, ref: "m", at: "2026-11-06" }],
    };
    expect(receiptLine(correction)).toBe("Roda no Buildkite.");
  });

  test("a correction reaches the instructions in the person's own words", async () => {
    f = await setup();
    const item = await lesson('A person corrected "O build roda no CI": Roda no Buildkite.');
    const proposal = await proposeFromItem(f, item);
    expect(proposal?.proposedText).toContain("- Roda no Buildkite.");
    expect(proposal?.proposedText).not.toContain("A person");
  });
});

describe("the same change", () => {
  test("asked for again while it waits is left off, with why", async () => {
    f = await setup();
    const ada = await teammate("ada");
    await propose([ada.id], "Responder em português.");
    const again = await propose([ada.id], "Responder em português.");
    expect(again.proposals).toEqual([]);
    expect(again.skipped.join(" ")).toContain("already being made");
    expect(await open()).toHaveLength(1);
  });

  test("from two memories is listed once, and the second isn't tried again", async () => {
    f = await setup();
    const line = "Sempre pedir revisão.";
    await proposeFromItem(f, await lesson(line));
    const copy = await lesson(`${line} `);
    await f.db.update(schema.contextItems).set({ proposedAt: null }).where(eq(schema.contextItems.id, copy.id));
    const [fresh] = await f.db.select().from(schema.contextItems).where(eq(schema.contextItems.id, copy.id));
    expect(await proposeFromItem(f, fresh as NonNullable<typeof fresh>)).toBeNull();
    expect(await open()).toHaveLength(1);
    const [after] = await f.db.select().from(schema.contextItems).where(eq(schema.contextItems.id, copy.id));
    expect(after?.proposedAt).not.toBeNull();
  });

  test("is asked again once the row waiting for it can't be accepted any more", async () => {
    f = await setup();
    const ada = await teammate("ada");
    await propose([ada.id], "Responder em português.");
    await updateAgent(f.db, f.owner.id, f.org.id, ada.id, { instructions: "Outro texto." });
    const [fresh] = (await propose([ada.id], "Responder em português.")).proposals;
    expect(fresh).toBeDefined();
    const mine = (await listProposals(f.db, f.owner.id, f.org.id)).filter((p) => p.canDecide);
    expect(mine.map((p) => p.id)).toEqual([fresh?.id ?? ""]);
  });

  test("for another agent is another change", async () => {
    f = await setup();
    const ada = await teammate("ada");
    const lia = await teammate("lia");
    await propose([ada.id], "Responder em português.");
    expect((await propose([lia.id], "Responder em português.")).proposals).toHaveLength(1);
  });
});

describe("what waits on a person", () => {
  test("nobody is asked: each change goes to the review, which applies the second on the text the first left", async () => {
    f = await setup({ reply: withReview({ apply: true, why: "Uma regra que dura." }) });
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const ada = await teammate("ada");
    const [first] = (await propose([ada.id], "Primeira regra.", bia.id)).proposals;
    const [second] = (await propose([ada.id], "Segunda regra.", bia.id)).proposals;
    for (const p of [first, second]) await queueSettle(f.db, f.org.id, [p?.id ?? ""], "asked_other");

    expect((await orgOverview(f.db, f.owner.id, f.org.id)).proposalsWaitingForMe).toBe(2);
    expect((await orgOverview(f.db, bia.id, f.org.id)).proposalsWaitingForMe).toBe(0);
    const inbox = async (userId: string, kind: string) =>
      (await listNotifications(f, userId, f.org.id)).items.filter((n) => n.kind === kind);
    expect(await inbox(f.owner.id, "proposal_waiting")).toEqual([]);
    expect((await queuedReviews(f)).map((r) => [r.ids, r.origin])).toEqual([
      [[first?.id ?? ""], "asked_other"],
      [[second?.id ?? ""], "asked_other"],
    ]);

    // Applying the first moves the text the second was made against: it is carried onto the new text and applied.
    expect((await settleQueued(f)).applied).toEqual([first?.id ?? "", second?.id ?? ""]);
    expect((await orgOverview(f.db, f.owner.id, f.org.id)).proposalsWaitingForMe).toBe(0);
    const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, ada.id));
    expect(agent?.instructions).toContain("- Primeira regra.\n- Segunda regra.");
    // Who looks after Ada hears it in one row for the day; Bia, who asked, has the card.
    const [row, ...more] = await inbox(f.owner.id, "proposal_applied");
    expect(more).toEqual([]);
    expect(row).toMatchObject({ waiting: false, count: 2 });
    expect(row?.actors).toEqual([expect.objectContaining({ type: "agent", id: f.agent.id })]);
    expect(await inbox(bia.id, "proposal_applied")).toEqual([]);
  });

  test("accepted with other words, the others still add their rule to what was accepted", async () => {
    f = await setup();
    const ada = await teammate("ada");
    const [first] = (await propose([ada.id], "Primeira regra.")).proposals;
    const [second] = (await propose([ada.id], "Segunda regra.")).proposals;
    await decideProposal(f.db, f.owner.id, f.org.id, first?.id ?? "", "accept", { finalText: "Texto novo." });
    await decideProposal(f.db, f.owner.id, f.org.id, second?.id ?? "", "accept");
    const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, ada.id));
    expect(agent?.instructions).toBe("Texto novo.\n\n- Segunda regra.");
  });

  const swap = async (agentId: string, replaces: string, change: string) => {
    const made = await proposeChange(
      { db: f.db, pubsub: f.pubsub, judge: f.context.judge },
      {
        orgId: f.org.id,
        agentId: f.agent.id,
        target: "agent_instructions",
        agentIds: [agentId],
        change,
        replaces,
        rationale: "",
        requesterId: f.owner.id,
      },
    );
    return made.proposals[0]?.id ?? "";
  };
  const accept = (id: string) => decideProposal(f.db, f.owner.id, f.org.id, id, "accept");
  const shown = async (id: string) => (await listProposals(f.db, f.owner.id, f.org.id)).find((p) => p.id === id);

  test("a swap of existing words moves onto the new text while its own lines still stand, and ends once they changed", async () => {
    f = await setup();
    const ada = await teammate("ada");
    const instructions = "Seja breve.\nCite a fonte.\nFale em português.";
    await updateAgent(f.db, f.owner.id, f.org.id, ada.id, { instructions });
    const first = await swap(ada.id, "Seja breve.", "Seja breve e direto.");
    const other = await swap(ada.id, "Cite a fonte.", "Cite a fonte e a data.");
    const same = await swap(ada.id, "Seja breve.", "Seja detalhado.");
    await accept(first);
    expect(await shown(other)).toMatchObject({ status: "pending", canDecide: true });
    expect((await shown(other))?.diff).not.toContain("detalhado");
    expect(await shown(same)).toMatchObject({ status: "stale", canDecide: false });
    await accept(other);
    await expect(accept(same)).rejects.toThrow("already decided");
    const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, ada.id));
    expect(agent?.instructions).toBe("Seja breve e direto.\nCite a fonte e a data.\nFale em português.");

    // On whole lines found once, else not at all.
    expect(swapCarried("a\nb\nc", "a\nB\nc", "x\na\nb\nc\ny")).toBe("x\na\nB\nc\ny");
    expect(swapCarried("a\nb\nc", "a\nc", "a\nb\nc\nd")).toBe("a\nc\nd");
    expect(swapCarried("a", "b", "a\n")).toBe("b\n");
    // Its line grew since, stands twice now, or there was no line of its own to find.
    expect(swapCarried("be nice", "be kind", "be nice to all")).toBeNull();
    expect(swapCarried("a\nb", "a\nB", "b\nb")).toBeNull();
    expect(swapCarried("b\na\nb", "b\na\nB", "a\nb")).toBeNull();
    expect(swapCarried("a\nb", "a\nx\nb", "a\nb\nc")).toBeNull();
  });

  test("access accepted on one card leaves another card's access to be accepted on top, unless both change the same", async () => {
    f = await setup();
    const ada = await teammate("ada");
    const access = async (id: string, on: boolean) => {
      const made = await proposeChange(
        { db: f.db, pubsub: f.pubsub, judge: f.context.judge },
        {
          orgId: f.org.id,
          agentId: f.agent.id,
          target: "agent_instructions",
          agentIds: [],
          change: "",
          access: [{ agentId: ada.id, lines: [{ id, label: id, on }] }],
          rationale: "",
          requesterId: f.owner.id,
        },
      );
      return made.proposals[0]?.id ?? "";
    };
    const scopes = async () => (await listAgentScopes(f.db, f.org.id, ada.id)).map((g) => g.scope);
    await setAgentScopes(f.db, f.owner.id, f.org.id, ada.id, [{ connectionId: null, scope: "issues:write" }]);
    const browser = await access("browser:use", true);
    const code = await access("sandbox:run", true);
    const issues = await access("issues:write", false);
    await accept(browser);
    await accept(code);
    await accept(issues);
    expect((await scopes()).sort()).toEqual(["browser:use", "sandbox:run"]);

    // The whole area off, and one of its scopes on: whichever goes first decides, so the other is not made.
    const off = await access("area:browser", false);
    const alsoOff = await access("browser:use", false);
    const again = await access("issues:write", true);
    await accept(off);
    expect(await shown(alsoOff)).toMatchObject({ status: "stale", canDecide: false });
    expect(await shown(again)).toMatchObject({ status: "pending", canDecide: true });
  });

  test("an archived agent's rows wait on nobody", async () => {
    f = await setup();
    const ada = await teammate("ada");
    await propose([ada.id], "Uma regra.");
    await archiveAgent(f.db, f.owner.id, f.org.id, ada.id);
    expect((await orgOverview(f.db, f.owner.id, f.org.id)).proposalsWaitingForMe).toBe(0);
  });

  test("whoever else could decide hears it is done, so their count moves", async () => {
    f = await setup();
    const sam = await addMember(f.db, f.org.id, "admin", "sam");
    const ada = await teammate("ada");
    // Its instructions wait on who looks after it (ADR 0085, addendum of 2026-11-24): the owner and a named editor.
    await setAgentEditors(f.db, f.owner.id, f.org.id, ada.id, { userIds: [sam.id], roleIds: [] });
    const [row] = (await propose([ada.id], "Uma regra.")).proposals;
    const heard: { type: string }[] = [];
    f.pubsub.subscribe(userTopic(f.org.id, sam.id), (e) => heard.push(e as { type: string }));
    await decideProposal(f.db, f.owner.id, f.org.id, row?.id ?? "", "reject", { pubsub: f.pubsub });
    expect(heard.map((e) => e.type)).toContain("proposal.decided");
  });

  test("a row whose text changed by hand stops waiting too", async () => {
    f = await setup();
    const ada = await teammate("ada");
    await propose([ada.id], "Uma regra.");
    expect((await orgOverview(f.db, f.owner.id, f.org.id)).proposalsWaitingForMe).toBe(1);
    await updateAgent(f.db, f.owner.id, f.org.id, ada.id, { instructions: "Outro texto." });
    expect((await orgOverview(f.db, f.owner.id, f.org.id)).proposalsWaitingForMe).toBe(0);
  });
});
