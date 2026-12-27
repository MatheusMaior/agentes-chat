import { afterEach, describe, expect, test } from "bun:test";
import { applyStyles, styleOf } from "@agenteschat/ui/testing";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { Agent, CalendarEvent, CalendarReminder, Member } from "@agenteschat/client";
import { addDays, startOfWeek } from "@agenteschat/client/lib/calendar";
import { toYmd } from "@agenteschat/client/lib/format";
import { PHONE_QUERY } from "@agenteschat/ui";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { appCss } from "./app-css";
import { pinFileClock } from "./clock";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, ORG_ID, seedState, withRightHand } from "./fake-api";
import { fakeVoiceCalls } from "./fakes/calls";
import { renderApp, screen, settle } from "./render";

pinFileClock();

let restore = () => {};
afterEach(() => {
  cleanup();
  restore();
  localStorage.clear();
});

/**
 * The calendar with what breaks it (break-ui): a 63-character reminder, one of several paragraphs, a reminder beside a
 * meeting at its time, reminders a quarter of an hour apart, long, non-Latin and right-to-left names, one with no
 * spaces, faces with no photo, an emoji first, 40 guests, a three-day bar, due dates with and without someone, six
 * meetings at once, many items on one day, a reminder at 23:50, a place with no spaces, a time proposed by an agent
 * with a long name. CI's geometry check lays out every screen these tests reach, at 1280, 390 and 320.
 */
const monday = startOfWeek(new Date());
const on = (day: number, h: number, m = 0) =>
  new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + day, h, m).toISOString();
const LONG_REMINDER = "Conferir os boletos vencidos e mandar o resumo para a diretoria";
const NOTES_LINK = "https://example.com/relatorios/mensal";
const PARAGRAPHS = `Comparar o relatório do mês com o anterior.\nO modelo está em ${NOTES_LINK}\n\n${"Anotar o que mudou em cada categoria e a causa provável. ".repeat(10).trim()}`;
const NO_SPACES = "Planejamento_trimestral_da_plataforma";
const ARABIC = "مراجعة خطة الإطلاق مع فريق التصميم والتسويق";
const MEET = "https://meet.google.com/abc-defg-hij";
const LONG_PERSON = "Aleksandra Wiśniewska-Kowalczyk";
const FOX_ID = "00000000-0000-4000-8000-0000000000f0";
const LONG_AGENT_ID = "00000000-0000-4000-8000-0000000000f1";
const LONG_AGENT = "Assistente de conciliação bancária, faturamento e cobrança de fornecedores";

const person = (userId: string, name: string): Member => ({
  userId,
  name,
  email: `${userId}@example.com`,
  image: null,
  role: "member",
  joinedAt: new Date(Date.now() - 86_400_000).toISOString(),
  handle: userId,
  timezone: "America/Sao_Paulo",
});
const PEOPLE = [
  person("u-ale", LONG_PERSON),
  person("u-ola", "Ólafur Darri Ólafsson"),
  person("u-bea", "Bea"),
  person("u-caio", "Caio"),
  person("u-dora", "Dora"),
  person("u-enzo", "Enzo"),
  person("u-fe", "Fê"),
];
const event = (
  id: string,
  title: string,
  start: string,
  end: string,
  by: CalendarEvent["createdBy"],
  allDay?: { startDate: string; endDate: string },
): CalendarEvent => ({
  id,
  title,
  description: "",
  start,
  end,
  allDay: Boolean(allDay),
  ...(allDay ?? {}),
  timezone: "America/Sao_Paulo",
  recurrence: "none",
  participants: [],
  rsvp: [],
  channelId: null,
  issueId: null,
  createdBy: by,
});
const SIX: [string, [number, number], [number, number], CalendarEvent["createdBy"]][] = [
  ["Revisão do contrato com o fornecedor de pagamentos", [14, 0], [15, 0], { type: "person", id: "u-ale" }],
  ["Entrevista técnica", [14, 0], [15, 30], { type: "person", id: "u-dora" }],
  ["Conciliação bancária", [14, 15], [15, 0], { type: "agent", id: FOX_ID }],
  ["Plantão", [14, 30], [16, 0], { type: "agent", id: ATLAS_ID }],
  ["1:1", [14, 30], [15, 0], { type: "person", id: "u-enzo" }],
  ["Demo para o cliente", [14, 45], [15, 45], { type: "person", id: "u-fe" }],
];
const reminderAt = (id: string, message: string, agentId: string, at: string): CalendarReminder => ({
  id,
  message,
  at,
  forUserId: "u-walter",
  channelId: ENG_ID,
  threadId: null,
  agentId,
  createdBy: "u-walter",
  canCancel: true,
});

