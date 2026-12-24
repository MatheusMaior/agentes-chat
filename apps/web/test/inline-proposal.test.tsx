import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { AgentAction, Message, Proposal } from "@agenteschat/client";
import type { ChatPrefs } from "@agenteschat/client/lib/chat-look";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, type FakeState, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import type { fakeSockets } from "./fake-socket";
import { offScreen, renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

/** A proposal Atlas made in the chat, still being reviewed: Ada's instructions unless `patch` says otherwise. */
const row = (id: string, patch: Partial<Proposal> = {}): Proposal => ({
  id,
  agentId: ADA_ID,
  proposedByAgentId: ATLAS_ID,
  target: { type: "agent_instructions", agentId: ADA_ID },
  title: "Update Ada's instructions",
  why: "Pedido na conversa.",
  evidence: [],
  before: "Seja breve.",
  after: "Seja breve.\n\n## Learned\n- Responder em português.",
  status: "pending",
  stale: false,
  canDecide: true,
  decider: { type: "admins" },
  createdAt: new Date().toISOString(),
  decidedBy: null,
  decidedByAgent: null,
  review: null,
  reviewed: false,
  undoable: false,
  undoneBy: null,
  undoneAt: null,
  decidedAt: null,
  ...patch,
});
/** What Atlas's review decided (ADR 0219): applied, and the viewer may undo it, unless `patch` says otherwise. */
const reviewed = (patch: Partial<Proposal> = {}): Partial<Proposal> => ({
  status: "accepted",
  reviewed: true,
  decidedByAgent: { agentId: ATLAS_ID, name: "Atlas" },
  review: "Uma preferência clara do time, que ainda não estava nas instruções.",
  reviewLocale: "pt-BR",
  undoable: true,
  decidedAt: new Date().toISOString(),
  ...patch,
});
const leftOut = (): Partial<Proposal> =>
  reviewed({ status: "refused", undoable: false, review: "Já está dito nas instruções." });
const atlas = (id: string, patch: Partial<Proposal> = {}) =>
  row(id, { agentId: ATLAS_ID, target: { type: "agent_instructions", agentId: ATLAS_ID }, ...patch });
const adaRole = (id: string, patch: Partial<Proposal> = {}) =>
  row(id, { target: { type: "agent_role", agentId: ADA_ID }, before: "Dev", after: "Revisora de código", ...patch });

let socket: ReturnType<ReturnType<typeof fakeSockets>["last"]>;
/** #eng with Atlas's reply carrying the card for `proposals` (`meta.memoryUpdates`), or what `reply` puts there. */
async function openCard(
  proposals: Proposal[],
  tweak: (api: ReturnType<typeof createFakeApi>) => void = () => {},
  {
    reply = {},
    prefs,
    seed = () => {},
  }: {
    /** Atlas's reply as the server sends it otherwise: its receipts, or no card. */
    reply?: Partial<Message>;
    /** How conversations look to me (`chatPrefs`). */
    prefs?: ChatPrefs;
    seed?: (state: FakeState) => void;
  } = {},
) {
  const state = prefs ? withChatPrefs(seedState(), prefs) : seedState();
  seed(state);
  state.proposals = proposals;
  const ids = proposals.map((p) => p.id);
  state.messages.push({
    id: "msg-card",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ATLAS_ID },
    body: "Pronto, deixei a proposta.",
    mentionedAgentIds: [],
    agentRunId: "r-card",
    meta: {
      memoryUpdates: [
        {
          action: "proposed",
          itemId: ids[0],
          text: "Responder em português.",
          requestedByUserId: "u-walter",
          proposalId: ids[0],
          proposalIds: ids,
          canDecide: true,
        },
      ],
    },
    createdAt: new Date().toISOString(),
    ...reply,
  });
  const api = createFakeApi(state);
  tweak(api);
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(5);
  socket = r.sockets.last();
  await act(async () => socket.open());
  await settle(2);
  return state;
}
/** No approval of the seed's waits in #eng: the change is the one request there. */
const noApprovals = (state: FakeState) => {
  state.approvals = [];
};
/** The list holds only the newest proposals, and the card's are past it: only a read by id finds them. */
const pastTheList = (api: ReturnType<typeof createFakeApi>) => {
  const list = api.proposals.list;
  api.proposals.list = async (orgId, filter) => (filter?.ids ? list(orgId, filter) : []);
};
type Calls = { calls: { method: string; args: unknown[] }[] };
const undone = (state: Calls) => state.calls.filter((c) => c.method === "proposals.undo").map((c) => c.args[1]);
/** Nobody decides a proposal in the chat any more (ADR 0219): none of the old decision's calls. */
const decided = (state: Calls) =>
  state.calls.filter((c) => ["proposals.accept", "proposals.refuse", "proposals.ask"].includes(c.method));
