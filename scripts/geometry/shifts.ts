/**
 * Opens the app's conversations in headless Chromium, against a local server (PGlite, the fakes, the built web app),
 * and fails when what is on screen moves by itself: a placeholder that isn't its card's size, a card growing when its
 * data comes, a thread opening at one place and jumping to another. No dev server, no network.
 *
 *   bun run --filter @agenteschat/web build
 *   bun run check:shifts [--size desktop|phone] [--web <dist>] [--report <file>] [--shots <dir> [--frames <screen>]]
 *   bun run check:shifts --no-anchoring   (just the fixture's twins and the pass with no scroll anchoring)
 *   bun run check:shifts --thread-approval [--shots <dir>]   (just the DM → thread → approval round trip)
 *   bun run check:shifts --self-test   (the fixture's twins alone: no build, no server)
 *
 * Each screen opens at a desktop and a phone size, every request answered `LATENCY_MS` late (data arrives in steps, as
 * on a real network). `--size` opens them at that size alone and leaves out what `--no-anchoring` runs, so CI gives each
 * of the three its own machine. Two measures, summed per screen:
 * - Chromium's layout shifts (the Layout Instability API), input excluded.
 * - Jumps: rows of a conversation moving under the reader's eyes with no input. A scroller pinned to its end follows
 *   what changes size at its foot by scrolling, and the API counts no scroll at all (measured: a card shrinking at the
 *   end of a pinned list scores 0 there while everything above it drops 180 px).
 * The API also errs the other way in a conversation's list: one that only starts to overflow in a frame, scrolled to
 * its end in that same frame, has its rows reported moved by the whole scroll, though they never left their place on
 * screen (measured, frame by frame: a DM whose intro is drawn at content-visibility's 56 px placeholder, then at its
 * 523 px, scores 0.107 with every row still). A shift whose sources all sit in a list, where the shift says they were
 * (within 3 px: the API rounds its boxes, and a line of text is measured by its line), is that one; the jumps watch
 * those rows as painted. So is a row first painted in the frame of the shift: Chromium laid it out twice in that frame
 * (placeholders, then real sizes, measured on a phone-size DM: rows reported 24 px off, no frame showing them there) and
 * reports the unpainted first place.
 * A screen over `LIMIT` fails. Before the screens, the fixture's twins prove both measures (`shifts-fixture.html`).
 * A page that never settles (`SETTLE_MAX_MS`), a step past its time (`STEP_MAX_MS`) or the whole check past its own
 * (`TOTAL_MAX_MS`) fails at once with where it was and what the page was still doing (`stuck`): requests unanswered or
 * coming, what kept changing, layout moving, ResizeObserver loops, endless animations, no frame drawn, a DevTools call
 * Chrome never answered, the script it was in (interrupted: its call stack), the CPU each of Chrome's processes took,
 * and whether Chrome draws a second tab and then this one again. A step past its time also prints the end of Chrome's
 * own log. Each step's time is logged.
 *
 * Then a long channel is scrolled through, a wheel's worth a frame (`SCROLL`), up to its first message and back down:
 * what is on screen must move by the scroll alone, and older messages must be asked for early enough to be answered
 * before the scroll reaches the top (app time: where it asked and how long the answer took). Once more as a browser
 * with no scroll anchoring (Safari, the desktop app on macOS): no row may change height as it comes into view.
 * Then the list rests at its very top, and a little below it, while each older page lands (`REST`): what is on screen
 * must stay. The scroll leaves that case to chance, a page landing at the top only when the runner is slow.
 * Last, a long message is typed in its composer, then in a DM's and a thread's (`typing`): the list pinned to its end
 * keeps its end in view, and off its end keeps what is on screen, while the box grows and loses text.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { SourceMap, type SourceMapPayload } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { seed } from "../../apps/server/test/shifts-seed";
import { findChrome, launch } from "./check";

const HERE = import.meta.dir;
const ROOT = join(HERE, "../..");
/** Every request this late: what is loaded in steps shows each step, as on a phone's network. */
const LATENCY_MS = 150;
/** A screen's total (both measures, CLS's units) above this fails: a few pixels of one row, never a card's jump. */
export const LIMIT = 0.002;
/** How long nothing may change (DOM, requests) before a screen counts as settled, and the most a screen gets. */
const QUIET_MS = 800;
const SETTLE_MAX_MS = 15_000;
/** The most a picture may take: only for people to look at, so one that doesn't come is said and the check goes on. */
const SHOT_MAX_MS = 5_000;
/**
 * The most one step may take (a screen with what opens it), a scroll through the long channel or a rest there
 * (`PHASE_MAX_MS`), and the whole check: inside CI's 12 minutes for it, where a run takes about 6.
 */
const STEP_MAX_MS = 90_000;
const PHASE_MAX_MS = 180_000;
const TOTAL_MAX_MS = 600_000;
const STARTED = Date.now();
/** Each step's time (`openTab`'s `at`): the slowest are named when the check runs out of its own. */
const took: { step: string; ms: number }[] = [];

export const SIZES = [
  { name: "desktop", width: 1440, height: 900, mobile: false },
  { name: "phone", width: 390, height: 844, mobile: true },
] as const;

/** `--size phone`: that size alone. Every size without the flag. */
export function sizesAsked(args: string[]) {
  const at = args.indexOf("--size");
  if (at < 0) return [...SIZES];
  const size = SIZES.find((s) => s.name === args[at + 1]);
  if (!size) throw new Error(`--size ${args[at + 1] ?? ""}: write ${SIZES.map((s) => s.name).join(" or ")}`);
  return [size];
}

/**
 * Installed before the page's own scripts. `__shift.take()` hands over what moved since the last take:
 * - `entries`: layout shifts Chromium reports (sources named by tag, classes and words).
 * - `jumps`: painted frames in which rows of a `.channel__messages` list on screen before or after moved with no input
 *   in the last 500 ms, scored as CLS scores a shift (moved area over the window's, times the distance over its longest
 *   side).
 *   A row gliding (an entrance that moves it) is motion on purpose: only what it moved past the glide's own way since
 *   the last frame counts, also in the frame that finds the glide played out (on a slow machine, the very next one). The
 *   move of a glide cancelled midway, or of a row only fading in, counts whole.
 *   Positions are relative to the list, so a panel sliding in moves nothing.
 * `__shift.why(ms)` watches the page for `ms` when a step never ends (`stuck`), and says where it is, what changed
 * (element and attribute, or `childList`), how often layout moved, its ResizeObserver loops and endless animations.
 * Only then: watching all along would change the timing of what it is there to catch.
 */
