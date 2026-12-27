/**
 * Lays out the screens `capture.ts` saved in headless Chromium, with the app's real CSS, at each width, and runs
 * `rules.js` on them. No dev server. Fails on an offender that isn't in `baseline.json`.
 *
 *   GEOMETRY_OUT=<states dir> bun test --preload ./scripts/geometry/capture.ts apps/web packages/ui
 *   bun run check:geometry <states dir> [--report <file>] [--update | --prune] [--text-size xs,xl] [--shard 2/4]
 *
 * `--update` rewrites the baseline: after fixing offenders, or to accept one the rules got wrong. `--prune`, on a whole
 * run only, drops the entries nothing hits any more and fails when there were any (the weekly geometry-baseline
 * workflow): the pull requests' slices can't tell an entry is gone, so without it the baseline never shrinks. `--text-size` lays a
 * screen with messages out again at those steps of Tamanho do texto (`html[data-text-size]`), the only screens it
 * changes. `--shard` lays out one slice of the screens coverage picks, so CI splits the check over runners at once:
 * each runner reads every screen, picks the same ones, and measures its slice. Chromium comes from CHROME_BIN, or a Chrome found on the machine, over plain DevTools Protocol: the check
 * needs no browser library.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

const HERE = import.meta.dir;
const ROOT = join(HERE, "../..");
const WEB = join(ROOT, "apps/web");
const BASELINE = join(HERE, "baseline.json");
const USAGE = "<states dir> [--report <file>] [--update | --prune] [--text-size xs,xl] [--shard 2/4]";
/** A desktop, the narrowest phone, and the common one: a row can fit at 320 and still squeeze its words at 390. */
const WIDTHS = [1280, 320, 390];
/**
 * One browser each: tabs on the same file:// origin share a renderer, so they'd lay out one at a time.
 * `GEOMETRY_BROWSERS` raises it on a machine with more cores to spare (CI's runner).
 */
const BROWSERS = Math.max(1, Number(process.env.GEOMETRY_BROWSERS) || 4);
/**
 * Fewer than this means the capture broke, and an empty run must not read as a clean one. `GEOMETRY_MIN_STATES` lowers
 * it for a local run over a few test files.
 */
const MIN_STATES = Number(process.env.GEOMETRY_MIN_STATES ?? 300);
/** The window's height, and how much taller the second look at a `sliver` is. */
const HEIGHT = 900;
const TALLER = 40;

export interface Finding {
  rule: string;
  el: string;
  box?: string;
  /** The nearest box with a class of the app's own, for a finding named only by the kit's classes. */
  at?: string;
  text?: string;
  [detail: string]: unknown;
}

export const keyOf = (f: Finding, width: number) =>
  `${f.rule}@${width} ${f.el}${f.box ? ` in ${f.box}` : ""}${f.at ? ` at ${f.at}` : ""}`;

/**
 * The findings, less each `sliver` gone in a window `TALLER` px taller (`taller`): content 1–3 px longer than the
 * window, which a window of any other height shows whole or scrolls for real. One the layout makes stays.
 */
export function lasting(found: Finding[], taller: Finding[], width: number) {
  const stays = new Set(taller.filter((f) => f.rule === "sliver").map((f) => keyOf(f, width)));
  return found.filter((f) => f.rule !== "sliver" || stays.has(keyOf(f, width)));
}

/** Offenders the baseline doesn't know, and baseline entries nothing hit any more. */
export function compare(found: Iterable<string>, baseline: string[]) {
  const now = new Set(found);
  const known = new Set(baseline);
  return { fresh: [...now].filter((k) => !known.has(k)).sort(), gone: baseline.filter((k) => !now.has(k)) };
}

