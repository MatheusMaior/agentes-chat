import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { AuditRow, ManagedTask } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle, showIn } from "./render";

afterEach(() => cleanup());

// The geometry check lays these screens out at 1280, 390 and 320: what a request card must survive.
const LONG_ADDRESS = "financeiro.contas-a-receber.filial-norte-sul-leste@comercial-distribuidora.example.com";
const LONG_VALUE =
  "Seu reembolso do pedido 4821 foi aprovado hoje e cai na conta cadastrada em até cinco dias úteis, sem custo.";

/** The seed's request in #eng at its worst: an address that never breaks on its own, code in its why, a long value. */
function worst(status: "pending" | "approved") {
  const state = seedState();
  const first = state.approvals[0];
  if (!first) throw new Error("no approval");
  Object.assign(first, {
    why: "Rodei `bun test apps/web/test/request-card.test.tsx` e o deploy precisa de **aprovação** antes de `main`.",
    detail: "send_email · to=cliente@example.com",
    params: { to: LONG_ADDRESS, body: LONG_VALUE },
    ...(status === "pending"
      ? {}
      : {
          status: "approved",
          canDecide: false,
          canCancel: true,
          runAt: new Date(Date.now() + 26 * 3_600_000).toISOString(),
          decidedAt: new Date(Date.now() - 5 * 3_600_000).toISOString(),
          decidedByUserId: "u-joao",
        }),
  });
  return state;
}

describe("a request card at its worst", () => {
  test("its why draws code as code, Detalhes at its title line's end, a long value on a row of its own", async () => {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(worst("pending")) });
    await settle(4);
    const card = screen().getByRole("group", { name: "Pedido de aprovação" });
    // In Bolhas the request is the agent's bubble itself: its why the muted line under its title (ADR 0273, addendum of
    // 2026-12-14, second round).
    expect(card.querySelector(".rq__why--whole code.ac-inlinecode")?.textContent).toBe(
      "bun test apps/web/test/request-card.test.tsx",
    );
    expect(card.querySelector(".rq__why strong")?.textContent).toBe("aprovação");
    const more = card.querySelector(".rq__top .rq__chev") as HTMLElement;
    expect(more.getAttribute("aria-label")).toBe("Ver detalhes");
    await act(async () => fireEvent.click(more));
    await settle(3);
    // The text it will write stands on its own over the decision (ADR 0273); the other values are rows, a long one
    // on a row of its own.
    expect(more.getAttribute("aria-label")).toBe("Ocultar detalhes");
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(card.querySelectorAll(".rq__why code.ac-inlinecode")).toHaveLength(2);
    expect(card.querySelector(".rq__details .rq__why-all")).toBeNull();
    expect(card.querySelector(".rq-change")?.textContent).toContain(LONG_VALUE);
    const rows = [...card.querySelectorAll(".ap-exact__rows > div")] as HTMLElement[];
    expect(rows.find((r) => r.textContent?.includes(LONG_ADDRESS))?.hasAttribute("data-long")).toBe(true);
    await act(async () => fireEvent.click(more));
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(more.getAttribute("aria-label")).toBe("Ver detalhes");
    expect(card.querySelector(".rq__details")).toBeNull();
  });

  test("approved ahead: when it runs is a quiet line under who approved, never the card's time", async () => {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(worst("approved")) });
    await settle(4);
    const card = screen().getByRole("group", { name: "Aprovação concluída" });
    // How it ended in the buttons' place: when it runs is the quiet note under it.
    expect(card.querySelector(".rq__result-note")?.textContent).toMatch(/^Agendado para /);
    expect(card.querySelector(".rq__result-text")?.textContent).not.toMatch(/Agendado/);
    expect(within(card).getByRole("button", { name: "Cancelar" })).toBeTruthy();
  });

  test("answered with a long answer that never breaks on its own: the card keeps the question and the answer whole", async () => {
    const state = seedState();
    const joao = state.members.find((m) => m.userId === "u-joao");
    if (joao) joao.name = "João Guilherme de Albuquerque Vasconcelos Neto";
    state.messages.push({
      id: "msg-q-worst",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body: "",
      mentionedAgentIds: [],
      agentRunId: "r-q-worst",
      meta: {
        question: {
          id: "q-worst",
          agentId: ADA_ID,
          channelId: ENG_ID,
          threadId: null,
          messageId: "msg-q-worst",
          text: "Para qual endereço mando a nota fiscal de novembro, e quem precisa estar em cópia para o financeiro fechar o mês?",
          choices: ["Para o financeiro", "Para o comercial"],
          status: "answered",
          answer: `${LONG_ADDRESS}, com cópia para ${LONG_ADDRESS}. ${LONG_VALUE}`,
          answeredByUserId: "u-joao",
        },
      },
      createdAt: new Date().toISOString(),
    });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(4);
    const card = screen().getByRole("group", { name: "Pergunta de Ada" });
    expect(card.classList.contains("rq--ended")).toBe(true);
    // Answered in a conversation, it folds to one line: its receipt, whole.
    const receipt = within(card).getByRole("button", { expanded: false });
    expect(receipt.textContent).toContain("Respondida por João Guilherme de Albuquerque Vasconcelos Neto");
    expect(receipt.textContent).toContain(LONG_ADDRESS);
    await act(async () => fireEvent.click(receipt));
    // What it asked stays its first line.
    expect(card.querySelector(".rq__top-words")?.textContent).toContain("Para qual endereço mando a nota fiscal");
    const answer = card.querySelector(".rq__result-text") as HTMLElement;
    expect(answer.textContent).toContain("Respondida por João Guilherme de Albuquerque Vasconcelos Neto");
    expect(answer.querySelector("b")?.textContent).toContain(LONG_ADDRESS);
    // No choices remain, only the fold back to the receipt (the name over the bubble is the row's, as any message's).
    expect(
      within(card)
        .queryAllByRole("button")
        .map((button) => button.getAttribute("aria-label") ?? button.textContent),
    ).toEqual(["Recolher"]);
  });
});

