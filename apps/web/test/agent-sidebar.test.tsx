import { afterEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import {
  type ActiveRun,
  type ApiClient,
  type DesktopPictureView,
  PICTURE_IDLE_MS,
  PICTURE_WORKING_MS,
  pictureRefreshMs,
} from "@agenteschat/client";
import { pictureWhen } from "@agenteschat/client/lib/agent-computer";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { DM_SIDE_NARROW_QUERY, DM_SIDE_WIDE_QUERY } from "@/hooks/useMembersColumn";
import { oneColour } from "@/lib/one-colour";
import { STORAGE_KEYS } from "@/lib/storage";
import {
  ADA_ID,
  createFakeApi,
  ENG_ID,
  type FakeState,
  fakeBrowserOf,
  fakeMachinesOf,
  ORG_ID,
  seedDm,
  seedState,
  withRightHand,
} from "./fake-api";
import { renderApp, screen, settle } from "./render";

let media: { mockRestore: () => void } | null = null;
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
  cleanup();
  media?.mockRestore();
  media = null;
  localStorage.clear();
  setSystemTime();
});

const seeded = seedState();
const ME = seeded.me?.user.id ?? "";
const OTHER = seeded.members.find((m) => m.userId !== ME)?.userId ?? "";
const KEY = `${STORAGE_KEYS.dmSidebar}.${ME}.${ORG_ID}`;
const toggle = () => screen().queryByRole("button", { name: "Detalhes" });
const side = () => screen().queryByRole("complementary", { name: "Detalhes" });
const section = (name: string) => within(side() as HTMLElement).queryByRole("region", { name });

interface Options {
  state?: FakeState;
  desktop?: { available: boolean; reason: string | null; running: boolean; canControl?: boolean };
  forbidden?: boolean;
  /** What `GET …/desktop/picture` gives instead of the fake's own. */
  picture?: DesktopPictureView["picture"];
  agentId?: string;
  prepare?: (api: ApiClient) => Promise<void>;
  machine?: { online: boolean; lastSeenAt: string };
}

const openDm = async ({
  state = seedState(),
  desktop,
  forbidden,
  picture,
  agentId = ADA_ID,
  prepare,
  machine,
}: Options = {}) => {
  const api = createFakeApi(state);
  await prepare?.(api);
  const fake = fakeBrowserOf.get(api);
  const machines = fakeMachinesOf.get(api);
  if (!fake || !machines) throw new Error("no fakes");
  const m = machines.pair({ name: "Box", os: "linux", ...machine });
  // The right hand's computer is the workspace's own: the server names it, as a target does for any agent here.
  for (const id of new Set([ADA_ID, agentId])) await api.sandbox.setTarget(ORG_ID, id, m.id);
  for (const id of new Set([ADA_ID, agentId]))
    fake.desktops.set(id, desktop ?? { available: true, reason: null, running: true, canControl: true });
  if (forbidden) fake.forbidden.add(ADA_ID);
  if (picture !== undefined) api.desktop.picture = async () => ({ picture, reason: picture ? null : "stopped" });
  const calls = spyOn(api.desktop, "picture");
  await renderApp(`/org/${ORG_ID}/dm/agent/${agentId}`, { api });
  await settle(12);
  return { api, calls };
};

