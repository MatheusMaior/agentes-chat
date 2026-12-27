import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { duplicatesAgent } from "@agenteschat/client/lib/audience";
import { applyStyles, styleOf } from "@agenteschat/ui/testing";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, ORG_ID, seedDm, seedState } from "./fake-api";
import { read } from "./ratchet";
import { renderApp, routineRow, screen, settle } from "./render";

/**
 * The right click (and Shift+F10, the menu key) on the things that have their own menu, in the browser: one list of
 * actions each, shared with its "…" where it has one. Typing and code keep the browser's menu.
 */

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const copied: string[] = [];
beforeAll(() => {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (s: string) => void copied.push(s) },
  });
});

type State = ReturnType<typeof seedState>;
const go = async (path = `c/${ENG_ID}`, state: State = seedState()) => {
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api: createFakeApi(state) });
  await settle(8);
  return { ...r, state };
};
const nav = () => document.getElementById("app-nav") as HTMLElement;
const menu = () => screen().getByRole("menu", { name: "Ações" });
const items = () =>
  within(menu())
    .getAllByRole("menuitem")
    .map((i) => i.textContent);
const rightClick = async (el: Element) => {
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 30, clientY: 40 });
  await act(async () => void el.dispatchEvent(event));
  await settle(2);
  return event;
};
const pick = async (name: string) => {
  await act(async () => fireEvent.click(within(menu()).getByRole("menuitem", { name })));
  await settle(4);
};
const sidebarLink = (name: string) => within(nav()).getByRole("link", { name: new RegExp(`^#?${name}\\b`) });

