import { createHash } from "node:crypto";
import {
  CLI_PINS,
  type CliBuild,
  type CliPin,
  isNewerVersion,
  type PinCli,
  type PinPlatform,
  parseCliPins,
} from "./cli-pins";

/**
 * Each coding CLI's newest release as its vendor publishes it, read the way `CLI_PINS` is written (ADR 0228 §6, ADR
 * 0327): the version and each system's build with its hash. The vendor's own hash where it publishes one (Claude
 * Code's manifest, Codex's, OpenCode's and MinGit's release assets, the Antigravity CLI's manifests per platform, the
 * Devin CLI's manifest); otherwise the build is downloaded and hashed here (Cursor's, Grok Build's), and a second
 * download later has to match before anyone is sent it (`HASHED_HERE`). Read by `scripts/cli-pins.ts` (the daily pull
 * request) and the server's `clis.releases` job.
 */

/** `stable`: what the vendor's own installer gives by default. `latest`: Claude Code's newest build, a day or so ahead. */
export type CliChannel = "stable" | "latest";

export interface ReleaseReadOptions {
  channel?: CliChannel;
  /** This CLI's newest pin known already: a build hashed here is downloaded only for a newer version. */
  known?: CliPin;
  fetch?: typeof fetch;
  /** GitHub's API (Codex, OpenCode, MinGit): unauthenticated it allows 60 reads an hour from one address. */
  githubToken?: string;
}

/** The CLIs whose vendor publishes no hash: the one taken on the first download is checked by a second, later. */
export const HASHED_HERE: ReadonlySet<PinCli> = new Set<PinCli>(["cursor", "grok"]);

/** Where each CLI's builds may come from: a release naming a build anywhere else is refused whole. */
export const CLI_VENDOR_URLS: Readonly<Record<PinCli, readonly string[]>> = {
  claude: ["https://downloads.claude.ai/claude-code-releases/"],
  codex: ["https://github.com/openai/codex/releases/download/"],
  cursor: ["https://downloads.cursor.com/lab/"],
  opencode: [
    "https://github.com/sst/opencode/releases/download/",
    "https://github.com/anomalyco/opencode/releases/download/",
  ],
  grok: ["https://x.ai/cli/"],
  antigravity: ["https://storage.googleapis.com/antigravity-public/antigravity-cli/"],
  devin: ["https://static.devin.ai/cli/"],
  git: ["https://github.com/git-for-windows/git/releases/download/"],
};

export { isNewerVersion };

/**
 * Whether `url` is at one of `cli`'s vendor addresses, read as `fetch` reads it: parsed first, so `../` or `%2e%2e`
 * in a vendor's manifest can't step out of the allowed path, and no user name or password rides along.
 */
export function atVendorAddress(cli: PinCli, url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) return false;
  return CLI_VENDOR_URLS[cli].some((prefix) => parsed.href.startsWith(prefix));
}

const GITHUB = "https://api.github.com/repos";

/** A vendor's answer that isn't 2xx. */
class HttpError extends Error {
  constructor(
    url: string,
    readonly status: number,
  ) {
    super(`${url}: HTTP ${status}`);
  }
}

/**
 * A vendor's release. `behind`: the version its channel is at now, when that is older than `known` and its builds, hashed
 * only here, weren't downloaded for it; the release is then `known` itself.
 */
export type CliRelease = CliPin & { behind?: string };

/** `known` as it is, for a version not newer than it: nothing to download. */
const notNewer = (known: CliPin, version: string): CliRelease =>
  isNewerVersion(known.version, version) ? { ...known, behind: version } : known;

/**
 * A release as a reader finds it. `unpublished`: systems the vendor says it has no build for at all (its manifest for
 * that system is gone, not one version's file), left out rather than waited for.
 */
type Read = CliRelease & { unpublished?: PinPlatform[] };

interface Reader {
  text(url: string): Promise<string>;
  json<T>(url: string, init?: RequestInit): Promise<T>;
  sha256Of(url: string): Promise<string>;
  release(repo: string): Promise<{ tag: string; assets: Map<string, { url: string; sha256: string }> }>;
}