const click = (el: HTMLElement) => act(async () => fireEvent.click(el));
/** The agent's bubbles of a change, by their sentence. */
const bubbles = () => [...document.querySelectorAll<HTMLElement>(".ag-chg")];
const bubble = (sentence: string) => screen().getByRole("group", { name: sentence });
const said = () => bubbles().map((b) => b.querySelector(".ag-chg__sentence")?.textContent);
/** How each bubble stands, on its quiet line. */
const stands = (b: HTMLElement) => b.querySelector(".ag-chg__state")?.textContent;
const words = (b: HTMLElement) => b.querySelector(".ag-chg__words")?.textContent;
const rowsOf = (b: HTMLElement) =>
  [...b.querySelectorAll<HTMLElement>(".ag-chg__row")].map((r) => [
    r.querySelector("b")?.textContent,
    r.querySelector(".ag-chg__row-state")?.textContent,
  ]);
/** Nothing in a bubble to decide it with: no Accept, Refuse, Edit or "Ask an admin", no switches. */
function noDecision(b: HTMLElement) {
  for (const name of [/^Aceitar/, /^Recusar/, "Editar", "Pedir a um admin", "Fazer a mudança"])
    expect(within(b).queryByRole("button", { name })).toBeNull();
  expect(within(b).queryByRole("switch")).toBeNull();
}

