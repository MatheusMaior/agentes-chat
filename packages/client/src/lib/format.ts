import { clockHour, dayMonthOrder, formatMoneyUsd, uses12h } from "@agenteschat/i18n/format";
import { type AppLocale, appLocale } from "@agenteschat/i18n/locale";
import type { TFunction } from "i18next";

export { clockHour, uses12h };

/**
 * Machine numbers, precise and spelled out (design README: "sonnet 5.5 ·
 * 1.240 tokens · US$ 0,004"). Locale-aware; pt-BR uses "," for decimals.
 */

/**
 * Intl's formatters, made once per language and options: making one costs far more than using it, and these run for
 * every row drawn. One that can't be made throws, as `new` does, and isn't kept. A date's formatter without its own
 * `timeZone` is kept per the device's offset now, so a phone that changed zones formats in the new one.
 */
const formatters = new Map<string, Intl.DateTimeFormat | Intl.NumberFormat>();

function made<T extends Intl.DateTimeFormat | Intl.NumberFormat>(key: string, make: () => T): T {
  const found = formatters.get(key) as T | undefined;
  if (found) return found;
  const fresh = make();
  formatters.set(key, fresh);
  return fresh;
}

/** `new Intl.DateTimeFormat(locale, options)`, kept (see `formatters`). */
export const dateFormat = (locale: string | undefined, options: Intl.DateTimeFormatOptions = {}) =>
  made(
    `d|${locale}|${options.timeZone ? "" : new Date().getTimezoneOffset()}|${JSON.stringify(options)}`,
    () => new Intl.DateTimeFormat(locale, options),
  );

/** `new Intl.NumberFormat(locale, options)`, kept (see `formatters`). */
export const numberFormat = (locale: string, options: Intl.NumberFormatOptions = {}) =>
  made(`n|${locale}|${JSON.stringify(options)}`, () => new Intl.NumberFormat(locale, options));

/**
 * Dollars as the language writes them ("$0.42", "US$ 0,42", "0,42 $"), with more decimals for tiny amounts (a few
 * Jev decisions' 0.0003); a spend too small for 4 decimals reads "<$0.0001", like formatPercent's "<1%", never zero.
 */
export function formatUsd(locale: string, value: number) {
  if (value > 0 && value < 0.00005) return `<${formatMoneyUsd(locale, 0.0001)}`;
  return formatMoneyUsd(locale, value);
}

