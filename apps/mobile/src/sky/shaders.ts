/**
 * The dither drawings as SkSL runtime shaders: one pass per screen pixel, the same steps as the web's
 * dither loop (see ./math.ts, which mirrors these functions and is tested against that loop).
 *
 * Uniforms shared by all: `size` (points), `px` (points per cell), `t` (seconds), `last` (index of the
 * last tone), `pal[8]` (tones, padded), `fade` (from this height, as a share, the drawing fades out to
 * the bottom like the web's mask; 2 = no fade), `fadeTop` (down to this height, as a share, the drawing comes in
 * from nothing in the dither's own steps, so a band laid mid-screen never starts on a hard line; 0 = none),
 * `fadeLeft` (from nothing at its first width share to whole at its second, in the same steps, so words on the left
 * stand on what is under the drawing; (0, 0) = none), `clear` (1 = the first tone is see-through, for a drawing over
 * glass). Arrays are only read with loop indices (SkSL rule).
 */
export type DitherKind =
  | "sky"
  | "team"
  | "computer"
  | "fuse"
  | "bar"
  | "track"
  | "sweep"
  | "pill"
  | "horizon"
  | "workspace"
  | "forming"
  | "card"
  | "ask"
  | "ripples";

const PRELUDE = `
uniform float2 size;
uniform float px;
uniform float t;
uniform float last;
uniform float fade;
uniform float fadeTop;
uniform float2 fadeLeft;
uniform float clear;
uniform float4 pal[8];

float hash2(float a, float b) {
  return fract(sin(a * 127.1 + b * 311.7) * 43758.5453);
}

float b2(float a, float b) {
  return a < 0.5 ? (b < 0.5 ? 0.0 : 3.0) : (b < 0.5 ? 2.0 : 1.0);
}

float bayer(float x, float y) {
  float x0 = mod(x, 2.0);
  float y0 = mod(y, 2.0);
  float x1 = mod(floor(x / 2.0), 2.0);
  float y1 = mod(floor(y / 2.0), 2.0);
  return (4.0 * b2(x0, y0) + b2(x1, y1) + 0.5) / 16.0;
}

float4 tone(float idx) {
  float4 c = pal[0];
  for (int i = 1; i < 8; i++) {
    if (abs(float(i) - idx) < 0.5) c = pal[i];
  }
  return c;
}
`;

const MAIN = `
half4 main(float2 pos) {
  float x = floor(pos.x / px);
  float y = floor(pos.y / px);
  float w = max(2.0, ceil(size.x / px));
  float h = max(2.0, ceil(size.y / px));
  float u = x / w;
  float v = y / h;
  float f = clamp(field(u, v, x, y), 0.0, 1.0);
  float s = f * last;
  float b = floor(s);
  float idx = (s - b > bayer(x, y)) ? b + 1.0 : b;
  if (clear > 0.5 && idx < 0.5) return half4(0.0);
  float4 c = tone(min(idx, last));
  float yy = pos.y / size.y;
  if (fadeTop > 0.0 && yy < fadeTop && (yy / fadeTop) * (yy / fadeTop) < bayer(x, y)) return half4(0.0);
  float xx = pos.x / size.x;
  if (fadeLeft.y > 0.0 && xx < fadeLeft.y) {
    float r = clamp((xx - fadeLeft.x) / max(0.001, fadeLeft.y - fadeLeft.x), 0.0, 1.0);
    if (r * r < bayer(x, y)) return half4(0.0);
  }
  float a = yy < fade ? 1.0 : clamp(1.0 - (yy - fade) / max(0.001, 1.0 - fade), 0.0, 1.0);
  return half4(c.rgb * a, a);
}
`;

/**
 * Drawings that put something over their field (the workspace sky's clouds and stars): `overlay` gives 0 (the
 * field shows), 1 (tone 6) or 2 (tone 7); the field's own tones end at `top`, not at the last one.
 */
const MAIN_OVERLAY = `
half4 main(float2 pos) {
  float x = floor(pos.x / px);
  float y = floor(pos.y / px);
  float w = max(2.0, ceil(size.x / px));
  float h = max(2.0, ceil(size.y / px));
  float u = x / w;
  float v = y / h;
  float f = clamp(field(u, v, x, y), 0.0, 1.0);
  float s = f * top;
  float b = floor(s);
  float idx = min((s - b > bayer(x, y)) ? b + 1.0 : b, top);
  float o = overlay(x, y, w, h);
  if (o > 0.5) idx = o > 1.5 ? 7.0 : 6.0;
  if (clear > 0.5 && idx < 0.5) return half4(0.0);
  float4 c = tone(idx);
  float yy = pos.y / size.y;
  if (fadeTop > 0.0 && yy < fadeTop && (yy / fadeTop) * (yy / fadeTop) < bayer(x, y)) return half4(0.0);
  float xx = pos.x / size.x;
  if (fadeLeft.y > 0.0 && xx < fadeLeft.y) {
    float r = clamp((xx - fadeLeft.x) / max(0.001, fadeLeft.y - fadeLeft.x), 0.0, 1.0);
    if (r * r < bayer(x, y)) return half4(0.0);
  }
  float a = yy < fade ? 1.0 : clamp(1.0 - (yy - fade) / max(0.001, 1.0 - fade), 0.0, 1.0);
  return half4(c.rgb * a, a);
}
`;

