/**
 * More rooms for an agent's camera: enough distinct places (and a few time-of-day and weather variants) that a
 * workspace of 40+ agents never shows the same room twice. Same 160×90 grid, one key light, three depth layers and
 * something alive in each.
 */
import { mixHex as mix, spriteBody } from "../agent/engine.js";
import { SKY_TONES, TEAM_NIGHT } from "../sky/math";
import {
  books,
  bulbs,
  clip,
  desk,
  disc,
  flicker,
  type G,
  GREENS,
  glow,
  grad,
  H,
  hh,
  M,
  monitor,
  mug,
  plant,
  R,
  rain,
  type Scene,
  screen,
  skyline,
  snow,
  spr,
  steam,
  W,
  windowAt,
} from "./kit";

export type Tod = "dawn" | "day" | "dusk" | "night";
const SKY: Record<Tod, string[]> = {
  dawn: ["#7b8fd0", "#b9a3d6", "#f0b0b0", "#ffd2a6", "#fff1d2"],
  day: SKY_TONES.slice(4) as string[],
  dusk: ["#3b3f86", "#6a5aa6", "#b56fa0", "#f08f84", "#ffc391"],
  night: [TEAM_NIGHT[0], TEAM_NIGHT[2], TEAM_NIGHT[4], TEAM_NIGHT[5]] as string[],
};
const FW = W + 2 * M;
const FH = H + 2 * M;

/* ---------- outside ---------- */

export function sky(g: G, x: number, y: number, w: number, h: number, tod: Tod, seed = 1) {
  grad(g, x, y, w, h, SKY[tod]);
  if (tod === "night")
    for (let i = 0; i < Math.round((w * h) / 70); i++)
      R(g, x + hh(i + seed) * w, y + hh(i * 3 + seed) * h * 0.7, 1, 1, i % 4 ? "#9fb2e8" : "#ffffff");
}

/** A soft ridge: hills, dunes, a forest edge. */
export function ridge(
  g: G,
  x: number,
  w: number,
  base: number,
  amp: number,
  c: string,
  seed: number,
  f = 0.06,
  down = 60,
) {
  for (let i = 0; i < w; i++) {
    const v = 0.5 + 0.3 * Math.sin((i + seed * 37) * f) + 0.2 * Math.sin((i + seed * 11) * f * 2.7);
    const top = Math.round(base - amp * v);
    R(g, x + i, top, 1, down + base - top, c);
  }
}

export function peaks(
  g: G,
  x: number,
  w: number,
  base: number,
  amp: number,
  c: string,
  cap: string | null,
  seed: number,
  per = 34,
) {
  for (let i = 0; i < w; i++) {
    const j = i + seed * 13;
    const p = (j % per) / per;
    const tri = 1 - Math.abs(p * 2 - 1);
    const h = Math.round(amp * (0.4 + 0.6 * tri) * (0.75 + 0.25 * hh(Math.floor(j / per) + seed)));
    R(g, x + i, base - h, 1, h + 40, c);
    if (p > 0.5) R(g, x + i, base - h, 1, h + 40, mix(c, "#000000", 0.12));
    if (cap && tri > 0.72) R(g, x + i, base - h, 1, Math.round((tri - 0.7) * 16), cap);
  }
}

export function pines(g: G, x: number, w: number, base: number, c: string, seed: number, size = 8) {
  for (let i = 0; i < w; i += 3 + Math.floor(hh(i + seed) * 3)) {
    const h = size + Math.floor(hh(i * 2 + seed) * size * 0.6);
    for (let k = 0; k < h; k++) {
      const half = Math.floor((k / h) * (h / 3.2));
      R(g, x + i - half, base - h + k, half * 2 + 1, 1, c);
    }
  }
}

function puff(g: G, cx: number, cy: number, w: number, c: string) {
  for (let i = 0; i < w; i += 3)
    disc(g, cx + i, cy - Math.sin((i / w) * Math.PI) * 2, 2 + Math.sin((i / w) * Math.PI) * 1.6, c);
}

/** Clouds drifting across a window (`t` null: where they rest). */
export function clouds(
  g: G,
  x: number,
  y: number,
  w: number,
  h: number,
  t: number | null,
  c: string,
  n = 3,
  speed = 1.5,
) {
  clip(g, x, y, w, h, () => {
    for (let i = 0; i < n; i++) {
      const cx = x + ((hh(i * 3 + 1) * (w + 30) + (t ?? 0) * speed * (0.6 + hh(i + 1) * 0.8)) % (w + 30)) - 18;
      puff(g, cx, y + 4 + hh(i + 2) * h * 0.45, 8 + hh(i + 3) * 8, c);
    }
  });
}

/** Cars passing on a street at `y` (night: headlights). */
export function traffic(g: G, x: number, w: number, y: number, t: number, night: boolean) {
  const cols = ["#d9534f", "#3f7de0", "#f0b43c", "#e8e8e8", "#4fb06d"];
  for (let i = 0; i < 3; i++) {
    const dir = i % 2 ? -1 : 1;
    const p = ((t * (14 + i * 5) + hh(i) * 300) % (w + 40)) - 20;
    const cx = dir > 0 ? x + p : x + w - p;
    const c = cols[i % cols.length] as string;
    R(g, cx, y - 3, 10, 3, c);
    R(g, cx + 2, y - 5, 6, 2, mix(c, "#000000", 0.2));
    R(g, cx + 3, y - 5, 4, 1, night ? "#ffe9a8" : "#bfe1ff");
    R(g, cx + 1, y, 2, 1, "#1b1b1b");
    R(g, cx + 7, y, 2, 1, "#1b1b1b");
    if (night) glow(g, dir > 0 ? cx + 11 : cx - 1, y - 2, 4, "#fff1b8", 0.35, 2);
  }
}

export function birds(g: G, x: number, y: number, w: number, t: number, c = "#2b2b3a", n = 3) {
  for (let i = 0; i < n; i++) {
    const bx = x + ((t * (5 + i * 2) + hh(i + 9) * w) % (w + 10)) - 5;
    const by = y + hh(i + 4) * 10 + Math.sin(t * 2 + i) * 1.5;
    const up = Math.sin(t * 9 + i * 2) > 0;
    R(g, bx, by, 1, 1, c);
    R(g, bx - 1, by - (up ? 1 : 0), 1, 1, c);
    R(g, bx + 1, by - (up ? 1 : 0), 1, 1, c);
  }
}

/* ---------- walls and things ---------- */

export function bricks(g: G, base: string, dark: string, light: string, x = -M, y = -M, w = FW, h = FH) {
  R(g, x, y, w, h, base);
  for (let yy = y; yy < y + h; yy += 4) {
    R(g, x, yy + 3, w, 1, dark);
    for (let xx = x + (((yy - y) / 4) % 2 ? 0 : 4); xx < x + w; xx += 8) {
      R(g, xx, yy, 1, 3, dark);
      if (hh(xx * 1.3 + yy) > 0.6) R(g, xx + 1, yy, 6, 1, light);
    }
  }
}

export function planks(g: G, tones: string[], x = -M, y = -M, w = FW, h = FH, size = 6, vertical = true) {
  const n = vertical ? w : h;
  for (let i = 0; i < n; i += size) {
    const c = tones[Math.floor(hh(i * 1.7 + 3) * tones.length)] as string;
    if (vertical) {
      R(g, x + i, y, size, h, c);
      R(g, x + i, y, 1, h, mix(c, "#000000", 0.22));
      R(g, x + i + 2, y + Math.floor(hh(i) * h), 1, 2, mix(c, "#000000", 0.3));
    } else {
      R(g, x, y + i, w, size, c);
      R(g, x, y + i, w, 1, mix(c, "#000000", 0.22));
      R(g, x + Math.floor(hh(i) * w), y + i + 2, 2, 1, mix(c, "#000000", 0.3));
    }
  }
}

export function tiles(g: G, x: number, y: number, w: number, h: number, c: string, line: string, size = 5) {
  R(g, x, y, w, h, c);
  for (let i = 0; i < w; i += size) R(g, x + i, y, 1, h, line);
  for (let j = 0; j < h; j += size) R(g, x, y + j, w, 1, line);
}

function clipRound(g: G, cx: number, cy: number, r: number, draw: () => void) {
  g.save();
  g.beginPath();
  g.arc(cx, cy, r, 0, Math.PI * 2);
  g.clip();
  draw();
  g.restore();
}

export function shelf(g: G, x: number, y: number, w: number, c: string) {
  R(g, x, y, w, 2, c);
  R(g, x, y + 2, w, 1, mix(c, "#000000", 0.35));
}

export function laptopBack(g: G, x: number, y: number, c = "#c9ced8") {
  R(g, x, y, 18, 11, c);
  R(g, x, y, 18, 1, mix(c, "#ffffff", 0.35));
  R(g, x + 17, y, 1, 11, mix(c, "#000000", 0.2));
  disc(g, x + 9, y + 5, 1.5, mix(c, "#ffffff", 0.5));
  R(g, x - 2, y + 11, 22, 2, mix(c, "#000000", 0.15));
}

function rug(g: G, y: number, a: string, b: string) {
  for (let x = -M; x < W + M; x += 4) R(g, x, y, 4, 3, (x / 4) % 2 ? a : b);
}

export function floorLamp(g: G, x: number, top: number, bottom: number, shade: string, pole = "#2a2a33") {
  R(g, x, top + 6, 1, bottom - top - 6, pole);
  R(g, x - 5, bottom, 11, 2, pole);
  R(g, x - 6, top, 13, 7, shade);
  R(g, x - 6, top + 6, 13, 1, mix(shade, "#000000", 0.25));
}

/** A cat asleep in a loaf, its tail swishing when `t` is given. */
export function cat(g: G, x: number, y: number, c: string, t: number | null) {
  R(g, x, y - 4, 12, 4, c);
  R(g, x + 1, y - 5, 10, 1, c);
  R(g, x + 8, y - 7, 5, 3, c);
  R(g, x + 8, y - 8, 1, 1, c);
  R(g, x + 12, y - 8, 1, 1, c);
  R(g, x + 9, y - 6, 1, 1, "#2b2b33");
  R(g, x + 11, y - 6, 1, 1, "#2b2b33");
  R(g, x + 1, y - 1, 10, 1, mix(c, "#000000", 0.25));
  const sw = t === null ? 0 : Math.round(Math.sin(t * 1.8) * 2);
  R(g, x - 3, y - 2 + Math.min(0, sw), 3, 1, c);
  R(g, x - 4, y - 3 + sw, 1, 2, c);
}

const FONT: Record<string, string> = {
  A: "010101111101101",
  B: "110101110101110",
  C: "011100100100011",
  D: "110101101101110",
  E: "111100110100111",
  F: "111100110100100",
  H: "101101111101101",
  I: "111010010010111",
  K: "101110100110101",
  L: "100100100100111",
  N: "101111111101101",
  O: "111101101101111",
  P: "110101110100100",
  R: "110101110101101",
  S: "011100010001110",
  T: "111010010010010",
  U: "101101101101111",
  Y: "101101010010010",
  Z: "111001010100111",
  "?": "111001010000010",
  "!": "010010010000010",
  ".": "000000000000010",
};
/** Pixel letters, 3 by 5. */
export function text(g: G, x: number, y: number, s: string, c: string) {
  let cx = x;
  for (const ch of s) {
    const f = FONT[ch];
    if (f)
      for (let j = 0; j < 5; j++) for (let i = 0; i < 3; i++) if (f[j * 3 + i] === "1") R(g, cx + i, y + j, 1, 1, c);
    cx += ch === " " ? 2 : 4;
  }
}

/* ---------- the rooms ---------- */

function homeRain(): Scene {
  return {
    id: "office-rain",
    key: { side: 1, color: "#ffd59a", a: 0.3 },
    screenGlow: "#9cc3ff",
    far(g) {
      grad(g, -M, -M, FW, FH, ["#d9dde3", "#cfd4db", "#c3c9d1"], "h");
      windowAt(g, 8, 6, 46, 50, "#eef0f3", () => {
        grad(g, 8, 6, 46, 50, ["#8e9aab", "#a9b3c1", "#c4ccd6"]);
        ridge(g, 8, 46, 50, 8, "#7e8f86", 3);
        ridge(g, 8, 46, 56, 6, "#6b7d72", 5);
      });
      R(g, 112, 10, 30, 22, "#3a3d44");
      R(g, 114, 12, 26, 18, "#e9e4da");
      for (let i = 0; i < 5; i++) R(g, 116, 14 + i * 3, 10 + Math.floor(hh(i) * 12), 1, "#7a7f8a");
      shelf(g, 108, 40, 44, "#8a6a4a");
      books(g, 110, 40, 30, 41);
    },
    mid(g) {
      plant(g, 148, 39, 0.7, 1, "#e9e4da");
      R(g, 128, 50, 2, 20, "#2b2b33");
      R(g, 122, 46, 14, 6, "#d6a04e");
    },
    front(g) {
      desk(g, 72, "#a07a58", "#7a5a3e");
      R(g, 62, 73, 36, 3, "#d9dce3");
      mug(g, 112, 64, "#e7ecf2", 1);
      R(g, 26, 70, 18, 2, "#f2efe9");
      R(g, 27, 68, 16, 2, "#e3dccf");
    },
    live(l, t) {
      rain(l.far, 8, 6, 46, 50, t, "#e8eef8", 34);
      glow(l.mid, 129, 54, 24, "#ffd59a", 0.18 * flicker(t, 4));
      steam(l.front, 115, 63, t, 4, 10);
    },
  };
}

