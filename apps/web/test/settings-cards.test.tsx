import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { AgentProposalCard, Message, Proposal } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import {
  ADA_ID,
  ATLAS_ID,
  createFakeApi,
  type FakeState,
  LODI_ID,
  meWithRole,
  NOW,
  ORG_ID,
  seedDm,
  seedState,
  withRightHand,
} from "./fake-api";
import { notification } from "./fakes/notifications";
import { renderApp, screen, settle } from "./render";

/**
 * The right hand's cards (ADR 0137): a teammate's settings, which its review applies or leaves out (ADR 0219), and a
 * new agent in one click.
 */

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const HOUR = 3_600_000;
const DM = `dm-${LODI_ID}`;

/** Lodi's card changing Ada's model and budget, asked for by me (Walter). */
const settingsRow = (over: Partial<Proposal> = {}): Proposal => ({
  id: "set-1",
  agentId: ADA_ID,
  proposedByAgentId: LODI_ID,
  target: { type: "agent_settings", agentId: ADA_ID },
  settings: [
    { field: "model", from: "claude-sonnet-5-5", to: "claude-haiku-5-5" },
    { field: "budget", from: 10_000_000_000, to: 20_000_000_000 },
  ],
  requestedBy: { userId: "u-walter", name: "Walter" },
  askedAt: null,
  undoActionId: null,
  title: "Change Ada's settings",
  why: "A Ada no Haiku, com mais orçamento por mês.",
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

/** What Lodi's review decided (ADR 0219): applied, and the viewer may undo it, unless `over` says otherwise. */
const byReview = (over: Partial<Proposal> = {}): Partial<Proposal> => ({
  status: "accepted",
  reviewed: true,
  decidedByAgent: { agentId: LODI_ID, name: "Lodi" },
  review: "Pedido por quem cuida da Ada.",
  reviewLocale: "pt-BR",
  undoable: true,
  decidedAt: NOW.toISOString(),
  ...over,
});

const lodiMessage = (id: string, meta: Record<string, unknown>, extra: Partial<Message> = {}): Message => ({
  id,
  channelId: DM,
  threadId: null,
  author: { type: "agent", id: LODI_ID },
  body: "",
  mentionedAgentIds: [],
  agentRunId: `r-${id}`,
  meta,
  createdAt: new Date(Date.now() - 60_000).toISOString(),
  ...extra,
});

const withCard = (state: FakeState, row: Proposal, extra: Partial<Message> = {}) => {
  withRightHand(state);
  seedDm(state, { type: "agent", id: LODI_ID });
  state.proposals.push(row);
  state.messages.push(
    lodiMessage(
      "m-set",
      { actionCard: { kind: "settings_proposal", forUserId: "u-walter", proposalIds: [row.id] } },
      extra,
    ),
  );
  return state;
};

const agentCard = (over: Partial<AgentProposalCard> = {}): AgentProposalCard => ({
  kind: "agent_proposal",
  forUserId: "u-walter",
  params: {
    draft: {
      name: "Iara",
      handle: "iara",
      role: "Atendimento",
      instructions: "Responde os clientes.",
      appearance: { color: "indigo", eyes: "happy", accessory: "none" },
      channelIds: [],
      access: [],
      ai: { kind: "model" },
    },
    why: "Ela responde sozinha as dúvidas de prazo.",
    firstTask: "Responde o primeiro e-mail da fila.",
  },
  state: "pending",
  agentId: null,
  decidedByUserId: null,
  decidedAt: null,
  expiresAt: new Date(Date.now() + 7 * 24 * HOUR).toISOString(),
  ...over,
});

const withAgentCard = (state: FakeState, card: AgentProposalCard, id = "m-iara") => {
  withRightHand(state);
  seedDm(state, { type: "agent", id: LODI_ID });
  state.messages.push(lodiMessage(id, { bodyCode: "agent_proposal", actionCard: card }));
  return state;
};

const go = async (state: FakeState, path = `dm/agent/${LODI_ID}`) => {
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api: createFakeApi(state) });
  await settle(8);
  return { ...r, state };
};
const click = async (el: HTMLElement, rounds = 6) => {
  await act(async () => fireEvent.click(el));
  await settle(rounds);
};
const card = (name: string) => screen().getByRole("group", { name });
const asMember = (state: FakeState) => {
  meWithRole(state, []);
  return state;
};
/** The agent's bubbles of a change (`ChangeInChat`), and their sentences. */
const lines = () => [...document.querySelectorAll<HTMLElement>(".ag-chg")];
const said = () => lines().map((l) => l.querySelector(".ag-chg__sentence")?.textContent);
/** How a card ended, without the review's line under it. */
const ending = (c: HTMLElement) => c.querySelector(".rq__result-text")?.textContent;
/** Nothing on a card of proposals to decide it with (ADR 0219). */
const noDecision = (c: HTMLElement) => {
  for (const name of ["Aplicar", "Recusar", "Agora não", "Pedir a um admin", /^Arquivar/, /^Apagar/])
    expect(within(c).queryByRole("button", { name })).toBeNull();
  expect(within(c).queryByRole("switch")).toBeNull();
};
const decided = (state: FakeState) =>
  state.calls.filter((x) => ["proposals.accept", "proposals.refuse", "proposals.ask"].includes(x.method));

