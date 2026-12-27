import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { CalendarEvent, CalendarProposal, CalendarReminder, ExternalEvent } from "@agenteschat/client";
import { addDays, HOUR_PX } from "@agenteschat/client/lib/calendar";
import { toYmd } from "@agenteschat/client/lib/format";
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { CALENDAR_NOW, pinFileClock } from "./clock";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, type FakeState, ORG_ID, seedState, withRightHand } from "./fake-api";
import { fakeVoiceCalls } from "./fakes/calls";
import { openMore, renderApp, screen, settle } from "./render";

pinFileClock();
afterEach(() => {
  cleanup();
  // The view a person left is kept.
  localStorage.clear();
});

const MEET = "https://meet.google.com/abc-defg-hij";
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const day = (n = 0) => addDays(CALENDAR_NOW, n);
const at = (h: number, m = 0, n = 0) => {
  const d = day(n);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m);
};
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const press = async (key: string, el: Element = document.body) => {
  await act(async () => fireEvent.keyDown(el, { key }));
  await settle(4);
};
const pressEscape = () => press("Escape", document.activeElement ?? document.body);

const event = (id: string, title: string, from: Date, to: Date, over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id,
  title,
  description: "",
  start: from.toISOString(),
  end: to.toISOString(),
  allDay: false,
  timezone: localZone,
  recurrence: "none",
  participants: [],
  rsvp: [],
  channelId: null,
  issueId: null,
  createdBy: { type: "person", id: "u-walter" },
  ...over,
});
const reminder = (over: Partial<CalendarReminder> = {}): CalendarReminder => ({
  id: "rem-1",
  message: "Call com o cliente",
  at: at(15).toISOString(),
  forUserId: "u-joao",
  channelId: ENG_ID,
  threadId: null,
  agentId: ADA_ID,
  createdBy: "u-joao",
  canCancel: true,
  ...over,
});

/** Something of the viewer's own Google Calendar. */
const google = (title: string, from: Date, to: Date, over: Partial<ExternalEvent> = {}): ExternalEvent => ({
  id: title,
  title,
  start: from.toISOString(),
  end: to.toISOString(),
  allDay: false,
  startDate: null,
  endDate: null,
  location: null,
  meetUrl: null,
  url: "https://calendar.example.com/event?eid=1",
  ...over,
});

/** The calendar with only these things on it, at `search`. */
async function go(
  {
    events = [],
    reminders = [],
    proposals = [],
    external = [],
    reconnectId = null,
    prepare,
  }: {
    events?: CalendarEvent[];
    reminders?: CalendarReminder[];
    proposals?: CalendarProposal[];
    external?: ExternalEvent[];
    reconnectId?: string | null;
    prepare?: (state: FakeState) => void;
  } = {},
  search = "",
) {
  const state = seedState();
  prepare?.(state);
  const api = createFakeApi(state);
  const inside = (iso: string, from: string, to: string) => iso >= from && iso < to;
  // The fake's own store has the seed's week: these stand in for it, writes still go through it.
  api.calendar.range = async (_org, from, to) => ({
    events: structuredClone(events.filter((e) => e.end > from && e.start < to)),
    reminders: reminders.filter((r) => inside(r.at, from, to)),
    routines: [],
    deadlines: [],
    proposals: proposals.filter((p) => inside(p.start, from, to)),
  });
  api.calendar.external = async () => ({ events: external, reconnectId });
  const app = await renderApp(`/org/${ORG_ID}/calendar${search}`, { api });
  await settle(8);
  return { ...app, state, api };
}
/** The calendar over the fake's own store: its week is the seed's, and what is written shows. */
async function goStored(prepare?: (api: ReturnType<typeof createFakeApi>) => Promise<unknown>, search = "?view=week") {
  const state = seedState();
  const api = createFakeApi(state);
  await prepare?.(api);
  const app = await renderApp(`/org/${ORG_ID}/calendar${search}`, { api });
  await settle(8);
  return { ...app, state, api };
}
const heading = () => screen().getByRole("heading", { level: 1 }).textContent;
const days = () =>
  screen()
    .getAllByRole("heading", { level: 2 })
    .map((h) => h.textContent);
