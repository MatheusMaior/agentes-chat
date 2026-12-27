//! agentes.chat for macOS, Windows and Linux: one window (ADR 0265), the server open now (agentes.chat or a
//! server of the person's own, `servers`) with the app's own screens over it (`app_layer`: the first run that finds
//! one, This computer's settings, the sheets), and, only while agents work on this computer for a server of the
//! person's own, the runners it spawns (one per organization) and the menu bar popover. On every system it can also
//! run agentes.chat itself, as
//! its child (`local_server`, with this computer as its agents' computer, `host_sync`). Rust stays thin:
//! windows, the tray, the server list, links, the children, single instance, start at login, notifications,
//! native dialogs and self-update. Everything else lives in the runner and the server (TypeScript) and in the
//! web view.

mod address;
#[cfg(target_os = "windows")]
mod alt_key;
mod always_on;
mod app_icon;
mod app_layer;
mod background;
mod bench;
mod call_float;
mod cache;
mod comeback;
mod cookies;
mod cover;
mod deep_link;
mod discover;
mod dock;
mod graphics;
mod health;
mod host_sync;
mod local_server;
mod main_window;
mod menus;
mod notch;
mod notices;
mod oauth_relay;
mod ownership;
mod prepare;
mod problem_report;
mod processor;
mod programs;
mod ring;
mod runners;
#[cfg(target_os = "windows")]
mod seen;
mod servers;
#[cfg(target_os = "macos")]
mod sign_in_sheet;
#[cfg(target_os = "windows")]
mod snap;
mod tailscale;
mod title_bar;
mod tray;
mod vitals;
mod window_state;
#[cfg(target_os = "windows")]
mod windows_process;
mod workspaces;

use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, RunEvent, Url, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as _};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_positioner::{Position, WindowExt};
use tauri_plugin_updater::{Update, UpdaterExt};

use comeback::Opens;
use runners::{RunnerInfo, Runners};

/// The app's windows besides the main one (the notch is its own, `notch.rs`): only the menu bar's popover. Everything
/// else is the main window's app layer (ADR 0265).
const WINDOWS: &[&str] = &["popover"];

/// Send a shared update once. The local views listen with their web view label (host/tauri.ts).
fn emit_to_views<S: Serialize + Clone>(app: &AppHandle, labels: &[&str], event: &str, payload: S) {
    let _ = app.emit_filter(
        event,
        payload,
        |target| matches!(target, tauri::EventTarget::Webview { label } if labels.contains(&label.as_str())),
    );
}

/// When the popover last hid because it lost focus: a click on the tray icon blurs it first,
/// and that same click must not open it again.
struct PopoverClock(Mutex<Option<Instant>>);

#[derive(Serialize)]
struct AppInfo {
    version: String,
    os: &'static str,
    arch: &'static str,
    /// The system's own version where it is read (macOS: `15.1`).
    system: Option<String>,
    renderer: &'static str,
    /// The line people copy: versions, and on Linux how it draws (graphics.rs).
    details: String,
}

/// The providers' own sign-in pages the runner gets from `claude auth login` / `codex login --device-auth`
/// (ADR 0041): the account dialog's "Open the link" when the browser didn't open by itself.
fn is_sign_in_url(url: &str) -> bool {
    const PREFIXES: &[&str] = &[
        "https://claude.com/cai/oauth/authorize?",
        "https://claude.ai/oauth/authorize?",
        "https://auth.openai.com/codex/device",
    ];
    PREFIXES.iter().any(|p| url.starts_with(p))
}

/// The app's own builds ("Download version …" in Updates), whichever server it opens.
fn is_app_download(url: &str) -> bool {
    url.starts_with("https://app.agentes.chat/api/desktop/download/")
}

/// The phone app's pages in the stores (Settings › Server on this computer › Use on another device, packages/client
/// lib/phone-apps.ts `phoneStores`): Google Play's page of the app, and an invitation to the iPhone app's beta.
fn is_phone_store(url: &str) -> bool {
    url == "https://play.google.com/store/apps/details?id=chat.agentes.app"
        || url
            .strip_prefix("https://testflight.apple.com/join/")
            .is_some_and(|code| (4..=16).contains(&code.len()) && code.bytes().all(|b| b.is_ascii_alphanumeric()))
}

/// The help pages on the docs site ("Which one to choose?", "How folders work"), whichever server it opens:
/// `https://agentes.chat/docs/<page>`, or under a language folder (`/pt/docs/<page>`).
fn is_help_page(url: &str) -> bool {
    let Some(path) = url.strip_prefix("https://agentes.chat/") else {
        return false;
    };
    let path = match path.split_once('/') {
        Some((lang, rest)) if lang.len() == 2 && lang.bytes().all(|b| b.is_ascii_lowercase()) => rest,
        _ => path,
    };
    path.starts_with("docs/")
}

/// The popover, right under the menu bar icon (made at start, `tauri.conf.json`).
pub(crate) fn present(app: &AppHandle, name: &str) -> Result<(), String> {
    if !WINDOWS.contains(&name) {
        return Err(format!("unknown window: {name}"));
    }
    let window = app.get_webview_window(name).ok_or("window not found")?;
    let _ = window.move_window(Position::TrayCenter);
    let _ = window.unminimize();
    window.show().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())?;
    let _ = app.emit("window://shown", name);
    Ok(())
}

/// A panel (the menu bar's popover, the notch's island) stays out of the Window menu and the Dock's list of
/// windows: only the app's real windows are listed there, each by its own name.
#[cfg(target_os = "macos")]
pub(crate) fn keep_out_of_window_list(ns_window: *mut std::ffi::c_void) {
    use objc2::{msg_send, runtime::AnyObject};
    // SAFETY: an NSWindow pointer from Tauri, used on the main thread.
    unsafe {
        if let Some(w) = (ns_window as *mut AnyObject).as_ref() {
            let _: () = msg_send![w, setExcludedFromWindowsMenu: true];
        }
    }
}

/// The launch argument start at login passes, so a login start stays in the menu bar.
const AUTOSTART_ARG: &str = "--autostart";

