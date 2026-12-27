//! A ringing call brings the main window in front with the page's ring dialog, and never takes the keyboard: what the
//! person types goes on to the app they type in (ADR 0265). The page says when a ring starts and how it ends
//! (`this_mac` `ring`). A ring that ends without an answer here puts the window back as it was: closed to the tray,
//! minimized, or behind the same windows. An answer, or the person opening the app meanwhile, leaves it in front.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::main_window;

/// What the page may say of its ring.
pub const STATES: &[&str] = &["on", "over", "declined", "answered"];

/// Longer than any ring: a page that died in one never says its end.
const RING_MOST: Duration = Duration::from_secs(75);

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Was {
    Hidden,
    Minimized,
    Behind,
}

/// The window in front for a ring: how it was.
struct Forward {
    was: Was,
    before: system::Before,
}

#[derive(Default)]
pub struct Ringing(Mutex<Option<Forward>>);

/// Which ring is the last the page said.
static TURN: AtomicU64 = AtomicU64::new(0);

/// How things are as a call starts to ring.
#[derive(Clone, Copy, Default)]
struct Now {
    /// The person is in the window already.
    focused: bool,
    /// "Let me know about messages and requests" is off (Preferences › General).
    notices_off: bool,
    /// The window is full screen, on a desktop of its own: bringing it would take the person there.
    full_screen: bool,
    /// Small and on top of everything for another call already (call_float.rs).
    floating: bool,
    /// The app's settings are over the page, and so over its ring.
    covered: bool,
    /// The system says not to interrupt (`system::quiet`).
    quiet: bool,
}

/// Otherwise the ring is what it is without this: its sound, its notification, the Dock's bounce.
fn comes_forward(now: Now) -> bool {
    !(now.focused || now.notices_off || now.full_screen || now.floating || now.covered || now.quiet)
}

#[derive(Debug, PartialEq)]
enum End {
    /// In front with the keyboard: answered here, or the person came to the window by themselves.
    Stays,
    /// `keyboard`: a press on Decline took it, and it goes back to the app it came from.
    GoesBack { keyboard: bool },
    /// The person closed or minimized it meanwhile.
    Left,
}

fn at_the_end(state: &str, focused: bool, on_screen: bool) -> End {
    match state {
        "answered" => End::Stays,
        _ if !on_screen => End::Left,
        "declined" => End::GoesBack { keyboard: focused },
        _ if focused => End::Stays,
        _ => End::GoesBack { keyboard: false },
    }
}

/// The page's word on its ring, one of `STATES`; returns once the window has moved. Never from the main thread.
pub fn set(app: &AppHandle, state: String) -> Result<(), String> {
    // Read here: on Linux it asks other programs.
    let quiet = state == "on" && system::quiet();
    crate::notch::on_main(app, move |app| if state == "on" { start(app, quiet) } else { finish(app, &state) })
}

fn with<R>(app: &AppHandle, f: impl FnOnce(&mut Option<Forward>) -> R) -> R {
    // Never held through a question to the window: its events read this on the main thread.
    f(&mut app.state::<Ringing>().0.lock().unwrap_or_else(|e| e.into_inner()))
}

fn start(app: &AppHandle, quiet: bool) {
    let Some(window) = app.get_window(main_window::LABEL) else { return };
    let turn = TURN.fetch_add(1, Ordering::Relaxed) + 1;
    if with(app, |forward| forward.is_none()) {
        let now = Now {
            focused: window.is_focused().unwrap_or(false),
            notices_off: !main_window::notices_on(app),
            full_screen: main_window::in_full_screen(&window),
            floating: crate::call_float::is_on(app),
            covered: crate::app_layer::shown(app),
            quiet,
        };
        if !comes_forward(now) {
            return;
        }
        // Minimized first: on a Mac such a window isn't visible either.
        let was = if window.is_minimized().unwrap_or(false) {
            Was::Minimized
        } else if window.is_visible().unwrap_or(false) {
            Was::Behind
        } else {
            Was::Hidden
        };
        let Some(before) = system::show(&window, was) else { return };
        with(app, |forward| *forward = Some(Forward { was, before }));
        system::one_click(app, true);
        crate::cover::window_shown(app);
        main_window::focus_top(app, true);
        main_window::keep_lights(app);
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(RING_MOST);
        let ended = app.clone();
        let _ = app.run_on_main_thread(move || {
            if TURN.load(Ordering::Relaxed) == turn {
                finish(&ended, "over");
            }
        });
    });
}

