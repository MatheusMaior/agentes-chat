/**
 * Working from home: home offices and own setups built from parts (a wall, a window on some weather, the desk, the
 * screens around the agent, things on the walls and the desk), so a workspace of agents at home never shares a room.
 * Same 160×90 grid and three layers as the other rooms. Their names and lines are in `./catalog.ts`.
 */
import { mixHex as mix, spriteBody } from "../agent/engine.js";
import { TEAM_NIGHT } from "../sky/math";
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
import {
  birds,
  bricks,
  cat,
  clouds,
  floorLamp,
  laptopBack,
  peaks,
  pines,
  planks,
  ridge,
  shelf,
  sky,
  type Tod,
  text,
  tiles,
  traffic,
} from "./more";

const FW = W + 2 * M;
const FH = H + 2 * M;

/** One thing in a room: drawn once (`d`), and what moves on it every frame (`l`). */
interface P {
  d?(g: G): void;
  l?(g: G, t: number): void;
}

/* ---------- walls ---------- */

type Wall = "plain" | "bricks" | "planks" | "tiles" | "stripes" | "paper" | "concrete" | "panels" | "foam";
function wall(g: G, tones: string[], kind: Wall) {
  const [a, b, c] = tones as [string, string, string];
  if (kind === "bricks") return bricks(g, a, c, b);
  if (kind === "planks") return planks(g, tones);
  if (kind === "tiles") return tiles(g, -M, -M, FW, FH, a, c, 6);
  grad(g, -M, -M, FW, FH, tones, "h");
  if (kind === "stripes") for (let x = -M; x < W + M; x += 10) R(g, x, -M, 5, FH, b);
  if (kind === "paper")
    for (let y = -M; y < H; y += 8) for (let x = -M + ((y / 8) % 2) * 5; x < W + M; x += 10) R(g, x, y, 1, 2, c);
  if (kind === "concrete") {
    for (let i = 0; i < 90; i++) R(g, -M + hh(i) * FW, -M + hh(i + 50) * FH, 1, 1, c);
    for (let x = 30; x < W; x += 48) R(g, x, -M, 1, FH, c);
    R(g, -M, 40, FW, 1, c);
  }
  if (kind === "panels") {
    R(g, -M, 48, FW, FH, c);
    R(g, -M, 48, FW, 2, mix(c, "#ffffff", 0.2));
    for (let x = -M + 4; x < W + M; x += 18) {
      R(g, x, 54, 14, 1, mix(c, "#000000", 0.25));
      R(g, x, 54, 1, 30, mix(c, "#000000", 0.25));
    }
  }
  if (kind === "foam")
    for (let y = -M; y < H; y += 6)
      for (let x = -M; x < W + M; x += 6) R(g, x + (((x + y) / 6) % 2 ? 0 : 3), y, 3, 3, c);
}

/* ---------- outside a window ---------- */

type Out =
  | "city"
  | "trees"
  | "hills"
  | "sea"
  | "snow"
  | "rain"
  | "garden"
  | "mountains"
  | "aurora"
  | "below"
  | "palms"
  | "street";
function outside(g: G, x: number, y: number, w: number, h: number, tod: Tod, out: Out, t: number | null) {
  const night = tod === "night";
  if (out === "rain") grad(g, x, y, w, h, ["#8e9aab", "#a9b3c1", "#c4ccd6"]);
  else sky(g, x, y, w, h, tod, x);
  const base = y + h;
  if (out === "city" || out === "street")
    skyline(g, x, y + h * 0.35, w, base, night ? "#141a3a" : "#8a9ab8", night ? "#ffd08a" : "#c8d6ee", x, t);
  if (out === "below") {
    skyline(g, x, y + h * 0.55, w, base, night ? "#111633" : "#7f8fae", night ? "#ffd08a" : "#d8e2f2", x + 3, t);
    if (t !== null) traffic(g, x, w, base - 1, t, night);
  }
  if (out === "trees" || out === "garden") {
    ridge(g, x, w, base - h * 0.2, 6, night ? "#1d3a2c" : (GREENS[2] as string), x);
    pines(g, x, w, base - 2, night ? "#14281e" : (GREENS[1] as string), x, 9);
  }
  if (out === "garden")
    for (let i = 0; i < w; i += 4)
      disc(g, x + i + 1, base - 3 - hh(i) * 3, 1, ["#ff7a9a", "#ffd25a", "#ffffff", "#c58bff"][i % 4] as string);
  if (out === "hills" || out === "rain") {
    ridge(g, x, w, base - h * 0.25, 8, out === "rain" ? "#7e8f86" : "#8fbf7a", x + 2);
    ridge(g, x, w, base - h * 0.1, 6, out === "rain" ? "#6b7d72" : "#5f9a56", x + 5);
  }
  if (out === "sea" || out === "palms") {
    R(g, x, base - h * 0.3, w, h * 0.3, night ? "#1b2a5a" : "#3f86c8");
    R(g, x, base - h * 0.3, w, 1, night ? "#3a4c8a" : "#9fd0f0");
    if (t !== null)
      for (let i = 0; i < 6; i++)
        if (Math.sin(t * 2 + i * 3) > 0.3)
          R(g, x + hh(i + x) * w, base - h * 0.25 + hh(i + 4) * h * 0.2, 2, 1, "#e8f6ff");
  }
  if (out === "palms")
    for (const px of [0.25, 0.75]) {
      const cx = x + w * px;
      R(g, cx, base - h * 0.6, 1, h * 0.6, "#6b4a33");
      for (let a = 0; a < 5; a++)
        for (let k = 0; k < 7; k++)
          R(
            g,
            cx + Math.cos(a * 1.3 + 0.3) * k,
            base - h * 0.6 + Math.sin(a * 1.3 + 3.6) * k * 0.6 + k * 0.3,
            1,
            1,
            GREENS[2] as string,
          );
    }
  if (out === "snow") {
    ridge(g, x, w, base - h * 0.2, 6, "#eef4ff", x + 1);
    pines(g, x, w, base - 3, "#2f4a44", x + 3, 9);
    if (t !== null) snow(g, x, y, w, h, t, Math.round(w / 2));
  }
  if (out === "mountains") peaks(g, x, w, base - h * 0.15, h * 0.45, night ? "#2a2f55" : "#7f8fb0", "#ffffff", x, 30);
  if (out === "aurora") {
    peaks(g, x, w, base - 2, h * 0.3, "#0d1430", "#c8d4ff", x, 26);
    if (t !== null) {
      g.globalAlpha = 0.45;
      for (let i = 0; i < w; i++)
        R(
          g,
          x + i,
          y + h * 0.2 + Math.sin(i * 0.15 + t * 0.6) * 4,
          1,
          6 + Math.sin(i * 0.3 + t) * 3,
          i % 3 ? "#4affb0" : "#7affd8",
        );
      g.globalAlpha = 1;
    }
  }
  if (t !== null) {
    if (out === "rain") rain(g, x, y, w, h, t, "#e8eef8", Math.round(w * 0.7));
    if (!night && (out === "hills" || out === "trees" || out === "sea" || out === "garden"))
      clouds(g, x, y, w, h, t, "#ffffff", 2, 1);
    if (!night && (out === "sea" || out === "hills")) birds(g, x, y + 4, w, t);
  }
}

/* ---------- parts ---------- */