describe("coding in a DM", () => {
  test("Details lists all kinds of open threads below the computer, with the question first", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    const state = seedState();
    const dm = seedDm(state, { type: "agent", id: ADA_ID });
    const message = state.messages.find((m) => m.channelId === dm);
    if (!message) throw new Error("missing DM root");
    const sessions = [
      { id: "pdf", title: "Export PDF", provider: "orca", state: "working", text: "Testing the PDF on mobile." },
      { id: "cart", title: "Cart", provider: "t3", state: "waiting", text: "Which browser?" },
    ] as const;
    for (const id of ["cart", "pdf", "ordinary", "closed", "archived"]) {
      state.messages.push({
        ...message,
        id,
        threadId: null,
        body: id === "cart" ? "Vou conferir o desconto." : id === "pdf" ? "Vou exportar os recibos." : id,
        author: { type: "agent", id: ADA_ID },
        meta: sessions.some((s) => s.id === id) ? { codingTask: { id, acknowledged: true } } : {},
      });
    }
    state.messages.push({
      ...message,
      id: "cart-question",
      threadId: "cart",
      body: "Which browser?",
      author: { type: "agent", id: ADA_ID },
      meta: { readOutside: true, codingUpdate: { id: "cart", provider: "t3" } },
    });
    let reads = 0;
    let writes = 0;
    await openDm({
      state,
      prepare: async (api) => {
        for (const id of ["cart", "pdf", "ordinary", "closed", "archived"])
          await state.openThread?.(ORG_ID, id, new Date().toISOString());
        await api.threads.act(ORG_ID, "closed", "close");
        await api.threads.act(ORG_ID, "archived", "archive");
        await api.threads.update(ORG_ID, "cart", { title: "Cart discount" });
        await api.threads.update(ORG_ID, "pdf", { title: "Export PDF" });
        api.code.conversationTasks = async (org, channel) => {
          expect([org, channel]).toEqual([ORG_ID, dm]);
          reads++;
          return sessions.map(({ id, provider, title, state }) => ({
            id,
            provider,
            state,
            title,
            agentId: ADA_ID,
            threadId: id,
            threadState: "open",
            waitingFor: state === "waiting" ? "answer" : null,
          }));
        };
        api.code.task = async (_, id) => ({
          ...(id === "cart" ? sessions[1] : sessions[0]),
          threadId: id,
          project: "shop",
          canControl: true,
          updatedAt: new Date().toISOString(),
          url: null,
          prState: null,
          ci: null,
          prUrl: null,
        });
        api.code.act = async () => {
          writes++;
          throw new Error("opening a thread must not send or approve anything");
        };
      },
    });
    const list = section("Threads abertas") as HTMLElement;
    expect(list.previousElementSibling?.getAttribute("aria-label")).toBe("Computador");
    expect(list.querySelector(".side-sec__count")?.textContent).toBe("3");
    expect(within(list).getByRole("link", { name: "Ver todas" }).getAttribute("href")).toContain(dm);
    const rows = [...list.querySelectorAll(".side-row")];
    expect(rows.map((row) => row.querySelector("[data-mark]")?.getAttribute("data-mark"))).toEqual([
      "t3",
      "orca",
      undefined,
    ]);
    expect(rows[0]?.textContent).toContain("Cart discount");
    expect(rows[0]?.querySelector(".side-row__sub")?.textContent).toBe("T3 Code · Aguardando resposta");
    expect(rows[1]?.querySelector(".side-row__sub")?.textContent).toBe("Orca · Em andamento");
    expect(rows[2]?.textContent).toContain("ordinary");
    expect(list.querySelectorAll(".side-row > .ac-brand--md")).toHaveLength(3);
    expect(rows[2]?.querySelector(".ac-brand > .ac-icon")).toBeTruthy();
    expect(list.querySelector(".ac-avatar")).toBeNull();
    expect(rows[2]?.querySelector(".side-row__sub time")).toBeTruthy();
    expect(list.querySelectorAll(".side-row__sub svg")).toHaveLength(0);
    expect(reads).toBe(1);
    const main = within(screen().getByRole("main"));
    expect(main.getByRole("button", { name: /Cart discount.*Esperando você.*Responder na thread/ }).textContent).toBe(
      "Responder na thread",
    );
    expect(main.getByRole("button", { name: /Export PDF.*Em andamento/ }).textContent).toBe("Acompanhar thread");
    for (const text of ["Vou conferir o desconto.", "Vou exportar os recibos."]) {
      expect(main.getByText(text).closest("[data-message-id]")?.querySelectorAll(".thread-line")).toHaveLength(1);
    }
    expect(main.queryByText(/Which browser|Testing the PDF/)).toBeNull();
    await act(async () => fireEvent.click(within(list).getByRole("button", { name: /Cart discount/ })));
    await settle(10);
    const thread = within(screen().getByRole("complementary", { name: "Thread" }));
    expect(thread.getByRole("combobox", { name: "Responder na thread" })).toBeTruthy();
    expect(main.getByText("Vou exportar os recibos.")).toBeTruthy();
    expect(thread.getByText("Which browser?")).toBeTruthy();
    const messageList = thread.getByText("Vou conferir o desconto.").closest(".channel__messages");
    expect(messageList?.hasAttribute("data-faces")).toBe(false);
    expect(messageList?.querySelector(".ac-msg__avatar")).toBeTruthy();
    expect(thread.queryByRole("button", { name: /Cart discount.*Responder na thread/ })).toBeNull();
    await act(async () => fireEvent.click(thread.getByRole("button", { name: "Fechar painel" })));
    await settle(10);
    await act(async () =>
      fireEvent.click(within(screen().getByRole("main")).getByRole("button", { name: /Export PDF.*Em andamento/ })),
    );
    await settle(10);
    const pdf = within(screen().getByRole("complementary", { name: "Thread" }));
    expect(pdf.getByText("Vou exportar os recibos.")).toBeTruthy();
    expect(pdf.getByText("Testing the PDF on mobile.")).toBeTruthy();
    expect(pdf.queryByText("Which browser?")).toBeNull();
    expect(writes).toBe(0);
  });

  test("closing a coding thread in Details leaves the DM open and can be undone", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    const state = seedState();
    const dm = seedDm(state, { type: "agent", id: ADA_ID });
    const root = state.messages.find((m) => m.channelId === dm);
    if (!root) throw new Error("missing DM root");
    const { api } = await openDm({
      state,
      prepare: async (api) => {
        await state.openThread?.(ORG_ID, root.id, new Date().toISOString());
        api.code.conversationTasks = async () => [
          {
            id: "task",
            provider: "t3",
            state: "failed",
            agentId: ADA_ID,
            threadId: root.id,
            threadState: "open",
            title: "Export PDF",
          },
        ];
      },
    });
    const list = within(section("Threads abertas") as HTMLElement);
    expect(list.getByText(/T3 Code/)).toBeTruthy();
    await act(async () => fireEvent.click(list.getByRole("button", { name: "Fechar" })));
    await settle(8);
    expect((await api.threads.get(ORG_ID, root.id)).state).toBe("closed");
    expect(section("Threads abertas")).toBeNull();
    expect(screen().queryByRole("complementary", { name: "Thread" })).toBeNull();
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Desfazer" })));
    await settle(8);
    expect(section("Threads abertas")).toBeTruthy();
  });

  test("the floating list still opens ordinary conversations when status lookup is unavailable", async () => {
    widthIs(DM_SIDE_NARROW_QUERY);
    const state = seedState();
    const dm = seedDm(state, { type: "agent", id: ADA_ID });
    const root = state.messages.find((m) => m.channelId === dm);
    if (!root) throw new Error("missing DM root");
    await openDm({
      state,
      prepare: async (api) => {
        await state.openThread?.(ORG_ID, root.id, new Date().toISOString());
        await api.threads.update(ORG_ID, root.id, { title: "Next steps" });
        api.code.conversationTasks = async () => {
          throw new Error("unavailable");
        };
      },
    });
    await act(async () => fireEvent.click(toggle() as HTMLElement));
    await settle(8);
    const list = section("Threads abertas") as HTMLElement;
    await act(async () => fireEvent.click(within(list).getByRole("button", { name: /Next steps/ })));
    await settle(10);
    expect(side()).toBeNull();
    expect(screen().getByRole("complementary", { name: "Thread" })).toBeTruthy();
  });

  test("keeps Git details out of the chat and only opens the current task on demand", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    const state = seedState();
    const dm = seedDm(state, { type: "agent", id: ADA_ID });
    const message = state.messages.find((m) => m.channelId === dm);
    if (!message) throw new Error("missing DM root");
    for (const id of ["first", "second"])
      state.messages.push({
        ...message,
        id,
        body: id,
        author: { type: "agent", id: ADA_ID },
        meta: { codingTask: { id } },
      });
    await openDm({
      state,
      prepare: async (api) => {
        api.code.task = async (_, id) => ({
          id,
          threadId: id,
          title: id === "first" ? "Fix totals" : "Add tests",
          provider: id === "first" ? "t3" : "orca",
          project: "acme/shop",
          state: "working",
          branch: id === "first" ? "fix/cart-coupon" : null,
          changes: id === "first" ? { additions: 42, deletions: 11 } : null,
          url: id === "first" ? "t3-thread://v2/dev/launch:abc" : "file:///private",
          prUrl: id === "first" ? "https://github.com/acme/shop/pull/17" : "javascript:alert(1)",
          prState: id === "first" ? "open" : null,
          ci: null,
          text: null,
          canControl: false,
          updatedAt: new Date().toISOString(),
        });
      },
    });
    const thread = () => within(screen().getByRole("complementary", { name: "Thread" }));
    const closeDetailsAndThread = async () => {
      await act(async () => fireEvent.click(rail().getByRole("button", { name: "Fechar" })));
      await settle(6);
      expect(screen().queryByRole("complementary", { name: "Detalhes da programação" })).toBeNull();
      await act(async () => fireEvent.click(thread().getByRole("button", { name: "Fechar painel" })));
      await settle(10);
    };
    const openDetails = async () => {
      expect(screen().queryByRole("complementary", { name: "Detalhes da programação" })).toBeNull();
      await act(async () => fireEvent.click(screen().getByRole("button", { name: "Detalhes da programação" })));
      await settle(6);
    };
    expect(section("Programação")).toBeNull();
    expect(screen().queryByText("fix/cart-coupon")).toBeNull();
    expect(screen().queryByRole("button", { name: "Sessões de código" })).toBeNull();
    await act(async () =>
      fireEvent.click(screen().getByRole("button", { name: /Ada via T3 Code.*Fix totals.*Abrir thread/ })),
    );
    await settle(10);
    await openDetails();
    const rail = () => within(screen().getByRole("complementary", { name: "Detalhes da programação" }));
    const panel = rail();
    expect(panel.getByText("fix/cart-coupon")).toBeTruthy();
    expect(panel.getByRole("button", { name: "Copiar nome da branch" })).toBeTruthy();
    expect(panel.getByText("+42")).toBeTruthy();
    expect(panel.getByText("−11")).toBeTruthy();
    expect(panel.getByRole("link", { name: /#17/ }).getAttribute("href")).toBe("https://github.com/acme/shop/pull/17");
    expect(panel.getByRole("link", { name: /T3 Code/ }).getAttribute("href")).toBe(
      "https://app.t3.codes/threads/dev/launch%3Aabc",
    );
    await closeDetailsAndThread();
    await act(async () =>
      fireEvent.click(screen().getByRole("button", { name: /Ada via Orca.*Add tests.*Abrir thread/ })),
    );
    await settle(10);
    expect(thread().getByText(/trabalhando no Orca/)).toBeTruthy();
    await openDetails();
    expect(rail().queryByRole("button", { name: "Copiar nome da branch" })).toBeNull();
    expect(rail().queryByText("fix/cart-coupon")).toBeNull();
    expect(rail().queryByText("+42")).toBeNull();
    expect(rail().queryAllByRole("link")).toHaveLength(0);
    await closeDetailsAndThread();
    expect(side()).toBeTruthy();
    expect(screen().queryByRole("complementary", { name: "Detalhes da programação" })).toBeNull();
  });
});

