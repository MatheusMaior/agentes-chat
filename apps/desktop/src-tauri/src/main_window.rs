//! The main window: the server open now, inside the app (agentes.chat, or a server of the person's own,
//! `servers.rs`). It loads the server's pages itself, so every change to the web shows here at once, and
//! gets no access to this computer: no app command, only dragging the window by its title bar and `this_mac`
//! (capabilities/main.json, and the same one added at runtime for another server's origin). Links to
//! anywhere else open in the person's browser, and so does social sign-in (Google and Apple refuse embedded
//! web views; on macOS the system's sign-in sheet, `sign_in_sheet.rs`): the site hands the session back through
//! `/desktop/sign-in` and `/desktop/signed-in`
//! (apps/server desktop-sign-in.ts). What the site may ask of this computer is `this_mac` (see `Bridge`).

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, PermissionKind, PermissionResponse};
use tauri::window::Color;
use tauri::{AppHandle, Emitter, Manager, Theme, Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;

use crate::comeback::Opens;
use crate::notices::Notice;
use crate::servers;

pub const LABEL: &str = "main";

/// The site sends social sign-in here: it must open in the browser, never in the window.
const BROWSER_SIGN_IN: &str = "/desktop/sign-in";
/// The site comes here once the browser handed the session over: the window comes to the front.
const SIGNED_IN: &str = "/desktop/signed-in";
/// The help pages: background reading opens in the browser, never in place of the conversation.
const HELP: &str = "/help/";
/// The server's page that posts its GitHub App manifest to github.com (ADR 0156): the window would hand that post to
/// the browser without its form, so the whole page opens there.
const GITHUB_APP_MANIFEST: &str = "/api/app/github-app/manifest/start";
/// The server's page that sends a person to GitHub to link their account, with a one-time sign-in for the browser: in
/// the window it would trade that sign-in, then hand GitHub to the browser and stay on "Signing in…" for good.
const GITHUB_LINK: &str = "/api/app/github-app/link/start";
/// A public Drive link at the server's own address (ADR 0302): a page for anyone, which the app has no screen for, or
/// one the server sends on to its content address.
const PUBLIC_LINKS: [&str; 2] = ["/s/", "/api/public-drive/"];
/// Cloudflare Turnstile, the bot check of the site's sign-in pages: its frame loads inside the page. On macOS and
/// Linux the web view asks about frames too, so sent outside it would open a tab on every sign-in page and never
/// load in the window.
const BOT_CHECK_HOST: &str = "challenges.cloudflare.com";

/// The server the window loads: the one open now (`servers.json`); None before the first run chose one.
pub fn site(app: &AppHandle) -> Option<Url> {
    servers::current(app)
}

fn public_link(path: &str) -> bool {
    PUBLIC_LINKS.iter().any(|link| path.starts_with(link))
}

fn same_site(url: &Url, site: &Url) -> bool {
    url.scheme() == site.scheme()
        && url.host_str() == site.host_str()
        && url.port_or_known_default() == site.port_or_known_default()
}

/// A call's microphone, camera and screen go only to the server open now, never to another page the window shows
/// (the bot check's): allowed without the web view's own prompt (the system's per-app prompt still shows once), and
/// refused anywhere else. Every other permission keeps the web view's own behavior.
fn media_permission(kind: PermissionKind, page: Option<&Url>, site: Option<&Url>) -> PermissionResponse {
    match kind {
        PermissionKind::Microphone | PermissionKind::Camera | PermissionKind::DisplayCapture => match (page, site) {
            (Some(page), Some(site)) if same_site(page, site) => PermissionResponse::Allow,
            _ => PermissionResponse::Deny,
        },
        _ => PermissionResponse::Default,
    }
}

/// This computer's system, as `window.__agentesDesktop.platform` names it for the site.
pub const PLATFORM: &str = if cfg!(target_os = "macos") {
    "mac"
} else if cfg!(target_os = "windows") {
    "windows"
} else {
    "linux"
};

/// Whether agents may work on this computer for `origin`: any server elsewhere, agentes.chat included (people bring
/// their own computers there too), never a server on this computer itself, the server here included at its
/// Tailscale address (`server_here`: its own computer is set up with it).
/// Another server on this computer at its address for people is `discover::served_here`, which asks it.
pub fn agents_here(origin: &str, server_here: bool) -> bool {
    !servers::is_loopback(origin) && !server_here
}

/// What a navigation in the window does.
#[derive(Debug, PartialEq)]
enum Route {
    /// Stays in the window.
    Stay,
    /// Stays, and the window comes to the front (signed in from the browser).
    Front,
    /// Opens in the person's browser (or their mail app) instead.
    Outside,
    /// Loads inside the site's page and nowhere else: the server's support chat, framed in its side panel (the web
    /// view asks about frames too on macOS and Linux). A new window from it opens in the browser. The handler gets
    /// only the address, never whether it is a frame: a same-window link there would stay too, and the site has none.
    Frame,
    /// Goes nowhere: a scheme the system would hand to some other app (file:, smb:, an app's own links), which a
    /// page or a link someone wrote must never be able to launch.
    Drop,
}

/// Schemes the system may open for the window: the web, mail, and this app's own links (`deep_link.rs`
/// checks those again when they come back).
fn outside_or_drop(url: &Url) -> Route {
    match url.scheme() {
        "http" | "https" | "mailto" | crate::deep_link::SCHEME => Route::Outside,
        _ => Route::Drop,
    }
}

/// `chat`: the origin of the server's support chat, once the site asked for it (`supportChat`).
fn route(url: &Url, site: &Url, chat: Option<&str>) -> Route {
    match url.scheme() {
        "http" | "https" if same_site(url, site) => match url.path() {
            BROWSER_SIGN_IN | GITHUB_APP_MANIFEST | GITHUB_LINK => Route::Outside,
            SIGNED_IN => Route::Front,
            path if path.starts_with(HELP) || public_link(path) => Route::Outside,
            _ => Route::Stay,
        },
        "https" if url.host_str() == Some(BOT_CHECK_HOST) && url.port().is_none() => Route::Stay,
        "http" | "https" if chat.is_some_and(|c| url.origin().ascii_serialization() == c) => Route::Frame,
        "http" | "https" => Route::Outside,
        // The site's own previews (sandboxed HTML, PDFs) load from these.
        "blob" | "data" | "about" => Route::Stay,
        _ => outside_or_drop(url),
    }
}

/// Whether `url` is another https port of `site`'s own host name: where a server on someone's computer sends a page
/// once it moved there (apps/server native-hosts.ts).
pub fn port_move(url: &Url, site: &Url) -> bool {
    url.scheme() == "https"
        && site.scheme() == "https"
        && url.host_str().is_some()
        && url.host_str() == site.host_str()
        && url.port_or_known_default() != site.port_or_known_default()
}

/// The route for `url` against the server open now; with none, only the blank page the window opens with stays in it
/// (the window exists before any server is chosen: the app layer's first run is over it, ADR 0265).
fn route_now(app: &AppHandle, url: &Url) -> Route {
    match site(app) {
        // The server open now sends its page to another port of its name while it loads: it moved there. The cover
        // asks it and follows (`cover_moved`); a browser tab would leave the window loading forever.
        Some(site) if port_move(url, &site) && crate::cover::covering(app) => Route::Drop,
        Some(site) => {
            let chat = support_chat_of(app, &site.origin().ascii_serialization());
            route(url, &site, chat.as_deref())
        }
        None if url.as_str() == BLANK => Route::Stay,
        None => outside_or_drop(url),
    }
}

/// What the window's site web view loads while no server is chosen yet.
const BLANK: &str = "about:blank";

fn open_outside(app: &AppHandle, url: &Url) {
    if url.as_str().len() > 8192 || outside_or_drop(url) == Route::Drop {
        return;
    }
    // The server's own social sign-in: the system's sign-in sheet, which closes itself once done (sign_in_sheet.rs).
    #[cfg(target_os = "macos")]
    if url.path() == BROWSER_SIGN_IN
        && matches!(url.scheme(), "http" | "https")
        && site(app).is_some_and(|site| same_site(url, &site))
    {
        crate::sign_in_sheet::open(app, url.clone());
        return;
    }
    // A page of the server here at its address for people (a link the site hands out): this computer opens it at its
    // loopback address, in the window (ADR 0265 §5), never in a browser that may not reach the tailnet. What goes to the
    // browser by design (a provider's sign-in, GitHub's, help) still does.
    let by_design = matches!(
        url.path(),
        BROWSER_SIGN_IN | GITHUB_APP_MANIFEST | GITHUB_LINK
    ) || url.path().starts_with(HELP)
        || public_link(url.path());
    if !by_design && crate::local_server::is_people_page(app, url) {
        let (app, url) = (app.clone(), url.clone());
        std::thread::spawn(move || {
            let _ = show_url(&app, url);
        });
        return;
    }
    let _ = app.opener().open_url(url.as_str(), None::<&str>);
}

/// What the window shows before the site paints: the site's own background (packages/ui tokens.css `--side`),
/// never the web view's white. Follows the system's light/dark (lib.rs updates it on `ThemeChanged`).
pub fn backdrop(theme: Theme) -> Color {
    match theme {
        Theme::Dark => Color(10, 10, 9, 255),
        _ => Color(248, 248, 246, 255),
    }
}

/// Where `url` goes inside the page that is already there: the site's router (`__agentesNavigate`,
/// apps/web __root.tsx) moves without loading the page again; before the site is up, a plain load.
fn go_in_page(url: &Url) -> Option<String> {
    let mut path = url.path().to_string();
    if let Some(query) = url.query() {
        path.push('?');
        path.push_str(query);
    }
    if let Some(fragment) = url.fragment() {
        path.push('#');
        path.push_str(fragment);
    }
    if path == "/" {
        return None; // the root: only the window comes, as the person left it
    }
    let path = serde_json::to_string(&path).ok()?;
    Some(format!("(window.__agentesNavigate || ((p) => location.assign(p)))({path})"))
}

/// The window on `url`, a page of a server in the list, which becomes the one open now. Another server than
/// the page shows, or a page whose fragment carries a one-time secret (the router keeps fragments in its
/// history), loads as a whole page.
pub fn show_url(app: &AppHandle, url: Url) -> Result<(), String> {
    let url = crate::local_server::page_here(app, url);
    let origin = url.origin().ascii_serialization();
    if !servers::get(app).servers.contains(&origin) {
        return Err("not a server of this app".into());
    }
    if site(app).map(|s| s.origin().ascii_serialization()).as_deref() != Some(origin.as_str()) {
        servers::choose(app, &origin);
    }
    if let Some(page) = app.get_webview(LABEL) {
        let shows_it = page.url().is_ok_and(|u| same_site(&u, &url));
        // Under its cover the page never painted (the server was down, its load failed): asked for again, it is a
        // retry (the settings' Try again), so it loads again rather than only bringing the window up. One that runs out
        // of sight stays: loaded again, it would lose the call it is ringing.
        if !shows_it || url.fragment().is_some() || crate::cover::wants_loading(app) {
            page.navigate(url).map_err(|e| e.to_string())?;
            return front(app);
        }
    }
    open(app, Some(url))
}

/// The server here left the address `old` (its port was taken): a window still on it goes to the server open
/// now, shown or not, so it never stays on whatever answers at the old port.
pub fn follow_move(app: &AppHandle, old: &str) {
    let Some(page) = app.get_webview(LABEL) else { return };
    if page.url().is_ok_and(|u| u.origin().ascii_serialization() == old) {
        if let Some(site) = site(app) {
            let _ = page.navigate(site);
        }
    }
}

/// Shows the window (made on first use), on `url` when given (a page of the server open now).
pub fn open(app: &AppHandle, url: Option<Url>) -> Result<(), String> {
    let site = site(app).ok_or("no server chosen yet")?;
    let url = url.filter(|u| same_site(u, &site));
    // The window holds three web views (the site, the app's cover and the app layer over it), so it is found by its
    // parts. Already open: never a reload (where the person was, drafts, scroll stay), only the route moves; a window
    // made before any server was chosen loads the site now.
    if let Some(page) = app.get_webview(LABEL) {
        if page.url().is_ok_and(|u| u.scheme() == "about") {
            page.navigate(url.unwrap_or(site)).map_err(|e| e.to_string())?;
        } else if let Some(js) = url.as_ref().and_then(go_in_page) {
            page.eval(js).map_err(|e| e.to_string())?;
        }
        return front(app);
    }
    build(app, Some(url.unwrap_or(site)), Opens::Front)?;
    front(app)
}

/// Started at login (lib.rs): the window made hidden on the server open now, so its page runs as it does closed to
/// the tray (conversations live, notifications, the badge) and opening the app shows it already loaded.
pub fn load_hidden(app: &AppHandle) -> Result<(), String> {
    come_back(app, Opens::Hidden, None)
}

/// The window as it was before the app updated itself (comeback.rs), on `page`, or on the first run with no server
/// chosen yet: never in front, nor with the keyboard.
pub fn come_back(app: &AppHandle, opens: Opens, page: Option<Url>) -> Result<(), String> {
    if app.get_webview(LABEL).is_some() {
        return Ok(());
    }
    let site = site(app);
    let page = page.filter(|u| site.as_ref().is_some_and(|s| same_site(u, s))).or_else(|| site.clone());
    if opens == Opens::Hidden {
        build(app, page, opens)?;
    } else {
        #[cfg(target_os = "windows")]
        let in_use = crate::comeback::window_in_use();
        crate::background::showing(app);
        build(app, page, opens)?;
        OPENED.store(true, Ordering::Relaxed);
        let window = app.get_window(LABEL).ok_or("window not found")?;
        #[cfg(target_os = "linux")]
        crate::comeback::show_behind(&window);
        if site.is_none() {
            crate::app_layer::show_in_place(app, crate::app_layer::Route::first_run(None))?;
        }
        // Made on screen and then minimized: none of the systems makes a window minimized.
        if opens == Opens::Minimized {
            let _ = window.minimize();
        } else {
            crate::cover::window_shown(app);
        }
        #[cfg(target_os = "windows")]
        crate::comeback::settle_behind(&window, in_use);
    }
    // After it is made: before its cover is, a page on its way reads as one that is there.
    if let Some(site) = site.filter(|_| opens != Opens::Behind) {
        load_until_there(app, &site);
    }
    Ok(())
}

/// The window was on screen since the app started.
static OPENED: AtomicBool = AtomicBool::new(false);

pub fn was_opened() -> bool {
    OPENED.load(Ordering::Relaxed)
}

/// The page the window was made on, until it paints: one that was refused (the server here still starting) is asked for
/// again, not the server's first page.
static MADE_ON: Mutex<Option<Url>> = Mutex::new(None);

/// Where a load that never arrived goes again: the page the window was made on, or the server open now.
pub fn first_page(app: &AppHandle) -> Option<Url> {
    let site = site(app)?;
    let made_on = MADE_ON.lock().unwrap_or_else(|e| e.into_inner()).clone();
    Some(made_on.filter(|u| same_site(u, &site)).unwrap_or(site))
}

/// The site painted (`cover::page_ready`).
pub fn painted() {
    *MADE_ON.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

/// How often the server is asked while the page of a window made at login isn't there.
const REACH_AGAIN: Duration = Duration::from_secs(5);
/// How long that page has to load before it is loaded again; twice as long each time, up to `LOAD_TIME_MOST`.
const LOAD_TIME: Duration = Duration::from_secs(15);
const LOAD_TIME_MOST: Duration = Duration::from_secs(300);

/// At login the network is often not up yet: the page is refused, and out of sight nothing asks for it again (the cover
/// checks only while it shows, and Linux draws none). So it loads again until it is there: at once when the server
/// answers after it didn't, or when it answers and the page still didn't come. The server here says itself when it is up
/// (cover.rs `server_here_ready`).
fn load_until_there(app: &AppHandle, site: &Url) {
    if crate::local_server::is_here(app, &site.origin().ascii_serialization()) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let mut loads = Loads::new(Instant::now());
        loop {
            std::thread::sleep(REACH_AGAIN);
            if app.get_webview(LABEL).is_none() || !crate::cover::wants_loading(&app) {
                return;
            }
            if crate::cover::checks(&app) {
                continue;
            }
            let answers = self::site(&app).is_some_and(|site| crate::workspaces::answers(&site));
            // Asked again, as the answer can take seconds: a page that came meanwhile stays.
            if loads.again(answers, Instant::now()) && crate::cover::wants_loading(&app) {
                crate::cover::load_again(&app);
            }
        }
    });
}

