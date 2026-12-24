import { expect, test } from "bun:test";
import { join } from "node:path";
import { applyStyles, setupDom, styleOf } from "@agenteschat/ui/testing";
import { appCss } from "./app-css";
import { atRule, declarations, rules, topLevel } from "./built-css";
import { cssText, files } from "./ratchet";

setupDom();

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

/** What is fixed to the window and may lie under its buttons, and why. */
const UNDER_THE_BUTTONS = new Set([
  ".ac-winbtns", // the buttons themselves
  ".titlebar-strip", // what drags the window
  ".reconnect-pill", // in the title bar's middle, between the two sides' buttons
  ".sky-boot", // the start's picture, nothing to press
  ".ac-tip", // its place is set in script
  ".call-mini--window", // a window of its own, which the call fills
  ".wb-ghost", // follow the pointer in a drag
  ".issue-ghost",
  ".lodi-cursor", // let every press through
  ".wiki-dropzone",
  ".drive-dropzone",
]);
/** A selector's last compound's classes, what `:not(…)` and the like name left out. */
const own = (selector: string) =>
  selector
    .replace(/:[\w-]+\((?:[^()]|\([^()]*\))*\)/g, "")
    .split(/[\s>+~]/)
    .at(-1)
    ?.match(/\.[\w-]+/g) ?? [];
/** A pseudo-element of a fixed box is laid out in that box, not in the window. */
const isBox = (selector: string) => !/:(before|after)$/.test(selector);

test("whatever is fixed to the window starts under the window's buttons and never reaches behind them", () => {
  const all = [...files("packages/ui/src/styles/*.css"), ...files("apps/web/src/**/*.css")].flatMap((file) =>
    rules(cssText(file)).map((r) => ({ file, ...r })),
  );
  const fixed = new Set(
    all
      .filter((r) => r.declarations.some(([p, v]) => p === "position" && v === "fixed"))
      .flatMap((r) => r.selectors.filter(isBox).flatMap(own))
      // States and scrims: a state is some other class's, and a scrim is there to cover the whole window.
      .filter((c) => !c.startsWith(".is-") && !c.endsWith("__scrim")),
  );
  for (const c of [".ac-dialog", ".ac-details", ".thread-panel"]) expect(fixed).toContain(c);
  // The shell's own top (the app's bar), the bar's height and the island's top hold the same room.
  const clear = /--(window-top|shell-top|ni-top|titlebar-h)\b/;
  const pads = (r: { declarations: (readonly [string, string])[] }) =>
    r.declarations.some(([p, v]) => /^padding(-top)?$/.test(p) && clear.test(v));
  /** Another rule leaves the room inside the same box, in one of its states (`:not(.is-full)`) or of the window's. */
  const padded = (selector: string) =>
    all.some((r) => pads(r) && r.selectors.some((s) => s.startsWith(`${selector}:`) || s.endsWith(` ${selector}`)));
  const behind = all.flatMap((r) => {
    const { file, selectors, declarations } = r;
    const said = (property: string) => declarations.findLast(([p]) => p === property)?.[1];
    if ((said("position") ?? "fixed") !== "fixed" || pads(r)) return [];
    return selectors
      .filter(
        (s) =>
          isBox(s) &&
          own(s).some((c) => fixed.has(c.replace(/--.*/, ""))) &&
          !own(s).some((c) => UNDER_THE_BUTTONS.has(c)),
      )
      .filter((s) => !padded(s))
      .flatMap((s) =>
        declarations
          .filter(([p, v]) => {
            if (clear.test(v)) return false;
            // Hung from the window's top, or centred on the whole window's middle.
            if (/^(top|inset|inset-block|inset-block-start)$/.test(p)) return /^(0|\d+px|50%|var|calc|max)/.test(v);
            // As tall as the window. A box hung lower down (`12vh`) counts from there, and the kit's cap holds a height
            // that doesn't lift it.
            return (
              /^(calc\()?100d?vh/.test(v) &&
              !/^\d+vh$/.test(said("top") ?? "") &&
              (p === "max-height" || (p === "height" && said("max-height") === "none"))
            );
          })
          .map(([p, v]) => `${file}: ${s} { ${p}: ${v} }`),
      );
  });
  expect(behind).toEqual([]);
});

test("the app's bar moves the floating panels down by its own height", async () => {
  const unstyle = applyStyles(await appCss("desktop.css", "components/threads/threads.css"));
  const panel = document.createElement("aside");
  panel.className = "thread-panel";
  document.body.append(panel);
  const bar = () => styleOf(document.documentElement, "--titlebar-h");
  expect(bar()).toContain("48px");
  expect(styleOf(panel, "top")).not.toContain(bar());
  document.documentElement.dataset.desktop = "mac";
  expect(styleOf(panel, "top")).toContain(bar());
  delete document.documentElement.dataset.desktop;
  panel.remove();
  unstyle();
});

test("sign-in: the logo, the language and the column start under a Mac window's buttons, never under its drag strip", async () => {
  const auth = await web("components/auth.css");
  const css = topLevel(auth);
  const phone = atRule(auth, "@media (max-width: 640px)");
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
