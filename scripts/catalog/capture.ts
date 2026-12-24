/**
 * Pictures every story of a built catalog in headless Chrome, in each of its modes (`modes.ts`), and writes the
 * pictures' hashes to a manifest and each picture to a file named by its hash. Chrome comes from CHROME_BIN, or one
 * found on the machine, over plain DevTools Protocol.
 *
 *   bun scripts/catalog/capture.ts --site <built catalog dir> --out <dir> [--only <glob>] [--ids <file>] [--slow n]
 *     [--browsers n] [--first <manifest> [--retakes n]]
 *
 * `--ids` names a file of exact story ids, one per line: only those stories are pictured. `--slow` runs the pages on a
 * CPU n times slower, as a slower machine would: a story drawn from how long the page took (a phase from
 * `performance.now()`, a race with a load) then looks different, where a steady one doesn't.
 *
 * A story that throws, shows Storybook's error screen, logs an uncaught exception or stops answering gets `{ error }`
 * instead of a picture; one whose two pictures differ, twice, gets `{ unstable: true }` and where they differ
 * (`differs`). Neither fails the run. A story's first take that ends in an error is tried once more in the same tab
 * before it is recorded: pictured then, it is listed in `<out>/second-tries.txt` with the first try's error.
 *
 * `--first` names the manifest of a first take of the same stories (its pictures beside it): a picture that differs
 * from the first take's records where (`differs`). Two takes that differ are both kept, never under a hash:
 * `<out>/pictures/takes/<story id>.<mode>.1.png` and `.2.png`, the earlier take first. `--retakes n`: a picture that
 * does not repeat the first take is taken again, up to n times, before it is kept as it is (`retakes`: how many).
 *
 * A picture on a plain page is trimmed to what is drawn on it. A story that shows a whole window (a sign-in card on one
 * colour) marks any element with `data-whole-window`: its picture keeps the window, and where the card sits in it.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { arch, platform, tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { findChrome, launch } from "../geometry/check";
import { type Mode, modesFor } from "./modes";
import { contentBox, type Difference, decode, difference } from "./png";

/**
 * `flat`: the picture is one colour, the story draws nothing (on an unstable one: it was, in the first take). `differs`:
 * where two takes differ, in picture pixels: the two pictures in a row of an unstable one, or this take and the first
 * take (`--first`). `retakes`: how many times it was taken again because it did not repeat the first take.
 */
export type Shot =
  | { hash: string; width: number; height: number; flat?: true; differs?: Difference; retakes?: number }
  | { unstable: true; flat?: true; differs?: Difference; retakes?: number }
  | { error: string };

export type Manifest = {
  version: 1;
  commit: string;
  environment: { chrome: string; os: string; fonts: string };
  modes: { id: string; theme: "light" | "dark"; width: number; scale: number; locale: string }[];
  stories: {
    id: string;
    title: string;
    name: string;
    file: string;
    tags: string[];
    shots: Record<string, Shot>;
  }[];
};

type Entry = { id: string; title: string; name: string; importPath: string; tags?: string[]; type?: string };

/** The instant every story sees as now. */
export const FIXED_TIME = "2026-10-14T13:44:00Z";
/** How long a story may take to render and finish its `play` function. */
const SETTLE_MS = Number(process.env.CATALOG_SETTLE_MS) || 20_000;
const MARGIN = 24;
export const CATALOG_PORT = 6106;
const MAX_HEIGHT = 4000;

