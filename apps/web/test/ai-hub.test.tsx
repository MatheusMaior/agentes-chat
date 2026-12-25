import { afterEach, describe, expect, test } from "bun:test";
import { type AiAccounts, type AiComputer, ApiError, type PlanUsage } from "@agenteschat/client";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { aiRows, rowSub, rowTitle, rowUses } from "./ai-rows";
import {
  ADA_ID,
  ATLAS_ID,
  createFakeApi,
  fakeAgentBrain,
  fakeMachinesOf,
  LODI_ID,
  ORG_ID,
  seedState,
  withRightHand,
} from "./fake-api";
import { usageTab } from "./plan-rows";
import { renderApp, screen, settle } from "./render";

/*
 * IA e uso (ADR 0061, addendum of 2026-12-21): Contas lists every AI with who uses it on its button, which opens
 * "Quem usa?"; what needs a press is on its own row; Agentes is the same from the agents' side, several at once.
 */

afterEach(() => cleanup());

const click = async (el: Element | null | undefined) => {
  await act(async () => fireEvent.click(el as Element));
  await settle(6);
};
const button = (inside: HTMLElement, name: string | RegExp) => within(inside).getByRole("button", { name });
const calls = (state: ReturnType<typeof seedState>, method: string) => state.calls.filter((c) => c.method === method);
/** The setups sent to stay, never a preview. */
const applied = (state: ReturnType<typeof seedState>) =>
  calls(state, "agents.applySetup")
    .map((c) => c.args[1] as { preview?: boolean; agentIds: string[]; setup: Record<string, unknown> })
    .filter((x) => !x.preview);

const MAC: AiComputer = {
  machineId: "machine_1",
  name: "MacBook",
  online: true,
  mine: true,
  canAdd: true,
  keys: true,
  brains: { claude_code: true, codex: true },
  shares: { claude_code: true, codex: true, key: true },
};
const usage = (usedPercent: number): PlanUsage => ({
  windows: [{ kind: "five_hour", usedPercent, resetsAt: "2099-01-01T15:40:00.000Z" }],
  source: "probe",
  at: new Date().toISOString(),
});
type Account = AiAccounts["accounts"][number];
const WORK: Account = {
  id: "acct_work",
  kind: "claude_code",
  label: "Trabalho",
  email: "walt@example.com",
  plan: "max",
  status: "active",
  ownerId: "u-walter",
  ownerName: "Walter",
  mine: true,
  usage: usage(40),
  provider: null,
  keyHint: null,
  machineId: "machine_1",
  computer: "MacBook",
  shared: true,
  usedBy: ["Ada", "Atlas"],
};
const HOME: Account = {
  ...WORK,
  id: "acct_home",
  label: "Pessoal",
  email: "w@example.com",
  usage: usage(10),
  usedBy: [],
};