/// When a page that isn't there loads again (`load_until_there`).
struct Loads {
    last: Instant,
    /// How long the last one has.
    time: Duration,
    /// The server didn't answer since: the page was refused too.
    refused: bool,
}

impl Loads {
    fn new(now: Instant) -> Self {
        Loads { last: now, time: LOAD_TIME, refused: false }
    }

    /// The server was asked at `now`, and the page isn't there: whether to load it again.
    fn again(&mut self, answers: bool, now: Instant) -> bool {
        self.refused |= !answers;
        // One refused goes again at once, but a network that comes and goes never cuts the next ones short.
        let first = self.time == LOAD_TIME;
        let least = match self.refused {
            true if first => Duration::ZERO,
            true => LOAD_TIME,
            false => self.time,
        };
        if !answers || now.duration_since(self.last) < least {
            return false;
        }
        *self = Loads { last: now, time: (self.time * 2).min(LOAD_TIME_MOST), refused: false };
        true
    }
}

/// The main window exists: made now when it doesn't, on the server open now, or blank before any is chosen (the app
/// layer's first run fills it). Shows nothing by itself.
pub fn ensure_window(app: &AppHandle) -> Result<(), String> {
    if app.get_webview(LABEL).is_some() {
        return Ok(());
    }
    build(app, site(app), Opens::Front)
}

/// The site moves to `url`, a page of the server it shows (the app layer's settings list): in the page, or a whole
/// load when the site isn't up yet.
pub fn go_to(app: &AppHandle, url: Url) -> Result<(), String> {
    let page = app.get_webview(LABEL).ok_or("no window")?;
    let shows_it = page.url().is_ok_and(|u| same_site(&u, &url));
    match go_in_page(&url).filter(|_| shows_it) {
        Some(js) => page.eval(js).map_err(|e| e.to_string())?,
        None => page.navigate(url).map_err(|e| e.to_string())?,
    }
    front(app)
}

/// Enlarges macOS `NSURLCache.sharedURLCache` (default is tiny ~4 MiB RAM / ~20 MiB disk) so WebKit keeps
/// bundled JS chunks, fonts, avatars, and API responses hot across conversation switches.
#[cfg(target_os = "macos")]
fn tune_url_cache() {
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject};
    // SAFETY: `NSURLCache.sharedURLCache` is standard Foundation API; null-checked before messaging.
    unsafe {
        let Some(cls) = AnyClass::get(c"NSURLCache") else {
            return;
        };
        let cache: *mut AnyObject = msg_send![cls, sharedURLCache];
        if cache.is_null() {
            return;
        }
        let mem: usize = 64 * 1024 * 1024;
        let disk: usize = 256 * 1024 * 1024;
        let cur_mem: usize = msg_send![cache, memoryCapacity];
        if cur_mem < mem {
            let _: () = msg_send![cache, setMemoryCapacity: mem];
        }
        let cur_disk: usize = msg_send![cache, diskCapacity];
        if cur_disk < disk {
            let _: () = msg_send![cache, setDiskCapacity: disk];
        }
    }
}

/// Where each download under way goes, oldest first: macOS says only its address when it ends, and the same address may
/// be under way twice.
static DOWNLOADS: Mutex<Vec<(Url, PathBuf)>> = Mutex::new(Vec::new());

pub fn downloading() -> bool {
    !DOWNLOADS.lock().unwrap_or_else(|e| e.into_inner()).is_empty()
}

/// Makes the window, its site web view on `page` (blank when None), the cover and its bookkeeping; one that isn't
/// `Front` never takes the keyboard, and a hidden one is out of sight until `front`. On Linux only `Front` shows here
/// (`comeback::show_behind`).
fn build(app: &AppHandle, page: Option<Url>, opens: Opens) -> Result<(), String> {
    let splash = page.is_some();
    *MADE_ON.lock().unwrap_or_else(|e| e.into_inner()) = page.clone();
    let start = match page {
        Some(page) => page,
        None => BLANK.parse().map_err(|_| "not a URL")?,
    };
    #[cfg(target_os = "macos")]
    tune_url_cache();
    let origin = start.origin().ascii_serialization();
    let cache_preload = if matches!(start.scheme(), "http" | "https")
        && (!crate::local_server::is_here(app, &origin) || crate::local_server::is_running(app))
    {
        crate::cache::preload_script(app, &origin)
    } else {
        String::new()
    };
    let on_nav = app.clone();
    let on_new = app.clone();
    let on_download = app.clone();
    let on_load = app.clone();
    let on_title = app.clone();
    let on_permission = app.clone();
    let saved = crate::window_state::load(app);
    let size = (saved.width.unwrap_or(1240.0), saved.height.unwrap_or(800.0));
    let place = crate::window_state::restore(app, &saved, size.0, size.1);
    let version = app.package_info().version.to_string();
    // The popover is made at start, so it already knows the system's appearance.
    let theme = app
        .get_webview_window("popover")
        .and_then(|w| w.theme().ok())
        .unwrap_or(Theme::Light);
    let builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(start))
        .title("agentes.chat")
        .visible(opens == Opens::Front || (opens != Opens::Hidden && !cfg!(target_os = "linux")))
        // Otherwise it takes no focus: wry brings the whole app forward on a Mac for a focused web view, over what the
        // person types in as they log in. On Linux the window manager would keep the keyboard from its first showing.
        .focused(opens == Opens::Front || cfg!(target_os = "linux"))
        .min_inner_size(960.0, 600.0)
        // As the person left it (window_state.rs), on a screen that is still there.
        .inner_size(place.map_or(size.0, |p| p.width), place.map_or(size.1, |p| p.height))
        .prevent_overflow()
        // Two web views share the window (the site and the cover): each follows its size.
        .auto_resize()
        // Files dragged from Finder (into a conversation, the Drive) and drags inside the page go to the site;
        // Tauri's own drop handling would take every drag first and the page would get nothing.
        .disable_drag_drop_handler()
        .background_color(backdrop(theme))
        // Hidden, the page keeps running (macOS 14+), as Slack's: conversations stay live, the Dock badge
        // stays right, and coming back finds it as it was.
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
        // The window's name is the page's ("#loja · Acme"): the Window menu, Mission Control, VoiceOver.
        .on_document_title_changed(move |_, title| {
            // Kept for when the app layer steps aside; while it names the window itself, the site's waits.
            if !crate::app_layer::site_title(&on_title, &title) {
                return;
            }
            if let Some(window) = on_title.get_window(LABEL) {
                let _ = window.set_title(window_title(&title));
                // A new title lays the title bar out anew, the buttons back at its top.
                keep_lights(&on_title);
            }
        })
        // The site knows it is in the app and on which system (its own title bar, sign-in through the
        // browser, the device's name in its words), that `this_mac` takes `servers` and `files` (older apps
        // refuse them, so the sign-in's other server and Storage's "Show the folder" show only where this says
        // so), that a connector's sign-in and the window's own browser sign-in come back here (`deep_link.rs`,
        // older apps don't take them), that it lists the other servers' workspaces (`workspaces`,
        // ADR 0154), that it takes the person's app icon (`appIcon`, ADR 0179) and how this computer draws
        // (`renderer`, and Linux's `system` facts: graphics.rs), and that this computer's settings are the app's own
        // screens (`settings`, ADR 0265: the site lists them and asks for one with `this_mac` `settings`), and for its
        // error reports the system's version (macOS: a web view's user agent says 10.15.7 on every one) and the
        // chip the app runs on, and that the app says when its window can be seen (`seen`, Windows: seen.rs), and that
        // it catches a connector's sign-in that comes back to this computer (`connectorRelay`, oauth_relay.rs), and
        // that the window has no title bar of the system's and its page draws the window's buttons (`windowButtons`,
        // Windows: title_bar.rs), and that it takes the language the site shows, which the app's own windows follow
        // (`locale`), that it frames the server's support chat (`supportChat`, asked first with `this_mac`), and that
        // it floats its window for a call (`callFloat`, call_float.rs: 2, as apps that said `true` could stop for good
        // doing it, so the site no longer asks those); nothing else.
        .initialization_script(format!(
            "window.__agentesDesktop = Object.freeze({{ version: {version:?}, platform: {PLATFORM:?}, servers: true, files: true, connectorReturn: true, signedInLink: true, workspaces: true, appIcon: true, settings: 1, connectorRelay: true, cache: true, callFloat: 2, locale: true, supportChat: true, renderer: {renderer:?}, system: {system}, osVersion: {os_version}, arch: {arch:?}, seen: {seen}, windowButtons: {window_buttons} }});\n{cache_preload}",
            renderer = crate::graphics::renderer(),
            system = serde_json::to_string(&crate::graphics::system()).unwrap_or_else(|_| "null".into()),
            os_version = serde_json::to_string(&crate::prepare::system_version()).unwrap_or_else(|_| "null".into()),
            arch = std::env::consts::ARCH,
            seen = cfg!(target_os = "windows"),
            window_buttons = crate::title_bar::OWN_BAR,
        ))
        .on_navigation(move |url| match route_now(&on_nav, url) {
            Route::Stay | Route::Frame => true,
            Route::Front => {
                let app = on_nav.clone();
                // Not from inside the navigation callback: the window's own thread is busy with it.
                std::thread::spawn(move || {
                    #[cfg(target_os = "macos")]
                    crate::sign_in_sheet::close(&app);
                    let _ = front(&app);
                });
                true
            }
            Route::Outside => {
                open_outside(&on_nav, url);
                false
            }
            Route::Drop => false,
        })
        // `target="_blank"`, ⌘-click and window.open: a page of the server moves the window there; anything
        // else opens in the browser. Never a second app window.
        .on_new_window(move |url, _| {
            if route_now(&on_new, &url) == Route::Stay && matches!(url.scheme(), "http" | "https") {
                let app = on_new.clone();
                std::thread::spawn(move || {
                    let _ = open(&app, Some(url));
                });
            } else {
                open_outside(&on_new, &url);
            }
            NewWindowResponse::Deny
        })
        // A whole page loading again (⌘R, macOS ended it, a full navigation): the cover, never a blank window.
        .on_page_load(move |page, payload| match payload.event() {
            // The blank page of a window with no server yet loads under the first run: no cover for it.
            PageLoadEvent::Started if payload.url().scheme() == "about" => {}
            PageLoadEvent::Started => {
                // The page that rang is gone and says no end.
                crate::ring::finish(&on_load, "over");
                crate::cover::show(&on_load);
            }
            // The page's own sizes follow the zoom (desktop.css), and the bar knows about full screen.
            PageLoadEvent::Finished => {
                page_loaded();
                crate::title_bar::page_loaded(&on_load, LABEL);
                fit_page(&on_load);
                crate::cover::site_loaded(&on_load, &page);
            }
        })
        .on_permission_request(move |view, kind| {
            media_permission(kind, view.url().ok().as_ref(), site(&on_permission).as_ref())
        })
        .on_download(move |_, event| match event {
            DownloadEvent::Requested { url, destination } => match downloads_path(&on_download, destination) {
                Some(path) => {
                    DOWNLOADS.lock().unwrap_or_else(|e| e.into_inner()).push((url, path.clone()));
                    *destination = path;
                    true
                }
                None => false,
            },
            DownloadEvent::Finished { url, path, success } => {
                let mut under_way = DOWNLOADS.lock().unwrap_or_else(|e| e.into_inner());
                let started = under_way.iter().position(|(u, _)| *u == url).map(|i| under_way.remove(i).1);
                drop(under_way);
                let path = path.or(started);
                if let Some(name) = path.as_ref().and_then(|p| p.file_name()) {
                    crate::menus::downloaded(&on_download, &name.to_string_lossy(), success);
                }
                // Marked off the main thread: `xattr` is a program it would wait on.
                if let Some(p) = path.filter(|_| success) {
                    std::thread::spawn(move || quarantine(&p));
                }
                true
            }
            _ => true,
        });
    let builder = match place {
        Some(p) => builder.position(p.x, p.y),
        None => builder.center(),
    };
    // No title bar of the system's: the pages draw the bar and the window's buttons (title_bar.rs, ADR 0306). Its
    // shadow stays, and with it Windows 11's rounded corners and the resizing borders.
    #[cfg(target_os = "windows")]
    let builder = builder.zoom_hotkeys_enabled(true).decorations(false);
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        // The buttons are placed by `place_lights` (on every fit), not with `traffic_light_position`.
        .hidden_title(true);
    let built = builder.build().map_err(|e| e.to_string())?;
    crate::bench::window_built();
    // Linux's side of lib.rs `on_web_content_process_terminate` (macOS only in Tauri): a web process that died
    // leaves the window blank, so the page loads again.
    #[cfg(target_os = "linux")]
    {
        let app = app.clone();
        let _ = built.with_webview(move |view| {
            use webkit2gtk::{SettingsExt, WebViewExt};
            // Showing the window leaves it as it is (`set_shown`).
            gtk::prelude::WidgetExt::set_no_show_all(&view.inner(), true);
            // WebKitGTK keeps getUserMedia and WebRTC off unless asked: a call's microphone, camera and media
            // (allowed per origin by `media_permission`). A system without the WebRTC plugins still has no
            // RTCPeerConnection, and the site offers the browser instead.
            if let Some(settings) = view.inner().settings() {
                settings.set_enable_media_stream(true);
                settings.set_enable_webrtc(true);
            }
            view.inner().connect_web_process_terminated(move |view, reason| {
                crate::health::note(&app, &format!("the web process of {LABEL} ended ({reason:?}): loading it again"));
                crate::cover::show(&app);
                view.reload();
            });
        });
    }
    // Windows' side: WebView2 has no reload of its own when the page's renderer ends (a crash, the system out of
    // memory), it shows its "This page is having a problem" page and keeps it until someone presses Refresh.
    #[cfg(target_os = "windows")]
    {
        let app = app.clone();
        let _ = built.with_webview(move |view| reload_when_renderer_ends(app, &view));
    }
    #[cfg(target_os = "windows")]
    if let Ok(hwnd) = built.hwnd() {
        crate::seen::follow(app, hwnd.0 as isize);
        crate::snap::attach(app, hwnd.0 as isize);
        crate::alt_key::attach(&built.as_ref().window());
    }
    // A new window starts with the bundle's icon on Windows and Linux: the person's pick (ADR 0179).
    crate::app_icon::show(app);
    let window = built.as_ref().window();
    if saved.maximized {
        let _ = window.maximize();
    }
    if let Some(step) = saved.zoom {
        let _ = built.set_zoom(crate::menus::restore_zoom(app, step));
    }
    crate::cover::attach(app, &window, splash, opens == Opens::Front).map_err(|e| e.to_string())?;
    // The next opening's check that this one painted: only for a site (a blank window never paints one).
    if splash {
        crate::cover::opening(app, matches!(opens, Opens::Front | Opens::Behind));
    }
    #[cfg(target_os = "macos")]
    follow_lights(app);
    fit_page(app);
    Ok(())
}

