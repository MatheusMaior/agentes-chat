import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { CLI_PINS } from "../src/cli-pins";
import { atVendorAddress, CLI_VENDOR_URLS, hashesHold, isNewerVersion, readCliRelease } from "../src/cli-releases";

/*
 * Each coding CLI's newest vendor release, read as a pin (ADR 0327): only with a hash for every build, only from the
 * vendor's own addresses, and a hash taken here holds only if a second download matches it.
 */

const HEX = "a".repeat(64);
const CLAUDE = "https://downloads.claude.ai/claude-code-releases";

/** A vendor's site from fixture responses: a string or JSON per address, anything else a 404. */
function vendor(routes: Record<string, unknown>) {
  const asked: string[] = [];
  const get = (async (input: string | URL) => {
    const url = String(input);
    asked.push(url);
    const body = routes[url];
    if (body === undefined) return new Response("not found", { status: 404 });
    if (body instanceof Uint8Array) return new Response(body);
    return new Response(typeof body === "string" ? body : JSON.stringify(body));
  }) as unknown as typeof fetch;
  return { get, asked };
}

const claudeManifest = (checksum: string) => ({
  platforms: Object.fromEntries(Object.keys(CLI_PINS.claude.builds).map((p) => [p, { checksum }])),
});

test("Claude Code: the channel's version and each system's build with the vendor's hash, at its address", async () => {
  const site = vendor({ [`${CLAUDE}/latest`]: "9.1.2\n", [`${CLAUDE}/9.1.2/manifest.json`]: claudeManifest(HEX) });
  const pin = await readCliRelease("claude", { channel: "latest", fetch: site.get });
  expect(pin.version).toBe("9.1.2");
  expect(pin.builds["linux-x64"]).toEqual({
    url: `${CLAUDE}/9.1.2/linux-x64/claude`,
    hash: { algorithm: "sha256", value: HEX },
    archive: "file",
    executable: "claude",
  });
  expect(pin.builds["win32-x64"]?.executable).toBe("claude.exe");
  expect(site.asked[0]).toBe(`${CLAUDE}/latest`);
});

test("a release without a well-formed hash for every build is refused whole", async () => {
  const manifest = claudeManifest(HEX);
  (manifest.platforms as Record<string, { checksum: string }>)["linux-x64"] = { checksum: "not-a-hash" };
  const site = vendor({ [`${CLAUDE}/stable`]: "9.1.2", [`${CLAUDE}/9.1.2/manifest.json`]: manifest });
  await expect(readCliRelease("claude", { fetch: site.get })).rejects.toThrow("isn't a release a runner would take");
  const none = vendor({ [`${CLAUDE}/stable`]: "9.1.2", [`${CLAUDE}/9.1.2/manifest.json`]: { platforms: {} } });
  await expect(readCliRelease("claude", { fetch: none.get })).rejects.toThrow();
});

test("a release lacking a system the code's pin has is refused until the vendor has them all", async () => {
  const site = vendor({
    [`${CLAUDE}/stable`]: "9.1.2",
    [`${CLAUDE}/9.1.2/manifest.json`]: { platforms: { "linux-x64": { checksum: HEX } } },
  });
  await expect(readCliRelease("claude", { fetch: site.get })).rejects.toThrow("has no darwin-arm64 build yet");
});

test("Antigravity: a system whose manifest is gone is left out, and the rest is still a release", async () => {
  const AGY = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";
  const manifest = (name: string, version = "3000.1.0") => ({
    version,
    url: `https://storage.googleapis.com/antigravity-public/antigravity-cli/${version}/${name}.tar.gz`,
    sha512: "c".repeat(128),
  });
  const names = ["darwin_arm64", "darwin_amd64", "linux_amd64", "linux_arm64", "windows_amd64", "windows_arm64"];
  const routes = Object.fromEntries(names.map((n) => [`${AGY}/${n}.json`, manifest(n)]));
  const pin = await readCliRelease("antigravity", { fetch: vendor(routes).get });
  expect(pin.version).toBe("3000.1.0");
  expect(Object.keys(pin.builds)).toHaveLength(6);
  expect(pin.builds["linux-x64-musl"]).toBeUndefined();
  expect(pin).not.toHaveProperty("unpublished");

  // Any other failure, or a system part-way to a new version, still refuses the read.
  const down = (async (input: string | URL) =>
    String(input).endsWith("linux_amd64_musl.json")
      ? new Response("down", { status: 503 })
      : new Response(JSON.stringify(routes[String(input)] ?? {}), {
          status: routes[String(input)] ? 200 : 404,
        })) as unknown as typeof fetch;
  await expect(readCliRelease("antigravity", { fetch: down })).rejects.toThrow("HTTP 503");
  const behind = { ...routes, [`${AGY}/linux_arm64.json`]: manifest("linux_arm64", "3000.0.9") };
  await expect(readCliRelease("antigravity", { fetch: vendor(behind).get })).rejects.toThrow("is at 3000.0.9");
});

