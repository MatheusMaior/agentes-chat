import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { ApiClient } from "@agenteschat/client";
import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory, createRouter } from "@tanstack/react-router";
import { act, cleanup } from "@testing-library/react";
import { tabTitle } from "@/lib/page-title";
import { routeTree } from "@/routeTree.gen";
import { codeSession, withCodeSessions } from "./code-session-fixture";
import {
  ADA_ID,
  ADMIN_ROLE_ID,
  createFakeApi,
  ENG_ID,
  type FakeState,
  GENERAL_ID,
  ORG_ID,
  seedDm,
  seedState,
} from "./fake-api";
import { renderApp, settle, showIn } from "./render";

/**
 * The browser's tab (the window's name in the desktop app) says what the page on screen shows, then where: "#eng ·
 * Acme", "Onboarding · Wiki · Acme". Every route with a screen is listed below with what its tab reads, so a new page
 * can't arrive without one.
 */

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const at = (path: string) => `/org/${ORG_ID}/${path}`;
const signedOut = () => seedState({ me: null });

interface Titled {
  /** Its address, made on the fake server first when the page shows something the server makes. */
  path: string | ((api: ApiClient) => Promise<string>);
  /** In pt-BR, the tests' language, in the fake's workspace (Acme). */
  title: string;
  state?: () => FakeState;
}
/** Leaves the app's own title on purpose: why. */
type Keeps = { keeps: string };
/** Names its tab, checked elsewhere: where, and why not here. */
type Elsewhere = { elsewhere: string };

