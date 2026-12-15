import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Message, Proposal } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import {
  ADA_ID,
  ATLAS_ID,
  createFakeApi,
  type FakeState,
  LODI_ID,
  NOW,
  ORG_ID,
  seedDm,
  seedState,
  withRightHand,
} from "./fake-api";
import { renderApp, screen, settle } from "./render";

/** The right hand's rule cards: a rule for every agent, and instructions that disagree. Nothing applies before a pick. */

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const DM = `dm-${LODI_ID}`;

const row = (id: string, over: Partial<Proposal> = {}): Proposal => ({
  id,
  agentId: "",
  proposedByAgentId: LODI_ID,
  target: { type: "org_context" },
  requestedBy: null,
  askedAt: null,
  undoActionId: null,
  title: "Workspace context",
  why: "",
  evidence: [],
  before: "",
  after: "",
  status: "pending",
  stale: false,
  canDecide: true,
  decider: { type: "admins" },
  createdAt: NOW.toISOString(),
  decidedBy: null,
  decidedByAgent: null,
  review: null,
  reviewed: false,
  undoable: false,
  undoneBy: null,
  undoneAt: null,
  decidedAt: null,
  ...over,
});

const withCard = (state: FakeState, rows: Proposal[], card: Record<string, unknown>, body: string, meta = {}) => {
  withRightHand(state);
  seedDm(state, { type: "agent", id: LODI_ID });
  state.proposals.push(...rows);
  const message: Message = {
    id: "m-rule",
    channelId: DM,
    threadId: null,
    author: { type: "agent", id: LODI_ID },
    body,
    mentionedAgentIds: [],
    agentRunId: null,
    meta: { actionCard: { kind: "rule_choice", forUserId: "u-walter", ...card }, ...meta },
    createdAt: new Date(Date.now() - 60_000).toISOString(),
  };
  state.messages.push(message);
  return state;
};

const spread = {
  proposalIds: ["r1"],
  choices: [
    { key: "all", accept: ["r1"] },
    { key: "just", accept: [], agentIds: [ADA_ID] },
  ],
};

const go = async (state: FakeState) => {
  const r = await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api: createFakeApi(state) });
  await settle(8);
  return { ...r, state };
};
const click = async (el: HTMLElement) => {
  await act(async () => fireEvent.click(el));
  await settle(6);
};
const ending = (c: HTMLElement) => c.querySelector(".rq__result-text")?.textContent;

describe("a rule for every agent", () => {
  test("Aplicar a todos accepts the row as the viewer; Só Ada refuses it", async () => {
    const meta = { bodyCode: "rule_spread", bodyParams: { agent: "@ada", rule: "Responda em português.", total: 2 } };
    const { state } = await go(withCard(seedState(), [row("r1")], spread, "Should that hold for all?", meta));
    const card = screen().getByRole("group", { name: "Uma regra para todos os agentes" });
    // The card asks it whole, by the agent's name, as its title: the message's words aren't repeated above it.
    expect(card.querySelector(".rq__top-words")?.textContent).toBe(
      "Você pediu a Ada: “Responda em português.”. Vale para todos os 2 agentes?",
    );
    // Applying it to all is its one main action, keeping it for Ada a key beside it.
    expect(within(card).getByRole("button", { name: "Aplicar a todos" }).classList.contains("ac-btn--primary")).toBe(
      true,
    );
    expect(within(card).getByRole("button", { name: "Só Ada" }).classList.contains("ac-btn--well")).toBe(true);
    expect(document.querySelector('[data-message-id="m-rule"]')?.textContent?.split("Você pediu").length).toBe(2);
    expect(within(card).getByRole("button", { name: "Só Ada" })).toBeTruthy();
    await click(within(card).getByRole("button", { name: "Aplicar a todos" }));
    expect(state.calls.filter((c) => c.method.startsWith("proposals.")).map((c) => [c.method, c.args[1]])).toEqual([
      ["proposals.accept", "r1"],
    ]);
    expect(ending(screen().getByRole("group", { name: "Uma regra para todos os agentes" }))).toBe(
      "Aplicada a todos os agentes",
    );
  });

  test("applied: Desfazer puts it back", async () => {
    const applied = row("r1", { status: "accepted", undoable: true, decidedAt: NOW.toISOString() });
    const { state } = await go(withCard(seedState(), [applied], spread, "Vale para todos?"));
    const card = screen().getByRole("group", { name: "Uma regra para todos os agentes" });
    expect(ending(card)).toBe("Aplicada a todos os agentes");
    await click(within(card).getByRole("button", { name: "Desfazer" }));
    expect(state.calls.find((c) => c.method === "proposals.undo")?.args).toEqual([ORG_ID, "r1"]);
  });
});

