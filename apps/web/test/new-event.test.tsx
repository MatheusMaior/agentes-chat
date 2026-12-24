import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

/**
 * TODO(new-event): these tests made `bun test` abort (exit 134, core dumped)
 * in CI right after the calendar proposal test: the "Novo evento" dialog with
 * the new DatePicker / TimeSelect / ChipField, and the DatePicker and
 * TimeSelect interaction tests. They are skipped in the main suite; a
 * separate CI step runs this file alone with RUN_NEW_EVENT=1 and a 20 s
 * timeout, and a failure there fails CI. Bring them back into
 * planning.test.tsx and floating.test.tsx once the main suite runs them
 * without aborting.
 */

import { HOUR_PX, startOfWeek } from "@agenteschat/client/lib/calendar";
import { DatePicker, Field, TimeSelect } from "@agenteschat/ui";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { useState } from "react";
import { ADA_ID, createFakeApi, ENG_ID, type FakeState, LODI_ID, ORG_ID, seedState, withRightHand } from "./fake-api";
import { fakeVoiceCalls } from "./fakes/calls";
import { openMore, renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  // The view a person left is kept.
  localStorage.clear();
});

const body = () => within(document.body);
const click = (el: Element) => act(async () => fireEvent.click(el));
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));
const key = async (el: Element, k: string) => {
  await act(async () => {
    fireEvent.keyDown(el, { key: k });
    fireEvent.keyUp(el, { key: k });
  });
  await act(() => new Promise((r) => setTimeout(r, 0)));
};
const go = async (path: string, api = createFakeApi(seedState())) => {
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api });
  await settle(8);
  return { ...r, api };
};

describe("DatePicker (interaction)", () => {
  function Harness({ initial = "2026-10-14" }: { initial?: string }) {
    const [value, setValue] = useState<string | null>(initial);
    return (
      <>
        <Field label="Dia" id="day">
          <DatePicker
            value={value}
            onChange={setValue}
            locale="pt-BR"
            labels={{ previousMonth: "Mês anterior", nextMonth: "Próximo mês", choose: "Escolher data" }}
          />
        </Field>
        <output>{value}</output>
      </>
    );
  }
  const full = (y: number, m: number, d: number) =>
    new Intl.DateTimeFormat("pt-BR", { dateStyle: "full" }).format(new Date(y, m - 1, d));

  test.skipIf(!process.env.RUN_NEW_EVENT)(
    "a button with our month grid in a popover, never a native date input",
    async () => {
      const { container } = render(<Harness />);
      expect(container.querySelector('input[type="date"]')).toBeNull();
      const trigger = body().getByRole("button", { name: "Dia" });
      expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
      await click(trigger);
      const pop = body().getByRole("dialog", { name: "Escolher data" });
      expect(pop.textContent).toContain("outubro de 2026");
      expect(
        within(pop)
          .getByRole("button", { name: full(2026, 10, 14) })
          .getAttribute("aria-pressed"),
      ).toBe("true");
      await click(within(pop).getByRole("button", { name: "Próximo mês" }));
      expect(pop.textContent).toContain("novembro de 2026");
      await click(within(pop).getByRole("button", { name: full(2026, 11, 3) }));
      expect(document.querySelector("output")?.textContent).toBe("2026-11-03");
      expect(body().queryByRole("dialog", { name: "Escolher data" })).toBeNull();
    },
    10_000,
  );

  test.skipIf(!process.env.RUN_NEW_EVENT)(
    "keyboard: arrows move by day and week, PageDown by month, Enter picks",
    async () => {
      render(<Harness />);
      await click(body().getByRole("button", { name: "Dia" }));
      await act(() => new Promise((r) => setTimeout(r, 0)));
      // happy-dom doesn't move focus inside the popover reliably; follow the roving tabindex instead
      // (the active day is the one with tabindex="0", and it's where the keys go).
      const active = () => {
        const el = document.querySelector<HTMLElement>('[data-day][tabindex="0"]');
        if (!el) throw new Error("no active day in the grid");
        return el;
      };
      expect(active().getAttribute("data-day")).toBe("2026-10-14");
      await key(active(), "ArrowRight");
      expect(active().getAttribute("data-day")).toBe("2026-10-15");
      await key(active(), "ArrowDown");
      expect(active().getAttribute("data-day")).toBe("2026-10-22");
      await key(active(), "PageDown");
      expect(active().getAttribute("data-day")).toBe("2026-11-22");
      await key(active(), "Home");
      expect(active().getAttribute("data-day")).toBe("2026-11-16");
      await key(active(), "Enter");
      expect(document.querySelector("output")?.textContent).toBe("2026-11-16");
    },
    10_000,
  );
});

