/**
 * The custom kind (ADR 0324 §4, §5), without React: parts drawn top to bottom, at most two buttons at the foot, and
 * `data`, the named values the parts read and the buttons change. Checked here for the server, the agents' tools and
 * the apps alike; a press that changes data is applied here too (`pressCustom`), so the server and its tests share
 * one rule.
 */

/** A value of `data`: a number, a short text, a list of names, or a checklist. */
export type CustomValue = number | string | string[] | CustomCheck[];

export interface CustomCheck {
  text: string;
  done: boolean;
  /** Who it is for: a name, drawn as its initials. */
  who?: string;
}

export interface CustomListRow {
  text: string;
  meta?: string;
  tone?: "ok" | "warn";
}

/**
 * One part of the card, drawn in order. A part shows its own value or reads one of `data` by `key` (what buttons
 * change). Text written with `{key}` reads a value too.
 */
export type CustomPart =
  | { type: "number"; value?: number; key?: string; prefix?: string; unit?: string }
  | { type: "word"; text?: string; key?: string }
  | { type: "caption"; text: string }
  | { type: "countdown"; to?: string; key?: string; done?: string }
  | { type: "progress"; value?: number; key?: string; max?: number }
  | { type: "bars"; values: number[]; labels?: string[] }
  | { type: "line"; values: number[] }
  | { type: "dots"; values: number[]; columns?: number }
  | { type: "list"; rows: CustomListRow[] }
  | { type: "checklist"; key: string }
  | { type: "people"; names?: string[]; key?: string; caption?: string }
  | { type: "stars"; value?: number; key?: string }
  | { type: "tape" };

export type CustomPartType = CustomPart["type"];

export const CUSTOM_PART_TYPES = [
  "number",
  "word",
  "caption",
  "countdown",
  "progress",
  "bars",
  "line",
  "dots",
  "list",
  "checklist",
  "people",
  "stars",
  "tape",
] as const satisfies readonly CustomPartType[];

/**
 * What a button does: open an `https` address, go to a place in the app, ask an agent (its conversation opens with the
 * words ready to send), or change the widget's data (set values, add to numbers, pick one name of a list).
 */
export type CustomAction =
  | { open: string }
  | { go: string }
  | { ask: string; text: string }
  | { set: Record<string, number | string> }
  | { add: Record<string, number> }
  | { pick: string; into: string };

export interface CustomButton {
  label: string;
  /** The filled one: at most one (the first, when none says). */
  primary?: boolean;
  action: CustomAction;
}

export interface CustomWidgetSpec {
  kind: "custom";
  parts: CustomPart[];
  buttons?: CustomButton[];
  data?: Record<string, CustomValue>;
  /** What its agent says about it, in its balloon (as every kind's `note`). */
  note?: string;
}

export const CUSTOM_LIMITS = {
  parts: 8,
  buttons: 2,
  values: 16,
  /** A button's label, a word, a list's names. */
  label: 24,
  caption: 120,
  /** A text value of `data`. */
  value: 120,
  names: 8,
  /** A list of names in `data`, one of which `pick` may choose. */
  list: 24,
  rows: 8,
  rowText: 80,
  rowMeta: 24,
  checks: 8,
  points: 24,
  /** Dots: a row of results or a grid of hours. */
  dots: 120,
  columns: 24,
  affix: 12,
  unit: 16,
  url: 500,
  ask: 500,
  /** Keys a `set` or an `add` may change at once. */
  changes: 8,
} as const;

/** A place in the app a `go` button opens. */
export type GoTarget =
  | { kind: "agent"; handle: string }
  | { kind: "channel"; name: string }
  | { kind: "board"; id: string }
  | { kind: "tasks" }
  | { kind: "inbox" }
  | { kind: "home" };

const KEY_RE = /^[a-z][a-z0-9_]{0,31}$/;
const HANDLE_RE = /^@([a-z0-9][a-z0-9_-]{1,31})$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TEXT_KEY_RE = /\{([a-z][a-z0-9_]{0,31})\}/g;
/** A channel's name as the server keeps it (the engine's `CHANNEL_NAME_PATTERN`). */
const CHANNEL_RE = /^#([a-z0-9][a-z0-9_-]{0,79})$/;