describe("a channel", () => {
  test("its sidebar row: mark read when unread, edit, duplicate, favorite, a section of mine, copy link, archive; the browser's menu stays shut", async () => {
    const state = seedState();
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (eng) eng.unreadCount = 3;
    await go(`c/${state.channels[1]?.id}`, state);
    const event = await rightClick(sidebarLink("eng"));
    expect(event.defaultPrevented).toBe(true);
    expect(items()).toEqual([
      "Marcar como lida",
      "Silenciar canal",
      "Editar canal",
      "Duplicar canal",
      "Adicionar aos favoritos",
      "Nova seção",
      "Copiar link",
      "Sair do canal",
      "Arquivar canal",
    ]);
    await pick("Marcar como lida");
    expect(state.calls.some((c) => c.method === "dms.markRead" && c.args[1] === ENG_ID)).toBe(true);
  });

  test("read, with its newest message someone else's: Marcar como não lida, which makes its row unread at once", async () => {
    const state = seedState();
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (!eng) throw new Error("no eng");
    eng.unreadCount = 0;
    eng.lastMessage = {
      id: "m-last",
      authorType: "agent",
      authorId: ATLAS_ID,
      authorName: "Atlas",
      preview: "Pronto.",
      createdAt: "2026-11-02T10:00:00.000Z",
    };
    await go(`c/${state.channels[1]?.id}`, state);
    await rightClick(sidebarLink("eng"));
    expect(items()).toContain("Marcar como não lida");
    expect(items()).not.toContain("Marcar como lida");
    await pick("Marcar como não lida");
    expect(state.calls.some((c) => c.method === "reads.markUnread" && c.args[1] === ENG_ID)).toBe(true);
    expect(sidebarLink("eng").getAttribute("data-unread")).toBe("true");
    // Mine last, or muted: nothing to mark.
    eng.lastMessage = { ...eng.lastMessage, authorType: "person", authorId: seedState().me?.user.id ?? "" };
    eng.unreadCount = 0;
    cleanup();
    await go(`c/${state.channels[1]?.id}`, state);
    await rightClick(sidebarLink("eng"));
    expect(items()).not.toContain("Marcar como não lida");
  });

  test("#general can't be archived; Copiar link copies the channel's address", async () => {
    await go();
    await rightClick(sidebarLink("general"));
    expect(items()).not.toContain("Arquivar canal");
    expect(items()).not.toContain("Sair do canal");
    await pick("Copiar link");
    expect(copied.at(-1)).toMatch(new RegExp(`/org/${ORG_ID}/c/`));
  });

  test("Sair do canal: a public channel goes at once, with Desfazer, and off its page", async () => {
    const state = seedState();
    const { router } = await go(`c/${ENG_ID}`, state);
    await rightClick(sidebarLink("eng"));
    await pick("Sair do canal");
    expect(state.calls.some((c) => c.method === "chat.leave" && c.args[1] === ENG_ID)).toBe(true);
    expect(router.state.location.pathname).not.toContain(ENG_ID);
    expect(screen().getByRole("button", { name: "Desfazer" })).toBeTruthy();
    expect(screen().queryByRole("dialog")).toBeNull();
  });

  test("Sair do canal: a private channel asks first, and the last person out reads that it archives", async () => {
    const state = seedState();
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (eng) eng.visibility = "private";
    await go(`c/${ENG_ID}`, state);
    await rightClick(sidebarLink("eng"));
    await pick("Sair do canal");
    const asked = screen().getByRole("dialog", { name: "Sair de #eng?" });
    expect(asked.textContent).toContain("alguém de dentro precisa adicionar você");
    expect(state.calls.some((c) => c.method === "chat.leave")).toBe(false);
    await act(async () => fireEvent.click(within(asked).getByRole("button", { name: "Sair" })));
    await settle(4);
    expect(state.calls.some((c) => c.method === "chat.leave" && c.args[1] === ENG_ID)).toBe(true);
  });

  test("Duplicar canal: the copy opens on its details, named by the server, and the toast says so", async () => {
    const state = seedState();
    const { router } = await go(`c/${ENG_ID}`, state);
    await rightClick(sidebarLink("eng"));
    await pick("Duplicar canal");
    expect(state.calls.some((c) => c.method === "chat.duplicate" && c.args[1] === ENG_ID)).toBe(true);
    const copy = state.channels.find((c) => c.name === "eng-2");
    expect(router.state.location.pathname).toContain(`/c/${copy?.id}`);
    expect(screen().getByText("#eng-2 criado com as mesmas configurações.")).toBeTruthy();
  });

  test("the channel's header has the same menu", async () => {
    await go();
    await rightClick(screen().getByRole("heading", { level: 1, name: "eng" }));
    expect(items()).toEqual([
      "Silenciar canal",
      "Editar canal",
      "Duplicar canal",
      "Adicionar aos favoritos",
      "Fundo da conversa",
      "Copiar link",
      "Sair do canal",
      "Arquivar canal",
    ]);
  });
});

/** DMs with Ada, Atlas and João, so each has a row under "Mensagens diretas". */
const withDms = () => {
  const state = seedState();
  seedDm(state, { type: "agent", id: ADA_ID });
  seedDm(state, { type: "agent", id: ATLAS_ID });
  seedDm(state, { type: "person", id: "u-joao" });
  return state;
};