/** The stories in a Storybook `index.json`, docs pages left out, narrowed by a glob and by exact ids. */
export function storiesOf(index: { entries: Record<string, Entry> }, only?: string, ids?: string[]) {
  const glob = only ? new Bun.Glob(only) : null;
  const named = ids ? new Set(ids) : null;
  return Object.values(index.entries)
    .filter((e) => (e.type ?? "story") === "story")
    .filter((e) => !glob || glob.match(e.id) || glob.match(`${e.title}/${e.name}`))
    .filter((e) => !named || named.has(e.id))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export const storyUrl = (base: string, id: string, mode: Mode) =>
  `${base}/iframe.html?id=${encodeURIComponent(id)}&viewMode=story&globals=theme:${mode.theme}${mode.locale === "en" ? "" : `;locale:${mode.locale}`}`;

/** Width and height from a PNG's header. */
export function pngSize(png: Uint8Array) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/**
 * Runs in every page before its own scripts: a fixed clock, a seeded `Math.random`, no motion, no caret, the theme on
 * `<html>`, and a record of what Storybook's preview channel says about the story (`window.__catalog`).
 */
function prepare(fixedTime: string) {
  const fixed = Date.parse(fixedTime);
  const RealDate = Date;
  class FixedDate extends RealDate {
    constructor(...args: unknown[]) {
      // @ts-expect-error: Date's overloads, forwarded as given.
      super(...(args.length ? args : [fixed]));
    }
    static override now() {
      return fixed;
    }
  }
  window.Date = FixedDate as DateConstructor;
  let seed = 0x9e3779b9;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const state = { rendered: false, finished: false, stale: false, errors: [] as string[] };
  (window as unknown as { __catalog: typeof state }).__catalog = state;
  const describe = (e: unknown): string => {
    const x = (Array.isArray(e) ? e[0] : e) as { message?: string; title?: string; description?: string } | undefined;
    return String(x?.message ?? x?.title ?? x?.description ?? JSON.stringify(e)).slice(0, 500);
  };
  type Channel = { on: (event: string, fn: (payload: unknown) => void) => void };
  const watch = (channel: Channel | undefined) => {
    if (!channel?.on) return;
    channel.on("storyRendered", () => {
      state.rendered = true;
    });
    // Last of a story's events, after its `play` function: `storyRendered` comes before `afterEach`.
    channel.on("storyFinished", () => {
      state.finished = true;
    });
    for (const event of [
      "storyErrored",
      "storyThrewException",
      "playFunctionThrewException",
      "unhandledErrorsWhilePlaying",
      "storyMissing",
    ]) {
      channel.on(event, (payload) => state.errors.push(`${event}: ${describe(payload)}`));
    }
  };
  // The preview installs its channel by assigning this global, before it renders anything.
  let channel: Channel | undefined;
  Object.defineProperty(window, "__STORYBOOK_ADDONS_CHANNEL__", {
    configurable: true,
    get: () => channel,
    set: (next: Channel | undefined) => {
      channel = next;
      watch(next);
    },
  });
  window.addEventListener("error", (e) => {
    // Chrome reports this one for a layout that settles over two frames; it is no fault of the story.
    if (!/ResizeObserver loop/.test(e.message)) state.errors.push(`Uncaught: ${e.message}`);
  });
  window.addEventListener("unhandledrejection", (e) => state.errors.push(`Unhandled rejection: ${describe(e.reason)}`));

  const theme = /(?:^|;)theme:(\w+)/.exec(new URLSearchParams(location.search).get("globals") ?? "")?.[1] ?? "light";
  const style = document.createElement("style");
  style.textContent =
    "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}";
  const onRoot = (fn: (html: HTMLElement) => void) => {
    if (document.documentElement) return fn(document.documentElement);
    const watcher = new MutationObserver(() => {
      if (!document.documentElement) return;
      watcher.disconnect();
      fn(document.documentElement);
    });
    watcher.observe(document, { childList: true });
  };
  onRoot((html) => {
    html.dataset.theme = theme;
    html.append(style);
  });
}

/**
 * The box to picture, in page pixels: every visible box (what a portal opened outside the root too) and the story
 * root, with a margin, inside the page (a box clipped by an inner scroll container still reports its whole rect) and
 * at most `MAX_HEIGHT` tall.
 */
function paintedBox(margin: number, maxHeight: number) {
  const root = document.getElementById("storybook-root") ?? document.body;
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  const add = (r: DOMRect) => {
    if (!r.width || !r.height) return;
    left = Math.min(left, r.left + scrollX);
    top = Math.min(top, r.top + scrollY);
    right = Math.max(right, r.right + scrollX);
    bottom = Math.max(bottom, r.bottom + scrollY);
  };
  add(root.getBoundingClientRect());
  for (const el of document.body.querySelectorAll("*")) {
    const s = getComputedStyle(el);
    if (s.visibility !== "visible" || s.opacity === "0") continue;
    for (const r of el.getClientRects()) add(r);
  }
  const width = document.documentElement.clientWidth;
  const height = Math.max(document.documentElement.scrollHeight, innerHeight);
  if (!Number.isFinite(left)) return { x: 0, y: 0, width, height: 1 };
  const x = Math.max(0, Math.floor(left - margin));
  const y = Math.max(0, Math.floor(top - margin));
  return {
    x,
    y,
    width: Math.max(1, Math.min(width, Math.ceil(right + margin)) - x),
    height: Math.max(1, Math.min(y + maxHeight, height, Math.ceil(bottom + margin)) - y),
  };
}

type Browser = Awaited<ReturnType<typeof launch>>;

/**
 * No motion, and the system's colour scheme the mode's theme: what follows the system rather than the app's own theme
 * (the desktop cover's report panel) is dark in a dark picture.
 */
function emulateMedia(call: (method: string, params: object) => Promise<unknown>, theme: Mode["theme"]) {
  return call("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-reduced-motion", value: "reduce" },
      { name: "prefers-color-scheme", value: theme },
    ],
  });
}