/// The ring is over (`state`: how, as the page says it). On the main thread.
pub fn finish(app: &AppHandle, state: &str) {
    system::one_click(app, false);
    if with(app, |forward| forward.is_none()) {
        return;
    }
    let Some(window) = app.get_window(main_window::LABEL) else { return };
    let focused = window.is_focused().unwrap_or(false);
    let on_screen = window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false);
    match at_the_end(state, focused, on_screen) {
        End::Stays => {
            let _ = main_window::front(app);
        }
        End::Left => drop(take(app)),
        End::GoesBack { keyboard } => {
            let Some(Forward { was, before, .. }) = take(app) else { return };
            system::put_back(&window, was, &before, keyboard);
        }
    }
}

fn take(app: &AppHandle) -> Option<Forward> {
    with(app, Option::take)
}

/// The window came without the keyboard, so having it, and then losing it, both mean that the person was in it.
pub fn focused(app: &AppHandle, on: bool) {
    if !on {
        // Theirs, and left as it is: they are in another app now, and `theirs` may activate the window.
        if take(app).is_some_and(|f| f.was == Was::Hidden) {
            crate::background::showing(app);
        }
        return;
    }
    // Told while the window is in use, when tao's `show` changes nothing on screen.
    #[cfg(target_os = "windows")]
    if with(app, |forward| forward.as_ref().is_some_and(|f| f.was == Was::Hidden)) {
        if let Some(window) = app.get_window(main_window::LABEL).filter(|w| w.is_focused().unwrap_or(false)) {
            let _ = window.show();
        }
    }
}

/// The window is the person's from now on (they opened the app, answered, or used its buttons): the ring's end leaves it.
pub fn taken(app: &AppHandle) {
    let Some(Forward { was, before, .. }) = take(app) else { return };
    if let Some(window) = app.get_window(main_window::LABEL) {
        system::theirs(&window, was, &before);
    }
}

