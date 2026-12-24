import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import {
  chmod,
  copyFile,
  lchown,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import type { CliFetchFailure, CliFetchState, FetchName, RunnerClisInfo } from "@agenteschat/adapters/machine-protocol";
import {
  CLI_NO_SELF_UPDATE,
  CLI_PINS,
  type CliBuild,
  type CliPin,
  type CliPins,
  isNewerVersion,
  ownCopyServes,
  PIN_CLIS,
  type PinCli,
  type PinPlatform,
  parseCliPins,
  pinPlatformOf,
} from "@agenteschat/providers/cli-pins";
import { GIT_BASH_PICK, gitBashPath } from "./cli-install";
import { RunnerError } from "./errors";
import { envValue, isExecutable, ownCommand, setCliPick, windowsShellLine } from "./executors";

/**
 * The one way this runner gets its coding CLIs (ADR 0228 §6). For each CLI the pin list names one version and each
 * system's build at the vendor's address with its hash (`@agenteschat/providers/cli-pins`; the server sends its own,
 * `clis.pins`, kept in `cli-pins.json`). The person's own copy runs when it is at that version or newer; otherwise,
 * where the CLI is wanted (an account of it here, the person's older copy, or a turn or a sign-in asking), this
 * fetches the pinned build, checks its hash, unpacks it aside and moves it in place under the runner's home, and has
 * `resolveCommand` run it (`setCliPick`). One fetch per CLI at a time, a failed one waits `RETRY_MS` unless someone
 * asks again, and nothing here throws but `ensure`. Each fetch is told as it goes (`onFetch`, throttled by
 * `progressGate`). In system mode (`shared`) only where no agent's user reaches a copy of the CLI at all (the
 * computer's setup installs them, root's, so no agent updates them), or past an older one for a vendor
 * release the server moved to (`systemCopy`, ADR 0327): root's, nobody else may change it, each linked from
 * `/usr/local/bin`, which is on every agent's PATH, where nothing else is there.
 */

/**
 * The command each CLI answers to on the PATH (Cursor's is `agent`; the Antigravity CLI's `agy`). Git for Windows'
 * bash is picked by a name of its own (`GIT_BASH_PICK`), never `git`: the runner's other `git` calls stay the PATH's.
 */
export const CLI_COMMAND: Readonly<Record<PinCli, string>> = {
  claude: "claude",
  codex: "codex",
  cursor: "agent",
  opencode: "opencode",
  grok: "grok",
  antigravity: "agy",
  devin: "devin",
  git: GIT_BASH_PICK,
};

/** Whether `name` is one the runner fetches (a request names it; the server's list may be newer than this runner). */
export const isPinCli = (name: string): name is PinCli => (PIN_CLIS as readonly string[]).includes(name);

/** The CLI a brain thinks with. */
export const CLI_OF_BRAIN: Readonly<Record<string, PinCli>> = {
  claude_code: "claude",
  codex: "codex",
  cursor: "cursor",
  opencode: "opencode",
  grok: "grok",
  antigravity: "antigravity",
  devin: "devin",
};

/** A download, its unpacking and their checks take at most this long (a slow line, a few hundred MB). */
const FETCH_MS = 20 * 60_000;
/** After a failed fetch, the next one that nobody asked for waits this long. */
export const RETRY_MS = 30 * 60_000;
/** A new pin's background fetches wait up to this long, a moment per computer, so a host's computers don't fetch at once. */
export const PIN_JITTER_MS = 30 * 60_000;

/** This computer's moment within `PIN_JITTER_MS`: the same on every reconnect, spread across computers. */
export function pinJitterMs(machineId: string | null | undefined): number {
  if (!machineId) return 0;
  return createHash("sha256").update(machineId).digest().readUInt32BE(0) % PIN_JITTER_MS;
}

/** A fetch's progress is told at most this often, or when it moved this much (percent). */
export const PROGRESS_MS = 1000;
export const PROGRESS_STEP = 5;
/**
 * An earlier copy of a CLI is kept this long after it last ran as the pinned one: a turn started on it may start it
 * again by its path (Claude Code re-executes itself), which open files alone don't survive. A turn's tool token lives
 * a day at most (`RUN_TOOL_TOKEN_TTL_MS`), so no turn needs it longer.
 */
export const KEEP_COPY_MS = 24 * 3600_000;
/** At most this many earlier copies of a CLI are kept for their age; one a process still runs is kept anyway. */
export const KEEP_COPIES = 3;
/** In a copy's folder: when it last was the one to run (ms), written as it moves in and again as it stops. */
export const COPY_STAMP = ".agentes-current-at";

/** Tells a fetch's progress only after `PROGRESS_MS`, or `PROGRESS_STEP` percent more, since the last one told. */
export function progressGate(now: () => number = Date.now) {
  let at = Number.NEGATIVE_INFINITY;
  let pct = Number.NEGATIVE_INFINITY;
  return (done: number, total: number | null): boolean => {
    const t = now();
    const p = total ? (done / total) * 100 : 0;
    if (t - at < PROGRESS_MS && (!total || p - pct < PROGRESS_STEP)) return false;
    at = t;
    pct = p;
    return true;
  };
}

/** A fetched copy and the pin it is of. */
interface Fetched {
  file: string;
  pin: CliPin;
}

class FetchError extends Error {
  constructor(
    readonly reason: CliFetchFailure,
    message: string,
  ) {
    super(message);
  }
}

/** Why a fetch failed, as the apps say it. */
function failureOf(err: unknown): CliFetchFailure {
  if (err instanceof FetchError) return err.reason;
  const code = (err as { code?: unknown; cause?: { code?: unknown } } | null)?.code;
  const cause = (err as { cause?: { code?: unknown } } | null)?.cause?.code;
  if (code === "ENOSPC" || cause === "ENOSPC") return "disk_full";
  const net = new Set(["ENOTFOUND", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "ENETUNREACH"]);
  if ((typeof code === "string" && net.has(code)) || (typeof cause === "string" && net.has(cause))) return "offline";
  if ((err as { name?: unknown } | null)?.name === "TimeoutError" || err instanceof TypeError) return "offline";
  return "failed";
}

/** The words a failure reads as in the runner's log and a turn's error. */
const FAILURE_WORDS: Record<CliFetchFailure, string> = {
  offline: "this computer couldn't reach the download",
  hash_mismatch: "the download didn't match the vendor's build, so it wasn't used",
  no_build: "there is no build of it for this computer's system",
  disk_full: "the disk is full",
  failed: "the download didn't finish",
};

export interface CliCopiesOptions {
  /** The runner's home: copies go in `clis/<cli>-<version>/`, the server's pins in `cli-pins.json`. */
  home: string;
  /** Desktop app: read its copies here and only trust the app's built-in download list. */
  preparedHome?: string;
  log: (line: string) => void;
  /** Whether a CLI is wanted here though no turn asks yet: an account of it on this computer. */
  inUse: (cli: PinCli) => boolean;
  /** A copy started or stopped being the one to run: the CLIs and the accounts' models are looked at again. */
  onChange: () => void;
  /** A fetch moved on (throttled), ended or failed: told to the server (`cli.fetch`). */
  onFetch: (cli: PinCli, state: CliFetchState) => void;
  /** Tests. */
  pins?: CliPins;
  platform?: PinPlatform | null;
  fetch?: typeof fetch;
  /**
   * The person's own copy of `cli` and its `--version` line; null: none. In system mode: the copy the agents reach,
   * and `released`: its pin is a vendor release the server moved to (`clis.pins`), not the code's (ADR 0327).
   */
  own?: (cli: PinCli, pinned: string, released: boolean) => Promise<{ file: string; version: string } | null>;
  /**
   * System mode: every agent's user runs the copies, so they are root's and closed to everyone else's writes, and each
   * is linked from `bin` (`/usr/local/bin`) unless something else is there.
   */
  shared?: { bin: string };
  /** How long a new pin's background fetches wait here (`pinJitterMs`); a turn or a sign-in asking never waits. */
  jitterMs?: () => number;
  now?: () => number;
}

export class CliCopies {
  private pins: CliPins;
  private readonly platform: PinPlatform | null;
  private running: Promise<void> | null = null;
  private readonly fetching = new Map<PinCli, Promise<Fetched>>();
  private readonly failedAt = new Map<PinCli, number>();
  private readonly picked = new Map<PinCli, string | undefined>();
  private readonly states = new Map<PinCli, CliFetchState>();
  /** Once named released, for good (kept in `cli-released.json`): see `setPins`. */
  private released: Set<PinCli>;
  /** The pin whose runner copy last ran, per CLI (kept in `cli-ran.json`): no pin goes below it (`setPins`). */
  private readonly ran: Partial<CliPins>;
  /** Background fetches start no earlier than this (`jitterMs` after a new pin). */
  private fetchFrom = 0;

  /** System mode: the copies are the agents' (`shared`). */
  readonly forAgents: boolean;

  constructor(private readonly opts: CliCopiesOptions) {
    this.forAgents = Boolean(opts.shared);
    this.platform = opts.platform === undefined ? thisPlatform() : opts.platform;
    this.pins =
      opts.pins ??
      (opts.preparedHome ? CLI_PINS : withKept(CLI_PINS, path.join(opts.home, "cli-pins.json"), this.platform));
    this.released = new Set(opts.preparedHome ? [] : keptReleased(path.join(opts.home, RELEASED_FILE)));
    this.ran = (!opts.preparedHome && keptPins(path.join(opts.home, RAN_FILE))) || {};
  }

  /** The CLIs fetched here on this system, and where each fetch stands (`hello.clis`). */
  info(): RunnerClisInfo {
    const fetchable = PIN_CLIS.filter((cli) => this.buildOf(cli)) as FetchName[];
    return { fetchable, fetch: Object.fromEntries(this.states) };
  }

  /**
   * The server's pin list (`clis.pins`): each CLI it names replaces the built-in one, kept for the next start.
   * `released`: the CLIs whose pin is a vendor release the server moved to (ADR 0327).
   *
   * Never a downgrade (ADR 0327): a pin older than the one whose copy is here, or whose copy last ran while a newer
   * one still downloads, is ignored (a release held, `CLI_RELEASES` turned off, a workspace out of the canary, a code
   * pin catching up), and a CLI once named released
   * stays so, or a system-mode runner would read its image's older copy as the pin again. Both are kept on disk for a
   * restart, which runs on them before the server's list comes.
   */
  async setPins(raw: unknown, released: unknown = []) {
    // A workspace the person connects to their desktop must not choose what it downloads and runs.
    if (this.opts.preparedHome) return;
    const given = parseCliPins(raw);
    if (!given) return;
    const next = { ...CLI_PINS, ...given };
    const kept: Partial<CliPins> = {};
    for (const cli of PIN_CLIS) {
      const had = this.hasCopy(cli) ? this.pins[cli] : this.ran[cli];
      // A pin with no build for this system (a vendor that stopped publishing one) would leave it without the CLI.
      const noBuild =
        !!given[cli] && !!this.platform && !next[cli].builds[this.platform] && !!this.pins[cli].builds[this.platform];
      if (noBuild || (had && isNewerVersion(had.version, next[cli].version))) {
        next[cli] = noBuild ? this.pins[cli] : (had as CliPin);
        kept[cli] = next[cli];
      }
    }
    const follow = new Set([...this.released, ...(Array.isArray(released) ? released.filter(isPinCli) : [])]);
    const samePins = JSON.stringify(next) === JSON.stringify(this.pins);
    if (samePins && follow.size === this.released.size) return;
    if (follow.size !== this.released.size) {
      this.released = follow;
      await writeFile(path.join(this.opts.home, RELEASED_FILE), JSON.stringify([...follow]), { mode: 0o600 }).catch(
        () => undefined,
      );
    }
    if (!samePins) {
      this.pins = next;
      const list = JSON.stringify({ ...given, ...kept });
      await writeFile(path.join(this.opts.home, "cli-pins.json"), list, { mode: 0o600 }).catch(() => undefined);
    }
    // A copy already here is used at once; only a download waits for this computer's moment.
    const wait = this.opts.jitterMs?.() ?? 0;
    this.fetchFrom = this.now() + wait;
    void this.check();
    if (wait > 0) setTimeout(() => void this.check(), wait).unref?.();
  }

  /** The runner's copy at `cli`'s pin is on this disk. */
  private hasCopy(cli: PinCli) {
    const file = this.file(cli);
    return !!file && isExecutable(file);
  }

  /** A copy the app installed for the whole computer is usable only for that exact build. Other servers'
   * downloads and pin lists never write into the app's folder. */
  private preparedFolder(cli: PinCli) {
    const build = this.buildOf(cli);
    if (!this.opts.preparedHome || !build) return null;
    const dir = this.folder(cli, this.opts.preparedHome);
    return isExecutable(path.join(dir, build.executable)) ? dir : null;
  }

  /** Where `cli`'s pinned build is, or will go. */
  file(cli: PinCli): string | null {
    const build = this.buildOf(cli);
    return build ? path.join(this.preparedFolder(cli) ?? this.folder(cli), build.executable) : null;
  }

  /** The desktop app checks without downloading, both before asking and after an install. */
  async ready(cli: PinCli): Promise<boolean> {
    const own = await this.ownOf(cli);
    const file = this.file(cli);
    if (own && (!file || ownCopyServes(this.pins[cli], own.version))) return true;
    if (!file || !isExecutable(file)) return false;
    const folder = this.preparedFolder(cli) ?? this.folder(cli);
    const args = (this.buildOf(cli)?.launch ?? []).map((arg) => path.join(folder, arg));
    return !!(await versionOf(file, args));
  }

  /** "Check again" finds a newly installed copy now without starting or waiting for unrelated downloads. */
  async pickPrepared(): Promise<void> {
    for (const cli of PIN_CLIS) {
      if (this.preparedFolder(cli)) await this.look(cli);
    }
  }

  /** Every CLI looked at (cheap until a fetch is due); one look at a time, never throws. */
  check(): Promise<void> {
    this.running ??= (async () => {
      for (const cli of PIN_CLIS) {
        await this.look(cli).catch((err: unknown) =>
          this.opts.log(`${cli}: ${err instanceof Error ? err.message : String(err)}`),
        );
      }
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async look(cli: PinCli) {
    const pin = this.pins[cli];
    const own = await this.ownOf(cli);
    if (own && ownCopyServes(pin, own.version)) return this.use(cli, undefined);
    const file = this.file(cli);
    if (!file) return this.use(cli, undefined);
    if (isExecutable(file)) return this.use(cli, file);
    if ((!own || this.opts.preparedHome) && !this.opts.inUse(cli)) return;
    const failed = this.failedAt.get(cli);
    if (failed && this.now() - failed < RETRY_MS) return;
    if (this.now() < this.fetchFrom) return;
    await this.useFetched(cli, await this.fetchOnce(cli));
  }

  /**
   * `cli` ready to run now, for a turn or a sign-in: the person's own when it serves, else the runner's copy, fetched
   * at once if it isn't here (no waiting out an earlier failure), unless the copy that ran before the pin moved can run
   * meanwhile. Throws, in words for the person, when it can't be.
   */
  async ensure(cli: PinCli, repair = false): Promise<void> {
    const own = await this.ownOf(cli);
    if (own && ownCopyServes(this.pins[cli], own.version)) return this.use(cli, undefined);
    const file = this.file(cli);
    if (!file) {
      if (own) return;
      throw new RunnerError("not_found", `${cliName(cli)} isn't on this computer, and ${FAILURE_WORDS.no_build}.`);
    }
    // A pin moved past the copy every turn ran until now (the runner's earlier copy, still picked or, after a restart,
    // the one that last ran; system mode without one: the agents' own), so this turn runs it while the new one
    // downloads; the next turn after it lands runs the new one.
    if (!repair && !isExecutable(file)) {
      const before = this.picked.has(cli) ? this.picked.get(cli) : this.ranCopy(cli, own?.version);
      const earlier = !!before && this.runnerLink(before) && isExecutable(before);
      if (earlier || (this.opts.shared && own)) {
        this.fetchBehind(cli);
        return earlier ? this.use(cli, before, this.ran[cli]) : this.use(cli, undefined);
      }
    }
    try {
      // Only an explicit install in the app can replace its own copy after a failed --version.
      const got = !repair && isExecutable(file) ? { file, pin: this.pins[cli] } : await this.fetchOnce(cli);
      await this.use(cli, got.file, got.pin);
    } catch (err) {
      if (own) return;
      const why = FAILURE_WORDS[failureOf(err)];
      throw new RunnerError("internal", `Couldn't get ${cliName(cli)} ready on this computer: ${why}.`);
    }
  }

  /** A fetch no turn waits on: after a failure, the next one waits out `RETRY_MS` ("Try again" clears it). */
  private fetchBehind(cli: PinCli) {
    const failed = this.failedAt.get(cli);
    if (failed && this.now() - failed < RETRY_MS) return;
    void this.fetchOnce(cli)
      .then((fetched) => this.useFetched(cli, fetched))
      .catch(() => undefined);
  }

  /** A copy no turn waited on, used only while it is still the pin's: a pin moved back meanwhile keeps the earlier. */
  private useFetched(cli: PinCli, { file, pin }: Fetched) {
    return file === this.file(cli) ? this.use(cli, file, pin) : undefined;
  }

  /** The apps' "Try again": a fetch starts now, whatever an earlier failure said; answers where it stands. */
  retry(cli: PinCli): CliFetchState | null {
    if (!this.file(cli)) return { state: "failed", version: this.pins[cli].version, reason: "no_build" };
    this.failedAt.delete(cli);
    void this.ensure(cli).catch(() => undefined);
    return this.states.get(cli) ?? null;
  }

  private buildOf(cli: PinCli): CliBuild | undefined {
    return this.platform ? this.pins[cli].builds[this.platform] : undefined;
  }

  private folder(cli: PinCli, home = this.opts.home, version = this.pins[cli].version) {
    return path.join(home, "clis", `${cli}-${safeVersion(version)}`);
  }

  /**
   * The runner's copy of the pin that last ran, when it isn't this pin's and is still on disk, and the person's own
   * copy (`own`, its version line) isn't newer: then that one ran since.
   */
  private ranCopy(cli: PinCli, own?: string): string | undefined {
    const pin = this.ran[cli];
    const build = pin && this.platform ? pin.builds[this.platform] : undefined;
    if (!pin || !build || pin.version === this.pins[cli].version) return undefined;
    if (own && isNewerVersion(own, pin.version)) return undefined;
    const file = path.join(this.folder(cli, this.opts.home, pin.version), build.executable);
    return isExecutable(file) ? file : undefined;
  }

  private now() {
    return (this.opts.now ?? Date.now)();
  }

  private async ownOf(cli: PinCli) {
    const own = await (this.opts.own ?? ownCopy)(cli, this.pins[cli].version, this.released.has(cli));
    // The agents reaching the runner's own link to another pin's copy: kept to fall back on, never at this pin.
    return own && (await this.linkedElsewhere(cli)) ? { ...own, version: "" } : own;
  }

  /** System mode: `bin/<command>` is the runner's own link to a copy other than this pin's. */
  private async linkedElsewhere(cli: PinCli) {
    const bin = this.opts.shared?.bin;
    if (!bin) return false;
    const was = await readlink(path.join(bin, CLI_COMMAND[cli])).catch(() => null);
    return was !== null && this.runnerLink(was) && was !== this.file(cli);
  }

  private runnerLink(target: string) {
    return target.startsWith(path.join(this.opts.home, "clis") + path.sep);
  }

  /**
   * One fetch per CLI at a time, whoever asks; its end (ready or failed) is told. Resolves with the pin it fetched,
   * which the pin may have moved past meanwhile.
   */
  private fetchOnce(cli: PinCli): Promise<Fetched> {
    let running = this.fetching.get(cli);
    if (!running) {
      const pin = this.pins[cli];
      const version = pin.version;
      running = this.download(cli, pin)
        .then((file) => {
          this.failedAt.delete(cli);
          this.tell(cli, { state: "ready", version });
          return { file, pin };
        })
        .catch((err: unknown) => {
          this.failedAt.set(cli, this.now());
          const reason = failureOf(err);
          this.opts.log(`${cli}: couldn't fetch ${version}: ${err instanceof Error ? err.message : String(err)}`);
          this.tell(cli, { state: "failed", version, reason });
          throw err;
        })
        .finally(() => this.fetching.delete(cli));
      this.fetching.set(cli, running);
    }
    return running;
  }

  private tell(cli: PinCli, state: CliFetchState) {
    this.states.set(cli, state);
    try {
      this.opts.onFetch(cli, state);
    } catch {}
  }

  /** `file`: a copy of `pin`, this CLI's pin unless an earlier copy runs while the new one downloads. */
  private async use(cli: PinCli, file: string | undefined, pin: CliPin = this.pins[cli]) {
    if (this.picked.has(cli) && this.picked.get(cli) === file) return;
    const was = this.picked.get(cli);
    this.picked.set(cli, file);
    // The copy that ran until now: its age to be kept by counts from here.
    if (was && this.runnerLink(was)) {
      const clis = path.join(this.opts.home, "clis");
      await this.stamp(path.join(clis, path.relative(clis, was).split(path.sep)[0] ?? ""));
    }
    // Its own files to start with, relative to the copy's folder (Cursor's Windows `index.js`).
    const prepared = file && this.preparedFolder(cli);
    const folder = prepared || this.folder(cli, this.opts.home, pin.version);
    const build = this.platform ? pin.builds[this.platform] : undefined;
    const launch = file ? (build?.launch ?? []).map((f) => path.join(folder, f)) : [];
    setCliPick(CLI_COMMAND[cli], file, launch);
    if (file && this.opts.shared) await this.link(cli, file);
    this.opts.log(file ? `${cli}: running the runner's own ${pin.version}` : `${cli}: running the computer's own`);
    if (file && !this.opts.preparedHome && this.ran[cli]?.version !== pin.version) {
      this.ran[cli] = pin;
      await writeFile(path.join(this.opts.home, RAN_FILE), JSON.stringify(this.ran), { mode: 0o600 }).catch(
        () => undefined,
      );
    }
    // A first download that lands after its pin was taken back runs, and stays this CLI's pin: none goes below it.
    if (file && !this.opts.preparedHome && isNewerVersion(pin.version, this.pins[cli].version)) {
      this.pins = { ...this.pins, [cli]: pin };
      await writeFile(path.join(this.opts.home, "cli-pins.json"), JSON.stringify(this.pins), { mode: 0o600 }).catch(
        () => undefined,
      );
    }
    this.opts.onChange();
    if (file && !prepared) await this.prune(cli, folder);
  }

  /**
   * `bin/<command>` to the runner's copy, for every agent's PATH: made where nothing is there, moved along where it is
   * the runner's own link to an older copy; never over anything else (someone's own install).
   */
  private async link(cli: PinCli, file: string) {
    const bin = this.opts.shared?.bin;
    if (!bin) return;
    const to = path.join(bin, CLI_COMMAND[cli]);
    const was = await readlink(to).catch((err: { code?: string }) => (err.code === "ENOENT" ? null : undefined));
    if (was === undefined || (was !== null && !this.runnerLink(was))) return;
    const tmp = `${to}.${process.pid}.tmp`;
    try {
      await mkdir(bin, { recursive: true });
      await rm(tmp, { force: true });
      await symlink(file, tmp);
      await rename(tmp, to);
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => undefined);
      this.opts.log(`${cli}: couldn't link ${to}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** The earlier copies of `cli` but those a turn may still start (`copiesToRemove`). */
  private async prune(cli: PinCli, keep: string) {
    const root = path.dirname(keep);
    const earlier: { dir: string; at: number | null }[] = [];
    for (const name of await readdir(root).catch(() => [] as string[])) {
      const dir = path.join(root, name);
      if (name.startsWith(`${cli}-`) && !name.includes(".tmp") && dir !== keep) {
        earlier.push({ dir, at: await stampOf(dir) });
      }
    }
    const running = await copiesRunning(earlier.map((c) => c.dir));
    for (const dir of copiesToRemove(earlier, running, this.now())) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private stamp(dir: string) {
    return writeFile(path.join(dir, COPY_STAMP), String(this.now()), { mode: 0o644 }).catch(() => undefined);
  }

  /** `pin`'s build for this system, refused unless its hash is the pinned one; unpacked aside, then moved in. */
  private async download(cli: PinCli, pin: CliPin): Promise<string> {
    const build = this.platform ? pin.builds[this.platform] : undefined;
    if (!build) throw new FetchError("no_build", `no ${cli} build for ${this.platform ?? process.platform}`);
    const dir = this.folder(cli, this.opts.home, pin.version);
    const staging = `${dir}.${process.pid}.tmp`;
    await rm(staging, { recursive: true, force: true });
    await mkdir(staging, { recursive: true, mode: this.opts.shared ? 0o755 : 0o700 });
    try {
      this.opts.log(`${cli}: fetching ${pin.version} (${this.platform})`);
      this.tell(cli, { state: "fetching", version: pin.version, done: 0, total: null });
      const res = await (this.opts.fetch ?? fetch)(build.url, {
        redirect: "follow",
        signal: AbortSignal.timeout(FETCH_MS),
      });
      if (!res.ok || !res.body) {
        throw new FetchError(res.status >= 500 ? "offline" : "failed", `download failed: HTTP ${res.status}`);
      }
      const length = Number(res.headers.get("content-length"));
      const total = Number.isFinite(length) && length > 0 ? length : null;
      const download = path.join(staging, build.archive === "file" ? build.executable : `download.${build.archive}`);
      await mkdir(path.dirname(download), { recursive: true });
      const hash = createHash(build.hash.algorithm);
      const out = createWriteStream(download, { mode: 0o600 });
      const gate = progressGate(this.opts.now);
      let done = 0;
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          hash.update(chunk);
          done += chunk.length;
          if (!out.write(chunk)) await new Promise((ok) => out.once("drain", ok));
          if (gate(done, total)) this.tell(cli, { state: "fetching", version: pin.version, done, total });
        }
      } finally {
        await new Promise<void>((ok, fail) => out.end((err?: Error | null) => (err ? fail(err) : ok())));
      }
      if (hash.digest("hex") !== build.hash.value) {
        throw new FetchError("hash_mismatch", "the download didn't match the pinned hash");
      }
      if (build.archive !== "file") {
        await unpack(download, staging, build);
        await rm(download, { force: true });
      }
      // MinGit's bash ships as `sh.exe` only: a copy named `bash.exe` runs as full bash (ADR 0228 §6).
      if (build.from && !existsSync(path.join(staging, build.executable))) {
        const from = path.join(staging, build.from);
        if (!existsSync(from)) throw new FetchError("failed", `the download has no ${build.from}`);
        await mkdir(path.dirname(path.join(staging, build.executable)), { recursive: true });
        await copyFile(from, path.join(staging, build.executable));
      }
      const program = path.join(staging, build.executable);
      for (const f of build.launch ?? []) {
        if (!existsSync(path.join(staging, f))) throw new FetchError("failed", `the download has no ${f}`);
      }
      if (!existsSync(program)) throw new FetchError("failed", `the download has no ${build.executable}`);
      if (process.platform !== "win32") await chmod(program, 0o755);
      if (this.opts.shared) await lockDown(staging);
      await rm(dir, { recursive: true, force: true });
      await rename(staging, dir);
      await this.stamp(dir);
      return path.join(dir, build.executable);
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/**
 * `archive` unpacked into `into`: the system's `tar` reads both kinds on macOS and Windows (there Windows' own
 * `System32\tar.exe`, bsdtar, never a GNU tar on the PATH, which reads no zip); Linux's needs `unzip`.
 */
export function unpackCommand(
  archive: string,
  into: string,
  build: Pick<CliBuild, "archive" | "strip">,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): [string, string[]] {
  const strip = build.strip ? [`--strip-components=${build.strip}`] : [];
  if (build.archive === "zip" && platform === "linux") return ["unzip", ["-q", "-o", archive, "-d", into]];
  const tar =
    platform === "win32"
      ? path.win32.join(envValue(env, "SystemRoot", "win32") || "C:\\Windows", "System32", "tar.exe")
      : "tar";
  return [tar, [build.archive === "zip" ? "-xf" : "-xzf", archive, "-C", into, ...strip]];
}

/** `archive` unpacked into `into` (`unpackCommand`); rejects with why it couldn't be. */
export function unpack(archive: string, into: string, build: Pick<CliBuild, "archive" | "strip">): Promise<void> {
  const [file, args] = unpackCommand(archive, into, build);
  return new Promise((done, fail) =>
    execFile(file, args as string[], { timeout: FETCH_MS, windowsHide: true }, (err) =>
      err ? fail(new FetchError("failed", `couldn't unpack it: ${err.message}`)) : done(),
    ),
  );
}

/**
 * Every file of a shared copy root's, and writable by root alone: tar run as root keeps the owners and modes the
 * archive says, and an agent whose uid one of them names could change what every agent runs.
 */
async function lockDown(dir: string) {
  const root = process.getuid?.() === 0;
  for (const name of ["", ...(await readdir(dir, { recursive: true }))]) {
    const file = path.join(dir, name);
    const st = await lstat(file);
    if (root) await lchown(file, 0, 0);
    if (!st.isSymbolicLink()) await chmod(file, st.mode & 0o755);
  }
}

/**
 * Of a CLI's earlier copies (`at`: when each last ran as the pinned one, null where unknown), the folders to delete:
 * one a process still runs stays, and of the rest the `KEEP_COPIES` that ran last, while younger than `KEEP_COPY_MS`.
 * One of unknown age stays too, the first to go past the cap.
 */
export function copiesToRemove(
  copies: readonly { dir: string; at: number | null }[],
  running: ReadonlySet<string>,
  now: number,
): string[] {
  const byLast = [...copies].sort((a, b) => (b.at ?? -1) - (a.at ?? -1) || a.dir.localeCompare(b.dir));
  let kept = 0;
  return byLast
    .filter(({ dir, at }) => {
      if (running.has(dir)) return false;
      const young = at === null || now - at < KEEP_COPY_MS;
      return !(young && kept++ < KEEP_COPIES);
    })
    .map((c) => c.dir);
}

/** When a copy last ran as the pinned one: its stamp, else (fetched before stamps) its folder's time; null: unknown. */
export async function stampOf(dir: string): Promise<number | null> {
  const stamped = Number(await readFile(path.join(dir, COPY_STAMP), "utf8").catch(() => ""));
  if (stamped > 0) return stamped;
  return lstat(dir).then(
    (s) => s.mtimeMs,
    () => null,
  );
}

/**
 * Which of `dirs` a process runs, by its program, its command line or a file it maps (Linux's `/proc`). Elsewhere
 * none is known, and a copy's age alone keeps it.
 */
export async function copiesRunning(dirs: readonly string[], proc = "/proc"): Promise<Set<string>> {
  const running = new Set<string>();
  if (dirs.length === 0 || !existsSync(proc)) return running;
  const inside = (text: string) => dirs.filter((d) => text.includes(d + path.sep));
  for (const pid of await readdir(proc).catch(() => [] as string[])) {
    if (!/^\d+$/.test(pid)) continue;
    const at = path.join(proc, pid);
    let found = inside(await readlink(path.join(at, "exe")).catch(() => ""));
    if (!found.length) found = inside(await readFile(path.join(at, "cmdline"), "utf8").catch(() => ""));
    if (!found.length) found = inside(await readFile(path.join(at, "maps"), "utf8").catch(() => ""));
    for (const d of found) running.add(d);
    if (running.size === dirs.length) break;
  }
  return running;
}

const safeVersion = (v: string) => v.replace(/[^\w.+-]/g, "_");

const NAMES: Record<PinCli, string> = {
  claude: "Claude Code",
  codex: "Codex",
  cursor: "Cursor's CLI",
  opencode: "OpenCode",
  grok: "Grok Build",
  antigravity: "the Antigravity CLI",
  devin: "the Devin CLI",
  git: "Git for Windows",
};
const cliName = (cli: PinCli) => NAMES[cli];

/** This system's name in the pins; null where none is pinned. */
function thisPlatform(): PinPlatform | null {
  const musl =
    process.platform === "linux" &&
    (existsSync("/lib/libc.musl-x86_64.so.1") || existsSync("/lib/libc.musl-aarch64.so.1"));
  return pinPlatformOf(process.platform, process.arch, musl);
}

/** The CLIs once named released (`setPins`), kept for the next start. */
const RELEASED_FILE = "cli-released.json";
/** The pin whose runner copy last ran, per CLI (`setPins`, `ensure`), kept for the next start. */
const RAN_FILE = "cli-ran.json";

/**
 * The built-in list with the server's last one over it (`cli-pins.json`), each CLI at the newer of the two: a runner
 * update never moves a pin back, and neither does a restart. The built-in alone when there is none. A kept pin with a
 * build for this system stays over a built-in one without.
 */
function withKept(builtIn: CliPins, file: string, platform: PinPlatform | null): CliPins {
  const out = { ...builtIn };
  for (const [cli, pin] of Object.entries(keptPins(file) ?? {}) as [PinCli, CliPin][]) {
    const onlyBuild = !!platform && !!pin.builds[platform] && !builtIn[cli].builds[platform];
    if (onlyBuild || !isNewerVersion(builtIn[cli].version, pin.version)) out[cli] = pin;
  }
  return out;
}

function keptPins(file: string): Partial<CliPins> | null {
  try {
    return parseCliPins(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return null;
  }
}

function keptReleased(file: string): PinCli[] {
  try {
    const list: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(list) ? list.filter((c): c is PinCli => typeof c === "string" && isPinCli(c)) : [];
  } catch {
    return [];
  }
}

/** `file --version`'s first line, or null when it doesn't answer. */
function versionOf(file: string, launch: string[] = []): Promise<string | null> {
  return new Promise((resolve) => {
    const args = [...launch, "--version"];
    const cmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(file) ? windowsShellLine(file, args) : null;
    execFile(
      cmd?.file ?? file,
      cmd?.args ?? args,
      {
        timeout: 8000,
        encoding: "utf8",
        windowsHide: true,
        windowsVerbatimArguments: !!cmd,
        env: { ...process.env, ...CLI_NO_SELF_UPDATE, ...cmd?.env },
      },
      (err, stdout) => resolve(err ? null : (stdout.trim().split("\n")[0] ?? null)),
    );
  });
}

/**
 * The person's own copy of `cli` on the PATH, never the runner's, with its version line. Git: the person's Git Bash,
 * any version (its bash is all Claude Code needs), so it reads as the pinned one.
 */
async function ownCopy(cli: PinCli, pinned: string): Promise<{ file: string; version: string } | null> {
  if (cli === "git") {
    const bash = process.platform === "win32" ? gitBashPath(process.env, undefined, false) : null;
    return bash ? { file: bash, version: pinned } : null;
  }
  const file = ownCommand(CLI_COMMAND[cli]);
  const version = file ? await versionOf(file) : null;
  return file && version ? { file, version } : null;
}

/**
 * System mode's copy as the agents reach it (`line`: its `--version` line, null: none). Read as the pin unless the
 * server moved the CLI to a vendor release (`released`, ADR 0327): then by its own version, so an image's older copy
 * gives way to the runner's and a newer one stays.
 */
export function systemCopy(line: string | null, command: string, pinned: string, released: boolean) {
  return line === null ? null : { file: command, version: released ? line : pinned };
}

/** Every process the runner starts keeps its CLIs from updating themselves (`CLI_NO_SELF_UPDATE`). */
export function holdCliSelfUpdates(env: NodeJS.ProcessEnv = process.env) {
  for (const [name, value] of Object.entries(CLI_NO_SELF_UPDATE)) env[name] ??= value;
}
