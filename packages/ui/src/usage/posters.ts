import { type AgentColorName, drawAccessory, drawAgent, gradientOf } from "../agent/engine.js";
import { mix } from "../sky/math";
import { cellHash } from "../sky/workspace";
import {
  type CityPlan,
  dayGround,
  nightSky,
  nightTones,
  paintCity,
  paintMoon,
  paintWater,
  planCity,
  receiptGround,
  type Tower,
  towerLeft,
  towerTop,
} from "./city";
import { easeOut } from "./days";
import { dotNumber, type Pen, type PenText } from "./pen";
import { POSTERS, type PosterAgent, type PosterData, type PosterId } from "./poster-data";

export * from "./poster-data";

/*
 * The pictures people share of their AI's month (ADR 0296, addendum of 2026-12-23): the city it built, who carried it,
 * the answers given while people slept and its receipt. Drawn on the person's own device, with whatever pen it has
 * (`pen.ts`), from numbers the screen already shows. `reveal` plays them from an empty ground to the finished picture.
 */

/** What a picture is for, in its own pixels. `tall`: a phone's whole screen, only for the recap. */
export const POSTER_SIZES = {
  post: { w: 1080, h: 1350 },
  story: { w: 1080, h: 1920 },
  wide: { w: 1600, h: 900 },
  tall: { w: 1080, h: 2338 },
} as const;
export type PosterFormat = keyof typeof POSTER_SIZES;

export interface PosterLook {
  /** 0: day, on the page's paper; 1: night. The answers given in the night are always at night. */
  night: boolean;
  workspace: boolean;
  names: boolean;
  cost: boolean;
  /** 0 to 1; whole without it. */
  reveal?: number;
}

/** Each picture's own colour: its sky's, its ground's. */
export const POSTER_COLORS = { city: "indigo", team: "violet", night: "sky", receipt: "rose" } as const;

/** The pictures these numbers can make: who carried the team needs an agent in sight, the night an answer in it. */
export const postersOf = (data: Pick<PosterData, "agents" | "night">): PosterId[] =>
  POSTERS.filter((id) =>
    id === "team" ? data.agents.length > 0 : id === "night" ? data.night.some((n) => n > 0) : true,
  );

const INK = "#171614";
const WHITE = "#ffffff";
/** What the agents past the shown ones used, by day and at night. */
const OTHERS_DAY = ["#cfcabd", "#bdb7a8"] as const;
const OTHERS_NIGHT = ["#6d7182", "#4b4e5e"] as const;

/** One stretch of the play: 0 before `a`, 1 after `b`. */
const stretch = (r: number, a: number, b: number) => easeOut((r - a) / (b - a));

interface Scene {
  pen: Pen;
  w: number;
  h: number;
  wide: boolean;
  /** A story, or a phone's whole screen: taller, its words clear of the app's own bars. */
  story: boolean;
  /** The recap's: the app's keys stand over its top and its foot. */
  screen: boolean;
  /** The sides' margin, and where the words start. */
  side: number;
  top: number;
  ink: string;
  data: PosterData;
  look: PosterLook;
  r: number;
}

const nameOf = (s: Scene, a: PosterAgent) => (s.look.names ? a.name : s.data.words.agent(s.data.agents.indexOf(a) + 1));

function heading(s: Scene) {
  const { workspace, period } = s.data.words;
  return s.look.workspace && workspace
    ? `${workspace}, ${period}`
    : `${period.charAt(0).toUpperCase()}${period.slice(1)}`;
}

/** `words` no wider than `max`: smaller down to `least` of its size, then cut. */
function fitted(pen: Pen, words: string, max: number, style: PenText, least = 0.72): [string, PenText] {
  let size = style.size;
  while (size > style.size * least && pen.measure(words, { ...style, size }) > max) size -= 1;
  const at = { ...style, size };
  if (pen.measure(words, at) <= max) return [words, at];
  const letters = [...words];
  while (letters.length > 1 && pen.measure(`${letters.join("").trimEnd()}…`, at) > max) letters.pop();
  return [`${letters.join("").trimEnd()}…`, at];
}

