import { afterEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { AiStatus } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { COMPACT_QUERY, DESKTOP_QUERY } from "@/components/NavDrawer";
import { TABLET_QUERY } from "@/components/sidebar-state";
import { STORAGE_KEYS } from "@/lib/storage";
import {
  ADA_ID,
  ATLAS_ID,
  createFakeApi,
  ENG_ID,
  type FakeState,
  GENERAL_ID,
  ORG_ID,
  seedState,
  withRightHand,
} from "./fake-api";
import { openChannelSettings, renderApp, screen, settle } from "./render";

let media: { mockRestore: () => void } | null = null;
/** Only `query` matches (a desktop, a tablet, a phone). */
const widthIs = (query: string) => {
  media = spyOn(window, "matchMedia").mockImplementation(
    (q: string) =>
      ({
        matches: q === query,
        media: q,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
};

afterEach(() => {
  setSystemTime();
  cleanup();
  media?.mockRestore();
  media = null;
  localStorage.clear();
});

const COLUMN_KEY = `${STORAGE_KEYS.membersColumn}.u-walter.${ORG_ID}`;
/** A group's heading as read: its name, then its count apart ("Dono 1"). */
const headText = (head: Element | null | undefined) =>
  [...(head?.querySelector(".ac-grouphead__title")?.childNodes ?? [])]
    .map((n) => n.textContent)
    .filter(Boolean)
    .join(" ");
const toggle = () => screen().getByRole("button", { name: "Detalhes" });
const column = () => screen().queryByRole("complementary", { name: "Membros de #eng" });
const sheet = () => screen().queryByRole("dialog", { name: "Membros de #eng" });
/** A member's row, found by the name it shows. */
const row = (within: HTMLElement, name: string) =>
  [...within.querySelectorAll<HTMLElement>(".members-side__row")].find(
    (r) => r.querySelector(".members-side__label")?.textContent === name,
  ) ?? null;

const open = async (state: FakeState = seedState()) => {
  const ada = state.agents.find((a) => a.id === ADA_ID);
  if (ada) (ada as { appearance?: unknown }).appearance = { color: "amber", accessory: "hat" };
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(6);
  await act(async () => r.sockets.last().open());
  return { state, sockets: r.sockets, router: r.router };
};

describe("the members column", () => {
  test("no extra coding list or polling on the main conversation", async () => {
    widthIs(DESKTOP_QUERY);
    const api = createFakeApi(seedState());
    let reads = 0;
    api.code.conversationTasks = async () => {
      reads++;
      return [];
    };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(12);
    expect(column()).toBeTruthy();
    expect(screen().queryByRole("button", { name: "Sessões de código" })).toBeNull();
    expect(reads).toBe(0);
  });

  test("open by default on a desktop; the toggle closes it and the choice outlives a remount", async () => {
    widthIs(DESKTOP_QUERY);
    await open();
    expect(column()).toBeTruthy();
    const pages = screen().getByRole("main").parentElement;
    expect(pages?.hasAttribute("data-side-column")).toBe(true);
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    expect(toggle().getAttribute("title")).toBe("Esconder detalhes");
    expect(toggle().querySelectorAll(".ac-avatar")).toHaveLength(0);
    await act(async () => fireEvent.click(toggle()));
    expect(column()).toBeNull();
    expect(pages?.hasAttribute("data-side-column")).toBe(false);
    expect(localStorage.getItem(COLUMN_KEY)).toBe("0");
    cleanup();
    await open();
    expect(column()).toBeNull();
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
  });

  test("its own header: its title, and a × that closes it as the toggle does", async () => {
    widthIs(DESKTOP_QUERY);
    await open();
    const head = column()?.querySelector(":scope > .side-col__head") as HTMLElement;
    expect(within(head).getByRole("heading", { level: 2 }).textContent).toBe("Detalhes");
    await act(async () => fireEvent.click(within(head).getByRole("button", { name: "Fechar" })));
    expect(column()).toBeNull();
    expect(localStorage.getItem(COLUMN_KEY)).toBe("0");
  });

  test("a sheet of its own beside the conversation's page, whose header stays over the chat", async () => {
    widthIs(DESKTOP_QUERY);
    await open();
    const main = screen().getByRole("main");
    const header = main.querySelector(":scope > .channel__header") as HTMLElement;
    expect(header).toBeTruthy();
    const body = header.nextElementSibling as HTMLElement;
    expect(body.classList.contains("channel__body")).toBe(true);
    expect(body.firstElementChild?.classList.contains("channel__col")).toBe(true);
    // On the work's sheet, after the page: the two stand side by side (side-column.css).
    expect(body.querySelector(".members-side")).toBeNull();
    expect(main.parentElement?.classList.contains("shell__pages")).toBe(true);
    expect(main.nextElementSibling === column()).toBe(true);
    // The messages and the composer stay in the chat's column, not under the members.
    expect(body.querySelector(":scope > .channel__col .channel__messages")).toBeTruthy();
    expect(body.querySelector(":scope > .channel__col .channel__composer")).toBeTruthy();
  });

  test("the header height is local to the column and survives the next delivery", async () => {
    widthIs(DESKTOP_QUERY);
    const Original = globalThis.ResizeObserver;
    let resize: ((height: number) => void) | undefined;
    globalThis.ResizeObserver = class extends Original {
      constructor(private readonly report: ResizeObserverCallback) {
        super(report);
      }
      override observe(target: Element) {
        if (target.classList.contains("channel__header"))
          resize = (height) =>
            this.report(
              [
                {
                  target,
                  borderBoxSize: [{ blockSize: height, inlineSize: 800 }],
                  contentRect: target.getBoundingClientRect(),
                  contentBoxSize: [],
                  devicePixelContentBoxSize: [],
                },
              ],
              this,
            );
      }
    };
    try {
      await open();
      const side = column() as HTMLElement;
      for (const measured of [63.5, 60]) {
        resize?.(measured);
        expect(side.style.getPropertyValue("--side-head-h")).toBe(`${Math.round(measured)}px`);
      }
      expect(side.parentElement?.style.getPropertyValue("--side-head-h")).toBe("");
    } finally {
      globalThis.ResizeObserver = Original;
    }
  });

  test("a warm switch keeps its details and shows only the active column", async () => {
    widthIs(DESKTOP_QUERY);
    const { router } = await open();
    const first = column();
    const pages = first?.parentElement;
    expect(first).toBeTruthy();
    const visit = async (channelId: string) => {
      await act(() => router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId } }));
      await settle(8);
    };
    await visit(GENERAL_ID);
    expect(first?.isConnected).toBe(true);
    expect(first?.style.display).toBe("none");
    expect(column()).toBeNull();
    expect(screen().getByRole("complementary", { name: "Membros de #general" })).toBeTruthy();
    expect(pages?.hasAttribute("data-side-column")).toBe(true);
    await visit(ENG_ID);
    expect(column()).toBe(first);
    expect(screen().queryByRole("complementary", { name: "Membros de #general" })).toBeNull();
    await act(async () => fireEvent.click(toggle()));
    expect(pages?.hasAttribute("data-side-column")).toBe(false);
  });

  test("open as the page first draws, it stands there however early that is; pressed, it glides in", async () => {
    widthIs(DESKTOP_QUERY);
    // The page drawn 100 ms after it began to load.
    const early = spyOn(performance, "now").mockReturnValue(100);
    try {
      await open();
    } finally {
      early.mockRestore();
    }
    expect(column()?.hasAttribute("data-entering")).toBe(false);
    await act(async () => fireEvent.click(toggle()));
    await act(async () => fireEvent.click(toggle()));
    expect(column()?.hasAttribute("data-entering")).toBe(true);
    expect(column()?.nextElementSibling?.classList.contains("side-col-grip")).toBe(true);
  });

  test("a personal workspace starts it closed on a desktop; opening it is remembered (ADR 0159)", async () => {
    widthIs(DESKTOP_QUERY);
    const personal = () => {
      const state = seedState();
      const org = state.me?.organizations[0];
      if (org) org.mode = "personal";
      return state;
    };
    // The column by the channel's name: a personal workspace may word it its way.
    const button = () => screen().getByRole("button", { name: "Detalhes" });
    const side = () => screen().queryByRole("complementary", { name: /eng/ });
    await open(personal());
    expect(side()).toBeNull();
    expect(button().getAttribute("aria-pressed")).toBe("false");
    await act(async () => fireEvent.click(button()));
    expect(side()).toBeTruthy();
    expect(localStorage.getItem(COLUMN_KEY)).toBe("1");
    cleanup();
    await open(personal());
    expect(side()).toBeTruthy();
  });

  test("closed by default on a tablet, where the toggle opens it beside the chat", async () => {
    widthIs(TABLET_QUERY);
    await open();
    expect(column()).toBeNull();
    await act(async () => fireEvent.click(toggle()));
    expect(column()).toBeTruthy();
    expect(localStorage.getItem(COLUMN_KEY)).toBe("1");
  });

  test("groups: the owner, the hoisted Admin, the agents, then offline; you, and the agents' lines", async () => {
    widthIs(DESKTOP_QUERY);
    const state = seedState();
    state.online.add("u-joao");
    const { sockets } = await open(state);
    const side = column() as HTMLElement;
    // Under the column's Membros section, which folds: its count is everyone's, each group's heading its own.
    const members = within(side).getByRole("region", { name: "Membros" });
    expect(members.querySelector(".side-sec__count")?.textContent).toBe("4");
    expect(
      within(members)
        .getByRole("button", { name: /^Membros/ })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    const heads = [...side.querySelectorAll(".members-side__head")].map(headText);
    expect(heads).toEqual(["Dono 1", "Admin 1", "Agentes 2"]);
    // The owner's and each role's group carry their mark.
    expect(side.querySelectorAll(".members-side__head .ac-rolemark")).toHaveLength(2);
    // In the owner's group its heading says it: no crown on the row too.
    const owner = within(side).getByRole("region", { name: "Dono" });
    expect(within(owner).queryByRole("img", { name: "Dono do workspace" })).toBeNull();
    expect(owner.textContent).toContain("você");
    expect(within(side).getByRole("region", { name: "Admin" }).textContent).toContain("João");
    // No line written: how they appear, never an empty space under the name ("Disponível" while online).
    expect(owner.querySelector(".members-side__name")?.classList.contains("ac-captop")).toBe(true);
    expect(owner.querySelector(".members-side__line")?.textContent).toBe("Disponível");
    expect(row(side, "João")?.querySelector(".members-side__line")?.textContent).toBe("Disponível");
    const agents = within(side).getByRole("region", { name: "Agentes" });
    expect(agents.textContent).toContain("Dev");
    // Answering without a mention is said on the agent's card, not as a chip in the row.
    expect(agents.textContent).not.toContain("sem menção");
    // Ada starts thinking: her state here, and the trail behind her row.
    await act(async () =>
      sockets.last().push({
        type: "event",
        channelId: ENG_ID,
        event: {
          type: "agent.run",
          channelId: ENG_ID,
          threadId: "m-1",
          runId: "r9",
          agentId: ADA_ID,
          status: "running",
        },
      }),
    );
    await settle(2);
    const ada = row(column() as HTMLElement, "Ada") as HTMLElement;
    // Named "Perfil de Ada", described by all it shows (presence, line, chips).
    expect(ada.getAttribute("aria-label")).toBe("Perfil de Ada");
    // What it does here: its face wears its aura, labelled, and the row's title; the row keeps its height.
    expect(ada.querySelector(".ac-avatar--running > .ac-aura")).not.toBeNull();
    expect(ada.querySelector(".members-side__text .ac-visually-hidden")?.textContent).toBe("pensando");
    expect(ada.querySelector(".ac-pixspin")).toBeNull();
    expect(document.getElementById(ada.getAttribute("aria-describedby") ?? "")?.getAttribute("title")).toContain(
      "pensando",
    );
    // Only its face says it works (ADR 0260 §7): no light behind the row, which read as the row chosen.
    expect(ada.querySelector(".sidebar__trail")).toBeNull();
    // ↑/↓ between the rows.
    const rows = [...(column() as HTMLElement).querySelectorAll<HTMLElement>(".members-side__row")];
    rows[0]?.focus();
    await act(async () => fireEvent.keyDown(rows[0] as HTMLElement, { key: "ArrowDown" }));
    expect(document.activeElement === (rows[1] as HTMLElement)).toBe(true);
  });

  test("you, read offline before your connection counts, stay in your own group: the rows don't move when it does", async () => {
    widthIs(DESKTOP_QUERY);
    const state = seedState();
    state.online.delete("u-walter");
    await open(state);
    const side = column() as HTMLElement;
    const owner = within(side).getByRole("region", { name: "Dono" });
    expect(owner.textContent).toContain("você");
    expect(owner.querySelector(".members-side__inner")?.getAttribute("data-presence")).toBe("online");
    expect(within(side).getByRole("region", { name: "Offline" }).textContent).not.toContain("você");
  });

  test("someone offline sits under Offline, drawn quieter", async () => {
    widthIs(DESKTOP_QUERY);
    await open();
    const offline = within(column() as HTMLElement).getByRole("region", { name: "Offline" });
    const joao = offline.querySelector(".members-side__inner") as HTMLElement;
    expect(joao.textContent).toContain("João");
    expect(joao.getAttribute("data-presence")).toBe("offline");
    expect(joao.querySelector(".members-side__line")?.textContent).toBe("Offline");
  });

  test("live: an agent someone else made and added, a person who joins, both leaving, without a reload", async () => {
    widthIs(DESKTOP_QUERY);
    const state = seedState();
    const { sockets } = await open(state);
    const names = () =>
      [...(column() as HTMLElement).querySelectorAll(".members-side__label")].map((l) => l.textContent);
    const channelEvent = (type: string, member: { type: "person" | "agent"; id: string }) =>
      act(async () =>
        sockets.last().push({ type: "event", channelId: ENG_ID, event: { type, channelId: ENG_ID, member } }),
      );
    expect(names()).not.toContain("Lodi");
    // Made a moment ago in another browser: the app doesn't know it yet, so the agents are read again too.
    const lodi = { ...(state.agents[0] as (typeof state.agents)[number]), id: "a-lodi", name: "Lodi", handle: "lodi" };
    state.agents.push(lodi);
    state.channelMembers[ENG_ID]?.push({ type: "agent", id: "a-lodi" });
    await channelEvent("channel.member_added", { type: "agent", id: "a-lodi" });
    await settle(4);
    expect(names()).toContain("Lodi");
    // A newcomer to the workspace, placed here by their invitation: `org.members` reads who is where again.
    const bia = {
      ...(state.members[1] as (typeof state.members)[number]),
      userId: "u-bia",
      name: "Bia",
      email: "bia@acme.com.br",
    };
    state.members.push(bia);
    state.channelMembers[ENG_ID]?.push({ type: "person", id: "u-bia" });
    await act(async () => sockets.last().push({ type: "event", scope: "org", event: { type: "org.members" } }));
    await settle(4);
    expect(names()).toContain("Bia");
    state.channelMembers[ENG_ID] = (state.channelMembers[ENG_ID] ?? []).filter(
      (m) => m.id !== "a-lodi" && m.id !== "u-bia",
    );
    await channelEvent("channel.member_removed", { type: "agent", id: "a-lodi" });
    // A second change to the same list this soon is read when the gap between two reads ends.
    await act(() => new Promise((r) => setTimeout(r, 600)));
    await settle(4);
    expect(names()).not.toContain("Lodi");
    expect(names()).not.toContain("Bia");
  });

  test("someone's new name (from another device) shows at once", async () => {
    widthIs(DESKTOP_QUERY);
    const { state, sockets } = await open();
    const joao = state.members.find((m) => m.userId === "u-joao");
    if (joao) joao.name = "João Pedro";
    await act(async () => sockets.last().push({ type: "event", scope: "org", event: { type: "org.members" } }));
    await settle(6);
    expect(row(column() as HTMLElement, "João Pedro")).toBeTruthy();
    expect(row(column() as HTMLElement, "João")).toBeNull();
  });

  test("an agent out of its plan: one short line with no emoji, the whole line on hover and on its card", async () => {
    widthIs(DESKTOP_QUERY);
    setSystemTime(new Date(2026, 11, 18, 12));
    const until = new Date(Date.now() + 60_000).toISOString();
    const state = seedState({
      agentStatuses: [
        {
          agentId: ADA_ID,
          presence: "out",
          status: { by: "auto", text: null, kind: "out_of_plan", subject: null, emoji: null, until, count: 4 },
          activeAt: new Date().toISOString(),
        },
      ],
    });
    await open(state);
    await settle(4);
    const ada = row(column() as HTMLElement, "Ada") as HTMLElement;
    const line = ada.querySelector(".members-side__line") as HTMLElement;
    expect(line.textContent).toBe("Sem limite · volta às 12:01");
    expect(line.querySelector(".status-line__emoji")).toBeNull();
    const inner = ada.querySelector(".members-side__inner") as HTMLElement;
    expect(inner.getAttribute("title")).toContain("Sem limite no plano");
    expect(inner.getAttribute("title")).toContain("4 conversas esperando");
    await act(async () => fireEvent.click(ada));
    await settle(3);
    expect(screen().getByRole("dialog", { name: "Perfil" }).textContent).toContain("4 conversas esperando");
  });

  test("an agent waiting for its plan: the pause mark leads its line, centred on the words (CI's geometry measures it)", async () => {
    widthIs(DESKTOP_QUERY);
    const state = seedState({
      agentStatuses: [
        {
          agentId: ADA_ID,
          presence: "online",
          status: { by: "auto", text: null, kind: "waiting_plan", subject: null, emoji: null, until: null },
          activeAt: new Date().toISOString(),
        },
      ],
    });
    await open(state);
    await settle(4);
    const ada = row(column() as HTMLElement, "Ada") as HTMLElement;
    const line = ada.querySelector(".members-side__line") as HTMLElement;
    expect(line.classList.contains("ac-iconline")).toBe(true);
    expect(line.firstElementChild?.matches(".status-line__icon")).toBe(true);
    expect(line.textContent).toBe("Esperando o plano");
  });

  test("agents out of office or paused sit under Offline, faded as the people there, saying why; a run brings one back", async () => {
    widthIs(DESKTOP_QUERY);
    // The next minute is Saturday in the reader's time zone, so the short line includes the weekday.
    setSystemTime(new Date(2026, 11, 18, 23, 59));
    const until = new Date(Date.now() + 60_000).toISOString();
    const state = seedState({
      agentStatuses: [
        {
          agentId: ADA_ID,
          presence: "out",
          status: { by: "auto", text: null, kind: "out_of_plan", subject: null, emoji: null, until },
          activeAt: new Date().toISOString(),
        },
        { agentId: ATLAS_ID, presence: "offline", status: null, activeAt: null },
      ],
    });
    const { sockets } = await open(state);
    await settle(4);
    const side = column() as HTMLElement;
    expect(within(side).queryByRole("region", { name: "Agentes" })).toBeNull();
    const offline = within(side).getByRole("region", { name: "Offline" });
    expect(offline.hasAttribute("data-off")).toBe(true);
    expect(headText(offline.querySelector(".members-side__head"))).toBe("Offline 3");
    // By name with the people there.
    expect([...offline.querySelectorAll(".members-side__label")].map((l) => l.textContent)).toEqual([
      "Ada",
      "Atlas",
      "João",
    ]);
    const line = (name: string) => row(offline, name)?.querySelector(".members-side__line")?.textContent;
    expect(line("Ada")).toBe("Sem limite · volta sábado às 00:00");
    // Why it is off comes before its role.
    expect(line("Atlas")).toBe("Pausado");
    // A run of Ada's starts: at work, she is back under Agentes, and her row and her group agree.
    await act(async () =>
      sockets.last().push({
        type: "event",
        channelId: ENG_ID,
        event: {
          type: "agent.run",
          channelId: ENG_ID,
          threadId: "m-1",
          runId: "r9",
          agentId: ADA_ID,
          status: "running",
        },
      }),
    );
    await settle(2);
    const agents = within(column() as HTMLElement).getByRole("region", { name: "Agentes" });
    expect(row(agents, "Ada")?.querySelector(".members-side__inner")?.getAttribute("data-presence")).toBe("working");
    expect(row(within(column() as HTMLElement).getByRole("region", { name: "Offline" }), "Ada")).toBeNull();
  });

  test("an agent with no AI, or out of office with no line, sits under Offline saying why", async () => {
    widthIs(DESKTOP_QUERY);
    const state = seedState({
      aiStatus: {
        any: true,
        agents: [
          { agentId: ADA_ID, state: "no_ai" },
          { agentId: ATLAS_ID, state: "ready" },
        ],
      },
      agentStatuses: [
        { agentId: ADA_ID, presence: "online", status: null, activeAt: null },
        { agentId: ATLAS_ID, presence: "out", status: null, activeAt: null },
      ],
    });
    await open(state);
    await settle(4);
    const offline = within(column() as HTMLElement).getByRole("region", { name: "Offline" });
    const line = (name: string) => row(offline, name)?.querySelector(".members-side__line")?.textContent;
    expect(line("Ada")).toBe("Sem IA conectada");
    expect(line("Atlas")).toBe("Sem limite agora · responde quando renovar");
  });

  test("a row opens the member's card", async () => {
    widthIs(DESKTOP_QUERY);
    await open();
    await act(async () => fireEvent.click(row(column() as HTMLElement, "João") as HTMLElement));
    await settle(3);
    expect(screen().getByRole("dialog", { name: "Perfil" }).textContent).toContain("João");
  });

  test("not in a DM", async () => {
    widthIs(DESKTOP_QUERY);
    await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api: createFakeApi(seedState()) });
    await settle(6);
    expect(document.querySelector(".members-side")).toBeNull();
  });

  test("on a phone: a sheet with the threads and pins buttons, and a field that finds members", async () => {
    widthIs(COMPACT_QUERY);
    await open(withRightHand(seedState()));
    expect(column()).toBeNull();
    await act(async () => fireEvent.click(toggle()));
    await settle(2);
    const panel = sheet() as HTMLElement;
    expect(panel.classList.contains("members-sheet")).toBe(true);
    expect(panel.getAttribute("aria-modal")).toBe("true");
    // The settings open from the channel's name, not from here.
    expect(within(panel).queryByRole("button", { name: "Configurações do canal" })).toBeNull();
    expect(within(panel).getByRole("button", { name: "Mensagens fixadas" })).toBeTruthy();
    expect(within(panel).getByRole("button", { name: /^Threads/ })).toBeTruthy();
    expect(row(panel, "Lodi")).toBeNull();
    await act(async () =>
      fireEvent.change(within(panel).getByRole("searchbox", { name: "Buscar pessoas e agentes" }), {
        target: { value: "atl" },
      }),
    );
    expect(row(panel, "Ada")).toBeNull();
    expect(row(panel, "Atlas")).toBeTruthy();
  });
});