/// "Open the app": the main window on the server open now, or the first run while there is none. A first run whose
/// window was closed (its setup going on, or stopped on the step that failed) comes back where it is: the red button
/// only hides the window and leaves the first run in it.
pub(crate) fn open_app(app: &AppHandle) {
    if app_layer::route(app).is_some() && app.get_window(main_window::LABEL).is_some() {
        let _ = main_window::front(app);
    } else if servers::current(app).is_some() {
        let _ = main_window::open(app, None);
    } else {
        let _ = app_layer::show(app, app_layer::Route::first_run(None));
    }
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn toggle_popover(app: &AppHandle) {
    let Some(window) = app.get_webview_window("popover") else { return };
    POPOVER_KEPT.store(false, Ordering::Release);
    if window.is_visible().unwrap_or(false) {
        let _ = window.hide();
        return;
    }
    let clock = app.state::<PopoverClock>();
    let just_hid = clock
        .0
        .lock()
        .ok()
        .and_then(|at| *at)
        .map(|at| at.elapsed() < Duration::from_millis(300))
        .unwrap_or(false);
    if !just_hid {
        let _ = present(app, "popover");
    }
}

/// The children finish their work: every runner gets `shutdown` and a few seconds, and the server here
/// drains (at most 25 s), side by side.
fn stop_children(app: &AppHandle) {
    let server = {
        let app = app.clone();
        std::thread::spawn(move || local_server::shutdown(&app))
    };
    app.state::<Runners>().shutdown_all();
    cache::flush_on_quit();
    window_state::flush_on_quit();
    let _ = server.join();
}

/// A program the app starts opens no console window of its own on Windows (the runner, the server and the
/// tools they call are console programs, and the app has no console to lend them). Nothing elsewhere.
pub(crate) fn no_console(command: &mut std::process::Command) -> &mut std::process::Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// How a program the app waited on ended: its exit code (None when the app ended it), what it printed (1 MB of
/// each at most), and why the app ended it, if it did.
pub(crate) struct Ran {
    pub code: Option<i32>,
    pub out: String,
    pub err: String,
    pub cut: Option<Cut>,
}

#[derive(Debug, PartialEq)]
pub(crate) enum Cut {
    /// It ran past its limit.
    TooLong,
    /// Cancel, or the app quitting.
    Stopped,
}

/// What `run_watched` does next, from what the program printed so far.
pub(crate) enum Watch {
    /// Keeps waiting, up to the wait it was given.
    Wait,
    /// Keeps waiting, up to this long from its start.
    WaitUpTo(Duration),
    /// Ends it now (`Cut::Stopped`).
    Stop,
}

/// The one way the app waits on a program (Tailscale, the server's `migrate` and database moves, `host --once`):
/// until it ends, `wait` passes or `stop` says so, checked every 50 ms; a cut kills it. Its output is read while
/// it runs: a pipe holds 64 KB, and `tailscale status --json` on a large tailnet prints more, so a reader after
/// the exit would never see it end. A program it started that outlives it keeps the pipes open until it ends too.
pub(crate) fn run_program(command: &mut Command, wait: Duration, stop: &dyn Fn() -> bool) -> io::Result<Ran> {
    run_watched(command, wait, &mut |_| if stop() { Watch::Stop } else { Watch::Wait })
}

/// `run_program`, with `watch` asked every 50 ms, given what the program printed so far (both outputs, as they
/// came), whether to wait longer or end it: `tailscale serve` names the page for allowing HTTPS and then waits
/// there until it is allowed.
pub(crate) fn run_watched(
    command: &mut Command,
    wait: Duration,
    watch: &mut dyn FnMut(&str) -> Watch,
) -> io::Result<Ran> {
    let mut child = no_console(command)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let (sent, arrived) = mpsc::channel::<Vec<u8>>();
    let reader = |pipe: Option<Box<dyn Read + Send>>, sent: mpsc::Sender<Vec<u8>>| {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            if let Some(pipe) = pipe {
                let mut pipe = pipe.take(1024 * 1024);
                let mut chunk = [0u8; 8192];
                loop {
                    match pipe.read(&mut chunk) {
                        Ok(0) => break,
                        Ok(n) => {
                            bytes.extend_from_slice(&chunk[..n]);
                            let _ = sent.send(chunk[..n].to_vec());
                        }
                        Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
                        Err(_) => break,
                    }
                }
            }
            String::from_utf8_lossy(&bytes).into_owned()
        })
    };
    let out = reader(child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>), sent.clone());
    let err = reader(child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>), sent);
    let started = Instant::now();
    let mut so_far = String::new();
    let (code, cut) = loop {
        while let Ok(chunk) = arrived.try_recv() {
            so_far.push_str(&String::from_utf8_lossy(&chunk));
        }
        let cut = match child.try_wait() {
            Ok(Some(status)) => break (status.code(), None),
            Ok(None) => match watch(&so_far) {
                Watch::Stop => Cut::Stopped,
                Watch::Wait if started.elapsed() <= wait => {
                    std::thread::sleep(Duration::from_millis(50));
                    continue;
                }
                Watch::WaitUpTo(longer) if started.elapsed() <= wait.max(longer) => {
                    std::thread::sleep(Duration::from_millis(50));
                    continue;
                }
                _ => Cut::TooLong,
            },
            // It can't be asked.
            Err(_) => Cut::TooLong,
        };
        let _ = child.kill();
        let _ = child.wait();
        break (None, Some(cut));
    };
    Ok(Ran { code, out: out.join().unwrap_or_default(), err: err.join().unwrap_or_default(), cut })
}

/// Graceful quit: the children stop, then the app exits.
pub(crate) fn begin_quit(app: AppHandle) {
    leave(app, Then::Quit);
}

#[derive(Clone, Copy, PartialEq)]
enum Then {
    Quit,
    Reopen,
    /// Reopens without coming in front of what the person has there (an update nobody asked for).
    ReopenBehind,
}

/// Quitting, or reopening: once, the windows go at once (on a Mac the Dock icon with them), the children stop, then the
/// app exits or opens anew.
fn leave(app: AppHandle, then: Then) {
    let runners = app.state::<Runners>();
    if runners.is_quitting() {
        return;
    }
    // Quit in the opening's first seconds: not the end that makes the next one draw without the graphics card.
    #[cfg(target_os = "linux")]
    cover::started(&app);
    if let Some(window) = app.get_window(main_window::LABEL) {
        window_state::remember(&window, false);
    }
    for name in WINDOWS.iter().chain([&main_window::LABEL, &notch::LABEL]) {
        if let Some(window) = app.get_window(name) {
            let _ = window.hide();
        }
    }
    background::leaving(&app);
    std::thread::spawn(move || {
        stop_children(&app);
        if then == Then::Quit {
            app.exit(0);
        } else {
            relaunch(&app, then == Then::ReopenBehind);
        }
    });
}

/// Opens the app anew. On macOS, Tauri's `restart` runs `open -n` while this instance still lives, so the new one
/// gets a Dock icon of its own beside the one kept in the Dock, and the single-instance check may hand it back to
/// the one quitting. Here a detached shell waits for this process to end, then opens the bundle without `-n`:
/// LaunchServices starts it in the icon already there. Not in a bundle (a dev build): Tauri's own restart.
/// `behind`: LaunchServices leaves it in the background, and so does the app itself (`UPDATED_ARG`).
#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
fn relaunch(app: &AppHandle, behind: bool) {
    #[cfg(target_os = "macos")]
    if let Some(bundle) = std::env::current_exe().ok().as_deref().and_then(bundle_of) {
        use std::os::unix::process::CommandExt;
        let said = if behind { Some(UPDATED_ARG) } else { std::env::var_os(REOPENED_VAR).map(|_| REOPENED_ARG) };
        let spawned = Command::new("/bin/sh")
            .arg("-c")
            .arg(RELAUNCH_SCRIPT)
            .arg(bundle)
            .arg(std::process::id().to_string())
            .arg(if behind { "-g" } else { "" })
            .args(relaunch_args(std::env::args(), said))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(0)
            .spawn();
        if spawned.is_ok() {
            app.exit(0);
            return;
        }
    }
    app.restart();
}

/// `$0` the bundle, `$1` the pid to wait for (at most 30 s), `$2` an option of `open` or nothing, the rest the app's
/// arguments.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const RELAUNCH_SCRIPT: &str = concat!(
    r#"pid=$1; how=$2; shift 2; i=0; "#,
    r#"while kill -0 "$pid" 2>/dev/null && [ $i -lt 300 ]; do sleep 0.1; i=$((i+1)); done; "#,
    r#"exec /usr/bin/open $how "$0" --args "$@""#,
);

/// The `.app` a binary at `…/X.app/Contents/MacOS/x` belongs to.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn bundle_of(exe: &Path) -> Option<std::path::PathBuf> {
    let macos = exe.parent()?;
    let contents = macos.parent()?;
    let bundle = contents.parent()?;
    let named = |p: &Path, name: &str| p.file_name().is_some_and(|n| n == name);
    (named(macos, "MacOS") && named(contents, "Contents") && bundle.extension().is_some_and(|e| e == "app"))
        .then(|| bundle.to_path_buf())
}

