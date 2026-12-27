import { plainLines } from "./markdown";

export { slugify } from "@agenteschat/tokens/names";

/** `Íris B.` → `irisb`: an agent @handle (2–32 chars: a-z, 0-9, - or _; see HANDLE_PATTERN in the engine). */
export function handleFrom(name: string) {
  const base = name
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 32);
  return base.length >= 2 ? base : base.padEnd(2, "0");
}

/** No address has what mail apps and spreadsheets wrap addresses in (`<…>`, quotes, `mailto:`). */
export const EMAIL = /^[^\s@,;:<>()[\]"]+@[^\s@,;:<>()[\]"]+\.[^\s@,;:<>()[\]"]+$/;
export const isEmail = (value: string) => EMAIL.test(value.trim());

/**
 * Addresses typed or pasted, in order, once each, in lower case, each marked valid or not. Read the way mail apps
 * and spreadsheets copy them: `Ana Silva <ana@x.com>`, `"ana@x.com"`, `mailto:ana@x.com`. Once the text has an
 * address in brackets, the bare words around it are names, not addresses to check; a quoted name
 * (`"Silva, Ana" <…>`) always is.
 */
export function addressesIn(text: string): { email: string; valid: boolean }[] {
  const named = /<[^<>]*@[^<>]*>/.test(text);
  const seen = new Set<string>();
  const out: { email: string; valid: boolean }[] = [];
  for (const piece of text.match(/<[^<>]*>|"[^"]*"|[^\s,;<>"]+/g) ?? []) {
    const email = piece
      .replace(/^[<"'([]+|[>"')\].]+$/g, "")
      .trim()
      .replace(/^mailto:/i, "")
      .toLowerCase();
    const name = !email.includes("@") && (named || piece.startsWith('"'));
    if (!email || name || seen.has(email)) continue;
    seen.add(email);
    out.push({ email, valid: isEmail(email) });
  }
  return out;
}

/** `addressesIn` split into those that look right and those that don't, leaving out the ones in `already`. */
export function emailsFrom(text: string, already: readonly string[] = []): { valid: string[]; invalid: string[] } {
  const known = new Set(already.map((e) => e.toLowerCase()));
  const fresh = addressesIn(text).filter((a) => !known.has(a.email));
  return {
    valid: fresh.filter((a) => a.valid).map((a) => a.email),
    invalid: fresh.filter((a) => !a.valid).map((a) => a.email),
  };
}

/**
 * A JWT's claims, read as UTF-8 without checking its signature: never to trust them, only to tell what a token is
 * about. Undefined when it has none.
 */
export function jwtClaims(token: string): Record<string, unknown> | undefined {
  const payload = (token.split(".")[1] ?? "").replace(/-/g, "+").replace(/_/g, "/");
  try {
    const binary = atob(payload.padEnd(Math.ceil(payload.length / 4) * 4, "="));
    const claims: unknown = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0))));
    return claims !== null && typeof claims === "object" ? (claims as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The address in a JWT's `email` claim (an ID token's): only to name the address a sign-in was refused for. Undefined
 * when there is none.
 */
export function jwtEmail(token: string): string | undefined {
  const email = jwtClaims(token)?.email;
  return typeof email === "string" && isEmail(email) ? email : undefined;
}

/** Password rules from Better Auth (8–128 characters, nothing else). */
export function passwordState(password: string): "empty" | "short" | "long" | "ok" {
  if (password.length === 0) return "empty";
  if (password.length < 8) return "short";
  if (password.length > 128) return "long";
  return "ok";
}

/**
 * A name step holding a password (typed there, or filled in by a password manager): 8 or more characters with no
 * space, a digit (any script's) and a symbol. Hyphens, apostrophes, periods and middle dots are name characters, so
 * "Jean-Luc", "O'Neil", "Gal·la" or "ジョン・スミス2世" pass.
 */
export function looksLikePassword(name: string) {
  const n = name.trim();
  return n.length >= 8 && !/\s/.test(n) && /\p{Nd}/u.test(n) && /[^\p{L}\p{M}\p{N}\s'’.·・-]/u.test(n);
}

/** The password chosen is the name typed a step before: the name step got the password. */
export function nameIsPassword(name: string, password: string) {
  const n = name.trim();
  return n !== "" && n === password.trim();
}

/** "40", "40,5", "40.5" → 40.5; anything else → NaN. */
export function parseAmount(value: string) {
  const normalized = value.trim().replace(/\s/g, "").replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(normalized)) return Number.NaN;
  return Number(normalized);
}