const row = (name: string | RegExp) => screen().getByText(name).closest("li") as HTMLElement;
const card = (name: string) => within(screen().getByRole("region", { name }));
const block = (title: string) => screen().getAllByRole("button", { name: new RegExp(`^${title}, `) })[0] as HTMLElement;
const viewMenu = async (name: string) => {
  await press("Enter", screen().getByRole("button", { name: /^Visualização, / }));
  await click(screen().getByRole("menuitem", { name: new RegExp(`^${name}`) }));
};

describe("my own Google Calendar", () => {
  test("its events stand among the others under its mark, and open to when, where and their page at Google", async () => {
    await go({
      events: [event("ev-1", "Planejamento", at(15), at(16))],
      external: [google("Dentista", at(14, 30), at(15), { location: "Sala 2", meetUrl: MEET })],
    });
    expect(document.querySelectorAll(".cal-list li")).toHaveLength(2);
    expect(row("Dentista").querySelector(".cal-list__where")?.textContent).toBe("Google Calendar, 30 min");
    expect(row("Dentista").querySelector(".cal-mark img")?.getAttribute("src")).toBe("/brands/googlecalendar.svg");
    await click(screen().getByText("Dentista"));
    const open = card("Dentista");
    expect(open.getByRole("link", { name: "Abrir no Google Calendar" }).getAttribute("href")).toBe(
      "https://calendar.example.com/event?eid=1",
    );
    expect(open.getByText("Google Meet")).toBeTruthy();
    expect(open.getByText("Sala 2")).toBeTruthy();
    expect(open.getByRole("link", { name: /^Entrar, / }).getAttribute("href")).toBe(MEET);
    // Who may configure the workspace edits any event of it, never one of these.
    expect(open.queryByRole("button", { name: "Mais opções" })).toBeNull();
  });

  test("in the week it can't be dragged, where an event of the workspace can", async () => {
    await go(
      {
        events: [event("ev-1", "Planejamento", at(15), at(16), { createdBy: { type: "person", id: "u-joao" } })],
        external: [google("Dentista", at(9), at(10))],
      },
      "?view=week",
    );
    expect(block("Planejamento").querySelectorAll(".cal-week__edge")).toHaveLength(1);
    expect(block("Dentista").querySelectorAll(".cal-week__edge")).toHaveLength(0);
  });

  test("a sign-in to make again is one link in the header, to that connection", async () => {
    await go();
    expect(screen().queryByRole("link", { name: "Reconectar o Google Calendar" })).toBeNull();
    cleanup();
    await go({ reconnectId: "conn-1" });
    const link = screen().getByRole("link", { name: "Reconectar o Google Calendar" });
    expect(decodeURIComponent(link.getAttribute("href") ?? "")).toBe(
      `/org/${ORG_ID}/settings/connectors?service=on:conn-1`,
    );
  });

  test("an account disconnected in the settings is gone when the calendar opens again", async () => {
    const { api, router } = await go({ external: [google("Dentista", at(14, 30), at(15))] });
    expect(row("Dentista")).toBeTruthy();
    api.calendar.external = async () => ({ events: [], reconnectId: null });
    const params = { orgId: ORG_ID };
    await act(async () => void router.navigate({ to: "/org/$orgId/routines", params }));
    await settle(8);
    expect(screen().queryByText("Dentista")).toBeNull();
    await act(async () => void router.navigate({ to: "/org/$orgId/calendar", params }));
    await settle(8);
    expect(document.querySelector(".cal-page")).toBeTruthy();
    expect(screen().queryByText("Dentista")).toBeNull();
  });

  test("while it can't be read, the calendar shows as it is", async () => {
    const { api, router } = await go({ events: [event("ev-1", "Planejamento", at(15), at(16))] });
    api.calendar.external = async () => {
      throw new Error("down");
    };
    await act(
      async () =>
        void router.navigate({ to: "/org/$orgId/calendar", params: { orgId: ORG_ID }, search: { view: "week" } }),
    );
    await settle(8);
    expect(block("Planejamento")).toBeTruthy();
    expect(screen().queryByRole("alert")).toBeNull();
  });
});