describe("a skill proposed in the chat", () => {
  const skill = (id: string, patch: Partial<Proposal> = {}) =>
    row(id, {
      target: { type: "skill", agentId: ADA_ID, skillId: "sk-1", name: "relatorios" },
      before: "# Relatórios\n1. Abrir a planilha.",
      after: "# Relatórios\n1. Abrir a planilha.\n2. Conferir os totais.",
      whyCode: "skill",
      ...patch,
    });

  test("while the review weighs it the bubble says so and shows the new words, with nothing to decide", async () => {
    const state = await openCard([skill("p-skill")]);
    const b = bubble("Propus corrigir a skill relatorios");
    expect(stands(b)).toBe("Avaliando…");
    expect(words(b)).toBe("Conferir os totais.");
    await click(within(b).getByRole("button", { name: "Ver a mudança" }));
    expect(b.querySelector(".ac-diff__block--add")?.textContent).toContain("Conferir os totais.");
    noDecision(b);
    expect(within(b).queryByRole("button", { name: "Desfazer" })).toBeNull();
    expect(decided(state)).toEqual([]);
  });

  test("made: the agent's sentence, the new words, the change behind a button, and Undo puts it back", async () => {
    const state = await openCard([skill("p-skill", reviewed())]);
    expect(said()).toEqual(["Corrigi a skill relatorios"]);
    const b = bubbles()[0] as HTMLElement;
    expect(stands(b)).toBeUndefined();
    expect(words(b)).toBe("Conferir os totais.");
    expect(b.querySelector(".ac-diff")).toBeNull();
    await click(within(b).getByRole("button", { name: "Ver a mudança" }));
    expect(b.querySelector(".ac-diff__block--add")?.textContent).toContain("Conferir os totais.");
    await click(within(b).getByRole("button", { name: "Desfazer" }));
    await settle(4);
    expect(undone(state)).toEqual(["p-skill"]);
    expect(decided(state)).toEqual([]);
    const after = bubbles()[0] as HTMLElement;
    expect(stands(after)).toBe("Desfeito por você");
    expect(within(after).queryByRole("button", { name: "Desfazer" })).toBeNull();
  });

  test("not made, and the viewer may make it: one question with one button, then the agent's sentence", async () => {
    const state = await openCard([skill("p-skill", { ...leftOut(), applicable: true })]);
    const b = bubble("Corrijo a skill relatorios?");
    expect(b.textContent).not.toContain("Não aplicado");
    expect(
      within(b)
        .getAllByRole("button")
        .map((x) => x.textContent),
    ).toEqual(["Fazer a mudança", "Descartar", "Ver a mudança"]);
    await click(within(b).getByRole("button", { name: "Fazer a mudança" }));
    await settle(4);
    expect(state.calls.filter((c) => c.method === "proposals.accept").map((c) => c.args[1])).toEqual(["p-skill"]);
    expect(said()).toEqual(["Corrigi a skill relatorios"]);
  });

  test("not made, and the viewer doesn't want it: Descartar refuses it, so it stops waiting on them", async () => {
    const state = await openCard([skill("p-skill", { ...leftOut(), applicable: true })]);
    const b = bubble("Corrijo a skill relatorios?");
    await click(within(b).getByRole("button", { name: "Descartar" }));
    await settle(4);
    expect(state.calls.filter((c) => c.method === "proposals.refuse").map((c) => c.args[1])).toEqual(["p-skill"]);
    expect(state.calls.filter((c) => c.method === "proposals.accept")).toEqual([]);
  });

  test("not made, out of view: the bar over the composer says Atlas proposes it, and Ver brings it back", async () => {
    const undo = offScreen("[data-ask-id]");
    try {
      await openCard([skill("p-skill", { ...leftOut(), applicable: true })], undefined, { seed: noApprovals });
      await settle(2);
      const b = bubble("Corrijo a skill relatorios?");
      expect(b.getAttribute("data-ask-id")).toBe("p-skill");
      const bar = document.querySelector(".ac-typing") as HTMLElement;
      expect(bar.textContent).toContain("Atlas propõe uma mudança");
      await click(within(bar).getByRole("button", { name: "Ver" }));
      expect(b.classList.contains("rq--flash")).toBe(true);
    } finally {
      undo();
    }
  });

  test("not made, with requests over the composer: it waits there, a stub in its reply, and comes back made", async () => {
    const state = await openCard([skill("p-skill", { ...leftOut(), applicable: true })], undefined, {
      prefs: { dockRequests: true },
      seed: noApprovals,
    });
    const card = screen().getByRole("group", { name: "Corrijo a skill relatorios?" });
    expect(card.closest(".rq-dock")).not.toBeNull();
    expect(card.textContent).toContain("Conferir os totais.");
    expect(bubbles()).toEqual([]);
    expect(document.querySelector(".rq-stub")?.closest("article")).not.toBeNull();
    await click(within(card).getByRole("button", { name: "Fazer a mudança" }));
    await settle(4);
    expect(state.calls.filter((c) => c.method === "proposals.accept").map((c) => c.args[1])).toEqual(["p-skill"]);
    expect(said()).toEqual(["Corrigi a skill relatorios"]);
    expect(bubbles()[0]?.closest("article")).not.toBeNull();
    expect(document.querySelector(".rq-stub")).toBeNull();
  });

  test("left out, and the viewer can't make it: why, and nothing to apply", async () => {
    await openCard([skill("p-skill", leftOut())]);
    const b = bubble("Propus corrigir a skill relatorios");
    expect(stands(b)).toBe("Não aplicado: já está dito nas instruções.");
    noDecision(b);
  });

  test("overtaken by a newer text: it says so, with nothing to apply or undo", async () => {
    await openCard([skill("p-skill", { stale: true })]);
    const b = bubble("Propus corrigir a skill relatorios");
    expect(stands(b)).toBe("Ficou velha: o texto mudou antes");
    noDecision(b);
    expect(within(b).queryByRole("button", { name: "Desfazer" })).toBeNull();
  });
});

/** The server's receipt of a change it made to Ada's role, on Atlas's reply, its proposal behind it (ADR 0092 §5). */
const receipt = (proposalId: string): AgentAction => ({
  id: `act-${proposalId}`,
  kind: "agent.settings_changed",
  agentId: ATLAS_ID,
  messageId: "msg-card",
  requestedByUserId: "u-walter",
  target: { type: "agent", id: ADA_ID, title: "Ada" },
  params: { proposalId, agentName: "Ada", fields: ["role"] },
  createdAt: new Date().toISOString(),
  undoableUntil: new Date(Date.now() + 3_600_000).toISOString(),
  undoneAt: null,
  undoneByUserId: null,
  redoneAt: null,
});
/** The sentences of the receipts' cards on the reply (ADR 0037). */
const receiptsSaid = () =>
  [...document.querySelectorAll(".ag-rcs .ag-rc__sentence")].map((sentence) => sentence.textContent);

