import {
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { cp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { awakeClock } from "./awake";

/**
 * The plugins of a ChatGPT account, downloaded once and not each time Codex opens.
 *
 * Codex (read in 0.172.0 and 0.180.0) downloads its account's installed plugins, up to 100 MB each and one after the
 * other, in the background of every `codex app-server` that starts with a `CODEX_HOME` that lacks them. Three things
 * made it download them again and again:
 *
 * - A process that asks one thing and closes (the plan's limits, who is signed in) began the downloads and cut them
 *   short: those start without plugins (`CODEX_NO_PLUGINS`).
 * - A download cut short starts from zero in the next process: one that ends with its background turn, or for being
 *   idle, waits for the downloads first (`CodexPluginWatch.pending`).
 * - A plugin Codex can't install (a download that fails, a package it refuses) is downloaded whole again by every
 *   process, with no wait: a stand-in takes its place until the next try, later each time (`RETRY_AFTER_MS`).
 *
 * A stand-in is the folder Codex looks for before a download (`plugins/cache/<marketplace>/<plugin>/<version>`), with
 * our marker (`STAND_IN`) and a copy of the plugin's last version that did install, if any, which so keeps working.
 * When its time comes, `openPlugins` names another plugin in the receipt beside it: Codex tries again, and replaces
 * the whole folder once it installs. Nothing Codex installed is ever removed here.
 */

/** For a process that asks one thing and closes. What is installed stays installed. */
export const CODEX_NO_PLUGINS = ["-c", "features.plugins=false"];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** How long after a try that failed Codex may try a plugin again: the first, the second… and the last from then on. */
export const RETRY_AFTER_MS = [15 * MINUTE, HOUR, 4 * HOUR, 12 * HOUR, 24 * HOUR];
const RETRY_LONGEST_MS = 24 * HOUR;

/** Codex gives each download 60 s, then checks and unpacks it; before the first it reads the account's list. */
const START_MS = 15_000;
const EACH_MS = 70_000;
/** No process waits longer than this for its downloads. */
export const PLUGINS_WAIT_MAX_MS = 15 * MINUTE;

const STAND_IN = ".agentes-retry.json";
/** Codex's own file beside a plugin's versions: which plugin of the account they are. */
const RECEIPT = ".codex-remote-plugin-install.json";
/** A receipt's plugin while Codex may try it again: no account has it. */
const TRY_AGAIN = "agentes-retry";
/** Where a stand-in is put together: beside the cache, since Codex reads every folder in it as a plugin's. */
const BUILD = ".agentes-stand-in-";

export interface CodexPlugin {
  marketplace: string;
  name: string;
  version: string;
  remoteId: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** One folder's name, as Codex's own check: these come from the account's list and become paths. */
const segment = (v: unknown): v is string =>
  typeof v === "string" && /^[A-Za-z0-9._+-]{1,200}$/.test(v) && v !== "." && v !== "..";

/**
 * The account's plugins in a `plugin/installed` answer (`marketplaces[].plugins[]`). Left out: one that isn't the
 * account's (no remote id), and one without a version, which Codex downloads each time whatever is there.
 */
export function accountPlugins(result: unknown): CodexPlugin[] {
  const out: CodexPlugin[] = [];
  for (const m of isObj(result) && Array.isArray(result.marketplaces) ? result.marketplaces : []) {
    if (!isObj(m) || !segment(m.name)) continue;
    for (const p of Array.isArray(m.plugins) ? m.plugins : []) {
      if (!isObj(p) || p.installed !== true || !segment(p.name) || !segment(p.version)) continue;
      if (typeof p.remotePluginId !== "string" || !p.remotePluginId) continue;
      out.push({ marketplace: m.name, name: p.name, version: p.version, remoteId: p.remotePluginId });
    }
  }
  return out;
}

const cacheOf = (home: string) => path.join(home, "plugins", "cache");
const baseOf = (home: string, p: CodexPlugin) => path.join(cacheOf(home), p.marketplace, p.name);

interface StandIn {
  /** Tries that failed so far. */
  times: number;
  /** When the last one was seen to fail, and when Codex may try again (epoch ms). */
  at: number;
  retryAt: number;
  remoteId: string;
}

/** A version folder's marker: null when it has none (Codex installed it). One that can't be read is due now. */
function standIn(dir: string): StandIn | null {
  const file = path.join(dir, STAND_IN);
  if (!existsSync(file)) return null;
  try {
    const v: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (isObj(v)) {
      const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
      return {
        times: Math.max(0, Math.floor(n(v.times))),
        at: n(v.at),
        retryAt: n(v.retryAt),
        remoteId: typeof v.remoteId === "string" ? v.remoteId : "",
      };
    }
  } catch {
    // unreadable: due now
  }
  return { times: 0, at: 0, retryAt: 0, remoteId: "" };
}

/** Its next try is still ahead; further than the longest wait, the computer's clock moved, and it is due. */
const waiting = (s: StandIn, now: number) =>
  s.remoteId !== "" && s.retryAt > now && s.retryAt - now <= RETRY_LONGEST_MS;

const foldersIn = (dir: string): string[] => {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return [];
  }
};

function writeWhole(file: string, value: unknown) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, file);
}

