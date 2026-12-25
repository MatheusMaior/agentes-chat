//! Windows 11's Snap Layouts over the window's maximize button (ADR 0306). The system offers them when the window under
//! the pointer answers its hit test with "the maximize button" (`HTMAXBUTTON`), which the page's own button never can:
//! WebView2's windows take the pointer and answer for the page. So a window of our own, which draws nothing, sits over
//! the page's maximize button and answers so: the system offers Snap Layouts as over its own button, a click maximizes
//! or restores, and the pages light their button (`html[data-snap="hover"|"press"]`), which no longer gets the
//! pointer there.
//!
//! It goes with the buttons: hidden in full screen and while the system's own title bar shows (`title_bar.rs`). Placed
//! by arithmetic, where the kit draws the button (`title_bar::maximize_button`), on every resize, change of scale and
//! change of what shows in the window (`main_window::keep_lights`), and raised there over the web views, which are
//! added after it. It never takes the focus. The window procedure never calls into Tauri: what it decides goes to a
//! thread of its own, so a page that is told something never runs inside a message WebView2 pumps while it starts.

use std::mem::size_of;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU8, Ordering};
use std::sync::{mpsc, OnceLock};

use tauri::{AppHandle, Manager};
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Input::KeyboardAndMouse::{TrackMouseEvent, TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, IsWindow, LoadCursorW, RegisterClassExW, SetWindowPos, ShowWindow, HTMAXBUTTON,
    HWND_TOP, IDC_ARROW, SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE, WINDOW_EX_STYLE, WM_NCHITTEST, WM_NCLBUTTONDBLCLK,
    WM_NCLBUTTONDOWN, WM_NCLBUTTONUP, WM_NCMBUTTONDOWN, WM_NCMBUTTONUP, WM_NCMOUSELEAVE, WM_NCMOUSEMOVE,
    WM_NCRBUTTONDOWN, WM_NCRBUTTONUP, WNDCLASSEXW, WS_CHILD, WS_CLIPSIBLINGS,
};

use crate::{main_window, title_bar};

const CLASS: PCWSTR = w!("AGENTES_SNAP_LAYOUTS");

/// The window over the button, 0 before it is made.
static OVER: AtomicIsize = AtomicIsize::new(0);
/// Where the pointer is, as the pages were last told.
static POINTER: AtomicU8 = AtomicU8::new(OFF);
const OFF: u8 = 0;
const ON: u8 = 1;
const DOWN: u8 = 2;
/// What the window procedure leaves to its thread.
static ASKS: OnceLock<mpsc::Sender<Ask>> = OnceLock::new();

enum Ask {
    Pointer(u8),
    Toggle,
}

/// Puts the window over the main window `parent` (its handle), on the main thread, and places it.
pub fn attach(app: &AppHandle, parent: isize) {
    if OVER.load(Ordering::Acquire) != 0 {
        return;
    }
    let (tx, rx) = mpsc::channel();
    if ASKS.set(tx).is_ok() {
        let app = app.clone();
        std::thread::spawn(move || {
            for ask in rx {
                match ask {
                    Ask::Pointer(pointer) => tell(&app, pointer),
                    Ask::Toggle => {
                        crate::ring::taken(&app);
                        if let Some(window) = app.get_window(main_window::LABEL) {
                            let _ = title_bar::toggle_maximize(&window);
                        }
                    }
                }
            }
        });
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        // SAFETY: on the main thread, which owns `parent` and runs the loop that brings this window its messages; the
        // class and the window only name static strings and the window procedure below.
        let made = unsafe { make(HWND(parent as *mut _)) };
        match made {
            Some(over) => {
                OVER.store(over.0 as isize, Ordering::Release);
                place(&handle);
            }
            None => crate::health::note(&handle, "no window over the maximize button: Snap Layouts stay off"),
        }
    });
}

unsafe fn make(parent: HWND) -> Option<HWND> {
    let instance = HINSTANCE(GetModuleHandleW(PCWSTR::null()).ok()?.0);
    let class = WNDCLASSEXW {
        cbSize: size_of::<WNDCLASSEXW>() as u32,
        lpfnWndProc: Some(procedure),
        hInstance: instance,
        hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
        lpszClassName: CLASS,
        // No brush: it paints nothing, the page's button shows through.
        ..Default::default()
    };
    RegisterClassExW(&class);
    // Hidden and empty until placed.
    CreateWindowExW(
        WINDOW_EX_STYLE::default(),
        CLASS,
        PCWSTR::null(),
        WS_CHILD | WS_CLIPSIBLINGS,
        0,
        0,
        0,
        0,
        Some(parent),
        None,
        Some(instance),
        None,
    )
    .ok()
}

