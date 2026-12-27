//! The server here ("Run agentes.chat on this computer", ADR 0066): agentes.chat's native server (ADR 0060 §2,
//! one program with its database built in) as a child of the app, in `~/.agentes`. The app carries the
//! server's files (`server/` and `web/` among its resources) and runs them with its own runner binary acting as
//! Bun (`BUN_BE_BUN=1`), so nothing downloads and the server moves with the app's updates: on the first start
//! of each version its files are copied into `~/.agentes/app/<version>` (the previous copy and a copy of the
//! database stay, so a version that doesn't start goes back to them).
//!
//! The app makes the folder's secrets itself before the first start: `AGENTES_SECRET`, the owner key (only the
//! app holds it, `owner-key`; the server keeps its SHA-256, ADR 0060 §6) and `HOST_COMPUTER_TOKEN` (this
//! computer is the agents' computer, `host_sync.rs`). It writes `TELEMETRY` from the person's switch and
//! `INSTALL_MODE=desktop`. Long-lived secrets never reach a web view: the owner key only buys one-time sign-ins
//! (`/desktop/handover#token=…`) for the main window.
//!
//! A setup can be cancelled at every step, and one that doesn't finish leaves the computer as it was before: what
//! it started stops, and a database it made goes. While it makes one, `setup-pending` marks the folder's database
//! as nobody's until the last step is done (`discard_unowned`); the folder's settings and the server's copy stay.
//!
//! It starts the server with the app (at login too), restarts it after a crash (1 s doubling to 60 s), stops it
//! gracefully on quit, and listens only on 127.0.0.1. Reach from the person's other devices is the way they chose
//! (ADR 0265 §4, `Way`): the Tailscale they installed (its `serve`, `tailscale.rs`, shared only while the server runs
//! here), or an address of their own (a tunnel on this computer that leads to the loopback port, checked by
//! `address.rs`). Either one becomes `PUBLIC_URL`. The main window on this computer always opens it at its loopback
//! address (ADR 0265 §5): the address for people is for the phone, the team and links, so reach turning on or off, or
//! that address being down, never moves or signs out the window here.
//!
//! Other programs and accounts on this computer can listen on the loopback port too, so only the app's own
//! child counts as the server: it answers health and names its pid in `server.json` (in the folder only this
//! person may write). Until then nothing gets the owner key, the computer's token or the main window's bridge.

use std::collections::VecDeque;
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{Mutex, TryLockError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, Url};

/// The data folder, under the person's home.
const FOLDER: &str = ".agentes";
/// The app's own record of the server here, in its config folder.
const HERE_FILE: &str = "local-server.json";
/// The ports a new folder may take (apps/server native.ts `NATIVE_PORTS`): not 3000, the Docker install's.
const PORTS: std::ops::RangeInclusive<u16> = 4310..=4329;
/// Starts in a row that don't answer `/api/health` in this long, all together, failed: no more tries (a first
/// start migrates a new database).
const ANSWER_WITHIN: Duration = Duration::from_secs(180);
/// How long the server gets to drain on a stop before it is killed (as `INSTALL_MODE=desktop` it gives runs 2 s, then
/// 5 s to checkpoint; a person's own `SHUTDOWN_RUN_DRAIN_MS` up to 20 s still fits).
const STOP_GRACE: Duration = Duration::from_secs(25);
/// Starts in a row that never answered before the app stops trying (and an update goes back).
const MAX_FAILED_STARTS: u32 = 3;
/// An update's `db dump` and `db restore`, each: never cut short in normal use, but a hung one ends.
const MOVE_WAIT: Duration = Duration::from_secs(30 * 60);
/// Stops this close together are worth a notification.
const STOPS_WINDOW: Duration = Duration::from_secs(600);
/// Database copies kept in `backups/` (besides "Back up now"'s, of which the two newest stay too).
const KEEP_COPIES: usize = 2;
/// The page's own lines and the server's (and the setup's timeline), kept for "Copy details".
const STDERR_LINES: usize = 60;

pub const STATUS_EVENT: &str = "local-server://status";
pub const STEP_EVENT: &str = "local-server://step";
/// What turning reach on or off is doing now, for the windows to say while it takes.
pub const REACH_EVENT: &str = "local-server://reach";

/// Exit codes of `agentes-server` (apps/server native.ts `EXIT`).
mod exit {
    pub const LOCKED: i32 = 3;
    pub const UPGRADE: i32 = 4;
    pub const PORT: i32 = 5;
    pub const MISMATCH: i32 = 6;
    /// Bun's own, before the server's code runs: it refuses this processor (`processor.rs`).
    pub const OLD_PROCESSOR: i32 = 134;
}

// ───────────────────────────── the folder ─────────────────────────────

/// A data folder, laid out as `agentes-server` keeps it (apps/server native.ts `nativeFiles`), plus the files
/// only the app writes there.
#[derive(Clone, Debug)]
pub struct Folder(pub PathBuf);

impl Folder {
    pub fn env(&self) -> PathBuf {
        self.0.join(".env")
    }
    pub fn owner_key(&self) -> PathBuf {
        self.0.join("owner-key")
    }
    pub fn host_token(&self) -> PathBuf {
        self.0.join("host-computer-token")
    }
    /// A terminal install's owner claim, while it waits for its owner (the setup's).
    pub fn claim(&self) -> PathBuf {
        self.0.join("owner-claim")
    }
    /// There while a setup makes the database, until its last step is done.
    pub fn pending(&self) -> PathBuf {
        self.0.join("setup-pending")
    }
    fn apps(&self) -> PathBuf {
        self.0.join("app")
    }
    pub fn copy(&self, version: &str) -> PathBuf {
        self.apps().join(version)
    }
    fn current(&self) -> PathBuf {
        self.apps().join("current")
    }
    pub fn db(&self) -> PathBuf {
        self.0.join("db")
    }
    pub fn backups(&self) -> PathBuf {
        self.0.join("backups")
    }
    pub fn log(&self) -> PathBuf {
        self.0.join("logs").join("server.log")
    }
    pub fn ready(&self) -> PathBuf {
        self.0.join("server.json")
    }
    fn lock(&self) -> PathBuf {
        self.0.join("server.lock")
    }
    /// The web page of the copy of the server that ran last.
    fn page(&self) -> Option<PathBuf> {
        current_version(self).map(|v| self.copy(&v).join("web").join("index.html"))
    }
    /// The web pages of the copies of the server there, the one that ran last included.
    fn pages(&self) -> Vec<PathBuf> {
        let Ok(copies) = fs::read_dir(self.apps()) else { return Vec::new() };
        copies.flatten().map(|copy| copy.path().join("web").join("index.html")).collect()
    }
    /// The server's entry in a version's copy (`scripts/native-package.ts`).
    pub fn entry(&self, version: &str) -> PathBuf {
        self.copy(version).join("server").join("native.js")
    }
}

/// What `~/.agentes` holds: nothing, the app's own server (its owner key is there), or one installed from the
/// terminal, which the app only connects to.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Installed {
    None,
    App,
    Terminal,
}

pub fn installed(folder: &Folder) -> Installed {
    if folder.owner_key().is_file() {
        Installed::App
    } else if folder.env().is_file() || folder.ready().is_file() {
        Installed::Terminal
    } else {
        Installed::None
    }
}

// ───────────────────────────── settings (.env) ─────────────────────────────

/// One `KEY=value` line as packages/setup `envEntries` reads it (`export` allowed; quotes taken off; an
/// unquoted ` # …` is a comment).
fn env_line(line: &str) -> Option<(&str, String)> {
    let line = line.trim_start();
    let line = line.strip_prefix("export ").map(str::trim_start).unwrap_or(line);
    let (key, value) = line.split_once('=')?;
    let key = key.trim_end();
    let mut chars = key.chars();
    if !chars.next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_') || !chars.all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return None;
    }
    let raw = value.trim();
    let unquoted = match raw.chars().next() {
        Some(q @ ('\'' | '"')) if raw.len() >= 2 && raw.ends_with(q) => {
            let inner = &raw[1..raw.len() - 1];
            if q == '"' {
                inner.replace("\\\"", "\"").replace("\\\\", "\\")
            } else {
                inner.to_string()
            }
        }
        _ => raw.split(" #").next().unwrap_or("").trim_end().to_string(),
    };
    Some((key, unquoted))
}

pub fn env_get(text: &str, key: &str) -> Option<String> {
    text.lines().filter_map(env_line).find(|(k, _)| *k == key).map(|(_, v)| v)
}

/// Every value the app writes is plain (`[A-Za-z0-9_@%+=:,./-]`); anything else goes in single quotes.
fn env_value(value: &str) -> String {
    let flat: String = value.chars().filter(|c| *c != '\n' && *c != '\r').collect();
    if flat.chars().all(|c| c.is_ascii_alphanumeric() || "_@%+=:,./-".contains(c)) {
        flat
    } else {
        format!("'{}'", flat.replace('\'', ""))
    }
}

/// Rewrites each key where it first appears, drops its other lines and appends the keys the file lacks;
/// comments and every other line stay (packages/setup `upsertEnv`).
pub fn env_set(text: &str, entries: &[(&str, String)]) -> String {
    let mut written: Vec<&str> = Vec::new();
    let mut lines: Vec<String> = Vec::new();
    for line in text.split('\n') {
        match env_line(line).and_then(|(k, _)| entries.iter().find(|(key, _)| *key == k)) {
            None => lines.push(line.to_string()),
            Some((key, value)) => {
                if !written.contains(key) {
                    written.push(key);
                    lines.push(format!("{key}={}", env_value(value)));
                }
            }
        }
    }
    let missing: Vec<_> = entries.iter().filter(|(k, _)| !written.contains(k)).collect();
    if !missing.is_empty() {
        while lines.last().is_some_and(|l| l.is_empty()) {
            lines.pop();
        }
        for (key, value) in missing {
            lines.push(format!("{key}={}", env_value(value)));
        }
        lines.push(String::new());
    }
    lines.join("\n")
}

fn read_env(folder: &Folder) -> String {
    fs::read_to_string(folder.env()).unwrap_or_default()
}

fn write_env(folder: &Folder, entries: &[(&str, String)]) -> io::Result<()> {
    let next = env_set(&read_env(folder), entries);
    write_private(&folder.env(), next.as_bytes(), true)
}

pub(crate) const ENV_HEADER: &str = "# agentes.chat on this computer, run by the agentes.chat app. Help:\n\
# https://agentes.chat/docs/run-on-your-computer. AGENTES_SECRET encrypts the keys stored in the database: it\n\
# travels with the folder in a backup, and changing it makes them unreadable.\n";

/// The port the server takes and the address it answers at.
pub fn port_of(folder: &Folder) -> Option<u16> {
    env_get(&read_env(folder), "PORT")?.parse().ok()
}

pub fn loopback_url(port: u16) -> String {
    format!("http://127.0.0.1:{port}")
}

// ───────────────────────────── secrets and files ─────────────────────────────

/// `n` bytes from the system's secure random source (`/dev/urandom` doesn't exist on Windows: reading it there
/// failed the setup, or read whatever file someone put at `C:\dev\urandom`).
fn random(n: usize) -> io::Result<Vec<u8>> {
    let mut bytes = vec![0u8; n];
    getrandom::fill(&mut bytes)?;
    Ok(bytes)
}

pub fn sha256_hex(text: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(text.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

pub(crate) fn make_private_dir(dir: &Path) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// A file only this person may read, written whole (through a temporary file when `replace`), or created once.
fn write_private(path: &Path, bytes: &[u8], replace: bool) -> io::Result<()> {
    let mut open = fs::OpenOptions::new();
    open.write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        open.mode(0o600);
    }
    if replace {
        let tmp = path.with_extension("tmp");
        let _ = fs::remove_file(&tmp);
        open.create_new(true).open(&tmp)?.write_all(bytes)?;
        fs::rename(&tmp, path)
    } else {
        open.create_new(true).open(path)?.write_all(bytes)
    }
}

/// Where the server here will be used: from the phone and the team too (reach, the way they chose), or only on this
/// computer.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Place {
    Everywhere,
    Here,
}

/// How the phone and the team reach the server here (ADR 0265 §4, control/local-server.ts `ReachWay`): the Tailscale
/// the person installed, or an address of their own (`url`, an https origin, `address::normalize`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Way {
    Tailscale,
    Address { url: String },
}

impl Way {
    /// The way as it is kept: an address only as its https origin (None when it isn't one).
    pub fn clean(self) -> Option<Way> {
        match self {
            Way::Tailscale => Some(Way::Tailscale),
            Way::Address { url } => crate::address::normalize(&url).map(|url| Way::Address { url }),
        }
    }
}

/// What the person chose in "Run agentes.chat on this computer". `way`: with `Everywhere`, how people reach it (none
/// given: the one saved, else Tailscale).
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    pub name: Option<String>,
    pub email: Option<String>,
    pub place: Place,
    #[serde(default)]
    pub way: Option<Way>,
    pub usage: bool,
}

/// Makes the folder and its settings the first time (the secrets, a free port, the address), and keeps the
/// person's usage choice and the install's kind in `.env` every time. Never replaces a secret it already has.
pub fn prepare(folder: &Folder, usage: bool, free_port: impl Fn() -> Option<u16>) -> io::Result<()> {
    use base64::Engine;
    make_private_dir(&folder.0)?;
    if !folder.owner_key().exists() {
        let key = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(random(32)?);
        write_private(&folder.owner_key(), key.as_bytes(), false)?;
    }
    if !folder.host_token().exists() {
        let token = base64::engine::general_purpose::STANDARD.encode(random(48)?);
        write_private(&folder.host_token(), token.as_bytes(), false)?;
    }
    let key = fs::read_to_string(folder.owner_key())?;
    let token = fs::read_to_string(folder.host_token())?;
    let env = read_env(folder);
    let mut entries: Vec<(&str, String)> = vec![
        ("TELEMETRY", if usage { "on" } else { "off" }.to_string()),
        ("INSTALL_MODE", "desktop".to_string()),
        ("OWNER_KEY_SHA256", sha256_hex(key.trim())),
        ("HOST_COMPUTER_TOKEN", token.trim().to_string()),
    ];
    if env_get(&env, "AGENTES_SECRET").is_none() {
        entries.push(("AGENTES_SECRET", base64::engine::general_purpose::STANDARD.encode(random(48)?)));
    }
    if env_get(&env, "PORT").is_none() {
        let port = free_port().ok_or_else(|| io::Error::other("no free port between 4310 and 4329"))?;
        entries.push(("PORT", port.to_string()));
        entries.push(("PUBLIC_URL", loopback_url(port)));
    }
    if env.is_empty() {
        write_private(&folder.env(), ENV_HEADER.as_bytes(), true)?;
    }
    write_env(folder, &entries)
}

/// `TELEMETRY` as the server reads it (packages/config: a boolean string, on when unset).
fn telemetry_on(value: Option<&str>) -> bool {
    !value.is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "off" | "false" | "0" | "no" | "n" | "disabled"))
}

/// The first port of the range nothing listens on.
pub fn free_port() -> Option<u16> {
    PORTS.into_iter().find(|p| port_free(*p))
}

/// The port a new folder takes, or a server whose port is taken moves to: a free one that no connection left on this
/// computer names. Another app's server that ran there would otherwise share its address with this one: its agents'
/// connections, and what its pages kept in the window.
fn new_port(app: &AppHandle) -> Option<u16> {
    let left = crate::runners::host_ports(app);
    PORTS.into_iter().find(|p| !left.contains(p) && port_free(*p)).or_else(free_port)
}

/// Free as the server judges it (it exits 5 when something answers on 127.0.0.1 there), and bindable. A bind alone
/// isn't enough: on a Mac, Rust's bind of 127.0.0.1 succeeds beside another program's `*:port` or `[::]:port`.
fn port_free(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    std::net::TcpListener::bind(addr).is_ok() && TcpStream::connect_timeout(&addr, Duration::from_millis(500)).is_err()
}

// ───────────────────────────── the app's copies of the server ─────────────────────────────

fn copy_dir(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

/// The version `app/current` points at (on Windows, where a link needs more rights, the file names it).
pub fn current_version(folder: &Folder) -> Option<String> {
    #[cfg(unix)]
    {
        fs::read_link(folder.current()).ok()?.file_name()?.to_str().map(str::to_string)
    }
    #[cfg(not(unix))]
    {
        let version = fs::read_to_string(folder.current()).ok()?.trim().to_string();
        (!version.is_empty() && !version.contains(['/', '\\']) && version != "..").then_some(version)
    }
}

fn set_current(folder: &Folder, version: &str) -> io::Result<()> {
    let tmp = folder.apps().join("current.tmp");
    let _ = fs::remove_file(&tmp);
    #[cfg(unix)]
    std::os::unix::fs::symlink(version, &tmp)?;
    #[cfg(not(unix))]
    fs::write(&tmp, version)?;
    fs::rename(&tmp, folder.current())
}

/// The newest entries of `dir` whose names start with `prefix` stay (`keep` of them); the rest go.
fn prune(dir: &Path, prefix: &str, keep: usize, except: &[&str]) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut names: Vec<(SystemTime, PathBuf)> = entries
        .flatten()
        .filter(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            name.starts_with(prefix) && !except.contains(&name.as_str()) && name != "current" && !name.ends_with(".tmp")
        })
        .map(|e| (e.metadata().and_then(|m| m.modified()).unwrap_or(UNIX_EPOCH), e.path()))
        .collect();
    names.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, path) in names.into_iter().skip(keep) {
        let _ = if path.is_dir() { fs::remove_dir_all(&path) } else { fs::remove_file(&path) };
    }
}

/// What a start of `version` needs first.
#[derive(Debug, PartialEq)]
pub enum Copied {
    /// That copy is already the current one.
    Same,
    /// A new copy, the first one in this folder.
    First,
    /// A new version: `from` was current, and the database was copied to `backups/db-<from>` first.
    Update { from: String },
}

/// Copies the app's server (`<bundle>/server`, `<bundle>/web`) into `app/<version>` unless it is there, points
/// `app/current` at it, and before a version change copies the database aside. Keeps the previous copy.
pub fn install_version(folder: &Folder, bundle: &Path, version: &str) -> io::Result<Copied> {
    let before = current_version(folder);
    if before.as_deref() == Some(version) && folder.entry(version).is_file() {
        return Ok(Copied::Same);
    }
    make_private_dir(&folder.apps())?;
    if !folder.entry(version).is_file() {
        let tmp = folder.apps().join(format!("{version}.tmp"));
        let _ = fs::remove_dir_all(&tmp);
        for part in ["server", "web"] {
            copy_dir(&bundle.join(part), &tmp.join(part))?;
        }
        let _ = fs::remove_dir_all(folder.copy(version));
        fs::rename(&tmp, folder.copy(version))?;
    }
    let copied = match before.filter(|b| b != version && folder.entry(b).is_file()) {
        Some(from) => {
            if folder.db().is_dir() {
                not_held(folder)?;
                make_private_dir(&folder.backups())?;
                let aside = folder.backups().join(format!("db-{from}"));
                let _ = fs::remove_dir_all(&aside);
                copy_dir(&folder.db(), &aside)?;
                prune(&folder.backups(), "db-", KEEP_COPIES, &[]);
            }
            Copied::Update { from }
        }
        None => Copied::First,
    };
    set_current(folder, version)?;
    let keep = match &copied {
        Copied::Update { from } => vec![from.as_str(), version],
        _ => vec![version],
    };
    prune(&folder.apps(), "", 0, &keep);
    Ok(copied)
}

/// An update that didn't start: the previous copy is current again, with the database as it was before.
pub fn go_back(folder: &Folder, from: &str, to: &str) -> io::Result<()> {
    let aside = folder.backups().join(format!("db-{to}"));
    if aside.is_dir() {
        not_held(folder)?;
        let failed = folder.backups().join(format!("failed-db-{from}-{}", stamp()));
        if folder.db().is_dir() {
            fs::rename(folder.db(), &failed)?;
        }
        copy_dir(&aside, &folder.db())?;
        prune(&folder.backups(), "failed-db-", 1, &[]);
    }
    set_current(folder, to)
}

fn stamp() -> String {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0).to_string()
}

// ───────────────────────────── talking to it ─────────────────────────────

/// One HTTP/1.1 request to the server on this computer's loopback (`Host` is its own address, which it
/// answers); the status and the body.
pub fn http(port: u16, method: &str, path: &str, body: Option<&Value>) -> Option<(u16, String)> {
    http_within(port, method, path, body, Duration::from_secs(15))
}

/// `http`, waiting at most `read` for each read of the answer.
pub fn http_within(port: u16, method: &str, path: &str, body: Option<&Value>, read: Duration) -> Option<(u16, String)> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(2)).ok()?;
    stream.set_read_timeout(Some(read)).ok()?;
    let body = body.map(Value::to_string).unwrap_or_default();
    let request = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nAccept: application/json\r\n\
         Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(request.as_bytes()).ok()?;
    let mut raw = Vec::new();
    stream.take(4 * 1024 * 1024).read_to_end(&mut raw).ok()?;
    let split = raw.windows(4).position(|w| w == b"\r\n\r\n")?;
    let head = String::from_utf8_lossy(&raw[..split]);
    let rest = &raw[split + 4..];
    let status = head.split_whitespace().nth(1)?.parse().ok()?;
    let chunked = head.lines().any(|l| {
        let l = l.to_ascii_lowercase();
        l.starts_with("transfer-encoding:") && l.contains("chunked")
    });
    let body = if chunked { dechunk(rest) } else { rest.to_vec() };
    Some((status, String::from_utf8_lossy(&body).into_owned()))
}

/// A chunked body, by bytes: chunk sizes count bytes, which may end inside a character.
fn dechunk(mut rest: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    while let Some(end) = rest.windows(2).position(|w| w == b"\r\n") {
        let size = std::str::from_utf8(&rest[..end]).ok().and_then(|s| s.split(';').next());
        let Some(n) = size.and_then(|s| usize::from_str_radix(s.trim(), 16).ok()) else { break };
        let after = &rest[end + 2..];
        if n == 0 || after.len() < n {
            break;
        }
        out.extend_from_slice(&after[..n]);
        rest = after[n..].strip_prefix(b"\r\n").unwrap_or(&after[n..]);
    }
    out
}

pub fn healthy(port: u16) -> bool {
    matches!(http(port, "GET", "/api/health", None), Some((200, _)))
}

/// The owner key refused: the server's status (0 when it didn't answer) and, when it said why, `owner_none` or
/// `owner_gone` (`owner_refusal`).
pub type Refused = (u16, Option<&'static str>);
const NO_ANSWER: Refused = (0, None);

/// Why the server refused the owner key, from its answer: `owner_none` (no account is left: a name and email make
/// the new owner), `owner_gone` (the owner deleted their account while others still have one), else None.
pub fn owner_refusal(status: u16, body: &str) -> Option<&'static str> {
    if status != 409 {
        return None;
    }
    match serde_json::from_str::<Value>(body).ok()?["code"].as_str()? {
        "OWNER_NONE" => Some("owner_none"),
        "OWNER_GONE" => Some("owner_gone"),
        _ => None,
    }
}

/// A one-time sign-in for the owner, and the owner's account id when the server says it (newer servers do).
pub fn owner_sign_in_as(folder: &Folder, port: u16) -> Result<(String, Option<String>), Refused> {
    let key = fs::read_to_string(folder.owner_key()).map_err(|_| NO_ANSWER)?;
    match http(port, "POST", "/api/auth/owner-key", Some(&json!({ "key": key.trim() }))) {
        Some((200, text)) => {
            let body = serde_json::from_str::<Value>(&text).map_err(|_| NO_ANSWER)?;
            let token = body["token"]
                .as_str()
                .filter(|t| crate::servers::page_path(&format!("/desktop/handover#token={t}")))
                .ok_or(NO_ANSWER)?;
            Ok((token.to_string(), body["userId"].as_str().map(str::to_string)))
        }
        Some((status, text)) => Err((status, owner_refusal(status, &text))),
        None => Err(NO_ANSWER),
    }
}

/// Whether the window, signed in there as `was`, goes on signed in as the owner: only when that is who it was (or the
/// server doesn't say who its owner is, as before). Signed out, or someone else: the sign-in page instead, where
/// the owner still continues on this computer in one click.
pub fn sign_in_owner(was: Option<&str>, owner: Option<&str>) -> bool {
    match (was, owner) {
        (None, _) => false,
        (Some(_), None) => true,
        (Some(was), Some(owner)) => was == owner,
    }
}

