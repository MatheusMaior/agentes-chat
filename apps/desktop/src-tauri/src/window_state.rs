//! The main window as the person left it: size, place, maximized and zoom, kept between launches in
//! `window.json` (the app's config folder). Saved as it moves and resizes (at most every half second), when it
//! is closed and when the app quits.

use std::path::PathBuf;
use std::sync::mpsc::{self, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq)]
pub struct Saved {
    /// Logical points of the window's frame.
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    #[serde(default)]
    pub maximized: bool,
    /// Index into the zoom steps (menus.rs).
    pub zoom: Option<usize>,
}

/// A frame in logical points, in the desktop's coordinates (top left of the primary display at 0, 0).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Where a saved frame opens on the displays there now (their work areas): on the one holding most of it, moved
/// and shrunk to fit inside it. None when no display shows at least half of it, or of as much of it as the display
/// could hold (a display gone, the arrangement changed): the caller centers it on the primary display.
pub fn on_screen(frame: Frame, work_areas: &[Frame]) -> Option<Frame> {
    let overlap = |a: &Frame| {
        let w = (frame.x + frame.width).min(a.x + a.width) - frame.x.max(a.x);
        let h = (frame.y + frame.height).min(a.y + a.height) - frame.y.max(a.y);
        w.max(0.0) * h.max(0.0)
    };
    let area = work_areas.iter().max_by(|a, b| overlap(a).total_cmp(&overlap(b)))?;
    let width = frame.width.min(area.width);
    let height = frame.height.min(area.height);
    if overlap(area) < width * height / 2.0 {
        return None;
    }
    Some(Frame {
        x: frame.x.clamp(area.x, area.x + area.width - width),
        y: frame.y.clamp(area.y, area.y + area.height - height),
        width,
        height,
    })
}

/// The saved frame placed on the displays connected now (see `on_screen`); None when there is no saved place.
pub fn restore(app: &AppHandle, saved: &Saved, width: f64, height: f64) -> Option<Frame> {
    let (Some(x), Some(y)) = (saved.x, saved.y) else { return None };
    // A display's own scale turns its physical work area into the logical points the frame was saved in.
    let areas: Vec<Frame> = app
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| {
            let (area, scale) = (m.work_area(), m.scale_factor());
            Frame {
                x: f64::from(area.position.x) / scale,
                y: f64::from(area.position.y) / scale,
                width: f64::from(area.size.width) / scale,
                height: f64::from(area.size.height) / scale,
            }
        })
        .collect();
    on_screen(Frame { x, y, width, height }, &areas)
}

/// When the frame was last sampled: moving the window sends many events.
#[derive(Default)]
pub struct LastSaved(Mutex<Option<Instant>>);

/// Trailing-edge debounce for persisting moves/resizes to `window.json`.
const EVERY: Duration = Duration::from_millis(500);
/// Minimum interval between main-thread frame samples during a live drag/resize.
const SAMPLE: Duration = Duration::from_millis(120);

/// In-memory mirror of `window.json` so live drags and zoom changes never re-read from disk.
static CACHED: Mutex<Option<Saved>> = Mutex::new(None);
/// Persistent background writer that coalesces rapid frame updates into one atomic write after quiet.
static WRITER: OnceLock<Sender<Write>> = OnceLock::new();

enum Write {
    Save(PathBuf, Saved),
    Flush(Sender<()>),
}

fn file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join("window.json"))
}

