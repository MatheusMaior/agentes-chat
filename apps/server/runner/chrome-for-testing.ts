import { createHash } from "node:crypto";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import {
  CHROME_FOR_TESTING_SHA256,
  CHROME_FOR_TESTING_VERSION,
  type ChromeForTestingTarget,
  chromeForTestingUrl,
} from "@agenteschat/adapters/machine-protocol";
import { unpack } from "./cli-copies";

/**
 * The browser of a computer with none of its own (ADR 0133, addendum 2026-12-03): the pinned Chrome for Testing,
 * fetched once into `<runner home>/browser/chrome-for-testing-<version>/`, its zip checked against its SHA-256 before
 * it is unpacked aside and moved in place. Only outside system mode (there the installer installs Google Chrome for
 * every agent). One fetch at a time; after a failed one, none for `CHROME_FOR_TESTING_RETRY_MS`.
 */

const FOLDER = "chrome-for-testing";
/** A 200 MB zip on a slow line, and its unpacking. */
const FETCH_MS = 20 * 60_000;
/** After a failed fetch, the browser's next command waits for no new one this long. */
export const CHROME_FOR_TESTING_RETRY_MS = 10 * 60_000;

/** Chrome for Testing's build for this system, or null where there is none (Windows on ARM, 32-bit). */
export function chromeForTestingTarget(
  platform: string = process.platform,
  arch: string = process.arch,
): ChromeForTestingTarget | null {
  if (platform === "darwin" && (arch === "arm64" || arch === "x64")) return `mac-${arch}`;
  if (platform === "linux" && arch === "x64") return "linux64";
  if (platform === "linux" && arch === "arm64") return "linux-arm64";
  if (platform === "win32" && arch === "x64") return "win64";
  return null;
}

/**
 * Whether AppArmor lets only programs with a profile make user namespaces (Ubuntu 23.10 and later). Chrome's sandbox
 * needs one, and a Chrome outside `/opt/google/chrome` has no profile, so Chrome for Testing couldn't start there:
 * none is fetched, and the computer keeps saying it needs Google Chrome.
 */
export function userNamespacesRestricted(file = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns"): boolean {
  try {
    return readFileSync(file, "utf8").trim() === "1";
  } catch {
    return false;
  }
}

/** The program inside the unpacked zip, relative to its folder. */
export function chromeForTestingProgram(target: ChromeForTestingTarget): string {
  const top = `chrome-${target}`;
  if (target.startsWith("mac-")) {
    return path.join(top, "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing");
  }
  return path.join(top, target === "win64" ? "chrome.exe" : "chrome");
}

/** Whether the browser at `exe` is a runner's own Chrome for Testing (its folder under a runner's home). */
export const isChromeForTesting = (exe: string) => exe.split(/[\\/]/).some((part) => part.startsWith(`${FOLDER}-`));

export interface ChromeForTestingOptions {
  /** The runner's home. */
  home: string;
  /** A copy prepared by the desktop app. Browser profiles still belong to this home. */
  preparedHome?: string;
  log: (line: string) => void;
  fetch?: typeof fetch;
  target?: ChromeForTestingTarget | null;
  /** Tests: the hash the download must have (default: the pinned one for `target`). */
  sha256?: string;
  now?: () => number;
}

export class ChromeForTesting {
  private readonly target: ChromeForTestingTarget | null;
  private running: Promise<string | null> | null = null;
  private failed: { at: number; why: string } | null = null;

  constructor(private readonly opts: ChromeForTestingOptions) {
    this.target =
      opts.target !== undefined ? opts.target : userNamespacesRestricted() ? null : chromeForTestingTarget();
  }

  /** Whether this system has a build to fetch. */
  get possible() {
    return this.target !== null;
  }

  private folder(home = this.opts.home) {
    return path.join(home, "browser", `${FOLDER}-${CHROME_FOR_TESTING_VERSION}`);
  }