describe("the header", () => {
  test("the month, the way through it, one view menu, calendar or routines, Create and nothing else", async () => {
    const { router } = await go();
    expect(heading()).toBe("Novembro de 2026");
    const header = document.querySelector(".cal-bar") as HTMLElement;
    expect(
      within(header)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label") ?? b.textContent),
    ).toEqual(["Mês anterior", "Próximo mês", "Visualização, Agenda", "Criar"]);
    await click(within(header).getByRole("button", { name: "Próximo mês" }));
    expect(heading()).toBe("Dezembro de 2026");
    await press("t");
    expect(heading()).toBe("Novembro de 2026");
    await click(within(header).getByRole("radio", { name: "Rotinas" }));
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/routines`);
    expect(heading()).toBe("Rotinas");
    await click(screen().getByRole("radio", { name: "Calendário" }));
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/calendar`);
  });

  test("a view by its key or from the menu, kept for this person the next time they come", async () => {
    await go();
    const view = () => document.querySelector<HTMLElement>(".cal-page")?.dataset.view;
    expect(view()).toBe("agenda");
    for (const [key, name] of [
      ["w", "week"],
      ["3", "month"],
      ["4", "agenda"],
      ["2", "week"],
      ["a", "agenda"],
      ["m", "month"],
    ] as const) {
      await press(key);
      expect(view(), key).toBe(name);
    }
    cleanup();
    await go();
    expect(view()).toBe("month");
    await viewMenu("Agenda");
    expect(view()).toBe("agenda");
  });

  test("a week goes on by weeks, and says the month of the days it shows", async () => {
    await go({ events: [event("e", "Ensaio", at(10, 0, 14), at(11, 0, 14))] }, "?view=week");
    expect(screen().queryByRole("button", { name: /^Ensaio/ })).toBeNull();
    for (let i = 0; i < 2; i++) await click(screen().getByRole("button", { name: "Próxima semana" }));
    expect(block("Ensaio")).toBeTruthy();
    expect(heading()).toBe("Dezembro de 2026");
  });
});