/** Walter's Ada and Atlas think with "Trabalho" but the `idle` ones, with no AI; "Pessoal" is there too. */
async function hub({
  accounts = [WORK, HOME],
  idle = [],
  hand = false,
  member = false,
  bare = false,
  keyed = [],
  free = false,
  tab,
}: {
  accounts?: Account[];
  idle?: string[];
  /** The team's right hand too: the accounts its AIs are, the viewer's own and the workspace's (`kept` to its owner). */
  hand?: boolean | { mine?: string; workspace?: string; kept?: true };
  /** Who reads and talks, and manages no key. */
  member?: boolean;
  /** With no API key and no computer's own sign-in either. */
  bare?: boolean;
  /** The agents that hold the API key too, as the server lists them on it. */
  keyed?: string[];
  /** The Mac runs OpenCode, whose free models no agent uses yet. */
  free?: boolean;
  tab?: "agents";
} = {}) {
  const state = hand ? withRightHand(seedState(), { canManage: true }) : seedState();
  if (bare) state.credentials = [];
  const held = state.agents.filter((a) => keyed.includes(a.name)).map(({ id, name }) => ({ id, name }));
  if (held.length > 0) state.credentials = state.credentials.map((c) => ({ ...c, usedBy: held }));
  if (member) for (const org of state.me?.organizations ?? []) org.permissions = ["read", "post", "talk_to_agents"];
  const waits = new Set(idle);
  for (const a of state.agents) {
    if (a.id === LODI_ID) continue;
    a.ownerUserId = "u-walter";
    if (!waits.has(a.id)) a.brain = { kind: "claude_code", model: "Sonnet 5.5", account: "Trabalho" };
  }
  state.aiStatus = {
    any: true,
    apiKey: !bare,
    agents: state.agents.map((a) =>
      waits.has(a.id)
        ? { agentId: a.id, state: "no_ai" as const, reason: "no_key" as const }
        : { agentId: a.id, state: "ready" as const },
    ),
  };
  const api = createFakeApi(state);
  const machines = fakeMachinesOf.get(api);
  machines?.pair({
    id: "machine_1",
    name: "MacBook",
    agents: state.agents.filter((a) => a.id !== LODI_ID).map((a) => ({ id: a.id, name: a.name, handle: a.handle })),
  });
  machines?.setAiAccounts({
    accounts,
    computers: [free ? { ...MAC, brains: { ...MAC.brains, opencode: true } } : MAC],
  });
  // What each thinks with, as its own view says it: what Desfazer puts back.
  for (const a of accounts)
    for (const name of a.usedBy) {
      const id = state.agents.find((x) => x.name === name)?.id ?? "";
      await api.agents.setBrain(ORG_ID, id, { brain: "claude_code", account: a.id });
    }
  if (typeof hand === "object") {
    const { brain } = api.agents;
    api.agents.brain = async (orgId, id, scope = "mine") => {
      if (id !== LODI_ID) return brain(orgId, id, scope);
      const account = hand[scope] ?? null;
      const key = bare ? null : { provider: "anthropic", label: "Claude da Acme" };
      const workspaceAi =
        hand.workspace || hand.kept
          ? { brain: "claude_code" as const, ownerId: "u-walter", servesYou: !hand.kept }
          : { brain: "model" as const, ownerId: null, servesYou: true, key };
      return fakeAgentBrain(id, { scope, brain: account ? "claude_code" : "model", account, workspaceAi });
    };
  }
  if (bare) {
    const { planUsage } = api.orgs;
    api.orgs.planUsage = async (orgId) => ({ ...(await planUsage(orgId)), accounts: [] });
  }
  state.calls.length = 0;
  const { router } = await renderApp(`/org/${ORG_ID}/settings/usage${tab ? `?tab=${tab}` : ""}`, { api });
  await settle(8);
  return { state, api, router };
}

const row = (name: string) => aiRows().find((r) => rowTitle(r) === name);
const dialog = () => screen().getAllByRole("dialog").at(-1) as HTMLElement;
/** "Quem usa?" as drawn: each agent, its line and whether it is checked. */
const who = (box: HTMLElement) =>
  [...box.querySelectorAll<HTMLElement>(".who-list .scope-row:not(.who-list__all)")].map((r) => [
    r.querySelector(".scope-row__text > :first-child")?.textContent,
    r.querySelector(".scope-row__text > .small")?.textContent,
    within(r).getByRole("checkbox").getAttribute("aria-checked") === "true",
  ]);
const check = (box: HTMLElement, name: RegExp) => click(within(box).getByRole("checkbox", { name }));

