//! The Dock: the app is in it while one of its windows shows, and leaves it for the menu bar while it runs in the
//! background (background.rs; the bundle is a regular app, so it can be kept in the Dock). Its badge shows what
//! waits on the person (the number, or a dot when there is only unread), and it bounces once when something new
//! waits while the app isn't in front. Windows shows the same on the taskbar button (an overlay dot) and Linux on the
//! launcher, where the desktop supports it.

use std::sync::Mutex;

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, UserAttentionType};

use crate::main_window;

#[derive(Default)]
pub struct Dock {
    /// What the badge showed last: `(waiting, unread)`, `None` before first set.
    last: Mutex<Option<(u32, u32)>>,
}

/// What the badge says: the count (99+ past 99), a dot for unread only, nothing otherwise.
#[cfg_attr(target_os = "linux", allow(dead_code))]
pub fn label(waiting: u32, unread: u32) -> Option<String> {
    match (waiting, unread) {
        (0, 0) => None,
        (0, _) => Some("•".into()),
        (n, _) if n > 99 => Some("99+".into()),
        (n, _) => Some(n.to_string()),
    }
}

/// The taskbar's overlay on Windows: a dot (16 × 16), rasterized once and reused.
// ponytail: a dot, not the number; digit overlays (one image per count, 9+) when people ask for the count.
#[cfg(target_os = "windows")]
fn dot() -> tauri::image::Image<'static> {
    use std::sync::OnceLock;
    const N: u32 = 16;
    static RGBA: OnceLock<Vec<u8>> = OnceLock::new();
    let rgba = RGBA.get_or_init(|| {
        let mut rgba = vec![0u8; (N * N * 4) as usize];
        for y in 0..N {
            for x in 0..N {
                let (dx, dy) = (x as f32 - 7.5, y as f32 - 7.5);
                if dx * dx + dy * dy <= 49.0 {
                    let i = ((y * N + x) * 4) as usize;
                    rgba[i..i + 4].copy_from_slice(&[214, 52, 52, 255]);
                }
            }
        }
        rgba
    });
    tauri::image::Image::new(rgba.as_slice(), N, N)
}

/// The site's counts (`this_mac` `badge`): the badge, a bounce when more waits than before, and the popover's
/// "3 waiting for you".
pub fn set_badge(app: &AppHandle, waiting: u32, unread: u32) {
    let more = {
        // The state outlives the lock (a temporary `State` would be dropped while still borrowed).
        let dock = app.state::<Dock>();
        let mut last = dock.last.lock().unwrap_or_else(|e| e.into_inner());
        if *last == Some((waiting, unread)) {
            return;
        }
        let prev_waiting = last.map_or(0, |(w, _)| w);
        *last = Some((waiting, unread));
        waiting > prev_waiting
    };
    let _ = app.emit_to("popover", "badge://counts", json!({ "waiting": waiting, "unread": unread }));
    let Some(window) = app.get_window(main_window::LABEL).or_else(|| app.get_window("popover")) else { return };
    #[cfg(target_os = "macos")]
    let _ = window.set_badge_label(label(waiting, unread));
    #[cfg(target_os = "linux")]
    let _ = window.set_badge_count((waiting > 0).then_some(i64::from(waiting)));
    #[cfg(target_os = "windows")]
    let _ = window.set_overlay_icon(label(waiting, unread).map(|_| dot()));
    let in_front = app
        .get_window(main_window::LABEL)
        .and_then(|w| w.is_focused().ok())
        .unwrap_or(false);
    if more && !in_front {
        let _ = window.request_user_attention(Some(UserAttentionType::Informational));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn badge_labels() {
        assert_eq!(label(0, 0), None);
        assert_eq!(label(0, 7), Some("•".into()));
        assert_eq!(label(3, 7), Some("3".into()));
        assert_eq!(label(120, 0), Some("99+".into()));
    }
}
