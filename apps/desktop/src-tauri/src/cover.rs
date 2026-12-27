//! The main window's cover: a page of the app itself (`cover.html`, local) over the server's page, so the
//! window is never blank. It shows when the app opens, whenever the page loads whole again (⌘R,
//! macOS ending the page, switching servers) and while the server can't be reached; it goes when the
//! page says it painted (`page_ready`). The cover only asks the server open now whether it answers, to tell
//! offline from down, and may only ask to load the page again or to step aside (capabilities/cover.json).
//!
//! A page that never paints while its server answers (seen on macOS: the web view's own HTTP cache left it stuck,
//! and only clearing it brought the site back) is never left as a blank window: the cover loads it again, then
//! again with that cache cleared (cookies and the site's storage stay: no one is signed out, nothing typed is
//! lost), and then says it didn't open. An opening that never painted clears that cache on the next one, and
//! each step is written to the window's log (`window.log` in the app's log folder).

use std::sync::Mutex;
use std::time::Duration;

use std::path::PathBuf;

use tauri::window::Color;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, WebviewBuilder, WebviewUrl};

use crate::main_window;

pub const LABEL: &str = "main-cover";

/// The cover fades out (cover.css) before it is hidden.
const FADE: Duration = Duration::from_millis(260);
/// The sky's deepest tone (packages/ui sky SKY_TONES[0]), before the cover's page paints.
const SKY: Color = Color(10, 63, 156, 255);
/// Written when the window opens, removed when the site paints: still there at the next opening, the last one
/// never painted. It holds how that opening drew (graphics.rs `marker`), and whether its page arrived.
pub const PENDING_FILE: &str = "page-pending";
/// An opening on the graphics card that lasted this long wasn't refused by the compositor: that ends the app within a
/// second or two of its first window.
#[cfg(target_os = "linux")]
const STARTED: Duration = Duration::from_secs(5);
/// The marker is removed (`page_ready`) and moved on (`site_loaded`) from different threads.
static MARKER: Mutex<()> = Mutex::new(());

#[derive(Default)]
pub struct Cover(Mutex<Shown>);

#[derive(Default)]
struct Shown {
    /// It covers the site now.
    covering: bool,
    /// Each showing gets a new one: a late hide meant for an earlier showing does nothing.
    generation: u64,
    /// The cover's page asked to stay (`cover_hold`): the site's paint doesn't lift it, Show it anyway does.
    held: bool,
    /// The window was made hidden (started at login): its opening is marked when it first shows, unless its page
    /// painted before (`opening`).
    mark_when_shown: bool,
    /// The site's page loaded now has asked the app for something (`this_mac`): it runs, painted or not.
    runs: bool,
    /// The page of a window made hidden arrived from its server before the window showed (`site_loaded`).
    arrived: bool,
}

impl Shown {
    fn made_hidden(&mut self) {
        self.mark_when_shown = true;
    }

    fn painted(&mut self) {
        self.mark_when_shown = false;
        self.arrived = false;
    }

    /// The site's page arrived (`site_loaded`): true when the window, made hidden, hasn't shown yet and so has no mark
    /// to move on; its mark says the page arrived when it shows (`showing`).
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    fn arrived_hidden(&mut self) -> bool {
        self.arrived |= self.mark_when_shown;
        self.mark_when_shown
    }