/** In lines no wider than `max`: by words, and between characters where a word (or a language) has no spaces. */
export function linesOf(pen: Pick<Pen, "measure">, words: string, max: number, style: PenText): string[] {
  const fits = (line: string) => pen.measure(line, style) <= max;
  const out: string[] = [];
  let line = "";
  for (const word of words.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (fits(next)) {
      line = next;
      continue;
    }
    if (line) out.push(line);
    let rest = [...word];
    while (rest.length > 1 && !fits(rest.join(""))) {
      let cut = rest.length - 1;
      while (cut > 1 && !fits(rest.slice(0, cut).join(""))) cut--;
      out.push(rest.slice(0, cut).join(""));
      rest = rest.slice(cut);
    }
    line = rest.join("");
  }
  if (line) out.push(line);
  return out;
}

function face(
  pen: Pen,
  a: PosterAgent,
  x: number,
  y: number,
  size: number,
  o: { happy?: boolean; crown?: boolean } = {},
) {
  const accessory = o.crown ? "crown" : a.accessory;
  pen.agent(x, y, (ctx) =>
    drawAgent(ctx, 0, 0, size, {
      color: a.color,
      eyes: a.eyes,
      cells: 16,
      ...(o.happy ? { pose: { expression: "happy" } } : {}),
      ...(accessory && accessory !== "none"
        ? { after: (c, side, frame) => drawAccessory(c, side, accessory, frame, 0, false, true) }
        : {}),
    }),
  );
}

/** The wordmark: a brand name, never translated. The app's own screen says whose it is, and its key stands there. */
const WORD = "agentes";
const TLD = ".chat";
function brand(s: Scene, x: number, y: number, size: number, align: "left" | "right" | "center" = "left", ink = s.ink) {
  const { pen } = s;
  if (s.screen) return;
  const word = { font: "brand", weight: 300, size, color: ink } as const;
  const tld = { font: "dot", weight: 700, size, color: ink } as const;
  const mark = size * 1.02;
  const gap = size * 0.36;
  const words = pen.measure(WORD, word);
  const width = mark + gap + words + pen.measure(TLD, tld);
  const left = align === "right" ? x - width : align === "center" ? x - width / 2 : x;
  pen.group({ alpha: 0.92 }, () => {
    pen.agent(left, y - size * 0.86, (ctx) => drawAgent(ctx, 0, 0, mark, { cells: 16, color: "sky" }));
    pen.text(WORD, left + mark + gap, y, word);
    pen.text(TLD, left + mark + gap + words, y, tld);
  });
}

/** The line where the ground starts. */
const horizon = (s: Scene, base: number, color: AgentColorName, k = 0.35) =>
  s.pen.rect(0, base, s.w, 3, s.look.night ? mix(nightTones(color)[7] ?? INK, WHITE, k) : "#d9d5ca");

const sans = (s: Scene, size: number, weight = 400, more: Partial<PenText> = {}): PenText => ({
  font: "sans",
  weight,
  size,
  color: s.ink,
  ...more,
});