describe("the schedule", () => {
  test("only the days that have something, from today, without what is over", async () => {
    await go({
      events: [
        event("a", "Café da manhã", at(9), at(10)),
        event("b", "Revisão do site", at(16), at(17)),
        event("c", "Planejamento", at(10, 0, 1), at(11, 0, 1)),
        event("d", "Balanço", at(10, 0, 6), at(10, 45, 6)),
        event("e", "Festa", at(20, 0, 20), at(23, 0, 20)),
      ],
      reminders: [reminder()],
    });
    expect(days()).toEqual([
      "Hoje Quarta-feira 18",
      "Amanhã Quinta-feira 19",
      "Terça-feira 24",
      "Terça-feira 8 de dezembro",
    ]);
    const list = document.querySelector(".cal-list") as HTMLElement;
    expect([...list.querySelectorAll(".cal-list__name > span[dir]")].map((n) => n.textContent)).toEqual([
      "Call com o cliente",
      "Revisão do site",
      "Planejamento",
      "Balanço",
      "Festa",
    ]);
    expect(row("Balanço").textContent).toContain("10:00");
    expect(row("Balanço").textContent).toContain("45 min");
  });

  test("where it is held, in words; a private channel's call says no name, a meeting never its link", async () => {
    await go({
      events: [
        event("a", "Lançamento", at(14), at(15), { call: true, channelId: ENG_ID }),
        event("b", "Diretoria", at(15), at(16), { call: true, channelId: null }),
        event("c", "Cliente", at(16), at(17), { location: MEET }),
      ],
    });
    const where = (name: string) => row(name).querySelector(".cal-list__where")?.textContent;
    expect(where("Lançamento")).toBe("Chamada em #eng, 1 h");
    expect(where("Diretoria")).toBe("Chamada, 1 h");
    expect(where("Cliente")).toBe("Google Meet, 1 h");
    expect(document.querySelector(".cal-list")?.textContent).not.toContain("meet.google");
  });

  test("a call on now says Agora and who is in it, and Entrar goes into it", async () => {
    const live = event("a", "Lançamento", at(11, 30), at(13), { call: true, channelId: ENG_ID });
    const { router } = await go({
      events: [live, event("b", "Cliente", at(11), at(12, 30), { location: MEET })],
      prepare: (s) => {
        s.voiceCalls = fakeVoiceCalls({
          live: [
            {
              id: "c1",
              channelId: ENG_ID,
              kind: "channel",
              state: "live",
              startedAt: at(11, 30).toISOString(),
              endedAt: null,
              endReason: null,
              participants: [
                { kind: "person", id: "u-joao", state: "in", voice: null },
                { kind: "agent", id: ADA_ID, state: "in", voice: "on" },
              ],
            } as never,
          ],
        });
      },
    });
    const now = row("Lançamento");
    expect(now.dataset.state).toBe("live");
    expect(now.textContent).toContain("Agora");
    expect(now.textContent).toContain("2 na chamada");
    // The outside meeting opens in a tab of its own.
    const out = within(row("Cliente")).getByRole("link", { name: "Entrar, Cliente" });
    expect(out.getAttribute("href")).toBe(MEET);
    expect(out.getAttribute("target")).toBe("_blank");
    await click(within(now).getByRole("button", { name: "Entrar, Lançamento" }));
    await settle(6);
    // Into the call, in its channel.
    expect(router.state.location.pathname).toContain(ENG_ID);
    expect(document.querySelector(".shell")?.textContent).toContain("3 na chamada");
  });

  test("Lodi in an outside meeting sent from the event's channel is nobody in its call", async () => {
    await go({
      events: [event("a", "Lançamento", at(11, 30), at(13), { call: true, channelId: ENG_ID })],
      prepare: (state) => {
        state.voiceCalls = fakeVoiceCalls({
          available: true,
          live: [
            {
              id: "c1",
              channelId: ENG_ID,
              kind: "channel",
              state: "live",
              meetingId: "m1",
              startedAt: at(11, 30).toISOString(),
              endedAt: null,
              endReason: null,
              participants: [{ kind: "agent", id: ADA_ID, state: "in", voice: "on" }],
            } as never,
          ],
        });
      },
    });
    const now = row("Lançamento");
    expect(now.textContent).toContain("Agora");
    expect(now.textContent).not.toContain("na chamada");
    expect((within(now).getByRole("button", { name: "Entrar, Lançamento" }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("on a server without calls, an event held in one is still there with no way in and nothing broken", async () => {
    await go({ events: [event("a", "Lançamento", at(11, 30), at(13), { call: true, channelId: ENG_ID })] });
    expect(within(row("Lançamento")).queryByRole("button", { name: /^Entrar/ })).toBeNull();
    await click(within(row("Lançamento")).getByRole("button"));
    expect(card("Lançamento").getByText("Chamada em #eng")).toBeTruthy();
    expect(card("Lançamento").queryByRole("button", { name: /^Entrar/ })).toBeNull();
  });

  test("a new workspace: one short line and Create, no month to look through", async () => {
    await go();
    expect(screen().getByText("Nada marcado.")).toBeTruthy();
    expect(screen().queryByRole("group", { name: "Escolher dia" })).toBeNull();
    expect(screen().getByRole("button", { name: "Criar" })).toBeTruthy();
  });

  test("the small month says what each day has; a day picked is where the schedule starts, by keys too", async () => {
    await go({
      events: [
        event("a", "Planejamento", at(10, 0, 1), at(11, 0, 1)),
        event("b", "Balanço", at(10, 0, 6), at(11, 0, 6)),
      ],
      reminders: [reminder()],
    });
    const month = within(screen().getByRole("group", { name: "Escolher dia" }));
    const today = month.getByRole("button", { name: "quarta-feira, 18 de novembro, Lembrete" });
    expect(today.getAttribute("aria-current")).toBe("date");
    // One Tab stop, then the arrows.
    expect(month.getAllByRole("button").filter((b) => b.tabIndex === 0)).toEqual([today]);
    today.focus();
    await press("ArrowRight", today);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("quinta-feira, 19 de novembro, Evento");
    await click(month.getByRole("button", { name: "terça-feira, 24 de novembro, Evento" }));
    expect(days()).toEqual(["Terça-feira 24"]);
  });

  test("an agent's proposed time stands in its day and is confirmed there, with where it will be held", async () => {
    const proposal: CalendarProposal = {
      id: "p1",
      agentId: ATLAS_ID,
      title: "Revisão do roadmap",
      start: at(15, 0, 1).toISOString(),
      end: at(15, 45, 1).toISOString(),
      participants: [
        { type: "person", id: "u-walter" },
        { type: "person", id: "u-joao" },
      ],
      note: "livre para todos",
      status: "pending",
      callChannelId: ENG_ID,
    };
    const { api } = await go({ proposals: [proposal] });
    const confirmed: string[] = [];
    api.calendar.confirmProposal = async (_org, id) => {
      confirmed.push(id);
      return event("e", "Revisão do roadmap", at(15, 0, 1), at(15, 45, 1));
    };
    expect(row("Revisão do roadmap").textContent).toContain("Proposta de Atlas");
    await click(within(row("Revisão do roadmap")).getByRole("button"));
    const asked = within(screen().getByRole("group", { name: "Proposta de evento" }));
    expect(asked.getByText(/Walter e João · Chamada em #eng · livre para todos/)).toBeTruthy();
    await click(asked.getByRole("button", { name: "Confirmar e convidar" }));
    expect(confirmed).toEqual(["p1"]);
    expect(screen().getByText("Evento criado e convites enviados.")).toBeTruthy();
  });
});

describe("an event's card", () => {
  const people = [
    { type: "person" as const, id: "u-walter" },
    { type: "person" as const, id: "u-joao" },
    { type: "agent" as const, id: ADA_ID },
  ];

  test("when, where with the way in, who, then the agents", async () => {
    await go({
      events: [event("a", "Cliente", at(16), at(17), { location: MEET, participants: people })],
    });
    await click(within(row("Cliente")).getByRole("button"));
    const details = card("Cliente");
    expect(details.getByText("Hoje, 16:00 às 17:00")).toBeTruthy();
    expect(details.getByText("Google Meet")).toBeTruthy();
    expect(details.getByRole("link", { name: "Entrar, Cliente" }).getAttribute("href")).toBe(MEET);
    expect(details.getByRole("list", { name: "Pessoas" }).textContent).toMatch(/Walter.*João/);
    expect(details.getByRole("list", { name: "Agentes" }).textContent).toContain("Ada");
  });

  /** Lodi in the workspace, and what it may be sent to. */
  const withLodi = (meetings: boolean) => (s: FakeState) => {
    withRightHand(s);
    s.voiceCalls = fakeVoiceCalls(meetings ? { meetings: {} } : {});
  };
  const cliente = (participants = people.slice(0, 2)) =>
    event("a", "Cliente", at(16), at(17), { location: MEET, participants });

  test("my own event asks me nothing; what is over, or a call days away, has no way in", async () => {
    const going = [{ type: "person" as const, id: "u-walter", status: "accepted" as const }];
    const own = { participants: people.slice(0, 2), rsvp: going, call: true, channelId: ENG_ID };
    await go({
      events: [
        event("a", "Cliente", at(8), at(9), { ...own, call: false, location: MEET }),
        event("b", "Lançamento", at(16, 0, 1), at(17, 0, 1), own),
        event("c", "Retrospectiva", at(12, 3), at(13), own),
      ],
      prepare: withLodi(true),
    });
    await viewMenu("Semana");
    const wayIn = async (title: string) => {
      await click(block(title));
      expect(card(title).queryByText("Você vai?")).toBeNull();
      const found = card(title).queryByRole(title === "Cliente" ? "link" : "button", { name: /^Entrar, / });
      const lodi = card(title).queryByRole("switch");
      await pressEscape();
      return [Boolean(found), Boolean(lodi)];
    };
    expect(await wayIn("Cliente")).toEqual([false, false]);
    expect(await wayIn("Lançamento")).toEqual([false, false]);
    expect(await wayIn("Retrospectiva")).toEqual([true, false]);
  });

  test("Lodi entra: a switch where the server can send it, that adds and takes Lodi", async () => {
    const { api } = await go({ events: [cliente()], prepare: withLodi(true) });
    const sent: unknown[] = [];
    api.calendar.update = async (_org, id, patch) => {
      sent.push([id, patch]);
      return cliente();
    };
    await click(within(row("Cliente")).getByRole("button"));
    const join = card("Cliente").getByRole("switch", { name: "Lodi entra" });
    expect(join.getAttribute("aria-checked")).toBe("false");
    await click(join);
    expect(sent).toEqual([["a", { participants: [...people.slice(0, 2), { type: "agent", id: expect.any(String) }] }]]);
  });

  test("Lodi entra is not there where the server can't send it, nor for an event held here", async () => {
    await go({ events: [cliente()], prepare: withLodi(false) });
    await click(within(row("Cliente")).getByRole("button"));
    expect(card("Cliente").queryByRole("switch")).toBeNull();
    cleanup();
    await go({
      events: [event("a", "Lançamento", at(16), at(17), { call: true, channelId: ENG_ID })],
      prepare: withLodi(true),
    });
    await click(within(row("Lançamento")).getByRole("button"));
    expect(card("Lançamento").queryByRole("switch")).toBeNull();
  });

  test("who did not make it and may not configure sees it whole and changes nothing", async () => {
    await go({
      events: [{ ...cliente(), createdBy: { type: "person", id: "u-joao" } }],
      prepare: (s) => {
        withLodi(true)(s);
        for (const org of s.me?.organizations ?? []) org.permissions = ["post"];
      },
    });
    await click(within(row("Cliente")).getByRole("button"));
    expect(card("Cliente").getByRole("link", { name: "Entrar, Cliente" })).toBeTruthy();
    expect(card("Cliente").queryByRole("button", { name: "Mais opções" })).toBeNull();
    expect(card("Cliente").queryByRole("switch")).toBeNull();
  });

  test("an invitation is answered there, and says who else goes", async () => {
    const { state, api } = await goStored((api) => {
      const range = api.calendar.range;
      api.calendar.range = async (...args) => {
        const read = await range(...args);
        return { ...read, events: read.events.map((e) => ({ ...e, createdBy: { type: "agent", id: ADA_ID } })) };
      };
      return api.calendar.create(ORG_ID, {
        title: "Planejamento",
        start: at(15).toISOString(),
        end: at(16).toISOString(),
        recurrence: "none",
        participants: people.slice(0, 2),
      });
    }, "");
    const mine = await api.calendar.range(ORG_ID, at(0).toISOString(), at(23).toISOString());
    const id = mine.events.find((e) => e.title === "Planejamento")?.id;
    await click(within(row("Planejamento")).getByRole("button"));
    const choice = (name: string) => card("Planejamento").getByRole("radio", { name });
    expect(card("Planejamento").queryByRole("radio", { checked: true })).toBeNull();
    await click(choice("Vou"));
    expect(state.calls.find((c) => c.method === "calendar.respond")?.args).toEqual([ORG_ID, id, "accepted"]);
    expect(choice("Vou").getAttribute("aria-checked")).toBe("true");
    expect(card("Planejamento").getByRole("img", { name: "vai" })).toBeTruthy();
    await click(choice("Não vou"));
    expect(choice("Não vou").getAttribute("aria-checked")).toBe("true");
  });

  test("an email's link opens the event on its day, whatever view was left; closing it drops the link", async () => {
    await go();
    await press("m");
    cleanup();
    const when = at(15, 0, 21);
    const { router } = await go(
      { events: [event("ev-9", "Revisão trimestral", when, at(16, 0, 21))] },
      `?open=ev-9&day=${toYmd(when)}`,
    );
    expect(card("Revisão trimestral").getByText("Qua, 9 dez, 15:00 às 16:00")).toBeTruthy();
    await pressEscape();
    expect(screen().queryByRole("region", { name: "Revisão trimestral" })).toBeNull();
    expect(router.state.location.search).toEqual({});
    expect(row("Revisão trimestral")).toBeTruthy();
  });

  test("a link whose day doesn't exist opens on today", async () => {
    for (const bad of ["2026-13-45", "2026-02-30", "garbage", "20261028"]) {
      await go({ events: [event("a", "Cliente", at(16), at(17))] }, `?open=x&day=${bad}`);
      expect(days()?.[0], bad).toBe("Hoje Quarta-feira 18");
      cleanup();
    }
  });

  test("across midnight it says both days; a link that is no meeting stays a link; long notes stay folded", async () => {
    await go({
      events: [
        event("a", "Turno da noite", at(23, 30), at(0, 15, 1), {
          location: "https://example.com/sala",
          description: "Abertura\nResultados\nPerguntas\nPróximos passos",
          rule: { freq: "daily", times: ["23:30"], timezone: localZone, start: toYmd(day()) },
        }),
      ],
    });
    await click(screen().getAllByRole("button", { name: /Turno da noite/ })[0] as HTMLElement);
    const details = card("Turno da noite");
    expect(details.getByText("Hoje, 23:30 – Amanhã, 00:15")).toBeTruthy();
    expect(details.getByText("Todos os dias")).toBeTruthy();
    expect(details.getByRole("link", { name: "https://example.com/sala" }).getAttribute("href")).toBe(
      "https://example.com/sala",
    );
    expect(details.getByText("Descrição").closest("details")?.open).toBe(false);
  });

  test("Lodi could not get in: the card says why", async () => {
    await go({ events: [{ ...cliente(), joinError: "meeting.not_admitted" }], prepare: withLodi(true) });
    await click(within(row("Cliente")).getByRole("button"));
    expect(document.querySelector(".cal-card .ac-notice")?.textContent?.length).toBeGreaterThan(10);
  });
});

describe("changing what is there", () => {
  const standup = (api: ReturnType<typeof createFakeApi>) =>
    api.calendar.create(ORG_ID, {
      title: "Standup",
      start: at(8).toISOString(),
      end: at(8, 30).toISOString(),
      recurrence: "none",
      participants: [],
      rule: { freq: "daily", interval: 1, times: ["08:00"], timezone: localZone, start: toYmd(day()) },
    });
  /** Drags a block down by `dy` px (pointer down on it, move and release on the window). */
  const drag = async (el: HTMLElement, dy: number) => {
    await act(async () => fireEvent.pointerDown(el, { clientX: 10, clientY: 100, button: 0 }));
    await settle(1);
    await act(async () => fireEvent.pointerMove(window, { clientX: 10, clientY: 100 + dy }));
    await act(async () => fireEvent.pointerUp(window, { clientX: 10, clientY: 100 + dy }));
    await settle(3);
  };

  test("an event dragged in the week moves by quarters of an hour; its bottom edge changes when it ends", async () => {
    const { state } = await goStored();
    const updates = () => state.calls.filter((c) => c.method === "calendar.update").map((c) => c.args[1]);
    await drag(block("Daily de produto"), HOUR_PX / 2);
    const monday = (h: number, m = 0) => at(h, m, -2).toISOString();
    expect(updates()).toEqual([{ start: monday(10, 30), end: monday(11, 30) }]);
    await drag(block("Daily de produto").querySelector(".cal-week__edge") as HTMLElement, HOUR_PX);
    expect(updates()[1]).toEqual({ start: monday(10, 30), end: monday(12, 30) });
  });

  test("one day of an event that repeats asks which: only this one, the next ones too, or all", async () => {
    const { state } = await goStored(standup);
    await drag(block("Standup"), HOUR_PX);
    const prompt = within(screen().getByRole("dialog", { name: "Alterar evento recorrente" }));
    for (const name of ["Só este", "Este e os próximos", "Todos"])
      expect(prompt.getByRole("button", { name })).toBeTruthy();
    await click(prompt.getByRole("button", { name: "Só este" }));
    const sent = state.calls.find((c) => c.method === "calendar.update")?.args;
    expect(sent?.slice(1)).toMatchObject([{ start: at(9).toISOString() }, { scope: "this" }]);
  });

  test("deleted from its card's menu: a repeating one asks which, a single one names itself first", async () => {
    const { state } = await goStored(standup);
    const ask = async (title: string) => {
      await click(block(title));
      const menu = await openMore(screen().getByRole("region", { name: title }));
      await click(menu.getByRole("menuitem", { name: "Apagar" }));
    };
    await ask("Standup");
    expect(screen().getByRole("dialog", { name: "Apagar evento recorrente" }).textContent).toContain(
      "Quais eventos você quer apagar?",
    );
    await click(within(screen().getByRole("dialog")).getByRole("button", { name: "Cancelar" }));
    await ask("Daily de produto");
    const one = () => within(screen().getByRole("dialog", { name: "Apagar este evento?" }));
    expect(one().getByText("Daily de produto")).toBeTruthy();
    await click(one().getByRole("button", { name: "Cancelar" }));
    expect(state.calls.some((c) => c.method === "calendar.remove")).toBe(false);
    await ask("Daily de produto");
    await click(one().getByRole("button", { name: "Apagar" }));
    expect(screen().queryByRole("button", { name: /^Daily de produto, / })).toBeNull();
  });

  test("a reminder's card says where it is posted and who set it; who may cancels it, nobody else", async () => {
    const reminders = [reminder()];
    const { api } = await go({ reminders });
    const canceled: string[] = [];
    api.reminders = {
      create: async () => ({}) as never,
      cancel: async (_org, id) => {
        canceled.push(id);
        reminders.length = 0;
        return {} as never;
      },
    };
    await click(within(row("Call com o cliente")).getByRole("button"));
    expect(card("Call com o cliente").getByText("Postado em #eng")).toBeTruthy();
    expect(card("Call com o cliente").getByText("Criado por João")).toBeTruthy();
    expect(card("Call com o cliente").getByText("Ada")).toBeTruthy();
    const menu = await openMore(screen().getByRole("region", { name: "Call com o cliente" }));
    await click(menu.getByRole("menuitem", { name: "Cancelar lembrete" }));
    expect(canceled).toEqual(["rem-1"]);
    cleanup();
    await go({ reminders: [reminder({ canCancel: false })] });
    await click(within(row("Call com o cliente")).getByRole("button"));
    expect(card("Call com o cliente").queryByRole("button", { name: "Mais opções" })).toBeNull();
  });
});

describe("the month and the week", () => {
  test("a busy day folds what has no room into Mais N, all of the day in it; the day's number opens its schedule", async () => {
    const reminders = Array.from({ length: 7 }, (_, i) =>
      reminder({ id: `r${i}`, message: `Lembrete ${i + 1}`, at: at(9 + i, 0, 1).toISOString() }),
    );
    await go({ reminders }, "?view=month");
    const cell = screen()
      .getByRole("button", { name: "quinta-feira, 19 de novembro" })
      .closest(".cal-month__day") as HTMLElement;
    const shown = cell.querySelectorAll(":scope > .cal-ev").length;
    expect(shown).toBeGreaterThan(0);
    await click(within(cell).getByRole("button", { name: `Mais ${7 - shown}, quinta-feira, 19 de novembro` }));
    const more = within(screen().getByRole("dialog", { name: "quinta-feira, 19 de novembro" }));
    expect(more.getAllByRole("button", { name: /^Lembrete \d, Lembrete, Amanhã/ })).toHaveLength(7);
    await pressEscape();
    await click(within(cell).getByRole("button", { name: "quinta-feira, 19 de novembro" }));
    expect(days()).toEqual(["Amanhã Quinta-feira 19"]);
  });

  test("the week: the days, what has no hour on top, a line for now, each block saying what and when", async () => {
    await go(
      {
        events: [
          event("a", "Feriado", at(0), at(0, 0, 1), { allDay: true, startDate: toYmd(day()), endDate: toYmd(day()) }),
          event("b", "Lançamento", at(14), at(14, 45), {
            call: true,
            channelId: ENG_ID,
            participants: [{ type: "agent", id: ADA_ID }],
          }),
        ],
        reminders: [reminder()],
      },
      "?view=week",
    );
    expect(document.querySelectorAll(".cal-week__col")).toHaveLength(7);
    expect(document.querySelector(".cal-week__dow[aria-current]")?.textContent).toBe("qua 18");
    expect(document.querySelectorAll(".cal-week__now")).toHaveLength(1);
    expect(within(document.querySelector(".cal-week__top") as HTMLElement).getByRole("button").textContent).toBe(
      "Feriado",
    );
    expect(screen().getByRole("button", { name: "Lançamento, Chamada, Hoje, 14:00 às 14:45" })).toBeTruthy();
    expect(screen().getByRole("button", { name: "Call com o cliente, Lembrete, Hoje, 15:00" })).toBeTruthy();
    // Pointing at it: the agents in it, by face and name.
    fireEvent.pointerOver(block("Lançamento").querySelector(".cal-ev__in") as Element, { pointerType: "mouse" });
    await waitFor(() => expect(document.querySelector(".cal-whotip")?.textContent).toContain("Ada"));
  });

  test("on a phone: the small month on top, the schedule under it, the week by three days", async () => {
    const matchMedia = window.matchMedia;
    window.matchMedia = ((query: string) =>
      query === "(max-width: 640px)"
        ? ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} } as never)
        : matchMedia.call(window, query)) as typeof window.matchMedia;
    try {
      await go({ events: [event("a", "Cliente", at(16), at(17))] });
      expect(screen().getByRole("group", { name: "Escolher dia" })).toBeTruthy();
      expect(days()).toEqual(["Hoje Quarta-feira 18"]);
      // The month's name holds the way through it.
      await press("Enter", screen().getByRole("button", { name: "Novembro" }));
      await click(screen().getByRole("menuitem", { name: "Próximo mês" }));
      expect(heading()).toBe("Dezembro");
      await viewMenu("Semana");
      expect(document.querySelectorAll(".cal-week__col")).toHaveLength(3);
    } finally {
      window.matchMedia = matchMedia;
    }
  });
});