    /// The window shows: the mark to write, the first time for a window made hidden whose page hasn't painted yet.
    /// `marker` is how this opening draws (graphics.rs `marker`): on the graphics card, a page that arrived out of sight
    /// is said arrived (`GPU_LOADED`), as `site_loaded` says it for a window made shown, since its load ended already.
    /// Not with the app layer over it (`layered`), where it can't paint whatever it was drawn with.
    fn showing(&mut self, marker: &'static str, layered: bool) -> Option<&'static str> {
        let arrived = std::mem::take(&mut self.arrived) && !layered;
        let loaded = arrived && matches!(marker, crate::graphics::GPU_LOADING | crate::graphics::GPU_STARTING);
        std::mem::take(&mut self.mark_when_shown).then_some(if loaded { crate::graphics::GPU_LOADED } else { marker })
    }

    /// The site hasn't painted, and not only because its window is out of sight, where a page that runs may never paint.
    fn wants_loading(&self, out_of_sight: bool) -> bool {
        self.covering && !(self.runs && out_of_sight)
    }
}

/// On Linux, Tauri packs a child web view beside the site in the window's GtkBox, never over it (`add_child`'s
/// position and size are ignored there): a cover would take half the window from the site, black where it hasn't
/// painted. There the window's own backdrop covers the moment before the site's first paint, and the cover's
/// bookkeeping still runs without its web view (the server here's late start, the next opening's cache step).
const OVER_THE_SITE: bool = !cfg!(target_os = "linux");

/// Adds the cover to the freshly made main window: showing (the splash) when the window opens a server, hidden and with
/// no size when it opens with no server chosen yet (the app layer's first run covers the window then, ADR 0265).
/// `focused`: the window opens with the keyboard (it doesn't when made at login).
pub fn attach(app: &AppHandle, window: &tauri::Window, splash: bool, focused: bool) -> tauri::Result<()> {
    // Covering from before the cover's web view exists: making it can take seconds (WebView2's first start), and a
    // site that paints meanwhile must still find a cover to step aside from.
    {
        let mut shown = lock(app);
        shown.covering = splash;
        shown.generation += 1;
    }
    if OVER_THE_SITE {
        let size = if splash { main_window::window_points(window)? } else { LogicalSize::new(0.0, 0.0) };
        let on_load = app.clone();
        let cover = WebviewBuilder::new(LABEL, WebviewUrl::App("cover.html".into()))
            // Transparent only where the site shows through it as it fades: a transparent WebView2 shows black, not
            // the web view under it, and drops the color.
            .transparent(!cfg!(target_os = "windows"))
            .background_color(SKY)
            .auto_resize()
            // As the site's (main_window.rs `build`): a focused web view would bring the app forward at login.
            .focused(focused)
            // Its page draws the window's buttons on Windows: it hears how the window is (title_bar.rs).
            .on_page_load(move |_, payload| {
                if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                    crate::title_bar::page_loaded(&on_load, LABEL);
                }
            });
        window.add_child(cover, LogicalPosition::new(0.0, 0.0), size)?;
        // A splash covers from here on, with its buttons when the server won't start: the site under it lets go of the
        // pointer now, not at the next change of what is on top.
        main_window::pointer_to_top(app);
        // The site painted while the cover was being made (or there is no site yet): it steps aside at once.
        if !lock(app).covering {
            if let Some(cover) = app.get_webview(LABEL) {
                let _ = cover.hide();
                let _ = cover.set_size(LogicalSize::new(0.0, 0.0));
                if splash {
                    crate::bench::cover_gone();
                }
                main_window::keep_lights(app);
                main_window::focus_top(app, true);
            }
        }
    }
    // The server here may have stopped at another app's data before there was a window to ask in.
    ask_without_cover(app);
    Ok(())
}

fn lock(app: &AppHandle) -> std::sync::MutexGuard<'_, Shown> {
    app.state::<Cover>().inner().0.lock().unwrap_or_else(|e| e.into_inner())
}

/// The cover is over the site now (the site isn't there for the app layer, `app_layer.rs`).
pub fn covering(app: &AppHandle) -> bool {
    lock(app).covering
}

/// Covers the site now (it is loading a whole page again).
pub fn show(app: &AppHandle) {
    cover(app, false);
}