const VOID = /^(area|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/;

/** An icon's tones: only its color, so left out of pairs here as `sig` in rules.js leaves them out of a finding's name. */
const ICON_TONE = /^ac-icon--(faint|muted|ink|ink2|ok|warn|danger)$/;

/**
 * Every parent and child pair of tags with their classes: what CSS selectors and flex and grid rows act on. A screen
 * that asks the kit for an icon's tone makes no new pair, so it picks no screen main skipped.
 */
export function edgesOf(html: string) {
  const edges = new Set<string>();
  const stack = ["root"];
  for (const [, close, tag, attrs] of html.matchAll(/<(\/?)([a-z][\w-]*)([^>]*)>/g)) {
    if (close) {
      stack.pop();
      continue;
    }
    const classes = (attrs?.match(/class="([^"]*)"/)?.[1] ?? "")
      .split(" ")
      .filter((c) => !ICON_TONE.test(c))
      .join(" ");
    const me = `${tag}.${classes}`;
    edges.add(`${stack.at(-1)}>${me}`);
    if (!VOID.test(tag as string) && !attrs?.endsWith("/")) stack.push(me);
  }
  return edges;
}

/**
 * Few screens that still show every parent and child pair (a greedy set cover): the tests pass through thousands of near
 * copies of a page. Each pick is the screen with the most pairs none before it had, the first by name of those that tie:
 * the name is a hash of the screen's shape, so the same screens always pick the same ones. Given back by name.
 * The files are read off the thread that talks to the browsers, which start and test themselves meanwhile.
 * ponytail: a pair seen once counts as covered, so the same row under a longer title isn't laid out again. Measure every
 * screen if a wrap that needs a particular word count ever slips through.
 */
export async function coverage(names: string[], read: (name: string) => string | Promise<string>) {
  // Pairs by number: a run's screens hold millions of them, and a few thousand are different.
  const pairs = new Map<string, number>();
  const left = new Set<number>();
  // The screens by how many pairs they had left when last counted. That only falls, so counting again from the top finds
  // the most there is.
  const byLeft: { name: string; edges: number[] }[][] = [];
  const put = (name: string, edges: number[]) => {
    byLeft[edges.length] ??= [];
    byLeft[edges.length]?.push({ name, edges });
  };
  for (const name of names) {
    const edges = [...edgesOf(await read(name))].map((edge) => {
      const known = pairs.get(edge) ?? pairs.size;
      pairs.set(edge, known);
      left.add(known);
      return known;
    });
    put(name, edges);
  }
  const picks: string[] = [];
  for (let most = byLeft.length - 1; most > 0; most--) {
    for (const { name, edges } of (byLeft[most] ?? []).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const now = edges.filter((edge) => left.has(edge));
      if (now.length < most) {
        put(name, now);
        continue;
      }
      picks.push(name);
      for (const edge of now) left.delete(edge);
    }
    delete byLeft[most];
  }
  return picks.sort();
}

/** `--shard 2/4`: the second of four slices. None without the flag. */
export function parseShard(spec?: string): { index: number; count: number } | null {
  if (spec === undefined) return null;
  const m = spec.match(/^(\d+)\/(\d+)$/);
  const index = Number(m?.[1]);
  const count = Number(m?.[2]);
  if (!m || count < 1 || index < 1 || index > count) throw new Error(`--shard ${spec}: write it as <n>/<count>`);
  return { index, count };
}

/**
 * The screens one slice measures: every `count`-th from its own, so each slice gets as many as the others and, of a list
 * in order of weight, its share of the heavy ones. Together the slices are the whole list, once.
 */
export function sliceOf<T>(items: T[], shard: { index: number; count: number } | null) {
  return shard ? items.filter((_, i) => i % shard.count === shard.index - 1) : items;
}

/** A Chromium Playwright installed, newest first: a Mac without Chrome may still have one. */
function playwrightChromes() {
  const home = process.env.HOME ?? "";
  return [join(home, "Library/Caches/ms-playwright"), join(home, ".cache/ms-playwright")].flatMap((dir) => {
    try {
      const found = ["chromium-*/chrome-*/*.app/Contents/MacOS/*", "chromium-*/chrome-*/chrome"].flatMap((p) => [
        ...new Bun.Glob(p).scanSync({ cwd: dir, onlyFiles: true }),
      ]);
      return found
        .sort()
        .reverse()
        .map((f) => join(dir, f));
    } catch {
      return [];
    }
  });
}

export function findChrome() {
  const known = [
    process.env.CHROME_BIN,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    Bun.which("google-chrome"),
    Bun.which("google-chrome-stable"),
    Bun.which("chromium"),
    Bun.which("chromium-browser"),
    ...playwrightChromes(),
  ];
  const bin = known.find((p) => p && Bun.file(p).size > 0);
  if (!bin) throw new Error("No Chrome found: set CHROME_BIN");
  return bin;
}

/**
 * The app's stylesheets in the app's order: the entry and what it imports, then what components import after it. Or
 * reversed: the page sheets backwards and the entry last, the worst case of the order the build links its chunks in
 * (the shared chunks' sheets before the main one, in an order that changes with the routes), for `cascadeorder`.
 */
export function cssSheets(order: "app" | "reverse" = "app") {
  const main = readFileSync(join(WEB, "src/styles.css"), "utf8");
  const inMain = (file: string) => main.includes(`"./${file.replace(/^src\//, "")}"`);
  const rest = [...new Bun.Glob("src/**/*.css").scanSync(WEB)]
    .filter((f) => f !== "src/styles.css" && !inMain(f))
    .sort();
  return order === "app" ? ["src/styles.css", ...rest] : [...rest.reverse(), "src/styles.css"];
}

/** The app's CSS in one file, in that order. */
export async function bundleCss(out: string, order: "app" | "reverse" = "app") {
  const entry = join(out, `entry-${order}.css`);
  writeFileSync(
    entry,
    cssSheets(order)
      .map((s) => `@import ${JSON.stringify(join(WEB, s))};`)
      .join("\n"),
  );
  const built = await Bun.build({
    entrypoints: [entry],
    outdir: join(out, `css-${order}`),
    naming: { asset: "[name]-[hash].[ext]" },
  });
  if (!built.success) throw new Error(built.logs.join("\n"));
  const css = built.outputs.find((o) => o.path.endsWith(".css"));
  if (!css) throw new Error("The CSS bundle came out empty");
  return relative(out, css.path);
}

/**
 * The page the screens are laid out in, and its twin with the CSS in the reverse order. Two small sheets go into both,
 * after the bundle in the first and before it in the twin: `cascadeorder`'s offender and its sound twin.
 */
export function writeFrame(out: string, css: string, reverse: string) {
  for (const file of ["rules.js", "fixture-a.css", "fixture-b.css"]) copyFileSync(join(HERE, file), join(out, file));
  const links = (sheets: string[]) => sheets.map((href) => `<link rel="stylesheet" href="${href}">`).join("");
  // Layout only: no motion mid-measure, scrollbars don't take width differently per machine, and nothing is painted (a
  // clear page is measured the same). A long conversation's rows are all drawn: Chrome skips those off screen, at a
  // placeholder's height, and laid them out again for each rule that asked where they are.
  const frame = (sheets: string[]) =>
    `<!doctype html><html lang="pt-BR" data-theme="light" data-pointer><head><meta charset="utf-8">${links(sheets)}<style>*,*::before,*::after{animation:none!important;transition:none!important}html{opacity:0!important}.ac-msg{content-visibility:visible!important}</style><script src="rules.js"></script></head><body></body></html>`;
  writeFileSync(join(out, "frame.html"), frame([css, "fixture-a.css", "fixture-b.css"]));
  writeFileSync(join(out, "frame-rev.html"), frame(["fixture-b.css", "fixture-a.css", reverse]));
  return { url: `file://${join(out, "frame.html")}`, reverse: `file://${join(out, "frame-rev.html")}` };
}

/**
 * What a page is told points at it, as Blink's settings (web_preferences.mojom: pointer none 1, coarse 2, fine 4; hover
 * none 1, hover 2). Left to itself, headless Chrome on Linux finds no pointing device, and every width matches
 * `(hover: none)`. Chrome lays these over its own on each new page and each time it sends a page its preferences again
 * (a picture past the window's edge does), over a touch emulation too: one browser keeps one of them for good. Touch
 * emulation turned off gives a live page Chrome's own pointer back, until it navigates.
 */
const POINTER = {
  mouse: "primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2",
  touch: "primaryPointerType=2,availablePointerTypes=2,primaryHoverType=1,availableHoverTypes=1",
};

/**
 * Headless Chrome with a mouse, or with a finger (`touch`): a phone's, whose tabs also turn touch emulation on for its
 * touch events and `navigator.maxTouchPoints`. `wholeFrames`: see its switch; only pictures compared pixel by pixel
 * need it.
 */
export async function launch(bin: string, profile: string, touch = false, wholeFrames = true) {
  const chrome = Bun.spawn(
    [
      bin,
      "--headless=new",
      `--blink-settings=${touch ? POINTER.touch : POINTER.mouse}`,
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--allow-file-access-from-files",
      // Chrome on Linux downloads its hyphenation dictionaries a minute or two after it starts, and a page that asked
      // before keeps going without them: of a screen's two tabs, one hyphenated a long name (`hyphens: auto`) and the
      // other didn't, a line apart, which `cascadeorder` read as a tie between two sheets. Without the download, no
      // page on Linux ever hyphenates.
      "--disable-component-update",
      // Text advances as on every machine, not hinted to this one's pixels.
      "--font-render-hinting=none",
      "--hide-scrollbars",
      // Every frame rastered whole, on one thread, before it is shown (headless Chrome's deterministic switches).
      // Without them the anti-aliased pixels of a rounded corner or an icon's edge came out a level or two apart from
      // a fast take of a page to a take on a slowed CPU.
      // The first also takes the deadline off the wait of a window for its page's frame (Chromium's
      // `GetDeadlineToSynchronizeSurfaces`): one that never comes leaves a screenshot unanswered for good.
      ...(wholeFrames ? ["--run-all-compositor-stages-before-draw"] : []),
      "--disable-partial-raster",
      "--disable-checker-imaging",
      "--disable-threaded-animation",
      "--disable-threaded-scrolling",
      "--num-raster-threads=1",
      "--no-first-run",
      "--no-sandbox",
      "about:blank",
    ],
    { stderr: "pipe", stdout: "ignore" },
  );
  let log = "";
  const reader = chrome.stderr.getReader();
  const decoder = new TextDecoder();
  let url: string | undefined;
  while (!url) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`Chrome exited: ${log.slice(-500)}`);
    log += decoder.decode(value);
    url = log.match(/ws:\/\/\S+/)?.[0];
  }
  // Kept draining: a full stderr pipe would block Chrome mid-run (Linux runners log to it freely). Its last 40 lines
  // stay, for a hang to print, less those of the desktop's message bus, which a runner has not and Chrome keeps trying.
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      const lines = (log + decoder.decode(value, { stream: true })).split("\n");
      log = lines
        .filter((line) => !line.includes(":ERROR:dbus/"))
        .slice(-41)
        .join("\n");
    }
  })();
  const ws = new WebSocket(url);
  await new Promise((ok, fail) => {
    ws.onopen = ok;
    ws.onerror = fail;
  });
  let id = 0;
  const waiting = new Map<number, { ok: (v: never) => void; fail: (e: Error) => void }>();
  const listeners = new Map<string, ((params: Record<string, unknown>, sessionId?: string) => void)[]>();
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.method) for (const fn of listeners.get(m.method) ?? []) fn(m.params, m.sessionId);
    const call = waiting.get(m.id);
    if (!call) return;
    waiting.delete(m.id);
    if (m.error) call.fail(new Error(m.error.message));
    else call.ok(m.result as never);
  };
  const send = <T = Record<string, never>>(method: string, params: object = {}, sessionId?: string) =>
    new Promise<T>((ok, fail) => {
      id += 1;
      waiting.set(id, { ok: ok as (v: never) => void, fail });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  /** A DevTools event, from any tab, with the tab's session (`shifts.ts` counts each tab's requests in flight). */
  const on = (method: string, fn: (params: Record<string, unknown>, sessionId?: string) => void) =>
    listeners.set(method, [...(listeners.get(method) ?? []), fn]);
  return { send, on, stderr: () => log.trim(), close: (signal?: number) => chrome.kill(signal), exited: chrome.exited };
}

type Send = Awaited<ReturnType<typeof launch>>["send"];

export async function openTab(send: Send, url: string) {
  // In a window of its own: Chrome gives a tab behind another its processes' background priority, and macOS then lays
  // it out about four times slower.
  const { targetId } = await send<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
  const { sessionId } = await send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
  // Each tab as the window's own: a page in a tab behind another matches no :focus, so `focusring` saw no ring.
  await send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId);
  await send("Page.navigate", { url }, sessionId);
  const run = async <T>(expression: string): Promise<T> => {
    const r = await send<{ result: { value: T }; exceptionDetails?: { exception?: { description?: string } } }>(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
    );
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "evaluate failed");
    return r.result.value;
  };
  const ready = async () => {
    for (let i = 0; i < 200 && !(await run<boolean>("document.readyState === 'complete' && !!window.geometry")); i++)
      await Bun.sleep(50);
  };
  await ready();
  const resize = async (width: number, height = HEIGHT) => {
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
    // Below the desktop width a screen is on a phone, whose touch sizes the kit grows controls to. Turned off in this
    // live page, it leaves Chrome's own pointer, not `launch`'s mouse: on Linux's headless one, none and no hover.
    await send("Emulation.setTouchEmulationEnabled", { enabled: width < 640, maxTouchPoints: 1 }, sessionId);
  };
  /** The page anew, with `launch`'s own pointer, which `resize` took from it. */
  const reload = async () => {
    await run("delete window.geometry");
    await send("Page.reload", {}, sessionId);
    await ready();
  };
  return { run, resize, reload, send: (method: string, params: object = {}) => send(method, params, sessionId) };
}