function minimal(): Scene {
  return {
    id: "minimal",
    key: { side: -1, color: "#fffaf0", a: 0.26 },
    far(g) {
      grad(g, -M, -M, FW, FH, ["#fbfaf7", "#f3f1ec", "#e9e6de"], "h");
      windowAt(
        g,
        10,
        4,
        30,
        56,
        "#ffffff",
        () => {
          sky(g, 10, 4, 30, 56, "day");
          ridge(g, 10, 30, 58, 10, "#9cc59a", 2);
          disc(g, 30, 44, 7, GREENS[2] as string);
          R(g, 29, 48, 2, 12, "#6b4a33");
        },
        0,
      );
      g.globalAlpha = 0.4;
      for (let y = 8; y < 80; y++) R(g, 42 + (y - 8) * 0.6, y, 22, 1, "#ffffff");
      g.globalAlpha = 1;
      shelf(g, 110, 28, 42, "#d9c9b0");
      R(g, 114, 19, 5, 9, "#e7dccb");
      disc(g, 126, 24, 3.5, "#c9b9a6");
      R(g, 133, 21, 3, 7, "#8a9a8a");
      plant(g, 146, 28, 0.55, -1, "#ffffff");
      R(g, 118, 4, 16, 12, "#2d2d2d");
      R(g, 119, 5, 14, 10, "#f2efe9");
      disc(g, 126, 10, 2.5, "#e3b448");
    },
    mid(g) {
      plant(g, 146, 72, 2.4, -1, "#efe9df");
    },
    front(g) {
      desk(g, 72, "#e8d3ae", "#c9a97e");
      laptopBack(g, 100, 61);
      R(g, 30, 64, 4, 8, "#d8e4ef");
      R(g, 31, 58, 1, 6, GREENS[2] as string);
      disc(g, 31, 57, 1.5, "#f29a9a");
    },
    live(l, t) {
      clouds(l.far, 10, 4, 30, 30, t, "#ffffff", 2, 1.2);
    },
  };
}

function attic(): Scene {
  return {
    id: "attic",
    key: { side: 1, color: "#ffc98a", a: 0.34 },
    night: true,
    far(g) {
      grad(g, -M, -M, FW, FH, ["#5b4a52", "#4a3c46", "#3c3140"], "h");
      for (let i = 0; i < 6; i++) {
        const x0 = -M + i * 30;
        for (let y = -M; y < 40; y++) R(g, x0 + y * 0.9, y, 3, 1, "#3a2a22");
      }
      windowAt(
        g,
        60,
        2,
        40,
        26,
        "#2a1f1a",
        () => {
          grad(g, 60, 2, 40, 26, ["#3a4563", "#56607c", "#6d7590"]);
        },
        1,
      );
      R(g, -M, 38, FW, 2, "#2a1f1a");
    },
    mid(g) {
      for (let i = 0; i < 4; i++)
        R(g, 10 + (i % 2), 66 - i * 4, 22, 4, ["#c0504d", "#4f81bd", "#e3b448", "#8064a2"][i] as string);
      R(g, 132, 46, 2, 24, "#2b2b33");
      R(g, 126, 40, 14, 7, "#e6a75a");
      books(g, 112, 70, 14, 7);
    },
    front(g) {
      desk(g, 72, "#7a5a44", "#55402f");
      R(g, 64, 73, 30, 2, "#1f2230");
      R(g, 30, 69, 16, 3, "#efe6d2");
      R(g, 31, 68, 14, 1, "#d9cfb8");
      mug(g, 104, 64, "#7a9ab8", 1);
    },
    live(l, t) {
      rain(l.far, 60, 2, 40, 26, t, "#b9c8e8", 30);
      const f = flicker(t, 3);
      glow(l.mid, 133, 50, 30, "#ffc27f", 0.24 * f);
      glow(l.far, 133, 40, 40, "#ffb35c", 0.08 * f);
      steam(l.front, 107, 63, t, 3, 9);
    },
  };
}

function retro(): Scene {
  return {
    id: "retro",
    key: { side: -1, color: "#ffc58a", a: 0.34 },
    far(g) {
      planks(g, ["#8a5a36", "#7a4e2e", "#94633d"], -M, -M, FW, FH, 5);
      R(g, -M, 52, FW, 3, "#5a3a22");
      R(g, 112, 8, 30, 22, "#e8d7b0");
      grad(g, 114, 10, 26, 18, ["#f7c25a", "#f08a4b", "#c6463f"]);
      for (let i = 0; i < 4; i++) R(g, 114, 20 + i * 2, 26, 1, "#7a2f3a");
    },
    mid(g) {
      disc(g, 16, 18, 8, "#ff9a3a");
      disc(g, 15, 16, 4, "#ffd08a");
      R(g, 15, 26, 2, 44, "#3a2a1a");
      R(g, 9, 70, 14, 2, "#3a2a1a");
      R(g, 120, 50, 30, 18, "#5a3a22");
      R(g, 122, 34, 26, 18, "#3a3330");
      R(g, 124, 36, 22, 14, "#1d1d22");
      R(g, 150, 40, 1, 12, "#3a3330");
    },
    front(g) {
      desk(g, 73, "#b0763e", "#7e5228");
      rug(g, 86, "#c9643a", "#e3a24a");
      R(g, 30, 67, 10, 6, "#3a8a6a");
      R(g, 31, 66, 8, 1, "#4aa47e");
      R(g, 33, 64, 4, 2, "#1d1d22");
    },
    live(l, t) {
      const bars = ["#e8e8e8", "#e8d84a", "#4ad8d8", "#4ad84a", "#d84ad8", "#d84a4a", "#4a4ad8"];
      const roll = Math.floor(t * 0.4) % 3;
      for (let i = 0; i < 7; i++)
        R(
          l.mid,
          124 + i * 3,
          36,
          3,
          14,
          roll === 2 ? (hh(i + Math.floor(t * 8)) > 0.5 ? "#9a9a9a" : "#555555") : (bars[(i + roll) % 7] as string),
        );
      glow(l.mid, 135, 44, 22, "#bfe1ff", 0.08);
      glow(l.mid, 16, 18, 26, "#ffb35c", 0.22 * flicker(t, 8));
    },
  };
}

function nightDesk(): Scene {
  return {
    id: "night-desk",
    key: { side: -1, color: "#ff7ad9", a: 0.22 },
    screenGlow: "#6ad8ff",
    night: true,
    far(g) {
      R(g, -M, -M, FW, FH, "#14122a");
      windowAt(
        g,
        4,
        6,
        100,
        46,
        "#0b0a1a",
        () => {
          sky(g, 4, 6, 100, 46, "night", 3);
          disc(g, 90, 14, 4, "#f4f1d8");
          skyline(g, 4, 18, 100, 52, "#1e2148", "#7fa8ff", 5, null);
          skyline(g, 4, 30, 100, 54, "#0f1230", "#ffd08a", 8, null);
        },
        2,
      );
      R(g, 112, 10, 2, 60, "#1d1b33");
    },
    mid(g) {
      monitor(g, 120, 44, 28, 18, 0, "#101a33");
      R(g, -M, 2, FW, 1, "#ff7ad9");
    },
    front(g) {
      desk(g, 72, "#1f1d30", "#16142a", false);
      R(g, 60, 72, 40, 3, "#2b2940");
      R(g, 30, 69, 12, 3, "#2b2940");
    },
    live(l, t) {
      skyline(l.far, 4, 30, 100, 54, "#0f1230", "#ffd08a", 8, t);
      screen(l.mid, 120, 44, 28, 18, t * 1.6, "#101a33");
      const f = flicker(t * 1.3, 6);
      R(l.mid, -M, 2, FW, 1, f > 0.85 ? "#ff7ad9" : "#a24a8f");
      glow(l.mid, 40, 3, 50, "#ff7ad9", 0.12 * f);
      glow(l.mid, 130, 3, 40, "#46e0ff", 0.1 * f);
      for (let x = 60; x < 100; x++) R(l.front, x, 72, 1, 1, Math.sin(x * 0.4 + t * 4) > 0 ? "#46e0ff" : "#ff7ad9");
    },
  };
}

function jungle(): Scene {
  return {
    id: "jungle",
    key: { side: -1, color: "#f4ffd8", a: 0.28 },
    far(g) {
      grad(g, -M, -M, FW, FH, ["#c9d8bf", "#bccdb1", "#aec2a3"], "h");
      windowAt(g, 108, 8, 40, 36, "#f2f4ee", () => {
        sky(g, 108, 8, 40, 36, "day");
        disc(g, 120, 40, 10, GREENS[2] as string);
        disc(g, 138, 42, 9, GREENS[1] as string);
      });
      shelf(g, 8, 26, 40, "#8a6a4a");
      for (let i = 0; i < 4; i++) plant(g, 13 + i * 10, 26, 0.55, -1, ["#c26a4a", "#e9e4da", "#8fb0c8", "#d6b46a"][i]);
      shelf(g, 8, 50, 40, "#8a6a4a");
      for (let i = 0; i < 3; i++) plant(g, 16 + i * 13, 50, 0.7, -1, ["#e9e4da", "#c26a4a", "#ffffff"][i]);
    },
    mid(g) {
      plant(g, 150, 72, 2.2, -1, "#d6b46a");
      plant(g, 10, 74, 2, -1, "#c26a4a");
    },
    front(g) {
      desk(g, 74, "#b08a5e", "#7e5e3e");
      R(g, 108, 66, 10, 8, "#5aa0b8");
      R(g, 118, 67, 5, 1, "#5aa0b8");
      R(g, 122, 66, 2, 1, "#5aa0b8");
      R(g, 110, 64, 5, 2, "#5aa0b8");
      plant(g, 40, 74, 0.7, -1);
    },
    live(l, t) {
      for (let v = 0; v < 5; v++) {
        const x0 = 56 + v * 12;
        const len = 10 + hh(v) * 14;
        for (let y = -M; y < len; y += 2) {
          const sw = Math.sin(t * 0.8 + v) * (y + M) * 0.06;
          R(l.mid, x0 + sw, y, 1, 2, GREENS[1] as string);
          if ((y + v) % 4 === 0) R(l.mid, x0 + sw + (y % 8 ? 1 : -2), y, 2, 1, GREENS[3] as string);
        }
      }
    },
  };
}

function gamer(): Scene {
  return {
    id: "gamer",
    key: { side: 0, color: "#c9a2ff", a: 0.26 },
    screenGlow: "#c38bff",
    night: true,
    far(g) {
      grad(g, -M, -M, FW, FH, ["#2a1d48", "#24183e", "#1d1434"], "h");
      R(g, 8, 8, 22, 30, "#120c22");
      grad(g, 9, 9, 20, 28, ["#ff6b9a", "#8a5bff", "#2b2b6e"]);
      spr(g, 13, 18, spriteBody("amber"), "#ffffff", 1);
      R(g, 130, 10, 22, 16, "#120c22");
      grad(g, 131, 11, 20, 14, ["#46e0ff", "#2b6eb8"]);
      text(g, 133, 15, "GG", "#ffffff");
      shelf(g, 118, 40, 36, "#3a2b5a");
      for (let i = 0; i < 4; i++)
        spr(g, 120 + i * 8, 31, spriteBody((["rose", "teal", "violet", "green"] as const)[i]), "#ffffff", 1);
    },
    mid(g) {
      R(g, 20, 52, 2, 18, "#3a3550");
      R(g, 16, 70, 10, 2, "#3a3550");
      R(g, 15, 46, 12, 2, "#1d1d26");
      R(g, 14, 47, 2, 6, "#1d1d26");
      R(g, 26, 47, 2, 6, "#1d1d26");
    },
    front(g) {
      desk(g, 72, "#1d1830", "#140f24", false);
      R(g, 58, 72, 44, 4, "#2b2640");
      R(g, 110, 73, 8, 3, "#2b2640");
    },
    live(l, t) {
      const hues = ["#ff4a8a", "#ff8a3a", "#ffe14a", "#4aff8a", "#4ad8ff", "#8a5bff"];
      const c = hues[Math.floor(t * 0.5) % hues.length] as string;
      R(l.far, -M, 44, FW, 1, c);
      glow(l.far, 80, 44, 70, c, 0.08);
      for (let i = 0; i < 20; i++)
        R(
          l.front,
          59 + (i % 10) * 4,
          73 + Math.floor(i / 10) * 2,
          3,
          1,
          hues[(i + Math.floor(t * 6)) % hues.length] as string,
        );
    },
  };
}

function sunrise(): Scene {
  return {
    id: "sunrise",
    key: { side: -1, color: "#ffd2a6", a: 0.36 },
    far(g) {
      grad(g, -M, -M, FW, FH, ["#f7e1d2", "#f0d4c4", "#e6c6b6"], "h");
      windowAt(g, 6, 8, 40, 38, "#fff8f0", () => {
        sky(g, 6, 8, 40, 38, "dawn");
        disc(g, 26, 40, 6, "#fff3c4");
        ridge(g, 6, 40, 46, 6, "#9a7a9a", 4);
      });
      g.globalAlpha = 0.35;
      for (let y = 10; y < 70; y++) R(g, 48 + (y - 10) * 0.9, y, 18, 1, "#fff0d8");
      g.globalAlpha = 1;
      R(g, 114, 14, 30, 4, "#c9a88e");
    },
    mid(g) {
      R(g, 104, 44, 64, 12, "#7a5a6a");
      R(g, 104, 54, 64, 18, "#f2e6f0");
      for (let i = 0; i < 8; i++) R(g, 106 + i * 8, 56 + (i % 2) * 6, 4, 4, "#e3cfe0");
      R(g, 112, 48, 18, 7, "#ffffff");
    },
    front(g) {
      desk(g, 74, "#d8b48e", "#b08a66");
      R(g, 26, 66, 10, 8, "#e85a5a");
      R(g, 28, 68, 6, 4, "#fff6e8");
      R(g, 27, 65, 2, 1, "#e85a5a");
      R(g, 33, 65, 2, 1, "#e85a5a");
    },
    live(l, t) {
      cat(l.mid, 136, 56, "#f0a14a", t);
      l.far.globalAlpha = 0.7;
      for (let i = 0; i < 6; i++)
        R(
          l.far,
          52 + ((hh(i) * 40 + t * (1 + hh(i + 1))) % 40),
          18 + ((hh(i + 2) * 40 + t * 0.6) % 40),
          1,
          1,
          "#ffffff",
        );
      l.far.globalAlpha = 1;
    },
  };
}

