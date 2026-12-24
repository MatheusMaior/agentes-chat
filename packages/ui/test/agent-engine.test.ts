import { describe, expect, test } from "bun:test";
import {
  ACCESSORIES,
  ACCESSORY_NAMES,
  ACCESSORY_REACH,
  AGENT_GRADIENTS,
  accessoryTop,
  actionTone,
  bodyPath,
  bodyTones,
  contrastOf,
  customGradient,
  drawAccessory,
  drawAgent,
  drawSleep,
  EYE_COLOR,
  EYE_STYLES,
  eyeShapes,
  gradientOf,
  hexToHsv,
  hsvToHex,
  inBody,
  luminance,
  mentionTone,
  nearestPreset,
  pickerStart,
  SLEEP_SPOTS,
  sleepCells,
  sleepPose,
  spriteBody,
  spriteGrid,
} from "../src/agent/engine.js";
import { agentGradient, appearanceStyle, normalizeAppearance } from "../src/components/AgentLook";
import { avatarSkyTones } from "../src/sky/avatar";
import { SPRITE } from "../src/sky/engine";

describe("agent engine: one agent everywhere", () => {
  test("the eyes are white and mirror each other around the middle, in every style and pose", () => {
    expect(EYE_COLOR).toBe("#ffffff");
    for (const style of Object.keys(EYE_STYLES)) {
      for (const pose of [{}, { writing: true }, { blink: true }]) {
        const [l, r] = eyeShapes(style, pose);
        expect(l && r).toBeTruthy();
        if (!l || !r) continue;
        expect(l.x + l.w / 2 + (r.x + r.w / 2)).toBeCloseTo(1, 6);
        expect(l.y).toBe(r.y);
        expect(l.w).toBe(r.w);
      }
    }
  });

  test("writing turns any style into short dashes; blinking closes them", () => {
    const [dash] = eyeShapes("happy", { writing: true });
    expect(dash?.kind).toBe("pill");
    expect(dash && dash.w > dash.h).toBe(true);
    const [open] = eyeShapes("round");
    const [closed] = eyeShapes("round", { blink: true });
    expect((closed?.h ?? 1) < (open?.h ?? 0)).toBe(true);
  });

  test("the sky's pixel agent is the same shape: cut corner at bottom-left, two eyes, symmetric", () => {
    const g = spriteGrid(9);
    expect(SPRITE).toEqual(g);
    expect(g[0]?.[0]).toBe(".");
    expect(g[8]?.[0]).toBe("X");
    expect(g[8]?.[8]).toBe(".");
    const eyes = g.flatMap((row, y) => [...row].flatMap((c, x) => (c === "o" ? [[x, y]] : [])));
    expect(eyes.length).toBeGreaterThanOrEqual(2);
    for (const [x, y] of eyes) expect(g[y as number]?.[8 - (x as number)]).toBe("o");
  });

  test("colors, tones and shape agree with the components", () => {
    expect(agentGradient("rose")).toEqual(AGENT_GRADIENTS.rose);
    const light = (c: string) => [1, 3, 5].reduce((s, i) => s + Number.parseInt(c.slice(i, i + 2), 16), 0);
    const tones = bodyTones("teal");
    expect(light(tones[0] ?? "")).toBeLessThan(light(tones[4] ?? ""));
    expect(light(bodyTones("teal", true)[4] ?? "")).toBeLessThan(light(tones[4] ?? ""));
    expect(spriteBody("sky")).toBe("#04203f");
    expect(inBody(0.5, 0.5)).toBe(true);
    expect(inBody(0.01, 0.01)).toBe(false);
    expect(inBody(0.04, 0.96)).toBe(true);
    expect(bodyPath(0, 0, 1).startsWith("M")).toBe(true);
  });

  test("a custom #rrggbb is built like the presets and kept readable", () => {
    // A preset's own bottom comes back as the bottom, with a lighter top of the same hue.
    for (const [top, bottom] of Object.values(AGENT_GRADIENTS)) {
      const [ctop, cbottom] = customGradient(bottom);
      expect(cbottom).toBe(bottom);
      expect(luminance(ctop)).toBeGreaterThan(luminance(bottom));
      expect(Math.abs(hexToHsv(ctop)[0] - hexToHsv(top)[0]) % 360).toBeLessThan(12);
    }
    // Extremes are clamped: white eyes still read (about 3:1) and the body never vanishes into black.
    for (const hex of ["#ffffff", "#ffff00", "#00ff00", "#000000", "#00ffff", "#7f7f7f"]) {
      const [top, bottom] = customGradient(hex);
      expect(luminance(bottom)).toBeLessThanOrEqual(0.28);
      expect(luminance(bottom)).toBeGreaterThan(0.05);
      expect(luminance(top)).toBeGreaterThan(luminance(bottom));
    }
    expect(gradientOf("#0063D1")).toEqual(customGradient("#0063d1"));
    expect(gradientOf("rose")).toEqual(AGENT_GRADIENTS.rose);
    expect(gradientOf("#12345")).toEqual(AGENT_GRADIENTS.sky);
    expect(bodyTones("#1f8a4c").slice(0, 2)).toEqual(bodyTones("green").slice(0, 2));
  });

  test("a custom top never washes out more than amber's (the light tones behind the eyes)", () => {
    const behindEyes = (color: string) => 1.05 / (luminance(bodyTones(color)[2] ?? "") + 0.05);
    const amber = behindEyes("amber");
    for (const hex of ["#ffff00", "#00ffff", "#00ff00", "#ffffff", "#ccff00", "#ffd000"]) {
      expect(behindEyes(hex)).toBeGreaterThanOrEqual(amber - 0.01);
      expect(luminance(gradientOf(hex)[0])).toBeLessThanOrEqual(0.59);
    }
  });

  test("a custom color maps to the closest preset by hue, graphite when nearly gray", () => {
    for (const name of Object.keys(AGENT_GRADIENTS)) expect(nearestPreset(name)).toBe(name as never);
    expect(nearestPreset("#e0457b")).toBe("rose");
    expect(nearestPreset("#ffd000")).toBe("amber");
    expect(nearestPreset("#20c060")).toBe("green");
    expect(nearestPreset("#808080")).toBe("graphite");
    expect(nearestPreset("nonsense")).toBe("sky");
  });

  test("the picker starts from the current color: a preset's own tone, a custom one as is", () => {
    expect(pickerStart("amber")).toBe(AGENT_GRADIENTS.amber[1]);
    expect(pickerStart("#ABCDEF")).toBe("#abcdef");
    expect(pickerStart(undefined)).toBe(AGENT_GRADIENTS.sky[1]);
  });

  test("hex and hsv round-trip (the picker's area and hue slider)", () => {
    for (const hex of ["#000000", "#ffffff", "#ff0000", "#00ff00", "#0000ff", "#1a2b3c", "#c07d0b", "#808080"]) {
      const [h, s, v] = hexToHsv(hex);
      expect(hsvToHex(h, s, v)).toBe(hex);
    }
    expect(hexToHsv("#ff0000")).toEqual([0, 1, 1]);
    expect(hsvToHex(240, 1, 1)).toBe("#0000ff");
  });

  test("a stored custom color survives normalizing and paints the symbol", () => {
    expect(normalizeAppearance({ color: "#ABCDEF" }).color).toBe("#abcdef");
    expect(normalizeAppearance({ color: "#abc" }).color).toBeUndefined();
    expect(normalizeAppearance({ color: "teal" }).color).toBe("teal");
    const [top, bottom] = customGradient("#abcdef");
    expect(appearanceStyle({ color: "#abcdef" })).toEqual({ "--av-top": top, "--av-bottom": bottom } as never);
  });
});

