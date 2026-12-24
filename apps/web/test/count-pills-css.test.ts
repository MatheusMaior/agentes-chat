import { expect, test } from "bun:test";
import { builtCss, rules, topLevel } from "./built-css";

const css = topLevel(
  await builtCss(
    "src/styles.css",
    "src/components/channel-header.css",
    "src/components/notice-island.css",
    "src/components/computer-queue.css",
  ),
);
const last = (selector: string, property: string) =>
  rules(css)
    .filter((r) => r.selectors.includes(selector))
    .flatMap((r) => r.declarations)
    .filter(([p]) => p === property)
    .at(-1)?.[1];

test("every count pill centres its figures' own box, and the production build keeps it", () => {
  for (const pill of [".ac-count", ".ac-countchip"]) {
    expect([pill, last(pill, "display"), last(pill, "align-content"), last(pill, "text-align")]).toEqual([
      pill,
      "inline-block",
      "center",
      "center",
    ]);
    expect([pill, last(pill, "text-box")]).toEqual([pill, "trim-both cap alphabetic"]);
  }
  // The pills that size themselves (the sidebar's red count, the rail's, the header's threads count, the island's +N)
  // set no line height or display of their own: either would undo the centring.
  const own = rules(css).filter((r) =>
    r.selectors.some((s) => /sidebar__unread|\.ac-count\b|channel__icon-count|ni__count/.test(s)),
  );
  const undo = own.flatMap((r) =>
    r.declarations
      .filter(([p, v]) => p === "line-height" || p === "place-items" || (p === "display" && v !== "none"))
      .map(([p, v]) => `${r.selectors.join(",")} ${p}:${v}`),
  );
  expect(undo.filter((d) => !d.startsWith(".ac-count,.ac-countchip "))).toEqual([]);
});

test("in the build the sidebar's unread count keeps its red, after the kit's neutral count", () => {
  const painted = (selector: string) =>
    rules(css).findLastIndex((r) => r.selectors.includes(selector) && r.declarations.some(([p]) => p === "background"));
  expect(painted(".sidebar__unread")).toBeGreaterThan(painted(".ac-count"));
});

test("a pressable button is never a pill: no app sheet rounds an .ac-btn fully, but a circle or one nested in a capsule", async () => {
  const { readFileSync } = await import("node:fs");
  const { Glob } = await import("bun");
  // Icon-only buttons drawn as circles over a picture (a profile's banner, the jump to the latest message).
  const circles = new Set([".channel__latest-btn.ac-btn", ".mcard__act.ac-btn"]);
  const pills: string[] = [];
  for (const file of new Glob("src/**/*.css").scanSync({ cwd: `${import.meta.dir}/..` })) {
    const text = readFileSync(`${import.meta.dir}/../${file}`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [, selector = "", body = ""] of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const sel = selector.trim();
      if (!sel.includes(".ac-btn") || circles.has(sel)) continue;
      if (/border-radius:\s*(999px|9999px|50%|var\(--radius-full\))/.test(body)) pills.push(`${file}: ${sel}`);
    }
  }
  expect(pills).toEqual([]);
});