function kitchen(): Scene {
  return {
    id: "kitchen",
    key: { side: -1, color: "#fff4d8", a: 0.28 },
    far(g) {
      R(g, -M, -M, FW, FH, "#f2efe6");
      R(g, -M, -M, FW, 14, "#7fa6a0");
      for (let x = -M; x < W + M; x += 20) R(g, x, -M, 1, 20, "#6a8f89");
      tiles(g, -M, 30, FW, 26, "#ffffff", "#dfe4e8", 5);
      windowAt(g, 20, 14, 40, 28, "#ffffff", () => {
        sky(g, 20, 14, 40, 28, "day");
        disc(g, 30, 40, 8, GREENS[3] as string);
        disc(g, 48, 42, 7, GREENS[2] as string);
      });
      R(g, -M, 54, FW, 3, "#c9b8a2");
      R(g, 126, 6, 28, 64, "#e8ecef");
      R(g, 126, 30, 28, 1, "#c6ccd2");
      R(g, 128, 18, 1, 8, "#9aa3ac");
      R(g, 128, 34, 1, 10, "#9aa3ac");
      for (let i = 0; i < 4; i++)
        R(g, 134 + (i % 2) * 8, 10 + i * 5, 4, 3, ["#e45b5b", "#f0b43c", "#4fb06d", "#3f7de0"][i] as string);
    },
    mid(g) {
      R(g, 100, 46, 12, 9, "#d24a3a");
      R(g, 102, 44, 8, 2, "#d24a3a");
      R(g, 112, 48, 3, 2, "#d24a3a");
      R(g, 104, 43, 4, 1, "#2b2b33");
    },
    front(g) {
      R(g, -M, 74, FW, H + M - 74, "#ffffff");
      for (let y = 74; y < H + M; y += 4)
        for (let x = -M + ((y / 4) % 2) * 4; x < W + M; x += 8) R(g, x, y, 4, 4, "#e05a5a");
      R(g, -M, 74, FW, 1, "#f6d0d0");
      disc(g, 34, 72, 7, "#e8e0cf");
      R(g, 27, 72, 15, 3, "#e8e0cf");
      disc(g, 30, 68, 3, "#f0b43c");
      disc(g, 36, 68, 3, "#e45b5b");
      disc(g, 33, 65, 2.5, "#7fb85a");
    },
    live(l, t) {
      steam(l.mid, 106, 42, t, 6, 16);
      clouds(l.far, 20, 14, 40, 14, t, "#ffffff", 2, 1);
    },
  };
}

function balcony(): Scene {
  return {
    id: "balcony",
    key: { side: 1, color: "#ffcf8a", a: 0.3 },
    night: true,
    seat: 82,
    far(g) {
      sky(g, -M, -M, FW, 70, "night", 7);
      disc(g, 30, 16, 6, "#f4f1d8");
      disc(g, 32, 15, 5, TEAM_NIGHT[2] as string);
      skyline(g, -M, 30, FW, 66, "#1e2148", "#7fa8ff", 12, null);
      skyline(g, -M, 42, FW, 70, "#0f1230", "#ffd08a", 15, null);
    },
    mid(g) {
      R(g, -M, 56, FW, 2, "#2b2b3a");
      for (let x = -M; x < W + M; x += 6) R(g, x, 58, 1, 16, "#2b2b3a");
      R(g, -M, 72, FW, 2, "#2b2b3a");
      plant(g, 12, 72, 1.4, 1, "#3a2f3f");
      plant(g, 148, 72, 1.6, 1, "#3a2f3f");
    },
    front(g) {
      R(g, 8, 80, 144, 3, "#3a3550");
      grad(g, 8, 83, 144, 14, ["#2b2740", "#1d1a2e"]);
      R(g, 110, 74, 5, 6, "#f4efe6");
    },
    live(l, t) {
      skyline(l.far, -M, 42, FW, 70, "#0f1230", "#ffd08a", 15, t);
      bulbs(l.mid, -4, 52, 164, 52, 4, t, 8);
      const f = flicker(t * 2, 4);
      R(l.front, 112, 71 - Math.round(f * 2), 1, 3, "#ffd27a");
      glow(l.front, 112, 72, 14, "#ffcf8a", 0.3 * f);
      const px = ((t * 5) % (W + 40)) - 20;
      R(l.far, px, 8, 1, 1, Math.sin(t * 7) > 0.5 ? "#ff6b6b" : "#ffffff");
    },
  };
}

function garden(rainy: boolean): Scene {
  return {
    id: rainy ? "garden-rain" : "garden",
    key: { side: 1, color: rainy ? "#e0e6f0" : "#fff0c0", a: rainy ? 0.2 : 0.34 },
    far(g) {
      planks(g, ["#c7a27a", "#bd9870", "#d1ad85"], -M, -M, FW, FH, 6, false);
      windowAt(
        g,
        100,
        8,
        52,
        40,
        "#f4efe6",
        () => {
          if (rainy) grad(g, 100, 8, 52, 40, ["#9aa6b6", "#b6c0cc", "#cdd4dc"]);
          else sky(g, 100, 8, 52, 40, "day");
          ridge(g, 100, 52, 40, 4, rainy ? "#6e8a6e" : (GREENS[3] as string), 4);
          for (let x = 100; x < 152; x += 4) R(g, x, 36, 2, 8, "#f4f4f0");
          R(g, 100, 38, 52, 1, "#f4f4f0");
          R(g, 100, 44, 52, 4, rainy ? "#4f7a4f" : (GREENS[2] as string));
          for (let i = 0; i < 12; i++)
            disc(
              g,
              102 + hh(i) * 48,
              44 + hh(i + 1) * 3,
              1,
              ["#ff7a9a", "#ffd34a", "#ffffff", "#c38bff"][i % 4] as string,
            );
        },
        1,
      );
      R(g, 12, 10, 24, 30, "#7a5a3e");
      R(g, 14, 12, 20, 26, "#5a8a5a");
      for (let i = 0; i < 5; i++)
        R(
          g,
          16 + i * 4,
          30 - i * 3,
          2,
          8 + i * 3,
          ["#e45b5b", "#f0b43c", "#4fb06d", "#c38bff", "#3f7de0"][i] as string,
        );
    },
    mid(g) {
      R(g, 10, 60, 20, 12, "#8a8f96");
      R(g, 10, 60, 20, 1, "#b0b5bc");
      for (let x = 12; x < 30; x += 3) R(g, x, 61, 1, 11, "#6a6f76");
    },
    front(g) {
      desk(g, 74, "#9a7350", "#6e5038");
      plant(g, 126, 74, 0.8, 1, "#c26a4a");
      R(g, 30, 70, 14, 4, "#e9e4da");
      R(g, 32, 68, 3, 2, "#4fb06d");
    },
    live(l, t) {
      if (rainy) rain(l.far, 100, 8, 52, 40, t, "#eef3fa", 30);
      else {
        for (let i = 0; i < 2; i++) {
          const bx = 104 + ((t * (4 + i * 2) + i * 20) % 44);
          const by = 22 + Math.sin(t * 2 + i * 3) * 6;
          const up = Math.sin(t * 14 + i) > 0;
          R(l.far, bx, by, 1, 2, "#3a2a22");
          R(l.far, bx - 2, by - (up ? 1 : 0), 2, 2, i ? "#ffd34a" : "#ff7a9a");
          R(l.far, bx + 1, by - (up ? 1 : 0), 2, 2, i ? "#ffd34a" : "#ff7a9a");
        }
        clouds(l.far, 100, 8, 52, 16, t, "#ffffff", 2, 1);
      }
    },
  };
}

function design(): Scene {
  return {
    id: "design",
    key: { side: 0, color: "#ffffff", a: 0.24 },
    far(g) {
      grad(g, -M, -M, FW, FH, ["#f7f7f5", "#efeeea", "#e6e4de"]);
      R(g, 50, -M, 60, 6, "#dfe8f2");
      g.globalAlpha = 0.3;
      for (let y = 0; y < 60; y++) R(g, 50 - y * 0.2, y, 60 + y * 0.4, 1, "#ffffff");
      g.globalAlpha = 1;
      R(g, 6, 8, 44, 34, "#c9a77c");
      R(g, 7, 9, 42, 32, "#d9bf98");
      const sw = ["#e45b5b", "#f0b43c", "#4fb06d", "#3f7de0", "#9a5be0", "#2fb8b0", "#ff9ec7", "#2b2b33"];
      for (let i = 0; i < 8; i++) {
        R(g, 9 + (i % 4) * 10, 11 + Math.floor(i / 4) * 12, 8, 10, "#ffffff");
        R(g, 10 + (i % 4) * 10, 12 + Math.floor(i / 4) * 12, 6, 6, sw[i] as string);
        R(g, 11 + (i % 4) * 10, 11 + Math.floor(i / 4) * 12, 1, 1, "#d24a3a");
      }
      R(g, 112, 10, 40, 26, "#1b1d23");
      R(g, 113, 11, 38, 24, "#fafafa");
      R(g, 130, 36, 4, 6, "#2a2d35");
      R(g, 124, 41, 16, 2, "#2a2d35");
    },
    mid(g) {
      for (let i = 0; i < 18; i++) R(g, 116, 72 - i * 2, 1, 1, "#2b2b33");
      for (let i = 0; i < 14; i++) R(g, 116 + i, 38 + i * 0.4, 1, 1, "#2b2b33");
      R(g, 128, 42, 8, 4, "#3f7de0");
    },
    front(g) {
      desk(g, 74, "#f2f2f0", "#d6d6d2", false);
      R(g, 60, 74, 30, 3, "#2b2b33");
      R(g, 61, 75, 28, 1, "#4a4a55");
      R(g, 92, 72, 1, 4, "#e45b5b");
      for (let i = 0; i < 5; i++)
        R(g, 24 + i * 3, 70, 2, 5, ["#e45b5b", "#f0b43c", "#4fb06d", "#3f7de0", "#9a5be0"][i] as string);
    },
    live(l, t) {
      const k = (t * 0.25) % 1;
      R(l.far, 116 + Math.round(k * 20), 14, 10, 8, "#3f7de0");
      disc(l.far, 140 - Math.round(k * 10), 26, 4, "#f0b43c");
      R(l.far, 118, 28, 12 + Math.round(Math.sin(t) * 4), 3, "#e45b5b");
      R(l.far, 126 + Math.round(k * 8), 18 + Math.round(Math.sin(t * 2) * 2), 1, 2, "#2b2b33");
      glow(l.mid, 132, 46, 16, "#fff6d8", 0.25);
    },
  };
}

function recording(): Scene {
  return {
    id: "recording",
    key: { side: 1, color: "#ffcf9a", a: 0.28 },
    night: true,
    far(g) {
      planks(g, ["#4a3428", "#3f2c22", "#52392c"], -M, -M, FW, FH, 8);
      R(g, 20, 8, 120, 40, "#151a22");
      R(g, 22, 10, 116, 36, "#1f2a38");
      g.globalAlpha = 0.2;
      for (let i = 0; i < 6; i++) R(g, 30 + i * 18, 10, 6, 36, "#9ab8d8");
      g.globalAlpha = 1;
      R(g, 118, 24, 2, 20, "#555a66");
      R(g, 112, 44, 14, 2, "#555a66");
      disc(g, 119, 20, 4, "#8a8f9a");
      for (let y = 17; y < 24; y += 2) R(g, 116, y, 7, 1, "#6a6f7a");
      for (const x of [26, 44]) {
        R(g, x, 14, 14, 30, "#2b2b33");
        for (let y = 16; y < 42; y += 4) R(g, x + 2, y, 10, 2, "#3a3a45");
      }
    },
    mid(g) {
      R(g, 4, 50, 16, 22, "#1d1d26");
      disc(g, 12, 58, 5, "#2b2b38");
      disc(g, 12, 58, 2, "#121218");
      R(g, 140, 50, 16, 22, "#1d1d26");
      disc(g, 148, 58, 5, "#2b2b38");
      disc(g, 148, 58, 2, "#121218");
    },
    front(g) {
      R(g, -M, 72, FW, 4, "#2b2b33");
      grad(g, -M, 76, FW, 20, ["#1f1f26", "#15151b"]);
      R(g, 20, 70, 120, 3, "#3a3a45");
    },
    live(l, t, level) {
      for (let i = 0; i < 24; i++) {
        const x = 22 + i * 5;
        R(l.front, x + 1, 77, 1, 10, "#0f0f14");
        const v = 0.5 + 0.4 * Math.sin(t * (0.6 + hh(i) * 1.5) + i);
        R(l.front, x, 77 + Math.round(v * 8), 3, 2, i % 6 === 5 ? "#e45b5b" : "#c9ccd6");
      }
      for (let m = 0; m < 2; m++) {
        const v = Math.min(1, level * 1.6 + 0.25 + 0.2 * Math.sin(t * 6 + m));
        for (let i = 0; i < 10; i++)
          R(l.front, 22 + m * 104 + i * 1, 71, 1, 1, i < v * 10 ? (i > 7 ? "#ff6b6b" : "#5be38a") : "#2b2b33");
      }
      glow(l.far, 118, 20, 24, "#ffcf9a", 0.12 * flicker(t, 2));
      if (level > 0.04) {
        R(l.far, 70, 12, 20, 5, "#c8262f");
        text(l.far, 72, 12, "REC", "#ffe3e3");
      }
    },
  };
}