/// `held`: in the same step, so a paint that comes meanwhile can't lift it.
fn cover(app: &AppHandle, held: bool) {
    let was_shown = {
        let mut shown = lock(app);
        let was_shown = shown.covering;
        shown.generation += 1;
        shown.covering = true;
        // A new page: the cover's page checks it again and holds again if it must.
        shown.held = held;
        // `cover_hold` covers the page that runs; any other cover is over one that loads or was refused.
        shown.runs &= held;
        was_shown
    };
    let Some(cover) = app.get_webview(LABEL) else { return };
    if !was_shown {
        let _ = cover.eval("window.__coverShown?.()");
    }
    // Whatever became of its size while it was hidden, it shows as large as the window.
    if let Some(Ok(size)) = app.get_window(main_window::LABEL).map(|w| main_window::window_points(&w)) {
        let _ = cover.set_size(size);
    }
    let _ = cover.show();
    crate::title_bar::tell(app);
    main_window::keep_lights(app);
    // Typing goes to what shows, not to the page loading behind it (the app layer first, when it is over both).
    main_window::focus_top(app, true);
    crate::app_layer::site_changed(app);
}

/// The site painted: the cover fades and steps aside.
pub fn hide(app: &AppHandle) {
    let generation = {
        let shown = lock(app);
        if !shown.covering || shown.held {
            return;
        }
        shown.generation
    };
    let app = app.clone();
    std::thread::spawn(move || {
        let current = |app: &AppHandle| lock(app).generation == generation;
        let cover = app.get_webview(LABEL);
        if !current(&app) {
            return;
        }
        // On Windows the cover WebView2 is opaque (transparent(false)), so fading the wordmark onto a solid blue
        // backdrop before snapping away only adds 260 ms of dead cold-start latency.
        if !cfg!(target_os = "windows") {
            if let Some(cover) = &cover {
                let _ = cover.eval("window.__coverFade?.()");
                std::thread::sleep(FADE);
            }
        }
        {
            let mut shown = lock(&app);
            if shown.generation != generation {
                return; // shown again meanwhile
            }
            shown.covering = false;
            crate::bench::cover_gone();
            // Under the lock, so a `show` that comes now is queued after these and is never undone by them (both
            // only queue their changes on the event loop).
            if let Some(cover) = &cover {
                let _ = cover.hide();
                // Hidden, it still sits over the site, and macOS hands a drag to the view on top, hidden or not: files
                // dragged into a conversation (from Finder, a screenshot's thumbnail) went to the cover and were lost.
                // With no size it is under nothing; `show` gives it the window's size again.
                let _ = cover.set_size(LogicalSize::new(0.0, 0.0));
            }
        }
        if cover.is_none() {
            // Linux draws none: the layer hears that the site is there all the same.
            crate::app_layer::site_changed(&app);
            return;
        }
        // Hiding a web view lays the window out anew, the buttons back at the title bar's top.
        main_window::keep_lights(&app);
        main_window::focus_top(&app, true);
        crate::app_layer::site_changed(&app);
    });
}

/// The server here answers now at the address the window opens (local_server.rs: it came up, or Tailscale
/// shares it again). The window opens with the app, before that server is up: its first load was refused and
/// left nothing to reload, and the cover's own checks then find the server up and wait for a page that never
/// comes, so while the site hasn't painted, the window asks for it again.
pub fn server_here_ready(app: &AppHandle) {
    if !wants_loading(app) {
        return; // the site painted already, or runs out of sight
    }
    let Some(site) = main_window::site(app) else { return };
    let origin = site.origin().ascii_serialization();
    if !crate::local_server::is_here(app, &origin) || !crate::local_server::answers_within(app, &origin, Duration::ZERO)
    {
        return;
    }
    load_again(app);
}

/// The server here can't start while a page of it is on screen: the cover comes back over it (Try again, Copy
/// details), and loads the page again once it answers.
pub fn over_server_here(app: &AppHandle) {
    if opens_server_here(app) {
        show(app);
        ask_without_cover(app);
    }
}

fn opens_server_here(app: &AppHandle) -> bool {
    main_window::site(app)
        .is_some_and(|site| crate::local_server::is_here(app, &site.origin().ascii_serialization()))
}