const CROWD = Array.from({ length: 40 }, (_, i) =>
  person(`u-g${i}`, i % 7 ? `Convidada ${i + 1}` : `${LONG_PERSON} ${i}`),
);

/** Every view, at a phone's widths too: `phone` is what the page itself asks. */
const go = async (view: "agenda" | "week" | "month", { phone = false, day = 0 } = {}) => {
  if (phone) {
    const real = window.matchMedia;
    restore = () => {
      window.matchMedia = real;
      restore = () => {};
    };
    window.matchMedia = ((query: string) =>
      query === PHONE_QUERY
        ? ({
            matches: true,
            media: query,
            addEventListener() {},
            removeEventListener() {},
          } as unknown as MediaQueryList)
        : real.call(window, query)) as typeof window.matchMedia;
  }
  const state = withRightHand(seedState());
  state.voiceCalls = fakeVoiceCalls({ meetings: {} });
  const ada = state.agents.find((a) => a.id === ADA_ID) as Agent;
  state.agents.push({
    ...ada,
    id: FOX_ID,
    name: "🦊 Fox",
    handle: "fox",
    role: "Financeiro",
    appearance: { color: "amber" },
  });
  state.agents.push({ ...ada, id: LONG_AGENT_ID, name: LONG_AGENT, handle: "conciliacao" });
  state.members.push(...PEOPLE, ...CROWD);
  const api = createFakeApi(state);
  const range = api.calendar.range;
  api.calendar.range = async (...args) => {
    const out = await range(...args);
    // Tuesday holds a dozen items for the month's "Mais N".
    const tuesday = [ADA_ID, ATLAS_ID, FOX_ID, ADA_ID, ATLAS_ID, FOX_ID, ADA_ID].map((agent, i) =>
      reminderAt(`rem-tue-${i}`, `Conferência ${i + 1}`, agent, on(1, 11 + i)),
    );
    return {
      ...out,
      events: [
        ...out.events,
        event("ev-tue", "Planejamento trimestral", on(1, 9), on(1, 10), { type: "person", id: "u-bea" }),
        event("ev-tue-late", "Retro", on(1, 16), on(1, 17), { type: "person", id: "u-caio" }),
        // On now, with everyone.
        {
          ...event("ev-crowd", NO_SPACES, on(2, 11, 30), on(2, 13), { type: "person", id: "u-walter" }),
          location: MEET,
          description: `${NO_SPACES}\n${"Levar os números do mês. ".repeat(20)}`,
          participants: [
            ...CROWD.map((p) => ({ type: "person" as const, id: p.userId })),
            ...[ADA_ID, ATLAS_ID, FOX_ID].map((id) => ({ type: "agent" as const, id })),
          ],
          rsvp: CROWD.map((p, i) => ({
            type: "person" as const,
            id: p.userId,
            status: (["accepted", "declined", "needs_action"] as const)[i % 3] ?? "accepted",
          })),
        },
        // A call in a private channel, whose name isn't the viewer's to know.
        {
          ...event("ev-ar", ARABIC, on(2, 14), on(2, 15), { type: "person", id: "u-ola" }),
          call: true,
        },
        event("ev-ja", "予約確認のメッセージが二重に送信される問題を修正する打ち合わせ", on(3, 14), on(3, 15), {
          type: "person",
          id: "u-ola",
        }),
        event("ev-short", "Alinhamento rápido com o time de atendimento", on(3, 16), on(3, 16, 30), {
          type: "person",
          id: "u-dora",
        }),
        event("ev-enzo", "Café", on(2, 15), on(2, 16), { type: "person", id: "u-enzo" }),
        {
          ...event("ev-fe", "Entrevista", on(4, 10), on(4, 11), { type: "person", id: "u-fe" }),
          location: NO_SPACES.repeat(4),
        },
        // Six meetings at once on Saturday: two are drawn abreast, the last with how many more there are.
        ...SIX.map(([title, from, to, by], i) => event(`ev-six-${i}`, title, on(5, ...from), on(5, ...to), by)),
        event(
          "ev-trip",
          "Viagem da equipe para o encontro anual de planejamento em Florianópolis",
          on(4, 0),
          on(6, 23, 59),
          { type: "person", id: "u-ale" },
          { startDate: toYmd(addDays(monday, 4)), endDate: toYmd(addDays(monday, 6)) },
        ),
      ],
      reminders: [
        ...(out.reminders ?? []),
        ...tuesday,
        reminderAt("rem-tue-9", "Ligar para o banco", FOX_ID, on(1, 9)),
        reminderAt("rem-long", LONG_REMINDER, FOX_ID, on(3, 7)),
        reminderAt("rem-paragraphs", PARAGRAPHS, ADA_ID, on(3, 8)),
        reminderAt("rem-early", "Bom dia", ADA_ID, on(2, 9)),
        reminderAt("rem-quarter", "Fila do suporte", ATLAS_ID, on(2, 9, 15)),
        reminderAt("rem-monday", "Resumo da semana", ATLAS_ID, on(0, 9)),
        reminderAt("rem-late", "Mandar o fechamento do mês para a contabilidade", FOX_ID, on(5, 23, 50)),
      ],
      deadlines: [
        ...out.deadlines,
        {
          issueId: "iss-none",
          number: 4521,
          title: "Ninguém pegou esta tarefa ainda",
          date: toYmd(monday),
          assignees: [],
        },
        {
          issueId: "iss-person",
          number: 10942,
          title: "Revisar o contrato de 2027",
          date: toYmd(addDays(monday, 1)),
          assignees: [{ type: "person", id: "u-ale" }],
        },
      ],
      proposals: [
        {
          id: "prop-long",
          agentId: LONG_AGENT_ID,
          requesterUserId: "u-walter",
          title: "Fechamento",
          start: on(4, 15),
          end: on(4, 16),
          participants: [],
          note: null,
          status: "pending",
        },
      ],
    };
  };
  api.calendar.external = async () => ({
    events: [
      {
        id: "g1",
        title: `Google${NO_SPACES}`,
        start: on(3, 10),
        end: on(3, 11),
        allDay: false,
        startDate: null,
        endDate: null,
        location: `${NO_SPACES}${NO_SPACES}`,
        meetUrl: MEET,
        url: "https://calendar.example.com/g1",
      },
    ],
    reconnectId: "conn-1",
  });
  await renderApp(`/org/${ORG_ID}/calendar?view=${view}&day=${toYmd(addDays(monday, day))}`, { api });
  await settle(8);
};
/** A day's column, by its number over it: where a week starts is the language's. */
const col = (day: number) => {
  const at = [...document.querySelectorAll(".cal-week__dow b")].findIndex(
    (b) => b.textContent === String(addDays(monday, day).getDate()),
  );
  return document.querySelectorAll(".cal-week__col")[at] as HTMLElement;
};
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const block = (day: number, title: string) =>
  within(col(day)).getByRole("button", { name: (name) => name.startsWith(title) });

