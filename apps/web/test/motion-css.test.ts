import { expect, test } from "bun:test";

const read = (path: string) => Bun.file(new URL(`../${path}`, import.meta.url).pathname).text();
const NO_PREFERENCE = /@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/g;
const uncommented = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

const REDUCE = /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\n\}/g;

test("with reduced motion nothing moves: every animation in the app's sheets sits in a no-preference block", async () => {
  for (const path of ["src/components/threads/threads.css", "src/layout.css"]) {
    const css = uncommented(await read(path));
    // Under reduced motion a change is still seen: a 120ms fade, nothing that moves.
    for (const [block] of css.matchAll(REDUCE))
      for (const a of block.matchAll(/\banimation:\s*([^;]+);/g))
        expect(a[1]?.trim()).toMatch(/^(none|ac-fade-in 120ms ease-out)$/);
    const outside = css.replace(NO_PREFERENCE, "").replace(REDUCE, "");
    const moving = [...outside.matchAll(/\banimation(-name)?:\s*([^;]+);/g)].filter(([, , v]) => v?.trim() !== "none");
    expect({ path, moving: moving.map(([d]) => d) }).toEqual({ path, moving: [] });
  }
});

test("docking the members panel never animates the conversation's layout or hides its grip under reduced motion", async () => {
  const css = uncommented(await read("src/components/side-column.css"));
  const glides = [...css.matchAll(/@keyframes side-sheet-(?:in|out) \{([\s\S]*?)\n\}/g)];
  expect(glides).toHaveLength(2);
  for (const [glide] of glides) {
    const properties = new Set([...glide.matchAll(/([\w-]+)\s*:/g)].map(([, prop]) => prop));
    expect(properties).toEqual(new Set(["opacity", "transform"]));
  }
  const still = css.replace(/@media [^{]*prefers-reduced-motion: no-preference[^{]*\{[\s\S]*?\n\}/g, "");
  expect(still).not.toMatch(/\[data-entering\]\s*\+\s*\.side-col-grip/);
});
