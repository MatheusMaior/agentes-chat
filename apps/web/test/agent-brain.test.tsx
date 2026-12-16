import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { Agent, AgentBrain, BrowserUnavailableReason, Machine, MachineAccount } from "@agenteschat/client";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { type BrainChoice, changedKeys, type Saved, sameBrain } from "@/lib/agent-edit";
import {
  ADA_ID,
  createFakeApi,
  type FakeState,
  fakeAgentBrain,
  fakeBrowserOf,
  fakeMachinesOf,
  ORG_ID,
  seedState,
} from "./fake-api";
import { renderApp, screen, settle } from "./render";

// Quem pensa's dialog is tested by screen in agent-brain-dialog, -accounts and -models (ADR 0032 addendum
// 2026-11-10); what stays here is the overview's Como trabalha, its rows, and the other two dialogs.

afterEach(() => {
  cleanup();
  setSystemTime();
});

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(2);
};

async function open(state = seedState(), api = createFakeApi(state)) {
  const { services } = await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}`, { api });
  await settle(8);
  return { state, api, services };
}
/** The overview's "Como trabalha": when it asks, who thinks, its computer, where it works, the browser. */
const sentence = () => screen().getByRole("region", { name: "Como trabalha" });
/** A row of it by the start of its title. */
const rowOf = (title: string) =>
  [...sentence().querySelectorAll(".ac-setrow")].find((r) =>
    r.querySelector(".ac-setrow__title")?.textContent?.startsWith(title),
  ) as HTMLElement | undefined;
/**
 * Who thinks: the plan that pays in the title, the model (picked there, or read), its effort and speed, and the
 * account it thinks with, whose row opens Quem pensa.
 */
const brainRows = () => {
  const brain = rowOf("Pensa com");
  const effort = rowOf("Esforço");
  const account = rowOf("Conta");
  return {
    label: brain?.querySelector(".ac-setrow__title")?.textContent,
    model: (brain?.querySelector("[role='combobox']") ?? brain?.querySelector(".ac-setrow__value"))?.textContent,
    status: brain?.querySelector(".ac-setrow__status")?.textContent,
    effort: effort?.querySelector("[role='combobox']")?.textContent,
    account: account?.querySelector(".ac-setrow__value")?.textContent,
  };
};
const dialog = async (row: RegExp, title: string) => {
  await click(within(sentence()).getByRole("button", { name: row }));
  return screen().getByRole("dialog", { name: title });
};
/** A connected MacBook with Claude Code and Codex; its browser as given. */
const pairMac = (api: ReturnType<typeof createFakeApi>, browser: boolean) =>
  fakeMachinesOf.get(api)?.pair({
    id: "machine_1",
    name: "MacBook",
    os: "darwin",
    access: { folders: [], tools: { claude: true, codex: true, commands: true, browser } },
    browser: { available: browser, version: browser ? "1" : null, chrome: null, reason: null },
  });

describe("Como trabalha on the overview", () => {
  test("who thinks, where it works and the browser, as rows; each opens its dialog", async () => {
    await open();
    // On the API: its model picked right there, the key it thinks with on the account's row.
    expect(brainRows()).toEqual({
      label: "Pensa com",
      model: "Claude Sonnet 5.5",
      status: undefined,
      effort: "Padrão do modelo",
      account: "Claude da Acme",
    });
    // The model's maker beside the title.
    expect(rowOf("Pensa com")?.querySelector(".ac-setrow__lead .ac-brand")).toBeTruthy();
    // "Trabalha no" with no computer too: the computer's own row above it is the one named "Computador".
    expect(sentence().textContent).toContain("Trabalha noNenhum computador");
    expect(sentence().textContent).toContain("Navegadornão navega em sites");
    expect(sentence().textContent?.indexOf("Pensa com")).toBeLessThan(
      sentence().textContent?.indexOf("Trabalha no") ?? 0,
    );
    for (const [row, title] of [
      [/^Conta/, /^Quem pensa/],
      [/^Trabalha no/, "Onde a Ada trabalha?"],
      [/^Navegador/, "A Ada pode navegar em sites?"],
    ] as const) {
      await click(within(sentence()).getByRole("button", { name: row }));
      expect(screen().getByRole("dialog", { name: title })).toBeTruthy();
      await act(async () => fireEvent.keyDown(screen().getByRole("dialog", { name: title }), { key: "Escape" }));
      await settle(2);
    }
    // Configurações no longer has "Quem pensa": it lives in the sentence.
    cleanup();
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings`, { api: createFakeApi(seedState()) });
    await settle(8);
    expect(document.getElementById("agp-sec-brain")).toBeNull();
    expect(screen().getByRole("navigation", { name: "Seções das configurações" }).textContent).not.toContain(
      "Quem pensa",
    );
  });

  test("a member reads it, without buttons; the owner may open it", async () => {
    const member = seedState();
    if (member.me?.organizations[0]) member.me.organizations[0].role = "member";
    await open(member);
    // Read: the model, and that it pays per use.
    expect(rowOf("Pensa com")?.querySelector(".ac-setrow__value")?.textContent).toBe("Claude Sonnet 5.5");
    expect(rowOf("Pensa com")?.querySelector(".ac-setrow__status")?.textContent).toBe("Pela API");
    expect(within(sentence()).queryByRole("combobox")).toBeNull();
    expect(within(sentence()).queryByRole("button", { name: /^Conta/ })).toBeNull();
    cleanup();
    const owner = seedState();
    if (owner.me?.organizations[0]) owner.me.organizations[0].role = "member";
    const ada = owner.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.ownerUserId = "u-walter";
    await open(owner);
    expect(within(sentence()).getByRole("button", { name: /^Conta/ })).toBeTruthy();
  });
});

