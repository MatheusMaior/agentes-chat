import { afterEach, describe, expect, test } from "bun:test";
import type { AiAccounts, AiComputer, MachineAccount } from "@agenteschat/client";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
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
import type { FakeMachines } from "./fakes/machines";
import { shownText } from "./hint";
import { renderApp, screen, settle } from "./render";

/*
 * "Adicionar IA" (ADR 0061, addendum of 2026-12-21): the one flow, in one dialog. Which AI, its sign-in or its key,
 * then "Quem usa?" with every agent and "Selecionar todos". A sign-in is one click and one paste (the paste is the
 * sign-in's own field), with no tab left open.
 */

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};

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

const claude = (n: number, over: Partial<MachineAccount> = {}): MachineAccount => ({
  id: `acct_${n}`,
  kind: "claude_code",
  label: `Claude ${n}`,
  email: `walt${n}@example.com`,
  plan: "max",
  status: "active",
  ownerId: "u-walter",
  ownerName: "Walter",
  mine: true,
  usedBy: [],
  usage: null,
  provider: null,
  keyHint: null,
  ...over,
});

const FIRST: AiAccounts["accounts"][number] = {
  ...claude(1),
  usedBy: ["Ada", "Atlas"],
  machineId: "machine_1",
  computer: "MacBook",
  shared: true,
};

/** The sign-in tab: opened on the click, sent to Claude's page, closed by the app once the sign-in ends. */
function popup() {
  const tab = {
    closed: false,
    opener: {},
    location: {
      href: "",
      replace(url: string) {
        this.href = url;
      },
    },
    close() {
      tab.closed = true;
    },
  };
  return tab;
}

async function withTab(run: () => Promise<void>) {
  const tab = popup();
  const realOpen = window.open;
  window.open = (() => tab) as unknown as typeof window.open;
  try {
    await run();
  } finally {
    window.open = realOpen;
  }
  return tab;
}

type HandState = "no_ai" | "ready";

/** The team's right hand too, with nothing chosen for it: what it thinks with is its own to find, as `hand` says. */
function withHand(state: ReturnType<typeof seedState>, hand: HandState | undefined) {
  if (!hand) return;
  withRightHand(state, { canManage: true });
  state.aiStatus?.agents.push(
    hand === "ready" ? { agentId: LODI_ID, state: "ready" } : { agentId: LODI_ID, state: "no_ai", reason: "no_key" },
  );
}

/** Settings opened on the computer both agents are on, and Adicionar IA pressed. */
async function opened(state: ReturnType<typeof seedState>, accounts: AiAccounts["accounts"]) {
  const api = createFakeApi(state);
  const { brain } = api.agents;
  api.agents.brain = async (orgId, id, scope) =>
    id === LODI_ID
      ? fakeAgentBrain(id, { scope, workspaceAi: { brain: "model", ownerId: null, servesYou: true, key: null } })
      : brain(orgId, id, scope);
  const machines = fakeMachinesOf.get(api);
  const row = (id: string) => {
    const a = state.agents.find((x) => x.id === id);
    return { id, name: a?.name ?? "", handle: a?.handle ?? "" };
  };
  machines?.pair({ id: "machine_1", name: "MacBook", agents: [row(ADA_ID), row(ATLAS_ID)] });
  machines?.setAiAccounts({ accounts, computers: [MAC] });
  await renderApp(`/org/${ORG_ID}/settings/keys`, { api });
  await settle(6);
  await click(screen().getByRole("button", { name: "Adicionar IA" }));
  const dialog = screen().getAllByRole("dialog").at(-1) as HTMLElement;
  return { state, api, machines, dialog };
}

/** Walter opens Adicionar IA: his agents all think with his first Claude account, but the `idle` ones, with none. */
async function addAccount(idle: readonly string[] = [], hand?: HandState) {
  const state = seedState();
  for (const a of state.agents) {
    a.ownerUserId = "u-walter";
    if (!idle.includes(a.id)) a.brain = { kind: "claude_code", model: "Sonnet 5.5", account: "Claude 1" };
  }
  state.aiStatus = {
    any: true,
    apiKey: false,
    agents: state.agents.map((a) =>
      idle.includes(a.id)
        ? { agentId: a.id, state: "no_ai" as const, reason: "no_key" as const }
        : { agentId: a.id, state: "ready" as const },
    ),
  };
  withHand(state, hand);
  return opened(state, [FIRST]);
}