/** What `rules.js` reports, each with a `bad-` offender and a `good-` twin in `fixture.html`. */
export const SELF_TESTED = [
  "edge",
  "titlecount",
  "pad",
  "clipped",
  "overlap",
  "pressover",
  "wordwrap",
  "midword",
  "stub",
  "viewport",
  "plate",
  "sliver",
  "actions",
  "stack",
  "nameless",
  "quiet",
  "inset",
  "icongap",
  "square",
  "touch",
  "floating",
  "squarecol",
  "rim",
  "inlinebase",
  "actbase",
  "iconmid",
  "fieldwidth",
  "corner",
  "nest",
  "clip",
  "cascadeorder",
  "pagetop",
  "groupedge",
  "menuitem",
  "rowpad",
  "settingcols",
  "emptyselect",
  "toolorder",
  "toolrow",
  "captop",
  "timeedge",
  "panefill",
  "squeeze",
  "loneprimary",
  "noticeact",
  "btngap",
  "btnsplit",
  "toolheight",
  "factwrap",
  "undoinline",
  "hintalone",
  "barend",
  "countfill",
  "iconmark",
  "treetrunk",
  "calstack",
  "bleed",
  "stampout",
  "msgcard",
  "tailface",
  "stampover",
  "msgaside",
  "plateover",
  "rowbadge",
  "pillstart",
  "pilljoin",
  "strayend",
  "formfill",
  "imgsize",
  "nowrapmeta",
  "contrast",
  "platein",
  "closebtn",
  "headplate",
  "headmeet",
  "sidehead",
  "headglyph",
  "dockwidth",
  "cardbleed",
  "dialogshell",
  "pagebox",
  "pieceout",
  "textclip",
  "stripcut",
  "collapse",
  "headbase",
  "ratio",
  "tileface",
  "ghostedge",
  "focusring",
  "covered",
  "band",
  "optheight",
  "tilefill",
  "tilerow",
  "callstill",
  "scrollthumb",
];