describe("Quem pensa: a coding plan's models", () => {
  /** One of Walter's key accounts of `provider` on the MacBook. */
  const planKey = (provider: string | null, over: Partial<MachineAccount> = {}): MachineAccount => ({
    id: "acct_plan",
    kind: "claude_code",
    label: "Plano",
    email: null,
    plan: null,
    status: "active",
    ownerId: "u-walter",
    ownerName: "Walter Nogueira",
    mine: true,
    usedBy: ["Ada"],
    usage: null,
    provider,
    keyHint: "4f2a",
    ...over,
  });
  /** Ada thinks with Claude Code on the MacBook, with Walter's key account of `provider`. */
  async function onPlan(
    provider: string,
    patch: Partial<AgentBrain> = {},
    over: Partial<MachineAccount> = {},
    planModels?: FakeState["planModels"],
  ) {
    const state = seedState();
    if (planModels) state.planModels = planModels;
    const api = createFakeApi(state);
    pairMac(api, true);
    await api.sandbox.setTarget(ORG_ID, ADA_ID, "machine_1");
    const accounts = patch.accounts ?? [planKey(provider, over)];
    // The AI choice lists the accounts on the MacBook.
    fakeMachinesOf.get(api)?.setAiAccounts({
      accounts: accounts.map((a) => ({ ...a, machineId: "machine_1", computer: "MacBook" })),
      computers: [
        {
          machineId: "machine_1",
          name: "MacBook",
          online: true,
          mine: true,
          canAdd: true,
          keys: true,
          brains: { claude_code: true, codex: true },
        },
      ],
    });
    api.agents.brain = async () =>
      fakeAgentBrain(ADA_ID, {
        brain: "claude_code",
        effectiveModel: "sonnet",
        account: "acct_plan",
        accounts,
        ...patch,
      });
    await open(state, api);
    return { state, api };
  }

  test("the rows: the plan that pays in the title, its model and effort picked there, the account by its name", async () => {
    await onPlan("opencode", { model: "deepseek-v4.1-flash", effectiveModel: "deepseek-v4.1-flash", effort: "max" });
    // A saved "max" the model doesn't take runs at its highest level under it, and says that one.
    expect(brainRows()).toEqual({
      label: "Pensa com OpenCode Go",
      model: "DeepSeek V4.1 Flash",
      status: undefined,
      effort: "Alto",
      account: "Plano",
    });
    expect(rowOf("Pensa com")?.querySelector(".ac-setrow__lead .ac-brand[data-mark='opencode']")).not.toBeNull();
    cleanup();
    await onPlan("opencode", {
      accounts: [planKey("opencode"), planKey("opencode", { id: "acct_oc2", label: "Plano 2", keyHint: "9f3c" })],
    });
    expect(brainRows().account).toBe("Plano");
  });
});

