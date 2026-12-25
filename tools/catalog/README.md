# The catalog

Every part of the kit, every screen of the web app and every window of the desktop app, in each of its states, as a
story: one place to see the interface.

It is a Storybook (React and Vite). It is not a workspace of the monorepo: it has its own `bun.lock`, so the app's
install and build never pay for it.

## Where things are

| What | Where |
| --- | --- |
| Storybook's settings | `tools/catalog/.storybook` |
| Kit stories | `packages/ui/stories/<Component>.stories.tsx`, title `Kit/<Group>/<Name>` |
| Screen stories | `apps/web/stories/<area>/<Screen>.stories.tsx`, title `Web/<Area>/<Screen>` |
| Email stories | `apps/web/stories/emails/<Area>.stories.tsx`, title `Email/<Area>`, rendered by `scripts/catalog/emails.ts` |
| The web app inside the desktop app | `apps/web/stories/desktop/<Screen>.stories.tsx`, title `Desktop/Web app/<Screen>` |
| Desktop window stories | `apps/desktop/stories/<Window>.stories.tsx`, title `Desktop/<Window>` |
| The harness screens mount in | `apps/web/stories/app.tsx` (`screen()`), `apps/web/stories/english.ts` |
| Picture, compare, coverage | `scripts/catalog/*.ts` (each file starts with its usage) |

Stories live outside `src/`, so no app build, test or boundary check sees them.

## Commands

```
bun install && (cd tools/catalog && bun install)   # once
bun run catalog:dev                                # the catalog in a browser, live
bun run catalog:build                              # the static site, into tools/catalog/dist
(cd tools/catalog && bun run typecheck:stories)    # what CI runs first
bun run check:catalog                              # what has no story yet, into catalog-out/coverage.json
bun run catalog:capture --site tools/catalog/dist --out catalog-out/head       # a picture of every story
bun run catalog:compare --head catalog-out/head/manifest.json --base catalog-out/base/manifest.json --out catalog-out/result
```

On every pull request that touches the kit, the web app, the phone app, the desktop app, the tokens, the translations,
the catalog or a dependency, CI's catalog job type-checks the stories, builds the catalog, checks that every story file is
in its index and runs the picture scripts' tests. You never need to build it to open a pull request.

## A kit story

```tsx
import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { Button } from "../src/components/Button";

const meta = {
  title: "Kit/Actions/Button",
  component: Button,
  args: { children: "Save changes", onClick: fn() },
} satisfies Meta<typeof Button>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Primary: Story = {};
export const Loading: Story = { args: { loading: true } };
```

- One story per state: the picture is the state. No `useState`. A controlled part gets a fixed `value` and `fn()`.
- Required props go in `meta.args`. Import the part by its relative path, never from `@agenteschat/ui`.
- A part with sub-parts names them in `subcomponents`: that is how coverage knows they have a story.
- Something that opens (a select, a menu, a hint): open it by its prop, or in `play`, and end `play` on a `findBy…`,
  so the picture is taken once it is open. Portals are queried from `document.body`.
- A part that takes its size from its parent gets a parent with the size the app gives it. With none it is 0 px tall
  and its picture is blank.
- Made-up names only, a fixed clock, no network. Art drawn on a canvas is seeded: the same face every time.
- Words that can run long: tag the story `long-text` and it is also pictured in German on a phone.
- A screen that changes between phone and desktop: tag the story `mid-width` and it is also pictured in light at 768
  and 1024 wide.
- Hover, keyboard focus or press: one story per look, with `parameters.pseudo` naming the elements, such as
  `{ hover: ["#save"], focusVisible: ["#cancel"], active: ["#send"] }` (the addon `storybook-addon-pseudo-states`). It
  copies each `:hover`, `:focus-visible`, `:active` rule into a class it puts on those elements, so the look is the
  stylesheet's, not the browser's own focus ring. `true` in place of a list forces the state on everything in the
  story, except under a rule that starts at `html` or `body`. A story without the parameter never loads the addon.
  A look that hides something until hover, written as `:not(:hover)` or `:not(:focus-within)`, cannot be forced: the
  addon keeps the original rule beside its copy, and with no real pointer that rule still matches and still hides it.
- A state that draws nothing on purpose (a closed palette, an empty list): tag the story `renders-nothing`.

## A screen story