/** Rules about a desktop layout only (panes beside the conversation, a toolbar's one row): a phone has none. `contrast` is
 * read once, there. */
export const DESKTOP_ONLY = ["floating", "toolorder", "ghostedge", "headmeet", "contrast"];
/**
 * Rules about a phone's layout only (a lone main button as wide as its card, a notice's action under its words, details
 * over the whole screen): a desktop keeps its own width, puts the action beside one line of words and docks the details.
 */
export const PHONE_ONLY = ["loneprimary", "noticeact", "sidehead"];

type Tab = Awaited<ReturnType<typeof openTab>>;

/** What the rules find on the loaded screen at a width, a `sliver` only if it stays in a taller window (`lasting`). */
async function findingsAt(tab: Tab, width: number) {
  await tab.resize(width);
  const found = await tab.run<Finding[]>("geometry.detect()");
  if (!found.some((f) => f.rule === "sliver")) return found;
  await tab.resize(width, HEIGHT + TALLER);
  return lasting(found, await tab.run<Finding[]>('geometry.detect(["sliver"])'), width);
}

/**
 * Elements whose own style differs between the two CSS orders: a tie between two sheets that the build can decide the
 * other way. Named by the element and the property. Both tabs at the same width and height.
 */
async function orderFindings(tab: Tab, reverse: Tab): Promise<Finding[]> {
  const [a, b] = await Promise.all([
    tab.run<number[]>("geometry.styles()"),
    reverse.run<number[]>("geometry.styles()"),
  ]);
  const differ = a.flatMap((hash, i) => (hash !== b[i] ? [i] : []));
  if (!differ.length) return [];
  type Styled = { el: string; at?: string; parent: number; props: string[]; values: string[] };
  const ask = `geometry.styleOf(${JSON.stringify(differ)})`;
  const [va, vb] = await Promise.all([tab.run<Styled[]>(ask), reverse.run<Styled[]>(ask)]);
  const differs = new Set(differ);
  return va.flatMap((x, k) =>
    x.props.flatMap((prop, j) =>
      x.values[j] === vb[k]?.values[j] ||
      // A size that follows its parent's change (its padding, its width) is that change, reported once on the parent.
      ((prop === "width" || prop === "height") && differs.has(x.parent))
        ? []
        : [{ rule: "cascadeorder", el: x.el, box: prop, at: x.at, a: x.values[j], b: vb[k]?.values[j] }],
    ),
  );
}