  /** The program, when it is here. */
  file(): string | null {
    if (!this.target) return null;
    const program = chromeForTestingProgram(this.target);
    const prepared = this.opts.preparedHome && path.join(this.folder(this.opts.preparedHome), program);
    if (prepared && existsSync(prepared)) return prepared;
    const exe = path.join(this.folder(), program);
    return existsSync(exe) ? exe : null;
  }

  /** Why the last fetch failed, until one succeeds: what the computer says of its browser meanwhile. */
  lastFailure(): string | null {
    return this.failed?.why ?? null;
  }

  /** Why the last fetch failed, while it is recent (`CHROME_FOR_TESTING_RETRY_MS`). */
  recentFailure(): string | null {
    const f = this.failed;
    return f && this.now() - f.at < CHROME_FOR_TESTING_RETRY_MS ? f.why : null;
  }

  /** The program, fetched now when it isn't here; null when it can't be (`recentFailure` says why). Never throws. */
  ensure(repair = false): Promise<string | null> {
    const here = this.file();
    if ((here && !repair) || !this.target) return Promise.resolve(here);
    if (this.recentFailure()) return Promise.resolve(null);
    const target = this.target;
    this.running ??= this.download(target)
      .then((exe) => {
        this.failed = null;
        return exe;
      })
      .catch((err: unknown) => {
        const why = (err instanceof Error ? err.message : String(err)).slice(0, 200);
        this.failed = { at: this.now(), why };
        this.opts.log(`couldn't fetch Chrome for Testing ${CHROME_FOR_TESTING_VERSION}: ${why}`);
        return null;
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private now() {
    return (this.opts.now ?? Date.now)();
  }

  private async download(target: ChromeForTestingTarget): Promise<string> {
    const dir = this.folder();
    const staging = `${dir}.${process.pid}.tmp`;
    await rm(staging, { recursive: true, force: true });
    await mkdir(staging, { recursive: true, mode: 0o700 });
    try {
      this.opts.log(`no Google Chrome here: fetching Chrome for Testing ${CHROME_FOR_TESTING_VERSION} (${target})`);
      const res = await (this.opts.fetch ?? fetch)(chromeForTestingUrl(target), {
        redirect: "follow",
        signal: AbortSignal.timeout(FETCH_MS),
      });
      if (!res.ok || !res.body) throw new Error(`the download failed (HTTP ${res.status})`);
      const zip = path.join(staging, "chrome.zip");
      const hash = createHash("sha256");
      const out = createWriteStream(zip, { mode: 0o600 });
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          hash.update(chunk);
          if (!out.write(chunk)) await new Promise((ok) => out.once("drain", ok));
        }
      } finally {
        await new Promise<void>((ok, fail) => out.end((err?: Error | null) => (err ? fail(err) : ok())));
      }
      if (hash.digest("hex") !== (this.opts.sha256 ?? CHROME_FOR_TESTING_SHA256[target])) {
        throw new Error("the download didn't match its checksum, so it wasn't used");
      }
      await unpack(zip, staging, { archive: "zip" });
      await rm(zip, { force: true });
      if (!existsSync(path.join(staging, chromeForTestingProgram(target)))) {
        throw new Error("the download has no Chrome in it");
      }
      await rm(dir, { recursive: true, force: true });
      await rename(staging, dir);
      await this.prune(dir);
      this.opts.log(`Chrome for Testing ${CHROME_FOR_TESTING_VERSION} is ready`);
      return path.join(dir, chromeForTestingProgram(target));
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Other versions fetched before: a Chrome still running one keeps its open files. */
  private async prune(keep: string) {
    const root = path.dirname(keep);
    for (const name of await readdir(root).catch(() => [] as string[])) {
      const dir = path.join(root, name);
      if (name.startsWith(`${FOLDER}-`) && !name.endsWith(".tmp") && dir !== keep) {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }
}
