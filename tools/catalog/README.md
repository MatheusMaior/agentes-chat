# The catalog

Every part of the kit, every screen of the web app and every window of the desktop app, in each of its states, as a
story: one place to see the interface, and the pictures CI takes of main and of a pull request that asks for them.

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
| The stories' sample data, as one list | `SAMPLE_DATA` in `scripts/catalog/sample-data.ts` |
| Picture, compare, coverage, seal, report | `scripts/catalog/*.ts` (each file starts with its usage) |
| Web and phone twins | `scripts/catalog/parity.ts`, `scripts/catalog/twins.json` |
| CI | `.github/workflows/catalog.yml` |

Stories live outside `src/`, so no app build, test or boundary check sees them.

## Commands

```
bun install && (cd tools/catalog && bun install)   # once
bun run catalog:dev                                # the catalog in a browser, live
bun run catalog:build                              # the static site, into tools/catalog/dist
(cd tools/catalog && bun run typecheck:stories)    # what CI runs first
bun run check:catalog                              # what has no story yet, into catalog-out/coverage.json
```

On every pull request that touches the kit, the web app, the phone app, the desktop app, the tokens, the translations,
the catalog or a dependency, CI's check job type-checks the stories, builds the catalog, checks that every story file is
in its index and runs the picture scripts' tests. You never need to build it to open a pull request.

Pictures are taken of every commit on main. A pull request is pictured, web and phone, only while it has the label
`pictures`: `gh pr edit <number> --add-label pictures` starts both runs, and every push after it pictures again. Remove
the label when you are done looking. A pull request without it runs neither workflow's jobs.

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
- LOOK at the picture before you call a story done: the screen and the state its name says, in English, nothing blank.
  A story that renders the wrong thing is as broken as one that throws.

To picture one area while you write its stories, start the workflow by hand with a glob over titles:

```
gh workflow run catalog.yml --ref <your branch> -f only='Web/Settings/**'
```

## Sample data

New sample data goes into a new story. An existing story's data changes only when that story is what the change is
about: one more file in the fake Drive changes every picture the Drive is in, so CI pictures all of them again, and
where the app changed there too, the picture before is no longer main's own.

Sample data is what only stories and tests read: the stories themselves, the fake workspace and its server, the emails'
made-up values. `SAMPLE_DATA` in `scripts/catalog/sample-data.ts` lists the files. A file the app reads, itself or
through another file, is the app's: `scripts/catalog/sample-data.test.ts`, run by the Screenshots workflow, fails when
one is on the list.

When a pull request changes sample data, leaves that list alone and pictures changed, the picture jobs take the changed
stories again with the sample data swapped: main's app with the pull request's sample data, then the pull request's
app with main's. For each picture that changed:

- **Both apps draw both contents alike.** Only the content is new. The picture does not count as changed: the summary
  says how many stories there are ("12 stories only show new sample content") and lists them.
- **Main's app draws the new content differently.** The app changed. That picture becomes the `before`, so both sides
  hold the new content and only what the app changed differs.
- **Main's app draws the new content alike, the pull request's app draws main's differently.** The app changed, and the
  new content does not show it (the app now breaks long file names, and the new content's names are all short, say).
  The pull request's app with main's content becomes the `after`, so both sides hold main's content.
- **The swap can't tell.** Main's app breaks on the new content, its catalog does not build (it lacks a part the
  stories import), the pull request's app breaks on main's content, or a take is missing. The picture is compared with
  main's own, as any other.

The summary says in how many stories each of the last three happened. For a picture that changed, the pull request's
app with main's stories is what an edit of the sample data can't get around: a story can draw anything, its own copy of
a button included, and main's story still draws the app's. A story whose picture did not change is not taken with the
sample data swapped, so a story that draws its own copy of the old button still hides a change of the app, as it does
when no sample data changed.

The takes add about a minute to a picture job with a few changed stories, and up to about seven minutes near the 375
changed pictures past which a quarter is not pictured again. At most they add about nine: each take stops after four
minutes and leaves the comparison as it was. The four jobs run side by side, so that is how much later the pictures'
result comes, not "CI result". Nothing is added when no sample data or no existing story changed, or when the pull
request changes the list.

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

## The pictures

`scripts/catalog/capture.ts` opens every story in a pinned Chrome in four modes: light and dark, 1280 wide and 390
wide (plus German at 390 for `long-text`, light at 768 and 1024 for `mid-width`). A `fixed-size` story is pictured at
1280 only (plus German at 1280) and gets no middle widths. Each is pictured twice. Two equal pictures give the story's
hash for that mode. Two that still differ after one retry mark it `unstable`. A story that throws is `broken`. A
picture of one flat colour is `blank`. None of these fails the run on its own: the run's summary lists them. A story
that throws, shows the error screen or does not finish rendering in time is opened once more, as a wait in a `play` function can run
out on a busy machine: it is `broken` only when that second try fails too, with the first try's error. One pictured
on the second try is listed in the summary under "Pictured on a second try" as a warning, never a failure. A run
spends at most 25 second tries, so a catalog that is broken as a whole still ends in time.

A picture on a plain page is trimmed to what is drawn, with 24 px of page around it. A story that shows a whole
window marks any element with `data-whole-window` and is pictured as the window shows it.

The app draws Chinese, Japanese and Korean in the system's own face, so the runner gets one (Noto Sans CJK, pinned
in `catalog.yml`); `scripts/catalog/fonts.test.ts` fails when a language's own name has no font on the machine.

