import { expect, test } from "bun:test";
import { join } from "node:path";
import { atRule, declarations, topLevel } from "./built-css";

const SRC = join(import.meta.dir, "../src");
const KIT = join(import.meta.dir, "../../../packages/ui/src/styles");
const text = (file: string) => Bun.file(file).text();
const web = async (file: string) => text(join(SRC, file));
const kit = async (file: string) => text(join(KIT, file));
const value = (css: string, selector: string, property: string) =>
  declarations(css, selector)
    .filter(([p]) => p === property)
    .map(([, v]) => v);

test("one token for the room the Mac app's window buttons take: 0 in a browser, the title bar's under them", async () => {
  expect(value(topLevel(await kit("layers.css")), ":root", "--window-top")).toEqual(["0px"]);
  const desktop = topLevel(await web("desktop.css"));
  expect(value(desktop, 'html[data-desktop="mac"]:not([data-fullscreen], :fullscreen)', "--window-top")).toEqual([
    "var(--titlebar-h)",
  ]);
  // Full screen hides the buttons: the element the engine put there has the whole screen.
  expect(value(desktop, ":fullscreen", "--window-top")).toEqual(["0px"]);
});

test("a dialog and a details dialog centre in the room under the buttons and never reach behind them", async () => {
  const css = topLevel(await kit("components.css"));
  for (const selector of [".ac-dialog", ".ac-details"]) {
    expect(value(css, selector, "top")).toEqual(["calc(50% + var(--window-top) / 2)"]);
    expect(value(css, selector, "max-height")).toEqual([
      "calc(100vh - 48px - var(--window-top))",
      "calc(100dvh - 48px - var(--window-top))",
    ]);
  }
  expect(value(css, ".ac-details--fill", "height")).toEqual([
    "calc(100vh - 48px - var(--window-top))",
    "calc(100dvh - 48px - var(--window-top))",
  ]);
  // A window narrow enough for the phone's sheets (zoomed in with ⌘+): their heads start under the buttons too.
  const phone = atRule(await kit("components.css"), "@media (max-width: 640px)");
  expect(value(phone, ".ac-details", "padding-top")).toEqual([
    "calc(env(safe-area-inset-top, 0px) + var(--window-top))",
  ]);
  expect(value(phone, ".ac-dialog", "max-height").at(-1)).toBe(
    "calc(100dvh - 12px - env(safe-area-inset-top, 0px) - var(--window-top))",
  );
});

test("the file viewer near the window's edges starts under the buttons, not with its head behind them", async () => {
  const wide = atRule(await web("layout.css"), "@media (min-width: 641px)");
  expect(value(wide, ".ac-details.artifact-sheet--image", "height")).toEqual([
    "calc(100vh - 32px - var(--window-top))",
    "calc(100dvh - 32px - var(--window-top))",
  ]);
});

test("every overlay that reaches the window's top starts under the buttons", async () => {
  const at = async (file: string, selector: string, property: string, media?: string) => {
    const css = await web(file);
    return value(media ? atRule(css, media) : topLevel(css), selector, property);
  };
  expect(await at("components/browser/browser.css", ".brw-ac.is-full", "inset")).toEqual(["var(--window-top) 0 0"]);
  // The computer's full screen too: the app's window under its title bar, never the display (ADR 0058 §19).
  expect(await at("components/computer/computer.css", ".ac-dialog.cmp-dialog.is-full", "inset")).toEqual([
    "var(--window-top) 0 0",
  ]);
  expect(await at("components/code/code.css", ".code-sstage.is-full", "inset")).toEqual(["var(--window-top) 0 0"]);
  expect(await at("components/live/slides/slides.css", ".sl-present", "inset")).toEqual(["var(--window-top) 0 0"]);
  expect(await at("components/members/members.css", ".members-sheet", "top")).toEqual(["var(--window-top)"]);
  expect(await at("components/threads/threads.css", ".thread-panel", "top")).toEqual([
    "calc(var(--shell-top, 0px) + var(--sheet-top))",
  ]);
  expect(await at("components/threads/threads.css", ".thread-panel", "inset", "@media (max-width: 860px)")).toEqual([
    "var(--window-top) 0 0",
  ]);
  expect(await at("pages/wiki.css", ".wiki-nav", "top", "@media (max-width: 900px)")).toEqual(["var(--window-top)"]);
  expect(await at("components/channel-header.css", ".search-sheet", "inset", "@media (max-width: 760px)")).toEqual([
    "var(--window-top) 0 0",
  ]);
});

