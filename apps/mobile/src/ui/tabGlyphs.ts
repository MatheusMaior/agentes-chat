import { bodyPath, EYE_STYLES, EYE_X } from "@agenteschat/ui/agent/engine";
import { ICONS } from "./icons.data";
import { MATERIAL_VIEWBOX, materialTabPathOf } from "./icons.material";

/**
 * The tab bar's own glyphs (Conversas, Drive, Agentes, Caixa, Buscar) as SVG documents, in two states:
 * outline (unselected) and filled (selected). 24×24 viewBox, stroke 1.7 with round caps, the line icons'
 * geometry; Drive is the line icons' folder (`drive`), solid when selected; Agentes is our agent (the engine's body
 * with the cut bottom-left corner and two pill eyes); Caixa is an inbox's tray, its lower half solid when selected;
 * Buscar is the line icons' magnifier, bolder when selected (a filled lens reads as a dot, so it never fills, like the
 * system's search tab). The bar at the foot of a phone's tabs draws them as they are (`features/tabs/BarPlaces`), on
 * Android Google's symbol where it has one (`TAB_MATERIAL`). In the system's tab bar of a wide window they are template
 * images, one opaque color tinted by state: Android's as here, iOS's only for Agentes, the rest being the system's
 * (`TABS[].sf`). Pure: `tabIcons.ts` rasterizes them with Skia.
 */

export const TAB_GLYPHS = ["chats", "drive", "agents", "activity", "search"] as const;
export type TabGlyph = (typeof TAB_GLYPHS)[number];

/** A glyph and its state, as one name (the icon "family" of the tab bar takes a single name). */
export type TabGlyphKey = TabGlyph | `${TabGlyph}.selected`;

export function tabGlyphKey(glyph: TabGlyph, selected: boolean): TabGlyphKey {
  return selected ? `${glyph}.selected` : glyph;
}

export function parseTabGlyphKey(key: string): { glyph: TabGlyph; selected: boolean } | null {
  const selected = key.endsWith(".selected");
  const glyph = (selected ? key.slice(0, -".selected".length) : key) as TabGlyph;
  return TAB_GLYPHS.includes(glyph) ? { glyph, selected } : null;
}

const STROKE = 1.7;
const f = (n: number) => Number(n.toFixed(3));

function pathD(name: "chat" | "drive", index = 0): string {
  const shape = ICONS[name][index];
  if (shape?.t !== "path") throw new Error(`icon ${name} has no path ${index}`);
  return shape.d;
}

const line = (d: string, color: string, width = STROKE) =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
/** Filled and stroked with the same color: the solid shape keeps the outline's outer edge. */
const solid = (d: string, color: string) =>
  `<path d="${d}" fill="${color}" stroke="${color}" stroke-width="${STROKE}" stroke-linecap="round" stroke-linejoin="round"/>`;

/** A vertical pill (an eye) as a closed path. */
function pill(cx: number, cy: number, w: number, h: number): string {
  const r = w / 2;
  const x = cx - r;
  const top = cy - h / 2;
  const bottom = cy + h / 2;
  return [
    `M${f(x)} ${f(top + r)}`,
    `A${f(r)} ${f(r)} 0 0 1 ${f(x + w)} ${f(top + r)}`,
    `V${f(bottom - r)}`,
    `A${f(r)} ${f(r)} 0 0 1 ${f(x)} ${f(bottom - r)}`,
    "Z",
  ].join("");
}

/**
 * The agent glyph in the 24 grid: its stroke, its body's side (the stroke's center line) and its eyes' least widths
 * (outline, filled), legible at 24. Ours beside our line icons (1.7). Beside Google's symbols on Android it takes their
 * weight: a 2dp stroke and an 18dp body, inside the symbols' 20dp live area (Material's system icons).
 */
const AGENT = {
  ours: { stroke: STROKE, side: 15.4, eyes: [1.8, 2.1] },
  material: { stroke: 2, side: 16, eyes: [2.1, 2.4] },
} as const;