describe("a change of an agent's setup and its receipt", () => {
  test("made from the card it was asked on: the card's bubble says it, once", async () => {
    await openCard([adaRole("p-role", reviewed())], undefined, { reply: { actions: [receipt("p-role")] } });
    expect(said()).toEqual(["Mudei a função de Ada"]);
    expect(receiptsSaid()).toEqual([]);
  });

  test("its receipt alone reads as the same bubble: the sentence, the new value and Undo", async () => {
    const state = await openCard([adaRole("p-role", reviewed())], undefined, {
      reply: { meta: {}, actions: [receipt("p-role")] },
    });
    const b = bubble("Mudei a função de Ada");
    expect(b.textContent).toContain("Função: Dev → Revisora de código");
    expect(receiptsSaid()).toEqual([]);
    await click(within(b).getByRole("button", { name: "Desfazer" }));
    await settle(4);
    expect(undone(state)).toEqual(["p-role"]);
  });

  test("undone from its receipt somewhere else: the open card says so, with no Undo left on it", async () => {
    const actions = [receipt("p-role")];
    const state = await openCard([adaRole("p-role", reviewed())], undefined, { reply: { actions } });
    expect(within(bubble("Mudei a função de Ada")).getByRole("button", { name: "Desfazer" })).toBeTruthy();
    const undoneAt = new Date().toISOString();
    const undoneBy = { userId: "u-joao", name: "João" };
    Object.assign(state.proposals[0] as Proposal, { status: "undone", undoable: false, undoneBy, undoneAt });
    await act(async () =>
      socket.push({
        type: "event",
        channelId: ENG_ID,
        event: {
          type: "message.actions",
          channelId: ENG_ID,
          messageId: "msg-card",
          threadId: null,
          actions: actions.map((a) => ({ ...a, undoneAt, undoneByUserId: "u-joao" })),
        },
      }),
    );
    await settle(4);
    expect(stands(bubbles()[0] as HTMLElement)).toBe("Desfeito por João");
    expect(screen().queryByRole("button", { name: "Desfazer" })).toBeNull();
  });

  test("who may not read the change keeps the receipt's sentence, and nothing else", async () => {
    await openCard([], undefined, { reply: { meta: {}, actions: [receipt("p-role")] } });
    expect(bubbles()).toEqual([]);
    expect(receiptsSaid()).toEqual(["Mudei a função de Ada"]);
  });
});

describe("a change proposed in the chat, one row", () => {
  test("Undo shows only while the viewer may put it back", async () => {
    await openCard([adaRole("p-role", reviewed({ undoable: false }))]);
    expect(said()).toEqual(["Mudei a função de Ada"]);
    expect(bubbles()[0]?.textContent).toContain("Função: Dev → Revisora de código");
    expect(screen().queryByRole("button", { name: "Desfazer" })).toBeNull();
  });

  test("left out by the review: it says so and why, and there is nothing to undo", async () => {
    await openCard([adaRole("p-role", leftOut())]);
    const b = bubble("Propus mudar a função de Ada");
    expect(stands(b)).toBe("Não aplicado: já está dito nas instruções.");
    expect(within(b).queryByRole("button", { name: "Desfazer" })).toBeNull();
    noDecision(b);
  });

  test("what every agent knows", async () => {
    await openCard([row("p-context", { agentId: ATLAS_ID, target: { type: "org_context" }, ...reviewed() })]);
    expect(said()).toEqual(["Mudei o que todos os agentes sabem"]);
  });

  test("a new role reads as proposed, its old and new value under it, with no Edit", async () => {
    await openCard([adaRole("p-role")]);
    const b = bubble("Propus mudar a função de Ada");
    expect(b.textContent).toContain("Função: Dev → Revisora de código");
    expect(stands(b)).toBe("Avaliando…");
    noDecision(b);
  });

  test("an agent's instructions: the new words without their heading or list mark", async () => {
    await openCard([atlas("p-inst")]);
    expect(words(bubble("Propus mudar as instruções de Atlas"))).toBe("Responder em português.");
  });

  test("a card of one row reads it by id too", async () => {
    await openCard([adaRole("p-role")], pastTheList);
    expect(bubble("Propus mudar a função de Ada").textContent).toContain("Função: Dev → Revisora de código");
  });

  test("Undo on a role reads the agents again", async () => {
    let reads = 0;
    const counting = (api: ReturnType<typeof createFakeApi>) => {
      const list = api.agents.list;
      api.agents.list = async (orgId) => {
        reads += 1;
        return list(orgId);
      };
    };
    const state = await openCard([adaRole("p-role", reviewed())], counting);
    const before = reads;
    await click(within(bubbles()[0] as HTMLElement).getByRole("button", { name: "Desfazer" }));
    await settle(4);
    expect(undone(state)).toEqual(["p-role"]);
    expect(reads).toBeGreaterThan(before);
  });
});

