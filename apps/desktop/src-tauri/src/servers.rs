//! The servers this app opens and the one open now (`servers.json` in the app's config folder): agentes.chat,
//! a server of the person's own (an https address, or plain http on this computer), or several. The main
//! window loads the current one. agentes.chat's pages get the capability of `capabilities/main.json`; any
//! other server's get the same one, added at runtime for that origin only.

use std::collections::BTreeSet;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::ipc::CapabilityBuilder;
use tauri::{AppHandle, Manager, Url};

/// agentes.chat Cloud.
pub const CLOUD: &str = "https://app.agentes.chat";
const FILE: &str = "servers.json";
/// Servers kept in the list; choosing another past this drops the oldest that isn't open.
const MAX_SERVERS: usize = 20;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ServerFile {
    /// The origin the main window opens; None until the first run chose one.
    pub current: Option<String>,
    pub servers: Vec<String>,
}

impl ServerFile {
    /// `origin` joins the list (once) and becomes the current one.
    pub fn choose(&mut self, origin: &str) {
        if !self.servers.iter().any(|s| s == origin) {
            self.servers.push(origin.to_string());
        }
        while self.servers.len() > MAX_SERVERS {
            let Some(pos) = self.servers.iter().position(|s| s != origin) else { break };
            self.servers.remove(pos);
        }
        self.current = Some(origin.to_string());
    }

    /// `old` is known by `new` now, in its place (the server here's address moves with reach).
    pub fn replace(&mut self, old: &str, new: &str) {
        let Some(pos) = self.servers.iter().position(|s| s == old) else { return };
        self.servers[pos] = new.to_string();
        // Already in the list too: it stays once, in its first place.
        let mut seen = false;
        self.servers.retain(|s| s != new || !std::mem::replace(&mut seen, true));
        if self.current.as_deref() == Some(old) {
            self.current = Some(new.to_string());
        }
    }

    /// `origin` leaves the list; when it was open, the first one left opens instead (or none: the first run).
    pub fn remove(&mut self, origin: &str) {
        self.servers.retain(|s| s != origin);
        if self.current.as_deref() == Some(origin) {
            self.current = self.servers.first().cloned();
        }
    }
}

#[derive(Default)]
pub struct Servers {
    file: Mutex<ServerFile>,
    /// Origins whose pages already got the main window's capability (it can be added only once).
    granted: Mutex<BTreeSet<String>>,
}

/// The origin of an address the app may open: https with a host, or plain http on this computer's own
/// loopback (nothing on the network sees it there); never with a user or password. None for anything else.
pub fn origin_of(url: &str) -> Option<String> {
    if url.len() > 2048 || url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return None;
    }
    let parsed = Url::parse(url).ok()?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    let host = parsed.host_str()?;
    // An address, not a name that starts like one (`127.evil.example`).
    let loopback = host == "localhost"
        || host.parse::<std::net::Ipv4Addr>().is_ok_and(|ip| ip.is_loopback())
        || host.trim_start_matches('[').trim_end_matches(']').parse::<std::net::Ipv6Addr>().is_ok_and(|ip| ip.is_loopback());
    match parsed.scheme() {
        "https" => Some(parsed.origin().ascii_serialization()),
        "http" if loopback => Some(parsed.origin().ascii_serialization()),
        _ => None,
    }
}

/// A server on this computer (`http://127.0.0.1:…`, `localhost`): `origin_of` takes plain http only there.
pub fn is_loopback(origin: &str) -> bool {
    origin.starts_with("http://")
}

/// What may follow a chosen server's origin: its sign-in or sign-up page, a new workspace (`/onboarding`, the
/// welcome window's "Add a workspace", ADR 0154), or a link's one-time sign-in (`/desktop/handover#token=`) or owner
/// claim (`/owner#claim=`), whose secrets the page takes out at once. And the server's accounts (ADR 0183): its
/// sign-in for one more beside those signed in (`/login?add=1`), or its first page as one of them (`/?as=<id>`).
pub fn page_path(page: &str) -> bool {
    let secret = |s: &str| (20..=200).contains(&s.len()) && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    match page {
        "/login" | "/signup" | "/onboarding" | "/login?add=1" => true,
        _ => {
            page.strip_prefix("/?as=").is_some_and(crate::workspaces::good_id)
                || page
                    .strip_prefix("/desktop/handover#token=")
                    .or_else(|| page.strip_prefix("/owner#claim="))
                    .is_some_and(secret)
        }
    }
}

fn path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join(FILE))
}

