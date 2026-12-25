import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type AiAccounts, type AiComputer, ApiError } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { accountRows, rowMain, rowState, rowTitle, rowUses } from "./ai-rows";
import { ADA_ID, ATLAS_ID, createFakeApi, fakeMachinesOf, ORG_ID, seedState } from "./fake-api";
import { createFakeAuth } from "./fake-auth";
import { renderApp, screen, settle, showIn } from "./render";

/*
 * A plan serves the whole workspace unless whoever connected it keeps it to themselves (ADR 0059 §3, amended
 * 2026-11-12): IA e uso says who uses each one and lets its owner choose. Sua conta changes the account's address with
 * the code sent to the current one, or a sign-in again (ADR 0088 §2, addendum 2026-11-13).
 */

afterEach(() => cleanup());

const MAC: AiComputer = {
  machineId: "machine_1",
  name: "MacBook",
  online: true,
  mine: true,
  canAdd: true,
  keys: true,
  brains: { claude_code: true, codex: true },
};
const plan = (id: string, over: Partial<AiAccounts["accounts"][number]> = {}): AiAccounts["accounts"][number] => ({
  id,
  kind: "claude_code",
  label: "Claude",
  email: null,
  plan: "team",
  status: "active",
  ownerId: "u-walter",
  ownerName: "Walter",
  mine: true,
  usedBy: [],
  usage: null,
  provider: null,
  keyHint: null,
  machineId: "machine_1",
  computer: "MacBook",
  serves: "everyone",
  ...over,
});

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};

describe("IA e uso › Contas: who may use each account", () => {
  test("one only its owner uses says so; its owner chooses who can put agents on it, anyone else sees it and can't", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    fakeMachinesOf.get(api)?.setAiAccounts({
      accounts: [
        plan("acct_mine", { label: "Claude Team" }),
        plan("acct_joao", {
          label: "Claude 2",
          ownerId: "u-joao",
          ownerName: "João Silva",
          mine: false,
          serves: "owner",
        }),
      ],
      computers: [MAC],
    });
    await renderApp(`/org/${ORG_ID}/settings/usage?tab=accounts`, { api });
    await settle(6);
    // The viewer's own, with the automatic name and no email: unnamed. Someone else's goes by its maker, never
    // the automatic "Claude 2".
    const [mine, joao] = accountRows();
    expect([mine, joao].map(rowTitle)).toEqual(["Conta sem nome", "Claude"]);
    expect([mine, joao].map(rowState)).toEqual(["", "Só João usa"]);
    // Only an account the viewer may use asks who uses it.
    expect(rowUses(mine).textContent).toBe("Adicionar agentes");
    expect(rowUses(joao)).toBeNull();
    // Inside a sentence the unnamed one goes by its maker.
    await click(rowUses(mine));
    const who = screen().getByRole("dialog", { name: "Quem usa Claude?" });
    await click(within(who).getByRole("button", { name: "Cancelar" }));
    // João's, opened: its permissions in sight, none that opens to change.
    await click(rowMain(joao));
    const his = screen().getByRole("dialog", { name: "Claude" });
    expect(his.textContent).toContain("Quem pode colocar agentes");
    expect(within(his).queryByRole("button", { name: /^Quem pode colocar agentes/ })).toBeNull();
    await click(within(his).getByRole("button", { name: "Fechar" }));
    await click(rowMain(mine));
    const row = within(screen().getByRole("dialog", { name: "Conta sem nome" })).getByRole("button", {
      name: /^Quem pode colocar agentes/,
    });
    expect(row.textContent).toContain("Todos");
    // Its page: what it means, then each choice.
    await click(row);
    const page = screen().getByRole("dialog", { name: "Quem pode colocar agentes" });
    expect(page.textContent).toContain("De quem os agentes podem pensar com esta conta.");
    await click(within(page).getByRole("radio", { name: /^Só você/ }));
    expect(state.calls.filter((c) => c.method === "machines.setAccountPermissions").map((c) => c.args)).toEqual([
      [ORG_ID, "acct_mine", { use: { mode: "owner", userIds: [], roleIds: [] } }],
    ]);
    // ‹ goes back to the account.
    await click(within(page).getByRole("button", { name: "Voltar" }));
    expect(screen().getByRole("dialog", { name: "Conta sem nome" })).toBeTruthy();
  });

  test("Agentes: checked ones think with it; unchecking says where one goes, Salvar puts on and takes off", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    fakeMachinesOf.get(api)?.setAiAccounts({
      accounts: [plan("acct_mine", { label: "Claude Team", usedBy: ["Ada"], usedByIds: [ADA_ID] })],
      computers: [MAC],
    });
    await renderApp(`/org/${ORG_ID}/settings/usage?tab=accounts`, { api });
    await settle(6);
    await click(rowMain(accountRows()[0]));
    await click(
      within(screen().getByRole("dialog", { name: "Conta sem nome" })).getByRole("button", { name: /^Agentes/ }),
    );
    const page = screen().getByRole("dialog", { name: "Agentes" });
    const ada = within(page).getByRole("checkbox", { name: /^Ada/ });
    const atlas = within(page).getByRole("checkbox", { name: /^Atlas/ });
    expect(ada.getAttribute("aria-checked")).toBe("true");
    expect(atlas.getAttribute("aria-checked")).toBe("false");
    expect(within(page).getByRole("button", { name: "Salvar" }).hasAttribute("disabled")).toBe(true);
    await click(ada);
    // No other account of the viewer's there: Ada goes back to the API.
    expect(page.textContent).toContain("Passa para a chave de API");
    await click(atlas);
    await click(within(page).getByRole("button", { name: "Salvar 2 mudanças" }));
    const applied = state.calls.filter(
      (c) => c.method === "agents.applySetup" && !(c.args[1] as { preview?: boolean }).preview,
    );
    expect(applied.map((c) => (c.args[1] as { agentIds: string[] }).agentIds)).toEqual([[ATLAS_ID]]);
    expect(state.calls.filter((c) => c.method === "machines.releaseAccountAgents").map((c) => c.args)).toEqual([
      [ORG_ID, "acct_mine", [ADA_ID]],
    ]);
    expect(screen().getByText("2 agentes mudaram.")).toBeTruthy();
  });
});

