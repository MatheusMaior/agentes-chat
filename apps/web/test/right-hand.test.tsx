import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { DESKTOP_QUERY } from "@/components/NavDrawer";
import {
  ADA_ID,
  createFakeApi,
  ENG_ID,
  type FakeState,
  fakeBrowserOf,
  fakeMachinesOf,
  GENERAL_ID,
  LODI_ID,
  meAsAdmin,
  ORG_ID,
  seedDm,
  seedState,
  withChatPrefs,
  withRightHand,
} from "./fake-api";
import { renderApp, screen, settle } from "./render";

/** The team's right hand (ADR 0137) on the web: its pinned row, the members column, its profile, its DM, Settings. */

let media: { mockRestore: () => void } | null = null;
afterEach(() => {
  cleanup();
  media?.mockRestore();
  media = null;
  localStorage.clear();
});

const go = async (state: FakeState, path = `c/${GENERAL_ID}`) => {
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api: createFakeApi(state) });
  await settle(8);
  return { ...r, state };
};
const nav = () => screen().getByRole("navigation", { name: "Navegação do workspace" });
const pinRow = () => nav().querySelector<HTMLElement>("a[data-right-hand]");
const click = async (el: Element, rounds = 6) => {
  await act(async () => fireEvent.click(el));
  await settle(rounds);
};

describe("the right hand's row in the sidebar", () => {
  test("the first row of Mensagens diretas, its label as the tag after its name; a favorite agent stays in Favoritos", async () => {
    const state = withRightHand(seedState());
    seedDm(state, { type: "agent", id: LODI_ID }, { ago: 2 });
    seedDm(state, { type: "agent", id: ADA_ID }, { ago: 5 });
    seedDm(state, { type: "person", id: "u-joao" }, { ago: 1 });
    state.sidebarView = {
      agentSort: "workspace",
      pins: { agents: [ADA_ID], channels: [], people: [] },
    };
    await go(state);
    const row = pinRow();
    expect(row).toBeTruthy();
    const dms = nav().querySelector<HTMLElement>('[data-section="people"]');
    const body = dms?.querySelector(".sidebar__section-body");
    // First, though João wrote later.
    expect(body?.firstElementChild).toBe(row);
    expect(row?.getAttribute("href")).toBe(`/org/${ORG_ID}/dm/agent/${LODI_ID}`);
    expect(row?.querySelector(".sidebar__item-label")?.textContent).toBe("Lodi");
    expect(row?.querySelector(".sidebar__kind")?.textContent).toBe("seu braço direito");
    // Quiet words right after its name, no plate: whole or not shown, never cut.
    expect(row?.querySelector(".sidebar__who > .sidebar__kind")?.classList.contains("ac-tag")).toBe(false);
    const favorites = nav().querySelector<HTMLElement>('[data-section="favorites"]');
    expect(favorites?.querySelector(`[data-agent-row="${ADA_ID}"]`)).toBeTruthy();
    expect(favorites?.contains(row as Node)).toBe(false);
    // Closed, Mensagens diretas still shows it (the stylesheet keeps `[data-right-hand]` in sight).
    await click(dms?.querySelector(".sidebar__section-toggle") as HTMLElement);
    expect(dms?.querySelector(".sidebar__section")?.getAttribute("data-open")).toBe("false");
    expect(body?.firstElementChild).toBe(pinRow());
  });

  test("its tip says how it is when a count covers its face's badge, and nothing the row shows", async () => {
    const state = withRightHand(seedState());
    seedDm(state, { type: "agent", id: LODI_ID }, { ago: 2, unread: 3 });
    await go(state);
    expect(pinRow()?.getAttribute("title")).toBe("Disponível");
  });

  test("with no other agent, it offers no first agent to a member who can't create one", async () => {
    const state = withRightHand(seedState({ agents: [] }));
    const org = state.me?.organizations[0];
    if (org) org.role = "member";
    await go(state);
    const dms = nav().querySelector<HTMLElement>('[data-section="people"]');
    expect(dms?.querySelector(".sidebar__section-body")?.firstElementChild).toBe(pinRow());
    expect(dms?.textContent).not.toContain("Criar agente");
  });

  test("its label and, on its face, its DM's unread count when it answered; no mark after its last message", async () => {
    const state = withRightHand(seedState());
    seedDm(state, { type: "agent", id: LODI_ID }, { unread: 2 });
    await go(state);
    expect(pinRow()?.textContent).toContain("seu braço direito");
    expect(pinRow()?.textContent).not.toContain("Novo");
    expect(pinRow()?.querySelector(".sidebar__lines-sub")?.children).toHaveLength(1);
    expect(pinRow()?.querySelector(".ac-avatar .sidebar__face-count")?.textContent).toBe("2");
  });

  test("outside its audience, there is no row", async () => {
    await go(
      withRightHand(seedState(), { ownerUserId: "u-joao", audience: { mode: "people", userIds: [], roleIds: ["r"] } }),
    );
    expect(pinRow()).toBeNull();
  });
});