describe("the computer section", () => {
  test("offline with no picture kept: the agent on its sky, dimmed, and since when under it", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    const seen = new Date(Date.now() - 30 * 60_000).toISOString();
    await openDm({
      machine: { online: false, lastSeenAt: seen },
      desktop: { available: false, reason: "offline", running: false },
      picture: null,
    });
    const computer = section("Computador") as HTMLElement;
    expect(computer.querySelector(".dm-side__cover")).toBeNull();
    expect(computer.querySelector(".ac-computer")).toBeNull();
    const frame = computer.querySelector(".dm-side__screen") as HTMLElement;
    expect(frame.hasAttribute("data-away")).toBe(true);
    expect(frame.querySelector(".dm-side__face")).toBeTruthy();
    expect(computer.querySelector(".dm-side__using")?.textContent).toMatch(/^Offline desde /);
  });

  test("an agent that uses neither a screen nor a browser has no computer section", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    await openDm({ desktop: { available: false, reason: "no_desktop", running: false } });
    expect(section("Computador")).toBeNull();
    expect(section("Programação")).toBeNull();
  });

  test("a computer with nothing to show: its one line saying why, the way to it, and the computer at rest", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    await openDm({ desktop: { available: false, reason: "desktop_unavailable", running: false } });
    const computer = section("Computador") as HTMLElement;
    expect(computer.textContent).toContain("O Box ainda não mostra telas");
    expect(computer.textContent).not.toContain("Não dá para mostrar agora");
    // In the picture's place, one block: its computer drawn dark on the agent's sky, its line and its way out on it.
    const cover = side()?.querySelector(".dm-side__cover") as HTMLElement;
    expect(cover.querySelector(".ac-computer")?.getAttribute("data-state")).toBe("offline");
    expect(cover.textContent).toContain("O Box ainda não mostra telas");
    expect(within(cover).getByRole("button", { name: "Abrir" })).toBeTruthy();
    // The way out: its computer, whose cover says what to do there and tries again.
    await act(async () => fireEvent.click(within(computer).getByRole("button", { name: "Abrir" })));
    await settle(6);
    const dialog = screen().getByRole("dialog");
    expect(dialog.textContent).toContain("O Box ainda não mostra telas");
    expect(within(dialog).getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
  });
});