A picture has no see-through pixel. On the runner, Chrome leaves about 170 undrawn on some screens whose main column
scrolls, at 1280: just outside the work sheet's right-hand rounded corners, which a desktop browser draws. They take
the colour the page has there (`overPage` in `capture.ts`), read from the story's own page where the picture is most
see-through. Inside an email's frame, or below the window in a picture taller than it, the page answers with its body's
colour (or white) instead of what is drawn there; no picture has see-through pixels there today.

`scripts/catalog/compare.ts` compares the hashes with main's run for the commit the pull request sits on
(`scripts/catalog/base.ts` finds it), and the summary names that commit ("Compared with main at `<sha>`") and lists
what changed. A run that could not compare says so ("Not compared", at the end of this file). Nothing is written to the
pull request: the run's summary is the whole result.

Nothing here blocks a merge: no branch rule requires a Screenshots check, and nobody needs to look at the pictures. A
check fails when an install does not match its lockfile, the catalog does not build or type-check, a story file is
missing from its index, a story's `covers` names a route or a file that does not exist, a picture script crashes or its
tests fail, a quarter of the stories could not be pictured, main's pictures to compare with could not be fetched, or
the pull request has a broken story: in a story file it touched, or a story that main pictures whole (the pull request
broke it, often by renaming a word its `play` looks for). A changed picture never fails one, nor do unstable pictures:
more than 1% of the run's pictures, and more than 5, unstable in its own takes is a warning (the run then compared too
few: the log names them). When a part's props or a screen's words change, fix their stories in the same pull request:
the check's log names the story and the error.

## Pictures stay private

