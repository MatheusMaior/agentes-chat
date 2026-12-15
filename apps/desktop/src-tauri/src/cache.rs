//! Native in-memory + atomic disk cache for the main window's conversation snapshots.
//!
//! On macOS WKWebView, IndexedDB incurs WebProcess SQLite IPC and rewrites the whole snapshot blob on every save.
//! Keeping a per-origin RAM mirror here (persisted asynchronously on a background writer thread under
//! `$APP_CACHE_DIR/web-cache/<origin-hash>/`) lets the web app:
//! - boot synchronously from `window.__agentesDesktopCache` on frame 0 (injected in `initialization_script`),
//! - hydrate any of the last ~40 conversations synchronously via tier-2 `chats.readNow`, and
//! - write updates off the UI thread with zero IndexedDB stalls.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

/// Maximum size of a single cached entry (2 MiB).
pub const MAX_VALUE_BYTES: usize = 2 * 1024 * 1024;
/// Maximum cached keys per origin (`shell` + up to 63 individual conversations).
const MAX_ENTRIES_PER_ORIGIN: usize = 64;
/// Maximum total bytes inlined into `window.__agentesDesktopCache` at webview creation (4 MiB).
const MAX_PRELOAD_BYTES: usize = 4 * 1024 * 1024;

#[derive(Default)]
struct OriginStore {
    loaded: bool,
    /// None means a cold file outside the preload budget. It still participates in LRU eviction.
    entries: HashMap<String, Option<Arc<str>>>,
    /// Monotonic touch counter for simple LRU eviction in RAM.
    touched: HashMap<String, u64>,
    seq: u64,
}

impl OriginStore {
    fn touch(&mut self, key: &str) {
        self.seq = self.seq.wrapping_add(1);
        self.touched.insert(key.to_string(), self.seq);
    }

    fn insert(&mut self, key: String, value: Arc<str>) -> Option<String> {
        self.touch(&key);
        self.entries.insert(key, Some(value));
        if self.entries.len() <= MAX_ENTRIES_PER_ORIGIN {
            return None;
        }
        // Never evict the shell snapshot; evict the least recently touched chat entry.
        let victim = self
            .entries
            .keys()
            .filter(|k| k.as_str() != "shell")
            .min_by_key(|k| self.touched.get(*k).copied().unwrap_or(0))
            .cloned();
        if let Some(ref k) = victim {
            self.entries.remove(k);
            self.touched.remove(k);
        }
        victim
    }
}

enum DiskOp {
    Write { dir: PathBuf, file: String, value: Arc<str> },
    Remove { dir: PathBuf, file: String },
    Clear { dir: PathBuf },
    Flush(Sender<()>),
}

static STORE: OnceLock<Mutex<HashMap<String, OriginStore>>> = OnceLock::new();
static WRITER: OnceLock<Sender<DiskOp>> = OnceLock::new();

fn store() -> &'static Mutex<HashMap<String, OriginStore>> {
    STORE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Coalesce burst writes to the same file within this window so rapid streaming/switch saves write once.
const WRITE_COALESCE: Duration = Duration::from_millis(180);

type Pending = HashMap<(PathBuf, String), Arc<str>>;

fn write_batch(pending: &mut Pending) {
    // The OS may reclaim a cache directory between batches.
    let mut created = HashSet::new();
    for ((dir, file), value) in pending.drain() {
        if created.insert(dir.clone()) {
            let _ = fs::create_dir_all(&dir);
        }
        let tmp = dir.join(format!("{file}.tmp"));
        if fs::write(&tmp, value.as_bytes()).and_then(|_| fs::rename(&tmp, dir.join(&file))).is_err() {
            let _ = fs::remove_file(tmp);
        }
    }
}

fn write_loop(rx: mpsc::Receiver<DiskOp>) {
    let mut pending = Pending::new();
    while let Ok(mut op) = rx.recv() {
        // Measure from the first write. A stream of new messages cannot keep pushing the deadline back.
        let deadline = Instant::now() + WRITE_COALESCE;
        loop {
            match op {
                DiskOp::Write { dir, file, value } => {
                    pending.insert((dir, file), value);
                }
                DiskOp::Remove { dir, file } => {
                    let _ = fs::remove_file(dir.join(&file));
                    pending.remove(&(dir, file));
                }
                DiskOp::Clear { dir } => {
                    pending.retain(|(d, _), _| d != &dir);
                    let _ = fs::remove_dir_all(&dir);
                }
                DiskOp::Flush(done) => {
                    write_batch(&mut pending);
                    let _ = done.send(());
                }
            }
            if pending.is_empty() {
                break;
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            let Ok(next) = rx.recv_timeout(remaining) else { break };
            op = next;
        }
        write_batch(&mut pending);
    }
}

fn writer() -> &'static Sender<DiskOp> {
    WRITER.get_or_init(|| {
        let (tx, rx) = mpsc::channel();
        let _ = std::thread::Builder::new().name("web-cache-writer".into()).spawn(move || write_loop(rx));
        tx
    })
}