/** Walter's agents with no AI at all, no account and no key. */
async function firstAi(hand?: HandState) {
  const state = seedState();
  for (const a of state.agents) a.ownerUserId = "u-walter";
  state.aiStatus = {
    any: false,
    apiKey: false,
    agents: state.agents.map((a) => ({ agentId: a.id, state: "no_ai" as const, reason: "no_key" as const })),
  };
  withHand(state, hand);
  return opened(state, []);
}

/** Claude picked and signed in there, as `account`. */
async function signIn(dialog: HTMLElement, machines: FakeMachines | undefined, account: MachineAccount) {
  await click(within(dialog).getByRole("button", { name: "Claude" }));
  machines?.endLogin("login_1", { state: "done", account });
  const tab = await withTab(() => click(within(dialog).getByRole("button", { name: "Entrar com Claude" })));
  await settle(10);
  return tab;
}

/** "Quem usa?" as drawn: each agent, its line and whether it is checked. */
const who = (dialog: HTMLElement) =>
  [...dialog.querySelectorAll(".who-list .scope-row:not(.who-list__all)")].map((row) => [
    row.querySelector(".scope-row__text > :first-child")?.textContent,
    row.querySelector(".scope-row__text > .small")?.textContent,
    within(row as HTMLElement)
      .getByRole("checkbox")
      .getAttribute("aria-checked") === "true",
  ]);

const calls = (state: ReturnType<typeof seedState>, method: string) => state.calls.filter((c) => c.method === method);

