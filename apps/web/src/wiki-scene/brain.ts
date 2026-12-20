import { hashOf } from "@agenteschat/client/lib/wiki-scene";
import { type Agent, clamp, css, mix, type Node, type Rgb, type Stage, seeded, type View, WHITE } from "./core";

/**
 * Brain: the wiki as a turning brain. Each folder is a region of the cortex, each page a neuron (brighter the more
 * linked), each link a synapse. An agent reading or editing a page lights it, and a pulse in its colour runs out
 * along that page's links. Canvas 2D with additive light, projected by hand: no 3D library to load.
 */
type V3 = [number, number, number];
const HX = 0.5;
const R: V3 = [0.62, 0.8, 1.18];
/** Where each folder sits: four regions a hemisphere, the biggest folders first. */
const REGIONS: { dir: V3; hemi: -1 | 1 }[] = [
  { dir: [-0.35, 0.55, 0.8], hemi: -1 },
  { dir: [0.35, 0.6, 0.75], hemi: 1 },
  { dir: [-0.3, 0.9, -0.3], hemi: -1 },
  { dir: [0.35, 0.25, -0.95], hemi: 1 },
  { dir: [-0.9, -0.35, 0.15], hemi: -1 },
  { dir: [0.9, -0.4, 0.1], hemi: 1 },
  { dir: [-0.45, -0.3, -0.85], hemi: -1 },
  { dir: [0.4, -0.35, 0.85], hemi: 1 },
];
const norm = (v: V3): V3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const onHemi = (hemi: number, d: V3, f: number): V3 => [
  hemi * HX + d[0] * R[0] * f,
  d[1] * R[1] * f * (d[1] < 0 ? 0.82 : 1),
  d[2] * R[2] * f,
];
/** How near and far the camera goes (brain radii from its centre). */
const ORBIT = { min: 1.4, max: 14 };
/** The point the camera turns around stays within this far of the brain's middle, so the brain stays in view. */
const REACH = 1.2;
const START = { theta: 0.75, phi: 1.2, target: [0, 0.02, 0] as V3 };
/** The camera's distance after zooming by `f` (over 1: nearer), kept between ORBIT's bounds. */
export const orbitZoom = (r: number, f: number) => clamp(r / f, ORBIT.min, ORBIT.max);
/** A pan's target kept within REACH of the brain's middle on each axis. */
export const boundTarget = (t: V3): V3 => [
  clamp(t[0], -REACH, REACH),
  clamp(t[1], -REACH, REACH),
  clamp(t[2], -REACH, REACH),
];
/** The shortest signed turn from angle `a` to `b`. */
const turnTo = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
const gauss = (rnd: () => number) => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(2 * Math.PI * rnd());
const dist2 = (a: V3, b: V3) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

interface Link {
  a: Node;
  b: Node;
  ctrl: V3;
  heat: number;
}
interface Pulse {
  l: Link;
  fwd: boolean;
  t: number;
  speed: number;
  col: Rgb;
  hops: number;
}

/** A soft round light, `col` at its heart, for drawing many at once. */
function sprite(col: Rgb, kind: "dust" | "node" | "glow") {
  const size = kind === "glow" ? 128 : 64;
  const c = new OffscreenCanvasOr(size);
  const g = c.ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  if (kind === "node") {
    g.addColorStop(0, css(mix(col, WHITE, 0.65)));
    g.addColorStop(0.18, css(mix(col, WHITE, 0.25)));
    g.addColorStop(0.42, css(col, 0.5));
    g.addColorStop(1, css(col, 0));
  } else {
    g.addColorStop(0, css(col, 1));
    g.addColorStop(kind === "glow" ? 0.35 : 0.3, css(col, kind === "glow" ? 0.35 : 0.45));
    g.addColorStop(1, css(col, 0));
  }
  c.ctx.fillStyle = g;
  c.ctx.fillRect(0, 0, size, size);
  return c.canvas;
}
class OffscreenCanvasOr {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  constructor(size: number) {
    this.canvas = document.createElement("canvas");
    this.canvas.width = this.canvas.height = size;
    this.ctx = this.canvas.getContext("2d") as CanvasRenderingContext2D;
  }
}

