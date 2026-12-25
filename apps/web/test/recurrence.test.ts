import { describe, expect, test } from "bun:test";
import type { ApiRule } from "@agenteschat/client";
import { loadStrings } from "@agenteschat/i18n/load";
import { LOCALES } from "@agenteschat/i18n/locale";
import { nextOccurrences, type RecurrenceRule } from "@agenteschat/ui";
import type { TFunction } from "i18next";
import { createI18n } from "@/i18n";
import {
  fromApiRule,
  recurrenceLabels,
  ruleSentence,
  scheduleSentence,
  toApiRule,
  upcomingLabels,
} from "@/lib/recurrence";

const i18n = createI18n("pt-BR");
const t = i18n.t.bind(i18n) as TFunction;
const SP = "America/Sao_Paulo";
const base: RecurrenceRule = { freq: "weekly", interval: 1, times: ["09:00"], timezone: SP, start: "2026-10-12" };
/** São Paulo local times of the next occurrences ("2026-10-14 09:00"). */
const local = (rule: RecurrenceRule, from = "2026-10-12T00:00:00-03:00", n = 3) =>
  nextOccurrences(rule, new Date(from), n).map((d) =>
    new Intl.DateTimeFormat("sv-SE", {
      timeZone: SP,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(d),
  );

describe("a schedule kept as a cron, in the reader's words", () => {
  const said = (cron: string) => scheduleSentence(t, "pt-BR", { cron, timezone: SP }, new Date(), false);
  test.each([
    ["* * * * *", "A cada minuto"],
    ["*/30 * * * *", "A cada 30 minutos"],
    ["15,45 * * * *", "A cada hora, nos minutos 15 e 45"],
    ["0 9-18 * * *", "A cada hora, 09:00 às 18:00"],
    ["0 8-19/2 * * *", "A cada 2 horas, 08:00 às 18:00"],
    ["*/15 9-18 * * 1,3", "A cada 15 minutos, seg e qua, 09:00 às 18:45"],
    // As an import writes a cadence that started at 03:07.
    ["7/15 * * * *", "A cada 15 minutos"],
    ["7 3/2 * * *", "A cada 2 horas, a partir das 03:07"],
    ["0 * * * 1,3", "A cada hora, seg e qua, a partir das 00:00"],
    ["30 9 * * *", "Todos os dias, às 09:30"],
    ["30 9 * * 1,3", "Toda semana, seg e qua, às 09:30"],
    // No words fit these: as typed, as code.
    ["*/10 */3 * * *", "`*/10 */3 * * *`"],
    ["15,45 9 * * *", "`15,45 9 * * *`"],
    ["15,45 9-18 1 * *", "`15,45 9-18 1 * *`"],
    ["0-30 * * * *", "`0-30 * * * *`"],
    // Nor these: a step that doesn't divide the hour or the day, or that runs once in it, isn't "every N".
    ...[
      "*/45 9-17 * * *",
      "50/15 * * * *",
      "*/90 * * * *",
      "0,30 */5 * * *",
      "0 5/5 * * *",
      "0 23/2 * * *",
      "0 9-10/5 * * *",
    ].map((cron) => [cron, `\`${cron}\``]),
    // Its own days, never today's.
    ["0 10 30 12 *", "Todo ano em 30 de dezembro, às 10:00"],
    ["0 9 1 1,7 *", "Todo ano em 1 de janeiro e 1 de julho, às 09:00"],
    ["0 9 1,15 * *", "Todo mês nos dias 1 e 15, às 09:00"],
    ["0 9 29 2 *", "Todo ano em 29 de fevereiro, às 09:00"],
    // A date that never comes has no words.
    ["0 9 30 2 *", "`0 9 30 2 *`"],
  ])("%s", (cron = "", words = "") => {
    expect(said(cron)).toBe(words);
  });

  test("with its zone's name in that language", () => {
    expect(scheduleSentence(t, "pt-BR", { cron: "15,45 * * * *", timezone: SP })).toBe(
      "A cada hora, nos minutos 15 e 45 (horário de Brasília)",
    );
  });
});

describe("next occurrences", () => {
  test("annual event previews include the year and all-day ones omit the midnight clock", () => {
    const labels = upcomingLabels(
      "pt-BR",
      { ...base, freq: "yearly", byWeekday: undefined },
      new Date("2026-01-01T00:00:00Z"),
      2,
      true,
    );
    expect(labels[0]).toContain("2026");
    expect(labels[1]).toContain("2027");
    expect(labels[0]).not.toContain(":");
  });

  test("every 2 weeks on Monday and Wednesday at 09:00", () => {
    expect(local({ ...base, interval: 2, byWeekday: ["MO", "WE"] }, undefined, 4)).toEqual([
      "2026-10-12 09:00",
      "2026-10-14 09:00",
      "2026-10-26 09:00",
      "2026-10-28 09:00",
    ]);
  });

  test("business days only, two times a day", () => {
    expect(
      local(
        { ...base, freq: "daily", byWeekday: ["MO", "TU", "WE", "TH", "FR"], times: ["18:00", "08:30"] },
        "2026-10-16T12:00:00-03:00",
      ),
    ).toEqual(["2026-10-16 18:00", "2026-10-19 08:30", "2026-10-19 18:00"]);
  });

  test("monthly: the 2nd Tuesday; the last business day; day 31 skips short months", () => {
    expect(local({ ...base, freq: "monthly", byWeekday: ["TU"], bySetPos: 2 }, undefined, 2)).toEqual([
      "2026-10-13 09:00",
      "2026-11-10 09:00",
    ]);
    expect(
      local({ ...base, freq: "monthly", byWeekday: ["MO", "TU", "WE", "TH", "FR"], bySetPos: -1 }, undefined, 2),
    ).toEqual(["2026-10-30 09:00", "2026-11-30 09:00"]);
    expect(local({ ...base, freq: "monthly", byMonthDay: [31], start: "2026-10-01" }, undefined, 2)).toEqual([
      "2026-10-31 09:00",
      "2026-12-31 09:00",
    ]);
  });

  test("until and count end the series; once is a single day", () => {
    expect(local({ ...base, freq: "daily", until: "2026-10-13" }, undefined, 5)).toEqual([
      "2026-10-12 09:00",
      "2026-10-13 09:00",
    ]);
    expect(local({ ...base, freq: "daily", count: 2 }, "2026-10-13T00:00:00-03:00", 5)).toEqual(["2026-10-13 09:00"]);
    expect(local({ ...base, freq: "once", start: "2026-10-20" }, undefined, 5)).toEqual(["2026-10-20 09:00"]);
  });

  test("every 6 hours from 06:00", () => {
    expect(local({ ...base, freq: "hourly", interval: 6, times: ["06:00"] }, "2026-10-12T07:00:00-03:00", 3)).toEqual([
      "2026-10-12 12:00",
      "2026-10-12 18:00",
      "2026-10-13 06:00",
    ]);
  });
});

describe("rule ⇄ sentence ⇄ API", () => {
  const now = new Date(2026, 9, 15);
  test("one weekly time reads as a sentence, keeping the zone and any end", () => {
    expect(ruleSentence(t, "pt-BR", base, now, false)).toBe("Toda segunda às 09:00");
    expect(ruleSentence(t, "pt-BR", { ...base, byWeekday: ["SA"], count: 4 }, now)).toBe(
      "Todo sábado às 09:00 (horário de Brasília), 4 vezes",
    );
    expect(ruleSentence(t, "pt-BR", { ...base, times: [] }, now, false)).toBe("Toda semana, seg");
    expect(ruleSentence(t, "pt-BR", { ...base, times: ["09:00", "16:30"] }, now, false)).toBe(
      "Toda semana, seg, às 09:00 e 16:30",
    );
  });

  test("the live sentence", () => {
    expect(ruleSentence(t, "pt-BR", { ...base, interval: 2, byWeekday: ["MO", "WE"], until: "2026-12-31" }, now)).toBe(
      "A cada 2 semanas, seg e qua, às 09:00 (horário de Brasília), até 31/12",
    );
    expect(
      ruleSentence(
        t,
        "pt-BR",
        { ...base, freq: "daily", byWeekday: ["MO", "TU", "WE", "TH", "FR"], times: ["18:00"] },
        now,
      ),
    ).toBe("De segunda a sexta, às 18:00 (horário de Brasília)");
    expect(ruleSentence(t, "pt-BR", { ...base, freq: "monthly", byWeekday: ["TU"], bySetPos: 2 }, now)).toBe(
      "Todo mês na 2ª terça-feira, às 09:00 (horário de Brasília)",
    );
    expect(ruleSentence(t, "pt-BR", { ...base, freq: "daily", count: 10 }, now)).toBe(
      "Todos os dias, às 09:00 (horário de Brasília), 10 vezes",
    );
  });

  test("its times in the reader's language's clock, as every other time on the screen", async () => {
    const en = createI18n("en");
    await en.changeLanguage("en");
    const te = en.t.bind(en) as TFunction;
    const monthly = { ...base, freq: "monthly" as const, byMonthDay: [1], times: ["08:00", "17:30"] };
    expect(ruleSentence(te, "en", monthly, now, false)).toBe("Every month on day 1, at 8:00\u00a0AM and 5:30\u00a0PM");
    expect(ruleSentence(te, "en", { ...base, freq: "hourly", interval: 6, times: ["06:00"] }, now, false)).toBe(
      "Every 6 hours, from 6:00\u00a0AM",
    );
    expect(ruleSentence(t, "pt-BR", monthly, now, false)).toBe("Todo mês no dia 1, às 08:00 e 17:30");
  });

  test("which of a weekday in the month, in English's ordinals: in the sentence and in the picker", async () => {
    const en = createI18n("en");
    await en.changeLanguage("en");
    const te = en.t.bind(en) as TFunction;
    const on = (bySetPos: number) =>
      ruleSentence(te, "en", { ...base, freq: "monthly", byWeekday: ["TU"], bySetPos }, now, false);
    expect([1, 2, 3, 4].map(on)).toEqual([
      "Every month on the 1st Tuesday, at 9:00\u00a0AM",
      "Every month on the 2nd Tuesday, at 9:00\u00a0AM",
      "Every month on the 3rd Tuesday, at 9:00\u00a0AM",
      "Every month on the 4th Tuesday, at 9:00\u00a0AM",
    ]);
    expect([1, 2, 3, 4, -1].map(recurrenceLabels(te, "en", base).nth)).toEqual(["1st", "2nd", "3rd", "4th", "last"]);
  });

  test("picker → API rule → picker gives the same rule (the rule is what's sent, never a phrase)", () => {
    const rules: RecurrenceRule[] = [
      { ...base, interval: 2, byWeekday: ["MO", "WE"] },
      { ...base, freq: "daily", byWeekday: ["MO", "TU", "WE", "TH", "FR"], times: ["08:30"] },
      { ...base, freq: "monthly", byMonthDay: [15] },
      { ...base, freq: "monthly", byWeekday: ["TU"], bySetPos: 2 },
      { ...base, freq: "daily", interval: 3 },
    ];
    for (const r of rules) expect(toApiRule(fromApiRule(toApiRule(r), base.start))).toEqual(toApiRule(r));
  });

  test("the API's positions (2TU, -1FR) and byMonth", () => {
    const nth = fromApiRule({ freq: "monthly", byWeekday: ["2TU"], times: ["09:00"], timezone: SP }, "2026-10-01");
    expect(nth).toMatchObject({ byWeekday: ["TU"], bySetPos: 2, start: "2026-10-01" });
    expect(toApiRule(nth).byWeekday).toEqual(["2TU"]);
    expect(toApiRule({ ...base, freq: "yearly", start: "2026-03-15" })).toMatchObject({
      byMonth: [3],
      byMonthDay: [15],
    });
  });

  test("a yearly rule with no start keeps its days through the form", () => {
    const yearly = (byMonth: number[], byMonthDay: number[]) =>
      fromApiRule({ freq: "yearly", byMonth, byMonthDay, times: ["10:00"], timezone: SP }, "2026-12-24");
    const one = yearly([12], [30]);
    expect(one.start).toBe("2026-12-30");
    expect(toApiRule({ ...one, times: ["11:00"] })).toMatchObject({ byMonth: [12], byMonthDay: [30] });
    expect(yearly([1], [5]).start).toBe("2027-01-05");
    expect(yearly([2], [29]).start).toBe("2028-02-29");
    const two = yearly([1, 7], [1]);
    expect(toApiRule({ ...two, times: ["11:00"] })).toMatchObject({ byMonth: [1, 7], byMonthDay: [1] });
    expect(local(two, "2026-12-24T00:00:00-03:00")).toEqual([
      "2027-01-01 10:00",
      "2027-07-01 10:00",
      "2028-01-01 10:00",
    ]);
  });

  test("a yearly rule on a day of the week is said, and saved, as that day", () => {
    const yearly = (days: Partial<ApiRule>) =>
      fromApiRule({ freq: "yearly", byMonth: [5], times: ["10:00"], timezone: SP, ...days }, "2026-12-24");
    const said = (days: Partial<ApiRule>) => ruleSentence(t, "pt-BR", yearly(days), now, false);
    const second = yearly({ byWeekday: ["2TU"] });
    expect(said({ byWeekday: ["2TU"] })).toBe("Todo ano em maio na 2ª terça-feira, às 10:00");
    expect(recurrenceLabels(t, "pt-BR", second).yearlyOn).toBe("Todo ano em maio na 2ª terça-feira");
    expect(local(second, "2026-12-24T00:00:00-03:00", 2)).toEqual(["2027-05-11 10:00", "2028-05-09 10:00"]);
    // Only its time changed in the form.
    const saved = toApiRule({ ...second, times: ["11:00"] });
    expect(saved).toMatchObject({ byMonth: [5], byWeekday: ["2TU"], times: ["11:00"] });
    expect(saved.byMonthDay).toBeUndefined();
    expect(said({ byWeekday: ["-1FR"], byMonth: [1, 7], interval: 2 })).toBe(
      "A cada 2 anos em janeiro e julho na última sexta-feira, às 10:00",
    );
    expect(said({ byWeekday: ["MO", "TU", "WE", "TH", "FR"], bySetPos: [-1], byMonth: [12] })).toBe(
      "Todo ano em dezembro no último dia útil, às 10:00",
    );
    expect(said({ byWeekday: ["TU", "TH"] })).toBe("Todo ano em maio, ter e qui, às 10:00");
    expect(said({ byWeekday: ["FR"], byMonthDay: [13] })).toBe("Todo ano em maio no dia 13, sex, às 10:00");
    expect(toApiRule(yearly({ byWeekday: ["TU", "TH"] }))).toMatchObject({ byMonth: [5], byWeekday: ["TU", "TH"] });
    // With no month it is its start's, as the server reads it.
    expect(yearly({ byMonth: undefined, byWeekday: ["1MO"], start: "2026-03-01" })).toMatchObject({ byMonth: [3] });
  });

  test("a yearly rule on a day of the week reads in every language, with its month and day", async () => {
    for (const { code } of LOCALES) {
      const other = createI18n(code);
      other.addResourceBundle(code, "translation", await loadStrings[code]());
      await other.changeLanguage(code);
      const to = other.t.bind(other) as TFunction;
      const rule: ApiRule = { freq: "yearly", byMonth: [5], byWeekday: ["2TU"], times: ["10:00"], timezone: SP };
      const words = ruleSentence(to, code, fromApiRule(rule, "2026-12-24"), now, false);
      expect(words).toContain(new Intl.DateTimeFormat(code, { month: "long" }).format(new Date(2026, 4, 1)));
      expect(words).toContain(to("recurrence.wd.TU.long"));
      expect(words).not.toContain("{{");
      expect(words).not.toContain("yearlyIn");
    }
  });

  test("a position as the server keeps it, a list: the last business day, and several", () => {
    const monthly = (days: Partial<ApiRule>) =>
      fromApiRule({ freq: "monthly", times: ["09:00"], timezone: SP, ...days }, "2026-10-01");
    const last = monthly({ byWeekday: ["MO", "TU", "WE", "TH", "FR"], bySetPos: [-1] });
    expect(ruleSentence(t, "pt-BR", last, now, false)).toBe("Todo mês no último dia útil, às 09:00");
    expect(last.bySetPos).toBe(-1);
    expect(toApiRule(last)).toMatchObject({ byWeekday: ["MO", "TU", "WE", "TH", "FR"], bySetPos: -1 });
    const two = monthly({ byWeekday: ["TU"], bySetPos: [1, 3] });
    expect(ruleSentence(t, "pt-BR", two, now, false)).toBe("Todo mês na 1ª e 3ª terça-feira, às 09:00");
    expect(toApiRule(two)).toMatchObject({ byWeekday: ["TU"], bySetPos: [1, 3] });
  });

  test("next occurrences are formatted in the rule's zone", () => {
    expect(upcomingLabels("pt-BR", { ...base, freq: "daily" }, new Date("2026-10-12T10:00:00-03:00"), 2)).toEqual([
      "ter, 13 out · 09:00",
      "qua, 14 out · 09:00",
    ]);
  });
});
