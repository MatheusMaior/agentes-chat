/**
 * The agent's start page (`../../start-page.ts`): its own sky, its face as the apps draw it, what it says and the time.
 * The page carries `start.js.txt`, this file bundled with the agent engine: `bun run sync:start-page` writes it, and
 * the start page's test fails while it is behind.
 */
import {
  contrastOf,
  DEFAULT_SKY,
  drawAccessory,
  drawAgent,
  gradientOf,
  hexToHsv,
  mixHex,
  rgbOf,
} from "@agenteschat/ui/agent/engine";
import { cityOf } from "@agenteschat/ui/timezones";

const el = (id) => document.getElementById(id);
const WHITE = "#ffffff";
const NAVY = "#070c1e";
/** The desktop's wallpaper right under the page (desktop-look.ts): the clouds end in it, so the page has no bottom edge. */
const FLOOR = "#cfe6ff";
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
const threshold = (x, y) => BAYER[((y & 3) << 2) | (x & 3)];
/** "#rrggbb" as a canvas pixel. */
const px = (hex) => {
  const [r, g, b] = rgbOf(hex);
  return ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
};
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const smooth = (v) => {
  const k = clamp(v);
  return k * k * (3 - 2 * k);
};

let data = {};
try {
  data = JSON.parse(el("data").textContent) || {};
} catch {}
const look = data.look || {};
/** The sky takes the agent's color. A grey agent gets the blue sky: a grey one reads as overcast. */
const own = gradientOf(look.color);
const [top, deep] = hexToHsv(own[1])[1] < 0.2 ? DEFAULT_SKY : own;

const phaseOf = (h) => (h >= 5 && h < 9 ? "morning" : h >= 9 && h < 17 ? "day" : h >= 17 && h < 19 ? "dusk" : "night");

/** The sky from its top to the horizon, which of its tones is behind the words (`calm`), the sun or moon, the clouds. */
const PALETTES = {
  morning: () => ({
    sky: [
      mixHex(top, WHITE, 0.15),
      mixHex(top, WHITE, 0.4),
      mixHex(top, WHITE, 0.62),
      mixHex("#ffe6cf", top, 0.12),
      "#fff0d9",
    ],
    calm: 2,
    disc: ["#fffaf0", "#ffe3a6"],
    light: "#fffaf2",
    clouds: [mixHex(top, WHITE, 0.7), mixHex(top, WHITE, 0.84), mixHex(FLOOR, WHITE, 0.5)],
  }),
  day: () => ({
    sky: [mixHex(deep, top, 0.55), top, mixHex(top, WHITE, 0.28), mixHex(top, WHITE, 0.52), mixHex(top, WHITE, 0.74)],
    calm: 3,
    disc: ["#fff9e0", "#ffedb0"],
    light: WHITE,
    clouds: [mixHex(top, WHITE, 0.66), mixHex(top, WHITE, 0.8), mixHex(FLOOR, WHITE, 0.45)],
  }),
  dusk: () => ({
    sky: [
      mixHex(deep, NAVY, 0.6),
      mixHex(deep, "#2a1650", 0.45),
      mixHex(deep, "#c2477e", 0.5),
      mixHex("#f47f6b", top, 0.2),
      "#ffb27d",
    ],
    calm: 1,
    disc: ["#fff0c4", "#ffc27a"],
    light: "#fff0e2",
    clouds: [mixHex("#f2917f", top, 0.3), mixHex("#f7bfc4", top, 0.15), "#e8dcf5"],
  }),
  night: () => ({
    sky: [
      mixHex(NAVY, deep, 0.1),
      mixHex(NAVY, deep, 0.24),
      mixHex(NAVY, deep, 0.4),
      mixHex(NAVY, deep, 0.58),
      mixHex(mixHex(NAVY, deep, 0.75), top, 0.25),
    ],
    calm: 1,
    disc: ["#fdfaf0", "#e3e8f3"],
    light: "#f4faff",
    clouds: [mixHex(mixHex(deep, top, 0.35), NAVY, 0.15), mixHex(top, FLOOR, 0.45), mixHex(FLOOR, WHITE, 0.4)],
  }),
};

/** [x, y, radius] in the moon's radii. */
const CRATERS = [
  [-0.62, -0.3, 0.13],
  [-0.42, -0.62, 0.08],
  [0.66, 0.02, 0.15],
  [0.5, -0.6, 0.11],
  [0.2, -0.84, 0.06],
  [-0.78, 0.12, 0.07],
];

/**
 * The cloud the agent sits on, in its sides from its middle and its foot: [x, rise, radius] of each puff. The two over
 * the body stay under a scarf, and none covers the cut corner (bottom left), which makes the shape an agent's.
 */