function painter(): Scene {
  return {
    id: "painter",
    key: { side: -1, color: "#ffe6c0", a: 0.32 },
    far(g) {
      grad(g, -M, -M, FW, FH, ["#efe6da", "#e6dccf", "#d9cdbe"], "h");
      clip(g, 8, 4, 34, 60, () => {
        sky(g, 8, 4, 34, 60, "day");
        skyline(g, 8, 36, 34, 64, "#c9b9a6", "#ffffff", 21, null);
      });
      for (let y = 4; y < 20; y++) {
        const half = Math.round(Math.sqrt(Math.max(0, 17 * 17 - (20 - y) ** 2)));
        R(g, 6, y, 25 - half, 1, "#e6dccf");
        R(g, 25 + half, y, 19 - half, 1, "#e6dccf");
      }
      R(g, 24, 4, 1, 60, "#6b5a4a");
      R(g, 8, 34, 34, 1, "#6b5a4a");
      R(g, 6, 64, 38, 3, "#6b5a4a");
      R(g, 118, 10, 30, 36, "#f6f1e7");
      grad(g, 120, 12, 26, 32, ["#7da2ff", "#ff9ec7", "#ffd36b"]);
      disc(g, 136, 22, 4, "#ffef9a");
      R(g, 120, 34, 26, 10, "#4fb06d");
    },
    mid(g) {
      R(g, 130, 46, 2, 30, "#8a6a4a");
      R(g, 120, 74, 22, 2, "#8a6a4a");
      R(g, 14, 50, 22, 24, "#f3efe7");
      R(g, 16, 52, 18, 20, "#9ad0c2");
      disc(g, 25, 60, 5, "#f7b267");
      R(g, 24, 74, 2, 8, "#8a6a4a");
    },
    front(g) {
      desk(g, 76, "#c9b294", "#a68d6e", false);
      for (let i = 0; i < 12; i++)
        disc(
          g,
          hh(i) * 160,
          80 + hh(i + 2) * 8,
          1 + hh(i + 4),
          ["#e45b5b", "#3f7de0", "#f0b43c", "#4fb06d"][i % 4] as string,
        );
      R(g, 106, 66, 7, 10, "#d8e4ef");
      for (let i = 0; i < 4; i++)
        R(g, 107 + i * 2, 60 + (i % 2), 1, 7, ["#8a6a4a", "#3a3a3a", "#c9a77c", "#8a6a4a"][i] as string);
    },
    live(l, t) {
      l.far.globalAlpha = 0.7;
      for (let i = 0; i < 8; i++)
        R(
          l.far,
          44 + ((hh(i) * 60 + t * (1 + hh(i + 1))) % 60),
          16 + ((hh(i + 2) * 50 + t * 0.6) % 50),
          1,
          1,
          "#ffffff",
        );
      l.far.globalAlpha = 1;
      clouds(l.far, 8, 4, 34, 24, t, "#ffffff", 2, 1);
    },
  };
}

function garage(): Scene {
  return {
    id: "garage",
    key: { side: 0, color: "#fff2cc", a: 0.3 },
    far(g) {
      grad(g, -M, -M, FW, FH, ["#9a9ea4", "#8e9298", "#82868c"]);
      for (let i = 0; i < 18; i++) R(g, hh(i) * 160, hh(i + 3) * 90, 2, 1, "#7a7e84");
      R(g, 4, 8, 48, 34, "#c9a77c");
      for (let y = 10; y < 42; y += 3) for (let x = 6; x < 52; x += 3) R(g, x, y, 1, 1, "#9a7c56");
      R(g, 8, 12, 2, 16, "#3a3a45");
      R(g, 6, 12, 6, 3, "#3a3a45");
      R(g, 16, 12, 3, 20, "#d24a3a");
      R(g, 16, 30, 3, 4, "#3a3a45");
      disc(g, 30, 20, 5, "#3a3a45");
      disc(g, 30, 20, 3, "#c9a77c");
      R(g, 40, 12, 2, 18, "#6a6f76");
      R(g, 38, 12, 6, 2, "#6a6f76");
      R(g, 46, 14, 3, 14, "#f0b43c");
      R(g, 106, 4, 54, 48, "#c4c8ce");
      for (let y = 6; y < 30; y += 4) R(g, 106, y, 54, 1, "#a6aab0");
      clip(g, 106, 30, 54, 22, () => {
        sky(g, 106, 30, 54, 22, "day");
        R(g, 106, 44, 54, 8, "#9a9a92");
        disc(g, 140, 38, 6, GREENS[2] as string);
      });
    },
    mid(g) {
      R(g, 112, 56, 26, 16, "#d24a3a");
      R(g, 112, 56, 26, 1, "#ff6a5a");
      for (let y = 60; y < 72; y += 4) R(g, 112, y, 26, 1, "#9a2a22");
      for (let y = 61; y < 72; y += 4) R(g, 123, y, 4, 1, "#c9ccd6");
    },
    front(g) {
      desk(g, 74, "#a98458", "#7a5c3a");
      R(g, 22, 66, 14, 8, "#3a3d44");
      R(g, 24, 64, 10, 2, "#3a3d44");
      R(g, 36, 69, 6, 2, "#6a6f76");
      R(g, 100, 70, 10, 4, "#e3b448");
    },
    live(l, t) {
      const sw = Math.sin(t * 1.1) * 3;
      for (let y = -M; y < 14; y++) R(l.mid, 80 + (sw * (y + M)) / 20, y, 1, 1, "#2a2a2a");
      const bx = 80 + sw;
      R(l.mid, bx - 1, 14, 3, 4, "#fff4c4");
      glow(l.mid, bx, 18, 26, "#fff2cc", 0.16 * flicker(t, 11));
    },
  };
}

function lab(): Scene {
  return {
    id: "lab",
    key: { side: 0, color: "#e8fbff", a: 0.24 },
    far(g) {
      tiles(g, -M, -M, FW, FH, "#d8eeec", "#bcdcd8", 6);
      R(g, 8, 8, 40, 24, "#ffffff");
      R(g, 8, 8, 40, 1, "#c6ccd2");
      for (let i = 0; i < 18; i++) R(g, 11 + i, 13 + Math.round(Math.sin(i * 0.7) * 2), 1, 1, "#3f7de0");
      disc(g, 38, 14, 3, "#3f7de0");
      disc(g, 38, 14, 2, "#ffffff");
      for (let i = 0; i < 3; i++) R(g, 11, 19 + i * 4, 10 + Math.floor(hh(i) * 24), 1, "#e45b5b");
      shelf(g, 108, 22, 46, "#ffffff");
      for (let i = 0; i < 6; i++) {
        const c = ["#4fb06d", "#e45b5b", "#3f7de0", "#f0b43c", "#9a5be0", "#2fb8b0"][i] as string;
        R(g, 110 + i * 7, 14, 4, 8, "#e8f4f6");
        R(g, 110 + i * 7, 17, 4, 5, c);
      }
    },
    mid(g) {
      R(g, 120, 52, 4, 18, "#e8ecef");
      R(g, 116, 68, 14, 4, "#3a3d44");
      R(g, 118, 46, 10, 7, "#3a3d44");
      R(g, 122, 40, 3, 7, "#5a5d66");
    },
    front(g) {
      desk(g, 74, "#f4f6f8", "#c9d2d8", false);
      for (const [x, c] of [
        [20, "#4fb06d"],
        [32, "#9a5be0"],
        [98, "#3f7de0"],
      ] as [number, string][]) {
        R(g, x + 2, 62, 3, 4, "#e8f4f6");
        R(g, x, 66, 7, 8, "#e8f4f6");
        R(g, x + 1, 68, 5, 6, c);
      }
    },
    live(l, t) {
      for (const [x, c] of [
        [20, "#c8ffd8"],
        [32, "#e8d8ff"],
        [98, "#d0e4ff"],
      ] as [number, string][])
        for (let i = 0; i < 3; i++) {
          const p = (t * 0.7 + i / 3 + x) % 1;
          R(l.front, x + 2 + ((i * 2) % 4), 73 - p * 14, 1, 1, c);
        }
    },
  };
}

function greenhouse(): Scene {
  return {
    id: "greenhouse",
    key: { side: -1, color: "#f4ffd0", a: 0.34 },
    far(g) {
      sky(g, -M, -M, FW, FH, "day");
      ridge(g, -M, FW, 58, 8, "#8fc48a", 6);
      for (let x = -M; x < W + M; x += 20) R(g, x, -M, 1, FH, "#e8efe8");
      for (let y = 4; y < H; y += 18) R(g, -M, y, FW, 1, "#e8efe8");
      g.globalAlpha = 0.18;
      R(g, -M, -M, FW, FH, "#ffffff");
      g.globalAlpha = 1;
    },
    mid(g) {
      R(g, -M, 56, FW, 3, "#8a6a4a");
      for (let i = 0; i < 9; i++) plant(g, 4 + i * 19, 56, 0.6 + hh(i) * 0.3, -1, "#c26a4a");
      for (const x of [20, 140]) {
        R(g, x, -M, 1, 18, "#6a6f76");
        R(g, x - 4, 12, 9, 5, "#c26a4a");
        for (let i = 0; i < 4; i++) R(g, x - 4 + i * 3, 17, 1, 6 + i * 2, GREENS[2] as string);
      }
    },
    front(g) {
      desk(g, 76, "#9a7a58", "#6e5438");
      plant(g, 30, 76, 1, -1, "#e9e4da");
      plant(g, 128, 76, 0.9, -1, "#c26a4a");
    },
    live(l, t) {
      const bx = 80 + Math.sin(t * 0.9) * 50;
      const by = 30 + Math.sin(t * 2.1) * 10;
      R(l.mid, bx, by, 2, 1, "#f0c22a");
      R(l.mid, bx + 1, by, 1, 1, "#2b2b2b");
      if (Math.sin(t * 20) > 0) R(l.mid, bx, by - 1, 2, 1, "#ffffff");
      clouds(l.far, -M, -M, FW, 30, t, "#ffffff", 3, 1);
    },
  };
}

function terrace(night: boolean): Scene {
  return {
    id: night ? "terrace-night" : "terrace",
    key: { side: 0, color: night ? "#ffcf8a" : "#fff6e0", a: 0.3 },
    night,
    seat: 82,
    far(g) {
      sky(g, -M, -M, FW, 30, night ? "night" : "day", 2);
      const fac = ["#d9a07a", "#b8c4d0", "#e6d3a0", "#c98f8f", "#a8b89a"];
      for (let i = 0; i < 6; i++) {
        const x = -M + i * 30;
        const c = fac[i % fac.length] as string;
        const top = 6 + Math.floor(hh(i) * 10);
        R(g, x, top, 30, 60, night ? mix(c, "#0a1030", 0.6) : c);
        for (let wy = top + 4; wy < 48; wy += 9)
          for (let wx = x + 4; wx < x + 26; wx += 8)
            R(g, wx, wy, 5, 6, night ? (hh(wx + wy) > 0.4 ? "#ffd08a" : "#1a2040") : "#7f9ab8");
      }
      R(g, -M, 50, FW, 4, night ? "#2a2a33" : "#8a8a8a");
      R(g, -M, 54, FW, 2, night ? "#3a3a45" : "#b5b5b0");
    },
    mid(g) {
      for (let x = -M; x < W + M; x += 10) R(g, x, -M, 10, 12, (x / 10) % 2 ? "#ffffff" : "#d24a3a");
      for (let x = -M; x < W + M; x += 10) R(g, x + 2, 6, 6, 2, (x / 10) % 2 ? "#ffffff" : "#d24a3a");
      R(g, -M, 56, FW, 30, night ? "#4a4550" : "#c9c2b5");
      for (let x = -M; x < W + M; x += 12) R(g, x, 56, 1, 30, night ? "#3a3540" : "#b5ad9f");
      plant(g, 150, 70, 1.4, 0, "#2d2a38");
    },
    front(g) {
      for (let y = 0; y < 6; y++) {
        const half = Math.round(64 * Math.sqrt(1 - ((y - 2.5) / 3.2) ** 2));
        R(g, 80 - half, 79 + y, half * 2, 1, y < 2 ? "#ffffff" : "#ece8e0");
      }
      R(g, 18, 85, 124, 2, "#b9b3a8");
      R(g, 77, 87, 6, 12, "#3a3a40");
      R(g, 104, 76, 12, 2, "#ffffff");
      R(g, 106, 70, 8, 6, "#ffffff");
      R(g, 107, 70, 6, 1, "#6b3f22");
      R(g, 34, 78, 14, 4, "#e3a24a");
      R(g, 36, 77, 10, 1, "#f0c27a");
    },
    live(l, t) {
      traffic(l.far, -M, FW, 53, t, night);
      if (night) bulbs(l.mid, -4, 10, 164, 10, 3, t, 8);
      else {
        const px = ((t * 6) % (W + 30)) - 15;
        spr(l.far, px, 41, spriteBody("rose"), "#ffffff", 1);
        spr(l.far, W - px, 42, spriteBody("teal"), "#ffffff", 1);
      }
      steam(l.front, 109, 69, t, 4, 10);
    },
  };
}

