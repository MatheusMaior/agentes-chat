import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { AgentBrain, AiComputer, MachineAccount } from "@agenteschat/client";
import { ApiError } from "@agenteschat/client";
import { SIGN_IN_STALL_MS } from "@agenteschat/client/lib/machines";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import {
  brainDialog,
  brainNotes,
  brainScreen,
  done,
  openAccounts,
  pickAccount,
  toScreen,
  whoThinks,
} from "./ai-picker";
import { ADA_ID, createFakeApi, fakeAgentBrain, fakeMachinesOf, ORG_ID, seedState } from "./fake-api";
import { hintOf, shownText } from "./hint";
import { renderApp, screen, settle } from "./render";

/*
 * "Quem pensa" on the agent's page (ADR 0032 §5, addenda 2026-11-10 and 2026-11-24): a dialog of screens, each saving
 * its own change. Its first screen's Conta field lists every way it can think and switches as one is picked, the agent
 * moving to the computer that runs a plan first, a note under it saying what changed; an account that needs a sign-in
 * opens it in the dialog (ADR 0041), and the switch saves once it signs in.
 */

afterEach(() => {
  cleanup();
  setSystemTime();
});

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(2);
};
const brainCalls = (state: ReturnType<typeof seedState>) =>
  state.calls.filter((c) => c.method === "agents.setBrain").map((c) => c.args[2]);
const callOrder = (state: ReturnType<typeof seedState>) =>
  state.calls.map((c) => c.method).filter((m) => m === "sandbox.setTarget" || m === "agents.setBrain");

