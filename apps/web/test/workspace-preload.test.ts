import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { STORAGE_KEYS } from "../src/lib/storage";
import { preloadWorkspaceFiles, WORKSPACE_FILES, workspaceFiles } from "../vite-workspace-preload";

const INDEX = readFileSync(join(import.meta.dir, "../index.html"), "utf8");
const FILES = { org: ["/assets/org.js", "/assets/org.css"], c: ["/assets/channel.js"], dm: ["/assets/dm.js"] };

/** What index.html asks for on this address, its inline scripts run against this browser, the build's map filled in. */
function preloaded(pathname: string, lastOrg: string | null) {
  const doc = new DOMParser().parseFromString(INDEX.replace(WORKSPACE_FILES, JSON.stringify(FILES)), "text/html");
  const globals = {
    window: {},
    document: doc,
    location: { href: `https://app.example.com${pathname}`, pathname, reload: () => {} },
    navigator: { languages: ["en"], language: "en" },
    localStorage: { getItem: (key: string) => (key === STORAGE_KEYS.lastOrg ? lastOrg : null) },
    sessionStorage: { getItem: () => null, setItem: () => {} },
    matchMedia: () => ({ matches: false }),
    addEventListener: () => {},
  };
  for (const script of doc.querySelectorAll("script:not([src])"))
    new Function(...Object.keys(globals), script.textContent ?? "")(...Object.values(globals));
  return [...doc.querySelectorAll('link[rel="modulepreload"], link[rel="preload"]')].map((l) => l.getAttribute("href"));
}

test("back in a workspace, its files load beside the app's own; anywhere else, none do", () => {
  expect(preloaded("/", "o1")).toEqual(FILES.org);
  expect(preloaded("/org/o1/home", "o1")).toEqual(FILES.org);
  expect(preloaded("/org/o1/c/ch1", "o1")).toEqual([...FILES.org, ...FILES.c]);
  expect(preloaded("/org/o1/dm/agent/a1", "o1")).toEqual([...FILES.org, ...FILES.dm]);
  // Nobody was in a workspace here yet, or this isn't a workspace's address.
  expect(preloaded("/", null)).toEqual([]);
  expect(preloaded("/org/o1/c/ch1", null)).toEqual([]);
  expect(preloaded("/login", "o1")).toEqual([]);
});

test("the build names each page's scripts and styles once, without what index.html already loads", () => {
  const web = "/srv/app/apps/web/src";
  const chunk = (fileName: string, imports: string[], facadeModuleId?: string, css: string[] = []) => ({
    type: "chunk",
    fileName,
    isDynamicEntry: !!facadeModuleId,
    facadeModuleId,
    imports,
    viteMetadata: { importedCss: new Set(css) },
  });
  const bundle = {
    main: chunk("assets/main.js", []),
    org: chunk(
      "assets/org.js",
      ["assets/main.js", "assets/sidebar.js"],
      `${web}/routes/org.$orgId.tsx?tsr-split=component`,
    ),
    sidebar: chunk("assets/sidebar.js", ["assets/kit$1.js"], undefined, ["assets/sidebar.css"]),
    kit: chunk("assets/kit$1.js", []),
    channel: chunk("assets/channel.js", ["assets/kit$1.js", "assets/list.js"], `${web}/pages/ChannelPage.tsx`),
    list: chunk("assets/list.js", ["assets/main.js"]),
    dm: chunk("assets/dm.js", ["assets/list.js"], `${web}/pages/DmPage.tsx`),
    other: chunk("assets/other.js", [], `${web}/routes/org.$orgId.drive.tsx?tsr-split=component`),
    font: { type: "asset", fileName: "assets/font.woff2" },
  };
  const html = `<script src="/assets/main.js"></script><script>const files = ${WORKSPACE_FILES};</script>`;
  const files = {
    org: ["assets/org.js", "assets/sidebar.js", "assets/kit$1.js", "assets/sidebar.css"],
    c: ["assets/channel.js", "assets/list.js"],
    dm: ["assets/dm.js", "assets/list.js"],
  };
  expect(workspaceFiles(html, bundle)).toEqual(files);
  const plugin = preloadWorkspaceFiles();
  (plugin.configResolved as unknown as (config: { base: string }) => void)({ base: "/" });
  const hook = plugin.transformIndexHtml as unknown as { handler: (html: string, ctx: object) => string };
  const at = Object.fromEntries(Object.entries(files).map(([page, list]) => [page, list.map((f) => `/${f}`)]));
  expect(hook.handler(html, { bundle })).toContain(`const files = ${JSON.stringify(at)};`);
});
