import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * The shared client runs in the browser and in React Native (ADR 0035): no
 * DOM, no browser storage, no web-only packages. Platform effects come in as
 * options (`onAgentReaction`, `createSocket`, `fetch`, `headers`).
 */
const SRC = join(import.meta.dir, "..", "src");
/** Text, not code the client runs: the script of a block's own sandboxed page (ADR 0113). */
const PAGE_TEXT = new Set(["lib/block-kit.ts"]);
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(ts|tsx|js|jsx)$/.test(path) ? [path] : [];
  });

const FORBIDDEN: [RegExp, string][] = [
  // After a dot it is a property path ("aiAccounts.usage.window.five_hour"), never the global.
  [/(?<!\.)\bwindow\s*[.[]/, "window"],
  [/\btypeof\s+window\b/, "window"],
  [/\bglobalThis\.window\b/, "window"],
  [/\bdocument\s*[.[]/, "document"],
  [/\btypeof\s+document\b/, "document"],
  [/\blocalStorage\b/, "localStorage"],
  [/\bsessionStorage\b/, "sessionStorage"],
  [/\bnavigator\s*\./, "navigator"],
  [/\bimport\.meta\.env\b/, "import.meta.env (Vite)"],
  [/\b(HTMLElement|HTMLCanvasElement|HTMLInputElement|FileList|MutationObserver|IntersectionObserver)\b/, "DOM type"],
  [/from\s+["']react-dom(\/[^"']*)?["']/, "react-dom"],
  // Only the plain TypeScript entry points checked below can be shared with the client.
  [
    /from\s+["']@agenteschat\/ui(?!\/(?:markdown|agent-talk|bounded-map|camera\/catalog|chart-block|meeting-link|plan-state|presence\/status-icons|recurrence|search|timezones|usage\/poster-data|widgets\/(?:custom|look|spec))["'])(\/[^"']*)?["']/,
    "@agenteschat/ui",
  ],
  [/from\s+["']@tanstack\/react-router["']/, "@tanstack/react-router (web routing)"],
  [/from\s+["']react-i18next["']/, "react-i18next (each app sets up i18n)"],
  [/from\s+["']@\//, "the web app's @/ alias"],
];

/** Comments may talk about the browser; code may not use it. */
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");

describe("@agenteschat/client stays platform-neutral", () => {
  test("no DOM, browser storage, react-dom or @agenteschat/ui in src", () => {
    const offenders: string[] = [];
    for (const f of files(SRC)) {
      if (PAGE_TEXT.has(relative(SRC, f))) continue;
      const source = code(readFileSync(f, "utf8"));
      for (const [re, what] of FORBIDDEN) {
        const m = re.exec(source);
        if (m) offenders.push(`${relative(SRC, f)}:${source.slice(0, m.index).split("\n").length} ${what}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test.each([
    ["markdown.ts", ["@agenteschat/i18n/everyone", "@agenteschat/tokens/handle-end"]],
    ["agent-talk.ts", ["./markdown", "./widgets/spec"]],
    ["widgets/spec.ts", ["./custom", "./custom"]],
    ["widgets/custom.ts", ["../channel-refs"]],
    ["widgets/look.ts", ["../sky/bayer", "./spec"]],
    ["sky/bayer.ts", []], // Transitive dependency of widgets/look, not a client entry point.
    ["bounded-map.ts", []],
    ["camera/catalog.ts", []],
    ["chart-block.ts", []],
    ["meeting-link.ts", []],
    ["plan-state.ts", []],
    ["presence/status-icons.ts", []],
    ["recurrence.ts", []],
    ["timezones.ts", ["./search"]],
    ["usage/poster-data.ts", ["../agent/engine.js"]], // Types alone.
    // Folds case and accents for every search: the store's ranking (`lib/store-search.ts`) and timezones read it.
    ["search.ts", []],
  ])("@agenteschat/ui's %s, shared with it, holds to the same rules", (file, imports) => {
    const source = code(readFileSync(join(SRC, "..", "..", "ui", "src", file), "utf8"));
    expect(FORBIDDEN.filter(([re]) => re.test(source)).map(([, what]) => what)).toEqual([]);
    expect([...source.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1])).toEqual(imports);
  });

  test("no .tsx: shared code builds elements without JSX", () => {
    expect(files(SRC).filter((f) => f.endsWith(".tsx"))).toEqual([]);
  });
});