/** Common misspellings of webmail domains (the sign-in screen offers the fix). */
const DOMAIN_TYPOS: Record<string, string> = {
  "gmial.com": "gmail.com",
  "gmai.com": "gmail.com",
  "gmal.com": "gmail.com",
  "gamil.com": "gmail.com",
  "gnail.com": "gmail.com",
  "gmail.con": "gmail.com",
  "gmail.co": "gmail.com",
  "gmail.com.br": "gmail.com",
  "hotmial.com": "hotmail.com",
  "hotmai.com": "hotmail.com",
  "hotmail.con": "hotmail.com",
  "outlok.com": "outlook.com",
  "outllok.com": "outlook.com",
  "outlook.con": "outlook.com",
  "yaho.com": "yahoo.com",
  "yahoo.con": "yahoo.com",
  "icloud.con": "icloud.com",
  "icoud.com": "icloud.com",
  "uol.com": "uol.com.br",
  "bol.com": "bol.com.br",
};

/** `ana@gmial.com` → `ana@gmail.com`; null when the domain looks right. */
export function emailTypoFix(email: string): string | null {
  const [user, domain, ...rest] = email.trim().toLowerCase().split("@");
  if (!user || !domain || rest.length) return null;
  const fixed = DOMAIN_TYPOS[domain];
  return fixed ? `${user}@${fixed}` : null;
}

/** Where to read the e-mail we just sent: the webmail of known domains ("Abrir o Gmail"). */
export function webmailOf(
  email: string,
): { name: "Gmail" | "Outlook" | "iCloud Mail" | "Yahoo Mail"; url: string } | null {
  const domain = email.trim().toLowerCase().split("@")[1] ?? "";
  if (domain === "gmail.com" || domain === "googlemail.com") return { name: "Gmail", url: "https://mail.google.com" };
  if (["outlook.com", "hotmail.com", "live.com", "msn.com", "outlook.com.br", "hotmail.com.br"].includes(domain))
    return { name: "Outlook", url: "https://outlook.live.com/mail" };
  if (["icloud.com", "me.com", "mac.com"].includes(domain))
    return { name: "iCloud Mail", url: "https://www.icloud.com/mail" };
  if (domain.startsWith("yahoo.")) return { name: "Yahoo Mail", url: "https://mail.yahoo.com" };
  return null;
}

/** The text ended as a sentence: a full stop added unless it already ends with one, "!", "?" or "…". */
export const endSentence = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);

/**
 * A path in a line of text that wraps after its separators, never inside a folder's or a file's name unless it must: a
 * zero-width space after each slash or backslash but a leading one, for text with no `<wbr>` (the phone's; the web's
 * `softBreaks`).
 */
export const breaksAfterSlashes = (text: string) => text.replace(/(?<=.[\\/])(?=.)/g, "\u200B");

/**
 * A domain or an address that wraps after its dots and its "@", never inside a word unless it must: a zero-width space
 * after each, for text with no `<wbr>` (the phone's; the web's `softBreaks(text, "@.")`). Only to draw: what is copied
 * has to be the plain one.
 */
export const breaksAfterDots = (domain: string) => domain.replace(/[@.](?=\S)/g, "$&\u200B");

/** `breaksAfterDots` for text that may hold an address or not (an account's name): with no "@" it stays as it is. */
export const breaksAfterAt = (email: string) => (email.includes("@") ? breaksAfterDots(email) : email);

/** `text` around the last `part` in it (a value put into a sentence): what comes before and after, or null. */
export function around(text: string, part: string): [before: string, after: string] | null {
  const at = part ? text.lastIndexOf(part) : -1;
  return at < 0 ? null : [text.slice(0, at), text.slice(at + part.length)];
}

const WORD_CHAR = /[\p{L}\p{N}]/u;
/** Where `word` first stands as a whole word in `text` ("Max" in "Max está", not in "Maximizando"), or -1. */
export function wordIndex(text: string, word: string): number {
  if (!word) return -1;
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    if (!WORD_CHAR.test(text[at - 1] ?? "") && !WORD_CHAR.test(text[at + word.length] ?? "")) return at;
  }
  return -1;
}

/**
 * `text` cut where each of `names` first stands as a word (`wordIndex`), in order of where they stand: the plain
 * pieces as strings, each name found as its index in `names` (where a face goes before it). A name already used, or
 * inside an earlier one, is left as text.
 */
