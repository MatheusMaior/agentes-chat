import { runScript, SCRIPT_LIMITS, ScriptError } from "../routine-scripts/sandbox";

/**
 * A plan's `script` step (ADR 0332): JavaScript the agent wrote for the same moves over and over (every slide of a
 * carousel, every page of a list), run once instead of a turn of its model per move. It runs in the interpreter
 * routine scripts run in (ADR 0317), inside this server, never in the page: no DOM, network, cookies or timers. All it
 * has is `page`, whose every call is one of the plan's own moves (`PageMoves`), so a click finds, waits, stops and
 * is refused as a step's does. It looks and moves; what types, sends, pays or deletes is a step of its own.
 */

export const PAGE_SCRIPT_LIMITS = {
  /** Calls to `page` in one script. */
  calls: 300,
  /** What it returns, in characters. */
  returnChars: 40_000,
  /** Longest one `page.wait` or `page.waitFor` waits, in ms. */
  waitMs: 10_000,
} as const;

/** All a script has, as it is told to one that reached for something else. */
const PAGE_HAS =
  "open(url), click(name, nth), press(key), scroll(pixels), wait(ms), waitFor(css), text(css), all(css) and url()";

/** What a script asks the page for: the first match's text (the whole page without `css`), or every match. */
export interface PageQuery {
  css: string | null;
  all: boolean;
  /** Characters (or matches) already read: a long page comes in parts. */
  from: number;
}
/** One element as a script reads it: what it shows and where it points, never what is typed in it. */
export interface PageItem {
  text: string;
  label?: string;
  href?: string;
  src?: string;
  alt?: string;
  /** A video's or a sound's length. */
  seconds?: number;
  hidden?: true;
}
export type PageAnswer =
  /** `null`: nothing matches, which an empty text would hide. */
  | { text: string | null; more?: boolean }
  | { items: PageItem[]; more?: boolean }
  /** `secret`: the page holds a typed password or code; `selector`: not a CSS selector. */
  | { problem: "secret" | "selector" };

/** The plan's moves, as a script's `page` makes them. Each throws, in words for the agent, what stopped it. */
export interface PageMoves {
  open(url: string): Promise<string | null>;
  /** False when nothing on the page has that name. */
  click(name: string, nth: number): Promise<boolean>;
  press(key: string): Promise<void>;
  scroll(pixels: number): Promise<void>;
  wait(ms: number): Promise<void>;
  waitFor(css: string, ms: number): Promise<boolean>;
  read(query: PageQuery): Promise<PageAnswer>;
  url(): Promise<string | null>;
}

export type PageScriptOutcome =
  | { ok: true; returned: string; cut: boolean }
  /** What it said is the script's own words, or the page's: untrusted. */
  | { ok: false; error: string; logs: string[] };

/** `page`, built inside the interpreter on the one function the host gives. The agent's code starts on the second line. */
const wrap = (code: string) =>
  `export default async function ({ tools, report }) { const ask = async (op, input) => { const { data } = await tools.page({ op, ...input }); if (data.error !== undefined) throw new Error(data.error); return data.value; }; const read = async (css, all) => { let out = all ? [] : ""; for (;;) { const part = await ask("read", { css: css ?? null, all, from: out.length }); if (all) out.push(...part.items); else if (part.text === null) return null; else out += part.text; if (!part.more) return out; } }; const known = Object.freeze({ open: (url) => ask("open", { url }), click: (name, nth = 0) => ask("click", { name, nth }), press: (key) => ask("press", { key }), scroll: (pixels = 800) => ask("scroll", { pixels }), wait: (ms = 500) => ask("wait", { ms }), waitFor: (css, ms = 5000) => ask("waitFor", { css, ms }), text: (css) => read(css, false), all: (css) => read(css, true), url: () => ask("url", {}) }); const page = new Proxy(known, { get(target, key) { if (typeof key !== "string" || key in target || key === "then" || key === "toJSON") return target[key]; throw new TypeError("page has no " + key + ": it has ${PAGE_HAS}"); } }); const out = await (async (page) => {
${code}
})(page); const said = typeof out === "string" ? out : JSON.stringify(out ?? null); const cut = said.length > ${PAGE_SCRIPT_LIMITS.returnChars}; return report((cut ? "1" : "0") + said.slice(0, ${PAGE_SCRIPT_LIMITS.returnChars})); }`;

/**
 * An error's place as a line of the agent's own code; none for one thrown inside `page`. A name that isn't there
 * (`document`, `fetch`) comes with what is, so the next script is right.
 */
