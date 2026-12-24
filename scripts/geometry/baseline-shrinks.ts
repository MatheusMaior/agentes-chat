/**
 * The geometry baselines only shrink (G12): `baseline.json` (the tests' screens) and `stories-baseline.json` (the
 * catalog's stories) may not gain an entry against the merge base, or a baseline turns into where offenders go instead
 * of being fixed.
 *
 *   bun scripts/geometry/baseline-shrinks.ts <base ref> [<head ref>]
 *
 * Two ways an entry may be new:
 * - its rule is new (not in the merge base's rules.js): what a new rule finds on the day it lands is its starting debt;
 * - a commit in the range says so on a line of its own, `geometry-accept: <entry, or a rule's name>`, for a false
 *   positive the owner agreed to accept.
 * An entry that replaces a removed one whose element and box differ only in kit modifier classes (`ac-avatar--fill`) is
 * the same offender renamed: a screen asked the kit for a variant. Each rename is printed for the reviewer.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 << 20 });

/** A rule's name from an entry: `edge@320 a.ac-btn in li.row` → `edge`. */
export const ruleOf = (entry: string) => entry.slice(0, entry.indexOf("@"));

/** The rule names a rules.js defines (`name(out) {`) and check.ts's own (`cascadeorder`). */
export const rulesIn = (source: string) => new Set([...source.matchAll(/^ {4}(\w+)\(out\) \{/gm)].map((m) => m[1]));

/** What `geometry-accept:` lines in the range's messages accept. */
export const acceptedIn = (messages: string) =>
  new Set([...messages.matchAll(/^geometry-accept:\s*(.+?)\s*$/gm)].map((m) => m[1] as string));

/** An entry's parts: `edge@320 a.ac-btn in li.row at div.page` → `edge@320`, `a.ac-btn`, `li.row`, `div.page`. */
const partsOf = (entry: string) => {
  const m = entry.match(/^(\S+) (.+?)(?: in (.+?))?(?: at (.+))?$/) ?? [];
  return { place: m[1], el: m[2] ?? "", box: m[3] ?? "", at: m[4] };
};

const MODIFIER = /\.ac-[\w-]+?--[\w-]+/g;

/**
 * Two names of one thing that differ only in kit modifier classes. `sig` in rules.js keeps three classes, so a gained
 * modifier can push an app class out: `button.ac-btn.ac-btn--sm.cmp-take` becomes `button.ac-btn.ac-btn--ghost.ac-btn--sm`.
 * A name left with a bare tag once its modifiers go names nothing, so it renames nothing.
 */
const sameName = (a: string, b: string) => {
  if (a === b) return true;
  const [ua, ub] = [a.replace(MODIFIER, ""), b.replace(MODIFIER, "")];
  if (!ua.includes(".") || !ub.includes(".")) return false;
  if (ua === ub) return true;
  if (a.includes(" + ") || b.includes(" + ")) return false;
  const [short, long, cut] = ua.length < ub.length ? [ua, ub, a] : [ub, ua, b];
  return cut.split(".").length === 4 && `${long}.`.startsWith(`${short}.`);
};

/** Whether `now` is `old` renamed. An ` at …` only one side has is the kit-only name's place, not a move. */
const renames = (old: string, now: string) => {
  const [o, n] = [partsOf(old), partsOf(now)];
  return (
    o.place === n.place && sameName(o.el, n.el) && sameName(o.box, n.box) && (!o.at || !n.at || sameName(o.at, n.at))
  );
};

/** The entries added that no new rule, no accept line and no removed entry it renames covers; `renamed` gets the pairs. */
export function unexplained(
  base: string[],
  now: string[],
  baseRules: Set<string>,
  accepted: Set<string>,
  renamed: [string, string][] = [],
) {
  const had = new Set(base);
  const kept = new Set(now);
  const removed = base.filter((e) => !kept.has(e));
  return now.filter((e) => {
    if (had.has(e) || !baseRules.has(ruleOf(e)) || accepted.has(e) || accepted.has(ruleOf(e))) return false;
    const i = removed.findIndex((old) => renames(old, e));
    if (i < 0) return true;
    renamed.push([removed[i] as string, e]);
    removed.splice(i, 1);
    return false;
  });
}

if (import.meta.main) {
  const [baseRef, headRef = "HEAD"] = process.argv.slice(2);
  if (!baseRef) throw new Error("Usage: baseline-shrinks.ts <base ref> [<head ref>]");
  const base = git("merge-base", baseRef, headRef).trim();
  const show = (path: string) => git("show", `${base}:${path}`);
  const baseRules = rulesIn(show("scripts/geometry/rules.js"));
  baseRules.add("cascadeorder");
  // `contrast` run in dark, by stories.ts.
  if (baseRules.has("contrast")) baseRules.add("contrastdark");
  const accepted = acceptedIn(git("log", "--format=%B", `${base}..${headRef}`));
  const known = git("ls-tree", "-r", "--name-only", base, "scripts/geometry/").split("\n");
  let failed = 0;
  for (const file of ["baseline.json", "stories-baseline.json"]) {
    // The first baseline of a check is its starting debt.
    if (!known.includes(`scripts/geometry/${file}`)) continue;
    const before: string[] = JSON.parse(show(`scripts/geometry/${file}`));
    const now: string[] = JSON.parse(readFileSync(join(import.meta.dir, file), "utf8"));
    const renamed: [string, string][] = [];
    const added = unexplained(before, now, baseRules, accepted, renamed);
    console.log(`${file}: ${before.length} → ${now.length} entries, ${added.length} added without a reason`);
    for (const [from, to] of renamed) console.log(`RENAMED ${from} → ${to}`);
    for (const e of added) console.error(`ADDED ${e}`);
    failed += added.length;
  }
  if (failed)
    console.error(
      "Fix the offender instead. A false positive the owner agreed to accept needs a commit line `geometry-accept: <entry>`.",
    );
  process.exitCode = failed ? 1 : 0;
}
