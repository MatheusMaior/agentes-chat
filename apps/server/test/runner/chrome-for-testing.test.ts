import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CHROME_FOR_TESTING_VERSION, chromeForTestingUrl } from "@agenteschat/adapters/machine-protocol";
import {
  ChromeForTesting,
  chromeForTestingProgram,
  chromeForTestingTarget,
  isChromeForTesting,
  userNamespacesRestricted,
} from "../../runner/chrome-for-testing";
import { zipFolder } from "../../runner/zip";
import { removeDirs, tempDir } from "./helpers";

const dirs: string[] = [];
afterEach(() => removeDirs(dirs.splice(0)));

/** Chrome for Testing's linux64 zip, shrunk to its program. */
async function fakeZip() {
  const src = tempDir("cft-src-");
  dirs.push(src);
  mkdirSync(path.join(src, "chrome"), { recursive: true });
  writeFileSync(path.join(src, "chrome", "chrome"), "#!/bin/sh\n", { mode: 0o755 });
  const bytes = await zipFolder(path.join(src, "chrome"), { prefix: "chrome-linux64", maxBytes: 1 << 20 });
  return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}

test("each system's build and its program inside the zip; none where Chrome for Testing has none", () => {
  expect(chromeForTestingTarget("darwin", "arm64")).toBe("mac-arm64");
  expect(chromeForTestingTarget("darwin", "x64")).toBe("mac-x64");
  expect(chromeForTestingTarget("linux", "x64")).toBe("linux64");
  expect(chromeForTestingTarget("linux", "arm64")).toBe("linux-arm64");
  expect(chromeForTestingTarget("win32", "x64")).toBe("win64");
  expect(chromeForTestingTarget("win32", "arm64")).toBeNull();
  expect(chromeForTestingProgram("mac-arm64")).toBe(
    path.join("chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
  );
  expect(chromeForTestingProgram("win64")).toBe(path.join("chrome-win64", "chrome.exe"));
  expect(chromeForTestingUrl("linux64")).toBe(
    `https://storage.googleapis.com/chrome-for-testing-public/${CHROME_FOR_TESTING_VERSION}/linux64/chrome-linux64.zip`,
  );
  expect(
    isChromeForTesting(`/h/.agentes-runner/browser/chrome-for-testing-${CHROME_FOR_TESTING_VERSION}/x/chrome`),
  ).toBe(true);
  expect(isChromeForTesting("/opt/google/chrome/chrome")).toBe(false);
});

test("where AppArmor keeps user namespaces to profiled programs, Chrome for Testing couldn't start: none is fetched", () => {
  const dir = tempDir("cft-userns-");
  dirs.push(dir);
  const file = path.join(dir, "apparmor_restrict_unprivileged_userns");
  writeFileSync(file, "1\n");
  expect(userNamespacesRestricted(file)).toBe(true);
  writeFileSync(file, "0\n");
  expect(userNamespacesRestricted(file)).toBe(false);
  expect(userNamespacesRestricted(path.join(dir, "absent"))).toBe(false);
});

test.skipIf(process.platform === "win32")(
  "fetched once into the runner's home, checked against its hash, and found there afterwards",
  async () => {
    const zip = await fakeZip();
    const home = tempDir("cft-home-");
    dirs.push(home);
    const asked: string[] = [];
    const cft = new ChromeForTesting({
      home,
      log: () => {},
      target: "linux64",
      sha256: zip.sha256,
      fetch: (async (url: string) => {
        asked.push(url);
        return new Response(zip.bytes);
      }) as unknown as typeof fetch,
    });
    expect(cft.file()).toBeNull();
    const [a, b] = await Promise.all([cft.ensure(), cft.ensure()]);
    const exe = path.join(
      home,
      "browser",
      `chrome-for-testing-${CHROME_FOR_TESTING_VERSION}`,
      "chrome-linux64",
      "chrome",
    );
    expect(a).toBe(exe);
    expect(b).toBe(exe);
    expect(asked).toEqual([chromeForTestingUrl("linux64")]);
    expect(cft.file()).toBe(exe);
    expect(await cft.ensure()).toBe(exe);
    expect(asked).toHaveLength(1);
    const workspace = new ChromeForTesting({
      home: path.join(home, "orgs", "example"),
      preparedHome: home,
      target: "linux64",
      log: () => {},
      fetch: (async () => {
        throw new Error("should reuse the app's browser");
      }) as unknown as typeof fetch,
    });
    expect(await workspace.ensure()).toBe(exe);
    writeFileSync(exe, "broken");
    expect(await cft.ensure(true)).toBe(exe);
    expect(asked).toHaveLength(2);
  },
);

test("a download that doesn't match its hash is never unpacked, and isn't fetched again for a while", async () => {
  const home = tempDir("cft-home-");
  dirs.push(home);
  let now = 1_000_000;
  let asked = 0;
  const cft = new ChromeForTesting({
    home,
    log: () => {},
    target: "linux64",
    now: () => now,
    fetch: (async () => {
      asked++;
      return new Response("not chrome");
    }) as unknown as typeof fetch,
  });
  expect(await cft.ensure()).toBeNull();
  expect(cft.recentFailure()).toContain("checksum");
  expect(existsSync(path.join(home, "browser", `chrome-for-testing-${CHROME_FOR_TESTING_VERSION}`))).toBe(false);
  expect(await cft.ensure()).toBeNull();
  expect(asked).toBe(1);
  now += 11 * 60_000;
  expect(cft.recentFailure()).toBeNull();
  await cft.ensure();
  expect(asked).toBe(2);
});