describe("the toggle", () => {
  test("open by default on a wide window; closing it is remembered per person, and Computador comes back", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    await openDm();
    expect(side()).toBeTruthy();
    expect(toggle()?.getAttribute("aria-pressed")).toBe("true");
    // The conversation's header: the column's own Computador folds its section.
    const head = () => screen().getByRole("main").querySelector(":scope > .channel__header") as HTMLElement;
    expect(within(head()).queryByRole("button", { name: "Computador" })).toBeNull();
    await act(async () => fireEvent.click(toggle() as HTMLElement));
    expect(side()).toBeNull();
    expect(localStorage.getItem(KEY)).toBe("0");
    expect(screen().getByRole("button", { name: "Computador" })).toBeTruthy();
    cleanup();
    await openDm();
    expect(side()).toBeNull();
  });

  /** The seeded workspace as a personal one (ADR 0159). */
  const personalState = () => {
    const state = seedState();
    const org = state.me?.organizations[0];
    if (org) org.mode = "personal";
    return state;
  };

  test("a personal workspace starts it closed on a wide window; opening it is remembered", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    await openDm({ state: personalState() });
    expect(side()).toBeNull();
    expect(toggle()?.getAttribute("aria-pressed")).toBe("false");
    // With the column closed, Computador is back in the header.
    expect(screen().getByRole("button", { name: "Computador" })).toBeTruthy();
    await act(async () => fireEvent.click(toggle() as HTMLElement));
    expect(side()).toBeTruthy();
    expect(localStorage.getItem(KEY)).toBe("1");
    cleanup();
    await openDm({ state: personalState() });
    expect(side()).toBeTruthy();
    expect(toggle()?.getAttribute("aria-pressed")).toBe("true");
  });

  test("in a personal workspace a choice saved before still wins", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    localStorage.setItem(KEY, "1");
    await openDm({ state: personalState() });
    expect(side()).toBeTruthy();
  });

  test("a narrow window: closed at first, it floats over the chat with its scrim, and nothing is saved", async () => {
    widthIs(DM_SIDE_NARROW_QUERY);
    await openDm();
    expect(side()).toBeNull();
    await act(async () => fireEvent.click(toggle() as HTMLElement));
    const float = side() as HTMLElement;
    expect(float.classList.contains("dm-side--float")).toBe(true);
    expect(float.parentElement?.querySelector(":scope > .thread-panel__scrim")).toBeTruthy();
    expect(localStorage.getItem(KEY)).toBeNull();
    await act(async () => fireEvent.click(within(float).getByRole("button", { name: "Fechar" })));
    expect(side()).toBeNull();
  });

  test("stands beside the conversation's page, in the members' place, and stays under the agent's page over it", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    await openDm();
    const column = side();
    expect(screen().getByRole("main").nextElementSibling === column).toBe(true);
    const header = screen().getByRole("main").querySelector(".channel__header") as HTMLElement;
    await act(async () => fireEvent.click(within(header).getByRole("button", { name: "Perfil de Ada" })));
    await settle(6);
    const page = document.querySelector(".thread-panel--wide") as HTMLElement;
    expect(page).toBeTruthy();
    expect(side()).toBe(column);
    expect(column?.closest("[inert]")).toBeTruthy();
    await act(async () => fireEvent.click(document.querySelector(".thread-panel__scrim") as HTMLElement));
    await settle(6);
    expect(document.querySelector(".thread-panel--wide")).toBeNull();
    expect(side()).toBe(column);
  });

  test("no sidebar in a DM with a person", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    const api = createFakeApi(seedState());
    await renderApp(`/org/${ORG_ID}/dm/person/${OTHER}`, { api });
    await settle(10);
    expect(toggle()).toBeNull();
    expect(side()).toBeNull();
  });
});

