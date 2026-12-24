/**
 * Compares two captures' pictures, by hash: the head's with the base's.
 *
 *   bun scripts/catalog/compare.ts --head <manifest> [--base <manifest>] [--again <manifest>] --out <dir>
 *
 * `--again` is a second take of the stories whose pictures differed from the base's: a picture counts as changed only
 * when the second take repeats it. Writes `<out>/diff.json` and `<out>/summary.md` (text only). Changed pictures
 * never fail it.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { Manifest, Shot } from "./capture";
import type { Difference } from "./png";

export type Diff = {
  base_commit: string | null;
  changed: { story: string; mode: string; before: string; after: string }[];
  added: { story: string; mode: string; after: string }[];
  removed: { story: string; mode: string; before: string }[];
  unstable: { story: string; mode: string }[];
  errors: { story: string; mode: string; message: string }[];
  state: "none" | "changed";
};

const inlineCode = (text: string) => `\`${text.replaceAll("`", "'")}\``;

/** Why the base can't be compared with, or null when it can. */
export function incomparable(head: Manifest, base: Manifest | null) {
  if (!base) return "No base was given, so every picture counts as added.";
  const a = base.environment;
  const b = head.environment;
  if (JSON.stringify(a) === JSON.stringify(b)) return null;
  const what = (["chrome", "os", "fonts"] as const)
    .filter((k) => a[k] !== b[k])
    .map((k) => `${k} ${inlineCode(a[k])} → ${inlineCode(b[k])}`);
  return `The base's pictures were taken in another environment (${what.join(", ")}), so every picture counts as added.`;
}

const shotsOf = (manifest: Manifest | null) =>
  new Map(manifest?.stories.flatMap((s) => Object.entries(s.shots).map(([mode, shot]) => [`${s.id} ${mode}`, shot])));

const hashOf = (shot: Shot | undefined) => (shot && "hash" in shot ? shot.hash : null);

/**
 * By hash. With `again`, a picture that differs from the base's is changed only when the second take has the same hash:
 * a picture that does not repeat is unstable, the base's look in the second take too, as is one that is unstable in the
 * base, which is never compared.
 */
export function compare(head: Manifest, base: Manifest | null, again?: Manifest): Diff {
  if (again && JSON.stringify(again.environment) !== JSON.stringify(head.environment)) {
    throw new Error("The second take comes from another environment than the first");
  }
  const comparable = incomparable(head, base) === null;
  const before = new Map<string, Shot>(comparable ? shotsOf(base) : []);
  const second = shotsOf(again ?? null);
  const diff: Diff = {
    base_commit: base?.commit ?? null,
    changed: [],
    added: [],
    removed: [],
    unstable: [],
    errors: [],
    state: "none",
  };
  const pictured = new Set<string>();
  for (const s of head.stories) {
    for (const [mode, shot] of Object.entries(s.shots)) {
      const key = `${s.id} ${mode}`;
      pictured.add(key);
      if ("unstable" in shot) diff.unstable.push({ story: s.id, mode });
      else if ("error" in shot) diff.errors.push({ story: s.id, mode, message: shot.error });
      else {
        const was = before.get(key);
        if (was && "unstable" in was) diff.unstable.push({ story: s.id, mode });
        else if (!was || !("hash" in was)) diff.added.push({ story: s.id, mode, after: shot.hash });
        else if (was.hash === shot.hash) continue;
        else if (again && hashOf(second.get(key)) !== shot.hash) diff.unstable.push({ story: s.id, mode });
        else diff.changed.push({ story: s.id, mode, before: was.hash, after: shot.hash });
      }
    }
  }
  for (const [key, shot] of before) {
    if (pictured.has(key) || !("hash" in shot)) continue;
    const [story, mode] = key.split(" ") as [string, string];
    diff.removed.push({ story, mode, before: shot.hash });
  }
  diff.state = diff.changed.length ? "changed" : "none";
  return diff;
}

/** Where two takes differ, in words: how many pixels, in which box of the picture (its pixels, from the top left). */
const whereOf = (d: Difference | undefined) =>
  d ? `: ${d.pixels} pixels differ, in ${d.width}×${d.height} at ${d.x},${d.y}` : "";

/**
 * Why a picture of the diff is unstable, in words, from the first take (`head`), the base's pictures and the second
 * take, and where its two takes differ when both were kept.
 */