export function brain(stage: Stage): View {
  const ctx = stage.ctx;
  const DUST = stage.phone ? 900 : 2400;
  const MAX_LINKS = stage.phone ? 600 : 1800;
  const MAX_PULSES = stage.phone ? 40 : 120;
  const cam = { theta: START.theta, phi: START.phi, r: 5.2, target: START.target };
  const want = { r: 5.2, target: START.target };
  const vel = { t: 0, p: 0 };
  /** Turning back to the start angle (reset), until the person moves it again. */
  let homing = false;
  let lastInput = -1e9;
  let pos = new Map<Node, V3>();
  let size = new Map<Node, number>();
  let links: Link[] = [];
  let byNode = new Map<Node, Link[]>();
  let centres: V3[] = [];
  let dust: { p: V3; sprite: number; size: number; alpha: number; phase: number }[] = [];
  let sprites: HTMLCanvasElement[] = [];
  let nodeSprites: HTMLCanvasElement[] = [];
  let glowSprites: HTMLCanvasElement[] = [];
  const lights = new Map<string, HTMLCanvasElement>();
  /** A neuron's light in any colour, made once. */
  const lightOf = (col: Rgb) => {
    const key = css(col);
    let s = lights.get(key);
    if (!s) {
      s = sprite(col, "node");
      lights.set(key, s);
    }
    return s;
  };
  let homed = false;
  const pulses: Pulse[] = [];
  const homeR = () => 5.2 * Math.max(1, 0.85 / (stage.vw / Math.max(1, stage.vh)));

  function layout() {
    // Pulses run on the old pages' links: a new scene starts without them.
    pulses.length = 0;
    const F = stage.folders;
    centres = F.map((_, fi) => {
      const g = REGIONS[fi % REGIONS.length] as (typeof REGIONS)[number];
      return onHemi(g.hemi, norm(g.dir), 0.72);
    });
    pos = new Map();
    size = new Map();
    for (const n of stage.nodes) {
      const g = REGIONS[n.folder % REGIONS.length] as (typeof REGIONS)[number];
      const c = norm(g.dir);
      const rnd = seeded(hashOf(n.slug));
      const spread = 0.36;
      let d: V3 = n.hub
        ? c
        : norm([c[0] + gauss(rnd) * spread, c[1] + gauss(rnd) * spread, c[2] + gauss(rnd) * spread]);
      if (Math.sign(d[0]) !== g.hemi && Math.abs(d[0]) > 0.05) d = norm([d[0] * -0.3, d[1], d[2]]); // stay in its half
      const f = n.hub ? 0.55 : 0.6 + 0.36 * rnd() ** 0.6;
      pos.set(n, onHemi(g.hemi, d, f));
      size.set(n, (n.hub ? 64 : 26) + Math.sqrt(n.nbrs.length) * 9);
    }
    // Synapses: each link bowed toward the middle; past the cap, the hubs' links first.
    const seen = new Set<string>();
    const all: Link[] = [];
    for (const a of stage.nodes)
      for (const b of a.nbrs) {
        if (a.i >= b.i) continue;
        const key = `${a.i}:${b.i}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const pa = pos.get(a) as V3;
        const pb = pos.get(b) as V3;
        const k = a.folder !== b.folder ? 0.55 : 0.88;
        all.push({
          a,
          b,
          ctrl: [((pa[0] + pb[0]) / 2) * k, ((pa[1] + pb[1]) / 2) * k, ((pa[2] + pb[2]) / 2) * k],
          heat: 0,
        });
      }
    links =
      all.length > MAX_LINKS
        ? all
            .sort((x, y) => y.a.nbrs.length + y.b.nbrs.length - (x.a.nbrs.length + x.b.nbrs.length))
            .slice(0, MAX_LINKS)
        : all;
    byNode = new Map();
    for (const l of links) {
      byNode.set(l.a, [...(byNode.get(l.a) ?? []), l]);
      byNode.set(l.b, [...(byNode.get(l.b) ?? []), l]);
    }
    // The cortex: dust on the two halves' skin, folded like gyri, tinted by the nearest folder.
    const base: Rgb = [159, 180, 216];
    sprites = [];
    const spriteOf = new Map<string, number>();
    const rnd = seeded(7);
    dust = [];
    for (let i = 0; i < DUST; i++) {
      const hemi = i % 2 ? 1 : -1;
      const u = rnd() * 2 - 1;
      const th = rnd() * Math.PI * 2;
      const s = Math.sqrt(1 - u * u);
      let d: V3 = [s * Math.cos(th), u, s * Math.sin(th)];
      if (d[0] * hemi < -0.55) d = [d[0] * 0.4, d[1], d[2]]; // the flat inner face between the halves
      d = norm(d);
      const fold = 0.035 * Math.sin(d[1] * 18 + Math.sin(d[2] * 9) * 2.2) + 0.02 * Math.sin(d[2] * 23 + d[0] * 7);
      const p = onHemi(hemi, d, 0.97 + fold + gauss(rnd) * 0.012);
      let best = -1;
      let bd = 1e9;
      centres.forEach((c, fi) => {
        const dd = dist2(c, p);
        if (dd < bd) {
          bd = dd;
          best = fi;
        }
      });
      const w = best < 0 ? 0 : Math.max(0, 1 - Math.sqrt(bd) / 1.1);
      const level = Math.round(w * 3);
      const key = `${best}:${level}`;
      let si = spriteOf.get(key);
      if (si === undefined) {
        const fc = F[best]?.rc ?? base;
        si = sprites.push(sprite(mix(base, fc, 0.25 + 0.7 * (level / 3)), "dust")) - 1;
        spriteOf.set(key, si);
      }
      dust.push({
        p,
        sprite: si,
        size: (stage.phone ? 22 : 16) * (0.6 + rnd() * 0.8),
        alpha: 0.1 + 0.32 * w + rnd() * 0.06,
        phase: rnd(),
      });
    }
    nodeSprites = F.map((f) => sprite(f.rc, "node"));
    glowSprites = F.map((f) => sprite(f.rc, "glow"));
  }

  // ---------- camera ----------
  let eye: V3 = [0, 0, 5];
  let right: V3 = [1, 0, 0];
  let up: V3 = [0, 1, 0];
  let fwd: V3 = [0, 0, -1];
  let focal = 1;
  let breathe = 1;
  function placeCamera() {
    const s = Math.sin(cam.phi);
    const t = cam.target;
    eye = [
      t[0] + cam.r * s * Math.sin(cam.theta),
      t[1] + cam.r * Math.cos(cam.phi),
      t[2] + cam.r * s * Math.cos(cam.theta),
    ];
    fwd = norm([t[0] - eye[0], t[1] - eye[1], t[2] - eye[2]]);
    right = norm([fwd[1] * 0 - fwd[2] * 1, fwd[2] * 0 - fwd[0] * 0, fwd[0] * 1 - fwd[1] * 0]);
    up = [
      right[1] * fwd[2] - right[2] * fwd[1],
      right[2] * fwd[0] - right[0] * fwd[2],
      right[0] * fwd[1] - right[1] * fwd[0],
    ];
    focal = stage.vh / 2 / Math.tan((38 * Math.PI) / 360);
  }
  /** A point in the brain on screen: x, y and its depth (0 or less: behind the camera). */
  function project(p: V3): [number, number, number] {
    const x = p[0] * breathe - eye[0];
    const y = p[1] * breathe - eye[1];
    const z = p[2] * breathe - eye[2];
    const d = x * fwd[0] + y * fwd[1] + z * fwd[2];
    if (d <= 0.05) return [0, 0, 0];
    return [
      stage.vw / 2 + ((x * right[0] + y * right[1] + z * right[2]) * focal) / d,
      stage.vh / 2 - ((x * up[0] + y * up[1] + z * up[2]) * focal) / d,
      d,
    ];
  }
  const quadPoint = (a: V3, c: V3, b: V3, u: number): V3 => {
    const v = 1 - u;
    return [
      v * v * a[0] + 2 * v * u * c[0] + u * u * b[0],
      v * v * a[1] + 2 * v * u * c[1] + u * u * b[1],
      v * v * a[2] + 2 * v * u * c[2] + u * u * b[2],
    ];
  };
  function spawn(l: Link, from: Node, col: Rgb, hops: number) {
    if (pulses.length >= MAX_PULSES) return;
    l.heat = 1;
    pulses.push({ l, fwd: l.a === from, t: 0, speed: 0.55 + Math.random() * 0.35, col, hops });
  }
  /** A page lit by an agent: pulses run out along its links (none with reduced motion). */
  function fire(a: Agent) {
    stage.arrived(a);
    if (stage.reduced) return;
    const out = [...(byNode.get(a.at) ?? [])].sort(() => Math.random() - 0.5).slice(0, a.verb === "edited" ? 4 : 2);
    for (const l of out) spawn(l, a.at, a.rc, a.verb === "edited" ? 2 : 1);
  }

  return {
    focusZoom: 1,
    maxZoom: 1,
    bounds: () => ({ x0: -1, x1: 1, y0: -1, y1: 1 }),
    anchor: () => [0, 0],
    layout,
    place() {},
    travel: (a) => fire(a),
    drag(dx, dy) {
      lastInput = performance.now();
      homing = false;
      vel.t = -dx * 0.0055;
      vel.p = -dy * 0.0045;
      cam.theta += vel.t;
      cam.phi = clamp(cam.phi + vel.p, 0.3, Math.PI - 0.3);
    },
    pan(dx, dy) {
      lastInput = performance.now();
      const s = cam.r / focal;
      const t = cam.target;
      cam.target = want.target = boundTarget([
        t[0] + (-right[0] * dx + up[0] * dy) * s,
        t[1] + (-right[1] * dx + up[1] * dy) * s,
        t[2] + (-right[2] * dx + up[2] * dy) * s,
      ]);
    },
    zoom(f, x, y) {
      lastInput = performance.now();
      const r = orbitZoom(want.r, f);
      // Toward the pointer: the point under it, on the plane through the target, stays under it.
      const k = (1 - r / want.r) * (cam.r / focal);
      const ox = (x - stage.vw / 2) * k;
      const oy = (stage.vh / 2 - y) * k;
      const t = want.target;
      want.target = boundTarget([
        t[0] + right[0] * ox + up[0] * oy,
        t[1] + right[1] * ox + up[1] * oy,
        t[2] + right[2] * ox + up[2] * oy,
      ]);
      want.r = r;
    },
    reset() {
      lastInput = performance.now();
      vel.t = vel.p = 0;
      homing = true;
      want.target = START.target;
      want.r = homeR();
    },
    focusOn(n) {
      lastInput = performance.now();
      const p = n && pos.get(n);
      if (p) {
        want.target = [...p];
        want.r = Math.min(want.r, stage.phone ? 4.2 : 3.5);
      } else {
        want.target = START.target;
        want.r = homeR();
      }
    },
    moving: () =>
      pulses.length > 0 ||
      homing ||
      Math.abs(vel.t) + Math.abs(vel.p) > 1e-4 ||
      Math.abs(cam.r - want.r) > 0.001 ||
      dist2(cam.target, want.target) > 1e-6,
    hit(x, y) {
      let best: Node | null = null;
      let bd = stage.phone ? 26 : 16;
      for (const n of stage.nodes) {
        if (stage.lit(n) < 0.5) continue;
        const p = pos.get(n);
        if (!p) continue;
        const [sx, sy, d] = project(p);
        if (d <= 0) continue;
        const dd = Math.hypot(sx - x, sy - y);
        if (dd < bd) {
          bd = dd;
          best = n;
        }
      }
      return best;
    },
    frame(dt, t) {
      const moving = !stage.paused && !stage.reduced;
      if (!homed && stage.vw > 1) {
        homed = true;
        cam.r = want.r = homeR();
      }
      const k = stage.reduced ? 1 : 1 - 0.002 ** dt;
      // A drag glides on a little after the hand lets go (not with reduced motion).
      if (stage.reduced) vel.t = vel.p = 0;
      cam.theta += vel.t;
      cam.phi = clamp(cam.phi + vel.p, 0.3, Math.PI - 0.3);
      vel.t *= 0.92;
      vel.p *= 0.92;
      if (homing) {
        const dt0 = turnTo(cam.theta, START.theta);
        cam.theta += dt0 * k;
        cam.phi += (START.phi - cam.phi) * k;
        homing = Math.abs(dt0) + Math.abs(START.phi - cam.phi) > 1e-3;
      } else if (moving && !stage.focus && performance.now() - lastInput > 2500) cam.theta += dt * 0.09;
      cam.r += (want.r - cam.r) * k;
      cam.target = [
        cam.target[0] + (want.target[0] - cam.target[0]) * k,
        cam.target[1] + (want.target[1] - cam.target[1]) * k,
        cam.target[2] + (want.target[2] - cam.target[2]) * k,
      ];
      breathe = moving ? 1 + 0.008 * Math.sin(t * 1.1) : 1;
      placeCamera();
      const scale = stage.vh * 0.0042 * (stage.phone ? 1.25 : 1);
      const f = stage.focus;
      ctx.globalCompositeOperation = "lighter";

      // One soft glow a folder, under its pages.
      centres.forEach((c, i) => {
        const [x, y, d] = project(c);
        const img = glowSprites[i];
        if (d <= 0 || !img) return;
        const s = Math.min((900 * scale) / d, 2000);
        ctx.globalAlpha =
          (f ? 0.07 : stage.isolate < 0 || stage.isolate === i ? 0.16 : 0.04) *
          (1 + (moving ? 0.15 * Math.sin(t * 0.8 + i) : 0));
        ctx.drawImage(img, x - s / 2, y - s / 2, s, s);
      });

      // Cortex.
      const dim = f ? 0.4 : 1;
      for (const p of dust) {
        const [x, y, d] = project(p.p);
        if (d <= 0) continue;
        const s = Math.min((p.size * scale) / d, 26);
        if (x < -s || y < -s || x > stage.vw + s || y > stage.vh + s) continue;
        const tw = moving ? 1 + 0.35 * Math.sin(t * 1.3 + p.phase * 6.2831) : 1;
        ctx.globalAlpha = clamp(p.alpha * dim * tw, 0, 1);
        const img = sprites[p.sprite];
        if (img) ctx.drawImage(img, x - s / 2, y - s / 2, s, s);
      }

      // Synapses, a path per folder colour; heated ones on their own.
      const decay = 0.35 ** dt;
      const groups = new Map<string, Link[]>();
      for (const l of links) {
        l.heat *= decay;
        const on = f
          ? l.a === f || l.b === f
            ? 0.9
            : 0.025
          : stage.isolate >= 0
            ? l.a.folder === stage.isolate && l.b.folder === stage.isolate
              ? 0.32
              : 0.025
            : 0.16;
        const w = Math.round(clamp(on + l.heat * 0.6, 0, 1) * 20) / 20;
        const key = `${l.a.folder}:${w}`;
        const g = groups.get(key);
        if (g) g.push(l);
        else groups.set(key, [l]);
      }
      ctx.lineWidth = 1;
      ctx.globalAlpha = 1;
      for (const [key, list] of groups) {
        const [fi, w] = key.split(":").map(Number) as [number, number];
        const col = stage.folders[fi]?.rc ?? WHITE;
        ctx.strokeStyle = css(col, w);
        ctx.beginPath();
        for (const l of list) {
          const a = project(pos.get(l.a) as V3);
          const b = project(pos.get(l.b) as V3);
          const c = project(l.ctrl);
          if (a[2] <= 0 || b[2] <= 0 || c[2] <= 0) continue;
          ctx.moveTo(a[0], a[1]);
          ctx.quadraticCurveTo(c[0], c[1], b[0], b[1]);
        }
        ctx.stroke();
      }

      // Pulses: a bright head and a short tail running along a link.
      for (let i = pulses.length - 1; i >= 0; i--) {
        const p = pulses[i] as Pulse;
        p.t += dt * p.speed;
        if (p.t >= 1) {
          const to = p.fwd ? p.l.b : p.l.a;
          to.flare = Math.max(to.flare, 0.55);
          to.flareCol = mix(p.col, WHITE, 0.2);
          if (p.hops > 1)
            for (const l of byNode.get(to) ?? [])
              if (l !== p.l && Math.random() < 0.45) spawn(l, to, p.col, p.hops - 1);
          pulses.splice(i, 1);
          continue;
        }
        const img = lightOf(p.col);
        const pa = pos.get(p.l.a) as V3;
        const pb = pos.get(p.l.b) as V3;
        const tail = stage.phone ? 3 : 6;
        for (let s = 0; s < tail; s++) {
          const u = clamp(p.t - s * 0.028, 0, 1);
          const q = quadPoint(pa, p.l.ctrl, pb, p.fwd ? u : 1 - u);
          const [x, y, d] = project(q);
          if (d <= 0) continue;
          const fade = 1 - s / tail;
          const sz = Math.min((((s ? 22 : 40) * fade + 6) * scale) / d, 80);
          ctx.globalAlpha = (s ? 0.55 : 1) * fade;
          ctx.drawImage(img, x - sz / 2, y - sz / 2, sz, sz);
        }
      }

      // Neurons.
      for (const n of stage.nodes) {
        const p = pos.get(n);
        const img = nodeSprites[n.folder];
        if (!p || !img) continue;
        const [x, y, d] = project(p);
        if (d <= 0) continue;
        const fl = Math.min(1, n.flare);
        const s = Math.min(
          ((size.get(n) ?? 26) * (1 + fl * 0.9) * (n === f ? 1.7 : n === stage.hover ? 1.35 : 1) * scale) / d,
          80,
        );
        ctx.globalAlpha = clamp(n.lit * 0.9, 0, 1);
        ctx.drawImage(img, x - s / 2, y - s / 2, s, s);
        if (fl > 0.02) {
          ctx.globalAlpha = fl * n.lit;
          ctx.drawImage(lightOf(n.flareCol), x - s / 2, y - s / 2, s, s);
        }
      }
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;

      // Each agent's face over the page it read or edited last.
      for (const a of stage.agents) {
        const p = pos.get(a.at);
        if (!p) continue;
        const [x, y, d] = project(p);
        if (d <= 0) continue;
        const s = stage.phone ? 18 : 20;
        ctx.globalAlpha = f && a.at !== f && !stage.near.has(a.at) ? 0.35 : 0.95;
        stage.face(x, y - s * 0.9, s, a);
        if (cam.r < 3.6) stage.tag(a.name, x, y - s * 2);
      }
      ctx.globalAlpha = 1;
      if (f)
        stage.focusTags((n) => {
          const [x, y] = project(pos.get(n) ?? [0, 0, 0]);
          return [x, y];
        }, 20);
    },
  };
}