const writeReceipt = (base: string, remoteId: string) =>
  writeWhole(path.join(base, RECEIPT), { schema_version: 1, remote_plugin_id: remoteId });

/**
 * Before a Codex starts on an account's home: it skips the plugins whose next try is still ahead, and tries the ones
 * that are due. Never throws: at worst Codex downloads what it would have.
 */
export function openPlugins(home: string, now = Date.now()) {
  const cache = cacheOf(home);
  // Left by a runner that ended while it copied one.
  for (const name of foldersIn(path.join(home, "plugins")).filter((n) => n.startsWith(BUILD))) {
    const dir = path.join(home, "plugins", name);
    try {
      if (now - statSync(dir).mtimeMs > HOUR) rmSync(dir, { recursive: true, force: true });
    } catch {
      // gone, or the next one tries again
    }
  }
  for (const marketplace of foldersIn(cache))
    for (const name of foldersIn(path.join(cache, marketplace))) {
      const base = path.join(cache, marketplace, name);
      const marks = foldersIn(base).flatMap((version) => standIn(path.join(base, version)) ?? []);
      if (marks.length === 0) continue;
      const wait = marks.find((s) => waiting(s, now));
      try {
        writeReceipt(base, wait ? wait.remoteId : TRY_AGAIN);
      } catch {
        // the next one tries again
      }
    }
}

/** Versions as people order them: 1.10.0 after 1.9.0. */
const byVersion = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

let temps = 0;

/**
 * Codex tried this plugin and couldn't install it: its stand-in, until the next try. Returns when that is, or null when
 * Codex has it after all (another process installed it) or the disk refused.
 */