/** The city the period built, a building a day, and who built it. */
function city(s: Scene) {
  const { pen, w, h, wide, story, side, top, data, look, r } = s;
  const { words } = data;
  const color = POSTER_COLORS.city;
  const base = Math.round(wide ? h - 196 : story ? h * 0.735 : h - 330);
  const room = wide ? 800 : w - 2 * side;
  const [head, headStyle] = fitted(pen, heading(s), room, sans(s, wide ? 32 : 38, 600, { alpha: 0.82 }));
  const total = words.tokens(data.tokens);
  const number: PenText = { font: "dot", weight: 900, size: wide ? 190 : 236, color: s.ink };
  const wanted = pen.measure(total, number);
  if (wanted > (wide ? 700 : room)) number.size = Math.floor((number.size * (wide ? 700 : room)) / wanted);
  number.track = -number.size * 0.02;
  const y = top + number.size * 0.86;
  const [unit, unitStyle] = fitted(pen, words.unit, room, sans(s, wide ? 38 : 48, 600));
  const line = look.cost && words.cost ? `${words.line}, ${words.cost}` : words.line;
  const [under, underStyle] = fitted(pen, line, room, sans(s, wide ? 32 : 40, 400, { alpha: 0.8 }));
  const underY = y + (wide ? 104 : 132);

  const towers = data.days.map((day, i): Tower => {
    const parts = data.agents.map((a) => ({ color: gradientOf(a.color), value: a.days[i] ?? 0 }));
    const rest = day - parts.reduce((sum, p) => sum + p.value, 0);
    return {
      total: day,
      parts: [...parts, { color: look.night ? OTHERS_NIGHT : OTHERS_DAY, value: Math.max(0, rest) }],
    };
  });
  const cityUpTo = (tall: number) =>
    planCity({ x: side - 14, y: base - tall, w: w - 2 * side + 28, h: tall }, towers, 12, 0.9);
  // The record day's face stands on its building, its words beside it on the side with room.
  const mark = wide ? 78 : 92;
  const recordTotal = data.days[data.record] ?? 0;
  const markLeft = (p: CityPlan) =>
    Math.max(side - 14, Math.min(w - side - mark, towerLeft(p, data.record) + p.width / 2 - mark / 2));
  // The city never reaches the words over it: beside them (a wide picture) it may stand taller.
  const low = base - underY - 28 - mark;
  const wordsEnd =
    side + 24 + Math.max(pen.measure(unit, unitStyle), pen.measure(under, underStyle), Math.min(wanted, 700));
  const beside = wide ? cityUpTo(360) : null;
  const clear =
    beside &&
    markLeft(beside) > wordsEnd &&
    towers.every((t, i) => towerLeft(beside, i) > wordsEnd || towerTop(beside, t.total) > underY + 20);
  const plan = beside && clear ? beside : cityUpTo(Math.min(story ? 700 : 500, low));
  const markX = markLeft(plan);
  const markY = towerTop(plan, recordTotal) - mark;

  if (look.night)
    nightSky(pen, w, h, {
      color,
      px: 4,
      horizon: base / h,
      glow: 1,
      stars: 0.0026,
      quiet: [
        { x: 0, y: 0, w: wide ? 900 : w, h: wide ? 420 : story ? top + 410 : 530 },
        { x: markX - 400, y: markY, w: 800 + mark, h: mark },
      ],
    });
  else dayGround(pen, w, h, base, color);

  pen.text(head, side, top, headStyle);
  dotNumber(pen, r >= 1 ? total : words.tokens(data.tokens * easeOut(r * 1.5)), side - number.size * 0.04, y, number);
  pen.text(unit, side, y + (wide ? 58 : 74), unitStyle);
  pen.text(under, side, underY, underStyle);
  paintCity(pen, plan, towers, r, !look.night);

  const best = data.agents[0];
  const shown = stretch(r, 0.62, 0.8);
  if (best && shown > 0 && recordTotal > 0) {
    const size = mark;
    const x = markX;
    const at = markY - (1 - shown) * 40;
    pen.group({ alpha: shown }, () => {
      face(pen, best, x, at, size, { happy: true });
      const big = sans(s, wide ? 27 : 32, 600);
      const small = sans(s, wide ? 25 : 30, 400, { alpha: 0.82 });
      const value = `${words.recordDay}, ${words.recordTokens}`;
      const width = Math.max(pen.measure(words.record, big), pen.measure(value, small));
      // On the side with room, over the sky before another building.
      const after = x + size + 18;
      const over = (from: number) =>
        towers.some((t, i) => {
          const near = towerLeft(plan, i) < from + width && towerLeft(plan, i) + plan.width > from;
          return i !== data.record && near && towerTop(plan, t.total) < markY + size;
        });
      const fits = after + width <= w - side + 14;
      const right = fits && (!over(after) || x - 18 - width < side - 14 || over(x - 18 - width));
      const tx = right ? after : x - 18;
      const align = right ? "left" : "right";
      pen.text(words.record, tx, at + size * 0.42, { ...big, align });
      pen.text(value, tx, at + size * 0.84, { ...small, align });
    });
  }

  if (look.night) paintWater(pen, { x: 0, y: base, w, h: h - base }, color, 0.5, "rgba(5,6,14,0.42)");
  horizon(s, base, color);
  if (wide) {
    roster(s, side, h - 118, 1010, 58);
    brand(s, w - side, h - 76, 32, "right");
  } else {
    roster(s, side, base + 84, w - 2 * side, 68);
    brand(s, side, h - (story ? 250 : 74), 36);
  }
}