export function splitAtNames(text: string, names: readonly string[]): (string | number)[] {
  const found = names
    .map((name, i) => ({ i, at: wordIndex(text, name), len: name.length }))
    .filter((f) => f.at >= 0 && names.indexOf(names[f.i] ?? "") === f.i)
    .sort((a, b) => a.at - b.at || b.len - a.len);
  const out: (string | number)[] = [];
  let at = 0;
  for (const f of found) {
    if (f.at < at) continue;
    if (f.at > at) out.push(text.slice(at, f.at));
    out.push(f.i);
    at = f.at + f.len;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** Where a shortened text may stop with nothing added: a sentence's end, or a line's. */
const STOPS = /[.!?…](?=\s)|\n/g;

/**
 * The start of a Markdown text in plain words (`plainLines`), in at most `lines` lines and `max` characters:
 * whole lines and sentences while they fit, so a full stop is never followed by an ellipsis. A first sentence
 * longer than that is cut at a word, with "…".
 */
export function excerpt(text: string, max: number, lines = 3) {
  const whole = plainLines(text).slice(0, lines).join("\n");
  if (whole.length <= max) return whole;
  let end = 0;
  for (const stop of whole.matchAll(STOPS)) {
    const at = stop.index + (stop[0] === "\n" ? 0 : 1);
    if (at > max) break;
    end = at;
  }
  if (end > 0) return whole.slice(0, end).trimEnd();
  const cut = whole.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > 0 ? cut.slice(0, space) : cut).replace(/[\s,;:]+$/, "")}…`;
}

/**
 * A text in parts of at most `max` characters, cut at a line's end, else at a space: drawn one under another they read
 * as the whole. For a view that draws nothing past a height (a phone's text).
 */
export function textParts(text: string, max = 2000): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const head = rest.slice(0, max + 1);
    const line = head.lastIndexOf("\n");
    const at = line > 0 ? line : head.lastIndexOf(" ");
    // No place to cut: between two characters, never inside one.
    const end = at > 0 ? at : /[\uD800-\uDBFF]$/.test(rest.slice(0, max)) ? max - 1 : max;
    parts.push(rest.slice(0, end));
    rest = rest.slice(at > 0 ? end + 1 : end);
  }
  return [...parts, rest];
}

export { matchesName } from "@agenteschat/tokens/names";

/** Text made safe inside HTML, as text or as an attribute value (quoted either way). */
export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Controls, zero-width, bidi, filler, variation and tag characters: they change how text looks without being seen. */
const INVISIBLE: readonly [from: number, to: number][] = [
  [0x0, 0x1f],
  [0x7f, 0x9f],
  [0xad, 0xad],
  [0x34f, 0x34f],
  [0x61c, 0x61c],
  [0x115f, 0x1160],
  [0x180b, 0x180f],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x206f],
  // A Braille cell with no dots and a Korean letter's empty place: letters to every rule, blank to the eye.
  [0x2800, 0x2800],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xe0000, 0xe0fff],
];

const isInvisible = (c: string) => {
  const code = c.codePointAt(0) ?? 0;
  return INVISIBLE.some(([from, to]) => code >= from && code <= to);
};

/** Text with every invisible character written out as `\u{…}`, so an address can't pass for another. */
export const visibleText = (text: string) =>
  [...text].map((c) => (isInvisible(c) ? `\\u{${c.codePointAt(0)?.toString(16)}}` : c)).join("");

/** Characters that only set a text's direction: they can make a value read in another order than it is sent in. */
const DIRECTION = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** A value as it is sent, its direction characters written out (`visibleText`). Its line breaks stay. */
export const sentText = (text: string) => text.replace(DIRECTION, visibleText);

/**
 * `sentText` on one line, for a title or a label: a line break in a value never starts a line of its own there. Empty
 * for one with nothing to see in it. Other invisible characters stay: emoji and some scripts are written with them.
 */
export const sentLine = (text: string) =>
  [...text].every((c) => isInvisible(c) || !c.trim()) ? "" : sentText(text).replace(/\s+/g, " ").trim();

/**
 * A file's name to save it under, with nothing in it that can't be seen, so it ends as it reads. A joiner stays between
 * two letters or emoji that may need it, as in Persian. Empty for one with nothing to see in it.
 */
export const savedFileName = (name: string) => {
  const chars = [...oneSpaced(name)];
  const mayJoin = (c = "") => c > "\u007f";
  return chars
    .filter((c, i) => !isInvisible(c) || (/[\u200c\u200d]/.test(c) && mayJoin(chars[i - 1]) && mayJoin(chars[i + 1])))
    .join("")
    .trim();
};

const oneSpaced = (text: string) => text.replace(/\s+/g, " ").trim();

/** From this length a text found word for word is the same text, wherever it was cut. */
const SURE_PIECE_CHARS = 40;

/**
 * Whether `whole` already holds `part` word for word (line breaks and extra spaces aside), as whole words: "Ok" is
 * not in "Okay", "Vou ver." is not in "Vou verificar". A long piece counts even cut mid-word: a stream's cuts fall there.
 */
export function holdsText(whole: string, part: string) {
  const w = oneSpaced(whole);
  const p = oneSpaced(part);
  if (p.length >= SURE_PIECE_CHARS && w.includes(p)) return true;
  for (let at = w.indexOf(p); at >= 0; at = w.indexOf(p, at + 1)) {
    if (!WORD_CHAR.test(w[at - 1] ?? "") && !WORD_CHAR.test(w[at + p.length] ?? "")) return true;
  }
  return false;
}
