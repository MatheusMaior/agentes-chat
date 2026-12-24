/**
 * What exists in code with no story: the kit's components, the web app's routes, the web app's files that open a
 * dialog, a menu, a popover or a sheet, where the web app looks different inside the desktop app (`desktop-looks.ts`),
 * and the desktop app's own windows and their states.
 *
 *   bun scripts/catalog/coverage.ts --out <file>
 *
 * Kit stories cover what their meta names in `component` and `subcomponents`; screen stories what their meta names in
 * `parameters.covers: { route?: string; files?: string[]; desktop?: string[] }` (paths from the repository's root or
 * from apps/web/src; `desktop` names what `desktopLooks` lists); desktop window stories what they name in
 * `covers: [...]` (`desktopStates` lists the names).
 * It fails when a story's `covers` names something that does not exist.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { desktopCovers, desktopLooks } from "./desktop-looks";

export type Coverage = Record<
  "kit" | "routes" | "overlays" | "webInDesktop" | "desktop",
  { covered: string[]; uncovered: string[] }
>;

const KIT = "packages/ui/src";
const WEB = "apps/web/src";
const STORIES = ["packages/ui/stories", "apps/web/stories"];
const OVERLAYS = ["Dialog", "DetailsDialog", "Menu", "MoreMenu", "Popover"];
const DESKTOP = "apps/desktop/src";
const DESKTOP_STORIES = "apps/desktop/stories";

const read = (root: string, file: string) => readFileSync(join(root, file), "utf8");
const scan = (root: string, dir: string, pattern: string) =>
  existsSync(join(root, dir))
    ? [...new Bun.Glob(pattern).scanSync(join(root, dir))].map((f) => `${dir}/${f}`).sort()
    : [];

/** The React components the kit exports: capitalized names re-exported from its `.tsx` modules. */
export function kitComponents(root: string) {
  const index = read(root, `${KIT}/index.ts`);
  const found = new Set<string>();
  for (const [, list, from] of index.matchAll(/export\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)) {
    if (!from?.startsWith(".")) continue;
    const base = join(KIT, from);
    if (!existsSync(join(root, `${base}.tsx`)) && !existsSync(join(root, base, "index.tsx"))) continue;
    for (const part of (list ?? "").split(",")) {
      const name =
        part
          .trim()
          .split(/\s+as\s+/)
          .at(-1) ?? "";
      if (/^[A-Z](?=\w*[a-z])\w*$/.test(name)) found.add(name);
    }
  }
  return [...found].sort();
}

export function routes(root: string) {
  const tree = read(root, `${WEB}/routeTree.gen.ts`);
  const block = /interface FileRoutesByFullPath\s*\{([^}]*)\}/.exec(tree)?.[1] ?? "";
  return [...block.matchAll(/^\s*['"]([^'"]+)['"]\s*:/gm)].map((m) => m[1] as string).sort();
}

/** The web app's files that render the kit's dialogs, menus or popovers, or a sheet. */
export function overlayFiles(root: string) {
  return scan(root, WEB, "**/*.tsx")
    .filter((f) => !/\.test\.tsx$/.test(f))
    .filter((f) => {
      const source = read(root, f);
      if (/<[A-Z]\w*Sheet[\s/>]/.test(source)) return true;
      const fromKit = /import\s*\{([^}]*)\}\s*from\s*["']@agenteschat\/ui["']/.exec(source)?.[1] ?? "";
      return OVERLAYS.some(
        (name) => new RegExp(`\\b${name}\\b`).test(fromKit) && new RegExp(`<${name}[\\s/>]`).test(source),
      );
    });
}

/** The words `word` finds (its first group) in the first match of `block` (its first group) in `file`. */
function wordsIn(root: string, file: string, block: RegExp, word = /"([^"]+)"/g) {
  if (!existsSync(join(root, file))) return [];
  const found = block.exec(read(root, file))?.[1] ?? "";
  return [...found.matchAll(word)].map((m) => m[1] as string);
}

/**
 * The desktop app's windows and their states, as its code lists them: its windows (`WINDOW_NAMES`, with the main
 * window's cover and the report panel, pages of their own), the app layer's screens (`LayerRoute`), This computer's
 * settings sections, the first run's states (`?first=`), the popover's head lines, the notch's states (`NotchState`),
 * this computer's essentials, each shown off on a banner or a row (`ESSENTIAL_IDS`), and the cover's states, over the
 * server here (`coverHere`) and any other (`CoverState`).
 */
export function desktopStates(root: string) {
  if (!existsSync(join(root, DESKTOP))) return [];
  const types = `${DESKTOP}/host/types.ts`;
  const list = /=\s*\[([^\]]*)\]/;
  const states = [
    ...[...wordsIn(root, types, new RegExp(`WINDOW_NAMES\\b[^=]*${list.source}`)), "cover", "report"].map(
      (w) => `window/${w}`,
    ),
    ...wordsIn(root, types, /type LayerRoute =([\s\S]*?);\n(?!\s*\|)/, /screen: "(\w+)"/g).map((w) => `layer/${w}`),
    ...wordsIn(root, types, new RegExp(`LAYER_SECTIONS\\b[^=]*${list.source}`)).map((w) => `settings/${w}`),
    ...wordsIn(root, `${DESKTOP}/dev/first-run-start.ts`, new RegExp(`STARTS\\b[^=]*${list.source}`)).map(
      (w) => `first-run/${w}`,
    ),
    ...wordsIn(
      root,
      `${DESKTOP}/windows/popover/state.ts`,
      /type HeadLine =([\s\S]*?);\n(?!\s*\|)/,
      /kind: "(\w+)"/g,
    ).map((w) => `popover/${w}`),
    ...wordsIn(root, `${DESKTOP}/control/notch.ts`, /interface NotchState\s*\{[^}]*?\bkind:([^;]*);/).map(
      (w) => `notch/${w}`,
    ),
    ...wordsIn(root, `${DESKTOP}/control/essentials.ts`, new RegExp(`ESSENTIAL_IDS\\b[^=]*${list.source}`)).map(
      (w) => `essential/${w}`,
    ),
    ...wordsIn(root, `${DESKTOP}/control/local-server.ts`, /function coverHere\([^)]*\):([^{]*)\{/).map(
      (w) => `cover/${w}`,
    ),
    ...wordsIn(root, `${DESKTOP}/cover/stuck.ts`, /type CoverState =([^;]*);/).map((w) => `cover/${w}`),
  ];
  return [...new Set(states)].sort();
}

