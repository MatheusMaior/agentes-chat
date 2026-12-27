//! "Prepare this Mac" (ADR 0165): the macOS permissions agents need here, asked by the app right after pairing so
//! nothing stops them later, and the setup that comes back when macOS quits the app for Screen Recording or Full Disk
//! Access ("Quit & Reopen"). The runners are the app's children, so what the app is granted covers them: the system names the app
//! when a runner's `screencapture` asks. On Windows and Linux there is nothing to ask and every answer is yes.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;
use tauri::{AppHandle, Manager, Url};
use tauri_plugin_opener::OpenerExt;

use crate::app_layer::{Route, Section};

/// The setup kept in the app's data folder while it is on screen: what the page sent, the time and the main
/// window's page (`setup_state_set`).
const FILE: &str = "setup.json";
/// "Quit & Reopen" opens the app again within seconds; a setup older than this was left, not interrupted.
const RESUME_WITHIN_SECS: u64 = 30 * 60;
/// A page's setup is a few short fields.
const MAX_BYTES: usize = 4096;

/// The app opened again on the setup that was on screen (`setup_state_get` says so once, until the next write).
#[derive(Default)]
pub struct Resumed(AtomicBool);

#[derive(Debug, PartialEq)]
pub struct Resume {
    /// The app layer's screen to open again (ADR 0265): the pairing's Prepare step, or This computer's settings.
    pub route: Route,
    /// The main window's page when the setup was kept.
    pub page: Option<Url>,
}

fn file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|dir| dir.join(FILE))
}

fn read(app: &AppHandle) -> Option<Value> {
    let bytes = std::fs::read(file(app)?).ok()?;
    serde_json::from_slice(&bytes).ok().filter(Value::is_object)
}

fn forget(app: &AppHandle) {
    if let Some(path) = file(app) {
        let _ = std::fs::remove_file(path);
    }
}

pub(crate) fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// What to open again for a kept setup, if it is recent enough to be one macOS interrupted.
fn resume_of(state: &Value, now: u64) -> Option<Resume> {
    let at = state.get("at")?.as_u64()?;
    if at > now || now - at > RESUME_WITHIN_SECS {
        return None;
    }
    let text = |key: &str| state.get(key).and_then(Value::as_str).map(str::to_string);
    let route = match state.get("step")?.as_str()? {
        "prepare" => Route::Prepare { org: text("org")?, server: text("server")?, resumed: Some(true) },
        "prefs" => Route::settings(Some(Section::Overview), None),
        // The permission's sheet kept before macOS quit the app to apply it (ADR 0255): it says it is on.
        "permission" => Route::PermissionAsk,
        _ => return None,
    };
    let page = state.get("page").and_then(Value::as_str).and_then(|p| p.parse().ok());
    Some(Resume { route, page })
}

/// Whether two routes are the same screen (a kept setup and the screen closing).
fn same_screen(a: &Route, b: &Route) -> bool {
    std::mem::discriminant(a) == std::mem::discriminant(b)
}

/// At launch: the setup to open again, unless the app started at login (it stays in the background then) or it was
/// left long ago, which is forgotten.
pub fn resume(app: &AppHandle, at_login: bool) -> Option<Resume> {
    let state = read(app)?;
    let resume = resume_of(&state, now()).filter(|_| !at_login);
    match &resume {
        Some(_) => app.state::<Resumed>().0.store(true, Ordering::Relaxed),
        None => forget(app),
    }
    resume
}

/// Its screen closed by hand (the app layer stepped aside): the setup ends with it (quitting never closes the layer, so
/// a kept setup survives that).
pub fn closed(app: &AppHandle, route: &Route) {
    let kept = read(app).and_then(|s| resume_of(&s, now())).map(|r| r.route);
    if kept.is_none_or(|kept| same_screen(&kept, route)) {
        forget(app);
    }
}

