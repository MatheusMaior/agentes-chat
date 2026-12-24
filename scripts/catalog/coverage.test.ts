import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { coverage, desktopStates, unknownCovers } from "./coverage";
import known from "./uncovered.json";

const roots: string[] = [];
function tree(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "catalog-coverage-"));
  roots.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const KIT_INDEX = `export {
  Button,
  type ButtonProps,
  ButtonGroup as Group,
} from "./components/Button";
export { Dialog, DialogBody, DialogFooter, useUnsavedInDialog } from "./components/Dialog";
export { formatBytes, DEFAULT_ACCENT, Tone } from "./format";
export { type Accent, accentSky } from "@agenteschat/tokens/accent";
export { Menu } from "./components/Menu";
`;

const ROUTES = `export interface FileRoutesByFullPath {
  '/': typeof IndexRoute
  '/settings': typeof SettingsRoute
  '/$org/c/$channel': typeof ChannelRoute
}
export interface FileRoutesByTo {
  '/elsewhere': typeof X
}`;

const base = {
  "packages/ui/src/index.ts": KIT_INDEX,
  "packages/ui/src/components/Button.tsx": "",
  "packages/ui/src/components/Dialog.tsx": "",
  "packages/ui/src/components/Menu/index.tsx": "",
  "packages/ui/src/format.ts": "",
  "apps/web/src/routeTree.gen.ts": ROUTES,
  "apps/web/src/components/Rename.tsx": `import { Button, Dialog } from "@agenteschat/ui";\nexport const R = () => <Dialog open />;`,
  "apps/web/src/components/Rename.test.tsx": `import { Dialog } from "@agenteschat/ui";\n<Dialog />`,
  "apps/web/src/components/Row.tsx": `import { Menu } from "@agenteschat/ui";\nexport const R = () => <Menu>\n</Menu>;`,
  "apps/web/src/components/Local.tsx": `const Menu = () => null;\nexport const L = () => <Menu />;`,
  "apps/web/src/components/Members.tsx": `export const M = () => <MembersSheet open={true} />;`,
  "apps/web/src/components/Plain.tsx": `import { Button } from "@agenteschat/ui";\n<Button />`,
};

describe("coverage", () => {
  test("with no stories everything is uncovered", () => {
    expect(coverage(tree(base))).toEqual({
      kit: { covered: [], uncovered: ["Button", "Dialog", "DialogBody", "DialogFooter", "Group", "Menu"] },
      routes: { covered: [], uncovered: ["/", "/$org/c/$channel", "/settings"] },
      overlays: {
        covered: [],
        uncovered: [
          "apps/web/src/components/Members.tsx",
          "apps/web/src/components/Rename.tsx",
          "apps/web/src/components/Row.tsx",
        ],
      },
      webInDesktop: { covered: [], uncovered: [] },
      desktop: { covered: [], uncovered: [] },
    });
  });

  test("component, subcomponents and covers in the stories' metas", () => {
    const root = tree({
      ...base,
      "packages/ui/stories/Dialog.stories.tsx": `const meta = {
  title: "Kit/Overlays/Dialog",
  component: Dialog,
  subcomponents: { DialogBody, DialogFooter: DialogFooter },
} satisfies Meta<typeof Dialog>;`,
      "apps/web/stories/settings/Settings.stories.tsx": `const meta = {
  title: "Web/Settings/Settings",
  parameters: { layout: "fullscreen", covers: { route: "/settings", files: ["components/Rename.tsx", "apps/web/src/components/Members.tsx"] } },
};`,
    });
    const c = coverage(root);
    expect(c.kit.covered).toEqual(["Dialog", "DialogBody", "DialogFooter"]);
    expect(c.routes).toEqual({ covered: ["/settings"], uncovered: ["/", "/$org/c/$channel"] });
    expect(c.overlays.uncovered).toEqual(["apps/web/src/components/Row.tsx"]);
  });
});

test("a story's covers naming a route or a file that does not exist", () => {
  const root = tree({
    ...base,
    "apps/web/stories/Rename.stories.tsx": `const meta = {
  parameters: { covers: { route: "/settings/", files: ["components/Rename.tsx", "components/Gone.tsx"] } },
};`,
  });
  expect(unknownCovers(root)).toEqual(["route: /settings/", "file: apps/web/src/components/Gone.tsx"]);
  expect(unknownCovers(tree(base))).toEqual([]);
});

test("no story covers what does not exist", () => {
  expect(unknownCovers(join(import.meta.dir, "../.."))).toEqual([]);
});

/**
 * What has no story is what nobody looks at: no picture, no layout rule and no reviewer sees it. `uncovered.json` is what
 * had none when this began, and only shrinks: a new component, route, dialog or menu brings its story with it.
 */