test("sign-in: the logo, the language and the column start under a Mac window's buttons, never under its drag strip", async () => {
  const auth = await web("components/auth.css");
  const css = topLevel(auth);
  const phone = atRule(auth, "@media (max-width: 560px)");
  // One line for both: when only the logo moved under the buttons, the strip over the window's top took the
  // language select's clicks.
  expect(value(css, ".auth__lang", "top")).toEqual(value(css, ".auth__logo", "top"));
  const tops = [
    ...value(css, ".auth__logo", "top"),
    ...value(css, ".auth", "padding"),
    ...value(phone, ".auth", "padding-top"),
    ...value(css, ".auth--host", "padding-top"),
  ];
  expect(tops).toHaveLength(4);
  for (const top of tops) expect(top).toContain("--window-top");
  // The token is 0 on Windows, Linux and in full screen: nothing in the app's sheet moves the logo alone.
  expect(declarations(topLevel(await web("desktop.css")), "html[data-desktop] .auth__logo")).toEqual([]);
});

test("in the app, the sidebar's workspace header and the work's sheet start on one line under the title bar", async () => {
  const wide = atRule(await web("desktop.css"), "@media (min-width: 761px)");
  const top = (selector: string) => value(wide, selector, "padding-top");
  expect(value(wide, "html[data-desktop]", "--sheet-top")).toEqual(["0px"]);
  // The same on every system: Windows and Linux draw the app's bar too, under their own.
  expect(top("html[data-desktop] .shell .sidebar")).toEqual(["0"]);
  expect(top("html[data-desktop] .shell .sidebar :is(.sidebar__col, .sidebar__main)")).toEqual(["0"]);
});

test("the sheet and every panel beside it or over it start on one top line, in a browser and under the app's bar", async () => {
  const layout = topLevel(await web("layout.css"));
  expect(value(layout, ":root", "--sheet-top")).toEqual(["8px"]);
  expect(value(layout, ".shell__work", "padding")).toEqual(["var(--sheet-top) 8px 8px 0"]);
  // A file's docked conversation and its size handle, hung from the work area.
  expect(value(topLevel(await web("components/live/live.css")), ".thread-panel.lf-talk", "top")).toEqual([
    "var(--sheet-top)",
  ]);
  expect(value(topLevel(await web("components/live/talk-grip.css")), ".lf-talk-grip", "top")).toEqual([
    "var(--sheet-top)",
  ]);
  // A floating panel is fixed to the window: the shell's own top (the app's bar, on every system) comes first.
  const threads = topLevel(await web("components/threads/threads.css"));
  expect(value(threads, ".thread-panel", "top")).toEqual(["calc(var(--shell-top, 0px) + var(--sheet-top))"]);
  for (const edge of ["right", "bottom"]) expect(value(threads, ".thread-panel", edge)).toEqual(["var(--space-2)"]);
  expect(value(topLevel(await web("desktop.css")), "html[data-desktop]", "--shell-top")).toEqual(["var(--titlebar-h)"]);
});

test("in the app, the sidebar's sky runs on from the bar's with no seam under the window's buttons", async () => {
  const desktop = await web("desktop.css");
  const wide = atRule(desktop, "@media (min-width: 761px)");
  const layout = topLevel(await web("layout.css"));
  const side = "html[data-desktop] .shell .workspace-sky--side";
  // It starts where the bar's ends and fades out past the workspace's name.
  expect(value(wide, side, "top")).toEqual(["0"]);
  expect(value(wide, `${side}>.ac-sky`, "mask-image")).toEqual(["linear-gradient(to bottom, #000, transparent)"]);
  // A team's sidebar: over the tool column too, as wide as the bar's, and the column has no hairline.
  const [width = ""] = value(layout, ".sidebar__col", "width");
  const [offset] = value(layout, ".workspace-sky--side", "left");
  expect(width).toBeTruthy();
  expect(offset).toBeTruthy();
  expect(value(wide, 'html[data-desktop] .shell .sidebar[data-layout="column"] .workspace-sky--side', "left")).toEqual([
    `calc(${offset} - ${width})`,
  ]);
  const rail = '.titlebar[data-layout="column"] .workspace-sky--bar.workspace-sky--rail';
  expect(value(topLevel(desktop), rail, "width").at(-1)).toContain(width);
  const col = 'html[data-desktop] .shell .sidebar[data-layout="column"]>.sidebar__col';
  expect(value(wide, col, "border-right")).toEqual(["0"]);
  expect(value(wide, col, "z-index")).toEqual(["2"]);
  // The web keeps its sidebar as it was.
  expect(value(layout, ".sidebar__col", "border-right")).toEqual(["1px solid var(--line)"]);
});
