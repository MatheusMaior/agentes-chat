//! The app updating itself while nobody uses the computer (ADR 0036 §9). The popover decides when (control/version.ts);
//! here is what only this side can tell it of the moment (`update_moment`), and the main window coming back as it was
//! once the new version opens: shown, minimized or closed to the tray, on its page, never in front and never with the
//! keyboard (on Linux as far as X11 goes: on Wayland the desktop decides). That goes through a small file: on Windows the
//! installer opens the app again, and nothing more could be said to it than the arguments it had.

#[cfg(unix)]
use std::path::Path;
use std::path::PathBuf;
use std::sync::mpsc;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Url};

use crate::main_window;
use crate::prepare::{main_page, now};

const FILE: &str = "updated.json";
/// The children's stop and the installer take a minute or two; older, the update never finished.
const WITHIN_SECS: u64 = 10 * 60;
/// How long the page has to say whether a reload would cut something.
const ANSWER_WITHIN: Duration = Duration::from_secs(2);
/// How long after a start at login an app nobody opened yet updates at once.
const FRESH: Duration = Duration::from_secs(10 * 60);

/// How an app whose update couldn't be installed is opened again, by the installer (installer.nsi `.onInstFailed`) or by
/// itself when Windows refused that one: as it was, as after an update.
pub const NOT_UPDATED_ARG: &str = "--not-updated";

/// How the main window opens.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Opens {
    /// In front with the keyboard, as when the person opens the app.
    Front,
    /// On screen, behind the window in use.
    Behind,
    Minimized,
    /// Closed to the tray.
    Hidden,
}

/// What an update leaves for the version it installs.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub struct Back {
    at: u64,
    /// The version that left it: still the one that runs, the install failed, and this start is the person's own
    /// unless it says otherwise (`NOT_UPDATED_ARG`).
    from: String,
    pub window: Opens,
    page: Option<String>,
}

impl Back {
    pub fn page(&self) -> Option<Url> {
        self.page.as_deref()?.parse().ok()
    }
}

fn file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|dir| dir.join(FILE))
}

/// Right before the install. `by_itself`: as the window is; an update the person asked for comes to the front.
pub fn keep(app: &AppHandle, by_itself: bool) {
    let Some(path) = file(app) else { return };
    let (window, page) = if by_itself { (as_it_is(app), main_page(app)) } else { (Opens::Front, None) };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(bytes) = serde_json::to_vec(&Back { at: now(), from: version(app), window, page }) {
        let _ = std::fs::write(path, bytes);
    }
}

/// The install failed: the app goes on, and its next start is an ordinary one.
pub fn forget(app: &AppHandle) {
    if let Some(path) = file(app) {
        let _ = std::fs::remove_file(path);
    }
}

/// At the start, once: what the update that opened this version left, unless it is old or that version didn't come.
pub fn take(app: &AppHandle) -> Option<Back> {
    let bytes = std::fs::read(file(app)?).ok()?;
    forget(app);
    let failed = std::env::args().any(|a| a == NOT_UPDATED_ARG);
    let back = left_before(&bytes, now(), &version(app), failed)?;
    if back.from == version(app) {
        crate::health::note(app, "the update wasn't installed: the version that was here is open again");
    }
    Some(back)
}

fn version(app: &AppHandle) -> String {
    app.package_info().version.to_string()
}

/// `failed`: this start is the one after an update that couldn't be installed.
fn left_before(bytes: &[u8], now: u64, running: &str, failed: bool) -> Option<Back> {
    let back: Back = serde_json::from_slice(bytes).ok()?;
    ((failed || back.from != running) && back.at <= now && now - back.at <= WITHIN_SECS).then_some(back)
}

fn as_it_is(app: &AppHandle) -> Opens {
    let Some(window) = app.get_window(main_window::LABEL) else { return Opens::Hidden };
    // Minimized first: on a Mac such a window isn't visible either.
    if window.is_minimized().unwrap_or(false) {
        Opens::Minimized
    } else if window.is_visible().unwrap_or(false) {
        Opens::Behind
    } else {
        Opens::Hidden
    }
}

static AT_LOGIN: OnceLock<Instant> = OnceLock::new();

/// This opening was the computer's own, with the window out of sight.
pub fn started_unseen() {
    let _ = AT_LOGIN.set(Instant::now());
}