function diner(): Scene {
  return {
    id: "diner",
    key: { side: 1, color: "#ff8aa8", a: 0.28 },
    night: true,
    far(g) {
      R(g, -M, -M, FW, FH, "#2a2236");
      windowAt(
        g,
        4,
        6,
        152,
        44,
        "#c9ccd6",
        () => {
          grad(g, 4, 6, 152, 44, [TEAM_NIGHT[1], TEAM_NIGHT[3], "#2a2a4a"] as string[]);
          skyline(g, 4, 20, 152, 50, "#151a33", "#ffd08a", 19, null);
        },
        3,
      );
    },
    mid(g) {
      R(g, -M, 48, FW, 26, "#b8323a");
      for (let x = -M; x < W + M; x += 8) R(g, x, 48, 1, 26, "#8a2028");
      R(g, -M, 48, FW, 2, "#d84a52");
      R(g, -M, 72, FW, 2, "#c9ccd6");
    },
    front(g) {
      R(g, -M, 76, FW, 3, "#e8ecef");
      R(g, -M, 79, FW, 20, "#d0d6dc");
      R(g, -M, 76, FW, 1, "#ffffff");
      R(g, 110, 62, 8, 14, "#ffc9da");
      R(g, 109, 61, 10, 2, "#ffffff");
      R(g, 115, 52, 1, 9, "#e45b5b");
      R(g, 28, 72, 6, 4, "#c9ccd6");
      R(g, 36, 70, 4, 6, "#e45b5b");
    },
    live(l, t) {
      rain(l.far, 4, 6, 152, 44, t, "#9fb8ff", 40);
      const on = flicker(t * 1.5, 13) > 0.86;
      text(l.far, 120, 12, "OPEN", on ? "#ff5a8a" : "#5a2a3a");
      if (on) glow(l.far, 127, 14, 18, "#ff5a8a", 0.2);
      traffic(l.far, 4, 152, 49, t, true);
    },
  };
}

function teahouse(): Scene {
  return {
    id: "teahouse",
    key: { side: -1, color: "#fff2d8", a: 0.3 },
    far(g) {
      R(g, -M, -M, FW, FH, "#5a4434");
      for (let i = 0; i < 4; i++) {
        const x = -M + i * 44;
        if (i === 1) {
          sky(g, x + 2, 0, 40, 60, "day");
          R(g, x + 2, 50, 40, 10, "#8fae7a");
        } else {
          R(g, x + 2, 0, 40, 60, "#f4ead6");
          for (let gx = x + 2; gx < x + 42; gx += 8) R(g, gx, 0, 1, 60, "#7a5a40");
          for (let gy = 0; gy < 60; gy += 10) R(g, x + 2, gy, 40, 1, "#7a5a40");
        }
      }
      R(g, -M, 60, FW, 3, "#3a2a20");
    },
    mid(g) {
      R(g, -M, 63, FW, 20, "#c9b77a");
      for (let x = -M; x < W + M; x += 20) R(g, x, 63, 1, 20, "#a8964f");
      R(g, 126, 52, 16, 4, "#3a5a6a");
      disc(g, 134, 46, 7, GREENS[1] as string);
      disc(g, 128, 44, 4, GREENS[2] as string);
      R(g, 133, 46, 2, 6, "#5a3a26");
    },
    front(g) {
      R(g, 10, 74, 140, 3, "#5a3a26");
      grad(g, 10, 77, 140, 20, ["#4a2e1e", "#2e1c12"]);
      disc(g, 108, 70, 5, "#6a8a7a");
      R(g, 113, 67, 4, 2, "#6a8a7a");
      R(g, 106, 64, 4, 1, "#3a4a40");
      R(g, 32, 70, 5, 4, "#e8e0cf");
      R(g, 42, 70, 5, 4, "#e8e0cf");
    },
    live(l, t) {
      for (let s = 0; s < 6; s++) {
        const x0 = 42 + s * 7;
        const sw = Math.sin(t * 0.7 + s) * 1.5;
        for (let y = 0; y < 58; y += 1) R(l.far, x0 + (sw * (58 - y)) / 58, y, 2, 1, s % 2 ? "#5a8a4a" : "#6fa05a");
        R(l.far, x0 + sw * 0.5 - 2, 10 + s * 7, 3, 1, "#8ac46e");
      }
      steam(l.front, 116, 66, t, 4, 10);
    },
  };
}

function library(night: boolean): Scene {
  return {
    id: night ? "library-night" : "library",
    key: { side: -1, color: night ? "#b8ffb0" : "#fff0cc", a: night ? 0.28 : 0.26 },
    night,
    far(g) {
      R(g, -M, -M, FW, FH, night ? "#2a1f18" : "#5a3e2a");
      for (let y = 4; y < 72; y += 12) {
        R(g, -M, y + 10, FW, 2, night ? "#1d140e" : "#3a2818");
        books(g, -M + 1, y + 10, FW - 2, y * 3 + 1);
      }
      if (night) {
        R(g, 70, -M, 20, 14, "#1d140e");
        clip(g, 72, -M, 16, 12, () => {
          sky(g, 72, -M, 16, 12, "night");
          disc(g, 82, 0, 3, "#f4f1d8");
        });
        g.globalAlpha = 0.55;
        R(g, -M, -M, FW, FH, "#0a0a20");
        g.globalAlpha = 1;
      }
    },
    mid(g) {
      for (let y = 0; y < 70; y += 6) R(g, 128, y, 18, 1, "#8a6a4a");
      R(g, 128, -M, 2, 76, "#8a6a4a");
      R(g, 144, -M, 2, 76, "#8a6a4a");
    },
    front(g) {
      desk(g, 74, "#6a4a32", "#4a3222");
      R(g, 24, 70, 2, 4, "#c9a43a");
      R(g, 16, 66, 18, 4, "#1f7a4a");
      R(g, 16, 66, 18, 1, "#3faa6a");
      R(g, 22, 73, 6, 1, "#c9a43a");
      R(g, 100, 70, 16, 4, "#8a2a2a");
      R(g, 101, 69, 14, 1, "#f2e6c8");
    },
    live(l, t) {
      const f = flicker(t, 7);
      glow(l.front, 25, 72, night ? 34 : 20, "#c8ffb0", (night ? 0.3 : 0.16) * f);
      if (night) glow(l.far, 80, 2, 30, "#bcd0ff", 0.08);
      l.far.globalAlpha = 0.5;
      for (let i = 0; i < 4; i++)
        R(l.far, 30 + ((hh(i) * 100 + t * 0.8) % 100), 20 + ((hh(i + 2) * 40 + t * 0.4) % 40), 1, 1, "#ffe8b8");
      l.far.globalAlpha = 1;
    },
  };
}

function bookshop(): Scene {
  return {
    id: "bookshop",
    key: { side: 1, color: "#fff0d0", a: 0.3 },
    far(g) {
      R(g, -M, -M, FW, FH, "#3e5a4e");
      for (let y = 4; y < 70; y += 11) {
        shelf(g, -M, y + 10, 64, "#6b4a33");
        books(g, -M + 1, y + 10, 62, y * 7 + 3);
      }
      windowAt(
        g,
        104,
        8,
        52,
        50,
        "#2a3a34",
        () => {
          sky(g, 104, 8, 52, 50, "day");
          R(g, 104, 30, 52, 28, "#d9c6a8");
          for (let x = 108; x < 156; x += 12) R(g, x, 34, 6, 10, "#7f9ab8");
          R(g, 104, 52, 52, 6, "#a8a49a");
        },
        1,
      );
      text(g, 112, 12, "BOOKS", "#d4a84a");
    },
    mid(g) {
      for (let i = 0; i < 4; i++)
        R(g, 108 + (i % 2) * 2, 70 - i * 3, 22, 3, ["#c0504d", "#4f81bd", "#e3b448", "#9bbb59"][i] as string);
    },
    front(g) {
      desk(g, 76, "#8a5e3c", "#5e3e26");
      for (let i = 0; i < 5; i++)
        R(g, 20 + (i % 2), 74 - i * 3, 24, 3, ["#8064a2", "#4bacc6", "#d27d48", "#c0504d", "#6b6f78"][i] as string);
    },
    live(l, t) {
      cat(l.front, 24, 59, "#3a3a40", t);
      const px = ((t * 5) % 70) - 10;
      spr(l.far, 104 + px, 44, spriteBody("indigo"), "#ffffff", 1);
    },
  };
}

function cowork(): Scene {
  return {
    id: "cowork",
    key: { side: -1, color: "#fff0d8", a: 0.28 },
    far(g) {
      bricks(g, "#a85a44", "#7e3e2e", "#c06a52");
      for (let i = 0; i < 3; i++)
        windowAt(
          g,
          6 + i * 54,
          6,
          40,
          34,
          "#2b2b33",
          () => {
            sky(g, 6 + i * 54, 6, 40, 34, "day");
            skyline(g, 6 + i * 54, 20, 40, 40, "#b9c9e2", "#ffffff", 30 + i, null);
          },
          3,
        );
    },
    mid(g) {
      R(g, -M, 54, FW, 3, "#e8e0cf");
      R(g, -M, 57, FW, 2, "#b8ad98");
    },
    front(g) {
      desk(g, 74, "#c9a27a", "#9a7652");
      laptopBack(g, 104, 63);
      mug(g, 30, 66, "#2b2b33", -1);
    },
    live(l, t) {
      const who = ["rose", "teal", "amber", "violet", "green", "indigo"];
      who.forEach((c, i) => {
        const x = 4 + i * 27;
        if (x > 48 && x < 100) return;
        const bob = Math.sin(t * 2 + i * 1.7) > 0.7 ? 1 : 0;
        spr(l.mid, x, 45 - bob, spriteBody(c as never), "#ffffff", 1, (t + i) % 4.3 < 0.15);
        R(l.mid, x - 2, 52, 10, 2, "#c9ced8");
      });
      for (const [x, ph] of [
        [30, 0],
        [80, 1],
        [130, 2],
      ] as [number, number][]) {
        R(l.mid, x, -M, 1, 10, "#2a2a2a");
        R(l.mid, x - 3, 4, 7, 3, "#2a2a2a");
        glow(l.mid, x, 8, 16, "#ffe2a8", 0.14 * flicker(t, ph));
      }
    },
  };
}

function tidy(): Scene {
  return {
    id: "tidy",
    key: { side: 0, color: "#ffffff", a: 0.22 },
    far(g) {
      grad(g, -M, -M, FW, FH, ["#dfe6ec", "#d6dde4", "#cbd3db"], "h");
      R(g, 10, 10, 36, 24, "#2b2d33");
      R(g, 11, 11, 34, 22, "#ffffff");
      for (let i = 0; i < 30; i++) R(g, 13 + i, 30 - Math.round(i * 0.45 + Math.sin(i * 0.9) * 2), 1, 1, "#3f9a6a");
      R(g, 13, 31, 30, 1, "#c6ccd2");
      shelf(g, 108, 30, 46, "#e8ecef");
      for (let i = 0; i < 9; i++)
        R(
          g,
          110 + i * 5,
          18,
          4,
          12,
          ["#3f7de0", "#3f7de0", "#2fb8b0", "#2fb8b0", "#4fb06d", "#4fb06d", "#f0b43c", "#f0b43c", "#e45b5b"][
            i
          ] as string,
        );
      for (let i = 0; i < 9; i++) R(g, 111 + i * 5, 24, 2, 3, "#ffffff");
      disc(g, 128, 8, 6, "#ffffff");
      disc(g, 128, 8, 5, "#f4f6f8");
    },
    mid(g) {
      R(g, 134, 44, 20, 28, "#9aa3ac");
      for (let y = 46; y < 72; y += 9) {
        R(g, 136, y, 16, 7, "#b0b8c0");
        R(g, 142, y + 3, 4, 1, "#5a6068");
      }
      plant(g, 14, 72, 1.2, 0, "#ffffff");
    },
    front(g) {
      desk(g, 74, "#e8e4dc", "#c6c0b4", false);
      R(g, 28, 70, 18, 4, "#ffffff");
      R(g, 29, 68, 16, 2, "#f4f2ee");
      R(g, 102, 66, 10, 8, "#3a3d44");
      for (let i = 0; i < 6; i++) R(g, 103 + (i % 3) * 3, 69 + Math.floor(i / 3) * 2, 2, 1, "#c9ccd6");
      R(g, 103, 67, 8, 1, "#9ad0a0");
    },
    live(l, t) {
      const s = Math.floor(t) % 60;
      const a = (s / 60) * Math.PI * 2 - Math.PI / 2;
      for (let r = 0; r < 4; r++)
        R(l.far, 128 + Math.round(Math.cos(a) * r), 8 + Math.round(Math.sin(a) * r), 1, 1, "#e45b5b");
      R(l.far, 128, 5, 1, 3, "#2b2b33");
      R(l.far, 128, 8, 3, 1, "#2b2b33");
    },
  };
}

function corner(night: boolean): Scene {
  return {
    id: night ? "corner-night" : "corner",
    key: { side: night ? 1 : -1, color: night ? "#ffd59a" : "#fff6e0", a: 0.28 },
    night,
    far(g) {
      sky(g, -M, -M, FW, 70, night ? "night" : "day", 9);
      skyline(g, -M, 20, FW, 60, night ? "#1e2148" : "#a9bcd6", night ? "#7fa8ff" : "#dfe9f8", 41, null);
      skyline(g, -M, 36, FW, 64, night ? "#0f1230" : "#8ea4c4", night ? "#ffd08a" : "#cfdcf0", 44, null);
      R(g, -M, 60, FW, 40, night ? "#1d1d2a" : "#d6d0c4");
      for (const x of [0, 52, 104]) R(g, x, -M, 2, 66, night ? "#0c0c18" : "#3a3d44");
      R(g, 78, -M, 3, 66, night ? "#0c0c18" : "#3a3d44");
    },
    mid(g) {
      disc(g, 140, 50, 7, "#3f7de0");
      R(g, 136, 46, 4, 3, "#4fb06d");
      R(g, 142, 52, 3, 3, "#4fb06d");
      R(g, 139, 58, 2, 6, "#8a6a4a");
      R(g, 134, 64, 12, 2, "#8a6a4a");
      R(g, 14, 56, 3, 6, "#e3b448");
      R(g, 12, 54, 7, 3, "#e3b448");
      R(g, 12, 62, 7, 2, "#3a2a1a");
    },
    front(g) {
      desk(g, 74, "#4a2e1e", "#2e1c12");
      R(g, 30, 70, 20, 4, "#c9a43a");
      R(g, 31, 71, 18, 2, "#2e1c12");
    },
    live(l, t) {
      if (night) skyline(l.far, -M, 36, FW, 64, "#0f1230", "#ffd08a", 44, t);
      else clouds(l.far, -M, -M, FW, 30, t, "#ffffff", 3, 1.4);
      const px = ((t * 6) % (W + 40)) - 20;
      R(l.far, px, 6, 3, 1, night ? "#ff6b6b" : "#ffffff");
      if (night) glow(l.front, 110, 70, 20, "#ffd59a", 0.18 * flicker(t, 3));
    },
  };
}

