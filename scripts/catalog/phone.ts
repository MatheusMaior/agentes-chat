/**
 * Pictures of the phone app's screens on an Android emulator, on the made-up workspace (apps/mobile/pictures), with
 * nobody at the screen. Run inside the emulator step of .github/workflows/phone.yml, with `adb` on the PATH.
 *
 *   bun scripts/catalog/phone.ts --apk <file> --out <dir> [--base-dir <dir>] [--only <glob>] [--shard <k>/<n>] [--plain]
 *   bun scripts/catalog/phone.ts --join <part's out>... --out <dir>
 *
 * `--shard k/n` pictures the kth of n parts of the list (`shardOf`), on a device of its own: phone.yml runs the parts
 * side by side and `--join` puts their outputs together, the pictures aside (they leave a part's runner sealed).
 *
 * Each shot of `apps/mobile/pictures/screens.ts` is a link into the app: the first of a world starts the app cold
 * (its storage cleared), the next ones of the same world reach the running app. The app logs
 * `[pictures] settled <world>/<id> errors=<n>` once the screen is still; two screencaps a second apart that are the same
 * bytes are the picture. Light first, then dark (the system's night mode, which the app follows).
 *
 * Writes `<out>/manifest.json` (capture.ts's shape), `<out>/pictures/<sha256>.png`, `<out>/log.txt` (every `[pictures]`
 * line of the app), `<out>/broken.txt` (the hashes of the broken shots' pictures, sealed with the rest) and
 * `<out>/notes.md` (the display, counts, timings). A shot that breaks is recorded, never fatal; after three cold starts
 * in a row that never settle the app is taken not to start, and the rest is not pictured. `--plain` opens the app as a
 * person would, once, with no made-up workspace: a check of the build and the device.
 *
 * `--base-dir` holds main's pictures as base.ts downloads them: every picture that differs from main's is taken a second
 * time, each from a cold start, into `<out>/again/manifest.json` (compare.ts's `--again`), so that a screen which settles
 * in one of two looks is unstable rather than changed.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { type Shot as Row, SHOTS } from "../../apps/mobile/pictures/screens";
import { type Manifest, pngSize, type Shot } from "./capture";
import { compare } from "./compare";
import { contentBox, decode } from "./png";

export const PACKAGE = "chat.agentes.app.preview";
/** 390 x 844 points at 2x, as the web's phone pictures. */
export const DISPLAY = { width: 780, height: 1688, density: 320 };
const SETTLE_MS = 20_000;
const FIRST_SETTLE_MS = 60_000;
/** Cold starts in a row with no picture after which the app is taken not to start. */
const DEAD_AFTER = 3;
export const NOT_STARTED = "not pictured: the app did not start";
/**
 * Past this many changed pictures in one part a change sweeps, and a second take (about 25 s each) would cost more than
 * it tells. Per part, so that a screen whose few states all fall in one part still gets them.
 */
const AGAIN_MAX = 16;

/** Storybook's style: lower case, runs of anything else as one dash. */
const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

export const shotId = (shot: Pick<Row, "area" | "screen" | "state">) =>
  `phone-${slug(shot.area)}-${slug(shot.screen)}--${slug(shot.state)}`;

/** A mode named by the theme and the width in points. */
export const modeOf = (width: number, density: number, theme: "light" | "dark") =>
  `${theme}-${Math.round(width / (density / 160))}`;

