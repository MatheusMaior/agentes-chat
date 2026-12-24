import { afterEach, describe, expect, test } from "bun:test";
import type { Credential } from "@agenteschat/client";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { localeInfo } from "@agenteschat/i18n/locale";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { detectedLocale } from "@/i18n";
import { setNavigateAway } from "@/lib/navigate";
import { addKey, chooseAi } from "./ai-picker";
import { aiRows, rowState, rowSub, rowTitle } from "./ai-rows";
import {
  connectedNames,
  connectionLine,
  connectorDialog,
  openConnection,
  openDialogs,
  openMenu,
  openRow,
  openService,
  openStore,
  pick,
  searchStore,
  shownToolGroups,
  toastAction,
  toasts,
} from "./catalog";
import { createFakeApi, OPENROUTER_KEY, OPENROUTER_MODELS, ORG_ID, seedState } from "./fake-api";
import { apiBudgets } from "./fakes/usage-overview";
import { pick as pickOption } from "./new-agent-flow";
import { shareRow, usageTab } from "./plan-rows";
import { renderApp, screen, settle, showIn } from "./render";

afterEach(() => cleanup());

/** Opens a key row's ⋯ menu in Settings › Chaves de provedor. */
async function keyMenu(label: string) {
  const button = screen().getByRole("button", { name: `Ações de ${label}` });
  button.focus();
  await act(async () => {
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.keyUp(button, { key: "Enter" });
  });
  await settle(2);
  return screen().getByRole("menu");
}

/** An API key's row in the one list of IA e uso, by its name. */
const keyRow = (name: string) =>
  aiRows().find((row) => rowTitle(row) === name && rowSub(row)?.startsWith("Chave de API"));

const go = async (state = seedState(), path = "settings") => {
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api: createFakeApi(state) });
  await settle(5);
  return { ...r, state };
};
const click = (el: Element) => act(async () => fireEvent.click(el));
/** The connectors store's page. */
/** The app store's dialog while it is open, else Settings › Apps' list. */
const storeOf = () => (document.querySelector(".app-store") ?? document.querySelector(".store")) as HTMLElement;
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));
/** The texts an element is described by, in order (an ⓘ's hidden text, a line under it). */
const describedBy = (el: Element) =>
  (el.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent);
/** The ⓘ named `About <label>`, and the hidden text it holds. */
const hintOf = (label: string, inside: HTMLElement = document.body) => {
  const button = screen()
    .getAllByRole("button", { name: `Sobre ${label}` })
    .find((b) => inside.contains(b));
  if (!button) throw new Error(`no ⓘ for ${label}`);
  const text = document.getElementById(button.getAttribute("aria-describedby") ?? "");
  return { button, text: text?.textContent, hidden: text?.hidden };
};

