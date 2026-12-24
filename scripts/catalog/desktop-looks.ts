/**
 * Where the web app looks different inside the desktop app: each place its code asks whether it runs there, and each
 * rule of its desktop stylesheet. `coverage.ts` lists the ones no story shows.
 *
 * A place is `<file under apps/web/src>#<top-level declaration>` (the file alone for its top-level statements) that
 * calls an asker: an export of `lib/desktop.ts` that reads `window.__agentesDesktop`, or a function or hook (there or
 * elsewhere) that calls one (a component that calls one is itself the place). A rule is `css/<media condition>
 * <selector>` for each rule of `desktop.css` that draws, and `css/<file under apps/web/src> <media condition>
 * <selector>` for one elsewhere whose selector names `data-desktop`, `data-desktop-renderer` or `data-fullscreen`,
 * quotes dropped. Stories name what they show in `parameters.covers.desktop: [...]`.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const WEB = "apps/web/src";
const LIB = "lib/desktop.ts";
const CSS = "desktop.css";

/**
 * What a picture cannot show, by why. A name here that the code no longer has fails the test, so the list keeps up.
 */
export const UNSEEN: Record<string, string> = {
  "main.tsx":
    "the start: the early reads, error reports, the outbox; what it sets on the page the stories set the same way",
  "lib/app-icon.ts": "the browser tab's icon, outside the page",
  "realtime/context.tsx#RealtimeProvider": "the system's notifications while the window is away",
  "components/DesktopMenus.tsx#MenuBarActions": "the Dock's badge and the menu bar's actions, outside the page",
  "pages/OnboardingPage.tsx#OnboardingPage": "the workspaces it hands the menu bar's Go menu",
  "routes/index.tsx": "which page someone signed out goes to from the browser extension's link: both are pictured",
  "components/Connectors.tsx#ConnectorsSection": "where a connector's sign-in comes back",
  "components/ConnectFlow.tsx#ConnectStep": "where a connector's sign-in comes back",
  "components/MailConnect.tsx#OAuthStep": "where a mailbox's sign-in comes back",
  "components/GitHubAppPanel.tsx#GitHubAppPanel": "where GitHub's install comes back",
  "components/GitHubAppPanel.tsx#CreateServerAppDialog": "where GitHub's app creation comes back",
  "components/SignInMethods.tsx#SignInMethods": "where linking GitHub comes back",
  "components/ai/AddAccountFlow.tsx#AddAccountFlow": "which browser tab a provider's sign-in opens in",
  "components/ai/AddAccountFlow.tsx#OpenPage": "which browser tab a provider's sign-in opens in",
  "components/arrival/FeedbackDialog.tsx#FeedbackHost": "a right click on a link or a picture: the menu is pictured",
  "components/artifacts/ArtifactCard.tsx#AudioAttachment": "a right click on a link or a picture: the menu is pictured",
  "components/artifacts/ArtifactCard.tsx#Tile": "a right click on a link or a picture: the menu is pictured",
  "components/live/LiveHeader.tsx#LiveHeader": "a right click on a link or a picture: the menu is pictured",
  "pages/ChannelPage.tsx#TimelineMessage": "a right click on a link or a picture: the menu is pictured",
  "css/html[data-sight=hidden] *, html[data-sight=hidden] *::before, html[data-sight=hidden] *::after":
    "loops end out of sight, in a browser tab too: a still picture is the same",
  "css/html[data-sight=away]": "the frame rate of a light over words while another window has the focus",
  "css/:fullscreen": "an element in the browser engine's own full screen, which a story can't enter",
  "css/.titlebar-strip": "an empty strip that drags the window: nothing is drawn",
  "css/html:is([data-fullscreen], [data-desktop=linux], [data-system-bar]) .titlebar-strip, html[data-desktop=windows]:not([data-window-buttons]) .titlebar-strip":
    "the empty strip taken away: nothing is drawn either way",
  "css/(max-width: 760px) html[data-desktop=mac]:not([data-fullscreen]) .shell .sidebar":
    "a window narrower than 761 CSS px: the app's is 960 wide or more, so only zoomed in past 1.26, and the catalog pictures the app at 1280",
  "css/html[data-window-buttons]:not([data-system-bar], [data-fullscreen]) .reconnect-pill":
    "the live connection lost for two minutes before the pill shows: no story waits that long",
};

/** Properties that change nothing a picture shows: the pointer, selecting, dragging, scrolling past the end. */
const UNDRAWN = new Set(["cursor", "user-select", "-webkit-user-select", "-webkit-user-drag", "overscroll-behavior"]);

const read = (root: string, file: string) => readFileSync(join(root, WEB, file), "utf8");
/** A source without its comments, which may name an asker without calling it. A `//` after a colon is a URL's. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const IN_APP = /data-desktop|data-fullscreen/;
const sources = (root: string) =>
  [...new Bun.Glob("**/*.{ts,tsx}").scanSync(join(root, WEB))].filter((f) => !/\.(test|d)\.tsx?$/.test(f)).sort();