```tsx
import type { Meta, StoryObj } from "@storybook/react-vite";
import { ENG_ID, ORG_ID, screen } from "../app";

const meta = {
  title: "Web/Chat/Channel",
  parameters: { covers: { route: "/org/$orgId/c/$channelId", files: ["pages/ChannelPage.tsx"] } },
} satisfies Meta;
export default meta;

export const Messages: StoryObj = screen(`/org/${ORG_ID}/c/${ENG_ID}`);
```

`screen(path, { state, prepare, play, locale, notice })` mounts the real router at `path` on the tests' fake server
(`apps/web/test/fake-api.ts`), signed in as the made-up workspace's owner, with a fresh fake server for every story
and the browser's local and session storage cleared (Storybook's own keys stay). The clock is frozen and randomness is
seeded, so the same story gives the same picture.

- `state` changes the fake workspace before the app starts (an empty channel, a member without a permission, a failed
  run). `prepare` talks to the fake server once it exists. `play` runs once the app has settled: click to open a
  dialog or a menu, and end on a `findBy…`. The harness waits for the app to settle again after it.
- The fake workspace's sample text is Portuguese. `english.ts` holds its English, applied by the harness to the seeded
  state and to every answer of the fake server. Sample text you add goes there too, never as Portuguese in a picture.
- `covers` names the route (as in `apps/web/src/routeTree.gen.ts`) and the files whose dialogs, menus and sheets the
  story really opens. Coverage reads it, and fails on a route or a file that does not exist.
- A story that lands on the app's crash or not-found screen fails, unless it is the story of that screen
  (`notice: true`).
- LOOK at the story before you call it done: the screen and the state its name says, in English, nothing blank.
  A story that renders the wrong thing is as broken as one that throws.

New sample data goes into a new story. An existing story's data changes only when that story is what the change is
about: one more file in the fake Drive changes every story the Drive is in.

## Emails

Every email the server sends is a story too, titled `Email/<Area>/<Kind>` (`apps/web/stories/emails`). The email code
is server code, so the catalog never imports it: `scripts/catalog/emails.ts` renders every email with it, in every
language, into `tools/catalog/emails/<locale>/<id>.html` (`catalog:build` and `catalog:dev` run it first), and each
story loads its file into a frame, at the story's width. The emails' pictures and font are the server's own
(`apps/web/public/email/`), which the catalog serves too: nothing loads from the network.

```ts
// scripts/catalog/emails.ts: the made-up data
"budget-exhausted": { kind: "budget", level: "exhausted", agentName: "Atlas", orgName: "Acme", percent: 100, url },

// apps/web/stories/emails/Workspace.stories.tsx: its story
export const BudgetExhausted = email("budget-exhausted");
```

- A new kind of email needs both: `scripts/catalog/emails.test.ts` fails on a kind the server can send (each kind has
  a sample in `packages/engine/test/email-samples.ts`) with no email here, and on an email with no story.
- One story per kind, plus one for each state that changes the layout (many items, a long name, no inviter).
- `typecheck:stories` type-checks the made-up data too (`scripts/catalog/tsconfig.emails.json`), so a field the
  server renames or makes required fails there instead of drawing an email the server cannot send.
- Every email story is tagged `long-text`, so its German picture is taken at 390.
- Dark: the frame gets `color-scheme: dark`, which a frame's document reads as `prefers-color-scheme: dark`, the
  design the emails declare for mail apps that honour it (Apple Mail, Outlook.com through its own hooks). The Gmail
  apps darken the light design themselves instead, which no picture here shows. A feedback email has no dark design.

## The web app inside the desktop app

The desktop app's main window loads the web app, which draws differently there: its own title bar with room for a
Mac's window buttons (`apps/web/src/desktop.css`), This Mac, a right click's menu, sign-in through the browser. The
option `desktop` of `screen()` opens a story as that window does (`apps/web/stories/desktop.ts`): it sets
`window.__agentesDesktop` as `main_window.rs` does, `data-desktop`, `data-desktop-renderer` and `data-fullscreen` on
`<html>` as `main.tsx` and the app do, the user agent as each system's web view says it, and answers the app's
`this_mac` command with what the story gives. With `status: { local: true }` (the server the app runs on this
computer) the fake server is a self-hosted one.

```tsx
export const ServerHere: StoryObj = screen("/login", { desktop: { status: { local: true } } });
export const Windows: StoryObj = screen(path, { desktop: { platform: "windows" } });
```