/// Where no cover is drawn over the site (Linux), what the cover asks about another app's data is asked on the server's
/// page in the app's settings, instead of leaving the window on a page that was refused. Never over a screen of the
/// app's already there, and never bringing up a window out of sight: it is asked when that one shows (`window_shown`).
fn ask_without_cover(app: &AppHandle) {
    if OVER_THE_SITE
        || crate::local_server::phase(app) != crate::local_server::Phase::Foreign
        || out_of_sight(app)
        || crate::app_layer::route(app).is_some()
        || !opens_server_here(app)
    {
        return;
    }
    let app = app.clone();
    // The window may still be in the making, on this very thread.
    std::thread::spawn(move || {
        use crate::app_layer::{show, Route, Section};
        let _ = show(&app, Route::settings(Some(Section::Server), None));
    });
}

/// The site, once it painted its first screen (apps/web `pageReady`), or a page in its place (the proxy's "back in a
/// moment" while the server restarts, the boot's fallback when the site's files didn't load): each lifts the cover,
/// and only the site's own (`site`) ends the app's opening. `frame`: the page draws the window's buttons (a site that
/// knows `windowButtons`, Windows); a page that doesn't brings the system's title bar back (title_bar.rs).
#[tauri::command]
pub fn page_ready(
    app: AppHandle,
    webview: tauri::Webview,
    site: Option<bool>,
    frame: Option<bool>,
) -> Result<(), String> {
    if webview.label() != main_window::LABEL {
        return Err("only the site says it painted".into());
    }
    main_window::painted();
    // Before the mark goes: a window shown meanwhile writes its mark first (`window_shown`), and this removes it.
    lock(&app).painted();
    if let Some(path) = pending_path(&app) {
        tauri::async_runtime::spawn_blocking(move || {
            if path.exists() {
                let _marker = MARKER.lock();
                let _ = std::fs::remove_file(path);
            }
        });
    }
    if site == Some(true) {
        crate::vitals::painted();
        crate::bench::painted(&app, &webview);
    }
    crate::title_bar::page_painted(&app, frame == Some(true));
    hide(&app);
    // A layer that waited for the site steps aside now (a server just chosen in the first run, ADR 0265).
    crate::app_layer::site_painted(&app);
    Ok(())
}

/// The site's page finished loading (on Linux, on the graphics card, before it painted): when WebKit's own answer for
/// it is the page, the opening's marker says it arrived, so a window that then stays black falls back at the next
/// opening (graphics.rs `decide`). A window made hidden has no marker yet: it says so when it first shows
/// (`window_shown`). A load that failed (offline, the server down, a proxy's error page) leaves it as it was.
pub fn site_loaded(app: &AppHandle, page: &tauri::WebviewWindow) {
    #[cfg(target_os = "linux")]
    {
        use crate::graphics::{GPU_LOADING, GPU_STARTING};
        fn loading(path: &std::path::Path) -> bool {
            std::fs::read_to_string(path).is_ok_and(|m| m == GPU_LOADING || m == GPU_STARTING)
        }
        there_unseen(app, true);
        let Some(path) = pending_path(app) else { return };
        if !lock(app).mark_when_shown && !loading(&path) {
            return;
        }
        let app = app.clone();
        let _ = page.with_webview(move |view| {
            use gtk::prelude::WidgetExt;
            // Under the lock `window_shown` writes the mark in: the window shows either before (its mark is on file)
            // or after (its mark will say the page arrived).
            if !arrived(status_of(&view.inner())) || lock(&app).arrived_hidden() {
                return;
            }
            // Under the app layer it can't paint whatever it was drawn with.
            if !view.inner().is_visible() {
                return;
            }
            let _marker = MARKER.lock();
            if loading(&path) {
                let _ = std::fs::write(&path, crate::graphics::GPU_LOADED);
            }
        });
    }
    #[cfg(not(target_os = "linux"))]
    let _ = (app, page);
}

#[cfg(target_os = "linux")]
fn status_of(view: &webkit2gtk::WebView) -> Option<u32> {
    use webkit2gtk::{URIResponseExt, WebResourceExt, WebViewExt};
    view.main_resource().and_then(|r| r.response()).map(|r| r.status_code())
}