/** A tab of `browser`; of a phone's (`launch` with `touch`), with touch emulation on, never turned off. */
export async function openTab(browser: Browser, slow = 1, touch = false) {
  const { targetId } = await browser.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await browser.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
  const call = <T = Record<string, never>>(method: string, params: object = {}) =>
    browser.send<T>(method, params, sessionId);
  if (touch) await call("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  const run = async <T>(expression: string): Promise<T> => {
    const r = await call<{ result: { value: T }; exceptionDetails?: { exception?: { description?: string } } }>(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
    );
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "evaluate failed");
    return r.result.value;
  };
  await call("Page.enable");
  // Every tab takes focus as the one in front does: without it the page sends no focus events, a dialog can't hold the
  // focus in, and what a story types lands in a field behind the dialog.
  await call("Emulation.setFocusEmulationEnabled", { enabled: true });
  await call("Page.addScriptToEvaluateOnNewDocument", { source: `(${prepare})(${JSON.stringify(FIXED_TIME)})` });
  await emulateMedia(call, "light");
  if (slow > 1) await call("Emulation.setCPUThrottlingRate", { rate: slow });
  return { call, run, slow, targetId };
}

/** What `work` gives, or null when it takes longer than `ms`: the work is then left behind, never awaited again. */
async function within<T>(ms: number, work: Promise<T>): Promise<T | null> {
  let timer: Timer | undefined;
  const late = new Promise<null>((ok) => {
    timer = setTimeout(ok, ms, null);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

type Tab = Awaited<ReturnType<typeof openTab>>;
/** A story's shot in one look. `secondTry`: the first try's error, when it was pictured on a second try. */
type Taken = { shot: Shot; png?: Buffer; secondTry?: string };
type Settled = { done: boolean; rendered: boolean; errors: string[]; errorScreen: boolean } | null;

/**
 * Opens the story and waits until it rendered and its `play` function finished or threw, on a slowed CPU for as many
 * times longer.
 */
export async function settle(tab: Tab, url: string) {
  await tab.run("window.__catalog && (window.__catalog.stale = true)");
  await tab.call("Page.navigate", { url });
  const ask = `(() => {
    const s = window.__catalog;
    if (!s || s.stale) return null;
    const errorScreen = !!document.body && document.body.classList.contains("sb-show-errordisplay");
    return { done: s.finished || errorScreen || s.errors.length > 0, rendered: s.rendered, errors: s.errors, errorScreen };
  })()`;
  const budget = SETTLE_MS * tab.slow;
  const until = Date.now() + budget;
  let last: Settled = null;
  while (Date.now() < until) {
    last = await tab.run<Settled>(ask);
    if (last?.done) break;
    await Bun.sleep(50);
  }
  if (last?.errors.length) return last.errors.join("\n");
  if (last?.errorScreen) return "Storybook showed its error screen";
  // A Storybook without `storyFinished` says no more than that the story rendered.
  if (!last?.done && !last?.rendered) return `The story did not finish rendering in ${budget / 1000} s`;
  return null;
}

type Clip = { x: number; y: number; width: number; height: number };

/**
 * `clip` narrowed to `box`, what its screenshot draws (in screenshot pixels, `scale` of them to a CSS px), with
 * `margin` CSS px of page around and never past `clip`. Null when nothing is trimmed: a screen, a flat picture, or
 * less than 8 CSS px saved on every side.
 */
export function trimmed(clip: Clip, box: ReturnType<typeof contentBox>, scale: number, margin = MARGIN): Clip | null {
  if (!box || box === "flat") return null;
  const left = Math.max(clip.x, clip.x + Math.floor(box.x / scale) - margin);
  const top = Math.max(clip.y, clip.y + Math.floor(box.y / scale) - margin);
  const right = Math.min(clip.x + clip.width, clip.x + Math.ceil((box.x + box.width) / scale) + margin);
  const bottom = Math.min(clip.y + clip.height, clip.y + Math.ceil((box.y + box.height) / scale) + margin);
  const saved = Math.max(left - clip.x, top - clip.y, clip.x + clip.width - right, clip.y + clip.height - bottom);
  return saved >= 8 ? { x: left, y: top, width: right - left, height: bottom - top } : null;
}

/**
 * Runs in the page, on a picture of it with see-through pixels (`png`, `clip`, at `scale`): the same picture over the
 * colour the page has where it is most see-through, so that no pixel is. On Linux, headless Chrome leaves what is
 * outside the rounded corners of a pane that scrolls undrawn.
 */
async function overPage(png: string, clip: Clip, scale: number) {
  const image = new Image();
  image.src = `data:image/png;base64,${png}`;
  await image.decode();
  const { width, height } = image;
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  const g = canvas.getContext("2d") as CanvasRenderingContext2D;
  g.drawImage(image, 0, 0);
  const { data } = g.getImageData(0, 0, width, height);
  let most = 3;
  for (let i = 3; i < data.length; i += 4) if ((data[i] as number) < (data[most] as number)) most = i;
  const at = most >> 2;
  const x = clip.x + ((at % width) + 0.5) / scale;
  const y = clip.y + (Math.floor(at / width) + 0.5) / scale;
  // The topmost background there with no alpha, the body's (which fills the page) after those, or Chrome's own white.
  const colors = [...document.elementsFromPoint(x, y), document.body].map((el) => getComputedStyle(el).backgroundColor);
  g.globalCompositeOperation = "destination-over";
  g.fillStyle = colors.find((color) => !/rgba|\//.test(color)) ?? "#fff";
  g.fillRect(0, 0, width, height);
  return canvas.toDataURL().replace(/^.*,/, "");
}

/** What `clip` of the page shows, as a PNG in base64 with no see-through pixel. */
export async function screenshot(tab: Tab, clip: Clip, scale: number, captureBeyondViewport = false) {
  const { data } = await tab.call<{ data: string }>("Page.captureScreenshot", {
    format: "png",
    clip: { ...clip, scale: 1 },
    captureBeyondViewport,
  });
  // A PNG's byte 25 is its colour type. Chrome writes 6, with alpha, only for a picture that needs it.
  if (Buffer.from(data.slice(0, 36), "base64")[25] !== 6) return data;
  return tab.run<string>(`(${overPage})(${JSON.stringify(data)}, ${JSON.stringify(clip)}, ${scale})`);
}

/** Where a story's two takes that differ are kept: never named by a hash, so never taken for a picture. */
export const takesOf = (pictures: string, story: string, mode: string) =>
  [1, 2].map((n) => join(pictures, "takes", `${story}.${mode}.${n}.png`)) as [string, string];

/**
 * The same picture twice (or after one retry) of what is painted, trimmed to what is drawn, and whether it is one flat
 * colour; else the last two, which differ.
 */
async function stablePicture(
  tab: Tab,
  mode: Mode,
): Promise<{ png: Buffer; flat: boolean } | { takes: [Buffer, Buffer] }> {
  // A focused field wider than the window scrolls the page sideways, and the box starts at the page's left edge.
  const { whole, ...painted } = await tab.run<Clip & { whole: boolean }>(`(async () => {
    scrollTo(0, 0);
    await document.fonts.ready;
    await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
    return { ...(${paintedBox})(${MARGIN}, ${MAX_HEIGHT}), whole: !!document.querySelector("[data-whole-window]") };
  })()`);
  // Only when it must: it resizes the window for the shot, which a `100vh` screen would follow. Every shot of a story
  // keeps the first one's choice, so the trimmed box is measured on the same layout.
  const beyond = painted.y + painted.height > mode.height;
  const shot = (clip: Clip) => screenshot(tab, clip, mode.scale, beyond);
  const twice = async (clip: Clip): Promise<{ same: string } | { takes: [Buffer, Buffer] }> => {
    let a = await shot(clip);
    let b = await shot(clip);
    if (a !== b) {
      a = b;
      b = await shot(clip);
    }
    return a === b ? { same: a } : { takes: [Buffer.from(a, "base64"), Buffer.from(b, "base64")] };
  };
  // Measured on a settled picture only: a late image or font would otherwise be cut by the trimmed clip.
  const full = await twice(painted);
  if ("takes" in full) return full;
  let box: ReturnType<typeof contentBox> = null;
  try {
    box = contentBox(decode(Buffer.from(full.same, "base64")));
  } catch {
    // A PNG the decoder doesn't read is pictured untrimmed.
  }
  const clip = whole ? null : trimmed(painted, box, mode.scale);
  const png = clip ? await twice(clip) : full;
  return "takes" in png ? png : { png: Buffer.from(png.same, "base64"), flat: box === "flat" };
}

function environment(chrome: string) {
  let fonts = "unknown";
  if (Bun.which("fc-list")) {
    const list = execFileSync("fc-list", ["--format", "%{family}|%{style}|%{fontversion}\\n"], { encoding: "utf8" });
    fonts = createHash("sha256")
      .update([...new Set(list.split("\n"))].sort().join("\n"))
      .digest("hex")
      .slice(0, 16);
  }
  return { chrome, os: `${platform()}-${arch()}`, fonts };
}

function commitHere() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

/**
 * The catalog on one fixed address, so a story that prints the page's own (an account menu's "on 127.0.0.1:6106")
 * looks the same on every run; on any free port, with a line in the log, only when that one is taken.
 */
export function serve(site: string) {
  const root = resolve(site);
  const on = (port: number) => Bun.serve({ port, hostname: "127.0.0.1", fetch: answer });
  async function answer(req: Request) {
    const path = resolve(root, `.${decodeURIComponent(new URL(req.url).pathname)}`);
    if (path !== root && !path.startsWith(root + sep)) return new Response("", { status: 403 });
    const file = Bun.file(path === root ? join(root, "index.html") : path);
    if (!(await file.exists())) return new Response("", { status: 404 });
    // The built files can't change during a run: Chrome keeps the app's scripts (and their compiled code) for the
    // next story. The page and the index are read fresh.
    const fresh = ["iframe.html", "index.json"].includes(basename(path));
    return new Response(file, {
      headers: { "cache-control": fresh ? "no-store" : "public, max-age=31536000, immutable" },
    });
  }
  try {
    return on(CATALOG_PORT);
  } catch {
    const server = on(0);
    console.error(`Port ${CATALOG_PORT} is taken: the catalog is served on ${server.port}, which pictures may show.`);
    return server;
  }
}

/**
 * A catalog broken as a whole (no story renders) would spend a second settle on every look: a run spends this many
 * second tries, then records a first error as it comes.
 */
const SECOND_TRIES = 25;

export async function capture(opts: {
  site: string;
  out: string;
  only?: string;
  ids?: string[];
  slow?: number;
  browsers: number;
  first?: string;
  retakes?: number;
  /** How many second tries one run may spend (`SECOND_TRIES` when left out). */
  secondTries?: number;
}) {
  const index = JSON.parse(readFileSync(join(opts.site, "index.json"), "utf8"));
  const shotsIn = (file?: string) =>
    new Map(
      (file ? (JSON.parse(readFileSync(file, "utf8")) as Manifest) : null)?.stories.flatMap((s) =>
        Object.entries(s.shots).map(([mode, shot]) => [`${s.id} ${mode}`, shot]),
      ),
    );
  const firstShots = shotsIn(opts.first);
  const keep = (story: string, mode: string, takes: [Uint8Array, Uint8Array]) => {
    const [one, two] = takesOf(join(opts.out, "pictures"), story, mode);
    writeFileSync(one, takes[0]);
    writeFileSync(two, takes[1]);
    try {
      return difference(decode(takes[0]), decode(takes[1]));
    } catch {
      // Kept without a box when the decoder doesn't read them.
      return null;
    }
  };
  const stories = storiesOf(index, opts.only, opts.ids);
  const jobs = stories.flatMap((story) => modesFor(story.tags ?? []).map((mode) => ({ story, mode })));
  const shots = new Map<string, Record<string, Shot>>(stories.map((s) => [s.id, {}]));
  const secondTries: string[] = [];
  let triesLeft = opts.secondTries ?? SECOND_TRIES;
  mkdirSync(join(opts.out, "pictures", "takes"), { recursive: true });

  const server = serve(opts.site);
  const base = `http://127.0.0.1:${server.port}`;
  const bin = findChrome();
  const profiles: string[] = [];
  /** Every Chrome started: a desktop's and a phone's for each worker, as it needs them, and any started in place of one. */
  const browsers: Browser[] = [];
  let product = "";
  const start = async (touch: boolean) => {
    const profile = mkdtempSync(join(tmpdir(), "catalog-chrome-"));
    profiles.push(profile);
    const browser = await launch(bin, profile, touch);
    browsers.push(browser);
    product ||= (await browser.send<{ product: string }>("Browser.getVersion")).product;
    return browser;
  };
  try {
    // A page that stops answering (a script that never yields, a navigation that never ends) would hold its worker
    // for good: each take gets a limit, past which its tab is thrown away, and its Chrome too when that no longer
    // answers.
    const limit = SETTLE_MS * (opts.slow ?? 1) + 30_000;
    const take = async (tab: Tab, story: Entry, mode: Mode, resize: boolean): Promise<Taken | null> => {
      if (resize) {
        const { width, height, scale: deviceScaleFactor } = mode;
        await tab.call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor, mobile: false });
      }
      // Before the first take, so a retake in the same tab draws in the same theme and media.
      await emulateMedia(tab.call, mode.theme);
      const key = `${story.id} ${mode.id}`;
      const before = firstShots.get(key);
      // Only the first take's picture is a repeat: a story that races may draw the base's on one take and another on the
      // next, and must stay unstable.
      const repeat = before && "hash" in before ? before.hash : null;
      let taken: Awaited<ReturnType<typeof stablePicture>> | undefined;
      let retakes = 0;
      let firstError: string | undefined;
      const once = () =>
        within(
          limit,
          (async () => {
            const error = await settle(tab, storyUrl(base, story.id, mode));
            return error ? { error } : await stablePicture(tab, mode);
          })(),
        );
      for (let n = 0; n <= (repeat ? (opts.retakes ?? 0) : 0); n++) {
        let one = await once();
        // A play function's wait that runs out on a busy machine fails once and passes on the next load: the first
        // take gets one second try. Broken twice, it keeps the first error, the one a person goes and reads.
        if (n === 0 && one && "error" in one && triesLeft > 0) {
          if (--triesLeft === 0)
            console.error(`No second try is left in this run (${opts.secondTries ?? SECOND_TRIES} used).`);
          firstError = one.error;
          one = await once();
        }
        if (!one) return null;
        // A retake that breaks (a timeout on the slowed CPU) leaves the last good take.
        if ("error" in one) {
          if (!taken) return { shot: { error: firstError ?? one.error } };
          break;
        }
        taken = one;
        retakes = n;
        if ("png" in one && createHash("sha256").update(one.png).digest("hex") === repeat) break;
      }
      if (!taken) throw new Error("No take");
      const again = retakes ? { retakes } : {};
      const tried = firstError ? { secondTry: firstError } : {};
      if ("takes" in taken) {
        const where = keep(story.id, mode.id, taken.takes);
        return { shot: { unstable: true, ...(where ? { differs: where } : {}), ...again }, ...tried };
      }
      const { png, flat } = taken;
      const hash = createHash("sha256").update(png).digest("hex");
      let where: Difference | null = null;
      if (before && "hash" in before && before.hash !== hash && opts.first) {
        const earlier = join(dirname(opts.first), "pictures", `${before.hash}.png`);
        if (existsSync(earlier)) where = keep(story.id, mode.id, [readFileSync(earlier), png]);
      }
      return {
        shot: {
          hash,
          ...pngSize(png),
          ...(flat ? { flat: true as const } : {}),
          ...(where ? { differs: where } : {}),
          ...again,
        },
        png,
        ...tried,
      };
    };
    /** A worker's Chrome for a desktop or for a phone (`touch`), its tab, and the size the tab was last set to. */
    type Seat = { browser: Browser; tab: Tab; size: string };
    const seat = async (touch: boolean): Promise<Seat> => {
      const browser = await start(touch);
      return { browser, tab: await openTab(browser, opts.slow, touch), size: "" };
    };
    const freshTab = async ({ browser, tab: dead }: Seat, touch: boolean): Promise<Seat> => {
      const closed = await within(
        5_000,
        browser.send("Target.closeTarget", { targetId: dead.targetId }).catch(() => null),
      );
      const tab =
        closed &&
        (await within(
          10_000,
          openTab(browser, opts.slow, touch).catch(() => null),
        ));
      if (tab) return { browser, tab, size: "" };
      browser.close(9);
      const started = await within(60_000, seat(touch));
      if (!started) throw new Error("A Chrome started in place of one that stopped answering did not answer in 60 s");
      return started;
    };
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.max(1, Math.min(opts.browsers, jobs.length)) }, async () => {
        const seats = new Map<boolean, Seat>();
        for (let job = jobs[next++]; job; job = jobs[next++]) {
          const { story, mode } = job;
          const record = shots.get(story.id) as Record<string, Shot>;
          const mine = seats.get(mode.touch) ?? (await seat(mode.touch));
          seats.set(mode.touch, mine);
          const resize = mine.size !== mode.id.replace(/^\w+-/, "");
          mine.size = mode.id.replace(/^\w+-/, "");
          // Past every take's limit (a second try, retakes), for what a take's own limit doesn't cover (the resize).
          const done = await within<Taken | null>(
            limit * (3 + (opts.retakes ?? 0)),
            take(mine.tab, story, mode, resize).catch((e) => ({
              shot: { error: `Capture failed: ${(e as Error).message}` },
            })),
          );
          if (!done) {
            record[mode.id] = { error: `The page stopped answering: no picture after ${limit / 1000} s` };
            seats.set(mode.touch, await freshTab(mine, mode.touch));
            continue;
          }
          if ("hash" in done.shot && done.png)
            writeFileSync(join(opts.out, "pictures", `${done.shot.hash}.png`), done.png);
          record[mode.id] = done.shot;
          if (done.secondTry)
            secondTries.push(`${story.title}/${story.name} (${mode.id}): ${done.secondTry.split("\n")[0]}`);
        }
      }),
    );

    // A run with nothing to picture started no Chrome, and still names the one it would have used.
    if (!product) await start(false);
    const used = [...new Map(jobs.map(({ mode }) => [mode.id, mode])).values()];
    const manifest: Manifest = {
      version: 1,
      commit: commitHere(),
      environment: environment(product),
      modes: used.map(({ id, theme, width, scale, locale }) => ({ id, theme, width, scale, locale })),
      stories: stories.map((s) => ({
        id: s.id,
        title: s.title,
        name: s.name,
        file: s.importPath,
        tags: s.tags ?? [],
        shots: shots.get(s.id) as Record<string, Shot>,
      })),
    };
    writeFileSync(join(opts.out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    writeFileSync(join(opts.out, "second-tries.txt"), secondTries.sort().join("\n") + (secondTries.length ? "\n" : ""));
    return manifest;
  } finally {
    for (const b of browsers) b.close();
    server.stop(true);
    for (const p of profiles) rmSync(p, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      site: { type: "string" },
      out: { type: "string" },
      only: { type: "string" },
      ids: { type: "string" },
      slow: { type: "string" },
      browsers: { type: "string" },
      first: { type: "string" },
      retakes: { type: "string" },
    },
  });
  if (!values.site || !values.out) {
    throw new Error(
      "Usage: capture.ts --site <built catalog dir> --out <dir> [--only <glob>] [--ids <file>] [--slow n] [--browsers n] [--first <manifest> [--retakes n]]",
    );
  }
  const started = Date.now();
  const manifest = await capture({
    site: values.site,
    out: values.out,
    only: values.only,
    ids: values.ids
      ? readFileSync(values.ids, "utf8")
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
      : undefined,
    slow: Number(values.slow) || 1,
    browsers: Number(values.browsers) || 2,
    first: values.first,
    retakes: Number(values.retakes) || 0,
  });
  const all = manifest.stories.flatMap((s) => Object.values(s.shots));
  const count = (test: (s: Shot) => boolean) => all.filter(test).length;
  const secondTries = readFileSync(join(values.out, "second-tries.txt"), "utf8").split("\n").filter(Boolean).length;
  console.log(
    `${manifest.stories.length} stories, ${all.length} pictures: ${count((s) => "hash" in s)} taken, ${count((s) => "unstable" in s)} unstable, ${count((s) => "error" in s)} broken, ${all.reduce((n, s) => n + ("retakes" in s ? (s.retakes ?? 0) : 0), 0)} retakes, ${secondTries} on a second try, in ${Math.round((Date.now() - started) / 1000)} s`,
  );
  // A killed Chrome's helpers (a crash reporter, an updater) may still hold its log's pipe, which keeps this process
  // waiting on it after the work is done.
  process.exit(0);
}
