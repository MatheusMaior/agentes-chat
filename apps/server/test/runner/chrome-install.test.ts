import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  CHROME_INSTALL_RETRY_MS,
  ChromeInstaller,
  type ChromeInstallPlan,
  chromeInstallPlan,
  forgetChromeForTesting,
  GOOGLE_CHROME_DMG_URL,
  GOOGLE_CHROME_WINDOWS_URL,
  GOOGLE_TEAM_ID,
  type PlanInputs,
} from "../../runner/chrome-install";
import { removeDirs, tempDir } from "./helpers";

const dirs: string[] = [];
afterEach(() => removeDirs(dirs.splice(0)));

const inputs = (over: Partial<PlanInputs>): PlanInputs => ({
  platform: "linux",
  arch: "x64",
  home: "/home/ana",
  root: false,
  writable: () => true,
  exists: () => false,
  ...over,
});

test("each system gets Google Chrome stable from Google's own installer, never Chrome for Testing or Chromium", () => {
  const plans: ChromeInstallPlan[] = [
    chromeInstallPlan(inputs({ platform: "darwin", arch: "arm64" })),
    chromeInstallPlan(inputs({ platform: "darwin", arch: "x64", writable: () => false })),
    chromeInstallPlan(inputs({ platform: "win32" })),
    chromeInstallPlan(inputs({ platform: "win32", arch: "arm64" })),
    chromeInstallPlan(inputs({ root: true, exists: (f) => f === "/usr/bin/apt-get" })),
    chromeInstallPlan(inputs({ root: true, arch: "arm64", exists: (f) => f === "/usr/bin/apt-get" })),
    chromeInstallPlan(inputs({ root: true, exists: (f) => f === "/usr/bin/dnf" })),
  ];
  expect(plans).toEqual([
    { kind: "mac", url: GOOGLE_CHROME_DMG_URL, into: "/Applications" },
    { kind: "mac", url: GOOGLE_CHROME_DMG_URL, into: path.join("/home/ana", "Applications") },
    { kind: "windows", url: GOOGLE_CHROME_WINDOWS_URL },
    { kind: "windows", url: GOOGLE_CHROME_WINDOWS_URL },
    { kind: "deb", url: "https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb" },
    { kind: "deb", url: "https://dl.google.com/linux/direct/google-chrome-stable_current_arm64.deb" },
    { kind: "rpm", url: "https://dl.google.com/linux/direct/google-chrome-stable_current_x86_64.rpm" },
  ]);
  for (const plan of plans) {
    expect(plan?.url.startsWith("https://dl.google.com/")).toBe(true);
    expect(plan?.url).not.toMatch(/testing|chromium|storage\.googleapis/i);
  }
  // Linux without root, or without apt or dnf: nothing installed, the person is told the command instead.
  expect(chromeInstallPlan(inputs({ exists: () => true }))).toBeNull();
  expect(chromeInstallPlan(inputs({ root: true }))).toBeNull();
  expect(chromeInstallPlan(inputs({ root: true, arch: "arm64", exists: (f) => f === "/usr/bin/dnf" }))).toBeNull();
  expect(chromeInstallPlan(inputs({ platform: "win32", arch: "ia32" }))).toBeNull();
});