/** A `go` button's place: an agent's conversation (`@handle`), a channel (`#name`), a board, or a page of the app. */
export function parseGoTarget(go: string): GoTarget | null {
  const t = go.trim();
  if (t === "tasks" || t === "inbox" || t === "home") return { kind: t };
  const handle = HANDLE_RE.exec(t.toLowerCase());
  if (handle?.[1]) return { kind: "agent", handle: handle[1] };
  const channel = CHANNEL_RE.exec(t.toLowerCase());
  if (channel?.[1]) return { kind: "channel", name: channel[1] };
  if (t.startsWith("board:") && UUID_RE.test(t.slice(6))) return { kind: "board", id: t.slice(6).toLowerCase() };
  return null;
}

/** An agent's handle in an `ask` button ("@nina" → "nina"), or null. */
export const askHandle = (ask: string): string | null => HANDLE_RE.exec(ask.trim().toLowerCase())?.[1] ?? null;

/** An address a button may open: `https` only, no credentials in it. Null when it isn't one. */
export function safeOpenUrl(raw: string): string | null {
  const t = raw.trim();
  if (!t || t.length > CUSTOM_LIMITS.url) return null;
  try {
    const url = new URL(t);
    if (url.protocol !== "https:" || url.username || url.password || !url.hostname.includes(".")) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** What a button does, as the apps group it: `change` goes to the server, the rest happen in the app. */
export function customActionKind(action: CustomAction): "open" | "go" | "ask" | "change" {
  if ("open" in action) return "open";
  if ("go" in action) return "go";
  if ("ask" in action) return "ask";
  return "change";
}

/** The keys `{key}` in a text names. */
export function textKeys(text: string): string[] {
  return [...text.matchAll(TEXT_KEY_RE)].map((m) => m[1] ?? "").filter(Boolean);
}

/**
 * A text with each `{key}` replaced by its value (`format` writes numbers in the reader's language; a list reads
 * as its count; a key with no value stays as written).
 */
export function fillText(
  text: string,
  data: Record<string, CustomValue> | undefined,
  format: (n: number) => string = String,
): string {
  return text.replace(TEXT_KEY_RE, (whole, key: string) => {
    const v = data?.[key];
    if (typeof v === "number") return format(v);
    if (typeof v === "string") return v;
    if (Array.isArray(v)) return format(v.length);
    return whole;
  });
}

/** A number part's value now: its own, or the one of `data` it reads. */
export function numberOf(part: { value?: number; key?: string }, data?: Record<string, CustomValue>): number | null {
  if (part.key !== undefined) {
    const v = data?.[part.key];
    return typeof v === "number" ? v : null;
  }
  return typeof part.value === "number" ? part.value : null;
}

/** A word or countdown part's text now: its own, or the one of `data` it reads. */
export function textOf(
  part: { text?: string; to?: string; key?: string },
  data?: Record<string, CustomValue>,
): string | null {
  if (part.key !== undefined) {
    const v = data?.[part.key];
    return typeof v === "string" ? v : null;
  }
  return part.text ?? part.to ?? null;
}

/** A list of names now: a people part's own, or the one of `data` it reads. */
export function namesOf(part: { names?: string[]; key?: string }, data?: Record<string, CustomValue>): string[] {
  if (part.key !== undefined) {
    const v = data?.[part.key];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  }
  return part.names ?? [];
}

/** A checklist's items now. */
export function checksOf(key: string, data?: Record<string, CustomValue>): CustomCheck[] {
  const v = data?.[key];
  return Array.isArray(v) ? v.filter((x): x is CustomCheck => typeof x === "object" && x !== null) : [];
}

/** Which button is the filled one: the first marked `primary`, else the first. */
export const primaryIndex = (buttons: readonly CustomButton[]): number => {
  const marked = buttons.findIndex((b) => b.primary === true);
  return marked >= 0 ? marked : 0;
};

/** The initials of a name ("Walter Lima" → "WL", "ana" → "A"). */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const first = words[0]?.[0] ?? "";
  const last = words.length > 1 ? (words[words.length - 1]?.[0] ?? "") : "";
  return `${first}${last}`.toUpperCase();
}

/** The words a custom widget draws with, in the reader's language (the apps fill them from `widgets.kindWords.*`). */
export interface CustomWords {
  /** Short labels below the clock's digits, in the reader's language. */
  units: Record<keyof TimeLeft, string>;
  /** A countdown whose time came, when its agent wrote nothing for it. */
  leftDone: string;
  /** Stars, for a screen reader: "4 of 5". */
  stars: (value: string) => string;
  /** A checklist, for a screen reader: "2 of 4". */
  checked: (done: number, total: number) => string;
}

/** A countdown's time left in whole days, hours, minutes and seconds. */
export interface TimeLeft {
  d: number;
  h: number;
  m: number;
  s: number;
}

export function timeLeft(ms: number): TimeLeft {
  const all = Math.max(0, Math.floor(ms / 1000));
  return {
    d: Math.floor(all / 86_400),
    h: Math.floor((all % 86_400) / 3600),
    m: Math.floor((all % 3600) / 60),
    s: all % 60,
  };
}

/** A day. Above it the least significant group counts minutes. */
export const DAY_MS = 86_400_000;

/** A single reading for the visible clock and its accessible name, on the web and phone (ADR 0324 §1). */
export function clockOf(ms: number, words?: CustomWords) {
  if (ms <= 0) return null;
  // Never show zero while the last second is still running.
  const t = timeLeft(Math.max(ms, 1000));
  const keys: (keyof TimeLeft)[] = t.d ? ["d", "h", "m"] : ["h", "m", "s"];
  const groups = keys.map((key) => ({
    key,
    digits: String(t[key]).padStart(2, "0"),
    unit: words?.units[key],
  }));
  return {
    groups,
    label: words
      ? keys.map((key) => `${words.units[key]}: ${t[key]}`).join(", ")
      : groups.map((g) => g.digits).join(":"),
    // The two separators together take the width of one digit.
    chars: groups.reduce((n, g) => n + g.digits.length, 1),
  };
}

/** Redraw only when a displayed group changes, including the switch from days to hours and the final word. */
export function countdownDelay(ms: number): number | null {
  if (ms <= 0) return null;
  if (ms <= 1000) return ms;
  return (ms % (ms >= DAY_MS ? 60_000 : 1000)) + 1;
}

// ── Checking a spec ──────────────────────────────────────────────────────────

type Check<T> = { ok: true; value: T } | { ok: false; error: string };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, Math.max(0, max - 1)).replace(/[\uD800-\uDBFF]$/, "");
  const space = cut.lastIndexOf(" ");
  const kept = space >= max / 2 ? cut.slice(0, space) : cut;
  return `${kept.replace(/[\s,;:–—-]+$/, "")}…`;
}