/**
 * Who used how much, by face: the city's legend, a line of its own. Each takes the room its words need, and the ones that
 * used the least stay out when the line is full: a name whole says more than one more cut short.
 */
function roster(s: Scene, x: number, y: number, width: number, size: number) {
  const { pen, data, r } = s;
  const lead = size * 1.36;
  const apart = size * 0.32;
  const share = sans(s, size * 0.5, 700);
  const name = sans(s, size * 0.4, 400, { alpha: 0.8 });
  const all = data.agents.map((a) => {
    const said = Math.min(pen.measure(nameOf(s, a), name), size * 3.4);
    return { a, words: Math.max(pen.measure(data.words.percent(a.share), share), said) };
  });
  const taken = (n: number) => all.slice(0, n).reduce((sum, { words }) => sum + lead + words, (n - 1) * apart);
  let n = all.length;
  while (n > 1 && taken(n) > width) n--;
  const gap = apart + Math.min(size * 0.5, (width - taken(n)) / Math.max(1, n - 1));
  let left = x;
  all.slice(0, n).forEach(({ a, words }, i) => {
    const k = stretch(r, 0.55 + i * 0.05, 0.8 + i * 0.05);
    const at = left;
    pen.group({ alpha: k }, () => {
      face(pen, a, at, y + (1 - k) * 14, size);
      pen.text(data.words.percent(a.share), at + lead, y + size * 0.44, share);
      const [line, style] = fitted(pen, nameOf(s, a), words, name);
      pen.text(line, at + lead, y + size * 0.96, style);
    });
    left += lead + words + gap;
  });
}

/** Where each place of the podium stands: the first in the middle, the next ones around it. */
const PODIUM: Record<number, readonly number[]> = {
  1: [0],
  2: [0, 1],
  3: [1, 0, 2],
  4: [3, 1, 0, 2],
  5: [3, 1, 0, 2, 4],
};

