import { describe, expect, test } from "bun:test";
import { AGENT_GRADIENTS, mixHex } from "@agenteschat/ui/agent/engine";
import { FORMING_LOOP_S, formingField } from "@agenteschat/ui/sky/forming";
import { ripplesField } from "@agenteschat/ui/sky/ripples";
import { workspaceTones } from "@agenteschat/ui/sky/workspace";
import {
  COMPUTER_SPRITES,
  computerSpriteAt,
  computerSpriteBlinks,
  darkClouds,
  type Field,
  fromSurface,
  fuseField,
  gridOf,
  MAX_PLAN_ITEMS,
  paletteUniform,
  rgba,
  shaderCell,
  shaderToneIndex,
  statesUniform,
  webToneIndex,
} from "../src/sky/math";
import { shaderSource } from "../src/sky/shaders";

/** Runs the web's loop and the shader's steps over a whole drawing. */
function compare(field: Field, width: number, height: number, pixel: number, tones: number, times: number[]) {
  const { w, h } = gridOf(width, height, pixel);
  let checked = 0;
  for (const t of times)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const web = webToneIndex(field(x / w, y / h, t, x, y), tones, x, y);
        // The shader samples points inside the cell: any point of it must land on the same cell and tone.
        const cell = shaderCell(x * pixel + pixel / 2, y * pixel + pixel / 2, width, height, pixel);
        expect(cell.x).toBe(x);
        expect(cell.y).toBe(y);
        const shader = shaderToneIndex(field(cell.u, cell.v, t, cell.x, cell.y), tones, cell.x, cell.y);
        if (shader !== web) throw new Error(`tone differs at (${x}, ${y}) t=${t}: web ${web}, shader ${shader}`);
        checked++;
      }
  return checked;
}

describe("the shader picks the same tone as the web", () => {
  test("fuse", () => {
    for (const rem of [0, 0.3, 0.7, 1]) compare(fuseField(rem), 300, 6, 2, 7, [0, 0.5, 2]);
  });
});

describe("palettes", () => {
  test("fromSurface goes from the surface into the agent's color", () => {
    const tones = fromSurface("#ffffff", 1, "teal");
    const [top, bot] = AGENT_GRADIENTS.teal;
    expect(tones).toHaveLength(7);
    expect(tones[0]).toBe("#ffffff");
    expect(tones[4]).toBe(mixHex("#ffffff", bot, 0.55));
    expect(tones[6]).toBe(mixHex(top, "#ffffff", 0.5));
  });
  test("paletteUniform pads to 8 colors with the last tone", () => {
    const { pal, last } = paletteUniform(["#000000", "#ffffff"]);
    expect(pal).toHaveLength(32);
    expect(last).toBe(1);
    expect(pal.slice(28)).toEqual([1, 1, 1, 1]);
    expect(rgba("#ff8000")).toEqual([1, 128 / 255, 0, 1]);
  });
  test("statesUniform: 2 done, 1 running, 0 to do", () => {
    const s = statesUniform(["done", "run", "todo"]);
    expect(s).toHaveLength(MAX_PLAN_ITEMS);
    expect(s.slice(0, 4)).toEqual([2, 1, 0, 0]);
  });
});

test("every shader declares the uniforms the component passes", () => {
  for (const kind of [
    "sky",
    "team",
    "computer",
    "fuse",
    "bar",
    "track",
    "sweep",
    "pill",
    "horizon",
    "workspace",
    "forming",
    "card",
    "ask",
  ] as const) {
    const src = shaderSource(kind);
    for (const u of ["size", "px", "t", "last", "fade", "clear", "pal"])
      expect(src).toMatch(new RegExp(`uniform \\w+ ${u}\\b`));
    expect(src).toContain("half4 main(float2 pos)");
    expect(src).toContain("float field(");
  }
  expect(shaderSource("pill")).toContain("uniform float work;");
  expect(shaderSource("fuse")).toContain("uniform float remaining;");
  expect(shaderSource("bar")).toContain("uniform float value;");
  expect(shaderSource("track")).toContain("uniform float states[48];");
  expect(shaderSource("horizon")).toContain("uniform float level;");
  expect(shaderSource("team")).toContain("uniform float glow;");
  // The workspace sky: its hour and the field's last tone, and clouds or stars drawn over it.
  const ws = shaderSource("workspace");
  expect(ws).toContain("uniform float hour;");
  expect(ws).toContain("uniform float top;");
  expect(ws).toContain("float o = overlay(x, y, w, h);");
  expect(ws).toContain("down * (0.6 + 0.3 * u) + 0.05 * sin(u * 5.0 + v * 4.0 + t * 0.5)");
  expect(shaderSource("sky")).not.toContain("overlay(");
});

