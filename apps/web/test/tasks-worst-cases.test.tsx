import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Issue, IssueWork, Member } from "@agenteschat/client";
import { ISSUES_VIEW_DEFAULT } from "@agenteschat/client/lib/issues-view";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, ATLAS_ID, createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle, showIn } from "./render";

afterEach(() => cleanup());

/**
 * Tarefas with what breaks a card, a row and the details' strip (break-ui): an unbroken address in a title, twelve
 * criteria, a PR and a GitHub link at once, 1284 messages with twelve mentions, Japanese with emoji, a long name, a
 * long label, a bare "Ok", every fact at once, nobody on it, a long name with initials like another's, a repository's
 * link wider than the card; in the strip a
 * long name and column, nine people (one an emoji first), three PRs, twelve labels, a long GitHub link, and German.
 * CI's geometry check lays out every screen these tests reach at 1280, 390 and 320.
 */
const URL_TITLE =
  "Atualizar https://docs.example.com/integracoes/whatsapp-business/webhooks/configuracao-avancada antes da revisão";
const LONG_PERSON = "Aleksandra Wiśniewska-Kowalczyk";
const LONG_ASSIGNEE = "Christopher Alexander Montgomery III";
const LONG_LABEL = "infraestrutura-e-plataforma";
const LONG_GITHUB = "https://github.com/example-org/a-very-long-repository-name/pull/10942";
const LONGER_REPO = "plataforma-de-pagamentos-e-assinaturas-recorrentes";
const CODE_TITLE = "Rodar `bun test` no CI do `apps/web`";

const person = (userId: string, name: string): Member => ({
  userId,
  name,
  email: `${userId}@example.com`,
  image: null,
  role: "member",
  joinedAt: new Date(Date.now() - 86_400_000).toISOString(),
  handle: userId,
  timezone: "America/Sao_Paulo",
});
const PEOPLE = [
  person("u-ale", LONG_PERSON),
  person("u-chris", LONG_ASSIGNEE),
  person("u-bea", "Bea"),
  person("u-caio", "Caio"),
  person("u-dora", "Dora"),
  person("u-enzo", "Enzo"),
  person("u-fe", "Fê"),
  person("u-anas", "Ana Beatriz Albuquerque de Souza e Silva"),
  person("u-palm", "🌴 Ana Souza"),
];
const day = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const work = (agentId: string, state: IssueWork["state"]): IssueWork => ({
  agentId,
  runId: "run-w",
  state,
  since: new Date(Date.now() - 3 * 7 * 86_400_000).toISOString(),
  steps: [{ tool: "update_issue", detail: "#7", at: new Date().toISOString() }],
});
const criteria = (done: number, total: number) =>
  Array.from({ length: total }, (_, k) => ({ id: `c${k}`, text: `Critério ${k + 1}`, done: k < done }));
const talk = (count: number) => ({
  channelId: `task-${count}`,
  rootId: `root-${count}`,
  count,
  lastAt: new Date().toISOString(),
  participants: [],
  working: false,
});

