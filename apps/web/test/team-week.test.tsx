import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { AgentAction, Message, Proposal } from "@agenteschat/client";
import type { TeamWeekCard } from "@agenteschat/client/lib/team-week";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import {
  ADA_ID,
  ATLAS_ID,
  createFakeApi,
  GENERAL_ID,
  LODI_ID,
  ORG_ID,
  seedDm,
  seedState,
  withChatPrefs,
  withRightHand,
} from "./fake-api";
import { notification } from "./fakes/notifications";
import { renderApp, settle } from "./render";

afterEach(cleanup);

const card = (over: Partial<TeamWeekCard> = {}): TeamWeekCard => ({
  kind: "team_week",
  forUserId: "u-walter",
  from: "2026-10-30",
  to: "2026-11-06",
  timezone: "America/Sao_Paulo",
  stats: { done: 46, stuck: 3, waiting: 0, spentNanoUsd: 41_000_000_000, budgetNanoUsd: 80_000_000_000 },
  worked: [{ kind: "runs", agentId: ADA_ID, channelId: GENERAL_ID, count: 38 }],
  rows: [
    {
      id: "routine:ada",
      kind: "routine",
      agentId: ADA_ID,
      channelId: "dm",
      dm: true,
      text: "Manda o resumo do dia",
      count: 3,
      hour: 18,
    },
    {
      id: "stalled:t",
      kind: "stalled",
      issueId: "t-10",
      number: 10,
      title: "Skills do time",
      steps: [12, 13, 14],
      onNumber: 11,
      hours: 4,
      agentId: ADA_ID,
    },
  ],
  proposalIds: [],
  done: {},
  dismissedAt: null,
  ...over,
});

/** A settings proposal the card's rows point at (archive an agent, a smaller model). */
const proposal = (id: string, over: Partial<Proposal> = {}): Proposal => ({
  id,
  agentId: ADA_ID,
  proposedByAgentId: LODI_ID,
  target: { type: "agent_settings", agentId: ADA_ID },
  undoActionId: null,
  title: "Change Ada's settings",
  why: "",
  evidence: [],
  before: "",
  after: "",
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
  ...over,
});

function lodiWeek(c: TeamWeekCard, extra: Partial<Message> = {}) {
  const s = withRightHand(seedState());
  const ch = seedDm(s, { type: "agent", id: LODI_ID });
  s.messages = s.messages.filter((m) => m.channelId !== ch);
  s.messages.push({
    id: "m-week",
    channelId: ch,
    threadId: null,
    author: { type: "agent", id: LODI_ID },
    body: "Sua semana da equipe está pronta",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date().toISOString(),
    meta: { bodyCode: "team_week", bodyParams: { from: c.from, to: c.to, period: c.period }, actionCard: c },
    ...extra,
  } as Message);
  return s;
}

const click = async (el: HTMLElement) => {
  await act(async () => {
    fireEvent.click(el);
  });
  await settle(4);
};

const checked = (el: HTMLElement) => el.getAttribute("aria-checked") === "true";