/** "$10", "US$ 12,50": a budget's dollars, whole amounts without cents, as the language writes them. */
export const formatBudgetUsd = (locale: string, n: number) =>
  numberFormat(locale, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(n);

/** "$" or "US$": the dollar's sign as the language writes it, for an amount field's prefix beside amounts in it. */
export function usdSign(locale: string) {
  const dollars = numberFormat(locale, { style: "currency", currency: "USD" });
  const sign = dollars.formatToParts?.(0).find((p) => p.type === "currency")?.value;
  // Some phones have NumberFormat without formatToParts. Whole budgets have no decimal separator.
  return sign || formatBudgetUsd(locale, 0).replace(/[\p{Nd}\p{Cf}\s]/gu, "") || "US$";
}

/** Budget use: "37,5%", "12%", "<1%" (members never see money, only this). */
export function formatPercent(locale: string, value: number) {
  const fmt = (v: number, digits: number) =>
    numberFormat(locale, { style: "percent", maximumFractionDigits: digits }).format(v / 100);
  if (value > 0 && value < 1) return `<${fmt(1, 0)}`;
  return fmt(value, value < 10 ? 1 : 0);
}

/** A share (0.05 is 5%) where small ones matter: one decimal, two under 1% ("4.3%", "0.06%"). */
export const formatShare = (locale: string, share: number) =>
  numberFormat(locale, { style: "percent", maximumFractionDigits: share < 0.01 ? 2 : 1 }).format(share);

/** "1.240" */
export const formatInt = (locale: string, value: number) => numberFormat(locale).format(Math.round(value));

/** "0,042" / "0.0001": a price of a fraction of a cent, in the locale's decimal sign. */
export const formatDecimal = (locale: string, value: number) =>
  numberFormat(locale, { maximumFractionDigits: 4 }).format(value);

/** "3,1 mi" / "12 mil" / "940" */
export function formatTokensShort(t: TFunction, locale: string, value: number) {
  const fmt = (v: number) => numberFormat(locale, { maximumFractionDigits: 1 }).format(v);
  if (value >= 1_000_000_000) return t("format.tokensBillions", { value: fmt(value / 1_000_000_000) });
  if (value >= 1_000_000) return t("format.tokensMillions", { value: fmt(value / 1_000_000) });
  if (value >= 10_000) return t("format.tokensThousands", { value: fmt(value / 1_000) });
  return formatInt(locale, value);
}

/** The options that put a time in `timeZone`, or none for this device's clock. */
const inZone = (timeZone?: string) => (timeZone ? { timeZone } : {});

/** "10:42", "8:39 PM", on this device's clock or in `timeZone`. */
export const formatTime = (locale: string, iso: string, timeZone?: string) =>
  dateFormat(locale, { hour: clockHour(locale), minute: "2-digit", ...inZone(timeZone) }).format(new Date(iso));

/** A wall-clock "HH:MM" (a routine's time, in its own zone) as the language writes a time: "8:00 AM", "08:00". */
export function formatWallTime(locale: string, hhmm: string) {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  return dateFormat(locale, { hour: clockHour(locale), minute: "2-digit", timeZone: "UTC" }).format(
    Date.UTC(2000, 0, 1, h, m),
  );
}

/** "14:05" today, "24 out 14:05" another day (a pause's end, when a computer went offline). */
export const clockAt = (locale: string, iso: string, now = new Date()) =>
  daysBetween(iso, now) === 0 ? formatTime(locale, iso) : `${formatShortDate(locale, iso)} ${formatTime(locale, iso)}`;

/**
 * "12 out", "Oct 12", "10月12日", with the year when asked ("12 out 2025", "Oct 12, 2025"): each language's own order,
 * the short month without its period and without the "de" Portuguese and Spanish put around it. Read from the whole
 * date: Hermes on iOS cuts `formatToParts` at every space, which left "31 de dez." there.
 */
export const formatShortDate = (locale: string, iso: string, year = false, timeZone?: string) =>
  dateFormat(locale, { day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}), ...inZone(timeZone) })
    .format(new Date(iso))
    .replace(/([^\d\s]{2})\./, "$1")
    .replace(/ de /g, " ");

/**
 * When a conversation last moved, as a list of conversations says it (the phone's home and the web's sidebar): the
 * clock today, "Ontem", the short weekday this week ("seg"), then the date ("12 out", with the year another year).
 */
export function listTime(t: TFunction, locale: string, iso: string, now = new Date()) {
  const days = daysBetween(iso, now);
  if (days <= 0) return formatTime(locale, iso);
  if (days === 1) return t("common.yesterday");
  if (days < 7) return dateFormat(locale, { weekday: "short" }).format(new Date(iso)).replace(/\.$/, "");
  return formatShortDate(locale, iso, new Date(iso).getFullYear() !== now.getFullYear());
}

/** "outubro" */
export const formatMonth = (locale: string, date: Date) => dateFormat(locale, { month: "long" }).format(date);

/** "março de 2026" */
export const formatMonthYear = (locale: string, iso: string) =>
  dateFormat(locale, { month: "long", year: "numeric" }).format(new Date(iso));

/** The start of `d`'s day, on this device's clock or as a date in `timeZone`. */
function startOfDay(d: Date, timeZone?: string) {
  if (!timeZone) return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const part = (type: string) =>
    Number(
      dateFormat("en-US", { year: "numeric", month: "numeric", day: "numeric", timeZone })
        .formatToParts(d)
        .find((p) => p.type === type)?.value,
    );
  return Date.UTC(part("year"), part("month") - 1, part("day"));
}