test("on the phone's sheet the pins and the threads open as sheets of their own, never as a card over its rows", async () => {
  widthIs(COMPACT_QUERY);
  await open(withRightHand(seedState()));
  await act(async () => fireEvent.click(toggle()));
  await settle(2);
  await act(async () =>
    fireEvent.click(within(sheet() as HTMLElement).getByRole("button", { name: "Mensagens fixadas" })),
  );
  await settle(3);
  const pins = screen().getByRole("dialog", { name: "Fixadas em #eng" });
  expect(pins.classList.contains("ac-dialog")).toBe(true);
  expect(document.querySelector(".pins-pop.ac-popover")).toBeNull();
  await act(async () => fireEvent.keyDown(pins, { key: "Escape" }));
  await settle(3);
  expect(screen().queryByRole("dialog", { name: "Fixadas em #eng" })).toBeNull();
  await act(async () => fireEvent.click(within(sheet() as HTMLElement).getByRole("button", { name: /^Threads/ })));
  await settle(3);
  expect(screen().getByRole("dialog", { name: "Threads em #eng" }).classList.contains("ac-dialog")).toBe(true);
  expect(document.querySelector(".thread-pop.ac-popover")).toBeNull();
});

test("the threads' sheet: each row's title beside its author's face, what it holds under the title, a state only when it isn't open", async () => {
  widthIs(COMPACT_QUERY);
  const state = withRightHand(seedState());
  const api = createFakeApi(state);
  for (const [id, title] of [
    ["th-short", "Deploy das 9h"],
    ["th-long", "Revisar o contrato de fornecimento do escritório de Lisboa antes de sexta-feira"],
  ])
    await api.threads.create(ORG_ID, {
      id,
      channelId: ENG_ID,
      firstMessageId: "m-1",
      lastMessageId: "m-1",
      title,
    } as Parameters<typeof api.threads.create>[1]);
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(6);
  await act(async () => fireEvent.click(toggle()));
  await settle(2);
  await act(async () => fireEvent.click(within(sheet() as HTMLElement).getByRole("button", { name: /^Threads/ })));
  await settle(3);
  const rows = [
    ...screen().getByRole("dialog", { name: "Threads em #eng" }).querySelectorAll<HTMLElement>(".thread-pop__row"),
  ];
  expect(rows).toHaveLength(2);
  for (const r of rows) {
    expect(r.classList.contains("ac-mediarow--beside")).toBe(true);
    expect(r.querySelector(":scope > .ac-mediarow__head.ac-captop")).toBeTruthy();
    // An open thread nobody works on is the usual one: no chip says it.
    expect(r.querySelector(":scope > .ac-mediarow__end")).toBeNull();
    expect(r.querySelector(":scope > .ac-mediarow__body")?.textContent).toMatch(/mensage/);
  }
});