const win = (x: number, y: number, w: number, h: number, tod: Tod, out: Out, frameC = "#f4f1ea", bars = 1): P => ({
  d: (g) => windowAt(g, x, y, w, h, frameC, () => outside(g, x, y, w, h, tod, out, null), bars),
  l: (g, t) => {
    clip(g, x, y, w, h, () => outside(g, x, y, w, h, tod, out, t));
    for (let b = 1; b <= bars; b++) R(g, x + Math.round((w * b) / (bars + 1)) - 1, y, 1, h, frameC);
  },
});
const arch = (x: number, y: number, w: number, h: number, tod: Tod, out: Out, frameC: string): P => {
  const shape = (g: G) => {
    g.beginPath();
    g.moveTo(x, y + h);
    g.lineTo(x, y + w / 2);
    g.arc(x + w / 2, y + w / 2, w / 2, Math.PI, 0);
    g.lineTo(x + w, y + h);
    g.closePath();
  };
  const inside = (g: G, t: number | null) => {
    g.save();
    shape(g);
    g.clip();
    outside(g, x, y, w, h, tod, out, t);
    g.restore();
  };
  return {
    d: (g) => {
      g.fillStyle = frameC;
      g.fillRect(x - 3, y + w / 2, w + 6, h - w / 2 + 3);
      disc(g, x + w / 2, y + w / 2, w / 2 + 3, frameC);
      inside(g, null);
    },
    l: (g, t) => inside(g, t),
  };
};
const blinds = (x: number, y: number, w: number, h: number, c: string): P => ({
  d: (g) => {
    for (let yy = y; yy < y + h; yy += 3) R(g, x, yy, w, 1, c);
  },
});
const shutters = (x: number, y: number, w: number, h: number, c: string): P => ({
  d: (g) => {
    for (const sx of [x - 12, x + w + 2]) {
      R(g, sx, y - 1, 10, h + 2, c);
      for (let yy = y + 1; yy < y + h; yy += 3) R(g, sx + 1, yy, 8, 1, mix(c, "#000000", 0.2));
    }
  },
});
const poster = (x: number, y: number, w: number, h: number, a: string, b: string, frameC = "#2b2b33"): P => ({
  d: (g) => {
    R(g, x - 1, y - 1, w + 2, h + 2, frameC);
    grad(g, x, y, w, h, [a, mix(a, b, 0.5), b]);
    disc(g, x + w * 0.6, y + h * 0.4, Math.min(w, h) * 0.22, mix(b, "#ffffff", 0.5));
    R(g, x + 2, y + h - 4, w - 4, 1, mix(a, "#000000", 0.3));
  },
});
const photos = (x: number, y: number, n: number, frameC = "#2b2b33"): P => ({
  d: (g) => {
    for (let i = 0; i < n; i++) {
      const w = 6 + (i % 2) * 3;
      const h = 8 - (i % 2) * 2;
      const px = x + i * 11;
      const py = y + (i % 3) * 2;
      R(g, px - 1, py - 1, w + 2, h + 2, frameC);
      grad(g, px, py, w, h, [["#9cc3ff", "#ffd08a", "#a5e075", "#f29a9a"][i % 4] as string, "#ffffff"]);
    }
  },
});
const shelfOf = (x: number, y: number, w: number, c: string, seed: number): P => ({
  d: (g) => {
    shelf(g, x, y, w, c);
    books(g, x + 2, y, w - 4, seed);
  },
});
const plantAt = (x: number, y: number, s: number, light: number, pot?: string): P => ({
  d: (g) => plant(g, x, y, s, light, pot),
});
const lamp = (x: number, y: number, shade: string, light: string, side = 1): P => ({
  d: (g) => {
    R(g, x - 4, y + 18, 9, 2, "#2b2b33");
    R(g, x, y + 6, 1, 12, "#2b2b33");
    R(g, x - side * 6, y, 10, 6, shade);
    R(g, x - side * 6, y + 5, 10, 1, mix(shade, "#000000", 0.3));
  },
  l: (g, t) => glow(g, x - side, y + 9, 20, light, 0.22 * flicker(t, x)),
});
const tallLamp = (x: number, top: number, bottom: number, shade: string, light: string): P => ({
  d: (g) => floorLamp(g, x, top, bottom, shade),
  l: (g, t) => glow(g, x, top + 8, 26, light, 0.16 * flicker(t, x)),
});
const pendant = (x: number, y: number, shade: string, light: string): P => ({
  d: (g) => {
    R(g, x, -M, 1, y + M, "#2b2b33");
    for (let k = 0; k < 6; k++) R(g, x - k, y + k, k * 2 + 1, 1, shade);
  },
  l: (g, t) => glow(g, x, y + 10, 24, light, 0.16 * flicker(t, x + 1)),
});
const lantern = (x: number, y: number, c: string): P => ({
  d: (g) => {
    R(g, x, -M, 1, y + M - 5, "#2b2b33");
    disc(g, x, y, 5, c);
    for (let k = -4; k <= 4; k += 2) R(g, x - 5, y + k, 11, 1, mix(c, "#000000", 0.12));
  },
  l: (g, t) => glow(g, x, y, 18, c, 0.2 * flicker(t, x)),
});
const lights = (x0: number, y0: number, x1: number, y1: number, sag: number): P => ({
  d: (g) => bulbs(g, x0, y0, x1, y1, sag, null),
  l: (g, t) => bulbs(g, x0, y0, x1, y1, sag, t),
});
const HUES = ["#ff4a8a", "#ff8a3a", "#ffe14a", "#4aff8a", "#4ad8ff", "#8a5bff"];
const rgb = (y: number): P => ({
  l: (g, t) => {
    for (let x = -M; x < W + M; x += 4) R(g, x, y, 4, 1, HUES[Math.floor(x / 12 + t * 2) % HUES.length] as string);
    glow(g, 80, y, 70, HUES[Math.floor(t * 0.7) % HUES.length] as string, 0.07);
  },
});
const neon = (x: number, y: number, s: string, c: string): P => ({
  l: (g, t) => {
    const on = hh(Math.floor(t * 4) + x) > 0.06;
    if (!on) return text(g, x, y, s, mix(c, "#000000", 0.6));
    glow(g, x + s.length * 2, y + 2, s.length * 3 + 6, c, 0.18);
    text(g, x, y, s, c);
  },
});
/** A screen beside the agent, seen at an angle at the frame's edge: code, a chart or a video. */
const sideScreen = (side: -1 | 1, top: number, h: number, kind: "code" | "chart" | "video", bg = "#14203d"): P => {
  const x = side < 0 ? -M : W + M - 26;
  const shape = (g: G, draw: () => void) => {
    g.save();
    g.beginPath();
    if (side < 0) {
      g.moveTo(x, top - 4);
      g.lineTo(x + 26, top);
      g.lineTo(x + 26, top + h);
      g.lineTo(x, top + h + 6);
    } else {
      g.moveTo(x, top);
      g.lineTo(x + 26, top - 4);
      g.lineTo(x + 26, top + h + 6);
      g.lineTo(x, top + h);
    }
    g.closePath();
    g.clip();
    draw();
    g.restore();
  };
  const content = (g: G, t: number) => {
    if (kind === "code") screen(g, x, top - 4, 26, h + 10, t * 1.3, bg);
    else if (kind === "chart") {
      R(g, x, top - 4, 26, h + 10, bg);
      for (let i = 0; i < 26; i++) {
        const v = Math.sin((i + t * 3) * 0.4) * 3 + Math.sin((i + t * 3) * 0.13 + x) * 4;
        R(g, x + i, top + h / 2 + v, 1, 1, v < 0 ? "#4aff8a" : "#ff5a6a");
      }
      for (let i = 0; i < 6; i++)
        R(
          g,
          x + 2 + i * 4,
          top + h - 2 - hh(i + Math.floor(t)) * 6,
          2,
          2 + hh(i + Math.floor(t)) * 6,
          i % 2 ? "#4aff8a" : "#ff5a6a",
        );
    } else {
      grad(g, x, top - 4, 26, h + 10, [HUES[Math.floor(t * 0.3) % 6] as string, "#1d1d40"]);
      disc(g, x + 13 + Math.sin(t) * 5, top + h / 2, 4, "#ffffff");
    }
  };
  return {
    d: (g) => {
      R(g, side < 0 ? x : x + 25, top - 6, 2, h + 14, "#15171c");
      shape(g, () => content(g, 0));
    },
    l: (g, t) => shape(g, () => content(g, t)),
  };
};
const monitorAt = (x: number, y: number, w: number, h: number, bg?: string): P => ({
  d: (g) => {
    R(g, x + w / 2 - 2, y + h, 4, 4, "#2a2d35");
    R(g, x + w / 2 - 6, y + h + 3, 12, 2, "#2a2d35");
    R(g, x - 1, y - 1, w + 2, h + 2, "#1b1d23");
    screen(g, x, y, w, h, 0, bg);
  },
  l: (g, t) => screen(g, x, y, w, h, t * 1.4, bg),
});
const laptop = (x: number, y: number, c?: string): P => ({ d: (g) => laptopBack(g, x, y, c) });
const cup = (x: number, y: number, c?: string, light = -1): P => ({
  d: (g) => mug(g, x, y, c, light),
  l: (g, t) => steam(g, x + 3, y - 1, t, 4, 10),
});
const catAt = (x: number, y: number, c: string): P => ({
  d: (g) => cat(g, x, y, c, null),
  l: (g, t) => cat(g, x, y, c, t),
});
const dog = (x: number, y: number, c: string): P => {
  const body = (g: G, t: number) => {
    const br = Math.round(Math.sin(t * 1.5));
    R(g, x - 3, y - 2, 26, 3, "#7a4a3a");
    R(g, x, y - 7 - br, 16, 6 + br, c);
    R(g, x + 14, y - 9, 7, 6, c);
    R(g, x + 15, y - 8, 2, 4, mix(c, "#000000", 0.3));
    R(g, x + 19, y - 7, 1, 1, "#1b1b1b");
    R(g, x + 21, y - 6, 1, 1, "#1b1b1b");
    const wag = Math.round(Math.sin(t * 9) * 2);
    R(g, x - 3, y - 6 + wag, 4, 1, c);
  };
  return { d: (g) => body(g, 0), l: (g, t) => body(g, t) };
};
const guitar = (x: number, y: number, c: string): P => ({
  d: (g) => {
    R(g, x, y, 2, 14, "#3a2a1e");
    R(g, x - 1, y - 3, 4, 3, "#2b2b33");
    disc(g, x + 1, y + 16, 4, c);
    disc(g, x + 1, y + 22, 5, c);
    disc(g, x + 1, y + 19, 1.5, "#1b1b1b");
    R(g, x - 2, y + 24, 6, 1, mix(c, "#000000", 0.3));
  },
});
const keys = (x: number, y: number): P => ({
  d: (g) => {
    R(g, x, y, 34, 5, "#1d1d22");
    for (let i = 0; i < 15; i++) R(g, x + 2 + i * 2, y + 1, 1, 3, "#f4f4f4");
    for (let i = 0; i < 15; i++) if (i % 7 !== 2 && i % 7 !== 6) R(g, x + 3 + i * 2, y + 1, 1, 2, "#1d1d22");
    R(g, x + 4, y + 5, 1, 12, "#2b2b33");
    R(g, x + 29, y + 5, 1, 12, "#2b2b33");
  },
});
const speakers = (x: number, y: number, gap: number): P => ({
  d: (g) => {
    for (const sx of [x, x + gap]) {
      R(g, sx, y, 8, 12, "#22242a");
      disc(g, sx + 4, y + 8, 2.5, "#3a3d48");
      disc(g, sx + 4, y + 3, 1, "#3a3d48");
    }
  },
});
const easel = (x: number, y: number): P => ({
  d: (g) => {
    R(g, x + 2, y + 16, 1, 22, "#8a6a4a");
    R(g, x + 18, y + 16, 1, 22, "#8a6a4a");
    R(g, x + 10, y - 2, 1, 36, "#8a6a4a");
    R(g, x - 1, y, 23, 18, "#f8f5ee");
    grad(g, x, y + 1, 21, 9, ["#7fb0ff", "#ffd08a"]);
    ridge(g, x, 21, y + 16, 5, "#5aa85a", 3, 0.3, 1);
    R(g, x - 2, y + 18, 25, 2, "#8a6a4a");
  },
});
const sketches = (x: number, y: number, n: number): P => ({
  d: (g) => {
    for (let i = 0; i < n; i++) {
      const px = x + (i % 3) * 12;
      const py = y + Math.floor(i / 3) * 13;
      R(g, px, py, 10, 11, "#fbfaf5");
      for (let k = 0; k < 4; k++) R(g, px + 2 + hh(i + k) * 4, py + 2 + k * 2, 2 + hh(k + i * 2) * 4, 1, "#7a7f8a");
      R(g, px + 4, py - 1, 2, 2, ["#e45b5b", "#3f7de0", "#f0b43c"][i % 3] as string);
    }
  },
});
const crayons = (x: number, y: number, n: number): P => ({
  d: (g) => {
    for (let i = 0; i < n; i++) {
      const px = x + i * 13;
      const py = y + (i % 2) * 3;
      R(g, px, py, 11, 9, "#ffffff");
      disc(g, px + 3, py + 3, 1.5, "#ffd25a");
      R(g, px + 1, py + 7, 9, 1, "#4fb06d");
      R(g, px + 6, py + 4, 1, 3, ["#e45b5b", "#3f7de0", "#c58bff"][i % 3] as string);
      R(g, px + 5, py + 3, 3, 1, ["#e45b5b", "#3f7de0", "#c58bff"][i % 3] as string);
    }
  },
});
const toys = (x: number, y: number): P => ({
  d: (g) => {
    const c = ["#e45b5b", "#3f7de0", "#f0b43c", "#4fb06d"];
    for (let i = 0; i < 4; i++) R(g, x + (i % 2) * 2, y - 4 - i * 4, 5, 4, c[i] as string);
    disc(g, x + 14, y - 3, 3, "#f29a9a");
    R(g, x + 22, y - 9, 8, 9, "#b07a4a");
    disc(g, x + 26, y - 11, 3.5, "#b07a4a");
    R(g, x + 23, y - 14, 2, 2, "#b07a4a");
    R(g, x + 28, y - 14, 2, 2, "#b07a4a");
    R(g, x + 25, y - 12, 1, 1, "#1b1b1b");
    R(g, x + 27, y - 12, 1, 1, "#1b1b1b");
  },
});
const rack = (x: number, y: number, h: number): P => ({
  d: (g) => {
    R(g, x, y, 20, h, "#1b1d23");
    for (let yy = y + 2; yy < y + h - 2; yy += 4) R(g, x + 2, yy, 16, 3, "#2b2f3a");
  },
  l: (g, t) => {
    for (let yy = y + 2, i = 0; yy < y + h - 2; yy += 4, i++)
      for (let k = 0; k < 3; k++)
        if (Math.sin(t * (4 + hh(i + k) * 9) + i * 3 + k) > -0.2)
          R(g, x + 12 + k * 2, yy + 1, 1, 1, k === 2 ? "#ffb35c" : "#4aff8a");
  },
});
const printer = (x: number, y: number): P => ({
  d: (g) => {
    R(g, x, y, 22, 2, "#2b2b33");
    R(g, x, y, 2, 20, "#2b2b33");
    R(g, x + 20, y, 2, 20, "#2b2b33");
    R(g, x, y + 18, 22, 3, "#3a3d48");
  },
  l: (g, t) => {
    const hx = x + 4 + ((Math.sin(t * 2.2) + 1) / 2) * 12;
    const hgt = Math.min(6, 1 + ((t * 0.3) % 6));
    R(g, x + 7, y + 18 - hgt, 8, hgt, "#ff8a3a");
    R(g, hx, y + 2, 4, 3, "#c9ced8");
    R(g, hx + 1, y + 5, 2, 12 - hgt, "#6b6f78");
  },
});
const pegboard = (x: number, y: number, w: number, h: number): P => ({
  d: (g) => {
    R(g, x, y, w, h, "#c9a77a");
    for (let yy = y + 2; yy < y + h; yy += 3) for (let xx = x + 2; xx < x + w; xx += 3) R(g, xx, yy, 1, 1, "#a8865a");
    R(g, x + 4, y + 4, 2, 10, "#d24a3a");
    R(g, x + 3, y + 3, 4, 2, "#8a8f9a");
    R(g, x + 10, y + 3, 1, 12, "#8a8f9a");
    R(g, x + 9, y + 3, 3, 3, "#3f7de0");
    disc(g, x + 18, y + 8, 3, "#3a3d48");
    disc(g, x + 18, y + 8, 1.5, "#c9a77a");
  },
});
const ringLight = (x: number, y: number, r: number): P => ({
  d: (g) => {
    disc(g, x, y, r, "#f8f4ea");
    disc(g, x, y, r - 2, "#3a3550");
    R(g, x, y + r, 1, 40, "#2b2b33");
  },
  l: (g) => glow(g, x, y, r * 3, "#fff4e0", 0.12),
});
const mic = (side: -1 | 1): P => ({
  d: (g) => {
    const x0 = side < 0 ? -M : W + M;
    for (let i = 0; i < 30; i++) R(g, x0 - side * -i, 50 - i * 0.4 + (i > 20 ? (i - 20) * 1.2 : 0), 1, 1, "#2b2b33");
    const mx = x0 + side * -30;
    R(g, mx - 3, 58, 7, 11, "#1d1d22");
    R(g, mx - 2, 59, 5, 9, "#3a3d48");
    for (let k = 0; k < 4; k++) R(g, mx - 2, 60 + k * 2, 5, 1, "#22242a");
  },
});
const bedEdge = (x: number, y: number, w: number, c: string): P => ({
  d: (g) => {
    R(g, x, y, w, 30, c);
    R(g, x, y, w, 2, mix(c, "#ffffff", 0.3));
    R(g, x + 4, y - 5, 18, 7, "#f4f1ea");
    for (let i = 0; i < w; i += 9) R(g, x + i, y + 8, 4, 2, mix(c, "#ffffff", 0.18));
  },
});
const bunk = (x: number, y: number): P => ({
  d: (g) => {
    R(g, x, y, 2, 60, "#6b4a33");
    R(g, x + 40, y, 2, 60, "#6b4a33");
    R(g, x, y + 16, 42, 4, "#6b4a33");
    R(g, x + 2, y + 10, 38, 6, "#5d6dc4");
    R(g, x + 4, y + 7, 12, 4, "#f4f1ea");
    for (let k = 0; k < 6; k++) R(g, x + 36, y + 22 + k * 6, 6, 1, "#8a6a4a");
    R(g, x + 36, y + 20, 1, 40, "#8a6a4a");
  },
});
const clothes = (x: number, y: number, w: number): P => ({
  d: (g) => {
    R(g, x, y, w, 1, "#8a8f9a");
    const cs = ["#3f7de0", "#e45b5b", "#f4f1ea", "#2b2b33", "#4fb06d", "#f0b43c", "#c58bff"];
    for (let i = 0; i * 6 < w - 4; i++) {
      const c = cs[i % cs.length] as string;
      R(g, x + 2 + i * 6, y + 1, 5, 18 + (i % 3) * 4, c);
      R(g, x + 2 + i * 6, y + 1, 1, 18 + (i % 3) * 4, mix(c, "#000000", 0.2));
    }
  },
});
const stairs = (): P => ({
  d: (g) => {
    for (let i = 0; i < 12; i++) {
      R(g, 40 + i * 10, -M, 10, 8 + i * 5, "#d6c2a4");
      R(g, 40 + i * 10, 2 + i * 5, 10, 1, "#a88a62");
    }
  },
});
const slope = (side: -1 | 1, c: string): P => ({
  d: (g) => {
    for (let y = -M; y < 40; y++) {
      const w = Math.round((40 - y) * 1.4);
      R(g, side < 0 ? -M : W + M - w, y, w, 1, c);
    }
  },
});
const sofaBack = (y: number, c: string): P => ({
  d: (g) => {
    R(g, 20, y, 120, 30, c);
    R(g, 20, y, 120, 2, mix(c, "#ffffff", 0.2));
    R(g, 14, y + 6, 10, 26, mix(c, "#000000", 0.12));
    R(g, 136, y + 6, 10, 26, mix(c, "#000000", 0.12));
    R(g, 28, y + 4, 14, 12, "#f0b43c");
    R(g, 118, y + 4, 14, 12, "#e45b5b");
  },
});
const fireplace = (x: number, y: number): P => ({
  d: (g) => {
    R(g, x, y, 40, 30, "#a8a29a");
    R(g, x - 3, y - 3, 46, 4, "#7a746c");
    R(g, x + 8, y + 8, 24, 22, "#1b1514");
  },
  l: (g, t) => {
    for (let i = 0; i < 12; i++) {
      const fh = 4 + Math.abs(Math.sin(t * 6 + i * 1.7)) * 9;
      R(g, x + 10 + i * 1.7, y + 30 - fh, 2, fh, i % 3 ? "#ff8a3a" : "#ffd25a");
    }
    glow(g, x + 20, y + 22, 30, "#ff9a4a", 0.18 * flicker(t, 3));
  },
});
const typewriter = (x: number, y: number): P => ({
  d: (g) => {
    R(g, x, y, 22, 7, "#2f4a44");
    R(g, x + 2, y - 6, 18, 6, "#fbfaf5");
    R(g, x - 1, y - 1, 24, 2, "#1d2a28");
    for (let i = 0; i < 8; i++) R(g, x + 2 + i * 2.5, y + 3, 1, 1, "#d9dce3");
  },
});
const banker = (x: number, y: number): P => ({
  d: (g) => {
    R(g, x + 6, y + 5, 2, 7, "#c9a24a");
    R(g, x + 2, y + 11, 10, 2, "#c9a24a");
    R(g, x, y, 14, 5, "#1f6b4a");
    R(g, x, y, 14, 1, "#4fa07a");
  },
  l: (g, t) => glow(g, x + 7, y + 8, 18, "#ffe6a8", 0.24 * flicker(t, 9)),
});
const noodles = (x: number, y: number): P => ({
  d: (g) => {
    R(g, x, y, 7, 7, "#f4f1ea");
    R(g, x, y + 2, 7, 2, "#e45b5b");
    R(g, x + 3, y - 4, 1, 5, "#c9a77a");
    R(g, x + 5, y - 4, 1, 5, "#c9a77a");
  },
  l: (g, t) => steam(g, x + 2, y - 1, t, 3, 8),
});
const stickies = (x: number, y: number, n: number): P => ({
  d: (g) => {
    for (let i = 0; i < n; i++)
      R(
        g,
        x + (i % 4) * 7 + hh(i) * 2,
        y + Math.floor(i / 4) * 7 + hh(i + 3) * 2,
        5,
        5,
        ["#ffe14a", "#ff9ac0", "#9fe0ff", "#a5e075"][i % 4] as string,
      );
  },
});
const pile = (x: number, y: number, n: number): P => ({
  d: (g) => {
    for (let i = 0; i < n; i++)
      R(
        g,
        x + hh(i) * 3,
        y - (i + 1) * 3,
        16 - hh(i + 2) * 4,
        3,
        ["#c0504d", "#4f81bd", "#9bbb59", "#e3b448", "#8064a2"][i % 5] as string,
      );
  },
});
const hammock = (x0: number, x1: number, y: number): P => ({
  d: (g) => {
    for (let i = 0; i <= x1 - x0; i++) {
      const f = i / (x1 - x0);
      R(g, x0 + i, y + Math.sin(f * Math.PI) * 10, 1, 3, i % 4 < 2 ? "#e45b5b" : "#f0b43c");
    }
  },
});
const vase = (x: number, y: number, c: string, flower = "#f29a9a"): P => ({
  d: (g) => {
    R(g, x, y - 8, 5, 8, c);
    R(g, x + 2, y - 15, 1, 7, GREENS[2] as string);
    disc(g, x + 2, y - 16, 1.5, flower);
  },
});
const bonsai = (x: number, y: number): P => ({
  d: (g) => {
    R(g, x - 6, y, 13, 4, "#3a3d48");
    R(g, x, y - 6, 2, 6, "#5a3a26");
    R(g, x - 3, y - 8, 4, 1, "#5a3a26");
    disc(g, x - 4, y - 10, 3, GREENS[2] as string);
    disc(g, x + 3, y - 9, 3.5, GREENS[3] as string);
    disc(g, x, y - 13, 2.5, GREENS[1] as string);
  },
});
const shoji = (x: number, y: number, w: number, h: number): P => ({
  d: (g) => {
    R(g, x, y, w, h, "#f6efdc");
    for (let xx = x; xx <= x + w; xx += 7) R(g, xx, y, 1, h, "#8a6a4a");
    for (let yy = y; yy <= y + h; yy += 9) R(g, x, yy, w, 1, "#8a6a4a");
  },
});
const clock = (x: number, y: number, r: number): P => ({
  d: (g) => {
    disc(g, x, y, r + 1, "#2b2b33");
    disc(g, x, y, r, "#fbfaf5");
  },
  l: (g, t) => {
    const a = t * 0.5;
    for (let k = 0; k < r - 1; k++) R(g, x + Math.cos(a) * k, y + Math.sin(a) * k, 1, 1, "#2b2b33");
    for (let k = 0; k < r - 3; k++) R(g, x + Math.cos(a / 12 - 1) * k, y + Math.sin(a / 12 - 1) * k, 1, 1, "#2b2b33");
  },
});
const tv = (x: number, y: number, w: number, h: number): P => ({
  d: (g) => {
    R(g, x - 1, y - 1, w + 2, h + 2, "#15171c");
    R(g, x, y, w, h, "#1d2440");
  },
  l: (g, t) => {
    grad(g, x, y, w, h, [HUES[Math.floor(t * 0.25) % 6] as string, "#1d2440"]);
    glow(g, x + w / 2, y + h / 2, w, "#9cc3ff", 0.05 + 0.03 * Math.sin(t * 5));
  },
});
const board = (x: number, y: number, w: number, h: number): P => ({
  d: (g) => {
    R(g, x - 1, y - 1, w + 2, h + 2, "#9aa3ac");
    R(g, x, y, w, h, "#fbfcfd");
    for (let i = 0; i < 4; i++)
      R(g, x + 3, y + 3 + i * 4, 6 + hh(i) * (w - 10), 1, ["#3f7de0", "#e45b5b", "#2b2b33", "#4fb06d"][i] as string);
  },
});
const records = (x: number, y: number, n: number): P => ({
  d: (g) => {
    shelf(g, x - 1, y + 10, n * 4 + 2, "#6b4a33");
    for (let i = 0; i < n; i++)
      R(g, x + i * 4, y, 3, 10, ["#e45b5b", "#2b2b33", "#f0b43c", "#3f7de0", "#f4f1ea"][i % 5] as string);
  },
});
const agents = (x: number, y: number, colors: string[]): P => ({
  d: (g) => {
    for (const [i, c] of colors.entries()) spr(g, x + i * 10, y, spriteBody(c as never), "#ffffff", 1);
  },
});

