//! Windows: whether the main window can be seen, told to the site (ADR 0228), which stops all its motion out of sight.
//! WebView2 is never told that its window was minimized, hidden to the tray, covered, left on another desktop or behind
//! the lock screen, so its page stays visible and went on drawing for nobody. On macOS the page follows the window's
//! occlusion by itself, and on Linux its minimizing and hiding (no system there says a window is covered).

use std::mem::size_of;
use std::sync::Mutex;
use std::time::Duration;

use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS};
use windows::Win32::Graphics::Gdi::GetWindowRgnBox;
use windows::Win32::System::StationsAndDesktops::{
    CloseDesktop, OpenInputDesktop, DESKTOP_CONTROL_FLAGS, DESKTOP_SWITCHDESKTOP,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindow, GetWindowLongW, IsIconic, IsWindow, IsWindowVisible, GWL_EXSTYLE, GW_HWNDPREV,
    WS_EX_LAYERED, WS_EX_NOREDIRECTIONBITMAP, WS_EX_TRANSPARENT,
};

use crate::main_window::LABEL;

/// How often the window is looked at while visible: how long a loader uncovered without a click may still stand still.
const LOOK_EVERY: Duration = Duration::from_millis(500);
/// While hidden or minimized, check much less often so the app doesn't burn idle CPU in the tray.
const HIDDEN_LOOK_EVERY: Duration = Duration::from_millis(1500);
/// The windows above ours looked through at most (their order can change on the way).
const MOST_ABOVE: usize = 500;

/// What the page loaded now was told; a new page starts with none.
static TOLD: Mutex<Option<bool>> = Mutex::new(None);

pub fn page_loaded() {
    *TOLD.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

/// Follows the window `hwnd` for as long as it lives.
pub fn follow(app: &AppHandle, hwnd: isize) {
    let app = app.clone();
    std::thread::spawn(move || {
        let mut sleep_for = LOOK_EVERY;
        loop {
            std::thread::sleep(sleep_for);
            let window = HWND(hwnd as *mut _);
            // SAFETY: every call only reads a window by its handle, and a handle no longer valid fails.
            let (seen, hidden_or_iconic) = unsafe {
                if !IsWindow(Some(window)).as_bool() {
                    return;
                }
                if !IsWindowVisible(window).as_bool() || IsIconic(window).as_bool() {
                    (false, true)
                } else {
                    (can_be_seen(window), false)
                }
            };
            sleep_for = if hidden_or_iconic { HIDDEN_LOOK_EVERY } else { LOOK_EVERY };
            // Not held through the script: a page that loads meanwhile (`page_loaded`, on the main thread) is told again.
            if TOLD.lock().unwrap_or_else(|e| e.into_inner()).replace(seen) == Some(seen) {
                continue;
            }
            let script = format!("window.__agentesSeen?.({seen})");
            if !app.get_webview(LABEL).is_some_and(|page| page.eval(script).is_ok()) {
                page_loaded();
            }
        }
    });
}

unsafe fn can_be_seen(window: HWND) -> bool {
    if !on_screen(window) || locked() {
        return false;
    }
    if GetForegroundWindow() == window {
        return true;
    }
    let Some(ours) = frame(window) else { return true };
    let mut at = window;
    for _ in 0..MOST_ABOVE {
        match GetWindow(at, GW_HWNDPREV) {
            Ok(above) if !above.is_invalid() => at = above,
            _ => break,
        }
        // ponytail: one window over all of ours (a maximized or full-screen app). Several that cover it together
        // aren't added up: the page goes on moving, which only costs what it costs in sight.
        if solid(at) && frame(at).is_some_and(|over| contains(&over, &ours)) {
            return false;
        }
    }
    true
}

/// Shown, not minimized and on this virtual desktop (a window of another one is cloaked).
/// Checks cheap Win32 visibility/iconic flags BEFORE invoking DWM IPC.
unsafe fn on_screen(window: HWND) -> bool {
    if !IsWindowVisible(window).as_bool() || IsIconic(window).as_bool() {
        return false;
    }
    let mut cloaked = 0u32;
    let _ = DwmGetWindowAttribute(window, DWMWA_CLOAKED, (&mut cloaked as *mut u32).cast(), size_of::<u32>() as u32);
    cloaked == 0
}

/// Nothing shows through it: not an overlay (layered, click-through or drawn with transparency), not cut to a shape.
unsafe fn solid(window: HWND) -> bool {
    let see_through = WS_EX_LAYERED.0 | WS_EX_TRANSPARENT.0 | WS_EX_NOREDIRECTIONBITMAP.0;
    if GetWindowLongW(window, GWL_EXSTYLE) as u32 & see_through != 0 {
        return false;
    }
    let mut shape = RECT::default();
    on_screen(window) && GetWindowRgnBox(window, &mut shape).0 == 0
}

/// What the window draws, without its shadow's margins.
unsafe fn frame(window: HWND) -> Option<RECT> {
    let mut rect = RECT::default();
    let size = size_of::<RECT>() as u32;
    DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS, (&mut rect as *mut RECT).cast(), size).ok()?;
    Some(rect)
}

fn contains(over: &RECT, under: &RECT) -> bool {
    over.left <= under.left && over.top <= under.top && over.right >= under.right && over.bottom >= under.bottom
}

/// The lock screen is up: the desktop that takes the input is the system's own, which this app may not open.
unsafe fn locked() -> bool {
    match OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_SWITCHDESKTOP) {
        Ok(desktop) => {
            let _ = CloseDesktop(desktop);
            false
        }
        Err(_) => true,
    }
}
