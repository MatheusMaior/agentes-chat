# apps/desktop: the desktop app

Tauri 2 for macOS, Windows and Linux (`README.md`). Its screens use the web kit (`packages/ui/AGENTS.md`), and the rules
in `apps/web/AGENTS.md` hold here too. Each rule names its check. [advisory]: nothing fails yet.

Its windows, one bundle picked by the web view's label (`src/WindowView.tsx`):
- the main window: the server's own web app, with the app layer over it (`src/layer`: the first run, the sheets over the
  site, Settings › This Mac), and the cover while the page loads (`cover.html`, `src/cover`);
- the tray popover (`src/windows/Popover.tsx`, 380 wide and as tall as what it holds up to the screen's room, no frame)
  and the notch (`src/windows/Notch.tsx`).

They render on the system's web view, not Chrome: WebKit on macOS (Safari's engine, no scroll anchoring), WebView2 on
Windows (Chromium) and WebKitGTK on Linux. CSS must hold on all three.

The checks below that live in `apps/web/test` and `packages/ui/test` run only when web or shared code changes: a
desktop-only change is not checked by them, and the next web pull request fails instead. Run them yourself
(`bun test <file>`) after a desktop change.

- Kit parts, never copies: a modal is the kit's `Dialog`, a ⋯ `MoreMenu`, a fold `Disclosure`, a row `SettingRow`.
  [counters `own-dialogs`, `dialog-parts`, `icon-more`, `raw-details`, `legacy-rows` read `apps/desktop/src` too:
  `apps/web/test/dialog-primitive.test.ts`, `apps/web/test/dom-guard.test.ts`]
- This Mac is the kit's dialog with `Section` and `SettingRow`, no raw px in its sheet. [`test/styles.test.ts`]
- Spacing through tokens, text that wraps. [counters `spacing-raw`, `spacing-offscale`, `hairlines`, `ellipsis` read
  `apps/desktop/src/**/*.css`: `apps/web/test/spacing-ratchet.test.ts`, `apps/web/test/wrap-and-fit-css.test.ts`]
- The theme changes only through the kit's `switchTheme`. [`packages/ui/test/no-blink.test.ts`]
- Words in `src/i18n/keys.en.ts` and `keys.pt-BR.ts`, every ready language too; no semicolon, no em dash.
  [`test/i18n.test.ts`] Every word through `t()`. [advisory: no guard reads `apps/desktop/src` for literal text]
- Outside Tauri the app runs on a fake host, for designing a window in a browser:
  `?window=popover|app|notch&scenario=first|windows|linux|cloud|selfhost|link|here` (`src/dev/address.ts`, `src/host/fake.ts`).

The catalog shows each window and its main states (`apps/desktop/stories`, `tools/catalog/README.md`): a new window or
state gets a story there.
`scripts/catalog/coverage.ts` lists the typed states with no story; an error or a menu with no typed name is counted
by nothing.

What nothing checks: no layout (geometry) or layout-shift check lays the desktop's windows out. How they look on
WebKit, WebView2 and WebKitGTK is checked by a person on a build of the Desktop workflow
(`.github/workflows/desktop.yml`, run by hand). The Desktop bench measures opening, memory
and idle CPU, not looks. Code behind `#[cfg(target_os = "macos")]` or Windows' is built only there: run `cargo check`
in `src-tauri` before a pull request.