test("the week's card: no counts of work done, the suggestions marked under their agent's face, and the schedule", async () => {
  const s = lodiWeek(card());
  await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api: createFakeApi(s) });
  await settle(8);
  const group = screen.getByRole("group", { name: "Semana da equipe" });
  // A card that still holds counts (one from before) draws none of them: they ask nothing of the reader.
  expect(group.querySelector(".tw__stats")).toBeNull();
  expect(group.textContent).not.toContain("46");
  expect(group.textContent).not.toContain("Funcionou");
  expect(group.textContent).toContain("2 sugestões");
  expect(group.textContent).toContain("Os passos #12, #13 e #14 estão parados há 4 h esperando o #11.");
  expect(group.textContent).toContain("Toda sexta às 17:00");
  // Its week is the message's words, in a bubble in a DM, with the card under them: never a line of the card's own.
  const week = screen.getAllByRole("article").find((a) => a.contains(group)) as HTMLElement;
  expect(week.querySelector(".ac-msg__text")?.textContent).toContain("Como foi a semana do time");
  expect(week.querySelector(".ac-msg__body > .ac-msg__text + .ac-msgcard")).toBe(group);
  expect(group.textContent).not.toContain("Como foi a semana do time");
  // Both rows are Ada's: one face over them, then a round check each, marked from the start, its title without her
  // name (the face says it).
  const ada = within(group).getByRole("group", { name: "Ada" });
  expect(ada.querySelectorAll(".ac-avatar")).toHaveLength(1);
  const routine = within(ada).getByRole("checkbox", { name: "Rotina todo dia às 18:00" });
  const stalled = within(ada).getByRole("checkbox", { name: "Passos parados em #10 Skills do time" });
  expect(checked(routine) && checked(stalled)).toBe(true);
  // No row has a button of its own: the footer's one applies what is marked, as the person.
  expect(within(group).queryByRole("button", { name: "Criar rotina" })).toBeNull();
  expect(within(group).queryByRole("button", { name: "Liberar em paralelo" })).toBeNull();
  await click(within(group).getByRole("button", { name: "Aplicar as 2" }));
  const sent = s.calls.filter((c) => c.method === "orgs.actOnTeamWeek").map((c) => c.args);
  expect(sent).toHaveLength(2);
  expect(sent[0]).toEqual([ORG_ID, "m-week", { rowId: "routine:ada" }]);
  const freed = sent[1]?.[2] as { rowId: string; text: string };
  expect(freed.rowId).toBe("stalled:t");
  expect(freed.text).toStartWith("@");
  expect(freed.text).toContain("#12, #13 e #14");
});

test("applied rows read how they ended, and a card can be put away", async () => {
  const at = new Date().toISOString();
  const s = lodiWeek(
    card({ done: { "routine:ada": { byUserId: "u-walter", at, routineId: "r1" } }, dismissedAt: null }),
  );
  await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api: createFakeApi(s) });
  await settle(8);
  const group = screen.getByRole("group", { name: "Semana da equipe" });
  // The routine is made: the ok check where its circle was, its line saying so, nothing left to mark.
  expect(within(group).queryByRole("checkbox", { name: "Rotina todo dia às 18:00" })).toBeNull();
  const made = group.querySelector(".tw__item[data-ended]") as HTMLElement;
  expect(made.querySelector(".tw__ok svg")).toBeTruthy();
  expect(made.querySelector(".tw__line[data-ok]")?.textContent).toBe("Rotina criada");
  expect(group.textContent).toContain("1 sugestão");
  // The other one is still marked, and the button applies it alone.
  expect(within(group).getByRole("button", { name: "Aplicar a sugestão" })).toBeTruthy();
  await click(screen.getByRole("button", { name: "Agora não" }));
  expect(s.calls.find((c) => c.method === "orgs.actOnTeamWeek")?.args).toEqual([ORG_ID, "m-week", { dismiss: true }]);
});