/// What the popover asks before it installs an update by itself, and once more when it is downloaded.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Moment {
    /// Seconds since anyone touched the computer; none where the system doesn't say.
    idle_secs: Option<u64>,
    /// Whether the page would lose something (a call, a text not sent); none when it doesn't answer.
    cuts: Option<bool>,
    /// Started at login minutes ago, and nobody opened the window yet.
    unopened: bool,
    /// The app itself is in the middle of something: a program or the server here being set up, moved or backed up, a
    /// file downloading from the page.
    busy: bool,
    /// agentes.chat's own server runs here: people elsewhere use it.
    server_here: bool,
}

/// Off the main thread, which answers for the page.
#[tauri::command]
pub async fn update_moment(app: AppHandle) -> Result<Moment, String> {
    tauri::async_runtime::spawn_blocking(move || Moment {
        idle_secs: idle_secs(),
        cuts: page_cuts(&app),
        unopened: AT_LOGIN.get().is_some_and(|at| at.elapsed() < FRESH) && !main_window::was_opened(),
        busy: crate::local_server::busy(&app) || crate::programs::installing() || main_window::downloading(),
        server_here: crate::local_server::runs(&app),
    })
    .await
    .map_err(|e| e.to_string())
}

/// The site's own word on a reload (apps/web `offerReloadCuts`); a server from before it says nothing.
fn page_cuts(app: &AppHandle) -> Option<bool> {
    let page = app.get_webview(main_window::LABEL)?;
    let (tell, told) = mpsc::channel();
    page.eval_with_callback("window.__agentesReloadCuts?.()", move |answer| {
        let _ = tell.send(answer);
    })
    .ok()?;
    let cuts = answer_of(&told.recv_timeout(ANSWER_WITHIN).ok()?)?;
    // The app's own screens over the page may hold something half done, and nobody asks them.
    (cuts || !crate::app_layer::shown(app)).then_some(cuts)
}

fn answer_of(json: &str) -> Option<bool> {
    serde_json::from_str(json).ok()
}

/// Whether the app in `bundle` can be replaced with nobody there. On a Mac, for one in a folder this person may not write
/// in, the updater asks for an administrator's password, and the whole app stands still until someone answers.
#[cfg(unix)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn replaceable(bundle: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let writable = |path: &Path| {
        std::ffi::CString::new(path.as_os_str().as_bytes())
            // SAFETY: a path ending in a zero, only read.
            .is_ok_and(|path| unsafe { libc::access(path.as_ptr(), libc::W_OK) } == 0)
    };
    writable(bundle) && bundle.parent().is_some_and(writable)
}

#[cfg(target_os = "macos")]
fn idle_secs() -> Option<u64> {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceSecondsSinceLastEventType(source: i32, event: u32) -> f64;
    }
    /// kCGEventSourceStateCombinedSessionState.
    const SESSION: i32 = 0;
    /// kCGAnyInputEventType.
    const ANY_INPUT: u32 = u32::MAX;
    // SAFETY: a CoreGraphics call that only reads, from any thread.
    let secs = unsafe { CGEventSourceSecondsSinceLastEventType(SESSION, ANY_INPUT) };
    (secs >= 0.0).then_some(secs as u64)
}

#[cfg(target_os = "windows")]
fn idle_secs() -> Option<u64> {
    use windows::Win32::System::SystemInformation::GetTickCount;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    let mut last = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    // SAFETY: it fills the struct, whose size it is told.
    unsafe { GetLastInputInfo(&mut last).as_bool().then(|| secs_between(last.dwTime, GetTickCount())) }
}

#[cfg(target_os = "linux")]
fn idle_secs() -> Option<u64> {
    None
}

/// Windows counts milliseconds since it started in 32 bits, from 0 again every 49.7 days. An input a moment ahead of the
/// clock read after it is an input now, not one of 49 days ago.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn secs_between(last: u32, now: u32) -> u64 {
    let ms = now.wrapping_sub(last);
    if ms > i32::MAX as u32 {
        0
    } else {
        u64::from(ms / 1000)
    }
}

/// Windows: the window in use before ours is made (`settle_behind`), by its handle.
#[cfg(target_os = "windows")]
pub fn window_in_use() -> isize {
    // SAFETY: only reads which window it is.
    unsafe { windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow() }.0 as isize
}