/// macOS. A window ordered in "regardless" comes in front, out of the Dock too, while the app in use stays the active
/// one, and with it the keyboard. A desktop taken by another app's full screen shows no window of ours: this one asks
/// for nothing more (no `fullScreenAuxiliary`, no level over the others).
#[cfg(target_os = "macos")]
mod system {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::OnceLock;
    use std::time::Duration;

    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool, Imp, Sel};
    use objc2::{class, msg_send, sel};
    use tauri::{AppHandle, Manager, Window};

    use super::Was;
    use crate::main_window;
    use crate::notch::native::CGRect;

    pub struct Before {
        /// The whole app was hidden (⌘H).
        app_hidden: bool,
        /// Brought from another desktop: no public call puts it back there, so it goes behind everything on this one.
        elsewhere: bool,
        /// The windows over it, the nearest first (window numbers).
        above: Vec<isize>,
        /// The app in use, by its process.
        in_use: Option<i32>,
    }

    /// macOS doesn't tell an app that a Focus is on (only a messaging app the person lets read it), and holds back
    /// notifications alone, never a window or a sound: the window comes as the ring sounds.
    pub fn quiet() -> bool {
        false
    }

    fn native(window: &Window) -> Option<&'static AnyObject> {
        // SAFETY: the main window's NSWindow, which lives as long as the app; used on the main thread only.
        unsafe { (window.ns_window().ok()? as *const AnyObject).as_ref() }
    }

    fn shared_app() -> *mut AnyObject {
        // SAFETY: NSApplication's own shared instance.
        unsafe { msg_send![class!(NSApplication), sharedApplication] }
    }

    /// Every app's windows on this desktop, front to back.
    fn on_screen() -> Vec<isize> {
        const ALL_APPLICATIONS: usize = 1;
        // SAFETY: on the main thread; the array and its numbers are read right here.
        unsafe {
            let numbers: *mut AnyObject = msg_send![class!(NSWindow), windowNumbersWithOptions: ALL_APPLICATIONS];
            let Some(numbers) = numbers.as_ref() else { return Vec::new() };
            let count: usize = msg_send![numbers, count];
            (0..count)
                .map(|i| {
                    let number: *mut AnyObject = msg_send![numbers, objectAtIndex: i];
                    msg_send![number, integerValue]
                })
                .collect()
        }
    }

    /// A window with this shows on every desktop.
    const JOINS_ALL_DESKTOPS: usize = 1;

    /// Whether our window would show on the desktop in use: another app's full screen lets none in. Asked of a window
    /// that nobody sees, ordered in for it: a minimized one is on no desktop but the one it was minimized on. In our
    /// window's own place, as each screen has a desktop of its own in use.
    fn shows_here(ns: &AnyObject) -> bool {
        let nil: *mut AnyObject = std::ptr::null_mut();
        // SAFETY: on the main thread; AppKit's own calls on a window made, and let go, right here.
        unsafe {
            let unseen: Retained<AnyObject> = msg_send![class!(NSWindow), new];
            let _: () = msg_send![&*unseen, setReleasedWhenClosed: false];
            let place: CGRect = msg_send![ns, frame];
            let _: () = msg_send![&*unseen, setFrame: place, display: false];
            // Any other window ordered in takes a hidden app (⌘H) out of hiding.
            let _: () = msg_send![&*unseen, setCanHide: false];
            let _: () = msg_send![&*unseen, setAlphaValue: 0.0f64];
            let _: () = msg_send![&*unseen, setIgnoresMouseEvents: true];
            let _: () = msg_send![&*unseen, orderFrontRegardless];
            let here: bool = msg_send![&*unseen, isOnActiveSpace];
            let _: () = msg_send![&*unseen, orderOut: nil];
            here
        }
    }

    /// For about half a second a window grows out of the Dock, and a click can take hold of an edge on its way and resize
    /// it: until it is there, clicks go to what is under it. The page takes no press for longer than this (`STRAY_MS`
    /// after it shows, ring-window.ts), so Answer waits for nothing more.
    fn out_of_the_dock(window: &Window) {
        const MOST: Duration = Duration::from_millis(800);
        let _ = window.set_ignore_cursor_events(true);
        let window = window.clone();
        std::thread::spawn(move || {
            std::thread::sleep(MOST);
            let app = window.app_handle().clone();
            let _ = app.run_on_main_thread(move || {
                // Whatever became of the ring and the window meanwhile.
                let _ = window.set_ignore_cursor_events(false);
                let Some(ns) = native(&window) else { return };
                // SAFETY: on the main thread.
                unsafe {
                    let desktops: usize = msg_send![ns, collectionBehavior];
                    let _: () = msg_send![ns, setCollectionBehavior: desktops & !JOINS_ALL_DESKTOPS];
                    // A click that went to the app in use brought that one over it.
                    if super::with(window.app_handle(), |forward| forward.is_some()) && msg_send![ns, isVisible] {
                        let _: () = msg_send![ns, orderFrontRegardless];
                    }
                }
            });
        });
    }

    pub fn show(window: &Window, was: Was) -> Option<Before> {
        let ns = native(window)?;
        // It would fly over the full screen, and be gone.
        if was == Was::Minimized && !shows_here(ns) {
            return None;
        }
        let app = shared_app();
        // SAFETY: AppKit's own calls on live objects, on the main thread.
        unsafe {
            let number: isize = msg_send![ns, windowNumber];
            let here: bool = msg_send![ns, isOnActiveSpace];
            let mut above = on_screen();
            above.truncate(above.iter().position(|n| *n == number).unwrap_or(0));
            above.reverse();
            let workspace: *mut AnyObject = msg_send![class!(NSWorkspace), sharedWorkspace];
            let in_use: *mut AnyObject = msg_send![workspace, frontmostApplication];
            let mut before = Before {
                app_hidden: msg_send![app, isHidden],
                elsewhere: false,
                above,
                in_use: in_use.as_ref().map(|a| msg_send![a, processIdentifier]),
            };
            if before.app_hidden {
                let _: () = msg_send![app, unhideWithoutActivation];
            }
            // On every desktop for the moment it comes in, it stays on the one in use after. One in the Dock is so until
            // it is out (`out_of_the_dock`): sooner, macOS 15 lands it on the desktop it was minimized on.
            let desktops: usize = msg_send![ns, collectionBehavior];
            let _: () = msg_send![ns, setCollectionBehavior: desktops | JOINS_ALL_DESKTOPS];
            if was == Was::Minimized {
                out_of_the_dock(window);
            }
            let _: () = msg_send![ns, orderFrontRegardless];
            if was != Was::Minimized {
                let _: () = msg_send![ns, setCollectionBehavior: desktops];
            }
            // Another app's full screen lets it in no more than before: then it never came, and nothing puts it back.
            let came: bool = msg_send![ns, isOnActiveSpace];
            before.elsewhere = was == Was::Behind && !here && came;
            Some(before)
        }
    }

    pub fn put_back(window: &Window, was: Was, before: &Before, keyboard: bool) {
        const BELOW: isize = -1;
        let Some(ns) = native(window) else { return };
        let app = shared_app();
        if keyboard {
            give_back(app, before);
        }
        match was {
            // Hidden with its app, which keeps its place in the Dock.
            Was::Hidden if before.app_hidden => {}
            Was::Hidden => {
                let _ = window.hide();
                crate::background::settle(window.app_handle(), None);
            }
            Was::Minimized => {
                let _ = window.minimize();
            }
            Was::Behind => {
                let now = on_screen();
                let over = before.above.iter().find(|n| now.contains(n));
                let nil: *mut AnyObject = std::ptr::null_mut();
                // SAFETY: on the main thread; a window's number that is gone meanwhile is only ignored.
                unsafe {
                    if before.elsewhere {
                        let _: () = msg_send![ns, orderBack: nil];
                    } else if let Some(over) = over {
                        let _: () = msg_send![ns, orderWindow: BELOW, relativeTo: *over];
                    }
                }
            }
        }
        if before.app_hidden {
            let nil: *mut AnyObject = std::ptr::null_mut();
            // SAFETY: on the main thread.
            let _: () = unsafe { msg_send![app, hide: nil] };
        }
    }

    /// The app that was in use is active again. From macOS 14 the active app yields to it first.
    fn give_back(app: *mut AnyObject, before: &Before) {
        let Some(pid) = before.in_use else { return };
        // SAFETY: on the main thread; an app that ended meanwhile is nil.
        unsafe {
            let running: *mut AnyObject =
                msg_send![class!(NSRunningApplication), runningApplicationWithProcessIdentifier: pid];
            if running.is_null() {
                return;
            }
            let yields: bool = msg_send![app, respondsToSelector: sel!(yieldActivationToApplication:)];
            if yields {
                let _: () = msg_send![app, yieldActivationToApplication: running];
            }
            let _: bool = msg_send![running, activateWithOptions: 0usize];
        }
    }

    pub fn theirs(_: &Window, _: Was, _: &Before) {}

    /// The site's web view while a ring has its window in front, else 0.
    static ONE_CLICK: AtomicUsize = AtomicUsize::new(0);
    /// wry's own `acceptsFirstMouse:`.
    static OF_WRY: OnceLock<Imp> = OnceLock::new();

    type AcceptsFirstMouse = unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> Bool;

    /// A Mac spends the first click on a window of an app that isn't active on bringing it forward, so Answer took two.
    /// Only while it rings: at any other time that click would press whatever is under it.
    pub fn one_click(app: &AppHandle, on: bool) {
        if !on {
            ONE_CLICK.store(0, Ordering::Release);
            return;
        }
        let Some(site) = app.get_webview(main_window::LABEL) else { return };
        let _ = site.with_webview(|view| {
            let view = view.inner() as *mut AnyObject;
            ONE_CLICK.store(view as usize, Ordering::Release);
            if OF_WRY.get().is_some() {
                return;
            }
            // SAFETY: on the main thread; `view` is the live web view, whose class has this method (NSView's at least).
            // The one that takes its place has the same signature and calls it for every other view and moment.
            unsafe {
                let Some(method) = view.as_ref().and_then(|v| v.class().instance_method(sel!(acceptsFirstMouse:)))
                else {
                    return;
                };
                let _ = OF_WRY.set(method.implementation());
                let ours: AcceptsFirstMouse = accepts_first_mouse;
                method.set_implementation(std::mem::transmute::<AcceptsFirstMouse, Imp>(ours));
            }
        });
    }

    unsafe extern "C-unwind" fn accepts_first_mouse(this: *mut AnyObject, name: Sel, event: *mut AnyObject) -> Bool {
        if this as usize == ONE_CLICK.load(Ordering::Acquire) {
            return Bool::YES;
        }
        let Some(of_wry) = OF_WRY.get() else { return Bool::NO };
        // SAFETY: the method this one took the place of, called as it was.
        unsafe { std::mem::transmute::<Imp, AcceptsFirstMouse>(*of_wry)(this, name, event) }
    }
}