/** Who carried the team: a tower each, as tall as its share, the first with the crown. */
function team(s: Scene) {
  const { pen, w, h, wide, story, side, top, data, look, r } = s;
  const { words } = data;
  const color = POSTER_COLORS.team;
  const lead = data.agents[0];
  if (!lead) return;
  const base = wide ? h - 150 : story ? h - 480 : h - 236;
  if (look.night)
    nightSky(pen, w, h, {
      color,
      px: 4,
      horizon: base / h,
      glow: 0.86,
      stars: 0.0022,
      quiet: [{ x: 0, y: 0, w: wide ? 700 : w, h: wide ? 560 : story ? top + 350 : 460 }],
    });
  else dayGround(pen, w, h, base, color);
  const room = wide ? 560 : w - 2 * side;
  const [head, headStyle] = fitted(pen, heading(s), room, sans(s, wide ? 32 : 38, 600, { alpha: 0.82 }));
  pen.text(head, side, top, headStyle);
  const size = wide ? 72 : 96;
  const title = sans(s, size, 700, { track: -size * 0.02 });
  const lines = linesOf(pen, look.names ? words.lead : words.leadAnonymous, room, title);
  lines.forEach((line, i) => {
    const y = top + size * 1.18 + i * size * 1.04;
    pen.text(line, side, y, { ...title, alpha: stretch(r, i * 0.06, 0.25 + i * 0.06) });
  });
  let under = top + size * 1.18 + (lines.length - 1) * size * 1.04;
  if (words.leadLine) {
    under += wide ? 58 : 74;
    const [line, style] = fitted(pen, words.leadLine, room, sans(s, wide ? 32 : 42));
    pen.text(line, side, under, { ...style, alpha: 0.82 * stretch(r, 0.15, 0.35) });
  }

  const from = wide ? 700 : side;
  const width = w - side - from;
  const cell = wide ? 14 : 16;
  const gap = 4;
  const places = (PODIUM[Math.min(5, data.agents.length)] ?? [0]).flatMap((i) => data.agents[i] ?? []);
  const pitch = width / Math.max(3, places.length);
  const left = from + (width - pitch * places.length) / 2;
  const cols = Math.min(13, Math.floor((pitch * 0.86 + gap) / cell));
  const block = cols * cell - gap;
  const faceSize = Math.min(block * 0.86, 150);
  const tallest = base - (wide ? 120 : under + 60) - faceSize * 1.5;
  places.forEach((a, i) => {
    const place = places.length - data.agents.indexOf(a);
    const k = stretch(r, 0.2 + place * 0.07, 0.5 + place * 0.07);
    const rows = Math.max(3, Math.round(((a.share / Math.max(lead.share, 1e-9)) * tallest) / cell));
    const up = Math.round(rows * k);
    const x = Math.round(left + pitch * i + (pitch - block) / 2);
    const [light, deep] = gradientOf(a.color);
    if (look.night && up > 0) pen.rect(x - gap, base - up * cell - gap, block + 2 * gap, up * cell + gap, "#090b14");
    const windows = new Map<string, number[]>();
    for (let row = 0; row < up; row++)
      for (let c = 0; c < cols; c++) {
        const q = cellHash(i * 40 + c, row + 11);
        const tone = !look.night
          ? mix(light, deep, q < 0.72 ? 0.3 : 0.12)
          : q < 0.55
            ? mix(light, deep, 0.24)
            : q < 0.8
              ? light
              : q < 0.87
                ? mix(light, WHITE, 0.5)
                : mix(light, deep, 0.5);
        const list = windows.get(tone) ?? [];
        list.push(x + c * cell, base - (row + 1) * cell, cell - gap, cell - gap);
        windows.set(tone, list);
      }
    for (const [tone, rects] of windows) pen.rects(rects, tone);
    pen.group({ alpha: Math.min(1, k * 3) }, () =>
      face(pen, a, x + block / 2 - faceSize / 2, base - up * cell - gap - faceSize, faceSize, {
        crown: a === lead,
        happy: a === lead,
      }),
    );
    const middle = x + block / 2;
    pen.text(
      words.percent(a.share),
      middle,
      base + (wide ? 54 : 70),
      sans(s, wide ? 38 : 50, 700, { align: "center" }),
    );
    const [name, style] = fitted(
      pen,
      nameOf(s, a),
      pitch - 12,
      sans(s, wide ? 28 : 34, 400, { align: "center", alpha: 0.84 }),
    );
    pen.text(name, middle, base + (wide ? 92 : 116), style);
  });
  horizon(s, base, color);
  brand(s, side, wide ? h - 76 : h - (story ? 250 : 52), wide ? 32 : 36);
}

