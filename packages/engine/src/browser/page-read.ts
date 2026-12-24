import type { PageAnswer, PageItem, PageQuery } from "../screen/script";

/**
 * What a script reads of a page (ADR 0332): the text that shows, or every element a CSS selector matches, as plain
 * strings. The only code of a script's that runs in the page, and it is ours: the agent's own JavaScript stays in the
 * server's interpreter. It never reads what is typed in a field, a cookie or the page's storage, and reads nothing
 * while the page holds a password or a code someone typed.
 *
 * It runs as the page's own script (`agent-browser eval`), so it reads no global but `win`: `pageReadScript` sends its
 * source.
 */
export function readInPage(win: ReadPage, query: PageQuery): PageAnswer {
  /** Characters of one answer: under what the computer lets a command return (50,000), JSON's own marks included. */
  const ROOM = 40_000;
  const doc = win.document;
  const SECRETS =
    'input[type="password"],input[autocomplete~="one-time-code"],input[autocomplete~="current-password"],input[autocomplete~="new-password"]';
  if (Array.from(doc.querySelectorAll(SECRETS)).some((e) => Boolean(e.value))) return { problem: "secret" };
  let found: PageNode[];
  try {
    found = query.css === null ? [doc.body] : Array.from(doc.querySelectorAll(query.css));
  } catch {
    return { problem: "selector" };
  }
  const textOf = (e: PageNode) => (e.innerText ?? e.textContent ?? "").trim();
  if (!query.all) {
    const first = found[0];
    if (!first) return { text: null };
    const text = textOf(first);
    // Cut by its length as JSON: a page of quotes or line breaks takes more room than its characters.
    let end = Math.min(text.length, query.from + ROOM);
    while (JSON.stringify(text.slice(query.from, end)).length > ROOM + 2) {
      end = query.from + Math.floor((end - query.from) * 0.8);
    }
    return { text: text.slice(query.from, end), ...(end < text.length ? { more: true } : {}) };
  }
  const items: PageItem[] = [];
  let used = 0;
  for (const e of found.slice(query.from)) {
    const item: PageItem = { text: textOf(e).slice(0, 4000) };
    const add = (key: "label" | "href" | "src" | "alt", value: unknown) => {
      if (typeof value === "string" && value && !value.startsWith("data:")) item[key] = value.slice(0, 2000);
    };
    add("label", e.getAttribute("aria-label") ?? e.getAttribute("title"));
    add("href", e.href);
    add("src", e.currentSrc || e.src);
    add("alt", e.alt);
    if (typeof e.duration === "number" && Number.isFinite(e.duration)) item.seconds = Math.round(e.duration);
    if (e.checkVisibility && !e.checkVisibility()) item.hidden = true;
    used += JSON.stringify(item).length + 1;
    if (used > ROOM && items.length > 0) return { items, more: true };
    items.push(item);
  }
  return { items };
}

/** What `readInPage` uses of the page (the engine compiles without the DOM's types). */
interface PageNode {
  innerText?: string;
  textContent: string | null;
  value?: string;
  href?: unknown;
  src?: unknown;
  currentSrc?: unknown;
  alt?: unknown;
  duration?: unknown;
  getAttribute(name: string): string | null;
  checkVisibility?(): boolean;
}
export interface ReadPage {
  document: { body: PageNode; querySelectorAll(selector: string): ArrayLike<PageNode> };
}

/** A value as JavaScript source, whatever it holds: nothing in it can end the script it is put in. */
const literal = (value: unknown) =>
  JSON.stringify(value).replace(/[<>\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

/** The page script that runs `readInPage` (`agent-browser eval`): its source, standalone, its answer as one string. */
export const pageReadScript = (query: PageQuery) =>
  `JSON.stringify((${readInPage.toString()})(window, ${literal(query)}))`;

/** Resolves once `css` matches something, or after `ms`: a script's `page.waitFor`. */
export const pageWaitScript = (css: string, ms: number) =>
  `new Promise((resolve) => { const until = Date.now() + ${ms}; const look = () => { let hit = null; try { hit = document.querySelector(${literal(css)}); } catch { return resolve(false); } if (hit) resolve(true); else if (Date.now() >= until) resolve(false); else setTimeout(look, 100); }; look(); })`;