/** The worst tasks, added to the fake's own, as the server sends them. */
function worst(base: Issue): Issue[] {
  const task = (over: Partial<Issue> & Pick<Issue, "number" | "title" | "status">): Issue => ({
    ...base,
    id: `w-${over.number}`,
    columnId: `col-${over.status}`,
    boardRank: -over.number,
    labels: [],
    priority: "normal",
    dueDate: null,
    criteria: [],
    pullRequests: [],
    githubUrl: null,
    work: null,
    conversation: null,
    assignees: [],
    ...over,
  });
  return [
    task({
      number: 12873,
      title: URL_TITLE,
      status: "in_review",
      labels: [LONG_LABEL, "agendamento"],
      priority: "high",
      dueDate: day(1),
      criteria: criteria(3, 12),
      pullRequests: [{ number: 10942, url: "https://github.com/agentes-chat/app/pull/10942", openedBy: null }],
      githubUrl: "https://github.com/agentes-chat/agentes-chat/issues/4521",
      assignees: [{ type: "agent", id: ATLAS_ID }],
      work: work(ATLAS_ID, "waiting_approval"),
      conversation: talk(1284),
    }),
    task({
      number: 7,
      title: "Ok",
      status: "in_review",
      assignees: [{ type: "agent", id: ADA_ID }],
      work: work(ADA_ID, "running"),
    }),
    task({
      number: 9931,
      title: "修正: 予約確認のメッセージが二重に送信される問題 🔁📅",
      status: "in_review",
      labels: ["国際化"],
      priority: "low",
      dueDate: day(-4),
      assignees: [{ type: "agent", id: ADA_ID }],
      work: work(ADA_ID, "stalled"),
      conversation: talk(9),
    }),
    task({
      number: 455,
      title: "Revisar contrato",
      status: "in_review",
      dueDate: day(40),
      criteria: criteria(2, 2),
      assignees: [{ type: "person", id: "u-ale" }],
      conversation: talk(2),
      idleSince: `${day(-1412)}T00:00:00.000Z`,
    }),
    // Nobody on it yet, due today: no third part at all.
    task({
      number: 133,
      title: "Definir a política de reembolso para clientes do plano anual",
      status: "todo",
      labels: ["financeiro"],
      dueDate: day(0),
    }),
    // Its background work stopped on an error: the longest state a card says, whole under the name.
    task({
      number: 135,
      title: "Gerar o relatório de faturas",
      status: "in_progress",
      assignees: [{ type: "agent", id: ATLAS_ID }],
      blocked: { reason: "failed", since: new Date().toISOString(), text: "run.brain_unavailable" },
    }),
    // Code an agent wrote between backticks: drawn as code, as in a message.
    task({
      number: 136,
      title: CODE_TITLE,
      status: "todo",
      assignees: [{ type: "agent", id: ADA_ID }],
    }),
    // A link to a repository whose name is wider than the card: the fact wraps its own words, inside the padding.
    task({
      number: 137,
      title: "Revisar o webhook de cobrança",
      status: "in_review",
      githubUrl: `https://github.com/example-org/${LONGER_REPO}/issues/10942`,
      assignees: [{ type: "agent", id: ATLAS_ID }],
    }),
    // A person's long name, the same initials as another's: the face's letters and the name wrapping under it.
    task({
      number: 134,
      title: "Trocar o provedor de SMS",
      status: "in_progress",
      priority: "high",
      assignees: [{ type: "person", id: "u-anas" }],
      conversation: talk(1),
    }),
    // Eleven have it and its background work stopped: three faces, "+8", then the longest state a card says.
    task({
      number: 138,
      title: "Migrar os clientes para o plano novo",
      status: "in_progress",
      assignees: [
        ...PEOPLE.map((p) => ({ type: "person" as const, id: p.userId })),
        { type: "agent", id: ATLAS_ID },
        { type: "agent", id: ADA_ID },
      ],
      blocked: { reason: "failed", since: new Date().toISOString(), text: "run.brain_unavailable" },
    }),
    // A person and the agent at work on it: the agent's face moves among the faces.
    task({
      number: 139,
      title: "Ok",
      status: "in_review",
      assignees: [
        { type: "person", id: "u-ale" },
        { type: "agent", id: ADA_ID },
      ],
      work: work(ADA_ID, "running"),
    }),
  ];
}

const go = async (layout: "board" | "list" = "board", path = "issues") => {
  const state = seedState();
  state.members.push(...PEOPLE);
  state.issuesView = { ...structuredClone(ISSUES_VIEW_DEFAULT), layout };
  state.unreadTasks = [{ issueId: "w-12873", unread: 3, mentions: 12 }];
  const api = createFakeApi(state);
  const list = api.issues.list;
  api.issues.list = async (orgId, filters) => {
    const own = await list(orgId, filters);
    return [...own, ...worst(own[0] as Issue)].filter((i) => !filters?.idle || i.idleSince);
  };
  api.issues.idleCount = async () => 1284;
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api });
  await settle(8);
  return { ...r, api, state };
};
const cardOf = (n: number) => document.querySelector<HTMLElement>(`[data-card="${n}"]`) as HTMLElement;
const facts = (el: HTMLElement) =>
  [...el.querySelectorAll(".issue-card__facts > .ac-factline__fact")].map((f) => f.textContent);