/** The answers given from midnight to 7: a building an hour, a window an answer. */
function night(s: Scene) {
  const { pen, w, h, wide, story, side, top, data, r } = s;
  const { words } = data;
  const color = POSTER_COLORS.night;
  const base = wide ? h - 150 : story ? h - 520 : h - 236;
  nightSky(pen, w, h, {
    color,
    px: 4,
    horizon: (base / h) * 1.12,
    glow: 0.7,
    stars: 0.005,
    quiet: [{ x: 0, y: 0, w: wide ? 860 : w, h: wide ? 520 : story ? top + 610 : 660 }],
  });
  paintMoon(pen, w - side - (wide ? 90 : 84), wide ? 170 : story ? top + 80 : 190, wide ? 88 : 96, 6);
  const room = wide ? 640 : w - 2 * side;
  // The moon's own side stays free.
  const most = wide ? 640 : room - 220;
  const [head, headStyle] = fitted(pen, heading(s), wide ? 860 : most, sans(s, wide ? 32 : 38, 600, { alpha: 0.82 }));
  pen.text(head, side, top, headStyle);
  const answers = data.night.reduce((sum, n) => sum + n, 0);
  const number: PenText = { font: "dot", weight: 900, size: wide ? 210 : 300, color: s.ink };
  const wanted = pen.measure(words.number(answers), number);
  if (wanted > most) number.size = Math.floor((number.size * most) / wanted);
  number.track = -number.size * 0.03;
  const y = top + number.size * 0.86;
  dotNumber(pen, words.number(Math.round(answers * easeOut(r * 1.6))), side - number.size * 0.05, y, number);
  const size = wide ? 54 : 72;
  const title = sans(s, size, 700, { track: -size * 0.015 });
  linesOf(pen, words.night, room, title).forEach((line, i) => {
    pen.text(line, side, y + size * 1.28 + i * size * 1.08, title);
  });

  const towers = data.night.map((total, hour): Tower => {
    const parts = data.agents.map((a) => ({ color: gradientOf(a.color), value: a.night[hour] ?? 0 }));
    const rest = total - parts.reduce((sum, p) => sum + p.value, 0);
    return { total, parts: [...parts, { color: OTHERS_NIGHT, value: Math.max(0, rest) }] };
  });
  const cell = wide ? 22 : 24;
  const x = wide ? 760 : side - 10;
  const box = { x, y: base - cell * 20, w: w - side + 10 - x, h: cell * 20 };
  const plan = planCity(box, towers, cell, 0.84, 1);
  paintCity(pen, plan, towers, r, false);
  const best = [...data.agents].sort((a, b) => sumOf(b.night) - sumOf(a.night))[0];
  const shown = stretch(r, 0.6, 0.8);
  if (best && shown > 0 && sumOf(best.night) > 0) {
    // On the lowest roof between two others, where it has its own piece of sky.
    const inner = data.night.map((n, i) => ({ n, i })).slice(1, -1);
    const seat = inner.reduce((low, x) => (x.n < low.n ? x : low), inner[0] ?? { n: 0, i: 0 });
    const size = wide ? 92 : 100;
    pen.group({ alpha: shown }, () =>
      face(pen, best, towerLeft(plan, seat.i) + plan.width / 2 - size / 2, towerTop(plan, seat.n) - size + 2, size),
    );
  }
  paintWater(pen, { x: 0, y: base, w, h: h - base }, color, 0.4, "rgba(5,6,14,0.5)");
  horizon({ ...s, look: { ...s.look, night: true } }, base, color, 0.3);
  words.hours.forEach((hour, i) => {
    const style = sans(s, wide ? 28 : 34, 600, { align: "center", alpha: 0.86 });
    const [label, at] = fitted(pen, hour, plan.pitch - 8, style);
    pen.text(label, towerLeft(plan, i) + plan.width / 2, base + (wide ? 44 : 54), at);
  });
  brand(s, side, wide ? h - 64 : h - (story ? 250 : 74), wide ? 32 : 36);
}
const sumOf = (list: readonly number[]) => list.reduce((sum, n) => sum + n, 0);

/** The receipt's own width, margin and rows, before it is scaled to the picture. */
const PAPER_W = 600;
const PAPER_PAD = 48;
const BARCODE = 124;