/// A normal quit should keep the last conversation even if it closes inside the coalescing window.
pub fn flush_on_quit() {
    let Some(tx) = WRITER.get() else { return };
    let (done, rx) = mpsc::channel();
    if tx.send(DiskOp::Flush(done)).is_ok() {
        let _ = rx.recv_timeout(Duration::from_secs(1));
    }
}

fn origin_dir(app: &AppHandle, origin: &str) -> Option<PathBuf> {
    let base = app.path().app_cache_dir().ok()?;
    let digest = Sha256::digest(origin.as_bytes());
    let mut hex = String::with_capacity(16);
    for byte in &digest[..8] {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Some(base.join("web-cache").join(hex))
}

fn is_id_segment(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Validates a cache key (`shell` or `chat:<orgId>/<channelId>`) and maps it to a safe flat filename.
pub fn file_for_key(key: &str) -> Option<String> {
    if key == "shell" {
        return Some("shell.json".into());
    }
    let rest = key.strip_prefix("chat:")?;
    let (org, channel) = rest.split_once('/')?;
    if !is_id_segment(org) || !is_id_segment(channel) {
        return None;
    }
    Some(format!("chat__{org}__{channel}.json"))
}

fn key_for_file(name: &str) -> Option<String> {
    if name == "shell.json" {
        return Some("shell".into());
    }
    let stem = name.strip_prefix("chat__")?.strip_suffix(".json")?;
    let (org, channel) = stem.split_once("__")?;
    if !is_id_segment(org) || !is_id_segment(channel) {
        return None;
    }
    Some(format!("chat:{org}/{channel}"))
}

fn list_disk_files(dir: &Path) -> Vec<(String, PathBuf, SystemTime, u64)> {
    let Ok(read_dir) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files: Vec<(String, PathBuf, SystemTime, u64)> = Vec::new();
    for entry in read_dir.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let Some(key) = key_for_file(name) else { continue };
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() || meta.len() > MAX_VALUE_BYTES as u64 {
            continue;
        }
        let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        files.push((key, entry.path(), mtime, meta.len()));
    }
    // Newest first so the shell and most recent chats load before we hit any cap.
    files.sort_by(|a, b| {
        let a_shell = a.0 == "shell";
        let b_shell = b.0 == "shell";
        b_shell.cmp(&a_shell).then_with(|| b.2.cmp(&a.2))
    });
    files
}

/// Index all retained chats, but only read the shell and newest chats that fit in the web view's preload.
fn load_from_disk(dir: &Path) -> Vec<(String, Option<Arc<str>>)> {
    let mut loaded = Vec::new();
    let mut remaining = MAX_PRELOAD_BYTES;
    for (key, path, _, len) in list_disk_files(dir).into_iter().take(MAX_ENTRIES_PER_ORIGIN) {
        if len > remaining as u64 {
            loaded.push((key, None));
        } else if let Ok(value) = fs::read_to_string(&path) {
            remaining = remaining.saturating_sub(value.len());
            loaded.push((key, Some(Arc::from(value))));
        }
    }
    loaded
}

fn ensure_loaded(app: &AppHandle, origin: &str) {
    {
        let map = store().lock().unwrap_or_else(|e| e.into_inner());
        if map.get(origin).is_some_and(|s| s.loaded) {
            return;
        }
    }
    let disk = origin_dir(app, origin).map(|d| load_from_disk(&d)).unwrap_or_default();
    let mut map = store().lock().unwrap_or_else(|e| e.into_inner());
    let entry = map.entry(origin.to_string()).or_default();
    if entry.loaded {
        return;
    }
    // Insert oldest-to-newest so LRU touch counters reflect recency.
    for (key, value) in disk.into_iter().rev() {
        entry.entries.entry(key.clone()).or_insert(value);
        entry.touch(&key);
    }
    entry.loaded = true;
}

/// A cold chat is read only if requested. Never hold the cache lock during file I/O or restore a removed entry.
pub fn get(app: &AppHandle, origin: &str, key: &str) -> Option<String> {
    let file = file_for_key(key)?;
    ensure_loaded(app, origin);
    let cached = {
        let mut map = store().lock().unwrap_or_else(|e| e.into_inner());
        let s = map.get_mut(origin)?;
        let cached = s.entries.get(key)?.clone();
        s.touch(key);
        cached
    };
    if let Some(value) = cached {
        return Some(value.to_string());
    }
    let value = fs::read_to_string(origin_dir(app, origin)?.join(file)).ok()?;
    if value.len() > MAX_VALUE_BYTES {
        return None;
    }
    let mut map = store().lock().unwrap_or_else(|e| e.into_inner());
    let slot = map.get_mut(origin)?.entries.get_mut(key)?;
    Some(slot.get_or_insert_with(|| Arc::from(value)).to_string())
}

/// Stores a key in RAM immediately and persists asynchronously on the background writer thread.
pub fn set(app: &AppHandle, origin: &str, key: &str, value: String) -> Result<(), String> {
    let file = file_for_key(key).ok_or("bad cache key")?;
    if value.len() > MAX_VALUE_BYTES {
        return Err("cache value too large".into());
    }
    ensure_loaded(app, origin);
    let dir = origin_dir(app, origin);
    let value: Arc<str> = Arc::from(value);
    // Enqueue under the same lock so a concurrent clear or removal always reaches disk in RAM order.
    let mut map = store().lock().unwrap_or_else(|e| e.into_inner());
    let evicted = map.entry(origin.to_string()).or_default().insert(key.to_string(), value.clone());
    if let Some(dir) = dir {
        let tx = writer();
        let _ = tx.send(DiskOp::Write { dir: dir.clone(), file, value });
        if let Some(evicted_key) = evicted {
            if let Some(evicted_file) = file_for_key(&evicted_key) {
                let _ = tx.send(DiskOp::Remove { dir, file: evicted_file });
            }
        }
    }
    Ok(())
}

/// Removes one key from RAM and disk.
pub fn remove(app: &AppHandle, origin: &str, key: &str) -> Result<(), String> {
    let file = file_for_key(key).ok_or("bad cache key")?;
    ensure_loaded(app, origin);
    let dir = origin_dir(app, origin);
    let mut map = store().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(s) = map.get_mut(origin) {
        s.entries.remove(key);
        s.touched.remove(key);
    }
    if let Some(dir) = dir {
        let _ = writer().send(DiskOp::Remove { dir, file });
    }
    Ok(())
}

/// Clears all cached entries for an origin (e.g. on sign-out or account switch).
pub fn clear(app: &AppHandle, origin: &str) {
    let dir = origin_dir(app, origin);
    let mut map = store().lock().unwrap_or_else(|e| e.into_inner());
    map.insert(origin.to_string(), OriginStore { loaded: true, ..OriginStore::default() });
    if let Some(dir) = dir {
        let _ = writer().send(DiskOp::Clear { dir });
    }
}

/// Pre-populates the web view's synchronous snapshot mirror with the shell and the most recent chats.
pub fn preload_script(app: &AppHandle, origin: &str) -> String {
    ensure_loaded(app, origin);
    let mut entries = Vec::new();
    let mut total_bytes: usize = 0;
    {
        let map = store().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(origin_store) = map.get(origin) {
            let mut keys: Vec<(&String, u64)> = origin_store
                .entries
                .keys()
                .map(|k| (k, origin_store.touched.get(k).copied().unwrap_or(0)))
                .collect();
            // Always prioritize `shell`, then most recently touched chats.
            keys.sort_by(|a, b| {
                let a_shell = a.0.as_str() == "shell";
                let b_shell = b.0.as_str() == "shell";
                b_shell.cmp(&a_shell).then_with(|| b.1.cmp(&a.1))
            });
            for (k, _) in keys {
                if let Some(Some(v)) = origin_store.entries.get(k) {
                    if total_bytes + v.len() > MAX_PRELOAD_BYTES && k.as_str() != "shell" {
                        continue;
                    }
                    total_bytes += v.len();
                    entries.push((k.clone(), v.clone()));
                }
            }
        }
    }
    if entries.is_empty() {
        return String::new();
    }
    // Serialize borrowed strings outside the lock. The cache retains its copies for the next window.
    let payload: HashMap<_, _> = entries.iter().map(|(key, value)| (key, value.as_ref())).collect();
    let origin_json = serde_json::to_string(origin).unwrap_or_else(|_| "\"\"".into());
    let data_json = serde_json::to_string(&payload).unwrap_or_else(|_| "{}".into());
    format!(
        "if (window === window.top && window.location && window.location.origin === {origin_json}) {{ window.__agentesDesktopCache = Object.assign(Object.create(null), {data_json}); }}"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_and_roundtrips_keys() {
        assert_eq!(file_for_key("shell").as_deref(), Some("shell.json"));
        assert_eq!(key_for_file("shell.json").as_deref(), Some("shell"));

        let chat = "chat:org-123/chan_456";
        let file = file_for_key(chat).expect("valid chat key");
        assert_eq!(file, "chat__org-123__chan_456.json");
        assert_eq!(key_for_file(&file).as_deref(), Some(chat));

        for bad in [
            "",
            "other",
            "chat:",
            "chat:../etc/passwd",
            "chat:org/chan/extra",
            "chat:org/..",
            "chat:org/chan.json",
            "chat:org/a b",
        ] {
            assert_eq!(file_for_key(bad), None, "expected rejection for {bad:?}");
        }
    }

    #[test]
    fn lru_eviction_never_evicts_shell() {
        let mut store = OriginStore::default();
        assert_eq!(store.insert("shell".into(), "{\"v\":1}".into()), None);
        for i in 0..MAX_ENTRIES_PER_ORIGIN {
            let evicted = store.insert(format!("chat:org/c-{i}"), "{}".into());
            if i < MAX_ENTRIES_PER_ORIGIN - 1 {
                assert_eq!(evicted, None);
            } else {
                assert_eq!(evicted.as_deref(), Some("chat:org/c-0"));
            }
        }
        assert!(store.entries.contains_key("shell"));
        assert_eq!(store.entries.len(), MAX_ENTRIES_PER_ORIGIN);
    }

    #[test]
    fn the_preload_indexes_cold_chats_without_reading_them_all() {
        let dir = std::env::temp_dir().join(format!("agentes-cache-budget-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let content = "x".repeat(MAX_VALUE_BYTES);
        for file in ["shell.json", "chat__o__a.json", "chat__o__b.json", "chat__o__c.json"] {
            fs::write(dir.join(file), &content).unwrap();
        }
        let disk = load_from_disk(&dir);
        assert_eq!(disk.len(), 4);
        assert_eq!(disk[0].0, "shell");
        assert_eq!(disk[0].1.as_deref(), Some(content.as_str()));
        assert_eq!(disk.iter().filter_map(|(_, v)| v.as_ref()).map(|v| v.len()).sum::<usize>(), MAX_PRELOAD_BYTES);
        assert_eq!(disk.iter().filter(|(_, v)| v.is_none()).count(), 2);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_flush_keeps_only_the_latest_write_and_never_revives_a_removed_or_cleared_entry() {
        let dir = std::env::temp_dir().join(format!("agentes-cache-writer-{}", std::process::id()));
        let file = String::from("shell.json");
        let (tx, rx) = mpsc::channel();
        let handle = std::thread::spawn(move || write_loop(rx));
        let write = |value: &str| {
            tx.send(DiskOp::Write { dir: dir.clone(), file: file.clone(), value: value.into() }).unwrap();
        };
        let flush = || {
            let (done, flushed) = mpsc::channel();
            tx.send(DiskOp::Flush(done)).unwrap();
            flushed.recv_timeout(Duration::from_secs(5)).unwrap();
        };
        write("first");
        write("last");
        flush();
        assert_eq!(fs::read_to_string(dir.join(&file)).unwrap(), "last");
        write("obsolete");
        tx.send(DiskOp::Remove { dir: dir.clone(), file: file.clone() }).unwrap();
        flush();
        assert!(!dir.join(&file).exists());
        write("signed out");
        tx.send(DiskOp::Clear { dir: dir.clone() }).unwrap();
        flush();
        assert!(!dir.exists());
        write("next");
        flush();
        fs::remove_dir_all(&dir).unwrap();
        write("recreated");
        drop(tx);
        handle.join().unwrap();
        assert_eq!(fs::read_to_string(dir.join(file)).unwrap(), "recreated");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn load_from_disk_prioritizes_shell_and_skips_bad_or_oversized_files() {
        let dir = std::env::temp_dir().join(format!("agentes-cache-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("shell.json"), "{\"shell\":true}").unwrap();
        fs::write(dir.join("chat__o1__c1.json"), "{\"c\":1}").unwrap();
        fs::write(dir.join("ignored.txt"), "nope").unwrap();

        let loaded = load_from_disk(&dir);
        assert_eq!(loaded.len(), 2);
        assert_eq!(loaded[0].0, "shell");
        assert_eq!(loaded[1].0, "chat:o1/c1");
        let _ = fs::remove_dir_all(&dir);
    }
}