/** The link that opens a shot: its path, and the world and shot it is for. */
export const linkOf = (shot: Pick<Row, "path" | "world">, id: string) => {
  const path = shot.path.replace(/^\//, "");
  return `agenteschat:///${path}${path.includes("?") ? "&" : "?"}pictures=${shot.world}/${id}`;
};

export type Line =
  | { kind: "settled"; key: string; errors: number }
  | { kind: "stuck" | "error"; key: string; text: string }
  | { kind: "other"; text: string };

/** One `[pictures]` line of the app's log, or null for any other line. */
export function parseLine(line: string): Line | null {
  const at = line.indexOf("[pictures] ");
  if (at < 0) return null;
  const text = line.slice(at + "[pictures] ".length).trim();
  const settled = /^settled (\S+) errors=(\d+)/.exec(text);
  if (settled) return { kind: "settled", key: settled[1] as string, errors: Number(settled[2]) };
  const other = /^(stuck|error) (\S+) ?(.*)$/.exec(text);
  if (other) return { kind: other[1] as "stuck" | "error", key: other[2] as string, text: other[3] as string };
  return { kind: "other", text };
}

/** The shots a glob over ids or `title/name` names, all without one. */
export function shotsOf(rows: Row[], only?: string) {
  const glob = only ? new Bun.Glob(only) : null;
  return rows
    .map((row) => ({ ...row, id: shotId(row) }))
    .filter((s) => !glob || glob.match(s.id) || glob.match(`Phone/${s.area}/${s.screen}/${s.state}`));
}

/**
 * The `k`th of `n` parts of the list (from 1), each in the list's order and about as long to picture as the others: a
 * shot that starts the app cold (a sheet, one marked cold, the one after a sheet, another world) takes about two and a
 * half links into the running app.
 */
export function shardOf<S extends { world: string; sheet?: true; cold?: true; after?: true }>(
  list: S[],
  k: number,
  n: number,
) {
  const weight = list.map((s, i) => {
    const before = list[i - 1];
    return s.sheet || s.cold || before?.sheet || before?.world !== s.world ? 5 : 2;
  });
  const total = weight.reduce((a, b) => a + b, 0);
  let at = 0;
  const parts: number[] = [];
  for (const [i, s] of list.entries()) {
    const w = weight[i] as number;
    const middle = at + w / 2;
    at += w;
    // A shot reached from the one before it goes in that one's part: on its own it would open cold and miss it.
    parts.push(s.after && i > 0 ? (parts[i - 1] as number) : Math.min(n, Math.floor((middle / total) * n) + 1));
  }
  return list.filter((_, i) => parts[i] === k);
}

/** `k/n` (1 ≤ k ≤ n), or null. */
export function parseShard(text: string | undefined) {
  const found = text ? /^(\d+)\/(\d+)$/.exec(text) : null;
  const [k, n] = found ? [Number(found[1]), Number(found[2])] : [0, 0];
  return k >= 1 && k <= n ? { k, n } : null;
}

/**
 * The outputs of a run's parts (`--shard`), each folder as `--out` writes it but its pictures (they stay sealed), as
 * one run's: the stories together in id order, the logs and broken lists one after the other, the notes under each
 * part's name. Parts pictured on two different devices are said in the notes.
 */
export function joinShards(dirs: string[], out: string) {
  const read = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Manifest;
  const text = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : "");
  const parts = dirs.map((dir) => ({ dir, head: read(join(dir, "manifest.json")) }));
  const first = parts[0]?.head;
  if (!first) throw new Error("No part to join");
  const merged = (list: Manifest[]): Manifest => ({
    ...first,
    stories: list.flatMap((m) => m.stories).sort((a, b) => a.id.localeCompare(b.id)),
  });
  mkdirSync(join(out, "again"), { recursive: true });
  writeFileSync(join(out, "manifest.json"), `${JSON.stringify(merged(parts.map((p) => p.head)), null, 2)}\n`);
  const again = parts.flatMap((p) => {
    const file = join(p.dir, "again", "manifest.json");
    return existsSync(file) ? [read(file)] : [];
  });
  writeFileSync(join(out, "again", "manifest.json"), `${JSON.stringify(merged(again), null, 2)}\n`);
  writeFileSync(join(out, "log.txt"), parts.map((p) => text(join(p.dir, "log.txt"))).join(""));
  writeFileSync(join(out, "broken.txt"), parts.map((p) => text(join(p.dir, "broken.txt"))).join(""));
  const other = parts.filter((p) => JSON.stringify(p.head.environment) !== JSON.stringify(first.environment));
  const notes = parts.map((p, i) => `**Part ${i + 1} of ${parts.length}.** ${text(join(p.dir, "notes.md")).trim()}`);
  if (other.length) notes.push(`${other.length} parts were pictured on another device than the first's.`);
  const same = samePictures(merged(parts.map((p) => p.head)).stories);
  if (same.length)
    notes.push(
      [
        "Two states of one screen with the same picture (one does not show its state):",
        ...same.map((s) => `- ${s}`),
      ].join("\n"),
    );
  writeFileSync(join(out, "notes.md"), `${notes.join("\n\n")}\n`);
}