describe("a teammate's settings, on the right hand's card", () => {
  test("each line then and proposed while its review weighs it, with nothing to apply", async () => {
    const { state } = await go(withCard(seedState(), settingsRow()));
    const c = card("Mudar as configurações da Ada");
    for (const shown of ["Proposta de mudança", "A Ada no Haiku", "Ada · Configurações", "@ada · Dev"])
      expect(c.textContent).toContain(shown);
    const lines = [...c.querySelectorAll(".rq__setting")].map((l) => [
      l.querySelector("dt")?.textContent,
      l.querySelector("s")?.textContent,
      l.querySelector("b")?.textContent,
    ]);
    expect(lines[0]?.[0]).toBe("Modelo");
    expect(lines[1]?.[0]).toBe("Orçamento mensal");
    expect(lines[1]?.[1]).toContain("10");
    expect(lines[1]?.[2]).toContain("20");
    expect(c.textContent).toContain("Avaliando…");
    expect(c.classList.contains("rq--ended")).toBe(false);
    noDecision(c);
    expect(decided(state)).toEqual([]);
  });

  test("made: one quiet line with what changed, and Undo puts it back", async () => {
    const { state } = await go(withCard(seedState(), settingsRow(byReview())));
    expect(screen().queryByRole("group", { name: "Mudar as configurações da Ada" })).toBeNull();
    expect(said()).toEqual(["Mudei as configurações de Ada"]);
    const line = lines()[0] as HTMLElement;
    expect(line.textContent).toContain("Modelo: ");
    expect(line.textContent).toContain("Orçamento mensal: ");
    await click(within(line).getByRole("button", { name: "Desfazer" }));
    expect(state.calls.find((x) => x.method === "proposals.undo")?.args).toEqual([ORG_ID, "set-1"]);
    expect(lines()[0]?.querySelector(".ag-chg__state")?.textContent).toBe("Desfeito por você");
  });

  test("a member reads the same line, with Undo only when the server says they may put it back", async () => {
    await go(asMember(withCard(seedState(), settingsRow(byReview({ canDecide: false, undoable: false })))));
    expect(said()).toEqual(["Mudei as configurações de Ada"]);
    expect(screen().queryByRole("button", { name: "Desfazer" })).toBeNull();
  });

  test("an agent asking for its own skill: the same card, on itself, left out by its review with why", async () => {
    const state = asMember(seedState());
    const dm = seedDm(state, { type: "agent", id: ADA_ID });
    const row = settingsRow({
      proposedByAgentId: ADA_ID,
      canDecide: false,
      settings: [{ field: "skill", skillId: "s-excel", from: false, to: true, label: { to: "excel" } }],
      why: "Preciso da skill excel para ler a planilha.",
      ...byReview({
        status: "refused",
        undoable: false,
        decidedByAgent: { agentId: ADA_ID, name: "Ada" },
        review: "A planilha abre sem essa skill.",
      }),
    });
    state.proposals.push(row);
    state.messages.push({
      ...lodiMessage("m-own", {
        actionCard: { kind: "settings_proposal", forUserId: "u-walter", proposalIds: [row.id] },
      }),
      channelId: dm,
      author: { type: "agent", id: ADA_ID },
    });
    await go(state, `dm/agent/${ADA_ID}`);
    const c = card("Mudar as configurações da Ada");
    for (const shown of ["Propôs uma mudança", "Preciso da skill excel", "Ada · Configurações"])
      expect(c.textContent).toContain(shown);
    const lines = [...c.querySelectorAll(".rq__setting")].map((l) =>
      [l.querySelector("dt"), l.querySelector("s"), l.querySelector("b")].map((x) => x?.textContent),
    );
    expect(lines).toEqual([["Skill excel", "Desligada", "Ligada"]]);
    expect(ending(c)).toBe("Não aplicado pela Ada");
    expect(c.querySelector(".rq__result-note")?.textContent).toBe("A planilha abre sem essa skill.");
    expect(c.querySelector(".rq__result-mark[data-done]")).toBeNull();
    expect(within(c).queryByRole("button", { name: "Desfazer" })).toBeNull();
    noDecision(c);
  });

  test("out of date: nothing to apply, and Refazer asks the right hand again", async () => {
    const { state } = await go(withCard(seedState(), settingsRow({ stale: true })));
    const c = card("Mudar as configurações da Ada");
    expect(c.textContent).toContain("Desatualizado");
    expect(c.textContent).toContain("A Ada mudou depois deste card. Nada foi aplicado.");
    expect(within(c).queryByRole("button", { name: "Aplicar" })).toBeNull();
    await click(within(c).getByRole("button", { name: "Refazer" }));
    const sent = state.messages.filter((m) => m.channelId === DM && m.author.type === "person").at(-1);
    expect(sent?.body).toBe("Refaz o card da Ada com os valores de agora");
  });

  test("a change sent on before reviews (an older inbox row): its line once made", async () => {
    const state = withCard(
      seedState(),
      settingsRow({ requestedBy: { userId: "u-joao", name: "João" }, ...byReview({ undoable: false }) }),
    );
    state.notifications = [
      notification({
        id: "n-ask",
        kind: "change_request",
        waiting: true,
        actors: [{ type: "user", id: "u-joao" }],
        source: { proposalId: "set-1", agentId: LODI_ID, label: "Ada" },
        latest: { text: "A Ada no Haiku" },
      }),
    ];
    await go(state, "notifications");
    const row = document.querySelector('[data-n="n-ask"]') as HTMLElement;
    expect(row.querySelector(".nt-what")?.textContent).toBe("João pede uma mudança em Ada");
    // The card is in the open item, beside the list (ADR 0218).
    await click(row);
    const read = document.querySelector(".ib-read") as HTMLElement;
    expect(read.querySelector(".ag-chg__sentence")?.textContent).toBe("Mudei as configurações de Ada");
  });

  test("a workspace card sent on reads as a change asked for, never as a new agent", async () => {
    const state = withCard(seedState(), settingsRow());
    state.notifications = [
      notification({
        id: "n-invite",
        kind: "change_request",
        waiting: true,
        actors: [{ type: "user", id: "u-joao" }],
        source: { action: "invite_people", agentId: LODI_ID, label: "bia@example.com" },
        latest: { text: "bia@example.com" },
      }),
    ];
    await go(state, "notifications");
    const row = document.querySelector('[data-n="n-invite"]') as HTMLElement;
    expect(row.querySelector(".nt-what")?.textContent).toBe("João pede uma mudança no workspace");
  });
});