/** A trimmed string clipped to `max`, or null when it isn't text. */
function str(v: unknown, max: number): string | null {
  if (typeof v === "number" && Number.isFinite(v)) return clip(String(v), max);
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim();
  return t ? clip(t, max) : null;
}

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

/** `data`: at most 16 named values, each a number, a short text, a list of names or a checklist. */
function checkData(raw: unknown): Check<Record<string, CustomValue>> {
  if (raw === undefined || raw === null) return { ok: true, value: {} };
  if (!isObject(raw)) return fail("`data` is an object of named values.");
  const entries = Object.entries(raw);
  if (entries.length > CUSTOM_LIMITS.values) return fail(`\`data\` holds at most ${CUSTOM_LIMITS.values} values.`);
  const out: Record<string, CustomValue> = {};
  for (const [key, v] of entries) {
    if (!KEY_RE.test(key)) return fail(`\`data\` keys are lowercase words (a-z, 0-9, _): «${key}» isn't one.`);
    if (typeof v === "number") {
      if (!Number.isFinite(v)) return fail(`\`data.${key}\` is not a finite number.`);
      out[key] = v;
    } else if (typeof v === "string") {
      out[key] = clip(v.replace(/\s+/g, " ").trim(), CUSTOM_LIMITS.value);
    } else if (Array.isArray(v)) {
      if (v.every((x) => typeof x === "string")) {
        if (v.length > CUSTOM_LIMITS.list) return fail(`\`data.${key}\` lists at most ${CUSTOM_LIMITS.list} names.`);
        out[key] = v.map((x) => str(x, CUSTOM_LIMITS.label)).filter((x): x is string => x !== null);
      } else {
        if (v.length > CUSTOM_LIMITS.checks)
          return fail(`\`data.${key}\` holds at most ${CUSTOM_LIMITS.checks} items.`);
        const checks: CustomCheck[] = [];
        for (const c of v) {
          const text = isObject(c) ? str(c.text, CUSTOM_LIMITS.rowText) : null;
          if (!isObject(c) || text === null) {
            return fail(`\`data.${key}\` is a list of names, or a checklist of \`{ text, done, who? }\`.`);
          }
          const check: CustomCheck = { text, done: c.done === true };
          const who = str(c.who, CUSTOM_LIMITS.label);
          if (who) check.who = who;
          checks.push(check);
        }
        out[key] = checks;
      }
    } else {
      return fail(`\`data.${key}\` is a number, a text, a list of names or a checklist.`);
    }
  }
  return { ok: true, value: out };
}