describe("a sleeping agent (paused until its plan or budget is back)", () => {
  const rects = (t?: number) => {
    const out: [number, number][] = [];
    const ctx = { fillStyle: "", fillRect: (x: number, y: number) => out.push([x, y]) };
    drawSleep(ctx as never, 16, undefined, "#000000", t);
    return out;
  };
  test("eyes closed and still without time; two pixel z's, the high one coming and going with it", () => {
    expect(sleepPose(undefined).expression).toBe("closed");
    expect(sleepPose(undefined).squash).toBe(0);
    expect(rects()).toHaveLength(16);
    expect(rects(0)).toHaveLength(8);
    expect(rects(0.9)).toHaveLength(16);
    expect(rects(1.7)).toHaveLength(16);
  });
  test("the zz stay inside a tile's room around a bare head (4.8 cells above, 4.1 right) and off the face", () => {
    for (const [x, y] of rects()) {
      expect(y).toBeGreaterThanOrEqual(-4.8);
      expect(x + 1).toBeLessThanOrEqual(16 + 4.1);
      expect(x).toBeGreaterThanOrEqual(14);
    }
    expect(SLEEP_SPOTS).toHaveLength(2);
  });
});

describe("what an accessory reaches above the body", () => {
  test("each one's top, drawn with the head lifted a row, within it; the tallest is the room every avatar leaves", () => {
    for (const name of ACCESSORY_NAMES) {
      const ys: number[] = [0];
      const ctx = { fillStyle: "", fillRect: (_x: number, y: number) => ys.push(y) };
      for (const head of [0, -1 / 16]) drawAccessory(ctx as never, 16, name, { head: [0, head] } as never);
      expect({ name, above: -Math.min(...ys) / 16 <= accessoryTop(name) }).toEqual({ name, above: true });
    }
    expect(accessoryTop("none")).toBe(0);
    expect(accessoryTop("scarf")).toBe(0);
    expect(Math.max(...Object.keys(ACCESSORIES).map(accessoryTop))).toBe(ACCESSORY_REACH.top);
  });
});