/// The main window's page, when it shows a server of the app's.
pub(crate) fn main_page(app: &AppHandle) -> Option<String> {
    let url = app.get_webview(crate::main_window::LABEL)?.url().ok()?;
    let origin = url.origin().ascii_serialization();
    crate::servers::get(app).servers.contains(&origin).then(|| url.to_string())
}

/// Async, as the other commands that read or write files: a sync command runs on the main thread.
#[tauri::command]
pub async fn setup_state_get(app: AppHandle) -> Result<Option<Value>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut state = read(&app)?;
        resume_of(&state, now())?;
        state["resumed"] = Value::Bool(app.state::<Resumed>().0.load(Ordering::Relaxed));
        Some(state)
    })
    .await
    .map_err(|e| e.to_string())
}

/// Keeps the setup on screen (with the time and the main window's page), or, null, forgets it.
#[tauri::command]
pub async fn setup_state_set(app: AppHandle, state: Option<Value>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || keep_setup(&app, state)).await.map_err(|e| e.to_string())?
}

fn keep_setup(app: &AppHandle, state: Option<Value>) -> Result<(), String> {
    app.state::<Resumed>().0.store(false, Ordering::Relaxed);
    let Some(mut state) = state else {
        forget(app);
        return Ok(());
    };
    let Some(fields) = state.as_object_mut() else { return Err("not a setup".into()) };
    fields.remove("resumed");
    fields.insert("at".into(), now().into());
    match main_page(app) {
        Some(page) => fields.insert("page".into(), page.into()),
        None => fields.remove("page"),
    };
    let bytes = serde_json::to_vec(&state).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_BYTES {
        return Err("setup too large".into());
    }
    let path = file(app).ok_or("no data folder")?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(path, bytes).map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
}

/// `ask`: the system's prompt the first time (it lists the app under Screen Recording); either way, whether the app
/// may record the screen now, which changes only once it opens again.
#[cfg(target_os = "macos")]
fn screen_allowed(ask: bool) -> bool {
    // SAFETY: CoreGraphics calls without arguments, on macOS 10.15 and later (the app needs 11).
    unsafe {
        if ask {
            CGRequestScreenCaptureAccess()
        } else {
            CGPreflightScreenCaptureAccess()
        }
    }
}

#[cfg(not(target_os = "macos"))]
fn screen_allowed(_ask: bool) -> bool {
    true
}

#[tauri::command]
pub fn screen_access() -> bool {
    screen_allowed(false)
}

/// macOS's own prompt was raised in this run of the app: it comes once, so asking again opens System Settings instead.
static SCREEN_ASKED: AtomicBool = AtomicBool::new(false);

/// What the app does when the person asks for Screen Recording: nothing once on; the first time in this run, macOS's
/// own prompt, after forgetting the app's old entry (`tccutil reset`): a grant names the build it was given to, so after
/// an update an ad-hoc signed app's switch shows on while macOS refuses this build and prompts on every capture, and
/// turning it off and on again doesn't help. Afterwards, the pane in System Settings. Whether it is on now.
struct ScreenAsk<'a> {
    asked: &'a AtomicBool,
    allowed: &'a dyn Fn() -> bool,
    reset: &'a dyn Fn(),
    prompt: &'a dyn Fn() -> bool,
    pane: &'a dyn Fn(),
}

fn screen_ask(ask: ScreenAsk) -> bool {
    if (ask.allowed)() {
        return true;
    }
    if ask.asked.swap(true, Ordering::Relaxed) {
        (ask.pane)();
        return false;
    }
    (ask.reset)();
    (ask.prompt)()
}

#[cfg(target_os = "macos")]
fn tcc_reset(identifier: &str) {
    let _ = std::process::Command::new("/usr/bin/tccutil").args(["reset", "ScreenCapture", identifier]).status();
}

#[cfg(not(target_os = "macos"))]
fn tcc_reset(_identifier: &str) {}