type ValueKind = "number" | "text" | "names" | "checks";

function kindOf(v: CustomValue | undefined): ValueKind | null {
  if (typeof v === "number") return "number";
  if (typeof v === "string") return "text";
  if (Array.isArray(v)) return v.length === 0 || typeof v[0] === "string" ? "names" : "checks";
  return null;
}

/** A key a part or button reads: present in `data` with the kind it needs. */
function needKey(data: Record<string, CustomValue>, key: unknown, want: ValueKind, who: string): Check<string> {
  if (typeof key !== "string" || !KEY_RE.test(key)) return fail(`${who}'s \`key\` is a lowercase word of \`data\`.`);
  const have = kindOf(data[key]);
  if (have === null) return fail(`${who} reads \`data.${key}\`, which isn't in \`data\`: add it.`);
  // An empty list is both a list of names and a checklist with nothing in it yet.
  if (have !== want && !(have === "names" && want === "checks" && (data[key] as unknown[]).length === 0)) {
    return fail(`${who} reads \`data.${key}\` as a ${want}, but it is a ${have}.`);
  }
  return { ok: true, value: key };
}

/** Every `{key}` of a text names a value of `data`. */
function needTextKeys(data: Record<string, CustomValue>, text: string, who: string): string | null {
  for (const key of textKeys(text))
    if (data[key] === undefined) return `${who} reads {${key}}, which isn't in \`data\`.`;
  return null;
}

function numbersOf(v: unknown, max: number): number[] | null {
  if (!Array.isArray(v) || v.length > max) return null;
  const out: number[] = [];
  for (const x of v) {
    const n = num(x);
    if (n === null) return null;
    out.push(n);
  }
  return out;
}

const isTime = (v: string): boolean => v.length <= 40 && /^\d{4}-\d{2}-\d{2}T/.test(v) && !Number.isNaN(Date.parse(v));