describe("TimeSelect (interaction)", () => {
  test.skipIf(!process.env.RUN_NEW_EVENT)(
    "a combobox: type and Enter, or pick a 15-minute step from our list",
    async () => {
      function Harness() {
        const [value, setValue] = useState("10:00");
        return (
          <>
            <Field label="Início" id="start">
              <TimeSelect value={value} onChange={setValue} />
            </Field>
            <output>{value}</output>
          </>
        );
      }
      const { container } = render(<Harness />);
      expect(container.querySelector('input[type="time"]')).toBeNull();
      const box = body().getByRole("combobox", { name: "Início" });
      await act(async () => fireEvent.change(box, { target: { value: "1415" } }));
      await key(box, "Enter");
      expect(document.querySelector("output")?.textContent).toBe("14:15");
      await click(box);
      const list = body().getByRole("listbox");
      expect(within(list).getAllByRole("option")).toHaveLength(96);
      // Open: the next step after the current value.
      await key(box, "ArrowDown");
      expect(box.getAttribute("aria-activedescendant")).toBeTruthy();
      await key(box, "Enter");
      expect(document.querySelector("output")?.textContent).toBe("14:30");
      await click(box);
      await click(within(body().getByRole("listbox")).getByRole("option", { name: "08:45" }));
      expect(document.querySelector("output")?.textContent).toBe("08:45");
    },
    10_000,
  );
});

const ME = { type: "person", id: "u-walter" };
const form = (name = "Novo evento") => within(screen().getByRole("dialog", { name }));
/** The days, times and repeat, folded under the words that say them. */
const openWhen = async (dialog: ReturnType<typeof form>) => {
  await click(dialog.getByRole("button", { expanded: false, name: /\d\d:\d\d às \d\d:\d\d/ }));
  await settle(2);
};
const create = async (state: FakeState = seedState()) => {
  await go("calendar", createFakeApi(state));
  await click(screen().getByRole("button", { name: "Criar" }));
  await settle(4);
  return { dialog: form(), state };
};
const created = (state: FakeState) =>
  state.calls.find((c) => c.method === "calendar.create")?.args.at(-1) as Record<string, unknown>;