/// Windows. Shown and raised with the "no activate" forms alone, by its handle: tao's own `show` and `unminimize`
/// activate the window. tao then still takes a hidden window for hidden, until `theirs` tells it.
#[cfg(target_os = "windows")]
mod system {
    use std::mem::size_of;

    use tauri::{AppHandle, Window};
    use windows::core::GUID;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
    use windows::Win32::UI::Shell::{
        IVirtualDesktopManager, SHQueryUserNotificationState, VirtualDesktopManager, QUNS_BUSY, QUNS_PRESENTATION_MODE,
        QUNS_QUIET_TIME, QUNS_RUNNING_D3D_FULL_SCREEN,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindow, GetWindowLongW, GetWindowPlacement, IsWindowVisible, SetForegroundWindow,
        SetWindowPlacement, SetWindowPos, ShowWindow, GWL_EXSTYLE, GW_HWNDPREV, HWND_NOTOPMOST, HWND_TOPMOST,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SW_HIDE, SW_SHOWMINNOACTIVE, SW_SHOWNA, SW_SHOWNOACTIVATE,
        WINDOWPLACEMENT, WPF_RESTORETOMAXIMIZED, WS_EX_TOPMOST,
    };
    use windows::UI::Notifications::{ToastNotificationManager, ToastNotificationMode};