describe("Onde trabalha and the browser (their dialogs)", () => {
  test("each computer says what it has; choosing one saves at once", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    pairMac(api, true);
    await open(state, api);
    const d = await dialog(/^Trabalha no/, "Onde a Ada trabalha?");
    const mac = within(d).getByRole("radio", { name: /^MacBook/ });
    expect(mac.textContent).toContain("Ligado · Claude Code · Codex · Navegador");
    // Portraits are as wide as their drawings: each sits in the same column, so the names line up, and the drawing
    // starts at the row's edge like any other lead. "Nenhum computador" leads with a dash in that column.
    const options = within(d).getAllByRole("radio");
    expect(options.length).toBeGreaterThan(1);
    const none = within(d).getByRole("radio", { name: /^Nenhum computador/ });
    expect(none.querySelector(".ac-optrow__lead > .machine-row__pic > svg.ac-icon")).toBeTruthy();
    for (const option of options.filter((o) => !o.textContent?.startsWith("Nenhum computador")))
      expect(option.querySelector(".ac-optrow__lead > .machine-row__pic > canvas.ac-computer")).toBeTruthy();
    const css = await Bun.file(new URL("../src/layout.css", import.meta.url).pathname).text();
    const column = css.split("\n.machine-row__pic {")[1]?.split("}")[0] ?? "";
    expect(column).toContain("width: 48px");
    expect(column).not.toContain("center");
    await click(mac);
    await click(within(d).getByRole("button", { name: "Usar o MacBook" }));
    await settle(6);
    expect(state.calls.find((c) => c.method === "sandbox.setTarget")?.args.slice(1)).toEqual([ADA_ID, "machine_1"]);
    expect(document.body.textContent).toContain("A Ada agora trabalha no MacBook.");
  });

  test("the browser with no computer: the agent moves to the MacBook, and the steps there show before it's allowed", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    pairMac(api, false);
    await open(state, api);
    const d = await dialog(/^Navegador/, "A Ada pode navegar em sites?");
    await click(within(d).getByRole("radio", { name: /^Qualquer site/ }));
    expect(d.textContent).toContain("A Ada passa para o MacBook, que tem navegador.");
    const steps = within(d).getByRole("region", { name: "Falta 1 passo, no próprio MacBook" });
    // Esperando starts with its loader, never an empty spot where the loader goes.
    const wait = steps.querySelector(".brw-steps__head .brw-steps__wait") as HTMLElement;
    expect(wait.getAttribute("role")).toBe("status");
    expect(wait.firstElementChild?.classList.contains("ac-pixspin")).toBe(true);
    expect(wait.textContent).toBe("Esperando");
    // An app too old to switch it from here: update it there. A Mac has the app, so no command.
    expect(steps.textContent).toContain("Atualize o app do agentes.chat no MacBook para ligar daqui.");
    expect(steps.textContent).not.toContain("Preferências");
    expect(steps.querySelector(".machine-command__code")).toBeNull();
    await click(within(d).getByRole("button", { name: "Usar" }));
    await settle(6);
    expect(state.calls.find((c) => c.method === "sandbox.setTarget")?.args.slice(1)).toEqual([ADA_ID, "machine_1"]);
    expect(state.calls.some((c) => c.method === "access.set")).toBe(true);
    expect(document.body.textContent).toContain("Falta 1 passo no MacBook.");
  });

  test("on a Linux computer, maybe a server without the app, the command is the other way there", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    fakeMachinesOf.get(api)?.pair({
      id: "machine_1",
      name: "Servidor",
      os: "linux",
      mode: "system",
      access: { folders: [], tools: { claude: true, codex: true, commands: true, browser: false } },
      browser: { available: false, version: null, chrome: null, reason: null },
    });
    await open(state, api);
    const d = await dialog(/^Navegador/, "A Ada pode navegar em sites?");
    await click(within(d).getByRole("radio", { name: /^Qualquer site/ }));
    const steps = within(d).getByRole("region", { name: "Falta 1 passo, no próprio Servidor" });
    expect(steps.textContent).toContain("Atualize o app do agentes.chat no Servidor para ligar daqui.");
    expect(steps.textContent).toContain("Prefiro no Terminal");
    expect(steps.textContent).not.toContain("Preferências");
    expect(steps.querySelector(".machine-command__code")?.textContent).toBe("sudo agentes-runner tools enable browser");
    expect(steps.querySelector(".brw-steps__grid")).toBeNull();
  });

  /**
   * Ada's browser on Servidor, a Linux computer (`machine` over it), and the page open. `reason`: what the server says
   * of her browser there; null: she still has no computer, so turning it on moves her there.
   */
  const onServidor = async (
    machine: Partial<Machine>,
    reason: BrowserUnavailableReason | null,
    { cloud = false, granted = false } = {},
  ) => {
    cleanup();
    const state = seedState();
    if (granted) state.scopes[ADA_ID] = [...(state.scopes[ADA_ID] ?? []), { connectionId: null, scope: "browser:use" }];
    const api = createFakeApi(state);
    const machines = fakeMachinesOf.get(api);
    machines?.pair({ id: "machine_1", name: "Servidor", os: "linux", mode: "system", ...machine });
    if (cloud) machines?.setSetup({ state: "ready", machineId: "machine_1" });
    if (reason) {
      await api.sandbox.setTarget(ORG_ID, ADA_ID, "machine_1");
      fakeBrowserOf.get(api)?.settings.set(ADA_ID, {
        allowedDomains: null,
        available: false,
        reason,
        detail: null,
        machine: { id: "machine_1", name: "Servidor" },
      });
    }
    await open(state, api);
  };
  const tools = (browser?: boolean) => ({
    folders: [],
    tools: { claude: true, codex: true, commands: true, ...(browser === undefined ? {} : { browser }) },
  });
  const command = (steps: Element | null) => steps?.querySelector(".machine-command__code")?.textContent;

  test("the step is only for a switch that is off, on a computer someone here reaches", async () => {
    const stepsIn = async (...args: Parameters<typeof onServidor>) => {
      await onServidor(...args);
      const d = await dialog(/^Navegador/, "A Ada pode navegar em sites?");
      await click(within(d).getByRole("radio", { name: /^Qualquer site/ }));
      return d.querySelector(".brw-steps");
    };
    const missing = {
      available: false,
      version: "1",
      chrome: null,
      reason: "Chrome's libraries are missing: run `agentes-runner browser install --with-deps`",
    };
    expect(command(await stepsIn({ access: tools(false) }, "switched_off"))).toBe(
      "sudo agentes-runner tools enable browser",
    );
    // Switched on, and Chrome's libraries missing there: nothing to turn on, where she is or where she'd move.
    expect(await stepsIn({ access: tools(true), browser: missing }, "not_installed")).toBeNull();
    expect(await stepsIn({ access: tools(true), browser: missing }, null)).toBeNull();
    // A runner from before the browser has no switch for it.
    expect(await stepsIn({ access: tools() }, "outdated")).toBeNull();
    // The workspace's own computer: nobody here reaches it.
    expect(
      await stepsIn({ kind: "managed", os: "other", access: tools(false) }, "switched_off", { cloud: true }),
    ).toBeNull();
  });

  test("under the sentence, the step waits for a switch that is off, not for one that is on", async () => {
    await onServidor({ access: tools(false) }, "switched_off", { granted: true });
    expect(command(screen().getByRole("region", { name: "Falta 1 passo, no próprio Servidor" }))).toBe(
      "sudo agentes-runner tools enable browser",
    );
    // On, and the computer hasn't said yet whether it runs.
    await onServidor({ access: tools(true) }, "not_reported", { granted: true });
    expect(document.querySelector(".brw-steps")).toBeNull();
  });
});