/// The window comes back to the server here at its loopback address `url` after it was signed in elsewhere as `was`
/// (an older app's tailnet address, ADR 0265 §5): signed in as the owner when it was the owner (`sign_in_owner`), else
/// on the sign-in page, where the owner still continues on this computer in one click.
fn sign_in_again(app: &AppHandle, folder: &Folder, port: u16, url: &str, was: Option<String>) -> Result<(), String> {
    if was.is_some() {
        if let Ok((token, owner)) = owner_sign_in_as(folder, port) {
            if sign_in_owner(was.as_deref(), owner.as_deref()) {
                return open_signed_in(app, url, &token);
            }
        }
    }
    let page: Url = url.parse().map_err(|_| "not a URL")?;
    crate::main_window::show_url(app, page)
}

/// A one-time sign-in for the owner (`POST /api/auth/owner-key`, ADR 0060 §6); with `who`, the owner is made
/// first when there is none.
pub fn owner_sign_in(folder: &Folder, port: u16, who: Option<(&str, &str)>) -> Result<String, Refused> {
    let key = fs::read_to_string(folder.owner_key()).map_err(|_| NO_ANSWER)?;
    let mut body = json!({ "key": key.trim() });
    if let Some((name, email)) = who {
        body["name"] = json!(name.trim());
        body["email"] = json!(email.trim());
    }
    match http(port, "POST", "/api/auth/owner-key", Some(&body)) {
        Some((200, text)) => serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| v["token"].as_str().map(str::to_string))
            .filter(|t| crate::servers::page_path(&format!("/desktop/handover#token={t}")))
            .ok_or(NO_ANSWER),
        Some((status, text)) => Err((status, owner_refusal(status, &text))),
        None => Err(NO_ANSWER),
    }
}

// ───────────────────────────── the child ─────────────────────────────

/// How the server is started: a Bun (the app's runner binary with `BUN_BE_BUN=1`) on a copy's entry.
#[derive(Clone, Debug)]
pub struct Launch {
    pub bun: PathBuf,
    pub folder: Folder,
    pub version: String,
}

impl Launch {
    fn command(&self, args: &[&str]) -> Command {
        server_command(&self.bun, &self.folder.entry(&self.version), &self.folder, args)
    }

    /// `agentes-server <args> --data <folder>` to its end (migrate, db dump/restore), at most `wait` and until
    /// `stop` says so.
    pub fn run(&self, args: &[&str], wait: Duration, stop: &dyn Fn() -> bool) -> io::Result<crate::Ran> {
        crate::run_program(&mut self.command(args), wait, stop)
    }

    pub fn spawn(&self) -> io::Result<Child> {
        #[cfg(unix)]
        {
            self.command(&[]).spawn()
        }
        #[cfg(not(unix))]
        {
            let mut child = self.command(&["--until-stdin-ends"]).stdin(Stdio::piped()).spawn()?;
            if let Some(pipe) = child.stdin.take() {
                stop_pipes().push((child.id(), pipe));
            }
            Ok(child)
        }
    }
}

/// `agentes-server <args> --data <folder>` from `entry` (a version's copy, or the app's own files).
fn server_command(bun: &Path, entry: &Path, folder: &Folder, args: &[&str]) -> Command {
    let mut command = Command::new(bun);
    crate::no_console(&mut command)
        .arg(entry)
        .args(args)
        .arg("--data")
        .arg(&folder.0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        // Only what the server needs: the person's shell may set PORT or DATABASE_URL, which would win
        // over the folder's own settings.
        .env_clear()
        .env("BUN_BE_BUN", "1");
    for key in ["HOME", "PATH", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR", "TZ"].iter().chain(WINDOWS_ENV) {
        if let Ok(value) = std::env::var(key) {
            command.env(key, value);
        }
    }
    command
}

/// What Windows itself needs in a program's environment (Bun finds the system, the person's folders and a
/// temporary folder through these); a Mac and Linux have none of them.
const WINDOWS_ENV: &[&str] = &[
    "SystemRoot",
    "SystemDrive",
    "windir",
    "ComSpec",
    "PATHEXT",
    "USERPROFILE",
    "USERNAME",
    "HOMEDRIVE",
    "HOMEPATH",
    "APPDATA",
    "LOCALAPPDATA",
    "ProgramData",
    "TEMP",
    "TMP",
];

/// Windows has no SIGTERM: the app holds each server's stdin open, and closing it asks the server to drain and
/// stop (`--until-stdin-ends`, apps/server native.ts). When the app ends any other way the pipe closes too, so
/// no server is left running without it.
#[cfg(not(unix))]
fn stop_pipes() -> std::sync::MutexGuard<'static, Vec<(u32, std::process::ChildStdin)>> {
    static PIPES: Mutex<Vec<(u32, std::process::ChildStdin)>> = Mutex::new(Vec::new());
    PIPES.lock().unwrap_or_else(|e| e.into_inner())
}

/// The child `pid` ended: its pipe goes (Windows; a later process may get the same pid).
fn forget_pipe(pid: u32) {
    #[cfg(not(unix))]
    stop_pipes().retain(|(p, _)| *p != pid);
    #[cfg(unix)]
    let _ = pid;
}

/// Asks a process to stop (SIGTERM; on Windows its stdin closes), then kills it after `grace`.
fn stop_pid(pid: u32, grace: Duration, gone: impl Fn() -> bool) {
    #[cfg(unix)]
    {
        // SAFETY: a signal to a pid this app started.
        unsafe { libc::kill(pid as libc::pid_t, libc::SIGTERM) };
        let deadline = Instant::now() + grace;
        while Instant::now() < deadline && !gone() {
            std::thread::sleep(Duration::from_millis(100));
        }
        if !gone() {
            // SAFETY: as above.
            unsafe { libc::kill(pid as libc::pid_t, libc::SIGKILL) };
            // Until it is gone: what comes next checks that no server holds the folder.
            let killed = Instant::now();
            while killed.elapsed() < Duration::from_secs(2) && !gone() {
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }
    #[cfg(not(unix))]
    {
        // Dropping the pipe closes it.
        forget_pipe(pid);
        let deadline = Instant::now() + grace;
        while Instant::now() < deadline && !gone() {
            std::thread::sleep(Duration::from_millis(100));
        }
        if !gone() {
            let _ = crate::no_console(&mut Command::new("taskkill"))
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            let killed = Instant::now();
            while killed.elapsed() < Duration::from_secs(2) && !gone() {
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }
}

#[cfg(unix)]
fn pid_alive(pid: u32) -> bool {
    // SAFETY: signal 0 only checks that the process exists.
    unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
}

/// The pid a file of the folder names (`server.lock`, `server.json`).
fn pid_in(file: &Path) -> Option<u32> {
    let value: Value = serde_json::from_str(&fs::read_to_string(file).ok()?).ok()?;
    u32::try_from(value["pid"].as_u64()?).ok()
}

/// The pid `server.json` names: the server writes it once it listens, in the folder only this person can write.
fn ready_pid(folder: &Folder) -> Option<u32> {
    pid_in(&folder.ready())
}

/// The command line of the process with this pid, while it runs.
fn command_line(pid: u32) -> Option<String> {
    #[cfg(unix)]
    {
        if !pid_alive(pid) {
            return None;
        }
        let out = Command::new("ps").args(["-o", "command=", "-p", &pid.to_string()]).output().ok()?;
        Some(String::from_utf8_lossy(&out.stdout).into_owned())
    }
    #[cfg(windows)]
    {
        crate::windows_process::Held::open(pid)?.command_line()
    }
}

/// A server that `file` names and that still runs (its own command line names `native.js`), with that line.
fn live_server(file: &Path) -> Option<(u32, String)> {
    let pid = pid_in(file).filter(|pid| *pid != std::process::id())?;
    let line = command_line(pid)?;
    line.contains("native.js").then_some((pid, line))
}

/// A server of this folder that `file` names and that still runs: its own command line names `native.js` and
/// this folder. Anything else is left alone.
fn folder_server(folder: &Folder, file: &Path) -> Option<u32> {
    live_server(file).and_then(|(pid, line)| line.contains(&*folder.0.to_string_lossy()).then_some(pid))
}

/// The server that holds this folder's lock now, even one whose command line doesn't name the folder (started by
/// hand without `--data`, the default folder): never stopped by the app, and its database is never copied or moved
/// while it runs.
fn not_held(folder: &Folder) -> io::Result<()> {
    match live_server(&folder.lock()) {
        Some((pid, _)) => Err(io::Error::other(format!("another agentes-server (pid {pid}) uses {}", folder.0.display()))),
        None => Ok(()),
    }
}

/// A server left running from this folder by an app that ended without stopping it (killed, crashed).
fn leftover(folder: &Folder) -> Option<u32> {
    folder_server(folder, &folder.lock())
}

fn stop_leftover(app: &AppHandle, folder: &Folder) {
    end_leftover(folder, |pid| note(app, format!("stopping a server left running from this folder (pid {pid})")));
}

/// [`stop_leftover`] without the app: `say` hears the pid before it is ended.
fn end_leftover(folder: &Folder, say: impl FnOnce(u32)) {
    let Some(pid) = leftover(folder) else { return };
    // Windows reuses pids: this one stays the same process's while it is held, so the server checked again here
    // is the one that gets ended.
    #[cfg(windows)]
    let Some(_held) = crate::windows_process::Held::open(pid) else { return };
    #[cfg(windows)]
    if leftover(folder) != Some(pid) {
        return;
    }
    say(pid);
    stop_pid(pid, STOP_GRACE, || leftover(folder).is_none());
}

/// A database a setup made and never finished (`setup-pending`) holds nothing of anyone's: it goes with `files/`,
/// so the next setup makes it from the start. Never one without the mark, never while a server holds the folder.
pub fn discard_unowned(folder: &Folder) {
    if !folder.pending().is_file() || not_held(folder).is_err() {
        return;
    }
    for part in [folder.db(), folder.0.join("files")] {
        // Windows may keep a file in use a moment after its program ended.
        for _ in 0..3 {
            if !part.exists() || fs::remove_dir_all(&part).is_ok() {
                break;
            }
            std::thread::sleep(Duration::from_millis(300));
        }
    }
    // Still there: the mark stays, and the next setup removes it first.
    if !folder.db().exists() {
        let _ = fs::remove_file(folder.pending());
    }
}

// ───────────────────────────── what to do after an exit ─────────────────────────────

/// After the child stopped or never answered.
#[derive(Debug, PartialEq)]
pub enum Next {
    /// Stopped on purpose: nothing.
    Nothing,
    /// Start again after this long.
    Restart(Duration),
    /// The folder's database is another Postgres major's: dump with `from`'s copy, restore with this one's.
    Upgrade { from: Option<String> },
    /// Its port is taken now: another one, then start.
    NewPort,
    /// A new version that doesn't start: back to `to`.
    GoBack { to: String },
    /// Starts keep failing: stop trying (the person can try again).
    GiveUp,
    /// The folder's database was migrated by another app or build: starting again can't help, the person chooses.
    Foreign,
}

/// The supervisor's rule. `failed`: starts in a row that never answered, this one included when `answered`
/// is false; `update_from`: the version that was current before this start's version, while it hasn't
/// answered yet.
pub fn next_after(on_purpose: bool, code: Option<i32>, answered: bool, failed: u32, update_from: Option<&str>) -> Next {
    if on_purpose {
        return Next::Nothing;
    }
    // Mid-update the previous version ran on this database (its copy before the update comes back), and an app put
    // back to an older version than the database's goes forward again that way; else the person chooses.
    if !answered && code == Some(exit::MISMATCH) {
        return match update_from {
            Some(to) => Next::GoBack { to: to.to_string() },
            None => Next::Foreign,
        };
    }
    if !answered && code == Some(exit::UPGRADE) {
        return Next::Upgrade { from: update_from.map(str::to_string) };
    }
    // Another try, or another version of the server, meets the same processor.
    if !answered && code == Some(exit::OLD_PROCESSOR) {
        return Next::GiveUp;
    }
    if !answered && failed >= MAX_FAILED_STARTS {
        // A port or a folder another program holds says nothing about the version: going back wouldn't help.
        return match update_from {
            Some(to) if !matches!(code, Some(exit::PORT | exit::LOCKED)) => Next::GoBack { to: to.to_string() },
            _ => Next::GiveUp,
        };
    }
    if !answered && code == Some(exit::PORT) {
        return Next::NewPort;
    }
    Next::Restart(crate::runners::backoff(if answered { 0 } else { failed }))
}

/// Starts in a row that never answered, after one more: once their wait ran out it counts as all of them (no
/// second three minutes).
pub fn failed_starts(before: u32, timed_out: bool) -> u32 {
    if timed_out {
        MAX_FAILED_STARTS
    } else {
        before + 1
    }
}

// ───────────────────────────── the server here, in the app ─────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    /// The app doesn't run a server here.
    Off,
    Starting,
    /// A new version's first start (it migrates).
    Updating,
    Running,
    /// Stopped: by the person, or crashed and not starting again.
    Stopped,
    /// It stopped by itself and starts again in a moment (or moves its database, its port, its version first).
    Restarting,
    /// Starts keep failing.
    Failing,
    /// Its folder is another app's (`others`), or its database was migrated by another app or build
    /// (`exit::MISMATCH`): nothing in it was changed, and the person chooses a new folder (`local_server_new_folder`),
    /// to use what is there where this build can read it (`local_server_keep_folder`), or to quit.
    Foreign,
}

/// The app's record (`local-server.json`): whether it runs the server here, whether its owner was made, and an
/// app version whose server didn't start, so it stays on the version it went back to until the next one.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct HereFile {
    run: bool,
    owner: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    skip: Option<String>,
    /// Stopped by the person to stay stopped: the app doesn't start it (not even when it opens again) until Start,
    /// or until `until` (Unix seconds) when it was "for an hour".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    hold: Option<Hold>,
    /// A new version's first start hasn't answered yet: the version it updates from. Kept here, so an update cut
    /// short by quitting the app still moves the database or goes back to that version at the next start.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    updating_from: Option<String>,
    /// The nightly backup's switch; None is on, the default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    nightly: Option<bool>,
    /// A folder each new backup is copied to as well ("Copy to").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    backup_copy: Option<String>,
    /// How people reach it (ADR 0265 §4), kept once reach turned on that way: reach turned on again without a way
    /// uses it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    way: Option<Way>,
    /// The data folder when it isn't `~/.agentes`: chosen after another app's database was found there (`Phase::Foreign`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    dir: Option<String>,
    /// An earlier build's choice of Tailscale (`"system"`, or `"app"`: one the app carried): read as the Tailscale
    /// way (`read_here`), never written again.
    #[serde(default, skip_serializing, rename = "tailnet")]
    old_tailnet: Option<Value>,
}

/// The app's record as saved, `None` when it isn't one: an earlier build's Tailscale choice reads as the Tailscale way.
fn read_here(text: &str) -> Option<HereFile> {
    let mut here: HereFile = serde_json::from_str(text).ok()?;
    if let Some(old) = here.old_tailnet.take() {
        if here.way.is_none() && !old.is_null() {
            here.way = Some(Way::Tailscale);
        }
    }
    here.way = here.way.take().and_then(Way::clean);
    Some(here)
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
struct Hold {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    until: Option<u64>,
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// What a saved hold means at `now`: it stays stopped (until Start, or until a time still ahead), or the hold is
/// over (a time gone by, while the app was closed too).
pub fn hold_left(until: Option<u64>, now: u64) -> HoldLeft {
    match until {
        None => HoldLeft::UntilStart,
        Some(t) if t > now => HoldLeft::For(t - now),
        Some(_) => HoldLeft::Over,
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum HoldLeft {
    UntilStart,
    /// Seconds still to wait.
    For(u64),
    Over,
}

#[derive(Default)]
struct Inner {
    here: HereFile,
    phase: Option<Phase>,
    pid: Option<u32>,
    /// A start is copying files or stopping a leftover, before the child exists.
    launching: bool,
    generation: u64,
    on_purpose: bool,
    answered: bool,
    failed: u32,
    /// The first of the starts in a row that haven't answered: together they get `ANSWER_WITHIN`.
    trying_since: Option<Instant>,
    stops: VecDeque<Instant>,
    update_from: Option<String>,
    /// An update went back to this version (said once).
    back_to: Option<String>,
    lines: VecDeque<String>,
    https_url: Option<String>,
    /// People reach it now (with reach on): Tailscale shares it, or the person's own address led here at the last
    /// check; false once the server stopped here.
    served: bool,
    /// With reach on, people can't get here now, either way: Tailscale isn't connected on this computer (the last share
    /// or check said so), or the person's own address missed `address::MISSES_DOWN` checks in a row.
    reach_down: bool,
    /// Checks in a row through the person's own address that didn't lead here (`check_reach`).
    address_misses: u32,
    /// `caffeinate`'s process while it keeps this Mac awake for the people reaching the server from elsewhere.
    awake: Option<u32>,
    /// It is being set up, since then (Copy details' timeline counts from it).
    setting_up: Option<Instant>,
    /// The last backup didn't finish (`backup`), or its copy didn't reach the "Copy to" folder (`copy`).
    backup_problem: Option<&'static str>,
    /// The night (`YYYY-MM-DD`) a nightly backup was last tried: once a night, even when it fails.
    nightly_tried: Option<String>,
    /// Where "Erase and start over" moved its folder.
    erased: Option<String>,
    /// The window was on an older app's tailnet address of the server here (`servers.json` now names its loopback
    /// one): once it answers, the owner is signed in again there when that is who the window was (`migrate_list`).
    sign_in_again: Option<String>,
}

#[derive(Default)]
pub struct LocalServer {
    inner: Mutex<Inner>,
    /// One long operation at a time (setting up, reach, a backup, a restart).
    busy: Mutex<()>,
    /// Cancel, or the app quitting, while it is set up: every wait of the setup ends.
    cancel: AtomicBool,
    /// The person stopped waiting for HTTPS to be allowed in their tailnet.
    reach_stop: AtomicBool,
    /// The person chose to use the data another app left in the folder: this app's from its next start.
    keep: AtomicBool,
    /// "Erase and start over" runs: nothing starts the server on the folder it is moving.
    erasing: AtomicBool,
    /// The data folder when it isn't `~/.agentes` (`HereFile::dir`), behind a lock of its own: `folder` is read while
    /// `inner` is held.
    dir: Mutex<Option<PathBuf>>,
}

fn state(app: &AppHandle) -> std::sync::MutexGuard<'_, Inner> {
    app.state::<LocalServer>().inner().inner.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn cancelled(app: &AppHandle) -> bool {
    app.state::<LocalServer>().cancel.load(SeqCst)
}

pub fn setting_up(app: &AppHandle) -> bool {
    state(app).setting_up.is_some()
}

/// Whether `caffeinate` keeps this Mac awake for the server here now (this computer's essentials, `always_on.rs`).
pub fn awake(app: &AppHandle) -> bool {
    state(app).awake.is_some()
}

fn erasing(app: &AppHandle) -> bool {
    app.state::<LocalServer>().erasing.load(SeqCst)
}

pub fn folder(app: &AppHandle) -> Option<Folder> {
    let chosen = app.state::<LocalServer>().dir.lock().unwrap_or_else(|e| e.into_inner()).clone();
    chosen.or_else(|| app.path().home_dir().ok().map(|h| h.join(FOLDER))).map(Folder)
}

/// The folder "Start with a new database" moves to: the app's own data folder, named by its identifier, which another
/// app built on agentes.chat doesn't share the way it may share `~/.agentes`.
fn new_folder(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("server"))
}

/// Whether the folder holds another app's data, which nothing here opens until the person says to use it.
fn others(app: &AppHandle, folder: &Folder) -> bool {
    let id = &app.config().identifier;
    !app.state::<LocalServer>().keep.load(SeqCst)
        && folder.db().is_dir()
        && crate::ownership::others_server(&folder.0, &folder.env(), folder.page().as_deref(), &folder.pages(), id)
}

/// The app's version of the server in the folder, which is this app's from here on. Data another app left, and the
/// person chose to use, never runs with that app's copy of the server, not even one of the same version.
fn take_folder(app: &AppHandle, folder: &Folder, bundle: &Path, version: &str) -> io::Result<Copied> {
    let keep = &app.state::<LocalServer>().keep;
    if keep.load(SeqCst) && folder.copy(version).exists() {
        not_held(folder)?;
        fs::remove_dir_all(folder.copy(version))?;
    }
    let copied = install_version(folder, bundle, version)?;
    crate::ownership::stamp(&folder.0, &app.config().identifier)?;
    keep.store(false, SeqCst);
    Ok(copied)
}

/// The app's copy of the server's files (its resources); None in a build without them.
fn bundle(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().resource_dir().ok()?;
    (dir.join("server").join("native.js").is_file() && dir.join("web").is_dir()).then_some(dir)
}

/// The runner binary the app ships, which runs the server as Bun (next to the app's own program).
pub fn runner_binary() -> Option<PathBuf> {
    let path = std::env::current_exe().ok()?.parent()?.join(format!("agentes-runner{}", std::env::consts::EXE_SUFFIX));
    path.is_file().then_some(path)
}

fn here_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join(HERE_FILE))
}

fn save_here(app: &AppHandle, here: &HereFile) {
    let Some(path) = here_path(app) else { return };
    if let Some(dir) = path.parent() {
        let _ = fs::create_dir_all(dir);
    }
    if let Ok(text) = serde_json::to_string_pretty(here) {
        let _ = fs::write(path, text);
    }
}

/// Quitting now would cut something short in it: a setup, a backup, a restore, a start still moving its files.
pub fn busy(app: &AppHandle) -> bool {
    if matches!(app.state::<LocalServer>().busy.try_lock(), Err(TryLockError::WouldBlock)) {
        return true;
    }
    let inner = state(app);
    inner.setting_up.is_some() || files_moving(inner.launching, inner.pid, inner.phase)
}

/// Whether the app runs the server here.
pub fn runs(app: &AppHandle) -> bool {
    let here = state(app).here.clone();
    here.run && folder(app).is_some_and(|f| installed(&f) == Installed::App)
}

/// The server here's loopback address (where its host homes point, `host_sync.rs`), while the app runs it.
pub fn loopback(app: &AppHandle) -> Option<String> {
    if !runs(app) {
        return None;
    }
    port_of(&folder(app)?).map(loopback_url)
}

/// Its loopback address while its own child answers there: its host homes run only then (`Runners::rescan`),
/// so their tokens never reach whatever listens on the port while it is down.
pub fn answering_loopback(app: &AppHandle) -> Option<String> {
    is_running(app).then(|| loopback(app)).flatten()
}

/// Its `PUBLIC_URL`: the Tailscale address with reach on, else the loopback one.
pub fn public_url(app: &AppHandle) -> Option<String> {
    let folder = folder(app)?;
    env_get(&read_env(&folder), "PUBLIC_URL")
        .and_then(|u| crate::servers::origin_of(&u))
        .or_else(|| port_of(&folder).map(loopback_url))
}

/// Its address for people (the phone, the team, links): the Tailscale one, only with reach on.
pub fn people_url(app: &AppHandle) -> Option<String> {
    public_url(app).filter(|u| u.starts_with("https://"))
}

/// Whether `origin` is the server here, at either of its addresses.
pub fn is_here(app: &AppHandle, origin: &str) -> bool {
    runs(app) && (loopback(app).as_deref() == Some(origin) || public_url(app).as_deref() == Some(origin))
}

/// The origin the app keeps and opens for `origin`: the server here's loopback address for its address for people
/// (typed, linked or found by discovery), anything else as it is.
pub fn origin_here(app: &AppHandle, origin: &str) -> String {
    match (people_url(app), loopback(app)) {
        (Some(people), Some(local)) if people == origin => local,
        _ => origin.to_string(),
    }
}

/// How people reach the server here: the way saved, or Tailscale while reach is on with none saved (an install from
/// before the way was kept).
pub fn way(app: &AppHandle) -> Option<Way> {
    let saved = state(app).here.way.clone();
    saved.or_else(|| reached(app).then_some(Way::Tailscale))
}

/// Keeps the way people reach it, saved at once outside a setup (a setup saves its record when every step is done).
fn set_way(app: &AppHandle, way: Option<Way>) {
    let here = {
        let mut inner = state(app);
        if inner.here.way == way {
            return;
        }
        inner.here.way = way;
        inner.here.clone()
    };
    if !setting_up(app) {
        save_here(app, &here);
    }
}

/// Whether Tailscale is the way people reach it now (only then does anything ask Tailscale to share or stop sharing:
/// with an address of the person's own, Tailscale may share other things of theirs).
fn by_tailscale(app: &AppHandle) -> bool {
    way(app) == Some(Way::Tailscale)
}

/// The server here answers now, as the app's own child (host syncs, the owner key and the main window's bridge
/// wait for it).
pub fn is_running(app: &AppHandle) -> bool {
    phase(app) == Phase::Running
}

/// Whether the server here's own child answers now (the window on this computer opens it at its loopback address,
/// never through the address for people, so its share is never waited on). Waits up to `wait` while it is on its way (a
/// page that loaded as it came up asks at once).
pub fn answers_within(app: &AppHandle, _origin: &str, wait: Duration) -> bool {
    let deadline = Instant::now() + wait;
    loop {
        match phase(app) {
            Phase::Running => return true,
            Phase::Starting | Phase::Updating | Phase::Restarting if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(100))
            }
            _ => return false,
        }
    }
}

pub fn phase(app: &AppHandle) -> Phase {
    if runs(app) {
        state(app).phase.unwrap_or(Phase::Stopped)
    } else {
        Phase::Off
    }
}

/// A page of the server here at its address for people (a link someone shared, a deep link, a notification, a page
/// typed in) opens at its loopback address, the one the window on this computer signs in at (ADR 0265 §5).
pub fn page_here(app: &AppHandle, url: Url) -> Url {
    let (Some(people), Some(local)) = (people_url(app), loopback(app)) else { return url };
    moved_page(url, &people, &local)
}

/// Whether `url` is a page of the server here at its address for people (the window opens it at loopback instead).
pub fn is_people_page(app: &AppHandle, url: &Url) -> bool {
    people_url(app).is_some_and(|people| url.origin().ascii_serialization() == people) && loopback(app).is_some()
}

fn moved_page(url: Url, from: &str, to: &str) -> Url {
    if from == to || url.origin().ascii_serialization() != from {
        return url;
    }
    let mut rest = url.path().to_string();
    if let Some(q) = url.query() {
        rest.push('?');
        rest.push_str(q);
    }
    if let Some(f) = url.fragment() {
        rest.push('#');
        rest.push_str(f);
    }
    format!("{to}{rest}").parse().unwrap_or(url)
}

/// The admin page the last `tailscale serve` named for turning HTTPS on.
pub fn https_admin_url(app: &AppHandle) -> Option<String> {
    state(app).https_url.clone()
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// This build carries the server (Mac and Linux builds do).
    bundled: bool,
    installed: Installed,
    run: bool,
    owner: bool,
    phase: Phase,
    /// `Phase::Foreign` over data another app left that this build may read: the person can choose to use it.
    keepable: bool,
    /// Neither the server nor agents' work runs on this computer's processor (`processor.rs`).
    old_processor: bool,
    /// Its loopback address (a terminal install's too, from its `server.json`).
    url: Option<String>,
    /// The address the window on this computer opens: the app's own server's loopback one (ADR 0265 §5).
    local_url: Option<String>,
    /// Its address for people (the phone, the team, links): the Tailscale one or the person's own with reach on, else
    /// None.
    public_url: Option<String>,
    reach: bool,
    /// How people reach it (`way`): saved once reach turned on, kept while it is off for turning it on again.
    way: Option<Way>,
    /// Its port (`PORT`), the one a tunnel points at; before any setup, the one a setup would take now.
    port: Option<u16>,
    /// Reach in one word, for This computer's essentials (`reach_health`).
    reach_health: &'static str,
    usage: bool,
    installed_version: Option<String>,
    server_version: Option<String>,
    dir: String,
    /// The person's name on this computer, for the owner's name (the welcome window only).
    system_name: Option<String>,
    /// A terminal install's server runs now: `server.json` names a live server of this folder (the welcome
    /// window only).
    serving: bool,
    /// A terminal install still waiting for its owner, and running: its claim (the welcome window only).
    claim: Option<String>,
    back_to: Option<String>,
    /// Stopped by the person to stay stopped (Stop): until Start, or until `held_until`.
    held: bool,
    /// When a stop "for an hour" ends and it starts again by itself (Unix milliseconds).
    held_until: Option<u64>,
    /// Reach is on but people can't get here now, either way (Tailscale not connected here, or the person's own
    /// address not leading here).
    reach_down: bool,
    backups: Backups,
    /// `caffeinate` keeps this Mac awake for it now.
    awake: bool,
    /// Where "Erase and start over" would move its folder today (the app's own install only, not the welcome window).
    erase_to: Option<String>,
    /// Where an erase in this app session moved its folder, until a new setup makes one again.
    erased: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Backups {
    nightly: bool,
    copy_to: Option<String>,
    /// Its backups in `backups/`, newest first.
    files: Vec<BackupFile>,
    problem: Option<&'static str>,
}

#[derive(Clone, Serialize)]
pub struct BackupFile {
    path: String,
    /// Unix milliseconds.
    at: u64,
}

fn system_name() -> Option<String> {
    #[cfg(target_os = "macos")]
    let out = Command::new("id").arg("-F").output().ok()?;
    #[cfg(all(unix, not(target_os = "macos")))]
    let out = {
        let user = std::env::var("USER").ok()?;
        Command::new("getent").args(["passwd", &user]).output().ok()?
    };
    #[cfg(unix)]
    {
        let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
        #[cfg(not(target_os = "macos"))]
        let text = text.split(':').nth(4).unwrap_or("").split(',').next().unwrap_or("").trim().to_string();
        (!text.is_empty() && text.chars().count() <= 100).then_some(text)
    }
    // Windows hands out no full name without a slow query: the person types it.
    #[cfg(not(unix))]
    {
        None
    }
}

/// The installed bundle and the running server report different versions.
fn server_versions(folder: Option<&Folder>, ready: Option<&Value>, phase: Phase) -> (Option<String>, Option<String>) {
    let installed = folder.and_then(current_version);
    let server = if matches!(phase, Phase::Running) {
        ready.and_then(|r| r["version"].as_str()).map(str::to_string)
    } else {
        None
    };
    (installed, server)
}

/// What reach's one word is read from (`reach_health`).
#[derive(Clone, Copy, Debug)]
pub struct ReachFacts {
    /// `PUBLIC_URL` is the address for people (https).
    pub reach: bool,
    /// People reach it through the person's own address (else through Tailscale).
    pub address: bool,
    /// Tailscale shares it now.
    pub served: bool,
    /// Tailscale waits for HTTPS to be allowed in the tailnet.
    pub approving: bool,
    /// People can't get here now: Tailscale not connected, or the address missed its checks (`reach_down`).
    pub down: bool,
}

/// Reach in one word (`Status.reachHealth`, ADR 0265 §7): `off`, `on`, or what keeps the phone and the team from it
/// now: `approve` (HTTPS waits for the tailnet's admin), `down` (Tailscale isn't connected here), `address` (the
/// person's own address doesn't lead here now).
pub fn reach_health(f: ReachFacts) -> &'static str {
    if !f.reach {
        return "off";
    }
    if f.address {
        return if f.down { "address" } else { "on" };
    }
    if f.approving && !f.served {
        return "approve";
    }
    // A share that is still on its way after a start isn't "down": only Tailscale saying so is.
    if f.down {
        return "down";
    }
    "on"
}

pub fn status(app: &AppHandle, welcome: bool) -> Status {
    let (here, phase, back_to, reach_down, backup_problem, awake, erased, served, https_url) = {
        let inner = state(app);
        (
            inner.here.clone(),
            inner.phase,
            inner.back_to.clone(),
            inner.reach_down,
            inner.backup_problem,
            inner.awake.is_some(),
            inner.erased.clone(),
            inner.served,
            inner.https_url.clone(),
        )
    };
    let folder = folder(app);
    let env = folder.as_ref().map(read_env).unwrap_or_default();
    let installed = folder.as_ref().map(installed).unwrap_or(Installed::None);
    let run = here.run && installed == Installed::App;
    let port = env_get(&env, "PORT").and_then(|p| p.parse::<u16>().ok());
    let public = env_get(&env, "PUBLIC_URL").and_then(|u| crate::servers::origin_of(&u));
    let reach = public.as_deref().is_some_and(|p| p.starts_with("https://"));
    let ready: Option<Value> = folder
        .as_ref()
        .and_then(|f| fs::read_to_string(f.ready()).ok())
        .and_then(|t| serde_json::from_str(&t).ok());
    let serving = welcome
        && installed == Installed::Terminal
        && folder.as_ref().is_some_and(|f| folder_server(f, &f.ready()).is_some());
    // Only while its own server holds the port: anything else listening there must never see the claim.
    let claim = folder
        .as_ref()
        .filter(|_| serving)
        .and_then(|f| fs::read_to_string(f.claim()).ok())
        .map(|c| c.trim().to_string())
        .filter(|c| crate::servers::page_path(&format!("/owner#claim={c}")));
    let phase = if run { phase.unwrap_or(Phase::Stopped) } else { Phase::Off };
    let (installed_version, server_version) = server_versions(folder.as_ref(), ready.as_ref(), phase);
    let way = here.way.clone().or_else(|| reach.then_some(Way::Tailscale));
    let health = reach_health(ReachFacts {
        reach,
        address: matches!(way, Some(Way::Address { .. })),
        served,
        approving: https_url.is_some(),
        down: reach_down,
    });
    Status {
        bundled: bundle(app).is_some() && runner_binary().is_some(),
        installed,
        run,
        owner: here.owner,
        phase,
        old_processor: crate::processor::too_old(),
        keepable: phase == Phase::Foreign && folder.as_ref().is_some_and(|f| others(app, f)),
        url: port.map(loopback_url).or_else(|| ready.as_ref().and_then(|r| r["url"].as_str().map(str::to_string))),
        local_url: port.filter(|_| run).map(loopback_url),
        reach,
        public_url: public.filter(|_| reach),
        way,
        // Before any setup (no `.env` yet), the port a setup would take now, for the tunnel to point at.
        port: port.or_else(|| (installed == Installed::None).then(|| new_port(app)).flatten()),
        reach_health: health,
        usage: telemetry_on(env_get(&env, "TELEMETRY").as_deref()),
        installed_version,
        server_version,
        dir: folder.as_ref().map(|f| f.0.to_string_lossy().into_owned()).unwrap_or_default(),
        system_name: (welcome && installed != Installed::App).then(system_name).flatten(),
        serving,
        claim,
        back_to,
        held: run && here.hold.is_some(),
        held_until: here.hold.and_then(|h| h.until).map(|t| t * 1000),
        reach_down: reach_down && reach,
        backups: Backups {
            nightly: here.nightly.unwrap_or(true),
            files: folder
                .as_ref()
                .map(|f| backup_files(&f.backups()))
                .unwrap_or_default()
                .into_iter()
                .map(|(at, path)| BackupFile {
                    path: path.to_string_lossy().into_owned(),
                    at: at.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0),
                })
                .collect(),
            copy_to: here.backup_copy,
            problem: backup_problem,
        },
        awake,
        erase_to: folder
            .as_ref()
            .filter(|_| installed == Installed::App && !welcome)
            .and_then(|f| f.0.parent())
            .and_then(|home| erased_folder(home, &today(), taken))
            .map(|p| p.to_string_lossy().into_owned()),
        erased: erased.filter(|_| installed == Installed::None),
    }
}