    use super::Was;

    /// The windows above ours looked through at most (their order can change on the way).
    const MOST_ABOVE: usize = 500;

    pub struct Before {
        /// The window in use, by its handle.
        in_use: isize,
        /// The windows over it, the nearest first, without those kept on top of all.
        above: Vec<isize>,
        placement: WINDOWPLACEMENT,
        /// The virtual desktop it was on, when that isn't the one in use.
        desktop: Option<GUID>,
    }

    /// Someone presenting or in a full-screen app, and Do Not Disturb (Windows 11): when Windows holds an app's
    /// notifications back, it holds this back too.
    pub fn quiet() -> bool {
        // SAFETY: only reads the person's state.
        let busy = unsafe { SHQueryUserNotificationState() }.is_ok_and(|state| {
            [QUNS_BUSY, QUNS_RUNNING_D3D_FULL_SCREEN, QUNS_PRESENTATION_MODE, QUNS_QUIET_TIME].contains(&state)
        });
        // A Windows from before it has none and answers with an error.
        let do_not_disturb = ToastNotificationManager::GetDefault()
            .and_then(|manager| manager.NotificationMode())
            .is_ok_and(|mode| mode != ToastNotificationMode::Unrestricted);
        busy || do_not_disturb
    }

    fn handle(window: &Window) -> Option<HWND> {
        Some(HWND(window.hwnd().ok()?.0 as *mut _))
    }