/** Calendar distance in days (0 = today, 1 = yesterday), on this device's clock or in `timeZone`. */
export const daysBetween = (iso: string, now: Date, timeZone?: string) =>
  Math.round((startOfDay(now, timeZone) - startOfDay(new Date(iso), timeZone)) / 86_400_000);

/** A line's first letter in upper case, by the language's rules (Turkish "i" → "İ"). */
export const capitalize = (s: string, locale?: string) => s.charAt(0).toLocaleUpperCase(locale) + s.slice(1);

/**
 * One fact of a line of facts kept whole ("há 40 min", "245 kB", "#eng ops"): its spaces don't break, so a narrow line
 * breaks between facts, never inside one.
 */
export const keepWhole = (fact: string) => fact.replace(/ /g, "\u00a0");

/** A row's id as the server writes it (a UUID): a value that means nothing to a person. */
export const isUuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

/** A rename's typed name, trimmed, when it is one to save: not empty and not the name it has. Else null. */
export const newName = (typed: string, current: string | null | undefined) => {
  const name = typed.trim();
  return name && name !== (current ?? "").trim() ? name : null;
};

/** Words written with `<code>` tags, as plain text where the tags can't be drawn. */
export const stripCodeTags = (words: string) => words.replace(/<\/?code>/g, "");

/** A sentence's rest standing on its own line: "não conseguiu atualizar…" → "Não conseguiu atualizar…". */
export const upperFirst = (s: string, locale?: string) => (s ? s.charAt(0).toLocaleUpperCase(locale) + s.slice(1) : s);

/** Whether a word has a capital after its first letter, as a name like "iPhone" or "macOS" does. */
const mixedCase = (word: string) => [...word.slice(1)].some((ch) => ch !== ch.toLocaleLowerCase());

/** Whether a word is a path or a file's name ("src/auth", "acme/shop", "refresh.ts"): written as it is, never retold. */
const pathLike = (word: string) => word.includes("/") || /\.\w+$/.test(word);

/**
 * A header's words as a title: a first letter in lower case becomes a capital (a long date over its day's rows, which
 * some languages write in lower case), unless the first word already mixes cases or is a path.
 */
export const headerCase = (words: string) => {
  const first = words.split(/\s/, 1)[0] ?? "";
  return mixedCase(first) || pathLike(first) ? words : upperFirst(words);
};

/**
 * A sentence's first letter in lower case, to follow a "·" ("Trabalhando · preencheu um campo"). German keeps it: its
 * nouns are capitalized, so only a translator knows a lowercase form there. A name ("GitHub", "PDF") stays as it is.
 */
export const lowerFirst = (s: string, locale?: string) =>
  !s || locale?.startsWith("de") || /^\p{Lu}\p{L}*\p{Lu}/u.test(s)
    ? s
    : s.charAt(0).toLocaleLowerCase(locale) + s.slice(1);

/** "Segunda-feira" */
export const formatWeekday = (locale: string, iso: string) =>
  capitalize(dateFormat(locale, { weekday: "long" }).format(new Date(iso)));

/** A moment in the days ahead, by its weekday and time ("Friday 9:00 PM"). */
export const formatWeekdayTime = (locale: string, iso: string) =>
  dateFormat(locale, { weekday: "long", hour: clockHour(locale), minute: "2-digit" }).format(new Date(iso));

/** Day divider label: "Hoje", "Ontem", a weekday within the week ("Segunda-feira"), "12 out", "12 out 2025". */
export function dayLabel(t: TFunction, locale: string, iso: string, now = new Date()) {
  const days = daysBetween(iso, now);
  if (days === 0) return t("common.today");
  if (days === 1) return t("common.yesterday");
  if (days > 1 && days < 7) return formatWeekday(locale, iso);
  return formatShortDate(locale, iso, new Date(iso).getFullYear() !== now.getFullYear());
}