/// The arguments the reopened app gets: its own (the program left out), and `said`, what this reopening is
/// (`REOPENED_ARG`, `UPDATED_ARG`), never carried on to the next. `open` hands the new app no environment of ours, so on
/// macOS it is said with an argument.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn relaunch_args(args: impl Iterator<Item = String>, said: Option<&str>) -> Vec<String> {
    args.skip(1).filter(|a| a != REOPENED_ARG && a != UPDATED_ARG).chain(said.map(String::from)).collect()
}

#[tauri::command]
async fn runners_list(app: AppHandle) -> Result<Vec<RunnerInfo>, String> {
    // Spawning a child and writing its stdin can briefly hold the map lock. Never wait for it on the UI thread.
    tauri::async_runtime::spawn_blocking(move || app.state::<Runners>().list()).await.map_err(|e| e.to_string())
}

/// Off the main thread: writing to a busy runner's stdin pipe must never stall the UI thread.
#[tauri::command]
async fn runner_send(app: AppHandle, home_id: String, line: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<Runners>().send(&home_id, &line))
        .await
        .map_err(|e| e.to_string())?
}

/// Off the main thread: it makes the home's folders and starts its runner.
#[tauri::command]
async fn runner_add(app: AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<Runners>().add(&app))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn runner_remove(app: AppHandle, home_id: String) -> Result<(), String> {
    // Stopping waits for the runner to finish: off the main thread.
    tauri::async_runtime::spawn_blocking(move || app.state::<Runners>().remove(&app, &home_id))
        .await
        .map_err(|e| e.to_string())?
}

/// A page of a server this app opens goes to the main window, on that server; a provider's sign-in page, the
/// app's own downloads and the help pages open in the person's browser. Nothing else. Async, as every command
/// that may make a window (`server_choose`).
#[tauri::command]
async fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    open_link(&app, &url)
}

/// `open_external`'s rules, also for a link the app layer opens in a new window (`app_layer.rs`).
pub(crate) fn open_link(app: &AppHandle, url: &str) -> Result<(), String> {
    if url.len() > 4096 || url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("not a link the app opens".into());
    }
    if is_sign_in_url(url)
        || is_app_download(url)
        || is_help_page(url)
        || is_phone_store(url)
        || programs::is_program_page(url)
    {
        return app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string());
    }
    let page: Url = url.parse().map_err(|_| "not a URL")?;
    main_window::show_url(app, page)
}

/// Off the main thread: a folder on a drive that went away keeps `is_dir` waiting.
#[tauri::command]
async fn reveal_folder(app: AppHandle, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = Path::new(&path);
        if !folder.is_absolute() || !folder.is_dir() {
            return Err("not a folder".to_string());
        }
        app.opener().open_path(path.as_str(), None::<&str>).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The system's folder picker is open. The popover that opened it loses its focus to it and stays up meanwhile
/// (`on_window_event`), and a second pick opens no second picker over it.
static PICKING: AtomicBool = AtomicBool::new(false);
/// The popover came up for a request (a folder asked for from the apps), not a click on the menu bar icon. Raised
/// while another app is in front it never gets the focus it would lose, so it stays until the person answers or
/// hides it, instead of going the moment it shows.
static POPOVER_KEPT: AtomicBool = AtomicBool::new(false);

/// One picker at a time, for the person here: the app comes forward first, or a picker raised over another app's
/// window goes away with it.
#[tauri::command]
async fn pick_folder(app: AppHandle) -> Option<String> {
    if PICKING.swap(true, Ordering::AcqRel) {
        return None;
    }
    struct Done;
    impl Drop for Done {
        fn drop(&mut self) {
            PICKING.store(false, Ordering::Release);
        }
    }
    let _done = Done;
    bring_forward(&app);
    let picked = app.dialog().file().blocking_pick_folder()?;
    picked.into_path().ok().map(|p| p.to_string_lossy().into_owned())
}

#[cfg(target_os = "macos")]
fn bring_forward(app: &AppHandle) {
    let _ = app.run_on_main_thread(|| {
        use objc2::runtime::AnyObject;
        use objc2::{class, msg_send};
        // SAFETY: NSApplication's shared instance, on the main thread.
        unsafe {
            let ns_app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            if !ns_app.is_null() {
                let _: () = msg_send![ns_app, activateIgnoringOtherApps: true];
            }
        }
    });
}

#[cfg(not(target_os = "macos"))]
fn bring_forward(_app: &AppHandle) {}

#[tauri::command]
fn set_tray_state(app: AppHandle, state: String) -> Result<(), String> {
    tray::set_state(&app, &state)
}

/// The popover (the notch's "open"); every other screen is the app layer's (`layer_show`). `keep`: the popover,
/// raised for a request, stays up when it loses focus (`POPOVER_KEPT`); shown without it, it hides on focus loss again.
#[tauri::command]
async fn show_window(app: AppHandle, name: String, keep: Option<bool>) -> Result<(), String> {
    if name == "popover" {
        POPOVER_KEPT.store(keep == Some(true), Ordering::Release);
    }
    present(&app, &name)
}

#[tauri::command]
fn hide_window(app: AppHandle, name: String) -> Result<(), String> {
    if !WINDOWS.contains(&name.as_str()) {
        return Err(format!("unknown window: {name}"));
    }
    if name == "popover" {
        POPOVER_KEPT.store(false, Ordering::Release);
    }
    let Some(window) = app.get_webview_window(&name) else { return Ok(()) };
    window.hide().map_err(|e| e.to_string())
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    begin_quit(app);
}

/// Quit from the menu while agents work here: the system's own dialog asks, a window of its own that stays up while
/// another window takes focus (the popover hides on any focus loss, and has the main window's title). The words come
/// from the popover in the app's language; true when the person chose to quit.
#[tauri::command]
async fn quit_ask(
    app: AppHandle,
    window: tauri::Window,
    title: String,
    body: String,
    quit: String,
    cancel: String,
) -> Result<bool, String> {
    if window.label() != "popover" {
        return Err("only the popover asks this".into());
    }
    if [&title, &body, &quit, &cancel].iter().any(|s| s.is_empty() || s.chars().count() > 400) {
        return Err("bad words".into());
    }
    let asker = app.clone();
    let yes = tauri::async_runtime::spawn_blocking(move || {
        asker
            .dialog()
            .message(body)
            .title(title)
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(quit, cancel))
            .blocking_show()
    })
    .await
    .map_err(|e| e.to_string())?;
    if yes {
        begin_quit(app);
    }
    Ok(yes)
}

/// Async, as every command that reads files (Linux's graphics cards and system name here): a sync command runs on
/// the main thread, and the windows stand still while it waits.
#[tauri::command]
async fn app_info(app: AppHandle) -> Result<AppInfo, String> {
    tauri::async_runtime::spawn_blocking(move || AppInfo {
        version: app.package_info().version.to_string(),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        system: prepare::system_version(),
        renderer: graphics::renderer(),
        details: graphics::details(&app),
    })
    .await
    .map_err(|e| e.to_string())
}