/// Off the main thread: `tccutil` is a process.
#[tauri::command]
pub async fn screen_request(app: AppHandle) -> Result<bool, String> {
    let identifier = app.config().identifier.clone();
    tauri::async_runtime::spawn_blocking(move || {
        screen_ask(ScreenAsk {
            asked: &SCREEN_ASKED,
            allowed: &|| screen_allowed(false),
            reset: &|| tcc_reset(&identifier),
            prompt: &|| screen_allowed(true),
            pane: &|| {
                if let Some(url) = pane_url("screen") {
                    let _ = app.opener().open_url(url, None::<&str>);
                }
            },
        })
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> bool;
}

#[cfg(target_os = "macos")]
fn accessibility_allowed() -> bool {
    // SAFETY: an ApplicationServices call without arguments, on every macOS the app runs on.
    unsafe { AXIsProcessTrusted() }
}

#[cfg(not(target_os = "macos"))]
fn accessibility_allowed() -> bool {
    true
}

/// Accessibility (the person's apps, ADR 0258): whether macOS lets the app, and the runners it starts, use other apps'
/// controls. Asks nothing: the app sends the person to its pane in System Settings.
#[tauri::command]
pub fn accessibility_access() -> bool {
    accessibility_allowed()
}

/// Whether the first of `files` that is there opens.
fn opens_first(files: &[PathBuf]) -> bool {
    files
        .iter()
        .map(std::fs::File::open)
        .find(|r| !matches!(r, Err(e) if e.kind() == io::ErrorKind::NotFound))
        .is_some_and(|r| r.is_ok())
}

/// Full Disk Access has no prompt and no call that reads it. The privacy database opens only with it, and a refused
/// open is "operation not permitted", never a prompt: the user's copy, or the system's on an account without one yet.
#[tauri::command]
pub async fn disk_access(app: AppHandle) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || disk_allowed(&app)).await.map_err(|e| e.to_string())
}

/// `disk_access`, blocking (it opens a file): also read with this computer's other essentials (`always_on.rs`).
pub fn disk_allowed(app: &AppHandle) -> bool {
    if !cfg!(target_os = "macos") {
        return true;
    }
    let tcc = Path::new("Library/Application Support/com.apple.TCC/TCC.db");
    let files: Vec<PathBuf> =
        app.path().home_dir().ok().map(|home| home.join(tcc)).into_iter().chain([Path::new("/").join(tcc)]).collect();
    opens_first(&files)
}