function unstableReason(head: Manifest, base: Manifest | null, again?: Manifest) {
  const first = shotsOf(head);
  const before = shotsOf(base);
  const second = shotsOf(again ?? null);
  return (x: { story: string; mode: string }) => {
    const key = `${x.story} ${x.mode}`;
    const shot = first.get(key);
    const was = before.get(key);
    if (was && "unstable" in was) return "unstable in the base, not compared";
    if (!shot || "unstable" in shot) return `two pictures in a row differ${whereOf(shot?.differs)}`;
    const retake = second.get(key);
    if (!retake) return "missing from the second take";
    if ("error" in retake) return `broken in the second take: ${retake.error.split("\n")[0]}`;
    if ("unstable" in retake) return `two pictures in a row differ in the second take${whereOf(retake.differs)}`;
    if (was && "hash" in was && retake.hash === was.hash) {
      return `the second take drew the base's picture, the first another${whereOf(retake.differs)}`;
    }
    return `differs from one take to the next${whereOf(retake.differs)}`;
  };
}

/** How many stories a list of pictures is from. */
const storyCount = (list: { story: string }[]) => new Set(list.map((x) => x.story)).size;

/** Up to `max` names, then how many more. */
export function names(list: string[], max = 20) {
  const unique = [...new Set(list)];
  const shown = unique.slice(0, max).map((n) => `- ${n}`);
  return unique.length > max ? [...shown, `- and ${unique.length - max} more`] : shown;
}

/** A story as people know it: `Kit/Actions/Button/Primary`. */
const titlesOf = (manifest: Manifest) => new Map(manifest.stories.map((s) => [s.id, `${s.title}/${s.name}`] as const));

/** The head's pictures of one flat colour, but for stories tagged `renders-nothing`, whose author means it. */
const blankOf = (head: Manifest) =>
  head.stories
    .filter((s) => !s.tags.includes("renders-nothing"))
    .flatMap((s) => Object.entries(s.shots).flatMap(([mode, shot]) => ("flat" in shot ? [{ story: s.id, mode }] : [])));

/**
 * What changed, in words: the changed stories, then the unstable, the broken and the blank ones. `reason` says why each
 * unstable picture is.
 */
function details(diff: Diff, head: Manifest, reason: (x: { story: string; mode: string }) => string) {
  const titles = titlesOf(head);
  const title = (x: { story: string }) => titles.get(x.story) ?? x.story;
  const lines: string[] = [];
  if (diff.changed.length) lines.push("", "Changed:", ...names(diff.changed.map(title)));
  if (diff.unstable.length) {
    lines.push(
      "",
      "Unstable (not counted as changed):",
      ...names(diff.unstable.map((x) => `${title(x)} (${x.mode}): ${reason(x)}`)),
    );
  }
  if (diff.errors.length) {
    lines.push("", "Broken:", ...names(diff.errors.map((x) => `${title(x)} (${x.mode}): ${x.message.split("\n")[0]}`)));
  }
  const blank = blankOf(head);
  if (blank.length) {
    lines.push(
      "",
      "Blank (one flat colour, the story draws nothing):",
      ...names(blank.map((x) => `${title(x)} (${x.mode})`)),
    );
  }
  return lines;
}

/** `head` is the first take, as capture.ts wrote it. */
export function summary(
  diff: Diff,
  head: Manifest,
  why: string | null,
  takes: { base?: Manifest | null; again?: Manifest } = {},
) {
  const { base = null, again } = takes;
  const headline = {
    none: "No picture changed.",
    changed: `${storyCount(diff.changed)} changed since \`${diff.base_commit?.slice(0, 7)}\`.`,
  }[diff.state];
  return [
    "## Pictures",
    "",
    headline,
    "",
    `${diff.changed.length} pictures changed, ${diff.added.length} added, ${diff.removed.length} removed, ${diff.unstable.length} unstable, ${diff.errors.length} broken, ${blankOf(head).length} blank.`,
    ...(why
      ? ["", why]
      : diff.base_commit
        ? ["", `Compared with the base at \`${diff.base_commit.slice(0, 7)}\`.`]
        : []),
    ...details(diff, head, unstableReason(head, base, again)),
    "",
  ].join("\n");
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      head: { type: "string" },
      base: { type: "string" },
      again: { type: "string" },
      out: { type: "string" },
    },
  });
  if (!values.head || !values.out) {
    throw new Error("Usage: compare.ts --head <manifest> [--base <manifest>] [--again <manifest>] --out <dir>");
  }
  const read = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Manifest;
  const head = read(values.head);
  const base = values.base ? read(values.base) : null;
  const again = values.again ? read(values.again) : undefined;
  const diff = compare(head, base, again);
  mkdirSync(values.out, { recursive: true });
  writeFileSync(join(values.out, "diff.json"), `${JSON.stringify(diff, null, 2)}\n`);
  writeFileSync(join(values.out, "summary.md"), summary(diff, head, incomparable(head, base), { base, again }));
  console.log(
    `Pictures: ${diff.state}, ${diff.changed.length} changed, ${diff.added.length} added, ${diff.removed.length} removed, ${diff.unstable.length} unstable`,
  );
}