test("the day's card: what is stuck opens where it is from a row with a chevron; what was answered says so", async () => {
  const s = lodiWeek(
    card({
      period: "day",
      stats: { done: 2, stuck: 1, waiting: 1, spentNanoUsd: 0, budgetNanoUsd: 0 },
      rows: [
        { id: "waiting", kind: "waiting", count: 1, ids: ["n-1"], agentId: ADA_ID, since: "2026-11-05T12:41:00Z" },
        {
          id: `stuck:${ADA_ID}`,
          kind: "stuck",
          agentId: ADA_ID,
          channelId: GENERAL_ID,
          dm: false,
          code: "plan",
          count: 1,
          held: true,
        },
      ],
    }),
  );
  withChatPrefs(s, { dmStyle: "compact" });
  const { router } = await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api: createFakeApi(s) });
  await settle(8);
  const group = screen.getByRole("group", { name: "Resumo do dia" });
  expect(group.matches(".ac-msg__body > .ac-msgcard:not(.ac-msgcard--bubble)")).toBe(true);
  expect(group.textContent).toContain("Precisa de você");
  expect(group.textContent).toContain("O plano chegou ao limite.");
  // Nothing here is a suggestion to mark: no check, no count of them, no "Apply", and no money on a day's card.
  expect(within(group).queryAllByRole("checkbox")).toHaveLength(0);
  expect(group.textContent).not.toContain("sugest");
  expect(within(group).queryByRole("button", { name: /Aplicar/ })).toBeNull();
  expect(group.textContent).not.toContain("no mês");
  // What waited is answered by now (the inbox holds nothing): the ok check and the done line, nothing left to open.
  expect(within(group).queryByRole("button", { name: /pendência/ })).toBeNull();
  const answered = group.querySelector(".tw__go[data-ended]") as HTMLElement;
  expect(answered.textContent).toContain("1 pendência");
  expect(answered.querySelector(".tw__line[data-ok] svg")).toBeTruthy();
  expect(answered.querySelector(".tw__line[data-ok]")?.textContent).toBe("Nada mais esperando");
  expect(answered.querySelector(".tw__chev")).toBeNull();
  // What is stuck is one button over the whole row, the agent's face, its words and a chevron: no button beside them.
  const stuck = within(group).getByRole("button", { name: /parou e espera para continuar/ });
  expect(stuck.querySelector(".ac-avatar")).toBeTruthy();
  expect(stuck.querySelector(".tw__chev")).toBeTruthy();
  expect(within(group).queryByRole("button", { name: "Abrir conversa" })).toBeNull();
  await click(stuck);
  expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${GENERAL_ID}`);
  expect(s.calls.some((c) => c.method === "orgs.actOnTeamWeek")).toBe(false);
});

test("what still waits on the person is a row with the agent's face and a chevron that opens what waits", async () => {
  const s = lodiWeek(
    card({
      period: "day",
      stats: { done: 2, stuck: 0, waiting: 1, spentNanoUsd: 0, budgetNanoUsd: 0 },
      rows: [
        { id: "waiting", kind: "waiting", count: 1, ids: ["n-1"], agentId: ADA_ID, since: new Date().toISOString() },
      ],
    }),
  );
  s.notifications = [
    notification({
      id: "n-1",
      kind: "agent_question",
      actors: [{ type: "agent", id: ADA_ID }],
      latest: { text: "Quando envio o relatório?" },
      waiting: true,
    }),
  ];
  const { router } = await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api: createFakeApi(s) });
  await settle(8);
  const group = screen.getByRole("group", { name: "Resumo do dia" });
  expect(group.matches(".ac-msg__body > .ac-msg__text + .rq.ac-msgcard.ac-msgcard--bubble")).toBe(true);
  expect(group.previousElementSibling?.textContent).toContain("Como foi o dia do time");
  expect(group.textContent).not.toContain("Precisa de você");
  expect(group.textContent).not.toContain("Quando envio o relatório?");
  expect(within(group).getByRole("button", { name: "Menos disso" })).toBeTruthy();
  expect(group.textContent).toContain("Todo dia às 09:00");
  const waits = within(group).getByRole("button", { name: /Ada espera uma resposta/ });
  expect(waits.querySelector(".ac-avatar")).toBeTruthy();
  expect(waits.querySelector(".tw__chev")).toBeTruthy();
  expect(waits.hasAttribute("aria-expanded")).toBe(false);
  await click(waits);
  // The inbox, on what waits (ADR 0218).
  expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/notifications`);
  expect(router.state.location.search).toEqual({ filter: "waiting" });
});