fn emit_status(app: &AppHandle) {
    crate::discover::forget_served();
    let _ = app.emit(STATUS_EVENT, status(app, false));
    crate::tray::refresh(app);
}

fn set_phase(app: &AppHandle, phase: Phase) {
    state(app).phase = Some(phase);
    emit_status(app);
}

/// It can't start: every way there says so the same, on screen and with the system's notification (not only after
/// the tries ran out), since nobody can use it meanwhile.
fn failed(app: &AppHandle) {
    set_phase(app, Phase::Failing);
    let body = if crate::processor::too_old() { "hereOldProcessor" } else { "hereFailingBody" };
    notify(app, "hereFailing", body, None);
    // A page of it already on screen gets the cover back, with Try again and Copy details.
    crate::cover::over_server_here(app);
}

/// Its folder isn't this app's to open: it doesn't start, and the cover offers what to do.
fn foreign(app: &AppHandle) {
    set_phase(app, Phase::Foreign);
    notify(app, "hereFailing", "hereFailingBody", None);
    crate::cover::over_server_here(app);
}

/// What the runner binary printed first, or why a step of the setup failed: when it refuses this processor, every
/// window hears it. Never its later lines, which can carry anything agents wrote.
pub fn hear(app: &AppHandle, text: &str) {
    if crate::processor::heard(text) {
        emit_status(app);
    }
}

fn note(app: &AppHandle, line: String) {
    let mut inner = state(app);
    if inner.lines.len() >= STDERR_LINES {
        inner.lines.pop_front();
    }
    inner.lines.push_back(line);
}

fn launch_of(app: &AppHandle) -> Option<Launch> {
    let folder = folder(app)?;
    Some(Launch { bun: runner_binary()?, version: current_version(&folder)?, folder })
}

/// Starts the server (copying a new version's files first) unless it runs; returns at once.
pub fn start(app: &AppHandle) {
    {
        let mut inner = state(app);
        // Read under `inner`, as `erase` reads `launching`: one of the two always sees the other.
        if inner.pid.is_some() || inner.launching || erasing(app) {
            return;
        }
        inner.launching = true;
        inner.on_purpose = false;
        inner.failed = 0;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let result = start_now(&app);
        state(&app).launching = false;
        if let Err(err) = result {
            note(&app, format!("start: {err}"));
            failed(&app);
        }
    });
}

fn start_now(app: &AppHandle) -> Result<(), String> {
    let folder = folder(app).ok_or("no home folder")?;
    if others(app, &folder) {
        note(app, format!("{} holds another app's data", folder.0.display()));
        foreign(app);
        return Ok(());
    }
    // Before an update copies its files and the database aside for a start that can't happen.
    if crate::processor::too_old() {
        return Err(crate::processor::OLD_PROCESSOR.into());
    }
    let kept = app.state::<LocalServer>().keep.load(SeqCst);
    let version = app.package_info().version.to_string();
    let current = current_version(&folder);
    // This version's server didn't start before, and it went back: it stays back until the next version.
    let skipped = state(app).here.skip.as_deref() == Some(version.as_str());
    if let Some(back) = current.clone().filter(|c| skipped && !kept && *c != version && folder.entry(c).is_file()) {
        state(app).back_to = Some(back);
        set_phase(app, Phase::Starting);
        stop_leftover(app, &folder);
        return spawn(app, Phase::Starting);
    }
    // From the first moment (copying a new version's files takes a little while).
    let updating = current.is_some_and(|v| v != version);
    set_phase(app, if updating { Phase::Updating } else { Phase::Starting });
    // Before the database is copied aside: never while a server runs on it.
    stop_leftover(app, &folder);
    let bundle = bundle(app).ok_or("this build doesn't carry the server")?;
    let copied = take_folder(app, &folder, &bundle, &version).map_err(|e| e.to_string())?;
    let saved = state(app).here.updating_from.clone();
    // Never back to another app's copy of the server: its database was copied aside all the same.
    let from = if kept {
        None
    } else {
        update_from_after(&copied, saved.as_deref(), &version, |v| folder.entry(v).is_file())
    };
    set_update_from(app, from.clone());
    spawn(app, if from.is_some() { Phase::Updating } else { Phase::Starting })
}

/// The version this start updates from: a new copy's previous one, or, when this version's copy was already in place,
/// the update a quit cut short (its previous copy still there), so its database still moves or goes back.
pub fn update_from_after(copied: &Copied, saved: Option<&str>, version: &str, has_copy: impl Fn(&str) -> bool) -> Option<String> {
    match copied {
        Copied::Update { from } => Some(from.clone()),
        Copied::Same => saved.filter(|f| *f != version && has_copy(f)).map(str::to_string),
        Copied::First => None,
    }
}

/// The update under way, in memory and in the app's record (None once it answered or went back).
fn set_update_from(app: &AppHandle, from: Option<String>) {
    let here = {
        let mut inner = state(app);
        inner.update_from = from.clone();
        if inner.here.updating_from == from {
            return;
        }
        inner.here.updating_from = from;
        inner.here.clone()
    };
    save_here(app, &here);
}

/// The folder's port, or, when another program listens there now, the next free one (its address moves with
/// it): the server never starts behind someone else's answers.
fn port_here(app: &AppHandle, folder: &Folder) -> Result<u16, String> {
    let port = port_of(folder).ok_or("no PORT in .env")?;
    if port_free(port) {
        return Ok(port);
    }
    note(app, format!("port {port} is taken on this computer: moving to another"));
    move_port(app, folder, port)
}

fn spawn(app: &AppHandle, phase: Phase) -> Result<(), String> {
    let launch = launch_of(app).ok_or("the server's files aren't in place")?;
    let port = port_here(app, &launch.folder)?;
    let mut child = launch.spawn().map_err(|e| e.to_string())?;
    let generation = {
        let mut inner = state(app);
        inner.generation += 1;
        inner.pid = Some(child.id());
        inner.answered = false;
        inner.served = false;
        if inner.failed == 0 {
            inner.trying_since = Some(Instant::now());
        }
        inner.phase = Some(phase);
        inner.generation
    };
    emit_status(app);
    if let Some(stderr) = child.stderr.take() {
        let app = app.clone();
        std::thread::spawn(move || {
            for (n, line) in BufReader::new(stderr).lines().map_while(Result::ok).enumerate() {
                if n == 0 {
                    hear(&app, &line);
                }
                note(&app, line.chars().take(500).collect());
            }
        });
    }
    let app = app.clone();
    let folder = launch.folder;
    std::thread::spawn(move || watch(&app, child, generation, port, &folder));
    Ok(())
}

/// Waits for the child to answer, then for it to stop, and decides what comes next.
fn watch(app: &AppHandle, mut child: Child, generation: u64, port: u16, folder: &Folder) {
    // Starts that keep stopping before they answer share one wait (3 minutes in all, not each).
    let since = state(app).trying_since.unwrap_or_else(Instant::now);
    let pid = child.id();
    let current = |app: &AppHandle| state(app).generation == generation;
    let mut timed_out = false;
    let code = loop {
        if let Ok(Some(status)) = child.try_wait() {
            break status.code();
        }
        if !state(app).answered {
            // Its own answer only: whatever else holds the port answers health too.
            if ready_pid(folder) == Some(pid) && healthy(port) {
                {
                    let mut inner = state(app);
                    inner.answered = true;
                    inner.failed = 0;
                }
                set_update_from(app, None);
                set_phase(app, Phase::Running);
                keep_awake(app, pid);
                crate::host_sync::trigger(app);
                crate::cover::server_here_ready(app);
                let app = app.clone();
                std::thread::spawn(move || {
                    sign_in_after_migration(&app);
                    ensure_served(&app);
                });
            } else if since.elapsed() > ANSWER_WITHIN && current(app) {
                note(app, "it didn't answer within 3 minutes".into());
                timed_out = true;
                let _ = child.kill();
            }
        }
        std::thread::sleep(Duration::from_millis(if state(app).answered { 1000 } else { 300 }));
    };
    let _ = child.wait();
    forget_pipe(pid);
    if !current(app) {
        return;
    }
    let (next, answered) = {
        let mut inner = state(app);
        inner.pid = None;
        inner.phase = Some(Phase::Stopped);
        let answered = inner.answered;
        if !answered && !inner.on_purpose {
            inner.failed = failed_starts(inner.failed, timed_out);
        }
        if !inner.on_purpose {
            let now = Instant::now();
            inner.stops.push_back(now);
            while inner.stops.front().is_some_and(|t| now.duration_since(*t) > STOPS_WINDOW) {
                inner.stops.pop_front();
            }
        }
        let next = next_after(inner.on_purpose, code, answered, inner.failed, inner.update_from.as_deref());
        // Starting again by itself is never "stopped": nobody has to start it.
        if !matches!(next, Next::Nothing | Next::GiveUp | Next::Foreign) {
            inner.phase = Some(Phase::Restarting);
        }
        (next, answered)
    };
    if answered {
        // Its host homes pause until it answers again (the next sync starts them).
        let app = app.clone();
        std::thread::spawn(move || app.state::<crate::runners::Runners>().rescan(&app));
    }
    if let Some(code) = code {
        note(app, format!("agentes-server exited with {code}"));
    }
    match next {
        Next::Nothing => set_phase(app, Phase::Stopped),
        Next::Restart(delay) => {
            set_phase(app, Phase::Restarting);
            // Refused because a server left from before still holds the folder: that one goes first.
            if code == Some(exit::LOCKED) {
                stop_leftover(app, folder);
            }
            if answered && state(app).stops.len() >= 3 {
                state(app).stops.clear();
                notify(app, "hereRestarted", "hereRestartedBody", None);
            }
            std::thread::sleep(delay);
            let wanted = {
                let inner = state(app);
                inner.generation == generation && !inner.on_purpose && inner.pid.is_none() && inner.here.run
            };
            if wanted {
                if let Err(err) = spawn(app, Phase::Starting) {
                    note(app, format!("restart: {err}"));
                    failed(app);
                }
            }
        }
        Next::Upgrade { from } => {
            if let Err(err) = upgrade(app, from.as_deref()) {
                note(app, format!("database upgrade: {err}"));
                failed(app);
            }
        }
        // Its port was taken meanwhile: the start moves to a free one.
        Next::NewPort => {
            if let Err(err) = spawn(app, Phase::Starting) {
                note(app, format!("port: {err}"));
                failed(app);
            }
        }
        Next::GoBack { to } => {
            let from = app.package_info().version.to_string();
            let back = go_back(folder, &from, &to).map_err(|e| e.to_string());
            let here = {
                let mut inner = state(app);
                inner.update_from = None;
                inner.here.updating_from = None;
                inner.failed = 0;
                if back.is_ok() {
                    inner.back_to = Some(to.clone());
                    inner.here.skip = Some(from.clone());
                }
                inner.here.clone()
            };
            save_here(app, &here);
            match back.and_then(|_| spawn(app, Phase::Starting)) {
                Ok(()) => notify(app, "hereBack", "hereBackBody", Some(&to)),
                Err(err) => {
                    note(app, format!("going back: {err}"));
                    failed(app);
                }
            }
        }
        Next::GiveUp => {
            failed(app);
        }
        Next::Foreign => foreign(app),
    }
}

/// The dump-and-restore upgrade across a Postgres major (ADR 0060 §2): the previous copy dumps, this one
/// restores (the old database moves to `backups/`); then it starts.
fn upgrade(app: &AppHandle, from: Option<&str>) -> Result<(), String> {
    let launch = launch_of(app).ok_or("the server's files aren't in place")?;
    let from = from.ok_or("no previous version to read the database with")?;
    let old = Launch { version: from.to_string(), ..launch.clone() };
    set_phase(app, Phase::Updating);
    make_private_dir(&launch.folder.backups()).map_err(|e| e.to_string())?;
    let dump = launch.folder.backups().join(format!("upgrade-{from}-{}.sql", stamp()));
    let out = dump.to_string_lossy().into_owned();
    // A database move is never cut short by a click.
    let ran = old.run(&["db", "dump", "--out", &out], MOVE_WAIT, &|| false).map_err(|e| e.to_string())?;
    if ran.code != Some(0) {
        return Err(format!("dump ended with {:?} ({:?}): {}", ran.code, ran.cut, ran.err.trim()));
    }
    let ran = launch.run(&["db", "restore", "--in", &out], MOVE_WAIT, &|| false).map_err(|e| e.to_string())?;
    if ran.code != Some(0) {
        return Err(format!("restore ended with {:?} ({:?}): {}", ran.code, ran.cut, ran.err.trim()));
    }
    let _ = fs::remove_file(&dump);
    // The copy took its own time: the upgraded start gets the whole wait.
    fresh_start(app);
    spawn(app, Phase::Updating)
}

/// Its port `old` is taken by something else: the next free one, and the address with it.
fn move_port(app: &AppHandle, folder: &Folder, old: u16) -> Result<u16, String> {
    let port = new_port(app).ok_or("no free port between 4310 and 4329")?;
    let reach = reached(app);
    let mut entries = vec![("PORT", port.to_string())];
    if !reach {
        entries.push(("PUBLIC_URL", loopback_url(port)));
    }
    write_env(folder, &entries).map_err(|e| e.to_string())?;
    if reach {
        // Its share still leads to the old port: it goes now, and comes back on the new one once the server
        // answers there (`ensure_served`).
        unserve_here(app);
    }
    // The window opens it at its loopback address, whose sign-in is per port (the server names its cookies
    // `agentes-<PORT>.…`): it follows to the new one, where "Continue on this computer" signs the owner in again.
    crate::servers::replace(app, &loopback_url(old), &loopback_url(port));
    crate::main_window::follow_move(app, &loopback_url(old));
    Ok(port)
}

/// Reach is on: its address for people is https (Tailscale's, or the person's own).
fn reached(app: &AppHandle) -> bool {
    public_url(app).is_some_and(|u| u.starts_with("https://"))
}