test("a Mac: Google's dmg, its app checked to be Google's before it is copied, then Google's updater set up", async () => {
  const apps = tempDir("chrome-apps-");
  dirs.push(apps);
  const ran: string[][] = [];
  let installed: string | null = null;
  const installer = new ChromeInstaller({
    log: () => {},
    home: "/Users/ana",
    find: () => installed,
    plan: { kind: "mac", url: GOOGLE_CHROME_DMG_URL, into: apps },
    fetch: (async () => new Response("dmg")) as unknown as typeof fetch,
    run: async (file, args) => {
      ran.push([file, ...args]);
      // ditto copies the app: an app with its framework's version folder.
      if (file === "/usr/bin/ditto") {
        mkdirSync(
          path.join(args[1] as string, "Contents/Frameworks/Google Chrome Framework.framework/Versions/159.0.1.2"),
          {
            recursive: true,
          },
        );
      }
      if (file.endsWith("ksadmin")) installed = path.join(apps, "Google Chrome.app/Contents/MacOS/Google Chrome");
    },
  });
  expect([installer.possible, installer.installing]).toEqual([true, false]);
  const installing = installer.ensure();
  expect(installer.installing).toBe(true);
  expect(await installing).toBe(path.join(apps, "Google Chrome.app/Contents/MacOS/Google Chrome"));
  expect(installer.installing).toBe(false);
  expect(ran.map((r) => r[0]?.split("/").at(-1))).toEqual([
    "hdiutil",
    "codesign",
    "ditto",
    "hdiutil",
    "GoogleUpdater",
    "ksadmin",
  ]);
  expect(ran[1]).toContain(`-R=anchor apple generic and certificate leaf[subject.OU] = "${GOOGLE_TEAM_ID}"`);
  expect(existsSync(path.join(apps, "Google Chrome.app"))).toBe(true);
  expect(ran[5]).toEqual(expect.arrayContaining(["--register", "com.google.Chrome", "159.0.1.2", "KSChannelID"]));
});

test("an app not signed by Google is never installed; the failure is kept, and no new try for a while", async () => {
  const apps = tempDir("chrome-apps-");
  dirs.push(apps);
  const ran: string[] = [];
  let now = 1_000;
  const installer = new ChromeInstaller({
    log: () => {},
    find: () => null,
    now: () => now,
    plan: { kind: "mac", url: GOOGLE_CHROME_DMG_URL, into: apps },
    fetch: (async () => new Response("dmg")) as unknown as typeof fetch,
    run: async (file) => {
      ran.push(path.basename(file));
      if (file === "/usr/bin/codesign") throw new Error("not Google's");
    },
  });
  expect(await installer.ensure()).toBeNull();
  expect(installer.lastFailure()).toContain("isn't signed by Google");
  expect(ran).toEqual(["hdiutil", "codesign", "hdiutil"]);
  expect(existsSync(path.join(apps, "Google Chrome.app"))).toBe(false);
  expect(await installer.ensure()).toBeNull();
  expect(ran).toHaveLength(3);
  now += CHROME_INSTALL_RETRY_MS;
  await installer.ensure();
  expect(ran).toHaveLength(6);
});

test("Windows: Google's installer runs only when Authenticode says Google LLC signed it", async () => {
  const ran: { file: string; args: string[]; env?: Record<string, string> }[] = [];
  let installed = false;
  const installer = new ChromeInstaller({
    log: () => {},
    find: () => (installed ? "C:\\Users\\ana\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe" : null),
    plan: { kind: "windows", url: GOOGLE_CHROME_WINDOWS_URL },
    fetch: (async () => new Response("exe")) as unknown as typeof fetch,
    run: async (file, args, env) => {
      ran.push({ file, args, env });
      if (args.includes("/install")) installed = true;
    },
  });
  expect(await installer.ensure()).toContain("chrome.exe");
  expect(ran[0]?.args.at(-1)).toContain("O=Google LLC");
  expect(ran[0]?.env?.AGENTES_FILE).toEndWith("ChromeSetup.exe");
  expect(ran[1]?.args).toEqual(["/silent", "/install"]);
});

test("Chrome for Testing folders older runners left are removed; the rest of the browser folder stays", async () => {
  const home = tempDir("cft-home-");
  dirs.push(home);
  mkdirSync(path.join(home, "browser", "chrome-for-testing-158.0.8127.107", "chrome-linux64"), { recursive: true });
  writeFileSync(path.join(home, "browser", "chromes.json"), "[]");
  await forgetChromeForTesting(home);
  expect(existsSync(path.join(home, "browser", "chrome-for-testing-158.0.8127.107"))).toBe(false);
  expect(existsSync(path.join(home, "browser", "chromes.json"))).toBe(true);
  await forgetChromeForTesting(path.join(home, "none"));
});