const PAGES: Record<string, Titled | Keeps | Elsewhere> = {
  "/org/$orgId/home": { path: at("home"), title: "Início · Acme" },
  "/org/$orgId/c/$channelId": { path: at(`c/${ENG_ID}`), title: "#eng · Acme" },
  "/org/$orgId/call/$channelId": { path: at(`call/${ENG_ID}`), title: "#eng · Acme" },
  "/org/$orgId/dm/agent/$agentId": { path: at(`dm/agent/${ADA_ID}`), title: "Ada · Acme" },
  "/org/$orgId/dm/person/$userId": { path: at("dm/person/u-joao"), title: "João · Acme" },
  "/org/$orgId/notifications": { path: at("notifications"), title: "Caixa de entrada · Acme" },
  "/org/$orgId/unreads": { path: at("unreads"), title: "Não lidas · Acme" },
  "/org/$orgId/threads/": { path: at("threads"), title: "Threads · Acme" },
  // A thread outside the conversations listed (a task's): its own page.
  "/org/$orgId/threads/$threadId": {
    path: async (api) => {
      const input = { channelId: "ch-task-1", title: "Revisar o contrato", firstMessageId: "m", lastMessageId: "m" };
      return at(`threads/${(await api.threads.create(ORG_ID, input)).id}`);
    },
    title: "Revisar o contrato · Acme",
  },
  "/org/$orgId/issues/": { path: at("issues"), title: "Tarefas · Acme" },
  "/org/$orgId/issues/$number": {
    path: at("issues/126"),
    title: "#126 Organizar o roadmap do trimestre · Tarefas · Acme",
  },
  "/org/$orgId/wiki": { path: at("wiki"), title: "Wiki · Acme" },
  "/org/$orgId/wiki_/$slug": { path: at("wiki/onboarding"), title: "Onboarding · Wiki · Acme" },
  "/org/$orgId/drive": { path: at("drive"), title: "Drive · Acme" },
  // Its editors are stand-ins there, mocked for the whole file.
  "/org/$orgId/drive_/$fileId": { elsewhere: "live-page.test.tsx" },
  "/org/$orgId/routines": { path: at("routines"), title: "Rotinas · Acme" },
  "/org/$orgId/calendar": { path: at("calendar"), title: "Calendário · Acme" },
  "/org/$orgId/team": { path: at("team"), title: "Equipe · Acme" },
  "/org/$orgId/skills/": { path: at("skills"), title: "Skills · Acme" },
  "/org/$orgId/skills/$skillId": {
    path: async (api) => at(`skills/${(await api.skills.list(ORG_ID)).find((s) => s.name === "Revisão de PR")?.id}`),
    title: "Revisão de PR · Skills · Acme",
  },
  "/org/$orgId/dashboards/": { path: at("dashboards"), title: "Painéis · Acme" },
  "/org/$orgId/dashboards/$dashboardId": {
    path: async (api) =>
      at(
        `dashboards/${(await api.dashboards.create(ORG_ID, { title: "Vendas do mês", audience: "workspace", editPolicy: "viewers" })).id}`,
      ),
    title: "Vendas do mês · Painéis · Acme",
  },
  "/org/$orgId/task-manager": { path: at("task-manager"), title: "Gerenciador de tarefas · Acme" },
  "/org/$orgId/code/": { path: at("code"), title: "Código · Acme" },
  "/org/$orgId/code/$sessionId": {
    path: async (api) => {
      withCodeSessions(api, [codeSession()]);
      return at(`code/${codeSession().id}`);
    },
    title: "Review the sign-in · Código · Acme",
  },
  "/org/$orgId/search": { path: at("search"), title: "Buscar no workspace · Acme" },
  "/org/$orgId/settings": { path: at("settings"), title: "Workspace · Configurações · Acme" },
  // An entry's other tab by its own name.
  "/org/$orgId/settings_/$section": { path: at("settings/invites"), title: "Convites · Configurações · Acme" },
  "/org/$orgId/settings_/devices/$deviceId": {
    path: at("settings/devices/m-1"),
    title: "Dispositivos · Configurações · Acme",
  },
  "/org/$orgId/settings_/devices/phones/$phoneId": {
    path: at("settings/devices/phones/p-1"),
    title: "Dispositivos · Configurações · Acme",
  },
  "/org/$orgId/settings_/devices/android-setup": {
    path: at("settings/devices/android-setup"),
    title: "Dispositivos · Configurações · Acme",
  },
  "/org/$orgId/settings_/devices/browser-setup": {
    path: at("settings/devices/browser-setup"),
    title: "Dispositivos · Configurações · Acme",
  },
  "/org/$orgId/settings_/devices/iphone-setup": {
    path: at("settings/devices/iphone-setup"),
    title: "Dispositivos · Configurações · Acme",
  },
  "/org/$orgId/settings_/roles/$roleId": {
    path: at(`settings/roles/${ADMIN_ROLE_ID}`),
    title: "Cargos · Configurações · Acme",
  },
  "/org/$orgId/agents/$agentId/": { path: at(`agents/${ADA_ID}`), title: "Ada · Agentes · Acme" },
  "/org/$orgId/agents/$agentId/memory": { path: at(`agents/${ADA_ID}/memory`), title: "O que a Ada sabe · Acme" },
  "/org/$orgId/agents/new": { path: at("agents/new"), title: "Criar agente · Acme" },
  "/login": { path: "/login", state: signedOut, title: "Entrar · agentes.chat" },
  "/signup": { path: "/signup", state: signedOut, title: "Criar conta · agentes.chat" },
  "/reset-password": {
    path: "/reset-password?token=t",
    state: signedOut,
    title: "Criar uma senha nova · agentes.chat",
  },
  "/download": { path: "/download", title: "Baixar o app · agentes.chat" },
  "/privacy": { elsewhere: "legal-pages.test.tsx" },
  "/terms": { elsewhere: "legal-pages.test.tsx" },
  "/dev/gallery": { elsewhere: "nowhere: it opens only in development builds" },
  "/invite/$token": { keeps: "an invitation's page says whose workspace it is, in its own words" },
  "/onboarding": { keeps: "a flow before any workspace: its rail names each step" },
  "/welcome/$orgId": { keeps: "a new member's flow: its rail names each step" },
  "/autorizar": { keeps: "an AI app's sign-in, open for a moment" },
  "/conectar": { keeps: "pairing a computer, open for a moment" },
  "/connect/browser": { keeps: "connecting this browser for someone signed in to the desktop app" },
  "/conectando": { keeps: "a provider's sign-in tab while the computer starts it" },
  "/conectado": { keeps: "a provider's sign-in tab, done" },
  "/email-undo": { keeps: "an email's undo link, open for a moment" },
  "/owner": { keeps: "the installer's link that claims the server, once" },
  "/v": { keeps: "an older link from an outside chat, on its way to its view" },
  "/v_/$kind": { keeps: "a view opened from an outside chat's link" },
  "/desktop/back": { keeps: "the browser's side of a trip the desktop app started" },
  "/desktop/connector": { keeps: "the desktop app finishing a connection, for a moment" },
  "/desktop/handover": { keeps: "the desktop app signing in from another device, for a moment" },
  "/desktop/sign-in": { keeps: "the desktop app's sign-in in the browser, for a moment" },
};

/** The shells around the pages, never a page themselves. */
const SHELLS = new Set(["__root__", "/org/$orgId"]);

/** Every route that draws something of its own (a redirect draws nothing). */
function screens() {
  const context = { queryClient: new QueryClient(), api: createFakeApi(seedState()) };
  const router = createRouter({ routeTree, history: createMemoryHistory(), context });
  return Object.entries(router.routesById)
    .filter(
      ([id, route]) => !SHELLS.has(id) && Boolean((route as { options: { component?: unknown } }).options.component),
    )
    .map(([id]) => id)
    .sort();
}

test("every page says what its tab reads, or why it keeps the app's own", () => {
  expect(screens()).toEqual(Object.keys(PAGES).sort());
});

describe("each page names the tab after what it shows", () => {
  for (const [id, page] of Object.entries(PAGES)) {
    if (!("path" in page)) continue;
    test(id, async () => {
      const api = createFakeApi(page.state?.() ?? seedState());
      const path = typeof page.path === "string" ? page.path : await page.path(api);
      await renderApp(path, { api });
      await settle(8);
      expect(document.title).toBe(page.title);
    });
  }
});