/* ---------- a room from its parts ---------- */

interface Home {
  id: string;
  wall: [string, string, string];
  pattern?: Wall;
  key: Scene["key"];
  glow?: string;
  night?: boolean;
  desk: [string, string];
  deskY?: number;
  seat?: number;
  far?: P[];
  mid?: P[];
  front?: P[];
}

function room(h: Home): Scene {
  const run = (list: P[] | undefined, g: G, t: number) => {
    for (const p of list ?? []) p.l?.(g, t);
  };
  return {
    id: h.id,
    key: h.key,
    screenGlow: h.glow,
    night: h.night,
    seat: h.seat,
    far(g) {
      wall(g, h.wall, h.pattern ?? "plain");
      if (h.night) {
        g.globalAlpha = 0.35;
        R(g, -M, -M, FW, FH, TEAM_NIGHT[0] as string);
        g.globalAlpha = 1;
      }
      for (const p of h.far ?? []) p.d?.(g);
    },
    mid(g) {
      for (const p of h.mid ?? []) p.d?.(g);
    },
    front(g) {
      desk(g, h.deskY ?? 72, h.desk[0], h.desk[1], !h.night);
      for (const p of h.front ?? []) p.d?.(g);
    },
    live(l, t) {
      run(h.far, l.far, t);
      run(h.mid, l.mid, t);
      run(h.front, l.front, t);
    },
  };
}