describe("a change proposed for several agents in the chat", () => {
  test("while the review weighs them: the change said once for both, nothing to decide", async () => {
    const state = await openCard([row("p-ada"), atlas("p-atlas")]);
    const b = bubble("Propus mudar as instruções de Ada e Atlas");
    expect(stands(b)).toBe("Avaliando…");
    expect(rowsOf(b)).toEqual([]);
    expect(words(b)).toBe("Responder em português.");
    await click(within(b).getByRole("button", { name: "Ver a mudança" }));
    expect(b.querySelectorAll(".ac-diff")).toHaveLength(1);
    // The added lines as Markdown: a list item, not its "- ".
    const added = b.querySelector(".ac-diff__block--add:last-child");
    expect(added?.querySelector("li")?.textContent).toBe("Responder em português.");
    noDecision(b);
    expect(decided(state)).toEqual([]);
  });

  test("all made: one sentence, and one Undo puts every one back", async () => {
    const state = await openCard([row("p-ada", reviewed()), atlas("p-atlas", reviewed())]);
    expect(said()).toEqual(["Mudei as instruções de Ada e Atlas"]);
    await click(within(bubbles()[0] as HTMLElement).getByRole("button", { name: "Desfazer" }));
    await settle(4);
    expect(undone(state)).toEqual(["p-ada", "p-atlas"]);
    expect(stands(bubbles()[0] as HTMLElement)).toBe("Desfeito por você");
  });

  test("some wait for the viewer and one for someone else: one button makes theirs", async () => {
    const waits = { ...leftOut(), applicable: true };
    const other = adaRole("p-role", { canDecide: false, askedAt: new Date().toISOString() });
    const state = await openCard([row("p-ada", waits), atlas("p-atlas", waits), other]);
    expect(said()).toEqual(["Propus mudar a função de Ada", "Mudo as instruções de Ada e Atlas?"]);
    expect(stands(bubble("Propus mudar a função de Ada"))).toBe("Aguardando um admin");
    await click(within(bubble("Mudo as instruções de Ada e Atlas?")).getByRole("button", { name: "Fazer a mudança" }));
    await settle(4);
    expect(state.calls.filter((c) => c.method === "proposals.accept").map((c) => c.args[1])).toEqual([
      "p-ada",
      "p-atlas",
    ]);
  });

  test("rows that ended apart: a line each, saying how, Undo only where it applies", async () => {
    await openCard([row("p-ada", reviewed()), atlas("p-atlas", leftOut()), adaRole("p-role", { stale: true })]);
    const b = bubble("Propus mudanças para Ada e Atlas");
    expect(stands(b)).toBeUndefined();
    expect(rowsOf(b)).toEqual([
      ["Instruções da Ada", "Aplicado pelo Atlas"],
      ["Instruções do Atlas", "Não aplicado: já está dito nas instruções."],
      ["Função da Ada", "Ficou velha: o agente mudou antes"],
    ]);
    expect(b.textContent).toContain("Função: Dev → Revisora de código");
    expect(within(b).getAllByRole("button", { name: "Desfazer" })).toHaveLength(1);
  });

  test("a card reads its rows by id: older than the newest proposals the list holds, it still shows whole", async () => {
    await openCard([row("p-ada"), atlas("p-atlas")], pastTheList);
    expect(said()).toEqual(["Propus mudar as instruções de Ada e Atlas"]);
  });
});