/** Shots of one route file whose pictures are the same in a look, said once a pair with the looks they share. */
export function samePictures(stories: Manifest["stories"]): string[] {
  const first = new Map<string, string>();
  const pairs = new Map<string, string[]>();
  for (const s of stories)
    for (const [mode, shot] of Object.entries(s.shots ?? {})) {
      if (!("hash" in shot)) continue;
      const key = `${s.file}\n${mode}\n${shot.hash}`;
      const title = `${s.title}/${s.name}`;
      const before = first.get(key);
      if (!before) first.set(key, title);
      else pairs.set(`${before} and ${title}`, [...(pairs.get(`${before} and ${title}`) ?? []), mode]);
    }
  return [...pairs].map(([pair, modes]) => `${pair} (${modes.join(", ")})`);
}

/**
 * A broken shot whose app still came up: its screen broke while drawing (`N errors`), or the app went somewhere else
 * (`stuck: path …`, `stuck: not found`) or kept asking (`stuck: N calls in flight`).
 */
export const appStarted = (error: string) => /^(\d+ errors|stuck: (path |not found|\d+ calls))/.test(error);

/**
 * The shots in order, each from a cold start (`fresh`) when `cold`, for a sheet or a shot marked `cold`, after a
 * broken shot, or in another world. After `DEAD_AFTER` cold starts in a row where the app never came up (`life.dead`,
 * kept from one walk to the next), the rest is not pictured: an app that does not start would wait out the limit on
 * every shot.
 */
export async function walkShots<S extends { id: string; world: string; sheet?: true; cold?: true }>(
  list: S[],
  cold: boolean,
  life: { dead: number },
  shoot: (shot: S, fresh: boolean) => Promise<Shot>,
) {
  const results = new Map<string, Shot>();
  let running: string | null = null;
  for (const shot of list) {
    if (life.dead >= DEAD_AFTER) {
      results.set(shot.id, { error: NOT_STARTED });
      continue;
    }
    const fresh = cold || shot.sheet === true || shot.cold === true || running !== shot.world;
    const result = await shoot(shot, fresh);
    results.set(shot.id, result);
    const ok = !("error" in result);
    if (ok || ("error" in result && appStarted(result.error))) life.dead = 0;
    else if (fresh) life.dead++;
    // A sheet opens over the app's first screen, never over the previous shot.
    running = ok && !shot.sheet ? shot.world : null;
  }
  return results;
}

const adbBytes = (...args: string[]) => {
  const r = Bun.spawnSync(["adb", ...args], { stdout: "pipe", stderr: "pipe" });
  return r.stdout;
};
const adb = (...args: string[]) =>
  adbBytes(...args)
    .toString()
    .trim();
const shell = (command: string) => adb("shell", command);
const sleep = (ms: number) => Bun.sleep(ms);

function picture() {
  shell("am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS");
  return new Uint8Array(adbBytes("exec-out", "screencap", "-p"));
}
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const same = (a: Uint8Array, b: Uint8Array) => a.length > 0 && Buffer.compare(a, b) === 0;