/**
 * Every rule fires on each of its fixture's offenders (`bad-<rule>`, `bad-<rule>--<case>`) and stays quiet on each
 * sound twin (`good-…`), what opens from another layer is the topmost thing at its center (`geometry.layers`), and a
 * focus ring too long for `focusring` stops the check.
 */
async function selfTest(tab: Tab, reverse: Tab) {
  const fixture = readFileSync(join(HERE, "fixture.html"), "utf8");
  for (const t of [tab, reverse]) await t.run(`geometry.load(${JSON.stringify(fixture)})`);
  const twins = [...new Set(fixture.match(/\b(?:bad|good)-[a-z]+(?:--[a-z]+)?\b/g))];
  const wrong: string[] = [];
  // At every width the screens are checked at, a phone's touch sizes included.
  for (const width of WIDTHS) {
    await Promise.all([tab.resize(width), reverse.resize(width)]);
    // The two orders first: `findingsAt` may leave the tab taller than its twin.
    const found = [...(await orderFindings(tab, reverse)), ...(await findingsAt(tab, width))];
    const hit = (rule: string, cls: string) =>
      found.some((f) => f.rule === rule && `${f.el} ${f.box ?? ""} ${f.at ?? ""}`.split(/[.\s]/).includes(cls));
    const here = (r: string) => (width >= 640 ? !PHONE_ONLY.includes(r) : !DESKTOP_ONLY.includes(r));
    for (const rule of SELF_TESTED.filter(here)) {
      for (const cls of twins.filter((c) => c.replace(/^(bad|good)-|--.*$/g, "") === rule)) {
        if (cls.startsWith("bad-") && !hit(rule, cls)) wrong.push(`${rule}@${width} missed ${cls}`);
        if (cls.startsWith("good-") && hit(rule, cls)) wrong.push(`${rule}@${width} flagged ${cls}`);
      }
    }
  }
  // At every width (a dialog is a sheet on a phone) and in both CSS orders.
  for (const width of WIDTHS) {
    await Promise.all([tab.resize(width), reverse.resize(width)]);
    for (const [t, order] of [
      [tab, "app"],
      [reverse, "reverse"],
    ] as const)
      for (const layer of await t.run<string[]>("geometry.layers()"))
        wrong.push(`layers@${width} (${order} order): ${layer} opens under what opened it`);
  }
  // A ring longer than the rule looks for room for stops the check, rather than be cut unseen on a control farther off.
  const long = '<style>.fx-long:focus { outline: 40px solid }</style><button class="fx-long">Abrir</button>';
  await tab.run(`geometry.load(${JSON.stringify(long)})`);
  const stopped = await tab.run('geometry.detect(["focusring"])').then(
    () => "",
    (e: Error) => e.message,
  );
  if (!stopped.includes("RING_ROOM")) wrong.push("focusring let a ring longer than RING_ROOM through");
  const far = '<div class="channel__messages"><div class="ac-msg" style="margin-top: 9000px"><p>Oi</p></div></div>';
  await tab.run(`geometry.load(${JSON.stringify(far)})`);
  if (!(await tab.run<boolean>('document.querySelector("p").checkVisibility({ contentVisibilityAuto: true })')))
    wrong.push("a message far off the screen was not laid out");
  // A conversation's thumb and those inside it are clear until the pointer or the focus is in it, and no message in it is
  // given their color: one they inherit restyles every message on each Tab.
  await tab.resize(WIDTHS[0] as number);
  await tab.reload();
  await tab.run(`geometry.load('<div class="channel__messages"><p>Oi</p><pre>oi</pre></div>')`);
  const pointAt = (x: number, y: number) => tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  const thumbs = async (when: string, clear: boolean) => {
    const [message, ...colors] = await tab.run<string[]>(
      `[getComputedStyle(document.querySelector("p")).getPropertyValue("--scroll-thumb"), ...["div", "pre"].map((el) => getComputedStyle(document.body.querySelector(el), "::-webkit-scrollbar-thumb").backgroundColor)]`,
    );
    if (message || colors.some((color) => (color === "rgba(0, 0, 0, 0)") !== clear))
      wrong.push(`thumbs of a conversation and a box in it ${when}: ${colors.join(" and ")}, a message's "${message}"`);
  };
  await pointAt(-1, -1);
  await thumbs("at rest", true);
  await pointAt(20, 10);
  await thumbs("under the pointer", false);
  await pointAt(-1, -1);
  await tab.run('document.querySelector("pre").tabIndex = 0');
  await tab.run('document.querySelector("pre").focus()');
  await thumbs("with the focus in it", false);
  // The pointer stays where it is left: over the window, the screens after this one would be drawn hovered in this tab
  // and not in its twin.
  if (await tab.run<boolean>('document.documentElement.matches(":hover")'))
    wrong.push("the pointer was left over the window");
  if (wrong.length) throw new Error(`Self-test: ${wrong.join(", ")}`);
}