describe("Contas: who uses each AI is its row's button", () => {
  test("an account nobody uses says Adicionar agentes; Selecionar todos moves everyone to it, each keeping how it thinks", async () => {
    const { state } = await hub();
    expect(rowUses(row("Trabalho")).textContent).toContain("2 agentes");
    expect(rowUses(row("Pessoal")).textContent).toBe("Adicionar agentes");
    await click(rowUses(row("Pessoal")));
    const box = dialog();
    expect(within(box).getByRole("heading", { name: "Quem usa Pessoal?" })).toBeTruthy();
    expect(who(box)).toEqual([
      ["Ada", "Hoje: Claude · Trabalho", false],
      ["Atlas", "Hoje: Claude · Trabalho", false],
    ]);
    // Nothing changed: nothing to save.
    expect(button(box, "Salvar").hasAttribute("disabled")).toBe(true);
    await check(box, /^Selecionar todos/);
    expect(box.querySelector(".who-list__count")?.textContent).toBe("2 de 2");
    await click(button(box, "Usar em 2 agentes"));
    expect(applied(state).map((x) => [x.agentIds, x.setup.account, x.setup.accountOnly])).toEqual([
      [[ADA_ID, ATLAS_ID], "acct_home", true],
    ]);
    expect(screen().queryAllByRole("dialog")).toHaveLength(0);
    expect(rowUses(row("Pessoal")).textContent).toContain("2 agentes");
    expect(rowUses(row("Trabalho")).textContent).toBe("Adicionar agentes");
    // One Desfazer puts both back.
    await click(screen().getByRole("button", { name: "Desfazer" }));
    expect(rowUses(row("Trabalho")).textContent).toContain("2 agentes");
  });

  test("its name and its state open the same detail: the row is one press", async () => {
    await hub();
    const name = within(row("Trabalho") as HTMLElement).getByRole("button", {
      name: /^Trabalho Max 5 horas 40% usado/,
    });
    await click(name);
    expect(within(dialog()).getByRole("heading", { name: /Trabalho/ })).toBeTruthy();
    await click(button(dialog(), "Fechar"));
    expect(screen().queryAllByRole("dialog")).toHaveLength(0);
    await click(row("Trabalho")?.querySelector(".ai-row__state [title]"));
    expect(within(dialog()).getByRole("heading", { name: /Trabalho/ })).toBeTruthy();
  });

  test("taking one off says where it goes before it is saved", async () => {
    const { state } = await hub();
    await click(rowUses(row("Trabalho")));
    const box = dialog();
    expect(who(box).map((r) => r[1])).toEqual([undefined, undefined]);
    await check(box, /^Ada/);
    expect(who(box)[0]).toEqual(["Ada", "Passa para Pessoal", false]);
    await click(button(box, "Salvar 1 mudança"));
    expect(calls(state, "machines.releaseAccountAgents").map((c) => c.args)).toEqual([[ORG_ID, "acct_work", [ADA_ID]]]);
    expect(applied(state)).toEqual([]);
    expect(rowUses(row("Trabalho")).textContent).toContain("1 agente");
  });

  test("an API key is on the same list, with the same question", async () => {
    const { state } = await hub();
    const key = row("Claude da Acme");
    await click(rowUses(key));
    const box = dialog();
    expect(within(box).getByRole("heading", { name: "Quem usa Claude da Acme?" })).toBeTruthy();
    await check(box, /^Atlas/);
    expect(rowUses(key)?.textContent).toBe("Adicionar agentes");
    state.credentials = state.credentials.map((c) => ({ ...c, usedBy: [{ id: ATLAS_ID, name: "Atlas" }] }));
    for (const a of state.agents) if (a.id === ATLAS_ID) a.brain = { kind: "model", model: null };
    await click(button(box, "Usar em 1 agente"));
    expect(applied(state).map((x) => [x.agentIds, x.setup.brain])).toEqual([[[ATLAS_ID], "model"]]);
    // Its row says so at once: a key's agents come with the keys, not with the accounts.
    expect(rowUses(row("Claude da Acme"))?.textContent).toBe("1 agente");
    // One agent alone is said by its name.
    expect(screen().getByText("Atlas agora pensa com Claude da Acme.")).toBeTruthy();
  });

  test("an agent moved from a key to a plan is off the key, and the list can bring it back", async () => {
    const { state } = await hub({ keyed: ["Ada", "Atlas"] });
    const key = () => row("Claude da Acme");
    // Both still hold it, for when the plan ends: it is the plan they think with.
    expect(rowUses(key())?.textContent).toBe("Adicionar agentes");
    expect(rowUses(row("Trabalho")).textContent).toContain("2 agentes");
    const more = within(key() as HTMLElement).getByRole("button", { name: "Ações de Claude da Acme" });
    await act(async () => fireEvent.pointerDown(more, { button: 0, pointerType: "mouse" }));
    await click(screen().getByRole("menuitem", { name: "Desconectar" }));
    expect(dialog().textContent).toContain("Nenhum agente pensa com ela.");
    await click(button(dialog(), "Cancelar"));
    await click(rowUses(key()));
    const box = dialog();
    expect(who(box)).toEqual([
      ["Ada", "Hoje: Claude · Trabalho", false],
      ["Atlas", "Hoje: Claude · Trabalho", false],
    ]);
    await check(box, /^Atlas/);
    await click(button(box, "Usar em 1 agente"));
    expect(applied(state).map((x) => [x.agentIds, x.setup.brain])).toEqual([[[ATLAS_ID], "model"]]);
  });

  test("Conectar uma IA is on the page once: in the empty state with no AI at all, else on the header, a key alone too", async () => {
    const adds = () => screen().getAllByRole("button", { name: "Conectar uma IA" });
    const invite = () => screen().queryByText("Use o plano de IA que você já paga");
    await hub({ accounts: [] });
    expect(adds().map((b) => b.closest(".settings__head-acts") !== null)).toEqual([true]);
    expect(invite()).toBeNull();
    expect(aiRows().map(rowTitle)).toContain("Claude da Acme");
    cleanup();
    await hub({ accounts: [], bare: true });
    expect(adds().map((b) => b.closest(".ac-empty") !== null)).toEqual([true]);
    expect(invite()).not.toBeNull();
    expect(aiRows()).toEqual([]);
  });

  test("Começar grátis asks for no key: the free models go straight to who uses them, all in one press", async () => {
    const { state } = await hub({ free: true });
    await click(button(document.body, "Conectar uma IA"));
    await click(button(dialog(), "Começar grátis com o OpenCode"));
    expect(within(dialog()).queryByText("Cole a chave aqui")).toBeNull();
    await click(button(dialog(), "Modelos grátis do OpenCode"));
    expect(within(dialog()).getByRole("heading", { name: "Quem usa os modelos grátis do OpenCode?" })).toBeTruthy();
    // Nobody's subscription; and nothing was added yet, so there is nothing to keep with nobody on it.
    expect(dialog().textContent).toContain("Com esta IA, cada um responde só ao próprio dono.");
    expect(dialog().textContent).not.toContain("assinatura");
    expect(button(dialog(), "Salvar").hasAttribute("disabled")).toBe(true);
    // Back is the choice again, where a key still is.
    await click(button(dialog(), "Voltar"));
    await click(button(dialog(), "Adicionar chave do OpenCode"));
    expect(within(dialog()).getByText("Cole a chave aqui")).toBeTruthy();
    await click(button(dialog(), "Modelos grátis do OpenCode"));
    await check(dialog(), /^Selecionar todos/);
    await click(button(dialog(), "Usar em 2 agentes"));
    expect(applied(state).map((x) => [x.agentIds, x.setup.brain, x.setup.account, x.setup.machineId])).toEqual([
      [[ADA_ID, ATLAS_ID], "opencode", null, "machine_1"],
    ]);
    expect(screen().getByText("2 agentes agora pensam com os modelos grátis do OpenCode.")).toBeTruthy();
    expect(screen().queryAllByRole("dialog")).toHaveLength(0);
  });

  test("who doesn't manage the keys sees which there are, with nothing to press on them", async () => {
    await hub({ member: true });
    const key = row("Claude da Acme") as HTMLElement;
    expect(rowSub(key)).toStartWith("Chave de API · Padrão do workspace");
    expect(key.querySelector("button")).toBeNull();
  });

  test("the team's right hand on an account is each person's own choice, saved for them alone", async () => {
    const { state } = await hub({ hand: true });
    await click(rowUses(row("Pessoal")));
    const box = dialog();
    expect(who(box).find((r) => r[0] === "Lodi")?.[1]).toBe("Só na sua conversa");
    await check(box, /^Lodi/);
    await click(button(box, "Usar em 1 agente"));
    expect(applied(state)).toEqual([]);
    expect(calls(state, "agents.setBrain").map((c) => c.args)).toEqual([
      [ORG_ID, LODI_ID, { scope: "mine", brain: "claude_code", account: "acct_home" }],
    ]);
  });

  test("the right hand on an account its viewer chose for it: theirs to take off, not someone else's choice", async () => {
    // The server lists it on an account for anyone's own choice alike.
    const on = [WORK, { ...HOME, usedBy: ["Lodi"] }];
    const { state } = await hub({ accounts: on, hand: { mine: "acct_home" } });
    await click(rowUses(row("Pessoal")));
    let box = dialog();
    expect(who(box)[0]).toEqual(["Lodi", "Só na sua conversa", true]);
    await check(box, /^Lodi/);
    await click(button(box, "Salvar 1 mudança"));
    expect(calls(state, "agents.setBrain").map((c) => c.args)).toEqual([
      [ORG_ID, LODI_ID, { scope: "mine", brain: "model" }],
    ]);
    expect(calls(state, "machines.releaseAccountAgents")).toEqual([]);
    cleanup();

    await hub({ accounts: on, hand: {} });
    await click(rowUses(row("Pessoal")));
    box = dialog();
    expect(who(box).find((r) => r[0] === "Lodi")).toEqual(["Lodi", "Só na sua conversa", false]);
    expect(within(box).getByRole("checkbox", { name: /^Lodi/ }).hasAttribute("disabled")).toBe(false);
  });

  test("the right hand taken off an account says what is left for it, and stays on the only AI there is", async () => {
    const mine = { mine: "acct_home" };
    const home = { ...HOME, usedBy: ["Lodi"] };
    const line = async (o: Parameters<typeof hub>[0]) => {
      await hub({ hand: mine, ...o });
      await click(rowUses(row("Pessoal")));
      const lodi = within(dialog()).getByRole("checkbox", { name: /^Lodi/ });
      const free = !lodi.hasAttribute("disabled");
      if (free) await click(lodi);
      const said = [free, who(dialog())[0]?.[1]];
      cleanup();
      return said;
    };
    expect(await line({ accounts: [WORK, home] })).toEqual([true, "Passa para a chave de API"]);
    expect(await line({ accounts: [WORK, home], bare: true })).toEqual([true, "Sua IA"]);
    expect(await line({ accounts: [home], bare: true })).toEqual([false, "Não há outra IA para usar"]);
    // The workspace's plan answers only its owner: for anyone else it is no AI.
    const kept = { hand: { ...mine, kept: true as const }, bare: true };
    expect(await line({ accounts: [WORK, home], ...kept })).toEqual([true, "Sua IA"]);
    expect(await line({ accounts: [home], ...kept })).toEqual([false, "Não há outra IA para usar"]);
  });

  test("a change the server refuses for the right hand says why", async () => {
    const { api } = await hub({ accounts: [WORK, { ...HOME, usedBy: ["Lodi"] }], hand: { mine: "acct_home" } });
    api.agents.setBrain = async () => {
      throw new ApiError(409, "brain.workspace_no_ai", "no AI");
    };
    await click(rowUses(row("Pessoal")));
    await check(dialog(), /^Lodi/);
    await click(button(dialog(), "Salvar 1 mudança"));
    expect(screen().getByText(/^A IA do workspace ainda não consegue te responder/)).toBeTruthy();
  });

  test("the workspace's AI for the right hand on an account: for whoever has none, taken off as any agent's", async () => {
    const on = [WORK, { ...HOME, usedBy: ["Lodi"] }];
    const { state } = await hub({ accounts: on, hand: { workspace: "acct_home" } });
    await click(rowUses(row("Pessoal")));
    let box = dialog();
    expect(who(box)[0]).toEqual(["Lodi", "Para quem não tem a própria IA", true]);
    await check(box, /^Lodi/);
    expect(who(box)[0]).toEqual(["Lodi", "Passa para Trabalho", false]);
    await click(button(box, "Salvar 1 mudança"));
    expect(calls(state, "machines.releaseAccountAgents").map((c) => c.args)).toEqual([
      [ORG_ID, "acct_home", [LODI_ID]],
    ]);
    expect(calls(state, "agents.setBrain")).toEqual([]);
    cleanup();

    // The viewer's own choice too: off means off, for both.
    const both = await hub({ accounts: on, hand: { workspace: "acct_home", mine: "acct_home" } });
    await click(rowUses(row("Pessoal")));
    box = dialog();
    expect(who(box)[0]).toEqual(["Lodi", undefined, true]);
    await check(box, /^Lodi/);
    await click(button(box, "Salvar 1 mudança"));
    expect(calls(both.state, "machines.releaseAccountAgents")).toHaveLength(1);
    expect(calls(both.state, "agents.setBrain").map((c) => c.args[2])).toEqual([{ scope: "mine", brain: "model" }]);
    expect(screen().getByText("1 agente mudou.")).toBeTruthy();
  });

  test("the agents with no AI are a row of their own, and Escolher uma IA gives them one that is here", async () => {
    await hub({ accounts: [{ ...WORK, usedBy: ["Ada"] }, HOME], idle: [ATLAS_ID] });
    const idle = row("Sem IA") as HTMLElement;
    expect(idle.textContent).toContain("Atlas");
    await click(button(idle, "Escolher uma IA"));
    expect(within(dialog()).getByRole("combobox", { name: "Conta" })).toBeTruthy();
  });

  test("an account disconnected: the agents it leaves with no AI are on that row at once", async () => {
    const { state } = await hub({ accounts: [WORK] });
    expect(row("Sem IA")).toBeUndefined();
    await click(within(row("Trabalho") as HTMLElement).getByRole("button", { name: /^Trabalho Max/ }));
    const more = button(dialog(), "Mais sobre Trabalho");
    await act(async () => fireEvent.pointerDown(more, { button: 0, pointerType: "mouse" }));
    await click(screen().getByRole("menuitem", { name: "Desconectar" }));
    const left = state.agents.map((a) => ({ agentId: a.id, state: "no_ai" as const, reason: "no_key" as const }));
    state.aiStatus = { any: false, agents: left };
    await click(button(dialog(), "Desconectar"));
    expect(row("Trabalho")).toBeUndefined();
    expect(row("Sem IA")?.textContent).toContain("Ada e Atlas");
  });
});