describe("what the viewer sees", () => {
  test("its head says who it is (its sky, its face in its aura while it works, its name and role); how it thinks is the header's", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    const state = seedState();
    state.agentStatuses = [{ agentId: ADA_ID, presence: "online", status: null, activeAt: null }];
    const channelId = seedDm(state, { type: "agent", id: ADA_ID });
    const at = new Date(Date.now() - 60_000).toISOString();
    state.activeRuns = {
      [channelId]: [
        {
          runId: "r-ada",
          agentId: ADA_ID,
          channelId,
          threadId: `m-${channelId}`,
          status: "running",
          triggerMessageId: `m-${channelId}`,
          startedAt: at,
          heartbeatAt: at,
          createdAt: at,
        } as ActiveRun,
      ],
    };
    await openDm({ state });
    const aside = side() as HTMLElement;
    const head = aside.querySelector(".dm-side__head") as HTMLElement;
    expect(within(head).getByRole("heading", { name: "Ada" })).toBeTruthy();
    expect(head.querySelector(".dm-side__role")?.textContent).toBe("Dev");
    expect(head.querySelector(".agp-cover .agp-cover__sky")).toBeTruthy();
    // At work, its face wears its aura (the one sign of it): no badge on it, and nothing said in words.
    expect(head.querySelector(".ac-avatar--agent > .ac-aura")).toBeTruthy();
    expect(head.querySelector(".ac-presence")).toBeNull();
    expect(head.textContent).toBe("AdaDev");
    // The face opens its page beside the conversation.
    expect(within(head).getByRole("button", { name: "Perfil de Ada" })).toBeTruthy();
    expect(section("Como pensa")).toBeNull();
    // Under it, its computer first.
    expect(aside.querySelector(".side-sec .side-sec__title")?.textContent).toBe("Computador");
  });

  test("its own line takes the role's place under its name, as in the members column: a wait on its plan, its pause first", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    const state = seedState();
    state.agentStatuses = [
      {
        agentId: ADA_ID,
        presence: "online",
        status: { by: "auto", text: null, kind: "waiting_plan", subject: null, emoji: null, until: null },
        activeAt: null,
      },
    ];
    await openDm({ state });
    const head = (side() as HTMLElement).querySelector(".dm-side__head") as HTMLElement;
    const line = head.querySelector(".dm-side__role") as HTMLElement;
    expect(line.classList.contains("status-line")).toBe(true);
    expect(line.querySelector(".status-line__icon")).toBeTruthy();
    expect(line.textContent).toBe("Esperando o plano");
    expect(head.textContent).toBe("AdaEsperando o plano");
    expect(head.querySelector(".dm-side__ident")?.getAttribute("title")).toBe("Esperando o plano");
  });

  test("a long line of its own stays on its line at the column's edge, whole on hover (CI's geometry measures it)", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    const text = "De férias até segunda, me chamem só para algo urgente sobre o deploy de produção da semana";
    const state = seedState();
    state.agentStatuses = [
      {
        agentId: ADA_ID,
        presence: "online",
        status: { by: "self", text, kind: null, subject: null, emoji: "🌴", until: null },
        activeAt: null,
      },
    ];
    await openDm({ state });
    const head = (side() as HTMLElement).querySelector(".dm-side__head") as HTMLElement;
    expect(head.querySelector(".dm-side__role .status-line__text")?.textContent).toBe(text);
    expect(head.querySelector(".dm-side__ident")?.getAttribute("title")).toBe(text);
  });

  test("whoever may watch: the picture, Assistir and Assumir o controle as its frame's edge, nothing said at rest", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    const { calls } = await openDm();
    const computer = section("Computador") as HTMLElement;
    expect(computer.querySelector(".dm-side__screen .dm-side__shot")?.getAttribute("src")).toBe(
      "data:image/jpeg;base64,c2NyZWVu",
    );
    // The way in is the frame's bottom edge, watching first; the picture itself is no second stop for a keyboard.
    const ways = computer.querySelector(".dm-side__frame > .dm-side__ways") as HTMLElement;
    expect([...ways.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Assistir", "Assumir o controle"]);
    expect(computer.querySelector(".dm-side__screen")?.getAttribute("tabindex")).toBe("-1");
    // Free, nothing under it: neither its state nor how fresh the picture is, and never "live".
    expect(computer.querySelector(".dm-side__using")).toBeNull();
    expect(computer.textContent).not.toContain("Disponível");
    expect(computer.textContent).not.toContain("Atualizada");
    expect(computer.textContent).not.toContain("Ao vivo");
    expect(calls).toHaveBeenCalled();
  });

  test("who may not watch gets no computer at all, and no picture is asked", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    const { calls } = await openDm({ forbidden: true });
    expect(side()).toBeTruthy();
    expect(section("Computador")).toBeNull();
    expect(calls).not.toHaveBeenCalled();
  });

  test("who may not take control can still watch: one Assistir, no Assumir", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    await openDm({ desktop: { available: true, reason: null, running: true, canControl: false } });
    const computer = section("Computador") as HTMLElement;
    expect(within(computer).queryByRole("button", { name: "Assumir o controle" })).toBeNull();
    expect(within(computer).getByRole("button", { name: "Assistir" }).textContent).toContain("Assistir");
  });

  test("no picture yet: the computer at rest, no word of it being off, and watching the way in", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    await openDm({ desktop: { available: true, reason: null, running: false }, picture: null });
    const computer = section("Computador") as HTMLElement;
    // The frame shows the computer at rest (its wallpaper and dock), no picture over it.
    expect(computer.querySelector(".dm-side__screen .dm-side__rest")?.getAttribute("src")).toBe(
      "/computer/desktop-rest.png",
    );
    expect(computer.querySelector(".dm-side__shot")).toBeNull();
    expect(computer.querySelector(".dm-side__using")).toBeNull();
    expect(computer.textContent).not.toContain("desligada");
    expect(within(computer).getByRole("button", { name: "Assistir" })).toBeTruthy();
  });

  test("a computer without screens shows the last picture kept of the agent's browser, with no age on it", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    await openDm({
      desktop: { available: false, reason: "desktop_unavailable", running: false },
      picture: { data: "a2VwdA==", width: 640, height: 400, capturedAt: "2026-11-05T12:00:00Z", kept: true },
    });
    const computer = section("Computador") as HTMLElement;
    expect(computer.querySelector(".dm-side__screen .dm-side__shot")?.getAttribute("src")).toContain("a2VwdA==");
    expect(computer.querySelector(".dm-side__sub")).toBeNull();
  });

  test("the public card's viewer: only the conversation's files, which say where they will show", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    const state = seedState();
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) {
      ada.ownerUserId = OTHER;
      ada.audience = { mode: "owner", userIds: [] };
      ada.seesDetails = false;
    }
    await openDm({ state });
    const aside = side() as HTMLElement;
    expect([...aside.querySelectorAll(".side-sec .side-sec__title")].map((s) => s.textContent)).toEqual([
      "Arquivos recentes",
    ]);
    expect(section("Arquivos recentes")?.textContent).toContain("Os arquivos desta conversa aparecem aqui.");
    // The column has no computer, so one who may still watch keeps the header's way in.
    const head = screen().getByRole("main").querySelector(":scope > .channel__header") as HTMLElement;
    expect(within(head).queryByRole("button", { name: "Computador" })).toBeTruthy();
  });

  test("Lodi keeps its computer in Details and its personal model picker in the DM header", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    const state = withRightHand(seedState());
    const lodi = state.agents.find((a) => a.builtin === "right_hand");
    await openDm({ state, agentId: lodi?.id ?? "" });
    const computer = section("Computador") as HTMLElement;
    expect(computer).toBeTruthy();
    expect(within(computer).getByRole("button", { name: "Assistir" })).toBeTruthy();
    const picker = screen().getByRole("button", { name: "Mudar o modelo de Lodi" });
    expect(picker.closest(".channel__header")).toBeTruthy();
    expect(section("Como pensa")).toBeNull();
    expect(within(side() as HTMLElement).queryByRole("button", { name: /^Sua IA/ })).toBeNull();
    expect(section("Uso no mês")).toBeNull();
    expect(side()?.textContent).not.toContain("Assistente do workspace");
    // The sidebar closed, its header keeps the way in, as for any agent.
    await act(async () => fireEvent.click(toggle() as HTMLElement));
    expect(screen().getByRole("button", { name: "Mudar o modelo de Lodi" })).toBeTruthy();
    expect(screen().getByRole("button", { name: "Computador" })).toBeTruthy();
  });

  test("its right hand with no computer in the workspace: why, the way to one, and never a computer to choose", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    const state = withRightHand(seedState());
    const lodi = state.agents.find((a) => a.builtin === "right_hand");
    await openDm({ state, agentId: lodi?.id ?? "", desktop: { available: false, reason: "no_home", running: false } });
    const computer = section("Computador") as HTMLElement;
    // A self-hosted server: its guide to make this server the agents' computer.
    expect(computer.textContent).toContain("Configure este servidor");
    expect(computer.querySelector("a")).toBeTruthy();
    expect(within(computer).queryByRole("button", { name: "Escolher um computador" })).toBeNull();
  });

  test("on Automático its header names the maker of the key it thinks with; the column doesn't repeat it", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    const state = seedState();
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.model = "auto";
    state.aiStatus = {
      any: true,
      agents: state.agents.map((a) => ({ agentId: a.id, state: "ready" as const, provider: "anthropic" })),
    };
    await openDm({ state });
    expect(document.querySelector(".channel__header .channel__brain")?.textContent).toBe("Claude");
    expect(side()?.textContent).not.toContain("Claude");
    expect(side()?.textContent).not.toContain("Automático");
  });

  test("routines: a switch for who may change one, read-only for who may not, at most three, with the count", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    const seed = (name: string, api: ApiClient) =>
      api.routines.create(ORG_ID, {
        name,
        agentId: ADA_ID,
        prompt: "Poste o resumo.",
        target: { type: "channel", channelId: ENG_ID },
        trigger: { type: "schedule", phrase: "toda segunda às 9h" },
      } as never);
    await openDm({
      prepare: async (api) => {
        const before = (await api.routines.list(ORG_ID)).filter((r) => r.agentId === ADA_ID);
        const list = api.routines.list;
        await seed("Bom dia", api);
        await seed("Faltas", api);
        await seed("Cobrar", api);
        await seed("Fechar o mês", api);
        for (const r of before) await api.routines.remove(ORG_ID, r.id);
        api.routines.list = async (orgId) =>
          (await list(orgId)).map((r) => (r.name === "Faltas" ? { ...r, canManage: false } : r));
      },
    });
    const rows = section("Rotinas") as HTMLElement;
    expect(rows.querySelector(".side-sec__count")?.textContent).toBe("4");
    const switches = within(rows).getAllByRole("switch") as HTMLButtonElement[];
    expect(switches.map((s) => s.disabled)).toEqual([false, true, false]);
    expect(within(rows).getByRole("link", { name: "Ver todas" }).getAttribute("href")).toContain("/routines");
  });

  test("routines: a one-off that already fired is past and left out, count included; one still ahead stays", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    const once = (at: string) => ({ type: "once" as const, at, timezone: "America/Sao_Paulo", description: "" });
    await openDm({
      prepare: async (api) => {
        const before = (await api.routines.list(ORG_ID)).filter((r) => r.agentId === ADA_ID);
        const list = api.routines.list;
        for (const name of ["Bom dia", "Dentista", "Reunião de sexta"])
          await api.routines.create(ORG_ID, {
            name,
            agentId: ADA_ID,
            prompt: name,
            target: { type: "channel", channelId: ENG_ID },
            trigger: { type: "schedule", phrase: "toda segunda às 9h" },
          } as never);
        for (const r of before) await api.routines.remove(ORG_ID, r.id);
        const day = 86_400_000;
        api.routines.list = async (orgId) =>
          (await list(orgId)).map((r) =>
            r.name === "Dentista"
              ? { ...r, trigger: once(new Date(Date.now() - day).toISOString()), active: false, nextRunAt: null }
              : r.name === "Reunião de sexta"
                ? { ...r, trigger: once(new Date(Date.now() + 2 * day).toISOString()) }
                : r,
          );
      },
    });
    const rows = section("Rotinas") as HTMLElement;
    expect(rows.querySelector(".side-sec__count")?.textContent).toBe("2");
    expect(rows.textContent).toContain("Reunião de sexta");
    expect(rows.textContent).not.toContain("Dentista");
  });

  test("a section folds from its header, as a coding session's, and stays folded for that person", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    await openDm();
    const computer = section("Computador") as HTMLElement;
    const toggle = within(computer).getByRole("button", { name: "Computador" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(computer.querySelector(".side-sec__body")).toBeTruthy();
    await act(async () => fireEvent.click(toggle));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(computer.querySelector(".side-sec__body")).toBeNull();
    cleanup();
    await openDm();
    const again = section("Computador") as HTMLElement;
    expect(within(again).getByRole("button", { name: "Computador" }).getAttribute("aria-expanded")).toBe("false");
    expect(again.querySelector(".side-sec__body")).toBeNull();
  });

  test("recent files: the conversation's newest three, each opens; See all opens the Drive on this conversation", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    let dm = "";
    await openDm({
      prepare: async (api) => {
        dm = (await api.dms.open(ORG_ID, { agentId: ADA_ID })).channelId;
        // A minute apart, oldest first: the newest change comes first.
        const from = Date.now() - 10 * 60_000;
        for (const [i, title] of ["Ata", "Faltas", "Orçamento", "Resumo"].entries()) {
          setSystemTime(new Date(from + i * 60_000));
          await api.artifacts.create(ORG_ID, { title, channelId: dm, content: { kind: "document", markdown: title } });
        }
        setSystemTime();
      },
    });
    const files = section("Arquivos recentes") as HTMLElement;
    const rows = [...files.querySelectorAll<HTMLButtonElement>("button.side-row")];
    const titles = rows.map((r) => r.querySelector(".side-row__title")?.textContent);
    expect(titles).toEqual(["Resumo", "Orçamento", "Faltas"]);
    // Its name on one line with when it last changed at its end, who changed it (the viewer: "Você") under it; the
    // file itself in small before it (the Drive's preview, a face's size), the whole name on hover.
    expect(rows[0]?.querySelector(".side-row__line > .side-row__title + time.side-row__time")).toBeTruthy();
    expect(rows[0]?.querySelector(".side-row__sub")?.textContent).toBe("Você");
    expect(rows[0]?.getAttribute("title")).toBe("Resumo");
    expect(rows[0]?.querySelector(":scope > .drive-pv.drive-pv--xs")).toBeTruthy();
    expect(rows[0]?.querySelector(".ac-kindmark")).toBeNull();
    const all = within(files).getByRole("link", { name: "Ver todos" }).getAttribute("href") ?? "";
    expect(all).toContain("/drive");
    expect(all).toContain(`in=${dm}`);
    // A document is a live file: it opens where a click in the conversation opens it, its panel over the conversation.
    await act(async () => fireEvent.click(rows[0] as HTMLElement));
    await settle(8);
    expect(screen().getByRole("complementary", { name: "Resumo" })).toBeTruthy();
  });

  test("this month's usage: one line where its budget shows, its figure at the heading's end", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    await openDm({
      prepare: async (api) => {
        const detail = api.agents.detail;
        api.agents.detail = async (orgId, id) => ({ ...(await detail(orgId, id)), budgetUsedPercent: 25 });
      },
    });
    const usage = section("Uso no mês") as HTMLElement;
    // Spent of the limit for who manages it, else the share.
    expect(usage.querySelector(".side-sec__value")?.textContent).toMatch(/ de |%/);
    // Under it, the kit's meter of the month's budget; folded, the figure stays on the header.
    expect(usage.querySelector(".side-sec__head .side-sec__value")).toBeTruthy();
    expect(within(usage).getByRole("meter")).toBeTruthy();
  });
});