describe("Configurações do workspace", () => {
  test("organization context saves by itself with PATCH /settings (no save button)", async () => {
    const { state } = await go();
    expect(screen().getByRole("heading", { level: 2, name: "Workspace" })).toBeTruthy();
    expect(screen().queryByRole("button", { name: "Salvar organização" })).toBeNull();
    const field = screen().getByLabelText("Contexto do workspace");
    // Nothing typed or pasted is cut: the limit shows near it, never a native cap.
    expect(field.getAttribute("maxlength")).toBeNull();
    await type(field, "A Acme faz um app para clínicas.");
    await act(async () => fireEvent.blur(field));
    await settle(4);
    expect(state.calls.find((c) => c.method === "orgs.updateSettings")?.args[1]).toMatchObject({
      context: "A Acme faz um app para clínicas.",
    });
  });

  test("Geral: each row is its label and control; what a setting means is behind its ⓘ", async () => {
    await go();
    const org = screen().getByRole("region", { name: "Workspace" });
    expect(org.querySelectorAll(".ac-setrow__status")).toHaveLength(0);
    expect(hintOf("Fuso horário", org)).toMatchObject({
      text: "As rotinas e os resumos usam este fuso.",
      hidden: true,
    });
    // The context card: what it is and how to write it, in the title's ⓘ; no line under the title or the field.
    const context = screen().getByRole("region", { name: "O que os agentes sabem da Acme" });
    expect(hintOf("O que os agentes sabem da Acme", context).text).toBe(
      "Todo agente lê isto antes de cada conversa. Escreva como se explicasse a Acme para alguém que começou hoje.",
    );
    expect(context.querySelector(".ac-card__sub, .ac-card__foot")).toBeNull();
  });

  test("agents check what the team already did: on by default, one switch turns it off", async () => {
    const { state } = await go();
    const toggle = screen().getByRole("switch", { name: "Agentes conferem o que o time já fez" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    // What it does is the switch's description, from its ⓘ.
    const hint = hintOf("Agentes conferem o que o time já fez");
    expect(describedBy(toggle)).toEqual([hint.text]);
    expect(hint.text).toContain("Antes de mandar e-mail, mensagem ou abrir PR");
    expect(hint.hidden).toBe(true);
    await click(toggle);
    await settle(4);
    expect(state.calls.findLast((c) => c.method === "orgs.updateSettings")?.args[1]).toEqual({ actionCheck: false });
  });

  test("usage statistics: the installation's owner gets the switch and sees exactly what is sent", async () => {
    const { state } = await go(
      seedState({ telemetry: { enabled: true, envOff: false, report: { report: 1, people: { total: 3 } } } }),
    );
    const card = screen().getByRole("region", { name: "Estatísticas de uso" });
    const toggle = within(card).getByRole("switch", { name: "Enviar estatísticas de uso anônimas ao agentes.chat" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    // What is counted is the ⓘ's; no line under the switch while it can be changed.
    expect(describedBy(toggle)).toEqual([
      "Contagens como pessoas, agentes, tamanho das máquinas, tokens de IA usados, o volume de dados que os navegadores dos agentes enviam e recebem e com que rapidez os apps abrem e respondem. Nunca mensagens, arquivos, nomes ou sites.",
    ]);
    expect(card.querySelector(".ac-setrow__status")).toBeNull();
    await click(toggle);
    await settle(4);
    expect(state.calls.findLast((c) => c.method === "system.setTelemetry")?.args).toEqual([false]);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await click(within(card).getByRole("button", { name: "Ver o que é enviado" }));
    const dialog = screen().getByRole("dialog", { name: "O que é enviado" });
    expect(dialog.textContent).toContain('"total": 3');
  });

  test("usage statistics: with TELEMETRY=off the switch is off and the card says why; others never see it", async () => {
    await go(seedState({ telemetry: { enabled: true, envOff: true, report: { report: 1 } } }));
    const card = screen().getByRole("region", { name: "Estatísticas de uso" });
    const toggle = within(card).getByRole("switch", { name: "Enviar estatísticas de uso anônimas ao agentes.chat" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(toggle.hasAttribute("disabled")).toBe(true);
    // Locked: one line says where it was turned off.
    expect(card.querySelector(".ac-setrow__status")?.textContent).toBe(
      "Desligado nas configurações deste servidor (TELEMETRY=off).",
    );
    expect(describedBy(toggle)).toEqual([
      "Contagens como pessoas, agentes, tamanho das máquinas, tokens de IA usados, o volume de dados que os navegadores dos agentes enviam e recebem e com que rapidez os apps abrem e respondem. Nunca mensagens, arquivos, nomes ou sites.",
      "Desligado nas configurações deste servidor (TELEMETRY=off).",
    ]);
    cleanup();
    // Run by the desktop app on its own computer: the switch that turned it off is in the app.
    await go(seedState({ telemetry: { enabled: true, envOff: true, report: { report: 1, install: "desktop" } } }));
    const desktop = screen().getByRole("region", { name: "Estatísticas de uso" });
    expect(desktop.querySelector(".ac-setrow__status")?.textContent).toBe(
      "Desligado no app do agentes.chat no computador deste servidor (Configurações\u00a0›\u00a0Servidor neste Mac).",
    );
    expect(desktop.textContent).not.toContain("TELEMETRY=off");
    cleanup();
    // In that app, on that very computer: the line says so and the button opens its Server on this Mac, at the switch.
    const win = window as { __agentesDesktop?: unknown; __TAURI_INTERNALS__?: unknown };
    const asked: Record<string, unknown>[] = [];
    win.__agentesDesktop = { version: "0.20.0", settings: 1 };
    win.__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: { request?: Record<string, unknown> }) => {
        if (cmd !== "this_mac" || !args.request) return {};
        asked.push(args.request);
        return args.request.kind === "status" ? { orgs: [], agentsHere: true, local: true } : {};
      },
    };
    try {
      await go(seedState({ telemetry: { enabled: true, envOff: true, report: { report: 1, install: "desktop" } } }));
      const here = screen().getByRole("region", { name: "Estatísticas de uso" });
      expect(here.querySelector(".ac-setrow__status")?.textContent).toBe(
        "Desligado no app do agentes.chat deste computador.",
      );
      // Its way there on a line of its own under the row, not beside the switch.
      expect(here.querySelector(".ac-setrow__under")?.textContent).toBe("Abrir Servidor neste Mac");
      await click(within(here).getByRole("button", { name: "Abrir Servidor neste Mac" }));
      expect(asked).toContainEqual({ kind: "settings", section: "server", focus: "telemetry" });
      // An app from before This Mac's settings: its Preferences, on Servers.
      cleanup();
      win.__agentesDesktop = { version: "0.8.6" };
      await go(seedState({ telemetry: { enabled: true, envOff: true, report: { report: 1, install: "desktop" } } }));
      const before = screen().getByRole("region", { name: "Estatísticas de uso" });
      await click(within(before).getByRole("button", { name: "Abrir Servidor neste Mac" }));
      expect(asked).toContainEqual({ kind: "prefs", tab: "servers" });
    } finally {
      delete win.__agentesDesktop;
      delete win.__TAURI_INTERNALS__;
    }
    cleanup();
    await go();
    expect(screen().queryByRole("region", { name: "Estatísticas de uso" })).toBeNull();
  });

  test("Notificações: no phone gets them yet, so the row opens the phone app with a code", async () => {
    await go(seedState(), "settings/notifications");
    // How to turn them on is the ⓘ's, as on the rows beside it; the button keeps the name's line.
    const row = document.getElementById("notice-phone-help")?.closest(".ac-setrow") as HTMLElement;
    expect(document.getElementById("notice-phone-help")?.textContent).toBe("Ative no app do celular");
    expect(document.getElementById("notice-phone-status")).toBeNull();
    expect(row.textContent).not.toContain("›");
    // The button's word is short enough for the name's line; a screen reader hears what it opens.
    const open = within(row).getByRole("button", { name: "Abrir no celular" });
    expect(open.textContent).toBe("Abrir");
    await click(open);
    await settle(4);
    expect(screen().getByRole("dialog", { name: "Abrir em outro dispositivo" })).toBeTruthy();
  });

  test("Notificações: the Mac app's row offers the app in a browser, its own settings in the app", async () => {
    await go(seedState(), "settings/notifications");
    const row = document.getElementById("notice-mac-help")?.closest(".ac-setrow") as HTMLElement;
    const get = within(row).getByRole("link", { name: "Baixar" });
    expect(get.getAttribute("href")).toBe(`/org/${ORG_ID}/settings/download`);
    // In the app itself there is nothing to download.
    cleanup();
    const win = window as { __agentesDesktop?: unknown; __TAURI_INTERNALS__?: unknown };
    win.__agentesDesktop = { version: "0.8.6" };
    const asked: Record<string, unknown>[] = [];
    try {
      await go(seedState(), "settings/notifications");
      const inApp = document.getElementById("notice-mac-help")?.closest(".ac-setrow") as HTMLElement;
      expect(within(inApp).queryByRole("link")).toBeNull();
      // An app with its own settings: the row opens them where its notifications are chosen.
      cleanup();
      win.__agentesDesktop = { version: "0.20.0", settings: 1 };
      win.__TAURI_INTERNALS__ = {
        invoke: async (cmd: string, args: { request?: Record<string, unknown> }) => {
          if (cmd === "this_mac" && args.request) asked.push(args.request);
          return args.request?.kind === "status" ? { orgs: [] } : {};
        },
      };
      await go(seedState(), "settings/notifications");
      const withSettings = document.getElementById("notice-mac-help")?.closest(".ac-setrow") as HTMLElement;
      await click(within(withSettings).getByRole("button", { name: "Ajustes do app" }));
      expect(asked.at(-1)).toEqual({ kind: "settings", section: "app", focus: "notifications" });
    } finally {
      delete win.__agentesDesktop;
      delete win.__TAURI_INTERNALS__;
    }
  });

  test("connected connectors are listed; disconnect asks first", async () => {
    const { state } = await go(
      seedState({ githubApp: { installable: true, installations: [] } }),
      "settings/connectors",
    );
    const section = document.querySelector(".store") as HTMLElement;
    // Over the list, the way to the app store: a few services and Open the app store.
    expect(
      within(section.querySelector(".store-band") as HTMLElement).getByRole("button", { name: "Abrir a loja de apps" }),
    ).toBeTruthy();
    const github = screen().getByRole("region", { name: "Repositórios do GitHub" });
    expect(hintOf("Repositórios do GitHub", github).text).toBe(
      "Onde o app agentes.chat está instalado, os agentes abrem pull requests, issues, comentários e commits como o app, com o nome do agente e de quem pediu.",
    );
    expect(
      within(github)
        .getAllByText(/^Onde o app agentes.chat está instalado/)
        .map((el) => el.hidden),
    ).toEqual([true]);
    // A connected service is one line (its name, under it the account and its tools, who uses it) that opens its page.
    expect(connectedNames()).toEqual(["GitHub"]);
    const line = connectionLine("GitHub");
    // Nothing needs the person: no state on the line, who uses it instead of a button.
    expect(line.querySelector(".store-state")).toBeNull();
    expect(line.querySelector(".store-who")?.textContent).toBe("Nenhum agente ainda");
    expect(line.textContent).not.toContain("Conectado como");
    expect(within(section).queryByRole("button", { name: "Quem usa GitHub" })).toBeNull();
    // Its line opens its dialog: the account under its name, then who uses it and what they can do.
    const dialog = await openConnection("GitHub");
    expect(dialog.querySelector(".ac-dialog__desc")?.textContent).toBe("Conectado como acme");
    expect(within(dialog).getByRole("button", { name: /^Quem usa/ }).textContent).toContain("Nenhum agente ainda");
    expect(within(dialog).getByRole("button", { name: /^O que podem fazer/ }).textContent).toContain("3 ferramentas");
    // Signing in again and disconnecting are in its ⋯.
    const menu = await openMenu("Mais ações de GitHub");
    expect(within(menu).getByRole("menuitem", { name: "Reconectar" })).toBeTruthy();
    await click(within(menu).getByRole("menuitem", { name: "Desconectar" }));
    await settle(2);
    const ask = screen().getByRole("dialog", { name: "Desconectar GitHub?" });
    expect(ask.textContent).toContain("Nenhum agente usa agora.");
    await click(within(ask).getByRole("button", { name: "Desconectar" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "connectors.disconnect")?.args).toEqual([ORG_ID, "conn-gh"]);
    // Its dialog went with it: back on the list, which has nothing now.
    expect(openDialogs()).toEqual([]);
    expect((document.querySelector(".store") as HTMLElement).textContent).toContain("Conecte os apps do seu time");
  });

  test("add a connector from the searchable store with an API key, then see what it does", async () => {
    const { state } = await go(seedState(), "settings/connectors");
    const store = await openStore();
    expect(within(store).getByRole("heading", { name: "Loja de apps" })).toBeTruthy();
    await searchStore(store, "sentry");
    // Only Sentry stays, with its own Connect.
    expect(within(store).getAllByRole("listitem")).toHaveLength(1);
    await pick(store, "Sentry");
    const connect = screen().getByRole("dialog", { name: "Conectar Sentry" });
    // Sentry has no OAuth app on this server: API key only, asked for at once.
    expect(within(connect).queryByRole("button", { name: "Continuar no Sentry" })).toBeNull();
    await click(within(connect).getByRole("button", { name: "Conectar" }));
    expect(connect.textContent).toContain("Cole a chave de API (pelo menos 8 caracteres).");
    await type(within(connect).getByLabelText("Chave de API"), "sntrys_abcdef123");
    await click(within(connect).getByRole("button", { name: "Conectar" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "connectors.connectWithKey")?.args[1]).toEqual({
      connector: "sentry",
      apiKey: "[redacted]",
    });
    // Connecting ends in one notice, back on the store; what it does is in its dialog, under Ajustar.
    expect(openDialogs()).toEqual(["store"]);
    expect(toasts().at(-1)).toStartWith("Sentry conectado.");
    await toastAction("Ajustar");
    await openRow("O que podem fazer");
    // Built-in connector: the tools read-only, by what they do, readable names first; the technical one in its title.
    expect(shownToolGroups()).toEqual([{ level: "Só consultam", count: 1, tools: ["Buscar issues"] }]);
    expect((connectorDialog() as HTMLElement).querySelector(".conn-tool--still")?.getAttribute("title")).toContain(
      "search_issues",
    );
    await click(within(connectorDialog() as HTMLElement).getByRole("button", { name: "Fechar" }));
    await settle(2);
    // In the store it now reads as connected; Manage apps closes it onto Settings, where it's on the list.
    expect(within(store).getByText("Conectado")).toBeTruthy();
    await click(within(store).getByRole("link", { name: "Gerenciar aplicativos" }));
    await settle(6);
    expect(connectedNames()).toContain("Sentry");
  });

  test("Google Drive connects through Composio: straight to its page, no address or key of ours", async () => {
    const left: string[] = [];
    setNavigateAway((url) => left.push(url));
    const { state } = await go(seedState({ connections: [] }), "settings/connectors");
    const store = await openStore();
    // Its advanced settings say where it signs in, and ask for no address or key.
    await click(
      within(await openService(store, "Google Drive")).getByRole("button", { name: "Configurações avançadas" }),
    );
    await settle(4);
    const form = screen().getByRole("dialog", { name: "Conectar Google Drive" });
    expect(form.textContent).toContain("Você entra na página da Composio, em inglês, e volta para cá.");
    expect(within(form).queryByLabelText("Endereço do servidor MCP")).toBeNull();
    expect(within(form).queryByLabelText("Chave de API")).toBeNull();
    expect(within(form).getByRole("button", { name: "Continuar na Composio" })).toBeTruthy();
    await click(within(form).getByRole("button", { name: "Fechar" }));
    await settle(2);
    // Its Connect goes straight there.
    await pick(storeOf(), "Google Drive");
    expect(openDialogs()).toEqual(["store"]);
    expect(state.calls.find((c) => c.method === "customConnectors.connect")?.args[1]).toMatchObject({
      serverUrl: "https://backend.composio.dev/api/v3.1/toolkits/googledrive",
      label: "Google Drive",
    });
    expect(left).toEqual(["https://composio.example/connect/ca_1?state=s"]);
  });

  test("a key pasted under another maker: it asks whose it is and saves it there, by its name", async () => {
    const { state } = await go(seedState(), "settings/keys");
    // No reassurance on the page about how keys are kept.
    expect(screen().getByRole("region", { name: "Contas" }).textContent).not.toMatch(/cifrad/);
    const add = await addKey();
    const field = () => within(add).getByLabelText("Cole aqui");
    const paste = async (key: string) => {
      await type(field(), key);
      await act(async () => fireEvent.blur(field()));
    };
    const offered = () =>
      [...add.querySelectorAll('[role="alert"] button')].map((button) => button.textContent).filter(Boolean);

    // Any sk- key could be several makers'.
    await paste("sk-0123456789abcdef0123456789abcdef");
    expect(add.textContent).toContain("As chaves de API do Claude começam com sk-ant-.");
    expect(add.textContent).toContain("É de outro provedor?");
    expect(offered()).toEqual(["OpenAI", "DeepSeek", "Kimi", "MiniMax"]);
    // A shape only one maker has offers that one; Z.ai and MiniMax publish none for theirs. Joined at run time: a
    // literal key shape reads as a real key to the secret scan.
    for (const [key, makers] of [
      ["AQ.Ab8RN6LxSampleOnlyKey_0123456789", ["Gemini"]],
      [["sk", "or", "v1", "0123456789abcdef".repeat(4)].join("-"), ["OpenRouter"]],
      [["user", "x".repeat(24)].join("_"), ["Z.ai", "MiniMax", "Command Code"]],
    ] as const) {
      await paste(key);
      expect(offered()).toEqual([...makers]);
    }
    // MiniMax also sells a plan: its sk-cp- keys are refused here.
    await chooseAi(add, "MiniMax", true);
    await paste("sk-cp-abcdefghijklmnopqrst");
    expect(add.textContent).toContain("As que começam com sk-cp- são do plano");
    expect(within(add).getByRole("button", { name: "Salvar chave" }).hasAttribute("disabled")).toBe(true);

    await chooseAi(add, "Claude", true);
    await paste("sk-0123456789abcdef0123456789abcdef");
    await click(within(add).getByRole("button", { name: "DeepSeek" }));
    expect(add.textContent).not.toContain("É de outro provedor?");
    expect(within(add).getByRole("link", { name: "Abrir platform.deepseek.com" }).getAttribute("href")).toBe(
      "https://platform.deepseek.com/api_keys",
    );
    await click(within(add).getByRole("button", { name: "Salvar chave" }));
    await settle(6);
    expect(state.calls.find((c) => c.method === "agents.addCredential")?.args[1]).toEqual({
      provider: "deepseek",
      label: "DeepSeek",
      apiKey: "[redacted]",
    });
    expect(within(add).getByRole("heading", { name: "Quem usa DeepSeek?" })).toBeTruthy();
  });

  test("Mais opções: a key's own name, and the one Claude Console workspace it is for", async () => {
    const { state } = await go(seedState(), "settings/keys");
    const add = await addKey();
    const more = within(add).getByText("Mais opções").closest("details") as HTMLDetailsElement;
    // Closed: what most people never need.
    expect(more.open).toBe(false);
    const name = within(more).getByLabelText("Nome da chave");
    expect(name.getAttribute("placeholder")).toBe("Ex.: Claude da Acme");
    const workspace = within(more).getByLabelText("ID do workspace no Claude Console");
    expect(workspace.getAttribute("placeholder")).toBe("Opcional");
    expect(hintOf("ID do workspace no Claude Console", add).text).toBe(
      "Só para uma chave que vale em mais de um workspace. O ID começa com wrkspc_.",
    );
    // The name's example is the chosen maker's; the workspace is Claude's alone.
    await chooseAi(add, "MiniMax", true);
    expect(within(more).getByLabelText("Nome da chave").getAttribute("placeholder")).toBe("Ex.: MiniMax da Acme");
    expect(within(more).queryByLabelText("ID do workspace no Claude Console")).toBeNull();
    await chooseAi(add, "Claude", true);
    await type(within(more).getByLabelText("Nome da chave"), "Claude do suporte");
    await type(within(more).getByLabelText("ID do workspace no Claude Console"), " wrkspc_01acme ");
    await type(within(add).getByLabelText("Cole aqui"), "sk-ant-api03-abcdefghijklmnop");
    await click(within(add).getByRole("button", { name: "Salvar chave" }));
    await settle(6);
    expect(state.calls.find((c) => c.method === "agents.addCredential")?.args[1]).toEqual({
      provider: "anthropic",
      label: "Claude do suporte",
      apiKey: "[redacted]",
      workspaceId: "wrkspc_01acme",
    });
    expect(within(add).getByRole("heading", { name: "Quem usa Claude do suporte?" })).toBeTruthy();
  });

  test("a key its maker refuses: nothing saved, the maker's words on a screen of their own, the page that fixes it", async () => {
    const said = "You exceeded your current quota.";
    const { state } = await go(
      seedState({ keyRefusal: "provider_key_no_credit", keyRefusalParams: { provider: "OpenAI", said } }),
      "settings/keys",
    );
    const before = state.credentials.length;
    const add = await addKey();
    await chooseAi(add, "OpenAI", true);
    await type(within(add).getByLabelText("Cole aqui"), "sk-proj-abcdefghijklmnop1234");
    await click(within(add).getByRole("button", { name: "Salvar chave" }));
    await settle(4);
    expect(within(add).getByRole("heading", { name: "A chave não funcionou" })).toBeTruthy();
    expect(add.textContent).toContain("OpenAI diz que esta chave está sem crédito");
    expect(add.textContent).toContain(said);
    expect(within(add).getByRole("link", { name: "Abrir platform.openai.com" }).getAttribute("href")).toBe(
      "https://platform.openai.com/settings/organization/billing/overview",
    );
    expect(state.credentials.length).toBe(before);
    // Again: the maker stays, its field empty.
    await click(within(add).getByRole("button", { name: "Tentar de novo" }));
    await settle(3);
    expect(within(add).getByRole("combobox", { name: "Provedor" }).textContent).toBe("OpenAI");
    expect((within(add).getByLabelText("Cole aqui") as HTMLInputElement).value).toBe("");
  });

  test("Modelos do Automático: with an OpenRouter key, each size of task gets a model of its own or the default", async () => {
    // A model OpenRouter stopped listing: the tier runs on the default, so it reads as the default.
    const seeded = seedState({
      extraModels: OPENROUTER_MODELS,
      autoModels: { openrouter: { medium: "acme/retired" } },
    });
    seeded.credentials.push(OPENROUTER_KEY);
    const { state } = await go(seeded, "settings/keys");
    const accounts = screen().getByRole("region", { name: "Contas" });
    expect(hintOf("Modelos do Automático", accounts).text).toBe("Cada tarefa usa um destes, conforme a dificuldade.");
    await click(within(accounts).getByRole("button", { name: "Escolher" }));
    const dialog = screen().getByRole("dialog", { name: "Modelos do Automático" });
    const field = (name: string) => within(dialog).getByRole("combobox", { name });
    expect(["Tarefas rápidas", "Trabalho do dia a dia", "Trabalho difícil"].map((n) => field(n).textContent)).toEqual([
      "Padrão · DeepSeek: DeepSeek Flash Latest",
      "Padrão · Z.ai: GLM Latest",
      "Padrão · Claude Sonnet Latest",
    ]);
    await click(field("Trabalho difícil"));
    const search = screen().getByRole("combobox", { name: "Buscar modelos" });
    await type(search, "glm 5.3");
    await act(async () => fireEvent.keyDown(search, { key: "Enter" }));
    expect(field("Trabalho difícil").textContent).toContain("Z.ai: GLM 5.3");
    await click(within(dialog).getByRole("button", { name: "Salvar" }));
    await settle(4);
    // Only what changed: the tier picked, and the dropped model cleared.
    expect(state.calls.find((c) => c.method === "orgs.updateSettings")?.args[1]).toEqual({
      autoModels: { openrouter: { medium: null, large: "z-ai/glm-5.3" } },
    });
    expect(state.autoModels).toEqual({ openrouter: { large: "z-ai/glm-5.3" } });
    expect(document.body.textContent).toContain("Modelos salvos.");
  });

  test("provider keys: default marked; rotate keeps the key; the default can't be deleted; usage by kind", async () => {
    const { state, router } = await go(seedState(), "settings/keys");
    const accounts = () => screen().getByRole("region", { name: "Contas" });
    expect(rowSub(keyRow("Claude da Acme"))).toBe("Chave de API · Padrão do workspace · Termina em 7f2a");
    // Platform key not offered by this server: not mentioned.
    expect(accounts().textContent).not.toContain("chave do Claude deste servidor");
    // The default key can go too: its dialog says what happens. The row's actions are in its ⋯ menu.
    const menu = await keyMenu("Claude da Acme");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["Trocar a chave", "Apagar"]);
    await click(within(menu).getByRole("menuitem", { name: "Trocar a chave" }));
    const rotate = screen().getByRole("dialog", { name: "Trocar Claude da Acme" });
    expect(rotate.textContent).toContain("Os agentes que usam esta chave passam para a nova na hora.");
    await type(within(rotate).getByLabelText("Chave da API"), "sk-ant-api03-new-key-9999");
    await click(within(rotate).getByRole("button", { name: "Trocar a chave" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "agents.rotateCredential")?.args[1]).toBe("cred-1");
    expect(rowSub(keyRow("Claude da Acme"))).toContain("Termina em 9999");

    // Another provider's key, then make it the default and delete the old one.
    const add = await addKey();
    await chooseAi(add, "OpenAI", true);
    await type(within(add).getByLabelText("Cole aqui"), "sk-proj-abcdefghijklmnop1234");
    await click(within(add).getByRole("button", { name: "Salvar chave" }));
    await settle(6);
    expect(state.calls.find((c) => c.method === "agents.addCredential")?.args[1]).toMatchObject({
      provider: "openai",
      label: "OpenAI",
    });
    // Who uses it: nobody for now, it stays on the list.
    await click(within(add).getByRole("button", { name: "Deixar de reserva" }));
    await settle(4);
    await click(within(await keyMenu("OpenAI")).getByRole("menuitem", { name: "Tornar padrão" }));
    await settle(4);
    expect(state.calls.filter((c) => c.method === "orgs.updateSettings").at(-1)?.args[1]).toEqual({
      defaultCredentialId: state.credentials[1]?.id,
    });
    await click(within(await keyMenu("Claude da Acme")).getByRole("menuitem", { name: "Apagar" }));
    await click(
      within(screen().getByRole("dialog", { name: "Apagar Claude da Acme?" })).getByRole("button", { name: "Apagar" }),
    );
    await settle(4);
    expect(state.calls.find((c) => c.method === "agents.removeCredential")?.args).toEqual([
      ORG_ID,
      "cred-1",
      true,
      true,
    ]);
    await act(() =>
      router.navigate({ to: "/org/$orgId/settings/$section", params: { orgId: ORG_ID, section: "usage" } }),
    );
    await settle(4);
    // On Contas de IA, the computer's own sign-in is a line of its own that opens to its windows with every agent's
    // part (ADR 0063); Uso holds the API per agent.
    const head = screen().getByRole("button", { name: /^A conta que os seus agentes dividem/ });
    // Its name, plan and one meter, the fullest window. One computer: it isn't named.
    const own = head.closest<HTMLElement>(".ai-row") as HTMLElement;
    expect([rowTitle(own), rowSub(own), rowState(own)]).toEqual([
      "A conta que os seus agentes dividem",
      "Max",
      "5h 62%",
    ]);
    expect(within(own).getAllByRole("meter")).toHaveLength(1);
    await click(head);
    const plans = screen().getAllByRole("dialog").at(-1) as HTMLElement;
    expect(plans.textContent).not.toContain("MacBook");
    // The logo names the maker: no line saying it again.
    expect(plans.textContent).not.toContain("Claude Code");
    // The week's bar splits by agent, over one list that says whose each colour is.
    expect(within(plans).getByRole("meter", { name: "Semana" }).getAttribute("aria-valuenow")).toBe("41");
    expect(within(plans).getByRole("meter", { name: "Semana" }).querySelectorAll(".ac-meter__seg").length).toBe(2);
    expect(plans.textContent).not.toContain("Ada ≈ 30%");
    expect([...plans.querySelectorAll(".plan-shares__row")].map(shareRow)).toEqual([
      "Ada · 30% · 4,5 mi tokens",
      "Atlas · 11% · 600 mil tokens",
    ]);
    expect(plans.textContent).toContain("5,1 mi tokens este mês · ≈ US$\u00a092,00 pelo preço da API");
    await act(async () => fireEvent.keyDown(plans, { key: "Escape" }));
    await settle(2);
    await usageTab();
    const api = screen().getByRole("region", { name: "API do workspace" });
    // A row is the agent, its bar in its own colour, its share of the budget and the money: no other words.
    expect([...api.querySelectorAll(".plan-api__row")].map((r) => r.textContent)).toEqual([
      "Atlas23%US$\u00a011,50 de US$\u00a050,00",
    ]);
    const atlas = within(api).getByRole("meter", { name: "Orçamento usado de Atlas" });
    expect(atlas.getAttribute("aria-valuenow")).toBe("23");
    expect(atlas.dataset.fill).toBe("");
    expect(atlas.style.getPropertyValue("--meter-deep")).not.toBe("");
    // Admins also see the API's spend by kind, and the default budget.
    const usage = screen().getByRole("region", { name: "Gastos da API por tipo" });
    expect(usage.textContent).toContain("Agentes154 chamadasUS$\u00a015,40");
    expect(usage.textContent).toContain("Roteador80 chamadasUS$\u00a00,50");
    const fallback = screen().getByRole("region", { name: "Orçamento padrão dos agentes" });
    const field = within(fallback).getByLabelText("Orçamento mensal por agente (US$)") as HTMLInputElement;
    expect(field.value).toBe("50");
    // Who it applies to and who sees amounts: the field's ⓘ, which also describes the field.
    expect(describedBy(field)).toEqual([
      "Agentes sem orçamento próprio usam este. O de cada agente muda na página dele. Admins veem valores e membros veem porcentagens.",
    ]);
    await act(async () => fireEvent.change(field, { target: { value: "80" } }));
    await click(within(fallback).getByRole("button", { name: "Salvar" }));
    await settle(4);
    expect(state.calls.findLast((c) => c.method === "orgs.updateSettings")?.args[1]).toEqual({
      defaultAgentBudgetUsd: 80,
    });
    // An admin who isn't the server's owner: no Jev anywhere (its key is the owner's, jev.test.tsx).
    expect(document.body.textContent).not.toMatch(/jev|typesafe/i);
  });

  test("on the Cloud, an admin's AI accounts say nothing about who picks the agents or Jev", async () => {
    const state = seedState({
      aiStatus: {
        any: true,
        agents: [],
        routing: { by: "jev", mine: "jev", model: null, noSmallModel: null },
        checks: { by: "jev", model: null, plan: null },
        apiKey: true,
      },
    });
    await go(state, "settings/keys");
    expect(screen().queryByRole("region", { name: "Jev" })).toBeNull();
    expect(document.body.textContent).not.toMatch(/jev|typesafe|quem responde cada mensagem|confere cada resposta/i);
  });

  test("members see only their own settings: no Geral, roles, GIFs or voice, never the workspace's keys or money", async () => {
    const state = seedState();
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    await go(state);
    // The sub-nav only lists what a member can open (each link's words, after its icon or my face).
    const nav = screen().getByRole("navigation", { name: "Seções das configurações" });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((l) => l.lastChild?.textContent),
    ).toEqual([
      // With their notifications and their AI apps (ADR 0119) as its tabs.
      "Sua conta",
      "Aparência",
      // The people, where a member who may not invite suggests someone (ADR 0090).
      "Pessoas",
      // The AI accounts and their meters, in percentages (ADR 0063).
      "IA e uso",
      "Aplicativos",
      // Their own logins, keys and contacts (ADR 0144).
      "Cofre",
    ]);
    // What no entry holds is under Advanced: who approves for them first, the devices on a self-hosted server, and
    // AGPL's legal notices and the attribution, for everyone (the section 7(b) term in NOTICE).
    await click(within(nav).getByRole("button", { name: "Avançado" }));
    expect(
      within(nav)
        .getAllByRole("link")
        .slice(6)
        .map((l) => l.lastChild?.textContent),
    ).toEqual(["Aprovações", "Dispositivos", "Sobre o agentes.chat"]);
    // Settings opens on their account: what the agents know of the workspace is not theirs to read.
    expect(screen().queryByLabelText("O que os agentes sabem da Acme")).toBeNull();
    expect(document.body.textContent).not.toContain("Acme builds rockets");
    cleanup();
    await go(state, "settings/connectors");
    // Their own connections only: the team's side has no Adicionar for them.
    await click(screen().getByRole("radio", { name: /Equipe/ }));
    expect(screen().queryByRole("button", { name: "Adicionar conector" })).toBeNull();
    cleanup();
    // IA e uso: the plans in percentages, never the workspace's keys, money or report.
    await go(state, "settings/usage?tab=accounts");
    expect(screen().queryByRole("region", { name: "Chaves de API" })).toBeNull();
    const plans = screen().getByRole("region", { name: "Contas" });
    expect(within(plans).getByRole("meter", { name: "5 horas" }).getAttribute("aria-valuenow")).toBe("62");
    expect(screen().queryByRole("region", { name: "Chaves de API" })).toBeNull();
    expect(screen().queryByRole("region", { name: "Gastos da API por tipo" })).toBeNull();
    expect(screen().queryByRole("region", { name: "Orçamento padrão dos agentes" })).toBeNull();
    expect(document.body.textContent).not.toContain("US$");
    cleanup();
    // A section they can't open (its storage, Geral, roles) falls back to their account.
    for (const gone of ["settings/storage", "settings/general", "settings/roles"]) {
      await go(state, gone);
      expect(screen().queryByRole("region", { name: "Armazenamento" })).toBeNull();
      expect(screen().queryByRole("heading", { level: 2, name: "Geral" })).toBeNull();
      cleanup();
    }
  });

  test("Plano e cobrança: only where a billing service runs, for owners and admins, opened there signed in", async () => {
    const left: string[] = [];
    setNavigateAway((url) => left.push(url));
    const nav = () => within(screen().getByRole("navigation", { name: "Seções das configurações" }));
    await go();
    expect(nav().queryByRole("link", { name: "Plano e cobrança" })).toBeNull();
    cleanup();

    const state = seedState();
    state.authConfig = { ...state.authConfig, billingUrl: "https://billing.example.com" };
    await go(state, "settings/billing");
    // Its own address opens the page that holds it, at it: the entry the list marks is the page shown.
    expect(nav().queryByRole("link", { name: "Plano e cobrança" })).toBeNull();
    expect(nav().getByRole("link", { name: "IA e uso" }).getAttribute("aria-current")).toBe("page");
    expect(screen().getByRole("heading", { level: 2, name: "IA e uso" })).toBeTruthy();
    expect(screen().getByRole("heading", { level: 2, name: "Plano e cobrança" })).toBeTruthy();
    expect(document.body.textContent).toContain("O plano, o cartão e as faturas, numa página nossa fora do app.");
    await click(screen().getByRole("button", { name: "Abrir plano e cobrança" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "orgs.billingLink")?.args).toEqual([ORG_ID, "settings"]);
    // The app's theme rides along, outside the signed token, for the billing service's pages to open in.
    expect(left).toEqual(["https://billing.example.com/link?t=settings&theme=light"]);
    cleanup();

    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    await go(state, "settings/billing");
    expect(nav().queryByRole("link", { name: "Plano e cobrança" })).toBeNull();
    expect(screen().getByRole("heading", { level: 2, name: "Sua conta" })).toBeTruthy();
  });

  test("AI and usage: the API card's percent turns amber near an agent's stop and red past it, each bar its agent's colour", async () => {
    await go(apiBudgets(seedState()), "settings/usage?tab=usage");
    const api = screen().getByRole("region", { name: "API do workspace" });
    const rows = [...api.querySelectorAll<HTMLElement>(".plan-api__row")];
    expect(rows.map((r) => r.querySelector(".plan-api__name")?.textContent)).toEqual(["Ada", "Atlas", "Bea", "Caio"]);
    expect(rows.map((r) => r.querySelector<HTMLElement>(".plan-api__pct")?.dataset.level)).toEqual([
      "over",
      "almost",
      undefined,
      undefined,
    ]);
    // Past the budget the bar stays full in the agent's colour: the red is the percent's.
    const meters = within(api).getAllByRole("meter");
    expect(meters.map((m) => m.getAttribute("aria-valuenow"))).toEqual(["100", "84.2", "41", "3"]);
    expect(meters.map((m) => m.dataset.over)).toEqual([undefined, undefined, undefined, undefined]);
    // Ada is violet and Atlas sky: two agents, two colours.
    const deep = meters.map((m) => m.style.getPropertyValue("--meter-deep"));
    expect(deep[0]).not.toBe(deep[1]);
    // The money gives a tiny spend its share: Caio's US$ 0,60 of US$ 20 reads 3%, not 0%.
    expect(rows[3]?.textContent).toBe("Caio3%US$\u00a00,60 de US$\u00a020,00");
  });
});

describe("a plan account's agents (IA e uso › Contas)", () => {
  /** The shared account with more agents than the list shows: Ada and Atlas, and five made-up colleagues. */
  const crowded = () => {
    const api = createFakeApi(seedState());
    const plain = api.orgs.planUsage;
    api.orgs.planUsage = async (...args) => {
      const usage = await plain(...args);
      const [acct] = usage.accounts;
      if (!acct?.usage) return usage;
      const crew = [
        { agentId: "ag-rio", name: "Rio", percent: 2, tokens: 900_000 },
        { agentId: "ag-nova", name: "Nova", percent: 1.5, tokens: 700_000 },
        { agentId: "ag-lia", name: "Lia", percent: 1.2, tokens: 500_000 },
        { agentId: "ag-theo", name: "Theo", percent: 0.9, tokens: 300_000 },
        { agentId: "ag-bia", name: "Bia", percent: 0.6, tokens: 200_000 },
      ];
      const week = acct.usage.windows.find((w) => w.kind === "seven_day");
      if (week?.agents) week.agents.push(...crew.map(({ tokens: _t, ...a }) => a));
      acct.agents.push(...crew.map(({ percent: _p, ...a }) => ({ ...a, now: false })));
      return usage;
    };
    return api;
  };

  test("the bar split in each agent's color, then one list biggest share first, then when it renews and the month", async () => {
    await renderApp(`/org/${ORG_ID}/settings/usage?tab=accounts`, { api: crowded() });
    await settle(5);
    await click(screen().getByRole("button", { name: /^A conta que os seus agentes dividem/ }));
    const plans = screen().getAllByRole("dialog").at(-1) as HTMLElement;
    const week = within(plans).getByRole("meter", { name: "Semana" });
    const segs = [...week.querySelectorAll<HTMLElement>(".ac-meter__seg")];
    // Colours only for the agents the list shows: the folded ones stay the plain use under them.
    expect(segs.map((s) => s.style.width)).toEqual(["30%", "11%", "2%", "1.5%", "1.2%"]);
    expect(segs.every((s) => s.style.getPropertyValue("--seg-deep").startsWith("#"))).toBe(true);
    // The total stays at the bar's right.
    expect(plans.textContent).toContain("Semana41%");
    const rows = () => [...plans.querySelectorAll(".plan-shares__row")].map(shareRow);
    // Columns per agent, one fact each, the window's name once over the shares.
    expect(rows()).toEqual([
      "Ada · 30% · 4,5 mi tokens",
      "Atlas · 11% · 600 mil tokens",
      "Rio · 2% · 900 mil tokens",
      "Nova · 1,5% · 700 mil tokens",
      "Lia · 1,2% · 500 mil tokens",
      "+2 agentes · 1,5% · 500 mil tokens",
    ]);
    expect(plans.querySelector(".plan-group__label .plan-shares__share")?.textContent).toBe("semana");
    expect(plans.textContent).not.toContain("Este mês");
    // Each window says when it renews under its own bar; fresh numbers say nothing of their age; the month ends it.
    const text = plans.textContent ?? "";
    expect(plans.querySelectorAll(".ac-planmeter__window .ac-planmeter__reset").length).toBeGreaterThan(0);
    expect(text).not.toContain("Atualizado");
    const at = (piece: string) => text.indexOf(piece);
    expect(at("renova")).toBeLessThan(at("+2 agentes"));
    expect(at("+2 agentes")).toBeLessThan(at("5,1 mi tokens este mês"));
    expect(text.split("tokens este mês").length).toBe(2);
    // The folded row opens the rest in place.
    const more = within(plans).getByRole("button", { name: /\+2 agentes/ });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    await click(more);
    await settle(2);
    expect(rows().slice(5)).toEqual(["Theo · <1% · 300 mil tokens", "Bia · <1% · 200 mil tokens"]);
    expect(within(plans).queryByRole("button", { name: /\+2 agentes/ })).toBeNull();
  });
});

describe("budget alerts over the WebSocket", () => {
  test("the agent owner gets a toast at 80%", async () => {
    const { sockets } = await go(seedState(), "members");
    const socket = sockets.last();
    await act(async () => socket.open());
    await act(async () =>
      socket.push({
        type: "event",
        scope: "user",
        event: {
          type: "budget.warning",
          agentId: "00000000-0000-4000-8000-0000000000a1",
          percent: 80.4,
        },
      }),
    );
    await settle();
    expect(screen().getByRole("alert").textContent).toContain("Ada usou 80% do orçamento do mês.");
  });
});

describe("Buscar no workspace", () => {
  test("search as you type: results grouped by kind, with channel and author, linking to the channel", async () => {
    const seeded = seedState();
    seeded.teamActions = [
      {
        kind: "action",
        sourceId: "00000000-0000-4000-8000-0000000000a1",
        channelIds: ["00000000-0000-4000-8000-0000000000c2"],
        title: "open_pull_request",
        snippet: "GitHub · Corrige o login com Google",
        score: 1,
        createdAt: new Date().toISOString(),
        author: { type: "agent", id: "agent-ada", name: "Ada" },
      },
    ];
    const { state } = await go(seeded, "search");
    const box = screen().getByRole("combobox", { name: "Buscar" });
    expect(box.getAttribute("placeholder")).toBe("Mensagens, decisões, resumos…");
    expect(document.body.textContent).toContain("Busca nos canais em que você está.");
    await type(box, "login");
    await act(() => new Promise((r) => setTimeout(r, 300)));
    await settle(4);
    expect(state.calls.find((c) => c.method === "search.query")?.args[1]).toEqual({
      q: "login",
      kinds: ["action", "message", "context_item"],
      limit: 50,
    });
    // What the team already did comes first: who did it, where, never the tool's id.
    const regions = screen()
      .getAllByRole("region")
      .map((r) => r.getAttribute("aria-label"));
    expect(regions.indexOf("Ações do time")).toBeLessThan(regions.indexOf("#eng"));
    const done = screen().getByRole("region", { name: "Ações do time" });
    expect(done.textContent).toContain("GitHub · Corrige o login com Google");
    expect(done.textContent).toContain("Ada · em #eng");
    expect(done.textContent).not.toContain("open_pull_request");
    // Messages are grouped by their channel, each with its author, opening at the message (ADR 0123).
    const messages = screen().getByRole("region", { name: "#eng" });
    const link = within(messages).getAllByRole("link")[0] as HTMLElement;
    expect(link.textContent).toContain("o login está devolvendo 401");
    expect(link.textContent).toContain("João · ");
    expect(link.getAttribute("href")).toBe(`/org/${ORG_ID}/c/00000000-0000-4000-8000-0000000000c2?m=m-1`);
    expect(screen().getByRole("region", { name: "Contexto" }).textContent).toContain("tokens de 15 minutos");
    await type(box, "nada-disso");
    await act(() => new Promise((r) => setTimeout(r, 300)));
    await settle(4);
    expect(document.body.textContent).toContain("Nada encontrado com “nada-disso”.");
  });
});

test("the language picker: no 'Automático', the language on screen chosen while the person never picked", async () => {
  localStorage.removeItem("agentes.locale");
  // The page is in Portuguese (as after the landing's cookie) while the browser says English.
  expect(detectedLocale()).toBe("en");
  await go(seedState(), "settings/account");
  const box = screen().getByRole("combobox", { name: "Idioma" });
  expect(box.textContent).toContain(localeInfo("pt-BR").native);
  box.focus();
  await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
  const options = screen().getAllByRole("option");
  expect(options.some((o) => /Autom/.test(o.textContent ?? ""))).toBe(false);
  expect(options.find((o) => o.getAttribute("aria-selected") === "true")?.textContent).toContain(
    localeInfo("pt-BR").native,
  );
  await act(async () => fireEvent.keyDown(document.activeElement ?? box, { key: "Escape" }));
});

test("changing Settings language saves the account before updating the local language", async () => {
  const { state } = await go(seedState(), "settings/account");
  await pickOption(screen().getByRole("combobox", { name: "Idioma" }), "English");
  await settle(6);
  expect(state.calls.find((call) => call.method === "account.updateMe")?.args[0]).toEqual({
    locale: "en",
    auto: false,
  });
});

// The worst case for CI's geometry check (the capture keeps each screen): settings rows whose labels, ⓘ and statuses
// run longest, in German, then in Japanese. Each row's ⓘ stays beside its label and its control centred on it.
test("Sua conta and Notificações in German and Japanese: every row keeps its ⓘ beside its label", async () => {
  for (const path of ["settings/account", "settings/notifications"]) {
    const { services } = await go(seedState(), path);
    for (const [lang, title] of [
      ["de", "Einstellungen"],
      ["ja", "設定"],
    ] as const) {
      await showIn(services, lang);
      expect(document.body.textContent).toContain(title);
      const rows = [...document.querySelectorAll(".ac-setrow")];
      expect(rows.length).toBeGreaterThan(2);
      // An ⓘ lives in its label's line, never in a paragraph under it.
      for (const hint of document.querySelectorAll(".ac-setrow .ac-hint"))
        expect(hint.closest(".ac-hintline")).not.toBeNull();
    }
    cleanup();
  }
});

const endpointCred: Credential = {
  id: "cred-custom",
  provider: "custom",
  label: "Gateway",
  keyHint: "9f3c",
  createdAt: "2026-11-01T10:00:00.000Z",
  revokedAt: null,
  endpoint: { style: "openai", baseURL: "https://llm.example.com/v1", models: [] },
};

test("a workspace's own endpoint key rotates whatever it looks like", async () => {
  const { state } = await go(seedState({ credentials: [endpointCred] }), "settings/keys");
  await click(within(await keyMenu("Gateway")).getByRole("menuitem", { name: "Trocar a chave" }));
  const rotate = screen().getByRole("dialog", { name: "Trocar Gateway" });
  const field = within(rotate).getByLabelText("Chave da API");
  // No provider's example or placeholder: this key is nobody's format.
  expect(rotate.textContent).not.toContain("platform.claude.com");
  expect(field.getAttribute("placeholder")).toBeNull();

  await type(field, "tr_fake_endpoint_key");
  await click(within(rotate).getByRole("button", { name: "Trocar a chave" }));
  await settle(4);
  // The fake logs the key redacted: the call itself is the proof the value passed the form's check.
  expect(state.calls.find((c) => c.method === "agents.rotateCredential")?.args[1]).toBe("cred-custom");
  expect(screen().queryByRole("dialog", { name: "Trocar Gateway" })).toBeNull();
});

test("an endpoint key shorter than the server's floor is still caught", async () => {
  const { state } = await go(seedState({ credentials: [endpointCred] }), "settings/keys");
  await click(within(await keyMenu("Gateway")).getByRole("menuitem", { name: "Trocar a chave" }));
  const rotate = screen().getByRole("dialog", { name: "Trocar Gateway" });
  await type(within(rotate).getByLabelText("Chave da API"), "tr_1");
  await click(within(rotate).getByRole("button", { name: "Trocar a chave" }));
  await settle(4);
  expect(rotate.textContent).toContain("Cole a chave da API (pelo menos 8 caracteres).");
  expect(state.calls.some((c) => c.method === "agents.rotateCredential")).toBe(false);
});

describe("the same key saved more than once", () => {
  const key = (id: string, extra: Partial<Credential> = {}): Credential => ({
    id,
    provider: "custom",
    label: "Gateway",
    keyHint: "abcd",
    endpoint: { style: "openai", baseURL: "https://llm.example.com/v1", models: [{ id: "m-1", check: "ok" }] },
    createdAt: "2026-11-01T10:00:00.000Z",
    revokedAt: null,
    ...extra,
  });

  test("one row says how many copies, and Remover cópias folds them after the person confirms", async () => {
    const credentials = [
      key("cred-a", { copies: 3 }),
      key("cred-b", { copyOf: "cred-a" }),
      key("cred-c", { copyOf: "cred-a" }),
      key("cred-d", { copyOf: "cred-a" }),
    ];
    const { state } = await go(seedState({ credentials }), "settings/keys");
    const keys = screen().getByRole("region", { name: "Contas" });
    expect(aiRows().filter((row) => rowTitle(row) === "Gateway")).toHaveLength(1);
    expect(rowSub(keyRow("Gateway"))).toContain("4 cópias iguais");
    await click(within(await keyMenu("Gateway")).getByRole("menuitem", { name: "Remover cópias" }));
    const confirm = screen().getByRole("dialog", { name: "Remover as cópias de Gateway?" });
    expect(confirm.textContent).toContain("Os agentes, o padrão e os gastos das cópias passam para ela.");
    await click(within(confirm).getByRole("button", { name: "Remover cópias" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "agents.removeCredentialCopies")?.args).toEqual([ORG_ID, "cred-a"]);
    expect(document.body.textContent).toContain("3 cópias removidas.");
    expect(keys.textContent).not.toContain("cópias iguais");
  });

  test("a key with no copies offers no Remover cópias", async () => {
    await go(seedState({ credentials: [key("cred-a")] }), "settings/keys");
    const items = within(await keyMenu("Gateway")).getAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual(["Modelos", "Trocar a chave", "Apagar"]);
  });

  test("saving a key the workspace already has says it was updated, and adds no row", async () => {
    const claude = key("cred-a", { provider: "anthropic", label: "Claude", keyHint: "9999", endpoint: undefined });
    const { state } = await go(seedState({ credentials: [claude] }), "settings/keys");
    const add = await addKey();
    await type(within(add).getByLabelText("Cole aqui"), "sk-ant-api03-same-key-9999");
    await click(within(add).getByRole("button", { name: "Salvar chave" }));
    await settle(6);
    expect(state.credentials).toHaveLength(1);
    expect(add.textContent).toContain("Essa chave já estava salva. Atualizei os dados.");
  });
});

describe("Geral's cards and header", () => {
  test("Memória do time ends at its last memory: its list is a plain column, never a row's 200px text block", async () => {
    const state = seedState();
    const [first] = state.memories;
    if (!first) throw new Error("fixture");
    state.memories.push({ ...first, id: "mem-team", agentId: "", text: "Respondemos clientes em até um dia útil." });
    await go(state);
    const card = screen().getByRole("region", { name: "Memória do time" });
    const list = card.querySelector("ul");
    expect(list?.textContent).toContain("Respondemos clientes em até um dia útil.");
    expect(list?.classList.contains("agp-list")).toBe(true);
    expect(list?.classList.contains("list-col")).toBe(false);
    (globalThis as { geometrySnapshot?: () => void }).geometrySnapshot?.();
  });
});