/// The list on disk; None before the first start wrote it, or when it can't be read.
fn read(app: &AppHandle) -> Option<ServerFile> {
    let text = fs::read_to_string(path(app)?).ok()?;
    let mut file: ServerFile = serde_json::from_str(&text).ok()?;
    // Anything that isn't an address the app may open is dropped, whoever wrote it.
    file.servers.retain(|s| origin_of(s).as_deref() == Some(s.as_str()));
    if file.current.as_ref().is_some_and(|c| !file.servers.contains(c)) {
        file.current = None;
    }
    Some(file)
}

fn write(app: &AppHandle, file: &ServerFile) {
    let Some(path) = path(app) else { return };
    if let Some(dir) = path.parent() {
        let _ = fs::create_dir_all(dir);
    }
    let tmp = path.with_extension("json.tmp");
    if let Ok(text) = serde_json::to_string_pretty(file) {
        if fs::write(&tmp, text).is_ok() {
            let _ = fs::rename(&tmp, &path);
        }
    }
}

fn lock(app: &AppHandle) -> std::sync::MutexGuard<'_, ServerFile> {
    app.state::<Servers>().inner().file.lock().unwrap_or_else(|e| e.into_inner())
}

/// At start: the list as it was, or none yet (no `servers.json`: the first run).
/// Only writes back if no file existed yet or sanitization changed it.
pub fn load(app: &AppHandle) {
    let loaded = read(app);
    let write_back = loaded.is_none();
    let file = loaded.unwrap_or_default();
    *lock(app) = file.clone();
    if write_back {
        write(app, &file);
    }
    for origin in &file.servers {
        grant(app, origin);
    }
}

pub fn get(app: &AppHandle) -> ServerFile {
    lock(app).clone()
}

/// Checks whether `origin` is in the server list without cloning the whole `Vec<String>`.
pub fn contains(app: &AppHandle, origin: &str) -> bool {
    lock(app).servers.iter().any(|s| s == origin)
}

pub fn current(app: &AppHandle) -> Option<Url> {
    lock(app).current.as_deref().and_then(|c| c.parse().ok())
}

/// `origin` becomes the server the main window opens.
pub fn choose(app: &AppHandle, origin: &str) {
    grant(app, origin);
    let (file, new) = {
        let mut file = lock(app);
        let new = !file.servers.iter().any(|s| s == origin);
        file.choose(origin);
        (file.clone(), new)
    };
    write(app, &file);
    crate::menus::servers_changed(app);
    // Connections of this computer to it that waited for the person to open it here (`ownership::own_home`).
    if new {
        let app = app.clone();
        std::thread::spawn(move || app.state::<crate::runners::Runners>().rescan(&app));
    }
}

pub fn replace(app: &AppHandle, old: &str, new: &str) {
    grant(app, new);
    let file = {
        let mut file = lock(app);
        file.replace(old, new);
        file.clone()
    };
    write(app, &file);
    crate::menus::servers_changed(app);
    // The site's workspace menu lists the new address now, never the old one for a minute.
    crate::workspaces::trigger(app);
}

/// `replace` at the app's start, before its menus and windows exist (the server here's address in an older app's
/// list, `local_server::migrate_list`): only the list, in memory and on disk.
pub fn migrate(app: &AppHandle, old: &str, new: &str) {
    grant(app, new);
    let file = {
        let mut file = lock(app);
        file.replace(old, new);
        file.clone()
    };
    write(app, &file);
}

pub fn remove(app: &AppHandle, origin: &str) {
    let file = {
        let mut file = lock(app);
        file.remove(origin);
        file.clone()
    };
    write(app, &file);
    crate::menus::servers_changed(app);
}

/// The main window's cookies of `origin` go. On this computer cookies are per host, not per port, so there only the
/// sign-in the server here names after its port (`agentes-<PORT>.…`, ADR 0265 §5) goes: another server on 127.0.0.1
/// keeps its own. From a thread of its own only (`cookies`).
pub fn drop_cookies(app: &AppHandle, origin: &str) {
    let (Some(page), Ok(url)) = (app.get_webview(crate::main_window::LABEL), origin.parse::<Url>()) else { return };
    crate::cookies::remove(&page, move |c| crate::workspaces::own_cookie(c, &url));
}

/// What the main window's page may ask, on agentes.chat (`capabilities/main.json`) as on any other server (`grant`).
const MAIN_PERMISSIONS: &[&str] = &[
    "core:window:allow-start-dragging",
    "core:window:allow-internal-toggle-maximize",
    "allow-this-mac",
    "allow-context-menu",
    "allow-page-ready",
    "allow-window-button",
    "notification:allow-is-permission-granted",
];

