import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError, type Approval, type ApprovalRule } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { giveAdaApps } from "./fakes/agent-apps";
import { notification } from "./fakes/notifications";
import { agentAppRow, moreItems, openAgentApp, pickMore, renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const EXECUTOR = "COMPOSIO_MULTI_EXECUTE_TOOL";
const TITLE = "Composio: GITHUB_CREATE_AN_ISSUE_COMMENT";
const HINT =
  "Cobre Comentar numa issue (GitHub), de agora em diante, com qualquer valor. Também aprova os pedidos que cobre e já esperam.";

/** The seed's first request (Ada's card in #eng) as one through Composio's executor, which offers "Aprovar sempre". */
function withComposio(state = seedState()) {
  const first = state.approvals[0];
  if (!first) throw new Error("no approval");
  Object.assign(first, {
    tool: `composio_${EXECUTOR}`,
    scope: "custom:conn-composio:write",
    title: TITLE,
    detail: `${EXECUTOR} · tools=[{"tool_slug":"GITHUB_CREATE_AN_ISSUE_COMMENT"}]`,
    connector: "custom:conn-composio",
    approveAlways: { tool: EXECUTOR, actions: ["GITHUB_CREATE_AN_ISSUE_COMMENT"] },
  });
  return state;
}

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
/** A card's ⋯ beside its decision: each entry's name, what it covers (under it) and its hint. */
const cardFoot = (card: HTMLElement) => card.querySelector(".rq__foot") as HTMLElement;
const cardItems = (card: HTMLElement) => moreItems(cardFoot(card));
const pickCard = (card: HTMLElement, name: string) => pickMore(cardFoot(card), name);
/** The ⋯ entries' names inside `scope`. */
const entries = async (scope: HTMLElement) => (await moreItems(scope)).map((e) => e.name);
/** The open item's one ⋯: the request's entries, then the item's. */
const openMenu = () => document.querySelector(".ib-read__top") as HTMLElement;
/** A request waiting on me in the inbox, where requests are decided away from their conversation (ADR 0218). */
const asked = (approvalId: string, agentId = ADA_ID) =>
  notification({
    id: `n-${approvalId}`,
    kind: "approval",
    waiting: true,
    actors: [{ type: "agent", id: agentId }],
    source: { approvalId, channelId: ENG_ID },
  });
/** The request open beside the inbox's list: the inbox's own read of it (ADR 0273). */
const opened = () => document.querySelector(".ib-read .rqp") as HTMLElement;
const approveCalls = (state: ReturnType<typeof seedState>) =>
  state.calls.filter((c) => c.method === "approvals.approve").map((c) => c.args);

describe("Aprovar sempre on a request", () => {
  test("in the conversation, in the ⋯ after Aprovar and Recusar: what it covers under its name", async () => {
    const state = withComposio();
    const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(4);
    const card = screen().getByRole("group", { name: "Pedido de aprovação" });
    // Without opening "See all".
    expect(card.querySelector(".rq__details")).toBeNull();
    // One row of buttons under the text, the decision and its ⋯, no line of words among them: "Detalhes" sits over
    // it, under what it asks (ADR 0273, addendum of 2026-12-14).
    const foot = cardFoot(card);
    expect([...foot.querySelectorAll(":scope > button")].map((b) => b.textContent)).toEqual(["Aprovar", "Recusar"]);
    expect(foot.lastElementChild?.matches(".ap-more")).toBe(true);
    expect(within(foot).queryByRole("button", { name: "Ver detalhes" })).toBeNull();
    expect(within(card).getByRole("button", { name: "Ver detalhes" })).toBeTruthy();
    expect(foot.querySelector(":scope > p")).toBeNull();
    expect(card.textContent).not.toContain(HINT);
    expect(within(card).queryByRole("button", { name: "Aprovar sempre" })).toBeNull();
    const [always] = await cardItems(card);
    expect(always).toEqual({ name: "Aprovar sempre", description: HINT, hint: null });
    await pickCard(card, "Aprovar sempre");
    expect(approveCalls(state)).toEqual([[ORG_ID, "ap-merge", undefined, true]]);
    expect(screen().getByRole("group", { name: "Aprovação concluída" })).toBeTruthy();
    const toast = screen().getByRole("status");
    expect(toast.textContent).toContain("Aprovado. Ada não pede mais para isso.");
    expect(toast.textContent).toContain("Para desfazer, vá em Aplicativos, na página da Ada.");
    await click(within(toast).getByRole("button", { name: "Abrir" }));
    // Ada's page in the panel beside the conversation, at Aplicativos: the person stays in the channel.
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/c/${ENG_ID}`);
    const panel = screen().getByRole("complementary", { name: "Perfil da Ada" });
    expect(
      within(panel)
        .getByRole("tab", { name: /^Aplicativos/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  test("a routine's card: Sempre nesta rotina, what it covers, where it's undone, and the toast opens the routine", async () => {
    const state = withComposio();
    const [first] = state.approvals;
    if (!first) throw new Error("no approval");
    const routineId = "rt-1";
    Object.assign(first, {
      scope: "gmail:send",
      origin: { kind: "routine", routineId, routineName: "Resumo da semana" },
      approveAlways: { tool: `composio_${EXECUTOR}`, actions: ["GMAIL_SEND_EMAIL"], routineId },
    });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(4);
    const card = screen().getByRole("group", { name: "Pedido de aprovação" });
    expect(card.textContent).not.toContain("Fora desta rotina");
    const [always] = await cardItems(card);
    expect(always?.name).toBe("Sempre nesta rotina");
    expect(always?.description).toContain(
      "Fora desta rotina continua pedindo. Também aprova os pedidos que cobre e já esperam.",
    );
    await pickCard(card, "Sempre nesta rotina");
    expect(approveCalls(state)).toEqual([[ORG_ID, first.id, undefined, true]]);
    const toast = screen().getByRole("status");
    expect(toast.textContent).toContain("Aprovado. Resumo da semana não pede mais para isso.");
    expect(toast.textContent).toContain("Para desfazer, vá nas configurações da rotina.");
  });

  test("a SQL read: Aprovar sempre leituras on the face, for that project's reads only", async () => {
    const state = seedState();
    const first = state.approvals[0];
    if (!first) throw new Error("no approval");
    Object.assign(first, {
      tool: "supabase_execute_sql",
      scope: "custom:conn-db:approval",
      title: "Supabase: Execute sql",
      detail: "execute_sql · project_id=proj-a · query=select count(*) from orders",
      connector: "custom:conn-db",
      params: { project_id: "proj-a", query: "select count(*) from orders" },
      approveAlways: { tool: "execute_sql", actions: ["sql-read:project_id=proj-a"] },
    });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(4);
    const card = screen().getByRole("group", { name: "Pedido de aprovação" });
    const [always] = await cardItems(card);
    expect(always?.name).toBe("Aprovar sempre leituras");
    expect(always?.description).toBe(
      "Cobre só leituras de Rodar SQL, neste projeto (project_id=proj-a), de agora em diante. O que muda dados continua pedindo. Também aprova os pedidos que cobre e já esperam.",
    );
    await pickCard(card, "Aprovar sempre leituras");
    expect(approveCalls(state)).toEqual([[ORG_ID, "ap-merge", undefined, true]]);
  });

  test("a request that doesn't offer it shows it faint with why, and approving it once stays as it was", async () => {
    const state = seedState();
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(4);
    const card = screen().getByRole("group", { name: "Pedido de aprovação" });
    // Never hidden from who decides it (ADR 0273, addendum of 2026-12-16): a request from a server that doesn't say
    // why reads as this time only.
    const [always, when] = await cardItems(card);
    expect(always).toEqual({
      name: "Aprovar sempre",
      description: "Este pedido vale só desta vez.",
      hint: null,
      faint: true,
    });
    expect(when?.name).toBe("Mudar quando perguntar");
    await pickCard(card, "Aprovar sempre");
    expect(approveCalls(state)).toEqual([]);
    await click(within(card).getByRole("button", { name: "Aprovar merge" }));
    expect(approveCalls(state)).toEqual([[ORG_ID, "ap-merge", undefined]]);
  });

  test("offered, but not to me: faint with my reason, and picking it approves nothing", async () => {
    const reasons = [
      ["cover", "Cobrindo alguém, você aprova só desta vez."],
      ["owner", "Ada mudou de dono depois de pedir."],
      ["level", "Ada está em Sempre perguntar."],
    ] as const;
    for (const [off, why] of reasons) {
      const state = withComposio();
      const [first] = state.approvals;
      if (!first) throw new Error("no approval");
      // Always asking is Ada's level now: the server reads it there, not on the request.
      if (off === "level") Object.assign(state.agents.find((a) => a.id === ADA_ID) ?? {}, { approvalsLevel: "always" });
      else first.approveAlwaysOff = off;
      await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
      await settle(4);
      const card = screen().getByRole("group", { name: "Pedido de aprovação" });
      expect((await cardItems(card))[0]).toEqual({ name: "Aprovar sempre", description: why, hint: null, faint: true });
      await pickCard(card, "Aprovar sempre");
      expect(approveCalls(state)).toEqual([]);
      expect(screen().getByRole("group", { name: "Pedido de aprovação" })).toBeTruthy();
      cleanup();
    }
  });

  test("set to Sempre perguntar from its own ⋯: faint with why on the card at once, and Desfazer offers it again", async () => {
    const state = withComposio();
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(4);
    const card = () => screen().getByRole("group", { name: "Pedido de aprovação" });
    expect((await cardItems(card()))[0]).toEqual({ name: "Aprovar sempre", description: HINT, hint: null });
    await pickCard(card(), "Mudar quando perguntar");
    const dialog = screen().getByRole("dialog", { name: /^Aprovações/ });
    await click(within(dialog).getByRole("radio", { name: /Sempre perguntar/ }));
    // A rule would cover nothing while Ada asks for everything: the same card says so, and picking it approves nothing.
    expect((await cardItems(card()))[0]).toEqual({
      name: "Aprovar sempre",
      description: "Ada está em Sempre perguntar.",
      hint: null,
      faint: true,
    });
    await pickCard(card(), "Aprovar sempre");
    expect(approveCalls(state)).toEqual([]);
    // A faint entry leaves its menu open.
    await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
    await settle(2);
    await click(within(screen().getByRole("status")).getByRole("button", { name: "Desfazer" }));
    expect((await cardItems(card()))[0]).toEqual({ name: "Aprovar sempre", description: HINT, hint: null });
  });

  test("a card read before its agent was set to always ask elsewhere: the server refuses, and the card reads why", async () => {
    const state = withComposio();
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(4);
    const card = () => screen().getByRole("group", { name: "Pedido de aprovação" });
    // Set to always ask in another tab, and nothing told this one yet: it still offers it.
    Object.assign(state.agents.find((a) => a.id === ADA_ID) ?? {}, { approvalsLevel: "always" });
    await pickCard(card(), "Aprovar sempre");
    expect(screen().getByRole("alert").textContent).toContain(
      "Este pedido não pode ser aprovado para sempre. Aprove só este.",
    );
    // Nothing approved: the card still waits, read again, and its ⋯ says why.
    expect(approveCalls(state)).toEqual([]);
    expect(state.approvals.find((a) => a.id === "ap-merge")?.status).toBe("pending");
    expect(within(card()).getByRole("button", { name: "Recusar" })).toBeTruthy();
    expect((await cardItems(card()))[0]).toEqual({
      name: "Aprovar sempre",
      description: "Ada está em Sempre perguntar.",
      hint: null,
      faint: true,
    });
  });

  test("a request that names who decides it: faint for the rest, with who may", async () => {
    const state = withComposio();
    const [first] = state.approvals;
    if (!first) throw new Error("no approval");
    Object.assign(first, {
      approveAlwaysOff: "named",
      approvers: { label: "Diretoria", requestedByUserId: null, requesterDecides: false },
    });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(4);
    const card = screen().getByRole("group", { name: "Pedido de aprovação" });
    expect((await cardItems(card))[0]?.description).toBe("Aprovar sempre é só para Diretoria.");
  });

  test("in the inbox: on the open request's card, on a high-risk one too when the server offers it", async () => {
    const state = withComposio(seedState({ notifications: [asked("ap-merge"), asked("ap-deploy", ATLAS_ID)] }));
    const deploy = state.approvals[1];
    if (deploy) deploy.approveAlways = { tool: "run_workflow", actions: [] };
    await renderApp(`/org/${ORG_ID}/notifications`, { api: createFakeApi(state) });
    await settle(4);
    // The deploy is high risk, and it may be approved for good like any other.
    await click(document.querySelector('.ib-row[data-n="n-ap-deploy"]') as HTMLElement);
    expect(within(opened()).getByRole("button", { name: /segure para confirmar/ })).toBeTruthy();
    expect(await entries(openMenu())).toContain("Aprovar sempre");
    await click(document.querySelector('.ib-row[data-n="n-ap-merge"]') as HTMLElement);
    const card = opened();
    // Approve and Refuse alone in their row; what always approving covers is under its name in the item's ⋯.
    const foot = card.querySelector(".rqp__acts") as HTMLElement;
    expect(foot.querySelector(":scope > p")).toBeNull();
    const buttons = [...foot.querySelectorAll(":scope > button")];
    expect(buttons.map((b) => b.textContent)).toEqual(["Aprovar", "Recusar"]);
    expect(buttons[0]?.getAttribute("data-approve")).toBe("ap-merge");
    expect(foot.querySelector(".ap-more")).toBeNull();
    expect((await moreItems(openMenu()))[0]).toEqual({ name: "Aprovar sempre", description: HINT, hint: null });
    await pickMore(openMenu(), "Aprovar sempre");
    expect(approveCalls(state)).toEqual([[ORG_ID, "ap-merge", undefined, true]]);
  });

  test("on a run: approves the like ones waiting beside it, never the same tool on another connection", async () => {
    const state = withComposio(seedState({ notifications: [asked("ap-c1")] }));
    const [first] = state.approvals;
    if (!first) throw new Error("no approval");
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    state.approvals.splice(
      0,
      1,
      { ...first, id: "ap-c1", createdAt: at(4) },
      { ...first, id: "ap-c2", createdAt: at(3) },
      { ...first, id: "ap-c3", tool: `composio2_${EXECUTOR}`, createdAt: at(2) },
    );
    await renderApp(`/org/${ORG_ID}/notifications`, { api: createFakeApi(state) });
    await settle(4);
    await click(document.querySelector('.ib-row[data-n="n-ap-c1"]') as HTMLElement);
    // On the first request's line, beside the one through another connection.
    const [item] = document.querySelectorAll<HTMLElement>(".ib-read .rq .rq__items > .rq__item");
    if (!item) throw new Error("no request on the card");
    await click(within(item).getByRole("button", { name: "Ver detalhes" }));
    await pickMore(item.querySelector(".rq__item-acts") as HTMLElement, "Aprovar sempre");
    expect(approveCalls(state)).toEqual([[ORG_ID, "ap-c1", undefined, true]]);
    expect(state.calls.find((c) => c.method === "approvals.decideMany")?.args).toEqual([ORG_ID, ["ap-c2"], "approve"]);
  });
});

describe("Aprovar sempre on a card of several (ADR 0273, addendum of 2026-12-16)", () => {
  /** Ada's card in #eng holding these requests, the first asked first. */
  const several = (list: Partial<Approval>[], state = seedState()) => {
    const [merge] = state.approvals;
    if (!merge) throw new Error("no approval");
    const at = (i: number) => new Date(Date.now() - (list.length - i) * 60_000).toISOString();
    state.approvals.splice(0, 1, ...list.map((over, i) => ({ ...merge, createdAt: at(i), ...over }) as Approval));
    const message = state.messages.find((m) => m.id === "msg-card");
    if (message) message.meta = { ...message.meta, approvalId: list[0]?.id };
    return state;
  };
  const goal = (id: string, month: string): Partial<Approval> => ({
    id,
    tool: "goal_upsert",
    scope: "",
    title: "Painel: Goal upsert",
    detail: `panel.goal_upsert · month=${month}`,
    connector: "panel",
    params: { month },
    approveAlways: { tool: "goal_upsert", actions: [] },
  });
  const comment = (id: string): Partial<Approval> => ({
    id,
    tool: `composio_${EXECUTOR}`,
    scope: "custom:conn-composio:write",
    title: TITLE,
    detail: `${EXECUTOR} · tools=[{"tool_slug":"GITHUB_CREATE_AN_ISSUE_COMMENT"}]`,
    connector: "custom:conn-composio",
    params: {},
    approveAlways: { tool: EXECUTOR, actions: ["GITHUB_CREATE_AN_ISSUE_COMMENT"] },
  });
  const card = () => screen().getByRole("group", { name: "Pedido de aprovação" });

  test("its foot's ⋯ after Aprovar tudo and Recusar todos: one entry per kind, approving that kind alone", async () => {
    const state = several([goal("ap-g1", "2026-11"), goal("ap-g2", "2026-12"), comment("ap-c1")]);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(4);
    const foot = cardFoot(card());
    expect([...foot.querySelectorAll(":scope > button")].map((b) => b.textContent)).toEqual([
      "Aprovar tudo",
      "Recusar todos",
    ]);
    expect(foot.lastElementChild?.matches(".ap-more")).toBe(true);
    // The kind's request by name, and how many of the card's it approves now.
    expect(await cardItems(card())).toEqual([
      {
        name: "Aprovar sempre: Painel: Goal upsert",
        description: "Aprova os 2 e os próximos, com qualquer valor.",
        hint: null,
      },
      {
        name: "Aprovar sempre: Comentar numa issue (GitHub)",
        description: "Aprova este e os próximos, com qualquer valor.",
        hint: null,
      },
      { name: "Mudar quando perguntar", description: null, hint: "Só o arriscado" },
    ]);
    await pickCard(card(), "Aprovar sempre: Painel: Goal upsert");
    expect(approveCalls(state)).toEqual([[ORG_ID, "ap-g1", undefined, true]]);
    expect(state.calls.find((c) => c.method === "approvals.decideMany")?.args).toEqual([ORG_ID, ["ap-g2"], "approve"]);
    expect(state.approvals.find((a) => a.id === "ap-c1")?.status).toBe("pending");
    const toast = screen().getByRole("status");
    expect(toast.textContent).toContain("Aprovado. Ada não pede mais para isso.");
    // One left: its own buttons and ⋯ at the foot, as on a card of one.
    const lone = cardFoot(card());
    expect([...lone.querySelectorAll(":scope > button")].map((b) => b.textContent)).toEqual(["Aprovar", "Recusar"]);
    expect(lone.lastElementChild?.matches(".ap-more")).toBe(true);
    expect((await cardItems(card()))[0]).toEqual({ name: "Aprovar sempre", description: HINT, hint: null });
    await pickCard(card(), "Aprovar sempre");
    expect(approveCalls(state)).toEqual([
      [ORG_ID, "ap-g1", undefined, true],
      [ORG_ID, "ap-c1", undefined, true],
    ]);
  });

  test("none offered there: faint with why, never hidden, and it approves nothing", async () => {
    const off = { approveAlways: null, approveAlwaysOff: "level" } as const;
    const state = several([
      { ...goal("ap-g1", "2026-11"), ...off },
      { ...goal("ap-g2", "2026-12"), ...off },
    ]);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(4);
    expect((await cardItems(card()))[0]).toEqual({
      name: "Aprovar sempre",
      description: "Ada está em Sempre perguntar.",
      hint: null,
      faint: true,
    });
    await pickCard(card(), "Aprovar sempre");
    expect(approveCalls(state)).toEqual([]);
    expect(state.calls.some((c) => c.method === "approvals.decideMany")).toBe(false);
  });

  test("a kind offered to someone else is no entry here: only the ones this person may keep", async () => {
    const state = several([
      { ...goal("ap-g1", "2026-11"), approveAlwaysOff: "cover" },
      { ...goal("ap-g2", "2026-12"), approveAlwaysOff: "cover" },
      comment("ap-c1"),
    ]);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(4);
    expect((await cardItems(card())).map((e) => e.name)).toEqual([
      "Aprovar sempre: Comentar numa issue (GitHub)",
      "Mudar quando perguntar",
    ]);
  });
});

describe("Aplicativos: Aprovar sempre in an app's dialog", () => {
  const rule = (over: Partial<ApprovalRule>): ApprovalRule => ({
    id: "rule-1",
    connectionId: "srv-slack",
    server: "Slack",
    tool: "",
    toolLabel: "",
    action: "",
    createdByUserId: "u-joao",
    createdAt: new Date().toISOString(),
    ...over,
  });
  /** Ada with Slack, whose three sending and deleting actions ask, the first approved for good. */
  const page = async (state = seedState(), more: ApprovalRule[] = []) => {
    const api = createFakeApi(state);
    await giveAdaApps(api, "normal");
    state.approvalRules?.[ADA_ID]?.push(...more);
    state.calls.length = 0;
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=access`, { api });
    await settle(10);
    return state;
  };
  const slack = () => agentAppRow("Slack")?.querySelector(".ac-setrow__status")?.textContent;
  const switches = (dialog: HTMLElement) =>
    within(dialog)
      .getAllByRole("switch")
      .map((s) => [document.querySelector(`label[for="${s.id}"]`)?.textContent, s.getAttribute("aria-checked")]);
  const flip = async (dialog: HTMLElement, name: string) => {
    await click(within(dialog).getByRole("switch", { name }));
    await settle(6);
  };

  test("a switch for each action that asks: on approves it for good, off asks again, both at once", async () => {
    const state = await page();
    expect(slack()).toBe("Pergunta antes de 2 ações");
    const dialog = await openAgentApp("Slack");
    expect(switches(dialog)).toEqual([
      ["Enviar mensagem", "true"],
      ["Arquivar canal", "false"],
      ["Apagar mensagem", "false"],
    ]);
    await flip(dialog, "Arquivar canal");
    expect(state.calls.find((c) => c.method === "approvals.addRule")?.args).toEqual([
      ORG_ID,
      ADA_ID,
      { connectionId: "srv-slack", tool: "archive_channel" },
    ]);
    expect(slack()).toBe("Pergunta antes de 1 ação");
    await flip(dialog, "Apagar mensagem");
    // Nothing left to ask: the row says what runs without asking.
    expect(slack()).toBe("Roda 3 ações sem perguntar");
    await flip(dialog, "Enviar mensagem");
    expect(state.calls.some((c) => c.method === "approvals.removeRule")).toBe(true);
    expect(switches(dialog)[0]).toEqual(["Enviar mensagem", "false"]);
    // Nothing waits in the save bar: each saved on its own.
    expect(screen().queryByRole("region", { name: "Alterações não salvas" })).toBeNull();
  });

  test("a rule kept from a card is one more switch, on; turned off it is gone and a toast says so", async () => {
    const state = await page(seedState(), [
      rule({ id: "rule-gh", tool: EXECUTOR, action: "GITHUB_CREATE_AN_ISSUE_COMMENT" }),
      rule({ id: "rule-push", tool: "request_branch_push", action: "acme/app:ana/fix" }),
    ]);
    const dialog = await openAgentApp("Slack");
    expect(switches(dialog).slice(3)).toEqual([
      ["Comentar numa issue (GitHub)", "true"],
      ["enviar para ana/fix em acme/app", "true"],
    ]);
    await flip(dialog, "Comentar numa issue (GitHub)");
    expect(state.calls.find((c) => c.method === "approvals.removeRule")?.args).toEqual([ORG_ID, ADA_ID, "rule-gh"]);
    expect(document.body.textContent).toContain("Ada volta a pedir para isso.");
    expect(switches(dialog)).toHaveLength(4);
  });

  test("the commands kept for its computer are with its built-in tools", async () => {
    await page(seedState(), [
      rule({ id: "rule-cmd", connectionId: null, server: null, tool: "command", action: "gh issue create" }),
    ]);
    expect(agentAppRow("Ferramentas nativas")?.textContent).toContain("Roda 1 ação sem perguntar");
    const dialog = await openAgentApp("Ferramentas nativas");
    expect(switches(dialog)).toEqual([["gh issue create", "true"]]);
  });

  test("a switch shows on and waits, every switch with it, until the rule is saved; one refused goes back", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    await giveAdaApps(api, "normal");
    let answer: { ok: () => void; no: (e: Error) => void } | undefined;
    const addRule = api.approvals.addRule;
    api.approvals.addRule = async (...args) => {
      await new Promise<void>((ok, no) => {
        answer = { ok, no };
      });
      return addRule(...args);
    };
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=access`, { api });
    await settle(10);
    const dialog = await openAgentApp("Slack");
    const off = () =>
      within(dialog)
        .getAllByRole("switch")
        .map((s) => (s as HTMLButtonElement).disabled);
    await flip(dialog, "Arquivar canal");
    expect(switches(dialog)[1]).toEqual(["Arquivar canal", "true"]);
    expect(off()).toEqual([true, true, true]);
    await act(async () => answer?.no(new Error("refused")));
    await settle(6);
    expect(switches(dialog)[1]).toEqual(["Arquivar canal", "false"]);
    expect(off()).toEqual([false, false, false]);
    await flip(dialog, "Arquivar canal");
    await act(async () => answer?.ok());
    await settle(6);
    expect(switches(dialog)[1]).toEqual(["Arquivar canal", "true"]);
    expect(off()).toEqual([false, false, false]);
  });

  test("the rules couldn't be read: the page and the dialog say so, and nothing says what asks", async () => {
    const api = createFakeApi(seedState());
    await giveAdaApps(api, "normal");
    const rules = api.approvals.rules;
    api.approvals.rules = async () => {
      throw new ApiError(403, "forbidden", "No");
    };
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=access`, { api });
    await settle(10);
    expect(slack()).toBeUndefined();
    const retries = () => screen().getAllByRole("button", { name: "Tentar de novo" });
    expect(retries()).toHaveLength(1);
    const dialog = await openAgentApp("Slack");
    expect(within(dialog).queryByRole("switch")).toBeNull();
    api.approvals.rules = rules;
    await click(within(dialog).getByRole("button", { name: "Tentar de novo" }));
    await settle(6);
    expect(within(dialog).getAllByRole("switch")).toHaveLength(3);
    expect(slack()).toBe("Pergunta antes de 2 ações");
  });

  test("a row counts only the rules its level can use, and none at Sem acesso", async () => {
    await page();
    const dialog = await openAgentApp("Slack");
    for (const [level, status] of [
      ["Ler", undefined],
      ["Sem acesso", undefined],
    ] as const) {
      await click(within(dialog).getByRole("radio", { name: level }));
      // The row says what it was while the change waits for Salvar.
      expect(slack()).toContain("Antes:");
      await click(within(document.body).getByRole("button", { name: /^Salvar/, hidden: true }));
      await settle(8);
      expect(slack()).toBe(status);
      expect(agentAppRow("Slack")?.querySelector(".ac-setrow__value")?.textContent).toBe(level);
    }
  });

  test("an agent that always or never asks: no switch to approve, the rules kept still there to take back", async () => {
    for (const approvalsLevel of ["always", "never"] as const) {
      const state = seedState();
      const ada = state.agents.find((a) => a.id === ADA_ID);
      if (ada) ada.approvalsLevel = approvalsLevel;
      await page(state);
      // "Always" reads no rule, so all three ask; "never" asks nothing.
      expect(slack()).toBe(approvalsLevel === "always" ? "Pergunta antes de 3 ações" : undefined);
      const dialog = await openAgentApp("Slack");
      expect(switches(dialog)).toEqual([["Enviar mensagem", "true"]]);
      // What "always" asks before is named, the approved one too: its rule isn't read.
      for (const name of ["Enviar mensagem", "Arquivar canal", "Apagar mensagem"])
        expect(dialog.textContent?.includes(`${name}Pede aprovação`)).toBe(approvalsLevel === "always");
      await flip(dialog, "Enviar mensagem");
      expect(within(dialog).queryByRole("switch")).toBeNull();
      cleanup();
    }
  });

  test("a member reads it in words; the agent's owner changes it", async () => {
    const as = async (ownerUserId: string) => {
      cleanup();
      const state = seedState();
      if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
      const ada = state.agents.find((a) => a.id === ADA_ID);
      if (ada) ada.ownerUserId = ownerUserId;
      await page(state);
      return openAgentApp("Slack");
    };
    const member = await as("u-joao");
    expect(within(member).queryByRole("switch")).toBeNull();
    expect(member.textContent).toContain("Enviar mensagemAprovado sempre");
    expect(member.textContent).toContain("Arquivar canalPede aprovação");
    expect(within(await as("u-walter")).getAllByRole("switch")).toHaveLength(3);
  });
});