const SEAT = [
  [-1.1, 0.01, 0.2],
  [-0.8, 0.1, 0.2],
  [-0.36, -0.005, 0.5],
  [0.24, 0.05, 0.3],
  [0.46, 0.062, 0.24],
  [0.76, 0.12, 0.23],
  [1.12, 0.03, 0.24],
];
/** Within this of the agent's middle, only its seat's puffs. */
const SEATED = 0.62;

/** Numbers from the agent's name: its clouds are always the same, and no other agent's. */
function seeded(text) {
  let a = 7;
  for (const c of text) a = (Math.imul(a, 31) + c.codePointAt(0)) | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

let drawn = "";
/** Two still canvases, behind the agent and in front of its foot: drawn again only at a new time of day or size. */
function drawSky(now) {
  const phase = phaseOf(now.getHours());
  const key = [innerWidth, innerHeight, phase].join();
  if (key === drawn) return;
  drawn = key;
  // Screen pixels per sky pixel.
  const P = Math.max(innerWidth, innerHeight) >= 900 ? 4 : 3;
  const w = Math.ceil(innerWidth / P);
  const h = Math.ceil(innerHeight / P);
  const rand = seeded(data.name || "");
  const { sky, calm, disc, light, clouds } = PALETTES[phase]();
  const bright = phase === "day" || phase === "morning";
  const ink = contrastOf(sky[calm], WHITE) >= 4.5 ? WHITE : mixHex(deep, "#04060c", 0.78);
  el("scene").style.setProperty("--ink", ink);

  const layer = (id) => {
    const c = el(id);
    c.width = w;
    c.height = h;
    c.style.width = `${w * P}px`;
    c.style.height = `${h * P}px`;
    const ctx = c.getContext("2d");
    const img = ctx.createImageData(w, h);
    return { buf: new Uint32Array(img.data.buffer), show: () => ctx.putImageData(img, 0, 0) };
  };
  const back = layer("sky");
  const front = layer("front");
  const box = (id) => {
    const r = el(id).getBoundingClientRect();
    return [r.left / P, r.top / P, r.right / P, r.bottom / P];
  };
  // The agent: its side, its middle and its foot.
  const a = box("agent");
  const s = (a[2] - a[0]) / 1.4;
  const ax = Math.round((a[0] + a[2]) / 2);
  const foot = Math.round(a[3] - s * 0.2);
  // The words' box, and how many screen pixels a point is from it.
  const words = ["name", "says", "now"].map(box);
  const t = [0, 1, 2, 3].map((i) => (i < 2 ? Math.min : Math.max)(...words.map((b) => b[i])));
  const away = (x, y) => P * Math.max(t[0] - x, x - t[2], t[1] - y, y - t[3]);
  // Tones stay flat for most of their band and dither only where two meet.
  const pick = (list, f, x, y) => {
    const c = clamp(f, 0, list.length - 1);
    const lo = Math.floor(c);
    const k = clamp((c - lo - 0.5) * 1.9 + 0.5);
    return list[k > threshold(x, y) ? Math.min(lo + 1, list.length - 1) : lo];
  };

  // The sky's deep end is above the words, one flat tone behind them, the horizon's light under them. Away from the
  // words (a wide page's agent) both come closer.
  const tones = sky.map(px);
  const wide = w > h;
  const shift = rand() * 6;
  for (let x = 0; x < w; x++) {
    const u = x / h;
    const open = wide ? smooth((t[0] - x) / (w * 0.3)) : 0;
    const wave = 0.022 * Math.sin(u * 3.1 + shift) + 0.012 * Math.sin(u * 7.3 + shift * 2);
    const high = h * (0.07 + wave + open * 0.2);
    const low = h * Math.max(0, wave) + t[3] + (foot * 0.42 - t[3]) * open;
    for (let y = 0; y < h; y++) {
      const f = y < high ? calm * (y / high) ** 0.8 : calm + (4.3 - calm) * clamp((y - low) / (foot * 1.02 - low));
      back.buf[y * w + x] = pick(tones, f, x, y);
    }
  }

  const R = Math.round(s * 0.84) + 0.4;
  const cy = Math.round(foot - s * 0.62);
  if (phase === "night") {
    const star = [px(mixHex(sky[4], WHITE, 0.45)), px("#f4faff")];
    for (let i = 0; i < (w * h) / 620; i++) {
      const x = 2 + Math.floor(rand() * (w - 4));
      const y = 2 + Math.floor(rand() * foot * 0.86);
      const big = rand() < 0.1;
      const lit = big || rand() < 0.35;
      if (away(x, y) < 24 || Math.hypot(x - ax, y - cy) < R + 5) continue;
      back.buf[y * w + x] = star[lit ? 1 : 0];
      if (big) for (const d of [1, -1, w, -w]) back.buf[y * w + x + d] = star[0];
    }
  }

  // The sun or the moon is right behind the agent, so it stands out whatever its color.
  const toneOf = (y) => clamp(Math.round((y / foot) * 4.1), 0, 4);
  const glow = sky.map((c) => px(phase === "day" ? mixHex(c, light, 0.6) : mixHex(c, disc[1], 0.3)));
  const discTones = disc.map(px);
  const crater = px("#d3dbec");
  const reach = R * 1.3;
  for (let y = Math.max(0, Math.floor(cy - reach)); y < Math.min(h, cy + reach); y++)
    for (let x = Math.max(0, Math.floor(ax - reach)); x < Math.min(w, ax + reach); x++) {
      const dx = (x + 0.5 - ax) / R;
      const dy = (y + 0.5 - cy) / R;
      const d = Math.hypot(dx, dy);
      if (d <= 1) {
        const hole = phase === "night" && CRATERS.some(([ox, oy, r]) => Math.hypot(dx - ox, dy - oy) < r);
        back.buf[y * w + x] = hole ? crater : pick(discTones, (dy + 0.75) * 0.75, x, y);
      } else if ((1.28 - d) * 1.7 * clamp((away(x, y) - 16) / 48) > threshold(x, y))
        back.buf[y * w + x] = glow[toneOf(y)];
    }

  /** Puffs side by side from `from` to `to`, light on their crests and darker inside. `seat`: the crest of its own at an x. */
  const bank = (buf, from, to, base, size, list, depth, { flat = false, seat } = {}) => {
    const puffs = [];
    for (let x = from; x < to; ) {
      const edge = flat ? Math.sin(clamp((x - from) / (to - from)) * Math.PI) : 1;
      let r = size * (0.55 + 0.6 * rand()) * (0.35 + 0.65 * edge);
      if (flat) r = Math.max(1.5, Math.min(r, (to - x) * 0.5));
      puffs.push([x + r * 0.6, base - (flat ? r * 0.15 : size * 0.4 * rand()), r]);
      x += r * 1.15;
    }
    for (let x = Math.max(0, Math.floor(from - size)); x < Math.min(w, to + size); x++) {
      let crest = seat ? seat(x + 0.5) : Infinity;
      if (!flat) crest = Math.min(crest, base + size * 0.2);
      if (!seat || Math.abs(x + 0.5 - ax) > SEATED * s)
        for (const [cx, py, r] of puffs) {
          const dx = x + 0.5 - cx;
          if (Math.abs(dx) < r) crest = Math.min(crest, py - Math.sqrt(r * r - dx * dx));
        }
      if (crest === Infinity) continue;
      for (let y = Math.max(0, Math.round(crest)); y < (flat ? Math.min(h, base) : h); y++)
        buf[y * w + x] = pick(list, ((y - crest) / depth) * (list.length - 1), x, y);
    }
  };
  const size = Math.min(w, h) * 0.1;
  // A few far clouds in the open sky, never under the words.
  const far = bright ? light : mixHex(top, light, 0.25);
  const spots = wide
    ? [
        [0.43, 0.12, 0.11],
        [0.09, 0.2, 0.15],
      ]
    : [
        [0.9, 0.5, 0.26],
        [0.04, 0.56, 0.2],
      ];
  for (const [u, v, len] of spots) {
    const x = (u + (rand() - 0.5) * 0.05) * w;
    const half = (len * w) / 2;
    const y = Math.round((v + rand() * 0.04) * h);
    if ([x - half, x, x + half].some((at) => away(at, y) < size * 0.5 * P)) continue;
    const tone = sky[toneOf(y)];
    const list = [mixHex(tone, far, bright ? 0.8 : 0.34), mixHex(tone, far, bright ? 0.5 : 0.2)].map(px);
    bank(back.buf, x - half, x + half, y, size * 0.5, list, size * 0.75, { flat: true });
  }
  const [c1, c2, c3] = clouds;
  const lit = (c, rim, next) => [mixHex(c, light, rim), c, next].map(px);
  bank(back.buf, -size, w + size, foot - size * 0.02, size, lit(c1, 0.35, mixHex(c1, c2, 0.4)), size * 1.5);
  bank(back.buf, -size, w + size, foot + size * 0.6, size * 0.95, lit(c2, 0.5, mixHex(c2, c3, 0.4)), size * 1.4);
  const seat = (x) => {
    const u = (x - ax) / s;
    const tops = SEAT.map(([c, rise, r]) =>
      Math.abs(u - c) < r ? r - rise - Math.sqrt(r * r - (u - c) ** 2) : Infinity,
    );
    return foot + s * Math.min(...tops);
  };
  bank(front.buf, -size, w + size, foot + size * 1.3, size * 0.9, lit(c3, 0.9, FLOOR), size * 1.3, { seat });
  back.show();
  front.show();
}

/** The avatar as the apps draw it, turned a little toward what it says. */
function drawFace(blink = false) {
  const c = el("agent");
  const r = c.getBoundingClientRect();
  const k = Math.max(2, devicePixelRatio || 1);
  c.width = r.width * k;
  c.height = r.height * k;
  const s = c.width / 1.4;
  drawAgent(c.getContext("2d"), s * 0.2, s * 0.6, s, {
    color: look.color,
    eyes: look.eyes,
    cells: 26,
    overlap: 1.5,
    pose: { turn: [0.3, 0], blink },
    after: (ctx, side, frame) => drawAccessory(ctx, side, look.accessory, frame),
  });
}

/** A long name takes smaller type, never an ellipsis, and breaks inside a word only at the smallest. */
function fitName() {
  const h1 = el("name");
  const steps = [
    [1, 1],
    [0.8, 2],
    [0.66, 2],
    [0.54, 2],
    [0.46, 3],
    [0.38, 4],
  ];
  h1.style.overflowWrap = "normal";
  const fits = steps.some(([fit, lines]) => {
    h1.style.setProperty("--fit", fit);
    const tall = h1.offsetHeight / Number.parseFloat(getComputedStyle(h1).fontSize);
    return (
      tall < lines + 0.2 && h1.scrollWidth <= h1.offsetWidth && h1.getBoundingClientRect().top >= innerHeight * 0.06
    );
  });
  if (!fits) h1.style.overflowWrap = "";
}

/** The bubble hugs its lines, which `text-wrap: balance` leaves shorter than their box. */
function fitBubble() {
  const says = el("says");
  says.style.width = "";
  const widths = ["hello", "ask"].map((id) => {
    const text = document.createRange();
    text.selectNodeContents(el(id));
    return text.getBoundingClientRect().width;
  });
  const side = Number.parseFloat(getComputedStyle(says).paddingLeft);
  says.style.width = `${Math.ceil(Math.max(...widths)) + 1 + side * 2}px`;
}

function draw() {
  const words = data.words || {};
  const locale = data.locale || "en";
  const now = new Date();
  const part = (options) => new Intl.DateTimeFormat(locale, options);
  document.documentElement.lang = locale;
  if (words.title) document.title = words.title;
  el("name").textContent = data.name || "";
  el("hello").textContent = words.hello || "";
  el("ask").textContent = words.ask || "";
  // The dotted font has no AM and PM but English's.
  const hours = locale === "en" ? { hour: "numeric", hourCycle: "h12" } : { hour: "2-digit", hourCycle: "h23" };
  // Its colon is two crosses that read as a double dagger: the page draws its own (an empty <i>).
  el("clock").replaceChildren(
    ...part({ ...hours, minute: "2-digit" })
      .formatToParts(now)
      .map((p) => (p.type === "literal" && p.value.trim() ? document.createElement("i") : p.value)),
  );
  const zone = part().resolvedOptions().timeZone || "UTC";
  // "Etc/GMT+3" is three hours behind: such a zone shows its offset, never its name.
  const city = /^(?!Etc\/).+\//.test(zone)
    ? cityOf(zone)
    : part({ timeZoneName: "shortOffset" })
        .formatToParts(now)
        .find((p) => p.type === "timeZoneName")?.value;
  el("date").textContent = `${part({ weekday: "long", month: "long", day: "numeric" }).format(now)} · ${city || "UTC"}`;
  fitBubble();
  fitName();
  drawSky(now);
  drawFace();
}

const still = matchMedia("(prefers-reduced-motion: reduce)");
let next;
let shown;
/**
 * The page is still between minutes: at each one the clock moves and the agent blinks once. It looks at the time twice
 * a minute, so a computer back from sleep is not long in last night's sky. A hidden tab has no timer.
 */
function tick() {
  const minute = Math.floor(Date.now() / 60000);
  if (minute !== shown) {
    shown = minute;
    draw();
    if (!still.matches) {
      setTimeout(() => drawFace(true), 400);
      setTimeout(() => drawFace(), 530);
    }
  }
  if (!document.hidden) next = setTimeout(tick, 30000 - (Date.now() % 30000));
}
addEventListener("resize", draw);
// A hidden tab does nothing. Coming back, it is drawn for the time it is now.
document.addEventListener("visibilitychange", () => {
  if (document.hidden) clearTimeout(next);
  else tick();
});
// The fonts are in the page but load on first use: the words are measured in them, not in a fallback.
Promise.allSettled([...document.fonts].map((f) => f.load())).then(tick);