/** One part, as kept, or why not. */
function checkPart(raw: unknown, data: Record<string, CustomValue>, at: number): Check<CustomPart> {
  const who = `Part ${at + 1}`;
  if (!isObject(raw)) return fail(`${who} is an object with a \`type\`.`);
  const type = raw.type;
  switch (type) {
    case "number": {
      const part: Extract<CustomPart, { type: "number" }> = { type };
      if (raw.key !== undefined) {
        const key = needKey(data, raw.key, "number", `${who} (number)`);
        if (!key.ok) return key;
        part.key = key.value;
      } else {
        const value = num(raw.value);
        if (value === null) return fail(`${who} (number) needs a numeric \`value\` or a \`key\` of \`data\`.`);
        part.value = value;
      }
      const prefix = str(raw.prefix, CUSTOM_LIMITS.affix);
      const unit = str(raw.unit, CUSTOM_LIMITS.unit);
      if (prefix) part.prefix = prefix;
      if (unit) part.unit = unit;
      return { ok: true, value: part };
    }
    case "word": {
      if (raw.key !== undefined) {
        const key = needKey(data, raw.key, "text", `${who} (word)`);
        return key.ok ? { ok: true, value: { type, key: key.value } } : key;
      }
      const text = str(raw.text, CUSTOM_LIMITS.label);
      if (text === null)
        return fail(`${who} (word) needs \`text\` (at most ${CUSTOM_LIMITS.label} characters) or a \`key\`.`);
      const missing = needTextKeys(data, text, `${who} (word)`);
      return missing ? fail(missing) : { ok: true, value: { type, text } };
    }
    case "caption": {
      const text = str(raw.text, CUSTOM_LIMITS.caption);
      if (text === null) return fail(`${who} (caption) needs \`text\`.`);
      const missing = needTextKeys(data, text, `${who} (caption)`);
      return missing ? fail(missing) : { ok: true, value: { type, text } };
    }
    case "countdown": {
      const part: Extract<CustomPart, { type: "countdown" }> = { type };
      if (raw.key !== undefined) {
        const key = needKey(data, raw.key, "text", `${who} (countdown)`);
        if (!key.ok) return key;
        if (!isTime(data[key.value] as string)) {
          return fail(`${who} (countdown) reads \`data.${key.value}\`: an ISO time like "2026-12-15T15:00:00-03:00".`);
        }
        part.key = key.value;
      } else {
        const to = typeof raw.to === "string" ? raw.to.trim() : "";
        if (!isTime(to)) return fail(`${who} (countdown) needs \`to\`: an ISO time like "2026-12-15T15:00:00-03:00".`);
        part.to = to;
      }
      const done = str(raw.done, CUSTOM_LIMITS.label);
      if (done) part.done = done;
      return { ok: true, value: part };
    }
    case "progress": {
      const part: Extract<CustomPart, { type: "progress" }> = { type };
      if (raw.key !== undefined) {
        const key = needKey(data, raw.key, "number", `${who} (progress)`);
        if (!key.ok) return key;
        part.key = key.value;
      } else {
        const value = num(raw.value);
        if (value === null) return fail(`${who} (progress) needs a numeric \`value\` (of \`max\`, 100 by default).`);
        part.value = value;
      }
      const max = num(raw.max);
      if (max !== null) {
        if (max <= 0) return fail(`${who} (progress)'s \`max\` is above 0.`);
        part.max = max;
      }
      return { ok: true, value: part };
    }
    case "bars": {
      const values = numbersOf(raw.values, CUSTOM_LIMITS.points);
      if (!values || values.length === 0) return fail(`${who} (bars) needs 1 to ${CUSTOM_LIMITS.points} \`values\`.`);
      const part: Extract<CustomPart, { type: "bars" }> = { type, values };
      if (raw.labels !== undefined && raw.labels !== null) {
        const labels = Array.isArray(raw.labels) ? raw.labels.map((l) => str(l, CUSTOM_LIMITS.label)) : null;
        if (!labels || labels.length !== values.length || labels.some((l) => l === null)) {
          return fail(`${who} (bars)'s \`labels\` name each value: one per value.`);
        }
        part.labels = labels as string[];
      }
      return { ok: true, value: part };
    }
    case "line": {
      const values = numbersOf(raw.values, CUSTOM_LIMITS.points);
      if (!values || values.length < 2) return fail(`${who} (line) needs 2 to ${CUSTOM_LIMITS.points} \`values\`.`);
      return { ok: true, value: { type, values } };
    }
    case "dots": {
      const values = numbersOf(raw.values, CUSTOM_LIMITS.dots);
      if (!values || values.length === 0) {
        return fail(
          `${who} (dots) needs 1 to ${CUSTOM_LIMITS.dots} \`values\`, each 0 to 1 (1 lit, 0 off; between, dimmer).`,
        );
      }
      const part: Extract<CustomPart, { type: "dots" }> = {
        type,
        values: values.map((v) => Math.max(0, Math.min(1, v))),
      };
      const columns = num(raw.columns);
      if (columns !== null) {
        if (!Number.isInteger(columns) || columns < 1 || columns > CUSTOM_LIMITS.columns) {
          return fail(`${who} (dots)'s \`columns\` is a whole number from 1 to ${CUSTOM_LIMITS.columns}.`);
        }
        part.columns = columns;
      }
      return { ok: true, value: part };
    }
    case "list": {
      if (!Array.isArray(raw.rows) || raw.rows.length === 0 || raw.rows.length > CUSTOM_LIMITS.rows) {
        return fail(`${who} (list) needs 1 to ${CUSTOM_LIMITS.rows} \`rows\`.`);
      }
      const rows: CustomListRow[] = [];
      for (const r of raw.rows) {
        const text = isObject(r) ? str(r.text, CUSTOM_LIMITS.rowText) : str(r, CUSTOM_LIMITS.rowText);
        if (text === null) return fail(`${who} (list): every row needs \`text\`.`);
        const row: CustomListRow = { text };
        if (isObject(r)) {
          const meta = str(r.meta, CUSTOM_LIMITS.rowMeta);
          if (meta) row.meta = meta;
          if (r.tone === "ok" || r.tone === "warn") row.tone = r.tone;
        }
        rows.push(row);
      }
      return { ok: true, value: { type, rows } };
    }
    case "checklist": {
      const key = needKey(data, raw.key, "checks", `${who} (checklist)`);
      return key.ok ? { ok: true, value: { type, key: key.value } } : key;
    }
    case "people": {
      const part: Extract<CustomPart, { type: "people" }> = { type };
      if (raw.key !== undefined) {
        const key = needKey(data, raw.key, "names", `${who} (people)`);
        if (!key.ok) return key;
        part.key = key.value;
      } else {
        const names = Array.isArray(raw.names)
          ? raw.names.map((n) => str(n, CUSTOM_LIMITS.label)).filter((n): n is string => n !== null)
          : [];
        if (names.length === 0 || names.length > CUSTOM_LIMITS.names) {
          return fail(
            `${who} (people) needs 1 to ${CUSTOM_LIMITS.names} \`names\`, or a \`key\` of a list in \`data\`.`,
          );
        }
        part.names = names;
      }
      const caption = str(raw.caption, CUSTOM_LIMITS.caption);
      if (caption) {
        const missing = needTextKeys(data, caption, `${who} (people)`);
        if (missing) return fail(missing);
        part.caption = caption;
      }
      return { ok: true, value: part };
    }
    case "stars": {
      if (raw.key !== undefined) {
        const key = needKey(data, raw.key, "number", `${who} (stars)`);
        return key.ok ? { ok: true, value: { type, key: key.value } } : key;
      }
      const value = num(raw.value);
      if (value === null) return fail(`${who} (stars) needs a \`value\` from 0 to 5.`);
      return { ok: true, value: { type, value: Math.max(0, Math.min(5, value)) } };
    }
    case "tape":
      return { ok: true, value: { type } };
    default:
      return fail(`${who}'s \`type\` is one of ${CUSTOM_PART_TYPES.join(", ")}.`);
  }
}