/// The main frame's renderer ended: logged with its exit code (`0x80000003` is the `STATUS_BREAKPOINT` WebView2's page
/// shows, a crash of the renderer itself), the cover over it and the page loaded again, as on macOS and Linux. Only the
/// page's own renderer: an iframe's, or one that stopped answering and may come back, leave the page as it is, and
/// WebView2's browser process ending takes the web view with it, which no reload brings back.
#[cfg(target_os = "windows")]
fn reload_when_renderer_ends(app: AppHandle, view: &tauri::webview::PlatformWebview) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2ProcessFailedEventArgs2, COREWEBVIEW2_PROCESS_FAILED_KIND,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
    };
    use webview2_com::ProcessFailedEventHandler;
    use windows::core::Interface;

    // SAFETY: on the main thread (`with_webview`), the controller is this window's live one, and WebView2 calls the
    // handler on that same thread.
    unsafe {
        let Ok(core) = view.controller().CoreWebView2() else { return };
        let last_reload = std::cell::Cell::new(None::<Instant>);
        let handler = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
            let (Some(sender), Some(args)) = (sender, args) else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            args.ProcessFailedKind(&mut kind)?;
            if kind != COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                return Ok(());
            }
            let mut code = 0i32;
            if let Ok(args) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
                let _ = args.ExitCode(&mut code);
            }
            // A renderer that ends again within a minute of the last reload would only crash again: WebView2's own
            // page stays, with its Refresh button, instead of a reload loop. Unlike macOS and Linux, where the window
            // would be left blank, Windows has that page to fall back on.
            if last_reload.get().is_some_and(|at| at.elapsed() < Duration::from_secs(60)) {
                crate::health::note(
                    &app,
                    &format!("the web process of {LABEL} ended again ({:#010x}): left as it is", code as u32),
                );
                // That page draws no window buttons: the system's come back with their bar.
                crate::title_bar::page_unknown(&app, "WebView2's own page shows");
                return Ok(());
            }
            last_reload.set(Some(Instant::now()));
            crate::health::note(
                &app,
                &format!("the web process of {LABEL} ended ({:#010x}): loading it again", code as u32),
            );
            crate::cover::show(&app);
            sender.Reload()
        }));
        let mut token = 0i64;
        let _ = core.add_ProcessFailed(&handler, &mut token);
    }
}

/// The window's name for the page's title: the site's own long title (sign-in, the landing) is just the app's.
pub fn window_title(title: &str) -> &str {
    let title = title.trim();
    if title.is_empty() || title.starts_with("agentes.chat ·") {
        "agentes.chat"
    } else {
        title
    }
}

/// The window's inner size in points. In points, never pixels: a web view's size, and the share of the window it keeps
/// as the window resizes, are worked out in points with the window's scale at the moment it is made or resized. A size
/// read in pixels is right only while that scale is the one it was read with; when it isn't, a web view is twice the
/// window on a 2x screen, its content off in a corner.
pub fn window_points(window: &tauri::Window) -> tauri::Result<tauri::LogicalSize<f64>> {
    Ok(window.inner_size()?.to_logical(window.scale_factor()?))
}

/// Every web view showing in the window takes the window's size again, in points. tao (macOS) reports a resize in
/// pixels of the scale at that moment, and Tauri sizes the web views with the scale when it handles it: a window that
/// opens on a display of another scale than the main one (a 1x display beside a 2x built-in one) gets the site laid
/// out at twice (or half) its size, the sign-in off in a corner. The scale change is reported after that resize, so
/// this runs on it. Views put away at size 0 (the cover, the app layer) stay so.
pub fn refit(window: &tauri::Window) {
    let (Ok(points), Ok(scale)) = (window_points(window), window.scale_factor()) else { return };
    for view in window.webviews() {
        let Ok(size) = view.size() else { continue };
        if size.width == 0 || size.height == 0 {
            continue;
        }
        let now = size.to_logical::<f64>(scale);
        if off_window(now, points) {
            let (label, w, h, pw, ph) = (view.label(), now.width, now.height, points.width, points.height);
            let what = format!("{label} was {w:.0}x{h:.0} pt in a {pw:.0}x{ph:.0} pt window: fitted again");
            crate::health::note(window.app_handle(), &what);
            let _ = view.set_size(points);
        }
    }
}

/// A web view more than a point off the window's size, either way. Sizes in points.
fn off_window(view: tauri::LogicalSize<f64>, window: tauri::LogicalSize<f64>) -> bool {
    (view.width - window.width).abs() > 1.0 || (view.height - window.height).abs() > 1.0
}

/// Tells the page the zoom (`--app-zoom`: its title bar stays 48pt and level with the window's buttons) and
/// whether the window is full screen (no room kept for the buttons then), and puts the buttons back in the
/// bar's middle (a resize or full screen lays them out anew). AppKit is touched on the main thread. The page hears
/// only a change: a live resize calls this for every frame, and each script run costs the page a style pass. On
/// Windows the window's pages hear whether it is maximized (title_bar.rs).
pub fn fit_page(app: &AppHandle) {
    keep_lights(app);
    if FIT_QUEUED.swap(true, Ordering::AcqRel) {
        return;
    }
    let handle = app.clone();
    let queued = app.run_on_main_thread(move || {
        FIT_QUEUED.store(false, Ordering::Release);
        let window = handle.get_window(LABEL);
        let full = window.as_ref().is_some_and(in_full_screen);
        // The app layer draws its own title bar: it hears full screen too.
        crate::app_layer::full_screen(&handle, full);
        crate::title_bar::tell(&handle);
        let Some(page) = handle.get_webview(LABEL) else { return };
        let zoom = crate::menus::current_zoom(&handle);
        let bits = zoom.to_bits();
        let mut told = PAGE_TOLD.lock().unwrap_or_else(|e| e.into_inner());
        if *told == Some((bits, full)) {
            return;
        }
        let sent = page.eval(format!(
            "document.documentElement.style.setProperty('--app-zoom','{zoom}');\
             document.documentElement.toggleAttribute('data-fullscreen',{full});"
        ));
        *told = sent.is_ok().then_some((bits, full));
    });
    if queued.is_err() {
        FIT_QUEUED.store(false, Ordering::Release);
    }
}

/// A `fit_page` turn is already queued on the main thread (coalesces 60–120 Hz resize bursts).
static FIT_QUEUED: AtomicBool = AtomicBool::new(false);
/// The zoom (`f64::to_bits`) and full screen the page loaded now was told (`fit_page`); a new page load starts with none.
static PAGE_TOLD: Mutex<Option<(u64, bool)>> = Mutex::new(None);

/// A whole page loaded: it hears the zoom and full screen again. Not as it starts loading: a resize meanwhile is told
/// to the page being replaced, and the new one would never hear it.
fn page_loaded() {
    #[cfg(target_os = "windows")]
    crate::seen::page_loaded();
    *PAGE_TOLD.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

/// Whether the window is in full screen, asked of AppKit. tao's `is_fullscreen` takes the lock it holds through a
/// whole zoom (a double click on the title bar): called from anything a zoom's animation sets off on the main thread,
/// a frame notice or a resize, the main thread would wait for itself and the window would stop for good.
pub fn in_full_screen(window: &tauri::Window) -> bool {
    #[cfg(target_os = "macos")]
    {
        use objc2::{msg_send, runtime::AnyObject};
        /// NSWindowStyleMaskFullScreen.
        const FULL_SCREEN: usize = 1 << 14;
        let Ok(ns) = window.ns_window() else { return false };
        let ns = ns as *mut AnyObject;
        if ns.is_null() {
            return false;
        }
        // SAFETY: `ns` is this window's live NSWindow; `styleMask` only reads it.
        let mask: usize = unsafe { msg_send![ns, styleMask] };
        mask & FULL_SCREEN != 0
    }
    #[cfg(not(target_os = "macos"))]
    window.is_fullscreen().unwrap_or(false)
}

/// The window's buttons back in the middle of the site's title bar after AppKit lays it out anew (a resize,
/// a new title, focus, the cover going): now, on the next turn of the main loop, and once more a moment after the
/// last call (a new title's layout pass can come after both). Nothing in full screen (no buttons). A live resize
/// calls this for every frame: while a placement waits for the main thread, more calls add nothing, and one timer
/// thread, pushed back by each call, does the later one. On Windows, where the pages draw the buttons, the window that
/// answers for the maximize button goes back over it and over the web views (snap.rs).
pub fn keep_lights(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        if !LIGHTS_QUEUED.swap(true, Ordering::AcqRel) {
            let handle = app.clone();
            let queued = app.run_on_main_thread(move || {
                LIGHTS_QUEUED.store(false, Ordering::Release);
                place_now(&handle);
                let again = handle.clone();
                let _ = handle.run_on_main_thread(move || place_now(&again));
            });
            if queued.is_err() {
                LIGHTS_QUEUED.store(false, Ordering::Release);
            }
        }
        lights_later(app);
    }
    // Windows: the window over the page's maximize button follows it, above the web views (snap.rs).
    #[cfg(target_os = "windows")]
    crate::snap::place(app);
    #[cfg(target_os = "linux")]
    let _ = app;
}

/// A placement is waiting for the main thread (`keep_lights`).
#[cfg(target_os = "macos")]
static LIGHTS_QUEUED: AtomicBool = AtomicBool::new(false);

/// The placement `LIGHTS_AGAIN` after the last call to `keep_lights`, from one thread made on first use.
#[cfg(target_os = "macos")]
fn lights_later(app: &AppHandle) {
    static LATER: std::sync::OnceLock<mpsc::Sender<()>> = std::sync::OnceLock::new();
    let app = app.clone();
    let later = LATER.get_or_init(move || {
        debounced(LIGHTS_AGAIN, move || {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || place_now(&handle));
        })
    });
    let _ = later.send(());
}

/// A thread that runs `run` once `wait` has passed since the last signal sent to it: a burst of signals runs it once.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn debounced(wait: Duration, run: impl Fn() + Send + 'static) -> mpsc::Sender<()> {
    let (tx, rx) = mpsc::channel::<()>();
    std::thread::spawn(move || {
        while rx.recv().is_ok() {
            loop {
                match rx.recv_timeout(wait) {
                    Ok(()) => continue,
                    Err(mpsc::RecvTimeoutError::Timeout) => break,
                    Err(mpsc::RecvTimeoutError::Disconnected) => return,
                }
            }
            run();
        }
    });
    tx
}

/// How long after the last layout the buttons are placed once more.
#[cfg(target_os = "macos")]
const LIGHTS_AGAIN: Duration = Duration::from_millis(300);

#[cfg(target_os = "macos")]
fn place_now(app: &AppHandle) {
    // A move made while placing (AppKit moves the next button from inside our own notice) is answered by
    // placing once more, not dropped. A few rounds at most.
    if PLACING.with(|p| p.replace(true)) {
        AGAIN.with(|a| a.set(true));
        return;
    }
    for _ in 0..3 {
        AGAIN.with(|a| a.set(false));
        if let Some(window) = app.get_window(LABEL) {
            if in_full_screen(&window) {
                LIGHTS_AT.with(|a| a.borrow_mut().clear());
            } else {
                place_lights(&window);
            }
        }
        if !AGAIN.with(|a| a.get()) {
            break;
        }
    }
    PLACING.with(|p| p.set(false));
}

/// Keeps the buttons where `place_lights` puts them. A new title (every chat switched to) lays the title bar
/// out on the next display pass, after `keep_lights` has already placed them, and they showed at the bar's top
/// until the later pass (a visible jump). So: their frames are watched and placed again inside that same
/// layout pass, and each button re-applies its place after its own layout (`follow_layout`), which puts its
/// layer back where AppKit draws it natively without touching its frame. The gap between them is read here,
/// once, from AppKit's own layout: read later it is whatever the last placement left.
#[cfg(target_os = "macos")]
fn follow_lights(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(window) = handle.get_window(LABEL) {
            watch_lights(&handle, &window);
        }
    });
}

#[cfg(target_os = "macos")]
fn watch_lights(app: &AppHandle, window: &tauri::Window) {
    use crate::notch::native::CGRect;
    use block2::RcBlock;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    use std::ptr::NonNull;

    let Ok(ns) = window.ns_window() else { return };
    let ns = ns as *mut AnyObject;
    if ns.is_null() {
        return;
    }
    // SAFETY: `ns` is this window's live NSWindow, on the main thread; the views watched are its own buttons,
    // their row and its container, which live as long as the window.
    unsafe {
        let buttons: [*mut AnyObject; 3] = [
            msg_send![ns, standardWindowButton: 0usize],
            msg_send![ns, standardWindowButton: 1usize],
            msg_send![ns, standardWindowButton: 2usize],
        ];
        if buttons.iter().any(|b| b.is_null()) {
            return;
        }
        let first: CGRect = msg_send![buttons[0], frame];
        let second: CGRect = msg_send![buttons[1], frame];
        let step = second.origin.x - first.origin.x;
        if step > first.size.width {
            LIGHTS_STEP.with(|s| s.set(Some(step)));
        }
        for button in buttons {
            follow_layout(button);
        }
        let row: *mut AnyObject = msg_send![buttons[0], superview];
        let container: *mut AnyObject = if row.is_null() { row } else { msg_send![row, superview] };
        let center: *mut AnyObject = msg_send![class!(NSNotificationCenter), defaultCenter];
        let name: *mut AnyObject =
            msg_send![class!(NSString), stringWithUTF8String: c"NSViewFrameDidChangeNotification".as_ptr()];
        let handle = app.clone();
        let block = RcBlock::new(move |_: NonNull<AnyObject>| place_now(&handle));
        for view in buttons.into_iter().chain([row, container]).filter(|v| !v.is_null()) {
            let _: () = msg_send![view, setPostsFrameChangedNotifications: true];
            let nil: *mut AnyObject = std::ptr::null_mut();
            let _: *mut AnyObject =
                msg_send![center, addObserverForName: name, object: view, queue: nil, usingBlock: &*block];
        }
    }
}