function meeting(): Scene {
  return {
    id: "meeting",
    key: { side: 0, color: "#ffffff", a: 0.22 },
    far(g) {
      grad(g, -M, -M, FW, FH, ["#eef0f2", "#e6e9ec", "#dde1e5"], "h");
      R(g, 4, 8, 50, 34, "#c6ccd2");
      R(g, 5, 9, 48, 32, "#ffffff");
      R(g, 9, 14, 10, 6, "#3f7de0");
      R(g, 29, 14, 10, 6, "#3f7de0");
      R(g, 19, 30, 10, 6, "#3f7de0");
      R(g, 10, 15, 8, 4, "#ffffff");
      R(g, 30, 15, 8, 4, "#ffffff");
      R(g, 20, 31, 8, 4, "#ffffff");
      R(g, 19, 17, 10, 1, "#2b2b33");
      R(g, 24, 20, 1, 10, "#2b2b33");
      for (let i = 0; i < 6; i++)
        R(
          g,
          42 + (i % 2) * 5,
          12 + Math.floor(i / 2) * 7,
          4,
          4,
          ["#ffe14a", "#ff9ec7", "#9ad0ff", "#ffe14a", "#b8f5d0", "#ff9ec7"][i] as string,
        );
      R(g, 108, 10, 46, 28, "#1b1d23");
      R(g, -M, 48, FW, 4, "#c9d6e0");
      g.globalAlpha = 0.5;
      R(g, -M, 49, FW, 2, "#ffffff");
      g.globalAlpha = 1;
    },
    mid(g) {
      plant(g, 150, 72, 1.3, 0, "#ffffff");
    },
    front(g) {
      desk(g, 74, "#f4f4f2", "#d4d4cf", false);
      for (const x of [24, 34, 116]) {
        R(g, x, 64, 4, 10, "#bfe1ff");
        R(g, x + 1, 62, 2, 2, "#3f7de0");
      }
    },
    live(l, t) {
      const slide = Math.floor(t / 4) % 3;
      R(l.far, 109, 11, 44, 26, "#ffffff");
      if (slide === 0)
        for (let i = 0; i < 6; i++)
          R(l.far, 113 + i * 6, 33 - (6 + i * 3), 4, 6 + i * 3, i === 5 ? "#e45b5b" : "#3f7de0");
      else if (slide === 1) {
        disc(l.far, 131, 24, 9, "#3f7de0");
        for (let y = -9; y <= 0; y++) R(l.far, 131, 24 + y, Math.round(Math.sqrt(81 - y * y)), 1, "#f0b43c");
      } else {
        text(l.far, 113, 15, "Q4", "#2b2b33");
        for (let i = 0; i < 3; i++) R(l.far, 113, 23 + i * 4, 20 + i * 8, 1, "#8a8f9a");
      }
    },
  };
}

function support(): Scene {
  return {
    id: "support",
    key: { side: 0, color: "#f4fbff", a: 0.22 },
    screenGlow: "#bfe1ff",
    far(g) {
      grad(g, -M, -M, FW, FH, ["#e2ecf4", "#d8e3ec", "#cdd9e3"]);
      R(g, 50, 4, 60, 22, "#1b1d23");
      R(g, 51, 5, 58, 20, "#14203d");
      R(g, -M, 44, FW, 2, "#b8c4ce");
    },
    mid(g) {
      for (const x of [-2, 120]) {
        R(g, x, 40, 42, 22, "#7a9ab0");
        R(g, x, 40, 42, 2, "#9ab8cc");
      }
    },
    front(g) {
      desk(g, 74, "#eef2f5", "#c8d2da", false);
      R(g, 30, 68, 14, 6, "#ffe14a");
      R(g, 32, 70, 10, 1, "#8a7a2a");
      R(g, 112, 66, 2, 8, "#3a3d44");
      R(g, 108, 64, 10, 3, "#3a3d44");
    },
    live(l, t) {
      const q = 3 + (Math.floor(t / 3) % 4);
      text(l.far, 54, 8, "Q", "#7fb0ff");
      for (let i = 0; i < q; i++) R(l.far, 60 + i * 5, 9, 3, 3, i === 0 ? "#ffcb6b" : "#7fb0ff");
      for (let i = 0; i < 26; i++)
        R(l.far, 54 + i * 2, 22 - Math.round(4 + 3 * Math.sin(i * 0.6 + t * 0.5)), 1, 1, "#a5e075");
      for (const [x, c, ph] of [
        [10, "rose", 0],
        [26, "amber", 1],
        [128, "teal", 2],
        [144, "violet", 3],
      ] as [number, string, number][]) {
        const talk = Math.sin(t * 1.3 + ph) > 0;
        spr(l.mid, x, 31 - (talk && Math.sin(t * 8) > 0 ? 1 : 0), spriteBody(c as never), "#ffffff", 1);
        R(l.mid, x - 1, 31, 11, 1, "#2b2b33");
        R(l.mid, x - 1, 32, 1, 3, "#2b2b33");
        R(l.mid, x + 9, 32, 1, 3, "#2b2b33");
      }
    },
  };
}

function servers(): Scene {
  return {
    id: "servers",
    key: { side: 0, color: "#9cd0ff", a: 0.28 },
    night: true,
    far(g) {
      R(g, -M, -M, FW, FH, "#101a2c");
      grad(g, 52, 8, 56, 56, ["#14223a", "#1d3354", "#26446a"]);
      const rack = (x: number, w: number, top: number, bottom: number, shade: number) => {
        R(g, x, top, w, bottom - top, mix("#3a4a66", "#101a2c", shade));
        R(g, x, top, w, 1, mix("#5a6e90", "#101a2c", shade));
        R(g, x + w - 1, top, 1, bottom - top, mix("#1d2638", "#101a2c", shade));
        for (let y = top + 3; y < bottom - 2; y += 3) R(g, x + 2, y, w - 4, 2, mix("#24304a", "#101a2c", shade));
      };
      rack(-M, 22, 4, 66, 0);
      rack(16, 18, 10, 64, 0.2);
      rack(34, 14, 16, 62, 0.45);
      rack(112, 14, 16, 62, 0.45);
      rack(126, 18, 10, 64, 0.2);
      rack(144, 22, 4, 66, 0);
      for (let x = -M; x < W + M; x += 3) R(g, x, 1, 2, 2, "#2b3a56");
      R(g, 52, 2, 56, 1, "#9cd0ff");
    },
    mid(g) {
      R(g, -M, 64, FW, 30, "#1a2333");
      for (let x = -M; x < W + M; x += 10) R(g, x, 64, 1, 30, "#253046");
      for (let y = 64; y < 90; y += 8) R(g, -M, y, FW, 1, "#253046");
    },
    front(g) {
      desk(g, 74, "#2b3650", "#1a2333", false);
      laptopBack(g, 102, 63, "#3a4560");
    },
    live(l, t) {
      for (let i = 0; i < 90; i++) {
        const left = i % 2 === 0;
        const x = left ? -4 + Math.floor(hh(i) * 50) : 114 + Math.floor(hh(i) * 50);
        const y = 8 + Math.floor(hh(i + 7) * 54);
        const on = Math.sin(t * (2 + hh(i + 3) * 6) + i) > 0.2;
        if (on) R(l.far, x, y, 1, 1, hh(i + 11) > 0.85 ? "#ffb84a" : "#4aff8a");
      }
      const w = Math.sin(t * 2) > 0.95;
      R(l.far, 79, 6, 3, 2, w ? "#ff4a4a" : "#5a1a1a");
      glow(l.far, 80, 34, 40, "#6ab8ff", 0.08 + 0.02 * Math.sin(t));
    },
  };
}

function train(night: boolean): Scene {
  return {
    id: night ? "train-night" : "train",
    key: { side: -1, color: night ? "#ffd59a" : "#ffffff", a: 0.26 },
    night,
    far(g) {
      R(g, -M, -M, FW, FH, night ? "#2a2a38" : "#c9ccd2");
      R(g, -M, -M, FW, 6, night ? "#1d1d28" : "#9aa0aa");
      for (const x of [-M + 4, 92]) {
        R(g, x, 8, 72, 44, "#1d1d22");
        clip(g, x + 2, 10, 68, 40, () => sky(g, x + 2, 10, 68, 40, night ? "night" : "day", x));
      }
      R(g, -M, 2, FW, 2, "#6a6f76");
    },
    mid(g) {
      for (const x of [-2, 120]) {
        R(g, x, 52, 42, 24, night ? "#3a4a7a" : "#3f5a9a");
        R(g, x + 2, 52, 38, 3, night ? "#4a5a8a" : "#5a74b8");
        R(g, x + 14, 50, 14, 4, "#f2efe9");
      }
    },
    front(g) {
      R(g, 6, 74, 148, 3, "#c9c4ba");
      grad(g, 6, 77, 148, 20, ["#8a857a", "#5a564e"]);
      R(g, 104, 66, 8, 8, "#f6f3ee");
      R(g, 105, 66, 6, 1, "#6b3f22");
    },
    live(l, t) {
      for (const x0 of [-M + 6, 94]) {
        clip(l.far, x0, 10, 68, 40, () => {
          if (night) {
            for (let i = 0; i < 8; i++) {
              const x = x0 + 68 - ((t * 60 + hh(i) * 200) % 90);
              R(l.far, x, 30 + hh(i + 2) * 16, 6, 1, i % 3 ? "#ffd08a" : "#7fa8ff");
            }
            for (let i = 0; i < 68; i++)
              R(l.far, x0 + i, 46 + Math.round(Math.sin((i + t * 30) * 0.08) * 1.5), 1, 6, "#0a0c18");
          } else {
            for (let i = 0; i < 68; i++) {
              const u = i + t * 8;
              const h1 = Math.round(8 + 5 * Math.sin(u * 0.05) + 3 * Math.sin(u * 0.13));
              R(l.far, x0 + i, 38 - h1, 1, h1 + 12, "#8fb8d8");
              const v = i + t * 30;
              const h2 = Math.round(4 + 3 * Math.sin(v * 0.09));
              R(l.far, x0 + i, 44 - h2, 1, h2 + 8, GREENS[3] as string);
            }
            const p = 68 - ((t * 70) % 120);
            R(l.far, x0 + p, 18, 2, 32, "#4a3a2a");
            R(l.far, x0 + p - 3, 20, 8, 1, "#4a3a2a");
          }
        });
      }
      const rip = Math.sin(t * 9) > 0.3 ? "#8a5a3a" : "#6b3f22";
      R(l.front, 105, 66, 6, 1, rip);
    },
  };
}

function subway(): Scene {
  return {
    id: "subway",
    key: { side: 0, color: "#f0f8ff", a: 0.26 },
    far(g) {
      R(g, -M, -M, FW, FH, "#c6ccd2");
      R(g, -M, -M, FW, 4, "#f4f8ff");
      R(g, -M, 4, FW, 8, "#e8ecef");
      for (let i = 0; i < 5; i++)
        R(g, 2 + i * 32, 5, 28, 6, ["#ffe14a", "#9ad0ff", "#ff9ec7", "#b8f5d0", "#ffcb6b"][i] as string);
      for (const x of [-M + 4, 54, 112]) R(g, x, 16, 44, 30, "#14161c");
      R(g, -M, 48, FW, 2, "#9aa0aa");
    },
    mid(g) {
      R(g, -M, 56, FW, 18, "#e8a23a");
      R(g, -M, 56, FW, 2, "#f4c26a");
      for (let x = -M; x < W + M; x += 16) R(g, x, 56, 1, 18, "#c8821a");
      for (const x of [30, 130]) R(g, x, -M, 2, 80, "#d8dde2");
    },
    front(g) {
      R(g, -M, 76, FW, 20, "#4a4f58");
      for (let i = 0; i < 20; i++) R(g, hh(i) * 160, 78 + hh(i + 1) * 14, 1, 1, "#5a5f68");
    },
    live(l, t) {
      for (const x0 of [-M + 4, 54, 112])
        clip(l.far, x0, 16, 44, 30, () => {
          const p = (t * 90) % 60;
          R(l.far, x0 + 44 - p, 28, 4, 2, "#ffd08a");
          glow(l.far, x0 + 46 - p, 29, 6, "#ffd08a", 0.3, 2);
          for (let i = 0; i < 44; i++) if ((i + Math.floor(t * 50)) % 11 === 0) R(l.far, x0 + i, 18, 1, 26, "#20242c");
        });
      const sw = Math.sin(t * 2.4) * 1.5;
      for (const x of [16, 48, 112, 144]) {
        R(l.mid, x + sw, -M, 1, 14, "#9aa0aa");
        R(l.mid, x - 2 + sw * 1.2, 8, 5, 5, "#f2efe9");
        R(l.mid, x - 1 + sw * 1.2, 9, 3, 3, "#c6ccd2");
      }
    },
  };
}