export const MEASURE = String.raw`(() => {
  if (window.__shift) return;
  const s = { entries: [], jumps: [], lastInput: -1e9, lastChange: performance.now(), frames: 0, lastFrame: 0 };
  window.__shift = s;
  const input = () => { s.lastInput = performance.now(); };
  for (const t of ['pointerdown', 'keydown', 'wheel', 'touchstart']) addEventListener(t, input, { capture: true, passive: true });
  const label = (n) => {
    const el = n && n.nodeType === 3 ? n.parentElement : n;
    if (!el || el.nodeType !== 1) return '?';
    const cls = [...el.classList].slice(0, 3).join('.');
    const text = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 36);
    return el.tagName.toLowerCase() + (cls ? '.' + cls : '') + (text ? ' "' + text + '"' : '');
  };
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      if (e.hadRecentInput) continue;
      const stayed = (x) => {
        const el = x.node && x.node.nodeType === 3 ? x.node.parentElement : x.node;
        return Boolean(el && el.isConnected && el.closest('.channel__messages') && Math.abs(el.getBoundingClientRect().top - x.previousRect.top) <= 3);
      };
      // A row first painted in this very frame: Chromium can lay a frame out twice (content-visibility's placeholders,
      // then real sizes) and reports where the unpainted first pass put it, a place nobody saw it leave.
      const fresh = (x) => {
        const el = x.node && x.node.nodeType === 3 ? x.node.parentElement : x.node;
        const row = el && el.closest('.channel__messages > *');
        const at = row && firstPainted.get(row);
        return at !== undefined && at !== null && at >= e.startTime - 1;
      };
      // A day's divider that leaves for the top of its day as an older page of that day lands above, as jumps read it
      // below: which day the sample's older messages fall on follows the clock, so its move is no shift either.
      const divider = (x) => {
        const el = x.node && x.node.nodeType === 3 ? x.node.parentElement : x.node;
        return Boolean(el && el.closest('.channel__messages > .ac-divider'));
      };
      if (e.sources && e.sources.length > 0 && e.sources.every((x) => stayed(x) || fresh(x) || divider(x))) continue;
      const box = (r) => [r.x, r.y, r.width, r.height].map(Math.round).join(',');
      // Where the conversation's list stood then (scrolled to, how tall, what it holds first): what moved it.
      const list = document.querySelector('.channel__messages');
      const where = list
        ? 'list ' + Math.round(list.scrollTop) + '/' + list.scrollHeight + ' of ' + list.clientHeight + ', ' + list.children.length + ' rows, first ' + label(list.firstElementChild)
        : 'no list';
      s.entries.push({ at: Math.round(e.startTime), value: e.value, where, sources: (e.sources || []).map((x) => label(x.node) + ' [' + box(x.previousRect) + ']→[' + box(x.currentRect) + ']') });
    }
  }).observe({ type: 'layout-shift', buffered: true });
  // What a screen waits on to settle, and what why names when it never does.
  const changing = { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'hidden', 'aria-busy', 'data-loading', 'src'] };
  const watch = () => new MutationObserver(() => { s.lastChange = performance.now(); }).observe(document, changing);
  if (document.documentElement) watch(); else addEventListener('DOMContentLoaded', watch);
  const glidesOf = (row) => row.getAnimations().filter((a) => a.effect && a.effect.getKeyframes().some((k) => 'transform' in k || 'translate' in k || 'top' in k));
  // Where the last painted frame had the rows (their glides, and where they rest without them), where this frame has
  // them so far, and the jump this frame counted.
  let before = new Map();
  let seen = new Map();
  let jump = null;
  const firstPainted = new WeakMap();
  // sample(true): an observer ran after this frame's sample and before its paint, so the frame is read again.
  const sample = (again) => {
    if (!again) {
      before = seen;
      jump = null;
    }
    const now = performance.now();
    seen = new Map();
    let area = 0;
    let far = 0;
    const moved = [];
    for (const list of document.querySelectorAll('.channel__messages')) {
      const box = list.getBoundingClientRect();
      if (box.height < 1) continue;
      for (const row of list.children) {
        const r = row.getBoundingClientRect();
        if (r.height <= 0) continue;
        const top = r.top - box.top;
        const glides = glidesOf(row);
        const by = new DOMMatrix(glides.length ? getComputedStyle(row).transform : 'none');
        const rest = top - by.m42;
        seen.set(row, { top, rest, glides });
        if (!firstPainted.has(row)) firstPainted.set(row, now);
        const last = before.get(row);
        if (!last) continue;
        // A glide may have left the row anywhere on the way it went since: the rows' 6 px below the last one also
        // lengthen a list pinned to its end, so there the list scrolls back as they rise and nothing moves on screen.
        const cut = !glides.length && last.glides.some((a) => a.playState !== 'finished');
        const went = cut ? 0 : top - rest - (last.top - last.rest);
        const was = Math.min(Math.max(top, last.top + Math.min(0, went)), last.top + Math.max(0, went));
        // A day's divider goes to the top of its day when an older page of that day lands above: the rows it leaves
        // stay where they are (the list keeps its place), so its move is no jump.
        if (Math.abs(was - top) <= 1) continue;
        // How far a glide by anything but a plain translation has gone isn't known.
        if (glides.length && (by.a !== 1 || by.d !== 1 || glides.some((a) => a.effect.getKeyframes().some((k) => 'translate' in k || 'top' in k)))) continue;
        if (row.classList.contains('ac-divider')) continue;
        // On screen before or after: a row the app scrolls out of view moved under the reader's eyes too.
        const shown = (at) => Math.max(0, Math.min(box.height, at + r.height) - Math.max(0, at));
        if (!shown(was) && !shown(top)) continue;
        area += Math.min(r.width, box.width) * Math.min(box.height, shown(was) + shown(top));
        far = Math.max(far, Math.min(box.height, Math.abs(was - top)));
        moved.push(label(row) + ' ' + Math.round(top - was) + 'px');
      }
    }
    const at = s.jumps.indexOf(jump);
    if (at >= 0) s.jumps.splice(at, 1);
    jump = null;
    if (moved.length && now - s.lastInput > 500) {
      const value = Math.min(1, area / (innerWidth * innerHeight)) * Math.min(1, far / Math.max(innerWidth, innerHeight));
      jump = { at: Math.round(now), value, sources: moved.slice(0, 4) };
      s.jumps.push(jump);
    }
  };
  // Each frame as it is about to paint: a ResizeObserver made during the frame runs after the app's (the pin of a list
  // to its end) and before the paint. A task's change after a paint (rows a response just added, laid out before
  // content-visibility draws them) is only read once a frame has drawn it. An app's observer made later in the frame
  // (a view mounted from a frame callback, as a query cache that notifies once a frame) runs after the sample, still
  // before the paint: the frame is sampled again after each one.
  let sampled = false;
  const NativeObserver = window.ResizeObserver;
  if (NativeObserver)
    window.ResizeObserver = class extends NativeObserver {
      constructor(callback) {
        super((entries, observer) => {
          try {
            callback(entries, observer);
          } finally {
            if (sampled) sample(true);
          }
        });
      }
    };
  const frame = () => requestAnimationFrame(() => {
    s.frames += 1;
    s.lastFrame = performance.now();
    sampled = false;
    if (!document.documentElement) return frame();
    const ro = new NativeObserver(() => {
      ro.disconnect();
      sample(false);
      sampled = true;
      frame();
    });
    ro.observe(document.documentElement);
  });
  frame();
  s.take = () => {
    const out = { entries: s.entries, jumps: s.jumps };
    s.entries = [];
    s.jumps = [];
    return out;
  };
  s.quietFor = () => performance.now() - s.lastChange;
  s.why = (ms) => new Promise((ok) => {
    const changes = [];
    let moves = 0;
    let loops = 0;
    let frames = 0;
    let watching = true;
    const drawn = () => { frames += 1; if (watching) requestAnimationFrame(drawn); };
    requestAnimationFrame(drawn);
    const mo = new MutationObserver((records) => {
      for (const r of records) changes.push(label(r.target) + ' (' + (r.type === 'attributes' ? r.attributeName : r.type) + ')');
    });
    mo.observe(document, changing);
    const po = new PerformanceObserver((list) => { moves += list.getEntries().length; });
    po.observe({ type: 'layout-shift' });
    const loop = (e) => { if (String(e.message).includes('ResizeObserver loop')) loops += 1; };
    addEventListener('error', loop);
    setTimeout(() => {
      watching = false;
      mo.disconnect();
      po.disconnect();
      removeEventListener('error', loop);
      const endless = document.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.getTiming().iterations === Infinity);
      ok({
        path: location.pathname + location.search,
        changes: changes.slice(-200),
        moves,
        loops,
        frames,
        before: s.frames + ' since the page opened' + (s.frames ? ', the last ' + ((performance.now() - s.lastFrame) / 1000).toFixed(1) + ' s ago' : ''),
        visibility: document.visibilityState,
        animations: endless.map((a) => (a.animationName || a.id || 'animation') + ' on ' + label(a.effect.target)),
      });
    }, ms);
  });
  s.click = (selector, text) => {
    const all = [...document.querySelectorAll(selector)].filter((e) => !text || (e.textContent || '').includes(text));
    const el = all.find((e) => e.getBoundingClientRect().height > 0);
    if (!el) return false;
    el.click();
    return true;
  };
})();`;

/**
 * Installed before the page's own scripts. `__scroll(step, frames, total)` scrolls the conversation's list `step` px a
 * frame (up when positive; a wheel event first, as the person's), stopping at its top once it holds `total` messages,
 * and reports, each frame read after layout and before paint:
 * - `off`: how far rows on screen moved beyond what the scroll moved them, summed over the frames off by over 1 px.
 * - `wall`: frames spent at the top with older messages still to come (the list stopped there, waiting). Logged only:
 *   frames follow the runner's CPU.
 * - `resized`: rows whose height changed in a frame where none came or went: drawn late, at another height.
 * - `asks`: each older page the app asked for: how far from the top the list was then (px), how long its answer took
 *   (ms), the frames from its answer to its rows on screen, and `lead`: the ms this scroll at 60 frames a second takes
 *   from there to the top.
 *
 * `__rest(at)` (`REST`) wheels the list up to `at` px from its top and rests there, the older page it asks for on the way
 * held until it has rested a few frames, then reports `off` and `worst` as the page lands, whether it was `asked` for,
 * and the `rows` the list holds after.
 */