/// With reach on, people reach the server while it runs here: through Tailscale, which shares it again after every
/// start and every minute until that worked (`host_sync.rs`), and stops sharing whenever the server stops here
/// (`unserve_here`), so the tailnet address never leads to whatever listens on the port meanwhile; or through the
/// person's own address, which the app doesn't run (it leads here once the server answers, and `check_reach` says
/// when it doesn't).
pub fn ensure_served(app: &AppHandle) {
    let Some(url) = public_url(app).filter(|u| u.starts_with("https://")) else { return };
    if !is_running(app) || state(app).served {
        return;
    }
    if !by_tailscale(app) {
        let changed = {
            let mut inner = state(app);
            let changed = !inner.served && !inner.reach_down;
            inner.served = !inner.reach_down;
            changed
        };
        if changed {
            emit_status(app);
        }
        return;
    }
    let Some(folder) = folder(app) else { return };
    let Some(port) = port_of(&folder) else { return };
    // Nobody is there to allow HTTPS now: asked for it, it stops (reach turned on again asks the person).
    let asked = std::cell::Cell::new(false);
    // On the port it was shared on so far: phones and other computers saved that address.
    let prefer = Some(crate::tailscale::port_of(&url));
    let shared = crate::tailscale::serve(port, prefer, &mut |_| asked.set(true), &|| asked.get());
    set_down(app, matches!(shared, Err(crate::tailscale::ServeError::NotConnected { .. })));
    let Ok(now) = shared else { return };
    if !is_running(app) {
        return;
    }
    if now != url {
        // Tailscale shares it at another address now (the device was renamed, or another share took 443): its
        // address for people moves there instead of staying where nobody can open it. The window here stays on its
        // loopback address, signed in. Not while a reach change or a setup runs.
        let server = app.state::<LocalServer>();
        let Ok(_busy) = server.busy.try_lock() else { return };
        note(app, format!("Tailscale shares it at {now}, not {url}: moving there"));
        if move_address(app, &folder, Some(&url), &now, true).is_ok() {
            emit_status(app);
        }
        return;
    }
    state(app).served = true;
    emit_status(app);
}

/// Whether people can't get here now (the last share or check), told when it changed.
fn set_down(app: &AppHandle, down: bool) {
    let changed = {
        let mut inner = state(app);
        let changed = inner.reach_down != down;
        inner.reach_down = down;
        changed
    };
    if changed {
        emit_status(app);
    }
}

/// After a check through the person's own address: misses in a row so far, and whether it is down now. One check that
/// led here clears it; `address::MISSES_DOWN` misses in a row make it down.
pub fn address_after(misses: u32, led_here: bool) -> (u32, bool) {
    if led_here {
        (0, false)
    } else {
        let misses = misses.saturating_add(1);
        (misses, misses >= crate::address::MISSES_DOWN)
    }
}

/// The way people reach it, checked again every minute while reach is on and the server runs (`host_sync.rs`):
/// Tailscale turned off on this computer, or the person's own address no longer leading here, means nobody else
/// reaches it, and This computer's essentials say so; back on, it is shared again.
pub fn check_reach(app: &AppHandle) {
    if !reached(app) || !is_running(app) {
        return;
    }
    let down = match way(app) {
        Some(Way::Address { .. }) => {
            let (Some(people), Some(local)) = (people_url(app), loopback(app)) else { return };
            // The address as it is now (`PUBLIC_URL`), asked through and compared with the server here.
            let led_here = crate::address::check(&people, &local).is_ok();
            if !is_running(app) {
                return;
            }
            let mut inner = state(app);
            let (misses, down) = address_after(inner.address_misses, led_here);
            inner.address_misses = misses;
            down
        }
        _ => !matches!(crate::tailscale::tailnet(), crate::tailscale::Tailnet::On { .. }),
    };
    let changed = {
        let mut inner = state(app);
        let changed = inner.reach_down != down;
        inner.reach_down = down;
        if down {
            // Shared (or counted as reached) again once it is back (`ensure_served`).
            inner.served = false;
        }
        changed
    };
    if changed {
        emit_status(app);
    }
}

/// This Mac stays awake while the server runs here, for the agents' work and its nightly backup, and for people
/// reaching it from their phones and computers (`caffeinate -i -w <the server>`, which ends by itself when the
/// server does). Other systems: nothing.
fn keep_awake(app: &AppHandle, server_pid: u32) {
    if !cfg!(target_os = "macos") {
        return;
    }
    let_sleep(app);
    let spawned = Command::new("/usr/bin/caffeinate")
        .args(["-i", "-w", &server_pid.to_string()])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn();
    if let Ok(mut child) = spawned {
        let id = child.id();
        state(app).awake = Some(id);
        // Reaped when it ends (with the server, or `let_sleep`), and forgotten then: its pid is never signalled
        // again once another process may have it.
        let app = app.clone();
        std::thread::spawn(move || {
            let _ = child.wait();
            let mut inner = state(&app);
            if inner.awake == Some(id) {
                inner.awake = None;
            }
        });
    }
}

/// This Mac may sleep again (reach turned off; the server stopping ends `caffeinate` by itself).
fn let_sleep(app: &AppHandle) {
    let Some(pid) = state(app).awake.take() else { return };
    // A function per platform: an attribute on an `if` statement isn't stable Rust.
    #[cfg(unix)]
    fn end(pid: u32) {
        if pid_alive(pid) {
            stop_pid(pid, Duration::from_millis(500), || !pid_alive(pid));
        }
    }
    #[cfg(not(unix))]
    fn end(_pid: u32) {}
    end(pid);
}

/// Tailscale stops sharing the server here (it stopped here, or the app quits). The person's own address isn't the
/// app's to stop: with the server stopped it leads nowhere.
fn unserve_here(app: &AppHandle) {
    if by_tailscale(app) {
        if let Some(url) = people_url(app) {
            crate::tailscale::unserve(&url);
        }
    }
    state(app).served = false;
}

/// Stops it and waits (at most the grace period, then it is killed). `forget`: no longer started with the app.
pub fn stop(app: &AppHandle, forget: bool) {
    let (pid, here) = {
        let mut inner = state(app);
        inner.on_purpose = true;
        if forget {
            inner.here.run = false;
            inner.here.hold = None;
        }
        (inner.pid, inner.here.clone())
    };
    if forget {
        save_here(app, &here);
    }
    if let Some(pid) = pid {
        stop_pid(pid, STOP_GRACE, || state(app).pid.is_none());
        // The watcher marks it stopped; this covers a kill it never saw.
        let deadline = Instant::now() + Duration::from_secs(2);
        while state(app).pid.is_some() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    emit_status(app);
}

/// Waits for a start to answer, or to give up, or for Cancel (and quitting); the phase it ended in.
fn wait_running(app: &AppHandle) -> Phase {
    let deadline = Instant::now() + ANSWER_WITHIN + Duration::from_secs(30);
    loop {
        let phase = state(app).phase.unwrap_or(Phase::Stopped);
        if matches!(phase, Phase::Running | Phase::Failing | Phase::Foreign) || Instant::now() > deadline || cancelled(app) {
            return phase;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

/// A start of the app's own doing (not after an exit): a new series of tries.
fn fresh_start(app: &AppHandle) {
    let mut inner = state(app);
    inner.on_purpose = false;
    inner.failed = 0;
}

fn restart(app: &AppHandle) -> Result<(), String> {
    if folder(app).is_some_and(|f| others(app, &f)) {
        return Err("another app's data".into());
    }
    stop(app, false);
    fresh_start(app);
    spawn(app, Phase::Starting)?;
    match wait_running(app) {
        Phase::Running => Ok(()),
        _ => Err("start".into()),
    }
}

/// At the app's start: what it knew, and the server started when the app runs it.
pub fn load(app: &AppHandle) {
    let here: HereFile =
        here_path(app).and_then(|p| fs::read_to_string(p).ok()).and_then(|t| read_here(&t)).unwrap_or_default();
    let hold = here.hold;
    *app.state::<LocalServer>().dir.lock().unwrap_or_else(|e| e.into_inner()) = here.dir.as_ref().map(PathBuf::from);
    state(app).here = here;
    nightly(app);
    if !runs(app) {
        return;
    }
    migrate_list(app);
    match hold.map(|h| hold_left(h.until, now_secs())) {
        Some(HoldLeft::UntilStart) => emit_status(app),
        Some(HoldLeft::For(_)) => release_at(app, hold.and_then(|h| h.until).unwrap_or_default()),
        Some(HoldLeft::Over) | None => {
            if hold.is_some() {
                set_hold(app, None);
            }
            start(app);
        }
    }
}

/// An older app kept the server here in its list at its address for people (the Tailscale one, which its window
/// opened while reach was on, ADR 0265 §5): the list names its loopback address instead, once, before the window
/// opens. The window's sign-in there was the tailnet address's own (cookies are per origin), so once the server
/// answers the owner is signed in again at the loopback address (`sign_in_after_migration`).
fn migrate_list(app: &AppHandle) {
    let (Some(people), Some(local)) = (people_url(app), loopback(app)) else { return };
    let Some(showing) = list_migration(&crate::servers::get(app), &people) else { return };
    crate::servers::migrate(app, &people, &local);
    note(app, format!("the list named it at {people}: at {local} now"));
    if showing {
        state(app).sign_in_again = Some(people);
    }
}

/// Whether the app's list still names the server here at its address for people `people` (an older app's): Some, with
/// whether that was the server open now (its window was signed in there), or None when there is nothing to move.
pub fn list_migration(file: &crate::servers::ServerFile, people: &str) -> Option<bool> {
    file.servers.iter().any(|s| s == people).then(|| file.current.as_deref() == Some(people))
}

/// After `migrate_list`, once the server answers: the window, on its loopback address now, signed in as the owner when
/// that is who it was at the tailnet address (its own sign-in there, read with that address's cookies), else on the
/// sign-in page, whose "Continue on this computer" signs the owner in. Nothing when the window is signed in there
/// already.
fn sign_in_after_migration(app: &AppHandle) {
    let Some(people) = state(app).sign_in_again.take() else { return };
    let (Some(folder), Some(local)) = (folder(app), loopback(app)) else { return };
    let Some(port) = port_of(&folder) else { return };
    if crate::workspaces::window_user(app, &local).is_some() {
        return;
    }
    let was = crate::workspaces::window_user(app, &people);
    if let Err(why) = sign_in_again(app, &folder, port, &local, was) {
        note(app, format!("signing the window in again at {local}: {why}"));
    }
}

fn set_hold(app: &AppHandle, hold: Option<Hold>) {
    let here = {
        let mut inner = state(app);
        inner.here.hold = hold;
        inner.here.clone()
    };
    save_here(app, &here);
    emit_status(app);
}

/// Stop, by the person: it stays stopped until Start (`minutes` None), or starts again by itself after `minutes`.
/// Tailscale stops sharing it and the agents of its workspaces stop working here meanwhile, as with any stop.
pub fn hold_stopped(app: &AppHandle, minutes: Option<u64>) {
    let until = minutes.map(|m| now_secs() + m * 60);
    stop_by_hand(app, false);
    set_hold(app, Some(Hold { until }));
    // A page of it on screen: the cover says it is stopped, until when, and offers Start now or another server.
    crate::cover::over_server_here(app);
    if let Some(until) = until {
        release_at(app, until);
    }
}

/// Start, by the person (the popover, Preferences, the menus): any hold ends.
pub fn start_by_hand(app: &AppHandle) {
    // A menu built before an erase may still offer Start: nothing to start without the app's own install.
    if !folder(app).is_some_and(|f| installed(&f) == Installed::App) {
        return;
    }
    if state(app).here.hold.is_some() {
        set_hold(app, None);
    }
    start(app);
}

/// At `until`, a stop "for an hour" ends: it starts again, unless the person changed it meanwhile (started it,
/// stopped it again, stopped running it here).
fn release_at(app: &AppHandle, until: u64) {
    emit_status(app);
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(until.saturating_sub(now_secs())));
        let still = state(&app).here.hold == Some(Hold { until: Some(until) });
        if still && runs(&app) {
            set_hold(&app, None);
            start(&app);
        }
    });
}

/// The person stopped it (Stop, "Stop running it here"): Tailscale stops sharing it too, and the agents of its
/// organizations stop working here until it runs again (their homes stay).
pub fn stop_by_hand(app: &AppHandle, forget: bool) {
    stop(app, forget);
    unserve_here(app);
    app.state::<crate::runners::Runners>().rescan(app);
}

/// Quitting, logging out, an update: the server finishes and stops (before the app goes), and a setup under way
/// stops waiting.
pub fn shutdown(app: &AppHandle) {
    app.state::<LocalServer>().cancel.store(true, SeqCst);
    let pid = {
        let mut inner = state(app);
        inner.on_purpose = true;
        inner.pid
    };
    if let Some(pid) = pid {
        stop_pid(pid, STOP_GRACE, || state(app).pid.is_none());
    }
    if runs(app) {
        unserve_here(app);
    }
}

/// The main window on the server here, signed in as its owner (a one-time sign-in the window trades itself).
fn open_signed_in(app: &AppHandle, origin: &str, token: &str) -> Result<(), String> {
    crate::servers::choose(app, origin);
    let url: Url = format!("{origin}/desktop/handover#token={token}").parse().map_err(|_| "not a URL")?;
    crate::main_window::show_url(app, url)
}

/// The site's sign-in asked to sign the owner in ("Continue on this Mac", `this_mac` `signIn`). Refused with
/// `owner_gone` or `owner_none`, which the page explains; with no account left, the first run opens on the
/// account step to make the new owner (setting up again over the same folder only adds the owner).
pub fn sign_in_window(app: &AppHandle, origin: &str) -> Result<(), String> {
    if !answers_within(app, origin, Duration::ZERO) {
        return Err("not running".into());
    }
    let folder = folder(app).ok_or("no folder")?;
    let port = port_of(&folder).ok_or("no port")?;
    let token = match owner_sign_in(&folder, port, None) {
        Ok(token) => token,
        Err((_, Some(code))) => {
            // A setup on screen makes the owner itself: its account step may be under way.
            if code == "owner_none" && !setting_up(app) {
                save_owner(app, false);
                let route = crate::app_layer::Route::first_run(Some(crate::app_layer::FirstRunMode::Owner));
                let _ = crate::app_layer::show(app, route);
            }
            return Err(code.into());
        }
        Err((status, None)) => return Err(format!("sign-in refused ({status})")),
    };
    // The key signs in, so there is an owner, whatever was saved (a setup that made one, then stopped).
    save_owner(app, true);
    open_signed_in(app, origin, &token)
}

/// Whether the server here has an owner, saved and told to the windows when it changed.
fn save_owner(app: &AppHandle, owner: bool) {
    let here = {
        let mut inner = state(app);
        if inner.here.owner == owner {
            return;
        }
        inner.here.owner = owner;
        inner.here.clone()
    };
    save_here(app, &here);
    emit_status(app);
}

fn notify(app: &AppHandle, title: &str, body: &str, version: Option<&str>) {
    let labels = crate::menus::labels(app);
    let Some(title) = labels.get(title) else { return };
    let body = labels.get(body).cloned().unwrap_or_default();
    let fill = |s: &str| s.replace("{version}", version.unwrap_or(""));
    *NOTICE_OPENS.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now() + NOTICE_OPENS_FOR);
    crate::notices::show(app, crate::notices::Notice::new(fill(title), fill(&body)));
}

/// Until when the app coming forward is a click on the server here's last notification.
static NOTICE_OPENS: Mutex<Option<Instant>> = Mutex::new(None);
/// A click on that notification brings the app forward within this long: the popover opens, where its banner
/// says what happened and how to fix it.
const NOTICE_OPENS_FOR: Duration = Duration::from_secs(30);
/// A Mac tells one click twice, in either order: the window's focus and the app reopened. Both are that click, or the
/// second would bring the main window over the popover. Elsewhere it is told once.
const SAME_CLICK: Duration = if cfg!(target_os = "macos") { Duration::from_secs(1) } else { Duration::ZERO };

/// The app came forward (its Dock icon, its window): true for one coming, within `NOTICE_OPENS_FOR` of a notification of
/// the server here, and the caller opens the popover.
pub fn take_notice_click() -> bool {
    notice_clicked(&mut NOTICE_OPENS.lock().unwrap_or_else(|e| e.into_inner()), Instant::now())
}