const placed = (error: string) => {
  const at = error.replace(/ \(at (?:[^()]* \()?routine\.js:(\d+)(?::\d+)?\)+/, (_all, line: string) =>
    Number(line) > 1 ? ` (line ${Number(line) - 1})` : "",
  );
  return /^ReferenceError: .* is not defined/.test(at)
    ? `${at}. A script has no DOM and no network, only \`page\`: ${PAGE_HAS}`
    : at;
};

/** A click's name written as a CSS selector, or as another browser tool's: no control is called that. */
export const looksLikeSelector = (name: string) =>
  /\[[\w-]+\s*[~^$*|]?=|:(?:has-text|text-is|text|contains|has|nth-[a-z-]+)\(|^[.#][\w-]+$|^[a-z]+[.#][\w-]+$/.test(
    name,
  );

const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : fallback);
const waitOf = (v: unknown) => Math.min(PAGE_SCRIPT_LIMITS.waitMs, Math.max(0, num(v, 500)));

/** Every word in what a call answers, a line each: a text, an address, a read's elements, an error. */
const wordsIn = (value: unknown): string =>
  typeof value === "string"
    ? value
    : value && typeof value === "object"
      ? Object.values(value).map(wordsIn).filter(Boolean).join("\n")
      : "";

/** One call of `page`'s, checked and made. */
async function move(moves: PageMoves, input: Record<string, unknown>): Promise<unknown> {
  switch (input.op) {
    case "open":
      return moves.open(str(input.url).trim());
    case "click":
      return moves.click(str(input.name).trim(), Math.max(0, num(input.nth, 0)));
    case "press":
      return moves.press(str(input.key).trim());
    case "scroll":
      return moves.scroll(num(input.pixels, 800));
    case "wait":
      return moves.wait(waitOf(input.ms));
    case "waitFor":
      return moves.waitFor(str(input.css), waitOf(input.ms));
    case "url":
      return moves.url();
    case "read": {
      const css = str(input.css).trim() || null;
      const answer = await moves.read({ css, all: input.all === true, from: Math.max(0, num(input.from, 0)) });
      if (!("problem" in answer)) return answer;
      throw new Error(
        answer.problem === "secret"
          ? "this page holds a typed password or code, so a script can't read it: finish signing in with steps of their own first"
          : `"${css}" is not a CSS selector`,
      );
    }
    default:
      throw new Error("page can't do that");
  }
}

/** Runs one script on the plan's moves. Never throws: what went wrong is the outcome. */
export async function runPageScript(
  code: string,
  moves: PageMoves,
  options: {
    signal?: AbortSignal;
    /** What the script is about to be told, whichever call answers it: all it can put in an address it makes. */
    onTold?: (text: string) => void;
  } = {},
): Promise<PageScriptOutcome> {
  if (code.length > SCRIPT_LIMITS.codeChars) {
    return { ok: false, error: `The script is longer than ${SCRIPT_LIMITS.codeChars} characters.`, logs: [] };
  }
  const now = new Date().toISOString();
  // One move at a time, however the script calls them: the page is one.
  let last: Promise<unknown> = Promise.resolve();
  try {
    const { ending } = await runScript(wrap(code), {
      state: {},
      times: { now, dueAt: now, lastRunAt: null },
      limits: { calls: PAGE_SCRIPT_LIMITS.calls, reportChars: PAGE_SCRIPT_LIMITS.returnChars + 1 },
      host: {
        tools: ["page"],
        signal: options.signal,
        async call(_name, input, signal) {
          const mine = last.then(() => {
            // Ended meanwhile (a limit, a stop): nothing more touches the page.
            if (signal.aborted) throw new Error("the script ended");
            return move(moves, input);
          });
          last = mine.catch(() => {});
          // A move that failed goes in as a value: the script may catch it and go on, as a plan can't.
          const data = await mine.then(
            (value) => ({ value: value ?? null }),
            (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }),
          );
          const told = wordsIn(data);
          if (told) options.onTold?.(told);
          return { text: "", data, isError: false };
        },
      },
    });
    if (ending.kind !== "report") return { ok: false, error: "The script didn't return.", logs: [] };
    return { ok: true, returned: ending.message.slice(1), cut: ending.message.startsWith("1") };
  } catch (error) {
    // The move still out finishes before the plan goes on: nothing of the script's acts after it.
    await last;
    if (error instanceof ScriptError) return { ok: false, error: placed(error.message), logs: error.logs };
    return { ok: false, error: error instanceof Error ? error.message : String(error), logs: [] };
  }
}