/** Kinds drawn with `MAIN_OVERLAY`. */
const OVERLAID: ReadonlySet<DitherKind> = new Set(["workspace", "ripples"]);

const FIELDS: Record<DitherKind, string> = {
  // The workspace's sky (@agenteschat/ui sky/workspace): `phoneField`, then `cloudAt` (hour 0, the Cloud) or
  // `starAt` (hour 1, a server of one's own) in PHONE_AREA, line by line.
  workspace: `
uniform float hour;
uniform float top;
float smooth01(float a, float b, float x) {
  float e = clamp((x - a) / (b - a), 0.0, 1.0);
  return e * e * (3.0 - 2.0 * e);
}
float field(float u, float v, float x, float y) {
  float down = 1.0 - smooth01(0.25, 1.0, v);
  return down * (0.6 + 0.3 * u) + 0.05 * sin(u * 5.0 + v * 4.0 + t * 0.5);
}
float run(float dx, float a, float b) {
  return (dx >= a && dx < b) ? 1.0 : 0.0;
}
float cloudCell(float i, float dx, float row) {
  if (i < 0.5) {
    if (abs(row) < 0.5) return run(dx, 2.0, 6.0) * 2.0;
    if (abs(row - 1.0) < 0.5) return run(dx, 1.0, 8.0) * 2.0;
    if (abs(row - 2.0) < 0.5) return run(dx, 0.0, 10.0);
    if (abs(row - 3.0) < 0.5) return run(dx, 1.0, 9.0);
    return 0.0;
  }
  if (i < 1.5) {
    if (abs(row) < 0.5) return run(dx, 1.0, 4.0) * 2.0;
    if (abs(row - 1.0) < 0.5) return run(dx, 0.0, 7.0);
    if (abs(row - 2.0) < 0.5) return run(dx, 1.0, 6.0);
    return 0.0;
  }
  if (abs(row) < 0.5) return run(dx, 2.0, 5.0) * 2.0;
  if (abs(row - 1.0) < 0.5) return run(dx, 1.0, 8.0) * 2.0;
  if (abs(row - 2.0) < 0.5) return run(dx, 0.0, 9.0);
  return 0.0;
}
float overlay(float x, float y, float w, float h) {
  float x0 = 0.5;
  float y0 = 0.05;
  float y1 = 0.42;
  if (x < w * x0) return 0.0;
  if (hour < 0.5) {
    float span = w * (1.0 - x0) + 14.0;
    for (int n = 0; n < 3; n++) {
      float i = float(n);
      float cx = floor(w - mod(t * (0.9 + 0.35 * i) + i * span * 0.37, span));
      float cy = floor(h * (y0 + (y1 - y0) * (0.1 + 0.4 * i)));
      float c = cloudCell(i, x - cx, y - cy);
      if (c > 0.5) return c;
    }
    return 0.0;
  }
  if (y < h * y0 || y > h * y1) return 0.0;
  float k = hash2(x, y);
  if (k < 0.975) return 0.0;
  float phase = mod(t * 0.7 + k * 600.0, 6.0);
  if (phase > 5.2) return 0.0;
  return phase < 0.6 ? 1.0 : 2.0;
}
`,
  sky: `
float field(float u, float v, float x, float y) {
  float dx = (u - 0.5) * 1.5;
  float dy = (v - 0.78) * 1.8;
  float f = 0.85 * exp(-(dx * dx + dy * dy) / 0.26);
  f *= 1.0 + 0.06 * sin(t * 0.6 + u * 5.0);
  float k = min(1.0, (1.0 - v) / 0.5);
  f *= k * k * (3.0 - 2.0 * k);
  float hh = hash2(x, y);
  if (f < 0.12 && hh > 0.988 && v < 0.7) f = 0.45 + 0.4 * sin(t * 1.6 + hh * 90.0);
  return f;
}
`,
  // The sign-in's sky (`teamField`): the same glow and stars, the glow's middle at `glow` (a share of the height, where
  // the team stands) and as tall in points whatever the drawing's height, so it stays behind the team as the keyboard
  // moves it; the stars only well above it.
  team: `
uniform float glow;
float field(float u, float v, float x, float y) {
  float dx = (u - 0.5) * 1.5;
  float dy = (v - glow) * size.y / 380.0 * 1.8;
  float f = 0.62 * exp(-(dx * dx + dy * dy) / 0.26);
  f *= 1.0 + 0.06 * sin(t * 0.6 + u * 5.0);
  float hh = hash2(x, y);
  if (f < 0.12 && hh > 0.988 && v < glow - 0.2) f = 0.45 + 0.4 * sin(t * 1.6 + hh * 90.0);
  return f;
}
`,
  // A service's own sky on its page: its color from the top down into the surface by `reach` of the height, a
  // slow wave on its horizon; still (a page, not a scene).
  card: `
uniform float reach;
float field(float u, float v, float x, float y) {
  return 1.0 - v / max(0.05, reach) + 0.05 * sin(u * 6.2832 + 0.8);
}
`,
  // An agent's call tile (@agenteschat/ui sky/ripples `ripplesField` and `ripplesMotes`, line by line): `mode` 0 quiet,
  // 1 listening, 2 speaking, 3 thinking (three motes in tone 7). `work`: 1 while it speaks (rings as strong as `level`),
  // 0 while it doesn't, on its way between the two as the rings fade. Tones 0..`top` are the field's.
  ripples: `
uniform float top;
uniform float mode;
uniform float level;
uniform float work;
float field(float u, float v, float x, float y) {
  float d = length(float2((u - 0.5) * size.x / size.y, v - 0.47));
  float f = 0.3 + 0.35 * max(0.0, 1.0 - d * 1.6) + 0.04 * sin(u * 3.0 + t * 0.4);
  float amp = work * (0.25 + level * 0.9);
  if (amp <= 0.0) return f;
  for (int k = 0; k < 3; k++) {
    float r = fract(t / 0.9 + float(k) / 3.0);
    float e = (d - r * 0.95) / 0.035;
    f += amp * (1.0 - r) * exp(-(e * e));
  }
  return f;
}
float overlay(float x, float y, float w, float h) {
  if (mode < 2.5) return 0.0;
  for (int k = 0; k < 3; k++) {
    float a = (t + 0.6) * 1.4 + float(k) * 2.0943951;
    float mx = floor(w / 2.0 + cos(a) * h * 0.42 + 0.5);
    float my = floor(h * 0.47 + sin(a) * h * 0.3 + 0.5);
    if (x >= mx && x < mx + 2.0 && y >= my && y < my + 2.0) return 2.0;
  }
  return 0.0;
}
`,
  // A request card's top (the web's `CardSky`, the same field): its agent's color from the top, deeper to the right,
  // with no stars (in a card's short band they read as stray specks).
  ask: `
float field(float u, float v, float x, float y) {
  float k = max(0.0, 1.0 - v);
  return k * k * (0.18 + 0.32 * u * u + 0.06 * sin(u * 7.0 + t * 0.5));
}
`,
  // Behind an agent's computer while its screen opens: the web's `ComputerSky`, the same field.
  computer: `
float field(float u, float v, float x, float y) {
  return 0.78 - 0.18 * u - 0.4 * v + 0.06 * sin(u * 5.0 + t * 0.5);
}
`,
  // The launch splash: the sky up to `level` (share of the height from the
  // bottom), a soft wave on its top edge, deepest at the bottom.
  horizon: `
uniform float level;
float field(float u, float v, float x, float y) {
  float edge = v - (1.0 - level) + 0.08 * level * sin(u * 6.0 + t * 1.1);
  float s = clamp(edge / max(0.0001, level), 0.0, 1.0);
  return s * s * (3.0 - 2.0 * s) * 0.97;
}
`,
  fuse: `
uniform float remaining;
float field(float u, float v, float x, float y) {
  float rem = max(0.0, remaining);
  if (u > rem) return mod(floor(u * 140.0), 3.0) < 0.5 ? 0.12 : 0.0;
  float d = rem - u;
  float edge = exp(-(d * d) / 0.0006) * (0.75 + 0.25 * sin(t * 9.0 + u * 40.0));
  return min(1.0, 0.38 + 0.1 * sin(t * 1.4 - u * 18.0) + edge);
}
`,
  bar: `
uniform float value;
float field(float u, float v, float x, float y) {
  if (u > value) return mod(floor(u * 120.0), 3.0) < 0.5 ? 0.12 : 0.0;
  return 0.45 + 0.25 * u;
}
`,
  track: `
uniform float count;
uniform float states[48];
float field(float u, float v, float x, float y) {
  float n = max(1.0, count);
  float k = min(n - 1.0, floor(u * n));
  float loc = u * n - k;
  if (loc > 0.8) return 0.0;
  float st = 0.0;
  for (int i = 0; i < 48; i++) {
    if (abs(float(i) - k) < 0.5) st = states[i];
  }
  if (st > 1.5) return 0.62 + 0.25 * (1.0 - v);
  if (st > 0.5) return 0.3 + 0.32 * (0.5 + 0.5 * sin(t * 4.0 + k));
  bool edge = v < 0.2 || v > 0.8 || loc < 0.12 || loc > 0.68;
  return (edge && mod(x + y, 2.0) < 0.5) ? 0.2 : 0.0;
}
`,
  // A picture forming out of the agent's sky (@agenteschat/ui sky/forming `formingField`, line by line): cells arrive
  // from the bottom-left with noise, deeper at the bottom; whole, it holds, fades and starts again (8 s). Drawn still
  // (t = 0: reduced motion, off screen) it is whole.
  forming: `
float field(float u, float v, float x, float y) {
  float deep = 0.16 + 0.44 * v;
  if (t < 0.001) return deep;
  float p = mod(t, 8.0) / 6.0;
  float d = (u + (1.0 - v)) / 2.0;
  float n = hash2(floor(u * 50.0), floor(v * 50.0)) * 0.16;
  float reveal = clamp((p - d + n) / 0.1, 0.0, 1.0);
  float o = p > 1.12 ? clamp(1.0 - (p - 1.12) / 0.2, 0.0, 1.0) : 1.0;
  return reveal * o * deep;
}
`,
  sweep: `
float field(float u, float v, float x, float y) {
  float c = mod(t * 0.32, 1.6) - 0.3;
  float d = u - c;
  return 0.08 + 0.5 * exp(-(d * d) / 0.035);
}
`,
  // `work` carries the sky at rest (its right end) over to the sweep that crosses the pill, with no cut between.
  pill: `
uniform float work;
float field(float u, float v, float x, float y) {
  float e = max(0.0, (u - 0.55) / 0.45);
  float rest = 0.55 * e * e * (0.8 + 0.2 * sin(v * 5.0 + t * 0.7));
  float p = mod(t * 0.42, 1.6) - 0.3;
  float d = u - p;
  float sweep = min(0.75, 0.32 * u * u * u + 0.5 * exp(-(d * d) / 0.02) * (0.5 + 0.5 * u)) + 0.04 * sin(v * 6.0 + t);
  return mix(rest, sweep, work);
}
`,
};