/// Gives a window button a subclass of its own class that keeps it where it was placed. On a new title AppKit
/// moves each button back to its own spot (`-[NSThemeFrame _updateButtonPositions]` calls
/// `setFrameOrigin:ignoreRentry:`), the last one from inside our own frame notice, so it stayed there until the
/// later placement: the subclass answers that call with the placed spot instead (outside full screen, where the
/// buttons are AppKit's). Its `layout` also places it again afterwards (the layer laid out natively with the
/// frame unchanged).
///
/// SAFETY: `button` is a live window button, on the main thread. The subclass adds no ivars and overrides
/// `layout` and `setFrameOrigin:ignoreRentry:` (only if its class has it), calling its superclass's.
#[cfg(target_os = "macos")]
unsafe fn follow_layout(button: *mut objc2::runtime::AnyObject) {
    use crate::notch::native::CGPoint;
    use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
    use objc2::{msg_send, sel};
    use std::ffi::CString;

    unsafe extern "C-unwind" fn layout(this: *mut AnyObject, _: Sel) {
        let Some(this) = (unsafe { this.as_ref() }) else { return };
        let Some(superclass) = this.class().superclass() else { return };
        let _: () = unsafe { msg_send![super(this, superclass), layout] };
        if let Some(origin) = placed_at(this) {
            let cur: crate::notch::native::CGRect = unsafe { msg_send![this, frame] };
            if (cur.origin.x - origin.x).abs() > 0.5 || (cur.origin.y - origin.y).abs() > 0.5 {
                let _: () = unsafe { msg_send![this, setFrameOrigin: origin] };
            }
        }
    }

    unsafe extern "C-unwind" fn set_origin(this: *mut AnyObject, _: Sel, origin: CGPoint, ignore: Bool) {
        let Some(this) = (unsafe { this.as_ref() }) else { return };
        let Some(superclass) = this.class().superclass() else { return };
        let origin = placed_at(this).filter(|_| !unsafe { full_screen(this) }).unwrap_or(origin);
        let _: () = unsafe { msg_send![super(this, superclass), setFrameOrigin: origin, ignoreRentry: ignore] };
    }

    let class = unsafe { &*button }.class();
    let class_name = class.name().to_string_lossy();
    if class_name.starts_with(FOLLOWING) {
        return;
    }
    let Ok(name) = CString::new(format!("{FOLLOWING}{class_name}")) else { return };
    let sub = match AnyClass::get(&name) {
        Some(sub) => sub,
        None => {
            let Some(mut builder) = ClassBuilder::new(&name, class) else { return };
            unsafe {
                builder.add_method(sel!(layout), layout as unsafe extern "C-unwind" fn(*mut AnyObject, Sel));
                let moved = sel!(setFrameOrigin:ignoreRentry:);
                if class.instance_method(moved).is_some() {
                    builder.add_method(
                        moved,
                        set_origin as unsafe extern "C-unwind" fn(*mut AnyObject, Sel, CGPoint, Bool),
                    );
                }
            }
            builder.register()
        }
    };
    unsafe { AnyObject::set_class(&*button, sub) };
}

/// Where `place_lights` last put this button, if anywhere.
#[cfg(target_os = "macos")]
fn placed_at(button: &objc2::runtime::AnyObject) -> Option<crate::notch::native::CGPoint> {
    let key = button as *const objc2::runtime::AnyObject as usize;
    LIGHTS_AT.with(|at| at.borrow().iter().find(|(b, _)| *b == key).map(|(_, o)| *o))
}

/// Whether the button's window is full screen (NSWindowStyleMaskFullScreen), or it has none.
///
/// SAFETY: `button` is a live view, on the main thread.
#[cfg(target_os = "macos")]
unsafe fn full_screen(button: &objc2::runtime::AnyObject) -> bool {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    let window: *mut AnyObject = unsafe { msg_send![button, window] };
    if window.is_null() {
        return true;
    }
    let mask: usize = unsafe { msg_send![window, styleMask] };
    mask & (1 << 14) != 0
}

/// The prefix of the buttons' own subclasses (`follow_layout`).
#[cfg(target_os = "macos")]
const FOLLOWING: &str = "AgentesFollowing";

#[cfg(target_os = "macos")]
thread_local! {
    /// Placing the buttons moves them too: their own frame notices don't start another placement.
    static PLACING: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    /// A button moved while placing: placed once more.
    static AGAIN: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    /// From one button's left edge to the next's, as AppKit lays them out.
    static LIGHTS_STEP: std::cell::Cell<Option<f64>> = const { std::cell::Cell::new(None) };
    /// Where each button was placed last (by its address), for `follow_layout`.
    static LIGHTS_AT: std::cell::RefCell<Vec<(usize, crate::notch::native::CGPoint)>> =
        const { std::cell::RefCell::new(Vec::new()) };
}

/// The site's title bar (apps/web desktop.css), in points.
#[cfg(target_os = "macos")]
const TITLE_BAR: f64 = 48.0;
/// The close button's left edge, in points.
#[cfg(target_os = "macos")]
const LIGHTS_LEFT: f64 = 16.0;

/// The window's close, minimize and zoom buttons in the middle of the site's title bar, as Electron places
/// them (`WindowButtonsProxy`): the title bar's container as tall as the bar, each button centred in it.
/// `traffic_light_position` only makes the container taller, and macOS 26 keeps the buttons at its top (their
/// middle at ~15pt on macOS 27, under the bar's icons at 24pt).
#[cfg(target_os = "macos")]
fn place_lights(window: &tauri::Window) {
    use crate::notch::native::{CGPoint, CGRect};
    use objc2::msg_send;
    use objc2::runtime::AnyObject;

    let Ok(ns) = window.ns_window() else { return };
    let ns = ns as *mut AnyObject;
    if ns.is_null() {
        return;
    }
    // SAFETY: `ns` is this window's live NSWindow, on the main thread; the buttons and their container are
    // its own views (NSWindowCloseButton, MiniaturizeButton, ZoomButton = 0, 1, 2).
    unsafe {
        let buttons: [*mut AnyObject; 3] = [
            msg_send![ns, standardWindowButton: 0usize],
            msg_send![ns, standardWindowButton: 1usize],
            msg_send![ns, standardWindowButton: 2usize],
        ];
        if buttons.iter().any(|b| b.is_null()) {
            return;
        }
        let row: *mut AnyObject = msg_send![buttons[0], superview];
        if row.is_null() {
            return;
        }
        let container: *mut AnyObject = msg_send![row, superview];
        if container.is_null() {
            return;
        }
        let window_frame: CGRect = msg_send![ns, frame];
        let first: CGRect = msg_send![buttons[0], frame];
        let step = LIGHTS_STEP.with(|s| s.get()).unwrap_or_else(|| {
            let second: CGRect = msg_send![buttons[1], frame];
            second.origin.x - first.origin.x
        });
        let mut bar: CGRect = msg_send![container, frame];
        let target_y = window_frame.size.height - TITLE_BAR;
        if (bar.size.height - TITLE_BAR).abs() > 0.5 || (bar.origin.y - target_y).abs() > 0.5 {
            bar.size.height = TITLE_BAR;
            bar.origin.y = target_y;
            let _: () = msg_send![container, setFrame: bar];
        }
        let mut at = Vec::with_capacity(3);
        for (i, button) in buttons.into_iter().enumerate() {
            let frame: CGRect = msg_send![button, frame];
            let origin = CGPoint {
                x: LIGHTS_LEFT + i as f64 * step,
                y: (TITLE_BAR - frame.size.height) / 2.0,
            };
            at.push((button as usize, origin));
            if (frame.origin.x - origin.x).abs() > 0.5 || (frame.origin.y - origin.y).abs() > 0.5 {
                let _: () = msg_send![button, setFrameOrigin: origin];
            }
        }
        LIGHTS_AT.with(|a| *a.borrow_mut() = at);
    }
}

/// Downloads land in ~/Downloads under their own name, never over an existing file.
fn downloads_path(app: &AppHandle, suggested: &Path) -> Option<PathBuf> {
    let dir = app.path().download_dir().ok()?;
    let name = suggested.file_name()?.to_string_lossy().into_owned();
    let path = dir.join(&name);
    if !path.exists() {
        return Some(path);
    }
    let stem = Path::new(&name).file_stem()?.to_string_lossy().into_owned();
    let ext = Path::new(&name)
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    (1..1000).map(|n| dir.join(format!("{stem} ({n}){ext}"))).find(|p| !p.exists())
}

/// A file downloaded from the site gets the quarantine mark, as from a browser, so the Mac checks it before
/// it opens. Only here: the app-wide switch (LSFileQuarantineEnabled) also marked what the agents' commands
/// make, and Gatekeeper then stopped every binary they built (Info.plist).
#[cfg(target_os = "macos")]
fn quarantine(path: &Path) {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let _ = std::process::Command::new("/usr/bin/xattr")
        .args(["-w", "com.apple.quarantine", &format!("0081;{now:x};agentes.chat;")])
        .arg(path)
        .status();
}

#[cfg(not(target_os = "macos"))]
fn quarantine(_path: &Path) {}

/// Shows or hides one of the window's web views. On Linux showing the window shows everything packed in it (GTK's
/// `show_all`), so a hidden web view came back beside the one on screen each time the window came to the front: there
/// a web view opts out of that, which its own `show` goes through too, and changes only here.
pub fn set_shown(view: &tauri::Webview, shown: bool) {
    #[cfg(target_os = "linux")]
    let _ = view.with_webview(move |view| {
        use gtk::prelude::WidgetExt;
        let view = view.inner();
        view.set_no_show_all(true);
        view.set_visible(shown);
    });
    #[cfg(not(target_os = "linux"))]
    let _ = if shown { view.show() } else { view.hide() };
}

/// The window in front, typing in what shows on top (`focus_top`).
pub fn front(app: &AppHandle) -> Result<(), String> {
    let window = app.get_window(LABEL).ok_or("window not found")?;
    #[cfg(target_os = "macos")]
    crate::local_server::no_notice_click();
    crate::ring::taken(app);
    crate::background::showing(app);
    let _ = window.unminimize();
    window.show().map_err(|e| e.to_string())?;
    OPENED.store(true, Ordering::Relaxed);
    crate::cover::window_shown(app);
    window.set_focus().map_err(|e| e.to_string())?;
    focus_top(app, false);
    Ok(())
}

/// The main window is the one in front (focus moves only inside it, never brings it forward).
pub fn window_is_key(app: &AppHandle) -> bool {
    app.get_window(LABEL).and_then(|w| w.is_focused().ok()).unwrap_or(false)
}

/// Which of the site and its cover take the pointer: only the web view on top (the app layer while it shows, else the
/// cover while it covers, else the site). Pure, for the tests.
pub fn pointer_takers(layer_shown: bool, covering: bool) -> (bool, bool) {
    (!layer_shown && !covering, !layer_shown)
}