/** A moment past, its day and its time: "Today · 9:50 PM", "12 out · 21:50". */
export const dayAndTime = (t: TFunction, locale: string, iso: string, now = new Date()) =>
  `${dayLabel(t, locale, iso, now)} · ${formatTime(locale, iso)}`;

/** Intl.RelativeTimeFormat's own words, for engines without it (the phone's Hermes has only Collator, DateTimeFormat and NumberFormat). */
const RELATIVE_DAYS: Record<AppLocale, readonly [string, string, string]> = {
  en: ["yesterday", "today", "tomorrow"],
  "pt-BR": ["ontem", "hoje", "amanhã"],
  es: ["ayer", "hoy", "mañana"],
  fr: ["hier", "aujourd’hui", "demain"],
  de: ["gestern", "heute", "morgen"],
  it: ["ieri", "oggi", "domani"],
  nl: ["gisteren", "vandaag", "morgen"],
  ja: ["昨日", "今日", "明日"],
  ko: ["어제", "오늘", "내일"],
  "zh-Hans": ["昨天", "今天", "明天"],
  id: ["kemarin", "hari ini", "besok"],
  tr: ["dün", "bugün", "yarın"],
  pl: ["wczoraj", "dzisiaj", "jutro"],
  ru: ["вчера", "сегодня", "завтра"],
};

const relativeFormats = new Map<string, Intl.RelativeTimeFormat>();

/** "ontem", "today", "明日": the language's word for the day `offset` (-1, 0, 1) away, lowercase where it writes it so. */
export function relativeDay(locale: string, offset: -1 | 0 | 1): string {
  if (typeof Intl.RelativeTimeFormat === "function") {
    let rtf = relativeFormats.get(locale);
    if (!rtf) {
      rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
      relativeFormats.set(locale, rtf);
    }
    return rtf.format(offset, "day");
  }
  return RELATIVE_DAYS[appLocale([locale], true) ?? "en"][offset + 1] as string;
}

/** The ordinal plural form of `n` ("one" for 1st, "few" for 3rd), with English's and French's rules where Intl.PluralRules is missing (Hermes). */
export function ordinalForm(locale: string, n: number): Intl.LDMLPluralRule {
  if (typeof Intl.PluralRules === "function") return new Intl.PluralRules(locale, { type: "ordinal" }).select(n);
  const code = appLocale([locale], true);
  if (code === "fr") return n === 1 ? "one" : "other";
  if (code !== "en" || (n % 100 >= 11 && n % 100 <= 13)) return "other";
  return (["other", "one", "two", "few"] as const)[n % 10] ?? "other";
}

/** "1st", "4º", "4." from a key holding the language's ordinal forms (`one`, `two`, `few`, `other`). */
export function ordinalText(t: TFunction, locale: string, key: "queue.nth" | "recurrence.nth", n: number) {
  const form = ordinalForm(locale, n);
  return t(`${key}.${form === "one" || form === "two" || form === "few" ? form : "other"}`, { n });
}

/** "terça-feira, 14 de outubro de 2026 às 21:10" (tooltip on a message's time). */
export const formatFullDate = (locale: string, iso: string) =>
  dateFormat(locale, { dateStyle: "full", timeStyle: "short" }).format(new Date(iso));

/** "agora", "há 2 min", "há 3 h", "ontem", "12 out". */
export function relativeTime(t: TFunction, locale: string, iso: string, now = new Date()) {
  const diff = now.getTime() - new Date(iso).getTime();
  if (diff < 60_000) return t("common.now");
  if (diff < 3_600_000) return t("format.minutesAgo", { count: Math.floor(diff / 60_000) });
  const days = daysBetween(iso, now);
  if (days === 0) return t("format.hoursAgo", { count: Math.floor(diff / 3_600_000) });
  if (days === 1) return relativeDay(locale, -1);
  return formatShortDate(locale, iso);
}

