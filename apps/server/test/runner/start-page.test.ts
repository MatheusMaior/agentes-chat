import { afterEach, expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import { isStartPage, START_FILE } from "@agenteschat/adapters/browser-start";
import { accentSky } from "@agenteschat/tokens/accent";
import { cityOf } from "@agenteschat/ui/timezones";
import { parseAgents } from "../../runner/access";
import { chromeLaunchArgs, domainAllowed, isWebPage } from "../../runner/browser";
import { START_WORDS } from "../../runner/page-words";
import { prepareStartPage, startPageHtml, unsafeStartFolder, writeStartPage } from "../../runner/start-page";
import { startPageScript } from "../../scripts/start-page";
import { removeDirs, tempDir } from "./helpers";

const dirs: string[] = [];
afterEach(() => removeDirs(dirs));

/** The agent's details the page carries, as its script reads them. */
const pageData = (html: string) =>
  JSON.parse(/<script type="application\/json" id="data">(.*?)<\/script>/.exec(html)?.[1] ?? "null");

test("the start page is one self-contained file: no network, no other file, the agent's details inside", () => {
  const home = tempDir("start-page-");
  dirs.push(home);
  const dir = path.join(home, "start");
  const evil = { name: "</script><script>alert(1)</script>", handle: "ada" };
  const data = { locale: "pt-BR" };
  const file = prepareStartPage(dir, evil, data);
  expect(file).toBe(path.join(dir, START_FILE));
  const html = readFileSync(file, "utf8");
  // Chrome loads nothing beside a file:// page reliably: style, script, font and picture are all inside.
  expect(html).not.toMatch(/\b(src|href)="(?!data:)/);
  expect(html).not.toContain("{{");
  expect(html).toContain("data:font/woff2;base64,");
  expect(html).toContain("default-src 'none'");
  expect(html).not.toContain("https://");
  expect(html).not.toContain("fetch(");
  // A name can't close the script its details sit in.
  expect(html.match(/<\/script>/g)?.length).toBe(2);
  expect(pageData(html)).toMatchObject({ name: evil.name, locale: "pt-BR" });
  // Chrome reads the page's language from the markup: the agent's, and no Translate bubble over it.
  expect(html).toContain('<html lang="pt-BR" translate="no">');
  expect(html).toContain('<meta name="google" content="notranslate">');
  expect(html).toContain('aria-hidden="true"');
  expect(html).not.toMatch(/<a\b|<button\b/);
  // The desktop's band right below the window shows the agentes.chat logo: the page carries no second one, and
  // its clouds end in that band's tone (desktop-look.ts's backdrop, 0.81 0.90 1.00).
  expect(html).not.toContain("agentes<b>.chat");
  expect(html).not.toContain("wallpaper.png");
  expect(html).toContain("background:#cfe6ff");
  // One page per agent is on every computer: it stays small.
  expect(html.length).toBeLessThan(80_000);
  // The same details: the file isn't written again. New ones: it is.
  const before = statSync(file).mtimeMs;
  prepareStartPage(dir, evil, data);
  expect(statSync(file).mtimeMs).toBe(before);
  prepareStartPage(dir, { name: "Ada", handle: "ada" }, { locale: "en" });
  expect(pageData(readFileSync(file, "utf8"))).toEqual({
    name: "Ada",
    look: {},
    locale: "en",
    words: START_WORDS.en,
  });
  expect(readFileSync(file, "utf8")).toContain('<html lang="en" translate="no">');
});

test("the start page speaks the person's language, any of the app's, and English for a language it doesn't know", () => {
  const agent = { name: "Ada", handle: "ada" };
  const ja = startPageHtml(agent, { locale: "ja" });
  expect(ja).toContain('<html lang="ja" translate="no">');
  expect(pageData(ja)).toMatchObject({ locale: "ja", words: { title: "新しいタブ" } });
  const de = startPageHtml(agent, { locale: "de" });
  expect(de).toContain('<html lang="de" translate="no">');
  expect(pageData(de).words.hello).toBe("Hallo! Hier arbeite ich.");
  expect(pageData(startPageHtml(agent, { locale: "pt-PT" })).locale).toBe("pt-BR");
  for (const locale of ["xx-YY", undefined]) {
    const html = startPageHtml(agent, { locale });
    expect(html).toContain('<html lang="en" translate="no">');
    expect(pageData(html)).toMatchObject({ locale: "en", words: START_WORDS.en });
  }
});

test("the start page's script is start.js with today's agent engine (bun run sync:start-page)", async () => {
  expect(await Bun.file(path.join(import.meta.dir, "../../runner/assets/start/start.js.txt")).text()).toBe(
    await startPageScript(),
  );
});

test("the start page shows the agent as the apps do: its look, else the workspace's accent, else the default", () => {
  const lookOn = (data: Parameters<typeof startPageHtml>[1]) =>
    pageData(startPageHtml({ name: "Ada", handle: "ada" }, data)).look;
  const look = { color: "green", eyes: "happy", accessory: "beanie" };
  expect(lookOn({ look, accent: "#f97316" })).toEqual(look);
  expect(lookOn({ look: { ...look, color: "sky" }, accent: "#f97316" })).toEqual({
    ...look,
    color: accentSky("#f97316"),
  });
  expect(lookOn({ accent: "#f97316" })).toEqual({ color: accentSky("#f97316") });
  expect(lookOn({ look: { color: "</script>", eyes: "x", accessory: "y" }, accent: "red" })).toEqual({});
  // An older server's frame has no accent, and a frame's accent is a color or nothing.
  const agent = { id: "a1", handle: "ada", name: "Ada", look };
  expect(parseAgents([agent])).toEqual([agent]);
  expect(parseAgents([{ ...agent, accent: "#f97316" }])).toEqual([{ ...agent, accent: "#f97316" }]);
  expect(parseAgents([{ ...agent, accent: "url(x)" }])).toEqual([agent]);
});

test("a long name is whole on the start page, and its own font is there only when it has every letter", () => {
  const long = "Assistente de Atendimento, Pós-venda e Relacionamento com Clientes do Sul";
  const html = startPageHtml({ name: long, handle: "sul" }, { locale: "pt-BR" });
  expect(pageData(html).name).toBe(long);
  const sans = '@font-face{font-family:"Source Sans 3"';
  expect(html).toContain(sans);
  expect(startPageHtml({ name: "Ada 🚀", handle: "ada" }, { locale: "fr" })).toContain(sans);
  expect(startPageHtml({ name: "Łucja", handle: "l" }, { locale: "en" })).not.toContain(sans);
  expect(startPageHtml({ name: "Ada", handle: "ada" }, { locale: "ru" })).not.toContain(sans);
});

test("the start page's folder: this user's and closed to others; on Windows the mode says nothing, so it isn't read", () => {
  const folder = (mode: number, uid = 501, directory = true) => ({ isDirectory: () => directory, uid, mode });
  expect(unsafeStartFolder(folder(0o755), "linux", 501)).toBe(false);
  expect(unsafeStartFolder(folder(0o750), "darwin", 501)).toBe(false);
  // Writable by the group or by everyone, someone else's, or not a folder at all.
  expect(unsafeStartFolder(folder(0o775), "linux", 501)).toBe(true);
  expect(unsafeStartFolder(folder(0o757), "linux", 501)).toBe(true);
  expect(unsafeStartFolder(folder(0o755, 0), "linux", 501)).toBe(true);
  expect(unsafeStartFolder(folder(0o755, 501, false), "linux", 501)).toBe(true);
  // Windows gives every ordinary folder 0o666 and no owner id.
  expect(unsafeStartFolder(folder(0o666, 0), "win32", undefined)).toBe(false);
  expect(unsafeStartFolder(folder(0o666, 0, false), "win32", undefined)).toBe(true);
});

test("the start page is written into a blank tab, so no address of this computer shows, and never over a site", () => {
  const html = startPageHtml({ name: "Ada \u2028 `${1}`", handle: "ada" });
  const shownOn = (href: string) => {
    const wrote: string[] = [];
    const document = { open: () => {}, write: (text: string) => wrote.push(text), close: () => {} };
    vm.runInNewContext(writeStartPage(html), { location: { href }, document });
    return wrote;
  };
  expect(shownOn("about:blank")).toEqual([html]);
  expect(shownOn("https://shop.example/")).toEqual([]);
});

test("Chrome opens on a blank page; the start page file and Chrome's new tab page are the only others the allowlist lets by", () => {
  const file = `/opt/agentes-runner/browser/start/2001/${START_FILE}`;
  const url = pathToFileURL(file).href;
  for (const page of [url, "chrome://newtab/", "chrome://new-tab-page/"]) {
    expect(isStartPage(page)).toBe(true);
    expect(domainAllowed(page, ["example.com"])).toBe(true);
  }
  expect(domainAllowed("file:///etc/passwd", ["example.com"])).toBe(false);
  expect(domainAllowed("chrome-extension://mbgkclemiokgppkieijlfaoehgdjlhbl/start.html", ["example.com"])).toBe(false);
  // The agent itself never opens it: only web pages.
  expect(isWebPage(url)).toBe(false);
  expect(isWebPage("chrome://settings/")).toBe(false);
  const args = chromeLaunchArgs("156.0.1.2", "/profile", "linux", "en", true, undefined, 0, true);
  expect(args.at(-1)).toBe("about:blank");
  // Google Chrome ignores extensions loaded from the command line: none is.
  expect(args.some((a) => a.startsWith("--load-extension"))).toBe(false);
  expect(args).toContain("--force-webrtc-ip-handling-policy=disable_non_proxied_udp");
  // A page to open again (a move, a restart) wins over the start page.
  expect(chromeLaunchArgs("156.0.1.2", "/p", "linux", "en", true, "https://shop.example/", 0).at(-1)).toBe(
    "https://shop.example/",
  );
  expect(chromeLaunchArgs(null, "/profile")).not.toContain("--force-webrtc-ip-handling-policy=disable_non_proxied_udp");
});

test("a city is written with its accents", () => {
  expect(["America/Sao_Paulo", "America/New_York", "America/Bogota"].map(cityOf)).toEqual([
    "São Paulo",
    "New York",
    "Bogotá",
  ]);
});