describe("Adicionar pessoa ou agente at the bottom", () => {
  test("the column's last row opens the channel details' add flow, alone", async () => {
    widthIs(DESKTOP_QUERY);
    await open();
    const add = within(column() as HTMLElement).getByRole("button", { name: "Adicionar pessoa ou agente" });
    expect(add.parentElement?.lastElementChild).toBe(add);
    await act(async () => fireEvent.click(add));
    await settle(4);
    expect(screen().getByRole("dialog", { name: "Adicionar a #eng" })).toBeTruthy();
    expect(screen().queryByRole("dialog", { name: /^#eng/ })).toBeNull();
  });

  test("never offers the right hand to tick: its fixed row says a mention reaches it", async () => {
    widthIs(DESKTOP_QUERY);
    const state = withRightHand(seedState());
    state.agents.push({
      ...(state.agents.find((a) => a.id === ATLAS_ID) as FakeState["agents"][number]),
      id: "a-theo",
      name: "Theo",
      handle: "theo",
    });
    await open(state);
    await act(async () =>
      fireEvent.click(within(column() as HTMLElement).getByRole("button", { name: "Adicionar pessoa ou agente" })),
    );
    await settle(4);
    const add = screen().getByRole("dialog", { name: "Adicionar a #eng" });
    const fixed = add.querySelector(".scope-row--fixed") as HTMLElement;
    expect(fixed.textContent).toBe("LodiNão precisa adicionar: @lodi chama aqui, agindo por quem pediu.");
    expect(fixed.querySelector("input, button, [role=checkbox]")).toBeNull();
    expect(within(add).getByText("Theo")).toBeTruthy();
    // A search that doesn't name it leaves it out.
    await act(async () =>
      fireEvent.change(within(add).getByRole("searchbox", { name: "Buscar pessoa ou agente" }), {
        target: { value: "theo" },
      }),
    );
    await settle(2);
    expect(add.querySelector(".scope-row--fixed")).toBeNull();
  });

  test("the phone's sheet has it too, and it closes the sheet", async () => {
    widthIs(COMPACT_QUERY);
    await open();
    await act(async () => fireEvent.click(toggle()));
    await settle(2);
    await act(async () =>
      fireEvent.click(within(sheet() as HTMLElement).getByRole("button", { name: "Adicionar pessoa ou agente" })),
    );
    await settle(4);
    expect(sheet()).toBeNull();
    expect(screen().getByRole("dialog", { name: "Adicionar a #eng" })).toBeTruthy();
  });

  test("not for who can't add members", async () => {
    widthIs(DESKTOP_QUERY);
    const state = seedState();
    const org = state.me?.organizations[0];
    if (org) Object.assign(org, { role: "member", permissions: [] });
    await open(state);
    expect(within(column() as HTMLElement).queryByRole("button", { name: "Adicionar pessoa ou agente" })).toBeNull();
  });
});

describe("the phone's members sheet: a dialog over the channel", () => {
  const openSheet = async () => {
    widthIs(COMPACT_QUERY);
    await open();
    toggle().focus();
    await act(async () => fireEvent.click(toggle()));
    await settle(2);
    return sheet() as HTMLElement;
  };

  test("focus goes in, the channel behind is inert; Esc closes it and focus is back on the toggle", async () => {
    const panel = await openSheet();
    expect(panel.contains(document.activeElement)).toBe(true);
    expect((screen().getByRole("main") as HTMLElement).inert).toBe(true);
    await act(async () => fireEvent.keyDown(window, { key: "Escape" }));
    await settle(1);
    expect(sheet()).toBeNull();
    expect((screen().getByRole("main") as HTMLElement).inert).toBe(false);
    expect(document.activeElement === toggle()).toBe(true);
  });

  test("a swipe to the right closes it; a short one doesn't", async () => {
    const panel = await openSheet();
    const swipe = async (dx: number) =>
      act(async () => {
        fireEvent.touchStart(panel, { touches: [{ clientX: 100 }] });
        fireEvent.touchEnd(panel, { changedTouches: [{ clientX: 100 + dx }] });
      });
    await swipe(20);
    expect(sheet()).toBeTruthy();
    await swipe(120);
    expect(sheet()).toBeNull();
  });

  test("the backdrop closes it", async () => {
    await openSheet();
    const scrim = document.querySelector(".members-sheet__scrim") as HTMLElement;
    expect(scrim.inert).toBe(false);
    await act(async () => fireEvent.click(scrim));
    expect(sheet()).toBeNull();
  });
});

describe("the members column's edges", () => {
  test("someone who hasn't joined a public channel still sees its members", async () => {
    widthIs(DESKTOP_QUERY);
    const state = seedState();
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (eng) eng.isMember = false;
    await open(state);
    expect(column()).toBeTruthy();
  });

  test("offline past the cap waits behind Mostrar mais", async () => {
    widthIs(DESKTOP_QUERY);
    const state = seedState();
    const base = state.members[1] as (typeof state.members)[number];
    const extra = Array.from({ length: 105 }, (_, i) => ({
      ...base,
      userId: `u-off-${i}`,
      name: `Offline ${String(i).padStart(3, "0")}`,
      handle: `off${i}`,
    }));
    state.members.push(...extra);
    state.channelMembers[ENG_ID]?.push(...extra.map((m) => ({ type: "person" as const, id: m.userId })));
    await open(state);
    const offline = within(column() as HTMLElement).getByRole("region", { name: "Offline" });
    expect(offline.querySelectorAll(".members-side__row").length).toBe(100);
    await act(async () => fireEvent.click(within(offline).getByRole("button", { name: /^Mostrar mais/ })));
    expect(offline.querySelectorAll(".members-side__row").length).toBeGreaterThan(100);
  });
});

describe("answering without a mention, as true for my own messages as who picks them", () => {
  const withRouting = async (mine: NonNullable<AiStatus["routing"]>["mine"]) => {
    const state = seedState({
      aiStatus: {
        any: true,
        agents: [],
        routing: { by: mine === "plan" ? "plans" : mine, mine, model: null, noSmallModel: null },
        apiKey: false,
      },
    });
    await open(state);
  };
  const columnAgents = async () => {
    await settle(4);
    return within(column() as HTMLElement).getByRole("region", { name: "Agentes" }).textContent;
  };
  /** The details' row line of an agent that answers on its own, and its menu's "Por conta própria" line. */
  const onItsOwn = async () => {
    await openChannelSettings();
    await settle(3);
    const dialog = screen().getByRole("dialog", { name: "#eng" });
    // Who manages it lands on the channel's fields (ADR 0134): its people and agents are under the Membros row.
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: /^Membros/ })));
    await settle(2);
    const row = within(dialog).getByText("Atlas").closest(".member-row") as HTMLElement;
    const line = row.querySelector(".small")?.textContent;
    const button = within(row).getByRole("button", { name: "Opções de Atlas" });
    button.focus();
    await act(async () => {
      fireEvent.keyDown(button, { key: "Enter" });
      fireEvent.keyUp(button, { key: "Enter" });
    });
    await settle(1);
    const option = within(screen().getByRole("menu")).getByRole("menuitemradio", { name: /^Por conta própria/ });
    return { line, option: option.querySelector(".ac-menu__desc")?.textContent };
  };

  /** The card an agent's row in the column opens. */
  const cardOf = async (name: string) => {
    await act(async () => fireEvent.click(row(column() as HTMLElement, name) as HTMLElement));
    await settle(3);
    return screen().getByRole("dialog", { name: "Perfil" }).textContent;
  };

  test("my own plan picks: no chip in the column and no line on the agent's card about answering without an @", async () => {
    await withRouting("plan");
    expect(await columnAgents()).not.toContain("sem menção");
    expect(await cardOf("Atlas")).not.toContain("sem precisar de @");
  });

  test("only rules for my messages: no line on its card; it still takes replies and follow-ups", async () => {
    await withRouting("rules");
    expect(await columnAgents()).not.toContain("sem menção");
    expect(await cardOf("Atlas")).not.toContain("sem precisar de @");
    cleanup();
    await withRouting("rules");
    expect(await onItsOwn()).toEqual({
      line: "Também responde a respostas e continuações",
      option: "Também responde a respostas e continuações",
    });
  });

  test("the router off: for now only a mention calls it", async () => {
    await withRouting("off");
    expect(await columnAgents()).not.toContain("sem menção");
    cleanup();
    await withRouting("off");
    expect(await onItsOwn()).toEqual({
      line: "Por enquanto, responde só quando alguém menciona",
      option: "Por enquanto, responde só quando alguém menciona",
    });
  });

  test("Jev picks: it joins in on its own, when the topic calls for it", async () => {
    await withRouting("jev");
    expect(await onItsOwn()).toEqual({
      line: "Entra na conversa por conta própria",
      option: "Responde quando o assunto pede, sem precisar de @",
    });
  });
});