describe("instructions that disagree", () => {
  test("each version with who says it, a button per version: picking one accepts its row and refuses the other", async () => {
    const card = {
      proposalIds: ["c1", "c2"],
      choices: [
        { key: "line", accept: ["c2"], agentIds: [ADA_ID], label: "up to 10%", line: "- Discounts up to 10%." },
        { key: "line", accept: ["c1"], agentIds: [ATLAS_ID], label: "up to 15%", line: "- Discounts up to 15%." },
      ],
    };
    const rows = [
      row("c1", { agentId: ADA_ID, target: { type: "agent_instructions", agentId: ADA_ID } }),
      row("c2", { agentId: ATLAS_ID, target: { type: "agent_instructions", agentId: ATLAS_ID } }),
    ];
    const { state } = await go(
      withCard(seedState(), rows, card, "As instruções de @ada e @atlas dizem coisas diferentes."),
    );
    // The card asks which holds itself, by the agents' names: the message's words aren't repeated above it.
    const said = document.querySelector('[data-message-id="m-rule"]')?.textContent ?? "";
    expect(said.split("dizem coisas diferentes").length).toBe(2);
    const c = screen().getByRole("group", { name: "Instruções que não batem" });
    // A question: what it asks as its title, with no kind's mark.
    expect(c.querySelector(".rq__top .rq__mark")).toBeNull();
    expect(c.querySelector(".rq__top-words")?.textContent).toBe(
      "As instruções de Ada e Atlas dizem coisas diferentes. Qual vale?",
    );
    // Each side: the agent's face and name, then its line without the mark of the list it stands in.
    const sides = [...c.querySelectorAll(".proposal-row")];
    expect(sides.map((s) => s.textContent)).toEqual(["AdaDiscounts up to 10%.", "AtlasDiscounts up to 15%."]);
    expect(sides.every((s) => s.querySelector(".ac-avatar"))).toBe(true);
    expect(c.textContent).not.toContain("@");
    // Neither version is the lesser choice: both are keys of one look, as a question's choices.
    for (const name of ["up to 10%", "up to 15%"])
      expect(within(c).getByRole("button", { name }).classList.contains("ac-btn--well")).toBe(true);
    await click(within(c).getByRole("button", { name: "up to 10%" }));
    expect(state.calls.filter((x) => x.method.startsWith("proposals.")).map((x) => [x.method, x.args[1]])).toEqual([
      ["proposals.accept", "c2"],
      ["proposals.refuse", "c1"],
    ]);
    const picked = screen().getByRole("group", { name: "Instruções que não batem" });
    expect(ending(picked)).toBe("Escolhida: up to 10%");
    // Picked, the question stays its title over how it ended.
    expect(picked.querySelector(".rq__top-words")?.textContent).toBe(
      "As instruções de Ada e Atlas dizem coisas diferentes. Qual vale?",
    );
  });

  test("three versions, several agents on one, long names and lines: a button each", async () => {
    const state = seedState();
    const [ada, atlas] = state.agents as [FakeState["agents"][number], FakeState["agents"][number]];
    ada.name = "Maximiliana Albuquerque de Vasconcelos";
    atlas.name = "Atendimento_ao_cliente_internacional_24h";
    const jo = { ...ada, id: "00000000-0000-4000-8000-0000000000a7", name: "Jo", handle: "jo" };
    const yamada = { ...ada, id: "00000000-0000-4000-8000-0000000000a8", name: "山田太郎", handle: "yamada" };
    state.agents.push(jo, yamada);
    const long = "Reembolso integral só mediante aprovação";
    const line = `- **${long}** em https://example.com/politicas/reembolsos/internacional/2026/versao-final-revisada, por escrito.`;
    const card = {
      proposalIds: ["c1", "c2", "c3"],
      choices: [
        { key: "line", accept: ["c2", "c3"], agentIds: [ADA_ID, yamada.id], label: long, line },
        { key: "line", accept: ["c1", "c3"], agentIds: [ATLAS_ID], label: "0", line: "0" },
        { key: "line", accept: ["c1", "c2"], agentIds: [jo.id], label: "返金は七日以内", line: "返金は七日以内" },
      ],
    };
    await go(withCard(state, [row("c1"), row("c2"), row("c3")], card, ""));
    const c = screen().getByRole("group", { name: "Instruções que não batem" });
    expect(c.querySelectorAll(".rq__foot .ac-btn--well").length).toBe(3);
    expect(c.querySelector(".proposal-row")?.querySelectorAll(".ac-who").length).toBe(2);
  });
});