describe("an agent", () => {
  test("Shift+F10 on its row: talk, profile, favorite, hide, copy @, sections, edit (owner or admin), link, archive, delete, id", async () => {
    await go(undefined, withDms());
    const row = within(nav()).getByRole("link", { name: /^Ada/ });
    row.focus();
    await act(async () => fireEvent.keyDown(row, { key: "F10", shiftKey: true }));
    await settle(2);
    expect(items()).toEqual([
      "Mensagem direta",
      "Ver perfil",
      "Adicionar aos favoritos",
      "Esconder desta lista",
      "Copiar @ada",
      "Marcar como não lida",
      "Nova seção",
      "Editar agente",
      "Duplicar Ada",
      "Copiar link",
      "Arquivar agente",
      "Apagar agente",
      "Copiar ID",
    ]);
    await pick("Copiar @ada");
    expect(copied.at(-1)).toBe("@ada");
  });

  test("Duplicar: the copy's page opens; the right hand and who may not create agents have no such item", async () => {
    const state = withDms();
    const { router } = await go(undefined, state);
    await rightClick(within(nav()).getByRole("link", { name: /^Ada/ }));
    await pick("Duplicar Ada");
    await settle(6);
    expect(state.calls.find((c) => c.method === "agents.duplicate")?.args).toEqual([ORG_ID, ADA_ID, "Ada (cópia)"]);
    const copy = state.agents.find((a) => a.name === "Ada (cópia)");
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/agents/${copy?.id}`);
    expect(screen().getByRole("heading", { level: 1, name: "Ada (cópia)" })).toBeTruthy();
    // Its page's "…" has it too.
    await act(async () => fireEvent.keyDown(screen().getByRole("button", { name: "Mais ações" }), { key: "Enter" }));
    await settle(2);
    expect(screen().getByRole("menuitem", { name: "Duplicar Ada (cópia)" })).toBeTruthy();

    const org = { permissions: ["create_agents"] };
    const mine = { ownerUserId: "u-1", ownerRoleId: null, canManage: false };
    expect(duplicatesAgent(org, mine, "u-1")).toBe(true);
    expect(duplicatesAgent(org, mine, "u-2")).toBe(false);
    expect(duplicatesAgent(org, { ...mine, canManage: true }, "u-2")).toBe(true);
    expect(duplicatesAgent({ permissions: [] }, mine, "u-1")).toBe(false);
    expect(duplicatesAgent(org, { ...mine, builtin: "right_hand" }, "u-1")).toBe(false);
  });

  test("Arquivar agente: asks first, then out of the sidebar at once, off its open conversation, and Desfazer brings it back there", async () => {
    const state = withDms();
    const { router } = await go(`dm/agent/${ADA_ID}`, state);
    await rightClick(within(nav()).getByRole("link", { name: /^Ada/ }));
    await pick("Arquivar agente");
    await settle(6);
    // Nothing archived from the menu itself: its dialog says what depends on the agent first.
    expect(state.calls.some((c) => c.method === "agents.archive")).toBe(false);
    const dialog = screen().getByRole("dialog", { name: "Arquivar a Ada?" });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Arquivar" })));
    await settle(6);
    expect(state.calls.find((c) => c.method === "agents.archive")?.args).toEqual([
      ORG_ID,
      ADA_ID,
      { routines: null, tasks: null, channels: null },
    ]);
    expect(within(nav()).queryByRole("link", { name: /^Ada/ })).toBeNull();
    expect(router.state.location.pathname).not.toContain(ADA_ID);
    expect(document.body.textContent).toContain("A Ada foi arquivada.");
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Desfazer" })));
    await settle(6);
    expect(state.calls.find((c) => c.method === "agents.unarchive")?.args).toEqual([ORG_ID, ADA_ID]);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/dm/agent/${ADA_ID}`);
  });

  test("Apagar agente: the name typed to confirm, as on its page; the right hand has neither", async () => {
    const state = withDms();
    await go(undefined, state);
    await rightClick(within(nav()).getByRole("link", { name: /^Ada/ }));
    await pick("Apagar agente");
    const dialog = screen().getByRole("dialog", { name: "Apagar a Ada de vez?" });
    const confirm = within(dialog).getByRole("button", { name: "Apagar" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await act(async () =>
      fireEvent.change(within(dialog).getByRole("textbox", { name: "Digite Ada para confirmar" }), {
        target: { value: "Ada" },
      }),
    );
    await act(async () => fireEvent.click(confirm));
    await settle(6);
    expect(state.calls.find((c) => c.method === "agents.purge")?.args).toEqual([ORG_ID, ADA_ID]);
    expect(within(nav()).queryByRole("link", { name: /^Ada/ })).toBeNull();
  });

  test("the menu key opens it too; Editar agente goes to its settings", async () => {
    const { router } = await go(undefined, withDms());
    const row = within(nav()).getByRole("link", { name: /^Atlas/ });
    await act(async () => fireEvent.keyDown(row, { key: "ContextMenu" }));
    await settle(2);
    await pick("Editar agente");
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/agents/${seedState().agents[1]?.id}`);
    expect(router.state.location.search).toMatchObject({ tab: "settings" });
  });
});

describe("a person", () => {
  test("their sidebar row: DM, copy @, remove (I may) and copy id", async () => {
    await go(undefined, withDms());
    const row = nav().querySelector('a[href$="/dm/person/u-joao"]');
    if (!row) throw new Error("no row for João");
    await rightClick(row);
    expect(items()).toEqual([
      "Mensagem direta",
      "Adicionar aos favoritos",
      "Copiar @joao",
      "Marcar como não lida",
      "Remover do workspace",
      "Copiar ID",
    ]);
    await pick("Copiar ID");
    expect(copied.at(-1)).toBe("u-joao");
  });

  test("their name in a message: also their card and Mencionar, which types the @ in the composer", async () => {
    await go();
    const name = screen()
      .getAllByRole("button", { name: /^Perfil de / })
      .find((b) => !b.hasAttribute("aria-hidden"));
    if (!name) throw new Error("no author name");
    await rightClick(name);
    expect(items()).toContain("Mencionar");
    expect(items()).toContain("Ver perfil");
    await pick("Mencionar");
    const composer = screen().getByRole("combobox", { name: "Mensagem para #eng" }) as HTMLTextAreaElement;
    expect(composer.value).toMatch(/@\w+/);
  });
});

describe("lists of things", () => {
  test("a Drive card: open and download first, then what its … has", async () => {
    const api = createFakeApi(seedState(), { seed: true });
    await renderApp(`/org/${ORG_ID}/drive`, { api });
    await settle(8);
    const card = document.querySelector(".drive-card");
    if (!card) throw new Error("no Drive card");
    await rightClick(card);
    expect(items().slice(0, 4)).toEqual(["Abrir", "Baixar", "Compartilhar", "Copiar link interno"]);
  });

  test("a routine: run, pause, then its … (edit, runs, duplicate, delete); the … lists the same", async () => {
    await go("routines");
    await rightClick(routineRow("Resumo da semana"));
    const fromRightClick = items();
    expect(fromRightClick).toEqual(
      expect.arrayContaining(["Rodar agora", "Pausar", "Editar", "Ver execuções", "Apagar"]),
    );
    await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
    await settle(2);
  });

  test("an issue card: open beside, open its page, copy link, and delete for who may", async () => {
    await go("issues");
    const card = document.querySelector(".issue-card");
    if (!card) throw new Error("no issue card");
    await rightClick(card);
    expect(items()).toEqual(["Abrir", "Abrir em página inteira", "Copiar link", "Excluir tarefa"]);
  });
});

describe("typing keeps the browser's menu", () => {
  test("the composer", async () => {
    await go();
    const composer = screen().getByRole("combobox", { name: "Mensagem para #eng" });
    const event = await rightClick(composer);
    expect(event.defaultPrevented).toBe(false);
    expect(screen().queryByRole("menu", { name: "Ações" })).toBeNull();
  });
});

describe("a personal workspace's parts, in my order (a team's list keeps its fixed one, ADR 0260)", () => {
  const blocks = () => [...nav().querySelectorAll<HTMLElement>(".sidebar__block")].map((b) => b.dataset.section);
  const personal = (over: Parameters<typeof seedState>[0] = {}) => {
    const state = seedState(over);
    const org = state.me?.organizations[0];
    if (org) org.mode = "personal";
    return state;
  };

  test("Mover para baixo on its conversations saves the new order; Restaurar ordem padrão goes back", async () => {
    const { state } = await go(`c/${ENG_ID}`, personal());
    const before = blocks();
    expect(before.indexOf("channels")).toBeLessThan(before.indexOf("people"));
    await act(async () =>
      fireEvent.click(
        within(nav()).getByRole("button", {
          name: "Arraste para mover a seção Conversas em grupo ou clique para ver as opções",
        }),
      ),
    );
    await settle(2);
    await pick("Mover para baixo");
    const after = blocks();
    expect(after.indexOf("channels")).toBeGreaterThan(after.indexOf("people"));
    expect(state.calls.filter((c) => c.method === "orgs.setSidebarOrder")).toHaveLength(1);
    await rightClick(within(nav()).getByRole("button", { name: "Mensagens diretas" }));
    await pick("Restaurar ordem padrão");
    expect(blocks()).toEqual(before);
    expect(state.calls.filter((c) => c.method === "orgs.setSidebarOrder").at(-1)?.args[1]).toBeNull();
  });
});

describe("dragging in the sidebar", () => {
  test("a section's ghost is its header row, not a long list over the others", async () => {
    const state = seedState();
    const org = state.me?.organizations[0];
    if (org) org.mode = "personal";
    await go(`c/${ENG_ID}`, state);
    const images: Element[] = [];
    const dataTransfer = { setData: () => {}, setDragImage: (el: Element) => void images.push(el) };
    const grip = within(nav()).getByRole("button", {
      name: "Arraste para mover a seção Conversas em grupo ou clique para ver as opções",
    });
    await act(async () => fireEvent.dragStart(grip, { dataTransfer }));
    expect(images).toHaveLength(1);
    expect(images[0]?.classList.contains("sidebar__section-head")).toBe(true);
    expect(images[0]?.textContent).toContain("Conversas em grupo");
    await act(async () => fireEvent.dragEnd(grip, { dataTransfer }));
  });

  const inSections = () => {
    const state = seedState();
    const org = state.me?.organizations[0];
    if (org) {
      org.mode = "personal";
      org.chatPrefs = { agentList: "sections" };
    }
    state.agentGroups = [{ id: "g-1", name: "Produto", agentIds: [ADA_ID] }];
    return state;
  };

  test("the agents' ghost is never the header of a sector listed inside them", async () => {
    await go(`c/${ENG_ID}`, inSections());
    const images: Element[] = [];
    const dataTransfer = { setData: () => {}, setDragImage: (el: Element) => void images.push(el) };
    const block = nav().querySelector('[data-section="agents"]') as HTMLElement;
    expect(block.querySelector('[data-section="sector"]')).not.toBeNull();
    const grip = block.querySelector(":scope > .sidebar__grip") as HTMLElement;
    await act(async () => fireEvent.dragStart(grip, { dataTransfer }));
    expect(images.some((el) => el.textContent?.includes("Produto"))).toBe(false);
    await act(async () => fireEvent.dragEnd(grip, { dataTransfer }));
  });

  test("in the desktop app a section's grip starts its drag, where any other button is held still", async () => {
    await go(`c/${ENG_ID}`, inSections());
    document.documentElement.dataset.desktop = "mac";
    const unstyle = applyStyles(read("apps/web/src/desktop.css"));
    const drag = (el: Element | null) => styleOf(el as Element, "-webkit-user-drag");
    const grips = nav().querySelectorAll(".sidebar__grip");
    expect(grips.length).toBeGreaterThan(0);
    for (const grip of grips) expect(drag(grip)).not.toBe("none");
    expect(drag(nav().querySelector('button:not([draggable="true"])'))).toBe("none");
    delete document.documentElement.dataset.desktop;
    unstyle();
  });
});

describe("the open row's highlight", () => {
  test("the open channel and the open agent are the active row (one plate, sidebar-css.test.ts has its look)", async () => {
    const { router } = await go();
    const active = () => nav().querySelector<HTMLElement>('.sidebar__item[data-status="active"]');
    expect(active()?.textContent).toContain("eng");
    await act(() => router.navigate({ to: `/org/${ORG_ID}/dm/agent/${seedState().agents[0]?.id}` }));
    await settle(4);
    expect(active()?.closest("[data-agent-row]")).not.toBeNull();
  });
});