test("every shared component, route, dialog and menu has a story, but for the ones that never had", () => {
  const now = coverage(join(import.meta.dir, "../.."));
  for (const group of ["kit", "routes", "overlays"] as const) {
    const without = now[group].uncovered;
    expect([group, "needs a story", without.filter((x) => !known[group].includes(x))]).toEqual([
      group,
      "needs a story",
      [],
    ]);
    expect([
      group,
      "has one now, drop it from uncovered.json",
      known[group].filter((x) => !without.includes(x)),
    ]).toEqual([group, "has one now, drop it from uncovered.json", []]);
  }
});

const DESKTOP = {
  "apps/desktop/src/host/types.ts": `export type WindowName = "popover" | "app";
export const WINDOW_NAMES: readonly WindowName[] = ["popover", "app"];
export const LAYER_SECTIONS: readonly LayerSection[] = ["overview", "server"];
export type LayerRoute =
  | { screen: "firstRun"; mode?: "add" | "owner" }
  /** A link: read it with \`takeLink()\`. */
  | { screen: "link" };

export type LayerMode = "hidden" | "full";`,
  "apps/desktop/src/dev/first-run-start.ts": `const STARTS: readonly FirstStart[] = [\n  "welcome",\n  "done",\n];`,
  "apps/desktop/src/windows/popover/state.ts": `export type HeadLine =
  | { kind: "needs"; count: number }
  | { kind: "allSet" };

export function headLine() {
  return { kind: "elsewhere" };
}`,
  "apps/desktop/src/control/local-server.ts": `export function coverHere(
  status: LocalServerStatus,
): "starting" | "failing" | null {
  return "starting";
}`,
  "apps/desktop/src/control/notch.ts": `export interface NotchState {
  kind: "idle" | "needs";
  work: NotchWork[];
}`,
  "apps/desktop/src/control/essentials.ts": `export const ESSENTIAL_IDS: readonly EssentialId[] = [\n  "screen",\n  "awake",\n];`,
  "apps/desktop/src/cover/stuck.ts": `export type CoverState = "loading" | "stuck";`,
};

test("the desktop app's windows and states, and what its stories name", () => {
  const root = tree({
    ...base,
    ...DESKTOP,
    "apps/desktop/stories/Popover.stories.tsx": `const meta = { parameters: { covers: ["window/popover"] } };
export const AllSet = desktopWindow("window=popover", { covers: ["popover/allSet", "popover/gone"] });`,
  });
  const c = coverage(root);
  expect(c.desktop.covered).toEqual(["popover/allSet", "window/popover"]);
  expect(c.desktop.uncovered).toEqual([
    "cover/failing",
    "cover/loading",
    "cover/starting",
    "cover/stuck",
    "essential/awake",
    "essential/screen",
    "first-run/done",
    "first-run/welcome",
    "layer/firstRun",
    "layer/link",
    "notch/idle",
    "notch/needs",
    "popover/needs",
    "settings/overview",
    "settings/server",
    "window/app",
    "window/cover",
    "window/report",
  ]);
  expect(unknownCovers(root)).toEqual(["desktop window: popover/gone"]);
});

test("the desktop's states as its code lists them today: every group finds its names", () => {
  const states = desktopStates(join(import.meta.dir, "../.."));
  for (const group of ["window", "layer", "settings", "first-run", "popover", "notch", "essential", "cover"])
    expect(states.filter((s) => s.startsWith(`${group}/`)).length).toBeGreaterThan(1);
  for (const known of [
    "window/notch",
    "layer/permissionAsk",
    "settings/server",
    "first-run/done",
    "popover/allSet",
    "notch/paused",
    "essential/backup",
    "cover/failing",
    "cover/stuck",
  ])
    expect(states).toContain(known);
});

test("every desktop story is fixed-size: its window is the same at any width, pictured once", () => {
  const dir = join(import.meta.dir, "../../apps/desktop/stories");
  const files = [...new Bun.Glob("*.stories.tsx").scanSync(dir)];
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    const meta = /const meta = \{([\s\S]*?)\} satisfies Meta/.exec(readFileSync(join(dir, file), "utf8"))?.[1] ?? "";
    expect({ file, fixed: /tags:\s*\[[^\]]*"fixed-size"/.test(meta) }).toEqual({ file, fixed: true });
  }
});

test("the web app's looks in the desktop app: covered by name, a name that does not exist refused", () => {
  const root = tree({
    ...base,
    "apps/web/src/lib/desktop.ts": "export const inDesktopApp = () => Boolean(window.__agentesDesktop);\n",
    "apps/web/src/components/Bar.tsx": "export function Bar() {\n  return inDesktopApp() && <header />;\n}\n",
    "apps/web/src/desktop.css": 'html[data-desktop="mac"] .bar { padding: 0; }\n',
    "apps/web/stories/desktop/Bar.stories.tsx": `const meta = {
  parameters: { covers: { desktop: ["components/Bar.tsx#Bar", "components/Gone.tsx#Gone"] } },
};`,
  });
  expect(coverage(root).webInDesktop).toEqual({
    covered: ["components/Bar.tsx#Bar"],
    uncovered: ["css/html[data-desktop=mac] .bar"],
  });
  expect(unknownCovers(root)).toEqual(["desktop: components/Gone.tsx#Gone"]);
});