/// Linux: our window, made hidden, shown under the others without asking for the keyboard, as X11 has it. Not with tao's
/// `focused(false)`: that window takes no keyboard until it has drawn, so one minimized meanwhile opens without it. On
/// Wayland a window can say neither.
#[cfg(target_os = "linux")]
pub fn show_behind(window: &tauri::Window) {
    use gtk::prelude::*;
    let Ok(native) = window.gtk_window() else { return };
    native.set_focus_on_map(false);
    native.show_all();
    if let Some(surface) = native.window() {
        surface.lower();
    }
    native.set_focus_on_map(true);
}

/// Windows shows a new window over the others, and a maximized one is activated as it shows: ours goes under the rest,
/// and the keyboard back to the window that had it.
#[cfg(target_os = "windows")]
pub fn settle_behind(window: &tauri::Window, in_use: isize) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, SetForegroundWindow, SetWindowPos, HWND_BOTTOM, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    };
    let Ok(ours) = window.hwnd() else { return };
    let (ours, in_use) = (HWND(ours.0 as *mut _), HWND(in_use as *mut _));
    // SAFETY: our own window's handle, just made; the other's fails when it is gone.
    unsafe {
        if GetForegroundWindow() == ours && !in_use.is_invalid() {
            let _ = SetForegroundWindow(in_use);
        }
        let _ = SetWindowPos(ours, Some(HWND_BOTTOM), 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_an_update_left_is_read_back_while_recent_by_another_version_or_after_a_failed_install() {
        let page = "https://chat.example.com/org/o1/c/c1";
        let left = Back { at: 1000, from: "1.0.0".into(), window: Opens::Minimized, page: Some(page.into()) };
        let bytes = serde_json::to_vec(&left).unwrap();
        let back = left_before(&bytes, 1000 + WITHIN_SECS, "1.0.1", false).unwrap();
        assert_eq!(back.window, Opens::Minimized);
        assert_eq!(back.page().unwrap().as_str(), page);
        assert_eq!(left_before(&bytes, 1001 + WITHIN_SECS, "1.0.1", false), None);
        assert_eq!(left_before(&bytes, 999, "1.0.1", false), None, "the clock went back");
        assert_eq!(left_before(&bytes, 1000, "1.0.0", false), None, "the install failed, and the person opened it");
        let again = left_before(&bytes, 1000, "1.0.0", true).unwrap();
        assert_eq!(again.window, Opens::Minimized, "the install failed, and it opened again by itself");
        assert_eq!(left_before(&bytes, 1001 + WITHIN_SECS, "1.0.0", true), None);
        assert_eq!(left_before(b"{}", 1000, "1.0.1", false), None);
        let odd = Back { at: 1000, from: "1.0.0".into(), window: Opens::Hidden, page: Some("not a page".into()) };
        assert_eq!(odd.page(), None);
    }

    #[test]
    fn the_installer_opens_the_app_again_with_the_same_word() {
        assert!(include_str!("../installer/installer.nsi").contains(&format!("\"{NOT_UPDATED_ARG}\"")));
    }

    #[cfg(unix)]
    #[test]
    fn an_app_is_replaced_unasked_only_where_no_password_is_needed() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("agentes-comeback-{}", std::process::id()));
        let bundle = dir.join("agentes.chat.app");
        std::fs::create_dir_all(&bundle).unwrap();
        assert!(replaceable(&bundle));
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o555)).unwrap();
        // Root writes anywhere.
        // SAFETY: only reads the user's id.
        assert_eq!(replaceable(&bundle), unsafe { libc::geteuid() } == 0);
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(!replaceable(&bundle));
    }

    #[test]
    fn only_the_pages_own_yes_or_no_is_an_answer() {
        assert_eq!(answer_of("true"), Some(true));
        assert_eq!(answer_of("false"), Some(false));
        for none in ["", "null", "undefined", "\"true\"", "1", "{}"] {
            assert_eq!(answer_of(none), None, "{none}");
        }
    }

    #[test]
    fn the_idle_time_goes_on_over_the_clocks_wrap() {
        assert_eq!(secs_between(1_000, 901_000), 900);
        assert_eq!(secs_between(u32::MAX - 999, 899_000), 900);
        assert_eq!(secs_between(5_016, 5_000), 0, "an input read a moment ahead of the clock");
    }
}
