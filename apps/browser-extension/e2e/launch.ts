import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, sep } from "node:path";
import { chromium } from "playwright-core";
import { readZip } from "../../../packages/engine/src/zip";

export const dark = process.env.EXTENSION_DARK === "1";

/** A browser with this build's extension. Chromium loads unpacked folders at startup, so it unpacks the build's ZIP, the one a release sends to the Chrome Web Store. */
export async function launch() {
  const archive = await Bun.file(resolve(import.meta.dir, "../.data/agentes-chat-chromium.zip")).bytes();
  const dist = mkdtempSync(resolve(tmpdir(), "agentes-browser-"));
  process.once("exit", () => rmSync(dist, { recursive: true, force: true }));
  for (const { path, data } of readZip(archive, { maxFiles: 200, maxBytes: 12_000_000 })) {
    const file = resolve(dist, path);
    assert(file.startsWith(dist + sep));
    await Bun.write(file, data);
  }
  assert(await Bun.file(resolve(dist, "manifest.json")).exists());
  return chromium.launchPersistentContext("", {
    executablePath: process.env.CHROME_BIN,
    channel: "chromium",
    headless: false,
    locale: "pt-BR",
    colorScheme: dark ? "dark" : "light",
    viewport: null,
    args: [
      `--disable-extensions-except=${dist}`,
      `--load-extension=${dist}`,
      "--window-size=1440,970",
      "--window-position=0,0",
      "--lang=pt-BR",
      ...(dark ? ["--force-dark-mode"] : []),
    ],
  });
}

/** The person's app session, as the cookies of a browser signed in to it. */
export const sessionCookies = (cookie: string, url: string) =>
  cookie.split("; ").map((x) => ({ name: x.slice(0, x.indexOf("=")), value: x.slice(x.indexOf("=") + 1), url }));