/** The agent's two eyes for a body at `at` with side `side`; never thinner than `minW` (legible at 24pt). */
function agentEyes(at: number, side: number, minW: number): string {
  const eye = EYE_STYLES.round;
  const w = Math.max(eye.w * side, minW);
  const h = eye.h * side;
  const cy = at + eye.cy * side;
  return EYE_X.map((x) => pill(at + x * side, cy, w, h)).join("");
}

function agentGlyph(selected: boolean, color: string, material: boolean): string {
  const { stroke, side, eyes } = material ? AGENT.material : AGENT.ours;
  const at = (24 - side) / 2;
  if (!selected) {
    // The outline body, the eyes filled.
    return `${line(bodyPath(at, at, side), color, stroke)}<path d="${agentEyes(at, side, eyes[0])}" fill="${color}"/>`;
  }
  // The solid body out to the outline's outer edge, the eyes cut out (even-odd), so the bar's tint
  // shows a filled agent with see-through eyes.
  const outer = at - stroke / 2;
  const whole = side + stroke;
  return `<path d="${bodyPath(outer, outer, whole)}${agentEyes(outer, whole, eyes[1])}" fill="${color}" fill-rule="evenodd"/>`;
}

/**
 * Caixa: a tray with its round corners, as Apple's and Google's inboxes, and the lip where what arrives lands. The line
 * icons' own (`inbox`) is for a row's size: at a tab's its sharp corners stood out beside the others.
 */
const TRAY = {
  body: "M3.5 13.5 5.9 6.6A2 2 0 0 1 7.8 5.2h8.4a2 2 0 0 1 1.9 1.4l2.4 6.9V17a2.2 2.2 0 0 1-2.2 2.2H5.7A2.2 2.2 0 0 1 3.5 17Z",
  lip: "M3.5 13.5h4.9a3.6 3.6 0 0 0 7.2 0h4.9",
  lower: "M3.5 13.5h4.9a3.6 3.6 0 0 0 7.2 0h4.9V17a2.2 2.2 0 0 1-2.2 2.2H5.7A2.2 2.2 0 0 1 3.5 17Z",
} as const;

function trayGlyph(selected: boolean, color: string): string {
  return `${line(TRAY.body, color)}${selected ? solid(TRAY.lower, color) : line(TRAY.lip, color)}`;
}

/** Buscar: the magnifier of the line icons (`search`), with a heavier stroke when selected. */
function searchGlyph(selected: boolean, color: string): string {
  const width = selected ? SEARCH_SELECTED_STROKE : STROKE;
  const attrs = `fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"`;
  return `<circle cx="11" cy="11" r="6.5" ${attrs}/><path d="m16 16 4 4" ${attrs}/>`;
}
const SEARCH_SELECTED_STROKE = 2.3;

/**
 * The SVG document of a tab glyph in a state, drawn in `color` (any opaque color: it is a template). With `material`
 * (Android), Google's symbol where it has one (`TAB_MATERIAL`: Caixa is the inbox): outline, filled when selected;
 * Agentes keeps ours, at the symbols' weight.
 */
export function tabGlyphSvg(glyph: TabGlyph, selected: boolean, color = "#000000", material = false): string {
  const symbol = material ? materialTabPathOf(glyph, selected) : null;
  if (symbol)
    return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="${MATERIAL_VIEWBOX}"><path d="${symbol}" fill="${color}"/></svg>`;
  let body: string;
  switch (glyph) {
    case "chats":
      body = selected ? solid(pathD("chat"), color) : line(pathD("chat"), color);
      break;
    case "activity":
      body = trayGlyph(selected, color);
      break;
    case "drive":
      // The line icons' folder, its tab on the back: solid out to the outline's edge when selected.
      body = selected ? solid(pathD("drive"), color) : line(pathD("drive"), color);
      break;
    case "agents":
      body = agentGlyph(selected, color, material);
      break;
    case "search":
      body = searchGlyph(selected, color);
      break;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">${body}</svg>`;
}