describe("the headset beside the body", () => {
  const colors = [...Object.keys(AGENT_GRADIENTS), "#ffff00", "#00ffff", "#ff0000", "#101010", "#808080", "#f0f0f0"];
  /** The colors of the headset's cells that are off the body: its band and its cup's outer edge. */
  const band = (dark: boolean) => {
    const inks: string[] = [];
    const ctx = {
      fillStyle: "",
      fillRect(x: number, y: number) {
        if (!(x >= 0 && y >= 0 && inBody((x + 0.5) / 16, (y + 0.5) / 16))) inks.push(this.fillStyle);
      },
    };
    drawAccessory(ctx as never, 16, "headset", undefined, 0, false, dark);
    return [...new Set(inks)];
  };

  test("reads on its tile in both themes, whatever the body's color (3:1)", () => {
    expect(band(false)).toEqual(["#3a3a37", "#1d1d1b"]);
    for (const dark of [false, true])
      for (const color of colors)
        for (const tone of avatarSkyTones(color, dark))
          for (const ink of band(dark))
            expect({ dark, color, ink, reads: contrastOf(ink, tone) >= 3 }).toEqual({ dark, color, ink, reads: true });
  });
});

describe("a sleeping agent's zz over what it wears", () => {
  const colors = [...Object.keys(AGENT_GRADIENTS), "#ffff00", "#00ffff", "#ff0000", "#101010", "#808080", "#f0f0f0"];
  /** The zz as the web and the phone draw them: white on a dark ground, the body's deep tone on a light one. */
  const zzOf = (color: string, dark: boolean, t?: number) => ({
    cells: sleepCells(t),
    ink: dark ? EYE_COLOR : (bodyTones(color)[0] ?? EYE_COLOR),
  });
  /** The cells an accessory fills ("x,y" on the grid) and each one's ink, with the zz over it or not. */
  const drawn = (name: string, dark: boolean, zz?: ReturnType<typeof zzOf>) => {
    const at = new Map<string, string>();
    const ctx = { fillStyle: "", fillRect: (x: number, y: number) => at.set(`${x},${y}`, ctx.fillStyle) };
    drawAccessory(ctx as never, 16, name, undefined, 0, false, dark, zz);
    return at;
  };
  const gone = (name: string, color: string, dark: boolean) =>
    drawn(name, dark).size - drawn(name, dark, zzOf(color, dark)).size;

  test("a part close to the zz's ink keeps half a cell clear of every z: whatever it wears, on either ground", () => {
    for (const name of Object.keys(ACCESSORIES))
      for (const color of colors)
        for (const dark of [false, true])
          for (const t of [undefined, 0, 1]) {
            const zz = zzOf(color, dark, t);
            for (const [at, ink] of drawn(name, dark, zz)) {
              const [x = 0, y = 0] = at.split(",").map(Number);
              const byZ = zz.cells.some(([zx, zy]) => Math.max(Math.abs(x - zx), Math.abs(y - zy)) < 1.5);
              if (byZ)
                expect({ name, color, dark, at, apart: contrastOf(ink, zz.ink) >= 2 }).toMatchObject({ apart: true });
            }
          }
  });

  test("the headset's band gives way on either ground, a flower's white on a dark one; the bow's pink stays", () => {
    for (const color of colors) {
      for (const dark of [false, true]) {
        expect(gone("headset", color, dark)).toBe(3);
        expect(gone("bow", color, dark)).toBe(0);
        // Whatever it wears, only a few cells by the zz go.
        for (const name of Object.keys(ACCESSORIES)) expect(gone(name, color, dark)).toBeLessThanOrEqual(4);
      }
      expect(gone("flower", color, true)).toBe(3);
      expect(gone("flower", color, false)).toBe(0);
    }
  });

  test("the zz's cells are the ones drawSleep fills", () => {
    for (const t of [undefined, 0, 1]) {
      const at: [number, number][] = [];
      drawSleep(
        { fillStyle: "", fillRect: (x: number, y: number) => at.push([x, y]) } as never,
        16,
        undefined,
        "#fff",
        t,
      );
      expect(at).toEqual(sleepCells(t));
    }
  });
});

