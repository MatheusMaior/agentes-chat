import { expect, test } from "bun:test";
import { join } from "node:path";
import { atRule, builtCss, declarations, topLevel } from "./built-css";

const SRC = join(import.meta.dir, "../src");
const DESKTOP = "components/desktop/desktop.css";

/**
 * Declarations as `property:value`, spaces out, as the minifier may write them: it drops what it may, and writes a
 * `place-self` with its value twice.
 */
const squeeze = (list: (readonly [string, string])[]) =>
  list.map(([p, v]) => `${p}:${v.replace(/\s+/g, "")}`.replace(/^(place-self:)(\w+)\2$/, "$1$2"));

const builds = new Map<string, Promise<string>>();
const built = (input: string) => {
  if (!builds.has(input)) builds.set(input, builtCss(input));
  return builds.get(input) as Promise<string>;
};

/**
 * What `file` (under src) declares for `selector`, at every width or inside `block` (`@media …`, `@supports …`), all of
 * it in the build of `input` too, but for what `except` names, which a test checks by its own measure. Returns what
 * ships.
 */
async function ships(file: string, input: string, selector: string, block?: string, except: string[] = []) {
  const only = (css: string) => (block ? atRule(css, block) : topLevel(css));
  const written = squeeze(declarations(only(await Bun.file(join(SRC, file)).text()), selector));
  const shipped = squeeze(declarations(only(await built(input)), selector));
  const kept = written.filter((d) => !except.some((p) => d.startsWith(`${p}:`)));
  expect({ selector, written: written.length > 0 }).toEqual({ selector, written: true });
  expect({ selector, shipped }).toEqual({ selector, shipped: expect.arrayContaining(kept) });
  return shipped;
}

test("watching or in control, the person's own pointer ships over the screen, past noVNC's inline cursor", async () => {
  const shipped = await ships(DESKTOP, `src/${DESKTOP}`, ".dsk-screen canvas");
  expect(shipped).toContain("cursor:default!important");
});