test("approvals are a row that opens them under it, as the conversation draws them, and closes them again", async () => {
  const s = lodiWeek(
    card({
      rows: [
        {
          id: `approvals:${ADA_ID}`,
          kind: "approvals",
          agentId: ADA_ID,
          approvalIds: ["ap-merge"],
          since: new Date().toISOString(),
        },
        ...card().rows,
      ],
    }),
  );
  await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api: createFakeApi(s) });
  await settle(8);
  const group = screen.getByRole("group", { name: "Semana da equipe" });
  const asks = within(group).getByRole("button", { name: /1 pedido de Ada espera você/ });
  expect(asks.querySelector(".tw__chev")).toBeTruthy();
  expect(asks.getAttribute("aria-expanded")).toBe("false");
  // Never marked: the footer's button counts only the two suggestions.
  expect(within(group).getByRole("button", { name: "Aplicar as 2" })).toBeTruthy();
  await click(asks);
  expect(asks.getAttribute("aria-expanded")).toBe("true");
  const opened = document.getElementById(asks.getAttribute("aria-controls") ?? "") as HTMLElement;
  expect(opened.querySelector(".rq")).toBeTruthy();
  await click(asks);
  expect(asks.getAttribute("aria-expanded")).toBe("false");
  expect(group.querySelector(".tw__approvals")).toBeNull();
});

test("each agent's suggestions under one face, in the order it first shows; the button says what the marked ones do", async () => {
  const s = lodiWeek(
    card({
      stats: { done: 12, stuck: 0, waiting: 0, spentNanoUsd: 0, budgetNanoUsd: 0 },
      worked: [],
      rows: [
        { id: "howto:1", kind: "howto", agentId: ADA_ID, itemId: "i-1", title: "Montar o relatório semanal", uses: 19 },
        { id: "unanswered:g", kind: "unanswered", channelId: GENERAL_ID, count: 4 },
        { id: "howto:2", kind: "howto", agentId: ADA_ID, itemId: "i-2", title: "Revisar contratos", uses: 12 },
        {
          id: "routine:atlas",
          kind: "routine",
          agentId: ATLAS_ID,
          channelId: "dm",
          dm: true,
          text: "Resumo das vendas",
          count: 2,
          hour: 9,
        },
      ],
    }),
  );
  await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api: createFakeApi(s) });
  await settle(8);
  const group = screen.getByRole("group", { name: "Semana da equipe" });
  expect(group.textContent).toContain("4 sugestões");
  // Ada's two how-tos join under her face, though a row about no agent came between them; what she learned heads them.
  const ada = within(group).getByRole("group", { name: "Ada aprendeu 2 jeitos de trabalhar" });
  expect(ada.querySelectorAll(".ac-avatar")).toHaveLength(1);
  expect(
    within(ada)
      .getAllByRole("checkbox")
      .map((c) => c.getAttribute("aria-label")),
  ).toEqual(["Montar o relatório semanal", "Revisar contratos"]);
  expect(ada.textContent).toContain("Usado 19×");
  const atlas = within(group).getByRole("group", { name: "Atlas" });
  // The channel's questions are about no agent: no face over them, the kind's icon in its place, the whole title.
  const questions = within(group).getByRole("checkbox", { name: "Um agente para as perguntas de #general" });
  const alone = questions.closest(".tw__alone") as HTMLElement;
  expect(alone.querySelector(".tw__kind svg")).toBeTruthy();
  expect(alone.querySelector(".ac-avatar")).toBeNull();
  const order = [ada, alone, atlas];
  expect(order.every((el, i) => i === 0 || (order[i - 1] as HTMLElement).compareDocumentPosition(el) === 4)).toBe(true);
  // Every one comes marked.
  expect(within(group).getAllByRole("checkbox").every(checked)).toBe(true);
  expect(within(group).getByRole("button", { name: "Aplicar as 4" })).toBeTruthy();
  expect(within(group).queryByRole("button", { name: "Dispensar" })).toBeNull();
  // Unmarked, the questions can be put away for good; a routine unmarked just waits.
  await click(questions);
  expect(checked(questions)).toBe(false);
  expect(within(group).getAllByRole("button", { name: "Dispensar" })).toHaveLength(1);
  expect(within(group).getByRole("button", { name: "Aplicar as 3" })).toBeTruthy();
  await click(within(atlas).getByRole("checkbox", { name: /Rotina todo dia/ }));
  expect(within(group).getAllByRole("button", { name: "Dispensar" })).toHaveLength(1);
  // Only how-tos left marked: the button says what it does to them, and applies those two alone.
  await click(within(group).getByRole("button", { name: "Virar 2 skills" }));
  expect(s.calls.filter((c) => c.method === "orgs.actOnTeamWeek").map((c) => c.args[2])).toEqual([
    { rowId: "howto:1" },
    { rowId: "howto:2" },
  ]);
});

