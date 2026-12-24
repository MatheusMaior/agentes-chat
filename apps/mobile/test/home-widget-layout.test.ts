import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The launcher draws a Home Screen widget from RemoteViews, so no build or type check sees how its layouts inflate or
 * measure: sweeps over every layout of the module, every element.
 */
const LAYOUTS = join(import.meta.dir, "..", "modules", "home-widgets", "android", "src", "main", "res", "layout");

interface Element {
  file: string;
  tag: string;
  attrs: Record<string, string>;
  children: Element[];
}

/** A layout's elements, nested as written, its comments left out. */
function elements(file: string, xml: string): Element[] {
  const top: Element[] = [];
  const open: Element[] = [];
  // Consume a whole comment as one token. Joining the surrounding text can invent tags.
  for (const m of xml.matchAll(/<!--[\s\S]*?-->|<(\/?)([A-Za-z][\w.]*)([^>]*?)(\/?)>/g)) {
    if (!m[2]) continue;
    if (m[1]) {
      open.pop();
      continue;
    }
    const attrs = Object.fromEntries(
      [...(m[3] ?? "").matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)].map((a) => [a[1] ?? "", a[2] ?? ""]),
    );
    const element: Element = { file, tag: m[2], attrs, children: [] };
    (open.at(-1)?.children ?? top).push(element);
    if (!m[4]) open.push(element);
  }
  return top;
}

const everyElement = (list: Element[]): Element[] => list.flatMap((e) => [e, ...everyElement(e.children)]);

const files = readdirSync(LAYOUTS).filter((f) => f.endsWith(".xml"));
const all = everyElement(files.flatMap((file) => elements(file, readFileSync(join(LAYOUTS, file), "utf8"))));

/** What RemoteViews inflates on every Android the app runs on: CheckBox, RadioButton, RadioGroup and Switch wait for 12. */
const REMOTE = new Set([
  "AdapterViewFlipper",
  "AnalogClock",
  "Button",
  "Chronometer",
  "FrameLayout",
  "GridLayout",
  "GridView",
  "ImageButton",
  "ImageView",
  "LinearLayout",
  "ListView",
  "ProgressBar",
  "RelativeLayout",
  "StackView",
  "TextView",
  "ViewFlipper",
  "ViewStub",
  "include",
]);

test("a Home Screen widget's layouts hold only what RemoteViews inflates", () => {
  // Any other class (a plain View, a Space, a view of our own) fails the whole card with "Problem loading widget".
  expect(files.length).toBeGreaterThan(0);
  expect(all.length).toBeGreaterThan(files.length);
  expect(all.filter((e) => !REMOTE.has(e.tag)).map((e) => `${e.file}: <${e.tag}>`)).toEqual([]);
});

test("a FrameLayout sized by its content stretches a child that fills it only beside another one", () => {
  // It measures the children that fill it again at its own size only when two or more do: a lone one keeps the size it
  // asked for, and a plate (an ImageView of a shape, which has none) is drawn 1 px wide.
  const fills = (e: Element) =>
    ["width", "height"].some((side) => /^(match|fill)_parent$/.test(e.attrs[`android:layout_${side}`] ?? ""));
  const wraps = (e: Element) =>
    ["width", "height"].some((side) => e.attrs[`android:layout_${side}`] === "wrap_content");
  const offenders = all
    .filter((e) => e.tag === "FrameLayout" && wraps(e) && e.children.filter(fills).length === 1)
    .map((e) => `${e.file}: <FrameLayout ${e.attrs["android:id"] ?? ""}>`);
  expect(offenders).toEqual([]);
});