/** The period's bill: a line an agent, its days as the bars at the foot. */
function receipt(s: Scene) {
  const { pen, w, h, wide, story, top, data, look, r } = s;
  const { words } = data;
  const [light, deep] = gradientOf(POSTER_COLORS.receipt);
  if (look.night) receiptGround(pen, w, h, mix(deep, "#000000", 0.12), mix(deep, light, 0.42));
  else receiptGround(pen, w, h, "#ebe8e0", "#f3f1eb");

  const rest = data.rest && data.rest.tokens / Math.max(1, data.tokens) >= 0.005 ? data.rest : null;
  const cost = look.cost ? words.cost : null;
  const facts = 2 + (sumOf(data.night) > 0 ? 1 : 0) + (cost ? 1 : 0);
  const height = 240 + (data.agents.length + (rest ? 1 : 0)) * 44 + 80 + facts * 40 - 12 + 74 + 34 + 34 + BARCODE + 70;
  const scale = Math.min(wide ? 0.84 : story ? 1.3 : 1.2, (h - (wide ? 64 : story ? top + 310 : 150)) / height);
  const pw = PAPER_W * scale;
  const ph = height * scale;
  const x = wide ? w - pw - 150 : (w - pw) / 2;
  const y = wide ? (h - ph) / 2 : story ? Math.max(top - 40, (h - 200 - ph) / 2) : (h - ph) / 2 - 36;
  if (wide) {
    const [head, headStyle] = fitted(pen, heading(s), 700, sans(s, 32, 600, { alpha: 0.85 }));
    pen.text(head, s.side, s.top, headStyle);
    const title = sans(s, 76, 700, { track: -1.4 });
    linesOf(pen, words.receipt.bill, 640, title).forEach((line, i) => {
      pen.text(line, s.side, 330 + i * 82, title);
    });
    brand(s, s.side, h - 76, 32);
  } else brand(s, w / 2, h - (story ? 250 : 48), 36, "center");

  const out = stretch(r, 0, 0.75);
  pen.group({ clip: { x: 0, y: y - 24, w, h: ph * out + 48 } }, () =>
    pen.group({ x, y: y - (1 - out) * 60, scale }, () => {
      const paper = paperEdge(height);
      pen.group({ x: 10, y: 12, alpha: look.night ? 0.28 : 0.1 }, () => pen.shape(paper, "#04060f"));
      pen.shape(paper, "#fbfaf6");
      paperWords(s, height, rest, cost);
    }),
  );
}

/** The paper, torn in whole steps at its head and foot. */
function paperEdge(height: number) {
  const tooth = 12;
  const teeth = Math.round(PAPER_W / (tooth * 2));
  const q = PAPER_W / teeth / 4;
  const out = [0, tooth];
  for (let i = 0; i < teeth; i++) {
    const x = i * 4 * q;
    out.push(x + q, tooth, x + q, 0, x + 3 * q, 0, x + 3 * q, tooth);
  }
  out.push(PAPER_W, tooth, PAPER_W, height);
  for (let i = teeth - 1; i >= 0; i--) {
    const x = i * 4 * q;
    out.push(x + 3 * q, height, x + 3 * q, height - tooth, x + q, height - tooth, x + q, height);
  }
  out.push(0, height);
  return out;
}