describe("a picture of one colour", () => {
  const cells = (paint: (i: number) => [number, number, number]) =>
    Uint8ClampedArray.from({ length: 16 * 10 * 4 }, (_, k) =>
      k % 4 === 3 ? 255 : (paint(Math.floor(k / 4))[k % 4] ?? 0),
    );
  test("a dark screen, or one that draws nothing yet, reads as no picture; a JPEG's noise doesn't tell it apart", () => {
    expect(oneColour(cells(() => [0, 0, 0]))).toBe(true);
    expect(oneColour(cells((i) => (i % 7 === 0 ? [9, 6, 8] : [2, 1, 3])))).toBe(true);
  });
  test("a window anywhere on it, however small, is a picture", () => {
    expect(oneColour(cells((i) => (i === 37 ? [210, 214, 220] : [0, 0, 0])))).toBe(false);
    expect(oneColour(new Uint8ClampedArray(0))).toBe(false);
  });
});

describe("the picture's refresh", () => {
  test("every few seconds while it works there, backed off when idle or when it shows no picture", () => {
    const picture = { data: "x", width: 1, height: 1, capturedAt: "2026-11-05T12:00:00Z" };
    expect(pictureRefreshMs(true, { picture, reason: null })).toBe(PICTURE_WORKING_MS);
    expect(pictureRefreshMs(false, { picture, reason: null })).toBe(PICTURE_IDLE_MS);
    expect(pictureRefreshMs(true, { picture: null, reason: "hidden" })).toBe(PICTURE_IDLE_MS);
    expect(pictureRefreshMs(true, undefined)).toBe(PICTURE_IDLE_MS);
    // The last one kept changes only when a turn ends.
    expect(pictureRefreshMs(true, { picture: { ...picture, kept: true }, reason: null })).toBe(PICTURE_IDLE_MS);
  });

  test("a window out of focus asks nothing more", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    const focus = spyOn(document, "hasFocus").mockReturnValue(false);
    const { calls } = await openDm();
    focus.mockRestore();
    expect(calls).not.toHaveBeenCalled();
    await act(async () => window.dispatchEvent(new Event("focus")));
    await settle(6);
    expect(calls).toHaveBeenCalled();
  });

  test("a window that loses the focus keeps the last picture: only the asking stops", async () => {
    widthIs(DM_SIDE_WIDE_QUERY);
    await openDm();
    const shown = () => (side() as HTMLElement).querySelector(".dm-side__screen .dm-side__shot");
    expect(shown()).toBeTruthy();
    const focus = spyOn(document, "hasFocus").mockReturnValue(false);
    await act(async () => window.dispatchEvent(new Event("blur")));
    await settle(2);
    expect(shown()).toBeTruthy();
    focus.mockRestore();
  });

  test("its label: never live; a recent one says so, an older one its time", () => {
    const t = ((k: string) => k) as never;
    const now = new Date(2026, 10, 5, 12, 0, 30);
    expect(pictureWhen(t, "pt-BR", new Date(2026, 10, 5, 12, 0, 0).toISOString(), now)).toBe(
      "agentComputer.pictureNow",
    );
    expect(pictureWhen(t, "pt-BR", new Date(2026, 10, 5, 11, 40, 0).toISOString(), now)).toContain("11:40");
  });
});