export const SCROLL = `(() => {
  const frame = () => new Promise((ok) => requestAnimationFrame(() => {
    const ro = new ResizeObserver(() => { ro.disconnect(); ok(); });
    ro.observe(document.documentElement);
  }));
  let frameNo = 0;
  let asks = [];
  // While __rest holds older pages: each answer waits for it.
  let held = null;
  const send = window.fetch;
  window.fetch = function (input, init) {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.includes('/messages?') || !url.includes('before=')) return send.call(this, input, init);
    const list = document.querySelector('.channel__messages');
    const ask = { top: list ? Math.round(list.scrollTop) : -1, at: performance.now(), ms: -1, answered: -1, drawn: -1 };
    asks.push(ask);
    const done = () => { ask.ms = Math.round(performance.now() - ask.at); ask.answered = frameNo; };
    const wait = held;
    const answer = send.call(this, input, init);
    return (wait ? answer.then((r) => wait.then(() => r)) : answer).then((r) => { done(); return r; }, (e) => { done(); throw e; });
  };
  window.__scroll = async (step, frames, total) => {
    const list = document.querySelector('.channel__messages');
    const out = { off: 0, worst: 0, wall: 0, resized: 0, frames: 0, asks: [] };
    if (!list) return out;
    asks = [];
    let changed = false;
    const mo = new MutationObserver(() => { changed = true; });
    mo.observe(list, { childList: true });
    const count = () => list.querySelectorAll('.ac-msg').length;
    let rows = count();
    for (let f = 0; f < frames; f++) {
      const at = list.scrollTop;
      if (step > 0 && at === 0 && count() >= total) break;
      if (step > 0 && at === 0) out.wall += 1;
      const box = list.getBoundingClientRect();
      // A day's divider goes to the top of its day when older messages of it land above, as the jumps above say: no row moved.
      const before = new Map([...list.children].filter((r) => !r.classList.contains('ac-divider')).map((r) => [r, r.getBoundingClientRect()]).filter(([, r]) => r.height > 0));
      list.dispatchEvent(new WheelEvent('wheel', { deltaY: -step, bubbles: true }));
      list.scrollTop = at - step;
      const asked = at - list.scrollTop;
      changed = false;
      await frame();
      frameNo += 1;
      out.frames += 1;
      const now = count();
      if (now > rows) for (const a of asks) if (a.answered >= 0 && a.drawn < 0) a.drawn = frameNo - a.answered;
      rows = now;
      let off = 0;
      for (const [row, was] of before) {
        if (!row.isConnected) continue;
        const now = row.getBoundingClientRect();
        if (!changed && Math.abs(now.height - was.height) > 1) out.resized += 1;
        if (was.bottom > box.top && was.top < box.bottom) off = Math.max(off, Math.abs(now.top - was.top - asked));
      }
      if (off > 1) { out.off += Math.round(off); out.worst = Math.max(out.worst, Math.round(off)); }
    }
    mo.disconnect();
    out.asks = asks.map(({ top, ms, drawn }) => ({ top, ms, drawn, lead: Math.round((top / Math.abs(step)) * 1000 / 60) }));
    return out;
  };
  window.__rest = async (at) => {
    const list = document.querySelector('.channel__messages');
    const out = { off: 0, worst: 0, asked: false, rows: 0 };
    if (!list) return out;
    const count = () => list.querySelectorAll('.ac-msg').length;
    const had = count();
    const before = asks.length;
    let release = () => {};
    held = new Promise((ok) => { release = ok; });
    // Still at it 4 frames once the page was asked for, or 60 to say it never was.
    for (let i = 0, still = 0; i < 600 && still < (asks.length > before ? 4 : 60); i++) {
      list.dispatchEvent(new WheelEvent('wheel', { deltaY: -60, bubbles: true }));
      list.scrollTop = Math.max(at, list.scrollTop - 600);
      await frame();
      still = Math.round(list.scrollTop) === at ? still + 1 : 0;
    }
    out.asked = asks.length > before;
    held = null;
    release();
    // Measured from before the answer is let through until 30 frames after its rows came (or 600 frames).
    for (let chunk = 0; out.asked && chunk < 20; chunk++) {
      const landed = count() > had;
      const moved = await window.__scroll(0, 30, Infinity);
      out.off += moved.off;
      out.worst = Math.max(out.worst, moved.worst);
      if (landed) break;
    }
    out.rows = count();
    return out;
  };
})();`;

/**
 * A browser with no scroll anchoring, in Chromium: the app holds the list's place itself, as in Safari. WebKit clamps a
 * scroller at every layout, a forced one included, and so does Chromium once its scroll anchoring is off, as here: a
 * text box's height read mid-change (a composer measured from "auto") clamps the conversation's list. The getter below
 * clamps on each such read as WebKit would, whatever Chromium's own layout does. Where anchoring is on, it holds the
 * list's place in Chromium.
 */
const NO_ANCHORING = `(() => {
  const supports = CSS.supports.bind(CSS);
  CSS.supports = (...args) => (String(args[0]).includes('overflow-anchor') ? false : supports(...args));
  const style = () => {
    const s = document.createElement('style');
    s.textContent = '.channel__messages { overflow-anchor: none !important; }';
    document.head.append(s);
  };
  if (document.head) style(); else addEventListener('DOMContentLoaded', style);
  const height = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight');
  Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', {
    configurable: true,
    get() {
      const h = height.get.call(this);
      for (const list of document.querySelectorAll('.channel__messages')) {
        const end = list.scrollHeight - list.clientHeight;
        if (list.scrollTop > end) list.scrollTop = end;
      }
      return h;
    },
  });
})();`;

export interface ScrollScore {
  /** With no anchoring, rows never skipped again after they were laid out (`scrolling`). */
  whole?: number;
  off: number;
  worst: number;
  wall: number;
  resized: number;
  frames: number;
  /** Older pages asked for: px from the top then, ms to answer, frames from the answer to its rows on screen. */
  asks?: { top: number; ms: number; drawn: number; lead: number }[];
}

/**
 * What a scroll through got wrong: rows moving by themselves, an older page asked for too late to be answered before
 * the top, and (no anchoring) rows drawn late. The wait at the top is judged in the app's time (where it asked, how long
 * the answer took, both set by the app and `LATENCY_MS`), never in frames: those follow the runner's CPU, and the same
 * commit waited at the top on a busy shared runner and passed on a rerun.
 */
export function scrollFaults(score: ScrollScore, manualAnchor: boolean) {
  return [
    score.off > 0 && `rows on screen moved ${score.off} px by themselves (at most ${score.worst} px in a frame)`,
    score.wall > 0 &&
      !score.asks?.length &&
      `waited ${score.wall} frames at the top and never asked for older messages`,
    ...(score.asks ?? [])
      .filter((a) => a.ms >= a.lead)
      .map(
        (a) =>
          `older messages asked for ${a.top} px from the top, answered in ${a.ms} ms: the scroll reaches the top in ${a.lead} ms`,
      ),
    manualAnchor && score.resized > 0 && `${score.resized} times a row changed height as it came into view`,
    manualAnchor && (score.whole ?? 0) > 0 && `${score.whole} rows laid out once and never skipped again`,
  ].filter((x): x is string => Boolean(x));
}

/** `shifts-fixture.html`'s scrolling cases, read by `SCROLL`: rows drawn late at the top edge, and a wait at the top. */
export const SCROLL_TWINS = ["bad-scroll--edge", "good-scroll--edge", "bad-scroll--wall", "good-scroll--wall"];

interface Moved {
  at: number;
  value: number;
  sources: string[];
  /** A layout shift's list, as it stood when the shift was reported. */
  where?: string;
}
export interface Taken {
  entries: Moved[];
  jumps: Moved[];
}

/** One screen's score: Chromium's shifts plus the jumps, and what moved most. */
export function scoreOf(taken: Taken) {
  const all = [
    ...taken.entries.map((m) => ({ ...m, kind: "shift" })),
    ...taken.jumps.map((m) => ({ ...m, kind: "jump" })),
  ];
  const total = all.reduce((sum, m) => sum + m.value, 0);
  const worst = all.sort((a, b) => b.value - a.value).slice(0, 5);
  return { total, shifts: taken.entries.length, jumps: taken.jumps.length, worst };
}

type Browser = Awaited<ReturnType<typeof launch>>;

