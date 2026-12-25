import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { Icon } from "@agenteschat/ui";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { NEW_CHANNEL_EVENT } from "@/components/sidebar-state";
import {
  ADA_ID,
  ATLAS_ID,
  createFakeApi,
  ENG_ID,
  GENERAL_ID,
  meWithRole,
  ORG_ID,
  seedDm,
  seedState,
  withChatPrefs,
} from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const INTEGRATIONS = "00000000-0000-4000-8000-0000000000e1";
const ENGINEERING = "00000000-0000-4000-8000-0000000000f1";
const BOARD = "00000000-0000-4000-8000-0000000000f2";

type State = ReturnType<typeof seedState>;
const as = (role: "owner" | "member", state = seedState()) => {
  if (state.me?.organizations[0]) state.me.organizations[0].role = role;
  return state;
};
/**
 * Acme where Ada answers only João, her owner, and is Integrations' only agent; #eng sits in the sector Engenharia, and
 * Diretoria holds only private channels I'm not in (the server leaves them out of my list). I am Walter, with a DM
 * with each agent (Atlas's the latest).
 */
function acme(role: "owner" | "member") {
  const state = as(role);
  const ada = state.agents.find((a) => a.id === ADA_ID);
  if (ada) ada.audience = { mode: "owner", userIds: [] };
  state.agentGroups = [
    { id: INTEGRATIONS, name: "Integrations", agentIds: [ADA_ID] },
    { id: ENGINEERING, name: "Engenharia", agentIds: [] },
    { id: BOARD, name: "Diretoria", agentIds: [] },
  ];
  for (const c of state.channels) if (c.id === ENG_ID) c.groupId = ENGINEERING;
  seedDm(state, { type: "agent", id: ADA_ID }, { ago: 2 });
  seedDm(state, { type: "agent", id: ATLAS_ID }, { ago: 1 });
  return state;
}
const go = async (state: State, path = `c/${ENG_ID}`) => {
  await renderApp(`/org/${ORG_ID}/${path}`, { api: createFakeApi(state) });
  await settle(8);
};
const nav = () => screen().getByRole("navigation", { name: "Navegação do workspace" });
const sections = () => [...nav().querySelectorAll(".sidebar__section-toggle")].map((b) => b.textContent);
const agentRows = () =>
  [...nav().querySelectorAll("[data-agent-row] .sidebar__item-label")].map((label) => label.textContent);
const typeIn = (el: HTMLTextAreaElement, value: string) =>
  act(async () => {
    fireEvent.change(el, { target: { value, selectionStart: value.length, selectionEnd: value.length } });
  });