/// Async: start at login is a file (macOS, Linux) or the registry (Windows).
#[tauri::command]
async fn autostart_get(app: AppHandle) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || app.autolaunch().is_enabled().map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn autostart_set(app: AppHandle, on: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let launcher = app.autolaunch();
        let result = if on { launcher.enable() } else { launcher.disable() };
        result.map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn notify(app: AppHandle, title: String, body: String) {
    notices::show(&app, notices::Notice::new(title, body));
}

#[derive(Default)]
struct Updating {
    /// The update being checked for or downloaded now, by its number: Cancel drops it (nothing is installed until it is
    /// whole).
    going: Mutex<Option<(u64, Box<dyn Fn() + Send>)>>,
    last: AtomicU64,
    /// Downloaded by the app itself: `update_finish` installs or drops it.
    fetched: Mutex<Option<(Update, Vec<u8>)>>,
}

const UPDATE_PROGRESS_EVENT: &str = "update://progress";
/// What an update ends with that is no failure of it.
const CANCELLED: &str = "cancelled";
const ALREADY_DOWNLOADING: &str = "already downloading";

/// The newer version, signed with the key built into the app (checked by the plugin), or none. Err "cancelled": Cancel
/// dropped the check or the download. `by_itself`: the app's own download, which says no progress, gives way to one the
/// person asks for, and whose installer on Windows shows no window.
async fn download_update(app: &AppHandle, by_itself: bool) -> Result<Option<(Update, Vec<u8>)>, String> {
    let updating = app.state::<Updating>();
    {
        let mut going = updating.going.lock().unwrap_or_else(|e| e.into_inner());
        if by_itself && going.is_some() {
            return Err(ALREADY_DOWNLOADING.into());
        }
        if let Some((_, abort)) = going.take() {
            abort();
        }
    }
    // Windows runs the installer and ends the app at once, and the installer can't replace the files of a
    // runner or a server still running: they stop first there (then the plugin's own cleanup, which this
    // replaces).
    let before_exit = app.clone();
    let mut builder = app.updater_builder();
    if by_itself {
        builder = builder.installer_arg("/S");
    }
    let updater = builder
        .timeout(Duration::from_secs(30))
        // The plugin's requests never time out by themselves: a download that receives nothing for a minute
        // fails, while a slow one that still moves goes on (the limit resets on every read).
        .configure_client(|client| client.read_timeout(Duration::from_secs(60)))
        .on_before_exit(move || {
            stop_children(&before_exit);
            before_exit.cleanup_before_exit();
        })
        .build()
        .map_err(|e| e.to_string())?;
    let progress = app.clone();
    // The check and the download are one task: Preferences shows Cancel from the click, and the check can take
    // its 30 s.
    let task = tauri::async_runtime::spawn(async move {
        let Some(mut update) = updater.check().await? else {
            return Ok(None);
        };
        // The 30 s are the check's: a download of any length is fine while it keeps moving.
        update.timeout = None;
        let (mut got, mut said) = (0u64, None::<u64>);
        let on_chunk = move |chunk: usize, total: Option<u64>| {
            got += chunk as u64;
            // Once per percent, or per MB without a size: never once per chunk.
            let step = total.map_or(got / 1_048_576, |t| got * 100 / t.max(1));
            if !by_itself && said != Some(step) {
                said = Some(step);
                let _ = progress.emit_to(app_layer::LABEL, UPDATE_PROGRESS_EVENT, (got, total));
            }
        };
        let bytes = update.download(on_chunk, || {}).await?;
        Ok::<_, tauri_plugin_updater::Error>(Some((update, bytes)))
    });
    let abort = task.inner().abort_handle();
    let number = updating.last.fetch_add(1, Ordering::Relaxed);
    *updating.going.lock().unwrap_or_else(|e| e.into_inner()) = Some((number, Box::new(move || abort.abort())));
    let done = task.await;
    {
        // Another download may have taken this one's place.
        let mut going = updating.going.lock().unwrap_or_else(|e| e.into_inner());
        if going.as_ref().is_some_and(|(n, _)| *n == number) {
            *going = None;
        }
    }
    match done {
        Ok(found) => found.map_err(|e| e.to_string()),
        Err(_) => Err(CANCELLED.into()),
    }
}

/// Installs it, stops the runners and the server here, and opens the new version, which starts its own.
fn install_update(app: AppHandle, update: Update, bytes: Vec<u8>, by_itself: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    may_run(&app, &update, &bytes).map_err(|e| update_failed(&app, e.to_string()))?;
    comeback::keep(&app, by_itself);
    // Windows: the installer runs and the app ends here.
    if let Err(e) = update.install(bytes) {
        let e = update_failed(&app, e.to_string());
        // Refused after all, with everything closed for it (`on_before_exit`): this version opens again as it was.
        #[cfg(target_os = "windows")]
        if app.state::<Runners>().is_shut_down() {
            if let Ok(exe) = tauri::utils::platform::current_exe() {
                let _ = Command::new(exe).arg(comeback::NOT_UPDATED_ARG).spawn();
            }
            std::process::exit(0);
        }
        comeback::forget(&app);
        return Err(e);
    }
    leave(app, if by_itself { Then::ReopenBehind } else { Then::Reopen });
    Ok(())
}

/// Whether Windows lets this installer run (a company's rule, an antivirus), found out before anything closes for it:
/// it is started paused, and ended before it does anything.
#[cfg(target_os = "windows")]
fn may_run(app: &AppHandle, update: &Update, bytes: &[u8]) -> io::Result<()> {
    use std::os::windows::process::CommandExt;
    const CREATE_SUSPENDED: u32 = 0x4;
    // Named as the updater's own, which a rule may go by, in a folder `clear_old_installers` knows.
    let named = format!("{}-{}", app.package_info().name, update.version);
    let dir = std::env::temp_dir().join(format!("{named}{INSTALLER_DIR}paused"));
    std::fs::create_dir_all(&dir)?;
    let file = dir.join(format!("{named}-installer.exe"));
    let ran = std::fs::write(&file, bytes)
        .and_then(|()| Command::new(&file).creation_flags(CREATE_SUSPENDED).spawn())
        .and_then(|mut paused| paused.kill().and_then(|()| paused.wait()));
    let _ = std::fs::remove_dir_all(&dir);
    ran.map(|_| ())
}

/// What the updater's folder for a downloaded installer has after the app's name and the version, before six letters
/// or digits.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const INSTALLER_DIR: &str = "-updater-";

/// A folder the updater left in the temporary one: `agentes.chat-1.2.3-updater-aB3dE6`.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn is_installer_dir(name: &str, app: &str) -> bool {
    let Some((version, end)) = name
        .strip_prefix(app)
        .and_then(|rest| rest.strip_prefix('-'))
        .and_then(|rest| rest.rsplit_once(INSTALLER_DIR))
    else {
        return false;
    };
    version.starts_with(|c: char| c.is_ascii_digit())
        && version.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+'))
        && end.len() == 6
        && end.chars().all(|c| c.is_ascii_alphanumeric())
}

/// The updater leaves each installer (over 100 MB) in the temporary folder. Those there at the start are done with, once
/// the one that opened this version has had time to end.
#[cfg(target_os = "windows")]
fn clear_old_installers(app: &AppHandle) {
    let name = app.package_info().name.clone();
    std::thread::spawn(move || {
        let Ok(entries) = std::fs::read_dir(std::env::temp_dir()) else { return };
        let old: Vec<PathBuf> = entries
            .flatten()
            // A link to a folder isn't one here.
            .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
            .filter(|e| e.file_name().to_str().is_some_and(|n| is_installer_dir(n, &name)))
            .map(|e| e.path())
            .collect();
        if old.is_empty() {
            return;
        }
        std::thread::sleep(Duration::from_secs(60));
        for dir in old {
            let _ = std::fs::remove_dir_all(dir);
        }
    });
}