/** What the desktop stories name in `covers: [...]`. */
function desktopCovered(root: string) {
  const names = new Set<string>();
  for (const file of scan(root, DESKTOP_STORIES, "**/*.stories.tsx")) {
    for (const [, list] of read(root, file).matchAll(/\bcovers:\s*\[([^\]]*)\]/g)) {
      for (const [, name] of (list ?? "").matchAll(/"([^"]+)"/g)) names.add(name as string);
    }
  }
  return names;
}

/** What the stories' metas name. */
export function covered(root: string) {
  const components = new Set<string>();
  const routes = new Set<string>();
  const files = new Set<string>();
  const desktop = new Set<string>();
  for (const dir of STORIES) {
    for (const file of scan(root, dir, "**/*.stories.tsx")) {
      const source = read(root, file);
      for (const [, name] of source.matchAll(/\bcomponent:\s*(\w+)/g)) components.add(name as string);
      for (const [, list] of source.matchAll(/\bsubcomponents:\s*\{([^}]*)\}/g)) {
        for (const part of (list ?? "").split(",")) {
          const name = part.split(":")[0]?.trim();
          if (name) components.add(name);
        }
      }
      for (const [, covers] of source.matchAll(/\bcovers:\s*\{([^}]*)\}/g)) {
        for (const name of desktopCovers(covers ?? "")) desktop.add(name);
        const route = /\broute:\s*["']([^"']+)["']/.exec(covers ?? "")?.[1];
        if (route) routes.add(route);
        const list = /\bfiles:\s*\[([^\]]*)\]/.exec(covers ?? "")?.[1] ?? "";
        for (const [, path] of list.matchAll(/["']([^"']+)["']/g)) {
          files.add(path?.startsWith("apps/") ? path : `${WEB}/${path?.replace(/^\.?\//, "")}`);
        }
      }
    }
  }
  return { components, routes, files, desktop };
}

const split = (all: string[], have: Set<string>) => ({
  covered: all.filter((x) => have.has(x)),
  uncovered: all.filter((x) => !have.has(x)),
});

export function coverage(root: string): Coverage {
  const have = covered(root);
  return {
    kit: split(kitComponents(root), have.components),
    routes: split(routes(root), have.routes),
    overlays: split(overlayFiles(root), have.files),
    webInDesktop: split(desktopLooks(root).seen, have.desktop),
    desktop: split(desktopStates(root), desktopCovered(root)),
  };
}

/**
 * What the stories' `covers` name that does not exist: a route not in the route tree, a file not in the repository, a
 * desktop look `desktopLooks` doesn't list, a desktop window or state its code doesn't list.
 */
export function unknownCovers(root: string) {
  const have = covered(root);
  const known = new Set(routes(root));
  const looks = desktopLooks(root);
  const desktop = new Set([...looks.seen, ...looks.unseen]);
  const windows = new Set(desktopStates(root));
  return [
    ...[...have.routes].filter((r) => !known.has(r)).map((r) => `route: ${r}`),
    ...[...have.files].filter((f) => !existsSync(join(root, f))).map((f) => `file: ${f}`),
    ...[...have.desktop].filter((d) => !desktop.has(d)).map((d) => `desktop: ${d}`),
    ...[...desktopCovered(root)].filter((d) => !windows.has(d)).map((d) => `desktop window: ${d}`),
  ];
}

/** Each group as the summary names it. */
const GROUPS = {
  kit: "shared components",
  routes: "routes",
  overlays: "overlay files",
  webInDesktop: "web app looks in the desktop app",
  desktop: "desktop windows and states",
} as const;

if (import.meta.main) {
  const { values } = parseArgs({ options: { out: { type: "string" } } });
  if (!values.out) throw new Error("Usage: coverage.ts --out <file>");
  const now = coverage(join(import.meta.dir, "../.."));
  mkdirSync(dirname(values.out), { recursive: true });
  writeFileSync(values.out, `${JSON.stringify(now, null, 2)}\n`);
  const count = (k: keyof Coverage) => `${now[k].covered.length} of ${now[k].covered.length + now[k].uncovered.length}`;
  console.log(
    `Stories cover ${(Object.keys(GROUPS) as (keyof typeof GROUPS)[]).map((k) => `${GROUPS[k]} ${count(k)}`).join(", ")}`,
  );
  for (const look of now.webInDesktop.uncovered) console.log(`  a desktop look with no story: ${look}`);
  const unknown = unknownCovers(join(import.meta.dir, "../.."));
  for (const line of unknown) console.log(`  a story covers what does not exist, ${line}`);
  if (unknown.length) process.exitCode = 1;
}