describe("an agent's action tone", () => {
  const colors = [...Object.keys(AGENT_GRADIENTS), "#ffff00", "#00ffff", "#ff0000", "#101010", "#808080", "#f0f0f0"];

  test("white words on it pass WCAG AA, for every preset and for custom colors at the extremes", () => {
    for (const color of colors) expect([color, contrastOf(actionTone(color), "#ffffff") >= 4.5]).toEqual([color, true]);
  });

  test("its sky's deep tone when white already reads on it, and each agent keeps its own", () => {
    expect(actionTone("indigo")).toBe(gradientOf("indigo")[1]);
    expect(actionTone("rose")).not.toBe(actionTone("teal"));
  });
});

describe("an agent's @mention tone", () => {
  const colors = [...Object.keys(AGENT_GRADIENTS), "#ffff00", "#00ffff", "#ff0000", "#101010", "#808080", "#f0f0f0"];

  test("passes WCAG AA in both themes, for every preset and for custom colors at the extremes", () => {
    for (const color of colors) {
      for (const dark of [false, true]) {
        const { ink, background } = mentionTone(color, dark);
        expect(contrastOf(ink, background)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  test("a light tint in the light theme, a dark one in the dark, and each agent keeps its own", () => {
    expect(luminance(mentionTone("rose").background)).toBeGreaterThan(0.6);
    expect(luminance(mentionTone("rose", true).background)).toBeLessThan(0.2);
    expect(mentionTone("rose").background).not.toBe(mentionTone("teal").background);
    expect(mentionTone("rose").ink).not.toBe(mentionTone("teal").ink);
  });

  test("contrastOf is the WCAG ratio", () => {
    expect(contrastOf("#000000", "#ffffff")).toBeCloseTo(21);
    expect(contrastOf("#ffffff", "#ffffff")).toBe(1);
  });
});

describe("a workspace's accent is its default agent color (ADR 0193)", () => {
  test("sky resolves to the accent's pair everywhere it is drawn, back to the landing's blue when cleared", async () => {
    const {
      AGENT_GRADIENTS: G,
      gradientOf,
      mentionTone,
      setSkyColors,
      spriteBody,
    } = await import("../src/agent/engine.js");
    const { accentSky, contrastRatio } = await import("@agenteschat/tokens/accent");
    const sky = gradientOf("sky");
    const rose = gradientOf("rose");
    const custom = gradientOf("#123456");
    const pair = accentSky("#7c3aed");
    setSkyColors(pair);
    try {
      expect(gradientOf("sky")).toEqual(pair);
      expect(gradientOf(undefined)).toEqual(pair);
      expect(agentGradient()).toEqual(pair);
      expect(spriteBody("sky")).not.toBe("#04203f");
      expect(mentionTone("sky").ink).not.toBe(mentionTone("rose").ink);
      // An agent's own color stays its own.
      expect(gradientOf("rose")).toEqual(rose);
      expect(gradientOf("#123456")).toEqual(custom);
    } finally {
      setSkyColors(null);
    }
    expect(gradientOf("sky")).toEqual(sky);
    expect(G.sky).toEqual(["#8cc3ff", "#0063d1"]);
    expect(spriteBody("sky")).toBe("#04203f");
    // Agents' white eyes and text read on the bottom whatever was picked.
    for (const hex of ["#fdfdfd", "#050505", "#ffff00"])
      expect(contrastRatio(accentSky(hex)[1], "#ffffff")).toBeGreaterThanOrEqual(4.5);
  });
});

describe("a big turned body", () => {
  test("its cells run at least a whole pixel under the next, so nothing behind shows between them", () => {
    const rects: { x: number; w: number; sx: number }[] = [];
    let sx = 1;
    const noop = () => {};
    const ctx = new Proxy(
      {
        fillStyle: "",
        scale: (x: number) => {
          sx *= x;
        },
        save: noop,
        restore: () => {
          sx = 1;
        },
        fillRect: (x: number, _y: number, w: number) => rects.push({ x, w, sx }),
      } as Record<string, unknown>,
      { get: (t, k) => (k in t ? t[k as string] : noop) },
    );
    drawAgent(ctx as never, 0, 0, 320, { cells: 16, pose: { turn: [0.9, 0] }, withEyes: false });
    const cells = rects.filter((r) => r.sx < 1);
    expect(cells.length).toBeGreaterThan(100);
    // Each cell's run past its own width, in the canvas's pixels once the turn has narrowed it.
    for (const r of cells) expect((r.w - 20) * r.sx).toBeGreaterThanOrEqual(1);
  });
});