/** A button's action, as kept, or why not. */
function checkAction(raw: unknown, data: Record<string, CustomValue>, who: string): Check<CustomAction> {
  if (!isObject(raw)) return fail(`${who}'s \`action\` is one of open, go, ask, set, add or pick.`);
  if (raw.open !== undefined) {
    const url = typeof raw.open === "string" ? safeOpenUrl(raw.open) : null;
    return url ? { ok: true, value: { open: url } } : fail(`${who} opens an https address only.`);
  }
  if (raw.go !== undefined) {
    const go = typeof raw.go === "string" ? raw.go.trim() : "";
    return parseGoTarget(go)
      ? { ok: true, value: { go } }
      : fail(`${who} goes to "@handle" (an agent), "#channel", "board:<id>", "tasks", "inbox" or "home".`);
  }
  if (raw.ask !== undefined) {
    const ask = typeof raw.ask === "string" ? raw.ask.trim().toLowerCase() : "";
    const text = str(raw.text, CUSTOM_LIMITS.ask);
    if (!askHandle(ask) || text === null) return fail(`${who} asks an agent: \`{ ask: "@handle", text }\`.`);
    return { ok: true, value: { ask, text } };
  }
  if (raw.set !== undefined) {
    if (!isObject(raw.set)) return fail(`${who}'s \`set\` is \`{ key: value }\`.`);
    const entries = Object.entries(raw.set);
    if (entries.length === 0 || entries.length > CUSTOM_LIMITS.changes) {
      return fail(`${who} sets 1 to ${CUSTOM_LIMITS.changes} values.`);
    }
    const set: Record<string, number | string> = {};
    for (const [key, v] of entries) {
      const have = kindOf(data[key]);
      if (have === null) return fail(`${who} sets \`data.${key}\`, which isn't in \`data\`.`);
      if (have === "number" && num(v) !== null) set[key] = v as number;
      else if (have === "text" && typeof v === "string") set[key] = clip(v.trim(), CUSTOM_LIMITS.value);
      else return fail(`${who} sets \`data.${key}\` to a ${have === "number" ? "number" : "text"} only.`);
    }
    return { ok: true, value: { set } };
  }
  if (raw.add !== undefined) {
    if (!isObject(raw.add)) return fail(`${who}'s \`add\` is \`{ key: number }\`.`);
    const entries = Object.entries(raw.add);
    if (entries.length === 0 || entries.length > CUSTOM_LIMITS.changes) {
      return fail(`${who} adds to 1 to ${CUSTOM_LIMITS.changes} numbers.`);
    }
    const add: Record<string, number> = {};
    for (const [key, v] of entries) {
      if (kindOf(data[key]) !== "number")
        return fail(`${who} adds to \`data.${key}\`, which isn't a number of \`data\`.`);
      const n = num(v);
      if (n === null || n === 0) return fail(`${who} adds a number other than 0 to \`data.${key}\`.`);
      add[key] = n;
    }
    return { ok: true, value: { add } };
  }
  if (raw.pick !== undefined) {
    const from = needKey(data, raw.pick, "names", `${who} (pick)`);
    if (!from.ok) return from;
    const into = needKey(data, raw.into, "text", `${who} (pick's \`into\`)`);
    if (!into.ok) return into;
    return { ok: true, value: { pick: from.value, into: into.value } };
  }
  return fail(`${who}'s \`action\` is one of open, go, ask, set, add or pick.`);
}