async function open(state = seedState(), api = createFakeApi(state)) {
  const { services } = await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}`, { api });
  await settle(8);
  return { state, api, services };
}
/** The AI accounts on the MacBook (the Conta field lists them), and the own sign-ins its runner reported there. */
const listOn = (api: ReturnType<typeof createFakeApi>, accounts: MachineAccount[], own?: AiComputer["own"]) =>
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
        ...(own ? { own } : {}),
      },
    ],
  });
/** The MacBook's row in the AI accounts: the own sign-ins its runner reported there. */
const reportOwn = (api: ReturnType<typeof createFakeApi>, own: AiComputer["own"]) => listOn(api, [], own);
/** A connected MacBook with Claude Code and Codex; its browser as given. */
const pairMac = (api: ReturnType<typeof createFakeApi>, browser: boolean) =>
  fakeMachinesOf.get(api)?.pair({
    id: "machine_1",
    name: "MacBook",
    os: "darwin",
    access: { folders: [], tools: { claude: true, codex: true, commands: true, browser } },
    browser: { available: browser, version: browser ? "1" : null, chrome: null, reason: null },
  });
/** What the notes under the account say, as one text. */
const notes = (d: HTMLElement) => brainNotes(d).join(" ");

describe("Quem pensa (its dialog)", () => {
  test("the account's row opens the one dialog, with the computer's own sign-in in its list; Mais opções leads to the rest", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    pairMac(api, true);
    await api.sandbox.setTarget(ORG_ID, ADA_ID, "machine_1");
    reportOwn(api, { claude_code: { plan: "max" } });
    await open(state, api);
    const d = await whoThinks("Quem pensa pela Ada");
    for (const name of ["Conta", "Modelo", "Esforço"]) expect(within(d).getByRole("combobox", { name })).toBeTruthy();
    await toScreen(d, "Mais opções");
    expect(brainScreen(screen().getByRole("dialog"))).toBe("Mais opções da Ada");
    await click(within(screen().getByRole("dialog")).getAllByRole("button", { name: "Fechar" })[0] as Element);
    // Only the page knows that sign-in: picked, it switches there, with its note and Desfazer.
    await pickAccount(await whoThinks(), (r) => r.mark === "claude" && r.group === "Suas contas");
    await settle(6);
    expect(brainCalls(state).at(-1)).toMatchObject({ brain: "claude_code" });
    expect(within(screen().getByRole("dialog")).getByRole("button", { name: "Desfazer" })).toBeTruthy();
  });
  test("its program off or missing on its computer: the one dialog says which and holds the way out", async () => {
    for (const [reason, said] of [
      ["tool_off", "O Claude Code está desligado no MacBook."],
      ["not_installed", "O Claude Code ainda não está no MacBook."],
    ] as const) {
      const state = seedState();
      const api = createFakeApi(state);
      const pairedBy = { id: "u-bia", name: "Bia Lima" };
      fakeMachinesOf.get(api)?.pair({ id: "machine_1", name: "MacBook", os: "darwin", cliInstall: true, pairedBy });
      await api.sandbox.setTarget(ORG_ID, ADA_ID, "machine_1");
      const view = fakeAgentBrain(ADA_ID, { brain: "claude_code", effectiveModel: "sonnet" });
      api.agents.brain = async () => ({
        ...view,
        computer: { machineId: "machine_1", name: "MacBook", online: true },
        options: view.options.map((o) => (o.kind === "claude_code" ? { ...o, available: false, reason } : o)),
      });
      await open(state, api);
      const d = await whoThinks();
      expect(notes(d)).toContain(said);
      expect(within(d).getByRole("button", { name: "Pedir a Bia" })).toBeTruthy();
      cleanup();
    }
  });
  test("Claude: the agent moves to the MacBook first, then thinks there; the note says both, and whom it answers now", async () => {
    const { state } = await open();
    const d = await brainDialog();
    await pickAccount(d, (r) => r.title === "Claude" && r.group === "Suas contas");
    await settle(6);
    expect(callOrder(state)).toEqual(["sandbox.setTarget", "agents.setBrain"]);
    expect(state.calls.find((c) => c.method === "sandbox.setTarget")?.args.slice(1)).toEqual([ADA_ID, "machine_1"]);
    // Choosing a plan asks nothing: it answers only its owner until they say otherwise. Its own default model.
    expect(brainCalls(state)).toEqual([{ brain: "claude_code", model: null }]);
    expect(brainScreen(d)).toBe("Quem pensa pela Ada");
    expect(notes(d)).toContain("A Ada agora trabalha no MacBook, pensa com Claude e só atende você.");
    await done(d);
    expect(screen().queryByRole("dialog")).toBeNull();
  });
  test("from the API onto a plan on the computer it works on: it answers only its owner from now on, said in the note", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    pairMac(api, true);
    await api.sandbox.setTarget(ORG_ID, ADA_ID, "machine_1");
    reportOwn(api, { claude_code: { plan: "max" } });
    await open(state, api);
    const d = await brainDialog();
    await pickAccount(d, (r) => r.mark === "claude" && r.group === "Suas contas");
    await settle(6);
    expect(brainCalls(state).at(-1)).toMatchObject({ brain: "claude_code" });
    // It stays where it works: the only move is the one this test set up.
    expect(callOrder(state)).toEqual(["sandbox.setTarget", "agents.setBrain"]);
    expect(notes(d)).toContain("e só atende você.");
    expect(notes(d)).not.toContain("trabalha no MacBook");
  });
  test("an admin who isn't its owner moves it from the API onto a plan: the rows and the note say whose plan it is and whom it answers", async () => {
    const state = seedState();
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.ownerUserId = "u-walter";
    const api = createFakeApi(state);
    pairMac(api, true);
    await api.sandbox.setTarget(ORG_ID, ADA_ID, "machine_1");
    // An old app on the computer: no accounts there, the plans themselves are the rows.
    api.agents.brain = async () =>
      fakeAgentBrain(ADA_ID, { canUsePlans: false, canManageAccounts: false, accountsSupported: false });
    await open(state, api);
    const d = await brainDialog();
    const rows = await openAccounts(d);
    // Its owner's plans, among the team's.
    expect(rows.find((r) => r.title === "Claude" && r.group === "Do time")?.sub).toBe(
      "Usa o plano do Claude de Walter",
    );
    expect(rows.find((r) => r.title === "ChatGPT" && r.group === "Do time")?.sub).toBe(
      "Usa o plano do ChatGPT de Walter",
    );
    await pickAccount(d, (r) => r.title === "Claude" && r.group === "Do time");
    await settle(6);
    expect(brainCalls(state).at(-1)).toMatchObject({ brain: "claude_code" });
    expect(notes(d)).toContain("A Ada agora pensa com Claude e só atende Walter.");
  });
});

describe("Quem pensa: the account on the computer and the effort (ADR 0041)", () => {
  const work: MachineAccount = {
    id: "acct_work",
    kind: "claude_code",
    label: "Trabalho",
    email: "walt@acme.com",
    plan: "Team",
    status: "active",
    ownerId: "u-walter",
    ownerName: "Walter Nogueira",
    mine: true,
    usedBy: [],
    usage: null,
    provider: null,
    keyHint: null,
  };
  /** Walter's Claude account Theo thinks with: one more login of it is Ada's own (a login per agent). */
  const theos: MachineAccount = {
    ...work,
    id: "acct_theo",
    label: "Pessoal",
    email: null,
    plan: "Max",
    usedBy: ["Theo"],
  };
  /**
   * Ada thinks with Claude Code on the MacBook, which has the given accounts; `own`: the MacBook's own sign-ins its
   * runner reported, as its row of the AI accounts says them.
   */
  async function onMac(patch: Partial<AgentBrain> = {}, own?: AiComputer["own"]) {
    const state = seedState();
    const api = createFakeApi(state);
    pairMac(api, true);
    await api.sandbox.setTarget(ORG_ID, ADA_ID, "machine_1");
    listOn(api, patch.accounts ?? [work], own);
    api.agents.brain = async () =>
      fakeAgentBrain(ADA_ID, { brain: "claude_code", effectiveModel: "sonnet", accounts: [work], ...patch });
    return open(state, api);
  }
  /**
   * A new login opened in the dialog: the account another agent thinks with, picked in the Conta field (ADR 0032
   * addendum: an account that needs a sign-in opens it in the dialog). The sign-in screen, its region.
   */
  async function addLogin(d: HTMLElement, title: string, region = "Adicionar conta do Claude") {
    await pickAccount(d, title);
    await settle(6);
    return within(d).getByRole("region", { name: region });
  }

  test("Adicionar conta: no address asked, Claude's page opens beside, Colar sends only this sign-in's code; Voltar stops it", async () => {
    const { state, api } = await onMac({ accounts: [work, theos] });
    const opened: string[] = [];
    const popup = {
      closed: false,
      opener: {},
      location: {
        href: "",
        replace(url: string) {
          this.href = url;
        },
      },
      close: () => {},
    };
    const realOpen = window.open;
    window.open = ((url?: string | URL) => {
      opened.push(String(url));
      return popup;
    }) as unknown as typeof window.open;
    let clip = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText: async () => clip, writeText: async () => {} },
    });
    try {
      const d = await brainDialog();
      const block = await addLogin(d, "Pessoal");
      expect(brainScreen(d)).toBe("Adicionar conta do Claude");
      // Nothing runs on the computer before the person goes on.
      expect(fakeMachinesOf.get(api)?.lastLogin()).toBeUndefined();
      // Where the account stays is the sign-in step's ⓘ.
      expect(hintOf("Entre com a conta que tem o seu plano", block).text).toBe(
        "Conta errada? Saia de lá e tente de novo. A conta fica só no MacBook. Você digita a senha na página do Claude.",
      );
      expect(shownText(block)).not.toContain("digita a senha");
      // Still no address to type: Claude's own page picks the account.
      expect(block.querySelector("input")).toBeNull();
      // The sign-in's button is in its step, the footer only Cancelar.
      expect(within(block).getByRole("button", { name: "Entrar com Claude" })).toBeTruthy();
      await click(within(d).getByRole("button", { name: "Entrar com Claude" }));
      await settle(6);
      expect(state.calls.find((c) => c.method === "machines.beginAccountLogin")?.args).toEqual([
        ORG_ID,
        "machine_1",
        "claude_code",
      ]);
      // The window opened on the click itself went to Claude's page, cut off from the app.
      expect(opened).toEqual(["/conectando?kind=claude_code"]);
      expect(popup.opener).toBeNull();
      expect(popup.location.href).toBe("https://claude.ai/oauth/authorize?code=true&state=st4te");
      expect(within(block).getByRole("link", { name: "Abrir de novo" }).getAttribute("href")).toBe(
        "https://claude.ai/oauth/authorize?code=true&state=st4te",
      );
      const login = fakeMachinesOf.get(api)?.lastLogin();
      expect(login?.kind).toBe("claude_code");
      // Something else on the clipboard (a password) waits for Send, with a line; Colar goes while the field holds it.
      clip = "hunter2-password";
      await click(within(block).getByRole("button", { name: "Colar" }));
      await settle(4);
      expect(fakeMachinesOf.get(api)?.lastLogin()?.box).toBeNull();
      const field = within(block).getByRole("textbox", { name: "Código do Claude" }) as HTMLInputElement;
      expect(field.value).toBe("hunter2-password");
      expect(shownText(block)).toContain("Isso não parece o código do Claude.");
      expect(within(block).queryByRole("button", { name: "Colar" })).toBeNull();
      // Emptied, Colar is back; this sign-in's code (`…#<state>`) goes at once, sealed: the raw code is in no call.
      await act(async () => fireEvent.change(field, { target: { value: "" } }));
      clip = "c0de-from-claude#st4te";
      await click(within(block).getByRole("button", { name: "Colar" }));
      await settle(6);
      expect(fakeMachinesOf.get(api)?.lastLogin()?.box).not.toBeNull();
      expect(JSON.stringify(state.calls)).not.toContain("c0de-from-claude");
      // Nothing is saved before the account signs in.
      expect(brainCalls(state)).toEqual([]);
      await toScreen(d, "Voltar");
      await settle(4);
      expect(state.calls.find((c) => c.method === "machines.cancelAccountLogin")?.args).toEqual([
        ORG_ID,
        "machine_1",
        login?.loginId,
      ]);
      expect(brainScreen(d)).toBe("Quem pensa pela Ada");
    } finally {
      window.open = realOpen;
    }
  });

  test("a sign-in's popup the browser refused: the sign-in goes on and its link is there to open by hand", async () => {
    await onMac({ accounts: [work, theos] });
    const realOpen = window.open;
    window.open = (() => null) as unknown as typeof window.open;
    try {
      const d = await brainDialog();
      const block = await addLogin(d, "Pessoal");
      await click(within(d).getByRole("button", { name: "Entrar com Claude" }));
      await settle(6);
      expect(within(block).getByRole("link", { name: "Abrir de novo" }).getAttribute("href")).toBe(
        "https://claude.ai/oauth/authorize?code=true&state=st4te",
      );
    } finally {
      window.open = realOpen;
    }
  });

  test("a sign-in that can't get its link: the popup closes and the dialog says why", async () => {
    const { api } = await onMac({ accounts: [work, theos] });
    api.machines.beginAccountLogin = async () => {
      throw new Error("the computer didn't answer");
    };
    let closed = 0;
    const popup = { closed: false, opener: {}, location: { replace: () => {} }, close: () => closed++ };
    const realOpen = window.open;
    window.open = (() => popup) as unknown as typeof window.open;
    try {
      const d = await brainDialog();
      const block = await addLogin(d, "Pessoal");
      await click(within(d).getByRole("button", { name: "Entrar com Claude" }));
      await settle(6);
      expect(closed).toBe(1);
      expect(shownText(block)).toContain("O MacBook não respondeu. Tente de novo em instantes.");
    } finally {
      window.open = realOpen;
    }
  });

  test("a sign-in the computer refuses: Claude's login it can't run yet says to wait, one off how to connect again", async () => {
    const realOpen = window.open;
    window.open = (() => null) as unknown as typeof window.open;
    try {
      for (const [error, line] of [
        [
          new ApiError(409, "account.claude_login_starting", "not yet", { computer: "MacBook" }),
          "O MacBook ainda está se preparando para o login do Claude para todos os agentes. Tente de novo em alguns minutos.",
        ],
        [
          new ApiError(409, "account.claude_login_off", "off", { computer: "MacBook" }),
          "O MacBook não consegue usar o login do Claude para todos os agentes agora. Remova esta conta em Contas de IA e conecte o Claude de novo.",
        ],
        // Its CLI isn't there, or couldn't be fetched: which one and what to do, never that it failed on our side.
        [
          new ApiError(409, "account.cli_missing", "x", { program: "Claude Code", computer: "MacBook" }),
          "O Claude Code não está instalado no MacBook. Atualize o programa do agentes.chat lá, ou instale o Claude Code nele, e tente de novo.",
        ],
        [
          new ApiError(409, "account.cli_disk_full", "x", { program: "Claude Code", computer: "MacBook" }),
          "Não deu para preparar o Claude Code no MacBook: o disco está cheio.",
        ],
        // The computer's own English stays out of a translated screen.
        [
          new ApiError(503, "machine.bad_request", "Too many sign-ins are in progress on this computer."),
          "O computador não conseguiu fazer isso agora. Confira se ele está ligado e tente de novo.",
        ],
        [
          new ApiError(503, "machine.timeout", "the computer mac did not answer within 120 s"),
          "O computador não respondeu a tempo.",
        ],
      ] as const) {
        const { api } = await onMac({ accounts: [work, theos] });
        api.machines.beginAccountLogin = async () => {
          throw error;
        };
        const d = await brainDialog();
        const block = await addLogin(d, "Pessoal");
        await click(within(d).getByRole("button", { name: "Entrar com Claude" }));
        await settle(6);
        expect(shownText(block)).toContain(line);
        cleanup();
      }
    } finally {
      window.open = realOpen;
    }
  });

  test("Add account: Copy link begins the sign-in with no window, copies its link and shows the code step", async () => {
    const { state, api } = await onMac({ accounts: [work, theos] });
    const opened: string[] = [];
    const realOpen = window.open;
    window.open = ((url?: string | URL) => {
      opened.push(String(url));
      return null;
    }) as unknown as typeof window.open;
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText: async () => "",
        writeText: async (text: string) => {
          written.push(text);
        },
      },
    });
    try {
      const d = await brainDialog();
      const block = await addLogin(d, "Pessoal");
      expect(within(block).queryByRole("textbox", { name: "Código do Claude" })).toBeNull();
      // Beside the sign-in's button, in its step.
      await click(within(d).getByRole("button", { name: "Copiar link" }));
      await settle(6);
      expect(state.calls.filter((c) => c.method === "machines.beginAccountLogin")).toHaveLength(1);
      expect(fakeMachinesOf.get(api)?.lastLogin()?.kind).toBe("claude_code");
      expect(opened).toEqual([]);
      expect(written).toEqual(["https://claude.ai/oauth/authorize?code=true&state=st4te"]);
      expect(within(block).getByRole("button", { name: "Copiado" })).toBeTruthy();
      expect(within(block).getByRole("textbox", { name: "Código do Claude" })).toBeTruthy();
      // Copied again, the same sign-in's link: no second one begins.
      await click(within(block).getByRole("button", { name: "Copiado" }));
      await settle(4);
      expect(state.calls.filter((c) => c.method === "machines.beginAccountLogin")).toHaveLength(1);
      expect(written).toHaveLength(2);
    } finally {
      window.open = realOpen;
    }
  });

  /** Claude's sign-in started from a new login in the dialog, its code field showing; the sign-in window a stand-in. */
  async function codeField() {
    const { state, api } = await onMac({ accounts: [work, theos] });
    const d = await brainDialog();
    const block = await addLogin(d, "Pessoal");
    const realOpen = window.open;
    window.open = (() => ({ closed: false, opener: {}, location: { href: "" }, close: () => {} })) as never;
    try {
      await click(within(d).getByRole("button", { name: "Entrar com Claude" }));
      await settle(6);
    } finally {
      window.open = realOpen;
    }
    const field = within(block).getByRole("textbox", { name: "Código do Claude" });
    // ⌘V: the paste lands in the field as its new value.
    const paste = async (text: string) => {
      await act(async () => {
        fireEvent.paste(field, { clipboardData: { getData: () => text } });
        fireEvent.change(field, { target: { value: text } });
      });
      await settle(6);
    };
    const sealed = () => fakeMachinesOf.get(api)?.lastLogin()?.box ?? null;
    /**
     * The code reached the computer and the block says so. Sealing it is WebCrypto, which runs off the JS thread: on a
     * loaded machine it outlasts any number of ticks, so this waits for it instead of counting them.
     */
    const delivered = () =>
      waitFor(
        () => {
          expect(sealed()).not.toBeNull();
          expect(shownText(block)).toContain("Código enviado. O MacBook está terminando de entrar.");
        },
        { timeout: 10_000 },
      );
    return { state, api, block, paste, sealed, delivered };
  }

  test("while the code goes and the computer signs in, a line stands in for the field and its buttons; a failed send brings them back", async () => {
    const { api, block, paste } = await codeField();
    const real = api.machines.sendAccountCode;
    let answer = (_ok: boolean) => {};
    let sends = 0;
    api.machines.sendAccountCode = (...args) =>
      new Promise<void>((resolve, reject) => {
        sends++;
        answer = (ok) => (ok ? resolve(real(...args)) : reject(new Error("offline")));
      });
    /**
     * The `n`th send has reached the API, so `answer` is its own: the code is sealed first, and sealing is WebCrypto,
     * which runs off the JS thread, so on a loaded machine it can outlast any number of ticks.
     */
    const reached = (n: number) => waitFor(() => expect(sends).toBe(n), { timeout: 10_000 });
    const code = () => within(block).getByRole("textbox", { name: "Código do Claude" }) as HTMLInputElement;
    /** The line, alone in the step with the product's spinner: no field, Colar, Enviar or Esperando beside it. */
    const busy = () => {
      const line = within(block).getByRole("status");
      expect(line.querySelector("canvas.ac-pixspin")).not.toBeNull();
      expect(block.querySelector("input")).toBeNull();
      expect(within(block).queryByRole("button", { name: /^(Colar|Enviar ao MacBook)$/ })).toBeNull();
      expect(shownText(block)).not.toContain("Esperando");
      return line;
    };
    code().focus();
    await paste("c0de-from-claude#st4te");
    const going = busy();
    expect(going.textContent).toBe("Enviando o código ao MacBook…");
    // The focus the field had goes to the line, not to the page.
    expect(document.activeElement === going).toBe(true);
    // The send fails: the field is back with the code in it, the error under it, and the focus.
    await reached(1);
    await act(async () => answer(false));
    await settle(4);
    expect(code().value).toBe("c0de-from-claude#st4te");
    expect(document.activeElement === code()).toBe(true);
    expect(shownText(block)).toContain("Não deu para enviar o código. Confira e tente de novo.");
    expect(shownText(block)).not.toContain("Enviando o código");
    // Sent again: the line says the computer is signing in, until the sign-in ends.
    await click(within(block).getByRole("button", { name: "Enviar ao MacBook" }));
    expect(busy().textContent).toBe("Enviando o código ao MacBook…");
    await reached(2);
    await act(async () => answer(true));
    await settle(6);
    expect(busy().textContent).toBe("Código enviado. O MacBook está terminando de entrar.");
    expect(shownText(block)).not.toContain("Não deu para enviar o código.");
  });

  test("Claude's email verification code never goes: the line says what it is and where to go instead", async () => {
    const { block, paste, sealed } = await codeField();
    expect(hintOf("Cole o código que o Claude mostrar depois que você entrar", block).text).toBe(
      "Um código longo, com um # no meio. Se o Claude mostrar um código de verificação de 6 dígitos, digite-o na página do Claude que abriu daqui, e ela mostra o código longo. Se essa página sumiu, escolha “Sign in here instead” e termine por lá.",
    );
    await paste("482 913");
    expect(sealed()).toBeNull();
    expect(shownText(block)).toContain(
      "Esse é o código de verificação de 6 dígitos do Claude. Digite-o na página do Claude que abriu daqui e cole o código longo que ela mostrar. Se essa página sumiu, escolha “Sign in here instead” e termine por lá.",
    );
    expect(shownText(block)).not.toContain("Isso não parece o código do Claude.");
    expect((within(block).getByRole("button", { name: "Enviar ao MacBook" }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("no code minutes after Claude's page opened: the line about the verification code, and Tentar de novo starts over", async () => {
    // The stall's timer is the only one this long: it is kept to run by hand, the clock moved past it.
    const realTimeout = globalThis.setTimeout;
    let stall: (() => void) | null = null;
    globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms === SIGN_IN_STALL_MS + 100) {
        stall = fn;
        return 0;
      }
      return realTimeout(fn, ms, ...rest);
    }) as typeof setTimeout;
    try {
      const { state, api, block } = await codeField();
      const first = fakeMachinesOf.get(api)?.lastLogin()?.loginId;
      const line =
        "Nenhum código ainda? Se o Claude mostrou um código de verificação de 6 dígitos, digite-o na página do Claude";
      expect(shownText(block)).not.toContain(line);
      expect(stall).not.toBeNull();
      setSystemTime(new Date(Date.now() + SIGN_IN_STALL_MS + 1000));
      await act(async () => stall?.());
      expect(shownText(block)).toContain(line);
      await click(within(block).getByRole("button", { name: "Tentar de novo" }));
      await settle(4);
      expect(state.calls.find((c) => c.method === "machines.cancelAccountLogin")?.args).toEqual([
        ORG_ID,
        "machine_1",
        first,
      ]);
      expect(screen().getByRole("button", { name: "Entrar com Claude" })).toBeTruthy();
      expect(shownText(document.body)).not.toContain(line);
    } finally {
      globalThis.setTimeout = realTimeout;
    }
  });

  test("the computer giving up on the code ends the sign-in with its reason, the focus still in the block", async () => {
    const { api, block, paste } = await codeField();
    const machines = fakeMachinesOf.get(api);
    machines?.endLogin(machines.lastLogin()?.loginId ?? "", { state: "failed" });
    (within(block).getByRole("textbox", { name: "Código do Claude" }) as HTMLInputElement).focus();
    await paste("c0de-from-claude#st4te");
    // The code is sealed first (WebCrypto, off the JS thread), as in `delivered`: wait for the answer, not for ticks.
    await waitFor(() => expect(shownText(block)).toContain("Não deu para entrar nessa conta. Tente de novo."), {
      timeout: 10_000,
    });
    expect(within(block).getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
    expect(within(block).queryByRole("status")).toBeNull();
    expect(document.activeElement === block).toBe(true);
  });

  test("Claude's code pasted into its field with ⌘V goes to the computer by itself, no click", async () => {
    const { state, block, paste, delivered } = await codeField();
    await paste("c0de-from-claude#st4te");
    await delivered();
    expect(JSON.stringify(state.calls)).not.toContain("c0de-from-claude");
    expect(shownText(block)).not.toContain("Isso não parece o código do Claude.");
  });

  test("Colar refused by the browser, then ⌘V: the code goes, and the refusal's line with it", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText: async () => {
          throw new Error("denied");
        },
        writeText: async () => {},
      },
    });
    const { block, paste, delivered } = await codeField();
    await click(within(block).getByRole("button", { name: "Colar" }));
    await settle(4);
    expect(shownText(block)).toContain("O navegador não deixou colar.");
    await paste("c0de-from-claude#st4te");
    await delivered();
    expect(shownText(block)).not.toContain("O navegador não deixou colar.");
  });

  test("a code that isn't this sign-in's waits for Enviar, the one action, with a line under it", async () => {
    const { block, paste, sealed, delivered } = await codeField();
    await paste("c0de-from-claude#another-state");
    expect(sealed()).toBeNull();
    expect(shownText(block)).toContain("Isso não parece o código do Claude.");
    expect(within(block).queryByRole("button", { name: "Colar" })).toBeNull();
    const send = within(block).getByRole("button", { name: "Enviar ao MacBook" }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    await click(send);
    await delivered();
  });

  test("Claude's code sent while the server restarts: the computer didn't answer, not a wrong code; Enviar sends it again", async () => {
    const { api, block, paste, sealed } = await codeField();
    const sendCode = api.machines.sendAccountCode;
    api.machines.sendAccountCode = async () => {
      throw new ApiError(502, "http_502", "Bad Gateway");
    };
    // The code is sealed before it is sent, and sealing (WebCrypto) runs off the JS thread: no number of ticks waits
    // for it on a busy machine.
    const shows = (text: string) => waitFor(() => expect(shownText(block)).toContain(text), { timeout: 10_000 });
    await paste("c0de-from-claude#st4te");
    await shows("O MacBook não respondeu. Tente de novo em instantes.");
    expect(shownText(block)).not.toContain("Confira");
    // The computer refusing it is still about the code.
    api.machines.sendAccountCode = async () => {
      throw new ApiError(400, "account.invalid_code", "The sealed code is malformed");
    };
    // A line stands in for the field and its buttons while the code goes: Enviar is a new button after each send.
    const send = () => within(block).getByRole("button", { name: "Enviar ao MacBook" });
    await click(send());
    await shows("Não deu para enviar o código. Confira e tente de novo.");
    expect(shownText(block)).not.toContain("não respondeu");
    api.machines.sendAccountCode = sendCode;
    await click(send());
    await shows("Código enviado. O MacBook está terminando de entrar.");
    expect(sealed()).not.toBeNull();
  });

  /** Walter's ChatGPT account Theo thinks with, and the new login of it that signs in for Ada. */
  const theosCodex: MachineAccount = {
    ...work,
    id: "acct_theo",
    kind: "codex",
    label: "Pessoal",
    email: null,
    plan: "Plus",
    usedBy: ["Theo"],
  };
  const codex: MachineAccount = { ...theosCodex, id: "acct_codex", usedBy: [] };

  test("Adicionar conta (ChatGPT): its settings first, then the sign-in on its button; signed in, the switch is saved", async () => {
    const { state, api } = await onMac({ brain: "codex", effectiveModel: "gpt-6-sol", accounts: [theosCodex] });
    // The computer finishes the first sign-in as soon as the page asks.
    fakeMachinesOf.get(api)?.endLogin("login_1", { state: "done", account: codex });
    const d = await brainDialog();
    const block = await addLogin(d, "Pessoal", "Adicionar conta do ChatGPT");
    await settle(8);
    // Showing the steps starts nothing: device code sign-in has to be allowed in ChatGPT first.
    expect(state.calls.some((c) => c.method === "machines.beginAccountLogin")).toBe(false);
    expect(within(block).getByRole("link", { name: "Abrir as configurações do ChatGPT" })).toBeTruthy();
    const realOpen = window.open;
    window.open = (() => ({ closed: false, opener: {}, location: { href: "" }, close: () => {} })) as never;
    try {
      await click(within(d).getByRole("button", { name: "Entrar com ChatGPT" }));
      await settle(8);
    } finally {
      window.open = realOpen;
    }
    expect(state.calls.find((c) => c.method === "machines.beginAccountLogin")?.args).toEqual([
      ORG_ID,
      "machine_1",
      "codex",
    ]);
    // The account it signed in thinks for Ada at once: back on the first screen, its note says so.
    expect(within(d).queryByRole("region", { name: "Adicionar conta do ChatGPT" })).toBeNull();
    expect(brainScreen(d)).toBe("Quem pensa pela Ada");
    expect(notes(d)).toContain("A Ada agora pensa com Pessoal.");
    expect(state.calls.some((c) => c.method === "machines.cancelAccountLogin")).toBe(false);
    expect(brainCalls(state)).toEqual([{ brain: "codex", account: "acct_codex" }]);
  });

  test("Adicionar conta (ChatGPT) while the server restarts: Reconectando, never a failure or an offline computer, then the account, one sign-in", async () => {
    const start = Date.now();
    setSystemTime(new Date(start));
    const { state, api, services } = await onMac({
      brain: "codex",
      effectiveModel: "gpt-6-sol",
      accounts: [theosCodex],
    });
    let online = true;
    const viewOf = api.agents.brain;
    api.agents.brain = async (orgId, agentId) => {
      const view = await viewOf(orgId, agentId);
      const on = <T extends { online: boolean }>(m: T) => ({ ...m, online });
      return { ...view, computer: view.computer && on(view.computer), machines: view.machines.map(on) };
    };
    const d = await brainDialog();
    const block = await addLogin(d, "Pessoal", "Adicionar conta do ChatGPT");
    await settle(8);
    const realOpen = window.open;
    window.open = (() => ({ closed: false, opener: {}, location: { href: "" }, close: () => {} })) as never;
    try {
      await click(within(d).getByRole("button", { name: "Entrar com ChatGPT" }));
      await settle(8);
    } finally {
      window.open = realOpen;
    }
    const read = api.machines.accountLogin;
    const ask = async (after: number, error?: Error) => {
      setSystemTime(new Date(start + after));
      api.machines.accountLogin = error
        ? async () => {
            throw error;
          }
        : read;
      await act(() => services.queryClient.invalidateQueries());
      await settle(6);
    };
    // The MacBook drops out with its runner: no answer, then only the proxy's, then the computer still
    // reconnecting, for 20 s. The sign-in's block says so; no brain there reads as offline meanwhile.
    online = false;
    for (const [after, error] of [
      [3_000, new TypeError("Failed to fetch")],
      [10_000, new ApiError(502, "http_502", "Bad Gateway")],
      [20_000, new ApiError(409, "machine.offline", "The computer MacBook is offline.")],
    ] as const) {
      await ask(after, error);
      expect(shownText(block)).toContain("Reconectando…");
      expect(d.textContent).not.toMatch(/Não deu para entrar|não respondeu|está offline/);
    }
    // The sign-in went on there meanwhile: the switch is saved and said.
    online = true;
    fakeMachinesOf.get(api)?.endLogin("login_1", { state: "done", account: codex });
    await ask(22_000);
    expect(brainScreen(d)).toBe("Quem pensa pela Ada");
    expect(notes(d)).toContain("A Ada agora pensa com Pessoal.");
    expect(d.textContent).not.toMatch(/Não deu para entrar|não respondeu/);
    expect(state.calls.filter((c) => c.method === "machines.beginAccountLogin")).toHaveLength(1);
    expect(state.calls.some((c) => c.method === "machines.cancelAccountLogin")).toBe(false);
    // With no sign-in under way, an offline computer says so again.
    await done(d);
    online = false;
    await ask(30_000);
    expect(shownText(await brainDialog())).toContain("O MacBook está offline");
  });

  test("every account in one list, its room at its end; the search finds one, and picking it switches", async () => {
    const used = (usedPercent: number) => ({
      windows: [{ kind: "five_hour" as const, usedPercent }],
      source: "probe" as const,
      at: new Date().toISOString(),
    });
    const of = (id: string, label: string, usedPercent: number): MachineAccount => ({
      ...work,
      id,
      label,
      email: `${id}@acme.com`,
      plan: "Max",
      usage: used(usedPercent),
    });
    const { state } = await onMac({
      accounts: [
        of("acct_a", "Trabalho", 70),
        of("acct_b", "Folga", 5),
        of("acct_c", "Pessoal", 40),
        of("acct_d", "Reserva", 90),
      ],
    });
    const d = await brainDialog();
    const rows = await openAccounts(d);
    expect(
      // Besides the one in use (the MacBook's own sign-in, checked).
      Object.fromEntries(rows.filter((r) => r.group === "Suas contas" && !r.checked).map((r) => [r.title, r.end])),
    ).toEqual({
      Trabalho: "5 horas 70% usado",
      Folga: "5 horas 5% usado",
      Pessoal: "5 horas 40% usado",
      Reserva: "5 horas 90% usado",
    });
    await act(async () =>
      fireEvent.change(screen().getByRole("combobox", { name: "Buscar por nome, IA, plano ou dono" }), {
        target: { value: "reserva" },
      }),
    );
    await settle(2);
    expect((await openAccounts(d)).map((r) => r.title)).toEqual(["Reserva"]);
    await pickAccount(d, "Reserva");
    await settle(6);
    expect(brainCalls(state)).toEqual([{ brain: "claude_code", account: "acct_d" }]);
    expect(notes(d)).toContain("A Ada agora pensa com Reserva.");
  });
  test("an account at its limit says until when in the list; picked anyway, the switch goes", async () => {
    const until = new Date(Date.now() + 25 * 86_400_000).toISOString();
    const at = new Date().toISOString();
    const { state } = await onMac({
      accounts: [
        work,
        {
          ...work,
          id: "acct_full",
          label: "Cheia",
          email: "cheia@example.com",
          usage: { windows: [{ kind: "seven_day", usedPercent: 100, resetsAt: until }], source: "probe", at },
        },
        {
          ...work,
          id: "acct_free",
          label: "Folga",
          email: "folga@example.com",
          usage: { windows: [{ kind: "seven_day", usedPercent: 5 }], source: "probe", at },
        },
      ],
      account: "acct_work",
    });
    const d = await brainDialog();
    expect((await openAccounts(d)).find((r) => r.title === "Cheia")?.end).toContain("No limite até");
    await pickAccount(d, "Cheia");
    await settle(6);
    expect(brainCalls(state)).toEqual([{ brain: "claude_code", account: "acct_full" }]);
  });
});
