import { createHash } from "node:crypto";
import { clockHour, isFeminineName } from "@agenteschat/i18n/format";
import { type AppLocale, localeInfo } from "@agenteschat/i18n/locale";

export { textOfBytes } from "@agenteschat/tokens/files";

/**
 * At most `max` UTF-16 units of `text`, never half of a pair (an emoji) at the end: Postgres refuses jsonb that
 * holds a lone surrogate.
 */
export const cutText = (text: string, max: number) => text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");

/** `cutText` for an item in a prompt that opens whole by its id: the cut says how, never passing for the whole. */
export const cutExpandable = (text: string, max: number) =>
  text.length > max ? `${cutText(text, max)}… [more with expand]` : text;

/** `cutText` for text people read: a cut ends in "…", never passing for the whole. */
export const cutMarked = (text: string, max: number) => (text.length > max ? `${cutText(text, max - 1)}…` : text);

/**
 * A JSON object or array as compact JSON within `max` characters, its longest strings shortened first (each cut one
 * ends in "…"): every key, number and short value stays, where a cut at the end drops whole fields. Null when the text
 * isn't one, when even its keys alone don't fit, or when written again it would say another number (an id past 2^53).
 */
export function shortenJson(text: string, max: number): string | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || changesNumbers(value)) return null;
  const capped = (cap: number) =>
    JSON.stringify(value, (_key, v) => (typeof v === "string" && v.length > cap ? `${cutText(v, cap)}…` : v));
  if (capped(0).length > max) return null;
  let [lo, hi] = [0, text.length];
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (capped(mid).length <= max) lo = mid;
    else hi = mid - 1;
  }
  return capped(lo);
}

/** A parsed JSON value holding a number that `JSON.stringify` would not write back as it was read. */
const changesNumbers = (v: unknown): boolean =>
  typeof v === "number"
    ? !Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v))
    : typeof v === "object" && v !== null && Object.values(v).some(changesNumbers);

/** A sentence's words as they compare: lower case, no accents, no punctuation or emoji, single spaces. */
export const plainWords = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/**
 * Whether `text` holds `quote` as whole sentences or lines of its own, in a row, as `plainWords` compares them: never as
 * part of one, which may say the opposite ("don't call me"). A `@name` a line opens with may be left out.
 */