describe("Calendário > Novo evento", () => {
  test.skipIf(!process.env.RUN_NEW_EVENT)(
    "a name and Salvar are enough; when it is unfolds under its own words",
    async () => {
      const { dialog, state } = await create();
      expect(document.activeElement).toBe(dialog.getByLabelText("Título"));
      const save = () => dialog.getByRole("button", { name: "Salvar" }) as HTMLButtonElement;
      expect(save().disabled).toBe(true);
      await type(dialog.getByLabelText("Título"), "Planejamento da sprint");
      expect(save().disabled).toBe(false);

      expect(dialog.queryByRole("combobox", { name: "Fim" })).toBeNull();
      await openWhen(dialog);
      expect(document.querySelector('input[type="time"], input[type="date"], select')).toBeNull();
      const setTime = async (name: string, value: string) => {
        const box = dialog.getByRole("combobox", { name });
        await type(box, value);
        await key(box, "Enter");
      };
      await setTime("Início", "1400");
      await setTime("Fim", "9");
      expect(dialog.getByText("O fim precisa ser depois do início.")).toBeTruthy();
      expect(save().disabled).toBe(true);
      await setTime("Fim", "15h");
      const tuesday = new Date(startOfWeek(new Date()).getTime() + 86_400_000 + 3_600_000);
      const dayName = new Intl.DateTimeFormat("pt-BR", { dateStyle: "full" }).format(tuesday);
      await click(dialog.getByRole("button", { name: "Data de início" }));
      const picker = screen().getByRole("dialog", { name: "Escolher data" });
      await click(within(picker).getByRole("button", { name: dayName }));
      await settle(2);
      expect(picker.isConnected).toBe(false);

      // Guests stay compact until someone searches. Enter picks a match without submitting the form.
      const guests = dialog.getByRole("combobox", { name: "Participantes" });
      expect(body().queryByRole("listbox", { name: "Buscar pessoas e agentes" })).toBeNull();
      await type(guests, "Ada");
      expect(body().getByRole("option", { name: /Ada/ })).toBeTruthy();
      await key(guests, "Enter");
      await key(guests, "Escape");
      expect(dialog.getByRole("button", { name: "Remover Ada" })).toBeTruthy();
      await click(save());
      await settle(5);
      expect(screen().queryByRole("dialog", { name: "Novo evento" })).toBeNull();
      const [y, m, d] = [tuesday.getFullYear(), tuesday.getMonth(), tuesday.getDate()];
      expect(created(state)).toMatchObject({
        title: "Planejamento da sprint",
        start: new Date(y, m, d, 14).toISOString(),
        end: new Date(y, m, d, 15).toISOString(),
        participants: [ME, { type: "agent", id: ADA_ID }],
      });
    },
    20_000,
  );

  test.skipIf(!process.env.RUN_NEW_EVENT)(
    "held as a call in a channel, or by a pasted meeting link Lodi is sent to",
    async () => {
      const state = seedState();
      withRightHand(state);
      state.voiceCalls = fakeVoiceCalls({ meetings: {} });
      const { dialog } = await create(state);
      await type(dialog.getByLabelText("Título"), "Com o cliente");
      await click(dialog.getByRole("combobox", { name: "Chamada em um canal" }));
      await click(body().getByRole("option", { name: /^eng/ }));
      expect(dialog.getByText("Chamada em #eng")).toBeTruthy();
      expect(dialog.queryByLabelText("Local ou link")).toBeNull();
      expect(dialog.queryByRole("switch", { name: "Lodi entra" })).toBeNull();
      await click(dialog.getByRole("button", { name: "Tirar a chamada" }));

      await type(dialog.getByLabelText("Local ou link"), "https://meet.google.com/abc-defg-hij");
      await settle(3);
      expect(dialog.getByLabelText("Local ou link, Google Meet")).toBeTruthy();
      expect(dialog.queryByRole("combobox", { name: "Chamada em um canal" })).toBeNull();
      await click(dialog.getByRole("switch", { name: "Lodi entra" }));
      await click(dialog.getByRole("button", { name: "Salvar" }));
      await settle(5);
      expect(created(state)).toMatchObject({
        location: "https://meet.google.com/abc-defg-hij",
        participants: [ME, { type: "agent", id: LODI_ID }],
      });
      expect(created(state).call).toBeFalsy();
    },
    20_000,
  );

  test.skipIf(!process.env.RUN_NEW_EVENT)(
    "a call picked is saved as one, in its channel",
    async () => {
      const state = seedState();
      state.voiceCalls = fakeVoiceCalls();
      const { dialog } = await create(state);
      await type(dialog.getByLabelText("Título"), "Daily");
      await click(dialog.getByRole("combobox", { name: "Chamada em um canal" }));
      await click(body().getByRole("option", { name: /^eng/ }));
      await click(dialog.getByRole("button", { name: "Salvar" }));
      await settle(5);
      expect(created(state)).toMatchObject({ call: true, channelId: ENG_ID });
    },
    20_000,
  );

  test.skipIf(!process.env.RUN_NEW_EVENT)(
    "a server without calls: a place or a link, and neither a call nor Lodi to offer",
    async () => {
      const { dialog } = await create();
      expect(dialog.queryByRole("combobox", { name: "Chamada em um canal" })).toBeNull();
      await type(dialog.getByLabelText("Local ou link"), "https://meet.google.com/abc-defg-hij");
      await settle(3);
      expect(dialog.queryByRole("switch")).toBeNull();
    },
    20_000,
  );
});

