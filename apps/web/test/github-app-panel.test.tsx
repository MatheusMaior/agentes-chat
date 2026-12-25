import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Connection, GitHubAppInstallation, GitHubAppSetup } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { setNavigateAway } from "@/lib/navigate";
import {
  backToList,
  connectedNames,
  connectionLine,
  openConnection,
  openDialogs,
  openMenu,
  openService,
  openStore,
  pick,
  rowMenu,
} from "./catalog";
import { createFakeApi, type FakeState, meAsAdmin, meWithRole, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

const CONNECTORS = `/org/${ORG_ID}/settings/connectors`;
const go = async (state: FakeState, search = "") => {
  window.history.replaceState(null, "", `${CONNECTORS}${search}`);
  const r = await renderApp(`${CONNECTORS}${search}`, { api: createFakeApi(state) });
  await settle(8);
  return { ...r, state };
};
const click = (el: Element) => act(async () => fireEvent.click(el));
const panel = () => screen().getByRole("region", { name: "Repositórios do GitHub" });
/** The names listed under a heading of Settings › Connectors ("Conectados", "Para configurar"). */
const sectionNames = (heading: string) => {
  const section = screen().getByRole("heading", { name: heading }).closest("section") as HTMLElement;
  return [...section.querySelectorAll(".store-item__text b")].map((b) => b.textContent);
};
const toasts = () => [...document.querySelectorAll(".ac-toast")].map((el) => el.textContent ?? "");

const installation = (login: string, over: Partial<GitHubAppInstallation> = {}): GitHubAppInstallation => ({
  id: `00000000-0000-4000-8000-${String(login.length).padStart(12, "0")}`,
  installationId: 100 + login.length,
  accountLogin: login,
  accountType: "Organization",
  repositorySelection: "all",
  suspended: false,
  manageUrl: `https://github.com/organizations/${login}/settings/installations/${100 + login.length}`,
  createdAt: "2026-11-01T12:00:00.000Z",
  ...over,
});
const ACME = installation("acme");
const OCTO = installation("octo-labs", {
  accountType: "User",
  repositorySelection: "selected",
  manageUrl: "https://github.com/settings/installations/109",
});
/** GitHub through the agentes.chat app alone: the connection the server makes with the first installation. */
const appOnly = (accounts: string): Connection => ({
  id: "conn-gh",
  connector: "github",
  label: "GitHub",
  serverUrl: "https://api.githubcopilot.com/mcp/",
  authType: "github_app",
  accountLabel: accounts,
  tokenExpiresAt: null,
  createdAt: "2026-11-01T12:00:00.000Z",
  revokedAt: null,
});
const NO_APP: GitHubAppSetup = { source: null, slug: null, htmlUrl: null, state: "off", canCreate: true };

describe("Conectores › GitHub with the agentes.chat app", () => {
  test("each account: what it reaches, Gerenciar no GitHub on its page there, and Remover uninstalls it after asking", async () => {
    const { state } = await go(seedState({ githubApp: { installable: true, installations: [ACME, OCTO] } }));
    const section = panel();
    // Installed already: the button installs on another account.
    expect(within(section).getByRole("button", { name: "Instalar em outra conta" })).toBeTruthy();
    const rows = within(section);
    expect(section.textContent).toContain("acmeTodos os repositórios");
    expect(section.textContent).toContain("octo-labsRepositórios escolhidos");
    const manage = rows.getByRole("link", { name: "Gerenciar octo-labs no GitHub" });
    expect(manage.getAttribute("href")).toBe("https://github.com/settings/installations/109");
    expect(manage.getAttribute("target")).toBe("_blank");
    await click(rows.getByRole("button", { name: "Remover acme" }));
    const ask = screen().getByRole("dialog", { name: "Remover o app de acme?" });
    // An account is connected too: GitHub stays, nothing about losing it.
    expect(ask.textContent).toContain(
      "O app agentes.chat é desinstalado de acme no GitHub, e os agentes deixam de usar os repositórios dessa conta por ele.",
    );
    expect(ask.textContent).not.toContain("É a última");
    await click(within(ask).getByRole("button", { name: "Remover" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "githubApp.remove")?.args).toEqual([ORG_ID, ACME.id]);
    expect(toasts()).toContain("App removido de acme e desinstalado no GitHub.");
    expect(panel().textContent).not.toContain("acme");
  });

  test("GitHub doesn't confirm the uninstall: the toast says so and opens the installation's page there", async () => {
    const opened: string[] = [];
    const open = window.open;
    window.open = ((url: string) => {
      opened.push(url);
      return null;
    }) as typeof window.open;
    try {
      await go(seedState({ githubApp: { installable: true, installations: [ACME], uninstallRefused: true } }));
      await click(within(panel()).getByRole("button", { name: "Remover acme" }));
      await click(
        within(screen().getByRole("dialog", { name: "Remover o app de acme?" })).getByRole("button", {
          name: "Remover",
        }),
      );
      await settle(4);
      const toast = document.querySelector(".ac-toast") as HTMLElement;
      expect(toast.textContent).toContain(
        "App removido daqui, mas o GitHub não confirmou a desinstalação de acme. Desinstale lá.",
      );
      await click(within(toast).getByRole("button", { name: "Abrir" }));
      expect(opened).toEqual([ACME.manageUrl as string]);
    } finally {
      window.open = open;
    }
  });

  test("nothing installed: who agents show up as today, and the app installs from GitHub's page", async () => {
    const left: string[] = [];
    setNavigateAway((url) => left.push(url));
    const { state } = await go(seedState({ githubApp: { installable: true, installations: [] } }));
    expect(panel().textContent).toContain(
      "Hoje os agentes aparecem no GitHub como acme. Instale o app para eles aparecerem como o app agentes.chat.",
    );
    await click(within(panel()).getByRole("button", { name: "Instalar o app agentes.chat" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "githubApp.install")?.args).toEqual([ORG_ID, CONNECTORS]);
    expect(left[0]).toStartWith("https://github.com/apps/agentes-chat/installations/new");
  });

  test("GitHub through the app alone: its accounts in its dialog, no Reconectar, an account connects from the panel", async () => {
    const left: string[] = [];
    setNavigateAway((url) => left.push(url));
    const state = seedState({
      connections: [appOnly("acme, octo-labs")],
      githubApp: { installable: true, installations: [ACME, OCTO] },
    });
    await go(state);
    // Its dialog: the accounts the app is on stand under its name, with no Reconnect (nothing to sign in again).
    const dialog = await openConnection("GitHub");
    expect(dialog.querySelector(".ac-dialog__desc")?.textContent).toBe("Pelo app agentes.chat em acme e octo-labs");
    expect(dialog.textContent).not.toContain("Conectado como");
    expect(dialog.querySelector(".ac-dialog__foot")).toBeNull();
    const menu = await openMenu("Mais ações de GitHub");
    expect(within(menu).queryByRole("menuitem", { name: "Reconectar" })).toBeNull();
    await act(async () => fireEvent.keyDown(menu, { key: "Escape" }));
    await settle(2);
    await backToList();
    await click(within(panel()).getByRole("button", { name: "Conectar uma conta do GitHub" }));
    await settle(4);
    // Asked for an account: no app choice, nothing to ask, GitHub's sign-in straight away.
    expect(openDialogs()).toEqual([]);
    expect(state.calls.find((c) => c.method === "githubApp.install")).toBeUndefined();
    expect(state.calls.find((c) => c.method === "connectors.startOAuth")?.args.slice(0, 2)).toEqual([ORG_ID, "github"]);
    expect(left[0]).toStartWith("https://github.com/login/oauth/authorize");
    expect(toasts()).toEqual(["Abrindo a página do GitHub…"]);
  });

  test("the last account of the app alone: removing it says agents lose GitHub", async () => {
    await go(seedState({ connections: [appOnly("acme")], githubApp: { installable: true, installations: [ACME] } }));
    await click(within(panel()).getByRole("button", { name: "Remover acme" }));
    expect(screen().getByRole("dialog", { name: "Remover o app de acme?" }).textContent).toContain(
      "É a última, então os agentes ficam sem GitHub até alguém instalar o app ou conectar uma conta.",
    );
  });

  test("Desconectar says what happens to the app: the app alone is uninstalled, an account goes and the app stays", async () => {
    const disconnect = async () => {
      await click(within(await rowMenu("GitHub")).getByRole("menuitem", { name: "Desconectar" }));
      await settle(2);
      return screen().getByRole("dialog", { name: "Desconectar GitHub?" });
    };
    await go(seedState({ connections: [appOnly("acme")], githubApp: { installable: true, installations: [ACME] } }));
    expect((await disconnect()).textContent).toContain("O app agentes.chat também é desinstalado de acme no GitHub.");
    cleanup();
    const { state } = await go(seedState({ githubApp: { installable: true, installations: [ACME, OCTO] } }));
    const ask = await disconnect();
    expect(ask.textContent).toContain("Os agentes continuam no GitHub pelo app agentes.chat em acme e octo-labs.");
    await click(within(ask).getByRole("button", { name: "Desconectar" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "connectors.disconnect")?.args).toEqual([ORG_ID, "conn-gh"]);
    expect(toasts()).toContain("Conta do GitHub desconectada. Os agentes continuam no GitHub pelo app agentes.chat.");
  });

  test("no app on this server: an admin is told its owner makes it, a member sees nothing", async () => {
    const admin = seedState({ githubApp: { installable: false, installations: [], ownerCreates: true } });
    meAsAdmin(admin);
    await go(admin);
    expect(panel().textContent).toContain("O dono deste servidor pode criar o app do GitHub aqui em Aplicativos.");
    expect(within(panel()).queryByRole("button", { name: /Instalar/ })).toBeNull();
    expect(connectedNames()).not.toContain("App do GitHub deste servidor");
    cleanup();
    const member = seedState({ githubApp: { installable: false, installations: [], ownerCreates: true } });
    meWithRole(member, []);
    await go(member);
    expect(screen().queryByRole("region", { name: "Repositórios do GitHub" })).toBeNull();
  });
});

describe("Conectores › your own GitHub account", () => {
  test("not linked: your comments don't wake agents, and Link goes to GitHub; linked: as whom", async () => {
    const left: string[] = [];
    setNavigateAway((url) => left.push(url));
    const { state } = await go(
      seedState({ githubApp: { installable: true, installations: [ACME], me: { linked: false, login: null } } }),
    );
    expect(panel().textContent).toContain("seus comentários no GitHub não acordam os agentes");
    await click(within(panel()).getByRole("button", { name: "Vincular minha conta do GitHub" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "githubApp.startLink")?.args).toEqual([CONNECTORS, false]);
    expect(left).toEqual(["https://chat.example.com/api/app/github-app/link/start?state=l"]);
    cleanup();
    await go(
      seedState({ githubApp: { installable: true, installations: [ACME], me: { linked: true, login: "ana-gh" } } }),
    );
    expect(panel().textContent).toContain("Sua conta do GitHub: vinculada como @ana-gh.");
    expect(within(panel()).queryByRole("button", { name: "Vincular minha conta do GitHub" })).toBeNull();
  });
});

describe("linking when the app lacks this server's callback URL (the server's address moved)", () => {
  const CALLBACK = "https://agentes-mini.tail1234.ts.net/api/app/github-app/callback";
  const SETUP: GitHubAppSetup = {
    source: "settings",
    slug: "acme-agents",
    htmlUrl: "https://github.com/apps/acme-agents",
    state: "ok",
    canCreate: false,
    owner: { login: "acme", type: "Organization" },
    settingsUrl: "https://github.com/organizations/acme/settings/apps/acme-agents",
    callback: { url: CALLBACK, reachable: false },
  };

  test("a member is told to ask the owner, with the address to copy, and nobody is sent to GitHub", async () => {
    const left: string[] = [];
    setNavigateAway((url) => left.push(url));
    await go(
      seedState({
        githubApp: {
          installable: true,
          installations: [ACME],
          me: { linked: false, login: null },
          callbackMissing: CALLBACK,
        },
      }),
    );
    await click(within(panel()).getByRole("button", { name: "Vincular minha conta do GitHub" }));
    await settle(4);
    const dialog = screen().getByRole("dialog", { name: "Vincular minha conta do GitHub" });
    expect(dialog.textContent).toContain("Peça ao dono deste servidor");
    expect(dialog.textContent).toContain(CALLBACK);
    expect(within(dialog).queryByRole("link", { name: /Abrir configurações do app/ })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
    expect(left).toEqual([]);
  });

  test("its owner: the line to fix on the app's page, and Done, try again in the link keeps it and goes to GitHub", async () => {
    const left: string[] = [];
    setNavigateAway((url) => left.push(url));
    const { state } = await go(
      seedState({
        githubApp: {
          installable: true,
          installations: [ACME],
          setup: SETUP,
          me: { linked: false, login: null },
          callbackMissing: CALLBACK,
        },
      }),
    );
    // Listed to set up again, saying what it needs.
    expect(sectionNames("Para configurar")).toContain("App do GitHub deste servidor");
    const page = await openConnection("App do GitHub deste servidor");
    expect(page.textContent).toContain("Adicione esta URL de retorno (Callback URL) nas configurações do app:");
    expect(page.textContent).toContain(CALLBACK);
    expect(
      within(page)
        .getByRole("link", { name: /Abrir configurações do app/ })
        .getAttribute("href"),
    ).toBe(SETUP.settingsUrl ?? "");
    await backToList();
    await click(within(panel()).getByRole("button", { name: "Vincular minha conta do GitHub" }));
    await settle(4);
    const dialog = screen().getByRole("dialog", { name: "Vincular minha conta do GitHub" });
    expect(dialog.textContent).toContain(CALLBACK);
    await click(within(dialog).getByRole("button", { name: "Pronto, tentar de novo" }));
    await settle(6);
    expect(state.calls.filter((c) => c.method === "githubApp.addCallback")).toHaveLength(1);
    expect(left).toEqual(["https://chat.example.com/api/app/github-app/link/start?state=l"]);
  });
});

describe("Conectar GitHub: the agentes.chat app first", () => {
  /** Where installing comes back to: the page the store was over, marked as the store's return. */
  const STORE = `/org/${ORG_ID}/settings/connectors?apps=back`;
  /** Open the app store, then GitHub's line in it: its dialog. */
  const service = async (state: FakeState) => {
    const r = await go(state);
    return { ...r, dialog: await openService(await openStore(), "GitHub") };
  };

  test("the store's Connect installs the app on GitHub's page straight away: nothing to ask", async () => {
    const left: string[] = [];
    setNavigateAway((url) => left.push(url));
    const { state, dialog } = await service(
      seedState({ connections: [], githubApp: { installable: true, installations: [] } }),
    );
    await click(within(dialog).getByRole("button", { name: "Conectar GitHub" }));
    await settle(4);
    // Nothing over the store while the person leaves for GitHub.
    expect(openDialogs()).toEqual(["store"]);
    expect(state.calls.find((c) => c.method === "githubApp.install")?.args).toEqual([ORG_ID, STORE]);
    expect(state.calls.find((c) => c.method === "connectors.startOAuth")).toBeUndefined();
    expect(left[0]).toStartWith("https://github.com/apps/agentes-chat/installations/new");
    expect(toasts()).toEqual(["Abrindo a página do GitHub…"]);
  });

  test("through the app alone, connecting again replaces no sign-in", async () => {
    const { dialog } = await service(
      seedState({ connections: [appOnly("acme")], githubApp: { installable: true, installations: [ACME] } }),
    );
    expect(dialog.textContent).not.toContain("Substitui o login");
  });

  test("its advanced settings: the app is the recommended way, installed on GitHub's page; an account is the other, with its key", async () => {
    const left: string[] = [];
    setNavigateAway((url) => left.push(url));
    const { state, dialog } = await service(
      seedState({ connections: [], githubApp: { installable: true, installations: [] } }),
    );
    await click(within(dialog).getByRole("button", { name: "Configurações avançadas" }));
    await settle(4);
    const flow = screen().getByRole("dialog", { name: "Conectar GitHub" });
    const how = within(flow).getByRole("radiogroup", { name: "Como os agentes entram no GitHub" });
    const [app, account] = within(how).getAllByRole("radio");
    expect(app?.textContent).toBe(
      "O app agentes.chatRecomendadoOs agentes aparecem como o app, e você escolhe os repositórios no GitHub.",
    );
    expect(app?.getAttribute("aria-checked")).toBe("true");
    expect(account?.textContent).toBe(
      "Uma conta do GitHubOs agentes aparecem como essa conta. O GitHub Projects de uma conta pessoal precisa de uma.",
    );
    expect(flow.textContent).toContain("Você escolhe as contas e os repositórios no GitHub e volta para cá.");
    // The account's key is the account's other way in: not offered for the app, nor anything else to set.
    expect(within(flow).queryByText("Configurações avançadas")).toBeNull();
    expect(within(flow).queryByRole("radiogroup", { name: "Como entrar" })).toBeNull();
    await click(within(flow).getByRole("button", { name: "Instalar o app agentes.chat" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "githubApp.install")?.args).toEqual([ORG_ID, STORE]);
    expect(state.calls.find((c) => c.method === "connectors.startOAuth")).toBeUndefined();
    expect(left[0]).toStartWith("https://github.com/apps/agentes-chat/installations/new");
    // Sent from the form: no notice that a page is opening.
    expect(toasts()).toEqual([]);

    await click(account as HTMLElement);
    expect(within(flow).queryByRole("button", { name: "Instalar o app agentes.chat" })).toBeNull();
    // Opened from "Configurações avançadas", the account's own settings are in sight at once.
    expect(flow.querySelector(".cflow-adv")).toBeTruthy();
    expect(
      within(within(flow).getByRole("radiogroup", { name: "Como entrar" }))
        .getAllByRole("radio")
        .map((r) => r.textContent),
    ).toEqual(["Automático", "Chave de API"]);
    await click(within(flow).getByRole("button", { name: "Continuar no GitHub" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "connectors.startOAuth")?.args.slice(0, 2)).toEqual([ORG_ID, "github"]);
  });

  test("a server without the app: GitHub's sign-in straight away, as before", async () => {
    const left: string[] = [];
    setNavigateAway((url) => left.push(url));
    const { state } = await go(seedState({ connections: [] }));
    await pick(await openStore(), "GitHub");
    await settle(4);
    // Nothing over the store while the person leaves for GitHub.
    expect(openDialogs()).toEqual(["store"]);
    expect(state.calls.find((c) => c.method === "connectors.startOAuth")?.args.slice(0, 2)).toEqual([ORG_ID, "github"]);
    expect(left[0]).toStartWith("https://github.com/login/oauth/authorize");
  });
});

describe("Conectores › App do GitHub deste servidor (its owner, off agentes.chat)", () => {
  const NAME = "App do GitHub deste servidor";
  /** Criar o app no GitHub, then who owns it (`org`: an organization's login), then Continuar no GitHub. */
  const create = async (org?: string) => {
    await click(within(connectionLine(NAME)).getByRole("button", { name: "Criar o app no GitHub" }));
    const dialog = screen().getByRole("dialog", { name: "Criar o app do GitHub" });
    if (org !== undefined) {
      await click(within(dialog).getByRole("radio", { name: "Uma organização" }));
      await act(async () =>
        fireEvent.change(within(dialog).getByRole("textbox", { name: "Organização" }), { target: { value: org } }),
      );
    }
    await click(within(dialog).getByRole("button", { name: "Continuar no GitHub" }));
    await settle(4);
    return dialog;
  };

  test("an organization of the owner's owns the app when they say so; a login GitHub can't have is said, not sent", async () => {
    setNavigateAway(() => {});
    const { state } = await go(seedState({ githubApp: { installable: false, installations: [], setup: NO_APP } }));
    const dialog = await create("not an org!");
    expect(dialog.textContent).toContain("Você precisa ser um dos donos.");
    expect(state.calls.some((c) => c.method === "githubApp.startManifest")).toBe(false);
    await act(async () =>
      fireEvent.change(within(dialog).getByRole("textbox", { name: "Organização" }), {
        target: { value: "acme-labs" },
      }),
    );
    await click(within(dialog).getByRole("button", { name: "Continuar no GitHub" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "githubApp.startManifest")?.args).toEqual([
      `${CONNECTORS}?service=on:github-app`,
      false,
      { org: "acme-labs", name: "Agentes Acme" },
    ]);
  });

  test("made under a person's account and installed on an organization: its logo, moving it there, and This is me", async () => {
    const left: string[] = [];
    setNavigateAway((url) => left.push(url));
    const setup: GitHubAppSetup = {
      source: "settings",
      slug: "acme-agents",
      htmlUrl: "https://github.com/apps/acme-agents",
      state: "ok",
      canCreate: false,
      owner: { login: "ana-gh", type: "User" },
      settingsUrl: "https://github.com/settings/apps/acme-agents",
    };
    const { state } = await go(
      seedState({
        githubApp: { installable: true, installations: [ACME], setup, me: { linked: false, login: null } },
      }),
    );
    const page = await openConnection(NAME);
    expect(page.textContent).toContain("Enquanto o app não tem logo, o GitHub mostra a foto de ana-gh");
    expect(within(page).getByRole("link", { name: "Baixar o logo" }).getAttribute("href")).toBe("/icon-512.png");
    expect(page.textContent).toContain("Mover para acme");
    const pages = within(page)
      .getAllByRole("link", { name: "Abrir no GitHub" })
      .map((a) => a.getAttribute("href"));
    expect(pages).toContain("https://github.com/settings/apps/acme-agents/advanced");
    expect(page.textContent).toContain("ana-gh é você?");
    await click(within(page).getByRole("button", { name: "Sou eu" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "githubApp.startLink")?.args).toEqual([
      `${CONNECTORS}?service=on:github-app`,
      false,
    ]);
    expect(left).toEqual(["https://chat.example.com/api/app/github-app/link/start?state=l"]);
  });

  test("none yet: a line that needs the owner, and Create the app on GitHub opens this server's page that sends GitHub the manifest", async () => {
    const left: string[] = [];
    setNavigateAway((url) => left.push(url));
    const { state } = await go(seedState({ githubApp: { installable: false, installations: [], setup: NO_APP } }));
    const line = connectionLine(NAME);
    // The mark, the name and Create on one line; under them only its state, the why on its page.
    expect(line.querySelector(".store-item__state")?.textContent).toBe("Ainda não criado");
    expect(line.textContent).not.toContain("Com ele, os agentes aparecem no GitHub");
    // A step to take, under its own heading, never under Connected.
    expect(sectionNames("Para configurar")).toEqual([NAME]);
    expect(sectionNames("Conectados")).not.toContain(NAME);
    // The owner makes it: the admins' hint isn't for them, and nothing can be installed yet.
    expect(screen().queryByRole("region", { name: "Repositórios do GitHub" })).toBeNull();
    // Its page says how GitHub makes it.
    const page = await openConnection(NAME);
    expect(page.textContent).toContain("O GitHub cria o app com tudo preenchido e volta para cá.");
    expect(page.textContent).toContain(
      "O app pede permissões amplas nos repositórios, mas cada chamada recebe um token só com o que a ferramenta precisa.",
    );
    await backToList();
    await create();
    // Back on the app's own page, which asks for its logo next; named after the workspace, under the owner's account.
    expect(state.calls.find((c) => c.method === "githubApp.startManifest")?.args).toEqual([
      `${CONNECTORS}?service=on:github-app`,
      false,
      { name: "Agentes Acme" },
    ]);
    expect(left).toEqual(["https://chat.example.com/api/app/github-app/manifest/start?state=s"]);
  });

  test("in the desktop app, Create the app on GitHub asks for a page that signs the system browser in", async () => {
    const w = window as { __agentesDesktop?: unknown };
    w.__agentesDesktop = { version: "0.6.0" };
    try {
      setNavigateAway(() => {});
      const { state } = await go(seedState({ githubApp: { installable: false, installations: [], setup: NO_APP } }));
      await create();
      expect(state.calls.find((c) => c.method === "githubApp.startManifest")?.args?.slice(0, 2)).toEqual([
        `${CONNECTORS}?service=on:github-app`,
        true,
      ]);
    } finally {
      delete w.__agentesDesktop;
    }
  });

  test("in a desktop app that takes returns, creating and installing come back to its window, which says how it went", async () => {
    const w = window as { __agentesDesktop?: unknown };
    w.__agentesDesktop = { version: "0.6.0", connectorReturn: true };
    try {
      setNavigateAway(() => {});
      const made = await go(seedState({ githubApp: { installable: false, installations: [], setup: NO_APP } }));
      await create();
      expect(made.state.calls.find((c) => c.method === "githubApp.startManifest")?.args?.slice(0, 2)).toEqual([
        `desktop:${CONNECTORS}?service=on:github-app`,
        true,
      ]);
      cleanup();
      const { state } = await go(seedState({ githubApp: { installable: true, installations: [] } }));
      await click(within(panel()).getByRole("button", { name: "Instalar o app agentes.chat" }));
      await settle(4);
      expect(state.calls.find((c) => c.method === "githubApp.install")?.args).toEqual([
        ORG_ID,
        `desktop:${CONNECTORS}`,
      ]);
      cleanup();

      // Back in the window: Conectores, the toast, and the app's state read again.
      const back = createFakeApi(seedState({ githubApp: { installable: true, installations: [ACME] } }));
      await renderApp(`/desktop/connector?org=${ORG_ID}&state=github_app&code=installed`, { api: back });
      await settle(8);
      expect(window.location.pathname).toBe(CONNECTORS);
      expect(toasts()).toContain("App agentes.chat instalado.");
      expect(within(panel()).getByText("acme")).toBeTruthy();
      cleanup();
      await renderApp(`/desktop/connector?org=${ORG_ID}&state=github_app&error=not_visible`, {
        api: createFakeApi(seedState({ githubApp: { installable: true, installations: [] } })),
      });
      await settle(8);
      expect(window.location.pathname).toBe(CONNECTORS);
      expect(toasts().join(" ")).toContain("Sua conta do GitHub não vê essa instalação.");
    } finally {
      delete w.__agentesDesktop;
    }
  });

  test("its section by state: To set up until made and installed here, then Connected; a step's line wraps whole", async () => {
    const made: GitHubAppSetup = {
      source: "settings",
      slug: "agentes-chat-example",
      htmlUrl: "https://github.com/apps/agentes-chat-example",
      state: "ok",
      canCreate: false,
    };
    await go(seedState({ githubApp: { installable: true, installations: [], setup: made } }));
    expect(sectionNames("Para configurar")).toEqual([NAME]);
    expect(connectionLine(NAME).textContent).toContain("Nenhuma conta do GitHub ainda.");
    expect(connectionLine(NAME).classList).toContain("store-item--step");
    cleanup();
    await go(seedState({ githubApp: { installable: true, installations: [], setup: { ...made, state: "invalid" } } }));
    expect(sectionNames("Para configurar")).toEqual([NAME]);
    cleanup();
    await go(seedState({ githubApp: { installable: true, installations: [ACME], setup: made } }));
    expect(screen().queryByRole("heading", { name: "Para configurar" })).toBeNull();
    expect(sectionNames("Conectados")).toContain(NAME);
    expect(connectionLine(NAME).classList).not.toContain("store-item--step");
    // No ellipsis on a row's state: its words wrap (layout.css), a step's under its head line (connectors.css).
    const css = await Bun.file(new URL("../src/layout.css", import.meta.url)).text();
    const rule = css.split("\n.store-item__text small {")[1]?.split("}")[0] ?? "";
    expect(rule).not.toContain("ellipsis");
    expect(rule).not.toContain("nowrap");
  });

  test("made here: a quiet line with its name; its page has its link on GitHub, and Remove the app after asking", async () => {
    const setup: GitHubAppSetup = {
      source: "settings",
      slug: "agentes-chat-example",
      htmlUrl: "https://github.com/apps/agentes-chat-example",
      state: "ok",
      canCreate: false,
    };
    const { state } = await go(seedState({ githubApp: { installable: true, installations: [ACME], setup } }));
    const line = connectionLine(NAME);
    expect(line.textContent).toContain("agentes-chat-example");
    // Nothing needs the owner: no state and no button on the line.
    expect(line.querySelector(".store-state")).toBeNull();
    expect(
      within(line)
        .queryAllByRole("button")
        .map((b) => b.className),
    ).not.toContain("ac-btn--primary");
    const page = await openConnection(NAME);
    expect(page.textContent).toContain("Conectado");
    expect(page.textContent).toContain("agentes-chat-example");
    expect(within(page).getByRole("link", { name: "Abrir no GitHub" }).getAttribute("href")).toBe(setup.htmlUrl);
    await click(within(page).getByRole("button", { name: "Remover o app" }));
    const ask = screen().getByRole("dialog", { name: "Remover o app do GitHub deste servidor?" });
    expect(ask.textContent).toContain("Todos os workspaces daqui deixam de alcançar o GitHub por ele na hora.");
    await click(within(ask).getByRole("button", { name: "Remover o app" }));
    await settle(6);
    expect(state.calls.some((c) => c.method === "githubApp.removeSettings")).toBe(true);
    expect(toasts()).toContain("App do GitHub removido deste servidor.");
    // Gone from the server: the page says it is missing again, with the way to create it.
    const after = document.querySelector(".store-page") as HTMLElement;
    expect(after.textContent).toContain("Ainda não criado");
    expect(within(after).getAllByRole("button", { name: "Criar o app no GitHub" }).length).toBeGreaterThan(0);
  });

  test("from the server's settings: said where, nothing to change here; one it can't open says the way out", async () => {
    const env: GitHubAppSetup = { source: "env", slug: "agentes-chat", htmlUrl: null, state: "ok", canCreate: false };
    await go(seedState({ githubApp: { installable: true, installations: [], setup: env } }));
    const page = await openConnection(NAME);
    expect(page.textContent).toContain("Definido nas configurações deste servidor (GITHUB_APP_ID).");
    expect(within(page).queryByRole("button", { name: "Remover o app" })).toBeNull();
    expect(within(page).queryByRole("link")).toBeNull();
    cleanup();
    const broken: GitHubAppSetup = { ...env, source: "settings", slug: "agentes-chat-example", state: "invalid" };
    await go(seedState({ githubApp: { installable: false, installations: [], setup: broken } }));
    expect(connectionLine(NAME).textContent).toContain("Inválido");
    const brokenPage = await openConnection(NAME);
    expect(brokenPage.textContent).toContain("Este servidor não consegue abrir o app salvo. Remova e crie de novo.");
    expect(within(brokenPage).getByRole("button", { name: "Remover o app" })).toBeTruthy();
  });
});

describe("worst case (break-ui)", () => {
  test("39-character logins, a 34-character app, twelve accounts, suspended and chosen repositories", async () => {
    const long = "a-very-long-github-organization-name-39";
    const installations = Array.from({ length: 12 }, (_, n) =>
      installation(n === 0 ? long : `${long.slice(0, 30)}-${String(n).padStart(2, "0")}`, {
        id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`,
        suspended: n % 5 === 1,
        repositorySelection: n % 2 ? "selected" : "all",
      }),
    );
    await go(
      seedState({
        connections: [appOnly(installations.map((i) => i.accountLogin).join(", "))],
        githubApp: {
          installable: true,
          installations,
          setup: {
            source: "settings",
            slug: "agentes-chat-a-very-long-host-name",
            htmlUrl: "https://github.com/apps/agentes-chat-a-very-long-host-name",
            state: "invalid",
            canCreate: false,
          },
        },
      }),
    );
    expect(within(panel()).getAllByRole("link", { name: /^Gerenciar / })).toHaveLength(12);
    expect(panel().textContent).toContain("Suspenso no GitHub");
    expect(connectionLine("App do GitHub deste servidor").textContent).toContain("agentes-chat-a-very-long-host-name");
    cleanup();
    // The account line with a long login.
    const state = seedState({ githubApp: { installable: true, installations: [] } });
    state.connections = state.connections.map((c) => ({ ...c, accountLabel: long }));
    await go(state);
    expect(panel().textContent).toContain(`Hoje os agentes aparecem no GitHub como ${long}.`);
  });
});