/// On Linux the site's web view is hidden while the app layer shows (`app_layer::hides_site`) or its window is out of
/// sight (started at login), and a hidden page runs no animation frames, so it never says it painted (`page_ready`) and
/// the layer would wait for it for good. There, its page having arrived is what counts. Asked when a page finished
/// loading (`finished`) and when the layer hides the site; a page that was refused, or is still loading, isn't there yet.
#[cfg_attr(not(target_os = "linux"), allow(unused_variables))]
pub fn there_unseen(app: &AppHandle, finished: bool) {
    #[cfg(target_os = "linux")]
    {
        let Some(page) = app.get_webview(main_window::LABEL) else { return };
        let app = app.clone();
        let _ = page.with_webview(move |view| {
            use gtk::prelude::WidgetExt;
            use webkit2gtk::WebViewExt;
            let view = view.inner();
            let blank = view.uri().is_none_or(|u| u.starts_with("about:"));
            if view.is_visible() || (!finished && view.is_loading()) || blank || !arrived(status_of(&view)) {
                return;
            }
            hide(&app);
            crate::app_layer::site_painted(&app);
        });
    }
}

/// The page's HTTP status as WebKit received it says the site's page arrived: an error status is a page too (a
/// proxy's 502 for a server that is down), but never the site's, so it never paints.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn arrived(status: Option<u32>) -> bool {
    status.is_some_and(|s| (200..=399).contains(&s))
}

/// This opening's page arrived on the graphics card and never painted: its window may be black.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn unpainted_on_gpu(app: &AppHandle) -> bool {
    pending_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .is_some_and(|m| m == crate::graphics::GPU_LOADED)
}

fn pending_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join(PENDING_FILE))
}

/// The main window was just made: when the last opening never painted, its web cache goes first (the site is
/// asked for again once it is gone), and this opening is marked until the site paints. A window made hidden
/// (`shown` false, started at login) is marked when it first shows (`window_shown`): out of sight its page may never
/// paint (macOS and Linux draw nothing for a window that isn't on screen), and that mark would have the next opening
/// clear the web cache and, on Linux, give up the graphics card.
pub fn opening(app: &AppHandle, shown: bool) {
    let Some(path) = pending_path(app) else { return };
    if path.exists() {
        crate::health::note(app, "the last opening never painted: clearing the web cache");
        let handle = app.clone();
        clear_http_cache(app, move || load_again(&handle));
    }
    if shown {
        mark(app, &path, crate::graphics::marker());
    } else {
        // The last opening's mark did its work above: left there, every login would clear the cache until a window shows.
        let _ = std::fs::remove_file(&path);
        lock(app).made_hidden();
    }
}

/// Writes the opening's mark as a window first shows. On the graphics card it moves on once the app got through its first
/// seconds (`started`).
#[cfg_attr(not(target_os = "linux"), allow(unused_variables))]
fn mark(app: &AppHandle, path: &std::path::Path, marker: &str) {
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(path, marker);
    #[cfg(target_os = "linux")]
    if marker == crate::graphics::GPU_STARTING {
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(STARTED);
            started(&app);
        });
    }
}

/// The app got through its first seconds on the graphics card, or is quitting as asked: had the compositor refused its
/// windows, it would have ended by itself before (graphics.rs `GPU_STARTING`).
#[cfg(target_os = "linux")]
pub fn started(app: &AppHandle) {
    let Some(path) = pending_path(app) else { return };
    let _marker = MARKER.lock();
    if std::fs::read_to_string(&path).is_ok_and(|m| m == crate::graphics::GPU_STARTING) {
        let _ = std::fs::write(&path, crate::graphics::GPU_LOADING);
    }
}

/// The main window shows (main_window.rs `front`): a window made hidden is marked now, once, unless its page painted.
/// What wasn't asked while it was out of sight is asked now (`ask_without_cover`).
pub fn window_shown(app: &AppHandle) {
    let layered = crate::app_layer::shown(app);
    {
        let mut shown = lock(app);
        // Written under the lock: a paint that comes now removes the mark after it, never before (`page_ready`).
        if let Some(marker) = shown.showing(crate::graphics::marker(), layered) {
            if let Some(path) = pending_path(app) {
                mark(app, &path, marker);
            }
        }
    }
    ask_without_cover(app);
}