/**
 * A file's top-level functions, each with its text up to the next top-level declaration, and the rest of the file:
 * its top-level statements and values (a `const` that is no function belongs to the module's start, as in main.tsx).
 */
function declarations(source: string) {
  const starts = [
    ...source.matchAll(
      /^(export\s+)?(?:default\s+)?(?:(?:async\s+)?function\*?\s+(\w+)|(?:const|let)\s+(\w+)[^=\n]*=\s*(async\b|\(|\w+\s*=>|function\b|memo\(|forwardRef\()?)/gm,
    ),
  ];
  let top = source.slice(0, starts[0]?.index ?? source.length);
  const parts: { name: string; exported: boolean; body: string }[] = [];
  starts.forEach((m, i) => {
    const body = source.slice(m.index, starts[i + 1]?.index ?? source.length);
    if (m[2] || m[4]) parts.push({ name: (m[2] ?? m[3]) as string, exported: Boolean(m[1]), body });
    else top += body;
  });
  return { top, parts };
}

const calls = (text: string, names: Set<string>) =>
  [...text.matchAll(/(?<![.\w])(\w+)\s*\(/g)].some((m) => names.has(m[1] as string));

/** The places that ask whether the page is in the desktop app, sorted. */
export function desktopPlaces(root: string): string[] {
  if (!existsSync(join(root, WEB, LIB))) return [];
  const exported = new Set(
    declarations(code(read(root, LIB)))
      .parts.filter((d) => d.body.includes("__agentesDesktop"))
      .map((d) => d.name),
  );
  const files = sources(root).map((file) => ({
    file,
    local: new Set<string>(),
    ...declarations(code(read(root, file))),
  }));
  const asks = (text: string, local: Set<string>) => calls(text, exported) || calls(text, local);
  // Functions and hooks that ask pass it on to their callers (an exported one to every file, another to its own),
  // until none is new.
  for (let grew = true; grew; ) {
    grew = false;
    for (const { parts, local } of files)
      for (const d of parts) {
        const set = d.exported ? exported : local;
        if (/^[a-z]/.test(d.name) && !set.has(d.name) && asks(d.body, local)) {
          set.add(d.name);
          grew = true;
        }
      }
  }
  const places = new Set<string>();
  for (const { file, top, parts, local } of files) {
    // Its own functions are the askers, never a place.
    if (file === LIB) continue;
    if (asks(top, local)) places.add(file);
    // An asker itself is no place: its callers are.
    for (const d of parts)
      if (!(d.exported ? exported : local).has(d.name) || !/^[a-z]/.test(d.name))
        if (asks(d.body, local)) places.add(`${file}#${d.name}`);
  }
  return [...places].sort();
}

const tidy = (text: string) => text.replace(/["']/g, "").replace(/\s+/g, " ").trim();

/**
 * The rules that change what is drawn in the app: every one of `desktop.css`, and elsewhere those whose selector names
 * the app's attributes on `<html>`.
 */
export function desktopRules(root: string): string[] {
  if (!existsSync(join(root, WEB))) return [];
  const files = [...new Bun.Glob("**/*.css").scanSync(join(root, WEB))].sort();
  return [...new Set(files.flatMap((file) => rulesOf(read(root, file), file === CSS ? "" : `${file} `, file === CSS)))];
}

function rulesOf(source: string, prefix: string, all: boolean) {
  const css = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: string[] = [];
  const walk = (text: string, media: string) => {
    let at = 0;
    while (at < text.length) {
      const open = text.indexOf("{", at);
      if (open < 0) return;
      let depth = 1;
      let close = open + 1;
      for (; close < text.length && depth; close++) depth += text[close] === "{" ? 1 : text[close] === "}" ? -1 : 0;
      const prelude = tidy(text.slice(at, open));
      const body = text.slice(open + 1, close - 1);
      if (prelude.startsWith("@media")) walk(body, `${prelude.slice(6).trim()} `);
      else {
        const props = [...body.matchAll(/(?:^|;)\s*([-\w]+)\s*:/g)].map((m) => m[1] as string);
        if (props.some((p) => !UNDRAWN.has(p)) && (all || IN_APP.test(prelude)))
          rules.push(`css/${prefix}${media}${prelude}`);
      }
      at = close;
    }
  };
  walk(css, "");
  return rules;
}

/** Every place and rule: what a story can show, and what it can't (`UNSEEN`). */
export function desktopLooks(root: string) {
  const all = [...desktopPlaces(root), ...desktopRules(root)];
  return { seen: all.filter((x) => !(x in UNSEEN)), unseen: all.filter((x) => x in UNSEEN) };
}

/** What a story's `covers: { desktop: [...] }` names. */
export function desktopCovers(source: string): string[] {
  const names: string[] = [];
  for (const [, list] of source.matchAll(/\bdesktop:\s*\[\s*((?:(?:"[^"]*"|'[^']*'|`[^`]*`)\s*(?:,\s*)?)*)\]/g))
    for (const [, , name] of (list ?? "").matchAll(/(["'`])(.*?)\1/g)) names.push(name as string);
  return names;
}