These stories are in `apps/web/stories/desktop/`, titled `Desktop/Web app/<Screen>`, named by what differs and tagged
`fixed-size`: the app's window is 960 wide or more with a mouse, so they are pictured at 1280 only. Their
`covers.desktop` names what they show, from what `scripts/catalog/desktop-looks.ts` lists: each place in
`apps/web/src` that asks whether it is in the app (`<file>#<function>`), each rule of `desktop.css` that draws
(`css/<media condition> <selector>`, quotes dropped), and each rule of another stylesheet whose selector names the
app's attributes on `<html>` (`css/<file> <media condition> <selector>`). Coverage prints the ones no story shows. What no picture can show
(where a sign-in comes back, the Dock's badge) is in its `UNSEEN` list with the reason.

## A desktop window story

The desktop app (`apps/desktop`) draws its own windows with web code: the tray popover, the notch, the main window's
app layer (the first run, Settings › This computer, the sheets), the cover over the site while it loads, and the
report panel. Their stories draw them with the app's own code, styles and fonts, on the fake host the app uses in a
browser (`apps/desktop/src/host/fake.ts`): no Tauri, no runner, no network.

```tsx
import type { Meta, StoryObj } from "@storybook/react-vite";
import { desktopWindow } from "./window";

const meta = {
  title: "Desktop/Popover",
  tags: ["fixed-size"],
  parameters: { layout: "fullscreen", covers: ["window/popover"] },
} satisfies Meta;
export default meta;

export const Paused: StoryObj = desktopWindow("window=popover&scenario=selfhost&mac=ready&requests=0&paused=1", {
  covers: ["popover/paused"],
});
```

- A story is a design address: the one `bun run dev` takes in a browser (`?window=popover&scenario=here&phase=failing`),
  every option listed in `src/host/fake.ts`, `src/dev/DevFrame.tsx` and `src/dev/first-run-start.ts`.
  `desktopWindow(address)` (`apps/desktop/stories/window.tsx`) draws that window at its real size (the popover 424
  wide, the notch's island alone, the main window 1240 × 800 with a stand-in of the site behind its sheets), waits
  until nothing on it has changed for a moment, and holds it still. `routeAt(route)` writes an app layer route into
  the address. `cover(address)` (`cover.tsx`) runs the cover's own page and script in a 1240 × 800 box, answered by
  `src/dev/fake-cover.ts`, and waits until the cover says something (`data-showing` on its root).
- What an address has no word for: `answers` (what a path answers past the catalog's own address: a release at
  `/api/desktop/latest`, a server's `/api/instance`), `setup(host)` (the fake host before the window draws: a runner's
  iPhone setup, a download held halfway) and `play` (a click, a word typed, `scrollToEnd()` for what a section shows
  below the fold). Each story puts back what it replaced on the page (`fetch`, `Math.random`, `performance.now`).
- Every desktop story is tagged `fixed-size` (a test reads each file's meta): a window of its own size gives the same
  picture at any width, so it is pictured at 1280 only, light and dark, and in German at 1280 when it is also
  `long-text`. A story that draws the same in both themes (the cover's own sky, the notch's black island) is also
  tagged `one-theme`, and pictured light only. The dark pictures set the system's dark mode too, which the cover's
  report panel follows.
- `covers: [...]` names what the story shows: `window/<name>`, `layer/<screen>`, `settings/<section>`,
  `first-run/<state>`, `popover/<head line>`, `notch/<state>`, `essential/<id>` (one of this computer's essentials
  shown off), `cover/<state>`. Coverage lists every one the desktop's code has (`desktopStates` in
  `scripts/catalog/coverage.ts`, from the typed names it lists there) and fails on a name that does not exist. A
  state with no such name (an error a sheet shows, a menu open) has a story all the same, but nothing counts it.
- The fake host's sample data is the app's: the workspaces Acme and Horizonte, their agents, Ana Souza's Mac.
- The catalog's preview loads the web app's base sheet for every story. Its layer wraps long words anywhere in headings
  and paragraphs, which the desktop app doesn't: `apps/desktop/stories/story.css` puts that back for the desktop's
  windows.

## Pictures

A person can picture two builds of the catalog and compare them, to see what a change moved. Build each one
(`catalog:build`), capture it into a folder of its own, then compare the two manifests. `--only 'Web/Settings/**'` narrows
a capture to a glob over titles.

`scripts/catalog/capture.ts` opens every story in Chrome (`CHROME_BIN`, or one found on the machine) in four modes:
light and dark, 1280 wide and 390 wide (plus German at 390 for `long-text`, light at 768 and 1024 for `mid-width`). A
`fixed-size` story is pictured at 1280 only (plus German at 1280) and gets no middle widths. Each is pictured twice. Two
equal pictures give the story's hash for that mode. Two that still differ after one retry mark it `unstable`. A story
that throws is `broken`. A picture of one flat colour is `blank`. None of these fails the run. A story that throws,
shows the error screen or does not finish rendering in time is opened once more, as a wait in a `play` function can run
out on a busy machine: it is `broken` only when that second try fails too, with the first try's error. One pictured on
the second try is listed in `second-tries.txt`. A run spends at most 25 second tries.

A picture on a plain page is trimmed to what is drawn, with 24 px of page around it. A story that shows a whole
window marks any element with `data-whole-window` and is pictured as the window shows it.

A picture has no see-through pixel. On Linux, headless Chrome leaves some undrawn on screens whose main column scrolls:
just outside the work sheet's right-hand rounded corners, which a desktop browser draws. They take the colour the page
has there (`overPage` in `capture.ts`).

`scripts/catalog/compare.ts` compares the two manifests by hash and writes what changed, was added, was removed, is
unstable, broken or blank into `summary.md` and `diff.json`. Take both captures on one machine: with another Chrome or
other fonts nothing is comparable, and every picture counts as added.

### An unstable picture's two takes

Some stories draw another look on each load. A second take on a slowed CPU tells them from a real change: capture the
changed stories again with `--ids <file of story ids> --slow 4 --first catalog-out/head/manifest.json --retakes 2`, and
give that manifest to `catalog:compare` as `--again`. A picture then counts as changed only when the second take repeats
the first, and is unstable when two takes of it still differ. Both takes are kept in the capture's `pictures/takes/`, as
`<story id>.<mode>.1.png` and `.2.png`, the earlier first.
The manifest records where they differ (`differs`: the box around the differing pixels, in the picture's own pixels
from its top left, and how many differ), and the summary's "Unstable" list says it:

```
- Web/Shell/Sidebar/Member (dark-1280): differs from one take to the next: 16 pixels differ, in 4×4 at 243,8
```

Open the two files of that story and mode side by side at that box: what differs there is what the story does not
hold still. What it has been so far:

- A 4×4 box in a sky (a star, a cloud's edge): the sky draws it from `performance.now()`. A screen's picture is held at
  one instant (`holdStill` in `apps/web/stories/app.tsx`, which also asks every sky to draw again there): a sky that
  ignores that redraw keeps an older frame.
- The whole page a few pixels up or down: a smooth scroll still under way. Under reduced motion, which the capture
  asks for, a scroll goes at once (`scrollMotion()` from `@agenteschat/ui`).
- Another state altogether (a drawer open in one take, closed in the other): the story's `play` looked for something
  before the page had drawn it. Wait for it with a `find…` query, never with a pause.
- One to a few pixels a level or two apart on a rounded corner or an icon's edge: the renderer's anti-aliasing. The
  capture's Chrome runs with switches that make it raster every frame the same way (`launch` in
  `scripts/geometry/check.ts`).

## When a change breaks a story

A story that stops half-way is a screen nobody measures or sees, so CI fails on it (`NOT MEASURED`) even when nothing
in the app is wrong. The usual causes, in order:

- A button's words changed and a story, a test or `scripts/geometry/shifts.ts` still looks for the old ones. Before
  renaming one, `git grep` its old words in all three languages the tests use (`en`, `pt-BR`, `de`).
- A part of a screen moved behind a tab, a fold or a ⋯ at 390. The story opens it the way a person does.
- A story waits for a request that the fake server answers on the next tick only on a fast machine. Wait for what the
  person sees (`findByRole`), never for a number of ticks.

Look at the picture at 320, 390 and 1280 after the check passes: the rules know the faults somebody wrote down, and a
fault found by eye becomes a rule (`scripts/geometry/rules.js`, with an offender and a sound twin in `fixture.html`).

## Coverage

`scripts/catalog/coverage.ts` lists what exists in code with no story: kit components, the web app's routes, its
files that open a dialog, a menu, a popover or a sheet, its looks inside the desktop app, and the desktop app's own
windows and their states. `bun run check:catalog` prints the five counts, and fails on a story whose `covers` names a
route, a file or a state that does not exist.