describe("Calendário > Editar evento", () => {
  const edit = async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const event = await api.calendar.create(ORG_ID, {
      title: "Conferência de entregas",
      start: "2026-12-01T12:30:00Z",
      end: "2026-12-01T13:00:00Z",
      timezone: "America/Sao_Paulo",
      recurrence: "none",
      rule: { freq: "daily", times: ["09:30"], timezone: "America/Sao_Paulo", start: "2026-12-01" },
      participants: [
        { type: "person", id: "u-walter" },
        { type: "agent", id: ADA_ID },
      ],
    });
    await go("calendar?day=2026-12-15", api);
    await click((await screen().findAllByText("Conferência de entregas"))[0] as HTMLElement);
    await settle(2);
    const menu = await openMore(screen().getByRole("region", { name: "Conferência de entregas" }));
    await click(menu.getByRole("menuitem", { name: "Editar" }));
    await settle(3);
    return { dialog: form("Editar evento"), state, event };
  };

  test.skipIf(!process.env.RUN_NEW_EVENT)(
    "custom rules are staged, can be cancelled, and cannot be applied to a detached occurrence",
    async () => {
      const { dialog, state, event } = await edit();
      await openWhen(dialog);
      const repeat = () => dialog.getByRole("button", { name: /^Repetição,/ });
      expect(repeat().textContent).toContain("Todos os dias");
      expect(dialog.queryByLabelText("Intervalo")).toBeNull();
      const customize = async () => {
        await key(repeat(), "Enter");
        await settle(2);
        expect(body().getByRole("menuitemradio", { name: "Todos os dias" }).getAttribute("aria-checked")).toBe("true");
        await click(body().getByRole("menuitem", { name: "Repetição personalizada" }));
        await settle(3);
        const custom = within(body().getByRole("dialog", { name: "Repetição personalizada" }));
        expect(custom.queryByRole("button", { name: "Começa em" })).toBeNull();
        expect(custom.queryByLabelText("Fuso horário")).toBeNull();
        await click(custom.getByRole("radio", { name: "Semanal" }));
        await type(custom.getByLabelText("Intervalo"), "2");
        return custom;
      };
      const first = await customize();
      await click(first.getByRole("button", { name: "Cancelar" }));
      await settle(3);
      expect(repeat().textContent).toContain("Todos os dias");
      const second = await customize();
      await click(second.getByRole("radio", { name: "Após" }));
      await click(second.getByRole("button", { name: "Aplicar repetição" }));
      await settle(3);
      expect(repeat().textContent).toContain("A cada 2 semanas");
      await click(dialog.getByRole("button", { name: "Salvar" }));
      await settle(2);
      const scope = within(body().getByRole("dialog", { name: "Alterar evento recorrente" }));
      expect(scope.queryByRole("button", { name: "Só este" })).toBeNull();
      await click(scope.getByRole("button", { name: "Este e os próximos" }));
      await settle(5);
      expect(state.calls.find((c) => c.method === "calendar.update")?.args).toEqual([
        event.id,
        { rule: expect.objectContaining({ freq: "weekly", interval: 2, byWeekday: ["TU"], count: 10 }) },
        { scope: "following", occurrenceStart: "2026-12-15T12:30:00.000Z" },
      ]);
    },
    20_000,
  );

  test.skipIf(!process.env.RUN_NEW_EVENT)(
    "revealing optional fields and removing a guest edits just this occurrence without moving it",
    async () => {
      const { dialog, state, event } = await edit();
      expect(dialog.queryByLabelText("Descrição")).toBeNull();
      await type(dialog.getByLabelText("Local ou link"), "Sala 1");
      await click(dialog.getByRole("button", { name: "Adicionar descrição" }));
      expect(document.activeElement).toBe(dialog.getByLabelText("Descrição"));
      await type(dialog.getByLabelText("Descrição"), "Conferir o cronograma");
      await click(dialog.getByRole("button", { name: "Remover Ada" }));
      await click(dialog.getByRole("button", { name: "Salvar" }));
      await settle(2);
      await click(body().getByRole("button", { name: "Só este" }));
      await settle(5);
      expect(state.calls.find((c) => c.method === "calendar.update")?.args).toEqual([
        event.id,
        {
          location: "Sala 1",
          description: "Conferir o cronograma",
          participants: [{ type: "person", id: "u-walter" }],
        },
        { scope: "this", occurrenceStart: "2026-12-15T12:30:00.000Z" },
      ]);
    },
    20_000,
  );
});