/// Why an update failed, given back once it is in the app's log: without where on the disk, whose folders have the
/// person's name.
fn update_failed(app: &AppHandle, error: String) -> String {
    if !matches!(error.as_str(), CANCELLED | ALREADY_DOWNLOADING) {
        health::note(app, &format!("the update failed: {}", error.split(" at path ").next().unwrap_or_default()));
    }
    error
}

/// "Update and reopen": downloads the newer version, with its progress to the app's settings (the app layer), and
/// installs it. `false`: nothing newer to install.
#[tauri::command]
async fn update_install(app: AppHandle) -> Result<bool, String> {
    let found = download_update(&app, false).await.map_err(|e| update_failed(&app, e))?;
    let Some((update, bytes)) = found else { return Ok(false) };
    install_update(app, update, bytes, false)?;
    Ok(true)
}

/// The app updating itself downloads first and installs only once the popover looked again (`update_finish`), so a job
/// that began meanwhile isn't cut. `false`: nothing newer to install, or nothing it can install unasked.
#[tauri::command]
async fn update_fetch(app: AppHandle) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    if let Some(bundle) = std::env::current_exe().ok().as_deref().and_then(bundle_of) {
        if !comeback::replaceable(&bundle) {
            return Ok(false);
        }
    }
    let found = download_update(&app, true).await.map_err(|e| update_failed(&app, e))?;
    let any = found.is_some();
    *app.state::<Updating>().fetched.lock().unwrap_or_else(|e| e.into_inner()) = found;
    Ok(any)
}

/// Installs what `update_fetch` downloaded, or drops it. An update the person asked for meanwhile goes first.
#[tauri::command]
async fn update_finish(app: AppHandle, install: bool) -> Result<(), String> {
    let updating = app.state::<Updating>();
    let fetched = updating.fetched.lock().unwrap_or_else(|e| e.into_inner()).take();
    let asked = updating.going.lock().unwrap_or_else(|e| e.into_inner()).is_some();
    match fetched.filter(|_| install && !asked) {
        Some((update, bytes)) => install_update(app.clone(), update, bytes, true),
        None => Ok(()),
    }
}

/// Set by a person's Reopen: the reopened app keeps the arguments it started with, `AUTOSTART_ARG` too, and opens its
/// windows all the same.
const REOPENED_VAR: &str = "AGENTES_DESKTOP_REOPENED";
/// The same, as the argument macOS's relaunch passes (`relaunch_args`): `open` doesn't carry the variable.
const REOPENED_ARG: &str = "--reopened";
/// macOS's relaunch after an update nobody asked for: the app doesn't come forward as it starts.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const UPDATED_ARG: &str = "--updated";

/// A person's Reopen: the runners and the server here finish their work first, as when quitting; then the app opens
/// again, its windows shown.
fn reopen(app: AppHandle) {
    std::env::set_var(REOPENED_VAR, "1");
    leave(app, Then::Reopen);
}

/// The app's own file and its stamp (modified, size) at the start: an AppImage's (`APPIMAGE`), whose binary runs from a
/// mount, or the binary's.
static STARTED_FROM: OnceLock<(PathBuf, Option<(SystemTime, u64)>)> = OnceLock::new();