Pictures never leave CI as they are. Four jobs each picture a quarter of the stories. The run uploads text (story
ids, hashes, counts): the whole run's as the artifact `picture-manifest`, and each quarter's as `shard-1` to `shard-4`
(its takes' manifests and the main runs it compared with). The pictures go sealed with
`scripts/catalog/pictures-public.pem` as `pictures-sealed-1` to `pictures-sealed-4`, one per quarter. On a pull request
only the pictures that changed or were added are sealed (with a `before` or `after` taken with the sample data
swapped, see "Sample data"), so a quarter with none has no such file, and a run with no changed picture has none at all
(the download then says no artifact matches). Only the holder of the private key opens them:

```
gh run download <run id> -R agentes-chat/agentes-chat -p 'pictures-sealed-*'
for f in pictures-sealed-*/pictures.sealed; do
  bun scripts/catalog/seal.ts open --in "$f" --out pictures --key <private key>
done
```

When the repository variable `PICTURES_URL` names a picture site, main's runs also send their pictures there
(`scripts/catalog/report.ts`), with main's token: the secret `PICTURES_MAIN_TOKEN` of the environment `catalog-main`,
which only main may use. A pull request's run sends nothing there. A call to the site is tried four times on no answer,
429 or 5xx; a picture that still fails does not stop the others, though three that found the site down end the
sending. A quarter whose pictures did not reach the site says so in the summary, and the run is still compared. Main's
run is reported to the site only when it holds every picture the run relies on: otherwise the site keeps what it showed
before, the summary says so, and a later run sends them. Main's run also sends the built catalog there, packed as one
body (`scripts/catalog/pack.ts`) in a step of its own, and a catalog that does not arrive is a warning in the run, never
a failure. A site that is down never fails a run; a refused token does.

### An unstable picture's two takes

A picture that differs from main's is taken a second time on a CPU slowed four times. It counts as changed when the
second take repeats the first. A second take that doesn't is taken again, twice at most (the manifest's `retakes`, and
the count in the summary's "Pictured again" line). A picture is unstable when two takes of it still differ: two
pictures in a row, or the first take and the last second take. A second take that draws main's picture is no repeat:
a story that draws main's look on one take and another look on the next is unstable, not unchanged. Both takes are
kept, sealed with the run's pictures in `takes/`, named by story and mode and never by a hash, so neither can pass for
a picture. Two pictures in a row of the first take that differ are `takes/<story id>.<mode>.1.png` and `.2.png`; those
of the second take are `takes/<story id>.<mode>.again.1.png` and `.again.2.png`, the earlier first (the first take's
picture, when the second take did not repeat it).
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

## Coverage and twins

`scripts/catalog/coverage.ts` lists what exists in code with no story: kit components, the web app's routes, its
files that open a dialog, a menu, a popover or a sheet, its looks inside the desktop app, and the desktop app's own
windows and their states. The run's summary prints the five counts.

`scripts/catalog/parity.ts` knows which components the phone app re-implements from the web (`twins.json` holds the
pairs a shared name cannot find). A pull request that changes one side of a twin is told so. A line `Phone: <why>` or
`Web: <why>` in its description answers it.

## Not compared

A pull request's pictures mean something only next to main's. When a run has none of main's to compare with, it says
"Not compared" and never "No picture changed":

- **GitHub did not answer.** The job "Screenshots of main to compare with" asks GitHub's API for main's runs. That
  allowance (1,000 calls an hour) is shared by every workflow run of this repository. When GitHub refuses (its limit,
  a 5xx, the network), the job asks again: it waits for the limit's reset when that is ten minutes away or less, and
  asks three more times after an error, ten minutes in all at most. A refusal that asking again can't change (a 401,
  a 403 that is no limit) fails at once. Then it fails with one sentence, such as "Could not ask GitHub for main's
  pictures: its hourly limit for this repository's workflows is used up until 21:50 UTC. Re-run this job after that."
  No picture is taken. Re-run the failed job at that time (the run's page, "Re-run failed jobs"). On main, re-run it
  too: until then that commit has no pictures, and pull requests on it compare with main's run before it, counting
  what main changed in between as theirs (their summary names that commit).
- **Main has no pictures for this commit, or took them elsewhere.** GitHub answered, but main has no run that worked
  for a commit the pull request sits on, its list has expired (after 90 days), or main's pictures were taken in another
  environment (a new Chrome or font). The summary then says "Not compared with main: <why>" and lists every picture
  as added. Merge main into the branch once main's run for it has finished.

Main's own runs (a push) have no one to tell: the first one, or one after a new environment, counts every picture as
added and says "No picture changed".

The job asks GitHub a few times per run: one list of main's runs, one compare for which of them the commit descends
from, and two calls for each list of main's it does not have yet. A commit main has moved on from (a run started again
hours or days after it was pictured) usually takes two calls more, whatever its age: main's runs as they were when it
left main (those created up to half an hour after the commit the two share), and one compare among them. A run GitHub
made later than that half hour is not seen, and the run before it is compared with, unless it is that very commit's
run and still among main's newest forty. Main's lists are kept
between runs in the Actions cache (`catalog-main-runs-<run id>`, saved by main's own runs only): those of main's
newest forty runs, so most runs download one or two. Its summary ends with how many calls it made ("Asked GitHub's API
4 times."). A pull request waits up to 20 minutes for main's
run of the commit it sits on; main's own runs never wait for the run before them. One earlier run of main's whose list has expired is
skipped and said ("1 more no longer have their list"); one whose list GitHub does not give fails the job like the rest.

## Phone pictures

The phone app's screens are pictured on an Android emulator by `.github/workflows/phone.yml`, a suite of its own: its
own manifest (`phone-picture-manifest`) and sealed pictures (`phone-pictures-sealed-<part>`); phone stories are titled
`Phone/<Area>/<Screen>`. As for the web, a pull request is pictured only while it has the label `pictures`, nothing is
written to it and no branch rule requires the check `Phone screenshots (Android)`: what changed is in the run's summary.

How a run goes: the job `Phone app for the screenshots` bundles this commit's JavaScript with `EXPO_PUBLIC_PICTURES=1`,
which makes Metro swap the app's api, auth and socket modules for the made-up workspace in `apps/mobile/pictures` (the
web tests' fake server, inside the app, signed in as Walter of Acme, in English, with a fixed clock). The native app is
built only when its fingerprint or its images change (about 25 minutes) and is otherwise taken from the cache; the
bundle goes into it, once for every part (`phone-app`, with the bundle's source map, `phone-bundle-map`).
`scripts/catalog/phone.ts` then opens each shot as a link, waits for the app's `[pictures] settled` line and takes two
screencaps a second apart, at 390 x 844 points, 2x, in light and then dark, on a pinned emulator build. The list is
pictured in parts side by side (`Phone screenshots (Android, part <n>)`, `--shard <k>/<n>`, each part about as long: one
device takes a shot in about 3.5 s from a link into the running app and 7 to 10 s from a cold start, in each look); each
part seals its own pictures, and the job `Phone screenshots (Android)` joins their manifests (`--join`) before comparing
them with main's. The source map turns a broken shot's `pictures.bundle:<line>:<column>` in `log.txt` back into a file
and line. Add a part to the matrix in `phone.yml` when one passes about 12 minutes on the device (each part's notes say
how long it took). A screen settles once no api call is in flight and the app's reads are done (a read refused is tried
again after 1 s; one that never ends holds it 5 s at most). A picture that differs from main's is taken a second time
from a cold start and counts as changed only when the second take repeats it (else it is unstable), as the web's second
take does; past 16 such pictures in one part a change sweeps and none is taken again there. After three cold starts in a
row where the app never comes up (a screen that breaks while drawing, or that goes somewhere else, still shows it came
up), the app is taken not to start and the rest is recorded as not pictured. The run fails when a shot is broken that
main pictures whole; the summary lists added and broken shots. That a store bundle holds no file of the made-up
workspace (its source map is read) and that the flag is refused in a store build and in any EAS build is checked in CI's
"Test (new event dialog, phone, desktop)" job, whose result is required.

- Add a screen or a state: a row in `apps/mobile/pictures/screens.ts` (its area, screen, state, the route file, the path
  with ids from the made-up workspace, and its world); phone.test.ts checks that the path opens its route file. What the
  seed lacks goes in a world in `apps/mobile/pictures/worlds.ts` (`state` changes the seed, `prepare` wraps the fake's
  parts, `live` pushes realtime frames, `made` adds through the fake's api and fixes readable ids for what the fake
  names as it seeds, `forms` opens the forms that push a picker, in `forms.ts`, `outages` answers the computers'
  outages). Never change a screen to reach a state. The joined notes name two states of one route file pictured the
  same: one of them does not show its state (an owner keeps their rights whatever their role, so a member's view needs
  something that is not theirs). Every route of the app has a shot, or `NOT_PICTURED` in
  `screens.ts` says why not (a route that only sends on to another screen too). The job `Phone screenshots (Android)`
  checks it last (`scripts/catalog/phone-routes.test.ts`); like the rest of the phone workflow it is advisory, so a new
  route with no shot fails no required check.
- A broken shot: the summary names it with the reason (`stuck: path /…`, `2 errors: …`, `did not settle`, `the app
  closed`), its picture is sealed with the others, and `log.txt` in the manifest artifact holds the app's `[pictures]`
  lines with the device's last log lines after each broken shot. `api-missing <path>` there is a call the made-up
  workspace has no answer for: the summary lists each with the shots that asked for it; add it to the web fake
  (`apps/web/test/fake-api.ts`) or to the world. A screen that does without such a part still counts as settled.
- What they cannot show: motion (the device runs with animations off, so in reduced motion), the iPhone, anything that
  needs a tap or typing (a menu open, the keyboard up), a tablet's layout, the largest text size, other languages, and
  the system bars' clock, icons and home handle (hidden: they move between two runs on their own).

Main's pictures to compare with are found as the catalog's are (see "Not compared"), by the same `base.ts` with
`--suite phone`, before the device starts: main's lists are kept in the Actions cache (`phone-main-runs-<run id>`), a
pull request waits up to 20 minutes for main's phone run of the commit it sits on, and when GitHub does not answer the
job fails with one sentence and no picture is taken. A pull request with no phone run of main's to compare with (the
first ones, before main has pictured the phone) says "Not compared with main". Main's own runs send their pictures and
manifest to the picture site under `suite: "phone"`, with main's token from the `catalog-main` environment; a site that
refuses or is down leaves a warning and fails nothing. Pull requests' phone runs send nothing there.

```
gh run download <run id> -R agentes-chat/agentes-chat -p 'phone-pictures-sealed-*'
for part in phone-pictures-sealed-*; do
  bun scripts/catalog/seal.ts open --in "$part/pictures.sealed" --out pictures --key <private key>
done
```