/// The main window's capability for a server other than agentes.chat, for its own origin only.
fn grant(app: &AppHandle, origin: &str) {
    if origin == CLOUD {
        return;
    }
    let state = app.state::<Servers>();
    let mut granted = state.inner().granted.lock().unwrap_or_else(|e| e.into_inner());
    if !granted.insert(origin.to_string()) {
        return;
    }
    let id: String = origin.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let capability = MAIN_PERMISSIONS.iter().fold(
        CapabilityBuilder::new(format!("main-{id}"))
            .remote(format!("{origin}/*"))
            .local(false)
            .webview(crate::main_window::LABEL),
        |capability, permission| capability.permission(*permission),
    );
    if let Err(err) = app.add_capability(capability) {
        eprintln!("agentes.chat: no capability for {origin}: {err}");
        granted.remove(origin);
    }
}

#[tauri::command]
pub fn servers_get(app: AppHandle) -> ServerFile {
    get(&app)
}

/// The welcome window, the popover or Preferences chose a server (the person confirmed it there): the main
/// window opens on it, on `page` when given. Async: a sync command runs on the main thread, and making a
/// window from there never finishes on Windows (WebView2 needs that thread: a black window, the call hangs).
#[tauri::command]
pub async fn server_choose(app: AppHandle, server: String, page: Option<String>) -> Result<(), String> {
    let origin = origin_of(&server).filter(|o| *o == server).ok_or("not a server address")?;
    if page.as_deref().is_some_and(|p| !page_path(p)) {
        return Err("not a page to open".into());
    }
    // The server here at its address for people (typed, or found by discovery) opens at its loopback one (ADR 0265 §5).
    let origin = crate::local_server::origin_here(&app, &origin);
    choose(&app, &origin);
    let url: Url = format!("{origin}{}", page.as_deref().unwrap_or("")).parse().map_err(|_| "not a URL")?;
    crate::main_window::show_url(&app, url)
}

/// A server leaves the list: the window's sign-in there goes with it (its cookies; the account and the server stay),
/// and a window still on it moves to the server open now, or to the first run when none is left. Async, with the cookies on a
/// thread of their own: reading or deleting them from a sync command deadlocks on Windows (WebView2).
#[tauri::command]
pub async fn server_remove(app: AppHandle, server: String) -> Result<(), String> {
    remove(&app, &server);
    let page = app.get_webview(crate::main_window::LABEL);
    let showing = page.as_ref().and_then(|p| p.url().ok()).is_some_and(|u| u.origin().ascii_serialization() == server);
    // On this computer only the sign-in named after its port goes (`drop_cookies`): the others are other servers'.
    {
        let (app, server) = (app.clone(), server.clone());
        tauri::async_runtime::spawn_blocking(move || drop_cookies(&app, &server)).await.map_err(|e| e.to_string())?;
    }
    // Its workspaces leave the window's list now, not at the next minute's read.
    crate::workspaces::trigger(&app);
    match current(&app) {
        Some(next) if showing => crate::main_window::show_url(&app, next)?,
        // No server left: the window stays, with the first run over it (ADR 0265).
        None => {
            if let Some(page) = app.get_webview(crate::main_window::LABEL) {
                let _ = page.navigate("about:blank".parse().map_err(|_| "not a URL")?);
            }
            crate::app_layer::show(&app, crate::app_layer::Route::first_run(None))?;
        }
        _ => {}
    }
    Ok(())
}