describe("the tab follows what is on screen", () => {
  test("moving between conversations and pages, the tab is the one shown, its own when it comes back", async () => {
    const { router } = await renderApp(at(`c/${ENG_ID}`), { api: createFakeApi(seedState()) });
    await settle(8);
    const go = async (to: string) => {
      await act(() => router.navigate({ href: at(to) }));
      await settle(6);
      return document.title;
    };
    expect(document.title).toBe("#eng · Acme");
    expect(await go(`c/${GENERAL_ID}`)).toBe("#general · Acme");
    expect(await go(`dm/agent/${ADA_ID}`)).toBe("Ada · Acme");
    expect(await go("drive")).toBe("Drive · Acme");
    expect(await go("wiki/onboarding")).toBe("Onboarding · Wiki · Acme");
    // The conversations kept warm out of sight name nothing until they show again.
    expect(await go(`c/${ENG_ID}`)).toBe("#eng · Acme");
    expect(await go(`dm/agent/${ADA_ID}`)).toBe("Ada · Acme");
  });

  // A live file beside it: live-conversation.test.tsx.
  test("a thread or an agent opened beside the conversation leaves the tab to the conversation", async () => {
    const api = createFakeApi(seedState());
    const thread = await api.threads.create(ORG_ID, {
      channelId: ENG_ID,
      title: "Deploy de sexta",
      firstMessageId: "m-1",
      lastMessageId: "m-1",
    });
    const { router } = await renderApp(at(`c/${ENG_ID}`), { api });
    await settle(8);
    await act(() => router.navigate({ href: at(`c/${ENG_ID}?thread=${thread.id}`) }));
    await settle(8);
    expect(document.querySelector(".thread-panel")).not.toBeNull();
    expect(document.title).toBe("#eng · Acme");
    await act(() => router.navigate({ href: at(`c/${ENG_ID}?agent=${ADA_ID}`) }));
    await settle(8);
    expect(document.title).toBe("#eng · Acme");
  });

  test("a task opened over the board names the tab as its own page does, the board's name back once it closes", async () => {
    const { router } = await renderApp(at("issues"), { api: createFakeApi(seedState()) });
    await settle(8);
    expect(document.title).toBe("Tarefas · Acme");
    await act(() => router.navigate({ href: at("issues?open=126") }));
    await settle(8);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Organizar o roadmap do trimestre");
    expect(document.title).toBe("#126 Organizar o roadmap do trimestre · Tarefas · Acme");
    await act(() => router.navigate({ href: at("issues") }));
    await settle(6);
    expect(document.title).toBe("Tarefas · Acme");
  });

  test("the unread count stays in front of the page's title", async () => {
    const state = seedState();
    seedDm(state, { type: "agent", id: ADA_ID }, { unread: 3 });
    await renderApp(at("drive"), { api: createFakeApi(state) });
    await settle(8);
    expect(document.title).toBe("(3) Drive · Acme");
  });

  test("the tab speaks the person's language", async () => {
    const { services } = await renderApp(at("home"), { api: createFakeApi(seedState()) });
    await settle(8);
    expect(document.title).toBe("Início · Acme");
    await showIn(services, "en");
    expect(document.title).toBe("Home · Acme");
  });

  test("a personal workspace's name says nothing: the product's ends the title (ADR 0159)", async () => {
    const state = seedState();
    const org = state.me?.organizations[0];
    if (org) org.mode = "personal";
    const { router } = await renderApp(at("home"), { api: createFakeApi(state) });
    await settle(8);
    expect(document.title).toBe("Início · agentes.chat");
    // A group conversation goes by its name as written.
    await act(() => router.navigate({ href: at(`c/${ENG_ID}`) }));
    await settle(8);
    expect(document.title).toBe("eng · agentes.chat");
  });
});

describe("a title from its pieces", () => {
  test("most specific first, the empty ones left out, each on one line", () => {
    expect(tabTitle(["Onboarding", null, undefined, false, "", "Wiki"])).toBe("Onboarding · Wiki");
    expect(tabTitle(["  Relatório\n de   março ", "Drive"])).toBe("Relatório de março · Drive");
    expect(tabTitle([])).toBe("");
  });

  test("a long piece is cut at a word, never inside an emoji", () => {
    const words = "Precisamos revisar o contrato com o fornecedor antes da reunião de sexta e mandar a proposta";
    const cut = tabTitle([words]);
    expect(cut).toBe("Precisamos revisar o contrato com o fornecedor antes da reunião de sexta e…");
    expect(cut.length).toBeLessThanOrEqual(81);
    const emoji = `${"a".repeat(79)}😀 depois`;
    expect(tabTitle([emoji])).toBe(`${"a".repeat(79)}…`);
  });
});