describe("what a member's sidebar lists", () => {
  test("a DM an agent wrote them lists whoever it answers, its owner as its tag; an empty one of hers doesn't", async () => {
    await go(acme("member"));
    // Ada answers only João and is unlisted to Walter, but she wrote him: her DM lists, and counts.
    expect(agentRows()).toEqual(["Atlas", "Ada"]);
    const ada = nav().querySelector(`[data-agent-row="${ADA_ID}"]`) as HTMLElement;
    expect(ada.querySelector(".sidebar__kind")?.textContent).toBe("de João");
    expect(ada.querySelector("a")?.getAttribute("href")).toBe(`/org/${ORG_ID}/dm/agent/${ADA_ID}`);
    expect(ada.querySelector(".ac-icon")).toBeNull();
    expect(sections()).not.toContain("Integrations");
    // The team's directory stays a click away.
    expect(within(nav()).getByRole("link", { name: "Equipe" })).toBeTruthy();
    cleanup();
    const unread = acme("member");
    const dm = unread.dms.find((d) => d.with.id === ADA_ID);
    if (dm) dm.unread = 3;
    await go(unread);
    expect(document.title.startsWith("(3) ")).toBe(true);
    cleanup();
    // Nothing from her: no row.
    const quiet = acme("member");
    quiet.dms = quiet.dms.filter((d) => d.with.id !== ADA_ID);
    quiet.messages = quiet.messages.filter((m) => m.channelId !== `dm-${ADA_ID}`);
    await go(quiet);
    expect(agentRows()).toEqual(["Atlas"]);
  });

  test("owned agents appear as defaults only after preferences load, never over a saved empty list", async () => {
    for (const empty of [true, false]) {
      const state = acme("owner");
      const atlas = state.agents.find((a) => a.id === ATLAS_ID);
      if (!atlas || !state.me) throw new Error("Missing agent fixture");
      atlas.ownerUserId = state.me.user.id;
      const api = createFakeApi(state);
      let resume = () => {};
      const delay = new Promise<void>((resolve) => {
        resume = resolve;
      });
      api.orgs.sidebarView = async () => {
        await delay;
        return { agentSort: "workspace", pins: null, favorites: empty ? [] : null };
      };
      await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
      await settle(8);
      const scroll = nav().querySelector(".sidebar__scroll");
      expect(scroll?.getAttribute("data-pending")).toBe("true");
      expect(nav().querySelector('[data-section="favorites"]')).toBeNull();
      resume();
      await settle(8);
      expect(scroll?.hasAttribute("data-pending")).toBe(false);
      expect(!!nav().querySelector('[data-section="favorites"]')).toBe(!empty);
      cleanup();
    }
  });

  test("a private agent that wrote them can be a favorite: its row moves to Favoritos and stays there", async () => {
    const state = acme("member");
    state.sidebarView = { agentSort: "workspace", pins: null, favorites: [`agent:${ADA_ID}`] };
    await go(state);
    const favorites = within(nav())
      .getByRole("button", { name: "Favoritos" })
      .closest(".sidebar__section") as HTMLElement;
    expect([...favorites.querySelectorAll("[data-agent-row] .sidebar__item-label")].map((l) => l.textContent)).toEqual([
      "Ada",
    ]);
    // Once, in Favoritos alone.
    expect(agentRows()).toEqual(["Ada", "Atlas"]);
  });

  test("no sector in the list at all: Canais and Mensagens diretas, sectors stay on Equipe (ADR 0260)", async () => {
    await go(acme("member"));
    expect(sections()).toEqual(["Canais", "Mensagens diretas"]);
  });

  test("@ offers only the agents that answer them", async () => {
    await go(acme("member"));
    const box = screen().getByRole("combobox", { name: /Mensagem para/ }) as HTMLTextAreaElement;
    await typeIn(box, "oi @a");
    const offered = within(screen().getByRole("listbox", { name: "Pessoas e agentes" }))
      .getAllByRole("option")
      .map((o) => o.textContent ?? "");
    expect(offered.some((n) => n.includes("Atlas"))).toBe(true);
    expect(offered.some((n) => n.includes("Ada"))).toBe(false);
  });

  test("an empty channel's suggestions and its / commands go to an agent that answers them", async () => {
    const state = acme("member");
    state.channelMembers[GENERAL_ID] = [
      { type: "person", id: "u-walter" },
      { type: "agent", id: ADA_ID },
      { type: "agent", id: ATLAS_ID },
    ];
    await go(state, `c/${GENERAL_ID}`);
    const chips = document.querySelector(".channel__suggestions")?.textContent ?? "";
    expect(chips).toContain("@Atlas");
    expect(chips).not.toContain("@Ada");
    const box = screen().getByRole("combobox", { name: /Mensagem para/ }) as HTMLTextAreaElement;
    await typeIn(box, "/");
    await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
    expect(box.value).toBe("@atlas monte um relatório sobre ");
  });

  test("Create channel offers only the agents they may put there: their own, or ones they manage", async () => {
    const picker = async (state: State) => {
      await go(state);
      await act(async () => window.dispatchEvent(new Event(NEW_CHANNEL_EVENT)));
      await settle(3);
      const dialog = screen().getByRole("dialog", { name: "Criar canal" });
      return within(dialog).getByRole("region", { name: "Buscar pessoa ou agente" }).textContent;
    };
    // Atlas answers them, but only João and who manages Atlas put it in a channel (the server's
    // `requirePlacesAgent`); an agent of their own they do.
    expect(await picker(acme("member"))).not.toContain("Atlas");
    cleanup();
    const owning = acme("member");
    const atlas = owning.agents.find((a) => a.id === ATLAS_ID);
    if (atlas) atlas.ownerUserId = "u-walter";
    expect(await picker(owning)).toContain("Atlas");
    cleanup();
    // "Edit agents" reaches the agents that answer them, never Ada, who answers only João (ADR 0085 addendum).
    const keyHolder = acme("member");
    meWithRole(keyHolder, ["manage_agents"]);
    const offered = await picker(keyHolder);
    expect(offered).toContain("Atlas");
    expect(offered).not.toContain("Ada");
  });

  test("Edit agents lists no agent that doesn't answer them unless it wrote them, an old saved choice aside", async () => {
    const keyHolder = acme("member");
    meWithRole(keyHolder, ["manage_agents"]);
    keyHolder.dms = keyHolder.dms.filter((d) => d.with.id !== ADA_ID);
    keyHolder.messages = keyHolder.messages.filter((m) => m.channelId !== `dm-${ADA_ID}`);
    // An older app's saved choice is gone with the choice.
    keyHolder.sidebarView = { agentSort: "workspace", showAllAgents: true, pins: null } as typeof keyHolder.sidebarView;
    await go(keyHolder);
    // Ada answers only João: private means unlisted, so not even Team counts her.
    expect(agentRows()).toEqual(["Atlas"]);
    expect(nav().querySelector(".sidebar__see-all")).toBeNull();
  });

  test("owners and admins: the agents that talk to them, and the ones that wrote them with whose they are", async () => {
    const state = acme("owner");
    await go(state);
    expect(sections()).toEqual(["Canais", "Mensagens diretas"]);
    expect(agentRows()).toEqual(["Atlas", "Ada"]);
    const ada = within(nav()).getByRole("link", { name: /^Ada/ });
    expect(ada.querySelector(".ac-icon")).toBeNull();
    expect(ada.querySelector(".sidebar__kind")?.textContent).toBe("de João");
    expect(ada.querySelector(".sidebar__who")?.getAttribute("data-tip-whole")).toBe("Ada · de João");
  });
});

