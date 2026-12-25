//! The main window's title bar on Windows (ADR 0306): the window has no frame of the system's, and its pages draw the
//! bar and the window's minimize, maximize and close (the kit's `WindowButtons`, where Windows draws its own): the site
//! in its workspace bar and over its drag strip elsewhere, the cover while the page loads, the app layer over both. A
//! page asks for a button with `window_button`, which only ever acts on this one window.
//!
//! Each of the window's three web views is told how the window is (`html[data-maximized]`, `[data-window-inactive]`,
//! `[data-system-bar]`), only when that changed, and again on each page load.
//!
//! The system's own title bar comes back whenever the page open now may not draw the buttons, so the window is never
//! left without them: a page that says it painted without saying it draws them (an older server's site, the proxy's
//! "back in a moment"), a page shown as it is after it never painted (the cover's "Show it anyway"), WebView2's own
//! error page once its renderer ended twice. The next site that says it draws them (`page_ready` with `frame`) takes
//! it away again.
//!
//! Windows 11 shows Snap Layouts over a maximize button only when the system is told the pointer is on one: a window
//! of our own over the page's button says so (`snap.rs`).

use std::sync::{Mutex, MutexGuard};

use tauri::{AppHandle, Manager};

use crate::{app_layer, cover, main_window};

/// The app draws the main window's title bar and its buttons: on Windows. On macOS the system's buttons float over the
/// page's bar (`main_window::place_lights`), and Linux keeps the system's title bar.
pub const OWN_BAR: bool = cfg!(target_os = "windows");

/// The main window's web views that draw the bar, in the order they stack: the site, its cover, the app layer.
pub const VIEWS: [&str; 3] = [main_window::LABEL, cover::LABEL, app_layer::LABEL];

/// The kit's window buttons (`.ac-winbtn`), in points at any zoom: each 46 wide and as tall as the bar.
const BUTTON_WIDTH: f64 = 46.0;
const BUTTON_HEIGHT: f64 = 48.0;

/// How the window is, as its pages are told.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Look {
    pub maximized: bool,
    /// Another window has the focus: the buttons' marks rest.
    pub inactive: bool,
    /// The system's title bar shows, with its own buttons: the pages draw none.
    pub system_bar: bool,
}

impl Look {
    /// What a page runs to know it.
    pub fn script(self) -> String {
        format!(
            "(()=>{{const d=document.documentElement;d.toggleAttribute('data-maximized',{});\
             d.toggleAttribute('data-window-inactive',{});d.toggleAttribute('data-system-bar',{})}})()",
            self.maximized, self.inactive, self.system_bar
        )
    }
}

#[derive(Default)]
pub struct Frame(Mutex<State>);

#[derive(Default)]
struct State {
    system_bar: bool,
    inactive: bool,
    /// What each of `VIEWS` was told last; None: nothing yet, on the page it shows now.
    told: [Option<Look>; 3],
}

fn lock(app: &AppHandle) -> MutexGuard<'_, State> {
    app.state::<Frame>().inner().0.lock().unwrap_or_else(|e| e.into_inner())
}

/// The window shows the system's title bar now (the pages draw no buttons).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn system_bar(app: &AppHandle) -> bool {
    OWN_BAR && lock(app).system_bar
}

/// Whether a view of `VIEWS` is currently on screen (hidden overlays skip `eval` and catch up when shown).
pub fn view_visible(app: &AppHandle, label: &str) -> bool {
    match label {
        cover::LABEL => cover::covering(app),
        app_layer::LABEL => app_layer::shown(app),
        _ => true,
    }
}

/// Tells each visible web view how the window is now, when that changed since it was last told.
pub fn tell(app: &AppHandle) {
    if !OWN_BAR {
        return;
    }
    // Asked before the lock: from another thread, the answer waits on the main thread, which may want the lock.
    let maximized = app.get_window(main_window::LABEL).is_some_and(|w| w.is_maximized().unwrap_or(false));
    let mut state = lock(app);
    let look = Look { maximized, inactive: state.inactive, system_bar: state.system_bar };
    for (told, label) in state.told.iter_mut().zip(VIEWS) {
        if !view_visible(app, label) {
            *told = None;
            continue;
        }
        if *told == Some(look) {
            continue;
        }
        // A view not made yet hears it once it loads (`page_loaded`).
        let Some(view) = app.get_webview(label) else { continue };
        *told = view.eval(look.script()).is_ok().then_some(look);
    }
}

