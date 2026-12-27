# apps/web: screens

Build screens from the kit (`packages/ui/AGENTS.md`). Each rule names its check. A counter is `test/ratchets/<name>.json`,
a count per file (`test/ratchet.ts`): CI fails when a file's count rises above the committed one. `UPDATE_RATCHETS=1 bun
test <its test>` writes today's counts, higher or lower, so a raised count shows only in the JSON's diff: lower a count
after a fix, never raise one. A UI counter (`scripts/ui-counters.ts`, the step "UI counters" of CI's `static` job) has
no committed number: a pull request fails when it raises a counter's total over the commit it sits on, and the step names
the new lines; moving code between files passes, and a commit line `ui-counters-accept: <counter id>` lets a
deliberate rise (a revert) through. `bun scripts/ui-counters.ts --base "$(git merge-base HEAD origin/main)"` runs it here.
[advisory]: nothing fails yet.

- The kit's `Button`, `Input`, `Textarea`, `Checkbox`, `Select`, never a raw `<button>`, `<input>`, `<textarea>`, nor a
  clickable `div`, `span`, `li` or `tr`. [UI counter `raw-elements`]
- A modal is the kit's `Dialog` or `DetailsDialog`, wide by its `size` (never `width=`), never a `role="dialog"` of its
  own; its × is `CloseButton`. [counter `own-dialogs`, `test/dialog-primitive.test.ts`]
- A ⋯ is `MoreMenu` [counter `icon-more`]; a fold is `Disclosure`, never `<details>` [counter `raw-details`]; a settings
  row is `Section` and `SettingRow`, a bulk bar `BulkBar`, never `PrefRow`, `CardTitle`, `SelectionBar`
  [counter `legacy-rows`]; the three in `test/dom-guard.test.ts`. Other menus are the kit's `Menu`. [advisory]
- Padding, margin and gap through tokens (`--space-*`, `--form-gap`, `--row-py`, `--card-pad`). [counters `spacing-raw`
  (any raw px), `spacing-offscale` (off 4/8/12/16/24/32), `hairlines` (a drawn divider), `test/spacing-ratchet.test.ts`]
- Type `--text-*`, never a font size in px or rem [UI counter `type-raw`]; radius `--radius-*`, heights `--control-h-*`;
  colours are tokens, never hex. [advisory; no hex in `components/browser`, `computer`, `desktop`:
  `test/stylesheet-colors.test.ts`]
- A width query uses the breakpoints of `responsive.css`: 640, 760, 1199 (641, 761, 1200 as a lower bound), never em or
  rem. [UI counter `breakpoints`]
- Text wraps, no new `text-overflow: ellipsis` [counter `ellipsis`, `test/wrap-and-fit-css.test.ts`]. App CSS never restyles
  a kit class (`.ac-*`): change the kit. [UI counter `kit-boundary`; a dialog's parts take colour only and `--dialog-pad`
  is never set: counter `dialog-parts`, `test/dialog-primitive.test.ts`]
- A test never pins a stylesheet's value. [counter `css-value-pins`, `test/text-pin-ratchet.test.ts`]
- Layout: CI lays out every screen the tests reach at 1280, 390 and 320 and fails on a new offender (job `geometry`,
  `scripts/geometry/rules.js`, `baseline.json` only shrinks); its "Layout shifts" step fails when a conversation moves by
  itself (`scripts/geometry/shifts.ts`). The one to run locally: `bun test scripts/geometry/check.test.ts`.
- Loading `LoadingList`, `LoadingPage`, `LoadingConversation`, `LoadingCards`; failure `ErrorState` with its retry
  (`src/components/Loading.tsx`); empty the kit's `EmptyState`, never before the answer. [`test/loading.test.tsx`,
  `test/empty-states.test.tsx` for the screens they render; advisory elsewhere]
- Pending: the form inside `<Locked when={pending}>`, the action a `Button loading` in the dialog's footer, which turns
  its other buttons off (a Cancel that really stops the job says `stops`).
  [`test/pending-forms.test.tsx`, `test/pending-cards.test.tsx` for the forms and cards they render; advisory elsewhere]
- Every word through `t()`, no literal JSX text, `aria-label`, `title`, `placeholder` or `alt`; a failure is
  `errorText(t, error)`, never `error.message`. [`test/i18n-guard.test.ts`] New keys in `packages/i18n/src/en.ts`,
  `pt-BR.ts` and every ready language (`bun run i18n:missing`). [`packages/i18n/test/locales.test.ts`]
- No semicolon, no em dash, no label ending in "…". [`packages/i18n/test/plain-marks.test.ts`, `no-ellipsis-labels.test.ts`]
- A new screen, dialog, menu or state gets a story in `stories/<area>/<Screen>.stories.tsx` (title
  `Web/<Area>/<Screen>`): `screen()` in `stories/app.tsx` mounts the real router on the tests' fake server, and `covers`
  names the route and the files whose dialogs and menus the story opens. Look at it in the catalog before calling it done.
  How: `tools/catalog/README.md`. [a route, dialog or menu with no story fails
  `scripts/catalog/coverage.test.ts`, but for those in `uncovered.json`, which shrinks; the layout rules and the words'
  contrast run on every story, CI's `geometry-stories` job; that a story renders what its name says is checked by
  nothing]
- Change the phone twin (`apps/mobile/src/features`) too, or say why with a `Phone:` line. [advisory]

## One job, one way

A person learns a job once. Before drawing a dialog, a picker or a card for a job in this list, open the one that
exists; a job that isn't here gets its line when it gets its first dialog. [`test/one-way.test.ts` for the first six]

| Job | The one way |
| --- | --- |
| Connect an AI, sign in again | `useConnectAi()`; the button says Connect an AI |
| Choose who thinks for an agent | `useWhoThinks()`; the same dialog for one agent or several |
| Create an agent, a channel | `useNewAgent()`; New channel in the sidebar and the command menu |
| Connect an app, a mailbox, a database | `useAppStore()`, one shape: what it is, the steps, Advanced settings folded |
| Connect a computer or a phone | `ConnectDialog`, over the page the person is on, never a trip to Settings |
| Who sees a thing | `WhoSeesDialog`; `AccessDialog` where each person has a level |
| Pick agents, pick people | `AgentCheckList`; `PeoplePicker` |
| An agent asks for something in the chat | `RequestCard`; an offer or a note, `RequestNote`: the main button first, the quiet one after |
| Read what a message said before an edit | Edited, by its time: `MessageHistoryDialog` |
| Send a message on to other conversations | Forward in the message's menu: `ForwardDialog` |
| Ask before something that can't be undone | the kit's `Dialog size="sm"`, Cancel and a `danger` button named by its verb |
| Stop a routine's run | `useStopRoutine()`, which asks first; an answer in a chat stops at once |
| Say what happened | a toast with Undo where it can be undone, never a second question |

`bun scripts/ui-check.ts <files>` prints what a change adds against these rules. To run it after each edit, put this in
your own `.claude/settings.local.json`:
`{"hooks":{"PostToolUse":[{"matcher":"Edit|Write","hooks":[{"type":"command","command":"bun \"$CLAUDE_PROJECT_DIR/scripts/ui-check.ts\" --hook"}]}]}}`