test("the tab is in the address: a reload stays on it, and a link to the page opens its own", async () => {
  const { router } = await hub();
  const shown = () => screen().getByRole("tab", { selected: true }).textContent;
  expect(shown()).toBe("Contas");
  await usageTab();
  expect([shown(), router.state.location.search.tab]).toEqual(["Consumo", "usage"]);
  // A notice about the accounts, opened while Consumo is in view.
  await act(async () => {
    await router.navigate({
      to: "/org/$orgId/settings/$section",
      params: { orgId: ORG_ID, section: "usage" },
      search: { tab: "accounts" },
    });
  });
  await settle(6);
  expect(shown()).toBe("Contas");
});

describe("what needs a press on an account its agents use is on its own row", () => {
  test("signed out: the way back in, in the one dialog", async () => {
    const { state } = await hub({ accounts: [{ ...WORK, status: "signed_out" }, HOME] });
    const line = row("Trabalho") as HTMLElement;
    expect(line.textContent).toContain("Sessão encerrada");
    expect(line.querySelector(".ai-uses")).toBeNull();
    await click(button(line, "Entrar de novo"));
    expect(dialog().classList.contains("arrival")).toBe(true);
    expect(calls(state, "machines.beginAccountLogin")).toEqual([]);
  });

  test("at its limit: its agents move to the one with the most room, already checked", async () => {
    const { state } = await hub({ accounts: [{ ...WORK, usage: usage(100) }, HOME] });
    const move = button(row("Trabalho") as HTMLElement, "Passar 2 agentes para Pessoal");
    expect(move.textContent).toBe("Passar 2 agentes");
    await click(move);
    const box = dialog();
    expect(within(box).getByRole("heading", { name: "Quem usa Pessoal?" })).toBeTruthy();
    expect(who(box).map((r) => r[2])).toEqual([true, true]);
    await click(button(box, "Usar em 2 agentes"));
    expect(applied(state).map((x) => x.setup.account)).toEqual(["acct_home"]);
    expect(screen().queryByRole("button", { name: /^Passar \d/ })).toBeNull();
  });

  test("at its limit with nowhere to go: said, with no way that leads nowhere", async () => {
    await hub({ accounts: [{ ...WORK, usage: usage(100) }] });
    expect(rowUses(row("Trabalho"))).toBeTruthy();
    expect(screen().queryByRole("button", { name: /^Passar \d/ })).toBeNull();
  });
});