async function prepareDevice(notes: string[]) {
  adb("wait-for-device");
  while (shell("getprop sys.boot_completed") !== "1") await sleep(2000);
  // A cold emulator is slow for a while after it boots and asks whether to close what does not answer, over
  // whatever is on the screen.
  await sleep(25_000);
  for (const command of [
    "settings put global hide_error_dialogs 1",
    "settings put secure show_ime_with_hard_keyboard 0",
    "settings put global sysui_demo_allowed 1",
    "am broadcast -a com.android.systemui.demo -e command enter",
    "am broadcast -a com.android.systemui.demo -e command clock -e hhmm 1344",
    "am broadcast -a com.android.systemui.demo -e command battery -e level 100 -e plugged false",
    "am broadcast -a com.android.systemui.demo -e command network -e wifi show -e level 4 -e mobile hide",
    "am broadcast -a com.android.systemui.demo -e command notifications -e visible false",
  ])
    shell(command);
  const display = () => `${shell("wm size")} / ${shell("wm density")}`;
  const want = `${DISPLAY.width}x${DISPLAY.height}`;
  let seen = display();
  if (seen.includes(want) && seen.includes(String(DISPLAY.density))) notes.push(`Display set by the AVD: ${seen}.`);
  else {
    shell(`wm size ${want}`);
    shell(`wm density ${DISPLAY.density}`);
    const before = seen;
    seen = display();
    notes.push(`Display was ${before}; set with wm: ${seen}.`);
  }
  // The override, when there is one, is the last line.
  const size = [...shell("wm size").matchAll(/(\d+)x(\d+)/g)].at(-1);
  const density = [...shell("wm density").matchAll(/: (\d+)/g)].at(-1);
  return {
    width: Number(size?.[1] ?? DISPLAY.width),
    height: Number(size?.[2] ?? DISPLAY.height),
    density: Number(density?.[1] ?? DISPLAY.density),
  };
}

/** `Pkg.Revision` of a `source.properties` file, or null. */
export const revisionOf = (properties: string) => /^Pkg\.Revision\s*=\s*(\S+)/m.exec(properties)?.[1] ?? null;

function environment(display: { width: number; height: number; density: number }) {
  const home = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? "";
  const file = join(home, "emulator", "source.properties");
  const emulator = existsSync(file) ? revisionOf(readFileSync(file, "utf8")) : null;
  const fonts = createHash("sha256").update(shell("ls -l /system/fonts")).digest("hex").slice(0, 16);
  return {
    chrome: `android-emulator ${emulator ?? "unknown"}`,
    os: `${shell("getprop ro.build.fingerprint")} ${shell("getprop persist.sys.timezone")} ${display.width}x${display.height}@${display.density}`,
    fonts,
  };
}

/** The app's `[pictures]` lines since the log was last cleared. */
const appLines = () =>
  adb("logcat", "-d", "-s", "ReactNativeJS:V")
    .split("\n")
    .flatMap((l) => (l.includes("[pictures] ") ? [l.slice(l.indexOf("[pictures] "))] : []));