describe("Quem pensa: the draft", () => {
  const saved: Saved = {
    name: "Ada",
    handle: "ada",
    role: "",
    look: { color: "sky", eyes: "round", accessory: "none" },
    instructions: "",
    model: "claude-sonnet-5-5",
    owner: "u-joao",
    audience: { mode: "everyone", userIds: [] },
    brain: { brain: "model", model: null },
  };
  const api: BrainChoice = { brain: "model", model: null };

  test("only real differences count", () => {
    expect(changedKeys(saved, { brain: { ...api } })).toEqual([]);
    expect(sameBrain(api, { ...api, model: "opus" })).toBe(true);
    expect(changedKeys(saved, { brain: { brain: "claude_code", model: null } }).map((c) => c.key)).toEqual(["brain"]);
  });
});

describe("Quem pensa: Automático", () => {
  /** Ada thinks with Claude Code on the MacBook (as given). */
  async function onClaude(patch: Partial<AgentBrain> = {}) {
    const state = seedState();
    const api = createFakeApi(state);
    pairMac(api, true);
    await api.sandbox.setTarget(ORG_ID, ADA_ID, "machine_1");
    api.agents.brain = async () => fakeAgentBrain(ADA_ID, { brain: "claude_code", effectiveModel: "sonnet", ...patch });
    await open(state, api);
    return state;
  }

  test("a saved Automático reads as such in its row", async () => {
    await onClaude({ model: "auto", effectiveModel: "auto", effort: "auto" });
    // Automático picks the effort too, so no effort row follows it.
    expect(brainRows()).toMatchObject({ label: "Pensa com Claude", model: "Automático", effort: undefined });
  });

  test("with no effort saved, Esforço reads the model's default, as Quem pensa does", async () => {
    await onClaude();
    expect(brainRows()).toMatchObject({ label: "Pensa com Claude", effort: "Padrão do modelo" });
  });
});

describe("Velocidade (ADR 0149)", () => {
  async function onChatGpt(patch: Partial<AgentBrain> = {}, line?: Partial<NonNullable<Agent["brain"]>>) {
    const state = seedState();
    const api = createFakeApi(state);
    pairMac(api, true);
    await api.sandbox.setTarget(ORG_ID, ADA_ID, "machine_1");
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada && line) ada.brain = { kind: "codex", model: "GPT-6 Sol", ...line };
    api.agents.brain = async () =>
      fakeAgentBrain(ADA_ID, { brain: "codex", effectiveModel: "gpt-6-sol", onlyOwner: true, ...patch });
    return open(state, api);
  }

  test("its row says Rápida under the plan, where it applies", async () => {
    await onChatGpt({ speed: "fast" }, { speed: "fast" });
    expect(brainRows()).toMatchObject({ model: "GPT-6 Sol", status: "Rápida" });
    cleanup();
    await onChatGpt();
    expect(brainRows()).toMatchObject({ model: "GPT-6 Sol", status: undefined });
  });
});