test("a private channel shows a lock where a public one shows #, in the sidebar and in its header", async () => {
  const state = seedState();
  for (const c of state.channels) if (c.id === ENG_ID) c.visibility = "private";
  await go(state);
  const glyph = (name: "lock" | "channel") => {
    const box = document.createElement("div");
    box.innerHTML = renderToStaticMarkup(<Icon name={name} />);
    return box.querySelector("svg")?.innerHTML;
  };
  const rowIcon = (name: string) =>
    [...nav().querySelectorAll<HTMLElement>("[data-kind=channel]")]
      .find((r) => r.querySelector(".sidebar__item-label")?.textContent === name)
      ?.querySelector(".sidebar__channel-icon")?.innerHTML;
  expect(rowIcon("eng")).toBe(glyph("lock"));
  expect(rowIcon("general")).toBe(glyph("channel"));
  expect(document.querySelector(".channel__title-hash")?.innerHTML).toBe(glyph("lock"));
});

describe("Equipe, a tile of the tool column", () => {
  const team = () =>
    within(within(nav()).getByRole("toolbar", { name: "Ferramentas" })).getByRole("link", { name: "Equipe" });

  test("among the tools, marked while the page is open", async () => {
    await go(acme("owner"));
    expect(team().getAttribute("href")).toBe(`/org/${ORG_ID}/team`);
    expect(team().getAttribute("data-status")).toBeNull();
    cleanup();
    await go(acme("owner"), "team");
    expect(team().getAttribute("data-status")).toBe("active");
  });

  test("collapsed, the column keeps it with the other tools", async () => {
    await go(acme("owner"));
    const toggle = () => within(nav()).getByRole("button", { name: /barra lateral$/ });
    await act(async () => fireEvent.click(toggle()));
    try {
      expect(nav().getAttribute("data-rail")).toBe("true");
      expect(team()).toBeTruthy();
    } finally {
      // The rail is kept for the whole page, not per render: back to the full sidebar for the other tests.
      await act(async () => fireEvent.click(toggle()));
    }
  });
});

describe("bringing agents from another app, where agents are made", () => {
  const importButton = () => screen().queryByRole("button", { name: "Trazer agentes de outro app" });

  test("Equipe and Criar agente open the import in place for who creates agents", async () => {
    await go(as("owner"), "team");
    // Beside "Criar agente", behind the page's "…".
    const more = document.querySelector('.page.team header [aria-haspopup="menu"]');
    await act(async () => {
      fireEvent.keyDown(more as Element, { key: "Enter" });
      fireEvent.keyUp(more as Element, { key: "Enter" });
    });
    expect(screen().getByRole("menuitem", { name: "Trazer agentes de outro app" })).toBeTruthy();
    cleanup();
    await go(as("owner"), "agents/new");
    expect(importButton()).not.toBeNull();
  });

  test("members, who don't create agents, get neither", async () => {
    await go(as("member"), "team");
    expect(importButton()).toBeNull();
    expect(document.querySelector('.page.team header [aria-haspopup="menu"]')).toBeNull();
    cleanup();
    await go(as("member"), "agents/new");
    expect(screen().getByText(/Só admins e donos criam agentes/)).toBeTruthy();
    expect(importButton()).toBeNull();
  });
});

describe("an agent's row", () => {
  test("compact, one line: its name and its role after it, the two said in its tip when cut, nothing at the row's end", async () => {
    const state = withChatPrefs(acme("owner"), { listStyle: "compact" });
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) Object.assign(ada, { role: "Assistente de e-mails e agenda da diretoria", ownerUserId: "u-walter" });
    // Ada answers Walter and João; pinned or not, the role line is the same.
    if (ada) ada.audience = { mode: "people", userIds: ["u-joao"] };
    state.sidebarView = {
      agentSort: "workspace",
      pins: { agents: [], channels: [], people: [] },
    };
    await go(state);
    const row = nav().querySelector(`[data-agent-row="${ADA_ID}"] .sidebar__item`);
    expect(row?.querySelector(":scope > .sidebar__who > .sidebar__item-label")?.textContent).toBe("Ada");
    expect(row?.querySelector(":scope > .sidebar__who > .sidebar__kind")?.textContent).toBe(
      "Assistente de e-mails e agenda da diretoria",
    );
    expect(row?.querySelector(".sidebar__item-role")).toBeNull();
    expect(row?.querySelector(".sidebar__who")?.getAttribute("data-tip-whole")).toBe(
      "Ada · Assistente de e-mails e agenda da diretoria",
    );
    // Nothing at the row's end shares the name's line with the role: no lock.
    expect(row?.lastElementChild?.classList.contains("sidebar__who")).toBe(true);
    expect(row?.querySelector(".ac-icon")).toBeNull();
  });
});