describe("Tarefas at their worst", () => {
  test("the board: every fact at once, a URL title whole, Japanese, a bare Ok, a long name under its face", async () => {
    await go();
    const all = cardOf(12873);
    expect(all.querySelector(".issue-card__title")?.textContent).toBe(URL_TITLE);
    expect(facts(all)).toEqual([
      "#12873",
      LONG_LABEL,
      "Alta",
      "amanhã",
      "3/12",
      "PR #10942",
      "agentes-chat#4521",
      "128412",
    ]);
    expect(all.querySelector(".issue-card__state")?.textContent).toBe("Pede aprovação");
    expect(facts(cardOf(7))).toEqual(["#7"]);
    expect(facts(cardOf(137))).toEqual(["#137", `${LONGER_REPO}#10942`]);
    expect(cardOf(7).querySelector(".issue-card__state")?.textContent).toBe("Trabalhando");
    expect(cardOf(9931).querySelector(".issue-card__state")?.textContent).toBe("Parado há 21 dias");
    expect(cardOf(455).querySelector(".issue-card__who .ac-who > b")?.textContent).toBe(LONG_PERSON);
    expect(cardOf(455).querySelector(".issue-card__state")?.textContent).toMatch(/^Sem movimento há 141\d dias$/);
    // Nobody on it: the title and the facts, no "Sem responsável" in its place.
    expect(cardOf(133).querySelector(".issue-card__who")).toBeNull();
    expect(facts(cardOf(133))).toEqual(["#133", "financeiro", "hoje"]);
    expect(cardOf(134).querySelector(".issue-card__who .ac-avatar__initials")?.textContent).toBe("AS");
    expect(
      [...cardOf(136).querySelectorAll(".issue-card__title > code.ac-inlinecode")].map((c) => c.textContent),
    ).toEqual(["bun test", "apps/web"]);
    expect(cardOf(135).querySelector(".issue-card__state")?.textContent).toBe(
      "Bloqueado · não terminou: a IA do computador não conseguiu responder. Confira o computador e peça de novo",
    );
    // Several have it: faces only, three and "+8", every name on them; the long state follows.
    const many = cardOf(138).querySelector(".issue-card__who > .issue-faces") as HTMLElement;
    expect(many.querySelectorAll(".ac-avatar")).toHaveLength(3);
    expect(many.querySelector(".issue-faces__more")?.textContent).toBe("+8");
    expect(many.getAttribute("aria-label")).toContain(`${LONG_PERSON}, ${LONG_ASSIGNEE}, Bea`);
    expect(many.getAttribute("aria-label")).toContain("Atlas e Ada");
    expect(many.nextElementSibling?.classList.contains("issue-card__state")).toBe(true);
    expect(cardOf(139).querySelector(".issue-faces .ac-avatar--running")).toBeTruthy();
    expect(cardOf(139).querySelector(".issue-card__state")?.textContent).toBe("Trabalhando");
  });

  test("stalled tasks are one quiet count among the page's; it opens when each stopped and its last step, Continue asks its agent, Continue all the rest", async () => {
    const { api, services } = await go();
    expect(screen().queryByRole("region", { name: "Agentes trabalhando agora" })).toBeNull();
    // No strip over the board: a count in the line under the title, which opens the stalled ones.
    expect(screen().queryByRole("region", { name: "Tarefas paradas" })).toBeNull();
    const count = screen().getByRole("button", { name: /^\d+ paradas?$/ });
    expect(count.closest(".ac-pagehead__count")).toBeTruthy();
    // The same tasks on every fetch (the worst cases are built anew each time, a stall's time with them): a task
    // counts as asked while its stall is the one it was asked on.
    const tasks = await api.issues.list(ORG_ID, {});
    // A second one stopped, for Continue all to ask what the row's Continue left.
    const other = tasks.find((i) => i.number === 7);
    if (other?.work) other.work = { ...other.work, state: "stalled" };
    api.issues.list = async () => tasks;
    await act(async () => {
      await services.queryClient.invalidateQueries();
    });
    await settle(4);
    const asked: string[] = [];
    api.issues.askAgent = async (_orgId, id) => {
      asked.push(id);
      return tasks.find((i) => i.id === id) as Issue;
    };
    await act(async () => fireEvent.click(count));
    await settle(4);
    const dialog = screen().getByRole("dialog", { name: "Tarefas paradas" });
    const row = within(dialog).getByRole("button", { name: /9931/ }).closest(".issues-stalled__task") as HTMLElement;
    // Another task's number stays in the step; "execução" never shows.
    expect(row.textContent).toContain("Parou em");
    expect(row.textContent).toContain("Atualizou uma tarefa · #7");
    expect(row.textContent).not.toContain("execução");
    await act(async () => fireEvent.click(within(row).getByRole("button", { name: "Continuar" })));
    await settle(4);
    expect(asked).toEqual(["w-9931"]);
    const sent = within(screen().getByRole("dialog", { name: "Tarefas paradas" }))
      .getByRole("button", { name: /9931/ })
      .closest(".issues-stalled__task") as HTMLElement;
    expect(sent.textContent).toContain("Pedido enviado: continua de onde parou.");
    expect(within(sent).queryByRole("button", { name: "Continuar" })).toBeNull();
    // The one bulk action is the dialog's: it asks every task not asked yet, and the count goes once none is left.
    const all = within(screen().getByRole("dialog", { name: "Tarefas paradas" })).getByRole("button", {
      name: "Continuar todas (1)",
    });
    const left = tasks.filter((i) => i.work?.state === "stalled" && i.status !== "done" && i.status !== "canceled");
    await act(async () => fireEvent.click(all));
    await settle(4);
    expect([...asked].sort()).toEqual(left.map((i) => i.id).sort());
    expect(screen().queryByRole("button", { name: /^\d+ paradas?$/ })).toBeNull();
  });

  test("the list: the same parts in one row, stacked on a phone", async () => {
    await go("list");
    const row = cardOf(12873);
    expect(row.classList.contains("issue-list__row")).toBe(true);
    expect(row.querySelector(".issue-list__title")?.textContent).toBe(URL_TITLE);
    expect(facts(row)[0]).toBe("#12873");
    // Each fact says which it is, for the list's columns; with every fact at once there are more columns than a list
    // has room for, so these rows keep packing their facts.
    const kinds = [...row.querySelectorAll(".issue-card__facts > .ac-factline__fact")].map((f) =>
      f.getAttribute("data-fact"),
    );
    expect(kinds[0]).toBe("number");
    expect(kinds).toContain("label");
    expect((row.closest(".ac-groups") as HTMLElement).hasAttribute("data-fact-columns")).toBe(false);
    expect(cardOf(136).querySelector(".issue-list__title > code.ac-inlinecode")?.textContent).toBe("bun test");
    // Several have it: the same faces in the row.
    expect(cardOf(138).querySelector(".issue-card__who > .issue-faces > .issue-faces__more")?.textContent).toBe("+8");
  });

  test("the task's page draws its title's code as code too", async () => {
    const { api } = await go("board", "issues");
    const task = worst((await api.issues.list(ORG_ID, {}))[0] as Issue).find((i) => i.number === 136) as Issue;
    const get = api.issues.get;
    api.issues.get = async (orgId, number) => (number === 136 ? task : get(orgId, number));
    cleanup();
    await renderApp(`/org/${ORG_ID}/issues/136`, { api });
    await settle(8);
    const title = document.querySelector(".issue-details__title") as HTMLElement;
    expect(title.textContent).toBe("Rodar bun test no CI do apps/web");
    expect([...title.querySelectorAll("code.ac-inlinecode")].map((c) => c.textContent)).toEqual([
      "bun test",
      "apps/web",
    ]);
  });

  test("the details' strip: five assignees with long names, a long column, nine people, three PRs, twelve labels, a long GitHub link, German", async () => {
    const { api } = await go("board", "issues");
    const task = await api.issues.get(ORG_ID, 131);
    await api.issues.addColumn(ORG_ID, { name: "Aguardando aprovação do jurídico", stage: "todo" });
    const column = (await api.issues.columns(ORG_ID)).find((c) => c.name === "Aguardando aprovação do jurídico");
    await api.issues.update(ORG_ID, task.id, {
      assignees: [
        { type: "person", id: "u-chris" },
        { type: "person", id: "u-ale" },
        { type: "agent", id: ADA_ID },
        { type: "person", id: "u-anas" },
        { type: "person", id: "u-palm" },
      ],
      columnId: column?.id,
      githubUrl: LONG_GITHUB,
      labels: [LONG_LABEL, ...Array.from({ length: 11 }, (_, k) => `etiqueta-${k + 1}`)],
    });
    const get = api.issues.get;
    api.issues.get = async (orgId, number) => {
      const i = await get(orgId, number);
      return number === 131
        ? {
            ...i,
            audience: { mode: "people", userIds: PEOPLE.map((p) => p.userId), channelId: null },
            pullRequests: [101, 10942, 2].map((n) => ({
              number: n,
              url: `https://github.com/agentes-chat/app/pull/${n}`,
              openedBy: { type: "agent" as const, id: ADA_ID },
            })),
          }
        : i;
    };
    cleanup();
    const { services } = await renderApp(`/org/${ORG_ID}/issues/131`, { api });
    await settle(8);
    const strip = screen().getByRole("group", { name: "Detalhes da tarefa" });
    // Five have it, two of them with long names: four faces and "+1", the first two names and how many more.
    const who = within(strip).getByRole("button", { name: /^Responsável: / });
    expect(who.getAttribute("aria-label")).toContain(`${LONG_ASSIGNEE}, ${LONG_PERSON}, Ada`);
    expect(who.querySelectorAll(".issue-faces .ac-avatar")).toHaveLength(4);
    expect(who.querySelector(".issue-faces__more")?.textContent).toBe("+1");
    expect(who.lastChild?.textContent).toBe(`${LONG_ASSIGNEE}, ${LONG_PERSON} e mais 3`);
    expect(within(strip).getByRole("combobox", { name: "Coluna" }).textContent).toBe(
      "Aguardando aprovação do jurídico",
    );
    expect(within(strip).getByRole("link", { name: "a-very-long-repository-name#10942" })).toBeTruthy();
    expect(strip.querySelectorAll(".issue-label")).toHaveLength(12);
    expect(strip.querySelectorAll(".issue-link")).toHaveLength(3);
    await showIn(services, "de");
    expect(screen().getByRole("group", { name: "Details der Aufgabe" })).toBeTruthy();
  });
});