/** When an agent stopped working on a task: "Stopped 2 h ago", "Stopped yesterday", "Stopped on Nov 11". */
export function stoppedLine(t: TFunction, locale: string, iso: string, now = new Date()) {
  const diff = now.getTime() - new Date(iso).getTime();
  if (diff < 60_000) return t("issues.now.stoppedNow");
  if (diff < 3_600_000)
    return t("issues.now.stoppedAgo", { ago: t("format.minutesAgo", { count: Math.floor(diff / 60_000) }) });
  const days = daysBetween(iso, now);
  if (days === 0)
    return t("issues.now.stoppedAgo", { ago: t("format.hoursAgo", { count: Math.floor(diff / 3_600_000) }) });
  if (days === 1) return t("issues.now.stoppedYesterday");
  return t("issues.now.stoppedOn", {
    date: formatShortDate(locale, iso, new Date(iso).getFullYear() !== now.getFullYear()),
  });
}

/** How long since: "há 12 min", "há 3 h", "há 2 dias"; "agora" under a minute (a computer offline, a task stopped). */
export function timeAgo(t: TFunction, iso: string, now = Date.now()): string {
  const diff = now - Date.parse(iso);
  if (!Number.isFinite(diff) || diff < 60_000) return t("common.now");
  if (diff < 3_600_000) return t("format.minutesAgo", { count: Math.floor(diff / 60_000) });
  if (diff < 86_400_000) return t("format.hoursAgo", { count: Math.floor(diff / 3_600_000) });
  return t("format.daysAgo", { count: Math.floor(diff / 86_400_000) });
}

/** "hoje 10:44", "ontem 18:02", "12 out" (run history, decisions). */
export function whenAt(t: TFunction, locale: string, iso: string, now = new Date()) {
  const days = daysBetween(iso, now);
  if (now.getTime() - new Date(iso).getTime() < 60_000) return t("common.now");
  if (days === 0) return t("format.todayAt", { time: formatTime(locale, iso) });
  if (days === 1) return t("format.yesterdayAt", { time: formatTime(locale, iso) });
  return formatShortDate(locale, iso);
}

/** "Enviada hoje às 15:06", "Enviada ontem às 9:12", "Enviada em 12 out às 18:40" (a receipt's last line). */
export function sentAtLine(t: TFunction, locale: string, iso: string, now = new Date()) {
  const days = daysBetween(iso, now);
  const time = formatTime(locale, iso);
  if (days === 0) return t("receipts.sentToday", { time });
  if (days === 1) return t("receipts.sentYesterday", { time });
  return t("receipts.sentOn", {
    date: formatShortDate(locale, iso, new Date(iso).getFullYear() !== now.getFullYear()),
    time,
  });
}

/** A time ahead, weekday and time, on this device's clock or in `timeZone`: "seg 20 out, 09:00". */
export const nextLabel = (locale: string, iso: string, timeZone?: string) =>
  dateFormat(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: clockHour(locale),
    minute: "2-digit",
    ...inZone(timeZone),
  })
    .format(new Date(iso))
    .replace(/\./g, "")
    .replace(/ de /g, " ");

/**
 * When something is coming: "hoje 18:00", "amanhã 09:00", "sex 10:00" within the week, then "12 out". On this
 * device's clock or in `timeZone`.
 */
export function upcomingAt(t: TFunction, locale: string, iso: string, now = new Date(), timeZone?: string) {
  const days = -daysBetween(iso, now, timeZone);
  const time = formatTime(locale, iso, timeZone);
  if (days <= 0) return t("format.todayAt", { time });
  if (days === 1) return t("format.tomorrowAt", { time });
  if (days < 7)
    return `${dateFormat(locale, { weekday: "short", ...inZone(timeZone) })
      .format(new Date(iso))
      .replace(/\.$/, "")} ${time}`;
  return formatShortDate(locale, iso, false, timeZone);
}

