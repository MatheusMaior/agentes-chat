import { fold } from "@agenteschat/ui/search";
import type { TFunction } from "i18next";
import type { ConnectorDef } from "../api/types";
import type { PluginRecipe } from "../plugins/types";
import { pluginCapabilities, pluginKey, pluginName, pluginWords } from "./plugins";
import { connectorDescription, connectorName } from "./scopes";

/*
 * The app store's search (ADR 0016, addendum of 2026-12-17), one ranking for the web's store and the phone's: a
 * service is found by its name, a name it goes by, a slip of the keys, its category or what it does, its words in any
 * order, with or without accents, the closest first. Each app turns its services into `StoreSearchDoc`s in the
 * person's language; the brands' other names, which no language translates, are here (`storeAliases`).
 */

/** A service as the store's search reads it. */
export interface StoreSearchDoc {
  /** The name on screen ("Google Sheets"): weighed most, and what a suggestion marks. */
  name: string;
  /** Other names it goes by: its key, the server's label, the brand's short forms (`storeAliases`). */
  aliases?: readonly string[];
  /** Its category's name, in the person's language ("Pagamentos"). */
  category?: string;
  /** What it does, in the person's language. */
  description?: string;
  /** Lighter words: what agents can do there, its tools, its description in English. */
  words?: readonly string[];
  /** Not open yet ("Em breve"): after what opens, unless its name is what was typed. */
  soon?: boolean;
}

/** A service found, with how well, and where its name holds what was typed. */
export interface StoreHit<T> {
  item: T;
  score: number;
  /** `[start, end)` ranges of `name` to mark, in order and apart. */
  marks: [number, number][];
}

/** A run of letters or digits: what a search compares, a word at a time. */
const WORD = /[\p{L}\p{N}]+/gu;
/**
 * Scripts written without spaces between words (Chinese, Japanese, Korean): a word is found anywhere inside a run. By
 * ranges, not script names, which every engine the apps run on reads.
 */