describe("the right hand elsewhere", () => {
  test("the members column doesn't list it: it is in no channel, an @mention reaches it", async () => {
    media = spyOn(window, "matchMedia").mockImplementation(
      (q: string) =>
        ({
          matches: q === DESKTOP_QUERY,
          media: q,
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    );
    const r = await go(withRightHand(seedState()), `c/${ENG_ID}`);
    await act(async () => r.sockets.last().open());
    const column = screen().getByRole("complementary", { name: "Membros de #eng" });
    const agents = within(column).getByRole("region", { name: "Agentes" });
    const names = [...agents.querySelectorAll(".members-side__label")].map((n) => n.textContent);
    expect(names.length).toBeGreaterThan(0);
    expect(names).not.toContain("Lodi");
    expect(column.textContent).not.toContain("chame com @lodi");
  });

  test("its DM says what it is; its composer names it with no reassurance after", async () => {
    await go(withRightHand(seedState()), `dm/agent/${LODI_ID}`);
    const header = document.querySelector(".channel__header") as HTMLElement;
    // As the language writes it; the line's first letter goes up in CSS (no case change on translated text).
    const topic = header.querySelector(".channel__topic[data-right-hand]");
    // What it is: its first message says how it works.
    expect(topic?.textContent).toBe("seu braço direito");
    // Even with no AI yet, the header opens the viewer's own choice.
    const picker = within(header).getByRole("button", { name: "Mudar o modelo de Lodi" });
    expect(picker.textContent).toBe("Sua IA");
    expect(header.textContent).not.toContain("Computador");
    expect(screen().getByRole("combobox", { name: "Mensagem para Lodi" })).toBeTruthy();
    await click(picker);
    expect(screen().getByRole("dialog", { name: "A IA do Lodi nesta conversa" })).toBeTruthy();
  });

  test("its greeting's paragraphs sit in a typed message's Markdown wrapper, so its first line is where any message's is", async () => {
    await go(withChatPrefs(withRightHand(seedState()), { dmStyle: "comfortable" }), `dm/agent/${LODI_ID}`);
    const greeting = [...document.querySelectorAll(".ac-msg__text b")].find((b) =>
      b.textContent?.startsWith("Oi, eu sou o Lodi"),
    );
    const wrapper = greeting?.closest("p")?.parentElement;
    expect(wrapper?.className).toBe("md md--message");
    expect(wrapper?.parentElement?.classList.contains("ac-msg__text")).toBe(true);
  });

  test("its greeting's name opens the profile card, as any message's; in its DM no face, the sides say who spoke", async () => {
    await go(withChatPrefs(withRightHand(seedState()), { dmStyle: "comfortable" }), `dm/agent/${LODI_ID}`);
    const greeting = [...document.querySelectorAll(".ac-msg")].find((m) =>
      m.textContent?.includes("Oi, eu sou o Lodi"),
    );
    expect(greeting?.querySelector(".ac-msg__avatar")).toBeNull();
    expect(greeting?.getAttribute("data-faces")).toBe("false");
    expect(document.querySelector(".channel__messages")?.getAttribute("data-faces")).toBe("false");
    const name = greeting?.querySelector(".profile-trigger--name") as HTMLElement;
    expect(name.getAttribute("aria-label")).toBe("Perfil de Lodi");
    await click(name);
    const card = document.querySelector(".profile-card")?.textContent ?? "";
    expect(card).toContain("Lodi");
    // One Lodi, each person's own conversation with it: one short line each.
    for (const line of [
      "Age como você, sem ir além",
      "Sua conversa e memória ficam com você",
      "Pensa com a sua IA ou a do workspace",
      "Nos canais, age por quem pediu",
    ])
      expect(card).toContain(line);
    expect(card).not.toContain("quando chamado");
  });

  test("its page says it is each person's own and opens how it works in a dialog", async () => {
    await go(withRightHand(seedState()), `agents/${LODI_ID}`);
    expect(document.querySelector(".page")?.textContent).toContain("O assistente de cada pessoa.");
    await click(screen().getByRole("button", { name: "Como funciona" }));
    const how = screen().getByRole("dialog", { name: "Como funciona" });
    expect(how.textContent).toContain("Age como você, sem ir além");
    // Said once on the page: the AI picker and the whole workspace's group below say the rest.
    expect(how.textContent).not.toContain("Pensa com a sua IA");
    expect(how.textContent).not.toContain("valem para todos");
    // The exception behind its ⓘ, never in the way.
    expect(how.querySelector(".ac-hintline")).not.toBeNull();
  });

  test("with a team and no card left, its greeting still ends with the way to build the team", async () => {
    const state = withRightHand(seedState());
    seedDm(state, { type: "agent", id: LODI_ID }, { body: "oi, tudo bem?" });
    await go(state, `dm/agent/${LODI_ID}`);
    await click(screen().getByRole("button", { name: "Montar o time" }));
    expect(state.messages.some((m) => m.body === "Me ajuda a montar o time.")).toBe(true);
  });

  test("a long DM shows its greeting above its first message, once older pages reach it: none lands under it", async () => {
    const state = withRightHand(seedState());
    const channelId = seedDm(state, { type: "agent", id: LODI_ID }, { ago: 200, body: "a primeira" });
    for (let i = 0; i < 130; i++)
      state.messages.push({
        id: `line-${i}`,
        channelId,
        threadId: null,
        author: { type: "person", id: state.me?.user.id ?? "" },
        body: `linha ${i}`,
        mentionedAgentIds: [],
        agentRunId: null,
        createdAt: new Date(Date.now() - (130 - i) * 60_000).toISOString(),
      });
    await go(state, `dm/agent/${LODI_ID}`);
    const list = screen().getByRole("region", { name: "Mensagens" });
    expect(list.textContent).toContain("linha 129");
    expect(list.textContent).not.toContain("Oi, eu sou o Lodi");
    await act(async () => {
      fireEvent.wheel(list);
      fireEvent.scroll(list, { target: { scrollTop: 0 } });
    });
    await settle(6);
    const greeting = [...list.querySelectorAll(".ac-msg")].find((m) => m.textContent?.includes("Oi, eu sou o Lodi"));
    const first = list.querySelector(`[data-message-id="m-${channelId}"]`);
    expect(first?.textContent).toContain("a primeira");
    expect(greeting?.compareDocumentPosition(first as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  }, 15_000);

  test("someone it greeted when they joined: its stored question with the areas to tap, and no other ask above it", async () => {
    const state = withRightHand(seedState());
    const channelId = seedDm(state, { type: "agent", id: LODI_ID }, { body: "You just joined Acme." });
    const greeting = state.messages.find((m) => m.channelId === channelId);
    if (greeting)
      greeting.meta = {
        bodyCode: "welcome_member",
        bodyParams: { org: "Acme" },
        replyChips: { choices: ["Marketing", "Vendas"], multiple: false, step: 1, of: 1 },
      };
    // They never picked how agents talk to them: without the greeting, its intro would ask that.
    const org = state.me?.organizations[0];
    if (org) org.agentStyle = null;
    await go(state, `dm/agent/${LODI_ID}`);
    // Worded in the reader's language, whatever the server stored.
    const text = document.querySelector(".channel__messages")?.textContent;
    expect(text).toContain("Você acabou de entrar na Acme. Do que você cuida por aqui?");
    expect(text).not.toContain("Como prefere que eu fale com você?");
    // Nor the way to build the team, which the same conversation without the greeting ends its intro with.
    expect(screen().queryByRole("button", { name: "Montar o time" })).toBeNull();
    // A tap is the person's own message. Answered, the top of its DM asks what it asks anyone.
    await click(screen().getByRole("button", { name: "Vendas" }));
    // It says who worded it.
    expect(state.messages.find((m) => m.author.type === "person" && m.body === "Vendas")?.meta?.untyped).toBe(true);
    expect(document.querySelector(".channel__messages")?.textContent).toContain("Como prefere que eu fale com você?");
  });

  test("while the conversation loads, a member is asked nothing that would leave once its greeting shows", async () => {
    const state = withRightHand(seedState());
    meAsAdmin(state);
    const channelId = seedDm(state, { type: "agent", id: LODI_ID }, { body: "You just joined Acme." });
    const greeting = state.messages.find((m) => m.channelId === channelId);
    if (greeting) greeting.meta = { bodyCode: "welcome_member", bodyParams: { org: "Acme" } };
    const org = state.me?.organizations[0];
    if (org) org.agentStyle = null;
    const api = createFakeApi(state);
    const read = api.chat.messages;
    let arrive = () => {};
    const held = new Promise<void>((r) => {
      arrive = r;
    });
    api.chat.messages = async (...args) => {
      await held;
      return read(...args);
    };
    await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api });
    await settle(8);
    const text = () => document.querySelector(".channel__messages")?.textContent;
    // The intro lands with the rows, never alone over their skeleton.
    expect(text()).not.toContain("Oi, eu sou o Lodi");
    expect(text()).not.toContain("Como prefere que eu fale com você?");
    expect(screen().queryByRole("button", { name: "Montar o time" })).toBeNull();
    await act(async () => arrive());
    await settle(8);
    expect(document.querySelector(".channel__messages > .dm-intro")?.textContent).toContain("Oi, eu sou o Lodi");
    expect(text()).toContain("Você acabou de entrar na Acme.");
    expect(text()).not.toContain("Como prefere que eu fale com você?");
  });

  test("on the first visit it waves under its greeting, once: the visit marks its DM read, so the next has no wave", async () => {
    const state = withRightHand(seedState());
    state.dms.push({
      channelId: "dm-lodi",
      with: { type: "agent", id: LODI_ID, name: "Lodi", handle: "lodi" },
      everRead: false,
    });
    state.channelMembers["dm-lodi"] = [
      { type: "person", id: state.me?.user.id ?? "" },
      { type: "agent", id: LODI_ID },
    ];
    await go(state, `dm/agent/${LODI_ID}`);
    const sticker = document.querySelector('.ac-msg canvas.ac-sticker[data-mood="wave"]');
    expect(sticker?.getAttribute("aria-hidden")).toBe("true");
    expect(sticker?.classList.contains("ac-msg-media")).toBe(true);
    expect(state.calls).toContainEqual({ method: "dms.markRead", args: [ORG_ID, "dm-lodi"] });
    cleanup();
    await go(state, `dm/agent/${LODI_ID}`);
    expect(document.querySelector(".ac-msg__text b")?.textContent).toStartWith("Oi, eu sou o Lodi");
    // Under the greeting, what it is and how it works, in its own voice.
    expect(document.querySelector(".dm-intro .ac-msg__text")?.textContent).toContain(
      "Sou seu braço direito: ajo com os seus acessos e só lembro da nossa conversa.",
    );
    expect(document.querySelector('canvas[data-mood="wave"]')).toBeNull();
  });

  test("Lodi's page: its name, the lock line and its audit link", async () => {
    await go(withRightHand(seedState()), `agents/${LODI_ID}`);
    expect(screen().getByRole("heading", { name: "Lodi" })).toBeTruthy();
    const body = document.querySelector(".page") as HTMLElement;
    expect(body.textContent).toContain(
      "O nome e o @ dele não mudam, para todo mundo chamar ele do mesmo jeito no app e nos chats conectados.",
    );
    expect(body.textContent).toContain("O Lodi não pode ser arquivado nem apagado.");
    expect(within(body).getByRole("link", { name: "Ver o que o Lodi fez" }).getAttribute("href")).toBe(
      `/org/${ORG_ID}/settings/audit?agent=${LODI_ID}`,
    );
  });

  test("its Computador row opens the viewer's own place, and where it has none stays and says why", async () => {
    const page = async (
      desktop: { available: boolean; reason: string | null },
      cloud = true,
      mode?: "system" | "single",
    ) => {
      cleanup();
      const api = createFakeApi({ ...withRightHand(seedState()), authConfig: { cloud } });
      fakeBrowserOf.get(api)?.desktops.set(LODI_ID, desktop);
      if (mode) {
        const machines = fakeMachinesOf.get(api);
        machines?.pair({ id: "machine_1", name: "Servidor", os: "linux", mode });
        machines?.setAgents("machine_1", [{ id: LODI_ID, name: "Lodi", handle: "lodi" }]);
      }
      await renderApp(`/org/${ORG_ID}/agents/${LODI_ID}`, { api });
      await settle(8);
      const row = [...document.querySelectorAll<HTMLElement>(".ac-setrow")].find((r) =>
        r.textContent?.startsWith("Computador"),
      );
      if (!row) throw new Error("no Computador row");
      return row;
    };
    const mine = await page({ available: true, reason: null });
    expect(mine.tagName).toBe("BUTTON");
    expect(mine.textContent).toContain("Seu espaço próprio no computador do workspace.");
    // No computer of the workspace's own: nothing to open, and the reason in sight.
    const none = await page({ available: false, reason: "no_home" });
    expect(none.tagName).toBe("DIV");
    expect(none.textContent).toContain("Ainda sem computador.");
    // Whoever may add one gets there from the row itself, not from a path in its words.
    expect(none.textContent).not.toContain("Configurações");
    await click(within(none).getByRole("button", { name: "Adicionar um computador" }));
    expect(screen().getByRole("dialog", { name: "Conectar um dispositivo" })).toBeTruthy();
    // On a self-hosted server: the guide to making this server the agents' computer.
    const server = await page({ available: false, reason: "no_home" }, false);
    expect(server.textContent).toContain("Ainda sem computador. Configure");
    const guide = [...server.querySelectorAll("a")].find((a) => a.textContent?.startsWith("este servidor"));
    expect(guide?.getAttribute("href")).toContain("install-on-a-server");
    // A computer that runs every agent as one user still gives a place, and its line says what that keeps apart.
    const oneUser = await page({ available: true, reason: null }, true, "single");
    expect(oneUser.tagName).toBe("BUTTON");
    expect(oneUser.textContent).toContain("um só usuário");
    expect((await page({ available: true, reason: null }, true, "system")).textContent).toContain(
      "Seu espaço próprio no computador do workspace.",
    );
    // Any other state (its computer offline) is its own view's to tell.
    expect((await page({ available: false, reason: "offline" })).tagName).toBe("BUTTON");
  });

  test("Mudar visual: the face and the choices in the dialog's body, Cancelar and Salvar in its footer", async () => {
    await go(withRightHand(seedState()), `agents/${LODI_ID}`);
    await click(screen().getByRole("button", { name: "Mudar o visual do Lodi" }));
    const dialog = screen().getByRole("dialog", { name: "Mudar visual" });
    const body = dialog.querySelector(":scope > .ac-dialog__body") as HTMLElement;
    expect(body.querySelector(".rh-set__face")).not.toBeNull();
    expect(body.querySelector(".agp-look")).not.toBeNull();
    const foot = dialog.querySelector(":scope > .ac-dialog__foot") as HTMLElement;
    expect([...foot.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Cancelar", "Salvar"]);
  });

  test("its name and @ read there with no field to change them", async () => {
    await go(withRightHand(seedState()), `agents/${LODI_ID}`);
    expect(screen().queryByRole("textbox", { name: "Nome e visual" })).toBeNull();
    expect(document.querySelector(".rh-set__fixed")?.textContent).toBe("Lodi@lodi");
  });
});