/// The site's page asked the app for something (main_window.rs `this_mac`).
pub fn site_runs(app: &AppHandle) {
    lock(app).runs = true;
}

/// The main window was made at login and hasn't shown yet (nor its page painted, which only Windows does out of sight).
pub fn never_shown(app: &AppHandle) -> bool {
    lock(app).mark_when_shown
}

/// The main window isn't on screen (closed to the tray, made at login and not opened yet), or isn't there.
fn out_of_sight(app: &AppHandle) -> bool {
    !app.get_window(main_window::LABEL).is_some_and(|w| w.is_visible().unwrap_or(true))
}

/// The site is still to come: its page was refused, is loading, or is stuck under the cover.
pub fn wants_loading(app: &AppHandle) -> bool {
    // Asked before the lock: the main thread answers, and it may be waiting for that lock.
    let out_of_sight = out_of_sight(app);
    lock(app).wants_loading(out_of_sight)
}

/// The cover shows over the site and checks the server itself (src/cover/main.ts), which it doesn't out of sight.
pub fn checks(app: &AppHandle) -> bool {
    OVER_THE_SITE && !out_of_sight(app)
}

/// The site, from its server again (a first load that never arrived leaves nothing to reload).
pub fn load_again(app: &AppHandle) {
    if let (Some(page), Some(url)) = (app.get_webview(main_window::LABEL), main_window::first_page(app)) {
        let _ = page.navigate(url);
    }
}

/// Empties the web views' HTTP caches (on disk and in memory), never their cookies or the sites' storage, then
/// runs `then`. On macOS that is the default website data store's, which every web view of the app uses.
#[cfg(target_os = "macos")]
fn clear_http_cache(app: &AppHandle, then: impl FnOnce() + Send + 'static) {
    use block2::RcBlock;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use std::sync::Mutex;

    let then = Mutex::new(Some(then));
    let _ = app.run_on_main_thread(move || {
        // SAFETY: WebKit's data store, on the main thread; the strings, set and date are autoreleased objects
        // used right here, and the block is copied by WebKit and called once on the main thread.
        unsafe {
            let store: *mut AnyObject = msg_send![class!(WKWebsiteDataStore), defaultDataStore];
            let kinds: [*mut AnyObject; 2] = [
                msg_send![class!(NSString), stringWithUTF8String: c"WKWebsiteDataTypeDiskCache".as_ptr()],
                msg_send![class!(NSString), stringWithUTF8String: c"WKWebsiteDataTypeMemoryCache".as_ptr()],
            ];
            let since: *mut AnyObject = msg_send![class!(NSDate), distantPast];
            if store.is_null() || kinds.iter().any(|k| k.is_null()) || since.is_null() {
                if let Some(then) = then.lock().ok().and_then(|mut t| t.take()) {
                    then();
                }
                return;
            }
            let set: *mut AnyObject = msg_send![class!(NSSet), setWithObjects: kinds.as_ptr(), count: kinds.len()];
            let done = RcBlock::new(move || {
                if let Some(then) = then.lock().ok().and_then(|mut t| t.take()) {
                    then();
                }
            });
            let _: () = msg_send![store, removeDataOfTypes: set, modifiedSince: since, completionHandler: &*done];
        }
    });
}

#[cfg(not(target_os = "macos"))]
fn clear_http_cache(_app: &AppHandle, then: impl FnOnce() + Send + 'static) {
    then();
}