function readerOf(o: ReleaseReadOptions): Reader {
  const get = o.fetch ?? fetch;
  const reader: Reader = {
    async text(url) {
      const res = await get(url, { redirect: "follow", signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new HttpError(url, res.status);
      return (await res.text()).trim();
    },
    async json<T>(url: string, init: RequestInit = {}) {
      const res = await get(url, { redirect: "follow", signal: AbortSignal.timeout(60_000), ...init });
      if (!res.ok) throw new HttpError(url, res.status);
      return (await res.json()) as T;
    },
    sha256Of: (url) => hashOf(url, "sha256", get),
    async release(repo) {
      const r = await reader.json<{
        tag_name: string;
        assets: { name: string; browser_download_url: string; digest?: string | null }[];
      }>(`${GITHUB}/${repo}/releases/latest`, {
        headers: o.githubToken
          ? { authorization: `Bearer ${o.githubToken}`, accept: "application/vnd.github+json" }
          : { accept: "application/vnd.github+json" },
      });
      const assets = new Map<string, { url: string; sha256: string }>();
      for (const a of r.assets) {
        const d = /^sha256:([0-9a-f]{64})$/.exec(a.digest ?? "");
        if (d?.[1]) assets.set(a.name, { url: a.browser_download_url, sha256: d[1] });
      }
      return { tag: r.tag_name, assets };
    },
  };
  return reader;
}

/** A build downloaded and hashed, streamed: nothing is kept. */
async function hashOf(url: string, algorithm: CliBuild["hash"]["algorithm"], get: typeof fetch): Promise<string> {
  const res = await get(url, { redirect: "follow", signal: AbortSignal.timeout(20 * 60_000) });
  if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
  const hash = createHash(algorithm);
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) hash.update(chunk);
  return hash.digest("hex");
}

const sha256 = (value: string) => ({ algorithm: "sha256" as const, value });

const CLAUDE_PLATFORMS: PinPlatform[] = [
  "darwin-arm64",
  "darwin-x64",
  "linux-x64",
  "linux-arm64",
  "linux-x64-musl",
  "linux-arm64-musl",
  "win32-x64",
  "win32-arm64",
];

async function claude(r: Reader, o: ReleaseReadOptions): Promise<CliPin> {
  const base = "https://downloads.claude.ai/claude-code-releases";
  const version = await r.text(`${base}/${o.channel ?? "stable"}`);
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`claude: unexpected version "${version}"`);
  const manifest = await r.json<{ platforms: Record<string, { checksum: string }> }>(
    `${base}/${version}/manifest.json`,
  );
  const builds: CliPin["builds"] = {};
  for (const platform of CLAUDE_PLATFORMS) {
    const checksum = manifest.platforms[platform]?.checksum;
    if (!checksum) continue;
    const exe = platform.startsWith("win32") ? "claude.exe" : "claude";
    builds[platform] = {
      url: `${base}/${version}/${platform}/${exe}`,
      hash: sha256(checksum),
      archive: "file",
      executable: exe,
    };
  }
  return { version, builds };
}

/** Codex's packages per system (its Linux ones are musl builds, which run on any libc). */
const CODEX_TARGETS: Record<string, PinPlatform[]> = {
  "aarch64-apple-darwin": ["darwin-arm64"],
  "x86_64-apple-darwin": ["darwin-x64"],
  "x86_64-unknown-linux-musl": ["linux-x64", "linux-x64-musl"],
  "aarch64-unknown-linux-musl": ["linux-arm64", "linux-arm64-musl"],
  "x86_64-pc-windows-msvc": ["win32-x64"],
  "aarch64-pc-windows-msvc": ["win32-arm64"],
};

async function codex(r: Reader): Promise<CliPin> {
  const rel = await r.release("openai/codex");
  const version = rel.tag.replace(/^rust-v/, "");
  const builds: CliPin["builds"] = {};
  for (const [target, platforms] of Object.entries(CODEX_TARGETS)) {
    const asset = rel.assets.get(`codex-package-${target}.tar.gz`);
    if (!asset) continue;
    const exe = target.includes("windows") ? "bin/codex.exe" : "bin/codex";
    for (const p of platforms) {
      builds[p] = { url: asset.url, hash: sha256(asset.sha256), archive: "tar.gz", executable: exe };
    }
  }
  return { version, builds };
}

const OPENCODE_ASSETS: Record<PinPlatform, string> = {
  "darwin-arm64": "opencode-darwin-arm64.zip",
  "darwin-x64": "opencode-darwin-x64.zip",
  "linux-x64": "opencode-linux-x64.tar.gz",
  "linux-arm64": "opencode-linux-arm64.tar.gz",
  "linux-x64-musl": "opencode-linux-x64-musl.tar.gz",
  "linux-arm64-musl": "opencode-linux-arm64-musl.tar.gz",
  "win32-x64": "opencode-windows-x64.zip",
  "win32-arm64": "opencode-windows-arm64.zip",
};

async function opencode(r: Reader): Promise<CliPin> {
  const rel = await r.release("sst/opencode");
  const builds: CliPin["builds"] = {};
  for (const [platform, name] of Object.entries(OPENCODE_ASSETS) as [PinPlatform, string][]) {
    const asset = rel.assets.get(name);
    if (!asset) continue;
    builds[platform] = {
      url: asset.url,
      hash: sha256(asset.sha256),
      archive: name.endsWith(".zip") ? "zip" : "tar.gz",
      executable: platform.startsWith("win32") ? "opencode.exe" : "opencode",
    };
  }
  return { version: rel.tag.replace(/^v/, ""), builds };
}

