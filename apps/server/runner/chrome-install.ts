import { execFile } from "node:child_process";
import { accessSync, constants, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { googleChromeDebUrl } from "@agenteschat/adapters/machine-protocol";

/**
 * Google Chrome stable for a computer that has none (ADR 0133, addendum 2026-12-22): Google's own installer, from
 * Google, so the agents' browser is the Chrome people use every day and updates itself. Never Chrome for Testing, never
 * Chromium. One install at a time; after a failed one, none for `CHROME_INSTALL_RETRY_MS`.
 *
 * - macOS: Google's dmg, its app checked to be signed by Google (team `GOOGLE_TEAM_ID`) before it is copied to
 *   `/Applications` (or `~/Applications` when this user can't write there), then Google's updater installed and Chrome
 *   registered with it, as Chrome's own first start would (the agents' Chrome never starts the updater itself).
 * - Windows: Google's per-user installer, checked to carry a valid Authenticode signature from Google LLC, run silently;
 *   it brings Google's updater.
 * - Linux: only as root, Google's `.deb` with apt (it adds Google's repository, so apt upgrades it) or `.rpm` with dnf.
 *   Without root nothing is installed: the computer says it needs Chrome, with the one command that installs it.
 */

export const GOOGLE_CHROME_DMG_URL = "https://dl.google.com/chrome/mac/universal/stable/GGRO/googlechrome.dmg";
/** Google's online installer tagged for a per-user install (`needsadmin=false`): no administrator prompt. */
export const GOOGLE_CHROME_WINDOWS_URL =
  "https://dl.google.com/tag/s/appguid%3D%7B8A69D345-D564-463C-AFF1-A69D9E530F96%7D%26appname%3DGoogle%2520Chrome%26needsadmin%3Dfalse%26usagestats%3D0/update2/installers/ChromeSetup.exe";
export const GOOGLE_CHROME_RPM_URL = "https://dl.google.com/linux/direct/google-chrome-stable_current_x86_64.rpm";
/** Google LLC's Apple Developer team. */
export const GOOGLE_TEAM_ID = "EQHXZ8M8AV";
const MAC_REQUIREMENT = `anchor apple generic and certificate leaf[subject.OU] = "${GOOGLE_TEAM_ID}"`;
const MAC_APP = "Google Chrome.app";

/** A slow line, then the install. */
const INSTALL_MS = 20 * 60_000;
export const CHROME_INSTALL_RETRY_MS = 10 * 60_000;

export type ChromeInstallPlan =
  | { kind: "mac"; url: string; into: string }
  | { kind: "windows"; url: string }
  | { kind: "deb" | "rpm"; url: string }
  | null;

export interface PlanInputs {
  platform: string;
  arch: string;
  home: string;
  root: boolean;
  writable: (dir: string) => boolean;
  exists: (file: string) => boolean;
}

/** How this computer gets Google Chrome from Google, or null where the runner can't install it (Linux without root). */
export function chromeInstallPlan(i: PlanInputs): ChromeInstallPlan {
  if (i.platform === "darwin") {
    return {
      kind: "mac",
      url: GOOGLE_CHROME_DMG_URL,
      into: i.writable("/Applications") ? "/Applications" : path.join(i.home, "Applications"),
    };
  }
  if (i.platform === "win32" && (i.arch === "x64" || i.arch === "arm64")) {
    return { kind: "windows", url: GOOGLE_CHROME_WINDOWS_URL };
  }
  if (i.platform !== "linux" || !i.root) return null;
  if ((i.arch === "x64" || i.arch === "arm64") && i.exists("/usr/bin/apt-get")) {
    return { kind: "deb", url: googleChromeDebUrl(i.arch === "x64" ? "amd64" : "arm64") };
  }
  if (i.arch === "x64" && i.exists("/usr/bin/dnf")) return { kind: "rpm", url: GOOGLE_CHROME_RPM_URL };
  return null;
}

function canWrite(dir: string) {
  try {
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export type RunFile = (file: string, args: string[], env?: Record<string, string>) => Promise<void>;

const runFile: RunFile = (file, args, env) =>
  new Promise((done, fail) => {
    execFile(
      file,
      args,
      { timeout: INSTALL_MS, windowsHide: true, env: { ...process.env, ...env }, maxBuffer: 4 << 20 },
      (err, _out, errOut) => {
        if (!err) return done();
        const said =
          String(errOut ?? "")
            .trim()
            .split("\n")
            .at(-1) ?? "";
        fail(new Error(`${path.basename(file)} failed${said ? `: ${said.slice(0, 160)}` : ""}`));
      },
    );
  });

export interface ChromeInstallerOptions {
  log: (line: string) => void;
  /** The computer's Google Chrome now (`findChrome`). */
  find: () => string | null;
  plan?: ChromeInstallPlan;
  fetch?: typeof fetch;
  run?: RunFile;
  now?: () => number;
  home?: string;
}

export class ChromeInstaller {
  private readonly plan: ChromeInstallPlan;
  private running: Promise<string | null> | null = null;
  private failed: { at: number; why: string } | null = null;

  constructor(private readonly opts: ChromeInstallerOptions) {
    this.plan =
      opts.plan !== undefined
        ? opts.plan
        : chromeInstallPlan({
            platform: process.platform,
            arch: process.arch,
            home: opts.home ?? os.homedir(),
            root: process.getuid?.() === 0,
            writable: canWrite,
            exists: (f) => {
              try {
                accessSync(f, constants.X_OK);
                return true;
              } catch {
                return false;
              }
            },
          });
  }

  /** Whether the runner can install Chrome here. */
  get possible() {
    return this.plan !== null;
  }

  get installing() {
    return this.running !== null;
  }

  /** Why the last install failed, until one succeeds. */
  lastFailure(): string | null {
    return this.failed?.why ?? null;
  }

  recentFailure(): string | null {
    const f = this.failed;
    return f && this.now() - f.at < CHROME_INSTALL_RETRY_MS ? f.why : null;
  }

  /** The computer's Chrome, installed now when it has none; null when it can't be (`lastFailure` says why). */
  ensure(retry = false): Promise<string | null> {
    const here = this.opts.find();
    if (here || !this.plan) return Promise.resolve(here);
    if (!retry && this.recentFailure()) return Promise.resolve(null);
    const plan = this.plan;
    this.running ??= this.install(plan)
      .then((exe) => {
        this.failed = null;
        return exe;
      })
      .catch((err: unknown) => {
        const why = (err instanceof Error ? err.message : String(err)).slice(0, 200);
        this.failed = { at: this.now(), why };
        this.opts.log(`couldn't install Google Chrome: ${why}`);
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

  private async download(url: string, file: string) {
    const res = await (this.opts.fetch ?? fetch)(url, { redirect: "follow", signal: AbortSignal.timeout(INSTALL_MS) });
    if (!res.ok || !res.body) throw new Error(`the download from Google failed (HTTP ${res.status})`);
    const out = createWriteStream(file, { mode: 0o600 });
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        if (!out.write(chunk)) await new Promise((ok) => out.once("drain", ok));
      }
    } finally {
      await new Promise<void>((ok, fail) => out.end((err?: Error | null) => (err ? fail(err) : ok())));
    }
  }

  private async install(plan: NonNullable<ChromeInstallPlan>): Promise<string> {
    const run = this.opts.run ?? runFile;
    const tmp = await mkdtemp(path.join(os.tmpdir(), "agentes-chrome-"));
    try {
      this.opts.log("no Google Chrome here: installing it from Google");
      if (plan.kind === "rpm") {
        await run("/usr/bin/dnf", ["install", "-y", plan.url]);
      } else {
        const file = path.join(
          tmp,
          plan.kind === "mac" ? "googlechrome.dmg" : plan.kind === "deb" ? "chrome.deb" : "ChromeSetup.exe",
        );
        await this.download(plan.url, file);
        if (plan.kind === "mac") await this.installMac(file, plan.into, tmp, run);
        else if (plan.kind === "deb") {
          await run("/usr/bin/apt-get", ["install", "-y", "--no-install-recommends", file], {
            DEBIAN_FRONTEND: "noninteractive",
          });
        } else {
          await run(windowsPowerShell(), ["-NoProfile", "-NonInteractive", "-Command", AUTHENTICODE_CHECK], {
            AGENTES_FILE: file,
          }).catch(() => {
            throw new Error("Google's installer didn't carry Google's signature, so it wasn't run");
          });
          await run(file, ["/silent", "/install"]);
        }
      }
      const exe = this.opts.find();
      if (!exe) throw new Error("Google Chrome isn't where it installs itself");
      this.opts.log("Google Chrome is installed");
      return exe;
    } finally {
      await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async installMac(dmg: string, into: string, tmp: string, run: RunFile) {
    const mount = path.join(tmp, "mount");
    await mkdir(mount);
    await run("/usr/bin/hdiutil", ["attach", "-nobrowse", "-readonly", "-noautoopen", "-mountpoint", mount, dmg]);
    try {
      const app = path.join(mount, MAC_APP);
      await run("/usr/bin/codesign", ["--verify", "--deep", `-R=${MAC_REQUIREMENT}`, app]).catch(() => {
        throw new Error("the app in Google's dmg isn't signed by Google, so it wasn't installed");
      });
      await mkdir(into, { recursive: true });
      const staging = path.join(into, `.${MAC_APP}.${process.pid}`);
      await rm(staging, { recursive: true, force: true });
      await run("/usr/bin/ditto", [app, staging]);
      await rename(staging, path.join(into, MAC_APP));
    } finally {
      await run("/usr/bin/hdiutil", ["detach", mount, "-quiet", "-force"]).catch(() => undefined);
    }
    await this.registerUpdates(path.join(into, MAC_APP), run).catch((err: unknown) => {
      this.opts.log(
        `Google Chrome installed, but its updates couldn't be set up: ${err instanceof Error ? err.message : err}`,
      );
    });
  }

  /** Google's updater for this user, and Chrome's ticket with it, as Chrome's first ordinary start would make them. */
  private async registerUpdates(app: string, run: RunFile) {
    const framework = path.join(app, "Contents", "Frameworks", "Google Chrome Framework.framework", "Versions");
    const helpers = path.join(framework, "Current", "Helpers");
    await run(path.join(helpers, "GoogleUpdater.app", "Contents", "MacOS", "GoogleUpdater"), ["--install"]);
    const home = this.opts.home ?? os.homedir();
    const ksadmin = path.join(
      home,
      "Library/Google/GoogleSoftwareUpdate/GoogleSoftwareUpdate.bundle/Contents/Helpers/ksadmin",
    );
    const plist = path.join(app, "Contents", "Info.plist");
    const version = (await readdir(framework)).find((v) => /^\d+\.\d+\.\d+\.\d+$/.test(v));
    if (!version) throw new Error("Chrome's version wasn't found");
    await run(ksadmin, [
      "--register",
      "-U",
      "-P",
      "com.google.Chrome",
      "-v",
      version,
      "-x",
      app,
      "-a",
      plist,
      "-e",
      "KSVersion",
      "-H",
      plist,
      "-K",
      "KSChannelID",
    ]);
  }
}

/** Fails unless `$env:AGENTES_FILE` carries a valid Authenticode signature from Google LLC. */
const AUTHENTICODE_CHECK =
  "$s = Get-AuthenticodeSignature -LiteralPath $env:AGENTES_FILE; if ($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch 'O=Google LLC') { exit 1 }";

const windowsPowerShell = () =>
  path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

/** Chrome for Testing folders runners before Google Chrome's own install left in their home: removed. */
export async function forgetChromeForTesting(home: string) {
  const dir = path.join(home, "browser");
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (name.startsWith("chrome-for-testing-"))
      await rm(path.join(dir, name), { recursive: true, force: true }).catch(() => undefined);
  }
}