fn stamp_of(path: &Path) -> Option<(SystemTime, u64)> {
    let meta = std::fs::metadata(path).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

fn remember_app_file() {
    let file = std::env::var_os("APPIMAGE").map(PathBuf::from).or_else(|| tauri::utils::platform::current_exe().ok());
    if let Some(file) = file {
        let stamp = stamp_of(&file);
        let _ = STARTED_FROM.set((file, stamp));
    }
}

/// Another version was installed over the running app by hand (the updater reopens by itself): a file there now that
/// isn't the one it started from. Gone (moved away) is not newer: a reopen would find nothing to open.
fn newer_on_disk(started: Option<(SystemTime, u64)>, now: Option<(SystemTime, u64)>) -> bool {
    started.is_some() && now.is_some() && started != now
}

/// Opened again after another version was installed over it: the old server here and runners stop, as before an
/// update, and the new version opens and starts its own (a launch would otherwise only bring this one forward).
fn reopen_if_replaced(app: &AppHandle) -> bool {
    let replaced = STARTED_FROM.get().is_some_and(|(file, at)| newer_on_disk(*at, stamp_of(file)));
    if replaced {
        reopen(app.clone());
    }
    replaced
}

/// A start at login stays in the background, unless a person's Reopen brought the app back with its arguments.
fn started_at_login(mut args: impl Iterator<Item = String>, reopened: bool) -> bool {
    !reopened && args.any(|a| a == AUTOSTART_ARG)
}

/// What the app opens with.
#[derive(Debug, PartialEq)]
enum Launch {
    /// No server chosen yet.
    FirstRun,
    /// The main window on the server open now, hidden when started at login: its page runs as it does closed to the
    /// tray (conversations live, notifications, the badge), and opening the app shows it already loaded.
    Window { shown: bool },
    /// After an update nobody asked for: the window as it was, on the page it was on, or on the first run.
    Back(Opens),
    /// The same with no server chosen yet and no window on screen.
    Nothing,
}

/// `back`: how the window was before an update nobody asked for.
fn launch(chosen: bool, at_login: bool, back: Option<Opens>) -> Launch {
    match (chosen, back) {
        (false, Some(Opens::Hidden)) => Launch::Nothing,
        (_, Some(opens)) => Launch::Back(opens),
        (true, None) => Launch::Window { shown: !at_login },
        (false, None) => Launch::FirstRun,
    }
}

/// Preferences' Reopen now: a setting that only takes effect when the app starts (Compatibility mode).
#[tauri::command]
fn app_reopen(app: AppHandle) {
    reopen(app);
}

/// Preferences' Cancel while an update downloads.
#[tauri::command]
fn update_cancel(updating: tauri::State<'_, Updating>) {
    if let Some((_, abort)) = updating.going.lock().ok().and_then(|mut going| going.take()) {
        abort();
    }
}

/// Turns the notch on or off (Preferences › General; the popover applies the saved choice at start).
#[tauri::command]
async fn notch_set(app: AppHandle, on: bool) -> Result<(), String> {
    notch::set_enabled(&app, on)
}

#[tauri::command]
async fn notch_info(app: AppHandle) -> Result<Option<notch::NotchInfo>, String> {
    notch::info(&app)
}

#[tauri::command]
async fn notch_place(app: AppHandle, width: f64, height: f64) -> Result<Option<notch::NotchInfo>, String> {
    notch::place(&app, width, height)
}

pub fn run() {
    // The opening's start (vitals.rs).
    vitals::started();
    // Before any thread starts: WebKitGTK reads how to draw once.
    graphics::choose();
    // Taken once: a later reopen for an update keeps a start at login in the background.
    let reopened = std::env::var_os(REOPENED_VAR).is_some() || std::env::args().any(|a| a == REOPENED_ARG);
    std::env::remove_var(REOPENED_VAR);
    remember_app_file();
    let builder = tauri::Builder::default()
        // First: a second launch brings the running app's window back; one carrying a link (Windows,
        // Linux) goes to the deep-link plugin first (`deep_link.rs` shows it).
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if reopen_if_replaced(app) {
                return;
            }
            // `--compatibility-mode` over a running app: it reopens, drawing as the switch now says (graphics.rs).
            #[cfg(target_os = "linux")]
            if argv.iter().any(|a| a == graphics::COMPAT_ARG) {
                reopen(app.clone());
                return;
            }
            if !deep_link::in_args(&argv) {
                open_app(app);
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec![AUTOSTART_ARG])))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        // Without its click script: it takes every `target="_blank"` link in every page and asks over IPC, which
        // the site may not do, so the click did nothing. The main window routes those itself (`on_new_window`).
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        .plugin(tauri_plugin_positioner::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Runners::default())
        .manage(PopoverClock(Mutex::new(None)))
        .manage(servers::Servers::default())
        .manage(local_server::LocalServer::default())
        .manage(host_sync::HostSync::default())
        .manage(deep_link::PendingLink::default())
        .manage(main_window::Bridge::default())
        .manage(main_window::Notices::default())
        .manage(ring::Ringing::default())
        .manage(workspaces::Workspaces::default())
        .manage(app_layer::Layer::default())
        .manage(main_window::HealthPublished::default())
        .manage(menus::Zoom::default())
        .manage(cover::Cover::default())
        .manage(title_bar::Frame::default())
        .manage(dock::Dock::default())
        .manage(menus::MenuParts::default())
        .manage(window_state::LastSaved::default())
        .manage(call_float::Floating::default())
        .manage(prepare::Resumed::default())
        .manage(Updating::default())
        // Each command is marked as it starts: a main thread that stops answering is logged with it (health.rs).
        .invoke_handler(health::marked(tauri::generate_handler![
            runners_list,
            runner_send,
            runner_add,
            runner_remove,
            open_external,
            reveal_folder,
            pick_folder,
            set_tray_state,
            show_window,
            hide_window,
            quit_app,
            quit_ask,
            app_info,
            app_reopen,
            graphics::compat_get,
            graphics::compat_set,
            autostart_get,
            autostart_set,
            notify,
            update_install,
            update_fetch,
            update_finish,
            comeback::update_moment,
            update_cancel,
            notch_set,
            notch_info,
            notch_place,
            servers::servers_get,
            servers::server_choose,
            servers::server_remove,
            servers::server_sign_out,
            discover::discover,
            deep_link::link_take,
            deep_link::pair_link_info,
            local_server::local_server_status,
            programs::app_programs,
            local_server::local_server_install,
            local_server::local_server_cancel,
            local_server::local_server_start,
            local_server::local_server_stop,
            local_server::local_server_restart,
            local_server::local_server_reach,
            local_server::local_server_reach_stop,
            local_server::local_server_check_address,
            local_server::local_server_usage,
            local_server::local_server_backup,
            local_server::local_server_backups_set,
            local_server::local_server_restore,
            local_server::local_server_erase,
            local_server::local_server_new_folder,
            local_server::local_server_keep_folder,
            local_server::keep_running,
            local_server::open_system_settings,
            local_server::local_server_diagnostics,
            local_server::problem_report_parts,
            problem_report::problem_report_on,
            problem_report::problem_report_send,
            vitals::problem_report_facts,
            local_server::local_server_sync,
            tailscale::tailscale_status,
            tailscale::tailscale_open,
            local_server::local_server_phone_link,
            tray::tray_visible,
            main_window::this_mac,
            main_window::this_mac_reply,
            main_window::this_mac_listening,
            main_window::notify_site_set,
            main_window::pair_ask,
            main_window::health_publish,
            always_on::health_get,
            always_on::notify_permission,
            always_on::notify_request,
            app_layer::layer_show,
            app_layer::layer_hide,
            app_layer::layer_state,
            app_layer::layer_painted,
            app_layer::layer_site_go,
            app_layer::first_run_sign_in,
            workspaces::workspaces_get,
            workspaces::site_fetch,
            menus::app_menu_set,
            menus::context_menu,
            cover::page_ready,
            cover::cover_retry,
            cover::cover_moved,
            cover::cover_hide,
            cover::cover_hold,
            cover::cover_server,
            cover::cover_details,
            title_bar::window_button,
            prepare::screen_access,
            prepare::screen_request,
            prepare::disk_access,
            prepare::accessibility_access,
            prepare::network_ask,
            prepare::privacy_open,
            prepare::setup_state_get,
            prepare::setup_state_set
        ]))
        .on_menu_event(|app, event| {
            health::mark("menu");
            menus::on_event(app, event.id().as_ref())
        })
        .on_window_event(|window, event| {
            health::mark(window_event_name(event));
            on_window_event(window, event)
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            health::start(&handle);
            // Before the tray (it lists them).
            servers::load(&handle);
            runners::settle(&handle);
            tray::create(&handle)?;
            #[cfg(target_os = "macos")]
            if let Some(ns) = handle.get_webview_window("popover").and_then(|w| w.ns_window().ok()) {
                keep_out_of_window_list(ns);
            }
            #[cfg(target_os = "windows")]
            if let Some(popover) = handle.get_window("popover") {
                alt_key::attach(&popover);
            }
            #[cfg(target_os = "windows")]
            clear_old_installers(&handle);
            // The server here first (reads one small JSON file; migrates its address before the window opens and
            // starts the local server early if configured).
            local_server::load(&handle);
            // Start at login written before the flag existed: migrate off the main thread so startup isn't blocked
            // on LaunchAgent/Registry/.desktop disk I/O.
            {
                let handle = handle.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    let launcher = handle.autolaunch();
                    if launcher.is_enabled().unwrap_or(false) {
                        let _ = launcher.enable();
                    }
                });
            }
            deep_link::setup(&handle);
            // The main window is made BEFORE sidecar runners and background loops start so the site begins loading on
            // frame 0: shown when opened by hand, hidden when started at login (the popover, the tray).
            let back = comeback::take(&handle);
            let asked = back.as_ref().is_some_and(|b| b.window == Opens::Front);
            let back = back.filter(|_| !asked);
            let at_login = started_at_login(std::env::args(), reopened || asked);
            // Nothing of the app's own comes over the window of someone who didn't open it.
            let unasked = at_login || back.is_some();
            let resume = prepare::resume(&handle, unasked);
            match launch(servers::current(&handle).is_some(), at_login, back.as_ref().map(|b| b.window)) {
                Launch::FirstRun => {
                    let _ = app_layer::show(&handle, app_layer::Route::first_run(None));
                }
                Launch::Window { shown: true } => {
                    vitals::window_at_launch();
                    let page = bench::url().or_else(|| resume.as_ref().and_then(|r| r.page.clone()));
                    let _ = main_window::open(&handle, page);
                }
                Launch::Window { shown: false } => {
                    comeback::started_unseen();
                    let _ = main_window::load_hidden(&handle);
                }
                Launch::Back(opens) => {
                    let _ = main_window::come_back(&handle, opens, back.and_then(|b| b.page()));
                }
                Launch::Nothing => {}
            }
            if let Some(resume) = resume {
                let _ = app_layer::show(&handle, resume.route);
            }
            // The last opening with the graphics card never painted: this one draws without it, and the app's
            // settings say so (when they next open, after a start at login).
            if graphics::fall_back(&handle) && !unasked {
                let _ = app_layer::show(&handle, app_layer::Route::settings(Some(app_layer::Section::App), None));
            }
            // The app icon picked on this computer (ADR 0179); `main_window::build` already applied it when opened.
            if handle.get_window(main_window::LABEL).is_none() {
                app_icon::show(&handle);
            }
            // A start at login: on a Mac out of the Dock, in the menu bar.
            background::settle(&handle, None);
            // Spawn sidecar runners off the main thread so process startup never delays the main window's first paint.
            {
                let handle = handle.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    handle.state::<Runners>().rescan(&handle);
                    host_sync::start(&handle);
                });
            }
            // Every server's workspaces, for the site's menu and Preferences (ADR 0154).
            workspaces::start(&handle);
            bench::setup_done(&handle);
            Ok(())
        });
    #[cfg(target_os = "macos")]
    let builder = builder.activate_ignoring_other_apps(!std::env::args().any(|a| a == UPDATED_ARG));
    // After long in the background macOS may end a window's page to free memory, which leaves it blank:
    // it loads again (the site opens from the disk cache, so it is back at once).
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(|webview| {
        let app = webview.app_handle();
        health::note(app, &format!("the web process of {} ended: loading it again", webview.label()));
        if webview.label() == main_window::LABEL {
            cover::show(app);
        }
        let _ = webview.reload();
    });
    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building agentes.chat");
    notices::listen(app.handle());

    app.run(|app, event| match event {
        RunEvent::ExitRequested { api, .. } => {
            if !app.state::<Runners>().is_shut_down() {
                api.prevent_exit();
                begin_quit(app.clone());
            }
        }
        // A click on the Dock icon: bring the app's window back.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => {
            if reopen_if_replaced(app) {
                return;
            }
            // Back to the front: this computer's essentials are read again (ADR 0265 §7).
            always_on::on_front(app);
            // A click on a notification of the server here brings the app forward: the popover, which says why.
            if local_server::take_notice_click() {
                let _ = present(app, "popover");
            } else {
                open_app(app);
            }
        }
        _ => {}
    });
}