const USAGE =
  "Usage: phone.ts --apk <file> --out <dir> [--base-dir <dir>] [--only <glob>] [--shard <k>/<n>] [--plain], or phone.ts --join <dir>... --out <dir>";

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      apk: { type: "string" },
      out: { type: "string" },
      only: { type: "string" },
      shard: { type: "string" },
      join: { type: "boolean", default: false },
      "base-dir": { type: "string" },
      plain: { type: "boolean", default: false },
    },
  });
  if (values.join) {
    if (!values.out || positionals.length === 0) throw new Error(USAGE);
    joinShards(positionals, values.out);
    process.exit(0);
  }
  const shard = values.shard === undefined ? { k: 1, n: 1 } : parseShard(values.shard);
  if (!values.apk || !values.out || !shard) throw new Error(USAGE);
  const out = values.out;
  const started = Date.now();
  mkdirSync(join(out, "pictures"), { recursive: true });
  const notes: string[] = [];
  const log = (line: string) => appendFileSync(join(out, "log.txt"), `${line}\n`);
  writeFileSync(join(out, "log.txt"), "");
  const broken: string[] = [];

  const display = await prepareDevice(notes);
  const install = Bun.spawnSync(["adb", "install", "-r", "-g", values.apk]);
  if (install.exitCode !== 0) throw new Error(`adb install failed: ${install.stderr.toString()}`);
  const env = environment(display);
  const scale = display.density / 160;
  const themes = ["light", "dark"] as const;
  const modes = themes.map((theme) => ({
    id: modeOf(display.width, display.density, theme),
    theme,
    width: Math.round(display.width / scale),
    scale,
    locale: "en",
  }));

  /** Two takes a second apart; again once if they differ. */
  const take = async (): Promise<{ png: Uint8Array } | null> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const a = picture();
      await sleep(1000);
      const b = picture();
      if (same(a, b)) return { png: a };
      await sleep(1000);
    }
    return null;
  };
  const keep = (png: Uint8Array): Extract<Shot, { hash: string }> => {
    const hash = sha(png);
    writeFileSync(join(out, "pictures", `${hash}.png`), png);
    let flat = false;
    try {
      flat = contentBox(decode(png)) === "flat";
    } catch {}
    return { hash, ...pngSize(png), ...(flat ? { flat: true as const } : {}) };
  };

  const stories: Manifest["stories"] = [];
  const timings = { cold: [] as number[], warm: [] as number[] };
  /** What the screens asked for that the made-up workspace lacks, by shot; and requests blocked, by how many shots. */
  const missing = new Map<string, Set<string>>();
  const blocked = new Map<string, Set<string>>();
  const later: string[] = [];

  if (values.plain) {
    shell(`am force-stop ${PACKAGE}`);
    shell(`pm clear ${PACKAGE}`);
    shell(`pm grant ${PACKAGE} android.permission.POST_NOTIFICATIONS`);
    const shots: Record<string, Shot> = {};
    for (const mode of modes) {
      shell(`cmd uimode night ${mode.theme === "dark" ? "yes" : "no"}`);
      shell(`am force-stop ${PACKAGE}`);
      shell(`am start -W -n ${PACKAGE}/.MainActivity`);
      await sleep(20_000);
      const taken = await take();
      shots[mode.id] = taken ? keep(taken.png) : { unstable: true };
    }
    stories.push({
      id: "phone-shell-launch--plain",
      title: "Phone/Shell/Launch",
      name: "Plain",
      file: "apps/mobile/app/_layout.tsx",
      tags: ["phone"],
      shots,
    });
  } else {
    const shots = shardOf(shotsOf(SHOTS, values.only), shard.k, shard.n);
    type Listed = (typeof shots)[number];
    const title = (s: Listed) => `Phone/${s.area}/${s.screen}/${s.state}`;

    /** One shot: the picture when its screen settles, else what broke (with a picture of the screen, sealed). */
    const shoot = async (shot: Listed, mode: (typeof modes)[number], cold: boolean): Promise<Shot> => {
      const key = `${shot.world}/${shot.id}`;
      const at = Date.now();
      shell("logcat -c");
      if (cold) {
        shell(`am force-stop ${PACKAGE}`);
        shell(`pm clear ${PACKAGE}`);
        shell(`pm grant ${PACKAGE} android.permission.POST_NOTIFICATIONS`);
      }
      shell(`am start -W -a android.intent.action.VIEW -d '${linkOf(shot, shot.id)}' ${PACKAGE}`);
      const limit = (cold ? FIRST_SETTLE_MS : SETTLE_MS) + 10_000;
      let ended: Line | null = null;
      let firstError: string | null = null;
      while (!ended && Date.now() - at < limit) {
        await sleep(200);
        for (const line of appLines()) {
          const parsed = parseLine(line);
          if (!parsed) continue;
          if (parsed.kind === "error" && parsed.key === key) firstError ??= parsed.text;
          if ((parsed.kind === "settled" || parsed.kind === "stuck") && parsed.key === key) ended = parsed;
        }
        if (!ended && !shell(`pidof ${PACKAGE}`)) {
          await sleep(500);
          if (!shell(`pidof ${PACKAGE}`)) break;
        }
      }
      for (const line of appLines()) {
        log(`${mode.id} ${line}`);
        const parsed = parseLine(line);
        if (parsed?.kind !== "other") continue;
        const into = /^(api|auth)-missing /.test(parsed.text)
          ? missing
          : parsed.text.startsWith("fetch-blocked ")
            ? blocked
            : null;
        const what = parsed.text.split(" ").slice(0, 2).join(" ");
        const by = into === missing ? what : parsed.text;
        if (into) into.set(by, (into.get(by) ?? new Set()).add(into === missing ? title(shot) : shot.id));
      }
      if (ended?.kind === "settled" && ended.errors === 0) {
        const taken = await take();
        (cold ? timings.cold : timings.warm).push(Date.now() - at);
        return taken ? keep(taken.png) : { unstable: true };
      }
      const why =
        ended?.kind === "settled"
          ? `${ended.errors} errors: ${firstError ?? "see log.txt"}`
          : ended?.kind === "stuck"
            ? `stuck: ${ended.text}${firstError ? `: ${firstError}` : ""}`
            : shell(`pidof ${PACKAGE}`)
              ? `did not settle in ${Math.round(limit / 1000)} s`
              : "the app closed";
      const shotPng = keep(picture());
      broken.push(shotPng.hash);
      log(`${mode.id} BROKEN ${key} ${why}`);
      log(adb("logcat", "-d", "-t", "200", "-v", "brief", "*:W", "ReactNativeJS:V"));
      return { error: `${why}; picture ${shotPng.hash}` };
    };

    const life = { dead: 0 };
    /** The shots of one mode into `slots`, the app started again for each when `cold`. */
    const walk = async (
      list: Listed[],
      mode: (typeof modes)[number],
      slots: Map<string, Record<string, Shot>>,
      cold: boolean,
    ) => {
      shell(`cmd uimode night ${mode.theme === "dark" ? "yes" : "no"}`);
      // The system bars are the system's, not the app's: the status bar's layout moves between two boots of the same
      // emulator and the home handle's shade follows what is under it, so the clock, the icons and the handle are
      // hidden and the app draws under empty bars.
      shell("cmd statusbar send-disable-flag clock system-icons notification-icons home recents");
      await sleep(2000);
      for (const [id, result] of await walkShots(list, cold, life, (shot, fresh) => shoot(shot, mode, fresh))) {
        slots.set(id, { ...slots.get(id), [mode.id]: result });
      }
    };

    const byId = new Map(shots.map((s) => [s.id, {} as Record<string, Shot>]));
    // The first launch after the install kept the splash up longer and laid the app out without the navigation
    // bar's inset: it is opened once, unpictured.
    const warmUp = shots[0];
    if (warmUp) {
      shell(`am start -W -a android.intent.action.VIEW -d '${linkOf(warmUp, warmUp.id)}' ${PACKAGE}`);
      await sleep(15_000);
      shell(`am force-stop ${PACKAGE}`);
    }
    for (const mode of modes) await walk(shots, mode, byId, false);
    if (life.dead >= DEAD_AFTER)
      later.push(`The app did not start ${DEAD_AFTER} times in a row: the rest was not pictured.`);
    const storiesOf = (slots: Map<string, Record<string, Shot>>) =>
      shots
        .filter((s) => slots.has(s.id))
        .map((s) => ({
          id: s.id,
          title: `Phone/${s.area}/${s.screen}`,
          name: s.state,
          file: `apps/mobile/app/${s.route}`,
          tags: ["phone", `world:${s.world}`],
          shots: slots.get(s.id) ?? {},
        }));
    stories.push(...storiesOf(byId));

    const baseDir = values["base-dir"];
    if (baseDir) {
      const read = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Manifest;
      const baseFile = join(baseDir, "manifest.json");
      const base = existsSync(baseFile) ? read(baseFile) : null;
      const seen = [...new Bun.Glob("seen/*/manifest.json").scanSync(baseDir)].map((f) => read(join(baseDir, f)));
      const head: Manifest = { version: 1, commit: "", environment: env, modes, stories };
      const changed = compare(head, base, undefined, seen).changed;
      const again = new Map<string, Record<string, Shot>>();
      if (changed.length > AGAIN_MAX) {
        later.push(
          `${changed.length} pictures differ from main's: a sweeping change, so they were not taken a second time.`,
        );
        for (const s of stories) again.set(s.id, s.shots);
      } else if (changed.length) {
        const started2 = Date.now();
        for (const mode of modes) {
          const ids = new Set(changed.filter((c) => c.mode === mode.id).map((c) => c.story));
          if (ids.size)
            await walk(
              shots.filter((s) => ids.has(s.id)),
              mode,
              again,
              true,
            );
        }
        later.push(
          `${changed.length} pictures differ from main's and were taken a second time, each from a cold start, in ${((Date.now() - started2) / 60_000).toFixed(1)} min.`,
        );
      }
      mkdirSync(join(out, "again"), { recursive: true });
      const second: Manifest = {
        version: 1,
        commit: process.env.GITHUB_SHA ?? "local",
        environment: env,
        modes,
        stories: storiesOf(again),
      };
      writeFileSync(join(out, "again", "manifest.json"), `${JSON.stringify(second, null, 2)}\n`);
    }
  }

  const manifest: Manifest = {
    version: 1,
    commit: process.env.GITHUB_SHA ?? "local",
    environment: env,
    modes,
    stories: stories.sort((a, b) => a.id.localeCompare(b.id)),
  };
  writeFileSync(join(out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(join(out, "broken.txt"), broken.map((h) => `${h}\n`).join(""));
  const all = stories.flatMap((s) => Object.values(s.shots));
  const count = {
    pictures: all.filter((s) => "hash" in s).length,
    unstable: all.filter((s) => "unstable" in s).length,
    broken: all.filter((s) => "error" in s).length,
  };
  const mean = (list: number[]) =>
    list.length ? (list.reduce((a, b) => a + b, 0) / list.length / 1000).toFixed(1) : "-";
  const minutes = ((Date.now() - started) / 60_000).toFixed(1);
  notes.push(
    `${stories.length} shots, ${count.pictures} pictures, ${count.unstable} unstable, ${count.broken} broken, in ${minutes} min on the device.`,
    `Seconds to a picture: ${mean(timings.cold)} from a cold start (${timings.cold.length}), ${mean(timings.warm)} from a link into the running app (${timings.warm.length}).`,
    // The emulator draws in software: a shader's pixels can differ on another processor.
    `Runner processor: ${cpus()[0]?.model ?? "unknown"}.`,
    ...later,
    ...(missing.size
      ? [
          "",
          "Not in the made-up workspace, asked for by these shots:",
          ...[...missing]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([m, by]) => `- ${m}: ${[...by].sort().join(", ")}`),
        ]
      : []),
    ...(blocked.size
      ? [
          "",
          "Requests that bypass the api, blocked (with how many shots made them):",
          ...[...blocked]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([m, by]) => `- ${m.slice("fetch-blocked ".length)}: ${by.size}`),
        ]
      : []),
  );
  writeFileSync(join(out, "notes.md"), `${notes.join("\n")}\n`);
  console.log(notes.join("\n"));
}
