import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError, type MailAccount, type RoutineInput } from "@agenteschat/client";
import { defaultPolicy } from "@agenteschat/client/lib/mail";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { setNavigateAway } from "@/lib/navigate";
import { backToList, connectionLine, openConnection, openStore, pick, service } from "./catalog";
import { ADA_ID, ATLAS_ID, createFakeApi, fakeMailOf, ORG_ID, seedState } from "./fake-api";
import { MAIL_PROVIDERS } from "./fakes/mail";
import { addAgentApp, agentAppRow, openAgentApp, renderApp, routineRow, screen, settle } from "./render";

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));
const flow = () => screen().getAllByRole("dialog").at(-1) as HTMLElement;
/** Opens a select and picks an option. */
const choose = async (combobox: HTMLElement, option: string | RegExp) => {
  combobox.focus();
  await act(async () => fireEvent.keyDown(combobox, { key: "Enter" }));
  await click(screen().getByRole("option", { name: option }));
  await settle();
};

/** The routine's agents read these mailboxes (the rest stay "Sem acesso"). */
function reads(
  mail: NonNullable<ReturnType<typeof fakeMailOf.get>>,
  state: ReturnType<typeof seedState>,
  ids: string[],
) {
  for (const agent of state.agents)
    mail.agentMail.set(
      agent.id,
      new Map(
        ids.map((accountId) => [
          accountId,
          { accountId, level: "read" as const, canDelete: false, policy: defaultPolicy() },
        ]),
      ),
    );
}

/** A client with email on (Gmail/Outlook and IMAP), optionally with mailboxes already connected. */
function mailApi(accounts: Partial<MailAccount>[] = []) {
  const state = seedState({ connections: [] });
  const api = createFakeApi(state);
  const mail = fakeMailOf.get(api);
  if (!mail) throw new Error("no mail fake");
  mail.providers = structuredClone(MAIL_PROVIDERS);
  mail.accounts = accounts.map((a, i) => ({
    id: `mail-${i + 1}`,
    provider: "imap",
    via: "imap",
    address: `caixa${i + 1}@acme.com.br`,
    offActions: [],
    askActions: [],
    aliases: [],
    defaultFrom: null,
    label: `caixa${i + 1}@acme.com.br`,
    status: "active",
    lastError: null,
    preset: "icloud",
    createdAt: new Date(Date.now() - (10 - i) * 60_000).toISOString(),
    ownerUserId: state.me?.user.id ?? null,
    agents: [],
    ...a,
  }));
  return { state, api, mail };
}

/** Settings › Apps, then Open the app store: the store's dialog, its root. */
const openCatalog = async (api: ReturnType<typeof createFakeApi>, url = `/org/${ORG_ID}/settings/connectors`) => {
  await renderApp(url, { api });
  await settle(8);
  return openStore();
};
/** The store's categories, the dialog's sections. */
const tabs = (store: HTMLElement) => within(store).getByRole("navigation", { name: "Categorias" });
/** The names of the services listed in the store now. */
const listed = (store: HTMLElement) => [...store.querySelectorAll(".store-item__text b")].map((el) => el.textContent);
/** A service's line in the store, pressed: its page. */
const openLine = async (store: HTMLElement, name: string) => {
  const line = [...store.querySelectorAll(".store-item__open")].find(
    (el) => el.querySelector(".store-item__text b")?.textContent === name,
  ) as HTMLElement;
  await click(line);
  await settle(4);
  return service(name);
};
/** From the store, Manage apps at its top: back to Settings › Apps and what is connected. */
const backToSettings = async () => {
  const store = document.querySelector(".app-store") as HTMLElement;
  await click(within(store).getByRole("link", { name: "Gerenciar aplicativos" }));
  await settle(8);
};
/** Others' personal connections are folded rows: each opened, so its actions are in reach. */
const unfold = async () => {
  for (const row of document.querySelectorAll(".connected-row:not([open])"))
    await click(row.querySelector(".ac-foldrow__head") as Element);
};