/** The seed's request in #eng as one that offers Aprovar sempre: two buttons and the ⋯ in its footer. */
function always(state = worst("pending")) {
  const first = state.approvals[0];
  if (!first) throw new Error("no approval");
  Object.assign(first, {
    tool: "composio_COMPOSIO_MULTI_EXECUTE_TOOL",
    scope: "custom:conn-composio:write",
    connector: "custom:conn-composio",
    approveAlways: { tool: "COMPOSIO_MULTI_EXECUTE_TOOL", actions: ["GITHUB_CREATE_AN_ISSUE_COMMENT"] },
  });
  return state;
}

describe("an email to an address that never breaks on its own", () => {
  test("the title gets the card's width after the kind's mark, the address breaks only where it must", async () => {
    const state = seedState();
    const first = state.approvals[0];
    if (!first) throw new Error("no approval");
    first.email = {
      verb: "send",
      mailbox: "suporte@acme.example.com",
      provider: "Gmail",
      from: "suporte@acme.example.com",
      to: [LONG_ADDRESS],
      cc: [],
      bcc: [],
      subject: "Seu reembolso foi aprovado",
      body: LONG_VALUE,
      original: null,
    };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(4);
    const card = screen().getByRole("group", { name: "Pedido de aprovação" });
    expect(card.querySelector(".rq__top-words")?.textContent).toContain(LONG_ADDRESS);
  });
});

describe("a request card's footer in long languages", () => {
  test("the decision, its two buttons and its ⋯, in German and Japanese, Detalhes on the title line", async () => {
    const { services } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(always()) });
    await settle(4);
    const card = () => document.querySelector('.rq[data-ask-kind="approval"]');
    const row = () =>
      [...(card()?.querySelector(".rq__foot")?.children ?? [])].map((el) =>
        el.matches(".rq__end")
          ? "end"
          : el.matches(".ap-more")
            ? "more"
            : el.className.includes("ac-btn")
              ? "button"
              : el.className,
      );
    // "Detalhes" is the chevron at the title line's end, never in the footer (ADR 0273, addendum of 2026-12-14, second
    // round).
    for (const language of ["pt-BR", "de", "ja"] as const) {
      if (language !== "pt-BR") await showIn(services, language);
      expect(row()).toEqual(["button", "button", "more"]);
      expect(card()?.querySelector(":scope > .rq__top .rq__chev")).not.toBeNull();
    }
  });
});