test("Lodi's own fixes are its review's: never marked or applied here; Reviewing…, then how each ended and Undo", async () => {
  const week = () =>
    lodiWeek(
      card({
        stats: { done: 12, stuck: 0, waiting: 0, spentNanoUsd: 0, budgetNanoUsd: 0 },
        worked: [],
        proposalIds: ["p-retire", "p-model"],
        rows: [
          { id: "unanswered:g", kind: "unanswered", channelId: GENERAL_ID, count: 4 },
          { id: `retire:${ADA_ID}`, kind: "retire", agentId: ADA_ID, proposalId: "p-retire" },
          { id: `model:${ADA_ID}`, kind: "model", agentId: ADA_ID, proposalId: "p-model", from: "big-1", to: "mid-1" },
        ],
        skipped: { "unanswered:g": { byUserId: "u-walter", at: new Date().toISOString() } },
      }),
    );
  /** Each of Ada's rows: its title, then its lines. */
  const adaRows = (group: HTMLElement) =>
    [...within(group).getByRole("group", { name: "Ada" }).querySelectorAll(".tw__item")].map((item) =>
      [...item.querySelectorAll(".tw__title, .tw__line")].map((l) => l.textContent),
    );
  const s = week();
  s.proposals.push(proposal("p-retire"), proposal("p-model"));
  await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api: createFakeApi(s) });
  await settle(8);
  const group = screen.getByRole("group", { name: "Semana da equipe" });
  // The one already put away says so, with nothing left to mark.
  expect(group.textContent).toContain("Dispensada");
  // The fixes are weighed by the review (ADR 0219): no mark, no count of suggestions, nothing to apply or dismiss.
  expect(within(group).queryByRole("checkbox")).toBeNull();
  expect(group.textContent).not.toContain("sugest");
  expect(within(group).queryByRole("button", { name: /Aplicar/ })).toBeNull();
  expect(within(group).queryByRole("button", { name: "Dispensar" })).toBeNull();
  expect(within(group).queryByRole("button", { name: "Agora não" })).toBeNull();
  expect(adaRows(group)).toEqual([
    ["Arquivar", "Avaliando…"],
    ["Pode usar o mid-1", "Avaliando…"],
  ]);
  cleanup();

  // Left out and applied by Lodi's review: each says so and why; only the applied one can be put back.
  const lodi = { agentId: LODI_ID, name: "Lodi" };
  const ended = week();
  ended.proposals.push(
    proposal("p-retire", {
      status: "refused",
      reviewed: true,
      decidedByAgent: lodi,
      review: "A Ada ainda responde em #eng.",
      reviewLocale: "pt-BR",
      applicable: true,
    }),
    proposal("p-model", {
      status: "accepted",
      reviewed: true,
      decidedByAgent: lodi,
      review: "Custa menos e dá conta.",
      reviewLocale: "pt-BR",
      undoable: true,
    }),
  );
  await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api: createFakeApi(ended) });
  await settle(8);
  const done = screen.getByRole("group", { name: "Semana da equipe" });
  expect(adaRows(done)).toEqual([
    ["Arquivar", "Não aplicado pelo Lodi", "A Ada ainda responde em #eng."],
    ["Pode usar o mid-1", "Aplicado pelo Lodi", "Custa menos e dá conta."],
  ]);
  // Each action starts the line under its row's words ("Fazer a mudança", Desfazer), never beside them.
  const items = [...within(done).getByRole("group", { name: "Ada" }).querySelectorAll(".tw__item")];
  expect(items.map((i) => i.hasAttribute("data-stack"))).toEqual([true, true]);
  expect(items.map((i) => i.querySelector(".tw__ends")?.textContent)).toEqual(["Fazer a mudança", "Desfazer"]);
  expect(items.map((i) => i.querySelector(".tw__why")?.getAttribute("title"))).toEqual([
    "A Ada ainda responde em #eng.",
    "Custa menos e dá conta.",
  ]);
  expect(within(done).getAllByRole("button", { name: "Desfazer" })).toHaveLength(1);
  await click(within(done).getByRole("button", { name: "Desfazer" }));
  expect(ended.calls.filter((c) => c.method === "proposals.undo").map((c) => c.args[1])).toEqual(["p-model"]);
  expect(adaRows(screen.getByRole("group", { name: "Semana da equipe" }))[1]?.[1]).toBe("Desfeito por você");
  expect(ended.calls.some((c) => c.method === "proposals.accept")).toBe(false);
});