/** The custom kind's fields as the server keeps them (`note` is checked by `validateWidgetSpec`), or why not. */
export function checkCustom(raw: Record<string, unknown>): Check<Omit<CustomWidgetSpec, "note">> {
  const data = checkData(raw.data);
  if (!data.ok) return data;
  if (!Array.isArray(raw.parts) || raw.parts.length === 0 || raw.parts.length > CUSTOM_LIMITS.parts) {
    return fail(`A custom widget needs 1 to ${CUSTOM_LIMITS.parts} \`parts\`.`);
  }
  const parts: CustomPart[] = [];
  for (const [i, p] of raw.parts.entries()) {
    const part = checkPart(p, data.value, i);
    if (!part.ok) return part;
    parts.push(part.value);
  }
  if (parts.every((p) => p.type === "tape")) return fail("A custom widget shows something besides the tape.");
  const spec: Omit<CustomWidgetSpec, "note"> = { kind: "custom", parts };
  if (raw.buttons !== undefined && raw.buttons !== null) {
    if (!Array.isArray(raw.buttons) || raw.buttons.length > CUSTOM_LIMITS.buttons) {
      return fail(`A custom widget has at most ${CUSTOM_LIMITS.buttons} \`buttons\`.`);
    }
    const buttons: CustomButton[] = [];
    for (const [i, b] of raw.buttons.entries()) {
      const who = `Button ${i + 1}`;
      const label = isObject(b) ? str(b.label, CUSTOM_LIMITS.label) : null;
      if (!isObject(b) || label === null) {
        return fail(`${who} needs a \`label\` of at most ${CUSTOM_LIMITS.label} characters and an \`action\`.`);
      }
      const missing = needTextKeys(data.value, label, who);
      if (missing) return fail(missing);
      const action = checkAction(b.action, data.value, who);
      if (!action.ok) return action;
      const button: CustomButton = { label, action: action.value };
      if (b.primary === true) button.primary = true;
      buttons.push(button);
    }
    if (buttons.filter((b) => b.primary).length > 1) return fail("At most one button is `primary`.");
    if (buttons.length > 0) spec.buttons = buttons;
  }
  if (Object.keys(data.value).length > 0) spec.data = data.value;
  return { ok: true, value: spec };
}

// ── A press ──────────────────────────────────────────────────────────────────

/** What a person pressed: a button (by its place), or a checklist's item. */
export type CustomPress = { button: number } | { check: { key: string; index: number } };

export type PressResult =
  | { ok: true; spec: CustomWidgetSpec; changed: string[] }
  | { ok: false; error: "not_a_change" | "no_such_button" | "no_such_item" | "nothing_to_pick" };

/** Keeps a sum free of float dust (0.1 + 0.2 is 0.3). */
const tidy = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * A press applied to a custom spec: a button's `set`, `add` or `pick`, or a checklist item's tick. Only the widget's
 * own data changes, by the rule its spec states (ADR 0324 §5). `pick` never chooses the name it chose last time when
 * it has another. `random` is `Math.random` outside tests.
 */