/// "Sign out of this server" (Preferences › Servers): the server ends the window's session there (as the phone signs
/// out, no `Origin`, `X-Agentes-Client: mobile`), its cookies go (on this computer, only those named after its port:
/// `drop_cookies`), and it stays in the list, signed out; a window on it goes to its sign-in. Async for the cookies
/// (Windows).
#[tauri::command]
pub async fn server_sign_out(app: AppHandle, server: String) -> Result<(), String> {
    if !get(&app).servers.iter().any(|s| *s == server) {
        return Err("not a server of this app".into());
    }
    let url: Url = server.parse().map_err(|_| "not a URL")?;
    let Some(page) = app.get_webview(crate::main_window::LABEL) else { return Ok(()) };
    let showing = page.url().is_ok_and(|u| u.origin().ascii_serialization() == server);
    let asking = server.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let cookies: Vec<_> =
            crate::cookies::read(&page).into_iter().filter(|c| crate::workspaces::sent_to(c, &url)).collect();
        let cookie = crate::workspaces::cookie_header(cookies.iter().map(|c| (c.name(), c.value())));
        if !cookie.is_empty() {
            let agent = ureq::AgentBuilder::new().timeout(std::time::Duration::from_secs(10)).redirects(0).build();
            let _ = agent
                .post(&format!("{asking}/api/auth/sign-out"))
                .set("Cookie", &cookie)
                .set("X-Agentes-Client", "mobile")
                .set("Content-Type", "application/json")
                .send_string("{}");
        }
        crate::cookies::remove(&page, move |c| crate::workspaces::own_cookie(c, &url));
    })
    .await
    .map_err(|e| e.to_string())?;
    crate::workspaces::trigger(&app);
    if showing {
        let login: Url = format!("{server}/login").parse().map_err(|_| "not a URL")?;
        crate::main_window::show_url(&app, login)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_server_s_pages_may_ask_what_agentes_chat_s_may() {
        let file: serde_json::Value = serde_json::from_str(include_str!("../capabilities/main.json")).unwrap();
        let listed: Vec<&str> = file["permissions"].as_array().unwrap().iter().filter_map(|p| p.as_str()).collect();
        assert_eq!(listed, MAIN_PERMISSIONS);
        // The notification plugin's stand-in asks this as every page loads: refused, it was an unhandled rejection.
        assert!(MAIN_PERMISSIONS.contains(&"notification:allow-is-permission-granted"));
    }

    #[test]
    fn addresses_the_app_may_open() {
        assert_eq!(origin_of("https://agentes.tail1234.ts.net/login?x=1").as_deref(), Some("https://agentes.tail1234.ts.net"));
        assert_eq!(origin_of("https://chat.example.com:8443").as_deref(), Some("https://chat.example.com:8443"));
        assert_eq!(origin_of("http://127.0.0.1:4310").as_deref(), Some("http://127.0.0.1:4310"));
        assert_eq!(origin_of("http://localhost:3000/").as_deref(), Some("http://localhost:3000"));
        assert_eq!(origin_of("http://[::1]:4310").as_deref(), Some("http://[::1]:4310"));
        assert_eq!(origin_of("http://127.0.0.2:4310").as_deref(), Some("http://127.0.0.2:4310"));
        for bad in [
            "http://127.evil.example:4310",
            "http://127.0.0.1.evil.example",
            "http://[::2]:4310",
            "http://192.168.1.20:3000",
            "http://chat.example.com",
            "https://ana:secret@chat.example.com",
            "ftp://files.example.com",
            "agenteschat://connect?server=x",
            "https://app.agentes.chat/ x",
            "",
        ] {
            assert_eq!(origin_of(bad), None, "{bad}");
        }
        assert!(is_loopback("http://127.0.0.1:4310"));
        assert!(!is_loopback(CLOUD));
    }

    #[test]
    fn pages_that_may_follow_a_server() {
        let token = "Ab0-_".repeat(8);
        assert!(page_path("/login"));
        assert!(page_path("/signup"));
        assert!(page_path("/onboarding"));
        assert!(page_path("/login?add=1"));
        assert!(page_path("/?as=u_1-a"));
        assert!(!page_path("/?as="));
        assert!(!page_path("/?as=u1&next=//evil.example"));
        assert!(page_path(&format!("/desktop/handover#token={token}")));
        assert!(page_path(&format!("/owner#claim={token}")));
        assert!(!page_path("/desktop/handover#token=short"));
        assert!(!page_path(&format!("/owner#claim={token}&x=<script>")));
        assert!(!page_path("/org/x"));
        assert!(!page_path("//evil.example/login"));
        assert!(!page_path(""));
    }

    #[test]
    fn choosing_and_removing() {
        let mut file = ServerFile::default();
        file.choose(CLOUD);
        file.choose("https://agentes.tail1234.ts.net");
        file.choose(CLOUD);
        assert_eq!(file.servers, vec![CLOUD.to_string(), "https://agentes.tail1234.ts.net".to_string()]);
        assert_eq!(file.current.as_deref(), Some(CLOUD));
        file.remove(CLOUD);
        assert_eq!(file.current.as_deref(), Some("https://agentes.tail1234.ts.net"));
        file.remove("https://agentes.tail1234.ts.net");
        assert_eq!(file, ServerFile::default());
        for n in 0..30 {
            file.choose(&format!("https://s{n}.example.com"));
        }
        assert_eq!(file.servers.len(), MAX_SERVERS);
        assert_eq!(file.current.as_deref(), Some("https://s29.example.com"));
    }

    #[test]
    fn the_server_here_moves_with_reach() {
        let here = "http://127.0.0.1:4310";
        let tailnet = "https://ana-mac.tail1234.ts.net";
        let mut file = ServerFile { current: Some(here.into()), servers: vec![CLOUD.into(), here.into()] };
        file.replace(here, tailnet);
        assert_eq!(file, ServerFile { current: Some(tailnet.into()), servers: vec![CLOUD.into(), tailnet.into()] });
        file.replace(tailnet, here);
        assert_eq!(file.servers, vec![CLOUD.to_string(), here.to_string()]);
        file.current = Some(CLOUD.into());
        file.replace("https://unknown.example.com", tailnet);
        assert_eq!(file.servers, vec![CLOUD.to_string(), here.to_string()], "only a server of the list moves");
    }
}