const CJK = /[\u1100-\u11ff\u3040-\u30ff\u3130-\u318f\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;

/**
 * Words that only join the others ("banco de dados", "app for email"), in the store's languages: left out of a query
 * of several words, so a service needn't say them too. The word still being typed always counts ("no" → Notion).
 */
const STOP = new Set(
  [
    "a an and app apps for in of on or the to with",
    "a as com da das de do dos e em na nas no nos o os ou para pela pelo por pra que um uma",
    "con del el en la las los para por un una y",
    "au avec de des du en et la le les pour un une",
    "der die das ein eine für mit und von",
  ]
    .join(" ")
    .split(" "),
);

/**
 * The names a service goes by that no language translates, by its store key: the brand's short forms, what it was
 * called before, and the kind of tool people type for it ("crm"). Its key's own words always count too.
 */
const ALIASES: Record<string, readonly string[]> = {
  github: ["gh", "git"],
  gitlab: ["git"],
  bitbucket: ["git"],
  git: ["gitea", "forgejo"],
  drive: ["google drive", "gdrive"],
  "google-docs": ["gdocs"],
  "google-sheets": ["gsheets", "sheets"],
  "google-calendar": ["gcal"],
  onedrive: ["microsoft", "sharepoint", "office 365"],
  "microsoft-teams": ["teams", "msteams"],
  atlassian: ["jira", "confluence"],
  hubspot: ["crm"],
  salesforce: ["crm", "sfdc"],
  attio: ["crm"],
  close: ["crm"],
  x: ["twitter", "tweet"],
  "plugin:x-api": ["twitter", "tweet"],
  instagram: ["ig", "insta", "meta"],
  facebook: ["fb", "meta"],
  threads: ["meta"],
  "meta-ads": ["facebook ads", "instagram ads"],
  youtube: ["yt"],
  whatsapp: ["zap", "wpp"],
  "plugin:whatsapp": ["zap", "wpp"],
  telegram: ["tg", "bot"],
  "plugin:telegram": ["tg", "bot"],
  "plugin:app-store-connect": ["apple", "ios", "testflight"],
  "plugin:google-play": ["android", "play store", "play console"],
  "mail-gmail": ["email", "google mail"],
  "mail-outlook": ["email", "hotmail", "microsoft", "office 365"],
  "mail-icloud": ["email", "apple"],
  "mail-other": ["email", "imap", "smtp"],
  database: ["postgres", "postgresql", "sql", "db"],
  neon: ["postgres", "sql", "db"],
  supabase: ["postgres", "sql", "db"],
  "supabase-readonly": ["postgres", "sql", "db"],
  prisma: ["postgres", "sql", "db"],
  planetscale: ["mysql", "sql", "db"],
  clickhouse: ["sql", "db"],
  motherduck: ["duckdb", "sql", "db"],
  posthog: ["analytics"],
  mixpanel: ["analytics"],
  amplitude: ["analytics"],
  himetrica: ["analytics"],
  clarity: ["analytics", "microsoft"],
  semrush: ["seo"],
  ahrefs: ["seo"],
  huggingface: ["hf"],
  elevenlabs: ["tts"],
  executor: ["mcp", "gateway"],
  mercadopago: ["mp"],
  abacatepay: ["pix"],
};

/** The names a store key goes by besides its own words: "plugin:x-api" → twitter, tweet. */
export const storeAliases = (key: string): readonly string[] => ALIASES[key] ?? [];

/** What a tool's name says, without the verb every tool starts with: `create_pull_request` → "pull request". */
const VERBS = new Set(
  "add create delete edit fetch find get list read remove run search set update upsert write".split(" "),
);

/**
 * A catalog service's own words for the search, besides its name and description on screen: its label and description
 * as the server has them (English), what its scopes allow and its tools' nouns.
 */
export function connectorWords(def: Pick<ConnectorDef, "id" | "label" | "description" | "scopes" | "tools">) {
  const tools = def.tools.map((tool) =>
    tool.name
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .split(/[_\-.\s]+/)
      .filter((w, i) => !(i === 0 && VERBS.has(w.toLowerCase())))
      .join(" "),
  );
  return [def.label, def.description, ...def.scopes.map((s) => s.label), ...tools];
}

/**
 * A catalog service as the search reads it: its name, category and description in the person's language, its lines of
 * what agents can do there (`connectors.can.<id>`), and its own words (`connectorWords`). A connected one that is
 * otherwise coming soon opens: the caller says so by `soon`.
 */
export function connectorSearchDoc(t: TFunction, def: ConnectorDef): StoreSearchDoc {
  const tt = t as unknown as (key: string, options: { defaultValue: string }) => string;
  const id = def.id.replace(/[^a-zA-Z0-9]/g, "_");
  const can = ["1", "2", "3"].map((n) => tt(`connectors.can.${id}.${n}`, { defaultValue: "" })).filter(Boolean);
  return {
    name: connectorName(t, def),
    aliases: [def.id, ...storeAliases(def.id)],
    category: tt(`connectors.category.${def.category}`, { defaultValue: def.category }),
    description: connectorDescription(t, def),
    words: [...can, ...connectorWords(def)],
    soon: def.soon === true,
  };
}

/**
 * A plugin (ADR 0280) as the search reads it: its name, its key (`plugin:<id>`) and the brand's other names, its
 * category, what it does and what agents could do with it, in the person's language.
 */
export function pluginSearchDoc(
  t: TFunction,
  exists: (key: string) => boolean,
  recipe: Pick<PluginRecipe, "id" | "category">,
): StoreSearchDoc {
  const key = pluginKey(recipe.id);
  return {
    name: pluginName(t, recipe.id),
    aliases: [key, ...storeAliases(key)],
    category: t(`connectors.category.${recipe.category}`),
    description: t(`plugins.${pluginWords(recipe.id)}.text`),
    // The plugin's own words at any level: at "never" the last line would be about approvals instead.
    words: pluginCapabilities(t, exists, recipe.id, "risky").map((line) => line.text),
  };
}

interface Word {
  text: string;
  /** Where it starts and ends in its folded text. */
  start: number;
  end: number;
}

const wordsOf = (folded: string): Word[] =>
  [...folded.matchAll(WORD)].map((m) => ({ text: m[0], start: m.index ?? 0, end: (m.index ?? 0) + m[0].length }));

const LOWER = /\p{Ll}/u;
const UPPER = /\p{Lu}/u;

/**
 * The parts of a name's words where a capital starts another inside them ("AbacatePay": abacate, pay; "MotherDuck":
 * mother, duck), each a word of its own in the folded text: what a brand runs together is found by either part, and a
 * part of another word is not ("git" is no part of "DigitalOcean").
 */
function humpParts(text: string, from: number[], words: Word[]): Word[] {
  const parts: Word[] = [];
  for (const w of words) {
    let start = w.start;
    for (let i = w.start + 1; i < w.end; i++) {
      if (LOWER.test(text[from[i - 1] ?? 0] ?? "") && UPPER.test(text[from[i] ?? 0] ?? "")) {
        parts.push({ text: w.text.slice(start - w.start, i - w.start), start, end: i });
        start = i;
      }
    }
    if (start > w.start) parts.push({ text: w.text.slice(start - w.start), start, end: w.end });
  }
  return parts;
}

/** `text` folded as `fold` does, and where each unit of the result came from in `text` (folding can change lengths). */
function foldWithMap(text: string) {
  let folded = "";
  const from: number[] = [];
  for (let i = 0; i < text.length; ) {
    const ch = String.fromCodePoint(text.codePointAt(i) ?? 0);
    const f = fold(ch);
    for (let k = 0; k < f.length; k++) from.push(i);
    folded += f;
    i += ch.length;
  }
  from.push(text.length);
  return { folded, from };
}

interface Token {
  text: string;
  /** Still being typed: the query doesn't end after it, so it may be the start of a longer word. */
  last: boolean;
  cjk: boolean;
}

/** A query's words, folded, without the joining words of a query of several. */
function tokensOf(query: string): Token[] {
  const folded = fold(query);
  const words = [...folded.matchAll(WORD)].map((m) => m[0]);
  const open = /[\p{L}\p{N}]$/u.test(folded);
  const tokens = words.map((text, i) => ({ text, last: open && i === words.length - 1, cjk: CJK.test(text) }));
  const kept = tokens.filter((t) => t.last || !STOP.has(t.text));
  return kept.length > 0 ? kept : tokens;
}

/**
 * Optimal string alignment distance (a typo, a missing, extra or swapped letter each count 1), stopping once it passes
 * `max`.
 */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let least = i;
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min((prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, (before[j - 2] ?? 0) + 1);
      row[j] = v;
      least = Math.min(least, v);
    }
    if (least > max) return max + 1;
    before = prev;
    prev = row;
  }
  return prev[b.length] ?? max + 1;
}