/** When something is set for, whether it is still coming or went by: "today 18:30", "tomorrow 09:00", else its day. */
export function setFor(t: TFunction, locale: string, iso: string, now = new Date()) {
  const days = -daysBetween(iso, now);
  return days === 0 || days === 1 ? upcomingAt(t, locale, iso, now) : nextLabel(locale, iso);
}

/** Time left: "24 h", "5 dias", "45 min", to the nearest unit shown, so a fresh day reads "24 h" (at least 1 min). */
export function timeLeft(t: TFunction, iso: string, now = new Date()) {
  const ms = new Date(iso).getTime() - now.getTime();
  if (ms <= 0) return null;
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return t("format.inMinutes", { count: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 48) return t("format.inHours", { count: hours });
  return t("format.inDays", { count: Math.round(hours / 24) });
}

/**
 * A name set apart from the words around it (U+2068 … U+2069), so a right-to-left name keeps its own order inside a
 * left-to-right line ("Pessoal de …"), and the other way round.
 */
export const isolate = (name: string) => `\u2068${name}\u2069`;

/** "Ana" for "Ana Souza". */
export const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? "";

/** What an address names before its "@" ("joao.lima"), for a line too short for the whole address. */
export const emailName = (email: string) => email.split("@")[0] || email;

/** "Ada, Atlas, and Theo", "Ada, Atlas e Theo", "Ada、Atlas、Theo": the language's own list (Intl.ListFormat), in `t`'s language. */
export const joinNames = (names: readonly string[], t: TFunction): string => t("format.list", { names });

/** A name held whole in running text ("#chamados-urgentes"): its hyphens never break the line (U+2011). */
export const heldWhole = (name: string) => name.replaceAll("-", "\u2011");

/** How many names a list of a team says before "and N more" (`namesText`): a ready-made team's four, whole. */
export const NAMES_SHOWN = 4;

/** "Ana", "Ana e Bruno", "Ana, Bruno e mais 2": the first `max` names of `total`. */
export function namesText(t: TFunction, names: string[], max = 2, total = names.length) {
  const shown = names.slice(0, max);
  if (total <= shown.length) return joinNames(shown, t);
  return joinNames([...shown, t("notifications.namesMore", { count: total - shown.length })], t);
}

/** How many agents a roster (`rosterText`) names, one per line, before "and N more". */
export const ROSTER_SHOWN = 8;

/** "Ana · Designer" per line, the first `max` of them, then "e mais 3": a team to read in a tip. */
export function rosterText(
  t: TFunction,
  agents: readonly { name: string; role?: string | null }[],
  max = ROSTER_SHOWN,
) {
  // A name often carries its role already ("Lumen · Tradutora"): it isn't said twice.
  const lines = agents
    .slice(0, max)
    .map((a) => (a.role && !a.name.includes(a.role) ? `${a.name} · ${a.role}` : a.name));
  if (agents.length > max) lines.push(t("format.andMore", { count: agents.length - max }));
  return lines.join("\n");
}

/** Short model label for message meta: "Claude Sonnet 5.5" → "sonnet 5.5". */
export const shortModel = (label: string) => label.replace(/^Claude\s+/i, "").toLowerCase();

/** `YYYY-MM-DD` (a day, no time zone) → noon local time, so it never shifts a day. */
export const dateOnly = (ymd: string) => new Date(`${ymd}T12:00:00`);

/** `YYYY-MM-DD` → the end of that day in local time (ISO), for an end picked as a day. */
export const endOfDay = (ymd: string) => {
  const d = dateOnly(ymd);
  d.setHours(23, 59, 0, 0);
  return d.toISOString();
};

export const toYmd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Due date: "hoje", "amanhã", "24 out". */
export function dueLabel(_t: TFunction, locale: string, ymd: string, now = new Date()) {
  const iso = dateOnly(ymd).toISOString();
  const days = daysBetween(iso, now);
  return days === 0 || days === -1 ? relativeDay(locale, days === 0 ? 0 : 1) : formatShortDate(locale, iso);
}

/** How close a due date is: past (`late`), today or tomorrow (`soon`), else null (an open task's date in its tone). */
export function dueTone(ymd: string, now = new Date()): "late" | "soon" | null {
  const days = daysBetween(dateOnly(ymd).toISOString(), now);
  return days > 0 ? "late" : days >= -1 ? "soon" : null;
}

/**
 * "24/10" or "24/10/2026" (10/24 where the language puts the month first) → `YYYY-MM-DD`, this year when omitted;
 * null when invalid. Dots and dashes work as the slash does ("24.10.2026").
 */
export function parseDayInput(value: string, now: Date, locale: string): string | null {
  const m = value.trim().match(/^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}))?\.?$/);
  if (!m) return null;
  const [day, month] = dayMonthOrder(locale) === "dm" ? [Number(m[1]), Number(m[2])] : [Number(m[2]), Number(m[1])];
  const d = new Date(Number(m[3] ?? now.getFullYear()), month - 1, day);
  if (d.getDate() !== day || d.getMonth() !== month - 1) return null;
  return toYmd(d);
}

