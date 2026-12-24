import { expect, test } from "bun:test";
import path from "node:path";
import { applyStyles, setupDom, styleOf } from "@agenteschat/ui/testing";
import { appCss } from "./app-css";
import { rules, topLevel } from "./built-css";

setupDom();

const ROOT = path.join(import.meta.dir, "../../..");
const KIT = "packages/ui/src/styles/components.css";
const read = (file: string) => Bun.file(path.join(ROOT, file)).text();
const sheets = async () => {
  const files = [KIT, ...new Bun.Glob("apps/web/src/**/*.css").scanSync({ cwd: ROOT })];
  return Promise.all(files.map(async (file) => ({ file, css: await read(file) })));
};

/**
 * The roots of floating layers: the kit's, and the app's own popovers and menus built on them. Not here: the time list
 * and the emoji picker, catalogs no window holds whole, which keep one height so a person's place in them stays put.
 */
const LAYERS = [
  ".ac-popover",
  ".ac-menu--dropdown",
  ".ac-menu--select",
  ".ac-date",
  ".ac-suggest",
  ".ac-tz__menu",
  ".ac-filter__menu",
  ".wiki-folders-pop",
  ".wiki-suggest--float",
  ".agora",
  ".mp",
  ".agp-changes",
  ".mcard",
  ".mcard-audience",
  ".cal-more",
  ".profile-card",
  ".sidebar__more-menu",
  ".thread-pop",
];
/** The selector's own element (its last compound) is a layer's root. */
const isLayer = (selector: string) => {
  const own = selector.split(/[\s>+~]/).at(-1) ?? "";
  return LAYERS.some((c) => new RegExp(`${c.replace(".", "\\.")}(?![\\w-])`).test(own));
};

test("every layer of the kit is held to the room the window leaves on its side", async () => {
  const kit = rules(topLevel(await read(KIT)));
  const held = (layer: string) =>
    kit.some(
      (r) =>
        r.selectors.some((s) => new RegExp(`^${layer.replace(".", "\\.")}(\\.ac-menu)?$`).test(s)) &&
        // With a fallback, the layer's first measure is of a cut card and Radix picks the wrong side for it.
        r.declarations.some(([p, v]) => p === "max-height" && /^var\(--radix-[a-z-]+-available-height\)$/.test(v)),
    );
  expect(LAYERS.filter((l) => l.startsWith(".ac-") && !held(l))).toEqual([]);
});

test("no popover or menu caps its own height under the window's room, nor lifts the cap off it", async () => {
  const wrong: string[] = [];
  for (const { file, css } of await sheets())
    for (const r of rules(css))
      for (const [p, v] of r.declarations)
        if (p === "max-height" && r.selectors.some(isLayer) && !/^var\(--radix-[a-z-]+-available-height\)$/.test(v))
          wrong.push(`${file}: ${r.selectors.join(", ")} { max-height: ${v} }`);
  expect(wrong).toEqual([]);
});

test("a popover's list under a head gives way to the window's room and scrolls to its end there", async () => {
  const unstyle = applyStyles(await appCss("components/threads/threads.css", "pages/wiki.css"));
  for (const [layer, list] of [
    ["ac-menu ac-popover thread-pop", "thread-pop__list"],
    ["ac-menu ac-popover wiki-folders-pop", "wiki-folders-pop__list"],
    ["ac-menu ac-tz__menu", "ac-tz__list"],
    ["ac-menu ac-tz__menu", "ac-tz__list ac-search__list"],
    ["ac-menu ac-tz__menu", "ac-tz__list ac-searchsuggest__list"],
    ["ac-menu ac-filter__menu", "ac-filter__list"],
  ]) {
    document.body.innerHTML = `<div class="${layer}"><div></div><div class="${list}"></div></div>`;
    const box = document.body.firstElementChild as HTMLElement;
    const el = box.lastElementChild as HTMLElement;
    // A column the layer caps: the list takes what the head leaves, and what doesn't fit there scrolls.
    expect({ list, column: styleOf(box, "display"), way: styleOf(box, "flex-direction") }).toEqual({
      list,
      column: "flex",
      way: "column",
    });
    expect({ list, scrolls: /^(auto|scroll)$/.test(styleOf(el, "overflow-y")) }).toEqual({ list, scrolls: true });
    expect({ list, stiff: styleOf(el, "flex-shrink") === "0" }).toEqual({ list, stiff: false });
    // A cap of its own would leave room empty under a tall window's list, or run past a short one.
    expect({ list, cap: styleOf(el, "max-height").replace("none", "") }).toEqual({ list, cap: "" });
  }
  document.body.innerHTML = "";
  unstyle();
});

test("while the bulk bar shows, a list's room under its last row outranks the page's own bottom padding", async () => {
  // Class-level weight (classes, attributes, pseudo-classes, `:has()` by its argument): all these selectors hold.
  const weight = (s: string) => (s.match(/\.[\w-]+|\[[^\]]*\]|:(?!has\()[\w-]+/g) ?? []).length;
  const room = rules(await read(KIT))
    .filter((r) => r.declarations.some(([p, v]) => p.startsWith("padding") && v.includes("--bulkbar-room")))
    .flatMap((r) => r.selectors);
  // Only while a bar shows: with none, a list keeps its own bottom padding.
  expect(room.length).toBeGreaterThan(0);
  for (const s of room) expect(s).toStartWith(":root[data-bulkbar]");
  const base = `${await read("apps/web/src/layout.css")}${await read("apps/web/src/responsive.css")}`;
  const page = rules(base)
    .filter((r) => r.declarations.some(([p]) => p === "padding" || p === "padding-bottom"))
    .flatMap((r) => r.selectors)
    .filter((s) => /\.page(?![\w-])/.test(s.split(/[\s>+~]/).at(-1) ?? ""));
  expect(page.length).toBeGreaterThan(0);
  for (const s of room) for (const p of page) expect([s, p, weight(s) > weight(p)]).toEqual([s, p, true]);
});
