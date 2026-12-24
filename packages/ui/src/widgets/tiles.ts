/**
 * A widget's tones (ADR 0135), the same as the chat's charts: the stroke in the agent's deep tone (its light one on
 * a dark page), the fill a 1px Bayer dither in its light tone (§22). CSS reads them as variables, so bars, a goal's fill,
 * the building sweep and the dashboards' thumbnails share one tile.
 */
import type { CSSProperties } from "react";
import type { AgentColorName, SkyPair } from "../agent/engine.js";
import { chartAreaTones, chartInk } from "../sky/chart";
import { bayerAt } from "../sky/math";
import { goalCells } from "./look";

/**
 * A widget's tone: its agent's color (a name or a hex, as `AgentAvatar` takes it), or a [top, bottom] pair drawn as is,
 * as a look's ground gives its charts (ADR 0324).
 */
export type WidgetColor = string | SkyPair;

/** Points per cell of a widget's building wave (`BuildingDither`). */
export const WIDGET_CELL = 2;

/** The stroke and the fill of a widget's tone (an agent's color, or a look's pair). */
export function widgetTones(color: WidgetColor, dark: boolean): { stroke: string; fill: string } {
  const c = color as AgentColorName | SkyPair;
  return { stroke: chartInk(c, dark), fill: chartAreaTones(c, dark)[0] };
}

const tiles = new Map<string, string>();

/**
 * A 4×4 Bayer tile of `color` at `density` (0..1, the share of cells lit), as a CSS `url()` of an 8×8 SVG holding it
 * twice each way: each cell is 1px when drawn at `background-size: 8px 8px`, the chat's charts' grain (`CHART_CELL`).
 */
export function ditherTile(color: string, density = 0.5): string {
  const key = `${color}|${density}`;
  const hit = tiles.get(key);
  if (hit) return hit;
  let cells = "";
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) if (bayerAt(x, y) < density) cells += `<rect x="${x}" y="${y}" width="1" height="1"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8" shape-rendering="crispEdges" fill="${color}">${cells}</svg>`;
  const url = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  tiles.set(key, url);
  return url;
}

/**
 * CSS variables for a widget in an agent's tones: `--wg-s` the stroke (and `--wg-c`, the update's flash), `--wg-f`
 * the fill, `--wg-tile` the dither tile (`background: var(--wg-tile) 0 0 / 8px 8px`).
 */
export function widgetTileVars(color: WidgetColor, dark: boolean): CSSProperties {
  const { stroke, fill } = widgetTones(color, dark);
  return {
    "--wg-s": stroke,
    "--wg-c": stroke,
    "--wg-f": fill,
    "--wg-tile": ditherTile(fill),
  } as CSSProperties;
}

/**
 * A goal's or a progress part's fill: its share (`--wk-pct`) and, for a look's ten cells, how many it reaches
 * (`--wk-cells`, the last one dithered when it is reached only in part: `part`).
 */
export function goalFill(pct: number): { style: CSSProperties; part: boolean } {
  const { cells, part } = goalCells(pct);
  return { style: { "--wk-pct": `${pct}%`, "--wk-cells": cells } as CSSProperties, part };
}