describe("Settings › Cargos: listed apart", () => {
  test("a role's switch sets whether its people get their own group in the members column", async () => {
    const state = seedState();
    await renderApp(`/org/${ORG_ID}/settings/roles`, { api: createFakeApi(state) });
    await settle(6);
    await act(async () => fireEvent.click(screen().getByRole("button", { name: /^Admin/ })));
    await settle(6);
    // Behind ✎: Nome, cor e ícone, saved once.
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Mudar nome, cor e ícone" })));
    await settle(2);
    const hoist = screen().getByRole("switch", { name: /Mostrar separado na lista de membros/ });
    expect(hoist.getAttribute("aria-checked")).toBe("true");
    await act(async () => fireEvent.click(hoist));
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Salvar" })));
    await settle(4);
    expect(state.calls.find((c) => c.method === "roles.update")?.args[2]).toEqual({ hoist: false });
  });
});

describe("an agent out of office", () => {
  test("sleeps in the members column while its plan is spent, and wakes when it is back", async () => {
    widthIs(DESKTOP_QUERY);
    const state = seedState();
    const line = { by: "auto" as const, text: null, subject: null, emoji: null, until: null, count: 2 };
    state.agentStatuses = [
      { agentId: ADA_ID, presence: "away", status: { ...line, kind: "out_of_plan" }, activeAt: null },
      { agentId: ATLAS_ID, presence: "online", status: null, activeAt: null },
    ];
    await open(state);
    const ada = row(column() as HTMLElement, "Ada") as HTMLElement;
    expect(ada.querySelector(".ac-avatar")?.getAttribute("data-state")).toBe("sleeping");
    const atlas = row(column() as HTMLElement, "Atlas") as HTMLElement;
    expect(atlas.querySelector(".ac-avatar")?.getAttribute("data-state")).toBe("idle");
  });
});