function boat(): Scene {
  return {
    id: "boat",
    key: { side: 1, color: "#ffcf8a", a: 0.32 },
    far(g) {
      planks(g, ["#9a6a44", "#8a5e3c", "#a8764e"], -M, -M, FW, FH, 5, false);
      disc(g, 30, 30, 15, "#c9a43a");
      disc(g, 30, 30, 13, "#7a5a2a");
      R(g, 112, 10, 36, 26, "#e8dcc0");
      R(g, 114, 12, 32, 22, "#b8d4e0");
      for (let i = 0; i < 5; i++) R(g, 118 + i * 5, 16 + (i % 2) * 6, 4, 3, "#d8c89a");
      for (let i = 0; i < 12; i++) R(g, 116 + i * 2.4, 30 - i * 1.2, 1, 1, "#d24a3a");
    },
    mid(g) {
      for (let i = 0; i < 6; i++) disc(g, 140, 58 + i * 2, 6 - (i % 2), "#c9a77c");
      disc(g, 140, 64, 2, "#8a6a4a");
    },
    front(g) {
      desk(g, 74, "#7a4e2e", "#55341e");
      R(g, 26, 66, 12, 8, "#3a5a7a");
      R(g, 27, 67, 10, 1, "#5a7a9a");
    },
    live(l, t) {
      clipRound(l.far, 30, 30, 13, () => {
        const tilt = Math.sin(t * 0.8) * 3;
        R(l.far, 16, 16, 30, 30, "#9fd0f0");
        for (let i = 0; i < 26; i++) {
          const y = Math.round(31 + tilt * ((i - 13) / 13) + Math.sin(t * 1.2) * 2);
          R(l.far, 17 + i, y, 1, 14, "#2e6a9a");
          if ((i + Math.floor(t * 4)) % 7 === 0) R(l.far, 17 + i, y + 2, 1, 1, "#ffffff");
        }
      });
      const sw = Math.sin(t * 1.1) * 4;
      for (let y = -M; y < 12; y++) R(l.mid, 80 + (sw * (y + M)) / 18, y, 1, 1, "#3a2a1a");
      const lx = 80 + sw;
      R(l.mid, lx - 3, 12, 7, 8, "#c9a43a");
      R(l.mid, lx - 2, 13, 5, 6, "#ffe9a8");
      glow(l.mid, lx, 16, 24, "#ffcf8a", 0.16 * flicker(t, 5));
    },
  };
}

function plane(): Scene {
  return {
    id: "plane",
    key: { side: -1, color: "#ffffff", a: 0.3 },
    far(g) {
      grad(g, -M, -M, FW, FH, ["#e8eaee", "#dde0e6", "#d2d6dd"], "h");
      R(g, -M, -M, FW, 12, "#c9cdd4");
      R(g, -M, 10, FW, 2, "#aeb3bc");
      for (const x of [10, 120]) {
        R(g, x - 2, 16, 30, 38, "#b8bcc4");
        clip(g, x, 18, 26, 34, () => sky(g, x, 18, 26, 34, "day", x));
      }
    },
    mid(g) {
      for (const x of [-4, 126]) {
        R(g, x, 58, 38, 18, "#3a4a6a");
        R(g, x, 58, 38, 2, "#4a5a7a");
      }
    },
    front(g) {
      R(g, 20, 76, 120, 3, "#9aa0aa");
      grad(g, 20, 79, 120, 18, ["#7a8088", "#5a6068"]);
      R(g, 104, 68, 7, 8, "#e8f4ff");
      R(g, 105, 70, 5, 5, "#e8a23a");
    },
    live(l, t) {
      for (const x of [10, 120])
        clip(l.far, x, 18, 26, 34, () => {
          for (let i = 0; i < 4; i++)
            puff(l.far, x + 30 - ((t * 10 + hh(i + x) * 60) % 50), 40 + hh(i + 1) * 10, 10, "#ffffff");
          R(l.far, x, 34, 26, 2, "#c9ccd6");
          for (let k = 0; k < 14; k++) R(l.far, x + 12 + k, 34 - Math.round(k * 0.3), 14 - k, 1, "#c9ccd6");
          if (Math.sin(t * 5) > 0.7) R(l.far, x + 24, 30, 1, 1, "#ff4a4a");
        });
    },
  };
}

function mountain(): Scene {
  return {
    id: "mountain",
    key: { side: -1, color: "#fff6e0", a: 0.3 },
    far(g) {
      planks(g, ["#d8b48a", "#ccaa80", "#e0be94"], -M, -M, FW, FH, 6, false);
      windowAt(
        g,
        8,
        6,
        144,
        46,
        "#8a6a4a",
        () => {
          sky(g, 8, 6, 144, 46, "day");
          peaks(g, 8, 144, 36, 24, "#8a9ab8", "#ffffff", 3, 40);
          peaks(g, 8, 144, 44, 14, "#6a7a96", null, 7, 30);
          R(g, 8, 44, 144, 8, "#7ab0d8");
          pines(g, 8, 144, 46, "#2f5a3a", 4, 9);
        },
        2,
      );
    },
    mid(g) {
      R(g, 130, 54, 16, 20, "#c0504d");
      R(g, 132, 52, 12, 3, "#a03a3a");
      R(g, 130, 60, 16, 2, "#8a2a2a");
    },
    front(g) {
      desk(g, 74, "#b08458", "#86603c");
      mug(g, 30, 66, "#4a7a5a", -1);
    },
    live(l, t) {
      clouds(l.far, 8, 6, 144, 20, t, "#ffffff", 3, 1);
      const ex = 80 + Math.cos(t * 0.4) * 30;
      const ey = 14 + Math.sin(t * 0.4) * 4;
      const up = Math.sin(t * 3) > 0;
      R(l.far, ex, ey, 1, 1, "#3a2a1a");
      R(l.far, ex - 2, ey - (up ? 1 : 0), 2, 1, "#3a2a1a");
      R(l.far, ex + 1, ey - (up ? 1 : 0), 2, 1, "#3a2a1a");
      steam(l.front, 33, 65, t, 4, 10);
    },
  };
}

function beach(dawn: boolean): Scene {
  return {
    id: dawn ? "beach-dawn" : "beach",
    key: { side: 1, color: dawn ? "#ffc8a0" : "#fff2c8", a: 0.34 },
    far(g) {
      sky(g, -M, -M, FW, 50, dawn ? "dawn" : "day");
      if (dawn) disc(g, 70, 44, 8, "#fff0b0");
      grad(g, -M, 44, FW, 18, dawn ? ["#c88aa8", "#7a7ab8", "#4a5a9a"] : ["#5ab8d8", "#2e8ab8", "#1e6a9a"]);
      grad(g, -M, 60, FW, 40, ["#f2d8a8", "#e0c08a"]);
      for (let i = 0; i < 46; i++) R(g, 138 - i * 0.18 + Math.sin(i * 0.08) * 2, 62 - i, 3, 1, "#6a4a2a");
    },
    mid(g) {
      R(g, -M, -M, FW, 6, "#d8b46a");
      for (let x = -M; x < W + M; x += 3) R(g, x, 4, 1, 3 + Math.floor(hh(x) * 3), "#c49a4a");
      R(g, 2, -M, 4, 80, "#8a6a3a");
      R(g, 154, -M, 4, 80, "#8a6a3a");
      for (let y = 30; y < 74; y++)
        R(g, 140 + Math.round(Math.sin(y * 0.1) * 1), y, 6, 1, y % 10 < 2 ? "#ffffff" : "#ff6a5a");
    },
    front(g) {
      desk(g, 76, "#c9a46a", "#a07e48");
      R(g, 30, 68, 6, 8, "#ff9a6b");
      R(g, 30, 66, 6, 2, "#5ab84a");
      R(g, 34, 62, 1, 6, "#ffffff");
    },
    live(l, t) {
      for (let k = 0; k < 9; k++) {
        const a = -Math.PI + (k / 8) * Math.PI + Math.sin(t * 0.8) * 0.06;
        for (let i = 0; i < 16; i++)
          R(l.far, 131 + Math.cos(a) * i * 1.1, 16 + Math.sin(a) * i * 0.45 + (i * i) / 26, 2, 2, "#2e6a3a");
      }
      for (let r = 0; r < 3; r++) {
        const y = 46 + r * 5 + Math.round(Math.sin(t * 0.9 + r) * 1);
        for (let x = -M; x < W + M; x += 9) R(l.far, x + ((t * 3 + r * 4) % 9), y, 4, 1, "#e8f6ff");
      }
      const wy = 60 - Math.max(0, Math.sin(t * 0.6)) * 3;
      R(l.far, -M, Math.round(wy), FW, 1, "#ffffff");
    },
  };
}

function treehouse(): Scene {
  return {
    id: "treehouse",
    key: { side: -1, color: "#f0ffd0", a: 0.3 },
    far(g) {
      planks(g, ["#a8784e", "#9a6c44", "#b4845a"], -M, -M, FW, FH, 7, true);
      windowAt(
        g,
        96,
        6,
        56,
        44,
        "#6a4a2a",
        () => {
          sky(g, 96, 6, 56, 44, "day");
          for (let i = 0; i < 14; i++)
            disc(g, 96 + hh(i) * 56, 6 + hh(i + 3) * 44, 5 + hh(i + 1) * 4, GREENS[1 + (i % 4)] as string);
          R(g, 96, 34, 56, 3, "#6a4a2a");
        },
        0,
      );
      R(g, 14, 10, 1, 60, "#c9a77c");
      R(g, 20, 10, 1, 60, "#c9a77c");
      for (let y = 14; y < 70; y += 7) R(g, 14, y, 7, 1, "#c9a77c");
    },
    mid(g) {
      R(g, 40, 18, 1, 4, "#3a2a1a");
      R(g, 37, 22, 7, 9, "#3a3d44");
      R(g, 38, 23, 5, 7, "#ffe9a8");
    },
    front(g) {
      desk(g, 74, "#8a5e3a", "#5e3e24");
      R(g, 112, 68, 8, 6, "#e3c27a");
      R(g, 111, 67, 10, 1, "#c9a43a");
    },
    live(l, t) {
      clip(l.far, 96, 6, 56, 44, () => {
        for (let i = 0; i < 6; i++)
          disc(l.far, 100 + i * 10 + Math.sin(t * 0.9 + i) * 2, 8 + (i % 2) * 6, 4, GREENS[2 + (i % 2)] as string);
        const hop = Math.abs(Math.sin(t * 3)) > 0.9 ? 1 : 0;
        R(l.far, 120, 31 - hop, 3, 2, "#c0504d");
        R(l.far, 122, 30 - hop, 1, 1, "#c0504d");
      });
      glow(l.mid, 40, 26, 16, "#ffe9a8", 0.18 * flicker(t, 2));
      birds(l.far, 96, 8, 56, t, "#3a3a4a", 2);
    },
  };
}

function desert(): Scene {
  return {
    id: "desert",
    key: { side: 1, color: "#ff9d5c", a: 0.38 },
    far(g) {
      sky(g, -M, -M, FW, 56, "dusk");
      ridge(g, -M, FW, 50, 12, "#c47a6a", 2, 0.03);
      ridge(g, -M, FW, 58, 10, "#9a5a6a", 5, 0.04);
      for (let i = 0; i < 10; i++) R(g, hh(i) * 160, hh(i + 5) * 18, 1, 1, "#fff4d8");
      R(g, 130, 36, 3, 14, "#3a5a3a");
      R(g, 127, 40, 3, 2, "#3a5a3a");
      R(g, 127, 36, 1, 5, "#3a5a3a");
      R(g, 133, 42, 3, 2, "#3a5a3a");
      R(g, 135, 38, 1, 5, "#3a5a3a");
    },
    mid(g) {
      for (let y = -M; y < 70; y++) {
        const w = Math.max(0, 44 - (y + M) * 0.25);
        R(g, -M, y, w, 1, "#d8b48a");
        R(g, W + M - w, y, w, 1, "#c9a27a");
      }
      for (let y = -M; y < 70; y += 6) R(g, -M, y, Math.max(0, 44 - (y + M) * 0.25), 1, "#c49a6a");
    },
    front(g) {
      R(g, -M, 76, FW, 20, "#a07848");
      R(g, -M, 76, FW, 2, "#b88a5a");
      for (let x = -M; x < W + M; x += 6) R(g, x, 80, 3, 1, "#c0504d");
      R(g, 28, 68, 10, 8, "#7a5a3a");
      R(g, 28, 68, 10, 2, "#9a7a5a");
    },
    live(l, t) {
      const f = flicker(t * 1.8, 4);
      for (let i = 0; i < 7; i++) {
        const h = 3 + Math.abs(Math.sin(t * 6 + i * 1.3)) * 7 * f;
        R(l.mid, 140 + i * 2, 70 - h, 2, h, i % 3 === 0 ? "#ffd35c" : i % 3 === 1 ? "#ff8a3a" : "#ff5a2a");
      }
      glow(l.mid, 146, 64, 30, "#ff9d5c", 0.24 * f);
      for (let i = 0; i < 3; i++) {
        const p = (t * 0.6 + i / 3) % 1;
        R(l.mid, 144 + Math.sin(p * 9 + i) * 3, 64 - p * 30, 1, 1, "#ffb35c");
      }
    },
  };
}