describe("Agentes: each agent's AI, several at once", () => {
  const list = () => screen().getByRole("region", { name: "Agentes" });

  test("Selecionar todos, then Mudar IA for all of them: one AI, one Desfazer", async () => {
    const { state } = await hub({ tab: "agents" });
    expect(button(list(), "Mudar a IA de Ada, hoje Trabalho").textContent).toBe("Trabalho");
    await check(list(), /^Selecionar todos/);
    const bar = screen().getByRole("toolbar", { name: "Agentes selecionados" });
    expect(bar.textContent).toContain("2 agentes");
    await click(button(bar, "Mudar IA"));
    const box = dialog();
    expect(box.textContent).toContain("Ada e Atlas");
    const conta = within(box).getByRole("combobox", { name: "Conta" });
    conta.focus();
    await act(async () => fireEvent.keyDown(conta, { key: "Enter" }));
    await settle(3);
    await click(screen().getByRole("option", { name: /^Pessoal/ }));
    await click(button(box, /^Usar em 2 agentes|^Aplicar/));
    expect(applied(state).map((x) => [x.agentIds, x.setup.account])).toEqual([[[ADA_ID, ATLAS_ID], "acct_home"]]);
    expect(button(list(), "Mudar a IA de Ada, hoje Pessoal")).toBeTruthy();
  });

  test("until the computers' lists are here, Modelo says it is loading, never a model's id", async () => {
    const { api } = await hub({ tab: "agents" });
    let answer = () => {};
    const { brainMachines } = api.agents;
    api.agents.brainMachines = (orgId) =>
      new Promise((resolve) => {
        answer = () => resolve(brainMachines(orgId));
      });
    await check(list(), /^Selecionar todos/);
    await click(button(screen().getByRole("toolbar", { name: "Agentes selecionados" }), "Mudar IA"));
    const model = () => within(dialog()).getByRole("combobox", { name: "Modelo" });
    expect(model().textContent).toBe("Carregando…");
    answer();
    await settle(6);
    expect(model().textContent).not.toBe("Carregando…");
  });

  test("an agent's name checks it, as its box does", async () => {
    await hub({ tab: "agents" });
    const box = () => within(list()).getByRole("checkbox", { name: /Ada/ });
    expect(box().getAttribute("aria-checked")).toBe("false");
    await click(within(list()).getByText("Ada"));
    expect(box().getAttribute("aria-checked")).toBe("true");
    expect(screen().getByRole("toolbar", { name: "Agentes selecionados" }).textContent).toContain("1 agente");
  });

  test("one agent's AI is a button on its row; the right hand's is the viewer's own", async () => {
    await hub({ tab: "agents", hand: { mine: "acct_home" } });
    expect(button(list(), "Mudar a IA de Lodi, hoje Pessoal").textContent).toBe("Pessoal");
    expect(row("Lodi")?.textContent).toContain("Só na sua conversa");
    // No check for it: it thinks with each person's own AI.
    expect(within(list()).queryAllByRole("checkbox", { name: /Lodi/ })[0]?.hasAttribute("disabled")).toBe(true);
    await click(button(list(), /^Mudar a IA de Ada/));
    expect(dialog().textContent).toContain("Ada");
    expect(within(dialog()).getByRole("combobox", { name: "Conta" })).toBeTruthy();
  });
});