/// macOS's version (`15.1`), which says whether Local Network is a permission there (15 and later).
#[cfg(target_os = "macos")]
pub fn system_version() -> Option<String> {
    let mut buf = [0u8; 32];
    let mut len = buf.len();
    // SAFETY: a NUL-terminated name, a buffer with its length, and no new value.
    let err = unsafe {
        libc::sysctlbyname(
            c"kern.osproductversion".as_ptr(),
            buf.as_mut_ptr().cast(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    if err != 0 {
        return None;
    }
    let text = std::str::from_utf8(buf.get(..len)?).ok()?.trim_end_matches('\0');
    (!text.is_empty()).then(|| text.to_owned())
}

#[cfg(not(target_os = "macos"))]
pub fn system_version() -> Option<String> {
    None
}

/// Local Network (macOS 15 and later) has no call that reads it either. A Bonjour browse from the app raises its
/// prompt the first time, and the grant covers adb, the app's grandchild, pairing Android phones over Wi-Fi.
#[cfg(target_os = "macos")]
fn browse_briefly() -> Result<(), String> {
    use std::ffi::{c_char, c_void};
    type Reply = extern "C" fn(*mut c_void, u32, u32, i32, *const c_char, *const c_char, *const c_char, *mut c_void);
    extern "C" fn ignore(
        _: *mut c_void,
        _: u32,
        _: u32,
        _: i32,
        _: *const c_char,
        _: *const c_char,
        _: *const c_char,
        _: *mut c_void,
    ) {
    }
    // dns_sd.h, in libSystem.
    extern "C" {
        fn DNSServiceBrowse(
            sd: *mut *mut c_void,
            flags: u32,
            interface: u32,
            regtype: *const c_char,
            domain: *const c_char,
            reply: Reply,
            context: *mut c_void,
        ) -> i32;
        fn DNSServiceRefDeallocate(sd: *mut c_void);
    }
    let mut sd = std::ptr::null_mut();
    // SAFETY: a valid out pointer, a NUL-terminated type, the default domain and a reply that is never called
    // (nothing processes results); the ref is freed once below.
    let err = unsafe {
        DNSServiceBrowse(&mut sd, 0, 0, c"_adb-tls-connect._tcp".as_ptr(), std::ptr::null(), ignore, std::ptr::null_mut())
    };
    if err != 0 {
        return Err(format!("browse failed ({err})"));
    }
    std::thread::sleep(std::time::Duration::from_secs(2));
    // SAFETY: the ref DNSServiceBrowse made, freed once.
    unsafe { DNSServiceRefDeallocate(sd) };
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn browse_briefly() -> Result<(), String> {
    Ok(())
}

/// Off the main thread: the browse stays open a moment.
#[tauri::command]
pub async fn network_ask() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(browse_briefly).await.map_err(|e| e.to_string())?
}

/// System Settings › Privacy & Security on one pane; or Notifications on the app's own entry (the way back once the
/// person turned the app's notifications off: no prompt asks twice, ADR 0265).
fn pane_url(pane: &str) -> Option<String> {
    if pane == "notifications" {
        return Some("x-apple.systempreferences:com.apple.preference.notifications?id=chat.agentes.desktop".into());
    }
    let anchor = match pane {
        "screen" => "Privacy_ScreenCapture",
        "disk" => "Privacy_AllFiles",
        "network" => "Privacy_LocalNetwork",
        "microphone" => "Privacy_Microphone",
        "camera" => "Privacy_Camera",
        "accessibility" => "Privacy_Accessibility",
        "automation" => "Privacy_Automation",
        "app_management" => "Privacy_AppBundles",
        _ => return None,
    };
    Some(format!("x-apple.systempreferences:com.apple.preference.security?{anchor}"))
}

#[tauri::command]
pub async fn privacy_open(app: AppHandle, pane: String) -> Result<(), String> {
    let url = pane_url(&pane).ok_or("unknown pane")?;
    tauri::async_runtime::spawn_blocking(move || app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_setup_left_minutes_ago_comes_back_on_its_screen_and_an_old_or_odd_one_does_not() {
        let at = 1_000_000;
        let prepare = json!({
            "step": "prepare",
            "org": "Acme",
            "server": "https://app.agentes.chat",
            "at": at,
            "page": "https://app.agentes.chat/org/o1",
        });
        assert_eq!(
            resume_of(&prepare, at + 60),
            Some(Resume {
                route: Route::Prepare {
                    org: "Acme".into(),
                    server: "https://app.agentes.chat".into(),
                    resumed: Some(true)
                },
                page: Some("https://app.agentes.chat/org/o1".parse().unwrap())
            })
        );
        assert_eq!(
            resume_of(&json!({ "step": "prefs", "at": at }), at),
            Some(Resume { route: Route::settings(Some(Section::Overview), None), page: None })
        );
        assert_eq!(resume_of(&prepare, at + RESUME_WITHIN_SECS + 1), None);
        assert_eq!(resume_of(&prepare, at - 1), None);
        assert_eq!(resume_of(&json!({ "step": "other", "at": at }), at), None);
        assert_eq!(resume_of(&json!({ "step": "prepare" }), at), None);
        // A Prepare kept without its workspace or server can't be drawn again.
        assert_eq!(resume_of(&json!({ "step": "prepare", "org": "Acme", "at": at }), at), None);
    }

    #[test]
    fn a_setup_ends_only_with_its_own_screen() {
        let prepare = Route::Prepare { org: "Acme".into(), server: "https://app.agentes.chat".into(), resumed: None };
        let other = Route::Prepare { org: "Beta".into(), server: "https://x.example".into(), resumed: Some(true) };
        assert!(same_screen(&prepare, &other));
        assert!(!same_screen(&prepare, &Route::settings(None, None)));
        assert!(same_screen(&Route::settings(Some(Section::Overview), None), &Route::settings(None, Some("tools"))));
    }

    #[test]
    fn a_permission_setup_comes_back_as_its_sheet() {
        let at = 1_000_000;
        assert_eq!(
            resume_of(&json!({ "step": "permission", "permission": "screen", "at": at }), at + 5),
            Some(Resume { route: Route::PermissionAsk, page: None })
        );
    }

    #[test]
    fn screen_recording_asks_macos_once_a_run_after_forgetting_the_old_entry_then_opens_settings() {
        use std::cell::RefCell;
        let calls = RefCell::new(Vec::new());
        let asked = AtomicBool::new(false);
        let on = std::cell::Cell::new(false);
        let ask = || {
            screen_ask(ScreenAsk {
                asked: &asked,
                allowed: &|| on.get(),
                reset: &|| calls.borrow_mut().push("reset"),
                prompt: &|| {
                    calls.borrow_mut().push("prompt");
                    false
                },
                pane: &|| calls.borrow_mut().push("pane"),
            })
        };
        assert!(!ask());
        assert!(!ask());
        assert!(!ask());
        assert_eq!(*calls.borrow(), ["reset", "prompt", "pane", "pane"]);
        on.set(true);
        assert!(ask());
        assert_eq!(calls.borrow().len(), 4);
    }

    #[test]
    fn full_disk_access_reads_from_the_first_probe_that_is_there() {
        let dir = std::env::temp_dir().join(format!("agentes-prepare-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let there = dir.join("there");
        std::fs::write(&there, b"x").unwrap();
        let missing = dir.join("missing");
        assert!(opens_first(&[missing.clone(), there.clone()]));
        assert!(!opens_first(&[missing.clone()]));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&there, std::fs::Permissions::from_mode(0o000)).unwrap();
            // Root opens anything; everyone else is refused, and a refusal is the answer, not a reason to look on.
            // SAFETY: geteuid has no preconditions.
            let root = unsafe { libc::geteuid() } == 0;
            assert_eq!(opens_first(&[there.clone(), dir.clone()]), root);
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_system_version_reads_as_macos_writes_it() {
        let version = system_version().expect("kern.osproductversion");
        let major: u32 = version.split('.').next().and_then(|m| m.parse().ok()).expect(&version);
        assert!(major >= 11, "{version}");
    }

    #[test]
    fn only_the_known_privacy_panes_open() {
        assert_eq!(
            pane_url("screen").as_deref(),
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
        );
        assert_eq!(
            pane_url("disk").as_deref(),
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")
        );
        assert_eq!(
            pane_url("network").as_deref(),
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork")
        );
        assert_eq!(
            pane_url("microphone").as_deref(),
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone")
        );
        assert_eq!(
            pane_url("notifications").as_deref(),
            Some("x-apple.systempreferences:com.apple.preference.notifications?id=chat.agentes.desktop")
        );
        assert_eq!(
            pane_url("app_management").as_deref(),
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_AppBundles")
        );
        assert_eq!(
            pane_url("accessibility").as_deref(),
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
        );
        assert_eq!(
            pane_url("automation").as_deref(),
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Automation")
        );
        assert_eq!(
            pane_url("camera").as_deref(),
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_Camera")
        );
        assert_eq!(pane_url("files"), None);
        assert_eq!(pane_url("x-apple.systempreferences:com.apple.Accounts"), None);
    }
}