const HOMES: Home[] = [
  // Screens and gear
  {
    id: "h-rgb",
    wall: ["#1c1830", "#191428", "#140f22"],
    key: { side: 0, color: "#b89bff", a: 0.24 },
    glow: "#a78bff",
    night: true,
    desk: ["#1d1830", "#140f24"],
    far: [
      rgb(30),
      poster(10, 6, 18, 22, "#ff6b9a", "#2b2b6e"),
      agents(116, 22, ["rose", "teal", "amber", "violet"]),
      { d: (g) => shelf(g, 112, 31, 44, "#2b2440") },
    ],
    front: [
      sideScreen(-1, 36, 26, "code"),
      sideScreen(1, 36, 26, "video"),
      {
        l: (g, t) => {
          for (let i = 0; i < 18; i++)
            R(g, 60 + (i % 9) * 4, 74 + Math.floor(i / 9) * 2, 3, 1, HUES[(i + Math.floor(t * 5)) % 6] as string);
        },
      },
    ],
  },
  {
    id: "h-dark",
    wall: ["#15181c", "#121418", "#0e1013"],
    key: { side: 0, color: "#6aff9a", a: 0.2 },
    glow: "#4aff8a",
    night: true,
    desk: ["#1b1d22", "#121418"],
    far: [
      blinds(110, 8, 40, 30, "#22262c"),
      {
        d: (g) => {
          for (let y = 10; y < 38; y += 3) R(g, 112, y, 36, 1, "#2a3a4a");
        },
      },
      stickies(14, 14, 5),
    ],
    mid: [monitorAt(12, 44, 30, 20, "#06140a")],
    front: [
      sideScreen(1, 38, 24, "code", "#06140a"),
      {
        d: (g) => {
          R(g, 30, 64, 5, 8, "#4fb0e0");
          R(g, 30, 64, 5, 1, "#c9ced8");
        },
      },
    ],
  },
  {
    id: "h-trader",
    wall: ["#2a2e3a", "#262a36", "#20232e"],
    key: { side: -1, color: "#ffc0a0", a: 0.26 },
    glow: "#7fd0a0",
    desk: ["#2b2f3a", "#1d2028"],
    far: [win(6, 4, 70, 40, "dawn", "city", "#3a3f4c", 2)],
    mid: [monitorAt(112, 24, 24, 15, "#0b1420"), monitorAt(130, 46, 22, 14, "#0b1420")],
    front: [
      sideScreen(-1, 38, 24, "chart", "#0b1420"),
      sideScreen(1, 38, 24, "chart", "#0b1420"),
      { d: (g) => disc(g, 118, 70, 2.5, "#ff8a3a") },
    ],
  },
  {
    id: "h-lab",
    wall: ["#d9dde3", "#cfd4db", "#c3c9d1"],
    key: { side: 1, color: "#e8f0ff", a: 0.22 },
    glow: "#9cc3ff",
    desk: ["#5a5f6a", "#3a3d48"],
    far: [
      pegboard(14, 10, 26, 18),
      {
        d: (g) => {
          shelf(g, 112, 20, 40, "#8a8f9a");
          R(g, 116, 14, 14, 6, "#2b2b33");
          R(g, 134, 15, 12, 5, "#f4f4f4");
        },
      },
    ],
    mid: [rack(128, 30, 44), rack(10, 36, 36)],
    front: [
      laptop(100, 61, "#3a3d48"),
      {
        l: (g, t) => {
          for (let i = 0; i < 3; i++) if (Math.sin(t * 7 + i) > 0) R(g, 118 + i * 3, 21, 1, 1, "#4aff8a");
        },
      },
    ],
  },
  {
    id: "h-stream",
    wall: ["#3a2a4a", "#33253f", "#2b2038"],
    pattern: "foam",
    key: { side: 1, color: "#ffe8f0", a: 0.3 },
    glow: "#ff8ac0",
    desk: ["#2b2440", "#1d1830"],
    far: [neon(14, 10, "LIVE", "#ff4a8a"), ringLight(138, 20, 9)],
    front: [mic(-1), sideScreen(1, 40, 22, "video")],
  },
  {
    id: "h-ultra",
    wall: ["#e8ecef", "#dfe4e8", "#d6dce1"],
    key: { side: -1, color: "#ffffff", a: 0.24 },
    glow: "#9cc3ff",
    desk: ["#3a3d48", "#2b2d35"],
    far: [
      poster(116, 8, 30, 20, "#9cc3ff", "#3f7de0", "#ffffff"),
      plantAt(20, 40, 0.8, -1, "#ffffff"),
      { d: (g) => shelf(g, 8, 40, 26, "#c9ced8") },
    ],
    front: [
      sideScreen(-1, 34, 30, "code"),
      {
        d: (g) => {
          R(g, 56, 72, 48, 6, "#2f4a6a");
          R(g, 60, 73, 16, 3, "#d9dce3");
          R(g, 84, 73, 16, 3, "#d9dce3");
        },
      },
    ],
  },
  // Bright and minimal
  {
    id: "h-scandi",
    wall: ["#fbfaf7", "#f4f2ee", "#ebe8e2"],
    key: { side: -1, color: "#f0f6ff", a: 0.24 },
    desk: ["#e8d9bf", "#cdb895"],
    far: [
      win(10, 6, 30, 52, "day", "snow", "#ffffff", 0),
      pendant(128, 16, "#f4efe6", "#fff1d0"),
      poster(120, 30, 16, 20, "#e8e2d6", "#c9b9a6", "#d9c9b0"),
    ],
    mid: [plantAt(148, 72, 1.8, -1, "#ffffff")],
    front: [laptop(100, 61), vase(30, 72, "#d8e4ef")],
  },
  {
    id: "h-stand",
    wall: ["#f6f3ec", "#efebe2", "#e6e1d6"],
    key: { side: 1, color: "#fff3d0", a: 0.3 },
    desk: ["#f4f4f4", "#c9ced8"],
    deskY: 70,
    seat: 78,
    far: [
      win(100, 4, 54, 50, "day", "hills", "#ffffff", 1),
      {
        d: (g) => {
          for (let y = 10; y < 80; y++) R(g, 40 - (y - 10) * 0.4, y, 20, 1, "#fffaf0");
        },
      },
    ],
    mid: [
      plantAt(18, 70, 2.2, 1, "#e9e4da"),
      {
        d: (g) => {
          R(g, 30, 50, 1, 22, "#9aa3ac");
          R(g, 128, 50, 1, 22, "#9aa3ac");
        },
      },
    ],
    front: [laptop(102, 59), cup(36, 62, "#e45b5b", 1)],
  },
  {
    id: "h-loft",
    wall: ["#b8b6b0", "#aeaca6", "#9f9d97"],
    pattern: "concrete",
    key: { side: -1, color: "#fff0d8", a: 0.26 },
    desk: ["#6b4a33", "#4a3222"],
    far: [win(6, 4, 52, 44, "day", "city", "#2b2b33", 3), pendant(124, 20, "#2b2b33", "#ffcf8a")],
    mid: [
      {
        d: (g) => {
          R(g, 118, 48, 30, 24, "#7a4a2a");
          R(g, 118, 48, 30, 3, "#8e5a36");
        },
      },
    ],
    front: [laptop(100, 61, "#9aa0aa"), cup(118, 64, "#2b2b33", -1)],
  },
  {
    id: "h-white",
    wall: ["#ffffff", "#fafafa", "#f2f2f2"],
    key: { side: -1, color: "#fffaf0", a: 0.2 },
    desk: ["#ffffff", "#e4e4e4"],
    far: [
      {
        l: (g, t) => {
          g.globalAlpha = 0.5;
          for (let y = 6; y < 70; y++) R(g, 20 + (y - 6) * 0.5 + Math.sin(t * 0.1) * 6, y, 26, 1, "#f2ece0");
          g.globalAlpha = 1;
        },
      },
    ],
    front: [
      laptop(100, 61, "#e4e6ea"),
      vase(36, 72, "#f4f4f4", "#ffffff"),
      {
        d: (g) => {
          for (let k = 0; k < 10; k++) R(g, 37 + k * 0.6, 56 - k, 1, 1, "#5a3a26");
        },
      },
    ],
  },
  {
    id: "h-sunlit",
    wall: ["#f4efe6", "#ece5d8", "#e2d9c8"],
    key: { side: 0, color: "#fffaf0", a: 0.3 },
    desk: ["#c9a77a", "#a8865a"],
    far: [
      slope(-1, "#e6ddcc"),
      slope(1, "#e6ddcc"),
      win(62, -2, 36, 22, "day", "hills", "#ffffff", 1),
      shelfOf(6, 50, 40, "#a8865a", 61),
      shelfOf(116, 50, 40, "#a8865a", 62),
    ],
    front: [laptop(100, 61), pile(28, 72, 3)],
  },
  // Cosy
  {
    id: "h-nook",
    wall: ["#5a3f35", "#523a30", "#48322a"],
    key: { side: 1, color: "#ffcf8a", a: 0.34 },
    night: true,
    desk: ["#6b4a33", "#4a3222"],
    far: [
      shelfOf(6, 18, 50, "#3a2a1e", 71),
      shelfOf(6, 34, 50, "#3a2a1e", 72),
      shelfOf(6, 50, 50, "#3a2a1e", 73),
      shelfOf(108, 18, 50, "#3a2a1e", 74),
      shelfOf(108, 34, 50, "#3a2a1e", 75),
    ],
    mid: [
      {
        d: (g) => {
          R(g, 50, 40, 60, 40, "#7a2f2f");
          R(g, 46, 52, 8, 30, "#6a2626");
          R(g, 106, 52, 8, 30, "#6a2626");
        },
      },
      tallLamp(130, 30, 74, "#e9b45e", "#ffcf8a"),
    ],
    front: [
      cup(116, 64, "#c26a4a", 1),
      {
        d: (g) => {
          for (let x = 20; x < 60; x += 4) R(g, x, 74, 4, 6, (x / 4) % 2 ? "#c9a24a" : "#8a3a3a");
        },
      },
    ],
  },
  {
    id: "h-fire",
    wall: ["#7a5a48", "#705240", "#644838"],
    pattern: "panels",
    key: { side: 1, color: "#ffb070", a: 0.34 },
    night: true,
    desk: ["#5a3a26", "#3a2418"],
    far: [
      fireplace(104, 40),
      photos(102, 26, 4, "#c9a24a"),
      clock(26, 20, 6),
      poster(10, 34, 24, 16, "#3f6b4a", "#c9a24a", "#c9a24a"),
    ],
    front: [laptop(96, 61, "#c9ced8"), cup(36, 64, "#f4f1ea")],
  },
  {
    id: "h-window",
    wall: ["#d8cfc4", "#cfc5b8", "#c4b9ab"],
    pattern: "paper",
    key: { side: -1, color: "#e8eef8", a: 0.22 },
    desk: ["#a07a58", "#7a5a3e"],
    far: [win(8, 6, 60, 48, "day", "rain", "#efe9e0", 1), lights(4, 2, 72, 2, 4)],
    mid: [
      {
        d: (g) => {
          R(g, 4, 54, 68, 8, "#efe9e0");
          R(g, 8, 48, 12, 8, "#c58bff");
          R(g, 50, 48, 12, 8, "#9fd0b0");
        },
      },
    ],
    front: [
      laptop(100, 61),
      { d: (g) => R(g, 120, 66, 4, 6, "#fbfaf5") },
      {
        l: (g, t) => {
          const f = flicker(t * 2, 7);
          R(g, 121, 63 - f * 2, 2, 3, "#ffd27a");
          glow(g, 122, 64, 12, "#ffcf8a", 0.3 * f);
        },
      },
    ],
  },
  {
    id: "h-vintage",
    wall: ["#3f5a4a", "#385142", "#30473a"],
    pattern: "panels",
    key: { side: 1, color: "#ffe6a8", a: 0.3 },
    desk: ["#5a3a26", "#3a2418"],
    far: [
      poster(12, 10, 34, 24, "#e8dcc0", "#b89a6a", "#c9a24a"),
      {
        d: (g) => {
          disc(g, 132, 30, 8, "#3f86c8");
          disc(g, 130, 28, 3, "#7fb85a");
          disc(g, 135, 33, 2, "#7fb85a");
          R(g, 131, 38, 2, 6, "#c9a24a");
          R(g, 126, 44, 12, 2, "#c9a24a");
        },
      },
    ],
    front: [banker(116, 58), typewriter(24, 70)],
  },
  {
    id: "h-cabin",
    wall: ["#9a6a44", "#8e603c", "#805634"],
    pattern: "planks",
    key: { side: -1, color: "#a0ffd0", a: 0.2 },
    night: true,
    desk: ["#6b4a33", "#4a3222"],
    far: [win(6, 6, 56, 44, "night", "aurora", "#5a3a26", 1), lantern(130, 26, "#ffcf8a")],
    front: [laptop(100, 61), cup(30, 64, "#e9e4da", -1)],
  },
  // Small spaces
  {
    id: "h-student",
    wall: ["#cfd8e6", "#c6d0df", "#bcc7d8"],
    key: { side: 1, color: "#fff4d8", a: 0.28 },
    glow: "#9cc3ff",
    desk: ["#c9a77a", "#a8865a"],
    far: [
      poster(8, 6, 18, 26, "#ff6b6b", "#2b2b6e"),
      poster(30, 10, 14, 18, "#4ad8ff", "#1d6b4a"),
      stickies(112, 10, 12),
      shelfOf(108, 36, 48, "#8a6a4a", 81),
    ],
    mid: [lamp(140, 40, "#3f7de0", "#fff4d8", 1)],
    front: [
      pile(20, 72, 5),
      noodles(118, 64),
      {
        d: (g) => {
          R(g, 100, 72, 12, 1, "#fbfaf5");
          R(g, 102, 71, 10, 1, "#fbfaf5");
        },
      },
    ],
  },
  {
    id: "h-studio",
    wall: ["#efe4d6", "#e7dbcb", "#ddd0be"],
    key: { side: -1, color: "#fff0d0", a: 0.26 },
    desk: ["#e8d3ae", "#c9a97e"],
    far: [
      win(10, 8, 30, 34, "day", "street", "#ffffff", 1),
      poster(120, 10, 20, 14, "#f29a9a", "#3f86c8", "#ffffff"),
      {
        d: (g) => {
          for (let i = 0; i < 6; i++) R(g, 12 + i * 5, 46, 3, 12, "#e9ecef");
        },
      },
    ],
    mid: [bedEdge(104, 50, 60, "#7fa6a0"), clothes(-6, 30, 26)],
    front: [laptop(98, 61, "#d9dce3"), cup(30, 64, "#f2efe9")],
  },
  {
    id: "h-cloffice",
    wall: ["#e9e2d8", "#e0d8cc", "#d6cdbf"],
    key: { side: 0, color: "#fff0d0", a: 0.3 },
    desk: ["#f4f4f4", "#c9ced8"],
    far: [
      {
        d: (g) => {
          R(g, -M, -M, 34, FH, "#8a7a62");
          R(g, 126, -M, 40, FH, "#8a7a62");
          shelf(g, 28, 14, 104, "#f4f4f4");
          for (let i = 0; i < 5; i++)
            R(g, 34 + i * 19, 4, 16, 10, ["#c9a77a", "#e9e4da", "#9fd0f0", "#c9a77a", "#f29a9a"][i] as string);
        },
      },
      clothes(-6, 22, 32),
      clothes(128, 22, 34),
      stickies(40, 22, 4),
    ],
    mid: [lamp(116, 46, "#f0b43c", "#ffe6a8", 1)],
    front: [laptop(100, 61)],
  },
  {
    id: "h-stairs",
    wall: ["#e6dccb", "#ddd2bf", "#d2c6b1"],
    key: { side: 1, color: "#fff0cc", a: 0.28 },
    desk: ["#8a6a4a", "#6b4a33"],
    far: [
      stairs(),
      {
        d: (g) => {
          R(g, 12, 20, 2, 3, "#2b2b33");
          R(g, 8, 22, 10, 18, "#3f6b8a");
        },
      },
      photos(12, 48, 2),
    ],
    mid: [pendant(30, 8, "#f4efe6", "#fff0cc")],
    front: [laptop(100, 61), cup(116, 64, "#3f7de0", 1)],
  },
  {
    id: "h-dorm",
    wall: ["#c8d4c0", "#bfccb6", "#b4c2aa"],
    key: { side: -1, color: "#ffe6b8", a: 0.26 },
    desk: ["#b8a08a", "#9a826a"],
    far: [poster(10, 8, 26, 16, "#e45b5b", "#f4f1ea", "#f4f1ea"), lights(100, 4, 160, 6, 3)],
    mid: [
      bunk(110, 8),
      {
        d: (g) => {
          R(g, 12, 54, 18, 18, "#e9ecef");
          R(g, 12, 60, 18, 1, "#c9ced8");
          R(g, 14, 48, 20, 3, "#d9a05a");
        },
      },
    ],
    front: [
      laptop(98, 61, "#4a4f5a"),
      {
        d: (g) => {
          R(g, 26, 66, 6, 6, "#e45b5b");
          R(g, 26, 66, 6, 1, "#f4f1ea");
        },
      },
    ],
  },
  {
    id: "h-sofa",
    wall: ["#9fb4c8", "#97adc2", "#8ea4ba"],
    key: { side: 1, color: "#e8f0ff", a: 0.24 },
    desk: ["#c9a77a", "#a8865a"],
    seat: 82,
    far: [tv(8, 10, 34, 20), poster(118, 8, 26, 18, "#ffd08a", "#e45b5b", "#f4f1ea"), plantAt(148, 44, 0.8, 1)],
    mid: [sofaBack(46, "#5a6a8a")],
    front: [laptop(100, 61, "#d9dce3")],
  },
  // Family and pets
  {
    id: "h-parent",
    wall: ["#f4ead8", "#ede1cc", "#e4d6be"],
    key: { side: -1, color: "#fff4d8", a: 0.28 },
    desk: ["#e8d3ae", "#c9a97e"],
    far: [
      crayons(8, 10, 3),
      board(118, 8, 30, 22),
      {
        d: (g) => {
          R(g, 112, 50, 40, 22, "#3f86c8");
          R(g, 112, 50, 40, 2, "#5aa0e0");
          disc(g, 120, 48, 4, "#e45b5b");
          R(g, 130, 44, 6, 6, "#f0b43c");
        },
      },
    ],
    front: [toys(18, 72), laptop(100, 61), cup(124, 64, "#f29a9a", 1)],
  },
  {
    id: "h-dog",
    wall: ["#e2e8d8", "#d9e0cd", "#cfd7c2"],
    key: { side: -1, color: "#fff4d0", a: 0.28 },
    desk: ["#a07a58", "#7a5a3e"],
    far: [
      win(8, 6, 40, 36, "day", "garden", "#ffffff", 1),
      {
        d: (g) => {
          R(g, 128, 18, 2, 3, "#2b2b33");
          for (let k = 0; k < 16; k++) R(g, 128 + Math.sin(k * 0.4) * 2, 21 + k, 1, 1, "#e45b5b");
        },
      },
    ],
    mid: [dog(108, 72, "#c98a4a"), { d: (g) => disc(g, 140, 70, 2.5, "#c8e04a") }],
    front: [laptop(98, 61)],
  },
  {
    id: "h-cat",
    wall: ["#f2e0e0", "#ebd6d6", "#e2caca"],
    key: { side: 1, color: "#fff0d0", a: 0.3 },
    desk: ["#c08a5a", "#8e5d3a"],
    far: [
      win(110, 6, 40, 40, "day", "trees", "#ffffff", 1),
      sketches(12, 10, 3),
      {
        d: (g) => {
          R(g, 20, 40, 6, 36, "#c9a77a");
          for (let y = 42; y < 76; y += 3) R(g, 20, y, 6, 1, "#a8865a");
          R(g, 14, 36, 18, 4, "#8a6a4a");
        },
      },
    ],
    front: [catAt(108, 72, "#2b2b33"), laptop(36, 61)],
  },
  {
    id: "h-shed",
    wall: ["#b89a70", "#ad8f66", "#a0835c"],
    pattern: "planks",
    key: { side: -1, color: "#fff0c0", a: 0.3 },
    desk: ["#8a6a4a", "#6b4a33"],
    far: [win(8, 8, 44, 34, "day", "garden", "#efe9e0", 1), pegboard(118, 10, 32, 22)],
    mid: [plantAt(140, 70, 1.2, -1, "#c26a4a")],
    front: [laptop(100, 61, "#c9ced8"), cup(30, 64, "#4fb06d")],
  },
  // Makers and artists
  {
    id: "h-music",
    wall: ["#2f2a3a", "#2a2534", "#24202d"],
    key: { side: 1, color: "#ffd0a0", a: 0.3 },
    glow: "#7fb0ff",
    desk: ["#2b2440", "#1d1830"],
    far: [
      { d: (g) => wall(g, ["#2f2a3a", "#2a2534", "#3a3348"], "foam") },
      guitar(14, 8, "#c0504d"),
      guitar(32, 10, "#e3b448"),
      guitar(130, 8, "#4f81bd"),
      records(112, 36, 9),
    ],
    mid: [keys(6, 50), speakers(108, 50, 40)],
    front: [laptop(98, 61, "#3a3d48")],
  },
  {
    id: "h-artist",
    wall: ["#f4efe6", "#ece5d8", "#e2d9c8"],
    key: { side: -1, color: "#fff6e0", a: 0.28 },
    desk: ["#d9c9b0", "#b8a688"],
    far: [sketches(8, 6, 6), win(118, 6, 34, 30, "day", "hills", "#ffffff", 1)],
    mid: [easel(126, 40)],
    front: [
      {
        d: (g) => {
          R(g, 96, 70, 28, 4, "#2b2b33");
          R(g, 98, 71, 22, 2, "#3a3d48");
          for (let i = 0; i < 4; i++) {
            R(g, 26 + i * 6, 64, 5, 8, "#c9e4ef");
            R(g, 27 + i * 6, 56, 1, 8, ["#e45b5b", "#3f7de0", "#f0b43c", "#4fb06d"][i] as string);
          }
        },
      },
    ],
  },
  {
    id: "h-maker",
    wall: ["#dfe2e6", "#d5d9de", "#cbd0d6"],
    key: { side: 0, color: "#ffffff", a: 0.26 },
    desk: ["#8a8f9a", "#5a5f6a"],
    far: [
      pegboard(8, 8, 40, 26),
      {
        d: (g) => {
          for (let j = 0; j < 4; j++)
            for (let i = 0; i < 4; i++) {
              R(g, 116 + i * 9, 10 + j * 6, 8, 5, "#3f7de0");
              R(g, 119 + i * 9, 12 + j * 6, 2, 1, "#c9ced8");
            }
        },
      },
    ],
    mid: [printer(122, 44)],
    front: [
      laptop(100, 61, "#5a5f6a"),
      {
        d: (g) => {
          R(g, 22, 70, 18, 2, "#2b2b33");
          R(g, 34, 62, 2, 8, "#c9ced8");
          R(g, 34, 60, 2, 2, "#e45b5b");
        },
      },
    ],
  },
  // Around the world
  {
    id: "h-tatami",
    wall: ["#efe6d2", "#e7dcc4", "#dccfb4"],
    key: { side: -1, color: "#fff6e0", a: 0.26 },
    desk: ["#6b4a33", "#4a3222"],
    deskY: 74,
    seat: 82,
    far: [
      shoji(-6, 4, 58, 60),
      {
        d: (g) => {
          R(g, 118, 6, 16, 40, "#f8f2e4");
          R(g, 117, 5, 18, 2, "#5a3a26");
          R(g, 117, 46, 18, 2, "#5a3a26");
          for (let k = 0; k < 4; k++) R(g, 124, 12 + k * 7, 3, 4, "#2b2b33");
        },
      },
    ],
    mid: [bonsai(142, 66)],
    front: [laptop(100, 63), cup(34, 66, "#5a7a6a")],
  },
  {
    id: "h-riad",
    wall: ["#f4ead8", "#eee2cc", "#e6d8be"],
    key: { side: -1, color: "#ffe8b8", a: 0.32 },
    desk: ["#8a5a3a", "#6a4028"],
    far: [
      {
        d: (g) => {
          for (let y = 46; y < H + M; y += 6)
            for (let x = -M; x < W + M; x += 6) {
              R(g, x, y, 6, 6, "#ffffff");
              disc(g, x + 3, y + 3, 2, (x + y) % 12 ? "#2f6bb8" : "#2fa0a0");
            }
        },
      },
      arch(12, 4, 30, 40, "day", "palms", "#e6d2b0"),
      lantern(130, 18, "#e8b04a"),
    ],
    front: [laptop(100, 61), cup(118, 66, "#c9e4d0", 1)],
  },
  {
    id: "h-greek",
    wall: ["#ffffff", "#f7f9fb", "#eef2f6"],
    key: { side: -1, color: "#fff8e8", a: 0.3 },
    desk: ["#f4f4f4", "#c9d4de"],
    far: [
      win(40, 8, 40, 36, "day", "sea", "#2f6bb8", 0),
      shutters(40, 8, 40, 36, "#2f6bb8"),
      {
        d: (g) => {
          for (let i = 0; i < 40; i++)
            disc(g, 140 + hh(i) * 20, hh(i + 5) * 50, 1.6, i % 3 ? "#d23a8a" : (GREENS[2] as string));
        },
      },
    ],
    front: [laptop(98, 61, "#e4e6ea"), cup(120, 64, "#2f6bb8", 1)],
  },
  {
    id: "h-veranda",
    wall: ["#d9c29a", "#cfb88e", "#c4ac82"],
    pattern: "planks",
    key: { side: 1, color: "#fff0c0", a: 0.32 },
    desk: ["#8a5a3a", "#6a4028"],
    far: [
      win(-6, 6, 172, 46, "day", "palms", "#6b4a33", 4),
      {
        l: (g, t) => {
          const a = t * 6;
          R(g, 80, -M, 1, 6, "#2b2b33");
          for (let k = 0; k < 4; k++) {
            const an = a + (k * Math.PI) / 2;
            R(g, 80 + Math.cos(an) * 8, 0, 8 * Math.abs(Math.cos(an)) + 1, 1, "#5a3a26");
          }
        },
      },
    ],
    mid: [hammock(4, 52, 50), plantAt(150, 74, 1.8, 1, "#c26a4a")],
    front: [
      laptop(100, 61),
      {
        d: (g) => {
          R(g, 28, 64, 5, 8, "#ffd25a");
          R(g, 30, 60, 1, 4, "#4fb06d");
        },
      },
    ],
  },
  {
    id: "h-highrise",
    wall: ["#262a3a", "#222636", "#1d2030"],
    key: { side: 1, color: "#ffd0a0", a: 0.28 },
    glow: "#9cc3ff",
    night: true,
    desk: ["#2b2f3a", "#1d2028"],
    far: [win(-6, -6, 172, 66, "night", "below", "#15171c", 3)],
    mid: [tallLamp(144, 32, 74, "#c98a4a", "#ffc890")],
    front: [laptop(100, 61, "#9aa0aa")],
  },
  {
    id: "h-van",
    wall: ["#d6c2a4", "#cdb898", "#c2ac8a"],
    pattern: "planks",
    key: { side: -1, color: "#fff0d0", a: 0.3 },
    desk: ["#c9a77a", "#a8865a"],
    far: [
      {
        d: (g) => {
          R(g, 6, 8, 64, 38, "#3a3d48");
        },
      },
      win(8, 10, 60, 34, "day", "mountains", "#3a3d48", 0),
      lights(-6, 2, 166, 2, 3),
      {
        d: (g) => {
          R(g, 112, 10, 40, 12, "#e9e4da");
          R(g, 112, 22, 40, 2, "#a8865a");
        },
      },
    ],
    front: [laptop(100, 61), cup(30, 64, "#e45b5b")],
  },
];

export const HOME_SCENES: Scene[] = HOMES.map(room);