/// What the main thread is doing for a window's event, for the stall line (health.rs).
fn window_event_name(event: &WindowEvent) -> &'static str {
    match event {
        WindowEvent::Resized(_) => "window resized",
        WindowEvent::Moved(_) => "window moved",
        WindowEvent::CloseRequested { .. } => "window close",
        WindowEvent::Destroyed => "window destroyed",
        WindowEvent::Focused(_) => "window focus",
        WindowEvent::ScaleFactorChanged { .. } => "window scale",
        WindowEvent::ThemeChanged(_) => "window theme",
        _ => "window event",
    }
}

fn on_window_event(window: &tauri::Window, event: &WindowEvent) {
    match event {
        WindowEvent::Focused(false)
            if window.label() == "popover"
                && !PICKING.load(Ordering::Acquire)
                && !POPOVER_KEPT.load(Ordering::Acquire) =>
        {
            let _ = window.hide();
            if let Ok(mut at) = window.app_handle().state::<PopoverClock>().0.lock() {
                *at = Some(Instant::now());
            }
        }
        WindowEvent::Focused(true) if window.label() == main_window::LABEL => {
            health::set_active(true);
            ring::focused(window.app_handle(), true);
            main_window::focused(window.app_handle());
            // The window came back (maybe from System Settings): this computer's essentials again (ADR 0265 §7).
            always_on::on_front(window.app_handle());
            title_bar::focused(window.app_handle(), true);
        }
        WindowEvent::Focused(false) if window.label() == main_window::LABEL => {
            health::set_active(false);
            ring::focused(window.app_handle(), false);
            main_window::keep_lights(window.app_handle());
            title_bar::focused(window.app_handle(), false);
        }
        WindowEvent::CloseRequested { api, .. } => {
            // The windows are made once and only hidden; quitting goes through "Quit". The main window goes to the
            // background (background.rs).
            api.prevent_close();
            if window.label() == main_window::LABEL {
                health::set_active(false);
                ring::taken(window.app_handle());
                window_state::remember(window, false);
                // Settings and sheets end with the window (a setup on screen too, `prepare.rs`); the first run stays
                // in it, its setup going on (Cancel stops it), and opening the app brings it back.
                app_layer::window_closing(window.app_handle());
                // A window that may be black on Linux (its page arrived on the graphics card and never painted)
                // quits instead, so opening the app again draws without the graphics card (graphics.rs `decide`).
                #[cfg(target_os = "linux")]
                if cover::unpainted_on_gpu(window.app_handle()) {
                    begin_quit(window.app_handle().clone());
                    return;
                }
                // ⌘W in full screen: out of full screen first, so no empty Space stays behind.
                #[cfg(not(target_os = "linux"))]
                if main_window::in_full_screen(window) {
                    let _ = window.set_fullscreen(false);
                    let window = window.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_millis(700));
                        let _ = window.hide();
                        background::closed(window.app_handle());
                    });
                    return;
                }
                let _ = window.hide();
                background::closed(window.app_handle());
                return;
            }
            let _ = window.hide();
        }
        WindowEvent::Moved(_) if window.label() == main_window::LABEL => window_state::remember(window, true),
        WindowEvent::Resized(_) if window.label() == main_window::LABEL => {
            window_state::remember(window, true);
            // Full screen in or out: the page's title bar keeps or drops the room for the buttons.
            main_window::fit_page(window.app_handle());
        }
        // Only macOS reports the scale change after the stale resize; on Windows it comes first, before the new size.
        WindowEvent::ScaleFactorChanged { .. } if cfg!(target_os = "macos") && window.label() == main_window::LABEL => {
            main_window::refit(window)
        }
        WindowEvent::ThemeChanged(theme) if window.label() == main_window::LABEL => {
            let color = main_window::backdrop(*theme);
            let _ = window.set_background_color(Some(color));
            if let Some(page) = window.app_handle().get_webview(main_window::LABEL) {
                let _ = page.set_background_color(Some(color));
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reopen_by_hand_shows_the_windows_of_an_app_started_at_login() {
        let args = |list: &[&str]| list.iter().map(|a| a.to_string()).collect::<Vec<_>>().into_iter();
        assert!(started_at_login(args(&["agentes-chat", AUTOSTART_ARG]), false));
        assert!(!started_at_login(args(&["agentes-chat", AUTOSTART_ARG]), true));
        assert!(!started_at_login(args(&["agentes-chat"]), false));
        assert!(!started_at_login(args(&["agentes-chat"]), true));
    }

    #[test]
    fn a_start_at_login_loads_the_page_in_a_hidden_window() {
        assert_eq!(launch(true, false, None), Launch::Window { shown: true });
        assert_eq!(launch(true, true, None), Launch::Window { shown: false });
        assert_eq!(launch(false, false, None), Launch::FirstRun);
        assert_eq!(launch(false, true, None), Launch::FirstRun);
    }

    #[test]
    fn after_an_update_nobody_asked_for_the_window_is_as_it_was() {
        // Whether the app first started at login says nothing of how its window was since.
        for at_login in [false, true] {
            for opens in [Opens::Behind, Opens::Minimized, Opens::Hidden] {
                assert_eq!(launch(true, at_login, Some(opens)), Launch::Back(opens));
            }
            assert_eq!(launch(false, at_login, Some(Opens::Hidden)), Launch::Nothing);
            for opens in [Opens::Behind, Opens::Minimized] {
                assert_eq!(launch(false, at_login, Some(opens)), Launch::Back(opens));
            }
        }
    }

    #[test]
    fn only_another_file_in_the_apps_place_is_a_newer_version() {
        let at = |secs: u64, len: u64| Some((SystemTime::UNIX_EPOCH + Duration::from_secs(secs), len));
        assert!(!newer_on_disk(at(10, 5), at(10, 5)));
        assert!(newer_on_disk(at(10, 5), at(20, 5)));
        assert!(newer_on_disk(at(10, 5), at(10, 6)));
        assert!(!newer_on_disk(at(10, 5), None));
        assert!(!newer_on_disk(None, at(10, 5)));
    }

    #[test]
    fn only_the_updaters_own_folders_are_cleared() {
        let ours = |name: &str| is_installer_dir(name, "agentes.chat");
        assert!(ours("agentes.chat-0.9.91-updater-XeubAf"));
        assert!(ours("agentes.chat-1.0.0-beta.2+7-updater-a1B2c3"));
        for other in [
            "agentes.chat",
            "agentes.chat-0.9.91-updater-",
            "agentes.chat-0.9.91-updater-XeubAf7",
            "agentes.chat-0.9.91-updater-Xeub_f",
            "agentes.chat-0.9.91-backup-XeubAf",
            "agentes.chat-notes-updater-XeubAf",
            "agentes.chat-0.9 91-updater-XeubAf",
            "agentes.chatter-0.9.91-updater-XeubAf",
            "other-0.9.91-updater-XeubAf",
            "my agentes.chat-0.9.91-updater-XeubAf",
        ] {
            assert!(!ours(other), "{other}");
        }
    }

    #[test]
    fn a_relaunch_opens_the_bundle_it_runs_from() {
        assert_eq!(
            bundle_of(Path::new("/Applications/agentes.chat.app/Contents/MacOS/agentes-chat")),
            Some(std::path::PathBuf::from("/Applications/agentes.chat.app"))
        );
        assert_eq!(bundle_of(Path::new("/Users/x/target/debug/agentes-chat")), None);
        assert_eq!(bundle_of(Path::new("/Applications/x/Contents/MacOS/agentes-chat")), None);
    }

    #[test]
    fn a_relaunch_keeps_the_arguments_and_says_a_reopen_once() {
        let args = |list: &[&str]| list.iter().map(|a| a.to_string()).collect::<Vec<_>>().into_iter();
        let reopened = Some(REOPENED_ARG);
        assert_eq!(relaunch_args(args(&["agentes-chat", AUTOSTART_ARG]), None), vec![AUTOSTART_ARG]);
        assert_eq!(relaunch_args(args(&["agentes-chat", AUTOSTART_ARG]), reopened), vec![AUTOSTART_ARG, REOPENED_ARG]);
        // An update after a Reopen is no Reopen: the argument isn't carried on.
        assert_eq!(relaunch_args(args(&["agentes-chat", REOPENED_ARG]), None), Vec::<String>::new());
        assert_eq!(relaunch_args(args(&["agentes-chat", REOPENED_ARG]), reopened), vec![REOPENED_ARG]);
        assert_eq!(relaunch_args(args(&["agentes-chat", REOPENED_ARG]), Some(UPDATED_ARG)), vec![UPDATED_ARG]);
        assert_eq!(relaunch_args(args(&["agentes-chat", UPDATED_ARG]), reopened), vec![REOPENED_ARG]);
    }

    #[test]
    fn what_opens_in_the_browser() {
        assert!(is_sign_in_url("https://claude.ai/oauth/authorize?client_id=x"));
        assert!(is_app_download("https://app.agentes.chat/api/desktop/download/0.6.0/agentes_0.6.0_universal.dmg"));
        assert!(!is_app_download("https://app.agentes.chat.evil.com/api/desktop/download/x"));
        assert!(!is_sign_in_url("https://claude.ai.evil.com/oauth/authorize?"));
        assert!(is_help_page("https://agentes.chat/docs/run-on-your-computer#who"));
        assert!(is_help_page("https://agentes.chat/pt/docs/computers#folders"));
        assert!(!is_help_page("https://agentes.chat.evil.com/docs/x"));
        assert!(!is_help_page("https://agentes.chat@evil.com/docs/x"));
        assert!(!is_help_page("https://agentes.chat/docsx"));
        assert!(!is_help_page("https://agentes.chat/pricing"));
        assert!(!is_help_page("https://agentes.chat/a/b/docs/x"));
        assert!(is_phone_store("https://play.google.com/store/apps/details?id=chat.agentes.app"));
        assert!(is_phone_store("https://testflight.apple.com/join/f5QtGMkg"));
        assert!(!is_phone_store("https://play.google.com/store/apps/details?id=chat.agentes.app.evil"));
        assert!(!is_phone_store("https://play.google.com/store/apps/details?id=com.example.other"));
        assert!(!is_phone_store("https://testflight.apple.com/join/f5QtGMkg/../x"));
        assert!(!is_phone_store("https://testflight.apple.com.evil.com/join/f5QtGMkg"));
    }

    #[cfg(unix)]
    #[test]
    fn a_program_ends_on_its_own_runs_out_of_time_or_is_stopped() {
        use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
        let sh = |script: &str| {
            let mut command = Command::new("/bin/sh");
            command.args(["-c", script]);
            command
        };
        // On its own: its code and both outputs, read while it runs (more than a pipe holds).
        let ran = run_program(
            &mut sh("head -c 200000 /dev/zero | tr '\\000' a; echo done >&2; exit 3"),
            Duration::from_secs(5),
            &|| false,
        )
        .unwrap();
        assert_eq!((ran.code, ran.cut, ran.out.len(), ran.err.as_str()), (Some(3), None, 200_000, "done\n"));
        // Out of time: ended, what it printed kept.
        let started = Instant::now();
        let ran = run_program(&mut sh("echo early; exec sleep 5"), Duration::from_millis(300), &|| false).unwrap();
        assert_eq!((ran.code, ran.cut, ran.out.as_str()), (None, Some(Cut::TooLong), "early\n"));
        assert!(started.elapsed() < Duration::from_secs(2));
        // Stopped (Cancel, quitting): at once, whatever its limit.
        let stop = AtomicBool::new(false);
        std::thread::scope(|s| {
            s.spawn(|| {
                std::thread::sleep(Duration::from_millis(150));
                stop.store(true, SeqCst);
            });
            let started = Instant::now();
            let ran = run_program(&mut sh("exec sleep 5"), Duration::from_secs(60), &|| stop.load(SeqCst)).unwrap();
            assert_eq!(ran.cut, Some(Cut::Stopped));
            assert!(started.elapsed() < Duration::from_secs(2));
        });
    }

    #[cfg(unix)]
    #[test]
    fn a_watched_run_waits_longer_once_asked_and_stops_when_told() {
        let sh = |script: &str| {
            let mut command = Command::new("/bin/sh");
            command.args(["-c", script]);
            command
        };
        // It names a page, then takes longer than the first wait: the watcher gives it more time.
        let script = "echo 'visit https://login.tailscale.com/f/serve?node=abc'; sleep 1; echo done";
        let mut seen = None;
        let ran = run_watched(&mut sh(script), Duration::from_millis(300), &mut |so_far: &str| {
            match so_far.split_whitespace().find(|w| w.starts_with("https://")) {
                Some(url) => {
                    seen.get_or_insert(url.to_string());
                    Watch::WaitUpTo(Duration::from_secs(5))
                }
                None => Watch::Wait,
            }
        })
        .unwrap();
        assert_eq!((ran.code, ran.cut), (Some(0), None), "it finished on its own");
        assert!(ran.out.ends_with("done\n"));
        assert_eq!(seen.as_deref(), Some("https://login.tailscale.com/f/serve?node=abc"));
        // Told to stop: it ends at once, well before its own end.
        let started = Instant::now();
        let ran = run_watched(&mut sh("exec sleep 5"), Duration::from_secs(10), &mut |_| Watch::Stop).unwrap();
        assert_eq!(ran.cut, Some(Cut::Stopped));
        assert!(started.elapsed() < Duration::from_secs(2));
    }
}