/** A removal card (`propose_remove_agents`): one row per agent, each archiving it. */
const withRemoval = (state: FakeState, over: Partial<Proposal> = {}, extra: Partial<Message> = {}) => {
  withRightHand(state);
  seedDm(state, { type: "agent", id: LODI_ID });
  const rows = [ADA_ID, ATLAS_ID].map((agentId, i) =>
    settingsRow({
      id: `rm-${i}`,
      agentId,
      target: { type: "agent_settings", agentId },
      settings: [{ field: "archive", from: false, to: true }],
      why: "Vamos recomeçar o time do zero.",
      ...over,
    }),
  );
  state.proposals.push(...rows);
  state.messages.push(
    lodiMessage(
      "m-rm",
      { actionCard: { kind: "settings_proposal", forUserId: "u-walter", proposalIds: rows.map((r) => r.id) } },
      extra,
    ),
  );
  return state;
};

describe("archiving several agents, on one card", () => {
  test("lists them all, saying its review is weighing them, with nothing to decide", async () => {
    const { state } = await go(withRemoval(seedState()));
    const c = card("Arquivar 2 agentes?");
    for (const shown of ["Vamos recomeçar o time do zero.", "Ada", "Atlas", "@ada"])
      expect(c.textContent).toContain(shown);
    expect(c.textContent).toContain("Avaliando…");
    expect([...c.querySelectorAll(".proposal-row__status")].map((x) => x.textContent)).toEqual([
      "Avaliando…",
      "Avaliando…",
    ]);
    noDecision(c);
    expect(decided(state)).toEqual([]);
  });

  test("archived: one sentence, a line each, with its own Undo", async () => {
    const state = withRemoval(seedState(), byReview());
    await go(state);
    expect(said()).toEqual(["Mudei as configurações de Ada e Atlas"]);
    const rows = [...(lines()[0] as HTMLElement).querySelectorAll<HTMLElement>(".ag-chg__row")];
    expect(rows.map((r) => r.querySelector("b")?.textContent)).toEqual(["Ada", "Atlas"]);
    await click(within(rows[1] as HTMLElement).getByRole("button", { name: "Desfazer" }));
    expect(state.calls.filter((x) => x.method === "proposals.undo").map((x) => x.args[1])).toEqual(["rm-1"]);
  });

  test("deleting asks once for all of them, saying what goes, and nothing happens before the click", async () => {
    const state = withRemoval(seedState(), {
      settings: [{ field: "delete", from: false, to: true }],
      applicable: true,
    });
    await go(state);
    const c = card("Apago Ada e Atlas para sempre?");
    expect(c.textContent).toContain("Instruções, memória e rotinas vão embora para sempre.");
    expect(decided(state)).toEqual([]);
    await click(within(c).getByRole("button", { name: "Apagar" }));
    expect(decided(state).map((x) => x.args[1])).toEqual(["rm-0", "rm-1"]);
  });
});