/** How a field forgives slips: a name's every word of 4 letters or more, a description's only long ones. */
type Slips = "names" | "long" | "none";

/** How well one query word matches one word, from 0 (not at all) to 1 (the very word). */
function quality(token: Token, word: string, slips: Slips): number {
  const t = token.text;
  if (word === t) return 1;
  if (word.startsWith(t)) return t.length === 1 ? 0.6 : 0.7 + (0.2 * t.length) / word.length;
  // A longer form of it: a plural, another gender ("planilhas" for "planilha").
  if (t.length >= 4 && word.length >= 4 && t.startsWith(word) && t.length - word.length <= 2) return 0.75;
  if (token.cjk) return word.includes(t) ? 0.8 : 0;
  // Inside a word, only from 4 letters: 3 are inside too many ("git" in "digital").
  if (t.length >= 4 && word.includes(t)) return 0.45;
  if (slips === "none" || t.length < (slips === "long" ? 6 : 4)) return 0;
  const max = slips === "names" && t.length >= 8 ? 2 : 1;
  let d = editDistance(t, word, max);
  // A word still being typed slips against the start of the word: "notoi" is on its way to "notion".
  if (token.last && word.length > t.length) {
    for (const n of [t.length - 1, t.length, t.length + 1]) d = Math.min(d, editDistance(t, word.slice(0, n), max));
  }
  return d <= max ? 0.55 - 0.1 * d : 0;
}

/** A part of a name's word (`humpParts`) counts a little less than a word of its own. */
const PART = 0.85;

interface Field {
  words: Word[];
  /** Its words' parts where a capital starts another (`humpParts`). */
  parts: Word[];
  /** Each name's words written together ("mercadopago"), so a name typed without its spaces is found. */
  compacts: string[];
  weight: number;
  slips: Slips;
  /** A one-letter word is found only at the start of a name's words. */
  short: boolean;
}

function field(texts: readonly string[], weight: number, slips: Slips, short: boolean): Field {
  const words: Word[] = [];
  const compacts: string[] = [];
  for (const text of texts) {
    const these = wordsOf(fold(text));
    words.push(...these);
    if (short && these.length > 1) compacts.push(these.map((w) => w.text).join(""));
  }
  return { words, parts: [], compacts, weight, slips, short };
}

/** The best a field does for a query word: its weight times its best word's match. */
function fieldScore(token: Token, f: Field) {
  if (token.text.length === 1 && !f.short) return 0;
  let best = 0;
  for (const w of f.words) best = Math.max(best, quality(token, w.text, f.slips));
  for (const p of f.parts) best = Math.max(best, PART * quality(token, p.text, f.slips));
  for (const c of f.compacts) {
    if (c === token.text) best = Math.max(best, 1);
    else if (c.startsWith(token.text)) best = Math.max(best, 0.7 + (0.2 * token.text.length) / c.length);
  }
  return best * f.weight;
}