async function cursor(r: Reader, o: ReleaseReadOptions): Promise<Read> {
  const script = await r.text("https://cursor.com/install");
  const version = /downloads\.cursor\.com\/lab\/([\w.-]+)\//.exec(script)?.[1];
  if (!version) throw new Error("cursor: no version in its installer");
  if (o.known && !isNewerVersion(version, o.known.version)) return notNewer(o.known, version);
  const builds: CliPin["builds"] = {};
  const systems: [PinPlatform, string][] = [
    ["darwin-arm64", "darwin/arm64"],
    ["darwin-x64", "darwin/x64"],
    ["linux-x64", "linux/x64"],
    ["linux-arm64", "linux/arm64"],
  ];
  for (const [platform, where] of systems) {
    const url = `https://downloads.cursor.com/lab/${version}/${where}/agent-cli-package.tar.gz`;
    builds[platform] = {
      url,
      hash: sha256(await r.sha256Of(url)),
      archive: "tar.gz",
      strip: 1,
      executable: "cursor-agent",
    };
  }
  // Windows: its PowerShell installer's package (cursor.com/install?win32=true), Node and the CLI's `index.js`.
  for (const [platform, cpu] of [
    ["win32-x64", "x64"],
    ["win32-arm64", "arm64"],
  ] as [PinPlatform, string][]) {
    const url = `https://downloads.cursor.com/lab/${version}/windows/${cpu}/agent-cli-package.zip`;
    builds[platform] = {
      url,
      hash: sha256(await r.sha256Of(url)),
      archive: "zip",
      strip: 1,
      executable: "node.exe",
      launch: ["index.js"],
    };
  }
  return { version, builds };
}

/**
 * The Antigravity CLI: the manifest per platform its installers read (`install.sh`, `install.ps1`), with its sha512.
 * A manifest that answers 404 is a system the vendor publishes no build for (its musl ones, at times), not one still
 * uploading: those name no version, so a release part-way out shows as two versions instead.
 */
const AGY_MANIFESTS = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";
async function antigravity(r: Reader): Promise<Read> {
  const systems: [PinPlatform, string][] = [
    ["darwin-arm64", "darwin_arm64"],
    ["darwin-x64", "darwin_amd64"],
    ["linux-x64", "linux_amd64"],
    ["linux-arm64", "linux_arm64"],
    ["linux-x64-musl", "linux_amd64_musl"],
    ["linux-arm64-musl", "linux_arm64_musl"],
    ["win32-x64", "windows_amd64"],
    ["win32-arm64", "windows_arm64"],
  ];
  const builds: CliPin["builds"] = {};
  const unpublished: PinPlatform[] = [];
  let version = "";
  for (const [platform, name] of systems) {
    const m = await r
      .json<{ version: string; url: string; sha512: string }>(`${AGY_MANIFESTS}/${name}.json`)
      .catch((err: unknown) => {
        if (err instanceof HttpError && err.status === 404) return null;
        throw err;
      });
    if (!m) {
      unpublished.push(platform);
      continue;
    }
    if (version && m.version !== version) throw new Error(`antigravity: ${name} is at ${m.version}, others ${version}`);
    version = m.version;
    if (!m.url.startsWith("https://") || !/^[0-9a-f]{128}$/i.test(m.sha512)) throw new Error(`antigravity: ${name}`);
    const exe = platform.startsWith("win32");
    builds[platform] = {
      url: m.url,
      hash: { algorithm: "sha512", value: m.sha512.toLowerCase() },
      archive: exe ? "file" : "tar.gz",
      executable: exe ? "agy.exe" : "antigravity",
    };
  }
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`antigravity: unexpected version "${version}"`);
  return { version, builds, unpublished };
}

/**
 * The Devin CLI: the manifest its installer reads (`cli.devin.ai/install.sh`), each platform's bundle with its sha256.
 * No Windows build is pinned (ADR 0253).
 */
async function devin(r: Reader): Promise<CliPin> {
  const m = await r.json<{ version: string; platforms: Record<string, { url: string; sha256: string }> }>(
    "https://static.devin.ai/cli/current/manifest.json",
  );
  if (!/^\d+\.\d+\.\d+$/.test(m.version)) throw new Error(`devin: unexpected version "${m.version}"`);
  const systems: [PinPlatform, string][] = [
    ["darwin-arm64", "aarch64-apple-darwin"],
    ["darwin-x64", "x86_64-apple-darwin"],
    ["linux-x64", "x86_64-unknown-linux"],
    ["linux-arm64", "aarch64-unknown-linux"],
    ["linux-x64-musl", "x86_64-unknown-linux-musl"],
    ["linux-arm64-musl", "aarch64-unknown-linux-musl"],
  ];
  const builds: CliPin["builds"] = {};
  for (const [platform, target] of systems) {
    const b = m.platforms[target];
    if (!b?.url.startsWith("https://") || !/^[0-9a-f]{64}$/i.test(b.sha256)) throw new Error(`devin: ${target}`);
    builds[platform] = { url: b.url, hash: sha256(b.sha256.toLowerCase()), archive: "tar.gz", executable: "bin/devin" };
  }
  return { version: m.version, builds };
}