describe("a custom server's own tool, as Higgsfield's", () => {
  /** The seed's first request as one of a server connected by address, a tool that asks only because of its level. */
  const withImage = (state = seedState()) => {
    const first = state.approvals[0];
    if (!first) throw new Error("no approval");
    Object.assign(first, {
      tool: "higgsfield_generate_image",
      scope: "custom:conn-higgsfield:approval",
      title: "Higgsfield: Generate image",
      detail: "generate_image · prompt=Capa do episódio 12 · model=nano_banana_2",
      params: { prompt: "Capa do episódio 12", model: "nano_banana_2", resolution: "2k" },
      connector: "custom:conn-higgsfield",
      approveAlways: { tool: "generate_image", actions: [] },
    });
    return state;
  };

  test("the card says what it does in words, never the tool's code name, and offers Aprovar sempre", async () => {
    const state = withImage();
    const api = createFakeApi(state);
    // The server it goes through, by its own name on the card.
    const connected = await api.customConnectors.connect(ORG_ID, {
      serverUrl: "https://mcp.higgsfield.example/mcp",
      label: "Higgsfield",
      apiKey: "fake-key-for-tests",
      returnTo: "/",
    });
    if (connected.status !== "connected") throw new Error("not connected");
    const [first] = state.approvals;
    if (first) first.connector = `custom:${connected.server.id}`;
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(4);
    const card = screen().getByRole("group", { name: "Pedido de aprovação" });
    expect(card.querySelector(".rq__top-words")?.textContent).toBe("Gerar imagem");
    expect(card.textContent).not.toContain("generate_image");
    expect((await cardItems(card))[0]?.description).toBe(
      "Cobre Gerar imagem, de agora em diante, com qualquer valor. Também aprova os pedidos que cobre e já esperam.",
    );
    await pickCard(card, "Aprovar sempre");
    expect(approveCalls(state)).toEqual([[ORG_ID, "ap-merge", undefined, true]]);
  });
});