/** Where a query word shows in the name (its start, a plural's whole word, inside it), for `marks`. */
function nameMark(token: Token, words: Word[]): [number, number] | null {
  const t = token.text;
  for (const w of words) if (w.text.startsWith(t)) return [w.start, w.start + t.length];
  for (const w of words) if (t.length >= 4 && w.text.length >= 4 && t.startsWith(w.text)) return [w.start, w.end];
  if (token.cjk || t.length >= 4) {
    for (const w of words) {
      const at = w.text.indexOf(t);
      if (at >= 0) return [w.start + at, w.start + at + t.length];
    }
  }
  return null;
}

/** Folded ranges as `text`'s own, joined where they touch, over a mark that combines with the letter before it. */
function marksIn(text: string, from: number[], ranges: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [s, e] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const start = from[s] ?? 0;
    let end = from[e] ?? text.length;
    while (end < text.length && /\p{M}/u.test(text[end] ?? "")) end++;
    const prev = out.at(-1);
    if (prev && start <= prev[1]) prev[1] = Math.max(prev[1], end);
    else out.push([start, end]);
  }
  return out;
}

/**
 * The services that match `query`, the closest first. Every word of a short query must be found, one word in two of a
 * longer one ("criar issue no github" still finds GitHub), each in the name (weighed most), a name it goes by, its
 * category, what it does, then its lighter words. An exact name comes first; equally close ones keep their order.
 */
export function rankStore<T>(items: readonly T[], query: string, docOf: (item: T) => StoreSearchDoc): StoreHit<T>[] {
  const tokens = tokensOf(query);
  if (tokens.length === 0) return [];
  const misses = Math.floor((tokens.length - 1) / 2);
  const whole = tokens.map((t) => t.text).join(" ");
  // What opens comes first, as on the store's shelves; a service coming soon only leads when its name is what was typed.
  const hits: (StoreHit<T> & { later: boolean })[] = [];
  for (const item of items) {
    const doc = docOf(item);
    const { folded, from } = foldWithMap(doc.name);
    const nameWords = wordsOf(folded);
    const parts = humpParts(doc.name, from, nameWords);
    const name: Field = {
      words: nameWords,
      parts,
      compacts: nameWords.length > 1 ? [nameWords.map((w) => w.text).join("")] : [],
      weight: 1,
      slips: "names",
      short: true,
    };
    const aliases = field(doc.aliases ?? [], 0.9, "names", true);
    const fields = [
      name,
      aliases,
      field(doc.category ? [doc.category] : [], 0.6, "names", false),
      field(doc.description ? [doc.description] : [], 0.45, "long", false),
      field(doc.words ?? [], 0.3, "none", false),
    ];
    let total = 0;
    let missed = 0;
    let named = true;
    const ranges: [number, number][] = [];
    for (const token of tokens) {
      const scores = fields.map((f) => fieldScore(token, f));
      const best = Math.max(...scores);
      if (best === 0) missed++;
      total += best;
      // Found best in a name: a slip in a name it goes by doesn't count when its category says it outright.
      if (!best || Math.max(scores[0] ?? 0, scores[1] ?? 0) < best) named = false;
      const mark = scores[0] ? nameMark(token, [...nameWords, ...parts]) : null;
      if (mark) ranges.push(mark);
    }
    if (missed > misses) continue;
    let score = total / tokens.length;
    const nameText = nameWords.map((w) => w.text).join(" ");
    const compact = whole.replace(/ /g, "");
    const exact = nameText === whole || name.compacts[0] === compact;
    if (exact) score += 1;
    else if (nameText.startsWith(whole) || name.compacts[0]?.startsWith(compact)) score += 0.5;
    if (
      (doc.aliases ?? []).some(
        (a) =>
          wordsOf(fold(a))
            .map((w) => w.text)
            .join(" ") === whole,
      )
    )
      score += 0.6;
    if (named && missed === 0) score += 0.25;
    hits.push({ item, score, marks: marksIn(doc.name, from, ranges), later: doc.soon === true && !exact });
  }
  // Array sort is stable: equally close services keep the order they came in.
  return hits.sort((a, b) => Number(a.later) - Number(b.later) || b.score - a.score).map(({ later: _, ...hit }) => hit);
}

/** `text` in parts, those inside `marks` marked: what a suggestion draws heavier. */
export function markedParts(text: string, marks: readonly [number, number][]): { text: string; mark: boolean }[] {
  const out: { text: string; mark: boolean }[] = [];
  let at = 0;
  for (const [start, end] of marks) {
    if (start > at) out.push({ text: text.slice(at, start), mark: false });
    if (end > start) out.push({ text: text.slice(start, end), mark: true });
    at = Math.max(at, end);
  }
  if (at < text.length || out.length === 0) out.push({ text: text.slice(at), mark: false });
  return out;
}