describe("a new agent, on the right hand's card", () => {
  test("Criar e testar creates it and opens its DM with the first task in the composer, unsent; Editar antes beside it, the rest in ⋯", async () => {
    const { state, router } = await go(withAgentCard(seedState(), agentCard()));
    const c = card("Lodi propõe um novo agente");
    expect(within(c).getByRole("button", { name: "Editar antes" })).toBeTruthy();
    expect(within(c).getByRole("button", { name: "Mais opções" })).toBeTruthy();
    await click(within(c).getByRole("button", { name: "Criar e testar" }), 10);
    expect(state.calls.find((x) => x.method === "agents.createProposed")?.args.slice(1)).toEqual([
      "m-iara",
      { test: true },
    ]);
    const made = state.agents.find((a) => a.handle === "iara");
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/dm/agent/${made?.id}`);
    const box = screen().getByRole("combobox", { name: "Mensagem para Iara" }) as HTMLTextAreaElement;
    expect(box.value).toBe("Responde o primeiro e-mail da fila.");
    expect(state.calls.some((x) => x.method === "chat.post")).toBe(false);
  });

  test("someone it wasn't written for (an admin, from the inbox) gets the plain Criar", async () => {
    await go(withAgentCard(seedState(), agentCard({ forUserId: "u-joao" })));
    const c = card("Lodi propõe um novo agente");
    expect(within(c).queryByRole("button", { name: "Criar e testar" })).toBeNull();
    expect(within(c).getByRole("button", { name: "Criar Iara" })).toBeTruthy();
  });

  test("without a first task it reads Criar; replaced by a newer card, it stays greyed with nothing to do", async () => {
    const state = withAgentCard(
      seedState(),
      agentCard({ params: { ...agentCard().params, firstTask: undefined } }),
      "m-new",
    );
    state.messages.unshift(lodiMessage("m-old", { actionCard: agentCard({ state: "superseded" }) }));
    await go(state);
    const older = document.querySelector<HTMLElement>('[data-ask-id="m-old"]');
    const newer = document.querySelector<HTMLElement>('[data-ask-id="m-new"]');
    expect(older?.classList.contains("rq--muted")).toBe(true);
    expect(older?.textContent).toContain("Trocada pela proposta mais nova");
    expect(within(older as HTMLElement).queryAllByRole("button").length).toBe(0);
    expect(within(newer as HTMLElement).getByRole("button", { name: "Criar Iara" })).toBeTruthy();
  });

  test("a member who can't create agents asks an admin, then reads whom it went to", async () => {
    const state = asMember(withAgentCard(seedState(), agentCard()));
    await go(state);
    const c = card("Lodi propõe um novo agente");
    expect(c.textContent).toContain("Só admins criam agentes");
    expect(within(c).queryByRole("button", { name: "Criar e testar" })).toBeNull();
    await click(within(c).getByRole("button", { name: "Pedir a um admin" }));
    expect(state.calls.some((x) => x.method === "agents.askProposal" && x.args[1] === "m-iara")).toBe(true);
    expect(card("Lodi propõe um novo agente").textContent).toContain("Enviado para João");
  });
});