/// macOS sends a mouse move to every web view whose tracking area holds the pointer, a web view under another one
/// too, and each sets the cursor its own page wants at that point: over the app layer's buttons the site under it set
/// the arrow as the layer set the hand, and the cursor flickered between them. Web views under the top one ignore
/// the pointer (WebKit's `_setIgnoresNonWheelEvents:`, asked for first, so a WebKit without it only flickers).
pub fn pointer_to_top(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        use objc2::runtime::AnyObject;
        use objc2::{msg_send, sel};
        let (site, cover) = pointer_takers(crate::app_layer::shown(app), crate::cover::covering(app));
        for (label, takes) in [(LABEL, site), (crate::cover::LABEL, cover)] {
            let Some(view) = app.get_webview(label) else { continue };
            let _ = view.with_webview(move |view| {
                // SAFETY: on the main thread (`with_webview`), `view.inner()` is the live WKWebView.
                unsafe {
                    let web_view = view.inner() as *mut AnyObject;
                    let known: bool = msg_send![web_view, respondsToSelector: sel!(_setIgnoresNonWheelEvents:)];
                    if known {
                        let _: () = msg_send![web_view, _setIgnoresNonWheelEvents: !takes];
                    }
                }
            });
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// Typing goes to the web view on top: the app layer while it shows, else the cover while it covers, else the site.
/// The pointer goes to it in any case (`pointer_to_top`); every change of what is on top ends here.
/// `only_if_key`: nothing while another window is in front (moving focus inside the window never brings it forward).
pub fn focus_top(app: &AppHandle, only_if_key: bool) {
    pointer_to_top(app);
    if only_if_key && !window_is_key(app) {
        return;
    }
    let top = if crate::app_layer::shown(app) {
        app.get_webview(crate::app_layer::LABEL)
    } else if crate::cover::covering(app) {
        app.get_webview(crate::cover::LABEL)
    } else {
        None
    };
    if let Some(view) = top.or_else(|| app.get_webview(LABEL)) {
        let _ = view.set_focus();
    }
}

/// What the site may ask of this computer: which of its organizations this computer works for (`status`),
/// pairing it with one (`connect`: the system's own dialog asks first, then the site confirms the runner's
/// code with its own session), reconnecting it (`reconnect`), This computer's settings on a section (`settings`, and
/// `prefs` on a tab from older sites: the app layer, ADR 0265), how many of this computer's essentials need the person
/// and whether the server runs here (`thisMacHealth`), the menu bar's access requests (`requests`), the Dock's badge
/// (`badge`), the Go menu's organizations (`orgs`), a notification while the app is in the background (`notify`), a call
/// that starts or stops ringing in the page (`ring`: ring.rs),
/// System Settings on a permission it was refused
/// (`privacy`) and the Local Network permission an Android phone over Wi-Fi needs (`localNetwork`), the first run to
/// pick another server (`servers`: the sign-in page's way out, the same as Servers › Add a server), the app's own speed numbers
/// for the site's report (`vitals`: its opening and its web view's memory) and, on the server here, signing its
/// owner in (`signIn`: the app spends its owner key on a one-time sign-in, which the window trades itself) and the
/// folder of its files (`files`: Storage's "Show the folder"). Rust checks
/// each request, rebuilds it from the keys it may have, adds the asking page's own `origin`, whether agents may
/// work here for it and whether it is the server here (`local`), and relays it: the popover's code owns the
/// runners (apps/desktop/src/control/this-mac.ts) and answers through `this_mac_reply`. The machine's token
/// and the owner key never leave the app.
#[derive(Default)]
pub struct Bridge {
    next: AtomicU64,
    waiting: Mutex<HashMap<u64, mpsc::Sender<Result<Value, String>>>>,
    /// The popover listens (`this_mac_listening`): before that a request would be lost, so it waits.
    listening: AtomicBool,
    /// The last owner sign-in, at most one every 10 seconds.
    signed_in: Mutex<Option<Instant>>,
    /// Each server's support chat origin, as the server itself said (`supportChat`): its frame may load.
    support_chat: Mutex<HashMap<String, String>>,
}

fn support_chat_of(app: &AppHandle, site: &str) -> Option<String> {
    let chats = app.state::<Bridge>().support_chat.lock().unwrap_or_else(|e| e.into_inner()).get(site).cloned();
    chats
}

/// The origin of the support chat in a server's `GET /api/app/auth-config` answer (`supportChat.url`), web only.
fn support_chat_origin(config: &Value) -> Option<String> {
    let url: Url = config["supportChat"]["url"].as_str()?.parse().ok()?;
    (matches!(url.scheme(), "http" | "https") && url.host_str().is_some()).then(|| url.origin().ascii_serialization())
}

/// Asks the server itself where its support chat is, never the page: a page can't widen what the window loads.
fn fetch_support_chat(server: &str) -> Option<String> {
    let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(10)).redirects(0).build();
    let text = agent.get(&format!("{server}/api/app/auth-config")).call().ok()?.into_string().ok()?;
    support_chat_origin(&serde_json::from_str(&text).ok()?)
}

/// What the popover last worked out about this computer's essentials (`health_publish`), for the site's settings list
/// (`this_mac` `thisMacHealth`): how many need the person, and whether the server runs here.
#[derive(Default)]
pub struct HealthPublished(Mutex<Option<(u32, bool)>>);

/// The popover's count of the essentials that need the person, and whether the server runs here.
#[tauri::command]
pub fn health_publish(app: AppHandle, webview: tauri::Webview, needs: u32, server: bool) -> Result<(), String> {
    if webview.label() != "popover" {
        return Err("only the popover says this".into());
    }
    *app.state::<HealthPublished>().0.lock().unwrap_or_else(|e| e.into_inner()) = Some((needs.min(100), server));
    Ok(())
}

/// The answer to `thisMacHealth`: what the popover published, or before it did, nothing needing the person and whether
/// the app runs a server here.
fn health_answer(published: Option<(u32, bool)>, runs_here: bool) -> Value {
    let (needs, server) = published.unwrap_or((0, runs_here));
    json!({ "needs": needs, "server": server })
}

const SIGN_IN_GAP: Duration = Duration::from_secs(10);

/// How long the popover has to answer (`connect` waits for the runner's code).
const BRIDGE_TIMEOUT: Duration = Duration::from_secs(30);
/// How long a request waits for the popover to start listening (the app just opened).
const LISTEN_TIMEOUT: Duration = Duration::from_secs(10);
/// Requests waiting at once; more are refused (each holds a thread while it waits).
const MAX_WAITING: usize = 16;
/// Organizations in the Go menu (⌘⌥1–9 for the first nine).
const MAX_ORGS: usize = 20;
const PREF_TABS: &[&str] = &["folders", "tools", "updates", "servers"];
/// The languages the site may say it shows (`locale`): the app's own (packages/i18n `LOCALE_CODES`), nothing else.
const APP_LOCALES: &[&str] = &["en", "pt-BR", "es", "fr", "de", "it", "nl", "ja", "ko", "zh-Hans", "id", "tr", "pl", "ru"];
/// The System Settings lists a page may open (control/this-mac.ts `PRIVACY_PANES`): a call or a voice message, a
/// call's camera, Wi-Fi pairing.
const PRIVACY_PANES: &[&str] = &["microphone", "camera", "network"];

/// The app layer's route for an older site's `prefs{tab}` (ADR 0265): the tabs became sections of This computer's
/// settings. `servers` is the server here's section when it runs here, else the app's own list of servers.
fn prefs_route(tab: &str, runs_here: bool) -> crate::app_layer::Route {
    use crate::app_layer::{Route, Section};
    match tab {
        "tools" => Route::settings(Some(Section::Folders), Some("tools")),
        "updates" => Route::settings(Some(Section::Overview), Some("updates")),
        "servers" if runs_here => Route::settings(Some(Section::Server), None),
        "servers" => Route::settings(Some(Section::App), Some("servers")),
        _ => Route::settings(Some(Section::Folders), None),
    }
}

/// The app layer's route for the site's `settings` (already checked).
fn settings_route(request: &Value) -> Option<crate::app_layer::Route> {
    let section: Option<crate::app_layer::Section> = match request.get("section") {
        Some(section) => Some(serde_json::from_value(section.clone()).ok()?),
        None => None,
    };
    Some(crate::app_layer::Route::settings(section, request["focus"].as_str()))
}
/// A notification's size, as a phone push's (apps/server push-messages.ts).
const NOTIFY_TITLE_MAX: usize = 80;
const NOTIFY_BODY_MAX: usize = 180;

/// A short display name the page sends (an organization's): trimmed, at most 80 characters.
fn display_name(value: Option<&Value>) -> Option<String> {
    let name: String = value?.as_str()?.trim().chars().take(80).collect();
    (!name.is_empty() && !name.chars().any(char::is_control)).then_some(name)
}

/// The request rebuilt from the keys it may have; anything else is refused.
fn checked(request: &Value) -> Result<Value, String> {
    let text = |key: &str| request.get(key).and_then(Value::as_str);
    let org = || {
        let org = text("orgId").unwrap_or_default();
        let ok = !org.is_empty()
            && org.len() <= 64
            && org.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
        if ok {
            Ok(org)
        } else {
            Err("bad organization id".to_string())
        }
    };
    match text("kind") {
        Some("status") => Ok(json!({ "kind": "status" })),
        Some("requests") => Ok(json!({ "kind": "requests" })),
        Some("signIn") => Ok(json!({ "kind": "signIn" })),
        Some("servers") => Ok(json!({ "kind": "servers" })),
        // Every server's workspaces (ADR 0154): the app reads them; the page asks nothing of its own.
        Some("workspaces") => Ok(json!({ "kind": "workspaces" })),
        Some("addWorkspace") => Ok(json!({ "kind": "addWorkspace" })),
        // The support chat's frame (the app asks the server where it is): the page says nothing more.
        Some("supportChat") => Ok(json!({ "kind": "supportChat" })),
        // A server of the app's list: only its origin.
        Some("openServer") => {
            let server = text("server").unwrap_or_default();
            if servers::origin_of(server).as_deref() != Some(server) {
                return Err("bad server".into());
            }
            Ok(json!({ "kind": "openServer", "server": server }))
        }
        // A workspace of another server of the app's list: only its origin and the workspace's id.
        Some("openWorkspace") => {
            let server = text("server").unwrap_or_default();
            if servers::origin_of(server).as_deref() != Some(server) {
                return Err("bad server".into());
            }
            let mut out = json!({ "kind": "openWorkspace", "server": server, "orgId": org()? });
            // Which of that server's accounts it belongs to (ADR 0183): an id, like the workspace's.
            if let Some(account) = text("account") {
                if !crate::workspaces::good_id(account) {
                    return Err("bad account id".into());
                }
                out["account"] = json!(account);
            }
            Ok(out)
        }
        // The folder is the app's to know: the page names none.
        Some("files") => Ok(json!({ "kind": "files" })),
        // The app's own speed numbers (vitals.rs): the page asks, and says nothing.
        Some("vitals") => Ok(json!({ "kind": "vitals" })),
        // The app icon (ADR 0179): one of the app's own ids, an agent the site drew (who it is and its two PNGs), or
        // none to read the one kept.
        Some("appIcon") => {
            if let Some(agent) = request.get("agent") {
                let about = crate::app_icon::about(agent).ok_or("bad agent")?;
                let picture = |key: &str| {
                    agent.get(key).and_then(Value::as_str).filter(|b| crate::app_icon::picture(b).is_some())
                };
                let (Some(dock), Some(window)) = (picture("dock"), picture("window")) else {
                    return Err("bad picture".into());
                };
                return Ok(json!({ "kind": "appIcon", "agent": about, "dock": dock, "window": window }));
            }
            match text("icon") {
                None => Ok(json!({ "kind": "appIcon" })),
                Some(id) if crate::app_icon::find(id).is_some() => Ok(json!({ "kind": "appIcon", "icon": id })),
                Some(_) => Err("unknown icon".into()),
            }
        }
        Some("connect") => {
            let mut out = json!({ "kind": "connect", "orgId": org()? });
            if let Some(name) = display_name(request.get("orgName")) {
                out["orgName"] = json!(name);
            }
            Ok(out)
        }
        Some("reconnect") => Ok(json!({ "kind": "reconnect", "orgId": org()? })),
        // A connector's sign-in through this computer (oauth_relay.rs): only its state's hash, and for `relayOpen`
        // an https page and the app's id it is for.
        Some(kind @ ("relayArm" | "relayOpen")) => {
            let hash = text("stateHash").filter(|h| crate::oauth_relay::is_state_hash(h)).ok_or("bad state")?;
            if kind == "relayArm" {
                return Ok(json!({ "kind": kind, "stateHash": hash }));
            }
            let url = text("url").filter(|u| u.len() <= 8192 && u.starts_with("https://")).ok_or("bad url")?;
            let device = text("deviceId")
                .filter(|d| d.len() == 32 && d.bytes().all(|b| b.is_ascii_hexdigit()))
                .ok_or("bad device")?;
            Ok(json!({ "kind": kind, "stateHash": hash, "url": url, "deviceId": device }))
        }
        Some("prefs") => match text("tab") {
            Some(tab) if PREF_TABS.contains(&tab) => Ok(json!({ "kind": "prefs", "tab": tab })),
            _ => Err("unknown tab".into()),
        },
        // This computer's settings (the app layer, ADR 0265), on one of its sections and one of its rows.
        Some("settings") => {
            let mut out = json!({ "kind": "settings" });
            if let Some(section) = text("section") {
                if !["overview", "folders", "server", "activity", "app"].contains(&section) {
                    return Err("unknown section".into());
                }
                out["section"] = json!(section);
            }
            if let Some(focus) = text("focus") {
                if !crate::app_layer::FOCUS.contains(&focus) {
                    return Err("unknown focus".into());
                }
                out["focus"] = json!(focus);
            }
            Ok(out)
        }
        Some("thisMacHealth") => Ok(json!({ "kind": "thisMacHealth" })),
        // The language the person reads the site in: the app's own windows follow it until one is picked there.
        Some("locale") => match text("locale") {
            Some(code) if APP_LOCALES.contains(&code) => Ok(json!({ "kind": "locale", "locale": code })),
            _ => Err("unknown locale".into()),
        },
        // The call over everything (call_float.rs): on or off, nothing else.
        Some("callFloat") => {
            Ok(json!({ "kind": "callFloat", "on": request.get("on").and_then(Value::as_bool).unwrap_or(false) }))
        }
        // The page's ring (ring.rs): that it started, or how it ended, nothing else.
        Some("ring") => match text("state") {
            Some(state) if crate::ring::STATES.contains(&state) => Ok(json!({ "kind": "ring", "state": state })),
            _ => Err("unknown ring state".into()),
        },
        Some("localNetwork") => Ok(json!({ "kind": "localNetwork" })),
        // System Settings on one permission's list: the page's way out where the system refused it something.
        Some("privacy") => match text("pane") {
            Some(pane) if PRIVACY_PANES.contains(&pane) => Ok(json!({ "kind": "privacy", "pane": pane })),
            _ => Err("unknown pane".into()),
        },
        // The Dock's badge: two counts, nothing else.
        Some("badge") => {
            let count = |key: &str| request.get(key).and_then(Value::as_u64).unwrap_or(0).min(100_000);
            Ok(json!({ "kind": "badge", "waiting": count("waiting"), "unread": count("unread") }))
        }
        // The Go menu's organizations: ids like `orgId`, short names.
        Some("orgs") => {
            let list = request.get("orgs").and_then(Value::as_array).ok_or("bad organizations")?;
            let orgs = list
                .iter()
                .take(MAX_ORGS)
                .map(|o| {
                    let id = o.get("id").and_then(Value::as_str).unwrap_or_default();
                    let ok = !id.is_empty()
                        && id.len() <= 64
                        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
                    match display_name(o.get("name")) {
                        Some(name) if ok => Ok(json!({ "id": id, "name": name })),
                        _ => Err("bad organization".to_string()),
                    }
                })
                .collect::<Result<Vec<_>, _>>()?;
            Ok(json!({ "kind": "orgs", "orgs": orgs }))
        }
        // A notification: short text, and a path of the same server to open when the app comes back.
        Some("notify") => {
            let title = text("title").map(str::trim).unwrap_or_default();
            let body = text("body").map(str::trim).unwrap_or_default();
            let path = text("path").unwrap_or("/");
            let fits = !title.is_empty()
                && title.chars().count() <= NOTIFY_TITLE_MAX
                && body.chars().count() <= NOTIFY_BODY_MAX
                && !format!("{title}{body}").chars().any(|c| c.is_control() && c != '\n');
            let local = path.starts_with('/') && !path.starts_with("//") && !path.contains('\\') && path.len() <= 512;
            if !fits || !local {
                return Err("bad notification".into());
            }
            let mut out = json!({ "kind": "notify", "title": title, "body": body, "path": path });
            // Someone's agent uses a phone here: the web's Stop, as the notification's button.
            if let Some(phone) = text("phoneId") {
                if !crate::workspaces::good_id(phone) {
                    return Err("bad notification".into());
                }
                out["stop"] = json!({ "orgId": org()?, "phoneId": phone });
            }
            // A call ringing the person (ADR 0298): the icon keeps calling until they come.
            match request.get("ring") {
                None => {}
                Some(Value::Bool(ring)) => out["ring"] = json!(ring),
                Some(_) => return Err("bad notification".into()),
            }
            Ok(out)
        }
        Some("cacheGet") => {
            let key = text("key").filter(|k| crate::cache::file_for_key(k).is_some()).ok_or("bad cache key")?;
            Ok(json!({ "kind": "cacheGet", "key": key }))
        }
        Some("cacheSet") => {
            let key = text("key").filter(|k| crate::cache::file_for_key(k).is_some()).ok_or("bad cache key")?;
            // The handler moves the validated string out of the original request after checking the server.
            text("value").filter(|v| v.len() <= crate::cache::MAX_VALUE_BYTES).ok_or("bad cache value")?;
            Ok(json!({ "kind": "cacheSet", "key": key }))
        }
        Some("cacheRemove") => {
            let key = text("key").filter(|k| crate::cache::file_for_key(k).is_some()).ok_or("bad cache key")?;
            Ok(json!({ "kind": "cacheRemove", "key": key }))
        }
        Some("cacheClear") => Ok(json!({ "kind": "cacheClear" })),
        _ => Err("unknown request".into()),
    }
}

/// `files` reaches the popover only from the server here's own page, marked `local`: the folder it shows is this
/// computer's.
fn files_gate(mut request: Value, server_here: bool) -> Result<Value, String> {
    if request["kind"] == "files" {
        if !server_here {
            return Err("not_here".into());
        }
        request["local"] = json!(true);
    }
    Ok(request)
}

/// The site's notifications: at most one every 3 seconds (a call's comes at once) and 60 an hour, only while the window
/// isn't in front, and only while the person wants them (Preferences › General). Only a click on one opens its page
/// (`notice_acted`): coming back to the app any other way (its icon, Alt+Tab) leaves the window where it was.
pub struct Notices(Mutex<NoticeState>);

struct NoticeState {
    on: bool,
    sent: VecDeque<Instant>,
}

impl Default for Notices {
    fn default() -> Self {
        Self(Mutex::new(NoticeState { on: true, sent: VecDeque::new() }))
    }
}

const NOTIFY_GAP: Duration = Duration::from_secs(3);
const NOTIFY_PER_HOUR: usize = 60;

/// Whether one more notification fits the limits at `now` (and counts it). A call's (`ring`) skips the gap, since a
/// call can't wait behind a message, and counts toward the hour like any other.
fn notice_fits(sent: &mut VecDeque<Instant>, now: Instant, ring: bool) -> bool {
    while sent.front().is_some_and(|t| now.duration_since(*t) > Duration::from_secs(3600)) {
        sent.pop_front();
    }
    let too_soon = !ring && sent.back().is_some_and(|t| now.duration_since(*t) < NOTIFY_GAP);
    if too_soon || sent.len() >= NOTIFY_PER_HOUR {
        return false;
    }
    sent.push_back(now);
    true
}

fn notify(app: &AppHandle, request: &Value, site: &Url) {
    let Ok(url) = site.join(request["path"].as_str().unwrap_or("/")) else { return };
    let stop = request.get("stop").map(|stop| {
        json!({ "server": site.origin().ascii_serialization(), "orgId": stop["orgId"], "phoneId": stop["phoneId"] })
    });
    let (title, body) = (request["title"].as_str().unwrap_or_default(), request["body"].as_str().unwrap_or_default());
    let ringing = request["ring"].as_bool() == Some(true);
    show_notice(app, title, body, url, stop, ringing);
    if ringing {
        ring(app);
    }
}

/// The person wants the app's notifications (Preferences › General).
pub fn notices_on(app: &AppHandle) -> bool {
    app.state::<Notices>().0.lock().unwrap_or_else(|e| e.into_inner()).on
}

/// A call ringing the person while the window is away: the Dock icon bounces (the taskbar button flashes) until they
/// come, as a call does, where a notification alone is gone in seconds. The ring itself is the page's, which brings the
/// window in front too (ring.rs).
fn ring(app: &AppHandle) {
    let Some(window) = app.get_window(LABEL) else { return };
    if !window.is_focused().unwrap_or(false) {
        let _ = window.request_user_attention(Some(tauri::UserAttentionType::Critical));
    }
}

/// A notification with the site's limits: `url` (a page of a server of the app's list, the one open or another,
/// ADR 0154) opens when it is clicked.
pub fn notice(app: &AppHandle, title: &str, body: &str, url: Url) {
    show_notice(app, title, body, url, None, false);
}

/// `stop`: the server, workspace and phone a Stop button takes back, labelled in the app's language (none before
/// the labels arrived). `ring`: a call's, which skips the gap between notifications (`notice_fits`).
fn show_notice(app: &AppHandle, title: &str, body: &str, url: Url, stop: Option<Value>, ring: bool) {
    let in_front = app.get_window(LABEL).and_then(|w| w.is_focused().ok()).unwrap_or(false);
    {
        let notices = app.state::<Notices>();
        let mut state = notices.0.lock().unwrap_or_else(|e| e.into_inner());
        if in_front || !state.on || !notice_fits(&mut state.sent, Instant::now(), ring) {
            return;
        }
    }
    let mut notice = Notice::new(title, body).opens(&url);
    if let (Some(stop), Some(label)) = (stop, crate::menus::labels(app).get("notifyStop").cloned()) {
        notice = notice.stops(label, stop);
    }
    crate::notices::show(app, notice);
}

/// What the person did with a notification of the app's (`notices::listen`): `tap`, a click on it, or `stop`, its
/// button, with the `url` and `stop` it was shown with. The click opens its own page. Stop: the stop the web's button
/// makes, with the window's session for that server. When it can't (signed out, offline, no longer allowed), the
/// phone's page opens, where Stop is.
pub fn notice_acted(app: &AppHandle, action: &str, url: Option<&Value>, stop: Option<&Value>) {
    let app = app.clone();
    if action == "tap" {
        let Some(url) = tapped_page(url) else { return };
        std::thread::spawn(move || {
            let _ = show_url(&app, url);
        });
        return;
    }
    let Some(stop) = stop.filter(|_| action == "stop").cloned() else { return };
    std::thread::spawn(move || {
        let text = |key: &str| stop[key].as_str().unwrap_or_default().to_string();
        let (server, org, phone) = (text("server"), text("orgId"), text("phoneId"));
        let path = format!("/api/app/organizations/{org}/devices/phones/{phone}/stop");
        let stopped = crate::workspaces::with_session(&app, &server, "POST", &path, Some("{}"))
            .is_ok_and(|answer| (200..300).contains(&answer.status));
        if !stopped {
            if let Ok(url) = format!("{server}/org/{org}/settings/devices/phones/{phone}").parse::<Url>() {
                let _ = show_url(&app, url);
            }
        }
    });
}

/// The page a click on a notification opens: the one it was shown with (its `url` extra).
fn tapped_page(url: Option<&Value>) -> Option<Url> {
    url?.as_str()?.parse().ok()
}

/// The main window came to the front: the other servers' workspaces are read again. Its page stays as it was, even
/// when a notification came meanwhile: only that notification's click opens its page.
pub fn focused(app: &AppHandle) {
    keep_lights(app);
    crate::workspaces::on_focus(app);
    // Brought forward by a notification of the server here: the popover says what happened and how to fix it.
    if crate::local_server::take_notice_click() {
        let _ = crate::present(app, "popover");
    }
}

/// Settings › "Let me know about messages and requests" (the popover sends it at start).
#[tauri::command]
pub fn notify_site_set(app: AppHandle, webview: tauri::Webview, on: bool) -> Result<(), String> {
    if !matches!(webview.label(), "popover" | "main-app") {
        return Err("only the app's own windows set this".into());
    }
    app.state::<Notices>().0.lock().unwrap_or_else(|e| e.into_inner()).on = on;
    Ok(())
}

/// The page's own server, when it is one of the app's (the window shows only those).
fn page_origin(app: &AppHandle, webview: &tauri::Webview) -> Option<String> {
    let origin = webview.url().ok()?.origin().ascii_serialization();
    servers::contains(app, &origin).then_some(origin)
}

/// The system's own dialog before a page pairs this computer: the server's host from the app, the
/// organization's name from the page (display only). False when declined, or before the labels arrived.
fn ask_to_pair(app: &AppHandle, org: &str, host: &str) -> bool {
    let labels = crate::menus::labels(app);
    let (Some(title), Some(body), Some(allow), Some(not_now)) =
        (labels.get("pairTitle"), labels.get("pairBody"), labels.get("pairAllow"), labels.get("pairNotNow"))
    else {
        return false;
    };
    app.dialog()
        .message(body.replace("{host}", host))
        .title(title.replace("{org}", org))
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(allow.clone(), not_now.clone()))
        .blocking_show()
}