fn read_disk(app: &AppHandle) -> Saved {
    file(app)
        .and_then(|path| std::fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

pub fn load(app: &AppHandle) -> Saved {
    let mut cached = CACHED.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(saved) = cached.as_ref() {
        return saved.clone();
    }
    let saved = read_disk(app);
    *cached = Some(saved.clone());
    saved
}

fn write_atomic(path: &std::path::Path, saved: &Saved) {
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(bytes) = serde_json::to_vec(saved) {
        let tmp = path.with_extension("json.tmp");
        if std::fs::write(&tmp, &bytes).is_ok() {
            if std::fs::rename(&tmp, path).is_err() {
                let _ = std::fs::write(path, &bytes);
                let _ = std::fs::remove_file(&tmp);
            }
        }
    }
}

fn write_loop(rx: mpsc::Receiver<Write>) {
    while let Ok(mut op) = rx.recv() {
        let mut pending = None;
        loop {
            match op {
                Write::Save(path, frame) => pending = Some((path, frame)),
                Write::Flush(done) => {
                    if let Some((path, frame)) = pending.take() {
                        write_atomic(&path, &frame);
                    }
                    let _ = done.send(());
                    break;
                }
            }
            let Ok(next) = rx.recv_timeout(EVERY) else { break };
            op = next;
        }
        if let Some((path, frame)) = pending {
            write_atomic(&path, &frame);
        }
    }
}

fn writer() -> &'static Sender<Write> {
    WRITER.get_or_init(|| {
        let (tx, rx) = mpsc::channel();
        let _ = std::thread::Builder::new().name("window-state-writer".into()).spawn(move || write_loop(rx));
        tx
    })
}

/// The background quit path waits for the most recent frame, even if the last sample matched the cached one.
pub fn flush_on_quit() {
    let Some(tx) = WRITER.get() else { return };
    let (done, rx) = mpsc::channel();
    if tx.send(Write::Flush(done)).is_ok() {
        let _ = rx.recv_timeout(Duration::from_secs(1));
    }
}

/// Always queue in the order of the changes, including the final frame. An older resize waiting on the
/// debounce must never overwrite the frame or zoom saved on close.
pub fn update(app: &AppHandle, change: impl FnOnce(&mut Saved)) {
    let mut cached = CACHED.lock().unwrap_or_else(|e| e.into_inner());
    let saved = cached.get_or_insert_with(|| read_disk(app));
    let before = saved.clone();
    change(saved);
    if *saved != before {
        if let Some(path) = file(app) {
            let _ = writer().send(Write::Save(path, saved.clone()));
        }
    }
}

/// The frame as it is now. Full screen or minimized frames aren't kept (the window comes back as it was
/// before), nor one that never showed yet (started at login): Linux maximizes a window only as it shows. A maximized
/// one keeps its last normal frame. `throttle`: coalesced off the main thread.
pub fn remember(window: &tauri::Window, throttle: bool) {
    let app = window.app_handle();
    if throttle {
        let last = app.state::<LastSaved>();
        let mut at = last.0.lock().unwrap_or_else(|e| e.into_inner());
        if at.is_some_and(|t| t.elapsed() < SAMPLE) {
            return;
        }
        *at = Some(Instant::now());
    }
    // Not shown yet, full screen, minimized or floating small for a call: not the frame to come back to.
    if crate::cover::never_shown(app)
        || crate::main_window::in_full_screen(window)
        || window.is_minimized().unwrap_or(false)
        || crate::call_float::is_on(app)
    {
        return;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    let scale = window.scale_factor().unwrap_or(1.0);
    let (Ok(position), Ok(size)) = (window.outer_position(), window.inner_size()) else { return };
    update(app, |saved| {
        saved.maximized = maximized;
        if !maximized {
            saved.x = Some(f64::from(position.x) / scale);
            saved.y = Some(f64::from(position.y) / scale);
            saved.width = Some(f64::from(size.width) / scale);
            saved.height = Some(f64::from(size.height) / scale);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saved_reads_back_and_tolerates_missing_fields() {
        let saved = Saved { x: Some(10.0), y: Some(20.0), width: Some(1200.0), height: Some(780.0), maximized: true, zoom: Some(4) };
        let json = serde_json::to_vec(&saved).unwrap();
        assert_eq!(serde_json::from_slice::<Saved>(&json).unwrap(), saved);
        assert_eq!(serde_json::from_slice::<Saved>(b"{}").unwrap(), Saved::default());
    }

    #[test]
    fn quit_persists_the_final_frame_even_during_a_drag() {
        let path = std::env::temp_dir().join(format!("agentes-window-{}.json", std::process::id()));
        let (tx, rx) = mpsc::channel();
        let (done, flushed) = mpsc::channel();
        for width in [960.0, 970.0, 980.0] {
            let frame = Saved { width: Some(width), zoom: Some(2), ..Saved::default() };
            tx.send(Write::Save(path.clone(), frame)).unwrap();
        }
        tx.send(Write::Flush(done)).unwrap();
        drop(tx);
        write_loop(rx);
        flushed.try_recv().unwrap();
        let saved: Saved = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(saved.width, Some(980.0));
        assert_eq!(saved.zoom, Some(2));
        std::fs::remove_file(path).unwrap();
    }

    fn f(x: f64, y: f64, width: f64, height: f64) -> Frame {
        Frame { x, y, width, height }
    }

    // A built-in display at the origin, its menu bar taken off the top.
    const BUILT_IN: Frame = Frame { x: 0.0, y: 25.0, width: 1440.0, height: 875.0 };
    // An external display arranged to its left.
    const LEFT: Frame = Frame { x: -2560.0, y: 0.0, width: 2560.0, height: 1440.0 };

    #[test]
    fn a_frame_inside_a_display_stays_as_it_was() {
        let frame = f(100.0, 80.0, 1240.0, 800.0);
        assert_eq!(on_screen(frame, &[BUILT_IN]), Some(frame));
        let left = f(-2400.0, 100.0, 1240.0, 800.0);
        assert_eq!(on_screen(left, &[BUILT_IN, LEFT]), Some(left));
    }

    #[test]
    fn a_frame_on_a_display_that_is_gone_is_centered() {
        assert_eq!(on_screen(f(-2400.0, 100.0, 1240.0, 800.0), &[BUILT_IN]), None);
    }

    #[test]
    fn a_frame_mostly_on_screen_is_moved_back_inside() {
        // Hanging off the left edge of the built-in display after the external one went away.
        assert_eq!(on_screen(f(-300.0, 100.0, 1240.0, 800.0), &[BUILT_IN]), Some(f(0.0, 100.0, 1240.0, 800.0)));
        // Above the menu bar and past the bottom.
        assert_eq!(on_screen(f(200.0, 0.0, 1240.0, 800.0), &[BUILT_IN]), Some(f(200.0, 25.0, 1240.0, 800.0)));
        assert_eq!(on_screen(f(200.0, 300.0, 1240.0, 800.0), &[BUILT_IN]), Some(f(200.0, 100.0, 1240.0, 800.0)));
    }

    #[test]
    fn less_than_half_visible_is_centered() {
        assert_eq!(on_screen(f(-700.0, 100.0, 1240.0, 800.0), &[BUILT_IN]), None);
        assert_eq!(on_screen(f(1400.0, 100.0, 1240.0, 800.0), &[BUILT_IN]), None);
    }

    #[test]
    fn a_frame_bigger_than_its_display_shrinks_to_fit() {
        // Left at the size of a large external display, now on the smaller built-in one.
        assert_eq!(on_screen(f(-10.0, 0.0, 2560.0, 1440.0), &[BUILT_IN]), Some(BUILT_IN));
        let mostly = f(0.0, 25.0, 1600.0, 1000.0);
        assert_eq!(on_screen(mostly, &[BUILT_IN]), Some(BUILT_IN));
        // Bigger than the display and mostly beside it.
        assert_eq!(on_screen(f(1200.0, 0.0, 2560.0, 1440.0), &[BUILT_IN]), None);
    }

    #[test]
    fn a_frame_across_two_displays_goes_to_the_one_holding_most() {
        // Straddling the seam, more on the external display.
        assert_eq!(on_screen(f(-900.0, 100.0, 1240.0, 800.0), &[BUILT_IN, LEFT]), Some(f(-1240.0, 100.0, 1240.0, 800.0)));
        // More on the built-in display.
        assert_eq!(on_screen(f(-300.0, 100.0, 1240.0, 800.0), &[LEFT, BUILT_IN]), Some(f(0.0, 100.0, 1240.0, 800.0)));
    }

    #[test]
    fn a_rearranged_display_keeps_what_it_still_shows() {
        // The external display moved from the left to the right of the built-in one.
        let right = Frame { x: 1440.0, y: 0.0, width: 2560.0, height: 1440.0 };
        assert_eq!(on_screen(f(-2400.0, 100.0, 1240.0, 800.0), &[BUILT_IN, right]), None);
        assert_eq!(on_screen(f(1600.0, 100.0, 1240.0, 800.0), &[BUILT_IN, right]), Some(f(1600.0, 100.0, 1240.0, 800.0)));
    }

    #[test]
    fn no_displays_known_is_centered() {
        assert_eq!(on_screen(f(0.0, 0.0, 1240.0, 800.0), &[]), None);
    }
}