function ski(): Scene {
  return {
    id: "ski",
    key: { side: -1, color: "#f0f6ff", a: 0.3 },
    far(g) {
      planks(g, ["#7a5236", "#6e4a30", "#86593a"], -M, -M, FW, FH, 6, false);
      windowAt(
        g,
        8,
        6,
        100,
        50,
        "#4a3220",
        () => {
          sky(g, 8, 6, 100, 50, "day");
          peaks(g, 8, 100, 40, 26, "#dfe8f6", "#ffffff", 5, 60);
          grad(g, 8, 36, 100, 20, ["#ffffff", "#e8f0fa"]);
          pines(g, 8, 30, 54, "#2f5a3a", 2, 7);
          pines(g, 80, 28, 54, "#2f5a3a", 6, 7);
        },
        1,
      );
      for (const a of [1, -1])
        for (let i = 0; i < 36; i++) R(g, 130 + a * (i * 0.5 - 9), 12 + i, 2, 1, a > 0 ? "#d24a3a" : "#3f7de0");
    },
    mid(g) {
      plant(g, 148, 72, 1.2, -1, "#7a5236");
    },
    front(g) {
      desk(g, 74, "#9a6a44", "#6e4a30");
      mug(g, 112, 66, "#d24a3a", -1);
    },
    live(l, t) {
      clip(l.far, 8, 6, 100, 50, () => {
        for (let i = 0; i < 70; i++) R(l.far, 20 + i, 50 - i * 0.5, 1, 1, "#3a3a45");
        for (let i = 0; i < 4; i++) {
          const p = ((t * 0.04 + i / 4) % 1) * 70;
          R(l.far, 20 + p, 51 - p * 0.5, 1, 2, "#3a3a45");
          R(l.far, 19 + p, 53 - p * 0.5, 3, 1, "#d24a3a");
        }
        for (let s = 0; s < 3; s++) {
          const p = (t * 0.08 + s * 0.33) % 1;
          R(
            l.far,
            60 + Math.sin(p * 18 + s) * 10 + s * 12,
            36 + p * 18,
            1,
            2,
            ["#e45b5b", "#3f7de0", "#f0b43c"][s] as string,
          );
        }
        snow(l.far, 8, 6, 100, 50, t, 26);
      });
      steam(l.front, 115, 65, t, 4, 10);
    },
  };
}

function lighthouse(): Scene {
  return {
    id: "lighthouse",
    key: { side: 1, color: "#fff2b0", a: 0.3 },
    night: true,
    far(g) {
      R(g, -M, -M, FW, FH, "#3a3a48");
      for (let y = -M; y < H + M; y += 5)
        for (let x = -M + ((y / 5) % 2) * 5; x < W + M; x += 10)
          R(g, x, y, 9, 4, hh(x + y) > 0.5 ? "#454556" : "#40404f");
      windowAt(
        g,
        20,
        6,
        120,
        44,
        "#c9a43a",
        () => {
          sky(g, 20, 6, 120, 44, "night", 4);
          disc(g, 40, 14, 4, "#f4f1d8");
          grad(g, 20, 36, 120, 14, ["#0e1a43", "#0a122e"]);
        },
        3,
      );
    },
    mid(g) {
      R(g, 4, 52, 12, 20, "#8a6a3a");
      disc(g, 10, 50, 4, "#c9a43a");
      disc(g, 10, 50, 2, "#3a3a48");
    },
    front(g) {
      desk(g, 74, "#5a3a26", "#3a2418");
      R(g, 100, 70, 16, 4, "#2a4a3a");
      R(g, 101, 69, 14, 1, "#e8dcc0");
    },
    live(l, t) {
      clip(l.far, 20, 6, 120, 44, () => {
        const a = (t * 0.6) % (Math.PI * 2);
        const cx = 80;
        const cy = 30;
        l.far.globalAlpha = Math.max(0, Math.cos(a)) * 0.35;
        l.far.fillStyle = "#fff6c0";
        l.far.beginPath();
        l.far.moveTo(cx, cy);
        l.far.lineTo(cx + Math.sin(a) * 160, cy + 30);
        l.far.lineTo(cx + Math.sin(a + 0.25) * 160, cy + 30);
        l.far.closePath();
        l.far.fill();
        l.far.globalAlpha = 1;
        for (let i = 0; i < 8; i++) R(l.far, 20 + ((hh(i) * 120 + t * 4) % 120), 40 + hh(i + 1) * 9, 3, 1, "#3a5aa0");
      });
    },
  };
}

function observatory(): Scene {
  return {
    id: "observatory",
    key: { side: 0, color: "#b8c8ff", a: 0.24 },
    night: true,
    far(g) {
      grad(g, -M, -M, FW, FH, ["#2a2e40", "#22263a", "#1a1d2e"]);
      for (let i = 0; i < 8; i++)
        for (let y = -M; y < 60; y++) R(g, 80 + (i - 4) * 22 + (i - 4) * (y + M) * 0.15, y, 1, 1, "#33384e");
      clip(g, 60, -M, 40, 50, () => sky(g, 60, -M, 40, 50, "night", 11));
      R(g, 8, 20, 22, 18, "#14182a");
      for (let i = 0; i < 10; i++) R(g, 10 + hh(i) * 18, 22 + hh(i + 3) * 14, 1, 1, "#e8ecff");
      R(g, 130, 20, 22, 18, "#14182a");
      for (let i = 0; i < 4; i++) R(g, 132 + i * 4, 24 + (i % 2) * 6, 3, 1, "#7fa8ff");
    },
    mid(g) {
      for (let i = 0; i < 30; i++) R(g, 116 - i, 66 - i * 1.3, 5, 4, i < 4 ? "#3a3d48" : "#8a8f9a");
      R(g, 112, 66, 6, 10, "#3a3d48");
    },
    front(g) {
      desk(g, 74, "#3a3550", "#28243a", false);
      R(g, 28, 70, 16, 4, "#1d2a4a");
      for (let i = 0; i < 5; i++) R(g, 30 + i * 3, 71, 1, 1, "#ffffff");
    },
    live(l, t) {
      clip(l.far, 60, -M, 40, 50, () => {
        for (let i = 0; i < 6; i++)
          if (Math.sin(t * 3 + i * 7) > 0.6) R(l.far, 62 + hh(i) * 36, hh(i + 9) * 40, 1, 1, "#ffffff");
        const p = (t * 0.25) % 3;
        if (p < 0.5)
          for (let k = 0; k < 6; k++) R(l.far, 96 - p * 60 - k, 4 + p * 20 - k * 0.4, 1, 1, k ? "#9fb2e8" : "#ffffff");
      });
    },
  };
}

function cockpit(): Scene {
  return {
    id: "cockpit",
    key: { side: 0, color: "#7fd8ff", a: 0.26 },
    screenGlow: "#7fd8ff",
    night: true,
    far(g) {
      R(g, -M, -M, FW, FH, "#03040c");
      disc(g, 136, 16, 12, "#c96a4a");
      disc(g, 132, 13, 9, "#e08a5a");
      for (let x = 122; x < 150; x++) R(g, x, 16 + Math.round((x - 136) * 0.15), 1, 1, "#f4c89a");
    },
    mid(g) {
      for (let y = -M; y < 60; y++) {
        const w = Math.max(0, 30 - (y + M) * 0.4);
        R(g, -M, y, w, 1, "#2a3040");
        R(g, W + M - w, y, w, 1, "#2a3040");
      }
      R(g, -M, -M, FW, 6, "#2a3040");
      R(g, -M, 52, FW, 4, "#3a4256");
    },
    front(g) {
      R(g, -M, 70, FW, 30, "#1e2432");
      R(g, -M, 70, FW, 2, "#3a4256");
      R(g, 14, 74, 30, 12, "#0e1a2a");
      R(g, 116, 74, 30, 12, "#0e1a2a");
    },
    live(l, t) {
      for (let i = 0; i < 40; i++) {
        const p = (t * 0.35 + hh(i)) % 1;
        const a = hh(i + 5) * Math.PI * 2;
        const r = p * p * 100;
        const x = 80 + Math.cos(a) * r;
        const y = 28 + Math.sin(a) * r * 0.6;
        R(l.far, x, y, p > 0.6 ? 2 : 1, 1, p > 0.5 ? "#ffffff" : "#8a9ad8");
      }
      for (let i = 0; i < 16; i++)
        R(
          l.front,
          16 + (i % 8) * 3.5,
          76 + Math.floor(i / 8) * 5,
          2,
          2,
          Math.sin(t * (1 + hh(i) * 3) + i) > 0
            ? (["#4aff8a", "#ffcb6b", "#ff6b6b", "#46e0ff"][i % 4] as string)
            : "#1e2a3a",
        );
      for (let i = 0; i < 26; i++)
        R(l.front, 118 + i, 84 - Math.round(3 + 3 * Math.sin(i * 0.5 + t * 2)), 1, 1, "#46e0ff");
    },
  };
}

function underwater(): Scene {
  return {
    id: "underwater",
    key: { side: 0, color: "#7fd8ff", a: 0.3 },
    night: true,
    far(g) {
      R(g, -M, -M, FW, FH, "#5a6a7a");
      for (let x = -M; x < W + M; x += 16) R(g, x, -M, 1, FH, "#4a5a6a");
      for (let x = -M; x < W + M; x += 16) for (let y = 2; y < H; y += 12) R(g, x + 2, y, 1, 1, "#8a9aaa");
      for (const cx of [26, 134]) {
        disc(g, cx, 28, 20, "#8a9aaa");
        disc(g, cx, 28, 18, "#0e4a6e");
      }
    },
    mid(g) {
      R(g, -M, 60, FW, 2, "#3a4a5a");
    },
    front(g) {
      desk(g, 74, "#6a7a8a", "#4a5a6a", false);
      R(g, 106, 68, 10, 6, "#2b3a4a");
      R(g, 107, 69, 8, 3, "#46e0ff");
    },
    live(l, t) {
      for (const cx of [26, 134])
        clipRound(l.far, cx, 28, 18, () => {
          for (let k = 0; k < 4; k++) {
            const x0 = cx - 14 + k * 9;
            for (let y = 46; y > 22 + k * 2; y--) R(l.far, x0 + Math.sin(t + y * 0.2 + k) * 1.5, y, 2, 1, "#2e7a5a");
          }
          for (let i = 0; i < 3; i++) {
            const dir = (i + cx) % 2 ? 1 : -1;
            const p = (t * (5 + i * 2) + hh(i + cx) * 60) % 56;
            const fx = dir > 0 ? cx - 26 + p : cx + 26 - p;
            const fy = 18 + i * 8 + Math.sin(t + i) * 2;
            const c = ["#ffb84a", "#ff6b9a", "#ffe14a"][i] as string;
            R(l.far, fx, fy, 4, 2, c);
            R(l.far, fx - dir * 2, fy - 1, 1, 4, c);
          }
          for (let i = 0; i < 5; i++) {
            const p = (t * 0.4 + hh(i + cx)) % 1;
            R(l.far, cx - 10 + hh(i * 3 + cx) * 20, 46 - p * 36, 1, 1, "#d8f4ff");
          }
        });
      glow(l.far, 80, 0, 50, "#46b8e0", 0.08 + 0.03 * Math.sin(t * 0.8));
    },
  };
}

function moonbase(): Scene {
  return {
    id: "moon",
    key: { side: -1, color: "#e8f0ff", a: 0.3 },
    far(g) {
      R(g, -M, -M, FW, FH, "#e6e9ee");
      for (let y = -M; y < H + M; y += 14) R(g, -M, y, FW, 1, "#cfd4db");
      windowAt(
        g,
        12,
        8,
        136,
        40,
        "#b8bec8",
        () => {
          R(g, 12, 8, 136, 40, "#04050c");
          for (let i = 0; i < 40; i++) R(g, 12 + hh(i) * 136, 8 + hh(i + 4) * 28, 1, 1, "#c9d6ff");
          disc(g, 118, 20, 7, "#2e6ab8");
          disc(g, 116, 18, 3, "#4fb06d");
          disc(g, 121, 23, 2, "#4fb06d");
          ridge(g, 12, 136, 46, 6, "#8a8f9a", 3, 0.05);
          for (let i = 0; i < 6; i++) disc(g, 20 + hh(i) * 120, 44 + hh(i + 1) * 3, 2, "#6e737e");
        },
        2,
      );
    },
    mid(g) {
      R(g, 136, 52, 18, 20, "#d0d5dc");
      R(g, 138, 54, 6, 4, "#46e0ff");
      R(g, 146, 54, 6, 4, "#4aff8a");
    },
    front(g) {
      desk(g, 74, "#f4f6f8", "#c9d0d8", false);
      R(g, 28, 68, 14, 6, "#3a3d44");
      R(g, 29, 69, 12, 3, "#46e0ff");
    },
    live(l, t) {
      clip(l.far, 12, 8, 136, 40, () => {
        const p = 12 + ((t * 3) % 150) - 10;
        R(l.far, p, 41, 7, 3, "#d8dde2");
        R(l.far, p + 1, 44, 2, 1, "#2b2b33");
        R(l.far, p + 4, 44, 2, 1, "#2b2b33");
        R(l.far, p + 5, 38, 1, 3, "#d8dde2");
        if (Math.sin(t * 4) > 0) R(l.far, p + 5, 37, 1, 1, "#ff4a4a");
      });
    },
  };
}

export const MORE_SCENES: Scene[] = [
  minimal(),
  attic(),
  retro(),
  nightDesk(),
  jungle(),
  gamer(),
  sunrise(),
  kitchen(),
  balcony(),
  garden(false),
  design(),
  recording(),
  painter(),
  garage(),
  lab(),
  greenhouse(),
  terrace(false),
  diner(),
  teahouse(),
  library(false),
  bookshop(),
  cowork(),
  tidy(),
  corner(false),
  meeting(),
  support(),
  servers(),
  train(false),
  subway(),
  boat(),
  plane(),
  mountain(),
  beach(false),
  treehouse(),
  desert(),
  ski(),
  lighthouse(),
  observatory(),
  cockpit(),
  underwater(),
  moonbase(),
  homeRain(),
  garden(true),
  terrace(true),
  library(true),
  corner(true),
  train(true),
  beach(true),
];