export function quotesWhole(text: string, quote: string): boolean {
  // A match starts only where a run of marks does: tried from each mark of a long run, it takes quadratic time.
  const sentences = (s: string) =>
    s
      .split(/(?<![.!?…])[.!?…]+["'”’»)\]]*(?=\s|$)|[。！？\n]/u)
      .map((part) => plainWords(part.replace(/^[\s"'“‘«]*(?:@[\p{L}\p{N}_.-]+[\s,:]*)+/u, "")))
      .filter(Boolean);
  const said = sentences(quote);
  return said.join("").length > 2 && `\n${sentences(text).join("\n")}\n`.includes(`\n${said.join("\n")}\n`);
}

/**
 * `text` without the lines that only say again what a card shows: a line that is one of `shown` (a question, its
 * choices) as `plainWords` compares them, or that holds the first of them (the question) whole, as whole words (a
 * question "Ok?" never takes a line saying "look").
 */
export function withoutShown(text: string, shown: readonly string[]): string {
  const said = shown.map(plainWords).filter(Boolean);
  const question = said[0] ? ` ${said[0]} ` : "";
  return text
    .split("\n")
    .filter((line) => {
      const words = plainWords(line);
      return !words || !(said.includes(words) || (question && ` ${words} `.includes(question)));
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * A name as its spellings compare, for a first name said or typed another way: `plainWords`, a word's final "h"
 * dropped and doubled letters as one ("Deborah" and "Débora", "Anna" and "Ana" read the same).
 */
export const looseName = (s: string) =>
  plainWords(s)
    .replace(/h(?= |$)/g, "")
    .replace(/(\p{L})\1+/gu, "$1");

/** "Ana's", for the English the agents read. */
export const possessive = (name: string) => `${name}'s`;

/** An agent's grammatical gender as the apps' copy reads it from the name ("o Lodi", "a Ada"), so its replies agree. */
export const genderLine = (name: string) =>
  isFeminineName(name)
    ? `In languages with grammatical gender you are feminine ("a ${name}", "ela", "pronta").`
    : `In languages with grammatical gender you are masculine ("o ${name}", "ele", "pronto").`;

/** "13 min ago", "2 h ago", "3 days ago". */
export function ago(at: Date, now = Date.now()) {
  const minutes = Math.max(0, Math.round((now - at.getTime()) / 60_000));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/** "in 3 h", "in 2 days": how soon `at` comes, for the English the agents read. */
export function fromNow(at: Date, now = Date.now()) {
  const minutes = Math.max(1, Math.round((at.getTime() - now) / 60_000));
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `in ${hours} h` : `in ${Math.round(hours / 24)} days`;
}

/**
 * "16:24", or "3 Jan at 16:24" when `at` is 20 hours away or more, in `timeZone` (an unknown zone throws), for the
 * English the agents read.
 */
export function untilClock(at: Date, now: Date, timeZone = "UTC") {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    ...(at.getTime() - now.getTime() < 20 * 3600_000 ? {} : { day: "numeric", month: "short" }),
  }).format(at);
}

/** "1 file", "3 files", for the English the agents read. */
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A length of time in its largest whole unit: "7 days", "24 hours", "90 minutes". */
export const minutesInWords = (minutes: number) =>
  minutes > 1440 && minutes % 1440 === 0
    ? plural(minutes / 1440, "day")
    : minutes % 60 === 0
      ? plural(minutes / 60, "hour")
      : plural(minutes, "minute");

/** "Ana, Bia and Caio", for the English the agents read. */
export const andList = (xs: string[]) =>
  xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`;

/** The first `max` items, then how many more ("a, b, +3 more"). */
export const firstOf = (items: string[], max: number) =>
  items.length > max ? `${items.slice(0, max).join(", ")}, +${items.length - max} more` : items.join(", ");

/**
 * Whether `text` asks something by its punctuation, in any script: `?`, the full-width `？`, the Arabic `؟`, the
 * Spanish `¿`. Greek's `;` is left out: it is also a semicolon.
 */
export const hasQuestionMark = (text: string) => /[?？؟¿]/.test(text);

/** Words of four letters or more, lowercased: what two paragraphs that say the same thing share. */
const longWords = (text: string) => new Set(text.toLowerCase().match(/\p{L}[\p{L}\p{N}'’-]{3,}/gu) ?? []);

/** The label a paragraph opens with ("Current:", "**After:**", "Option B:"), lowercased; none for plain prose. */
const labelOf = (paragraph: string) =>
  paragraph
    .match(/^\s*(?:\*\*|__)?([\p{L}\p{N}][\p{L}\p{N} '’-]{0,30}?)(?:\*\*|__)?\s*:(?:\*\*|__)?\s/u)?.[1]
    ?.toLowerCase();

/**
 * A reply that says the same thing twice: a computer brain's turn joins what it wrote before a call with what it wrote
 * after, and after the call it often restates the first in full. A prose paragraph and the next one, at least as long,
 * that share nearly all their words both ways are one said twice: the earlier is dropped. Both ways, so parallel
 * paragraphs (two environments, two options written alike) both stay. A labeled paragraph whose next one doesn't open
 * with the same label is a pair put side by side on purpose ("Current:" then "Suggested:"), however alike: both stay.
 * Code is left as it is.
 */
export function dropRestated(text: string): string {
  if (text.includes("```")) return text;
  const paragraphs = text.split(/\n\s*\n/);
  if (paragraphs.length < 2) return text;
  const kept = paragraphs.filter((p, i) => {
    const next = paragraphs[i + 1];
    if (!next || next.length < p.length || /^\s*(?:[-*+>|#]|\d+[.)]\s)/.test(p)) return true;
    const label = labelOf(p);
    if (label && label !== labelOf(next)) return true;
    const mine = longWords(p);
    if (mine.size < 6) return true;
    const theirs = longWords(next);
    let shared = 0;
    for (const w of mine) if (theirs.has(w)) shared++;
    return shared / mine.size < 0.8 || shared / theirs.size < 0.8;
  });
  return kept.length === paragraphs.length ? text : kept.join("\n\n");
}

/** A person's first name, from their whole name. */
export const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? "";

const WORDS = new Intl.Segmenter(undefined, { granularity: "word" });
/** How many words `text` has, in any script: Chinese, Japanese or Thai, written without spaces, count theirs too. */
export function wordCount(text: string) {
  let n = 0;
  for (const s of WORDS.segment(text)) if (s.isWordLike) n++;
  return n;
}

/**
 * Some of each language's commonest words that none of the others here shares, with the spellings people type
 * without accents: what `writtenLanguage` counts.
 * ponytail: English, Portuguese, Spanish, French, German and Italian; a text in any other language reads as unclear.
 */
const LANGUAGE_WORDS = {
  en: "the and you that this with have are were would what which there their they them been from your about just only into could should because not but has had can how who when where why here now then than these those some more most still let please thanks yes is it of be we our if or don't it's i'm can't isn't doesn't didn't won't i'll i've that's there's let's we're you're they're",
  pt: "não nao você voce vocês voces uma com isso isto estão estao também tambem então entao foi são pra aqui ele ela eles elas meu minha nós já tem até depois agora ainda muito pelo pela seu seus suas num numa na nas os ao aos às em lá é fazer feito obrigado obrigada vou vai tá né tô dele dela pode fica ficou assim só olá oi tudo bem hoje ontem amanhã acho estou estava estavam temos tenho ter foram sem nem onde quem pois coisa pessoa pessoas consegui deu",
  es: "el los las pero muy cuando ahora esto eso ese esa usted ustedes hay fue qué cómo cuál gracias tiene puede hacer también tambien más nosotros nuestro yo estoy tengo están hola bueno pues entonces todavía donde dónde así sus sí aquí allí mucho luego aunque hasta sin ya hemos eres",
  fr: "des une pas avec pour dans sur vous nous cette sont été très aussi être avoir fait faire merci je elle ils c'est j'ai qu'il n'est et au aux ça oui leur votre notre comme tout rien ici déjà peut chez alors donc cela parce quand après",
  de: "der die und ist nicht ein eine für auf sie ich wir aber auch noch wie dass sind wird oder haben kann bitte danke den dem zu von nur schon jetzt habe mir mich uns kein keine nach bei dann wenn weil sein werden muss sehr heute",
  it: "che gli della delle dello nel nella sono anche questo questa questi quello quella più perché grazie molto ancora fatto fare ho hai è siamo ciao allora però tutto tutti essere di sto stato adesso poi proprio sì niente avere voglio bene",
};
const LANGUAGE_OF = new Map(
  Object.entries(LANGUAGE_WORDS).flatMap(([language, words]) => words.split(" ").map((w) => [w, language] as const)),
);

/** Code and quoted lines, which say nothing of the language a text is written in. */
const CODE_AND_QUOTES = /```[\s\S]*?```|`[^`\n]*`|^>.*$/gm;
const QUOTED = /["“”„«»「『][^"“”„«»「『」』\n]*["“”«»」』]/g;
const OTHER_LETTER = /(?!\p{Script=Latin})\p{L}/gu;

/** Whether `text` holds a letter of any script but Latin. */
export const hasOtherScript = (text: string) => text.search(OTHER_LETTER) >= 0;

/** Whether `text` is mostly in another script than Latin (Chinese, Russian, Arabic…), what it quotes left out. */
export function mostlyOtherScript(text: string): boolean {
  const prose = text.replace(CODE_AND_QUOTES, " ").replace(QUOTED, " ");
  const other = prose.match(OTHER_LETTER)?.length ?? 0;
  return other >= 20 && other > 2 * (prose.match(/\p{Script=Latin}/gu)?.length ?? 0);
}

/**
 * The language `text` is clearly written in (a key of `LANGUAGE_WORDS`), by the words of its prose: code, quotes,
 * addresses, paths, mentions and dotted or snake_case names never count. Null when unclear: fewer than four counted
 * words, or another language with more than a third as many.
 */
export function writtenLanguage(text: string): string | null {
  const prose = text
    .replace(CODE_AND_QUOTES, " ")
    .split(/\s+/)
    .filter((w) => !/[@#/_]|\w[.:]\w/.test(w))
    .join(" ")
    .toLowerCase()
    .replace(/’/g, "'");
  const hits = new Map<string, number>();
  for (const word of prose.match(/\p{L}+(?:'\p{L}+)*/gu) ?? []) {
    const language = LANGUAGE_OF.get(word);
    if (language) hits.set(language, (hits.get(language) ?? 0) + 1);
  }
  const [top, next] = [...hits].sort((a, b) => b[1] - a[1]);
  return top && top[1] >= 4 && top[1] >= 3 * (next?.[1] ?? 0) ? top[0] : null;
}

/** `cutText` from the end: the last `max` units, never half of a pair at the start. */
/**
 * `text` without the characters `strip` takes at its ends (`"end"`: only at its end), read by index. Not by a pattern
 * like `/^-+|-+$/g`: titles, names and paths come from people and programs, and such a pattern reads each run that
 * doesn't reach the end again from each of its characters, quadratic in the run's length.
 */
export function trimEdges(text: string, strip: (c: string) => boolean, edges: "both" | "end" = "both"): string {
  let start = 0;
  let end = text.length;
  if (edges === "both") while (start < end && strip(text.charAt(start))) start++;
  while (end > start && strip(text.charAt(end - 1))) end--;
  return text.slice(start, end);
}

const LANGUAGE_NAMES = new Intl.DisplayNames(["en"], { type: "language" });

/** A language's name in English, for a prompt (`pt-BR` → "Brazilian Portuguese"); its code when it has none. */
export const languageName = (code: string) => LANGUAGE_NAMES.of(code) ?? code;

export const cutTextEnd = (text: string, max: number) =>
  text.slice(Math.max(0, text.length - max)).replace(/^[\uDC00-\uDFFF]/, "");

/** `text` matched literally inside a `RegExp`. */
export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The alert and pull request numbers a text names ("#4120", "PR 77", "alerta 4120", "…/pull/77"), each once. */
export const numberRefs = (text: string): string[] => [
  ...new Set([...text.matchAll(/(?:#|\b(?:alerta?s?|prs?|pull)[\s/#:-]*)(\d{2,})\b/gi)].map((m) => m[1] ?? "")),
];

const foldedUnits = new Map<string, string>();
/**
 * `text` without accents ("Preço" → "Preco") and of the same length: a unit whose base letter isn't one unit (a Hangul
 * syllable, a pair's half) stays as it is, so an index into the result is the same index into `text`.
 */
export const foldAccentsInPlace = (text: string) =>
  text.replace(/[\u0080-\uffff]/g, (unit) => {
    let folded = foldedUnits.get(unit);
    if (folded === undefined) {
      const base = unit.normalize("NFD").replace(/\p{M}/gu, "");
      folded = base.length === 1 ? base : unit;
      foldedUnits.set(unit, folded);
    }
    return folded;
  });

/** The strings of an untrusted value: its string items when it is an array, else none. */
export const stringsOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

/** Every string inside an untrusted value, at any depth. */
export const stringsIn = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : value && typeof value === "object"
      ? Object.values(value).flatMap(stringsIn)
      : [];

/** `value` when it is a whole number from `min` to `max`, else null: a stored hour or weekday that may hold anything. */
export const wholeIn = (value: unknown, min: number, max: number): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : null;

/** A JSON object, never an array: what Postgres's `jsonb_typeof` calls `object`. */
export const isJsonObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What sits at a dot path in a JSON value (`conversation.id`, `items.0.id`), else undefined. */
export const valueAtPath = (value: unknown, path: string) =>
  path
    .split(".")
    .reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined), value);

/** `value` when it is a finite number from `min` to `max`, else null: a stored measure that may hold anything. */
export const numberIn = (value: unknown, min: number, max: number): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : null;

/** A measure the database worked out, to the nearest whole; null where it measured nothing. */
export const wholeOrNull = (value: unknown): number | null =>
  value === null || value === undefined ? null : Math.round(Number(value));

/** Postgres text and jsonb refuse NUL and lone UTF-16 surrogates: `text` without either. */
export const pgSafeText = (text: string) =>
  text.replaceAll("\0", "").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");

/** `JSON.stringify` with every string and key in it `pgSafeText`, for a jsonb write that must never fail on its text. */
export const pgSafeStringify = (value: unknown) =>
  JSON.stringify(value, (_key, v) => {
    if (typeof v === "string") return pgSafeText(v);
    if (!v || typeof v !== "object" || Array.isArray(v)) return v;
    const keys = Object.keys(v);
    // Keys come from third parties too (MCP structuredContent): rebuilt only when one needs it.
    return keys.every((k) => pgSafeText(k) === k)
      ? v
      : Object.fromEntries(keys.map((k) => [pgSafeText(k), (v as Record<string, unknown>)[k]]));
  });

/** A JSON value as `pgSafeStringify` writes it. */
export const pgSafeJson = <T>(value: T): T => {
  const json = pgSafeStringify(value);
  return json === undefined ? value : JSON.parse(json);
};

/** A moment as m:ss (h:mm:ss past an hour). */
export function clockOf(seconds: number): string {
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** The seconds the first clock like `clockOf`'s in a text says ("4:05", "[1:02:03]", "4:05-4:12"); null: it has none. */
export function clockSeconds(clock: string): number | null {
  const parts = /(?:\d+:)?\d+:\d{2}/.exec(clock)?.[0].split(":");
  return parts ? parts.reduce((total, part) => total * 60 + Number(part), 0) : null;
}

/** A coordinate as an SVG the server writes holds it: two decimals at most, no trailing zeros. */
export const svgNumber = (v: number) => String(Math.round(v * 100) / 100);

/** `2.3 MB`, `12 KB`, `512 bytes`, `50.0 GB`: sizes in the English agents read. */
export function formatBytes(n: number) {
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 ** 2) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

/**
 * A moment as a person reads it in their time zone and language: the day ("November 6, 2026", "6 de novembro de
 * 2026") and the time with its zone ("3:42 PM GMT-3", "15:42 BRT"), each with no-break spaces, so a line never
 * splits a date ("21. / Oktober") or a time from its zone.
 */
export function dayAndTime(at: Date, timeZone: string, locale: AppLocale) {
  const tag = localeInfo(locale).intl;
  const kept = (s: string) => s.replaceAll(" ", "\u00a0");
  return {
    day: kept(new Intl.DateTimeFormat(tag, { timeZone, dateStyle: "long" }).format(at)),
    time: kept(
      new Intl.DateTimeFormat(tag, { timeZone, hour: clockHour(tag), minute: "2-digit", timeZoneName: "short" }).format(
        at,
      ),
    ),
  };
}

/** The start of the UTC day `now` is in: daily limits count from it. */
export const utcDayStart = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

/** A `YYYY-MM-DD` day from 2000 to 2999 as the ms of its start in UTC, or null when it isn't a real day. */
export function utcDayMs(day: string) {
  const ms = Date.parse(`${day}T00:00:00Z`);
  return /^2\d{3}-\d\d-\d\d$/.test(day) && !Number.isNaN(ms) && new Date(ms).toISOString().startsWith(day) ? ms : null;
}

/**
 * The next time from `now` at `id`'s own moment of the UTC day (from a hash of it), and that day's date: daily work
 * per workspace lands spread over the whole day, each at the same time every day, never all at once after a tick.
 */
export function dailySlot(id: string, now: Date): { at: Date; day: string } {
  const day = 86_400_000;
  const at = now.getTime() - (now.getTime() % day) + (createHash("sha256").update(id).digest().readUInt32BE(0) % day);
  const slot = new Date(at < now.getTime() ? at + day : at);
  return { at: slot, day: slot.toISOString().slice(0, 10) };
}

/** The value under `key`, made and kept the first time it is asked for. */
export function getOrMake<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  const found = map.get(key);
  if (found !== undefined) return found;
  const made = make();
  map.set(key, made);
  return made;
}

export function groupBy<T>(rows: readonly T[], key: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const r of rows) getOrMake(groups, key(r), () => []).push(r);
  return groups;
}

/** Letters and digits without accents, as the apps make a handle from a name (`handleFrom` in packages/client). */
export const handleLetters = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 32);

/**
 * An agent named once for a model to repeat: its handle only where it isn't its name's letters ("Vera (@vendas)"),
 * so a reply never reads "Vera (Vera)".
 */
export const agentNamed = (a: { name: string; handle: string }) =>
  handleLetters(a.name) === handleLetters(a.handle) ? a.name : `${a.name} (@${a.handle})`;

/** Levenshtein distance: the fewest one-character insertions, deletions or substitutions from `a` to `b`. */
export function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const sub = (prev[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1);
      row.push(Math.min((prev[j] as number) + 1, (row[j - 1] as number) + 1, sub));
    }
    prev = row;
  }
  return prev[b.length] as number;
}

/**
 * The `p` quantile (0..1) of `values` by nearest rank: the smallest of them that a `p` share of them don't exceed;
 * 0 for none.
 */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length, Math.max(1, Math.ceil(p * sorted.length))) - 1] as number;
}

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** The text of XML character data: the five named entities and numeric ones (`&#233;`, `&#xE9;`) decoded. */
export const decodeXmlEntities = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, e: string) => {
    if (e[0] !== "#") return XML_ENTITIES[e] ?? whole;
    const code = e[1] === "x" || e[1] === "X" ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

/** CSV with RFC 4180 quoting. */
export function tableToCsv(columns: string[], rows: string[][]): string {
  const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return [columns, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
}

/**
 * A Markdown link or image: its words, its address. Every part is bounded or stops at the next `[`, so a text of
 * nothing but brackets is read once, not once per bracket: this runs in the server's own thread on text a model wrote.
 */
const LINK = /!?\[([^\][]*)\]\(([^)\s]{0,2048})\)/g;
/** The address of a picture embedded in Markdown (`![Logo](data:image/png;base64,…)`): as long as the picture. */
const EMBEDDED_PICTURE = /\(data:image\/[\w.+-]{1,40};base64,[\w+/=]+\)/g;
/** Markdown with each embedded picture's address left out, for what looks for a link's end within bounds. */
export const withoutEmbedded = (text: string) => text.replace(EMBEDDED_PICTURE, "(-)");

/**
 * Text with nothing an app turns into a link, whatever grammar the app reads it by. Two things hold for what comes
 * back, anywhere in it, code included: no `](`, so nothing reads as a Markdown link, and no `://` with something
 * right after it, so nothing reads as an address. Each app pairs backticks and fences its own way, so what one shows
 * as code another shows as words: an address wrapped as code would be a link there.
 *
 * An address loses its `http://` or `https://`. Outside code a link or an image keeps its words alone (its address
 * when it has none). What this takes for code is for looks only: there a link stays as typed, its joint pulled apart.
 */
export function inertLinks(text: string): string {
  return (
    text
      .split(/(```[\s\S]*?```|`[^`\n]+`)/)
      .map((part, i) =>
        i % 2 ? part : part.replace(LINK, (_, words: string, address: string) => words.trim() || address),
      )
      .join("")
      .replace(/https?:\/\//gi, "")
      // What dropping a scheme put together again ("hthttps://tps://"), and any other scheme: pulled apart, which
      // only adds a space and so puts nothing together.
      .replace(/:\/\/(?=\S)/g, ":// ")
      // Last: a scheme dropped between "]" and "(" makes a joint.
      .replaceAll("](", "] (")
  );
}

/** A JSON value with every string in it made inert (`inertLinks`). */
export const inertJson = <T>(value: T): T =>
  JSON.parse(JSON.stringify(value, (_key, v) => (typeof v === "string" ? inertLinks(v) : v)));

/** Whole seconds from an ISO time to `now`, never negative; null when there is no readable time. */
export const secondsBefore = (now: Date, at: string | null | undefined) =>
  at && Number.isFinite(Date.parse(at)) ? Math.max(0, Math.round((now.getTime() - Date.parse(at)) / 1000)) : null;

/**
 * Markdown longer than `max` as consecutive parts of at most `max` characters, cut between paragraphs, never inside a
 * fenced code block unless the block alone is longer: then between its lines, each part closing the fence and the next
 * opening it again as it was opened. A line longer than a part is cut at a space, else anywhere (never inside an
 * emoji). Text within `max` comes back whole.
 */
export function splitMarkdown(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const parts: string[] = [];
  let part = "";
  for (const block of markdownBlocks(text))
    for (const piece of fitBlock(block, max)) {
      if (part && part.length + 2 + piece.length <= max) part += `\n\n${piece}`;
      else {
        if (part) parts.push(part);
        part = piece;
      }
    }
  if (part) parts.push(part);
  return parts;
}

// Any indent: a fence in a nested list item sits deeper than CommonMark's three spaces. A backtick fence's info string
// holds no backtick ("```x``` and more" is inline code).
const FENCE_OPEN = /^\s*(`{3,}(?!.*`)|~{3,})/;

/** Markdown's paragraphs and fenced code blocks, in order; a fence nobody closed runs to the end. */
function markdownBlocks(text: string) {
  const blocks: { lines: string[]; fence?: { open: string; close: string } }[] = [];
  let lines: string[] = [];
  const flush = () => {
    if (lines.length > 0) blocks.push({ lines });
    lines = [];
  };
  const all = text.split("\n");
  for (let i = 0; i < all.length; i++) {
    const line = all[i] as string;
    const marker = FENCE_OPEN.exec(line)?.[1];
    if (marker) {
      flush();
      const body: string[] = [];
      let close = marker;
      for (i++; i < all.length; i++) {
        const t = (all[i] as string).trim();
        if (t.length >= marker.length && t === marker.charAt(0).repeat(t.length)) {
          close = all[i] as string;
          break;
        }
        body.push(all[i] as string);
      }
      blocks.push({ lines: body, fence: { open: line, close } });
    } else if (line.trim() === "") flush();
    else lines.push(line);
  }
  flush();
  return blocks;
}

/** A block as pieces of at most `max` characters: whole when it fits, else cut between its lines. */
function fitBlock(block: { lines: string[]; fence?: { open: string; close: string } }, max: number): string[] {
  const { fence } = block;
  const whole = fence ? [fence.open, ...block.lines, fence.close].join("\n") : block.lines.join("\n");
  if (whole.length <= max) return [whole];
  const room = fence ? max - fence.open.length - fence.close.length - 2 : max;
  // A fence line that leaves little room is cut like text: the parts must stay within `max`.
  if (!fence || room < max / 2) return packLines(fence ? whole.split("\n") : block.lines, max);
  return packLines(block.lines, room).map((c) => `${fence.open}\n${c}\n${fence.close}`);
}

function packLines(lines: string[], room: number): string[] {
  const chunks: string[] = [];
  let chunk: string | null = null;
  for (const line of lines)
    for (const piece of cutLine(line, room)) {
      if (chunk !== null && chunk.length + 1 + piece.length <= room) chunk += `\n${piece}`;
      else {
        if (chunk !== null) chunks.push(chunk);
        chunk = piece;
      }
    }
  if (chunk !== null) chunks.push(chunk);
  return chunks;
}

function cutLine(line: string, room: number): string[] {
  const out: string[] = [];
  let rest = line;
  while (rest.length > room) {
    const space = rest.lastIndexOf(" ", room);
    const cut = space >= room / 2 ? space : room > 1 && /[\uD800-\uDBFF]/.test(rest.charAt(room - 1)) ? room - 1 : room;
    out.push(rest.slice(0, cut));
    rest = rest.slice(space === cut ? cut + 1 : cut);
  }
  out.push(rest);
  return out;
}

/**
 * A number as people write it, in any of the usual conventions: "18.400,50" and "18,400.50" are both 18400.5, "1.240"
 * and "1,240" are 1240 (a lone separator before exactly three digits groups thousands), "3,5" is 3.5.
 */
export function parseNumber(written: string): number | null {
  const s = written.replace(/[   ]/g, "");
  const dot = s.lastIndexOf(".");
  const comma = s.lastIndexOf(",");
  let n: string;
  if (dot >= 0 && comma >= 0) {
    const decimal = dot > comma ? "." : ",";
    n = s.replace(decimal === "." ? /,/g : /\./g, "").replace(",", ".");
  } else {
    const sep = dot >= 0 ? "." : comma >= 0 ? "," : "";
    const parts = sep ? s.split(sep) : [s];
    // A group of thousands never starts with a 0: "0.125" is a fraction.
    const grouped = parts[0] !== "0" && (parts.length > 2 || (parts.length === 2 && parts[1]?.length === 3));
    n = grouped ? parts.join("") : parts.join(".");
  }
  const value = Number(n);
  return Number.isFinite(value) ? value : null;
}

/** `text` in pieces of at most `max` as `sizeOf` counts, cut between lines: a line longer than that is a piece alone. */
export function splitLines(text: string, max: number, sizeOf: (s: string) => number = (s) => s.length): string[] {
  const pieces: string[][] = [[]];
  let size = 0;
  for (const line of text.split("\n")) {
    const n = sizeOf(line) + 1;
    if (size > 0 && size + n > max) {
      pieces.push([]);
      size = 0;
    }
    pieces.at(-1)?.push(line);
    size += n;
  }
  return pieces.map((lines) => lines.join("\n"));
}

/**
 * What comes before the first line of only `---` and what comes after it; with no such line, all of it and nothing. A
 * `---` inside a code block is the code's own.
 */
export function splitAtRule(text: string): [string, string] {
  const line = /^[ \t]*-{3,}[ \t]*$/m.exec(text);
  if (!line || text.slice(0, line.index).includes("```")) return [text.trim(), ""];
  return [text.slice(0, line.index).trim(), text.slice(line.index + line[0].length).trim()];
}

/**
 * Bytes from base64 as AIs and browsers send it, a `data:` address, lines or the URL-safe alphabet included; null when
 * it is anything else.
 */
export function base64Bytes(text: string): Uint8Array | null {
  const clean = text.replace(/^data:[^,]{0,200};base64,/, "").replace(/\s+/g, "");
  return /^[A-Za-z0-9+/_-]*={0,2}$/.test(clean) ? new Uint8Array(Buffer.from(clean, "base64")) : null;
}