/// The main window comes for something else (a message's notification, a link, the menu): its focus is no click on the
/// server here's notification, and no popover comes over it. Only on a Mac, which never has the app itself bring the
/// window for that click; elsewhere a click can come as the app opened again.
#[cfg(target_os = "macos")]
pub fn no_notice_click() {
    *NOTICE_OPENS.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

fn notice_clicked(opens: &mut Option<Instant>, now: Instant) -> bool {
    *opens = opens.filter(|until| now <= *until).map(|until| until.min(now + SAME_CLICK));
    opens.is_some()
}

// ───────────────────────────── setting it up ─────────────────────────────

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StepEvent {
    step: &'static str,
    state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<crate::tailscale::ServeError>,
}

fn step(app: &AppHandle, step: &'static str, state: &'static str) {
    say_step(app, StepEvent { step, state, reason: None });
}

/// A step's change on screen, and in Copy details' timeline.
fn say_step(app: &AppHandle, event: StepEvent) {
    let secs = state(app).setting_up.map_or(0.0, |since| since.elapsed().as_secs_f64());
    note(app, format!("setup {secs:.1} s: {} {}", event.step, event.state));
    let _ = app.emit_to(crate::app_layer::LABEL, STEP_EVENT, event);
}

/// The setup's way out of a step: "cancelled" (no step event) after Cancel, else the step failed, said on screen
/// and why in Copy details.
fn ended(app: &AppHandle, name: &'static str, why: String) -> String {
    if cancelled(app) {
        return "cancelled".into();
    }
    hear(app, &why);
    note(app, why);
    step(app, name, "failed");
    name.to_string()
}

fn go_on(app: &AppHandle) -> Result<(), String> {
    if cancelled(app) {
        Err("cancelled".into())
    } else {
        Ok(())
    }
}

/// Makes the folder and the database, starts the server, makes the owner, makes this computer the agents'
/// computer, turns reach on when asked, then opens the main window there, signed in. Each step says when it starts
/// and ends; reach failing never stops the rest. Err: the step that failed, or "cancelled". Nothing of it is kept
/// (`local-server.json`, the mark's removal, Open at login) until every step is done: `set_up` undoes the rest.
fn install(app: &AppHandle, choice: &Choice) -> Result<(), String> {
    let server = app.state::<LocalServer>();
    let _busy = server.busy.lock().unwrap_or_else(|e| e.into_inner());
    let fail = |name: &'static str, why: String| ended(app, name, why);
    go_on(app)?;
    step(app, "database", "active");
    let folder = folder(app).ok_or_else(|| fail("database", "no home folder".into()))?;
    if installed(&folder) == Installed::Terminal {
        return Err(fail("database", "a server installed from the terminal uses this folder".into()));
    }
    let version = app.package_info().version.to_string();
    let bundle = bundle(app).ok_or_else(|| fail("database", "this build doesn't carry the server".into()))?;
    let bun = runner_binary().ok_or_else(|| fail("database", "the app's runner binary isn't there".into()))?;
    // Data another app left here (uninstalling it doesn't take the folder) may well open in this build: signing the
    // person in there would show them that app's workspaces as if they were this one's.
    if others(app, &folder) {
        let failed = fail("database", format!("{} holds another app's data", folder.0.display()));
        return Err(if failed == "cancelled" { failed } else { "otherApp".into() });
    }
    // A setup that never finished (a crash, a power cut) left its database: it goes first.
    discard_unowned(&folder);
    // A database another app (one built on agentes.chat) or another build migrated in this folder is never written
    // to: not even its settings. Asked with the app's own files, before anything here is copied or changed.
    if folder.db().is_dir() {
        let entry = bundle.join("server").join("native.js");
        let mut check = server_command(&bun, &entry, &folder, &["db", "check"]);
        let ran = crate::run_program(&mut check, ANSWER_WITHIN, &|| cancelled(app))
            .map_err(|e| fail("database", format!("db check: {e}")))?;
        if ran.code == Some(exit::MISMATCH) {
            let why = format!("{} holds a database another app or build migrated: {}", folder.0.display(), ran.err.trim());
            // "cancelled" when Cancel came meanwhile, as every step's failure.
            let failed = fail("database", why);
            return Err(if failed == "cancelled" { failed } else { "foreign".into() });
        }
        // Another app's server runs on this folder now: its settings aren't rewritten and it isn't stopped (the
        // start's `stop_leftover` would). The app's own server, or one it left running, goes on as before.
        if ran.code == Some(exit::LOCKED) {
            if let Some((pid, _)) = live_server(&folder.lock()).filter(|(_, line)| !line.contains(&*bun.to_string_lossy())) {
                return Err(fail("database", format!("another app's agentes-server (pid {pid}) uses {}", folder.0.display())));
            }
        }
    }
    let first = prepare(&folder, choice.usage, || new_port(app))
        .and_then(|_| take_folder(app, &folder, &bundle, &version))
        .map_err(|e| fail("database", format!("setting up {}: {e}", folder.0.display())))?;
    if first == Copied::First || !folder.db().is_dir() {
        if !folder.db().is_dir() {
            write_private(&folder.pending(), b"", true)
                .map_err(|e| fail("database", format!("the setup's mark: {e}")))?;
        }
        let launch = Launch { bun, folder: folder.clone(), version: version.clone() };
        let ran = launch
            .run(&["migrate"], ANSWER_WITHIN, &|| cancelled(app))
            .map_err(|e| fail("database", format!("migrate: {e}")))?;
        if ran.code != Some(0) {
            return Err(fail("database", format!("migrate ended with {:?} ({:?}): {}", ran.code, ran.cut, ran.err.trim())));
        }
    }
    // Only on this computer this time: its address is this computer's again before it starts.
    if choice.place == Place::Here && reached(app) {
        address_here(app, &folder).map_err(|e| fail("database", format!("address: {e}")))?;
    }
    go_on(app)?;
    step(app, "database", "done");

    {
        let mut inner = state(app);
        inner.here.run = true;
        inner.here.hold = None;
        inner.failed = 0;
        inner.back_to = None;
        inner.on_purpose = false;
    }
    let (port, token) = start_with_owner(app, &folder, choice, &fail)?;
    go_on(app)?;
    step(app, "account", "done");
    // The window is in at once, at the loopback address, before this computer's part and Tailscale are ready (ADR
    // 0265 §3, §5): signed in as the owner, or else on the sign-in page, whose "Continue on this computer" signs the
    // owner in. A setup that doesn't finish takes it out of the list again (`set_up`).
    open_window_here(app, port, token);

    step(app, "computer", "active");
    crate::host_sync::sync_now(app, &[]).map_err(|why| fail("computer", why))?;
    go_on(app)?;
    step(app, "computer", "done");

    if choice.place == Place::Everywhere {
        // The way the person chose (ADR 0265 §4): Tailscale's share and HTTPS's approval, which waits on the person
        // with no time limit until it is done, Cancel or quitting; or checking their own address, now that the server
        // answers. Reach not done is a warning, never the setup's failure: the server runs here, and Settings turns
        // reach on later.
        step(app, "reach", "active");
        let reach = reach_on(app, choice.way.clone());
        go_on(app)?;
        match reach {
            Ok(_) => step(app, "reach", "done"),
            Err(reason) => say_step(app, StepEvent { step: "reach", state: "warn", reason: Some(reason) }),
        }
    }

    // Every step is done: it is kept, and nothing from here on undoes it. Open at login with it (ADR 0265 §7).
    let _ = fs::remove_file(folder.pending());
    let here = state(app).here.clone();
    save_here(app, &here);
    {
        use tauri_plugin_autostart::ManagerExt;
        let _ = app.autolaunch().enable();
    }
    emit_status(app);
    Ok(())
}

/// The main window on the server here at its loopback address, signed in with the owner's one-time `token`; when that
/// doesn't take, on its sign-in page there.
fn open_window_here(app: &AppHandle, port: u16, token: String) {
    let origin = loopback_url(port);
    if let Err(why) = open_signed_in(app, &origin, &token) {
        note(app, format!("the window at {origin}: {why}"));
        crate::servers::choose(app, &origin);
        if let Ok(page) = origin.parse::<Url>() {
            let _ = crate::main_window::show_url(app, page);
        }
    }
}

/// The setup's start and account steps: the server answers as the app's own child, then its owner exists (kept
/// in memory until the setup is done). Its port, and a one-time sign-in for the owner.
fn start_with_owner(
    app: &AppHandle,
    folder: &Folder,
    choice: &Choice,
    fail: &dyn Fn(&'static str, String) -> String,
) -> Result<(u16, String), String> {
    step(app, "start", "active");
    if state(app).pid.is_none() {
        stop_leftover(app, folder);
        spawn(app, Phase::Starting).map_err(|e| fail("start", format!("start: {e}")))?;
    }
    if wait_running(app) != Phase::Running {
        return Err(fail("start", "it didn't answer".into()));
    }
    go_on(app)?;
    step(app, "start", "done");

    step(app, "account", "active");
    let port = port_of(folder).ok_or_else(|| fail("account", "no PORT in .env".into()))?;
    let who = choice.name.as_deref().zip(choice.email.as_deref());
    let token = owner_sign_in(folder, port, who)
        .map_err(|(status, _)| fail("account", format!("the owner's account: the server answered {status}")))?;
    state(app).here.owner = true;
    Ok((port, token))
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReachStage<'a> {
    /// `checking` (the person's own address leads here), `sharing` (Tailscale), `approve` (HTTPS to allow at `url`),
    /// `restarting` (at its new address for people, behind the window), `done` (its address for people at `url`).
    stage: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<&'a str>,
}

fn reach_stage(app: &AppHandle, stage: &'static str, url: Option<&str>) {
    let event = ReachStage { stage, url };
    crate::emit_to_views(app, &[crate::app_layer::LABEL, "popover"], REACH_EVENT, &event);
}

/// Reach on (ADR 0265 §3–§5), the way given, else the one saved, else Tailscale: its address for people, or why it
/// didn't work. The window stays on the loopback address, signed in, through all of it. Switching ways stops
/// Tailscale's share when it was the way before. Each stage is said as it starts (`REACH_EVENT`).
fn reach_on(app: &AppHandle, way: Option<Way>) -> Result<String, crate::tailscale::ServeError> {
    use crate::address::{AddressFail, AddressProblem};
    let way = match way {
        Some(way) => way.clean().ok_or(AddressFail::new(AddressProblem::NotHttps))?,
        None => self::way(app).unwrap_or(Way::Tailscale),
    };
    match way {
        Way::Tailscale => reach_by_tailscale(app),
        Way::Address { url } => reach_by_address(app, &url),
    }
}

/// Through Tailscale: it shares the server with HTTPS (its admin page allows it), then `PUBLIC_URL` becomes that
/// address, written only now, and the server starts again there. Waiting for the approval has no time limit: "Stop
/// waiting", Cancel and quitting end it. Tailscale's page for allowing HTTPS is said as soon as it names it.
fn reach_by_tailscale(app: &AppHandle) -> Result<String, crate::tailscale::ServeError> {
    use crate::tailscale::ServeError;
    let folder = folder(app).ok_or(ServeError::Serve)?;
    let port = port_of(&folder).ok_or(ServeError::Serve)?;
    let server = app.state::<LocalServer>();
    server.reach_stop.store(false, SeqCst);
    // "Stop waiting", or Cancel and quitting while it is set up.
    let stopped = || server.reach_stop.load(SeqCst) || cancelled(app);
    reach_stage(app, "sharing", None);
    let mut asks = |url: &str| {
        state(app).https_url = Some(url.to_string());
        emit_status(app);
        reach_stage(app, "approve", Some(url));
    };
    let url = crate::tailscale::serve(port, None, &mut asks, &stopped).inspect_err(|reason| {
        if let ServeError::Https { url } = reason {
            state(app).https_url.clone_from(url);
        }
    })?;
    let old = public_url(app);
    let pid = {
        let mut inner = state(app);
        inner.served = true;
        inner.reach_down = false;
        inner.address_misses = 0;
        inner.https_url = None;
        inner.pid
    };
    set_way(app, Some(Way::Tailscale));
    // Already its address (reach was on before): the server has it, no restart.
    if old.as_deref() == Some(url.as_str()) {
        if let Some(pid) = pid {
            keep_awake(app, pid);
        }
        reach_stage(app, "done", Some(&url));
        return Ok(url);
    }
    reach_stage(app, "restarting", None);
    move_address(app, &folder, old.as_deref(), &url, true).map_err(|_| ServeError::Start)?;
    reach_stage(app, "done", Some(&url));
    Ok(url)
}

/// Through the person's own address (`typed`): it is checked to lead to this very server (`address::check`), then
/// `PUBLIC_URL` becomes it and the server starts again there, and it is checked again (the server's id changed with
/// the restart). Tailscale's share, when it was the way before, stops once the address passed its first check. A first
/// check that fails changes nothing; one after the restart puts `PUBLIC_URL` back to this computer's own address.
fn reach_by_address(app: &AppHandle, typed: &str) -> Result<String, crate::tailscale::ServeError> {
    use crate::tailscale::ServeError;
    let folder = folder(app).ok_or(ServeError::Serve)?;
    let port = port_of(&folder).ok_or(ServeError::Serve)?;
    let local = loopback_url(port);
    if !is_running(app) {
        return Err(ServeError::Start);
    }
    reach_stage(app, "checking", None);
    let url = crate::address::check(typed, &local)?;
    if cancelled(app) {
        return Err(ServeError::Stopped);
    }
    let old = public_url(app);
    if by_tailscale(app) && reached(app) {
        if let Some(shared) = people_url(app) {
            crate::tailscale::unserve(&shared);
        }
    }
    {
        let mut inner = state(app);
        inner.served = false;
        inner.https_url = None;
    }
    // The way is the address from here on, so the start behind the window never asks Tailscale to share it again
    // (`ensure_served`); a failure puts the one before back, with reach off.
    let before = state(app).here.way.clone();
    set_way(app, Some(Way::Address { url: url.clone() }));
    let back = |why: ServeError| {
        let _ = loopback_again(app, &folder);
        set_way(app, before.clone());
        let _ = restart(app);
        why
    };
    if old.as_deref() != Some(url.as_str()) {
        reach_stage(app, "restarting", None);
        if move_address(app, &folder, None, &url, false).is_err() {
            return Err(back(ServeError::Start));
        }
        reach_stage(app, "checking", None);
        if let Err(fail) = crate::address::check(&url, &local) {
            note(app, format!("{url} didn't lead here after the restart: {:?}", fail.why));
            return Err(back(fail.into()));
        }
    }
    let pid = {
        let mut inner = state(app);
        inner.served = true;
        inner.reach_down = false;
        inner.address_misses = 0;
        inner.pid
    };
    if let Some(pid) = pid {
        keep_awake(app, pid);
    }
    reach_stage(app, "done", Some(&url));
    Ok(url)
}

/// Its address for people moves from `old` to `new` (`PUBLIC_URL`) and it starts again with it. The window stays on
/// the loopback address (ADR 0265 §5). When it doesn't answer again, back to `old`, and with Tailscale (`tailscale`)
/// its share at `new` stops when `old` was this computer's own, so the switch never says on while nobody reaches it.
fn move_address(app: &AppHandle, folder: &Folder, old: Option<&str>, new: &str, tailscale: bool) -> Result<(), ()> {
    write_env(folder, &[("PUBLIC_URL", new.to_string())]).map_err(|_| ())?;
    if restart(app).is_ok() {
        return Ok(());
    }
    if let Some(old) = old {
        let _ = write_env(folder, &[("PUBLIC_URL", old.to_string())]);
        if tailscale && crate::servers::is_loopback(old) {
            crate::tailscale::unserve(new);
            state(app).served = false;
        }
        let _ = restart(app);
    }
    Err(())
}

/// Its address for people back to this computer's loopback one, and Tailscale stops sharing it when it was the way;
/// the server reads it at start. The window, on the loopback address already, stays. The way stays saved, for turning
/// reach on again.
fn address_here(app: &AppHandle, folder: &Folder) -> Result<String, String> {
    if by_tailscale(app) {
        if let Some(old) = people_url(app) {
            crate::tailscale::unserve(&old);
        }
    }
    loopback_again(app, folder)
}

/// `PUBLIC_URL` back to this computer's loopback address, asking nothing of Tailscale (the person's own address that
/// didn't lead here, whatever the way saved says).
fn loopback_again(app: &AppHandle, folder: &Folder) -> Result<String, String> {
    let port = port_of(folder).ok_or("no port")?;
    let local = loopback_url(port);
    {
        let mut inner = state(app);
        inner.served = false;
        inner.reach_down = false;
        inner.address_misses = 0;
        inner.https_url = None;
    }
    let_sleep(app);
    write_env(folder, &[("PUBLIC_URL", local.clone())]).map_err(|e| e.to_string())?;
    Ok(local)
}

fn reach_off(app: &AppHandle) -> Result<String, String> {
    let folder = folder(app).ok_or("no folder")?;
    let local = address_here(app, &folder)?;
    reach_stage(app, "restarting", None);
    restart(app)?;
    Ok(local)
}

/// "Back up now": the server stops for a moment while its database, files and settings are copied into
/// `backups/agentes-<date>.tar.gz` (the two newest stay), then starts again.
fn backup(app: &AppHandle) -> Result<String, String> {
    let folder = folder(app).ok_or("no folder")?;
    let was_running = state(app).pid.is_some();
    make_private_dir(&folder.backups()).map_err(|e| e.to_string())?;
    let name = format!("agentes-{}.tar.gz", local_stamp().unwrap_or_else(stamp));
    let out = folder.backups().join(&name);
    if was_running {
        stop(app, false);
    }
    let parts: Vec<&str> = ["db", "files", ".env"].into_iter().filter(|p| folder.0.join(p).exists()).collect();
    // Windows 10 and later carry `tar` too.
    // Under a temporary name until it's whole: a quit in the middle (the night's update) never leaves a cut file
    // that lists as the newest backup.
    let tmp = folder.backups().join(format!("{name}.tmp"));
    let tar = crate::no_console(&mut Command::new("tar")).arg("-czf").arg(&tmp).arg("-C").arg(&folder.0).args(&parts).status();
    let tar = tar.and_then(|s| if s.success() { fs::rename(&tmp, &out).map(|()| s) } else { Ok(s) });
    if !tar.as_ref().is_ok_and(|s| s.success()) {
        let _ = fs::remove_file(&tmp);
    }
    if was_running {
        fresh_start(app);
        let _ = spawn(app, Phase::Starting);
    }
    match tar {
        Ok(s) if s.success() => {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = fs::set_permissions(&out, fs::Permissions::from_mode(0o600));
            }
            prune(&folder.backups(), "agentes-", KEEP_BACKUPS, &[]);
            let copied = copy_out(app, &out);
            state(app).backup_problem = (!copied).then_some("copy");
            emit_status(app);
            Ok(out.to_string_lossy().into_owned())
        }
        _ => {
            state(app).backup_problem = Some("backup");
            emit_status(app);
            Err("the copy didn't finish".into())
        }
    }
}

/// Backups kept, here and in the "Copy to" folder.
const KEEP_BACKUPS: usize = 2;
/// The nightly backup's hour, local time.
const NIGHTLY_HOUR: &str = "030000";

/// Now on this computer's clock as `YYYY-MM-DD-HHMMSS` (backups' names), read from the system's time zone without
/// starting a program (the nightly check asks every minute). None only when the clock can't be read; the nightly
/// backup never runs without it.
fn local_stamp() -> Option<String> {
    #[cfg(unix)]
    let (year, month, day, hour, minute, second) = {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_secs() as libc::time_t;
        // SAFETY: `localtime_r` fills `tm` from `now`; both live on this stack frame for the call.
        let mut tm: libc::tm = unsafe { std::mem::zeroed() };
        if unsafe { libc::localtime_r(&now, &mut tm) }.is_null() {
            return None;
        }
        (tm.tm_year + 1900, tm.tm_mon + 1, tm.tm_mday, tm.tm_hour, tm.tm_min, tm.tm_sec)
    };
    #[cfg(windows)]
    let (year, month, day, hour, minute, second) = {
        // SAFETY: `GetLocalTime` takes nothing and returns the local time by value.
        let t = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
        (t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond)
    };
    Some(format!("{year:04}-{month:02}-{day:02}-{hour:02}{minute:02}{second:02}"))
}

/// The backups `backup` wrote in `dir` (`agentes-*.tar.gz`), newest first. Only those: the "Copy to" folder is the
/// person's own and may hold anything else.
fn backup_files(dir: &Path) -> Vec<(SystemTime, PathBuf)> {
    let Ok(entries) = fs::read_dir(dir) else { return Vec::new() };
    let mut files: Vec<(SystemTime, PathBuf)> = entries
        .flatten()
        .filter(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            name.starts_with("agentes-") && name.ends_with(".tar.gz") && e.path().is_file()
        })
        .map(|e| (e.metadata().and_then(|m| m.modified()).unwrap_or(UNIX_EPOCH), e.path()))
        .collect();
    files.sort_by(|a, b| b.0.cmp(&a.0));
    files
}

/// The new backup copied to the "Copy to" folder too (under a temporary name until it's whole), where the two
/// newest stay. False when it didn't get there; true with no such folder.
fn copy_out(app: &AppHandle, file: &Path) -> bool {
    let Some(dir) = state(app).here.backup_copy.clone().map(PathBuf::from) else { return true };
    let Some(name) = file.file_name() else { return false };
    let tmp = dir.join(format!("{}.tmp", name.to_string_lossy()));
    let copied = dir.is_dir() && fs::copy(file, &tmp).is_ok() && fs::rename(&tmp, dir.join(name)).is_ok();
    if !copied {
        let _ = fs::remove_file(&tmp);
        note(app, format!("backup: it didn't reach {}", dir.display()));
        return false;
    }
    for (_, old) in backup_files(&dir).into_iter().skip(KEEP_BACKUPS) {
        let _ = fs::remove_file(old);
    }
    true
}

/// Whether the nightly backup is due at `now` (both `YYYY-MM-DD-HHMMSS`, local time): past 3:00 and no backup since
/// 3:00 today, and not tried yet tonight. A computer that slept or was off at 3:00 backs up when it's back.
pub fn nightly_due(now: &str, last: Option<&str>, tried: Option<&str>) -> bool {
    let (Some(today), Some(time)) = (now.get(..10), now.get(11..)) else { return false };
    let since = format!("{today}-{NIGHTLY_HOUR}");
    time >= NIGHTLY_HOUR && tried != Some(today) && last.map_or(true, |l| l < since.as_str())
}

/// Once a minute while the app is open: the nightly backup when it's due, the switch is on and the server runs
/// here. A minute's sleep that lasted a night (the computer slept) is caught up at the next check.
pub fn nightly(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(60));
        let wanted = {
            let inner = state(&app);
            inner.here.nightly.unwrap_or(true) && inner.setting_up.is_none() && inner.phase != Some(Phase::Foreign)
        };
        if !wanted || !runs(&app) {
            continue;
        }
        let Some(now) = local_stamp() else { continue };
        let Some(folder) = folder(&app) else { continue };
        let last = backup_files(&folder.backups())
            .first()
            .and_then(|(_, p)| p.file_name().map(|n| n.to_string_lossy().into_owned()))
            .and_then(|n| n.strip_prefix("agentes-").and_then(|n| n.strip_suffix(".tar.gz")).map(str::to_string));
        let tried = state(&app).nightly_tried.clone();
        if !nightly_due(&now, last.as_deref(), tried.as_deref()) {
            continue;
        }
        // Not under another long operation (a restart, reach, a backup by hand): the next minute then.
        let server = app.state::<LocalServer>();
        let Ok(_busy) = server.busy.try_lock() else { continue };
        state(&app).nightly_tried = now.get(..10).map(str::to_string);
        match backup(&app) {
            Ok(_) => note(&app, format!("nightly backup: done {now}")),
            Err(err) => note(&app, format!("nightly backup: {err}")),
        }
    });
}

/// "Restore": the server goes back to one of its backups in `backups/`. It stops, what the folder holds now moves
/// aside to `backups/before-restore-<time>` (never deleted), the backup takes its place and it starts again. A
/// backup that doesn't start puts the folder back as it was. Its address and port stay this computer's.
fn restore(app: &AppHandle, file: &str) -> Result<(), String> {
    let folder = folder(app).ok_or("no folder")?;
    if others(app, &folder) {
        return Err("another app's data".into());
    }
    let file = PathBuf::from(file);
    if !backup_files(&folder.backups()).iter().any(|(_, p)| *p == file) {
        return Err("not one of its backups".into());
    }
    let at = stamp();
    let unpacked = folder.backups().join(format!("restore-{at}.tmp"));
    make_private_dir(&unpacked).map_err(|e| e.to_string())?;
    let tar = crate::no_console(&mut Command::new("tar")).arg("-xzf").arg(&file).arg("-C").arg(&unpacked).status();
    if !tar.is_ok_and(|s| s.success()) || !unpacked.join("db").is_dir() {
        let _ = fs::remove_dir_all(&unpacked);
        return Err("unreadable".into());
    }
    let env_now = read_env(&folder);
    let kept: Vec<(&str, String)> =
        ["PORT", "PUBLIC_URL"].into_iter().filter_map(|k| env_get(&env_now, k).map(|v| (k, v))).collect();
    let aside = folder.backups().join(format!("before-restore-{at}"));
    let had: Vec<&str> = DATA_PARTS.into_iter().filter(|p| folder.0.join(p).exists()).collect();
    let started = |app: &AppHandle| {
        fresh_start(app);
        spawn(app, Phase::Starting).is_ok() && wait_running(app) == Phase::Running
    };
    stop(app, false);
    let swapped = make_private_dir(&aside)
        .and_then(|()| move_parts(&folder.0, &aside))
        .and_then(|()| move_parts(&unpacked, &folder.0))
        .and_then(|()| write_env(&folder, &kept));
    if swapped.is_ok() && started(app) {
        let _ = fs::remove_dir_all(&unpacked);
        return Ok(());
    }
    note(app, format!("restore: it didn't start ({swapped:?}), putting back what was there"));
    stop(app, false);
    let failed = folder.backups().join(format!("failed-restore-{at}"));
    let back = make_private_dir(&failed).and_then(|()| put_back(&folder.0, &aside, &failed, &had));
    let _ = fs::remove_dir_all(&unpacked);
    if back.is_err() {
        note(app, format!("restore: putting it back failed, the old data is in {}", aside.display()));
    }
    let _ = started(app);
    Err("start".into())
}

/// The folder's data, as a backup holds it: database, files, settings.
const DATA_PARTS: [&str; 3] = ["db", "files", ".env"];

/// Moves the folder's data from `from` to `to`, each part only when `from` has it, never over one `to` has.
fn move_parts(from: &Path, to: &Path) -> io::Result<()> {
    for part in DATA_PARTS {
        if !from.join(part).exists() {
            continue;
        }
        if to.join(part).exists() {
            return Err(io::Error::new(io::ErrorKind::AlreadyExists, part));
        }
        fs::rename(from.join(part), to.join(part))?;
    }
    Ok(())
}

/// After a restore that didn't start: what the backup brought goes to `failed`, and what was set aside comes back.
/// A part the folder `had` that never moved aside stays where it is.
fn put_back(folder: &Path, aside: &Path, failed: &Path, had: &[&str]) -> io::Result<()> {
    for part in DATA_PARTS {
        let set_aside = aside.join(part).exists();
        if folder.join(part).exists() && (set_aside || !had.contains(&part)) {
            fs::rename(folder.join(part), failed.join(part))?;
        }
        if set_aside {
            fs::rename(aside.join(part), folder.join(part))?;
        }
    }
    Ok(())
}

/// What "Copy details" copies: versions and state, what the server and the setup said, the end of its log. No
/// secret.
fn diagnostics(app: &AppHandle) -> String {
    let status = status(app, false);
    let lines = state(app).lines.iter().cloned().collect::<Vec<_>>().join("\n");
    let log = folder(app)
        .and_then(|f| fs::read(f.log()).ok())
        .map(|bytes| {
            let tail = &bytes[bytes.len().saturating_sub(16 * 1024)..];
            String::from_utf8_lossy(tail).into_owned()
        })
        .unwrap_or_default();
    // The way people reach it (ADR 0265 §4), and the Tailscale installed here.
    let way = match &status.way {
        Some(Way::Tailscale) => "Tailscale",
        Some(Way::Address { .. }) => "their own address",
        None => "none",
    };
    let tailscale = match crate::tailscale::tailnet() {
        crate::tailscale::Tailnet::Missing => "missing",
        crate::tailscale::Tailnet::Off { .. } => "off",
        crate::tailscale::Tailnet::On { .. } => "on",
    };
    let app_store = if crate::tailscale::mac_app_store() { " (App Store)" } else { "" };
    format!(
        "agentes.chat app {} ({} {})\nserver here: {:?}, installed package version {}, internal server version {}, at {}, reach {} ({}, by {}), Tailscale {}{}, usage statistics {}\n\n{}\n\n{}",
        app.package_info().version,
        std::env::consts::OS,
        std::env::consts::ARCH,
        status.phase,
        status.installed_version.as_deref().unwrap_or("unknown"),
        status.server_version.as_deref().unwrap_or("unknown"),
        status.public_url.unwrap_or_default(),
        if status.reach { "on" } else { "off" },
        status.reach_health,
        way,
        tailscale,
        app_store,
        if status.usage { "on" } else { "off" },
        lines,
        log
    )
}

// ───────────────────────────── erase and start over ─────────────────────────────

/// Why "Erase and start over" can't run now: only on the folder the app made (a terminal install's is the person's
/// own), never while a setup may be making that folder's database, and never while a start or an update copies or
/// moves files in it with no server to stop yet (`moving`).
pub fn erase_refusal(installed: Installed, setting_up: bool, moving: bool) -> Option<&'static str> {
    if setting_up {
        Some("setting up")
    } else if moving {
        Some("starting")
    } else if installed != Installed::App {
        Some("not set up here")
    } else {
        None
    }
}

/// A start, an update or the exit watcher may be copying or moving its files with no server process to stop: a start
/// before its child exists (`launching`), an update's database move, or a restart's wait and its go-back to the
/// previous version's database.
pub fn files_moving(launching: bool, pid: Option<u32>, phase: Option<Phase>) -> bool {
    launching || (pid.is_none() && matches!(phase, Some(Phase::Updating | Phase::Restarting)))
}

/// Where an erased folder goes: a visible folder in `home` named with the day (`YYYY-MM-DD`), with a number after it
/// when that name is `taken`. None once 99 of them are there.
pub fn erased_folder(home: &Path, date: &str, taken: impl Fn(&Path) -> bool) -> Option<PathBuf> {
    (1..100)
        .map(|n| match n {
            1 => home.join(format!("agentes.chat erased {date}")),
            n => home.join(format!("agentes.chat erased {date} {n}")),
        })
        .find(|p| !taken(p))
}

/// Something is at `path`, a link that leads nowhere included.
fn taken(path: &Path) -> bool {
    path.symlink_metadata().is_ok()
}

/// Today on this computer's clock, `YYYY-MM-DD`.
fn today() -> String {
    local_stamp().and_then(|s| s.get(..10).map(str::to_string)).unwrap_or_else(stamp)
}

/// The data folder moves whole to `erased_folder`'s place in `home`: a rename, so nothing is copied or deleted.
fn move_away(folder: &Path, home: &Path, date: &str) -> io::Result<PathBuf> {
    let to = erased_folder(home, date, taken).ok_or_else(|| io::Error::new(io::ErrorKind::AlreadyExists, "no free name"))?;
    fs::rename(folder, &to)?;
    Ok(to)
}

/// The erase's order: it stops, its folder moves away, and only once the folder moved does anything else go. A folder
/// that didn't move leaves it stopped with its data where it was.
fn erase_in_order<E>(
    stop: impl FnOnce(),
    move_folder: impl FnOnce() -> Result<PathBuf, E>,
    clean_up: impl FnOnce(),
) -> Result<PathBuf, E> {
    stop();
    let to = move_folder()?;
    clean_up();
    Ok(to)
}

/// Clears `erasing` when the erase ends, a panic included: left set, it would refuse every start until the app quits.
struct Erasing<'a>(&'a AtomicBool);

impl Drop for Erasing<'_> {
    fn drop(&mut self) {
        self.0.store(false, SeqCst);
    }
}

/// The server here's addresses in the list: its public one and its loopback one (read from its folder's `.env`).
fn addresses(app: &AppHandle) -> Vec<String> {
    let mut all: Vec<String> = public_url(app).into_iter().chain(folder(app).and_then(|f| port_of(&f)).map(loopback_url)).collect();
    all.dedup();
    all
}

/// The addresses of a folder the app no longer runs leave the list: nothing answers there, so a setup left halfway
/// would open the window on a refused page at the next start instead of on the first run. A window that was on one of
/// them loads the server open now, under whatever screen of the app's is over it.
fn leave_addresses(app: &AppHandle, addresses: &[String]) {
    let before = crate::servers::current(app);
    for origin in addresses {
        crate::servers::remove(app, origin);
    }
    crate::workspaces::trigger(app);
    let now = crate::servers::current(app);
    if let (true, Some(url), Some(page)) = (now != before, now, app.get_webview(crate::main_window::LABEL)) {
        let _ = page.navigate(url);
    }
}

