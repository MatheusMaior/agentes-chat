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

import { toYmd } from "@agenteschat/client/lib/format";
import { DatePicker, Field, TimeSelect } from "@agenteschat/ui";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { useState } from "react";
import { mondayOf } from "@/pages/CalendarPage";
import { ADA_ID, createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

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

describe("Calendário > Novo evento", () => {
  test.skipIf(!process.env.RUN_NEW_EVENT)(
    "week navigation and Novo evento",
    async () => {
      await go("calendar");
      await click(screen().getByRole("radio", { name: "Semana" }));
      await settle(4);
      const label = () => document.querySelector(".cal-period")?.textContent;
      // The week grid only: Próximos lists this week's daily until it ends, whatever week is shown.
      const daily = () =>
        within(screen().getByRole("region", { name: "Grade do calendário" })).queryByRole("button", {
          name: /^Daily de produto/,
        });
      const now = label();
      expect(daily()).not.toBeNull();
      await click(screen().getByRole("button", { name: "Próxima semana" }));
      await settle(4);
      expect(label()).not.toBe(now);
      expect(daily()).toBeNull();
      await click(screen().getByRole("button", { name: "Hoje" }));
      await settle(4);
      expect(label()).toBe(now);

      await key(screen().getByRole("button", { name: "Criar" }), "Enter");
      await settle(3);
      await click(screen().getByRole("menuitem", { name: /Novo evento/ }));
      await settle(4);
      const dialog = screen().getByRole("dialog", { name: "Novo evento" });
      await type(within(dialog).getByLabelText("Título"), "Planejamento da sprint");
      // Our time select: type and confirm with Enter (no native time input).
      const setTime = async (name: string, value: string) => {
        const box = within(dialog).getByRole("combobox", { name });
        await type(box, value);
        await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
      };
      expect(dialog.querySelector('input[type="time"], input[type="date"], select')).toBeNull();
      await setTime("Fim", "9");
      expect((within(dialog).getByRole("combobox", { name: "Fim" }) as HTMLInputElement).value).toBe("09:00");
      expect(dialog.textContent).toContain("O fim precisa ser depois do início.");
      expect(within(dialog).getByRole("button", { name: "Criar evento" }).hasAttribute("disabled")).toBe(true);
      await setTime("Início", "1400");
      await setTime("Fim", "15h");
      // Our date picker: a month grid in a popover.
      const tuesday = new Date(mondayOf(new Date()).getTime() + 86_400_000 + 3_600_000);
      const dayName = new Intl.DateTimeFormat("pt-BR", { dateStyle: "full" }).format(tuesday);
      await click(within(dialog).getByRole("button", { name: "Data de início" }));
      const picker = screen().getByRole("dialog", { name: "Escolher data" });
      await click(within(picker).getByRole("button", { name: dayName }));
      await settle(2);
      expect(picker.isConnected).toBe(false);
      // Participants: the label alone, no ⓘ explaining what agents do with an event.
      expect(within(dialog).queryByRole("button", { name: "Sobre Participantes" })).toBeNull();
      // Guests stay compact until someone searches. Enter picks a match without submitting the form.
      const guests = within(dialog).getByRole("combobox", { name: "Participantes" });
      expect(body().queryByRole("listbox", { name: "Buscar pessoas e agentes" })).toBeNull();
      await type(guests, "Ada");
      expect(body().getByRole("option", { name: /Ada/ })).toBeTruthy();
      await key(guests, "Enter");
      await key(guests, "Escape");
      expect(within(dialog).getByRole("button", { name: "Remover Ada" })).toBeTruthy();
      await click(within(dialog).getByRole("button", { name: "Criar evento" }));
      await settle(5);
      const col = document.querySelector(`[data-day="${toYmd(tuesday)}"]`) as HTMLElement;
      expect(within(col).getByRole("button", { name: "Planejamento da sprint, 14:00–15:00" })).toBeTruthy();
      // A hang (focus or render loop) fails fast instead of taking the run down.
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
    await go("calendar?day=2026-12-15&view=day&zone=America%2FSao_Paulo", api);
    await click(screen().getByRole("button", { name: "Conferência de entregas, 09:30–10:00" }));
    await settle(2);
    await click(body().getByRole("button", { name: "Editar" }));
    await settle(3);
    const dialog = within(body().getByRole("dialog", { name: "Editar evento" }));
    return { dialog, state, event };
  };

  test.skipIf(!process.env.RUN_NEW_EVENT)(
    "custom rules are staged, can be cancelled, and cannot be applied to a detached occurrence",
    async () => {
      const { dialog, state, event } = await edit();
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
      await click(dialog.getByRole("button", { name: "Adicionar local ou link" }));
      expect(document.activeElement).toBe(dialog.getByLabelText("Local ou link"));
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
      await click(body().getByRole("radio", { name: "Só dias úteis" }));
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
      const col = document.querySelector(`[data-day="${toYmd(new Date())}"]`) as HTMLElement;
      await act(async () => fireEvent.pointerDown(col, { clientX: 5, clientY: 14 * 44, button: 0 }));
      await act(async () => fireEvent.pointerMove(window, { clientX: 5, clientY: 15 * 44 }));
      await act(async () => fireEvent.pointerUp(window, { clientX: 5, clientY: 15 * 44 }));
      await settle(3);
      const dialog = screen().getByRole("dialog", { name: "Novo evento" });
      expect((within(dialog).getByRole("combobox", { name: "Início" }) as HTMLInputElement).value).toBe("14:00");
      expect((within(dialog).getByRole("combobox", { name: "Fim" }) as HTMLInputElement).value).toBe("15:00");
    },
    20_000,
  );
});