/// The cover: load the site again (the cover stays until it paints): the server is reachable again after it
/// wasn't, or it answers and the page never painted. `fresh`: with the web cache cleared first.
#[tauri::command]
pub fn cover_retry(
    app: AppHandle,
    webview: tauri::Webview,
    fresh: Option<bool>,
    why: Option<String>,
) -> Result<(), String> {
    if webview.label() != LABEL {
        return Err("only the cover asks this".into());
    }
    let page = app.get_webview(main_window::LABEL).ok_or("no site")?;
    // A first load that never arrived leaves nothing to reload: go to the server again.
    let url = main_window::first_page(&app).ok_or("no server chosen")?;
    if let Some(why) = why.as_deref().filter(|w| w.len() <= 80) {
        let how = if fresh == Some(true) { " with the web cache cleared" } else { "" };
        crate::health::note(&app, &format!("{why}: loading again{how}"));
    }
    if fresh == Some(true) {
        // The page the window was made on may itself be the one that never paints.
        main_window::painted();
        let handle = app.clone();
        clear_http_cache(&app, move || load_again(&handle));
        return Ok(());
    }
    page.navigate(url).map_err(|e| e.to_string())
}

/// The cover: the server open now answers at another port of its own name (its 421 `server.moved`, which
/// `checkServer` follows): the app's list keeps that address in the old one's place, and the window opens it there.
#[tauri::command]
pub fn cover_moved(app: AppHandle, webview: tauri::Webview, to: String) -> Result<(), String> {
    if webview.label() != LABEL {
        return Err("only the cover asks this".into());
    }
    let site = main_window::site(&app).ok_or("no server chosen")?;
    let to = crate::servers::origin_of(&to).ok_or("not an address")?;
    let next: tauri::Url = to.parse().map_err(|_| "not an address")?;
    if !main_window::port_move(&next, &site) {
        return Err("not another port of the same server".into());
    }
    crate::health::note(&app, "the server answers at another port now: opening it there");
    crate::servers::replace(&app, &site.origin().ascii_serialization(), &to);
    let page = app.get_webview(main_window::LABEL).ok_or("no site")?;
    page.navigate(next).map_err(|e| e.to_string())
}

/// The cover: which server the window opens, to ask whether it answers and to name it when it doesn't.
#[tauri::command]
pub fn cover_server(app: AppHandle, webview: tauri::Webview) -> Result<Option<String>, String> {
    if webview.label() != LABEL {
        return Err("only the cover asks this".into());
    }
    Ok(main_window::site(&app).map(|s| s.origin().ascii_serialization()))
}

/// The cover's Copy details over a server other than the one here: the window's own story (the app's version, the
/// server it opens, what the cover did, from `window.log`), never the server here's. Async: it reads files.
#[tauri::command]
pub async fn cover_details(app: AppHandle, webview: tauri::Webview) -> Result<String, String> {
    if webview.label() != LABEL {
        return Err("only the cover asks this".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let server = main_window::site(&app).map(|s| s.origin().ascii_serialization()).unwrap_or_default();
        let log = app
            .path()
            .app_log_dir()
            .ok()
            .and_then(|d| std::fs::read_to_string(d.join(crate::health::FILE)).ok())
            .unwrap_or_default();
        window_details(&crate::graphics::details(&app), &server, &log)
    })
    .await
    .map_err(|e| e.to_string())
}

/// What the window's Copy details says: the system details line, the server, the last lines of `window.log`.
pub fn window_details(details: &str, server: &str, log: &str) -> String {
    let lines: Vec<&str> = log.lines().collect();
    let tail = lines[lines.len().saturating_sub(40)..].join("\n");
    format!("{details}\nserver: {server}\n\nwindow.log:\n{tail}\n")
}

/// The cover: the person chose to see the page as it is ("Mostrar assim mesmo"), after it didn't open.
#[tauri::command]
pub fn cover_hide(app: AppHandle, webview: tauri::Webview) -> Result<(), String> {
    if webview.label() != LABEL {
        return Err("only the cover asks this".into());
    }
    crate::health::note(&app, "the page never painted: shown as it is, by hand");
    lock(&app).held = false;
    // A page that never said it painted may draw no window buttons: the system's come back with their bar.
    crate::title_bar::page_unknown(&app, "the page shows as it is");
    hide(&app);
    Ok(())
}