describe("Adicionar IA: which AI, its sign-in or its key, then who uses it", () => {
  test("the makers one line each, a new sign-in (never the one already there), the tab closed, then who uses it", async () => {
    const { state, machines, dialog } = await addAccount();
    expect(within(dialog).getByRole("heading", { name: "Adicionar IA" })).toBeTruthy();
    expect(dialog.querySelector(".arrival-opts .ac-optrow__desc, .arrival-opts .ac-optrow__side")).toBeNull();
    await click(within(dialog).getByRole("button", { name: "Claude" }));
    // Never "Sign in again" to the one already there: this is one more. Claude takes the browser's account, said once.
    expect(within(dialog).queryByRole("button", { name: "Entrar de novo" })).toBeNull();
    expect(shownText(dialog)).toContain("Você já tem walt1@example.com aqui.");
    await click(within(dialog).getByRole("button", { name: "Voltar" }));
    const tab = await signIn(dialog, machines, claude(2));
    expect(calls(state, "machines.beginAccountLogin").map((c) => c.args)).toEqual([
      [ORG_ID, "machine_1", "claude_code"],
    ]);
    // Signed in: its tab is closed, and the same dialog asks who uses it, with nobody moved yet.
    expect(tab.closed).toBe(true);
    expect(screen().getAllByRole("dialog")).toHaveLength(1);
    expect(within(dialog).getByRole("heading", { name: "Quem usa walt2@example.com?" })).toBeTruthy();
    // Every agent already thinks: nobody starts checked, so it may stay for when another hits its limit.
    expect(who(dialog)).toEqual([
      ["Ada", "Hoje: Claude · walt1@example.com", false],
      ["Atlas", "Hoje: Claude · walt1@example.com", false],
    ]);
    expect(within(dialog).queryByRole("button", { name: "Voltar" })).toBeNull();
    await click(within(dialog).getByRole("button", { name: "Deixar de reserva" }));
    expect(screen().queryAllByRole("dialog")).toHaveLength(0);
    expect(document.body.textContent).toContain("walt2@example.com ficou de reserva.");
    expect(calls(state, "agents.applySetup").filter((c) => !(c.args[1] as { preview?: boolean }).preview)).toEqual([]);
  });

  test("Selecionar todos puts every agent on it at once, with one Desfazer", async () => {
    const { state, machines, dialog } = await addAccount();
    await signIn(dialog, machines, claude(2));
    await click(within(dialog).getByRole("checkbox", { name: /^Selecionar todos/ }));
    expect(who(dialog).map((r) => r[2])).toEqual([true, true]);
    await click(within(dialog).getByRole("button", { name: "Usar em 2 agentes" }));
    await settle(6);
    const applied = calls(state, "agents.applySetup")
      .map((c) => c.args[1] as { preview?: boolean; agentIds: string[]; setup: unknown })
      .filter((x) => !x.preview);
    expect(applied).toHaveLength(1);
    expect(applied[0]?.agentIds).toEqual([ADA_ID, ATLAS_ID]);
    // Only the account changes: each keeps its model and its effort.
    expect(applied[0]?.setup).toMatchObject({ brain: "claude_code", account: "acct_2", accountOnly: true });
    expect(screen().queryAllByRole("dialog")).toHaveLength(0);
    expect(document.body.textContent).toContain("2 agentes");
    expect(screen().getByRole("button", { name: "Desfazer" })).toBeTruthy();
  });

  test("whom they answer on the person's plan is said there, and opened to the team in place", async () => {
    const { state, machines, dialog } = await addAccount();
    await signIn(dialog, machines, claude(2));
    expect(shownText(dialog)).toContain("Com a sua assinatura, eles respondem só a você.");
    await click(within(dialog).getByRole("button", { name: "Liberar para o time" }));
    await settle(6);
    expect(calls(state, "machines.setAccountPermissions").map((c) => c.args)).toEqual([
      [ORG_ID, "acct_2", { reply: { mode: "everyone", userIds: [], roleIds: [] } }],
    ]);
    expect(shownText(dialog)).toContain("Eles respondem a quem pode falar com eles.");
    expect(within(dialog).getByRole("button", { name: "Só para mim" })).toBeTruthy();
  });

  test("the agents with no AI start checked: signing in, then one press, wakes them", async () => {
    const { state, machines, dialog } = await addAccount([ATLAS_ID]);
    await signIn(dialog, machines, claude(2));
    // Checked and first, so what the button does is in sight.
    expect(who(dialog).map((r) => [r[0], r[2]])).toEqual([
      ["Atlas", true],
      ["Ada", false],
    ]);
    await click(within(dialog).getByRole("button", { name: "Usar em 1 agente" }));
    await settle(6);
    const applied = calls(state, "agents.applySetup")
      .map((c) => c.args[1] as { preview?: boolean; agentIds: string[] })
      .filter((x) => !x.preview);
    expect(applied.map((x) => x.agentIds)).toEqual([[ATLAS_ID]]);
  });

  test("an API key: its own steps in this same dialog, Back to the choices, then who uses it", async () => {
    const { state, dialog } = await addAccount();
    await click(within(dialog).getByRole("button", { name: "Chave de API" }));
    // The same dialog, on the key's steps.
    expect(screen().getAllByRole("dialog")).toHaveLength(1);
    expect(within(dialog).getByRole("heading", { name: "Adicionar uma chave de API" })).toBeTruthy();
    expect(within(dialog).getByRole("combobox", { name: "Provedor" })).toBeTruthy();
    // Back leads to the choices, and the key again to its steps.
    await click(within(dialog).getByRole("button", { name: "Voltar" }));
    expect(within(dialog).getByRole("button", { name: "Chave de API" })).toBeTruthy();
    await click(within(dialog).getByRole("button", { name: "Chave de API" }));
    const field = within(dialog).getByPlaceholderText(/^sk-ant-/);
    await act(async () => fireEvent.change(field, { target: { value: `sk-ant-api03-${"x".repeat(40)}` } }));
    await click(within(dialog).getByRole("button", { name: "Salvar chave" }));
    await settle(10);
    expect(calls(state, "agents.addCredential")).toHaveLength(1);
    // Saved: the same last step as an account's, and nobody's AI moved without being asked.
    expect(within(dialog).getByRole("heading", { name: /^Quem usa / })).toBeTruthy();
    expect(who(dialog).map((r) => r[0])).toEqual(["Ada", "Atlas"]);
    expect(within(dialog).queryByRole("button", { name: "Voltar" })).toBeNull();
    expect(calls(state, "agents.setBrain")).toHaveLength(0);
  });

  test("a key its provider refuses: a screen that says why and where to fix it, then Try again on an empty field", async () => {
    const { state, dialog } = await addAccount();
    state.keyRefusal = "provider_key_no_credit";
    state.keyRefusalParams = { provider: "Claude", said: "credit balance is too low" };
    const before = state.credentials.length;
    await click(within(dialog).getByRole("button", { name: "Chave de API" }));
    await act(async () =>
      fireEvent.change(within(dialog).getByPlaceholderText(/^sk-ant-/), {
        target: { value: `sk-ant-api03-${"x".repeat(40)}` },
      }),
    );
    await click(within(dialog).getByRole("button", { name: "Salvar chave" }));
    await settle(6);
    expect(within(dialog).getByRole("heading", { name: "A chave não funcionou" })).toBeTruthy();
    const why = within(dialog).getByRole("alert");
    expect(why.textContent).toContain("Claude diz que esta chave está sem crédito.");
    expect(why.textContent).toContain("Claude disse: credit balance is too low");
    expect(within(why).getByRole("link", { name: "Abrir platform.claude.com" }).getAttribute("href")).toBe(
      "https://platform.claude.com/settings/billing",
    );
    // The night stays, its trail broken: nothing was kept, and no way back past it but trying again.
    expect(dialog.querySelector('.team-scene__trail[data-state="failed"]')).not.toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Voltar" })).toBeNull();
    expect(state.credentials).toHaveLength(before);
    await click(within(dialog).getByRole("button", { name: "Tentar de novo" }));
    expect(within(dialog).getByRole("heading", { name: "Adicionar uma chave de API" })).toBeTruthy();
    expect((within(dialog).getByPlaceholderText(/^sk-ant-/) as HTMLInputElement).value).toBe("");
    expect(within(dialog).getByRole("combobox", { name: "Provedor" }).textContent).toBe("Claude");
  });

  test("with no AI at all, the same flow: every agent checked, and its button wakes the team", async () => {
    const { machines, dialog } = await firstAi();
    expect(within(dialog).getByRole("heading", { name: "Adicionar IA" })).toBeTruthy();
    await signIn(dialog, machines, claude(1));
    expect(within(dialog).getByRole("heading", { name: "Quem usa walt1@example.com?" })).toBeTruthy();
    expect(who(dialog).map((r) => r[2])).toEqual([true, true]);
    expect(within(dialog).getByRole("button", { name: "Usar em 2 agentes" })).toBeTruthy();
  });

  test("the right hand starts checked with them, whether its status is from before the sign-in or after", async () => {
    // With nothing chosen for it, it thinks by itself with the only plan there is: signed in, the server calls it ready.
    for (const hand of ["no_ai", "ready"] as const) {
      const { state, machines, dialog } = await firstAi(hand);
      await signIn(dialog, machines, claude(1));
      expect(who(dialog).map((r) => [r[0], r[2]])).toEqual([
        ["Ada", true],
        ["Atlas", true],
        ["Lodi", true],
      ]);
      await click(within(dialog).getByRole("button", { name: "Usar em 3 agentes" }));
      await settle(6);
      expect(calls(state, "agents.setBrain").map((c) => c.args)).toEqual([
        [ORG_ID, LODI_ID, { scope: "mine", brain: "claude_code", account: "acct_1" }],
      ]);
      cleanup();
    }
  });

  test("the right hand that thinks with another plan by itself stays there: one more starts with nobody", async () => {
    const { machines, dialog } = await addAccount([], "ready");
    await signIn(dialog, machines, claude(2));
    expect(who(dialog).map((r) => [r[0], r[2]])).toEqual([
      ["Ada", false],
      ["Atlas", false],
      ["Lodi", false],
    ]);
  });

  test("until the list is here its button says no number", async () => {
    const { api, machines, dialog } = await firstAi("no_ai");
    const ask = api.agents.applySetup;
    let answer = () => {};
    const waits = new Promise<void>((done) => {
      answer = done;
    });
    api.agents.applySetup = async (...args) => {
      await waits;
      return ask(...args);
    };
    await signIn(dialog, machines, claude(1));
    expect(within(dialog).getByRole("heading", { name: "Quem usa walt1@example.com?" })).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: /^Usar em/ })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Salvar" }).hasAttribute("disabled")).toBe(true);
    await act(async () => answer());
    await settle(10);
    expect(within(dialog).getByRole("button", { name: "Usar em 3 agentes" })).toBeTruthy();
  });
});