/// The server here's addresses leave the list, and the main window goes to the server open now, or hides when none is
/// left.
fn leave_list(app: &AppHandle, addresses: &[String]) {
    for origin in addresses {
        crate::servers::remove(app, origin);
    }
    // Its workspaces leave the window's list now, not at the next minute's read.
    crate::workspaces::trigger(app);
    match crate::servers::current(app) {
        Some(url) => {
            let _ = crate::main_window::show_url(app, url);
        }
        None => {
            if let Some(window) = app.get_window(crate::main_window::LABEL) {
                let _ = window.hide();
            }
        }
    }
}

/// "Erase and start over": it stops, its folder moves whole to a dated one in the home folder (kept, so its data can
/// still be brought back), then what the app kept about it goes: its host homes, its addresses in the list and the
/// main window's cookies there, and `local-server.json`. The welcome window then opens on a new setup. Ok: where its
/// data went. Err: why it didn't run (`erase_refusal`), or why the folder didn't move: `held` (another server holds
/// its lock), `running` (it started again meanwhile), `move` (the rename failed). Called with `erasing` set, so
/// nothing starts it meanwhile.
fn erase(app: &AppHandle) -> Result<String, String> {
    let folder = folder(app).ok_or("no folder")?;
    let home = folder.0.parent().ok_or("no home folder")?.to_path_buf();
    let (moving, was_run) = {
        let inner = state(app);
        (files_moving(inner.launching, inner.pid, inner.phase), inner.here.run)
    };
    if let Some(why) = erase_refusal(installed(&folder), setting_up(app), moving) {
        return Err(why.into());
    }
    // Read while the folder is there: they live in its `.env`.
    let addresses = addresses(app);
    let local = port_of(&folder).map(loopback_url);
    let result = erase_in_order(
        // Not forgotten yet: until the folder moved, it is still the server here that stopped.
        || {
            stop_by_hand(app, false);
            stop_leftover(app, &folder);
        },
        || {
            let idle = {
                let inner = state(app);
                inner.pid.is_none() && !inner.launching
            };
            if !idle {
                return Err(("running", "it started again".to_string()));
            }
            if let Err(err) = not_held(&folder) {
                return Err(("held", err.to_string()));
            }
            move_away(&folder.0, &home, &today()).map_err(|err| ("move", err.to_string()))
        },
        || {
            let runners = app.state::<crate::runners::Runners>();
            for (id, dir) in local.as_deref().map(|s| crate::runners::host_homes(app, s)).unwrap_or_default() {
                let _ = runners.remove(app, &id);
                // Gone from the runners' list once the server stopped, so `remove` alone leaves it on disk.
                let _ = fs::remove_dir_all(dir);
            }
            // At its loopback address only the sign-in named after its port goes (`drop_cookies`): the old session
            // would otherwise meet a new server there.
            for origin in &addresses {
                crate::servers::drop_cookies(app, origin);
            }
            leave_list(app, &addresses);
            {
                let mut inner = state(app);
                // A folder chosen away from another app's database stays the one: the next setup makes it again.
                inner.here = HereFile { dir: inner.here.dir.take(), ..HereFile::default() };
                inner.phase = None;
                inner.failed = 0;
                inner.back_to = None;
                inner.update_from = None;
                inner.https_url = None;
                inner.reach_down = false;
                inner.address_misses = 0;
                inner.backup_problem = None;
            }
            let here = state(app).here.clone();
            save_here(app, &here);
        },
    );
    match result {
        Ok(to) => {
            let to = to.to_string_lossy().into_owned();
            state(app).erased = Some(to.clone());
            emit_status(app);
            let route = crate::app_layer::Route::first_run(Some(crate::app_layer::FirstRunMode::Owner));
            let _ = crate::app_layer::show(app, route);
            Ok(to)
        }
        Err((why, cause)) => {
            note(app, format!("erase: the folder didn't move ({cause}), it stays in {}", folder.0.display()));
            if was_run && why != "running" {
                // As after Stop: stopped until Start, and a page of it on screen offers Start.
                set_hold(app, Some(Hold { until: None }));
                crate::cover::over_server_here(app);
            } else {
                emit_status(app);
            }
            Err(why.to_string())
        }
    }
}

// ───────────────────────────── commands ─────────────────────────────

pub(crate) fn app_window(webview: &tauri::Webview, allowed: &[&str]) -> Result<(), String> {
    if allowed.contains(&webview.label()) {
        Ok(())
    } else {
        Err("only the app's own windows ask this".into())
    }
}

/// The app layer (ADR 0265), the popover and the main window's cover.
const ANY: &[&str] = &["main-app", "popover", "main-cover"];