describe("Apps → Email", () => {
  test("the Email tab: Gmail, Outlook, iCloud and Other email, each page saying how it connects", async () => {
    const { api } = mailApi();
    const store = await openCatalog(api);
    await click(within(tabs(store)).getByRole("button", { name: "E-mail" }));
    expect(listed(store)).toEqual(["Gmail", "Outlook", "iCloud", "Outro e-mail"]);
    const gmail = within(store).getByRole("button", { name: "Gmail" });
    expect(gmail.querySelector(".connector-icon__mark")?.getAttribute("style")).toContain("/connectors/gmail.svg");
    const list = store.textContent;
    // How it connects lives on the service's page.
    const google = (await openLine(store, "Gmail")).textContent;
    expect(google).toContain("Um clique");
    await backToList();
    const back = document.querySelector(".app-store") as HTMLElement;
    await click(within(tabs(back)).getByRole("button", { name: "E-mail" }));
    const apple = (await openLine(back, "iCloud")).textContent;
    expect(apple).toContain("Como conectaSenha de app");
    // No internal names in the copy.
    expect(`${list} ${google} ${apple}`).not.toMatch(/Composio|IMAP/);
  });

  test("a server without email shows no Email tab", async () => {
    const state = seedState({ connections: [] });
    const store = await openCatalog(createFakeApi(state));
    expect(within(tabs(store)).queryByRole("button", { name: "E-mail" })).toBeNull();
    expect(within(store).queryByRole("button", { name: "Conectar Gmail" })).toBeNull();
    expect(listed(store)).not.toContain("Gmail");
  });

  test("Gmail: 'Conectar com Google' leaves for the provider's page", async () => {
    const left: string[] = [];
    setNavigateAway((url) => left.push(url));
    const { api, state } = mailApi();
    const store = await openCatalog(api);
    await pick(store, "Gmail");
    expect(flow().textContent).toContain("Conectar Gmail");
    await click(within(flow()).getByRole("button", { name: "Conectar com Google" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "mail.connectComposio")?.args[1]).toEqual({
      provider: "gmail",
      desktop: false,
    });
    expect(left).toEqual(["https://composio.example/connect/gmail"]);
  });

  test("in the desktop app, Gmail's return comes back to the window: 'O que faz', or why it failed", async () => {
    const win = window as { __agentesDesktop?: unknown };
    win.__agentesDesktop = { version: "0.6.0", connectorReturn: true };
    try {
      setNavigateAway(() => {});
      const { api, state } = mailApi();
      await pick(await openCatalog(api), "Gmail");
      await click(within(flow()).getByRole("button", { name: "Conectar com Google" }));
      await settle(4);
      expect(state.calls.find((c) => c.method === "mail.connectComposio")?.args[1]).toEqual({
        provider: "gmail",
        desktop: true,
      });
      cleanup();

      const back = mailApi([{ provider: "gmail", via: "composio", preset: null, address: "new@example.com" }]);
      await renderApp(`/desktop/connector?org=${ORG_ID}&state=mail&code=connected`, { api: back.api });
      await settle(8);
      expect(screen().getByRole("dialog", { name: "O que new@example.com faz" })).toBeTruthy();
      cleanup();
      await renderApp(`/desktop/connector?org=${ORG_ID}&state=mail&code=failed`, { api: mailApi().api });
      await settle(8);
      expect(screen().getByText("Não deu para conectar o e-mail. Tente de novo.")).toBeTruthy();
    } finally {
      delete win.__agentesDesktop;
    }
  });

  test("iCloud: address and app password; a 422 says why in plain words; then o que faz → quem pode usar", async () => {
    const { api, state, mail } = mailApi();
    const store = await openCatalog(api);
    await pick(store, "iCloud");
    // What an app password is, the steps and the provider's page, said once: no tip line under them.
    expect(flow().textContent).toContain("O que é uma senha de app?");
    expect(within(flow()).getByRole("link", { name: "Abrir a página de iCloud" }).getAttribute("href")).toBe(
      "https://account.apple.com/account/manage",
    );
    expect(flow().textContent).not.toContain("Dica:");
    expect(within(flow()).queryByText("Avançado")).toBeNull();

    await click(within(flow()).getByRole("button", { name: "Conectar" }));
    expect(flow().textContent).toContain("Digite um e-mail válido");
    expect(flow().textContent).toContain("Cole a senha de app.");
    expect(state.calls.some((c) => c.method === "mail.connectImap")).toBe(false);

    await type(within(flow()).getByLabelText("Endereço de e-mail"), "ana@example.com");
    await type(within(flow()).getByLabelText("Senha de app"), "abcd-efgh-ijkl-mnop");
    mail.nextError = "auth";
    await click(within(flow()).getByRole("button", { name: "Conectar" }));
    await settle(4);
    // iCloud's own two things to check: the iCloud Mail address and an app password.
    expect(within(flow()).getByRole("alert").textContent).toBe(
      "O iCloud não aceitou. Confira se o endereço é o do Mail do iCloud, como nome@icloud.com, e se a senha é uma senha de app, não a da sua Conta Apple.",
    );
    // No error toast on top of the inline message.
    expect(screen().queryByText("auth")).toBeNull();

    await click(within(flow()).getByRole("button", { name: "Conectar" }));
    await settle(4);
    const connect = state.calls.filter((c) => c.method === "mail.connectImap").at(-1);
    expect(connect?.args[1]).toEqual({ preset: "icloud", address: "ana@example.com", password: "[redacted]" });
    // Its other addresses: none found, nothing changed, straight on.
    await settle(4);
    expect(screen().getByRole("dialog", { name: "Endereços de ana@example.com" })).toBeTruthy();
    await click(within(flow()).getByRole("button", { name: "Continuar" }));
    await settle(4);
    expect(state.calls.some((c) => c.method === "mail.update")).toBe(false);
    // Step 2: what it does, in the standard tool review (nothing to decide: all sorted).
    expect(screen().getByRole("dialog", { name: "O que ana@example.com faz" })).toBeTruthy();
    expect(within(flow()).getByRole("button", { name: /^E-mails/ })).toBeTruthy();
    expect(within(flow()).getByRole("button", { name: /^Pastas/ })).toBeTruthy();
    await click(within(flow()).getByRole("button", { name: "Continuar" }));
    // Step 3: a level per agent.
    await settle(4);
    expect(screen().getByRole("dialog", { name: "Quem pode usar ana@example.com" })).toBeTruthy();
    await click(
      within(within(flow()).getByRole("radiogroup", { name: "Nível de Ada" })).getByRole("radio", {
        name: "Ler e escrever",
      }),
    );
    await click(
      within(within(flow()).getByRole("radiogroup", { name: "Nível de Atlas" })).getByRole("radio", { name: "Ler" }),
    );
    await click(within(flow()).getByRole("button", { name: "Continuar" }));
    await settle(6);
    const sets = state.calls
      .filter((c) => c.method === "mail.setAgent")
      .map((c) => [c.args[1], (c.args[3] as { level: string }).level]);
    expect(sets).toEqual([
      [ADA_ID, "read_write"],
      [ATLAS_ID, "read"],
    ]);
    // Step 4: the rules, one agent at a time; Atlas only reads the inbox.
    expect(screen().getByRole("dialog", { name: "Regras em ana@example.com" })).toBeTruthy();
    await click(
      within(within(flow()).getByRole("radiogroup", { name: "Agente" })).getByRole("radio", { name: "Atlas" }),
    );
    await settle(4);
    await click(within(flow()).getByRole("checkbox", { name: "Caixa de entrada" }));
    await click(within(flow()).getByRole("button", { name: "Salvar regras" }));
    await settle(6);
    const rules = state.calls.filter((c) => c.method === "mail.setAgent").at(-1);
    expect(rules?.args[1]).toBe(ATLAS_ID);
    expect(rules?.args[3]).toEqual(
      expect.objectContaining({ level: "read", policy: expect.objectContaining({ folders: ["INBOX"] }) }),
    );
    // Back in Settings › Connectors, the new line: the mailbox and its address, nothing to do; its page says connected.
    await backToSettings();
    const row = connectionLine("iCloud");
    expect(row.textContent).toContain("ana@example.com");
    expect(row.querySelector('.store-state[data-s="wait"]')).toBeNull();
    const page = await openConnection("iCloud");
    expect(page.textContent).toContain("Conectado");
    expect(page.textContent).toContain("Conectado como ana@example.com");
    expect(within(page).getByRole("button", { name: "Quem usa ana@example.com" })).toBeTruthy();
  });

  test("iCloud with a Gmail address: where to find the iCloud Mail one, before sending; other emails keep their copy", async () => {
    const { api } = mailApi();
    const store = await openCatalog(api);
    await pick(store, "iCloud");
    const address = () => within(flow()).getByLabelText("Endereço de e-mail");
    const hint = () => document.getElementById(address().getAttribute("aria-describedby") ?? "")?.textContent ?? null;
    await type(address(), "Ana@Gmail.com");
    expect(hint()).toBe(
      "Use o endereço do Mail do iCloud, como nome@icloud.com, mesmo que a sua Conta Apple use o Gmail.",
    );
    await type(address(), "ana@hotmail.com");
    expect(hint()).toContain("use o Outlook");
    // Apple's domains and custom ones (iCloud+ domains) get no hint.
    for (const typed of ["ana@icloud.com", "ana@acme.com.br"]) {
      await type(address(), typed);
      expect(hint()).toBeNull();
    }
    cleanup();

    const other = mailApi();
    await pick(await openCatalog(other.api), "Outro e-mail");
    await type(within(flow()).getByLabelText("Endereço de e-mail"), "ana@gmail.com");
    expect(flow().textContent).not.toContain("Mail do iCloud");
    await type(within(flow()).getByLabelText("Senha de app"), "abcd-efgh-ijkl-mnop");
    other.mail.nextError = "auth";
    await click(within(flow()).getByRole("button", { name: "Conectar" }));
    await settle(4);
    expect(within(flow()).getByRole("alert").textContent).toBe(
      "O e-mail ou a senha de app não conferem. Confira e tente de novo.",
    );
  });

  test("iCloud with its own domain: the sent folder's addresses come filled in, then the default From", async () => {
    const { api, state, mail } = mailApi();
    mail.suggested = ["suporte@acme.com.br"];
    const store = await openCatalog(api);
    await pick(store, "iCloud");
    await type(within(flow()).getByLabelText("Endereço de e-mail"), "ana@icloud.com");
    await type(within(flow()).getByLabelText("Senha de app"), "abcd-efgh-ijkl-mnop");
    await click(within(flow()).getByRole("button", { name: "Conectar" }));
    await settle(6);
    const step = screen().getByRole("dialog", { name: "Endereços de ana@icloud.com" });
    expect(step.textContent).toContain("Os agentes respondem pelo endereço que recebeu o e-mail.");
    expect(step.textContent).toContain("Endereço principal: ana@icloud.com");
    expect(step.textContent).toContain("Achamos estes nos e-mails que você enviou.");
    const others = () => within(flow()).getByRole("list", { name: "Outros endereços desta caixa" });
    expect(others().textContent).toContain("suporte@acme.com.br");
    // Only addresses (a whole domain isn't an address to send from).
    await type(within(flow()).getByRole("textbox", { name: "Outros endereços desta caixa" }), "@acme.com.br");
    await click(within(flow()).getByRole("button", { name: "Adicionar em Outros endereços desta caixa" }));
    expect(flow().textContent).toContain("Use um e-mail, como contato@suaempresa.com.");
    await type(within(flow()).getByRole("textbox", { name: "Outros endereços desta caixa" }), "Vendas@acme.com.br");
    await click(within(flow()).getByRole("button", { name: "Adicionar em Outros endereços desta caixa" }));
    expect(others().textContent).toContain("vendas@acme.com.br");
    await choose(within(flow()).getByRole("combobox", { name: "E-mails novos saem de" }), "vendas@acme.com.br");
    await click(within(flow()).getByRole("button", { name: "Continuar" }));
    await settle(6);
    expect(state.calls.find((c) => c.method === "mail.update")?.args.slice(1)).toEqual([
      mail.accounts[0]?.id,
      { aliases: ["suporte@acme.com.br", "vendas@acme.com.br"], defaultFrom: "vendas@acme.com.br" },
    ]);
    expect(screen().getByRole("dialog", { name: "O que ana@icloud.com faz" })).toBeTruthy();
  });

  test("'Endereços' on a connected mailbox; an agent sends as one of them or automatically", async () => {
    const { api, state } = mailApi([{ address: "ana@icloud.com", aliases: ["suporte@acme.com.br"] }]);
    await renderApp(`/org/${ORG_ID}/settings/connectors`, { api });
    await settle(8);
    const page = await openConnection("iCloud");
    await click(within(page).getByRole("button", { name: "Endereços de ana@icloud.com" }));
    await settle(4);
    const dialog = screen().getByRole("dialog", { name: "Endereços de ana@icloud.com" });
    // Nothing changed yet: nothing to save.
    expect(within(dialog).getByRole("button", { name: "Salvar" }).hasAttribute("disabled")).toBe(true);
    const saved = within(dialog).getByRole("list", { name: "Outros endereços desta caixa" });
    await click(within(saved).getByRole("button", { name: "Remover suporte@acme.com.br" }));
    await click(within(dialog).getByRole("button", { name: "Salvar" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "mail.update")?.args.slice(1)).toEqual([
      "mail-1",
      { aliases: [], defaultFrom: null },
    ]);
    expect(screen().getByText("Endereços de ana@icloud.com salvos.")).toBeTruthy();
    cleanup();

    const other = mailApi([{ address: "ana@icloud.com", aliases: ["suporte@acme.com.br"] }]);
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=access`, { api: other.api });
    await settle(10);
    const row = await addAgentApp("ana@icloud.com");
    await click(within(row).getByRole("radio", { name: "Ler e escrever" }));
    await settle(4);
    const from = within(row).getByRole("combobox", { name: "Enviar como" });
    expect(from.textContent).toContain("Automático");
    await choose(from, "suporte@acme.com.br");
    await click(within(row).getByRole("button", { name: "Salvar" }));
    await settle(4);
    const call = other.state.calls.find((c) => c.method === "mail.setAgent");
    expect((call?.args[3] as { policy?: { fromAddress: string | null } } | undefined)?.policy?.fromAddress).toBe(
      "suporte@acme.com.br",
    );
  });

  test("each connect error has its own message", async () => {
    const { api, mail } = mailApi();
    const store = await openCatalog(api);
    await pick(store, "iCloud");
    await type(within(flow()).getByLabelText("Endereço de e-mail"), "ana@example.com");
    await type(within(flow()).getByLabelText("Senha de app"), "x");
    const said: string[] = [];
    for (const code of ["imap_unreachable", "smtp_unreachable", "tls", "blocked_host", "unknown"] as const) {
      mail.nextError = code;
      await click(within(flow()).getByRole("button", { name: "Conectar" }));
      await settle(3);
      said.push(within(flow()).getByRole("alert").textContent ?? "");
    }
    expect(new Set(said).size).toBe(5);
    expect(said[0]).toContain("servidor de entrada");
    expect(said[1]).toContain("servidor de saída");
  });

  test("back from Gmail (`?mail=connected&account=<id>`): that mailbox, even with a newer one and a slow list; then who uses it", async () => {
    const { api, state, mail } = mailApi([
      { address: "old@acme.com.br" },
      { provider: "gmail", via: "composio", preset: null, address: "came@example.com" },
      // Started and left on Microsoft's page: newer, still waiting.
      { provider: "outlook", via: "composio", preset: null, address: "", status: "pending" },
    ]);
    const list = mail.client.accounts;
    let arrive = () => {};
    const arrived = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    mail.client.accounts = async (orgId) => {
      await arrived;
      return list(orgId);
    };
    await renderApp(`/org/${ORG_ID}/settings/connectors?mail=connected&account=mail-2`, { api });
    await settle(8);
    expect(screen().queryByRole("dialog")).toBeNull();
    await act(async () => arrive());
    await settle(8);
    expect(screen().getByRole("dialog", { name: "O que came@example.com faz" })).toBeTruthy();
    await click(within(flow()).getByRole("button", { name: "Continuar" }));
    await settle(4);
    const who = screen().getByRole("dialog", { name: "Quem pode usar came@example.com" });
    const level = (agent: string) =>
      within(within(who).getByRole("radiogroup", { name: `Nível de ${agent}` }))
        .getAllByRole("radio")
        .find((r) => r.getAttribute("aria-checked") === "true")?.textContent;
    // A new mailbox is nobody's until it's chosen here.
    expect([level("Ada"), level("Atlas")]).toEqual(["Sem acesso", "Sem acesso"]);
    await click(
      within(within(who).getByRole("radiogroup", { name: "Nível de Ada" })).getByRole("radio", { name: "Ler" }),
    );
    await click(within(who).getByRole("button", { name: "Continuar" }));
    await settle(6);
    expect(
      state.calls
        .filter((c) => c.method === "mail.setAgent")
        .map((c) => [c.args[1], c.args[2], (c.args[3] as { level: string }).level]),
    ).toEqual([[ADA_ID, "mail-2", "read"]]);
    // Then the optional rules.
    expect(screen().getByRole("dialog", { name: "Regras em came@example.com" })).toBeTruthy();
  });

  test("back from Gmail without the account (`?mail=connected`): the newest mailbox; `failed` says so", async () => {
    const { api } = mailApi([
      { address: "old@acme.com.br" },
      { provider: "gmail", via: "composio", preset: null, address: "new@example.com" },
    ]);
    await renderApp(`/org/${ORG_ID}/settings/connectors?mail=connected`, { api });
    await settle(8);
    expect(screen().getByRole("dialog", { name: "O que new@example.com faz" })).toBeTruthy();
    cleanup();
    const other = mailApi();
    await renderApp(`/org/${ORG_ID}/settings/connectors?mail=failed`, { api: other.api });
    await settle(8);
    expect(screen().getByText("Não deu para conectar o e-mail. Tente de novo.")).toBeTruthy();
  });

  test("'O que faz': the standard review; reads only Consulta · Desligada, sends only Aprovação · Desligada", async () => {
    const { api, state } = mailApi([{ provider: "gmail", via: "composio", preset: null, address: "new@example.com" }]);
    await renderApp(`/org/${ORG_ID}/settings/connectors?mail=connected`, { api });
    await settle(8);
    const dialog = screen().getByRole("dialog", { name: "O que new@example.com faz" });
    await click(within(dialog).getByRole("button", { name: /^E-mails/ }));
    const levels = (name: string) =>
      within(within(dialog).getByRole("radiogroup", { name: `Nível de ${name}` }))
        .getAllByRole("radio")
        .map((r) => r.textContent);
    expect(levels("Ler e-mails")).toEqual(["Consulta", "Desligada"]);
    expect(levels("Enviar")).toEqual(["Aprovação", "Desligada"]);
    expect(levels("Organizar")).toEqual(["Muda", "Aprovação", "Desligada"]);
    const pick = (name: string, level: string) =>
      click(
        within(within(dialog).getByRole("radiogroup", { name: `Nível de ${name}` })).getByRole("radio", {
          name: level,
        }),
      );
    await pick("Enviar", "Desligada");
    await pick("Organizar", "Aprovação");
    await click(within(dialog).getByRole("button", { name: "Continuar" }));
    expect(state.calls.find((c) => c.method === "mail.update")?.args.slice(1)).toEqual([
      "mail-1",
      { offActions: ["send"], askActions: ["organize"] },
    ]);
  });

  test("someone else's mailbox: a bare row under others' personal ones, with only Remover, and no flow opens on it", async () => {
    const { api, state } = mailApi([
      {
        address: "joao@example.com",
        label: "joao@example.com",
        ownerUserId: "u-joao",
        agents: [{ agentId: ADA_ID, level: "read_write", canDelete: false }],
      },
    ]);
    await renderApp(`/org/${ORG_ID}/settings/connectors?mail=connected&account=mail-1`, { api });
    await settle(8);
    expect(screen().queryByRole("dialog", { name: "O que joao@example.com faz" })).toBeNull();
    const others = screen().getByRole("region", { name: /Pessoais de outras pessoas/ });
    expect(others.textContent).toContain("Pessoal de João");
    await unfold();
    expect(within(others).queryByRole("button", { name: /Quem usa|Ferramentas|Endereços/ })).toBeNull();
    await click(within(others).getByRole("button", { name: "Remover joao@example.com" }));
    await click(
      within(screen().getByRole("dialog", { name: "Remover joao@example.com?" })).getByRole("button", {
        name: "Remover",
      }),
    );
    await settle(4);
    expect(state.calls.find((c) => c.method === "mail.disconnect")?.args).toEqual([ORG_ID, "mail-1"]);
  });

  test("'Precisa reconectar': a new app password (PATCH), or Gmail signs in again", async () => {
    const left: string[] = [];
    setNavigateAway((url) => left.push(url));
    const { api, state } = mailApi([
      { address: "ana@example.com", status: "needs_reconnect" },
      { provider: "gmail", via: "composio", preset: null, address: "bia@example.com", status: "needs_reconnect" },
    ]);
    await renderApp(`/org/${ORG_ID}/settings/connectors`, { api });
    await settle(8);
    // What needs the person is on the line itself, with its button.
    const row = connectionLine("iCloud");
    expect(row.textContent).toContain("Precisa reconectar");
    expect(row.textContent).toContain("ana@example.com");
    await click(within(row).getByRole("button", { name: "Reconectar ana@example.com" }));
    const dialog = screen().getByRole("dialog", { name: "Reconectar ana@example.com" });
    await type(within(dialog).getByLabelText("Senha de app"), "nova-senha");
    await click(within(dialog).getByRole("button", { name: "Reconectar" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "mail.update")?.args.slice(1)).toEqual([
      "mail-1",
      { password: "[redacted]" },
    ]);
    await click(within(connectionLine("Gmail")).getByRole("button", { name: "Reconectar bia@example.com" }));
    await settle(4);
    // The same mailbox signs in again (a new one would be refused: the address is taken).
    expect(state.calls.find((c) => c.method === "mail.connectComposio")?.args[1]).toEqual({
      provider: "gmail",
      accountId: "mail-2",
      desktop: false,
    });
    expect(left).toEqual(["https://composio.example/connect/gmail"]);
  });

  test("Desconectar asks first", async () => {
    const { api, state } = mailApi([{ address: "ana@example.com" }]);
    await renderApp(`/org/${ORG_ID}/settings/connectors`, { api });
    await settle(8);
    await openConnection("iCloud");
    // The link names the address: two mailboxes of one provider share its name.
    await click(screen().getByRole("button", { name: "Desconectar ana@example.com" }));
    const confirm = screen().getByRole("dialog", { name: "Desconectar ana@example.com?" });
    await click(within(confirm).getByRole("button", { name: "Desconectar" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "mail.disconnect")?.args[1]).toBe("mail-1");
  });
});

describe("the agent's email rules", () => {
  test("'Enviar sem pedir aprovação' waits for 'Só enviar para'; Salvar sends level, delete and rules", async () => {
    const { api, state } = mailApi([{ address: "ana@example.com" }]);
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=access`, { api });
    await settle(10);
    const row = await addAgentApp("ana@example.com");
    // Added, it starts at "Ler".
    expect(within(row).getByRole("radio", { name: "Ler" }).getAttribute("aria-checked")).toBe("true");
    await click(within(row).getByRole("radio", { name: "Ler e escrever" }));
    await click(within(row).getByRole("switch", { name: /Pode apagar e-mails/ }));
    const auto = within(row).getByRole("switch", { name: /Enviar sem pedir aprovação/ });
    expect(auto.hasAttribute("disabled")).toBe(true);
    expect(row.textContent).toContain("Preencha “Só enviar para” antes.");
    // Folders come from the mailbox.
    await click(within(row).getByRole("checkbox", { name: "Clientes" }));
    // A wrong address is refused; an address and a domain go in.
    await type(within(row).getByLabelText("Só enviar para"), "nada");
    await click(within(row).getByRole("button", { name: "Adicionar em Só enviar para" }));
    expect(row.textContent).toContain("Use um e-mail ou @dominio.com.");
    await type(within(row).getByLabelText("Só enviar para"), "joao@cliente.com, @acme.com.br");
    await click(within(row).getByRole("button", { name: "Adicionar em Só enviar para" }));
    expect(within(row).getByRole("list", { name: "Só enviar para" }).textContent).toContain("@acme.com.br");
    expect(auto.hasAttribute("disabled")).toBe(false);
    await click(auto);
    // Reads from anyone and sends without asking: the warning.
    expect(row.textContent).toContain("um e-mail malicioso pode tentar enganar o agente");
    await type(within(row).getByLabelText("Limite de envios por dia"), "10");
    await click(within(row).getByRole("button", { name: "Salvar" }));
    await settle(4);
    const call = state.calls.find((c) => c.method === "mail.setAgent");
    expect(call?.args.slice(1, 3)).toEqual([ADA_ID, "mail-1"]);
    expect(call?.args[3]).toEqual({
      level: "read_write",
      canDelete: true,
      policy: {
        folders: ["Clientes"],
        senders: [],
        windowDays: null,
        allowedRecipients: ["joao@cliente.com", "@acme.com.br"],
        dailySendCap: 10,
        sendWithoutAsking: true,
        fromAddress: null,
      },
    });
    expect(screen().getByText("E-mail de Ada salvo.")).toBeTruthy();
    expect(agentAppRow("ana@example.com")?.textContent).toBe("ana@example.comLer e escrever");
  });

  test("someone else's mailbox: read-only, says who gives it, and an admin removes the agent's access", async () => {
    const { api, state, mail } = mailApi([
      {
        address: "joao@example.com",
        label: "joao@example.com",
        ownerUserId: "u-joao",
        agents: [{ agentId: ADA_ID, level: "read", canDelete: false }],
      },
    ]);
    mail.agentMail.set(
      ADA_ID,
      new Map([["mail-1", { accountId: "mail-1", level: "read", canDelete: false, policy: defaultPolicy() }]]),
    );
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=access`, { api });
    await settle(10);
    // The level is said, not picked.
    expect(agentAppRow("joao@example.com")?.textContent).toBe("joao@example.comPessoal de JoãoLer");
    const row = await openAgentApp("joao@example.com");
    expect(within(row).queryByRole("radiogroup")).toBeNull();
    expect(row.textContent).toContain("Só João dá acesso a esta caixa.");
    expect(within(row).queryByRole("button", { name: "Salvar" })).toBeNull();
    // It only reads: nothing to delete, so no switch for it.
    expect(within(row).queryByRole("switch", { name: /Pode apagar e-mails/ })).toBeNull();
    await click(within(row).getByRole("button", { name: "Remover acesso" }));
    await settle(4);
    const call = state.calls.find((c) => c.method === "mail.setAgent");
    expect(call?.args.slice(1, 3)).toEqual([ADA_ID, "mail-1"]);
    expect(call?.args[3]).toEqual({ level: "none", canDelete: false, policy: defaultPolicy() });
    expect(screen().getByText("Ada não tem mais acesso a joao@example.com.")).toBeTruthy();
  });

  test("a member who may not change the agent still gives it their own mailbox, and nothing else", async () => {
    const { api, state } = mailApi([{ address: "ana@example.com" }]);
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=access`, { api });
    await settle(10);
    const box = await addAgentApp("ana@example.com");
    await click(within(box).getByRole("button", { name: "Salvar" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "mail.setAgent")?.args[3]).toMatchObject({ level: "read" });
    expect(agentAppRow("ana@example.com")?.textContent).toBe("ana@example.comLer");
  });

  describe("'Pode apagar e-mails' under a level that only reads", () => {
    const at = async (canDelete: boolean) => {
      const { api, mail } = mailApi([{ address: "ana@example.com" }]);
      mail.agentMail.set(
        ADA_ID,
        new Map([["mail-1", { accountId: "mail-1", level: "read", canDelete, policy: defaultPolicy() }]]),
      );
      await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=access`, { api });
      await settle(10);
      return openAgentApp("ana@example.com");
    };
    test("off: no switch", async () => {
      expect(within(await at(false)).queryByRole("switch", { name: /Pode apagar e-mails/ })).toBeNull();
    });
    test("saved on: the switch is there, on, and stays under the pointer when turned off", async () => {
      const row = await at(true);
      const sw = within(row).getByRole("switch", { name: /Pode apagar e-mails/ });
      expect(sw.getAttribute("aria-checked")).toBe("true");
      expect(document.getElementById(sw.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
        "Mesmo ligado, cada exclusão pede aprovação, a não ser que o agente nunca pergunte.",
      );
      await click(sw);
      expect(
        within(row)
          .getByRole("switch", { name: /Pode apagar e-mails/ })
          .getAttribute("aria-checked"),
      ).toBe("false");
    });
  });

  test("a Gmail still connecting waits in Adicionar app; one to reconnect says so on its row, with the way out", async () => {
    const { api, mail } = mailApi([
      { provider: "gmail", via: "composio", preset: null, address: "", label: "", status: "pending" },
      { address: "ana@example.com", status: "needs_reconnect" },
    ]);
    mail.agentMail.set(
      ADA_ID,
      new Map([["mail-2", { accountId: "mail-2", level: "read", canDelete: false, policy: defaultPolicy() }]]),
    );
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=access`, { api });
    await settle(10);
    expect(agentAppRow("Gmail")).toBeNull();
    const add = screen().getByRole("button", { name: "Adicionar app" });
    add.focus();
    await act(async () => fireEvent.keyDown(add, { key: "Enter" }));
    await settle(4);
    const connecting = screen().getByRole("menuitem", { name: /Gmail/ });
    expect(connecting.textContent).toBe("GmailConectando");
    expect(connecting.hasAttribute("data-disabled")).toBe(true);
    await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
    await settle(2);
    // Needing reconnection: still a level to pick, and what it means.
    expect(agentAppRow("ana@example.com")?.textContent).toBe("ana@example.comPrecisa reconectarLer");
    const reconnect = await openAgentApp("ana@example.com");
    expect(reconnect.textContent).toContain("Os agentes só usam depois de reconectar.");
    expect(within(reconnect).getByRole("link", { name: "Abrir Aplicativos" }).getAttribute("href")).toBe(
      `/org/${ORG_ID}/settings/connectors`,
    );
    expect(within(reconnect).getByRole("radiogroup", { name: "Nível em ana@example.com" })).toBeTruthy();
  });

  test("a mailbox that sends says how many of its actions ask, unless its rules or the agent's level let them go", async () => {
    const line = async (sendWithoutAsking: boolean, approvalsLevel: "risky" | "never") => {
      cleanup();
      const { api, state, mail } = mailApi([{ address: "ana@example.com" }]);
      const ada = state.agents.find((a) => a.id === ADA_ID);
      if (ada) ada.approvalsLevel = approvalsLevel;
      const policy = { ...defaultPolicy(), allowedRecipients: ["@example.com"], sendWithoutAsking };
      mail.agentMail.set(
        ADA_ID,
        new Map([["mail-1", { accountId: "mail-1", level: "read_write", canDelete: false, policy }]]),
      );
      await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=access`, { api });
      await settle(10);
      return agentAppRow("ana@example.com")?.querySelector(".ac-setrow__status")?.textContent;
    };
    expect(await line(false, "risky")).toBe("Pergunta antes de 3 ações");
    expect(await line(true, "risky")).toBeUndefined();
    expect(await line(false, "never")).toBeUndefined();
  });

  test("a failed save says what happened; the generic line only for the unexpected", async () => {
    const { api } = mailApi([{ address: "ana@example.com" }]);
    const refusals = [
      new ApiError(404, "mail.account_not_found", "Mailbox not found"),
      new ApiError(400, "mail.from_not_mailbox", "fromAddress must be one of the mailbox's addresses"),
      new ApiError(403, "forbidden", "You don't have permission to do this"),
      new ApiError(500, "internal", "Something broke"),
    ];
    api.mail.setAgent = async () => {
      throw refusals.shift();
    };
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=access`, { api });
    await settle(10);
    const row = await addAgentApp("ana@example.com");
    const said: (string | null)[] = [];
    while (refusals.length > 0) {
      await click(within(row).getByRole("button", { name: "Salvar" }));
      await settle(4);
      said.push(within(row).getByRole("alert").textContent);
    }
    expect(said).toEqual([
      "Esta caixa de e-mail não está mais conectada. Conecte de novo em Aplicativos.",
      "“Enviar como” precisa ser um endereço desta caixa. Escolha outro.",
      "Você não tem permissão para isso.",
      "Não deu para salvar. Tente de novo.",
    ]);
  });

  test("removing the last recipient turns 'Enviar sem pedir aprovação' off", async () => {
    const { api, mail } = mailApi([{ address: "ana@example.com" }]);
    await mail.client.setAgent(ORG_ID, ADA_ID, "mail-1", {
      level: "read_write",
      canDelete: false,
      policy: {
        folders: [],
        senders: ["@acme.com.br"],
        windowDays: 30,
        allowedRecipients: ["@acme.com.br"],
        dailySendCap: 25,
        sendWithoutAsking: true,
        fromAddress: null,
      },
    });
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=access`, { api });
    await settle(10);
    const row = await openAgentApp("ana@example.com");
    // 4 rules: senders, window, recipients, send without asking.
    expect(row.querySelector("summary")?.textContent).toBe("Regras4");
    const auto = within(row).getByRole("switch", { name: /Enviar sem pedir aprovação/ });
    expect(auto.getAttribute("aria-checked")).toBe("true");
    const recipients = within(row).getByRole("list", { name: "Só enviar para" });
    await click(within(recipients).getByRole("button", { name: "Remover @acme.com.br" }));
    expect(auto.getAttribute("aria-checked")).toBe("false");
    expect(auto.hasAttribute("disabled")).toBe(true);
  });
});

describe("Rotinas: quando chegar um e-mail", () => {
  test("mailbox, inbox by default and filters; the card shows the mailbox and 'Precisa reconectar'", async () => {
    const { api, state, mail } = mailApi([{ address: "ana@example.com" }]);
    reads(mail, state, ["mail-1"]);
    const created: RoutineInput[] = [];
    const real = api.routines.create;
    api.routines.create = (orgId, input) => {
      created.push(input);
      return real(orgId, input);
    };
    await renderApp(`/org/${ORG_ID}/routines`, { api });
    await settle(8);
    await click(screen().getByRole("button", { name: "Criar" }));
    const dialog = screen().getByRole("dialog", { name: "Nova rotina" });
    await settle(4);
    await choose(within(dialog).getByRole("combobox", { name: "Quando" }), "Quando chegar um e-mail");
    await settle(4);
    expect(within(dialog).getByRole("combobox", { name: "Caixa de e-mail" }).textContent).toContain("ana@example.com");
    expect(within(dialog).getByRole("combobox", { name: "Pasta" }).textContent).toContain("Caixa de entrada");
    await type(within(dialog).getByLabelText("De"), "@cliente.com");
    await click(within(dialog).getByRole("button", { name: "Adicionar em De" }));
    await type(within(dialog).getByLabelText("Assunto contém"), " pedido ");
    await type(within(dialog).getByLabelText("O que fazer"), "Responda com o status do pedido.");
    await click(within(dialog).getByRole("button", { name: "Criar rotina" }));
    await settle(6);
    expect(created[0]?.trigger).toEqual({
      type: "email",
      accountId: "mail-1",
      folder: "INBOX",
      filter: { from: ["@cliente.com"], subject: "pedido" },
    });
    expect(state.calls.some((c) => c.method === "mail.folders")).toBe(true);
  });

  test("only the mailboxes the routine's agent reads; none read says so and where its access is given", async () => {
    const { api, state, mail } = mailApi([{ address: "ana@example.com" }, { address: "vendas@example.com" }]);
    reads(mail, state, ["mail-2"]);
    // What the agent reads answers late: until then neither select is an empty box.
    let release = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    const agentMail = api.mail.agent;
    api.mail.agent = async (orgId, agentId) => {
      await held;
      return agentMail(orgId, agentId);
    };
    await renderApp(`/org/${ORG_ID}/routines`, { api });
    await settle(8);
    await click(screen().getByRole("button", { name: "Criar" }));
    const dialog = screen().getByRole("dialog", { name: "Nova rotina" });
    await settle(4);
    await choose(within(dialog).getByRole("combobox", { name: "Quando" }), "Quando chegar um e-mail");
    await settle(6);
    const loading = within(dialog).getByRole("combobox", { name: "Caixa de e-mail" }) as HTMLButtonElement;
    expect([loading.textContent, loading.disabled]).toEqual(["Carregando…", true]);
    expect(within(dialog).getByRole("combobox", { name: "Pasta" }).textContent).toBe("Caixa de entrada");
    await act(async () => release());
    await settle(6);
    const box = within(dialog).getByRole("combobox", { name: "Caixa de e-mail" });
    expect(box.textContent).toContain("vendas@example.com");
    box.focus();
    await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
    await settle(2);
    expect(
      screen()
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["vendas@example.com"]);
    await act(async () => fireEvent.keyDown(screen().getAllByRole("option")[0] as HTMLElement, { key: "Escape" }));
    await settle(2);
    cleanup();

    const none = mailApi([{ address: "ana@example.com" }]);
    await renderApp(`/org/${ORG_ID}/routines`, { api: none.api });
    await settle(8);
    await click(screen().getByRole("button", { name: "Criar" }));
    const again = screen().getByRole("dialog", { name: "Nova rotina" });
    await settle(4);
    await choose(within(again).getByRole("combobox", { name: "Quando" }), "Quando chegar um e-mail");
    await settle(6);
    expect(within(again).queryByRole("combobox", { name: "Caixa de e-mail" })).toBeNull();
    const note = within(again).getByText(/ainda não lê nenhuma caixa de e-mail/);
    const link = within(note.closest("p") as HTMLElement).getByRole("link");
    expect(link.getAttribute("href")).toMatch(new RegExp(`/org/${ORG_ID}/agents/[^/?]+\\?tab=access`));
  });

  test("an email routine in the list: mail icon, the mailbox in words, 'Precisa reconectar'", async () => {
    const { api } = mailApi([{ address: "ana@example.com" }]);
    const real = api.routines.list;
    api.routines.list = async (orgId) => {
      const list = await real(orgId);
      const first = list[0];
      if (!first) return list;
      return [
        {
          ...first,
          id: "r-mail",
          name: "Pedidos por e-mail",
          trigger: {
            type: "email",
            accountId: "mail-1",
            folder: "Clientes",
            filter: {},
            status: "needs_reconnect",
          },
          nextRunAt: null,
        },
        ...list.slice(1),
      ];
    };
    await renderApp(`/org/${ORG_ID}/routines`, { api });
    await settle(8);
    const card = routineRow("Pedidos por e-mail");
    expect(card.textContent).toContain("Quando chegar um e-mail em ana@example.com (Clientes)");
    expect(card.textContent).toContain("Precisa reconectar");
  });
});

describe("Rotinas: quando chegar um e-mail no MillionSend (ADR 0130)", () => {
  test("offered where MillionSend is connected: the inbox's address and filters, then the card in words", async () => {
    const { api, state } = mailApi([]);
    // The routine's agent reads the connection: a routine can wait on it.
    for (const agent of state.agents)
      state.scopes[agent.id] = [...(state.scopes[agent.id] ?? []), { connectionId: "ms-1", scope: "custom:ms-1:read" }];
    api.customConnectors.list = async () => [
      {
        id: "ms-1",
        serverUrl: "https://api.millionsend.com/mcp",
        label: "MillionSend",
        accountLabel: null,
        authType: "oauth",
        iconUrl: null,
        status: "active",
        tools: [],
        events: ["millionsend.email.received"],
        reviewedAt: null,
        createdAt: "2026-11-01T00:00:00Z",
      },
    ];
    const created: RoutineInput[] = [];
    const real = api.routines.create;
    api.routines.create = (orgId, input) => {
      created.push(input);
      return real(orgId, input);
    };
    await renderApp(`/org/${ORG_ID}/routines`, { api });
    await settle(8);
    await click(screen().getByRole("button", { name: "Criar" }));
    const dialog = screen().getByRole("dialog", { name: "Nova rotina" });
    await settle(4);
    await choose(within(dialog).getByRole("combobox", { name: "Quando" }), /^Quando chegar um e-mail no MillionSend/);
    await settle(4);
    await type(within(dialog).getByLabelText("Endereço da caixa"), " Vendas@Loja.example ");
    await type(within(dialog).getByLabelText("Assunto contém"), "pedido");
    await type(within(dialog).getByLabelText("O que fazer"), "Responda o pedido.");
    await click(within(dialog).getByRole("button", { name: "Criar rotina" }));
    await settle(6);
    expect(created[0]?.trigger).toEqual({
      type: "connector",
      connectionId: "ms-1",
      event: "millionsend.email.received",
      inboxId: null,
      filter: { to: "vendas@loja.example", subject: "pedido" },
    });
    await settle(6);
    expect(screen().getByText("Quando chegar um e-mail em vendas@loja.example")).toBeTruthy();
  });

  test("an agent that can't read the connection: it says so and where its access is given, before saving", async () => {
    const { api } = mailApi([]);
    api.customConnectors.list = async () => [
      {
        id: "ms-1",
        serverUrl: "https://api.millionsend.com/mcp",
        label: "MillionSend",
        accountLabel: null,
        authType: "oauth",
        iconUrl: null,
        status: "active",
        tools: [],
        events: ["millionsend.email.received"],
        reviewedAt: null,
        createdAt: "2026-11-01T00:00:00Z",
      },
    ];
    await renderApp(`/org/${ORG_ID}/routines`, { api });
    await settle(8);
    await click(screen().getByRole("button", { name: "Criar" }));
    const dialog = screen().getByRole("dialog", { name: "Nova rotina" });
    await settle(4);
    await choose(within(dialog).getByRole("combobox", { name: "Quando" }), /^Quando chegar um e-mail no MillionSend/);
    await settle(6);
    const note = within(dialog).getByText(/ainda não lê o MillionSend/);
    expect(
      within(note.closest("p") as HTMLElement)
        .getByRole("link")
        .getAttribute("href"),
    ).toMatch(new RegExp(`/org/${ORG_ID}/agents/[^/?]+\\?tab=access`));
  });

  test("never offered without a MillionSend connection", async () => {
    const { api } = mailApi([]);
    await renderApp(`/org/${ORG_ID}/routines`, { api });
    await settle(8);
    await click(screen().getByRole("button", { name: "Criar" }));
    const dialog = screen().getByRole("dialog", { name: "Nova rotina" });
    await settle(4);
    const when = within(dialog).getByRole("combobox", { name: "Quando" });
    when.focus();
    await act(async () => fireEvent.keyDown(when, { key: "Enter" }));
    const options = within(screen().getByRole("listbox"));
    expect(options.getByRole("option", { name: /^Em um horário definido/ })).toBeTruthy();
    expect(options.queryByRole("option", { name: /MillionSend/ })).toBeNull();
  });
});
