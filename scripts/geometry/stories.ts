/**
 * Runs `rules.js` on every story of a built catalog, live in Chrome: each state as React draws it, with its menus and
 * dialogs open, where `check.ts` lays out the markup the tests pass through. A part no test opens is still measured
 * here. Fails on an offender that isn't in `stories-baseline.json`, which only shrinks.
 *
 *   bun run check:geometry:stories [--ids <file>] [--shard 2/8] [--browsers n]
 *     [--report <file>] [--update]
 *
 * `--update`, on a whole run only, writes today's offenders to the baseline: after fixing some, never to let one in.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { openTab, serve, settle, storiesOf, storyUrl } from "../catalog/capture";
import { MODES, NARROW } from "../catalog/modes";
import { compare, type Finding, findChrome, keyOf, launch, parseShard, sliceOf } from "./check";

const HERE = import.meta.dir;
const BASELINE = join(HERE, "stories-baseline.json");
/**
 * A desktop, then a phone at its common width and at the narrowest, in light (the layout is the same in dark, `contrast` runs in both). A story is
 * loaded once per device and measured at each of its widths.
 */
const DEVICES = [MODES.filter((m) => m.id === "light-1280"), [...MODES.filter((m) => m.id === "light-390"), NARROW]];
const WIDTHS = DEVICES.flat().map((m) => m.width);
/** Rules that compare the two orders of the app's own sheets, or ask for a screen of its own size: `check.ts` runs them. */
const ELSEWHERE = new Set(["cascadeorder", "sliver"]);

/** `contrast` in the dark theme, a rule of its own in the baseline. */
const DARK = "contrastdark";

type Hit = { key: string; story: string; finding: Finding };

const { values } = parseArgs({
  options: {
    site: { type: "string" },
    ids: { type: "string" },
    shard: { type: "string" },
    browsers: { type: "string" },
    report: { type: "string" },
    update: { type: "boolean" },
  },
});

type Tab = Awaited<ReturnType<typeof openTab>>;

/** What the rules find on one story, width by width. One that breaks throws. */
async function measure(tab: Tab, rules: string, url: string, modes: (typeof DEVICES)[number]) {
  const found: { width: number; finding: Finding }[] = [];
  for (const [i, { width, height }] of modes.entries()) {
    await tab.call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    if (i === 0) {
      const broke = await settle(tab, url);
      if (broke) throw new Error(broke);
      await tab.run(rules);
    } else {
      // What a part measures by itself on a new width (a row that folds its buttons) settles over two frames.
      await tab.run("new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))");
    }
    for (const finding of await tab.run<Finding[]>("geometry.detect()"))
      if (!ELSEWHERE.has(finding.rule)) found.push({ width, finding });
    // The one rule about colour, once more in dark: the theme is an attribute, the story stays as it is.
    if (width >= 640) {
      await tab.run("document.documentElement.dataset.theme = 'dark'");
      for (const finding of await tab.run<Finding[]>('geometry.detect(["contrast"])'))
        found.push({ width, finding: { ...finding, rule: DARK } });
    }
  }
  return found;
}

async function main() {
  if (!values.site) throw new Error("Usage: stories.ts --site <built catalog dir>");
  const shard = parseShard(values.shard);
  if (values.update && (shard || values.ids)) throw new Error("--update needs every story: no --shard, no --ids");
  const index = JSON.parse(readFileSync(join(values.site, "index.json"), "utf8"));
  const ids = values.ids ? readFileSync(values.ids, "utf8").split("\n").filter(Boolean) : undefined;
  const stories = sliceOf(storiesOf(index, undefined, ids), shard);
  const jobs = stories.flatMap((story) =>
    DEVICES.filter(([m]) => !m?.touch || !story.tags?.includes("fixed-size")).map((modes) => ({ story, modes })),
  );
  const rules = readFileSync(join(HERE, "rules.js"), "utf8");
  const profiles = mkdtempSync(join(tmpdir(), "geometry-stories-"));
  const server = serve(values.site);
  const base = `http://127.0.0.1:${server.port}`;
  const hits: Hit[] = [];
  const broken: string[] = [];
  const started: Awaited<ReturnType<typeof launch>>[] = [];
  let next = 0;
  try {
    await Promise.all(
      Array.from({ length: Math.min(Number(values.browsers) || 2, jobs.length) }, async (_, i) => {
        // A phone's Chrome and a desktop's each: touch emulation can't be taken back from a live page.
        const tabs = new Map<boolean, Tab>();
        for (let job = jobs[next++]; job; job = jobs[next++]) {
          const { story, modes } = job;
          const mode = modes[0] as (typeof modes)[number];
          let tab = tabs.get(mode.touch);
          if (!tab) {
            const browser = await launch(findChrome(), join(profiles, `${i}-${mode.touch}`), mode.touch);
            started.push(browser);
            tab = await openTab(browser, 1, mode.touch);
            tabs.set(mode.touch, tab);
          }
          const url = storyUrl(base, story.id, mode);
          try {
            // A slow machine can break a story once. One that breaks twice was not measured, so it is not clean.
            const found = await measure(tab, rules, url, modes).catch(() => measure(tab, rules, url, modes));
            for (const { width, finding } of found)
              hits.push({ key: keyOf(finding, width), story: `${story.title}/${story.name}`, finding });
          } catch (e) {
            broken.push(`${story.id} at ${mode.width}: ${(e as Error).message.split("\n")[0]}`);
          }
        }
      }),
    );
  } finally {
    for (const b of started) b.close();
    server.stop(true);
    rmSync(profiles, { recursive: true, force: true });
  }

  const found = new Set(hits.map((h) => h.key));
  if (values.update) writeFileSync(BASELINE, `${JSON.stringify([...found].sort(), null, 2)}\n`);
  if (values.report) writeFileSync(values.report, JSON.stringify(hits));
  const baseline: string[] = JSON.parse(readFileSync(BASELINE, "utf8"));
  const { fresh, gone } = compare(found, baseline);
  console.log(
    `${stories.length} stories at ${WIDTHS.join(", ")} px: ${found.size} offenders, ${fresh.length} new${shard || ids ? "" : `, ${gone.length} gone from the baseline`}`,
  );
  for (const line of broken) console.error(`NOT MEASURED ${line}`);
  for (const key of fresh) {
    const h = hits.find((x) => x.key === key) as Hit;
    console.error(`NEW ${key}\n    in "${h.story}": ${JSON.stringify(h.finding)}`);
  }
  process.exitCode = fresh.length || broken.length ? 1 : 0;
}

await main();
// On macOS a closed Chrome sometimes keeps the process waiting for minutes with nothing left to do.
process.exit();
