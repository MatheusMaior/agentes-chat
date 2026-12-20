import type { SceneAgent, WikiScene } from "@agenteschat/client/lib/wiki-scene";
import { GESTURE_EVENTS, isClick, wheelIntent, wheelZoom } from "@agenteschat/client/lib/zoom";
import { drawAccessory, drawAgent, gradientOf } from "@agenteschat/ui/agent/engine";

/**
 * What the wiki's canvas views share (brain, town, lines, shelves): the stage, a 2D camera, touch, mouse and keys,
 * the agents' faces and name tags, focus and folder filtering. Plain TypeScript, no React: the web's wiki and the phone
 * app's `wiki-map.html` both draw with it.
 */

export type Rgb = [number, number, number];
export const rgb = (h: string): Rgb => [
  Number.parseInt(h.slice(1, 3), 16),
  Number.parseInt(h.slice(3, 5), 16),
  Number.parseInt(h.slice(5, 7), 16),
];
export const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
export const css = (c: Rgb, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

type Box = { x0: number; x1: number; y0: number; y1: number };
/** The 2D camera's zoom: from a little under the fitted size to the view's closest. */
export const boundZoom = (z: number, home: number, max: number) => clamp(z, home * 0.6, home * max);
/** Screen px of the drawing's box that always stay on screen, however far it is moved. */
export const KEEP_IN_VIEW = 64;
/**
 * The 2D camera's centre (world units) kept so that KEEP_IN_VIEW px of the drawing's box `b` stay inside a `vw` by
 * `vh` screen at zoom `z`: the drawing can't be moved off screen.
 */
export function boundPan(x: number, y: number, b: Box, vw: number, vh: number, z: number): [number, number] {
  const px = Math.max(0, vw / 2 - KEEP_IN_VIEW) / z;
  const py = Math.max(0, vh / 2 - KEEP_IN_VIEW) / z;
  return [clamp(x, b.x0 - px, b.x1 + px), clamp(y, b.y0 - py, b.y1 + py)];
}
/** Arrow keys turn or move this many screen px a press. */
const KEY_STEP = 40;
/** A second tap on the empty map this soon and this close (px) goes back to the start view. */
const DOUBLE_TAP = { ms: 350, px: 24 };
export const WHITE: Rgb = [255, 255, 255];
/** The night every view stands on, in both themes (as an agent's screen). */
export const GROUND: Rgb = [11, 13, 17];
export const SLATE: Rgb = [27, 31, 39];
export const FONT = (px: number, weight = 600) =>
  `${weight} ${px}px "Source Sans 3 Variable", "Source Sans 3", system-ui, sans-serif`;

/** A seeded random in [0, 1), so a layout comes out the same every visit. */
export function seeded(seed: number) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Folder {
  name: string;
  key: string;
  c: string;
  d: string;
  rc: Rgb;
  rd: Rgb;
  count: number;
}
export interface Node {
  i: number;
  slug: string;
  title: string;
  folder: number;
  hub: boolean;
  nbrs: Node[];
  editedAt: number;
  lit: number;
  flare: number;
  flareCol: Rgb;
}
export interface Agent extends SceneAgent {
  rc: Rgb;
  /** Its seed for blinking and bobbing out of step with the others. */
  ph: number;
  /** The page of its newest event, where it is or is going. */
  at: Node;
  /** That event's time: a newer one sends it on. */
  since: number;
  verb: "read" | "edited";
}

export interface View {
  /** The world's box, for the camera's home. */
  bounds(): { x0: number; x1: number; y0: number; y1: number };
  /** A page's point in the world, for zooming onto it. */
  anchor(n: Node): [number, number];
  hit(x: number, y: number): Node | null;
  frame(dt: number, t: number): void;
  /** Places the pages again (a new scene). */
  layout(): void;
  /** An agent starts at its page (no travel). */
  place(a: Agent): void;
  /** An agent goes to its new page; the view calls `stage.arrived` when it gets there. */
  travel(a: Agent, from: Node): void;
  focusZoom: number;
  maxZoom: number;
  phoneZoom?: number;
  /** Tall content on a phone: fit the width and start at the top. */
  phoneFitWidth?: boolean;
  /** The brain turns where the others pan (screen px, as the pointer moved). */
  drag?(dx: number, dy: number): void;
  /** Its own pan, for a view with its own camera (screen px). */
  pan?(dx: number, dy: number): void;
  zoom?(f: number, x: number, y: number): void;
  /** Its own camera back to where it started. */
  reset?(): void;
  focusOn?(n: Node | null): void;
  /** Its own idle work while nothing else moves (the brain's slow turn). */
  moving?(): boolean;
}

export interface StageOptions {
  reduced: boolean;
  phone: boolean;
  /** Screen px kept clear over and under the drawing for the controls laid over it. */
  room?: { top: number; bottom: number; side: number; panel: number };
  onFocus?(slug: string | null): void;
}

export class Stage {
  readonly ctx: CanvasRenderingContext2D;
  readonly dpr: number;
  vw = 0;
  vh = 0;
  cam = { x: 0, y: 0, z: 1 };
  want = { x: 0, y: 0, z: 1 };
  homeZ = 1;
  T = 0;
  folders: Folder[] = [];
  nodes: Node[] = [];
  agents: Agent[] = [];
  focus: Node | null = null;
  near = new Set<Node>();
  isolate = -1;
  hover: Node | null = null;
  paused = false;
  view!: View;
  private raf = 0;
  private last = 0;
  private dirty = true;
  private ptrs = new Map<number, { x: number; y: number }>();
  /**
   * The press under way: where it started, whether it moved past a click, whether it pans (where the brain turns),
   * and whether it is the main button's (only that one's click picks a page).
   */
  private press: { from: { x: number; y: number }; moved: boolean; pan: boolean; main: boolean } | null = null;
  private pinch = 0;
  private mid: { x: number; y: number } | null = null;
  private tapped: { at: number; x: number; y: number } | null = null;
  private pointer: { x: number; y: number } | null = null;
  private off: (() => void)[] = [];

  constructor(
    readonly canvas: HTMLCanvasElement,
    readonly opts: StageOptions,
  ) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas 2d unavailable");
    this.ctx = ctx;
    this.dpr = Math.min(globalThis.devicePixelRatio || 1, opts.phone ? 1.5 : 2);
    this.listen();
  }

  get reduced() {
    return this.opts.reduced;
  }
  get phone() {
    return this.opts.phone;
  }

  S = (x: number, y: number): [number, number] => [
    (x - this.cam.x) * this.cam.z + this.vw / 2,
    (y - this.cam.y) * this.cam.z + this.vh / 2,
  ];
  W = (sx: number, sy: number): [number, number] => [
    (sx - this.vw / 2) / this.cam.z + this.cam.x,
    (sy - this.vh / 2) / this.cam.z + this.cam.y,
  ];

  lit(n: Node) {
    if (this.focus) return n === this.focus || this.near.has(n) ? 1 : 0.16;
    return this.isolate < 0 || n.folder === this.isolate ? 1 : 0.16;
  }

  /** Takes the scene: pages that stay keep their glow; an agent with a newer event sets off to its page. */
  setScene(scene: WikiScene) {
    const before = new Map(this.nodes.map((n) => [n.slug, n]));
    this.folders = scene.folders.map((f) => ({
      name: f.name,
      key: f.key,
      c: f.color,
      d: f.deep,
      rc: rgb(f.color),
      rd: rgb(f.deep),
      count: f.count,
    }));
    this.nodes = scene.pages.map((p, i) => {
      const old = before.get(p.slug);
      return {
        i,
        slug: p.slug,
        title: p.title,
        folder: p.folder,
        hub: p.hub,
        nbrs: [],
        editedAt: p.editedAt,
        lit: old?.lit ?? 1,
        flare: old?.flare ?? 0,
        flareCol: old?.flareCol ?? WHITE,
      };
    });
    scene.pages.forEach((p, i) => {
      const n = this.nodes[i];
      if (n) n.nbrs = p.links.flatMap((j) => this.nodes[j] ?? []);
    });
    const focus = this.focus && this.nodes.find((n) => n.slug === this.focus?.slug);
    this.focus = focus || null;
    this.near = new Set(this.focus?.nbrs ?? []);
    if (this.isolate >= this.folders.length) this.isolate = -1;
    this.view.layout();
    const was = new Map(this.agents.map((a) => [a.id, a]));
    const event = new Map(scene.events.map((e) => [`${e.agentId}:${e.page}:${e.at}`, e.kind]));
    this.agents = scene.agents.flatMap((s, k) => {
      const at = this.nodes[s.page];
      if (!at) return [];
      const verb = event.get(`${s.id}:${s.page}:${s.at}`) ?? "read";
      const old = was.get(s.id);
      const a: Agent = { ...s, rc: rgb(agentTop(s)), ph: k * 1.7, at, since: s.at, verb };
      if (old && s.at > old.since) {
        const from = this.nodes.find((n) => n.slug === old.at.slug) ?? at;
        Object.assign(old, a);
        if (this.reduced || from === at) {
          this.view.place(old);
          this.arrived(old);
        } else this.view.travel(old, from);
        return [old];
      }
      if (old) {
        Object.assign(old, { ...a, at: this.nodes.find((n) => n.slug === old.at.slug) ?? at });
        this.view.place(old);
        return [old];
      }
      this.view.place(a);
      return [a];
    });
    // The first scene sizes the stage; a later one (a page saved, an agent's read) keeps where the person looked.
    if (this.vw <= 1) this.resize();
    this.dirty = true;
  }

  /** An agent got to its page: the page lights in its colour. */
  arrived(a: Agent) {
    a.at.flare = a.verb === "edited" ? 1.3 : 0.8;
    a.at.flareCol = a.rc;
    this.dirty = true;
  }

  home() {
    const b = this.view.bounds();
    const r = this.room();
    const bw = Math.max(1, b.x1 - b.x0);
    const bh = Math.max(1, b.y1 - b.y0);
    if (this.phone && this.view.phoneFitWidth) {
      this.homeZ = (this.vw - r.side * 2) / bw;
      return { x: (b.x0 + b.x1) / 2, y: b.y0 + (this.vh / 2 - r.top) / this.homeZ, z: this.homeZ };
    }
    const z =
      Math.min((this.vw - r.side * 2) / bw, (this.vh - r.top - r.bottom) / bh) *
      (this.phone && this.view.phoneZoom ? this.view.phoneZoom : 1);
    this.homeZ = z;
    return { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 - (r.top - r.bottom) / 2 / z, z };
  }
  private room() {
    return this.opts.room ?? { top: 64, bottom: 24, side: 24, panel: 0 };
  }

  setFocus(slug: string | null, tell = false) {
    const n = slug ? (this.nodes.find((m) => m.slug === slug) ?? null) : null;
    const was = this.focus;
    this.focus = n;
    // A click on the empty map with nothing focused leaves the camera where the person moved it.
    if (!n && !was) {
      if (tell) this.opts.onFocus?.(null);
      return;
    }
    this.near = new Set(n?.nbrs ?? []);
    if (n && this.isolate >= 0 && n.folder !== this.isolate) this.isolate = -1;
    if (this.view.focusOn) this.view.focusOn(n);
    else if (n) {
      // Fit the page and its linked pages, beside the panel (wide) or above the sheet (phone).
      const pts = [n, ...n.nbrs].map((m) => this.view.anchor(m));
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      const bw = Math.max(...xs) - Math.min(...xs) || 1;
      const bh = Math.max(...ys) - Math.min(...ys) || 1;
      const panel = this.room().panel;
      const aw = Math.max(120, this.vw - panel - 96);
      const ah = this.phone ? this.vh * 0.42 : this.vh - 200;
      const z = clamp(Math.min(aw / bw, ah / bh), this.homeZ * 0.9, this.homeZ * this.view.focusZoom);
      this.want.z = z;
      this.want.x = (Math.max(...xs) + Math.min(...xs)) / 2 + panel / 2 / z;
      this.want.y = (Math.max(...ys) + Math.min(...ys)) / 2 + (this.phone ? (this.vh * 0.18) / z : 0);
    } else Object.assign(this.want, this.home());
    this.dirty = true;
    if (tell) this.opts.onFocus?.(n?.slug ?? null);
  }

  /** Back to the start view: nothing focused, the camera home (double-click, the reset button, the 0 key). */
  reset() {
    this.setFocus(null, true);
    Object.assign(this.want, this.home());
    this.view.reset?.();
    this.dirty = true;
  }

  setIsolate(folder: number) {
    this.isolate = folder;
    if (this.focus && folder >= 0 && this.focus.folder !== folder) this.setFocus(null, true);
    this.dirty = true;
  }

  setPaused(v: boolean) {
    this.paused = v;
    this.dirty = true;
  }

  resize() {
    const box = this.canvas.getBoundingClientRect();
    this.vw = Math.max(1, box.width);
    this.vh = Math.max(1, box.height);
    this.canvas.width = Math.round(this.vw * this.dpr);
    this.canvas.height = Math.round(this.vh * this.dpr);
    const h = this.home();
    if (!this.focus) {
      Object.assign(this.want, h);
      Object.assign(this.cam, h);
    }
    this.dirty = true;
  }

  start() {
    const step = (t: number) => {
      this.raf = requestAnimationFrame(step);
      this.frame(t);
    };
    this.raf = requestAnimationFrame(step);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    for (const f of this.off) f();
  }

  /** Something moves on its own: an agent travelling, a glow fading, the camera on its way. */
  private busy() {
    const c = this.cam;
    const w = this.want;
    if (Math.abs(c.x - w.x) + Math.abs(c.y - w.y) > 0.01 || Math.abs(c.z - w.z) > c.z * 0.001) return true;
    if (this.nodes.some((n) => n.flare > 0.01 || Math.abs(n.lit - this.lit(n)) > 0.01)) return true;
    return !this.paused && !this.reduced;
  }

  private frame(t: number) {
    const dt = clamp((t - this.last) / 1000, 0, 0.05);
    this.last = t;
    this.T = t / 1000;
    if (!this.dirty && !this.busy() && !this.view.moving?.()) return;
    this.dirty = false;
    const k = this.reduced ? 1 : 1 - 0.003 ** dt;
    if (!this.ptrs.size) {
      this.cam.x += (this.want.x - this.cam.x) * k;
      this.cam.y += (this.want.y - this.cam.y) * k;
      this.cam.z += (this.want.z - this.cam.z) * k;
    }
    const kl = this.reduced ? 1 : 1 - 0.02 ** dt;
    const fade = this.paused ? 1 : 0.4 ** dt;
    for (const n of this.nodes) {
      n.lit += (this.lit(n) - n.lit) * kl;
      n.flare = n.flare * fade < 0.005 ? 0 : n.flare * fade;
    }
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.fillStyle = css(GROUND);
    ctx.fillRect(0, 0, this.vw, this.vh);
    this.view.frame(this.paused ? 0 : dt, this.T);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    // The page under the pointer, named beside it (a mouse only: a tap focuses at once).
    if (this.hover && this.pointer && !this.phone && this.hover !== this.focus) {
      const f = this.folders[this.hover.folder];
      this.tag(this.hover.title, this.pointer.x + 14, this.pointer.y - 18, { dot: f?.c, align: "left", bold: true });
    }
  }

  /** The agent's own face (its colour, eyes and accessory), `s` px, centred on x, y. */
  face(x: number, y: number, s: number, a: Agent, look = 0) {
    const blink = !this.reduced && (this.T + a.ph) % 4.3 < 0.13;
    const hat = a.accessory;
    drawAgent(this.ctx as never, x - s / 2, y - s / 2, s, {
      color: a.color as never,
      eyes: a.eyes as never,
      pose: { blink, look: [0, look * 0.06] },
      after: hat ? (c, size, frame) => drawAccessory(c, size, hat, frame) : undefined,
    });
  }

  /** A name in a dark pill. */
  tag(
    text: string,
    x: number,
    y: number,
    o: { bold?: boolean; color?: string; dot?: string; align?: "center" | "left" | "right" } = {},
  ) {
    const ctx = this.ctx;
    ctx.font = FONT(o.bold ? 14 : 12, o.bold ? 650 : 600);
    const w = Math.min(ctx.measureText(text).width, 280) + (o.dot ? 26 : 16);
    const h = o.bold ? 26 : 22;
    const align = o.align ?? "center";
    const x0 = clamp(align === "center" ? x - w / 2 : align === "left" ? x : x - w, 4, this.vw - w - 4);
    ctx.fillStyle = "rgba(18,20,25,.9)";
    ctx.strokeStyle = "rgba(255,255,255,.14)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(x0, y - h / 2, w, h, 8);
    ctx.fill();
    ctx.stroke();
    if (o.dot) {
      ctx.fillStyle = o.dot;
      ctx.beginPath();
      ctx.arc(x0 + 12, y, 3.5, 0, 7);
      ctx.fill();
    }
    ctx.fillStyle = o.bold ? "#fff" : (o.color ?? "#d6d6d2");
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y - h / 2, w - 4, h);
    ctx.clip();
    ctx.fillText(text, x0 + (o.dot ? 20 : 8), y + 0.5);
    ctx.restore();
    return w;
  }

  /** Names never sit on each other: a later one moves a line up or down, or is left out when both are taken. */
  placeTags(list: { text: string; x: number; y: number; bold?: boolean; dot?: string }[]) {
    const placed: { x: number; y: number }[] = [];
    const free = (x: number, y: number) => !placed.some((p) => Math.abs(p.x - x) < 160 && Math.abs(p.y - y) < 24);
    for (const { text, x, y: y0, ...o } of list.slice(0, this.phone ? 6 : 14)) {
      const y = [y0, y0 - 24, y0 + 24].find((v) => free(x, v));
      if (y === undefined) continue;
      placed.push({ x, y });
      this.tag(text, x, y, o);
    }
  }

  /** The focused page's name and its linked pages', over the drawing. */
  focusTags(top: (n: Node) => [number, number], lift = 22) {
    const f = this.focus;
    if (!f) return;
    const [ax, ay] = top(f);
    const tags = [{ text: f.title, x: ax, y: ay - lift, bold: true }];
    for (const m of this.near) {
      const [bx, by] = top(m);
      tags.push({ text: m.title, x: bx, y: by - 16, dot: this.folders[m.folder]?.c } as never);
    }
    this.placeTags(tags);
  }

  private zoomAt(f: number, sx: number, sy: number) {
    this.dirty = true;
    if (this.view.zoom) return this.view.zoom(f, sx, sy);
    const [wx, wy] = this.W(sx, sy);
    const z = boundZoom(this.cam.z * f, this.homeZ, this.view.maxZoom);
    this.cam.z = this.want.z = z;
    this.moveTo(wx - (sx - this.vw / 2) / z, wy - (sy - this.vh / 2) / z);
  }

  /** Moves the drawing by dx, dy screen px, as a hand would. */
  private pan(dx: number, dy: number) {
    this.dirty = true;
    if (this.view.pan) return this.view.pan(dx, dy);
    this.moveTo(this.cam.x - dx / this.cam.z, this.cam.y - dy / this.cam.z);
    this.want.z = this.cam.z;
  }

  private moveTo(x: number, y: number) {
    const [bx, by] = boundPan(x, y, this.view.bounds(), this.vw, this.vh, this.cam.z);
    this.cam.x = this.want.x = bx;
    this.cam.y = this.want.y = by;
  }

  /** A drag (or an arrow key): the brain turns unless it pans, the flat views pan. */
  private move(dx: number, dy: number, pan: boolean) {
    this.dirty = true;
    if (this.view.drag && !pan) return this.view.drag(dx, dy);
    this.pan(dx, dy);
  }

  private key(e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // An arrow turns the brain the way a drag that way would, and moves a flat view toward that side.
    const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (arrow) {
      const [x, y] = arrow as [number, number];
      const turn = this.view.drag && !e.shiftKey;
      this.move((turn ? x : -x) * KEY_STEP, (turn ? y : -y) * KEY_STEP, !turn);
    } else if (e.key === "+" || e.key === "=") this.zoomAt(1.25, this.vw / 2, this.vh / 2);
    else if (e.key === "-" || e.key === "_") this.zoomAt(0.8, this.vw / 2, this.vh / 2);
    else if (e.key === "0" || e.key === "Home") this.reset();
    else return;
    e.preventDefault();
  }

  private local(e: { clientX: number; clientY: number }) {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private hoverAt(x: number, y: number) {
    const n = this.view.hit(x, y);
    this.hover = n && this.lit(n) > 0.5 ? n : null;
    this.pointer = { x, y };
    this.canvas.style.cursor = this.hover ? "pointer" : "grab";
    this.dirty = true;
  }

  private listen() {
    const cv = this.canvas;
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      fn: (e: HTMLElementEventMap[K]) => void,
      o?: AddEventListenerOptions,
    ) => {
      cv.addEventListener(type, fn as EventListener, o);
      this.off.push(() => cv.removeEventListener(type, fn as EventListener, o));
    };
    on("pointerdown", (e) => {
      cv.setPointerCapture?.(e.pointerId);
      const at = this.local(e);
      this.ptrs.set(e.pointerId, at);
      // The wheel held, the right button or Shift pans; the left button or one finger turns the brain.
      if (this.ptrs.size === 1)
        this.press = {
          from: { ...at },
          moved: false,
          pan: e.button === 1 || e.button === 2 || e.shiftKey,
          main: e.button === 0,
        };
      if (this.ptrs.size === 2) {
        const [p, q] = [...this.ptrs.values()];
        if (p && q) {
          this.pinch = Math.hypot(p.x - q.x, p.y - q.y);
          this.mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
        }
        if (this.press) this.press.moved = true;
      }
    });
    // The wheel held down scrolls the page on its own (Windows, Linux), and the right button opens a menu.
    on("mousedown", (e) => {
      if (e.button === 1) e.preventDefault();
    });
    on("contextmenu", (e) => e.preventDefault());
    on("pointermove", (e) => {
      const at = this.local(e);
      const p = this.ptrs.get(e.pointerId);
      if (!p) return this.hoverAt(at.x, at.y);
      const dx = at.x - p.x;
      const dy = at.y - p.y;
      p.x = at.x;
      p.y = at.y;
      this.dirty = true;
      if (this.ptrs.size === 2) {
        // Two fingers: they zoom by how far they spread, and move the drawing as their middle moves.
        const [a, b] = [...this.ptrs.values()];
        if (!a || !b) return;
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        if (this.mid) this.pan(mid.x - this.mid.x, mid.y - this.mid.y);
        if (this.pinch) this.zoomAt(d / this.pinch, mid.x, mid.y);
        this.pinch = d;
        this.mid = mid;
        return;
      }
      const press = this.press;
      if (!press) return;
      if (!press.moved && !isClick(press.from, at)) {
        press.moved = true;
        cv.style.cursor = "grabbing";
        this.hover = null;
      }
      this.move(dx, dy, press.pan);
    });
    const end = (e: PointerEvent) => {
      if (!this.ptrs.has(e.pointerId)) return;
      this.ptrs.delete(e.pointerId);
      this.pinch = 0;
      this.mid = null;
      if (this.ptrs.size) return;
      const press = this.press;
      this.press = null;
      cv.style.cursor = "grab";
      if (e.type !== "pointerup" || !press?.main || press.moved) return;
      const at = this.local(e);
      this.hoverAt(at.x, at.y);
      this.setFocus(this.hover?.slug ?? null, true);
      if (this.hover) {
        this.tapped = null;
        return;
      }
      const t = this.tapped;
      if (t && e.timeStamp - t.at < DOUBLE_TAP.ms && Math.hypot(at.x - t.x, at.y - t.y) < DOUBLE_TAP.px) {
        this.tapped = null;
        this.reset();
      } else this.tapped = { at: e.timeStamp, ...at };
    };
    on("pointerup", end);
    on("pointercancel", end);
    on("pointerleave", () => {
      if (this.ptrs.size) return;
      this.hover = null;
      this.pointer = null;
      this.dirty = true;
    });
    on("keydown", (e) => this.key(e));
    // A mouse wheel or a pinch zooms at the pointer; two fingers on a trackpad move the drawing.
    let gesture = 0;
    on(
      "wheel",
      (e) => {
        e.preventDefault();
        const intent = wheelIntent(e);
        if (intent === "scroll") return this.pan(-e.deltaX, -e.deltaY);
        // Safari sends a pinch as its own gesture events, and some versions a ctrl wheel too: it zooms once.
        if (gesture && intent === "pinch") return;
        const at = this.local(e);
        this.zoomAt(wheelZoom(e, intent, this.vh), at.x, at.y);
      },
      { passive: false },
    );
    const onGesture = (e: Event) => {
      e.preventDefault();
      const g = e as Event & { scale?: number; clientX?: number; clientY?: number };
      if (e.type !== "gesturechange") {
        gesture = e.type === "gesturestart" ? 1 : 0;
        return;
      }
      if (!g.scale || this.ptrs.size > 1) return;
      const r = cv.getBoundingClientRect();
      this.zoomAt(
        g.scale / gesture,
        (g.clientX ?? r.left + r.width / 2) - r.left,
        (g.clientY ?? r.top + r.height / 2) - r.top,
      );
      gesture = g.scale;
    };
    for (const type of GESTURE_EVENTS) {
      cv.addEventListener(type, onGesture);
      this.off.push(() => cv.removeEventListener(type, onGesture));
    }
  }
}

/** An agent colour's light end, for its trail and the glow it leaves. */
export const agentTop = (a: { color?: string }) => gradientOf(a.color ?? "sky")[0];