describe("the column's Threads", () => {
  test("the context menu closes a thread in place and its row can reopen it", async () => {
    widthIs(DESKTOP_QUERY);
    const api = createFakeApi(seedState());
    await api.chat.post(ORG_ID, ENG_ID, { threadId: "m-1", body: "Obrigado!", openThread: true });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);
    const threads = within(column() as HTMLElement).getByRole("region", { name: "Threads" });
    const row = threads.querySelector(".side-row") as HTMLElement;
    await act(async () => fireEvent.contextMenu(row, { clientX: 40, clientY: 60 }));
    await settle(3);
    await act(async () => fireEvent.click(screen().getByRole("menuitem", { name: "Fechar" })));
    await settle(8);
    expect((await api.threads.get(ORG_ID, "m-1")).state).toBe("closed");
    expect(screen().queryByRole("complementary", { name: "Thread" })).toBeNull();
    await act(async () => fireEvent.click(within(threads).getByRole("button", { name: "Reabrir" })));
    await settle(8);
    expect((await api.threads.get(ORG_ID, "m-1")).state).toBe("open");
  });

  test("a channel run leaves the starter's threads quiet, and a thread run lights only its own row", async () => {
    widthIs(DESKTOP_QUERY);
    const state = seedState();
    const first = state.messages.find((m) => m.id === "m-2");
    if (!first) throw new Error("Missing Ada's message");
    const second = { ...first, id: "another", body: "O relatório ficou pronto.", agentRunId: null };
    state.messages.push(second);
    const api = createFakeApi(state);
    const pin = {
      messageId: second.id,
      channelId: ENG_ID,
      threadId: null,
      pinnedByUserId: "u-joao",
      pinnedAt: second.createdAt,
      message: second,
    };
    api.pins = { list: async () => [pin], pin: async () => pin, unpin: async () => {} };
    for (const root of [first, second]) {
      await api.chat.post(ORG_ID, ENG_ID, { threadId: root.id, body: "Obrigado!", openThread: true });
    }
    const { sockets } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(6);
    const socket = sockets.last();
    await act(async () => socket.open());
    const send = async (type: "agent.thinking" | "agent.idle", runId: string, threadId: string | null) => {
      await act(async () =>
        socket.push({
          type: "event",
          channelId: ENG_ID,
          event: { type, channelId: ENG_ID, agentId: ADA_ID, runId, threadId },
        }),
      );
      await settle(2);
    };
    const members = column() as HTMLElement;
    const threads = within(members).getByRole("region", { name: "Threads" });
    expect(threads.querySelectorAll(".ac-avatar--agent")).toHaveLength(2);
    await send("agent.thinking", "channel", null);
    expect(row(members, "Ada")?.querySelector(".ac-aura")).toBeTruthy();
    expect(threads.querySelectorAll(".ac-aura")).toHaveLength(0);
    expect(document.querySelectorAll(".thread-line .ac-aura")).toHaveLength(0);

    await send("agent.thinking", "reply", second.id);
    expect(threads.querySelectorAll(".ac-aura")).toHaveLength(1);
    const report = within(threads).getByRole("button", { name: /O relatório/ });
    expect(report.querySelector(".ac-aura")).toBeTruthy();
    expect(document.querySelectorAll(".thread-line .ac-aura")).toHaveLength(1);
    // The pin has the very same author and message as the active thread.
    const pins = within(members).getByRole("region", { name: /fixadas/i });
    expect(pins.querySelectorAll(".ac-avatar--agent")).toHaveLength(1);
    expect(pins.querySelectorAll(".ac-aura")).toHaveLength(0);

    await send("agent.idle", "reply", second.id);
    expect(threads.querySelectorAll(".ac-aura")).toHaveLength(0);
    expect(document.querySelectorAll(".thread-line .ac-aura")).toHaveLength(0);
    expect(row(members, "Ada")?.querySelector(".ac-aura")).toBeTruthy();

    await act(async () => fireEvent.click(report));
    await settle(6);
    const panel = screen().getByRole("complementary", { name: "Thread" });
    expect(panel.querySelectorAll(".thread-head__who .ac-avatar--agent")).toHaveLength(1);
    expect(panel.querySelectorAll(".thread-head__who .ac-aura")).toHaveLength(0);
    await send("agent.thinking", "next", second.id);
    expect(panel.querySelectorAll(".thread-head__who .ac-aura")).toHaveLength(1);
  });

  test("a thread with no title and no words in its first message (a file, a GIF) is named for who started it", async () => {
    widthIs(DESKTOP_QUERY);
    const api = createFakeApi(seedState());
    await api.threads.create(ORG_ID, {
      id: "th-file",
      channelId: ENG_ID,
      firstMessageId: "m-1",
      lastMessageId: "m-1",
      title: "",
    } as Parameters<typeof api.threads.create>[1]);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);
    const threads = within(column() as HTMLElement).getByRole("region", { name: "Threads" });
    const [line] = within(threads).getAllByRole("button", { name: /^Thread de / });
    expect(line?.querySelector(".side-row__title")?.textContent).toMatch(/^Thread de \S/);
    // Led by the face of who started it, as a member's row, never a kind's mark.
    expect(line?.querySelector(":scope > .ac-avatar")).toBeTruthy();
    expect(line?.querySelector(".ac-kindmark")).toBeNull();
  });

  test("a section's header reads as the sidebar's parts: its title and count, the chevron after them, See all last", async () => {
    widthIs(DESKTOP_QUERY);
    const api = createFakeApi(seedState());
    await api.threads.create(ORG_ID, {
      id: "th-head",
      channelId: ENG_ID,
      firstMessageId: "m-1",
      lastMessageId: "m-1",
      title: "Release notes",
    } as Parameters<typeof api.threads.create>[1]);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);
    const threads = within(column() as HTMLElement).getByRole("region", { name: "Threads" });
    const head = threads.querySelector(":scope > .side-sec__head") as HTMLElement;
    expect(head.querySelector(":scope > .side-sec__toggle + .side-sec__chev + .side-sec__action")).toBeTruthy();
    expect(head.lastElementChild?.classList.contains("side-sec__action")).toBe(true);
    // The toggle holds only the words: no icon before the title.
    const toggle = within(head).getByRole("button", { expanded: true });
    expect(toggle.querySelector(".ac-icon")).toBeNull();
    expect(toggle.querySelector(".side-sec__title + .side-sec__count")?.textContent).toBe("1");
    expect(within(head).getByRole("link", { name: "Ver todas" })).toBeTruthy();
    fireEvent.click(toggle);
    await settle(2);
    expect(threads.querySelector(".side-sec__body")).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    // Unfolded again: the fold is kept for every conversation, and the next test starts with it open.
    fireEvent.click(toggle);
    await settle(2);
    expect(threads.querySelector(".side-sec__body")).toBeTruthy();
  });
});

test("the threads that couldn't be read say so with Try again, never that there are none", async () => {
  widthIs(COMPACT_QUERY);
  const api = createFakeApi(withRightHand(seedState()));
  const { inChannel } = api.threads;
  api.threads.inChannel = async () => {
    throw new Error("offline");
  };
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(6);
  await act(async () => fireEvent.click(toggle()));
  await settle(2);
  await act(async () => fireEvent.click(within(sheet() as HTMLElement).getByRole("button", { name: /^Threads/ })));
  await settle(3);
  const list = within(screen().getByRole("dialog", { name: "Threads em #eng" }));
  expect(list.queryByText("Nenhuma thread neste canal.")).toBeNull();
  api.threads.inChannel = inChannel;
  await act(async () => fireEvent.click(list.getByRole("button", { name: "Tentar de novo" })));
  await settle(3);
  expect(list.queryByRole("button", { name: "Tentar de novo" })).toBeNull();
});