export function pressCustom(
  spec: CustomWidgetSpec,
  press: CustomPress,
  random: () => number = Math.random,
): PressResult {
  const data: Record<string, CustomValue> = { ...spec.data };
  if ("check" in press) {
    const items = checksOf(press.check.key, data);
    const item = items[press.check.index];
    const listed = spec.parts.some((p) => p.type === "checklist" && p.key === press.check.key);
    if (!listed || !item) return { ok: false, error: "no_such_item" };
    data[press.check.key] = items.map((c, i) => (i === press.check.index ? { ...c, done: !c.done } : c));
    return { ok: true, spec: { ...spec, data }, changed: [press.check.key] };
  }
  const button = spec.buttons?.[press.button];
  if (!button) return { ok: false, error: "no_such_button" };
  const action = button.action;
  if ("set" in action) {
    for (const [key, v] of Object.entries(action.set)) data[key] = v;
    return { ok: true, spec: { ...spec, data }, changed: Object.keys(action.set) };
  }
  if ("add" in action) {
    for (const [key, n] of Object.entries(action.add)) {
      const now = data[key];
      data[key] = tidy((typeof now === "number" ? now : 0) + n);
    }
    return { ok: true, spec: { ...spec, data }, changed: Object.keys(action.add) };
  }
  if ("pick" in action) {
    const names = namesOf({ key: action.pick }, data);
    if (names.length === 0) return { ok: false, error: "nothing_to_pick" };
    const last = data[action.into];
    const pool = names.length > 1 ? names.filter((n) => n !== last) : names;
    const chosen = pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))] ?? names[0] ?? "";
    data[action.into] = chosen;
    return { ok: true, spec: { ...spec, data }, changed: [action.into] };
  }
  return { ok: false, error: "not_a_change" };
}

/** The keys of `data` a raw spec's parts and buttons read, its texts' `{key}` included: loosely, before any check. */
function keysRead(raw: Record<string, unknown>): Set<string> {
  const keys = new Set<string>();
  const key = (v: unknown) => {
    if (typeof v === "string") keys.add(v);
  };
  const texts = (v: unknown) => {
    if (typeof v === "string") for (const k of textKeys(v)) keys.add(k);
  };
  for (const p of Array.isArray(raw.parts) ? raw.parts : []) {
    if (!isObject(p)) continue;
    key(p.key);
    texts(p.text);
    texts(p.caption);
  }
  for (const b of Array.isArray(raw.buttons) ? raw.buttons : []) {
    if (!isObject(b)) continue;
    texts(b.label);
    const a = b.action;
    if (!isObject(a)) continue;
    for (const changes of [a.set, a.add]) if (isObject(changes)) for (const k of Object.keys(changes)) keys.add(k);
    key(a.pick);
    key(a.into);
  }
  return keys;
}

/**
 * A refresh's raw spec over the data people left (ADR 0324 §5), before it is checked: what the agent gives wins, and a
 * value it leaves out keeps what people made of it, as long as the new parts or buttons still read it. Anything that
 * isn't a custom spec with data to keep comes back as it was.
 */
export function withKeptData(raw: unknown, before: CustomWidgetSpec | null): unknown {
  if (!isObject(raw) || raw.kind !== "custom" || !before?.data) return raw;
  if (raw.data !== undefined && raw.data !== null && !isObject(raw.data)) return raw;
  const data: Record<string, unknown> = { ...(isObject(raw.data) ? raw.data : {}) };
  const read = keysRead(raw);
  for (const [key, v] of Object.entries(before.data)) {
    if (data[key] === undefined && read.has(key) && Object.keys(data).length < CUSTOM_LIMITS.values) data[key] = v;
  }
  return { ...raw, data };
}

/** One line for a history row or a notification: its first number or word, with its first caption. */
export function customHeadline(spec: CustomWidgetSpec, format: (n: number) => string = String): string {
  const out: string[] = [];
  for (const part of spec.parts) {
    if (out.length >= 2) break;
    if (part.type === "number") {
      const n = numberOf(part, spec.data);
      if (n !== null)
        out.push(`${part.prefix ? `${part.prefix} ` : ""}${format(n)}${part.unit ? ` ${part.unit}` : ""}`);
    } else if (part.type === "word") {
      const t = textOf(part, spec.data);
      if (t) out.push(fillText(t, spec.data, format));
    } else if (part.type === "caption") {
      out.push(fillText(part.text, spec.data, format));
    } else if (part.type === "countdown") {
      const t = textOf(part, spec.data);
      if (t) out.push(t);
    } else if (part.type === "list") {
      out.push(part.rows.map((r) => r.text).join(" · "));
    }
  }
  return out.join(" · ");
}