test("a fix's line from before the review wrote for people (English, a setting's id) reads only how it ended", async () => {
  const s = lodiWeek(
    card({
      stats: { done: 3, stuck: 0, waiting: 0, spentNanoUsd: 0, budgetNanoUsd: 0 },
      worked: [],
      proposalIds: ["p-channel"],
      rows: [
        { id: `channel:${ADA_ID}`, kind: "channel", agentId: ADA_ID, proposalId: "p-channel", channelId: GENERAL_ID },
      ],
    }),
  );
  s.proposals.push(
    proposal("p-channel", {
      status: "refused",
      reviewed: true,
      decidedByAgent: { agentId: LODI_ID, name: "Lodi" },
      review: "Turning on channel_add for Ada is a settings change no person asked for, so it is left out.",
      applicable: true,
    }),
  );
  await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api: createFakeApi(s) });
  await settle(8);
  const group = screen.getByRole("group", { name: "Semana da equipe" });
  expect(group.textContent).not.toContain("channel_add");
  expect(group.querySelector(".tw__why")).toBeNull();
  const item = within(group).getByRole("group", { name: "Ada" }).querySelector(".tw__item");
  expect([...(item?.querySelectorAll(".tw__title, .tw__line") ?? [])].map((l) => l.textContent)).toEqual([
    "Colocar em #general",
    "Não aplicado pelo Lodi",
  ]);
  // Whoever may make it still applies it, from under the words.
  expect(item?.querySelector(".tw__ends")?.textContent).toBe("Fazer a mudança");
});

test("a suggestion applied from the card: the ok check, how it ended, and Undo while its receipt allows", async () => {
  const receipt: AgentAction = {
    id: "act-1",
    kind: "agent.settings_changed",
    agentId: LODI_ID,
    messageId: "m-week",
    requestedByUserId: "u-walter",
    target: { type: "agent", id: ADA_ID, title: "Ada" },
    params: { proposalId: "p-model", agentName: "Ada", fields: ["model"] },
    createdAt: new Date().toISOString(),
    undoableUntil: new Date(Date.now() + 3_600_000).toISOString(),
    undoneAt: null,
    undoneByUserId: null,
    redoneAt: null,
  };
  const s = lodiWeek(
    card({
      proposalIds: ["p-model"],
      rows: [
        { id: `model:${ADA_ID}`, kind: "model", agentId: ADA_ID, proposalId: "p-model", from: "big-1", to: "mid-1" },
      ],
    }),
    { actions: [receipt] },
  );
  s.proposals.push(proposal("p-model", { status: "accepted", undoActionId: "act-1", canDecide: false }));
  await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api: createFakeApi(s) });
  await settle(8);
  const group = screen.getByRole("group", { name: "Semana da equipe" });
  expect(within(group).queryByRole("checkbox")).toBeNull();
  const applied = group.querySelector(".tw__item[data-ended]") as HTMLElement;
  expect(applied.querySelector(".tw__title")?.textContent).toBe("Pode usar o mid-1");
  expect(applied.querySelector(".tw__ok svg")).toBeTruthy();
  expect(applied.querySelector(".tw__line[data-ok]")?.textContent).toBe("Aplicado");
  // Nothing open is left: no button to apply and no "Not now".
  expect(within(group).queryByRole("button", { name: /Aplicar|Agora não/ })).toBeNull();
  await click(within(applied).getByRole("button", { name: "Desfazer" }));
  expect(s.calls.some((c) => c.method === "actions.undo" && c.args[1] === "act-1")).toBe(true);
});