/** A tab with the measure installed, a slow network, and the size given. `quietMs`: see `QUIET_MS`. */
export async function openTab(
  browser: Browser,
  size: (typeof SIZES)[number],
  options: { cookies?: string; origin?: string; manualAnchor?: boolean; quietMs?: number },
) {
  const { quietMs = QUIET_MS } = options;
  const { send } = browser;
  const { targetId } = await send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
  /** What Chrome was asked and hasn't answered yet: named when the check hangs (`stuck`). */
  const asked = new Set<{ method: string; since: number }>();
  const s = async <T = Record<string, never>>(method: string, params: object = {}): Promise<T> => {
    const call = { method, since: Date.now() };
    asked.add(call);
    try {
      return await send<T>(method, params, sessionId);
    } finally {
      asked.delete(call);
    }
  };
  await s("Page.enable");
  await s("Runtime.enable");
  await s("Network.enable");
  /** The scripts' addresses, by id: a paused stack names only the id. */
  const scripts = new Map<string, string>();
  browser.on("Debugger.scriptParsed", (p, from) => {
    if (from === sessionId && p.url) scripts.set(String(p.scriptId), String(p.url));
  });
  const debug = async () => {
    await s("Debugger.enable");
    // The check's own scripts have no address, and run every frame: a pause passes them by.
    await s("Debugger.setBlackboxPatterns", { patterns: [], skipAnonymous: true });
  };
  // On from the start, though that could hide a hang that depends on timing: a page kept by a script takes
  // `Debugger.enable` only once the script ends, so turned on in `stack` it read none (measured in CI, Chrome on Linux).
  await debug();
  await s("Emulation.setDeviceMetricsOverride", {
    width: size.width,
    height: size.height,
    deviceScaleFactor: 1,
    mobile: size.mobile,
  });
  await s("Emulation.setTouchEmulationEnabled", { enabled: size.mobile, maxTouchPoints: 1 });
  await s("Emulation.setLocaleOverride", { locale: "pt-BR" });
  await s("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await s("Network.emulateNetworkConditions", {
    offline: false,
    latency: LATENCY_MS,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  await s("Page.addScriptToEvaluateOnNewDocument", { source: MEASURE });
  await s("Page.addScriptToEvaluateOnNewDocument", { source: SCROLL });
  if (options.manualAnchor) await s("Page.addScriptToEvaluateOnNewDocument", { source: NO_ANCHORING });
  // The app in Portuguese, as its people mostly read it, and notifications already answered (no ask over the chat).
  await s("Page.addScriptToEvaluateOnNewDocument", {
    source: "try { localStorage.setItem('agentes.locale', 'pt-BR') } catch {}",
  });
  if (options.origin)
    await send("Browser.grantPermissions", { origin: options.origin, permissions: ["notifications"] });
  for (const pair of options.cookies?.split("; ").filter(Boolean) ?? []) {
    const at = pair.indexOf("=");
    await s("Network.setCookie", { name: pair.slice(0, at), value: pair.slice(at + 1), url: options.origin });
  }
  let lastNetwork = Date.now();
  /**
   * This tab's requests in flight, by id (a redirect goes on under its first one's), with the document that made each,
   * and those answered lately: what a screen waits on to settle, and what `stuck` names.
   */
  const pending = new Map<string, { url: string; type: string; at: number; loader: string }>();
  const answered: { url: string; at: number }[] = [];
  browser.on("Network.requestWillBeSent", (p, from) => {
    if (from !== sessionId || p.type === "WebSocket") return;
    lastNetwork = Date.now();
    const request = p.request as { url: string; method: string };
    const id = String(p.requestId);
    pending.set(id, {
      url: `${request.method} ${request.url}`,
      type: String(p.type),
      at: pending.get(id)?.at ?? lastNetwork,
      loader: String(p.loaderId),
    });
  });
  for (const done of ["Network.loadingFinished", "Network.loadingFailed"])
    browser.on(done, (p, from) => {
      if (from !== sessionId) return;
      lastNetwork = Date.now();
      const request = pending.get(String(p.requestId));
      if (!request) return;
      pending.delete(String(p.requestId));
      answered.push({ url: request.url, at: lastNetwork });
      if (answered.length > 600) answered.splice(0, 300);
    });
  // A request the page had in flight as it was left never ends for DevTools (measured: Chromium reports neither
  // loadingFinished nor loadingFailed for a request its frame's navigation cut). Counted, it kept the tab from ever
  // settling again; it can't change the page that came. Said with the step's time (`at`).
  let cut: string[] = [];
  browser.on("Page.frameNavigated", (p, from) => {
    const frame = p.frame as { parentId?: string; loaderId: string };
    if (from !== sessionId || frame.parentId) return;
    for (const [id, r] of pending) {
      if (r.loader === frame.loaderId) continue;
      pending.delete(id);
      cut.push(r.url);
    }
  });
  const run = async <T>(expression: string): Promise<T> => {
    const r = await s<{ result: { value: T }; exceptionDetails?: { exception?: { description?: string } } }>(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
    );
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "evaluate failed");
    return r.result.value;
  };
  const name = `${size.name}${options.manualAnchor ? " (no anchoring)" : ""}`;
  /** The step under way (`at`): named when the check fails, timed by the watchdog below. */
  let step = { label: "", since: Date.now(), most: STEP_MAX_MS };
  const where = () => `${name} ${step.label || "opening"}`;
  const short = (url: string) => url.replace(/^(\w+ )https?:\/\/[^/]+/, "$1").slice(0, 100);
  const at = (label: string, most = STEP_MAX_MS) => {
    if (label === step.label) return;
    if (step.label) {
      const ms = Date.now() - step.since;
      took.push({ step: where(), ms });
      const left = cut.length ? `, left in flight by the page it left: ${mostOf(cut.map(short))}` : "";
      console.log(`${where()}: ${(ms / 1000).toFixed(1)} s${left}`);
    }
    cut = [];
    step = { label, since: Date.now(), most };
  };
  let paused: (frames: CallFrame[]) => void = () => {};
  browser.on("Debugger.paused", (p, from) => {
    if (from === sessionId) paused(p.callFrames as CallFrame[]);
  });
  /** The script the page is in, interrupted (a DevTools pause stops one that never ends too): its call stack. */
  const stack = async () => {
    const stopped = new Promise<CallFrame[]>((ok) => {
      paused = ok;
    });
    s("Debugger.pause").catch(() => {});
    const frames = await within(1000, stopped);
    // Lets the page go on, or takes back a pause no script came to.
    s("Debugger.disable")
      .then(debug)
      .catch(() => {});
    if (!frames) return "no script of the page ran in 1 s";
    const places = frames.slice(0, 12).map((f) => placeOf(f, scripts.get(f.location.scriptId)));
    return `in the script ${(await Promise.all(places)).join(" < ")}`;
  };
  /** The CPU each of Chrome's processes took in 2 s: a busy page, a busy or missing GPU process, or all at rest. */
  const cpu = async () => {
    const read = async () => {
      const { processInfo } = await send<{ processInfo: { type: string; id: number; cpuTime: number }[] }>(
        "SystemInfo.getProcessInfo",
      );
      return processInfo.filter((p) => /^(browser|gpu|renderer)$/i.test(p.type));
    };
    const before = new Map((await read()).map((p) => [p.id, p.cpuTime]));
    await Bun.sleep(2000);
    const now = await read();
    const spent = now
      .map((p) => ({ type: p.type, s: p.cpuTime - (before.get(p.id) ?? 0) }))
      // Chrome keeps a renderer or two at rest beside the page's.
      .filter((p) => p.type !== "renderer" || p.s >= 0.005);
    return `CPU in 2 s: ${spent.map((p) => `${p.type} ${p.s.toFixed(2)} s`).join(", ")}${spent.some((p) => p.type === "renderer") ? "" : ", every renderer at rest"}`;
  };
  /** Whether the page alone stopped drawing, or its browser: a second tab's frames, then this one's, brought back. */
  const tabs = async () => {
    const drew = async (session: string) => {
      const said = await within(
        2500,
        send<{ result: { value: number } }>(
          "Runtime.evaluate",
          { expression: FRAMES, awaitPromise: true, returnByValue: true },
          session,
        )
          .then((r) => `drew ${r.result.value} frames in 1 s`)
          .catch((e: Error) => `couldn't say (${e.message})`),
      );
      return said ?? "didn't answer for 2.5 s";
    };
    const opened = await within(2000, send<{ targetId: string }>("Target.createTarget", { url: "about:blank" }));
    let second = "didn't open in 2 s";
    if (opened) {
      const { targetId } = opened;
      const to = await within(2000, send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true }));
      second = to ? await drew(to.sessionId) : "didn't take DevTools in 2 s";
      await within(1000, send("Target.closeTarget", { targetId }));
    }
    const front = await within(2000, s("Page.bringToFront"));
    return `a second tab ${second}; this one, ${front ? "" : "not "}brought to the front, ${await drew(sessionId)}`;
  };
  /** What the page is still doing: requests unanswered or coming, what changes, layout moving, loops, animations. */
  const stuck = async () => {
    const now = Date.now();
    const out = [
      ...[...pending.values()]
        .slice(0, 4)
        .map((r) => `unanswered ${short(r.url)} (${r.type}, ${((now - r.at) / 1000).toFixed(1)} s)`),
      ...[...asked]
        .filter((c) => now - c.since > 2000)
        .slice(-4)
        .map((c) => `Chrome didn't answer ${c.method} for ${((now - c.since) / 1000).toFixed(1)} s`),
    ];
    const lately = answered.filter((r) => now - r.at < 2000).map((r) => short(r.url));
    if (lately.length) out.push(`answered in the last 2 s: ${mostOf(lately)}`);
    const [page, busy] = await Promise.all([
      within(
        4000,
        run<Why>("window.__shift.why(2000)").catch((e: Error) => e.message),
      ),
      within(
        4000,
        cpu().catch((e: Error) => `no CPU times (${e.message})`),
      ),
    ]);
    if (page === null) out.push("the page didn't answer for 4 s");
    else if (typeof page === "string") out.push(`the page couldn't say (${page})`);
    else {
      out.unshift(`on ${page.path}`);
      if (page.changes.length) out.push(`${page.changes.length} changes in 2 s: ${mostOf(page.changes)}`);
      if (page.moves) out.push(`layout moved ${page.moves} times in 2 s`);
      if (page.loops) out.push(`${page.loops} ResizeObserver loops in 2 s`);
      if (!page.frames) out.push(`no frame drawn in 2 s (${page.before}; the page is ${page.visibility})`);
      if (page.animations.length) out.push(`${page.animations.length} endless animations: ${mostOf(page.animations)}`);
    }
    out.push(await stack(), busy ?? "Chrome's own process didn't answer for 4 s");
    // Last: another tab over this one, and back, may be what makes it draw again.
    out.push(await tabs().catch((e: Error) => `the tabs couldn't be compared (${e.message})`));
    return out.join("; ");
  };
  /** Until nothing changed and nothing loaded for `quietMs`; at `most`, the check fails with what kept it going. */
  const settle = async (most = SETTLE_MAX_MS) => {
    const end = Date.now() + most;
    await Bun.sleep(quietMs);
    let quiet = 0;
    while (Date.now() < end) {
      quiet = await run<number>("window.__shift ? window.__shift.quietFor() : 0").catch(() => 0);
      if (pending.size === 0 && Date.now() - lastNetwork > quietMs && quiet > quietMs) return;
      await Bun.sleep(100);
    }
    const waits = [
      pending.size > 0 && "its requests",
      Date.now() - lastNetwork <= quietMs && "the network to rest",
      quiet <= quietMs && "the page to stop changing",
    ].filter(Boolean);
    if (!waits.length) return;
    throw new Error(
      `${where()}: never settled in ${most / 1000} s, waiting for ${waits.join(" and ")}: ${await stuck()}`,
    );
  };
  let stall: (error: Error) => void = () => {};
  const stalled = new Promise<never>((_, fail) => {
    stall = fail;
  });
  // Raced only once work starts (`guard`): a failure before that must not end the process unsaid.
  stalled.catch(() => {});
  /** The watchdog's report is under way. */
  let hung = false;
  const watchdog = setInterval(() => {
    const ran = Date.now() - step.since;
    const slowest = [...took]
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 4)
      .map((t) => `${t.step} ${Math.round(t.ms / 1000)} s`);
    const over =
      ran > step.most
        ? `still at it after ${Math.round(ran / 1000)} s`
        : Date.now() - STARTED > TOTAL_MAX_MS
          ? `the check ran out of its ${TOTAL_MAX_MS / 60_000} minutes (slowest: ${slowest.join(", ")})`
          : null;
    if (!over) return;
    clearInterval(watchdog);
    hung = true;
    const stuckAt = where();
    const report = stuck().catch((e: Error) => `no report (${e.message})`);
    void report.then((why) => {
      const error = new Error(`${stuckAt}: ${over}: ${why}`);
      // Said at once: closing a tab that hangs could keep it from being said at all.
      console.error(error.message);
      console.error(`The end of Chrome's own log:\n${browser.stderr() || "(empty)"}`);
      stall(error);
    });
  }, 1000);
  const shot = async (file: string) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((ok) => {
      timer = setTimeout(() => ok(null), SHOT_MAX_MS);
    });
    const capture = s<{ data: string }>("Page.captureScreenshot", { format: "png" });
    // Left behind when late: its failure as the tab closes is no one's.
    capture.catch(() => {});
    const picture = await Promise.race([capture, late]).finally(() => clearTimeout(timer));
    if (!picture) {
      console.warn(`${where()}: no picture in ${SHOT_MAX_MS / 1000} s, going on without ${basename(file)}`);
      return;
    }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, Buffer.from(picture.data, "base64"));
  };
  const wheel = (x: number, y: number, deltaY: number) =>
    s("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY });
  /** Words typed where the focus is, as an input method commits them. */
  const insertText = (text: string) => s("Input.insertText", { text });
  /** A key pressed and let go: its default action runs (Backspace deletes, Shift+Enter breaks the line). */
  const press = async (key: "Backspace" | "Enter", shift = false) => {
    const base = { key, code: key, windowsVirtualKeyCode: key === "Enter" ? 13 : 8, modifiers: shift ? 8 : 0 };
    await s("Input.dispatchKeyEvent", { type: "keyDown", ...base, ...(key === "Enter" ? { text: "\r" } : {}) });
    await s("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  };
  const latency = (ms = LATENCY_MS) =>
    s("Network.emulateNetworkConditions", {
      offline: false,
      latency: ms,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
  // Every painted frame into `dir` while filming (`--frames <screen>`): what moved, frame by frame.
  let film: string | null = null;
  let frame = 0;
  // One tab at a time: its frames are this tab's (`sessionId` here is the frame's, for the ack).
  browser.on("Page.screencastFrame", (p) => {
    if (!film) return;
    void s("Page.screencastFrameAck", { sessionId: p.sessionId }).catch(() => {});
    frame += 1;
    writeFileSync(join(film, `${String(frame).padStart(4, "0")}.jpg`), Buffer.from(String(p.data), "base64"));
  });
  const filming = async (dir: string | null) => {
    if (dir) {
      mkdirSync(dir, { recursive: true });
      film = dir;
      frame = 0;
      await s("Page.startScreencast", { format: "jpeg", quality: 70, everyNthFrame: 1 });
    } else {
      film = null;
      await s("Page.stopScreencast");
    }
  };
  return {
    navigate: (url: string) => s("Page.navigate", { url }),
    run,
    settle,
    stuck,
    shot,
    wheel,
    insertText,
    press,
    latency,
    filming,
    take: () => run<Taken>("window.__shift.take()"),
    at,
    /**
     * `work`, failed by the watchdog when one of its steps runs past its time, also where the report itself (a tab
     * brought to the front) is what let the step end.
     */
    guard: <T>(work: Promise<T>) => Promise.race([work.finally(() => (hung ? stalled : undefined)), stalled]),
    close: () => {
      at("");
      clearInterval(watchdog);
      return send("Target.closeTarget", { targetId });
    },
  };
}

/** What a page did lately (`MEASURE`'s `why`). */
interface Why {
  path: string;
  changes: string[];
  moves: number;
  loops: number;
  frames: number;
  /** The frames drawn before, in words. */
  before: string;
  visibility: string;
  animations: string[];
}

/** A function of a paused script's call stack, as DevTools gives it: lines and columns from 0. */
export interface CallFrame {
  functionName: string;
  location: { scriptId: string; lineNumber: number; columnNumber?: number };
}

/** "name (file:line)": in the source where the build kept its map beside the script, else where the script has it. */
export async function placeOf({ functionName, location: { lineNumber, columnNumber = 0 } }: CallFrame, url?: string) {
  const name = functionName || "(anonymous)";
  if (!url) return `${name} (the check's own)`;
  const source = await fetch(`${url}.map`, { signal: AbortSignal.timeout(2000) })
    .then((r) => r.json())
    .then((map) => new SourceMap(map as SourceMapPayload).findEntry(lineNumber, columnNumber))
    .catch(() => null);
  if (source && "originalSource" in source && source.originalSource)
    return `${name} (${source.originalSource.replace(/^(\.\.\/)+/, "")}:${source.originalLine + 1})`;
  // Not `new URL`: a script may name itself by something that isn't an address.
  return `${name} (${basename(url.replace(/[?#].*/, ""))}:${lineNumber + 1}:${columnNumber + 1})`;
}

/** What `work` gives, or null once `ms` passed without it. */
const within = <T>(ms: number, work: Promise<T>) => Promise.race([work, Bun.sleep(ms).then(() => null)]);

/** The frames a page is given in 1 s: none where Chrome doesn't draw it. */
const FRAMES = `new Promise((ok) => {
  let frames = 0;
  let id = requestAnimationFrame(function next() {
    frames += 1;
    id = requestAnimationFrame(next);
  });
  setTimeout(() => { cancelAnimationFrame(id); ok(frames); }, 1000);
})`;

/** "12× a, 3× b": the most frequent of `items`, at most three. */
function mostOf(items: string[]) {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([item, n]) => `${n}× ${item}`)
    .join(", ");
}

type Tab = Awaited<ReturnType<typeof openTab>>;

/**
 * `shifts-fixture.html`'s cases: a shift Chromium counts, a jump in a list pinned to its end that it doesn't, and a list
 * that starts to overflow, which it reports moved when only its scroll followed (and that does jump when it follows late),
 * a corner's stack of notes, whose older note moved by a transform is no shift (the kit's toasts), and rows that rise as
 * they come, whose rise a slow page plays out between two frames, with a jump besides or not, or cuts midway, and rows
 * that jump or not while they still rise.
 */
export const TWINS = [
  "bad-shift--grow",
  "good-shift--grow",
  "bad-shift--pinned",
  "good-shift--pinned",
  "bad-shift--overflow",
  "good-shift--overflow",
  "bad-shift--fresh",
  "good-shift--fresh",
  "bad-shift--late",
  "good-shift--late",
  "bad-shift--stack",
  "good-shift--stack",
  "bad-shift--rise",
  "good-shift--rise",
  "bad-shift--rise-jump",
  "good-shift--rise-jump",
  "bad-shift--rising",
  "good-shift--rising",
];

/** `shifts-fixture.html`'s cases for `settle`: a page that never settles must fail naming what kept changing. */
export const SETTLE_TWINS = ["bad-settle--churn", "good-settle--churn"];

/** `shifts-fixture.html`'s cases for `stuck`: a script that never ends is named, a page at rest is said to be. */
export const STUCK_TWINS = ["bad-stuck--loop", "good-stuck--loop"];

/**
 * The fixture's twins: each `bad-` case must score over the limit, each `good-` one stay under it; a `bad-` page that
 * never settles fails its settle naming what changed, a `good-` one settles. A `bad-` page whose script never ends has
 * its call stack and CPU said, a `good-` one nothing running, both that a second tab is drawn, and only the `good-` one
 * that it is too. Then a page's request in flight is waited on until its page is left.
 */
async function selfTest(browser: Browser) {
  const tab = await openTab(browser, SIZES[0], {});
  const wrong: string[] = [];
  try {
    tab.at("shifts");
    for (const twin of TWINS) {
      await tab.navigate(`file://${join(HERE, "shifts-fixture.html")}?case=${twin}`);
      await tab.run("new Promise((ok) => setTimeout(ok, 900))");
      const { total } = scoreOf(await tab.take());
      if (twin.startsWith("bad-") && total <= LIMIT) wrong.push(`missed ${twin} (${total.toFixed(4)})`);
      if (twin.startsWith("good-") && total > LIMIT) wrong.push(`flagged ${twin} (${total.toFixed(4)})`);
    }
    tab.at("scrolls");
    for (const twin of SCROLL_TWINS) {
      await tab.navigate(`file://${join(HERE, "shifts-fixture.html")}?case=${twin}`);
      await tab.run("new Promise((ok) => setTimeout(ok, 300))");
      const total = twin.endsWith("--wall") ? 60 : 40;
      const faults = scrollFaults(await tab.run<ScrollScore>(`window.__scroll(40, 240, ${total})`), true);
      if (twin.startsWith("bad-") && !faults.length) wrong.push(`missed ${twin}`);
      if (twin.startsWith("good-") && faults.length) wrong.push(`flagged ${twin} (${faults.join(", ")})`);
    }
    tab.at("settling");
    for (const twin of SETTLE_TWINS) {
      await tab.navigate(`file://${join(HERE, "shifts-fixture.html")}?case=${twin}`);
      const failed = await tab.settle(3000).then(
        () => "",
        (e: Error) => e.message,
      );
      if (twin.startsWith("bad-") && !/div\.box\.settle-churn.* \(class\)/.test(failed))
        wrong.push(`missed ${twin} (${failed || "settled"})`);
      if (twin.startsWith("good-") && failed) wrong.push(`flagged ${twin} (${failed})`);
    }
    tab.at("a stuck page");
    for (const twin of STUCK_TWINS) {
      await tab.navigate(`file://${join(HERE, "shifts-fixture.html")}?case=${twin}`);
      await Bun.sleep(600);
      const said = await tab.stuck();
      const busy =
        /in the script spin \(shifts-fixture\.html:\d+:\d+\)/.test(said) &&
        /renderer [12]\.\d+ s/.test(said) &&
        /a second tab drew [1-9].* brought to the front, didn't answer/.test(said);
      if (twin.startsWith("bad-") && !busy) wrong.push(`missed ${twin} (${said})`);
      const rests =
        said.includes("no script of the page ran") &&
        /a second tab drew [1-9].* brought to the front, drew [1-9]/.test(said);
      if (twin.startsWith("good-") && !rests) wrong.push(`flagged ${twin} (${said})`);
      if (!browser.stderr()) wrong.push("Chrome's own log is empty");
      // Its loop ends by itself: the next page waits for it.
      await tab.run("0");
    }
    tab.at("a request in flight");
    // A request in flight keeps its page from settling, and is named; cut by a navigation, it keeps the next page no
    // longer. Served here: a file's page can't keep a request waiting.
    const slow = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (req) => {
        if (new URL(req.url).pathname !== "/slow")
          return new Response("<script>fetch('/slow')</script>", { headers: { "content-type": "text/html" } });
        await Bun.sleep(5000);
        return new Response("");
      },
    });
    try {
      await tab.navigate(`http://127.0.0.1:${slow.port}/`);
      const held = await tab.settle(2000).then(
        () => "",
        (e: Error) => e.message,
      );
      if (!held.includes("unanswered GET /slow")) wrong.push(`missed a request in flight (${held || "settled"})`);
      await tab.navigate(`http://127.0.0.1:${slow.port}/`);
      await Bun.sleep(300);
      await tab.navigate(`file://${join(HERE, "shifts-fixture.html")}?case=good-settle--churn`);
      const cut = await tab.settle(3000).then(
        () => "",
        (e: Error) => e.message,
      );
      if (cut) wrong.push(`waited on a request its page's navigation cut (${cut})`);
    } finally {
      slow.stop(true);
    }
  } finally {
    await tab.close();
  }
  if (wrong.length) throw new Error(`Self-test: ${wrong.join(", ")}`);
}

interface Result {
  size: string;
  screen: string;
  score: ReturnType<typeof scoreOf>;
}

/** A request arrives in the open DM. Visit its thread, then review and decide it over the DM. */
async function threadApproval(tab: Tab, size: string, dm: string, ids: Awaited<ReturnType<typeof seed>>) {
  const shots = flagValue("--shots");
  tab.at("approval in another thread");
  const request = await ids.askInThread();
  await tab.settle();
  const link = `a.wait-review__thread[href$="/threads/${ids.threadId}?m=${request.messageId}"]`;
  const review = `a.wait-review__open[href$="/approvals?open=${request.id}"]`;
  const button = `[data-approve="${request.id}"]`;
  if (
    !(await tab.run<boolean>(`(() => {
    const dock = document.querySelector('.rq-dock__slot:not([hidden]) > .rq--docked');
    return dock?.textContent.includes(${JSON.stringify(request.why)}) &&
      dock.querySelector(${JSON.stringify(button)})?.getBoundingClientRect().height > 0 &&
      dock.querySelector('.rq-dock__controls [aria-expanded="true"]') !== null;
  })()`))
  )
    throw new Error("The approval did not arrive in the composer dock with its reason and controls");
  if (shots) await tab.shot(join(shots, `${size}-approval-dm.png`));
  if (!(await tab.run<boolean>(`window.__shift.click(${JSON.stringify(link)}, 'Feira do livro')`)))
    throw new Error("The open DM did not link to the thread by name and card");
  await tab.settle();
  if (shots) await tab.shot(join(shots, `${size}-approval-thread.png`));
  const card = `[data-message-id="${request.messageId}"] ${button}`;
  if (
    !(await tab.run<boolean>(`[...document.querySelectorAll(${JSON.stringify(card)})].some(el => {
    const { top, bottom, height } = el.getBoundingClientRect();
    return height > 0 && top >= 0 && bottom <= innerHeight;
  })`))
  )
    throw new Error("The thread did not open on the requested approval");
  await tab.navigate(dm);
  await tab.settle();
  if (!(await tab.run<boolean>(`window.__shift.click(${JSON.stringify(review)}, ${JSON.stringify(request.title)})`)))
    throw new Error("The DM did not show the action for review");
  await tab.settle();
  if (shots) await tab.shot(join(shots, `${size}-approval-review.png`));
  if ((await request.status()) !== "pending" || (await tab.run<string>("location.href")) !== dm)
    throw new Error("Reviewing a request must leave the DM open and the decision pending");
  if (!(await tab.run<boolean>(`window.__shift.click(${JSON.stringify(`.ap-dialog ${button}`)})`)))
    throw new Error("The review did not open on the requested approval");
  await tab.settle();
  if ((await request.status()) !== "approved") throw new Error("The decision did not reach the server");
  if (shots) await tab.shot(join(shots, `${size}-approval-decided.png`));
  if (await tab.run<boolean>(`!!document.querySelector(${JSON.stringify(`${link}, ${review}`)})`))
    throw new Error("The request is still shown in the DM after the decision");
}

/**
 * The screens, at one size: a channel opened cold, its thread, a DM, Equipe's Mudar IA opening and changing models,
 * Add account opening from Settings › Usage, Settings › Voice and the microphone's first press, older messages
 * loading, and (desktop) the long channel opened at a message. With `drive`, only the Drive with its pictures' previews
 * loading and one picture opened in its details, in a tab of their own: its pictures held in the tab would slow the
 * long channel's scroll after them.
 */
async function screens(
  tab: Tab,
  size: (typeof SIZES)[number],
  app: string,
  ids: Awaited<ReturnType<typeof seed>>,
  drive = false,
) {
  const out: Result[] = [];
  const shots = flagValue("--shots");
  const filmed = flagValue("--frames");
  const measure = async (screen: string, act: () => Promise<unknown>, shot?: string) => {
    tab.at(screen);
    await tab.take().catch(() => null);
    // With `--shots`, every screen is filmed and a failing one's frames are kept (`--frames <screen>`: kept anyway).
    const film = shots ? join(shots, `${size.name}-${screen}-frames`) : null;
    if (film) await tab.filming(film);
    await act();
    await tab.settle();
    if (film) await tab.filming(null);
    const score = scoreOf(await tab.take());
    if (film && score.total <= LIMIT && filmed !== screen) rmSync(film, { recursive: true, force: true });
    out.push({ size: size.name, screen, score });
    if (shot) await tab.shot(join(shot, `${size.name}-${screen}.png`));
  };
  if (drive) {
    await measure("drive", () => tab.navigate(`${app}/org/${ids.orgId}/drive`), shots);
    await measure(
      "drive-preview",
      () => tab.navigate(`${app}/org/${ids.orgId}/drive?artifact=${ids.pictureId}`),
      shots,
    );
    return out;
  }
  const channel = `${app}/org/${ids.orgId}/c/${ids.channelId}`;
  await measure("channel", () => tab.navigate(channel), shots);
  await measure(
    "thread",
    async () => {
      if (!(await tab.run<boolean>("window.__shift.click('.thread-line')"))) throw new Error("no thread line to click");
    },
    shots,
  );
  const dm = `${app}/org/${ids.orgId}/dm/agent/${ids.ninaId}`;
  await measure("dm", () => tab.navigate(dm), shots);
  await threadApproval(tab, size.name, dm, ids);
  // Equipe › every agent picked › Mudar IA: the dialog opens on its preview, then the model goes Fable 5.2 → Haiku 5.5 →
  // Automático. Account, Model and Effort keep their place and size, and nothing under them moves.
  tab.at("change-ai");
  await tab.navigate(`${app}/org/${ids.orgId}/team`);
  await tab.settle();
  const press = async (selector: string, text?: string) => {
    if (!(await tab.run<boolean>(`window.__shift.click(${JSON.stringify(selector)}, ${JSON.stringify(text ?? "")})`)))
      throw new Error(`nothing to press at ${selector} ${text ?? ""}`);
    await tab.settle();
  };
  await press(".team-table__pick [role=checkbox]");
  await measure("change-ai", () => press(".ac-bulkbar__acts button"), shots);
  // The seed's agents think on a key that isn't the workspace's default: the account is picked first.
  tab.at("change-ai-model");
  await press(".ac-dialog [role=combobox]");
  await press("[role=option]", "main");
  await measure(
    "change-ai-model",
    async () => {
      for (const model of ["Fable 5.2", "Haiku 5.5", "Autom"]) {
        await press(".ac-dialog .aa-pair [role=combobox]");
        await press("[role=option]", model);
      }
    },
    shots,
  );
  tab.at("connect-ai");
  await press(".ac-dialog .ac-close");
  // Settings › AI and usage, then Connect an AI: the dialog opens with its choices whole, never one and then the others.
  await tab.navigate(`${app}/org/${ids.orgId}/settings/usage?tab=accounts`);
  await tab.settle();
  await measure("connect-ai", () => press("button", "Conectar uma IA"), shots);
  if (!(await tab.run<boolean>("Boolean(document.querySelector('.ac-dialog'))")))
    throw new Error("connect-ai: Connect an AI opened no dialog");
  tab.at("voice-page");
  await press(".ac-dialog .ac-close");
  // What turns voice into text, for the server's owner (the seed's person, its first): Settings › Voice opened cold,
  // then the microphone's first press, whose dialog opens with its choice whole.
  await measure("voice-page", () => tab.navigate(`${app}/org/${ids.orgId}/settings/voice`), shots);
  if (!(await tab.run<boolean>("Boolean(document.querySelector('.voice-setup'))")))
    throw new Error("voice-page: no choice of what turns voice into text");
  tab.at("voice-dialog");
  await tab.navigate(channel);
  await tab.settle();
  await measure(
    "voice-dialog",
    async () => {
      if (!(await tab.run<boolean>("window.__shift.click('.ac-composer__mic')")))
        throw new Error("voice-dialog: no microphone in the composer");
    },
    shots,
  );
  if (!(await tab.run<boolean>("Boolean(document.querySelector('.ac-dialog .voice-setup'))")))
    throw new Error("voice-dialog: the microphone's first press opened no setup");
  // Older pages: back in the channel, a person wheels up to its top; the page comes later than the input's window.
  tab.at("older");
  await tab.navigate(channel);
  await tab.settle();
  const rows = () => tab.run<number>("document.querySelectorAll('.channel__messages .ac-msg').length");
  const before = await rows();
  const list = "document.querySelector('.channel__messages')";
  const box = await tab.run<{ x: number; y: number }>(
    `(() => { const r = ${list}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
  );
  await tab.latency(700);
  await measure("older", async () => {
    for (let i = 0; i < 80; i++) {
      const top = await tab.run<number>(`${list}.scrollTop`);
      if (top < 200) return;
      await tab.wheel(box.x, box.y, -Math.min(900, top));
      await Bun.sleep(60);
    }
  });
  await tab.latency();
  // The screen is about the older page landing: one that never came measured nothing.
  if ((await rows()) <= before) throw new Error(`older: no older page loaded (${before} rows)`);
  // A link to a message: the list lands there before any row around it is drawn, and stays there while they are. In the
  // first tab only: a later one restores the long channel's older pages from the snapshot the scroll left, and they land
  // above the message a second after it opened, pushing it off screen (a fault of its own).
  if (size !== SIZES[0]) return out;
  await measure(
    "open-at-message",
    () => tab.navigate(`${app}/org/${ids.orgId}/c/${ids.longChannelId}?m=${ids.longFocusId}`),
    shots,
  );
  const missed = await tab.run<string>(`(() => {
    const list = document.querySelector('.channel__messages');
    const row = list && list.querySelector('[data-message-id="${ids.longFocusId}"]');
    if (!list || !row) return location.pathname + location.search + ': the message is not in the conversation';
    const r = row.getBoundingClientRect();
    const l = list.getBoundingClientRect();
    if (r.bottom > l.top && r.top < l.bottom) return '';
    return 'the message is at ' + Math.round(r.top - l.top) + ' px, the list ' + Math.round(l.height) + ' px tall at ' + Math.round(list.scrollTop) + ' of ' + list.scrollHeight;
  })()`);
  if (missed) throw new Error(`open-at-message: the conversation didn't open at the message (${missed})`);
  return out;
}

/** Messages in the seed's long channel (`shifts-seed.ts`). */
const LONG_CHANNEL = 260;

/**
 * The long channel opened at its end, scrolled up a wheel's worth a frame (60 px: a quick trackpad) through every older
 * page to its first message, then back down a while.
 */
async function scrolling(tab: Tab, app: string, ids: Awaited<ReturnType<typeof seed>>) {
  tab.at("scroll", PHASE_MAX_MS);
  await tab.navigate(`${app}/org/${ids.orgId}/c/${ids.longChannelId}`);
  await tab.settle();
  const up = await tab.run<ScrollScore>(`window.__scroll(60, 2000, ${LONG_CHANNEL})`);
  const down = await tab.run<ScrollScore>(`window.__scroll(-60, 300, ${LONG_CHANNEL})`);
  // What the scroll moved is no jump: the measure of the screens above starts over.
  await tab.take();
  const rows = await tab.run<number>("document.querySelectorAll('.channel__messages .ac-msg').length");
  if (rows < LONG_CHANNEL) throw new Error(`scroll: only ${rows} of ${LONG_CHANNEL} messages loaded`);
  // Laid out once, a row may be skipped again off screen (layout.css): one never marked is drawn on every change.
  const whole = await tab.run<number>(
    "document.querySelectorAll('.channel__messages[data-manual-anchor] .ac-msg:not([data-sized])').length",
  );
  return {
    whole,
    off: up.off + down.off,
    worst: Math.max(up.worst, down.worst),
    wall: up.wall,
    resized: up.resized + down.resized,
    frames: up.frames + down.frames,
    asks: up.asks,
  };
}

/**
 * Where the long channel rests while each older page lands: its very top, where Chromium never anchors and the app
 * moves the list itself, and a little below it, where the browser keeps whatever is first on screen in place.
 */
const REST = [0, 20];

interface RestScore {
  at: number;
  off: number;
  worst: number;
  /** Messages the list held once no more older ones came. */
  rows: number;
}

/** The long channel opened at its end, then wheeled up to each `REST` spot once per older page, resting as it lands. */
async function resting(tab: Tab, app: string, ids: Awaited<ReturnType<typeof seed>>) {
  const out: RestScore[] = [];
  for (const at of REST) {
    tab.at(`rest at ${at} px`, PHASE_MAX_MS);
    await tab.navigate(`${app}/org/${ids.orgId}/c/${ids.longChannelId}`);
    await tab.settle();
    const score = { at, off: 0, worst: 0, rows: 0 };
    for (let page = 0; page < 10 && score.rows < LONG_CHANNEL; page++) {
      const r = await tab.run<{ off: number; worst: number; asked: boolean; rows: number }>(`window.__rest(${at})`);
      score.off += r.off;
      score.worst = Math.max(score.worst, r.worst);
      score.rows = r.rows;
      if (!r.asked) break;
    }
    out.push(score);
  }
  await tab.take();
  return out;
}

/** What resting near the top got wrong: rows moving as an older page landed, or older pages stopping short. */
function restFaults(score: RestScore) {
  return [
    score.off > 0 &&
      `resting ${score.at} px from the top, rows on screen moved ${score.off} px as older messages landed (at most ${score.worst} px in a frame)`,
    score.rows < LONG_CHANNEL &&
      `resting ${score.at} px from the top, older messages stopped coming at ${score.rows} of ${LONG_CHANNEL}`,
  ].filter((x): x is string => Boolean(x));
}

/**
 * A long message written in a composer of each kind of conversation: the long channel, a DM, and a thread in its panel
 * over its channel (the page itself where the screen has no room for a panel). Pinned to its end, the end stays in view
 * while the box grows a line at a time and while keys take text away (measured again from "auto"). In the long channel,
 * wheeled up off the end, the first row on screen keeps its place while the box grows and loses text again. Returns
 * what went wrong; each draft is cleared after.
 */
async function typing(tab: Tab, app: string, ids: Awaited<ReturnType<typeof seed>>) {
  const frames = () => tab.run("new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))");
  /** Each key in turn, two frames after it: the largest of what `read` says. */
  const worstOf = async (keys: (() => Promise<unknown>)[], read: () => Promise<number>) => {
    let worst = 0;
    for (const key of keys) {
      await key();
      await frames();
      worst = Math.max(worst, await read());
    }
    return worst;
  };
  const lines = (n: number) =>
    Array.from({ length: n }, (_, i) => [
      () => tab.insertText(`linha ${i + 1} de uma resposta`),
      () => tab.press("Enter", true),
    ]).flat();
  const backspaces = (n: number) => Array.from({ length: n }, () => () => tab.press("Backspace"));
  const kinds = [
    { name: "the channel", open: () => tab.navigate(`${app}/org/${ids.orgId}/c/${ids.longChannelId}`) },
    { name: "the DM", open: () => tab.navigate(`${app}/org/${ids.orgId}/dm/agent/${ids.ninaId}`) },
    {
      name: "the thread",
      open: async () => {
        await tab.navigate(`${app}/org/${ids.orgId}/c/${ids.channelId}`);
        await tab.settle();
        if (!(await tab.run<boolean>("window.__shift.click('.thread-line')")))
          throw new Error("typing: no thread line to click");
      },
    },
  ];
  const faults: string[] = [];
  for (const kind of kinds) {
    tab.at(`typing in ${kind.name}`);
    await kind.open();
    await tab.settle();
    const scope = (await tab.run<boolean>("Boolean(document.querySelector('.thread-panel .ac-composer textarea'))"))
      ? ".thread-panel "
      : "";
    const list = `document.querySelector('${scope}.channel__messages')`;
    const box = `document.querySelector('${scope}.ac-composer textarea')`;
    const clear = () =>
      tab.run(
        `(() => { const b = ${box}; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(b, ''); b.dispatchEvent(new Event('input', { bubbles: true })); })()`,
      );
    if (
      !(await tab.run<boolean>(
        `(() => { const b = ${box}; b?.focus(); return Boolean(b) && document.activeElement === b; })()`,
      ))
    )
      throw new Error(`typing: no composer to type in, in ${kind.name}`);
    const fromEnd = () =>
      tab.run<number>(`(() => { const l = ${list}; return l.scrollHeight - l.scrollTop - l.clientHeight; })()`);
    const grown = await worstOf(lines(14), fromEnd);
    // A list with nothing to scroll can't jump: its seed would pass here while testing nothing.
    const range = await tab.run<number>(`(() => { const l = ${list}; return l.scrollHeight - l.clientHeight; })()`);
    if (range < 100)
      faults.push(`in ${kind.name}, the list scrolls ${Math.round(range)} px with the box grown: too short to test`);
    const offEnd = Math.max(grown, await worstOf(backspaces(4), fromEnd));
    if (offEnd > 1)
      faults.push(
        `in ${kind.name}, pinned to its end, the end went ${Math.round(offEnd)} px out of view while the box grew or lost text`,
      );
    await clear();
    await frames();
    if (kind !== kinds[0]) continue;
    // Off the end, as a person's wheel takes it there.
    await tab.run(
      `(() => { const l = ${list}; l.dispatchEvent(new WheelEvent('wheel', { deltaY: -150, bubbles: true })); l.scrollTop -= 150; })()`,
    );
    await frames();
    const top = `(() => { const l = ${list}; const edge = l.getBoundingClientRect().top; window.__typed ??= [...l.children].find((r) => r.getBoundingClientRect().bottom > edge + 1); return window.__typed.getBoundingClientRect().top; })()`;
    const before = await tab.run<number>(top);
    const moved = await worstOf([...lines(3), ...backspaces(3)], async () =>
      Math.abs((await tab.run<number>(top)) - before),
    );
    if (moved > 1)
      faults.push(
        `in ${kind.name}, off its end, rows on screen moved ${Math.round(moved)} px while the box grew or lost text`,
      );
    await clear();
  }
  await tab.take();
  return faults;
}

/**
 * What the desktop's screens leave in the browser, for a run without them: the app loaded, and its conversations saved.
 * The phone's then open from the saved copy and take the server's over it, as after the desktop's: a DM's header moves
 * only that way.
 */
async function visited(browser: Browser, app: string, ids: Awaited<ReturnType<typeof seed>>) {
  const tab = await openTab(browser, SIZES[0], { cookies: ids.cookie, origin: app });
  try {
    await tab.latency(0);
    const places = [`c/${ids.channelId}`, `dm/agent/${ids.ninaId}`, `c/${ids.longChannelId}`];
    for (const [i, place] of places.entries()) {
      tab.at(`visit ${i + 1}`);
      await tab.navigate(`${app}/org/${ids.orgId}/${place}`);
      await tab.guard(tab.settle());
      // The app saves every 15 s, or as its page is left: told so here, since a tab closed at once may save nothing.
      await tab.run("dispatchEvent(new Event('pagehide'))");
      const saved = () =>
        tab.run<number>(`new Promise((ok, fail) => {
          const open = indexedDB.open('agentes');
          open.onerror = () => fail(open.error);
          open.onsuccess = () => {
            const read = open.result.transaction('snapshot').objectStore('snapshot').get('chats');
            read.onsuccess = () => { open.result.close(); ok(JSON.parse(read.result ?? '{}').chats?.length ?? 0); };
          };
        })`);
      const until = Date.now() + SETTLE_MAX_MS;
      while ((await tab.guard(saved())) <= i) {
        if (Date.now() > until) throw new Error(`visit: the browser never saved ${place}`);
        await Bun.sleep(100);
      }
    }
  } finally {
    await tab.close();
  }
}

function flagValue(name: string) {
  const args = process.argv.slice(2);
  return args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
}

function report(results: Result[]) {
  const lines = [
    "| Size | Screen | Score | Shifts | Jumps | What moved most |",
    "| --- | --- | ---: | ---: | ---: | --- |",
    ...results.map(
      (r) =>
        `| ${r.size} | ${r.screen} | ${r.score.total.toFixed(4)} | ${r.score.shifts} | ${r.score.jumps} | ${r.score.worst
          .slice(0, 3)
          .map(
            (w) =>
              `${w.kind} ${w.value.toFixed(4)} at ${w.at} ms: ${w.sources.slice(0, 3).join(", ")}${w.where ? ` (${w.where})` : ""}`,
          )
          .join("<br>")
          .replaceAll("|", "\\|")} |`,
    ),
  ];
  return lines.join("\n");
}

async function main() {
  const noAnchoring = process.argv.includes("--no-anchoring");
  const sizes = noAnchoring ? [] : sizesAsked(process.argv.slice(2));
  const whole = sizes.length === SIZES.length;
  const out = mkdtempSync(join(tmpdir(), "shifts-"));
  // Its pictures are only for people to look at. Rastered whole, one now and then never came, and the tab drew no frame
  // again: the scroll that followed hung until the check gave up.
  const browser = await launch(findChrome(), join(out, "profile"), false, false);
  try {
    // Once over CI's machines: what it proves is the measure, the same for all.
    const proveOnly = process.argv.includes("--self-test");
    if (whole || noAnchoring || proveOnly) await selfTest(browser);
    if (proveOnly) {
      console.log("Self-test passed");
      return;
    }
    const web = flagValue("--web") ?? join(ROOT, "apps/web/dist");
    if (!(await Bun.file(join(web, "index.html")).exists()))
      throw new Error(`No built web app in ${web}: build it first`);
    // The server and its seed only now: the self-test and the check's own test need neither.
    const { createTestServer } = await import("../../apps/server/test/harness");
    const { seed } = await import("../../apps/server/test/shifts-seed");
    const t = await createTestServer({ webDir: web, signedBlobs: false, env: { PUBLIC_URL: "http://localhost:3999" } });
    const server = Bun.serve({
      port: 3999,
      hostname: "127.0.0.1",
      fetch: (req, srv) => t.realtime.fetch(req, srv, (r) => t.app.fetch(r)),
      websocket: t.realtime.websocket,
    });
    try {
      const ids = await seed(t, "http://localhost:3999");
      if (process.argv.includes("--thread-approval")) {
        const origin = "http://localhost:3999";
        const dm = `${origin}/org/${ids.orgId}/dm/agent/${ids.ninaId}`;
        for (const size of sizes) {
          const tab = await openTab(browser, size, { cookies: ids.cookie, origin });
          try {
            await tab.navigate(dm);
            await tab.settle();
            await tab.guard(threadApproval(tab, size.name, dm, ids));
          } finally {
            await tab.close();
          }
        }
        return;
      }
      const results: Result[] = [];
      const scrolls: {
        size: string;
        manualAnchor: boolean;
        score: ScrollScore;
        rests: RestScore[];
        typed: string[];
      }[] = [];
      const runs = [
        ...sizes.map((size) => ({ size, manualAnchor: false })),
        ...(whole || noAnchoring ? [{ size: SIZES[0], manualAnchor: true }] : []),
      ];
      if (!sizes.includes(SIZES[0])) await visited(browser, "http://localhost:3999", ids);
      for (const { size, manualAnchor } of runs) {
        const options = { cookies: ids.cookie, origin: "http://localhost:3999", manualAnchor };
        const tab = await openTab(browser, size, options);
        let score: ScrollScore;
        let rests: RestScore[];
        let typed: string[];
        try {
          if (!manualAnchor) results.push(...(await tab.guard(screens(tab, size, "http://localhost:3999", ids))));
          score = await tab.guard(scrolling(tab, "http://localhost:3999", ids));
          rests = await tab.guard(resting(tab, "http://localhost:3999", ids));
          typed = await tab.guard(typing(tab, "http://localhost:3999", ids));
        } finally {
          await tab.close();
        }
        if (!manualAnchor) {
          const pictures = await openTab(browser, size, options);
          try {
            results.push(...(await pictures.guard(screens(pictures, size, "http://localhost:3999", ids, true))));
          } finally {
            await pictures.close();
          }
        }
        scrolls.push({ size: size.name, manualAnchor, score, rests, typed });
      }
      const scrollTable = [
        "| Size | Scroll anchoring | Frames | Moved by itself (px) | Waits at the top (frames) | Rows drawn late | Never skipped | Older pages: asked at (px from the top), answered in (ms), top reached in (ms), drawn after (frames) | Resting as older pages land: moved (px) |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |",
        ...scrolls.map(
          (r) =>
            `| ${r.size} | ${r.manualAnchor ? "none (as Safari)" : "Chromium's"} | ${r.score.frames} | ${r.score.off} | ${r.score.wall} | ${r.score.resized} | ${r.manualAnchor ? r.score.whole : "-"} | ${(r.score.asks ?? []).map((a) => `${a.top}, ${a.ms}, ${a.lead}, ${a.drawn}`).join("; ")} | ${r.rests.map((x) => `${x.off} at ${x.at} px`).join(", ")} |`,
        ),
      ].join("\n");
      const table = `${report(results)}\n\n## Scrolling a long channel\n\n${scrollTable}`;
      console.log(table);
      const file = flagValue("--report");
      if (file) writeFileSync(file, `# Layout shifts\n\n${table}\n`);
      const over = results.filter((r) => r.score.total > LIMIT);
      for (const r of over) console.error(`OVER ${r.size} ${r.screen}: ${r.score.total.toFixed(4)} > ${LIMIT}`);
      const faulty = scrolls.flatMap((r) =>
        [...scrollFaults(r.score, r.manualAnchor), ...r.rests.flatMap(restFaults), ...r.typed].map(
          (f) => `SCROLL ${r.size}${r.manualAnchor ? " (no anchoring)" : ""}: ${f}`,
        ),
      );
      for (const f of faulty) console.error(f);
      process.exitCode = over.length || faulty.length ? 1 : 0;
    } finally {
      server.stop(true);
      await t.close();
    }
  } finally {
    browser.close();
    rmSync(out, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await main();
  // As `check.ts`: a closed Chrome sometimes keeps the process waiting on macOS.
  process.exit();
}