describe("git requests", () => {
  const branches = ["old-1", "old-2", "old-3", "old-4", "old-5", "old-6", "old-7"];
  /** The seed's first request (Ada's card in #eng) as one of the git tools. */
  const withGit = (over: Partial<Approval>, state = seedState()) => {
    const first = state.approvals[0];
    if (!first) throw new Error("no approval");
    Object.assign(first, { scope: "github:git.write", connector: "github", detail: "", ...over });
    return state;
  };
  const push = {
    tool: "request_branch_push",
    title: "Enviar para ana/fix em acme/app (24 h, sem force push)",
    params: { repo: "acme/app", branch: "ana/fix" },
    approveAlways: { tool: "request_branch_push", actions: ["acme/app:ana/fix"] },
  };
  const remove = {
    tool: "delete_branches",
    title: "Apagar 7 branches em acme/app",
    detail: branches.join("\n"),
    params: { repo: "acme/app", branches },
    approveAlways: null,
  };

  test("a push to someone's branch: one tap, and Aprovar sempre for that branch alone", async () => {
    const state = withGit(push);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(4);
    const card = screen().getByRole("group", { name: "Pedido de aprovação" });
    expect(card.textContent).toContain("Enviar para ana/fix em acme/app (24 h, sem force push)");
    expect((await cardItems(card))[0]?.description).toBe(
      "Cobre enviar para ana/fix em acme/app, de agora em diante. Também aprova os pedidos que cobre e já esperam.",
    );
    await pickCard(card, "Aprovar sempre");
    expect(approveCalls(state)).toEqual([[ORG_ID, "ap-merge", undefined, true]]);
  });

  test("deleting branches: the batch in the open request, held to approve, Always approve faint", async () => {
    const state = withGit(remove, seedState({ notifications: [asked("ap-merge")] }));
    await renderApp(`/org/${ORG_ID}/approvals?open=ap-merge`, { api: createFakeApi(state) });
    await settle(4);
    const card = opened();
    expect(card.textContent).toContain("Apagar 7 branches em acme/app");
    // The batch is in the request's details.
    await click(within(card).getByRole("button", { name: "Ver detalhes" }));
    expect(card.textContent).toContain("old-1, old-2, old-3");
    // Not offered: faint, with why (ADR 0273, addendum of 2026-12-16).
    expect((await moreItems(openMenu())).find((e) => e.name === "Aprovar sempre")?.faint).toBe(true);
    expect(within(card).getByRole("button", { name: "Aprovar exclusão: segure para confirmar" })).toBeTruthy();
  });
});