/// Async, as every command here that reads files or runs a program: a sync command runs on the main thread, and every
/// window stands still while it waits (`status` reads the folder, and for the first run asks the system for the
/// person's name).
#[tauri::command]
pub async fn local_server_status(app: AppHandle, webview: tauri::Webview) -> Result<Status, String> {
    app_window(&webview, ANY)?;
    let welcome = webview.label() == crate::app_layer::LABEL && crate::app_layer::first_run_on_screen(&app);
    tauri::async_runtime::spawn_blocking(move || status(&app, welcome)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn local_server_install(app: AppHandle, webview: tauri::Webview, choice: Choice) -> Result<(), String> {
    app_window(&webview, &["main-app"])?;
    let check = |s: &Option<String>, max: usize| s.as_ref().map_or(true, |v| !v.trim().is_empty() && v.chars().count() <= max);
    if !check(&choice.name, 100) || !check(&choice.email, 254) || choice.name.is_some() != choice.email.is_some() {
        return Err("bad name or email".into());
    }
    let app2 = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || set_up(&app2, &choice))
        .await
        .map_err(|e| e.to_string())?;
    emit_status(&app);
    result
}

/// `install`, and when it doesn't finish (Cancel, a failure, quitting) the computer as it was before Start: what
/// it started stops, Tailscale shares nothing it didn't, the database it made goes, and an address it put in the
/// app's list leaves it. Its window closed meanwhile (hidden): a notification when it failed, and opening the app
/// brings the window back on that step; else the window goes (`open_app` brings back any hidden one).
fn set_up(app: &AppHandle, choice: &Choice) -> Result<(), String> {
    if crate::processor::too_old() {
        return Err(crate::processor::OLD_PROCESSOR.into());
    }
    let (was_run, reach_before) = (state(app).here.run, reached(app));
    let way_before = state(app).here.way.clone();
    let listed = crate::servers::get(app).servers;
    let folder = folder(app).ok_or("no home folder")?;
    app.state::<LocalServer>().cancel.store(false, SeqCst);
    state(app).setting_up = Some(Instant::now());
    let result = install(app, choice).map_err(|why| {
        let old = why != "cancelled" && crate::processor::too_old();
        if old { crate::processor::OLD_PROCESSOR.into() } else { why }
    });
    if result.is_err() {
        // Another app's unfinished setup isn't this one's to undo.
        let pending = folder.pending().is_file() && !others(app, &folder);
        if pending {
            // Its owner lived in that database.
            state(app).here.owner = false;
        }
        if !was_run {
            // Stops it, unshares it and pauses its homes; `local-server.json` says it doesn't run here.
            stop_by_hand(app, true);
        }
        if !reach_before && reached(app) {
            let _ = address_here(app, &folder);
        }
        // The way this setup chose isn't kept either (Stop above saved the record with it).
        let here = {
            let mut inner = state(app);
            inner.here.way = way_before;
            inner.here.clone()
        };
        if !was_run {
            save_here(app, &here);
        }
        if pending {
            discard_unowned(&folder);
        }
        if !was_run {
            unlist(app, &listed);
        }
    }
    // Its screen closed meanwhile (the main window hidden, or the first run no longer in it): a failure is said with a
    // notification, and opening the app brings the first run back on that step.
    let window_shown = app.get_window(crate::main_window::LABEL).is_some_and(|w| w.is_visible().unwrap_or(false));
    if !window_shown || !crate::app_layer::first_run_on_screen(app) {
        if matches!(&result, Err(why) if why != "cancelled") {
            notify(app, "setupFailed", "setupFailedBody", None);
        }
    }
    state(app).setting_up = None;
    app.state::<LocalServer>().cancel.store(false, SeqCst);
    result
}

/// A setup that didn't finish opened the window at the server here's loopback address (`open_window_here`): that
/// address leaves the list again unless it was there before (`listed`), and a window on it goes to the server open
/// now, or to a blank page under the first run, which stays on screen with what went wrong.
fn unlist(app: &AppHandle, listed: &[String]) {
    let Some(local) = folder(app).and_then(|f| port_of(&f)).map(loopback_url) else { return };
    if listed.contains(&local) || !crate::servers::get(app).servers.contains(&local) {
        return;
    }
    crate::servers::remove(app, &local);
    crate::workspaces::trigger(app);
    let Some(page) = app.get_webview(crate::main_window::LABEL) else { return };
    if !page.url().is_ok_and(|u| u.origin().ascii_serialization() == local) {
        return;
    }
    match crate::servers::current(app) {
        Some(next) => {
            let _ = crate::main_window::show_url(app, next);
        }
        None => {
            if let Ok(blank) = "about:blank".parse::<Url>() {
                let _ = page.navigate(blank);
            }
        }
    }
}

/// Cancel while it is set up (Esc too): every wait of the setup ends, and `set_up` undoes it.
#[tauri::command]
pub fn local_server_cancel(app: AppHandle, webview: tauri::Webview) -> Result<(), String> {
    app_window(&webview, &["main-app"])?;
    if setting_up(&app) {
        app.state::<LocalServer>().cancel.store(true, SeqCst);
    }
    Ok(())
}

#[tauri::command]
pub async fn local_server_start(app: AppHandle, webview: tauri::Webview) -> Result<(), String> {
    app_window(&webview, ANY)?;
    tauri::async_runtime::spawn_blocking(move || {
        if !folder(&app).is_some_and(|f| installed(&f) == Installed::App) {
            return Err("not set up here".to_string());
        }
        if erasing(&app) {
            return Err("erasing".into());
        }
        {
            let mut inner = state(&app);
            inner.here.run = true;
            // Start ends a stop the person asked to keep.
            inner.here.hold = None;
            inner.failed = 0;
            inner.back_to = None;
            let here = inner.here.clone();
            drop(inner);
            save_here(&app, &here);
        }
        start(&app);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Stop: `forget` stops running it here; otherwise it stays stopped until Start, or for `minutes` (an hour, from
/// the popover's choices) and then starts again by itself. Either way it no longer starts when the app opens again.
#[tauri::command]
pub async fn local_server_stop(
    app: AppHandle,
    webview: tauri::Webview,
    forget: bool,
    minutes: Option<u64>,
) -> Result<(), String> {
    app_window(&webview, &["popover", "main-app"])?;
    // The popover's Stop during a setup is its Cancel.
    if setting_up(&app) {
        app.state::<LocalServer>().cancel.store(true, SeqCst);
    }
    // At most a day: a longer stop is "until Start".
    let minutes = minutes.filter(|m| (1..=24 * 60).contains(m));
    tauri::async_runtime::spawn_blocking(move || {
        if forget {
            stop_by_hand(&app, true);
        } else {
            hold_stopped(&app, minutes);
        }
        if forget {
            leave_list(&app, &addresses(&app));
        }
    })
    .await
    .map_err(|e| e.to_string())
}

/// "Start with a new database" after another app's database was found in the data folder (`Phase::Foreign`): from now
/// on the app keeps its server in a folder of its own (`new_folder`), and the first run sets it up there. The other
/// folder isn't touched. Its new folder.
#[tauri::command]
pub async fn local_server_new_folder(app: AppHandle, webview: tauri::Webview) -> Result<String, String> {
    app_window(&webview, ANY)?;
    tauri::async_runtime::spawn_blocking(move || {
        let server = app.state::<LocalServer>();
        let _busy = server.busy.lock().unwrap_or_else(|e| e.into_inner());
        if setting_up(&app) {
            return Err("setting up".to_string());
        }
        let dir = new_folder(&app).ok_or("no app data folder")?;
        // Read while its folder is still the server here's: they live in its `.env`.
        let left = addresses(&app);
        // Nothing of the other folder's server runs here any more: no start, no Tailscale share, no homes.
        stop_by_hand(&app, true);
        server.keep.store(false, SeqCst);
        *server.dir.lock().unwrap_or_else(|e| e.into_inner()) = Some(dir.clone());
        let here = {
            let mut inner = state(&app);
            let way = inner.here.way.take();
            inner.here = HereFile { dir: Some(dir.to_string_lossy().into_owned()), way, ..HereFile::default() };
            inner.phase = None;
            inner.failed = 0;
            inner.back_to = None;
            inner.update_from = None;
            inner.here.clone()
        };
        save_here(&app, &here);
        note(&app, format!("a new data folder: {}", dir.display()));
        leave_addresses(&app, &left);
        emit_status(&app);
        Ok(dir.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// "Use this data" after another app's was found in the folder (`others`): the folder is this app's from here on. The
/// server starts on it now when the app runs it here; in a setup, the person's next try goes on with it.
#[tauri::command]
pub async fn local_server_keep_folder(app: AppHandle, webview: tauri::Webview) -> Result<(), String> {
    app_window(&webview, ANY)?;
    tauri::async_runtime::spawn_blocking(move || {
        if setting_up(&app) || erasing(&app) {
            return Err("busy".to_string());
        }
        if !folder(&app).is_some_and(|f| others(&app, &f)) {
            return Err("not another app's data".into());
        }
        app.state::<LocalServer>().keep.store(true, SeqCst);
        if runs(&app) {
            start(&app);
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// "Erase and start over": where its data went, or `move` when its folder couldn't move (it stays stopped, its data
/// where it was).
#[tauri::command]
pub async fn local_server_erase(app: AppHandle, webview: tauri::Webview) -> Result<String, String> {
    app_window(&webview, &["main-app"])?;
    tauri::async_runtime::spawn_blocking(move || {
        let server = app.state::<LocalServer>();
        let _busy = server.busy.lock().unwrap_or_else(|e| e.into_inner());
        server.erasing.store(true, SeqCst);
        let _erasing = Erasing(&server.erasing);
        erase(&app)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_server_restart(app: AppHandle, webview: tauri::Webview) -> Result<(), String> {
    app_window(&webview, &["popover", "main-app"])?;
    tauri::async_runtime::spawn_blocking(move || {
        let server = app.state::<LocalServer>();
        let _busy = server.busy.lock().unwrap_or_else(|e| e.into_inner());
        restart(&app)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Reach on or off: its address for people (`url`: Tailscale's or the person's own, or this computer's when turned
/// off), or the reason when it didn't turn on. On takes the way (ADR 0265 §4); without one, the way saved. The main
/// window stays on the loopback address, signed in (ADR 0265 §5); the server starts again behind it.
#[tauri::command]
pub async fn local_server_reach(
    app: AppHandle,
    webview: tauri::Webview,
    on: bool,
    way: Option<Way>,
) -> Result<Value, String> {
    app_window(&webview, &["main-app"])?;
    tauri::async_runtime::spawn_blocking(move || {
        let server = app.state::<LocalServer>();
        let _busy = server.busy.lock().unwrap_or_else(|e| e.into_inner());
        let result = if on {
            reach_on(&app, way).map_err(|reason| json!(reason))
        } else {
            // Turning it off asks nothing of Tailscale that can fail: what fails is the start at the address here.
            reach_off(&app).map_err(|_| json!(crate::tailscale::ServeError::Back))
        };
        emit_status(&app);
        Ok(match result {
            Ok(url) => json!({ "ok": true, "url": url }),
            Err(reason) => json!({ "ok": false, "problem": reason }),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The phone's QR code and another computer's code (ADR 0265 §3): a one-time sign-in for another device of the same
/// person, made with the window's own session at the loopback address (`POST /api/app/phone-sign-in`, as the phone
/// asks: no `Origin`, `X-Agentes-Client: mobile`), so it is tied to that session and its rate limit, and gone once it
/// signs out. `{ link, signIn, code, server, expiresIn }` (`phone_link_of`), with the address for people in the links.
/// Refused while Tailscale doesn't share it (`not_served`: no other device reaches it), and with `signed_out` when the
/// window isn't signed in there. The token lasts a few minutes: the screen asks again while its code is shown.
pub fn phone_link(app: &AppHandle) -> Result<Value, String> {
    if !is_running(app) {
        return Err("not_running".into());
    }
    let local = loopback(app).ok_or("not_running")?;
    if people_url(app).is_none() || !state(app).served {
        return Err("not_served".into());
    }
    let answer = crate::workspaces::session_request(app, &local, "POST", "/api/app/phone-sign-in", Some("{}"))?;
    match answer.status {
        200 | 201 => {}
        401 => return Err("signed_out".into()),
        409 => return Err("not_served".into()),
        429 => return Err("too_many".into()),
        status => return Err(format!("the server answered {status}")),
    }
    phone_link_of(&answer.body).ok_or_else(|| "not an answer".into())
}

/// What another device signs in with, from `POST /api/app/phone-sign-in`'s answer: the link the phone opens
/// (`link`, `agenteschat://connect?server=…&token=…`, packages/client lib/server.ts `connectLink`), the link that signs
/// a browser in (`signIn`, `…/desktop/handover#token=…`, lib/server.ts `signInLink`: the token stays in the fragment)
/// and the code typed on the sign-in page (`code`, `ABCD-EFGH`). One sign-in: spending one spends the others. Only an
/// https server and a plain token pass; a code of another shape is left out.
pub fn phone_link_of(body: &str) -> Option<Value> {
    let answer: Value = serde_json::from_str(body).ok()?;
    let server = answer["server"].as_str().and_then(crate::servers::origin_of).filter(|s| s.starts_with("https://"))?;
    let token = answer["token"]
        .as_str()
        .filter(|t| (20..=200).contains(&t.len()) && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'))?;
    let expires_in = answer["expiresIn"].as_u64().unwrap_or(180);
    let mut link = Url::parse("agenteschat://connect").ok()?;
    link.query_pairs_mut().append_pair("server", &server).append_pair("token", token);
    let mut sign_in = Url::parse(&server).ok()?;
    sign_in.set_path("/desktop/handover");
    sign_in.set_fragment(Some(&format!("token={token}")));
    let mut out = json!({ "link": link.as_str(), "signIn": sign_in.as_str(), "server": server, "expiresIn": expires_in });
    if let Some(code) = answer["code"].as_str().filter(|c| is_sign_in_code(c)) {
        out["code"] = json!(code);
    }
    Some(out)
}

/// The shape of the server's sign-in code (`generateConnectCode`, packages/engine device-links.ts): two groups of four
/// capital letters and digits.
fn is_sign_in_code(code: &str) -> bool {
    let bytes = code.as_bytes();
    let plain = |b: &u8| b.is_ascii_uppercase() || b.is_ascii_digit();
    bytes.len() == 9 && bytes[4] == b'-' && bytes[..4].iter().all(plain) && bytes[5..].iter().all(plain)
}

#[tauri::command]
pub async fn local_server_phone_link(app: AppHandle, webview: tauri::Webview) -> Result<Value, String> {
    app_window(&webview, &["main-app"])?;
    tauri::async_runtime::spawn_blocking(move || phone_link(&app)).await.map_err(|e| e.to_string())?
}

/// Whether an address of the person's own leads to the server here (ADR 0265 §4, control/local-server.ts
/// `AddressCheck`): only an https origin, asked for the server's id through it and at the loopback address, each with
/// `address::CHECK_WAIT`. Refused with `not_running` while the server here doesn't answer (nothing to compare with):
/// the first run checks it in the setup's reach step.
#[tauri::command]
pub async fn local_server_check_address(app: AppHandle, webview: tauri::Webview, url: String) -> Result<Value, String> {
    app_window(&webview, &["main-app"])?;
    if url.len() > 2048 {
        return Ok(crate::address::check_json(&Err(crate::address::AddressFail::new(
            crate::address::AddressProblem::NotHttps,
        ))));
    }
    tauri::async_runtime::spawn_blocking(move || {
        if crate::address::normalize(&url).is_none() {
            return Ok(crate::address::check_json(&Err(crate::address::AddressFail::new(
                crate::address::AddressProblem::NotHttps,
            ))));
        }
        let local = answering_loopback(&app).ok_or_else(|| "not_running".to_string())?;
        Ok(crate::address::check_json(&crate::address::check(&url, &local)))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// "Stop waiting": reach stops waiting for HTTPS to be allowed in the tailnet (it ends as not turned on).
#[tauri::command]
pub fn local_server_reach_stop(app: AppHandle, webview: tauri::Webview) -> Result<(), String> {
    app_window(&webview, &["main-app"])?;
    app.state::<LocalServer>().reach_stop.store(true, SeqCst);
    Ok(())
}

/// The usage-statistics switch: `TELEMETRY` in `.env` (the server reads it at start, so it starts again).
#[tauri::command]
pub async fn local_server_usage(app: AppHandle, webview: tauri::Webview, on: bool) -> Result<(), String> {
    app_window(&webview, &["main-app"])?;
    tauri::async_runtime::spawn_blocking(move || {
        let server = app.state::<LocalServer>();
        let _busy = server.busy.lock().unwrap_or_else(|e| e.into_inner());
        let folder = folder(&app).ok_or("no folder")?;
        write_env(&folder, &[("TELEMETRY", if on { "on" } else { "off" }.to_string())]).map_err(|e| e.to_string())?;
        let running = state(&app).pid.is_some();
        let result = if running { restart(&app) } else { Ok(()) };
        emit_status(&app);
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_server_backup(app: AppHandle, webview: tauri::Webview) -> Result<String, String> {
    app_window(&webview, &["main-app"])?;
    tauri::async_runtime::spawn_blocking(move || {
        let server = app.state::<LocalServer>();
        let _busy = server.busy.lock().unwrap_or_else(|e| e.into_inner());
        backup(&app)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Async: a "Copy to" folder on a drive that went away can keep `is_dir` waiting, never on the main thread.
#[tauri::command]
pub async fn local_server_backups_set(
    app: AppHandle,
    webview: tauri::Webview,
    nightly: bool,
    copy_to: Option<String>,
) -> Result<(), String> {
    app_window(&webview, &["main-app"])?;
    if copy_to.as_deref().is_some_and(|d| !Path::new(d).is_absolute() || !Path::new(d).is_dir()) {
        return Err("not a folder".into());
    }
    let here = {
        let mut inner = state(&app);
        if inner.here.backup_copy != copy_to {
            inner.backup_problem = inner.backup_problem.filter(|p| *p != "copy");
        }
        inner.here.nightly = (!nightly).then_some(false);
        inner.here.backup_copy = copy_to;
        inner.here.clone()
    };
    save_here(&app, &here);
    emit_status(&app);
    Ok(())
}

#[tauri::command]
pub async fn local_server_restore(app: AppHandle, webview: tauri::Webview, file: String) -> Result<(), String> {
    app_window(&webview, &["main-app"])?;
    tauri::async_runtime::spawn_blocking(move || {
        let server = app.state::<LocalServer>();
        let _busy = server.busy.lock().unwrap_or_else(|e| e.into_inner());
        let result = restore(&app, &file);
        emit_status(&app);
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

/// What keeps the server here up after a restart or a power cut (macOS; None where the app can't tell): automatic
/// login, and starting up again after a power failure (`pmset`; None on a Mac without that setting, a laptop).
#[derive(Serialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KeepRunning {
    auto_login: Option<bool>,
    auto_restart: Option<bool>,
}

/// `pmset -g`'s `autorestart` line, when it has one.
pub fn auto_restart_in(pmset: &str) -> Option<bool> {
    pmset.lines().find_map(|l| {
        let mut words = l.split_whitespace();
        (words.next() == Some("autorestart")).then(|| words.next().is_some_and(|v| v != "0"))
    })
}

/// Read now, blocking (it runs `defaults` and `pmset`): for `keep_running`, and for this computer's essentials
/// (`always_on.rs`).
pub fn keep_running_now() -> KeepRunning {
    if !cfg!(target_os = "macos") {
        return KeepRunning { auto_login: None, auto_restart: None };
    }
    let auto_login = Command::new("/usr/bin/defaults")
        .args(["read", "/Library/Preferences/com.apple.loginwindow", "autoLoginUser"])
        .output()
        .map(|o| o.status.success() && !String::from_utf8_lossy(&o.stdout).trim().is_empty())
        .ok();
    let auto_restart = Command::new("/usr/bin/pmset")
        .arg("-g")
        .output()
        .ok()
        .and_then(|o| auto_restart_in(&String::from_utf8_lossy(&o.stdout)));
    KeepRunning { auto_login, auto_restart }
}

#[tauri::command]
pub async fn keep_running(webview: tauri::Webview) -> Result<KeepRunning, String> {
    app_window(&webview, &["main-app"])?;
    tauri::async_runtime::spawn_blocking(keep_running_now).await.map_err(|e| e.to_string())
}

/// System Settings at Users & Groups (automatic login) or Energy (start after a power failure). macOS only.
#[tauri::command]
pub async fn open_system_settings(webview: tauri::Webview, page: String) -> Result<(), String> {
    app_window(&webview, &["main-app"])?;
    if !cfg!(target_os = "macos") {
        return Err("macOS only".into());
    }
    let url = match page.as_str() {
        "users" => "x-apple.systempreferences:com.apple.preferences.users",
        "energy" => "x-apple.systempreferences:com.apple.preference.energysaver",
        _ => return Err("unknown page".into()),
    };
    tauri::async_runtime::spawn_blocking(move || Command::new("/usr/bin/open").arg(url).status())
        .await
        .map_err(|e| e.to_string())?
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn local_server_diagnostics(app: AppHandle, webview: tauri::Webview) -> Result<String, String> {
    app_window(&webview, ANY)?;
    tauri::async_runtime::spawn_blocking(move || diagnostics(&app)).await.map_err(|e| e.to_string())
}

/// What "Send a report" on the cover adds: the facts `diagnostics` copies, as fields, and the end of the server's log
/// (64 KiB). Never the server's address: the cover's script scrubs each line before anyone sees it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportParts {
    app_version: String,
    os: &'static str,
    arch: &'static str,
    phase: Phase,
    installed_version: Option<String>,
    server_version: Option<String>,
    reach: bool,
    usage: bool,
    steps: Vec<String>,
    server_log_tail: String,
}

#[tauri::command]
pub async fn problem_report_parts(app: AppHandle, webview: tauri::Webview) -> Result<ReportParts, String> {
    app_window(&webview, &["main-cover", "main-app"])?;
    tauri::async_runtime::spawn_blocking(move || {
        let status = status(&app, false);
        let server_log_tail = folder(&app).and_then(|f| tail(&f.log(), 64 * 1024)).unwrap_or_default();
        ReportParts {
            app_version: app.package_info().version.to_string(),
            os: std::env::consts::OS,
            arch: std::env::consts::ARCH,
            phase: status.phase,
            installed_version: status.installed_version,
            server_version: status.server_version,
            reach: status.reach,
            usage: status.usage,
            steps: state(&app).lines.iter().cloned().collect(),
            server_log_tail,
        }
    })
    .await
    .map_err(|e| e.to_string())
}

/// The last `bytes` of a file, read from its end (a server log runs to megabytes).
fn tail(path: &Path, bytes: u64) -> Option<String> {
    use std::io::{Seek, SeekFrom};
    let mut file = fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    file.seek(SeekFrom::Start(len.saturating_sub(bytes))).ok()?;
    let mut out = Vec::new();
    file.take(bytes).read_to_end(&mut out).ok()?;
    Some(String::from_utf8_lossy(&out).into_owned())
}

/// The popover: a host home's organization refused its token; the next sync asks for a new one.
#[tauri::command]
pub async fn local_server_sync(app: AppHandle, webview: tauri::Webview, rotate: Vec<String>) -> Result<(), String> {
    app_window(&webview, &["popover"])?;
    if rotate.len() > 50 || rotate.iter().any(|o| !crate::runners::valid_id(o)) {
        return Err("bad organization id".into());
    }
    tauri::async_runtime::spawn_blocking(move || crate::host_sync::sync_now(&app, &rotate))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn a_click_a_mac_tells_twice_opens_the_popover_both_times_and_no_later_coming_does() {
        let sent = Instant::now();
        let mut opens = Some(sent + NOTICE_OPENS_FOR);
        let click = sent + Duration::from_secs(4);
        assert!(notice_clicked(&mut opens, click), "the window's focus");
        let again = notice_clicked(&mut opens, click + Duration::from_millis(80));
        assert_eq!(again, cfg!(target_os = "macos"), "the app reopened, by the same click");
        assert!(!notice_clicked(&mut opens, click + Duration::from_secs(3)), "the person's own coming, later");
        assert!(!notice_clicked(&mut Some(sent + NOTICE_OPENS_FOR), sent + Duration::from_secs(31)), "too long after it");
        assert!(!notice_clicked(&mut None, sent));
    }

    #[test]
    fn a_reports_log_tail_is_read_from_the_end() {
        let file = std::env::temp_dir().join(format!("agentes-tail-{}.log", std::process::id()));
        fs::write(&file, (0..100).map(|n| format!("line {n}\n")).collect::<String>()).unwrap();
        assert_eq!(tail(&file, 8).as_deref(), Some("line 99\n"));
        assert_eq!(tail(&file, 1 << 20).map(|t| t.lines().count()), Some(100), "a short file whole");
        assert_eq!(tail(&file.with_extension("gone"), 8), None);
        let _ = fs::remove_file(&file);
    }

    #[test]
    fn an_update_cut_short_is_still_an_update() {
        let has = |v: &str| v == "0.6.0";
        let update = Copied::Update { from: "0.6.0".into() };
        assert_eq!(update_from_after(&update, None, "0.7.0", has).as_deref(), Some("0.6.0"));
        // Quit before it answered: the copy is in place now, the record still names where it came from.
        assert_eq!(update_from_after(&Copied::Same, Some("0.6.0"), "0.7.0", has).as_deref(), Some("0.6.0"));
        // Nothing under way, that copy gone, or a record naming this very version: no update.
        assert_eq!(update_from_after(&Copied::Same, None, "0.7.0", has), None);
        assert_eq!(update_from_after(&Copied::Same, Some("0.5.0"), "0.7.0", has), None);
        assert_eq!(update_from_after(&Copied::Same, Some("0.7.0"), "0.7.0", |_| true), None);
        assert_eq!(update_from_after(&Copied::First, Some("0.6.0"), "0.7.0", has), None);
        let older: HereFile = serde_json::from_str(r#"{"run":true,"owner":true}"#).unwrap();
        assert_eq!(older.updating_from, None);
    }

    #[test]
    fn the_window_follows_as_the_owner_only_when_it_was() {
        assert!(sign_in_owner(Some("u-1"), Some("u-1")));
        assert!(!sign_in_owner(Some("u-2"), Some("u-1")), "a teammate signed in there gets the sign-in page");
        assert!(!sign_in_owner(None, Some("u-1")), "signed out there: the sign-in page");
        assert!(sign_in_owner(Some("u-1"), None), "an older server that doesn't say: as before");
    }

    #[test]
    fn the_owner_keys_refusal_says_whether_an_account_is_left() {
        let says = |code: &str| format!("{{\"code\":\"{code}\",\"message\":\"x\"}}");
        assert_eq!(owner_refusal(409, &says("OWNER_NONE")), Some("owner_none"));
        assert_eq!(owner_refusal(409, &says("OWNER_GONE")), Some("owner_gone"));
        assert_eq!(owner_refusal(409, &says("SOMETHING_ELSE")), None);
        assert_eq!(owner_refusal(401, &says("OWNER_GONE")), None, "only the server's conflict carries it");
        assert_eq!(owner_refusal(400, "{\"message\":\"The owner's name and email are needed\"}"), None, "an older server");
        assert_eq!(owner_refusal(409, "not json"), None);
    }

    #[test]
    fn the_backups_clock_reads_on_every_platform() {
        let stamp = local_stamp().expect("the nightly backup needs this computer's clock");
        let shape = |(i, c): (usize, char)| if [4, 7, 10].contains(&i) { c == '-' } else { c.is_ascii_digit() };
        assert!(stamp.len() == 17 && stamp.char_indices().all(shape), "{stamp}");
    }

    #[cfg(unix)]
    #[test]
    fn the_backups_clock_reads_like_date_without_running_it() {
        let stamp = local_stamp().unwrap();
        let date = Command::new("date").arg("+%Y-%m-%d-%H%M%S").output().unwrap();
        let date = String::from_utf8_lossy(&date.stdout).trim().to_string();
        assert_eq!(stamp.len(), 17, "{stamp}");
        // The same minute as `date` (a second may tick between the two reads).
        assert_eq!(stamp[..15], date[..15], "{stamp} {date}");
    }

    #[test]
    fn the_nightly_backup_once_a_night_after_three() {
        let due = |now, last, tried| nightly_due(now, last, tried);
        assert!(!due("2026-11-11-025900", None, None));
        assert!(due("2026-11-11-030000", None, None));
        assert!(due("2026-11-11-030100", Some("2026-11-10-030012"), None));
        // Back up now at 1:00 isn't tonight's; one after 3:00 is.
        assert!(due("2026-11-11-091500", Some("2026-11-11-010000"), None));
        assert!(!due("2026-11-11-091500", Some("2026-11-11-030005"), None));
        // Tried tonight already (it failed): tomorrow.
        assert!(!due("2026-11-11-091500", Some("2026-11-10-030012"), Some("2026-11-11")));
        assert!(!due("nonsense", None, None));
    }

    #[test]
    fn power_failure_restart_from_pmset() {
        assert_eq!(auto_restart_in("System-wide power settings:\n Sleep On Power Button 1\n autorestart          1\n"), Some(true));
        assert_eq!(auto_restart_in(" autorestart          0\n"), Some(false));
        assert_eq!(auto_restart_in(" womp                 1\n"), None);
    }

    #[test]
    fn a_restore_that_failed_puts_back_what_was_there() {
        let root = temp("put-back");
        let (folder, aside, failed) = (root.join("f"), root.join("aside"), root.join("failed"));
        for d in [&folder, &aside, &failed] {
            fs::create_dir_all(d).unwrap();
        }
        // It had a database and settings; the database moved aside, the settings didn't, and the backup brought
        // its database and files.
        fs::create_dir_all(aside.join("db")).unwrap();
        fs::write(aside.join("db/mark"), "old").unwrap();
        fs::write(folder.join(".env"), "old").unwrap();
        fs::create_dir_all(folder.join("db")).unwrap();
        fs::create_dir_all(folder.join("files")).unwrap();
        assert!(move_parts(&aside, &folder).is_err(), "never over a part that is there");
        put_back(&folder, &aside, &failed, &["db", ".env"]).unwrap();
        assert_eq!(fs::read_to_string(folder.join("db/mark")).unwrap(), "old");
        assert_eq!(fs::read_to_string(folder.join(".env")).unwrap(), "old");
        assert!(!folder.join("files").exists() && failed.join("files").is_dir() && failed.join("db").is_dir());
    }

    #[test]
    fn a_kept_stop_and_its_end() {
        assert_eq!(hold_left(None, 1_000), HoldLeft::UntilStart);
        assert_eq!(hold_left(Some(1_060), 1_000), HoldLeft::For(60));
        // The hour ended while the app was closed: it starts as the app opens.
        assert_eq!(hold_left(Some(1_000), 1_000), HoldLeft::Over);
        assert_eq!(hold_left(Some(900), 1_000), HoldLeft::Over);
        // Saved and read back; a record from before holds existed reads as none.
        let here = HereFile { run: true, owner: true, hold: Some(Hold { until: Some(1_060) }), ..Default::default() };
        let back: HereFile = serde_json::from_str(&serde_json::to_string(&here).unwrap()).unwrap();
        assert_eq!(back.hold, Some(Hold { until: Some(1_060) }));
        let until_start: HereFile = serde_json::from_str(r#"{"run":true,"owner":true,"hold":{}}"#).unwrap();
        assert_eq!(until_start.hold, Some(Hold { until: None }));
        let older: HereFile = serde_json::from_str(r#"{"run":true,"owner":true}"#).unwrap();
        assert_eq!(older.hold, None);
    }

    /// A new temporary folder for one test.
    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("agentes-local-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn erase_runs_only_on_the_app_s_own_folder_and_never_during_a_setup_or_a_start() {
        assert_eq!(erase_refusal(Installed::App, false, false), None);
        assert_eq!(erase_refusal(Installed::Terminal, false, false), Some("not set up here"));
        assert_eq!(erase_refusal(Installed::None, false, false), Some("not set up here"));
        assert_eq!(erase_refusal(Installed::App, true, false), Some("setting up"));
        assert_eq!(erase_refusal(Installed::Terminal, true, false), Some("setting up"));
        // A start copying files, or an update moving its database, with no server to stop yet.
        assert_eq!(erase_refusal(Installed::App, false, true), Some("starting"));
        assert!(files_moving(true, None, Some(Phase::Starting)));
        assert!(files_moving(false, None, Some(Phase::Updating)));
        // The exit watcher's wait before it starts again, and its go-back copying the previous database.
        assert!(files_moving(false, None, Some(Phase::Restarting)));
        // A server process to stop first, or nothing under way.
        assert!(!files_moving(false, Some(42), Some(Phase::Updating)));
        assert!(!files_moving(false, Some(42), Some(Phase::Running)));
        assert!(!files_moving(false, None, Some(Phase::Stopped)));
        assert!(!files_moving(false, None, Some(Phase::Failing)));
        assert!(!files_moving(false, None, None));
    }

    #[test]
    fn an_erased_folder_is_named_with_the_day_and_a_number_when_that_name_is_taken() {
        let home = Path::new("/home/ana");
        let first = home.join("agentes.chat erased 2026-11-14");
        assert_eq!(erased_folder(home, "2026-11-14", |_| false), Some(first.clone()));
        let second = home.join("agentes.chat erased 2026-11-14 2");
        assert_eq!(erased_folder(home, "2026-11-14", |p| p == first), Some(second.clone()));
        assert_eq!(
            erased_folder(home, "2026-11-14", |p| p == first || p == second),
            Some(home.join("agentes.chat erased 2026-11-14 3"))
        );
        assert_eq!(erased_folder(home, "2026-11-14", |_| true), None);
    }

    #[test]
    fn erasing_moves_the_folder_whole_and_never_over_another() {
        let home = temp("erase");
        let data = home.join(".agentes");
        fs::create_dir_all(data.join("db")).unwrap();
        fs::write(data.join("owner-key"), "k").unwrap();
        let to = move_away(&data, &home, "2026-11-14").unwrap();
        assert_eq!(to, home.join("agentes.chat erased 2026-11-14"));
        assert!(!data.exists());
        assert_eq!(fs::read_to_string(to.join("owner-key")).unwrap(), "k");
        assert!(to.join("db").is_dir());
        // A second one the same day keeps the first.
        fs::create_dir_all(&data).unwrap();
        fs::write(data.join("owner-key"), "k2").unwrap();
        let again = move_away(&data, &home, "2026-11-14").unwrap();
        assert_eq!(again, home.join("agentes.chat erased 2026-11-14 2"));
        assert_eq!(fs::read_to_string(to.join("owner-key")).unwrap(), "k");
        // No folder to move: an error, and nothing made.
        assert!(move_away(&data, &home, "2026-11-15").is_err());
        assert!(!home.join("agentes.chat erased 2026-11-15").exists());
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn erasing_stops_first_and_cleans_up_only_once_the_folder_moved() {
        let steps = std::cell::RefCell::new(Vec::new());
        let done = erase_in_order(
            || steps.borrow_mut().push("stop"),
            || {
                steps.borrow_mut().push("move");
                Ok::<_, &str>(PathBuf::from("/home/ana/agentes.chat erased 2026-11-14"))
            },
            || steps.borrow_mut().push("clean up"),
        );
        assert_eq!(done, Ok(PathBuf::from("/home/ana/agentes.chat erased 2026-11-14")));
        assert_eq!(*steps.borrow(), vec!["stop", "move", "clean up"]);
        steps.borrow_mut().clear();
        let failed = erase_in_order(
            || steps.borrow_mut().push("stop"),
            || {
                steps.borrow_mut().push("move");
                Err("held")
            },
            || steps.borrow_mut().push("clean up"),
        );
        assert_eq!(failed, Err("held"));
        assert_eq!(*steps.borrow(), vec!["stop", "move"], "a folder that didn't move leaves everything else");
    }

    #[test]
    fn env_lines_as_the_server_reads_them() {
        let text = "# comment\nexport PORT=4311\nPUBLIC_URL='http://127.0.0.1:4311'\nNAME=\"a \\\"b\\\"\"\nX=1 # note\n";
        assert_eq!(env_get(text, "PORT").as_deref(), Some("4311"));
        assert_eq!(env_get(text, "PUBLIC_URL").as_deref(), Some("http://127.0.0.1:4311"));
        assert_eq!(env_get(text, "NAME").as_deref(), Some("a \"b\""));
        assert_eq!(env_get(text, "X").as_deref(), Some("1"));
        assert_eq!(env_get(text, "MISSING"), None);
        let next = env_set(text, &[("PORT", "4312".into()), ("TELEMETRY", "off".into())]);
        assert_eq!(
            next,
            "# comment\nPORT=4312\nPUBLIC_URL='http://127.0.0.1:4311'\nNAME=\"a \\\"b\\\"\"\nX=1 # note\nTELEMETRY=off\n"
        );
        assert_eq!(env_set("A=1\nA=2\n", &[("A", "3".into())]), "A=3\n");
        assert_eq!(env_value("a b"), "'a b'");
    }

    #[test]
    fn a_new_folder_gets_its_secrets_once() {
        let folder = Folder(temp("prepare").join(".agentes"));
        prepare(&folder, true, || Some(4317)).unwrap();
        let env = read_env(&folder);
        let key = fs::read_to_string(folder.owner_key()).unwrap();
        assert_eq!(env_get(&env, "OWNER_KEY_SHA256"), Some(sha256_hex(&key)));
        assert_eq!(env_get(&env, "PORT").as_deref(), Some("4317"));
        assert_eq!(env_get(&env, "PUBLIC_URL").as_deref(), Some("http://127.0.0.1:4317"));
        assert_eq!(env_get(&env, "TELEMETRY").as_deref(), Some("on"));
        assert_eq!(env_get(&env, "INSTALL_MODE").as_deref(), Some("desktop"));
        assert_eq!(env_get(&env, "HOST_COMPUTER_TOKEN"), Some(fs::read_to_string(folder.host_token()).unwrap()));
        assert!(env_get(&env, "AGENTES_SECRET").is_some_and(|s| s.len() == 64));
        assert!(key.len() >= 43 && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&folder.0), 0o700);
            for p in [folder.env(), folder.owner_key(), folder.host_token()] {
                assert_eq!(mode(&p), 0o600, "{}", p.display());
            }
        }
        // Again, with the switch off: the same secrets and port, the new choice.
        let secret = env_get(&env, "AGENTES_SECRET");
        prepare(&folder, false, || Some(4320)).unwrap();
        let env = read_env(&folder);
        assert_eq!(env_get(&env, "AGENTES_SECRET"), secret);
        assert_eq!(env_get(&env, "PORT").as_deref(), Some("4317"));
        assert_eq!(env_get(&env, "TELEMETRY").as_deref(), Some("off"));
        assert_eq!(fs::read_to_string(folder.owner_key()).unwrap(), key);
        assert_eq!(installed(&folder), Installed::App);
        fs::remove_dir_all(folder.0.parent().unwrap()).unwrap();
    }

    #[test]
    fn what_the_folder_holds() {
        let folder = Folder(temp("installed").join(".agentes"));
        assert_eq!(installed(&folder), Installed::None);
        fs::create_dir_all(&folder.0).unwrap();
        fs::write(folder.env(), "PORT=4310\n").unwrap();
        assert_eq!(installed(&folder), Installed::Terminal, "a terminal install's folder is never the app's");
        fs::write(folder.owner_key(), "k").unwrap();
        assert_eq!(installed(&folder), Installed::App);
        fs::remove_dir_all(folder.0.parent().unwrap()).unwrap();
    }

    fn fake_bundle(root: &Path, mark: &str) -> PathBuf {
        let bundle = root.join(format!("bundle-{mark}"));
        fs::create_dir_all(bundle.join("server/lib")).unwrap();
        fs::create_dir_all(bundle.join("web")).unwrap();
        fs::write(bundle.join("server/native.js"), mark).unwrap();
        fs::write(bundle.join("server/lib/native.js"), mark).unwrap();
        fs::write(bundle.join("web/index.html"), mark).unwrap();
        bundle
    }

    #[test]
    fn installed_and_internal_versions_stay_distinct_through_a_restart() {
        let root = temp("restart-versions");
        let folder = Folder(root.join(".agentes"));
        let bundle = fake_bundle(&root, "bundle");
        install_version(&folder, &bundle, "0.8.5").unwrap();
        let ready = serde_json::json!({ "version": "0.1.1" });
        let assert_versions = |phase, ready, expected_server: Option<&str>| {
            let (installed, server) = server_versions(Some(&folder), ready, phase);
            assert_eq!(installed.as_deref(), Some("0.8.5"));
            assert_eq!(server.as_deref(), expected_server);
        };

        assert_versions(Phase::Running, Some(&ready), Some("0.1.1"));
        assert_versions(Phase::Stopped, Some(&ready), None);
        assert_versions(Phase::Starting, None, None);
        assert_versions(Phase::Starting, Some(&ready), None);
        assert_versions(Phase::Running, Some(&ready), Some("0.1.1"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn each_version_is_copied_once_and_the_previous_stays() {
        let root = temp("versions");
        let folder = Folder(root.join(".agentes"));
        let one = fake_bundle(&root, "one");
        let two = fake_bundle(&root, "two");
        assert_eq!(install_version(&folder, &one, "0.6.0").unwrap(), Copied::First);
        assert_eq!(current_version(&folder).as_deref(), Some("0.6.0"));
        assert_eq!(install_version(&folder, &one, "0.6.0").unwrap(), Copied::Same);
        fs::create_dir_all(folder.db()).unwrap();
        fs::write(folder.db().join("PG_VERSION"), "17").unwrap();
        assert_eq!(install_version(&folder, &two, "0.7.0").unwrap(), Copied::Update { from: "0.6.0".into() });
        assert_eq!(current_version(&folder).as_deref(), Some("0.7.0"));
        assert_eq!(fs::read_to_string(folder.entry("0.7.0")).unwrap(), "two");
        assert_eq!(fs::read_to_string(folder.entry("0.6.0")).unwrap(), "one", "the previous copy stays");
        assert_eq!(fs::read_to_string(folder.backups().join("db-0.6.0/PG_VERSION")).unwrap(), "17");
        let three = fake_bundle(&root, "three");
        install_version(&folder, &three, "0.8.0").unwrap();
        assert!(!folder.copy("0.6.0").exists(), "only the current copy and the one before it stay");
        assert!(folder.copy("0.7.0").exists());
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_setup_that_didnt_finish_leaves_no_database_and_one_that_did_is_never_touched() {
        let folder = Folder(temp("pending").join(".agentes"));
        prepare(&folder, true, || Some(4318)).unwrap();
        let make_database = || {
            fs::create_dir_all(folder.db()).unwrap();
            fs::write(folder.db().join("PG_VERSION"), "17").unwrap();
            fs::create_dir_all(folder.0.join("files")).unwrap();
        };
        // Never finished: the database and its files go, the folder's settings stay.
        make_database();
        fs::write(folder.pending(), "").unwrap();
        discard_unowned(&folder);
        assert!(!folder.db().exists() && !folder.0.join("files").exists() && !folder.pending().exists());
        for kept in [folder.env(), folder.owner_key(), folder.host_token()] {
            assert!(kept.is_file(), "{}", kept.display());
        }
        // One that finished has no mark: never touched.
        make_database();
        discard_unowned(&folder);
        assert!(folder.db().join("PG_VERSION").is_file());
        // Not while a server holds the folder: it goes once that server ended.
        #[cfg(unix)]
        {
            fs::write(folder.pending(), "").unwrap();
            let mut held = Command::new("sh").args(["-c", "sleep 30; :", "native.js"]).spawn().unwrap();
            fs::write(folder.lock(), format!(r#"{{"pid":{}}}"#, held.id())).unwrap();
            discard_unowned(&folder);
            assert!(folder.db().is_dir() && folder.pending().is_file());
            let _ = held.kill();
            let _ = held.wait();
            discard_unowned(&folder);
            assert!(!folder.db().exists() && !folder.pending().exists());
        }
        fs::remove_dir_all(folder.0.parent().unwrap()).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn migrate_ends_at_its_limit_or_on_cancel() {
        let root = temp("migrate");
        let folder = Folder(root.join(".agentes"));
        // The copy's entry is a shell script that never ends, with /bin/sh as Bun.
        install_version(&folder, &fake_bundle(&root, "exec sleep 30"), "0.6.0").unwrap();
        let launch = Launch { bun: "/bin/sh".into(), folder: folder.clone(), version: "0.6.0".into() };
        let started = Instant::now();
        let ran = launch.run(&["migrate"], Duration::from_millis(300), &|| false).unwrap();
        assert_eq!((ran.code, ran.cut), (None, Some(crate::Cut::TooLong)));
        let ran = launch.run(&["migrate"], ANSWER_WITHIN, &|| true).unwrap();
        assert_eq!((ran.code, ran.cut), (None, Some(crate::Cut::Stopped)));
        assert!(started.elapsed() < Duration::from_secs(3));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn an_update_that_doesnt_start_goes_back_with_its_database() {
        let root = temp("back");
        let folder = Folder(root.join(".agentes"));
        install_version(&folder, &fake_bundle(&root, "one"), "0.6.0").unwrap();
        fs::create_dir_all(folder.db()).unwrap();
        fs::write(folder.db().join("data"), "before").unwrap();
        install_version(&folder, &fake_bundle(&root, "two"), "0.7.0").unwrap();
        // The new version migrated the database, then never answered.
        fs::write(folder.db().join("data"), "migrated").unwrap();
        assert_eq!(
            next_after(false, Some(1), false, MAX_FAILED_STARTS, Some("0.6.0")),
            Next::GoBack { to: "0.6.0".into() }
        );
        // Not while a server holds the folder, even one started by hand that doesn't name it.
        fs::write(folder.db().join("data"), "migrated").unwrap();
        let mut held = Command::new("sh").args(["-c", "sleep 30; :", "native.js"]).spawn().unwrap();
        fs::write(folder.lock(), format!(r#"{{"pid":{}}}"#, held.id())).unwrap();
        assert!(go_back(&folder, "0.7.0", "0.6.0").is_err());
        assert_eq!(fs::read_to_string(folder.db().join("data")).unwrap(), "migrated");
        assert!(install_version(&folder, &fake_bundle(&root, "three"), "0.8.0").is_err(), "no copy aside under it");
        let _ = held.kill();
        let _ = held.wait();
        fs::remove_file(folder.lock()).unwrap();
        go_back(&folder, "0.7.0", "0.6.0").unwrap();
        assert_eq!(current_version(&folder).as_deref(), Some("0.6.0"));
        assert_eq!(fs::read_to_string(folder.db().join("data")).unwrap(), "before");
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn after_an_exit() {
        assert_eq!(next_after(true, Some(0), true, 0, None), Next::Nothing);
        assert_eq!(next_after(false, Some(1), true, 0, None), Next::Restart(Duration::from_secs(1)));
        assert_eq!(next_after(false, Some(1), false, 1, None), Next::Restart(Duration::from_secs(2)));
        assert_eq!(next_after(false, Some(1), false, 2, None), Next::Restart(Duration::from_secs(4)));
        assert_eq!(next_after(false, None, false, MAX_FAILED_STARTS, None), Next::GiveUp);
        assert_eq!(next_after(false, Some(4), false, 1, Some("0.6.0")), Next::Upgrade { from: Some("0.6.0".into()) });
        assert_eq!(next_after(false, Some(5), false, 1, None), Next::NewPort);
        // A crash after it answered is a restart, never the way back.
        assert_eq!(next_after(false, Some(1), true, 5, Some("0.6.0")), Next::Restart(Duration::from_secs(1)));
        // A taken port or folder counts toward the limit, and never sends an update back.
        assert_eq!(next_after(false, Some(5), false, MAX_FAILED_STARTS, None), Next::GiveUp);
        assert_eq!(next_after(false, Some(5), false, MAX_FAILED_STARTS, Some("0.6.0")), Next::GiveUp);
        assert_eq!(next_after(false, Some(3), false, MAX_FAILED_STARTS, Some("0.6.0")), Next::GiveUp);
        // Bun refuses this processor: nothing to try again, and the version before the update would meet it too.
        assert_eq!(next_after(false, Some(134), false, 1, None), Next::GiveUp);
        assert_eq!(next_after(false, Some(134), false, 1, Some("0.6.0")), Next::GiveUp);
        assert_eq!(next_after(false, Some(134), true, 0, None), Next::Restart(Duration::from_secs(1)));
        // Another app's or build's database: the person chooses, at the first exit. Mid-update (an app put back to an
        // older version included) the previous version comes back at once instead.
        assert_eq!(next_after(false, Some(6), false, 1, None), Next::Foreign);
        assert_eq!(next_after(false, Some(6), false, MAX_FAILED_STARTS, None), Next::Foreign);
        assert_eq!(next_after(false, Some(6), false, 1, Some("0.6.0")), Next::GoBack { to: "0.6.0".into() });
        assert_eq!(next_after(true, Some(6), false, 1, None), Next::Nothing);
    }

    #[test]
    fn a_port_is_free_only_when_nothing_answers_there() {
        // Another program on every address (Node's default listen) leaves 127.0.0.1 bindable with SO_REUSEADDR.
        let wide = std::net::TcpListener::bind("0.0.0.0:0").unwrap();
        assert!(!port_free(wide.local_addr().unwrap().port()));
        let port = wide.local_addr().unwrap().port();
        drop(wide);
        assert!(port_free(port));
    }

    #[test]
    fn usage_off_as_the_server_reads_it() {
        assert!(telemetry_on(None));
        assert!(telemetry_on(Some("on")));
        assert!(telemetry_on(Some("true")));
        for off in ["off", "OFF", "false", "0", "no", "n", "disabled", " off "] {
            assert!(!telemetry_on(Some(off)), "{off}");
        }
    }

    #[test]
    fn a_start_that_hangs_gets_no_more_tries() {
        assert_eq!(failed_starts(0, false), 1);
        // Killed after the whole wait: the way back at once (an update), or no more tries.
        assert_eq!(next_after(false, None, false, failed_starts(0, true), Some("0.6.0")), Next::GoBack { to: "0.6.0".into() });
        assert_eq!(next_after(false, None, false, failed_starts(0, true), None), Next::GiveUp);
    }

    /// A program that waits, with `args` in its command line, on any system.
    fn waiting(args: &[&std::ffi::OsStr]) -> Child {
        #[cfg(unix)]
        let mut command = Command::new("sh");
        #[cfg(unix)]
        command.args(["-c", "sleep 30; :"]);
        // `pause` takes no arguments and waits on the pipe.
        #[cfg(windows)]
        let mut command = Command::new("cmd");
        #[cfg(windows)]
        command.args(["/C", "pause"]).stdin(Stdio::piped());
        // What outlives it must not hold the test run's output.
        command.args(args).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap()
    }

    #[test]
    fn only_the_child_that_wrote_server_json_is_the_server() {
        // A space in the path, as in many people's home folder.
        let folder = Folder(temp("ready pid").join(".agentes"));
        fs::create_dir_all(&folder.0).unwrap();
        assert_eq!(ready_pid(&folder), None, "nothing listens for this folder yet");
        fs::write(folder.ready(), r#"{"pid":4242,"url":"http://127.0.0.1:4310"}"#).unwrap();
        assert_eq!(ready_pid(&folder), Some(4242));
        fs::write(folder.ready(), r#"{"pid":"4242"}"#).unwrap();
        assert_eq!(ready_pid(&folder), None);
        // A pid that is gone, or another program's, isn't a server of this folder.
        fs::write(folder.ready(), format!(r#"{{"pid":{}}}"#, i32::MAX)).unwrap();
        assert_eq!(folder_server(&folder, &folder.ready()), None);
        let mut other = waiting(&[]);
        fs::write(folder.ready(), format!(r#"{{"pid":{}}}"#, other.id())).unwrap();
        assert_eq!(folder_server(&folder, &folder.ready()), None);
        let _ = other.kill();
        let _ = other.wait();
        // A server of another folder runs, and isn't this folder's.
        let mut theirs = waiting(&["native.js".as_ref(), folder.0.with_file_name(".other").as_os_str()]);
        fs::write(folder.ready(), format!(r#"{{"pid":{}}}"#, theirs.id())).unwrap();
        assert_eq!(folder_server(&folder, &folder.ready()), None);
        let _ = theirs.kill();
        let _ = theirs.wait();
        // A live server of this folder: its command line names native.js and the folder.
        let mut server = waiting(&["native.js".as_ref(), folder.0.as_os_str()]);
        fs::write(folder.ready(), format!(r#"{{"pid":{}}}"#, server.id())).unwrap();
        assert_eq!(folder_server(&folder, &folder.ready()), Some(server.id()));
        let _ = server.kill();
        let _ = server.wait();
        assert_eq!(folder_server(&folder, &folder.ready()), None, "it ended");
        fs::remove_dir_all(folder.0.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_server_left_running_from_this_folder_is_ended_and_no_other() {
        let folder = Folder(temp("left running").join(".agentes"));
        fs::create_dir_all(&folder.0).unwrap();
        let lock = |pid: u32| fs::write(folder.lock(), format!(r#"{{"pid":{pid}}}"#)).unwrap();
        // The lock names a pid that another folder's server has now.
        let mut theirs = waiting(&["native.js".as_ref(), folder.0.with_file_name(".other").as_os_str()]);
        lock(theirs.id());
        end_leftover(&folder, |_| panic!("not this folder's server"));
        assert!(theirs.try_wait().unwrap().is_none(), "it still runs");
        let _ = theirs.kill();
        let _ = theirs.wait();
        // This folder's own, still running.
        let mut server = waiting(&["native.js".as_ref(), folder.0.as_os_str()]);
        lock(server.id());
        let mut said = None;
        end_leftover(&folder, |pid| said = Some(pid));
        assert_eq!(said, Some(server.id()));
        let deadline = Instant::now() + Duration::from_secs(5);
        while server.try_wait().unwrap().is_none() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(server.try_wait().unwrap().is_some(), "it ended");
        fs::remove_dir_all(folder.0.parent().unwrap()).unwrap();
    }

    #[test]
    fn the_server_here_s_pages_open_here_at_its_loopback_address() {
        let page = |u: &str| u.parse::<Url>().unwrap();
        let (people, local) = ("https://agentes.tail1234.ts.net", "http://127.0.0.1:4310");
        // A link someone shared, a notification, a deep link: at the address for people, opened at loopback.
        assert_eq!(
            moved_page(page("https://agentes.tail1234.ts.net/org/o1/c/c2?m=1#x"), people, local).as_str(),
            "http://127.0.0.1:4310/org/o1/c/c2?m=1#x"
        );
        assert_eq!(moved_page(page("https://agentes.tail1234.ts.net"), people, local).as_str(), "http://127.0.0.1:4310/");
        // Other servers, and a page already at loopback, stay as they are.
        assert_eq!(moved_page(page("https://app.agentes.chat/org/o1"), people, local).as_str(), "https://app.agentes.chat/org/o1");
        assert_eq!(moved_page(page("http://127.0.0.1:4310/x"), people, local).as_str(), "http://127.0.0.1:4310/x");
        // The same name on another port is another address.
        assert_eq!(
            moved_page(page("https://agentes.tail1234.ts.net:8443/x"), people, local).as_str(),
            "https://agentes.tail1234.ts.net:8443/x"
        );
    }

    #[test]
    fn an_older_list_that_names_the_tailnet_address_moves_to_loopback_once() {
        use crate::servers::ServerFile;
        let people = "https://agentes.tail1234.ts.net";
        let local = "http://127.0.0.1:4310";
        let mut file = ServerFile {
            current: Some(people.into()),
            servers: vec!["https://app.agentes.chat".into(), people.into()],
        };
        assert_eq!(list_migration(&file, people), Some(true), "open now: the owner signs in again there");
        file.replace(people, local);
        assert_eq!(file.servers, vec!["https://app.agentes.chat".to_string(), local.to_string()]);
        assert_eq!(file.current.as_deref(), Some(local));
        // Done once: nothing left to move.
        assert_eq!(list_migration(&file, people), None);
        // In the list but not open: moved, nobody to sign in again.
        let other = ServerFile { current: Some("https://app.agentes.chat".into()), servers: vec![people.into()] };
        assert_eq!(list_migration(&other, people), Some(false));
    }

    #[test]
    fn where_it_will_be_used_as_the_setup_says_it() {
        let choice: Choice =
            serde_json::from_value(json!({ "name": "Ana", "email": "ana@example.com", "place": "everywhere", "usage": true })).unwrap();
        assert_eq!(choice.place, Place::Everywhere);
        let here: Choice = serde_json::from_value(json!({ "place": "here", "usage": false })).unwrap();
        assert_eq!((here.place, here.name, here.usage), (Place::Here, None, false));
        // The old switch is no longer a choice.
        assert!(serde_json::from_value::<Choice>(json!({ "reach": true, "usage": true })).is_err());
    }

    #[test]
    fn reach_in_one_word() {
        let on = ReachFacts { reach: true, address: false, served: true, approving: false, down: false };
        assert_eq!(reach_health(on), "on");
        assert_eq!(reach_health(ReachFacts { reach: false, ..on }), "off");
        assert_eq!(reach_health(ReachFacts { reach: false, down: true, approving: true, ..on }), "off");
        // Through Tailscale: HTTPS waiting for the tailnet's admin, or Tailscale not connected here.
        assert_eq!(reach_health(ReachFacts { served: false, approving: true, ..on }), "approve");
        assert_eq!(reach_health(ReachFacts { down: true, ..on }), "down");
        // HTTPS allowed since (it shares now): no longer waiting.
        assert_eq!(reach_health(ReachFacts { approving: true, ..on }), "on");
        // A start still sharing it again isn't "down".
        assert_eq!(reach_health(ReachFacts { served: false, ..on }), "on");
        // Through the person's own address: it doesn't lead here now, or it does.
        let address = ReachFacts { address: true, ..on };
        assert_eq!(reach_health(address), "on");
        assert_eq!(reach_health(ReachFacts { down: true, ..address }), "address");
        assert_eq!(reach_health(ReachFacts { served: false, approving: true, ..address }), "on");
        assert_eq!(reach_health(ReachFacts { reach: false, down: true, ..address }), "off");
    }

    #[test]
    fn an_address_is_down_after_three_misses_in_a_row_and_up_after_one_success() {
        assert_eq!(address_after(0, false), (1, false));
        assert_eq!(address_after(1, false), (2, false));
        assert_eq!(address_after(2, false), (3, true));
        assert_eq!(address_after(3, false), (4, true));
        assert_eq!(address_after(7, true), (0, false));
        assert_eq!(address_after(u32::MAX, false), (u32::MAX, true));
    }

    #[test]
    fn the_way_as_the_windows_send_and_read_it() {
        assert_eq!(serde_json::to_value(Way::Tailscale).unwrap(), json!({ "kind": "tailscale" }));
        let address = Way::Address { url: "https://agentes.example.com".into() };
        assert_eq!(serde_json::to_value(&address).unwrap(), json!({ "kind": "address", "url": "https://agentes.example.com" }));
        let typed: Way = serde_json::from_value(json!({ "kind": "address", "url": " https://Agentes.Example.com/ " })).unwrap();
        assert_eq!(typed.clean(), Some(address));
        let plain: Way = serde_json::from_value(json!({ "kind": "address", "url": "http://agentes.example.com" })).unwrap();
        assert_eq!(plain.clean(), None);
        assert!(serde_json::from_value::<Way>(json!({ "kind": "funnel" })).is_err());
        let choice: Choice = serde_json::from_value(json!({
            "place": "everywhere",
            "way": { "kind": "address", "url": "https://agentes.example.com" },
            "usage": true
        }))
        .unwrap();
        assert_eq!(choice.way, Some(Way::Address { url: "https://agentes.example.com".into() }));
        let no_way: Choice = serde_json::from_value(json!({ "place": "everywhere", "usage": true })).unwrap();
        assert_eq!(no_way.way, None);
    }

    #[test]
    fn the_way_is_kept_with_the_server_here() {
        let here = HereFile { run: true, owner: true, way: Some(Way::Address { url: "https://agentes.example.com".into() }), ..Default::default() };
        let text = serde_json::to_string(&here).unwrap();
        assert!(text.contains(r#""way":{"kind":"address","url":"https://agentes.example.com"}"#), "{text}");
        assert!(!text.contains("tailnet"), "{text}");
        assert_eq!(read_here(&text).unwrap().way, here.way);
        assert_eq!(read_here(r#"{"run":true,"owner":true,"way":{"kind":"tailscale"}}"#).unwrap().way, Some(Way::Tailscale));
        // An earlier build's choice of Tailscale (the system's, or one the app carried) reads as the Tailscale way, and
        // is never written again.
        for old in ["system", "app"] {
            let read = read_here(&format!(r#"{{"run":true,"owner":true,"tailnet":"{old}"}}"#)).unwrap();
            assert_eq!(read.way, Some(Way::Tailscale), "{old}");
            assert!(!serde_json::to_string(&read).unwrap().contains("tailnet"));
        }
        // A way saved wins over the old field; nothing saved stays nothing; a saved address that isn't one goes.
        let both = read_here(r#"{"run":true,"owner":true,"tailnet":"app","way":{"kind":"address","url":"https://agentes.example.com"}}"#).unwrap();
        assert_eq!(both.way, Some(Way::Address { url: "https://agentes.example.com".into() }));
        assert_eq!(read_here(r#"{"run":true,"owner":true}"#).unwrap().way, None);
        assert_eq!(read_here(r#"{"run":true,"owner":true,"tailnet":null}"#).unwrap().way, None);
        assert_eq!(read_here(r#"{"run":true,"owner":true,"way":{"kind":"address","url":"http://x.example.com"}}"#).unwrap().way, None);
        assert!(read_here("not json").is_none());
    }

    #[test]
    fn the_phone_s_link_from_the_server_s_answer() {
        let token = "a".repeat(43);
        let server = "https://agentes.tail1234.ts.net";
        let body = json!({ "token": token, "code": "K7QM-2XPA", "server": server, "expiresIn": 180 }).to_string();
        let link = phone_link_of(&body).unwrap();
        assert_eq!(
            link["link"],
            json!(format!("agenteschat://connect?server=https%3A%2F%2Fagentes.tail1234.ts.net&token={token}"))
        );
        // Another computer's: the browser's link keeps the token in the fragment, and the code typed on the sign-in page.
        assert_eq!(link["signIn"], json!(format!("https://agentes.tail1234.ts.net/desktop/handover#token={token}")));
        assert_eq!(link["code"], json!("K7QM-2XPA"));
        assert_eq!(link["server"], json!("https://agentes.tail1234.ts.net"));
        assert_eq!(link["expiresIn"], json!(180));
        // Only an https server the phone can reach, and a plain token.
        assert!(phone_link_of(&json!({ "token": token, "server": "http://127.0.0.1:4310" }).to_string()).is_none());
        assert!(phone_link_of(&json!({ "token": "x&y=z", "server": "https://agentes.tail1234.ts.net" }).to_string()).is_none());
        assert!(phone_link_of("not json").is_none());
        // A code of another shape is left out; the links stay.
        for code in [json!("k7qm-2xpa"), json!("K7QM2XPA"), json!("K7QM-2XPA\n"), json!("<b>-1234"), json!(12345678)] {
            let body = json!({ "token": token, "code": code, "server": "https://agentes.tail1234.ts.net" }).to_string();
            let link = phone_link_of(&body).unwrap();
            assert!(link.get("code").is_none(), "{code}");
            assert!(link["signIn"].as_str().unwrap().ends_with(&format!("#token={token}")));
        }
    }

    #[test]
    fn http_reads_plain_and_chunked_bodies() {
        assert_eq!(dechunk(b"5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n"), b"hello world");
        // Sizes count bytes: a chunk may end inside a character, and a crafted one never panics.
        assert_eq!(dechunk("1\r\n\u{e9}\r\n0\r\n\r\n".as_bytes()), vec![0xc3]);
        assert_eq!(dechunk(b"1\r\n\xc3\r\n1\r\n\xa9\r\n0\r\n\r\n"), "\u{e9}".as_bytes());
        assert_eq!(dechunk(b"zz\r\nhello\r\n"), b"");
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            for reply in [
                "HTTP/1.1 200 OK\r\nContent-Length: 15\r\n\r\n{\"status\":\"ok\"}",
                "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nb\r\n{\"token\":1}\r\n0\r\n\r\n",
            ] {
                let (mut s, _) = listener.accept().unwrap();
                let mut buf = [0u8; 2048];
                let n = s.read(&mut buf).unwrap();
                assert!(String::from_utf8_lossy(&buf[..n]).contains(&format!("Host: 127.0.0.1:{port}")));
                s.write_all(reply.as_bytes()).unwrap();
            }
        });
        assert_eq!(http(port, "GET", "/api/health", None), Some((200, "{\"status\":\"ok\"}".into())));
        assert_eq!(http(port, "POST", "/x", Some(&json!({}))), Some((200, "{\"token\":1}".into())));
        server.join().unwrap();
    }

    /// The real server, end to end, as the app runs it: `AGENTES_TEST_RUNNER` (the runner compiled with
    /// `bun build --compile`, as the app ships it) and `AGENTES_TEST_SERVER` (a folder built by
    /// `bun scripts/native-package.ts folders`, holding `server/` and `web/`). Skipped without them.
    #[test]
    fn the_real_server_from_setup_to_stop() {
        let (Ok(bun), Ok(built)) = (std::env::var("AGENTES_TEST_RUNNER"), std::env::var("AGENTES_TEST_SERVER")) else {
            eprintln!("skipped: AGENTES_TEST_RUNNER and AGENTES_TEST_SERVER aren't set");
            return;
        };
        let root = temp("real");
        let folder = Folder(root.join(".agentes"));
        let port = free_port().unwrap();
        prepare(&folder, false, || Some(port)).unwrap();
        assert_eq!(install_version(&folder, Path::new(&built), "0.0.1").unwrap(), Copied::First);
        let launch = Launch { bun: bun.into(), folder: folder.clone(), version: "0.0.1".into() };
        let started = Instant::now();
        let ran = launch.run(&["migrate"], ANSWER_WITHIN, &|| false).unwrap();
        assert_eq!(ran.code, Some(0), "migrate: {}", ran.err);
        eprintln!("migrated in {:?}", started.elapsed());

        let mut child = launch.spawn().unwrap();
        let since = Instant::now();
        while !healthy(port) {
            assert!(child.try_wait().unwrap().is_none(), "the server stopped before it answered");
            assert!(since.elapsed() < ANSWER_WITHIN, "no answer in 3 minutes");
            std::thread::sleep(Duration::from_millis(200));
        }
        eprintln!("answered in {:?}", since.elapsed());
        let ready: Value = serde_json::from_str(&fs::read_to_string(folder.ready()).unwrap()).unwrap();
        assert_eq!(ready["url"], json!(loopback_url(port)));
        // The app trusts the answer only from the process it spawned: the server names that very pid.
        assert_eq!(ready_pid(&folder), Some(child.id()));
        assert_eq!(folder_server(&folder, &folder.ready()), Some(child.id()));
        // A second one on the same folder is refused (the lock): exit 3.
        let second = launch.run(&[], ANSWER_WITHIN, &|| false).unwrap();
        assert_eq!(second.code, Some(exit::LOCKED), "{}", second.err);

        // No account yet, and no name and email: the server says so.
        assert_eq!(owner_sign_in(&folder, port, None), Err((409, Some("owner_none"))));
        // The owner: made once with no password, then a one-time sign-in on every call.
        let first = owner_sign_in(&folder, port, Some(("Ana Souza", "ana@example.com"))).unwrap();
        let again = owner_sign_in(&folder, port, None).unwrap();
        assert_ne!(first, again);
        let wrong = http(port, "POST", "/api/auth/owner-key", Some(&json!({ "key": "x".repeat(43) })));
        assert_eq!(wrong.map(|r| r.0), Some(401));
        let instance = http(port, "GET", "/api/instance", None).unwrap();
        assert!(instance.1.contains("\"ownerClaim\":false"), "{}", instance.1);

        // This computer as the agents' computer: the same binary, as the runner this time, once.
        let state = root.join(".agentes-runner");
        let out = Command::new(&launch.bun)
            .env_remove("BUN_BE_BUN")
            .args(["host", "--once", "--server", &loopback_url(port), "--token-file"])
            .arg(folder.host_token())
            .arg("--state")
            .arg(&state)
            .output()
            .unwrap();
        let line: Value = serde_json::from_slice(&out.stdout).unwrap_or(Value::Null);
        assert_eq!(line["status"], json!("on"), "{}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(line["homes"], json!([]), "no organization yet");

        // A graceful stop: SIGTERM, it drains and exits 0, and says it isn't ready any more.
        let pid = child.id();
        let done = Arc::new(Mutex::new(None));
        let waiter = {
            let done = done.clone();
            std::thread::spawn(move || {
                let status = child.wait().unwrap();
                *done.lock().unwrap() = Some(status.code());
            })
        };
        stop_pid(pid, STOP_GRACE, || done.lock().unwrap().is_some());
        waiter.join().unwrap();
        assert_eq!(*done.lock().unwrap(), Some(Some(0)));
        assert!(!folder.ready().exists());
        fs::remove_dir_all(&root).unwrap();
    }
}