/// Settings › This Mac's switch for a workspace this computer doesn't work for yet: the same system dialog as the
/// site's "This Mac", for a server of the app's list. False when declined.
#[tauri::command]
pub async fn pair_ask(app: AppHandle, webview: tauri::Webview, server: String, org: String) -> Result<bool, String> {
    if webview.label() != "main-app" {
        return Err("only the app's settings ask this".into());
    }
    if !servers::get(&app).servers.contains(&server) {
        return Err("not a server of this app".into());
    }
    let org = display_name(Some(&json!(org))).ok_or("bad organization name")?;
    let host = server.parse::<Url>().ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || ask_to_pair(&app, &org, &host)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn this_mac(app: AppHandle, webview: tauri::Webview, request: Value) -> Result<Value, String> {
    // The site itself, not the cover that shares its window.
    if webview.label() != LABEL {
        return Err("only the main window asks this".into());
    }
    let origin = page_origin(&app, &webview).ok_or("not a server of this app")?;
    let mut original = request;
    let mut request = checked(&original)?;
    let server_here = crate::local_server::is_here(&app, &origin);
    // The server here's pages count only while its own child answers there: another program can listen on
    // its port while it is down. A page that loaded as it came up waits for that a moment.
    if server_here {
        let (waiter, asking) = (app.clone(), origin.clone());
        let up = tauri::async_runtime::spawn_blocking(move || {
            crate::local_server::answers_within(&waiter, &asking, Duration::from_secs(10))
        })
        .await
        .unwrap_or(false);
        if !up {
            return Err("not_ready".into());
        }
    }
    crate::cover::site_runs(&app);
    // What the app itself answers (the popover isn't needed).
    match request["kind"].as_str() {
        Some("cacheGet") => {
            let key = request["key"].as_str().unwrap_or_default();
            let value = crate::cache::get(&app, &origin, key);
            return Ok(json!({ "value": value }));
        }
        Some("cacheSet") => {
            let key = request["key"].as_str().unwrap_or_default();
            let Value::String(value) = original["value"].take() else { return Err("bad cache value".into()) };
            crate::cache::set(&app, &origin, key, value)?;
            return Ok(json!({}));
        }
        Some("cacheRemove") => {
            let key = request["key"].as_str().unwrap_or_default();
            crate::cache::remove(&app, &origin, key)?;
            return Ok(json!({}));
        }
        Some("cacheClear") => {
            crate::cache::clear(&app, &origin);
            return Ok(json!({}));
        }
        // Its opening (once) and its web view's memory, for the site's speed report.
        Some("vitals") => {
            let measurer = app.clone();
            let vitals = tauri::async_runtime::spawn_blocking(move || crate::vitals::for_site(&measurer))
                .await
                .map_err(|e| e.to_string())?;
            return serde_json::to_value(vitals).map_err(|e| e.to_string());
        }
        Some("supportChat") => {
            let asking = origin.clone();
            let chat = tauri::async_runtime::spawn_blocking(move || fetch_support_chat(&asking))
                .await
                .map_err(|e| e.to_string())?
                .ok_or("no_support_chat")?;
            let bridge = app.state::<Bridge>();
            bridge.support_chat.lock().unwrap_or_else(|e| e.into_inner()).insert(origin, chat.clone());
            return Ok(json!({ "url": chat }));
        }
        Some("callFloat") => {
            crate::call_float::set(&app, request["on"].as_bool().unwrap_or(false))?;
            return Ok(json!({}));
        }
        Some("ring") => {
            let state = request["state"].as_str().unwrap_or_default().to_string();
            return tauri::async_runtime::spawn_blocking(move || crate::ring::set(&app, state))
                .await
                .map_err(|e| e.to_string())?
                .map(|()| json!({}));
        }
        Some("badge") => {
            let count = |key: &str| u32::try_from(request[key].as_u64().unwrap_or(0)).unwrap_or(u32::MAX);
            crate::dock::set_badge(&app, count("waiting"), count("unread"));
            return Ok(json!({}));
        }
        // The app icon picked on this computer (ADR 0179): kept by the app, for every server's pages.
        Some("appIcon") => {
            if request.get("agent").is_some() {
                let picture = |key: &str| request[key].as_str().and_then(crate::app_icon::picture).ok_or("bad picture");
                crate::app_icon::set_agent(&app, request["agent"].clone(), &picture("dock")?, &picture("window")?)?;
            } else if let Some(id) = request["icon"].as_str() {
                crate::app_icon::set(&app, id)?;
            }
            return Ok(crate::app_icon::kept(&app));
        }
        Some("orgs") => {
            // A new organization on the server here: this computer works for it within seconds. Signed in or a new
            // workspace anywhere: the workspaces are read again, so the app offers this computer to it at once.
            if crate::menus::set_orgs(&app, &request["orgs"]) {
                if server_here {
                    crate::host_sync::trigger(&app);
                }
                crate::workspaces::trigger(&app);
            }
            return Ok(json!({}));
        }
        Some("signIn") => {
            if !server_here {
                return Err("not_here".into());
            }
            {
                let bridge = app.state::<Bridge>();
                let mut last = bridge.signed_in.lock().unwrap_or_else(|e| e.into_inner());
                if last.is_some_and(|at| at.elapsed() < SIGN_IN_GAP) {
                    return Err("too_soon".into());
                }
                *last = Some(Instant::now());
            }
            let signer = app.clone();
            return tauri::async_runtime::spawn_blocking(move || crate::local_server::sign_in_window(&signer, &origin))
                .await
                .map_err(|e| e.to_string())?
                .map(|()| json!({}));
        }
        Some("notify") => {
            if let Ok(site) = origin.parse::<Url>() {
                notify(&app, &request, &site);
            }
            return Ok(json!({}));
        }
        // Only the app's own screens: the person picks and confirms the server there.
        Some("servers") => {
            let route = crate::app_layer::Route::first_run(Some(crate::app_layer::FirstRunMode::Servers));
            crate::app_layer::show(&app, route)?;
            return Ok(json!({}));
        }
        // This computer's settings, never the site's to draw (ADR 0265).
        Some("settings") => {
            let route = settings_route(&request).ok_or("unknown section")?;
            crate::app_layer::open_from_site(&app, route)?;
            return Ok(json!({}));
        }
        // An older site's Preferences tab: the same settings, on the section the tab became.
        Some("prefs") => {
            let route = prefs_route(request["tab"].as_str().unwrap_or_default(), crate::local_server::runs(&app));
            crate::app_layer::open_from_site(&app, route)?;
            return Ok(json!({}));
        }
        Some("thisMacHealth") => {
            let published = *app.state::<HealthPublished>().0.lock().unwrap_or_else(|e| e.into_inner());
            return Ok(health_answer(published, crate::local_server::runs(&app)));
        }
        // The other servers' workspaces, as last read (the page's own server lists its own): the app reads them every
        // minute while this window shows.
        Some("workspaces") => {
            // Never read yet (the app's first check ran before this window existed): read now and answer with it,
            // so the site's menu never starts empty for a minute.
            if crate::workspaces::never_read(&app) {
                let reader = app.clone();
                let _ = tauri::async_runtime::spawn_blocking(move || crate::workspaces::refresh_now(&reader)).await;
            }
            let others: Vec<_> = crate::workspaces::list(&app).into_iter().filter(|s| s.server != origin).collect();
            return Ok(json!({ "servers": others }));
        }
        // "Add a workspace": the first run, in that mode.
        Some("addWorkspace") => {
            let route = crate::app_layer::Route::first_run(Some(crate::app_layer::FirstRunMode::Add));
            crate::app_layer::show(&app, route)?;
            return Ok(json!({}));
        }
        // A workspace on another server of the list: the window goes there (already signed in, its cookies).
        Some("openWorkspace") => {
            let server = request["server"].as_str().unwrap_or_default();
            if !servers::get(&app).servers.iter().any(|s| s == server) {
                return Err("not a server of this app".into());
            }
            // The page there moves the window to that account before it opens (`?as=`, ADR 0183).
            let account = request["account"].as_str().map(|id| format!("?as={id}")).unwrap_or_default();
            let url: Url = format!("{server}/org/{}{account}", request["orgId"].as_str().unwrap_or_default())
                .parse()
                .map_err(|_| "not a URL")?;
            show_url(&app, url)?;
            return Ok(json!({}));
        }
        // A sign-in through this computer: returns go to this window's own server, never anywhere a request says.
        Some("relayArm") => {
            return Ok(crate::oauth_relay::arm_for_window(request["stateHash"].as_str().unwrap_or_default(), &origin));
        }
        Some("relayOpen") => {
            let text = |key: &str| request[key].as_str().unwrap_or_default().to_string();
            return Ok(crate::oauth_relay::open_for_window(
                &app,
                &text("stateHash"),
                &text("url"),
                &text("deviceId"),
                &origin,
            ));
        }
        // Another server of the list on its first page: its sign-in when the window has no session there.
        Some("openServer") => {
            let server = request["server"].as_str().unwrap_or_default();
            if !servers::get(&app).servers.iter().any(|s| s == server) {
                return Err("not a server of this app".into());
            }
            let url: Url = server.parse().map_err(|_| "not a URL")?;
            show_url(&app, url)?;
            return Ok(json!({}));
        }
        _ => {}
    }
    let asks_here = matches!(request["kind"].as_str(), Some("status" | "connect" | "reconnect"));
    let here = asks_here && !crate::processor::too_old() && agents_here(&origin, server_here) && {
        let (home, asking) = (app.path().home_dir().ok(), origin.clone());
        tauri::async_runtime::spawn_blocking(move || home.is_some_and(|h| !crate::discover::served_here(&h, &asking)))
            .await
            .unwrap_or(false)
    };
    if asks_here {
        request["origin"] = json!(origin);
        request["agentsHere"] = json!(here);
        // The server here's own homes point at its loopback address, whichever address the page has.
        if server_here {
            request["local"] = json!(true);
            if let Some(loopback) = crate::local_server::loopback(&app) {
                request["also"] = json!(loopback);
            }
        }
    }
    request = files_gate(request, server_here)?;
    if request["kind"] == "connect" {
        if !here {
            return Err("not_here".into());
        }
        let host = origin.parse::<Url>().ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default();
        let org = request["orgName"]
            .as_str()
            .map(str::to_string)
            .or_else(|| crate::menus::org_name(&app, request["orgId"].as_str().unwrap_or_default()))
            .unwrap_or_else(|| host.clone());
        let asker = app.clone();
        let allowed = tauri::async_runtime::spawn_blocking(move || ask_to_pair(&asker, &org, &host))
            .await
            .unwrap_or(false);
        if !allowed {
            return Err("declined".into());
        }
    }
    let id = app.state::<Bridge>().next.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = mpsc::channel();
    {
        // The state outlives the lock (a temporary `State` would be dropped while still borrowed).
        let bridge = app.state::<Bridge>();
        let mut waiting = bridge.waiting.lock().map_err(|e| e.to_string())?;
        if waiting.len() >= MAX_WAITING {
            return Err("this computer is busy".into());
        }
        waiting.insert(id, tx);
    }
    tauri::async_runtime::spawn_blocking(move || {
        // Right after the app opens, the popover may not listen yet: the request waits for it.
        let bridge = app.state::<Bridge>();
        let since = Instant::now();
        while !bridge.listening.load(Ordering::Relaxed) && since.elapsed() < LISTEN_TIMEOUT {
            std::thread::sleep(Duration::from_millis(50));
        }
        let sent = app.emit_to("popover", "this-mac://request", json!({ "id": id, "request": request }));
        let answer = match sent {
            Ok(()) => rx.recv_timeout(BRIDGE_TIMEOUT).unwrap_or_else(|_| Err("this computer didn't answer".into())),
            Err(e) => Err(e.to_string()),
        };
        let _ = bridge.waiting.lock().map(|mut w| w.remove(&id));
        answer
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The popover listens for `this_mac` requests now.
#[tauri::command]
pub fn this_mac_listening(app: AppHandle, window: tauri::Window) -> Result<(), String> {
    if window.label() != "popover" {
        return Err("only the popover listens".into());
    }
    app.state::<Bridge>().listening.store(true, Ordering::Relaxed);
    Ok(())
}

/// The popover's answer to a `this_mac` request.
#[tauri::command]
pub fn this_mac_reply(app: AppHandle, window: tauri::Window, id: u64, ok: bool, data: Value) -> Result<(), String> {
    if window.label() != "popover" {
        return Err("only the popover answers".into());
    }
    let waiting = app.state::<Bridge>().waiting.lock().map_err(|e| e.to_string())?.remove(&id);
    if let Some(tx) = waiting {
        let answer = if ok {
            Ok(data)
        } else {
            Err(data.as_str().unwrap_or("failed").to_string())
        };
        let _ = tx.send(answer);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_requests_validate_keys_and_sizes_without_copying_the_snapshot() {
        let set = |key: &str, value: Value| checked(&json!({ "kind": "cacheSet", "key": key, "value": value }));
        assert_eq!(set("shell", json!("data")), Ok(json!({ "kind": "cacheSet", "key": "shell" })));
        assert!(set("shell", json!(false)).is_err());
        assert!(set("shell", Value::String("x".repeat(crate::cache::MAX_VALUE_BYTES + 1))).is_err());
        for kind in ["cacheGet", "cacheSet", "cacheRemove"] {
            assert!(checked(&json!({ "kind": kind, "key": "chat:o/../shell", "value": "x" })).is_err());
        }
    }

    #[test]
    fn a_view_more_than_a_point_off_the_window_is_off() {
        let size = |w, h| tauri::LogicalSize::new(w, h);
        assert!(!off_window(size(1512.0, 949.0), size(1512.0, 949.0)));
        assert!(!off_window(size(1512.5, 948.2), size(1512.0, 949.0)));
        assert!(off_window(size(3024.0, 1898.0), size(1512.0, 949.0)));
        assert!(off_window(size(756.0, 474.5), size(1512.0, 949.0)));
        assert!(off_window(size(1512.0, 951.0), size(1512.0, 949.0)));
    }

    #[test]
    fn another_port_of_the_same_name_is_a_move() {
        let site: Url = "https://agentes-mini.tail1234.ts.net:8443".parse().unwrap();
        let at = |u: &str| port_move(&u.parse().unwrap(), &site);
        assert!(at("https://agentes-mini.tail1234.ts.net/org/x"));
        assert!(at("https://agentes-mini.tail1234.ts.net:9443/"));
        assert!(!at("https://agentes-mini.tail1234.ts.net:8443/org/x"));
        assert!(!at("http://agentes-mini.tail1234.ts.net/"));
        assert!(!at("https://other.tail1234.ts.net/"));
        assert!(!at("https://agentes-mini.tail1234.ts.net.evil.example/"));
    }

    fn r(url: &str, site: &str) -> Route {
        route(&url.parse().unwrap(), &site.parse().unwrap(), None)
    }

    #[test]
    fn the_support_chat_loads_in_its_frame_once_the_server_named_it() {
        let site: Url = "https://app.example.com".parse().unwrap();
        let chat = support_chat_origin(&json!({ "supportChat": { "url": "https://help.example.com", "websiteToken": "t" } }));
        assert_eq!(chat.as_deref(), Some("https://help.example.com"));
        let at = |u: &str| route(&u.parse().unwrap(), &site, chat.as_deref());
        assert_eq!(at("https://help.example.com/widget?website_token=t"), Route::Frame);
        // Before the server named it, and anywhere else, it is a link like any other.
        assert_eq!(r("https://help.example.com/widget", "https://app.example.com"), Route::Outside);
        assert_eq!(at("https://help.example.com.evil.example/widget"), Route::Outside);
        assert_eq!(at("https://help.example.com:8443/widget"), Route::Outside);
        // The site's own pages and help keep their routes.
        assert_eq!(at("https://app.example.com/org/x"), Route::Stay);
        assert_eq!(at("https://app.example.com/help/memory"), Route::Outside);
        assert_eq!(support_chat_origin(&json!({ "supportChat": null })), None);
        assert_eq!(support_chat_origin(&json!({ "supportChat": { "url": "javascript:alert(1)" } })), None);
        assert_eq!(support_chat_origin(&json!({})), None);
    }

    #[test]
    fn only_the_web_view_on_top_takes_the_pointer() {
        assert_eq!(pointer_takers(false, false), (true, true), "the site alone");
        assert_eq!(pointer_takers(false, true), (false, true), "the cover over the site");
        assert_eq!(pointer_takers(true, false), (false, false), "the layer over both");
        assert_eq!(pointer_takers(true, true), (false, false), "the layer over the cover");
    }

    #[test]
    fn only_the_cover_and_the_layer_stack_over_the_site() {
        // A third web view over the site would fight it for the cursor unless `pointer_takers` hears of it too.
        let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let call = [".add_", "child("].concat(); // split, so this file doesn't find itself
        let mut found: Vec<String> = std::fs::read_dir(&src)
            .unwrap()
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| std::fs::read_to_string(p).is_ok_and(|s| s.contains(&call)))
            .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        found.sort();
        assert_eq!(found, ["app_layer.rs", "cover.rs"]);
    }

    #[test]
    fn a_burst_of_layouts_places_the_buttons_once_after_it() {
        let wait = Duration::from_millis(150);
        let (placed, placements) = mpsc::channel();
        let later = debounced(wait, move || {
            let _ = placed.send(Instant::now());
        });
        // Send a real burst. A sleep between signals can outlast the debounce on a busy runner.
        for count in [20, 1] {
            for _ in 1..count {
                later.send(()).unwrap();
            }
            let last = Instant::now();
            later.send(()).unwrap();
            let at = placements.recv_timeout(Duration::from_secs(5)).expect("a placement after the burst");
            assert!(at >= last + wait, "never during the burst or left over from the previous one");
        }
        drop(later);
        assert_eq!(placements.recv_timeout(Duration::from_secs(5)), Err(mpsc::RecvTimeoutError::Disconnected));
    }

    #[test]
    fn only_a_click_opens_a_notice_page() {
        // The click opens the page the notification was shown with.
        assert_eq!(
            tapped_page(Some(&json!("https://app.agentes.chat/org/o1/dm/agent/a1?m=9"))).map(|u| u.to_string()),
            Some("https://app.agentes.chat/org/o1/dm/agent/a1?m=9".to_string())
        );
        assert_eq!(tapped_page(None), None);
        assert_eq!(tapped_page(Some(&json!("not a page"))), None);
    }

    #[test]
    fn in_page_moves_and_titles() {
        let go = |u: &str| go_in_page(&u.parse().unwrap());
        assert_eq!(go("https://app.agentes.chat/"), None);
        assert_eq!(
            go("https://app.agentes.chat/org/o1/c/c1?m=9#x").as_deref(),
            Some(r#"(window.__agentesNavigate || ((p) => location.assign(p)))("/org/o1/c/c1?m=9#x")"#)
        );
        assert_eq!(window_title("#loja · Acme"), "#loja · Acme");
        assert_eq!(window_title("agentes.chat · Your team and your agents"), "agentes.chat");
        assert_eq!(window_title("  "), "agentes.chat");
    }

    #[test]
    fn bridge_badge_and_orgs() {
        assert_eq!(
            checked(&json!({ "kind": "badge", "waiting": 3, "unread": 9, "x": 1 })),
            Ok(json!({ "kind": "badge", "waiting": 3, "unread": 9 }))
        );
        assert_eq!(
            checked(&json!({ "kind": "orgs", "orgs": [{ "id": "o-1", "name": " Acme " }] })),
            Ok(json!({ "kind": "orgs", "orgs": [{ "id": "o-1", "name": "Acme" }] }))
        );
        assert!(checked(&json!({ "kind": "orgs", "orgs": [{ "id": "../x", "name": "A" }] })).is_err());
        assert!(checked(&json!({ "kind": "orgs" })).is_err());
    }

    #[test]
    fn routes_follow_the_server_open_now() {
        for site in ["https://app.agentes.chat", "https://agentes.tail1234.ts.net", "http://127.0.0.1:4310"] {
            assert_eq!(r(&format!("{site}/org/x/c/y"), site), Route::Stay);
            assert_eq!(r(&format!("{site}/desktop/sign-in?provider=google&challenge=a"), site), Route::Outside);
            assert_eq!(r(&format!("{site}/desktop/signed-in?to=%2F"), site), Route::Front);
            assert_eq!(r(&format!("{site}/api/app/github-app/manifest/start?state=s"), site), Route::Outside);
            assert_eq!(r(&format!("{site}/api/app/github-app/link/start?state=s&handover=1"), site), Route::Outside);
            assert_eq!(r(&format!("blob:{site}/abc"), site), Route::Stay);
            // What people and agents publish opens in the browser, at the server's address or its content one.
            assert_eq!(r(&format!("{site}/s/abc"), site), Route::Outside);
            assert_eq!(r(&format!("{site}/api/public-drive/abc/view"), site), Route::Outside);
            assert_eq!(r("https://files.example.com/s/abc", site), Route::Outside);
        }
        let own = "https://agentes.tail1234.ts.net";
        assert_eq!(r("https://app.agentes.chat/org/x", own), Route::Outside);
        assert_eq!(r("https://accounts.google.com/o/oauth2", own), Route::Outside);
        assert_eq!(r("http://agentes.tail1234.ts.net/", own), Route::Outside);
        assert_eq!(r("https://agentes.tail1234.ts.net.evil.com/", own), Route::Outside);
        assert_eq!(r("http://127.0.0.1:4311/", "http://127.0.0.1:4310"), Route::Outside);
        assert_eq!(r("mailto:a@b.c", own), Route::Outside);
        assert_eq!(r("agenteschat://desktop/sign-in?code=x", own), Route::Outside);
        for other in ["file:///etc/passwd", "smb://host/share", "tel:+5511", "vscode://file/x", "javascript:alert(1)"] {
            assert_eq!(r(other, own), Route::Drop, "{other}");
        }
        let cloud = "https://app.agentes.chat";
        assert_eq!(r("https://app.agentes.chat/help/memory?lang=en#learns", cloud), Route::Outside);
        assert_eq!(r("https://app.agentes.chat/org/x", cloud), Route::Stay);
    }

    #[test]
    fn the_bot_check_s_frame_stays_in_the_window_and_nothing_else_of_its_host() {
        for site in ["https://app.agentes.chat", "https://agentes.tail1234.ts.net", "http://127.0.0.1:4310"] {
            let frame = "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv/x";
            assert_eq!(r(frame, site), Route::Stay);
            assert_eq!(r("https://challenges.cloudflare.com:443/turnstile/v0/api.js", site), Route::Stay);
            assert_eq!(r("http://challenges.cloudflare.com/turnstile/v0/api.js", site), Route::Outside);
            assert_eq!(r("https://challenges.cloudflare.com:8443/x", site), Route::Outside);
            assert_eq!(r("https://challenges.cloudflare.com.evil.example/x", site), Route::Outside);
            assert_eq!(r("https://evil.example/challenges.cloudflare.com", site), Route::Outside);
            assert_eq!(r("https://www.cloudflare.com/turnstile-privacy-policy/", site), Route::Outside);
        }
    }

    #[test]
    fn agents_work_here_only_for_a_server_elsewhere() {
        assert!(agents_here("https://app.agentes.chat", false), "agentes.chat too");
        assert!(!agents_here("http://127.0.0.1:4310", false));
        assert!(!agents_here("http://localhost:3000", false));
        assert!(agents_here("https://agentes.tail1234.ts.net", false));
        assert!(!agents_here("https://ana-mac.tail1234.ts.net", true), "the server here, at its Tailscale address");
    }

    #[test]
    fn bridge_requests() {
        assert_eq!(checked(&json!({ "kind": "status", "extra": 1 })), Ok(json!({ "kind": "status" })));
        let hash = "a".repeat(64);
        assert_eq!(
            checked(&json!({ "kind": "relayArm", "stateHash": hash, "origin": "https://evil.example" })),
            Ok(json!({ "kind": "relayArm", "stateHash": hash }))
        );
        assert!(checked(&json!({ "kind": "relayArm", "stateHash": "AB" })).is_err());
        let open = json!({ "kind": "relayOpen", "stateHash": hash, "url": "https://as.example.com/authorize?state=s", "deviceId": "0".repeat(32) });
        assert_eq!(checked(&open), Ok(open.clone()));
        assert!(checked(&json!({ "kind": "relayOpen", "stateHash": hash, "url": "file:///etc/passwd", "deviceId": "0".repeat(32) })).is_err());
        assert!(checked(&json!({ "kind": "relayOpen", "stateHash": hash, "url": "https://a.example", "deviceId": "x" })).is_err());
        // The app's speed numbers: whatever else the page sends is dropped.
        assert_eq!(checked(&json!({ "kind": "vitals", "pid": 4 })), Ok(json!({ "kind": "vitals" })));
        // The app icon: an id of the app's, or an agent with its two PNGs (ADR 0179).
        assert_eq!(checked(&json!({ "kind": "appIcon", "icon": "moon" })), Ok(json!({ "kind": "appIcon", "icon": "moon" })));
        assert!(checked(&json!({ "kind": "appIcon", "icon": "../x" })).is_err());
        let png = "iVBORw0KGgoAAAAA";
        let agent = json!({ "orgId": "o", "id": "a", "name": "Dev", "look": { "color": "violet" }, "dock": png, "window": png });
        assert_eq!(
            checked(&json!({ "kind": "appIcon", "agent": agent })),
            Ok(json!({
                "kind": "appIcon",
                "agent": { "orgId": "o", "id": "a", "name": "Dev", "look": { "color": "violet" } },
                "dock": png,
                "window": png,
            }))
        );
        let gif = json!({ "orgId": "o", "id": "a", "name": "Dev", "look": {}, "dock": "R0lGODlh", "window": png });
        assert!(checked(&json!({ "kind": "appIcon", "agent": gif })).is_err());
        assert_eq!(
            checked(&json!({ "kind": "connect", "orgId": "org_1-a", "origin": "https://evil.example" })),
            Ok(json!({ "kind": "connect", "orgId": "org_1-a" }))
        );
        assert_eq!(
            checked(&json!({ "kind": "connect", "orgId": "o1", "orgName": "  Acme  " })),
            Ok(json!({ "kind": "connect", "orgId": "o1", "orgName": "Acme" }))
        );
        assert_eq!(
            checked(&json!({ "kind": "connect", "orgId": "o1", "orgName": "a".repeat(200) }))
                .map(|v| v["orgName"].as_str().map(str::len)),
            Ok(Some(80))
        );
        assert!(checked(&json!({ "kind": "connect", "orgId": "../x" })).is_err());
        assert!(checked(&json!({ "kind": "connect" })).is_err());
        assert_eq!(checked(&json!({ "kind": "prefs", "tab": "folders" })), Ok(json!({ "kind": "prefs", "tab": "folders" })));
        assert!(checked(&json!({ "kind": "prefs", "tab": "advanced" })).is_err());
        assert_eq!(checked(&json!({ "kind": "prefs", "tab": "servers" })), Ok(json!({ "kind": "prefs", "tab": "servers" })));
        assert_eq!(
            checked(&json!({ "kind": "privacy", "pane": "microphone", "x": 1 })),
            Ok(json!({ "kind": "privacy", "pane": "microphone" }))
        );
        assert!(checked(&json!({ "kind": "privacy", "pane": "screen" })).is_err());
        assert_eq!(checked(&json!({ "kind": "reconnect", "orgId": "o1" })), Ok(json!({ "kind": "reconnect", "orgId": "o1" })));
        assert!(checked(&json!({ "kind": "reconnect" })).is_err());
        assert_eq!(checked(&json!({ "kind": "requests", "x": 1 })), Ok(json!({ "kind": "requests" })));
        assert_eq!(checked(&json!({ "kind": "signIn", "key": "x" })), Ok(json!({ "kind": "signIn" })));
        assert_eq!(
            checked(&json!({ "kind": "servers", "url": "https://evil.example" })),
            Ok(json!({ "kind": "servers" }))
        );
        // The page can't name a folder, or say it is the server here (Rust adds `local` itself).
        assert_eq!(
            checked(&json!({ "kind": "files", "path": "/etc", "local": true })),
            Ok(json!({ "kind": "files" }))
        );
        assert!(checked(&json!({ "kind": "runner_send" })).is_err());
    }

    #[test]
    fn workspaces_across_servers() {
        assert_eq!(checked(&json!({ "kind": "workspaces", "server": "x" })), Ok(json!({ "kind": "workspaces" })));
        assert_eq!(checked(&json!({ "kind": "addWorkspace", "page": "/x" })), Ok(json!({ "kind": "addWorkspace" })));
        assert_eq!(
            checked(&json!({ "kind": "openServer", "server": "https://agentes.exemplo.com.br", "path": "/x" })),
            Ok(json!({ "kind": "openServer", "server": "https://agentes.exemplo.com.br" }))
        );
        assert!(checked(&json!({ "kind": "openServer", "server": "https://agentes.exemplo.com.br/login" })).is_err());
        assert_eq!(
            checked(&json!({ "kind": "openWorkspace", "server": "https://agentes.exemplo.com.br", "orgId": "o-1", "path": "/x" })),
            Ok(json!({ "kind": "openWorkspace", "server": "https://agentes.exemplo.com.br", "orgId": "o-1" }))
        );
        for bad in [
            json!({ "kind": "openWorkspace", "server": "https://agentes.exemplo.com.br/org/x", "orgId": "o-1" }),
            json!({ "kind": "openWorkspace", "server": "http://evil.example", "orgId": "o-1" }),
            json!({ "kind": "openWorkspace", "server": "https://agentes.exemplo.com.br", "orgId": "../x" }),
            json!({ "kind": "openWorkspace", "orgId": "o-1" }),
            json!({ "kind": "openWorkspace", "server": "https://agentes.exemplo.com.br", "orgId": "o-1", "account": "../x" }),
        ] {
            assert!(checked(&bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn this_computers_settings_from_the_site() {
        assert_eq!(checked(&json!({ "kind": "settings", "x": 1 })), Ok(json!({ "kind": "settings" })));
        assert_eq!(
            checked(&json!({ "kind": "callFloat", "on": true, "x": 1 })),
            Ok(json!({ "kind": "callFloat", "on": true }))
        );
        assert_eq!(checked(&json!({ "kind": "callFloat", "on": "yes" })), Ok(json!({ "kind": "callFloat", "on": false })));
        assert_eq!(
            checked(&json!({ "kind": "ring", "state": "on", "x": 1 })),
            Ok(json!({ "kind": "ring", "state": "on" }))
        );
        assert!(checked(&json!({ "kind": "ring", "state": "loud" })).is_err());
        assert!(checked(&json!({ "kind": "ring" })).is_err());
        assert_eq!(
            checked(&json!({ "kind": "settings", "section": "folders", "focus": "tools" })),
            Ok(json!({ "kind": "settings", "section": "folders", "focus": "tools" }))
        );
        assert!(checked(&json!({ "kind": "settings", "section": "billing" })).is_err());
        assert!(checked(&json!({ "kind": "settings", "focus": "anything" })).is_err());
        assert_eq!(
            settings_route(&json!({ "kind": "settings", "section": "server", "focus": "reach" })),
            Some(crate::app_layer::Route::settings(Some(crate::app_layer::Section::Server), Some("reach")))
        );
        assert_eq!(
            settings_route(&json!({ "kind": "settings" })),
            Some(crate::app_layer::Route::settings(None, None))
        );
    }

    #[test]
    fn an_older_sites_preferences_tab_opens_its_section() {
        use crate::app_layer::{Route, Section};
        assert_eq!(checked(&json!({ "kind": "prefs", "tab": "servers" })), Ok(json!({ "kind": "prefs", "tab": "servers" })));
        assert_eq!(prefs_route("folders", false), Route::settings(Some(Section::Folders), None));
        assert_eq!(prefs_route("tools", false), Route::settings(Some(Section::Folders), Some("tools")));
        assert_eq!(prefs_route("updates", true), Route::settings(Some(Section::Overview), Some("updates")));
        assert_eq!(prefs_route("servers", true), Route::settings(Some(Section::Server), None));
        assert_eq!(prefs_route("servers", false), Route::settings(Some(Section::App), Some("servers")));
    }

    #[test]
    fn calls_get_the_microphone_camera_and_screen_only_on_the_server_open_now() {
        let site: Url = "https://app.agentes.chat".parse().unwrap();
        let page: Url = "https://app.agentes.chat/o/acme/c/standup".parse().unwrap();
        let other: Url = "https://challenges.cloudflare.com/x".parse().unwrap();
        let port: Url = "https://app.agentes.chat:8443/".parse().unwrap();
        for kind in [PermissionKind::Microphone, PermissionKind::Camera, PermissionKind::DisplayCapture] {
            assert_eq!(media_permission(kind, Some(&page), Some(&site)), PermissionResponse::Allow);
            assert_eq!(media_permission(kind, Some(&other), Some(&site)), PermissionResponse::Deny);
            assert_eq!(media_permission(kind, Some(&port), Some(&site)), PermissionResponse::Deny);
            assert_eq!(media_permission(kind, None, Some(&site)), PermissionResponse::Deny);
            assert_eq!(media_permission(kind, Some(&page), None), PermissionResponse::Deny, "no server chosen yet");
        }
        assert_eq!(media_permission(PermissionKind::Notifications, Some(&page), Some(&site)), PermissionResponse::Default);
        assert_eq!(media_permission(PermissionKind::Geolocation, Some(&other), Some(&site)), PermissionResponse::Default);
    }

    #[test]
    fn health_permissions_and_local_network() {
        assert_eq!(checked(&json!({ "kind": "thisMacHealth", "needs": 9 })), Ok(json!({ "kind": "thisMacHealth" })));
        assert_eq!(health_answer(Some((2, true)), false), json!({ "needs": 2, "server": true }));
        assert_eq!(health_answer(None, true), json!({ "needs": 0, "server": true }), "before the popover said");
        assert_eq!(checked(&json!({ "kind": "localNetwork", "x": 1 })), Ok(json!({ "kind": "localNetwork" })));
        assert_eq!(
            checked(&json!({ "kind": "locale", "locale": "pt-BR", "x": 1 })),
            Ok(json!({ "kind": "locale", "locale": "pt-BR" }))
        );
        assert!(checked(&json!({ "kind": "locale", "locale": "pt-PT" })).is_err());
        assert!(checked(&json!({ "kind": "locale" })).is_err());
        assert_eq!(
            checked(&json!({ "kind": "privacy", "pane": "microphone" })),
            Ok(json!({ "kind": "privacy", "pane": "microphone" }))
        );
        assert_eq!(checked(&json!({ "kind": "privacy", "pane": "network" })), Ok(json!({ "kind": "privacy", "pane": "network" })));
        assert_eq!(checked(&json!({ "kind": "privacy", "pane": "camera" })), Ok(json!({ "kind": "privacy", "pane": "camera" })));
        assert!(checked(&json!({ "kind": "privacy", "pane": "disk" })).is_err());
        assert!(checked(&json!({ "kind": "privacy" })).is_err());
    }

    #[test]
    fn files_only_for_the_server_here() {
        let files = checked(&json!({ "kind": "files", "local": true })).unwrap();
        assert_eq!(files_gate(files.clone(), false), Err("not_here".to_string()));
        assert_eq!(files_gate(files, true), Ok(json!({ "kind": "files", "local": true })));
        assert_eq!(files_gate(json!({ "kind": "status" }), false), Ok(json!({ "kind": "status" })));
    }

    #[test]
    fn notifications_are_checked() {
        let ok = checked(&json!({ "kind": "notify", "title": "Ana mentioned you", "body": "in #general", "path": "/org/o1/c/c1" }));
        assert_eq!(
            ok,
            Ok(json!({ "kind": "notify", "title": "Ana mentioned you", "body": "in #general", "path": "/org/o1/c/c1" }))
        );
        let call = json!({ "kind": "notify", "title": "Ana is calling", "body": "Voice call", "path": "/org/o1/c/c1", "ring": true });
        assert_eq!(checked(&call).map(|r| r["ring"].clone()), Ok(json!(true)));
        let in_use = json!({ "kind": "notify", "title": "Lia is using Pixel 8", "body": "", "orgId": "o1", "phoneId": "p-1" });
        assert_eq!(checked(&in_use).map(|r| r["stop"].clone()), Ok(json!({ "orgId": "o1", "phoneId": "p-1" })));
        for bad in [
            json!({ "kind": "notify", "title": "", "body": "x" }),
            json!({ "kind": "notify", "title": "a".repeat(81), "body": "x" }),
            json!({ "kind": "notify", "title": "x", "body": "b".repeat(181) }),
            json!({ "kind": "notify", "title": "x", "body": "", "path": "//evil.example/x" }),
            json!({ "kind": "notify", "title": "x", "body": "", "path": "https://evil.example/x" }),
            json!({ "kind": "notify", "title": "x\u{7}", "body": "" }),
            json!({ "kind": "notify", "title": "x", "body": "", "phoneId": "p-1" }),
            json!({ "kind": "notify", "title": "x", "body": "", "orgId": "o1", "phoneId": "../p" }),
            json!({ "kind": "notify", "title": "x", "body": "", "ring": "yes" }),
        ] {
            assert!(checked(&bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_page_refused_at_login_loads_again_until_it_is_there() {
        let start = Instant::now();
        let at = |secs| start + Duration::from_secs(secs);
        // The network comes up: at once.
        let mut loads = Loads::new(start);
        assert!(!loads.again(false, at(5)));
        assert!(!loads.again(false, at(10)));
        assert!(loads.again(true, at(15)));
        // That load was refused too, as the network went away again.
        assert!(!loads.again(false, at(20)));
        assert!(!loads.again(true, at(25)), "the page has its time, whatever the network does");
        assert!(loads.again(true, at(30)));
        // The server answers from the start and the page doesn't come: it has its time to load, longer each time.
        let mut loads = Loads::new(start);
        assert!(!loads.again(true, at(5)));
        assert!(!loads.again(true, at(10)));
        assert!(loads.again(true, at(15)));
        assert!(!loads.again(true, at(40)));
        assert!(loads.again(true, at(45)));
        assert!(!loads.again(true, at(100)));
        assert!(loads.again(true, at(105)));
        // Never more than five minutes apart, however long it goes on.
        let mut now = 105;
        for _ in 0..100 {
            now += 300;
            assert!(loads.again(true, at(now)));
        }
    }

    #[test]
    fn notification_limits() {
        let mut sent = VecDeque::new();
        let start = Instant::now();
        assert!(notice_fits(&mut sent, start, false));
        assert!(!notice_fits(&mut sent, start + Duration::from_secs(1), false));
        let mut at = start;
        for _ in 1..NOTIFY_PER_HOUR {
            at += Duration::from_secs(4);
            assert!(notice_fits(&mut sent, at, false));
        }
        assert!(!notice_fits(&mut sent, at + Duration::from_secs(10), false), "60 an hour");
        assert!(notice_fits(&mut sent, start + Duration::from_secs(3601), false), "an hour later the oldest is gone");
    }

    #[test]
    fn a_call_passes_the_gap_and_counts_toward_the_hour() {
        let mut sent = VecDeque::new();
        let start = Instant::now();
        assert!(notice_fits(&mut sent, start, false));
        assert!(notice_fits(&mut sent, start + Duration::from_secs(1), true), "a call a second after a message");
        assert_eq!(sent.len(), 2, "the call counts");
        assert!(!notice_fits(&mut sent, start + Duration::from_secs(2), false), "a message right after it waits");
        let mut at = start + Duration::from_secs(1);
        while sent.len() < NOTIFY_PER_HOUR {
            at += Duration::from_secs(4);
            assert!(notice_fits(&mut sent, at, false));
        }
        assert!(!notice_fits(&mut sent, at + Duration::from_secs(4), true), "past 60 in the hour, a call's too");
    }
}