describe("Sua conta: the account's e-mail (ADR 0088 §2, addendum 2026-11-13)", () => {
  const open = async (state = seedState(), auth = createFakeAuth()) => {
    const view = await renderApp(`/org/${ORG_ID}/settings/account`, { api: createFakeApi(state), auth: auth.auth });
    await click(screen().getByRole("button", { name: /^E-mail/ }));
    return { ...view, state, auth, dialog: screen().getByRole("dialog", { name: "Mudar e-mail" }) };
  };
  const type = async (field: HTMLElement, value: string) => {
    await act(async () => fireEvent.change(field, { target: { value } }));
    await settle(2);
  };
  const changes = (state: ReturnType<typeof seedState>) =>
    state.calls.filter((c) => c.method === "account.changeEmail").map((c) => c.args[0]);

  test("the new address, then the code sent to the current one, then a link to the new address", async () => {
    const { state, dialog, router } = await open();
    // Kept in the address: a sign-in again comes back to it.
    expect(router.state.location.search).toMatchObject({ account: "email" });
    const change = () => within(dialog).getByRole("button", { name: "Mudar e-mail" });
    expect(change().hasAttribute("disabled")).toBe(true);
    await type(within(dialog).getByLabelText("Novo e-mail"), "walter@novo.example.com");
    await click(change());
    expect(changes(state)).toEqual([{ newEmail: "walter@novo.example.com" }]);
    const me = state.me?.user.email ?? "";
    expect(dialog.textContent).toContain(`Mandamos para ${me}. Vale por 10 minutos.`);
    expect(within(dialog).getByRole("button", { name: "Enviar outro em 1:00" }).hasAttribute("disabled")).toBe(true);
    expect(change().hasAttribute("disabled")).toBe(true);
    await type(within(dialog).getByLabelText("Código do e-mail"), "123 456");
    await click(change());
    expect(changes(state).at(-1)).toEqual({ newEmail: "walter@novo.example.com", code: "123456" });
    expect(dialog.textContent).toContain("Enviamos um link para walter@novo.example.com.");
  });

  test("a code refused says so under the code, and another address takes its own code", async () => {
    const state = seedState();
    const { dialog } = await open(state);
    await type(within(dialog).getByLabelText("Novo e-mail"), "walter@novo.example.com");
    await click(within(dialog).getByRole("button", { name: "Mudar e-mail" }));
    state.emailChangeError = new ApiError(400, "reauth.code_wrong", "That code isn't right.");
    await type(within(dialog).getByLabelText("Código do e-mail"), "111111");
    await click(within(dialog).getByRole("button", { name: "Mudar e-mail" }));
    expect(dialog.textContent).toContain("Código errado. Tente de novo.");
    expect((within(dialog).getByLabelText("Código do e-mail") as HTMLInputElement).value).toBe("");
    await type(within(dialog).getByLabelText("Novo e-mail"), "walter@outro.example.com");
    expect(within(dialog).queryByLabelText("Código do e-mail")).toBeNull();
  });

  test("can't open that inbox: a sign-in again instead, which comes back to the dialog with the address typed", async () => {
    const state = seedState();
    const fake = createFakeAuth();
    // Signed out for real: the sign-in page stays.
    const signOut = fake.auth.signOut;
    fake.auth.signOut = async () => {
      await signOut();
      state.me = null;
    };
    const { dialog, router } = await open(state, fake);
    await type(within(dialog).getByLabelText("Novo e-mail"), "walter@novo.example.com");
    await click(within(dialog).getByRole("button", { name: "Mudar e-mail" }));
    await click(within(dialog).getByRole("button", { name: "Não consegue abrir esse e-mail?" }));
    expect(dialog.textContent).toContain("Entre de novo e troque sem o código. Você volta para cá.");
    expect(within(dialog).queryByLabelText("Código do e-mail")).toBeNull();
    // The browser's address is the page's (the tests' router keeps its own).
    window.history.replaceState(null, "", router.state.location.href);
    await click(within(dialog).getByRole("button", { name: "Entrar de novo" }));
    expect(fake.calls.map((c) => c.method)).toContain("signOut");
    expect(router.state.location.pathname).toBe("/login");
    expect(String(router.state.location.search.redirect)).toContain("account=email");
    expect(sessionStorage.getItem("agentes.emailChangeAsk")).toBe("walter@novo.example.com");
  });

  test("back from signing in again, the dialog opens with the address typed, and changes without a code", async () => {
    sessionStorage.setItem("agentes.emailChangeAsk", "walter@novo.example.com");
    const state = seedState();
    state.emailChange = { status: "sent", email: "walter@novo.example.com" };
    const view = await renderApp(`/org/${ORG_ID}/settings/account?account=email`, { api: createFakeApi(state) });
    const dialog = screen().getByRole("dialog", { name: "Mudar e-mail" });
    expect((within(dialog).getByLabelText("Novo e-mail") as HTMLInputElement).value).toBe("walter@novo.example.com");
    expect(sessionStorage.getItem("agentes.emailChangeAsk")).toBeNull();
    await click(within(dialog).getByRole("button", { name: "Mudar e-mail" }));
    expect(dialog.textContent).toContain("Enviamos um link para walter@novo.example.com.");
    expect(view.router.state.location.search).toMatchObject({ account: "email" });
  });

  test("a current address never confirmed gets no code: the way on is a sign-in again, back to the dialog", async () => {
    const state = seedState();
    const fake = createFakeAuth();
    const signOut = fake.auth.signOut;
    fake.auth.signOut = async () => {
      await signOut();
      state.me = null;
    };
    state.emailChangeError = new ApiError(403, "reauth.sign_in", "Sign in again to change your email");
    const { dialog, router } = await open(state, fake);
    await type(within(dialog).getByLabelText("Novo e-mail"), "walter@novo.example.com");
    await click(within(dialog).getByRole("button", { name: "Mudar e-mail" }));
    expect(dialog.textContent).toContain("Entre de novo para confirmar que é você.");
    expect(within(dialog).queryByLabelText("Código do e-mail")).toBeNull();
    window.history.replaceState(null, "", router.state.location.href);
    await click(within(dialog).getByRole("button", { name: "Entrar de novo" }));
    expect(router.state.location.pathname).toBe("/login");
    expect(String(router.state.location.search.redirect)).toContain("account=email");
    expect(sessionStorage.getItem("agentes.emailChangeAsk")).toBe("walter@novo.example.com");
  });

  test("a server that sends no e-mail changes it at once, and a held address is said under it", async () => {
    const state = seedState();
    state.emailChange = { status: "changed", email: "walter@novo.example.com" };
    const { dialog } = await open(state);
    await type(within(dialog).getByLabelText("Novo e-mail"), "walter@novo.example.com");
    await click(within(dialog).getByRole("button", { name: "Mudar e-mail" }));
    expect(dialog.textContent).toContain("Agora você entra com walter@novo.example.com.");

    const held = seedState();
    held.emailChangeError = new ApiError(409, "email.held", "This address left another account a moment ago");
    cleanup();
    const second = await open(held);
    await type(within(second.dialog).getByLabelText("Novo e-mail"), "ana@example.com");
    await click(within(second.dialog).getByRole("button", { name: "Mudar e-mail" }));
    expect(second.dialog.textContent).toContain("Este e-mail acabou de sair de outra conta");
  });

  test("worst case: long addresses with nothing to break at, in German, at every step", async () => {
    const state = seedState();
    const current = "aleksandra.wisniewskakowalczyk@northwindindustriesholdings.example.com";
    const next = "bartholomew.fitzgeraldmontgomery@northwindindustriesholdings.example.com";
    if (state.me) state.me.user.email = current;
    const { dialog, services } = await open(state);
    await showIn(services, "de");
    await type(within(dialog).getByRole("textbox"), next);
    await click(within(dialog).getByRole("button", { name: "E-Mail ändern" }));
    expect(dialog.textContent).toContain(current);
    state.emailChangeError = new ApiError(429, "reauth.code_limit", "Too many codes for this email.");
    await type(within(dialog).getByLabelText("Code aus der E-Mail"), "123456");
    await click(within(dialog).getByRole("button", { name: "E-Mail ändern" }));
    await click(within(dialog).getByRole("button", { name: "Kein Zugriff auf dieses Postfach?" }));
    await click(within(dialog).getByRole("button", { name: "Code verwenden" }));
    state.emailChangeError = undefined;
    await type(within(dialog).getByLabelText("Code aus der E-Mail"), "654321");
    await click(within(dialog).getByRole("button", { name: "E-Mail ändern" }));
    expect(dialog.textContent).toContain(next);
  });

  test("worst case: a long address never confirmed, in German, gets the sign-in again instead of a code", async () => {
    const state = seedState();
    if (state.me) state.me.user.email = "aleksandra.wisniewskakowalczyk@northwindindustriesholdings.example.com";
    state.emailChangeError = new ApiError(403, "reauth.sign_in", "Sign in again to change your email");
    const { dialog, services } = await open(state);
    await showIn(services, "de");
    await type(
      within(dialog).getByRole("textbox"),
      "bartholomew.fitzgeraldmontgomery@northwindindustriesholdings.example.com",
    );
    await click(within(dialog).getByRole("button", { name: "E-Mail ändern" }));
    expect(dialog.textContent).toContain("Melde dich erneut an, um zu bestätigen, dass du es bist.");
    expect(within(dialog).getByRole("button", { name: "Erneut anmelden" })).toBeTruthy();
  });
});