test("a build anywhere but the vendor's own address is refused", async () => {
  const manifest = {
    version: "3001.0.0",
    platforms: Object.fromEntries(
      [
        "aarch64-apple-darwin",
        "x86_64-apple-darwin",
        "x86_64-unknown-linux",
        "aarch64-unknown-linux",
        "x86_64-unknown-linux-musl",
        "aarch64-unknown-linux-musl",
      ].map((t) => [t, { url: `https://downloads.example.com/devin-${t}.tar.gz`, sha256: HEX }]),
    ),
  };
  const site = vendor({ "https://static.devin.ai/cli/current/manifest.json": manifest });
  await expect(readCliRelease("devin", { fetch: site.get })).rejects.toThrow("isn't at its vendor's address");
  expect(CLI_VENDOR_URLS.devin).toEqual(["https://static.devin.ai/cli/"]);
});

test("a vendor's address is read as fetch reads it: no ../ or encoded dots out of its path, no other host", () => {
  expect(atVendorAddress("devin", "https://static.devin.ai/cli/3000.1.0/devin.tar.gz")).toBe(true);
  expect(atVendorAddress("devin", "https://static.devin.ai/cli/../other/x.tar.gz")).toBe(false);
  expect(atVendorAddress("devin", "https://static.devin.ai/cli/%2e%2e/other/x.tar.gz")).toBe(false);
  expect(
    atVendorAddress("antigravity", "https://storage.googleapis.com/antigravity-public/antigravity-cli/../../b/x"),
  ).toBe(false);
  expect(atVendorAddress("devin", "https://static.devin.ai.example.com/cli/x")).toBe(false);
  expect(atVendorAddress("devin", "https://user@static.devin.ai/cli/x")).toBe(false);
  expect(atVendorAddress("devin", "http://static.devin.ai/cli/x")).toBe(false);
  expect(atVendorAddress("devin", "not a url")).toBe(false);
});

test("a vendor that can't be read throws, so nothing half-read is kept", async () => {
  await expect(readCliRelease("claude", { fetch: vendor({}).get })).rejects.toThrow("HTTP 404");
});

test("Cursor: hashed here on a newer version, not downloaded for the one already known or an older one", async () => {
  const version = "2099.01.01-abcdef0";
  const bytes = new TextEncoder().encode("cursor build");
  const routes: Record<string, unknown> = {
    "https://cursor.com/install": `curl https://downloads.cursor.com/lab/${version}/linux/x64/agent-cli-package.tar.gz`,
  };
  for (const where of ["darwin/arm64", "darwin/x64", "linux/x64", "linux/arm64"]) {
    routes[`https://downloads.cursor.com/lab/${version}/${where}/agent-cli-package.tar.gz`] = bytes;
  }
  for (const cpu of ["x64", "arm64"]) {
    routes[`https://downloads.cursor.com/lab/${version}/windows/${cpu}/agent-cli-package.zip`] = bytes;
  }
  const site = vendor(routes);
  const pin = await readCliRelease("cursor", { fetch: site.get });
  const sum = createHash("sha256").update(bytes).digest("hex");
  expect(pin.version).toBe(version);
  expect(pin.builds["linux-x64"]?.hash).toEqual({ algorithm: "sha256", value: sum });
  expect(site.asked).toHaveLength(7);

  const again = vendor(routes);
  expect(await readCliRelease("cursor", { fetch: again.get, known: pin })).toBe(pin);
  expect(again.asked).toEqual(["https://cursor.com/install"]);
  // A vendor version that differs but isn't newer than the one known: nothing downloaded either.
  const ahead = { ...pin, version: "2100.01.01-abcdef0" };
  const behind = vendor(routes);
  expect(await readCliRelease("cursor", { fetch: behind.get, known: ahead })).toEqual({ ...ahead, behind: version });
  expect(behind.asked).toEqual(["https://cursor.com/install"]);

  // The second download: the same bytes hold; other bytes at the same address don't.
  expect(await hashesHold(pin, vendor(routes).get)).toBe(true);
  const changed = {
    ...routes,
    [`https://downloads.cursor.com/lab/${version}/linux/x64/agent-cli-package.tar.gz`]: new TextEncoder().encode(
      "other",
    ),
  };
  expect(await hashesHold(pin, vendor(changed).get)).toBe(false);
});

test("newer is strictly newer", () => {
  expect(isNewerVersion("2.1.326", "2.1.325")).toBe(true);
  expect(isNewerVersion("2.1.325", "2.1.325")).toBe(false);
  expect(isNewerVersion("2.1.300", "2.1.325")).toBe(false);
  expect(isNewerVersion("2026.12.01-aaaaaaa", "2026.11.22-e9042b2")).toBe(true);
  expect(isNewerVersion("garbage", "2.1.325")).toBe(false);
});