function paperWords(s: Scene, height: number, rest: PosterData["rest"], cost: string | null) {
  const { pen, data } = s;
  const { words } = data;
  const soft = "#5f5c55";
  const right = PAPER_W - PAPER_PAD;
  const middle = PAPER_W / 2;
  const answers = 398;
  const mono = (text: string, x: number, y: number, more: Partial<PenText> = {}, max = PAPER_W) => {
    const [line, style] = fitted(pen, text, max, { font: "mono", weight: 500, size: 24, color: INK, ...more });
    pen.text(line, x, y, style);
  };
  const rule = (y: number) => {
    const dots: number[] = [];
    for (let x = PAPER_PAD; x < right - 2; x += 12) dots.push(x, y, 6, 3);
    pen.rects(dots, "#b9b5aa");
  };
  let y = 84;
  const [title, titleStyle] = fitted(pen, words.receipt.title, 480, {
    font: "dot",
    weight: 900,
    size: 78,
    color: INK,
    align: "center",
    track: 4,
  });
  pen.text(title, middle, y + 18, titleStyle);
  y += 62;
  mono(heading(s), middle, y, { size: 23, align: "center", color: soft }, right - PAPER_PAD);
  y += 36;
  rule(y);
  y += 46;
  const small = { size: 20, color: soft };
  mono(words.receipt.agent, PAPER_PAD, y, small, 200);
  mono(words.receipt.responses, answers, y, { ...small, align: "right" }, 140);
  mono(words.receipt.tokens, right, y, { ...small, align: "right" }, 140);
  y += 12;
  const row = (name: string, responses: number | undefined, tokens: number) => {
    mono(name, PAPER_PAD + 46, y, { size: 25 }, 190);
    if (responses !== undefined) mono(words.number(responses), answers, y, { size: 25, align: "right" }, 100);
    mono(words.tokens(tokens), right, y, { size: 25, align: "right" }, 140);
  };
  for (const a of data.agents) {
    y += 44;
    face(pen, { ...a, accessory: "none" }, PAPER_PAD, y - 27, 32);
    row(nameOf(s, a), a.responses, a.tokens);
  }
  if (rest) {
    y += 44;
    row(words.others, rest.responses, rest.tokens);
  }
  y += 34;
  rule(y);
  y += 46;
  const fact = (name: string, value: string) => {
    mono(name, PAPER_PAD, y, {}, 300);
    mono(value, right, y, { align: "right" }, 200);
    y += 40;
  };
  fact(words.record, words.recordDay);
  if (sumOf(data.night) > 0) fact(words.receipt.night, words.number(sumOf(data.night)));
  if (cost) fact(words.receipt.cost, cost);
  fact(words.receipt.sleep, words.number(0));
  y -= 12;
  rule(y);
  y += 74;
  mono(words.receipt.total, PAPER_PAD, y, { size: 34, weight: 700 }, 180);
  const [total, totalStyle] = fitted(
    pen,
    words.tokens(data.tokens),
    310,
    { font: "dot", weight: 900, size: 76, color: INK, align: "right" },
    0.5,
  );
  dotNumber(pen, total, right, y + 6, totalStyle);
  y += 34;
  rule(y);
  y += 34;
  // The bars at the foot are the days: each as wide as its use.
  const used = data.days.filter((d) => d > 0);
  const gap = Math.max(...used, 1) * 0.15;
  const all = sumOf(used) + gap * Math.max(0, used.length - 1);
  let x = PAPER_PAD;
  const bars: number[] = [];
  for (const day of used) {
    const width = (day / all) * (right - PAPER_PAD);
    bars.push(x, y, Math.max(1.5, width), BARCODE);
    x += width + (gap / all) * (right - PAPER_PAD);
  }
  pen.rects(bars, INK);
  mono(words.receipt.thanks, middle, height - 36, { size: 22, align: "center", color: soft }, right - PAPER_PAD);
}

const DRAW: Record<PosterId, (s: Scene) => void> = { city, team, night, receipt };

/** One picture, whole, in its own pixels: the pen scales it to where it shows. */
export function drawPoster(pen: Pen, id: PosterId, format: PosterFormat, data: PosterData, look: PosterLook) {
  const { w, h } = POSTER_SIZES[format];
  const wide = format === "wide";
  const story = format === "story" || format === "tall";
  const dark = look.night || id === "night";
  DRAW[id]({
    pen,
    w,
    h,
    wide,
    story,
    screen: format === "tall",
    side: wide ? 72 : 76,
    top: wide ? 96 : format === "tall" ? 336 : story ? 250 : 116,
    ink: dark ? WHITE : INK,
    data,
    look: { ...look, night: dark },
    r: look.reveal ?? 1,
  });
}