/**
 * A step's target cut to what names it on one short line, never with an ellipsis that hides what it is: a URL is its
 * host ("console.example.com", with or without its scheme), a path its last part ("refresh.ts"), anything else its first `max` characters, cut at
 * a word when one is near.
 */
export function shortTarget(text: string, max = 40) {
  const s = text.trim();
  let out = s;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    try {
      out = new URL(s).host || s;
    } catch {
      out = s;
    }
  } else if (/^\S*\/\S*$/.test(s)) {
    const parts = s.split("/").filter(Boolean);
    const first = parts[0] ?? "";
    const last = parts.at(-1) ?? s;
    // "acme/repo", "10/31", "and/or" name nothing shorter: only a path or a host without its scheme is cut.
    if (/^(\/|\.{1,2}\/|~)/.test(s)) out = last;
    else if (first.includes(".")) out = first;
    else if (/\.[a-z0-9]{1,6}$/i.test(last)) out = last;
  }
  if (out.length <= max) return out;
  const cut = out.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return space > max / 2 ? cut.slice(0, space) : cut;
}

/** "1,2 s", "760 ms", "22 min", "1,5 h": a line's time, finer than the block's (and the work states' one clock). */
export function formatLineTime(locale: string, ms: number) {
  if (ms < 1000) return `${Math.max(1, Math.round(ms))} ms`;
  if (ms < 60_000) return `${numberFormat(locale, { maximumFractionDigits: 1 }).format(ms / 1000)} s`;
  if (ms < 3600_000) return `${Math.round(ms / 60_000)} min`;
  return `${numberFormat(locale, { maximumFractionDigits: ms < 10 * 3600_000 ? 1 : 0 }).format(ms / 3600_000)} h`;
}

/** "3 min", "40 s", "2 h", "3 dias": how long something has gone on, or about how long until something. */
export function durationText(t: TFunction, ms: number) {
  if (ms < 60_000) return t("run.elapsedSeconds", { n: Math.max(1, Math.round(ms / 1000)) });
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return t("format.inMinutes", { count: minutes });
  const hours = Math.round(minutes / 60);
  return hours < 48 ? t("format.inHours", { count: hours }) : t("format.inDays", { count: Math.round(hours / 24) });
}

/** Sentences as one line, in the language's own way of joining them (`common.joinSentences`); empty ones are left out. */
export const joinSentences = (t: TFunction, ...lines: (string | null | undefined | false)[]) =>
  lines.filter((l): l is string => Boolean(l)).reduce((a, b) => (a ? t("common.joinSentences", { a, b }) : b), "");

/** Text matched as itself inside a `RegExp` (mirrors engine `format.ts`). */
export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