/// The cover: the server open now speaks an app API this app doesn't (cover/main.ts `checkVersion`). It covers the
/// page (again, when the page painted first) and stays until Show it anyway or another page.
#[tauri::command]
pub fn cover_hold(app: AppHandle, webview: tauri::Webview) -> Result<(), String> {
    if webview.label() != LABEL {
        return Err("only the cover asks this".into());
    }
    crate::health::note(&app, "the server's app API isn't this app's: the cover stays");
    cover(&app, true);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_made_hidden_is_marked_when_it_first_shows_unless_its_page_painted() {
        let mut shown = Shown::default();
        assert_eq!(shown.showing("cpu", false), None, "a window made shown was marked when it was made");
        shown.made_hidden();
        assert_eq!(shown.showing("cpu", false), Some("cpu"), "made hidden: marked when it first shows");
        assert_eq!(shown.showing("cpu", false), None, "only the first showing");
        shown.made_hidden();
        shown.painted();
        assert_eq!(shown.showing("cpu", false), None, "its page painted out of sight: nothing is left to check");
    }

    #[test]
    fn a_page_that_arrived_out_of_sight_is_said_arrived_when_its_window_shows() {
        use crate::graphics::{GPU_LOADED, GPU_LOADING, GPU_STARTING};
        let mut shown = Shown::default();
        shown.made_hidden();
        assert!(shown.arrived_hidden(), "no mark yet: the arrival waits for the showing");
        // Its load ended before the mark was written: the mark says it arrived, so a window that stays black falls
        // back at the next opening (graphics.rs `decide`) and `unpainted_on_gpu` holds now.
        assert_eq!(shown.showing(GPU_STARTING, false), Some(GPU_LOADED));
        assert!(!shown.arrived_hidden(), "shown: the mark on file moves on, as for a window made shown");
        // Not arrived (offline, the server down): loading, which never falls back.
        shown.made_hidden();
        assert_eq!(shown.showing(GPU_LOADING, false), Some(GPU_LOADING));
        // Under the app layer (the settings opened from the tray) it can't paint: loading too, so closing them doesn't
        // take it for a black window.
        shown.made_hidden();
        shown.arrived_hidden();
        assert_eq!(shown.showing(GPU_LOADING, true), Some(GPU_LOADING));
        // On the CPU there is nothing to fall back from.
        shown.made_hidden();
        shown.arrived_hidden();
        assert_eq!(shown.showing("cpu", false), Some("cpu"));
        // An arrival before a paint says nothing to a later window.
        shown.made_hidden();
        shown.arrived_hidden();
        shown.painted();
        shown.made_hidden();
        assert_eq!(shown.showing(GPU_LOADING, false), Some(GPU_LOADING));
    }

    #[test]
    fn a_page_that_runs_out_of_sight_is_not_loaded_again() {
        let mut shown = Shown { covering: true, ..Shown::default() };
        assert!(shown.wants_loading(true), "refused at login: it loads again");
        shown.runs = true;
        assert!(!shown.wants_loading(true), "it runs, and paints when its window shows");
        assert!(shown.wants_loading(false), "on screen it should have painted");
        shown.covering = false;
        assert!(!shown.wants_loading(false));
    }

    #[test]
    fn the_windows_own_details() {
        let log: String = (1..=50).map(|n| format!("{n} 0.6.0 step {n}\n")).collect();
        let text = window_details("agentes.chat 0.6.0 · macOS 15.1", "https://chat.example.com", &log);
        assert!(text.starts_with("agentes.chat 0.6.0 · macOS 15.1\nserver: https://chat.example.com\n"));
        // The last 40 lines only.
        assert!(text.contains("11 0.6.0 step 11") && !text.contains("\n10 0.6.0 step 10"));
        assert!(window_details("agentes.chat 0.6.0 · macOS 15.1", "", "").ends_with("window.log:\n\n"));
    }

    #[test]
    fn only_the_sites_own_answer_says_the_page_arrived() {
        assert!(!arrived(None));
        assert!(!arrived(Some(0)));
        assert!(arrived(Some(200)));
        assert!(arrived(Some(304)));
        assert!(!arrived(Some(404)));
        assert!(!arrived(Some(502)));
    }
}