    fn desktops() -> Option<IVirtualDesktopManager> {
        // SAFETY: on the main thread, where tao started COM.
        unsafe { CoCreateInstance(&VirtualDesktopManager, None, CLSCTX_INPROC_SERVER) }.ok()
    }

    unsafe fn above(ours: HWND) -> Vec<isize> {
        let (mut over, mut at) = (Vec::new(), ours);
        for _ in 0..MOST_ABOVE {
            match GetWindow(at, GW_HWNDPREV) {
                Ok(next) if !next.is_invalid() => at = next,
                _ => break,
            }
            if IsWindowVisible(at).as_bool() && GetWindowLongW(at, GWL_EXSTYLE) as u32 & WS_EX_TOPMOST.0 == 0 {
                over.push(at.0 as isize);
            }
        }
        over
    }

    pub fn show(window: &Window, was: Was) -> Option<Before> {
        let ours = handle(window)?;
        // SAFETY: our own window's handle, on the thread that made it; the others' are only read.
        unsafe {
            let mut placement = WINDOWPLACEMENT { length: size_of::<WINDOWPLACEMENT>() as u32, ..Default::default() };
            let _ = GetWindowPlacement(ours, &mut placement);
            let in_use = GetForegroundWindow();
            let mut before = Before { in_use: in_use.0 as isize, above: above(ours), placement, desktop: None };
            match was {
                Was::Hidden => {
                    let _ = ShowWindow(ours, SW_SHOWNA);
                }
                Was::Minimized => {
                    let _ = ShowWindow(ours, SW_SHOWNOACTIVATE);
                }
                Was::Behind => {}
            }
            if let Some(desktops) = desktops() {
                let away = desktops.IsWindowOnCurrentVirtualDesktop(ours).is_ok_and(|here| !here.as_bool());
                if let (true, Ok(here)) = (away, desktops.GetWindowDesktopId(in_use)) {
                    before.desktop = desktops.GetWindowDesktopId(ours).ok();
                    let _ = desktops.MoveWindowToDesktop(ours, &here);
                }
            }
            // A window of an app that isn't in use may not go over the one in use by `HWND_TOP`. On top of all and off
            // it again leaves it the first of the ordinary windows.
            for place in [HWND_TOPMOST, HWND_NOTOPMOST] {
                let _ = SetWindowPos(ours, Some(place), 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE);
            }
            Some(before)
        }
    }

    pub fn put_back(window: &Window, was: Was, before: &Before, keyboard: bool) {
        let Some(ours) = handle(window) else { return };
        // SAFETY: as in `show`; a handle no longer valid fails.
        unsafe {
            // First, while ours is the window in use: only then may it hand that on.
            if keyboard {
                let _ = SetForegroundWindow(HWND(before.in_use as *mut _));
            }
            match was {
                Was::Hidden => {
                    let _ = ShowWindow(ours, SW_HIDE);
                    let _ = window.hide();
                }
                Was::Minimized => {
                    // Its placement keeps whether it comes back maximized.
                    let mut placement = before.placement;
                    placement.showCmd = SW_SHOWMINNOACTIVE.0 as u32;
                    let _ = SetWindowPlacement(ours, &placement);
                }
                Was::Behind => {
                    let over = before.above.iter().map(|w| HWND(*w as *mut _)).find(|w| IsWindowVisible(*w).as_bool());
                    if let Some(over) = over {
                        let _ = SetWindowPos(ours, Some(over), 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE);
                    }
                }
            }
            if let (Some(desktop), Some(desktops)) = (before.desktop, desktops()) {
                let _ = desktops.MoveWindowToDesktop(ours, &desktop);
            }
        }
    }

    pub fn theirs(window: &Window, was: Was, before: &Before) {
        match was {
            Was::Hidden => {
                let _ = window.show();
            }
            Was::Minimized if before.placement.flags.contains(WPF_RESTORETOMAXIMIZED) => {
                let _ = window.maximize();
            }
            _ => {}
        }
    }

    pub fn one_click(_: &AppHandle, _: bool) {}
}