interface Hit {
  width: number;
  screen: string;
  finding: Finding;
}

function writeReport(file: string, hits: Hit[], states: number, fresh: string[]) {
  const byKey = new Map<string, Hit[]>();
  const byScreen = new Map<string, Map<string, Hit>>();
  for (const h of hits) {
    const key = keyOf(h.finding, h.width);
    byKey.set(key, [...(byKey.get(key) ?? []), h]);
    const screen = byScreen.get(h.screen) ?? new Map<string, Hit>();
    screen.set(key, h);
    byScreen.set(h.screen, screen);
  }
  const detail = ({ finding: { rule: _r, el: _e, box: _b, at: _a, text, ...rest } }: Hit) =>
    `${Object.entries(rest)
      .map(([k, v]) => `${k} ${v}`)
      .join(", ")}${text ? ` "${text}"` : ""}`;
  const lines = [
    `# Geometry report`,
    ``,
    `${states} screens at ${WIDTHS.join(" and ")} px, light. ${byKey.size} offenders, ${fresh.length} not in the baseline.`,
    ``,
    `## By offender`,
    ``,
  ];
  for (const [key, list] of [...byKey].sort(([a], [b]) => a.localeCompare(b))) {
    const screens = [...new Set(list.map((h) => h.screen))];
    const first = list[0] as Hit;
    lines.push(
      `- ${fresh.includes(key) ? "**new** " : ""}\`${key}\` x${list.length}: ${detail(first)}. On ${screens.slice(0, 4).join(", ")}${screens.length > 4 ? ` and ${screens.length - 4} more` : ""}`,
    );
  }
  lines.push(``, `## By screen`, ``);
  for (const [screen, keys] of [...byScreen].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(
      `### ${screen}`,
      ``,
      ...[...keys].sort(([a], [b]) => a.localeCompare(b)).map(([k, h]) => `- \`${k}\`: ${detail(h)}`),
      ``,
    );
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, lines.join("\n"));
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (name: string) => args.includes(name);
  const value = (name: string) => (flag(name) ? args[args.indexOf(name) + 1] : undefined);
  const dir = args[0];
  if (!dir) throw new Error(`Usage: check.ts ${USAGE}`);
  const textSizes = value("--text-size")?.split(",").filter(Boolean) ?? [];
  const shard = parseShard(value("--shard"));
  // The baseline is every screen's: one slice would drop what the others find.
  if (shard && (flag("--update") || flag("--prune")))
    throw new Error("--update and --prune need every screen: run them without --shard");

  const captured = readdirSync(dir).filter((f) => f.endsWith(".html"));
  if (captured.length < MIN_STATES) throw new Error(`Only ${captured.length} screens captured: the capture broke`);
  const picking = coverage(captured, (name) => Bun.file(join(dir, name)).text());

  const out = mkdtempSync(join(tmpdir(), "geometry-"));
  const browsers = await Promise.all(
    Array.from({ length: BROWSERS }, (_, i) => launch(findChrome(), join(out, `profile-${i}`))),
  );
  try {
    const frames = writeFrame(out, await bundleCss(out), await bundleCss(out, "reverse"));
    // Each browser lays a screen out twice: in the app's CSS order and in the reverse one, for `cascadeorder`.
    const pairs = await Promise.all(
      browsers.map(async (b) => [await openTab(b.send, frames.url), await openTab(b.send, frames.reverse)] as const),
    );
    // The first browser's work begins with it, while the others already lay screens out.
    const tested = selfTest(...(pairs[0] as (typeof pairs)[number]));
    // It may fail while the screens are still being picked: waited for below, it fails the run there.
    tested.catch(() => {});

    const read = (name: string) => readFileSync(join(dir, name), "utf8");
    const sizesOf = (html: string) => ["", ...(html.includes("ac-msg") ? textSizes : [])];
    // The heaviest first, by its size and how often it is laid out: a slow screen left for last kept one browser going a
    // minute after the others.
    const weights = (await picking).map((name) => {
      const html = read(name);
      return { name, weight: html.length * sizesOf(html).length };
    });
    const queue = sliceOf(
      weights.sort((a, b) => b.weight - a.weight).map(({ name }) => name),
      shard,
    );
    const measured = queue.length;
    const hits: Hit[] = [];
    await Promise.all(
      pairs.map(async ([tab, reverse], i) => {
        if (i === 0) await tested;
        for (let name = queue.shift(); name; name = queue.shift()) {
          const raw = read(name);
          const cut = raw.indexOf("-->");
          const { screen } = JSON.parse(raw.slice(4, cut)) as { screen: string };
          const load = `geometry.load(${JSON.stringify(raw.slice(cut + 4))})`;
          // At its first width and text size from the start: loaded as the last screen left the tab, it was laid out twice.
          await Promise.all(
            [tab, reverse].map(async (t) => {
              await t.run("document.body.innerHTML = ''; delete document.documentElement.dataset.textSize");
              await t.resize(WIDTHS[0] as number);
              await t.run(load);
            }),
          );
          for (const width of WIDTHS) {
            for (const size of sizesOf(raw)) {
              await tab.run(
                size
                  ? `document.documentElement.dataset.textSize = ${JSON.stringify(size)}`
                  : "delete document.documentElement.dataset.textSize",
              );
              // The two CSS orders at the default text size, both tabs at this width, before `findingsAt` may leave
              // the tab taller than its twin.
              if (!size) {
                await Promise.all([tab.resize(width), reverse.resize(width)]);
                for (const finding of await orderFindings(tab, reverse)) hits.push({ width, screen, finding });
              }
              for (const finding of await findingsAt(tab, width)) hits.push({ width, screen, finding });
            }
          }
        }
      }),
    );

    const found = new Set(hits.map((h) => keyOf(h.finding, h.width)));
    if (flag("--update")) {
      writeFileSync(BASELINE, `${JSON.stringify([...found].sort(), null, 2)}\n`);
      console.log(`Baseline: ${found.size} entries`);
    }
    const baseline: string[] = JSON.parse(readFileSync(BASELINE, "utf8"));
    const { fresh, gone } = compare(found, baseline);
    const report = value("--report");
    if (report) writeReport(report, hits, measured, fresh);
    // A slice sees part of the screens: an entry it didn't hit may be another slice's, so only a whole run says gone.
    console.log(
      shard
        ? `${captured.length} screens captured, ${measured} laid out (slice ${shard.index} of ${shard.count}), ${found.size} offenders, ${fresh.length} new`
        : `${captured.length} screens captured, ${measured} laid out, ${found.size} offenders, ${fresh.length} new, ${gone.length} gone from the baseline`,
    );
    if (!shard) for (const key of gone) console.log(`  fixed, drop with --prune: ${key}`);
    const prune = flag("--prune");
    if (prune && gone.length) {
      const fixed = new Set(gone);
      const kept = baseline.filter((key) => !fixed.has(key));
      writeFileSync(BASELINE, `${JSON.stringify(kept, null, 2)}\n`);
      console.error(`Baseline: ${gone.length} fixed entries dropped, ${kept.length} left`);
    }
    for (const key of fresh) {
      const h = hits.find((x) => keyOf(x.finding, x.width) === key) as Hit;
      console.error(`NEW ${key}\n    on "${h.screen}": ${JSON.stringify(h.finding)}`);
    }
    process.exitCode = fresh.length || (prune && gone.length) ? 1 : 0;
  } finally {
    for (const b of browsers) b.close();
    rmSync(out, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await main();
  // On macOS a closed Chrome sometimes keeps the process waiting for minutes with nothing left to do.
  process.exit();
}