test("the day's card shows no counts and no list of what finished; every row has Menos disso, and the week's lead leads", async () => {
  const s = lodiWeek(card({ period: "day" }));
  await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api: createFakeApi(s) });
  await settle(8);
  const group = screen.getByRole("group", { name: "Resumo do dia" });
  expect(group.querySelector(".tw__stats")).toBeNull();
  expect(group.textContent).not.toContain("Funcionou");
  const less = within(group).getAllByRole("button", { name: "Menos disso" });
  expect(less).toHaveLength(2);
  await click(less[0] as HTMLElement);
  expect(s.calls.filter((c) => c.method === "orgs.actOnTeamWeek").map((c) => c.args[2])).toEqual([
    { rowId: "routine:ada", less: true },
  ]);
  cleanup();

  // Put away by "Menos disso", the row says it, and how to bring it back.
  const after = lodiWeek(
    card({
      period: "day",
      skipped: { "routine:ada": { byUserId: "u-walter", at: "2026-11-06T12:00:00Z" } },
      less: { "routine:ada": { byUserId: "u-walter", at: "2026-11-06T12:00:00Z" } },
    }),
  );
  await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api: createFakeApi(after) });
  await settle(8);
  expect(screen.getByRole("group", { name: "Resumo do dia" }).textContent).toContain(
    "Sem mais avisos assim. Para voltar, me peça.",
  );
  cleanup();

  const week = lodiWeek(card({ lead: "A Ada ficou sem canal, então ninguém falou com ela." }));
  await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api: createFakeApi(week) });
  await settle(8);
  const lead = screen.getByRole("group", { name: "Semana da equipe" }).querySelector(".tw__lead");
  expect(lead?.textContent).toBe("A Ada ficou sem canal, então ninguém falou com ela.");
});

test("the numbers the reader named lead the week's card, open where they come from, and stop alone", async () => {
  const kpi = {
    id: "kpi:k-1",
    kind: "kpi",
    kpiId: "k-1",
    name: "Vendas",
    value: 18400,
    prefix: "R$",
    before: 16000,
    change: 15,
    higherIsBetter: true,
    place: { to: "board", dashboardId: "d-1" },
  };
  const s = lodiWeek({ ...card(), moreRows: [kpi] } as TeamWeekCard);
  const { router } = await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api: createFakeApi(s) });
  await settle(8);
  const group = screen.getByRole("group", { name: "Semana da equipe" });
  const row = within(group).getByRole("button", { name: /Vendas: R\$ 18\.400/ });
  expect(row.textContent).toContain("15% acima da semana passada");
  // Above the week's rows, and never one of the suggestions to mark.
  const first = within(group).getByRole("checkbox", { name: "Rotina todo dia às 18:00" });
  expect(row.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(group).queryByRole("checkbox", { name: /Vendas/ })).toBeNull();
  await click(within(group).getByRole("button", { name: "Parar de acompanhar" }));
  expect(s.calls.filter((c) => c.method === "orgs.actOnTeamWeek").map((c) => c.args[2])).toEqual([
    { rowId: "kpi:k-1", skip: true },
  ]);
  await click(row);
  expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/dashboards/d-1`);
});