test("a picture forming out of the sky: from the bottom-left, deeper at the bottom; drawn still, whole", () => {
  // 1.5 s in: the bottom-left corner has arrived, the top-right not yet.
  expect(formingField(0.05, 0.95, 1.5)).toBeGreaterThan(0);
  expect(formingField(0.95, 0.05, 1.5)).toBe(0);
  // Whole before the loop's end, then fading out.
  expect(formingField(0.95, 0.05, 6.5)).toBeGreaterThan(0);
  expect(formingField(0.3, 0.3, 7.9)).toBeLessThan(formingField(0.3, 0.3, 6.5));
  expect(formingField(0.4, 0.6, 1.5 + FORMING_LOOP_S)).toBeCloseTo(formingField(0.4, 0.6, 1.5), 5);
  // Still (reduced motion): the whole picture, deeper at the bottom.
  expect(formingField(0.5, 1, null)).toBeGreaterThan(formingField(0.5, 0, null));
  // The phone draws the same field.
  const src = shaderSource("forming");
  expect(src).toContain("float p = mod(t, 8.0) / 6.0;");
  expect(src).toContain("float deep = 0.16 + 0.44 * v;");
  expect(src).toContain("hash2(floor(u * 50.0), floor(v * 50.0)) * 0.16");
});

test("on the black ground a cloud is lighter than the sky around it, its top the lightest", () => {
  const light = (color: string) => rgba(color).reduce((sum, c, i) => sum + c * ([0.2126, 0.7152, 0.0722][i] ?? 0), 0);
  const tones = workspaceTones("day", "#000000");
  const deepest = tones[tones.length - 1] ?? "";
  const clouds = darkClouds(deepest);
  for (const tone of tones) expect(light(clouds.dim)).toBeGreaterThan(light(tone));
  expect(light(clouds.bright)).toBeGreaterThan(light(clouds.dim));
});

test("the computer's sky: its agents rise past the top and start again, at the sides, on whole cells", () => {
  expect(shaderSource("computer")).toContain("0.78 - 0.18 * u - 0.4 * v + 0.06 * sin(u * 5.0 + t * 0.5)");
  const [sprite] = COMPUTER_SPRITES;
  if (!sprite) throw new Error("no sprites");
  const w = 84;
  const h = 59;
  const rise = sprite.speed;
  const before = computerSpriteAt(sprite, 1, w, h);
  const after = computerSpriteAt(sprite, 2, w, h);
  expect(before.y - after.y).toBeCloseTo(rise, -0.5);
  // One whole trip later it is back.
  expect(computerSpriteAt(sprite, 1 + (h + 18) / rise, w, h).y).toBeCloseTo(before.y, -0.5);
  for (const s of COMPUTER_SPRITES) {
    for (let t = 0; t < 60; t += 0.7) {
      const at = computerSpriteAt(s, t, w, h);
      expect(Number.isInteger(at.x) && Number.isInteger(at.y)).toBe(true);
      expect(at.y).toBeGreaterThanOrEqual(-9);
      expect(at.y).toBeLessThanOrEqual(h + 9);
    }
  }
  expect(computerSpriteBlinks(sprite, 4 - sprite.blink)).toBe(true);
  expect(computerSpriteBlinks(sprite, 2)).toBe(false);
});

describe("an agent's call tile", () => {
  /** The shader's own `field`, its SkSL read as JavaScript. */
  const source = shaderSource("ripples");
  const at = source.indexOf("float field(");
  const body = source
    .slice(source.indexOf("{", at) + 1, source.indexOf("\n}", at))
    .replace(/\b(?:float|int) (\w+) =/g, "let $1 =")
    .replace(/length\(float2\((.*)\)\);/, "hypot($1);");
  const field = new Function(
    "u",
    "v",
    "t",
    "work",
    "level",
    "size",
    `const { max, sin, exp, hypot } = Math; const fract = (a) => a - Math.floor(a); const float = Number; ${body}`,
  ) as (u: number, v: number, t: number, work: number, level: number, size: { x: number; y: number }) => number;
  const size = { x: 160, y: 90 };
  const points = [0.05, 0.2, 0.35, 0.5, 0.7, 0.95].flatMap((u) => [0.1, 0.47, 0.8].map((v) => [u, v] as const));

  test("its rings are the web's while it speaks, and gone while it only listens", () => {
    for (const t of [0, 0.45, 2.3])
      for (const [u, v] of points) {
        expect(field(u, v, t, 1, 0.4, size)).toBeCloseTo(ripplesField(u, v, t, 1, 0.4, 16 / 9), 5);
        expect(field(u, v, t, 0, 0.4, size)).toBeCloseTo(ripplesField(u, v, t, 0, 0.4, 16 / 9), 5);
      }
  });
});