export async function putStandIn(home: string, p: CodexPlugin, now = Date.now()): Promise<number | null> {
  const base = baseOf(home, p);
  const dir = path.join(base, p.version);
  const before = existsSync(dir) ? standIn(dir) : null;
  if (existsSync(dir) && !before) return null;
  const times = (before?.times ?? 0) + 1;
  const retryAt = now + (RETRY_AFTER_MS[times - 1] ?? RETRY_LONGEST_MS);
  const mark: StandIn = { times, at: now, retryAt, remoteId: p.remoteId };
  if (before) {
    writeWhole(path.join(dir, STAND_IN), mark);
    writeReceipt(base, p.remoteId);
    return retryAt;
  }
  const tmp = path.join(home, "plugins", `${BUILD}${process.pid}-${++temps}`);
  try {
    const last = foldersIn(base)
      .filter((v) => !standIn(path.join(base, v)))
      .sort(byVersion)
      .at(-1);
    if (last)
      await cp(path.join(base, last), tmp, {
        recursive: true,
        verbatimSymlinks: true,
        mode: constants.COPYFILE_FICLONE,
      });
    else await mkdir(tmp, { recursive: true });
    writeFileSync(path.join(tmp, STAND_IN), JSON.stringify(mark));
    // Installed meanwhile, by another process on this account: that one stays.
    if (existsSync(dir)) return null;
    mkdirSync(base, { recursive: true });
    // The receipt first: a version without one is downloaded, or taken for installed for good.
    writeReceipt(base, p.remoteId);
    renameSync(tmp, dir);
    for (const v of foldersIn(base))
      if (v !== p.version && standIn(path.join(base, v))) rmSync(path.join(base, v), { recursive: true, force: true });
    return retryAt;
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** What one app-server may still be downloading, from its start until every plugin is there or had its time. */
export class CodexPluginWatch {
  private readonly startedAt = Date.now();
  /** Codex begins its downloads as it answers its list: a slow start takes nothing from their time. */
  private since = awakeClock.read();
  /** What it lacked when it started; null until its list comes. */
  private lacked: CodexPlugin[] | null = null;
  private total = 0;
  private over = false;
  /** Tests: the stand-ins being written. */
  done: Promise<void> = Promise.resolve();

  constructor(
    private readonly opts: {
      home: string;
      /** An account's own home, the runner's: never stand-ins in the folder of a person's own Codex. */
      account: boolean;
      log: (line: string) => void;
      /** Tests: how long the list and each plugin may take. */
      startMs?: number;
      eachMs?: number;
    },
  ) {}

  /** Its `plugin/installed` answer, asked as it started. None (an older Codex, no ChatGPT account): nothing to wait for. */
  listed(result: unknown) {
    this.since = awakeClock.read();
    const all = accountPlugins(result);
    this.total = all.length;
    this.lacked = all.filter((p) => {
      const dir = path.join(baseOf(this.opts.home, p), p.version);
      if (!existsSync(dir)) return true;
      const mark = standIn(dir);
      return mark !== null && !waiting(mark, this.startedAt);
    });
    if (this.lacked.length === 0) this.over = true;
  }

  /** Not there, nor seen to fail since this process started (by another one on the same account). */
  private missing(): CodexPlugin[] {
    return (this.lacked ?? []).filter((p) => {
      const dir = path.join(baseOf(this.opts.home, p), p.version);
      if (!existsSync(dir)) return true;
      const mark = standIn(dir);
      return mark !== null && mark.at < this.startedAt;
    });
  }

  /**
   * Whether closing it now could cut a download short. Once every plugin had the time Codex gives it, the ones still
   * missing failed: each gets its stand-in, and no more waiting. Awake time: a computer that slept downloaded nothing.
   */
  pending(): boolean {
    if (this.over) return false;
    const spent = awakeClock.read() - this.since;
    const start = this.opts.startMs ?? START_MS;
    if (this.lacked === null) {
      if (spent < start) return true;
      this.over = true;
      return false;
    }
    const missing = this.missing();
    const most = Math.min(start + this.lacked.length * (this.opts.eachMs ?? EACH_MS), PLUGINS_WAIT_MAX_MS);
    if (missing.length > 0 && spent < most) return true;
    this.over = true;
    this.done = this.finish(missing);
    return false;
  }

  /** Numbers only: which plugins an account has is its person's. */
  private async finish(failed: CodexPlugin[]) {
    const lacked = this.lacked?.length ?? 0;
    const next: number[] = [];
    if (this.opts.account)
      for (const p of failed) {
        const at = await putStandIn(this.opts.home, p).catch(() => null);
        if (at !== null) next.push(at);
      }
    this.opts.log(
      `codex plugins: ${this.total} in the account, ${lacked - failed.length} installed now, ${failed.length} failed${
        next.length ? `; next try in ${Math.round((Math.min(...next) - Date.now()) / MINUTE)} min` : ""
      }`,
    );
  }
}