describe("the calendar at its worst", () => {
  test("week: what starts together stands side by side, as wide; every name is there whole for who hovers or listens", async () => {
    await go("week");
    const [call, meeting] = [block(1, "Ligar para o banco"), block(1, "Planejamento trimestral")];
    expect(call.style.width).toBe(meeting.style.width);
    expect(call.style.left).not.toBe(meeting.style.left);
    expect(block(3, LONG_REMINDER).textContent).toContain(LONG_REMINDER);
    // A quarter of an hour apart: side by side, never over each other.
    expect(new Set([block(2, "Bom dia"), block(2, "Fila do suporte")].map((b) => b.style.left)).size).toBe(2);
    expect(block(2, ARABIC).querySelector(".cal-ev__name")?.getAttribute("dir")).toBe("auto");
    expect(block(5, "Mandar o fechamento")).toBeTruthy();
  });

  test("week: six meetings at once, two abreast; the last place has all the others", async () => {
    await go("week");
    const names = (scope: HTMLElement) =>
      SIX.map(([title]) => title).filter((title) => scope.textContent?.includes(title));
    const seen = new Set(names(col(5)));
    expect(seen.size).toBeGreaterThan(0);
    for (const more of within(col(5)).getAllByRole("button", { name: /^Mais \d/ })) {
      await click(more);
      const folded = names(screen().getByRole("dialog"));
      expect(folded.length).toBeGreaterThan(1);
      for (const name of folded) seen.add(name);
      await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
      await settle(2);
    }
    expect(seen.size).toBe(6);
  });

  test("month: a day of a dozen things folds the rest; the three-day trip is on each of its days", async () => {
    await go("month");
    const cells = [...document.querySelectorAll<HTMLElement>(".cal-month__day")];
    const tuesday = cells.find((c) =>
      c.querySelector("button")?.getAttribute("aria-label")?.includes("17 de novembro"),
    );
    expect(within(tuesday as HTMLElement).getByRole("button", { name: /^Mais \d+/ })).toBeTruthy();
    expect(screen().getAllByRole("button", { name: /^Viagem da equipe/ })).toHaveLength(3);
  });

  test("schedule: a reminder at 23:50 stands on its own day, last; a call in a channel I can't see says no name", async () => {
    await go("agenda");
    const late = screen().getByText("Mandar o fechamento do mês para a contabilidade").closest("li") as HTMLElement;
    expect(late.parentElement?.lastElementChild).toBe(late);
    expect(late.textContent).toContain("23:50");
    expect(screen().getByText(ARABIC).closest("li")?.querySelector(".cal-list__where")?.textContent).toBe(
      "Chamada, 1 h",
    );
  });

  for (const phone of [false, true])
    test(`a reminder of several paragraphs: two lines in the list, the whole text in its card${phone ? " (phone)" : ""}`, async () => {
      const unstyle = applyStyles(await appCss("pages/calendar.css"));
      try {
        await go("agenda", { phone, day: 3 });
        const name = screen().getByText((_, el) => el?.textContent === PARAGRAPHS && el.children.length === 0);
        expect(styleOf(name, "-webkit-line-clamp")).toBe("2");
        await click(name.closest("button") as Element);
        const card = within(screen().getByRole("region", { name: (n) => n.startsWith("Comparar o relatório") }));
        const words = card.getByRole("heading", { level: 3 });
        expect(words.textContent).toBe(PARAGRAPHS);
        expect(styleOf(words, "white-space")).toBe("pre-line");
        expect(styleOf(words, "font-weight")).toBe("400");
        expect(card.getByRole("link", { name: NOTES_LINK }).getAttribute("href")).toBe(NOTES_LINK);
      } finally {
        unstyle();
      }
    });

  test("agenda: a place with no spaces and a long agent's name take two lines at most, inside their column", async () => {
    const unstyle = applyStyles(await appCss("pages/calendar.css"));
    try {
      await go("agenda", { day: 4 });
      for (const words of [new RegExp(`^${NO_SPACES}`), new RegExp(LONG_AGENT)]) {
        const where = within(document.querySelector(".cal-list") as HTMLElement).getByText(words);
        expect(styleOf(where, "-webkit-line-clamp")).toBe("2");
        expect(styleOf(where.closest(".cal-list__where") as Element, "overflow-wrap")).toBe("anywhere");
      }
    } finally {
      unstyle();
    }
  });

  test("month: a reminder of several paragraphs takes two lines of its day, in the list of all the day's too", async () => {
    const unstyle = applyStyles(await appCss("pages/calendar.css"));
    try {
      await go("month");
      const [block] = screen().getAllByRole("button", { name: /^Comparar o relatório/ });
      const day = block?.closest(".cal-month__day") as HTMLElement;
      await click(within(day).getByRole("button", { name: /^Mais \d/ }));
      const inList = within(screen().getByRole("dialog")).getByRole("button", { name: /^Comparar o relatório/ });
      for (const el of [block, inList])
        expect(styleOf(el?.querySelector(".cal-ev__name") as Element, "-webkit-line-clamp")).toBe("2");
    } finally {
      unstyle();
    }
  });

  for (const phone of [false, true])
    test(`its card with 40 guests: eight faces, the rest one press away${phone ? " (phone)" : ""}`, async () => {
      await go("agenda", { phone, day: 2 });
      await click(
        within(screen().getByText(NO_SPACES).closest("li") as HTMLElement).getAllByRole("button")[0] as Element,
      );
      const people = within(screen().getByRole("region", { name: NO_SPACES }));
      const faces = () => within(people.getByRole("list", { name: "Pessoas" })).getAllByRole("listitem");
      expect(faces()).toHaveLength(8);
      await settle(2);
      await click(people.getByRole("button", { name: "Mais 32" }));
      expect(faces()).toHaveLength(40);
    });

  for (const phone of [false, true])
    test(`one of my Google Calendar, its name and place with no spaces${phone ? " (phone)" : ""}`, async () => {
      await go("agenda", { phone, day: 2 });
      const title = `Google${NO_SPACES}`;
      await click(within(screen().getByText(title).closest("li") as HTMLElement).getAllByRole("button")[0] as Element);
      const card = within(screen().getByRole("region", { name: title }));
      expect(card.getByText(`${NO_SPACES}${NO_SPACES}`)).toBeTruthy();
      expect(card.getByText("Google Meet")).toBeTruthy();
      expect(card.getByRole("link", { name: "Abrir no Google Calendar" })).toBeTruthy();
      expect(screen().getByRole("link", { name: "Reconectar o Google Calendar" })).toBeTruthy();
    });

  for (const phone of [false, true])
    test(`changing it: a no-space name, a link, 40 guests and Lodi entra${phone ? " (phone)" : ""}`, async () => {
      await go("agenda", { phone, day: 2 });
      await click(
        within(screen().getByText(NO_SPACES).closest("li") as HTMLElement).getAllByRole("button")[0] as Element,
      );
      const more = within(screen().getByRole("region", { name: NO_SPACES })).getByRole("button", {
        name: "Mais opções",
      });
      more.focus();
      await act(async () => fireEvent.keyDown(more, { key: "Enter" }));
      await settle(3);
      await click(screen().getByRole("menuitem", { name: "Editar" }));
      const form = within(screen().getByRole("dialog", { name: "Editar evento" }));
      expect((form.getByLabelText("Título") as HTMLInputElement).value).toBe(NO_SPACES);
      expect(form.getByRole("switch", { name: "Lodi entra" })).toBeTruthy();
      expect(form.getByRole("textbox", { name: "Local ou link, Google Meet" })).toBeTruthy();
    });

  test("on a phone: the month, the schedule and the week of three days", async () => {
    for (const view of ["agenda", "week", "month"] as const) {
      await go(view, { phone: true, day: 2 });
      expect(document.querySelector(".cal-page")?.getAttribute("data-compact")).toBe("true");
      cleanup();
      restore();
    }
  });
});