/// A placement is already queued on the main thread (coalesces live-resize bursts).
static SNAP_QUEUED: AtomicBool = AtomicBool::new(false);

/// Over the maximize button and above the web views, or hidden where the window shows no buttons of the page's.
pub fn place(app: &AppHandle) {
    if OVER.load(Ordering::Acquire) == 0 {
        return;
    }
    if SNAP_QUEUED.swap(true, Ordering::AcqRel) {
        return;
    }
    let handle = app.clone();
    let queued = app.run_on_main_thread(move || {
        SNAP_QUEUED.store(false, Ordering::Release);
        place_now(&handle);
    });
    if queued.is_err() {
        SNAP_QUEUED.store(false, Ordering::Release);
    }
}

fn place_now(app: &AppHandle) {
    let over = HWND(OVER.load(Ordering::Acquire) as *mut _);
    let Some(window) = app.get_window(main_window::LABEL) else { return };
    let rect = (|| {
        if title_bar::system_bar(app) || main_window::in_full_screen(&window) {
            return None;
        }
        let width = window.inner_size().ok()?.width;
        title_bar::maximize_button(width, window.scale_factor().ok()?)
    })();
    // SAFETY: `over` is this window's child, made on this thread; a handle no longer valid fails.
    unsafe {
        if !IsWindow(Some(over)).as_bool() {
            return;
        }
        match rect {
            Some((x, y, width, height)) => {
                let _ = SetWindowPos(over, Some(HWND_TOP), x, y, width, height, SWP_NOACTIVATE | SWP_SHOWWINDOW);
            }
            None => {
                let _ = ShowWindow(over, SW_HIDE);
                pointer(OFF);
            }
        }
    }
}

unsafe extern "system" fn procedure(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match message {
        WM_NCHITTEST => LRESULT(HTMAXBUTTON as isize),
        WM_NCMOUSEMOVE => {
            if POINTER.load(Ordering::Acquire) == OFF {
                // Told when the pointer leaves, which a window that never sees it go hears from no one else.
                let mut track = TRACKMOUSEEVENT {
                    cbSize: size_of::<TRACKMOUSEEVENT>() as u32,
                    dwFlags: TME_LEAVE | TME_NONCLIENT,
                    hwndTrack: window,
                    dwHoverTime: 0,
                };
                let _ = TrackMouseEvent(&mut track);
                pointer(ON);
            }
            LRESULT(0)
        }
        WM_NCMOUSELEAVE => {
            pointer(OFF);
            LRESULT(0)
        }
        // Never the system's own handling of a press on a maximize button: it would follow a button this window
        // doesn't draw. Released on it, the press maximizes or restores; let go elsewhere, nothing.
        WM_NCLBUTTONDOWN => {
            pointer(DOWN);
            LRESULT(0)
        }
        WM_NCLBUTTONUP => {
            if POINTER.load(Ordering::Acquire) == DOWN {
                ask(Ask::Toggle);
            }
            pointer(ON);
            LRESULT(0)
        }
        // A caption's other clicks (its menu, a double click) are no button's.
        WM_NCLBUTTONDBLCLK | WM_NCRBUTTONDOWN | WM_NCRBUTTONUP | WM_NCMBUTTONDOWN | WM_NCMBUTTONUP => LRESULT(0),
        _ => DefWindowProcW(window, message, wparam, lparam),
    }
}

/// The pointer is now `to`: the pages hear it when that changed.
fn pointer(to: u8) {
    if POINTER.swap(to, Ordering::AcqRel) != to {
        ask(Ask::Pointer(to));
    }
}

fn ask(what: Ask) {
    if let Some(asks) = ASKS.get() {
        let _ = asks.send(what);
    }
}

/// Every visible page that draws the buttons lights its maximize button as the system would (the kit's `html[data-snap]`).
fn tell(app: &AppHandle, pointer: u8) {
    let script = match pointer {
        ON => "document.documentElement.dataset.snap='hover'",
        DOWN => "document.documentElement.dataset.snap='press'",
        _ => "delete document.documentElement.dataset.snap",
    };
    for label in title_bar::VIEWS {
        if !title_bar::view_visible(app, label) {
            continue;
        }
        if let Some(view) = app.get_webview(label) {
            let _ = view.eval(script);
        }
    }
}