/** The full SkSL source of one drawing. */
export const shaderSource = (kind: DitherKind) =>
  `${PRELUDE}${FIELDS[kind]}${OVERLAID.has(kind) ? MAIN_OVERLAY : MAIN}`;

/**
 * A drawing's uniforms, helpers and field without its `main`: for a shader that draws the same field on the same
 * palette its own way (the swipe to You's sky, `features/you-sky/shader.ts`).
 */
export const fieldSource = (kind: DitherKind) => `${PRELUDE}${FIELDS[kind]}`;

/**
 * The trackpad's surface: a grid of dots that light up in the agent's color under each finger and along its trail,
 * and a ring that opens where it taps.
 */
export const TRACKPAD_SHADER = `
uniform float2 size;
uniform float gap;
uniform float4 dotTone;
uniform float4 glowTone;
uniform float2 a;
uniform float2 aTail;
uniform float2 b;
uniform float2 bTail;
uniform float on;
uniform float two;
uniform float2 ring;
uniform float ringT;

float spot(float2 p, float2 s, float2 e) {
  float2 d = e - s;
  float len = dot(d, d);
  float k = len < 0.001 ? 0.0 : clamp(dot(p - s, d) / len, 0.0, 1.0);
  return max(0.0, 1.0 - length(p - s - d * k) / 34.0);
}

half4 main(float2 at) {
  float2 c = (floor(at / gap) + 0.5) * gap;
  float2 d = abs(at - c);
  float glow = on * max(spot(c, a, aTail), two * spot(c, b, bTail));
  if (ringT >= 0.0 && ringT < 1.0) {
    float off = abs(length(c - ring) - ringT * 114.0);
    glow = max(glow, max(0.0, 1.0 - off / 12.0) * (1.0 - ringT));
  }
  bool lit = glow > 0.02;
  if (max(d.x, d.y) > (lit ? 1.5 + glow : 1.0)) return half4(0.0);
  float4 tone = lit ? glowTone : dotTone;
  float alpha = lit ? min(1.0, 0.25 + glow) : tone.a;
  return half4(float4(tone.rgb * alpha, alpha));
}
`;