describe("RecurrencePicker (interaction)", () => {
  test.skipIf(!process.env.RUN_NEW_EVENT)(
    "tabs, weekday chips and the end: the rule and the sentence follow",
    async () => {
      const { RecurrencePicker } = await import("@agenteschat/ui");
      const { createI18n } = await import("@/i18n");
      const { recurrenceLabels, ruleSentence } = await import("@/lib/recurrence");
      const i18n = createI18n("pt-BR");
      const t = i18n.t.bind(i18n) as unknown as Parameters<typeof ruleSentence>[0];
      type Rule = Parameters<typeof ruleSentence>[2];
      let selected: Rule = {
        freq: "weekly",
        interval: 1,
        byWeekday: ["MO"],
        times: ["09:00"],
        timezone: "America/Sao_Paulo",
        start: "2026-10-12",
      };
      function Harness() {
        const [rule, setRule] = useState<Rule>(selected);
        return (
          <RecurrencePicker
            value={rule}
            onChange={(next) => {
              selected = next;
              setRule(next);
            }}
            labels={recurrenceLabels(t, "pt-BR", rule)}
            locale="pt-BR"
            summary={ruleSentence(t, "pt-BR", rule, new Date(2026, 9, 15))}
          />
        );
      }
      render(<Harness />);
      await click(body().getByRole("button", { name: "quarta-feira" }));
      expect(selected.byWeekday).toEqual(["MO", "WE"]);
      await type(body().getByLabelText("Intervalo"), "2");
      expect(document.querySelector(".ac-recur__summary")?.textContent).toBe(
        "A cada 2 semanas, seg e qua, às 09:00 (horário de Brasília)",
      );
      await click(body().getByRole("radio", { name: "Diária" }));
      expect(selected.freq).toBe("daily");
      await click(body().getByRole("checkbox", { name: "Só dias úteis" }));
      expect(selected.byWeekday).toEqual(["MO", "TU", "WE", "TH", "FR"]);
      await click(body().getByRole("radio", { name: "Após" }));
      expect(selected.count).toBe(10);
    },
    10_000,
  );
});

describe("Calendário > arrastar para criar", () => {
  test.skipIf(!process.env.RUN_NEW_EVENT)(
    "a drag on an empty column opens Novo evento with that slot",
    async () => {
      await go("calendar?view=week");
      const clock = (hour: number) => ({ clientX: 5, clientY: hour * HOUR_PX });
      const col = document.querySelector(".cal-week__now")?.parentElement as HTMLElement;
      await act(async () => fireEvent.pointerDown(col, { ...clock(14), button: 0 }));
      await act(async () => fireEvent.pointerMove(window, clock(15)));
      await act(async () => fireEvent.pointerUp(window, clock(15)));
      await settle(3);
      expect(form().getByRole("button", { name: /^Hoje, 14:00 às 15:00/ })).toBeTruthy();
    },
    20_000,
  );
});