/** Git for Windows' portable build (MinGit), Claude Code's shell on Windows: its release assets' sha256. */
async function git(r: Reader): Promise<CliPin> {
  const rel = await r.release("git-for-windows/git");
  const version = /^v(\d+\.\d+\.\d+)\.windows\.\d+$/.exec(rel.tag)?.[1];
  if (!version) throw new Error(`git: unexpected tag "${rel.tag}"`);
  const builds: CliPin["builds"] = {};
  for (const [platform, name] of [
    ["win32-x64", `MinGit-${version}-64-bit.zip`],
    ["win32-arm64", `MinGit-${version}-arm64.zip`],
  ] as [PinPlatform, string][]) {
    const asset = rel.assets.get(name);
    if (!asset) throw new Error(`git: no ${name}`);
    // MinGit ships GNU bash as `usr/bin/sh.exe` only.
    builds[platform] = {
      url: asset.url,
      hash: sha256(asset.sha256),
      archive: "zip",
      executable: "usr/bin/bash.exe",
      from: "usr/bin/sh.exe",
    };
  }
  return { version, builds };
}

async function grok(r: Reader, o: ReleaseReadOptions): Promise<Read> {
  const version = (await r.text("https://x.ai/cli/stable")).split("\n")[0]?.trim() ?? "";
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`grok: unexpected version "${version}"`);
  if (o.known && !isNewerVersion(version, o.known.version)) return notNewer(o.known, version);
  const builds: CliPin["builds"] = {};
  const systems: [PinPlatform, string, string][] = [
    ["darwin-arm64", "macos-aarch64", "grok"],
    ["darwin-x64", "macos-x86_64", "grok"],
    ["linux-x64", "linux-x86_64", "grok"],
    ["linux-arm64", "linux-aarch64", "grok"],
    ["win32-x64", "windows-x86_64.exe", "grok.exe"],
    ["win32-arm64", "windows-aarch64.exe", "grok.exe"],
  ];
  for (const [platform, name, exe] of systems) {
    const url = `https://x.ai/cli/grok-${version}-${name}`;
    builds[platform] = { url, hash: sha256(await r.sha256Of(url)), archive: "file", executable: exe };
  }
  return { version, builds };
}

const READERS: Record<PinCli, (r: Reader, o: ReleaseReadOptions) => Promise<Read>> = {
  claude,
  codex,
  cursor,
  opencode,
  grok,
  antigravity,
  devin,
  git,
};

/**
 * `cli`'s newest release from its vendor. Throws when the vendor can't be read, or when the release isn't one a runner
 * would take (`parseCliPins`), lacks a system the code's pin has (the next read tries again; one the vendor publishes
 * no build for at all is left out, and a runner there keeps the pin it has) or names a build outside
 * `CLI_VENDOR_URLS`: nothing half-checked is ever returned.
 */
export async function readCliRelease(cli: PinCli, o: ReleaseReadOptions = {}): Promise<CliRelease> {
  const read = await READERS[cli](readerOf(o), o);
  const unpublished = read.unpublished ?? [];
  const pin: CliRelease = read.unpublished ? { version: read.version, builds: read.builds } : read;
  const checked = parseCliPins({ [cli]: pin })?.[cli];
  const builds = Object.entries(pin.builds) as [PinPlatform, CliBuild][];
  if (!checked || !builds.length || Object.keys(checked.builds).length !== builds.length) {
    throw new Error(`${cli}: ${pin.version} isn't a release a runner would take`);
  }
  const missing = (Object.keys(CLI_PINS[cli].builds) as PinPlatform[]).find(
    (p) => !(p in checked.builds) && !unpublished.includes(p),
  );
  if (missing) throw new Error(`${cli}: ${pin.version} has no ${missing} build yet`);
  const outside = builds.find(([, b]) => !atVendorAddress(cli, b.url));
  if (outside) throw new Error(`${cli}: ${pin.version}'s ${outside[0]} build isn't at its vendor's address`);
  return pin;
}

/** Whether every build of a release hashed here (`HASHED_HERE`) downloads again to the hash it was taken with. */
export async function hashesHold(pin: CliPin, get: typeof fetch = fetch): Promise<boolean> {
  for (const b of Object.values(pin.builds)) {
    if (!b || (await hashOf(b.url, b.hash.algorithm, get)) !== b.hash.value) return false;
  }
  return true;
}