/// Linux. On X11 (and so under XWayland) a window can ask to appear without the keyboard, and the window manager may
/// still leave it behind. On Wayland no window can ask for either, and one that appears may be handed the keyboard:
/// there it stays where it is and the ring has its notification.
#[cfg(target_os = "linux")]
mod system {
    use gtk::prelude::*;
    use tauri::{AppHandle, Window};

    use super::Was;

    /// A notifications service that hangs would hold back the page's every later word of its rings.
    const ANSWER_WITHIN: std::time::Duration = std::time::Duration::from_secs(1);

    pub struct Before;

    /// Do Not Disturb, as GNOME keeps it and as Plasma says it on its notifications service.
    pub fn quiet() -> bool {
        const GNOME: &str = "org.gnome.desktop.notifications";
        let gnome =
            gtk::gio::SettingsSchemaSource::default().and_then(|all| all.lookup(GNOME, true)).is_some_and(|schema| {
                schema.has_key("show-banners") && !gtk::gio::Settings::new(GNOME).boolean("show-banners")
            });
        if gnome {
            return true;
        }
        let (tell, told) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let inhibited = zbus::block_on(async {
                const NAME: &str = "org.freedesktop.Notifications";
                let bus = zbus::Connection::session().await?;
                let service = zbus::Proxy::new(&bus, NAME, "/org/freedesktop/Notifications", NAME).await?;
                service.get_property::<bool>("Inhibited").await
            });
            let _ = tell.send(inhibited.unwrap_or(false));
        });
        told.recv_timeout(ANSWER_WITHIN).unwrap_or(false)
    }

    pub fn show(window: &Window, was: Was) -> Option<Before> {
        let native = window.gtk_window().ok()?;
        if !native.display().type_().name().contains("X11") {
            return None;
        }
        native.set_focus_on_map(false);
        // Mapped anew: only as it appears does a window say that it wants no focus.
        if was == Was::Minimized {
            native.hide();
            native.deiconify();
        }
        if was != Was::Behind {
            native.show_all();
        }
        if let Some(surface) = native.window() {
            surface.raise();
        }
        native.set_focus_on_map(true);
        Some(Before)
    }

    pub fn put_back(window: &Window, was: Was, _: &Before, keyboard: bool) {
        match was {
            Was::Hidden => {
                let _ = window.hide();
            }
            Was::Minimized => {
                let _ = window.minimize();
            }
            // Lowered it would keep the keyboard, out of sight.
            Was::Behind if keyboard => {}
            Was::Behind => {
                if let Some(surface) = window.gtk_window().ok().and_then(|native| native.window()) {
                    surface.lower();
                }
            }
        }
    }

    pub fn theirs(_: &Window, _: Was, _: &Before) {}

    pub fn one_click(_: &AppHandle, _: bool) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_ring_brings_the_window_only_where_it_interrupts_nothing_it_may_not() {
        assert!(comes_forward(Now::default()));
        for now in [
            Now { focused: true, ..Now::default() },
            Now { notices_off: true, ..Now::default() },
            Now { full_screen: true, ..Now::default() },
            Now { floating: true, ..Now::default() },
            Now { covered: true, ..Now::default() },
            Now { quiet: true, ..Now::default() },
        ] {
            assert!(!comes_forward(now));
        }
    }

    #[test]
    fn it_goes_back_unless_answered_or_taken_by_the_person() {
        // Nobody came to it: one who did and left has taken it (`focused`).
        assert_eq!(at_the_end("over", false, true), End::GoesBack { keyboard: false });
        // The press on Decline gave it the keyboard: that goes back too.
        assert_eq!(at_the_end("declined", true, true), End::GoesBack { keyboard: true });
        assert_eq!(at_the_end("answered", true, true), End::Stays);
        // They came to it (the Dock, ⌘Tab, a click in it) and the caller gave up: theirs.
        assert_eq!(at_the_end("over", true, true), End::Stays);
        // They closed or minimized it: never shown again nor moved.
        assert_eq!(at_the_end("over", false, false), End::Left);
        assert_eq!(at_the_end("declined", false, false), End::Left);
    }
}