/// A web view of the window loaded a whole page: it hears how the window is again.
pub fn page_loaded(app: &AppHandle, label: &str) {
    if !OWN_BAR {
        return;
    }
    if let Some(at) = VIEWS.iter().position(|view| *view == label) {
        lock(app).told[at] = None;
    }
    tell(app);
}

/// The window gained or lost the focus (another window in front): the buttons' marks rest while it hasn't.
pub fn focused(app: &AppHandle, focused: bool) {
    if !OWN_BAR {
        return;
    }
    lock(app).inactive = !focused;
    tell(app);
}

/// The page that painted draws the window's buttons (`frame`, a site that knows `windowButtons`) or not: without them,
/// the system's title bar comes back.
pub fn page_painted(app: &AppHandle, frame: bool) {
    if frame {
        set_system_bar(app, false, "the page draws the window's buttons: the system's title bar goes");
    } else {
        set_system_bar(app, true, "the page doesn't draw the window's buttons: the system's title bar is back");
    }
}

/// The page shows without saying it painted (shown as it is, WebView2's own error page): the system's title bar comes
/// back, so the window keeps its buttons.
pub fn page_unknown(app: &AppHandle, why: &str) {
    set_system_bar(app, true, &format!("{why}: the system's title bar is back"));
}

fn set_system_bar(app: &AppHandle, on: bool, why: &str) {
    if !OWN_BAR {
        return;
    }
    {
        let mut state = lock(app);
        if state.system_bar == on {
            return;
        }
        state.system_bar = on;
    }
    crate::health::note(app, why);
    if let Some(window) = app.get_window(main_window::LABEL) {
        let _ = window.set_decorations(on);
    }
    #[cfg(target_os = "windows")]
    crate::snap::place(app);
    tell(app);
}

/// Maximizes the window, or restores it when it is maximized.
pub fn toggle_maximize(window: &tauri::Window) -> tauri::Result<()> {
    if window.is_maximized()? {
        window.unmaximize()
    } else {
        window.maximize()
    }
}

/// Where the maximize button is (`x`, `y`, `width`, `height`), in pixels of the window's inside `width` pixels wide at
/// `scale`: second from the right, flush with the top. None when the window is too narrow to hold the three buttons
/// (minimized, it is 0 wide).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn maximize_button(width: u32, scale: f64) -> Option<(i32, i32, i32, i32)> {
    let button = (BUTTON_WIDTH * scale).round() as i32;
    let height = (BUTTON_HEIGHT * scale).round() as i32;
    let width = i32::try_from(width).ok()?;
    (button > 0 && width >= 3 * button).then(|| (width - 2 * button, 0, button, height))
}

/// The window's own buttons, from the pages that draw them (the site, its cover, the app layer): only the main window,
/// only these three. Close is the system's close (the window goes to the background, lib.rs).
#[tauri::command]
pub fn window_button(app: AppHandle, webview: tauri::Webview, button: String) -> Result<(), String> {
    if !matches!(webview.label(), main_window::LABEL | cover::LABEL | app_layer::LABEL) {
        return Err("only the main window's pages ask this".into());
    }
    if !OWN_BAR {
        return Err("the system draws this window's buttons".into());
    }
    let window = app.get_window(main_window::LABEL).ok_or("no main window")?;
    crate::ring::taken(&app);
    match button.as_str() {
        "minimize" => window.minimize(),
        "maximize" => toggle_maximize(&window),
        "close" => window.close(),
        _ => return Err("not a window button".into()),
    }
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_hears_each_of_the_window_s_states() {
        let script = Look { maximized: true, inactive: false, system_bar: true }.script();
        assert!(script.contains("'data-maximized',true"));
        assert!(script.contains("'data-window-inactive',false"));
        assert!(script.contains("'data-system-bar',true"));
        assert_ne!(Look::default().script(), script);
    }

    #[test]
    fn the_maximize_button_is_second_from_the_right_at_any_scale() {
        assert_eq!(maximize_button(1240, 1.0), Some((1148, 0, 46, 48)));
        assert_eq!(maximize_button(2480, 2.0), Some((2296, 0, 92, 96)));
        // 150%: 46 points are 69 pixels.
        assert_eq!(maximize_button(1500, 1.5), Some((1362, 0, 69, 72)));
        assert_eq!(maximize_button(0, 1.0), None);
        assert_eq!(maximize_button(137, 1.0), None);
        assert_eq!(maximize_button(138, 1.0), Some((46, 0, 46, 48)));
    }

    #[test]
    fn the_bar_s_pages_are_the_main_window_s() {
        assert_eq!(VIEWS, ["main", "main-cover", "main-app"]);
    }
}