describe("heads at their worst", () => {
  test("a task's 96-character title: #131 inline before it, ⋯ and × beside its first line", async () => {
    const api = createFakeApi(seedState());
    const long = "Confirmação do agendamento por WhatsApp para pacientes da filial norte com lembrete na véspera";
    const { list, get } = api.issues;
    api.issues.list = async (orgId, filters) =>
      (await list(orgId, filters)).map((i) => (i.number === 131 ? { ...i, title: long } : i));
    api.issues.get = async (orgId, number) => {
      const i = await get(orgId, number);
      return i.number === 131 ? { ...i, title: long } : i;
    };
    await renderApp(`/org/${ORG_ID}/issues?open=131`, { api });
    await settle(6);
    const bar = screen().getByRole("dialog", { name: long }).querySelector(".ac-details__bar") as HTMLElement;
    expect(bar.querySelector(".issue-bartitle__number + .issue-inplace")).not.toBeNull();
    expect(
      [...(bar.querySelector(".ac-details__close")?.children ?? [])].map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Mais opções", "Fechar"]);
  });

  // A request's review is the details dialog now (the inbox decides requests on their own card: ADR 0218): opened here
  // from the audit's row of the call that asked.
  test("a review's long place: where it acts whole on the line under the title, the undo trait a chip after the title", async () => {
    const state = seedState();
    const merge = state.approvals.find((a) => a.id === "ap-merge");
    if (!merge) throw new Error("no approval");
    Object.assign(merge, {
      params: { ...merge.params, repo: "agentes-chat/integracao-de-pagamentos-recorrentes-com-checkout", number: 4821 },
    });
    const call: AuditRow = {
      id: "a-merge",
      at: new Date().toISOString(),
      actor: { type: "agent", id: ADA_ID, name: "Ada" },
      action: "tool.call",
      target: { type: "tool", id: "github_merge" },
      details: { kind: "external", behind: "person", approvalId: "ap-merge", input: {} },
      runId: "run-1",
      channelId: ENG_ID,
      channel: { id: ENG_ID, name: "eng", kind: "channel" },
      onBehalfOf: { id: "u-walter", name: "Walter" },
      outcome: "pending",
      approval: { id: "ap-merge", status: "pending", decidedBy: null },
      secret: null,
    };
    state.audit = [call];
    await renderApp(`/org/${ORG_ID}/settings/audit`, { api: createFakeApi(state) });
    await settle(8);
    await act(async () => fireEvent.click(document.querySelector(".audit-row") as HTMLElement));
    await act(async () => fireEvent.click(screen().getByRole("link", { name: "Ver o pedido" })));
    await settle(6);
    const review = document.querySelector(".ap-dialog") as HTMLElement;
    const chip = review.querySelector(".ap-review__undo") as HTMLElement;
    expect(chip.textContent).toBe("Reversível");
    // The last thing in the title, after its words.
    const title = chip.parentElement as HTMLElement;
    expect(title.lastElementChild).toBe(chip);
    expect(title.textContent).toMatch(/\S+\s*Reversível$/);
    // Where it acts is the body's first line, no label, the whole place; the rest of the facts fold under Detalhes.
    const where = review.querySelector(".ap-review__body > .ap-review__where") as HTMLElement;
    expect(where.textContent).toContain("agentes-chat/integracao-de-pagamentos-recorrentes-com-checkout");
    expect(where.previousElementSibling).toBeNull();
    const labels = [...review.querySelectorAll(".ac-facts__label")].map((l) => l.textContent);
    expect(labels).not.toContain("Onde");
    expect(labels).not.toContain("Desfazer");
  });
});

// Names too long to share a phone's line with the header's glyphs.
const LONG_PERSON = "Maria Eduarda Albuquerque de Figueiredo";
const LONG_AGENT = "Assistente de Atendimento ao Cliente";
const LONG_CHANNEL = "atendimento-ao-cliente-filial-norte";

/** A header's name and its glyphs: an action line, the glyphs one group after the words (`.channel__acts`). */
const lineOf = () => {
  const header = document.querySelector(".channel__header") as HTMLElement;
  const line = header.querySelector(":scope > .ac-actline") as HTMLElement;
  expect(line).not.toBeNull();
  const acts = line.querySelector(":scope > .channel__acts") as HTMLElement;
  expect(acts).not.toBeNull();
  return { header, line, acts };
};

describe("headers at their worst: the name wraps whole, the glyphs go under it as one group", () => {
  test("a DM with a person: the face and the name, then the search", async () => {
    const state = seedState();
    state.members.push({
      userId: "u-maria",
      name: LONG_PERSON,
      email: "maria.eduarda@example.com",
      image: null,
      role: "member",
      joinedAt: new Date(Date.now() - 86_400_000).toISOString(),
      handle: "maria",
      timezone: "America/Sao_Paulo",
    });
    await renderApp(`/org/${ORG_ID}/dm/person/u-maria`, { api: createFakeApi(state) });
    await settle(8);
    const { header, line, acts } = lineOf();
    expect(line.firstElementChild?.matches(".dm-who")).toBe(true);
    expect(within(header).getByRole("heading", { level: 1, name: LONG_PERSON })).toBeTruthy();
    expect(within(acts).getByRole("button", { name: "Buscar" })).toBeTruthy();
  });

  test("a DM with an agent: its tasks, the search and the side panel's toggle in one group", async () => {
    const state = seedState();
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (!ada) throw new Error("no Ada");
    ada.name = LONG_AGENT;
    const at = new Date(Date.now() - 6 * 60_000).toISOString();
    const task: ManagedTask = {
      runId: "r-long",
      agentId: ADA_ID,
      channelId: ENG_ID,
      channelKind: "channel",
      channelName: "eng",
      threadId: null,
      status: "running",
      startedAt: at,
      createdAt: at,
      label: "Responder os chamados da fila de reembolso",
      background: false,
      routine: null,
      plan: null,
      requester: { userId: "u-walter", name: "Walter" },
      brain: "model",
      machine: null,
      now: null,
      steps: 1,
      pendingMessageIds: [],
      canStop: true,
    };
    state.taskManager = { tasks: [task], ended: [], activity: {} };
    await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api: createFakeApi(state) });
    await settle(8);
    const { header, line, acts } = lineOf();
    expect(line.firstElementChild?.matches(".dm-who")).toBe(true);
    expect(within(header).getByRole("heading", { level: 1, name: LONG_AGENT })).toBeTruthy();
    expect(acts.querySelector(".tm-pill")).not.toBeNull();
    expect(within(acts).getByRole("button", { name: "Buscar" })).toBeTruthy();
    expect(acts.lastElementChild?.matches(".dm-side-toggle")).toBe(true);
  });

  test("a channel: the # and its name (its menu), then the search and the column's toggle", async () => {
    const state = seedState();
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (!eng) throw new Error("no #eng");
    eng.name = LONG_CHANNEL;
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    const { header, line, acts } = lineOf();
    expect(line.firstElementChild?.matches(".channel__head-text")).toBe(true);
    expect(within(header).getByRole("heading", { level: 1, name: LONG_CHANNEL })).toBeTruthy();
    expect(within(header).getByRole("button", { name: LONG_CHANNEL }).getAttribute("aria-haspopup")).toBe("menu");
    expect(within(acts).getByRole("button", { name: "Buscar" })).toBeTruthy();
    expect(acts.lastElementChild?.matches(".channel__side-toggle")).toBe(true);
  });
});