describe("“Não fui eu”: the page the old address's notice opens", () => {
  test("only its button acts: the address comes back, and the way on is to sign in", async () => {
    const state = seedState({ me: null });
    await renderApp("/email-undo?token=tok-undo-1", { api: createFakeApi(state) });
    expect(screen().getByRole("heading", { name: "Trazer seu e-mail de volta?" })).toBeTruthy();
    // One sentence on the page, the rest of what the undo does behind its ⓘ.
    const lead = document.querySelector(".auth__lead") as HTMLElement;
    expect(lead.textContent).toContain("Todas as sessões são encerradas e a senha é apagada.");
    expect(within(lead).getByRole("button", { name: "O que mais muda" }).getAttribute("aria-describedby")).toBeTruthy();
    expect(lead.textContent).toContain("Os apps de IA são desconectados");
    expect(state.calls.filter((c) => c.method === "account.undoEmailChange")).toEqual([]);
    await click(screen().getByRole("button", { name: /Trazer de volta/ }));
    expect(state.calls.filter((c) => c.method === "account.undoEmailChange").map((c) => c.args)).toEqual([
      ["tok-undo-1"],
    ]);
    expect(screen().getByRole("heading", { name: "Seu e-mail voltou." })).toBeTruthy();
    expect(document.body.textContent).toContain("walter@example.com voltou a ser o e-mail da sua conta");
    expect(screen().getByRole("link", { name: "Entrar" }).getAttribute("href")).toBe(
      "/login?email=walter%40example.com",
    );
  });

  test("a link used, run out or broken says so, with the way into the app", async () => {
    const state = seedState({ me: null });
    state.undoError = new ApiError(404, "email.undo_gone", "This link expired or was already used");
    await renderApp("/email-undo?token=tok-old", { api: createFakeApi(state) });
    await click(screen().getByRole("button", { name: /Trazer de volta/ }));
    expect(screen().getByRole("heading", { name: "Este link não vale mais." })).toBeTruthy();
    expect(screen().getByRole("link", { name: "Abrir o agentes.chat" })).toBeTruthy();
    cleanup();
    await renderApp("/email-undo", { api: createFakeApi(seedState({ me: null })) });
    expect(screen().getByRole("heading", { name: "Este link não vale mais." })).toBeTruthy();
    expect(screen().queryByRole("button", { name: /Trazer de volta/ })).toBeNull();
  });

  test("worst case: a long address with nothing to break at, in German, back and taken", async () => {
    const back = "aleksandra.wisniewskakowalczyk@northwindindustriesholdings.example.com";
    // Back first: the geometry check measures one screen of each shape, and this one has the page's longest words.
    const done = seedState({ me: null });
    done.undoBack = back;
    const first = await renderApp("/email-undo?token=tok-worst", { api: createFakeApi(done) });
    await showIn(first.services, "de");
    await click(screen().getByRole("button", { name: /Zurückholen/ }));
    expect(document.body.textContent).toContain(`${back} ist wieder die E-Mail-Adresse deines Kontos`);
    // The way on, once: what the undo removed was said on the page before.
    expect(document.body.textContent).toContain("Leg zum Anmelden mit „Passwort vergessen“ ein neues Passwort fest.");
    cleanup();
    const state = seedState({ me: null });
    state.undoError = new ApiError(409, "email.undo_taken", "Another account has this address now", { email: back });
    const { services } = await renderApp("/email-undo?token=tok-worst-2", { api: createFakeApi(state) });
    await showIn(services, "de");
    await click(screen().getByRole("button", { name: /Zurückholen/ }));
    expect(document.body.textContent).toContain(back);
  });
});
