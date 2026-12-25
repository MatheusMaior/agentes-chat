import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { AgentStatus, AgentWork, Message, ThreadInfo } from "@agenteschat/client";
import { formatTime } from "@agenteschat/client/lib/format";
import { installTitleTips, TITLE_TIP_ID, TITLE_TIP_OPEN_MS } from "@agenteschat/ui";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { DESKTOP_QUERY } from "@/components/NavDrawer";
import {
  ADA_ID,
  ATLAS_ID,
  createFakeApi,
  ENG_ID,
  type FakeState,
  GENERAL_ID,
  NOW,
  ORG_ID,
  seedDm,
  seedState,
} from "./fake-api";
import { renderApp, screen, settle } from "./render";

/**
 * An agent's work, workspace-wide (ADR 0084 addendum of 2026-11-13): its face, its line in the sidebar and the members
 * column, the Agentes count and a thread's chip say who works, for whom or where, what waits on you, and how long.
 */

let media: { mockRestore: () => void } | null = null;
afterEach(() => {
  cleanup();
  media?.mockRestore();
  media = null;
  localStorage.clear();
});

const desktop = () => {
  media = spyOn(window, "matchMedia").mockImplementation(
    (q: string) =>
      ({
        matches: q === DESKTOP_QUERY,
        media: q,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
};

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const work = (over: Partial<AgentWork> = {}): AgentWork => ({
  state: "working",
  ask: null,
  since: ago(22),
  runId: "run-1",
  channelId: GENERAL_ID,
  channelKind: "channel",
  channelName: "general",
  threadId: null,
  messageId: null,
  forAgentId: null,
  routine: false,
  count: 1,
  ...over,
});
const status = (agentId: string, over: Partial<AgentStatus>): AgentStatus => ({
  agentId,
  presence: "online",
  status: null,
  activeAt: null,
  ...over,
});

const nav = () => screen().getByRole("navigation", { name: "Navegação do workspace" });
/**
 * A personal workspace (ADR 0159), whose list keeps each agent's work on the line under its name; a team's list has one
 * line per agent, its work in its title and its face (ADR 0260).
 */
const personal = () => {
  const state = seedState();
  const org = state.me?.organizations[0];
  if (org) org.mode = "personal";
  return state;
};
const agentRow = (id: string) => nav().querySelector(`[data-agent-row="${id}"]`) as HTMLElement;

describe("the sidebar's agents", () => {
  test("its status and how long, whom it helps in its title, and its orbit; amber for what waits on you", async () => {
    const state = personal();
    state.agentStatuses = [
      status(ATLAS_ID, { presence: "busy", working: true, work: work({ forAgentId: ADA_ID }) }),
      status(ADA_ID, { work: work({ state: "you", ask: "approval", since: ago(3), channelId: ENG_ID }) }),
    ];
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    const atlas = agentRow(ATLAS_ID);
    expect(atlas.querySelector(".work-line")?.textContent).toBe("trabalhando 22 min");
    expect(atlas.querySelector(".work-line")?.getAttribute("data-tone")).toBe("working");
    // Its role gives the slot up: the row keeps its height.
    expect(atlas.querySelector(".sidebar__item-role.ac-tag")).toBeNull();
    // Its face wears its aura, which says it works: no pixels beside its name, no "working" badge on its face.
    expect(atlas.querySelector(".ac-avatar--agent > .ac-aura")).toBeTruthy();
    expect(atlas.querySelector(".ac-pixspin")).toBeNull();
    expect(atlas.querySelector(".ac-presence")).toBeNull();
    // Whom it helps and where: the row's tip, which its line says whole (no title saying the line again).
    expect(atlas.querySelector(".sidebar__item")?.hasAttribute("title")).toBe(false);
    expect(atlas.querySelector(".work-line")?.getAttribute("data-tip-whole")).toBe(
      "Trabalhando · ajudando a Ada · #general · 22 min",
    );
    const ada = agentRow(ADA_ID);
    expect(ada.querySelector(".work-line")?.textContent).toBe("esperando você 3 min");
    expect(ada.querySelector(".work-line")?.getAttribute("data-tone")).toBe("you");
    expect(ada.querySelector(".ac-presence")?.getAttribute("data-presence")).toBe("waiting");
  });

  test("an agent idle a while reads Inativo, never a person's Ausente; its role comes back", async () => {
    const state = personal();
    state.agentStatuses = [status(ATLAS_ID, { presence: "away", activeAt: ago(120) })];
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    const atlas = agentRow(ATLAS_ID);
    expect(atlas.querySelector(".ac-presence")?.getAttribute("data-presence")).toBe("away");
    expect(atlas.querySelector(".ac-avatar__badge")?.getAttribute("title")).toBe("Inativo");
    expect(atlas.querySelector(".work-line")).toBeNull();
    expect(atlas.querySelector(".sidebar__lines-top .sidebar__kind")?.textContent).toBe("Ops");
  });
});

describe("a return it set (ADR 0037 addendum)", () => {
  test("a channel or thread return leaves the last private message in the DM preview", async () => {
    desktop();
    const state = seedState();
    seedDm(state, { type: "agent", id: ATLAS_ID }, { body: "Já enviei o resumo." });
    const dm = seedDm(state, { type: "agent", id: ADA_ID }, { body: "Arquivo recebido." });
    const at = new Date(Date.now() + 33 * 60_000).toISOString();
    const later = { state: "later", at, since: at, count: 0 } as const;
    state.agentStatuses = [
      status(ATLAS_ID, { work: work({ ...later, channelId: ENG_ID, channelName: "eng" }) }),
      status(ADA_ID, { work: work({ ...later, channelId: dm, channelKind: "dm", channelName: null, threadId: "t" }) }),
    ];
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    expect(agentRow(ATLAS_ID).textContent).toContain("Já enviei o resumo.");
    expect(agentRow(ADA_ID).textContent).toContain("Arquivo recebido.");
    expect(nav().querySelector(".work-line")).toBeNull();
    const members = screen().getByRole("complementary", { name: "Membros de #eng" });
    expect(members.querySelectorAll(".work-line")).toHaveLength(1);
    expect(members.querySelector(".work-line")?.textContent).toContain("retorno");
  });

  test("a return in the DM itself keeps its time in the quiet tone and its face Disponível", async () => {
    const state = personal();
    const at = new Date(Date.now() + 33 * 60_000).toISOString();
    const inDm = (id: string) =>
      work({
        state: "later",
        at,
        since: at,
        count: 0,
        channelId: seedDm(state, { type: "agent", id }),
        channelKind: "dm",
        channelName: null,
      });
    state.agentStatuses = [
      status(ATLAS_ID, { work: inDm(ATLAS_ID) }),
      // Out of office says why first: a return comes after it.
      status(ADA_ID, {
        presence: "out",
        status: {
          by: "wait",
          kind: "out_of_plan",
          text: null,
          subject: null,
          emoji: null,
          until: new Date(Date.now() + 3 * 3600_000).toISOString(),
        },
        work: inDm(ADA_ID),
      }),
    ];
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    const atlas = agentRow(ATLAS_ID);
    expect(atlas.querySelector(".work-line")?.textContent).toBe(`retorno às ${formatTime("pt-BR", at)}`);
    expect(atlas.querySelector(".work-line")?.getAttribute("data-tone")).toBe("neutral");
    expect(atlas.querySelector(".ac-presence")?.getAttribute("data-presence")).toBe("online");
    expect(atlas.querySelector(".sidebar__item-label .ac-pixspin")).toBeNull();
    expect(atlas.querySelector(".work-line")?.getAttribute("data-tip-whole")).toBe(
      `retorno às ${formatTime("pt-BR", at)}`,
    );
    // Out of its plan: its line says why, and its row's tip nothing more (the line, cut short, says itself whole).
    const ada = agentRow(ADA_ID);
    expect(ada.querySelector(".work-line")).toBeNull();
    expect(ada.querySelector(".sidebar__item")?.hasAttribute("title")).toBe(false);
    expect(ada.querySelector(".sidebar__preview")?.hasAttribute("data-tip-whole")).toBe(true);
  });
});

describe("on the icon rail, which hides the lines", () => {
  test("an agent's tip says what its line said: its work, why it is out", async () => {
    const state = personal();
    state.agentStatuses = [
      status(ATLAS_ID, { presence: "busy", working: true, work: work({ forAgentId: ADA_ID }) }),
      status(ADA_ID, {
        presence: "out",
        status: {
          by: "auto",
          kind: "out_of_plan",
          text: null,
          subject: null,
          emoji: null,
          until: new Date(Date.now() + 3 * 3600_000).toISOString(),
        },
      }),
    ];
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    const toggle = () => within(nav()).getByRole("button", { name: /barra lateral$/ });
    await act(async () => fireEvent.click(toggle()));
    try {
      expect(nav().getAttribute("data-rail")).toBe("true");
      const title = (id: string) => agentRow(id).querySelector(".sidebar__item")?.getAttribute("title");
      expect(title(ATLAS_ID)).toBe("Trabalhando · ajudando a Ada · #general · 22 min");
      expect(title(ADA_ID)).toStartWith("Sem limite no plano");
      // Why she is out, once.
      expect(title(ADA_ID)?.split("Sem limite no plano")).toHaveLength(2);
    } finally {
      // The rail is kept for the whole page: back to the full sidebar for the other tests.
      await act(async () => fireEvent.click(toggle()));
    }
  });
});

describe("the worst case (break-ui, measured by CI's geometry step)", () => {
  test("long names, an unread count beside the line, an hour and a half: one line that gives up its time first", async () => {
    desktop();
    const state = personal();
    const ada = state.agents.find((a) => a.id === ADA_ID);
    const atlas = state.agents.find((a) => a.id === ATLAS_ID);
    if (!ada || !atlas) throw new Error("no agents");
    ada.name = "Assistente de Atendimento ao Cliente Internacional";
    atlas.name = "Especialista em Faturamento Recorrente";
    seedDm(state, { type: "agent", id: ATLAS_ID }, { unread: 12 });
    state.agentStatuses = [
      status(ATLAS_ID, { presence: "busy", working: true, work: work({ forAgentId: ADA_ID, since: ago(95) }) }),
      status(ADA_ID, { work: work({ state: "approval", since: ago(61), channelId: ENG_ID }) }),
    ];
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    const line = agentRow(ATLAS_ID).querySelector(".work-line") as HTMLElement;
    // The happy-dom has no layout: the whole line, which a narrow row trades for its short form; whom it helps, however
    // long a name, is in the row's title, never the line.
    expect(line.textContent).toBe("trabalhando 1,6 h");
    expect(agentRow(ATLAS_ID).querySelector(".ac-count, .sidebar__unread, [class*='unread']")).toBeTruthy();
    expect(agentRow(ADA_ID).querySelector(".work-line")?.textContent).toBe("esperando aprovação 1 h");
  });
});

describe("two blues on small faces", () => {
  test("at work (its orbit) beside out of office (the arrow, asleep): each keeps its own mark", async () => {
    const state = personal();
    state.agentStatuses = [
      status(ATLAS_ID, { presence: "busy", working: true, work: work({ forAgentId: ADA_ID }) }),
      status(ADA_ID, {
        presence: "out",
        status: {
          by: "auto",
          text: null,
          kind: "out_of_plan",
          subject: null,
          emoji: null,
          until: new Date(Date.now() + 3 * 3600_000).toISOString(),
        },
      }),
    ];
    await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    expect(agentRow(ATLAS_ID).querySelector(".ac-avatar--agent > .ac-aura")).toBeTruthy();
    expect(agentRow(ADA_ID).querySelector(".ac-presence")?.getAttribute("data-presence")).toBe("out");
    // Out of office keeps its own line: why, and when it is back.
    expect(agentRow(ADA_ID).querySelector(".sidebar__preview")?.textContent).toContain("Sem limite");
  });
});

describe("the members column", () => {
  test("its work here: its status and how long before its role, 'aqui' in its title", async () => {
    desktop();
    const state = seedState();
    state.agentStatuses = [
      status(ATLAS_ID, { working: true, work: work({ channelId: ENG_ID, channelName: "eng", since: ago(5) }) }),
    ];
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    const side = screen().getByRole("complementary", { name: "Membros de #eng" });
    const atlas = [...side.querySelectorAll<HTMLElement>(".members-side__row")].find(
      (r) => r.querySelector(".members-side__label")?.textContent === "Atlas",
    );
    expect(atlas?.querySelector(".work-line")?.textContent).toBe("trabalhando 5 min");
    expect(atlas?.querySelector(".ac-avatar--agent > .ac-aura")).toBeTruthy();
    expect(atlas?.querySelector(".members-side__inner")?.getAttribute("title")).toContain("trabalhando · aqui · 5 min");
  });

  test("a line cut short adds nothing to its tip: the row's title already says it whole", async () => {
    desktop();
    const state = seedState();
    state.agentStatuses = [
      status(ATLAS_ID, { working: true, work: work({ channelId: ENG_ID, channelName: "eng", since: ago(5) }) }),
      status(ADA_ID, {
        presence: "out",
        status: {
          by: "auto",
          text: null,
          kind: "out_of_plan",
          subject: null,
          emoji: null,
          until: new Date(Date.now() + 3 * 3600_000).toISOString(),
          count: 2,
        },
      }),
    ];
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    const side = screen().getByRole("complementary", { name: "Membros de #eng" });
    const row = (name: string) =>
      [...side.querySelectorAll<HTMLElement>(".members-side__inner")].find(
        (r) => r.querySelector(".members-side__label")?.textContent === name,
      ) as HTMLElement;
    const off = installTitleTips();
    try {
      for (const [name, line] of [
        ["Atlas", ".work-line"],
        ["Ada", ".status-line__text"],
      ] as const) {
        const inner = row(name);
        const title = inner.getAttribute("title");
        // The happy-dom lays nothing out: the line as a narrow column cuts it.
        const cut = inner.querySelector(line) as HTMLElement;
        Object.defineProperty(cut, "scrollWidth", { configurable: true, value: 240 });
        Object.defineProperty(cut, "clientWidth", { configurable: true, value: 120 });
        await act(async () => fireEvent.pointerOver(inner, { pointerType: "mouse" }));
        await act(() => new Promise((r) => setTimeout(r, TITLE_TIP_OPEN_MS + 20)));
        expect(document.getElementById(TITLE_TIP_ID)?.textContent).toBe(title ?? "");
        await act(async () => fireEvent.pointerOut(inner, { pointerType: "mouse", relatedTarget: null }));
      }
    } finally {
      off();
    }
  });
});

describe("a thread's chip", () => {
  const replied = (state: FakeState) => {
    const at = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
    state.messages.push({
      id: "t-1",
      channelId: ENG_ID,
      threadId: "m-1",
      author: { type: "agent", id: ADA_ID },
      body: "vou pedir ao Atlas",
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: at(30),
      meta: {},
    } as Message);
    return state;
  };
  const withThread = async (over: Partial<ThreadInfo>) => {
    const state = replied(seedState());
    const api = createFakeApi(state);
    // "Responder" opened it: its replies live in the panel and the channel shows its line.
    await state.openThread?.(ORG_ID, "m-1", new Date(NOW.getTime() - 31 * 60_000).toISOString());
    const patch = (list: ThreadInfo[]) => list.map((t) => (t.id === "m-1" ? { ...t, ...over } : t));
    const inChannel = api.threads.inChannel.bind(api.threads);
    api.threads.inChannel = async (...args: Parameters<typeof inChannel>) => {
      const r = await inChannel(...args);
      return { ...r, threads: patch(r.threads) };
    };
    return api;
  };
  const chip = () => screen().getByRole("main").querySelector(".thread-line") as HTMLElement;

  test("the Threads page says the chip's state: a run in line reads Na fila, never Trabalhando", async () => {
    const state = replied(seedState());
    const api = createFakeApi(state);
    await state.openThread?.(ORG_ID, "m-1", new Date(NOW.getTime() - 31 * 60_000).toISOString());
    // The worst case beside it (break-ui, measured by CI's geometry step): the longest wait word on a thread at work.
    await state.openThread?.(ORG_ID, "m-2", new Date(NOW.getTime() - 30 * 60_000).toISOString());
    const waits = { "m-1": "queued", "m-2": "computer" } as const;
    const list = api.threads.list.bind(api.threads);
    api.threads.list = async (...args: Parameters<typeof list>) => {
      const r = await list(...args);
      return {
        ...r,
        threads: r.threads.map((t) =>
          t.id === "m-1" || t.id === "m-2" ? { ...t, working: true, worker: ADA_ID, wait: waits[t.id] } : t,
        ),
      };
    };
    await renderApp(`/org/${ORG_ID}/threads`, { api });
    await settle(8);
    const tags = [...screen().getByRole("main").querySelectorAll(".ac-chip")].map((c) => c.textContent);
    expect(tags).toContain("Na fila");
    expect(tags).toContain("Esperando o computador");
    expect(tags).not.toContain("Trabalhando");
    expect(screen().getByRole("main").querySelectorAll(".thread-row .ac-aura")).toHaveLength(0);
    // Its column holds the longest state whole, never "Esperando o computa…" (es "Esperando su computadora" is 184px).
    const css = await Bun.file(new URL("../src/pages/threads.css", import.meta.url)).text();
    const tag = Number(/\.thread-row__end \{[^}]*grid-template-columns: (\d+)px/.exec(css)?.[1]);
    expect(tag).toBeGreaterThanOrEqual(184);
  });

  test("replies for me not read there: the channel's red count on the thread's line, gone while it is open", async () => {
    const api = await withThread({ unread: 2 });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);
    const count = within(chip()).getByRole("img", { name: "2 para você" });
    expect(count.textContent).toBe("2");
    expect(count.classList.contains("sidebar__unread")).toBe(true);
    fireEvent.click(chip());
    await settle(8);
    expect(chip().getAttribute("aria-pressed")).toBe("true");
    expect(within(chip()).queryByRole("img", { name: "2 para você" })).toBeNull();
  });

  test("a return to come: 'Retorno às 00:32' with the quiet clock, its time in its words, no second clock", async () => {
    const at = new Date(Date.now() + 33 * 60_000).toISOString();
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: await withThread({ laterAt: at }) });
    await settle(8);
    const state = chip().querySelector(".thread-line__state") as HTMLElement;
    expect(state.textContent).toBe(`Retorno às ${formatTime("pt-BR", at)}`);
    expect(state.classList.contains("thread-line__state--neutral")).toBe(true);
    expect(state.querySelector(".thread-line__clock")).toBeTruthy();
    // No last reply's time beside it; on a phone-wide window, where its words go to screen readers, its time alone.
    expect(chip().querySelector(".thread-line__when:not(.thread-line__later-at)")).toBeNull();
    const narrow = chip().querySelector(".thread-line__later-at");
    expect(narrow?.getAttribute("aria-hidden")).toBe("true");
    expect(narrow?.textContent).toBe(`·${formatTime("pt-BR", at)}`);
    const css = await Bun.file(new URL("../src/components/threads/threads.css", import.meta.url)).text();
    expect(css).toMatch(/@media \(min-width: 421px\) \{\s*\.thread-line__later-at \{\s*display: none;/);
  });

  test("one state, with how long it has held in place of the last reply's time", async () => {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, {
      api: await withThread({ working: true, since: ago(22), worker: ATLAS_ID }),
    });
    await settle(8);
    const state = chip().querySelector(".thread-line__state") as HTMLElement;
    expect(state.textContent).toBe("Trabalhando");
    expect(state.classList.contains("thread-line__state--working")).toBe(true);
    // Its agent's face at work, in the stack or as the state's mark: no loader (ADR 0084 §26).
    expect(state.querySelector(".ac-pixspin")).toBeNull();
    expect(chip().querySelectorAll(".ac-avatar--running")).toHaveLength(1);
    expect(chip().querySelector(".thread-line__held")?.textContent).toBe("22 min");
    expect(chip().querySelector("time")).toBeNull();
  });

  test("a hand-off's news reloads it: once approved, the chip says it works again", async () => {
    let over: Partial<ThreadInfo> = { working: false, wait: "approval", since: ago(25) };
    const state = replied(seedState());
    const api = createFakeApi(state);
    await state.openThread?.(ORG_ID, "m-1", new Date(NOW.getTime() - 31 * 60_000).toISOString());
    const inChannel = api.threads.inChannel.bind(api.threads);
    api.threads.inChannel = async (...args: Parameters<typeof inChannel>) => {
      const r = await inChannel(...args);
      return { ...r, threads: r.threads.map((t) => (t.id === "m-1" ? { ...t, ...over } : t)) };
    };
    const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    const socket = r.sockets.last();
    await act(async () => socket.open());
    await settle(8);
    const word = () => chip().querySelector(".thread-line__state")?.textContent;
    expect(word()).toBe("Esperando aprovação");
    // Atlas works on in the agents' DM, where nothing is posted here: the hand-off's own event says it moved.
    over = { working: true, wait: null, since: ago(1), worker: ATLAS_ID };
    await act(async () =>
      socket.push({
        type: "event",
        channelId: ENG_ID,
        event: { type: "agent.consultation", channelId: ENG_ID, threadId: "m-1", runId: "r-ada", consultationId: "q1" },
      }),
    );
    await settle(8);
    expect(word()).toBe("Trabalhando");
  });

  test("what its work waits on, quiet with the clock; what waits on you, amber with the still mark", async () => {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, {
      api: await withThread({ working: false, wait: "approval", since: ago(3) }),
    });
    await settle(8);
    let state = chip().querySelector(".thread-line__state") as HTMLElement;
    expect(state.textContent).toBe("Esperando aprovação");
    expect(state.classList.contains("thread-line__state--neutral")).toBe(true);
    cleanup();
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, {
      api: await withThread({ needsYou: true, working: true, since: ago(3) }),
    });
    await settle(8);
    state = chip().querySelector(".thread-line__state") as HTMLElement;
    expect(state.textContent).toBe("Esperando você");
    expect(state.querySelector(".rq-wait--still")).toBeTruthy();
    expect(chip().querySelector(".thread-line__held")?.textContent).toBe("3 min");
  });
});
