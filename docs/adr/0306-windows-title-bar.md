# 0306. The desktop app draws its own title bar on Windows

- Status: Proposed
- Date: 2026-12-14
- Amends: ADR 0036 (the main window) and ADR 0265 (the app layer and the cover in the main window)

## Context

On a Mac the main window has no title bar of the system's: its three buttons float over the left end of the site's own
48pt bar (the sidebar toggle, back and forward), and the bar is the sidebar's colour, under the workspace's sky. On
Windows the window kept the system's title bar: a grey strip with the window's name and buttons, above the site's bar.
Two bars, the first one of another look, and over 80pt of the window's top before the page.

Other desktop apps on Windows draw one bar of their own, with the window's minimize, maximize and close in its top
right corner. The system offers what its own bar does only to a window that asks for it: dragging, a double click,
snapping to an edge, and Windows 11's Snap Layouts over the maximize button.

## Decision

1. On Windows the main window has no frame of the system's (`decorations(false)`). Its shadow stays, and with it
   Windows 11's rounded corners and the borders that resize it.
2. Each page of the main window draws the bar and the window's buttons: the site, the cover while the site loads, and
   the app layer over both. The buttons are the kit's `WindowButtons`, three of 46 by 48pt in the window's top right
   corner at any zoom, with the kit's marks (`windowMinimize`, `windowMaximize`, `windowRestore`, `windowClose`), in
   the colour of what they stand on, close red under the pointer, white over a sky. The site draws them in a React root
   of its own, so no error of the app's takes them away; the cover draws the same without React.
3. A page presses one with `window_button` (`minimize`, `maximize` to maximize or restore, `close`, which hides the
   window to the background as the system's close did). Only the main window's three web views may call it, and it
   acts on that one window.
4. The app tells each of the three pages how the window is, on `<html>`: `data-maximized` (the middle button
   restores), `data-window-inactive` (the marks rest), `data-system-bar` (point 7). The kit reads them
   (`useWindowLook`).
5. The bar drags the window, and a double click on it maximizes or restores the window (`data-tauri-drag-region`):
   the site's bar in a workspace and a strip along its top elsewhere, the cover's strip, the app layer's.
6. Windows 11 shows Snap Layouts only over a window that says, to the system's hit test, that the pointer is on its
   maximize button (`HTMAXBUTTON`), which a page never can. A window of the app's own, which draws nothing, lies over
   the page's middle button and says so. The page lights its button through `html[data-snap]`, since that window
   takes the pointer there.
7. The system's title bar comes back whenever the page shown may not draw the buttons, so the window is never left
   without them: a site that says it painted without saying it draws them (an older server, the proxy's page), a page
   shown before it said it painted (the cover's "Show it anyway"), WebView2's own error page. The next site that says
   it draws them takes it away again. The site knows it may draw them from the app's `windowButtons` flag, and says so
   in `page_ready` (`frame: true`); an older app sets no flag, and the site keeps the system's bar there.
8. The kit's `--window-top` holds on Windows too, so dialogs, sheets and full-window overlays start under the bar. A
   new `--window-corner` says how far down the buttons reach in the top right corner: what floats there over the whole
   window (a full-window menu's ×) starts under them. The notice island and the reconnect pill stay in the bar's
   middle, as on a Mac, as far from the window's left edge as from the buttons.
9. Back and forward say Windows' keys there, Alt+← and Alt+→ (WebView2's own), where a Mac says ⌘[ and ⌘].
10. macOS is unchanged. Linux keeps the system's title bar.

## Consequences

The window on Windows has one bar, the app's, as on a Mac. A page that draws nothing of ours (a crash page, an older
server) gets the system's bar back, never a window without buttons.

The catalog pictures the bar and its states on Windows in Chrome. Three things only a Windows build shows, checked on a
build of the Desktop workflow: where Snap Layouts open over the middle button, the 1pt line Windows 10 draws along the
top of a window with no frame of the system's, and the buttons' size at the system's scale and the app's zoom.

## Addendum (2026-12-17): no `--window-corner`

The workspace menu that floated over the whole window became a dropdown (ADR 0154, addendum of 2026-12-17), and
nothing else floats in the window's top right corner: `--window-corner` (decision 8) is gone. `--window-top` stays.

## Addendum (2026-12-25): Alt opens no menu

The window has no menu, but a tap of Alt (or F10) still put it in the system's menu mode, with nothing on screen. While
that lasts WebView2's browser process waits for the window's answer, and the app's next question to it (the page's
cookies, read every minute) waits for WebView2: neither ever ended, and the app stood still until it was killed. The
window now drops that key, as Chromium's own windows do, and the popover too. Alt+Space still opens the window's menu,
after WebView2 has its answer (`alt_key.rs`).
