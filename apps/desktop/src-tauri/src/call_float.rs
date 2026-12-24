//! A call over everything (the site's "Pop out" in a call): the main window itself becomes a small window, always on
//! top, that the site fills with the call alone, and comes back as it was. The main window keeps the call because its
//! page holds the call's media: a second window would be a second page with no call in it.

use std::sync::{Mutex, MutexGuard};

use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Size};

/// The floating window's size, and the least it may be resized to.
pub const SIZE: (f64, f64) = (360.0, 270.0);
const MIN: (f64, f64) = (280.0, 210.0);
/// The main window's own least size (main_window.rs), put back when the call comes back to it.
const MAIN_MIN: (f64, f64) = (960.0, 600.0);
/// Room kept between the floating window and the screen's edges.
const MARGIN: f64 = 16.0;

/// Where the main window was before it floated (logical points), and whether it was maximized; none while it doesn't.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub maximized: bool,
}

#[derive(Default)]
pub struct Floating(pub Mutex<Option<Frame>>);

/// The main window floats for a call now: its frame isn't the one to remember (window_state.rs).
pub fn is_on(app: &AppHandle) -> bool {
    app.try_state::<Floating>().is_some_and(|f| kept(&f).is_some())
}

/// The kept frame, locked for a moment only: the window's own events read it on the main thread (`is_on`), and every
/// question to the window waits for that thread, so a question asked with the lock held stops the app for good.
fn kept(state: &Floating) -> MutexGuard<'_, Option<Frame>> {
    state.0.lock().unwrap_or_else(|e| e.into_inner())
}

/// Where the floating window goes: the bottom right corner of the screen it is on, inside the margins.
pub fn corner(screen: (f64, f64, f64, f64)) -> (f64, f64) {
    let (x, y, width, height) = screen;
    (x + width - SIZE.0 - MARGIN, y + height - SIZE.1 - MARGIN)
}

/// Floats the main window small and on top (`on`), or puts it back where and as it was.
pub fn set(app: &AppHandle, on: bool) -> Result<(), String> {
    let window = app.get_window(crate::main_window::LABEL).ok_or("no main window")?;
    let state = app.state::<Floating>();
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    if on {
        if kept(&state).is_some() {
            return Ok(());
        }
        if crate::main_window::in_full_screen(&window) {
            let _ = window.set_fullscreen(false);
        }
        let maximized = window.is_maximized().unwrap_or(false);
        if maximized {
            let _ = window.unmaximize();
        }
        let position = window.outer_position().map_err(|e| e.to_string())?.to_logical::<f64>(scale);
        let size = window.inner_size().map_err(|e| e.to_string())?.to_logical::<f64>(scale);
        // A second press meanwhile keeps the first one's frame, never the small window's.
        kept(&state).get_or_insert(Frame {
            x: position.x,
            y: position.y,
            width: size.width,
            height: size.height,
            maximized,
        });
        let screen = window
            .current_monitor()
            .ok()
            .flatten()
            .map(|m| {
                let at = m.position().to_logical::<f64>(m.scale_factor());
                let size = m.size().to_logical::<f64>(m.scale_factor());
                (at.x, at.y, size.width, size.height)
            })
            .unwrap_or((0.0, 0.0, 1280.0, 800.0));
        let (x, y) = corner(screen);
        window.set_min_size(Some(Size::Logical(LogicalSize::new(MIN.0, MIN.1)))).map_err(|e| e.to_string())?;
        window.set_size(LogicalSize::new(SIZE.0, SIZE.1)).map_err(|e| e.to_string())?;
        window.set_position(LogicalPosition::new(x, y)).map_err(|e| e.to_string())?;
        window.set_always_on_top(true).map_err(|e| e.to_string())?;
        return Ok(());
    }
    let Some(frame) = kept(&state).take() else { return Ok(()) };
    let _ = window.set_always_on_top(false);
    let _ = window.set_min_size(Some(Size::Logical(LogicalSize::new(MAIN_MIN.0, MAIN_MIN.1))));
    let _ = window.set_size(LogicalSize::new(frame.width, frame.height));
    let _ = window.set_position(LogicalPosition::new(frame.x, frame.y));
    if frame.maximized {
        let _ = window.maximize();
    }
    let _ = window.set_focus();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_floating_window_sits_in_the_screens_bottom_right_corner() {
        assert_eq!(corner((0.0, 0.0, 1512.0, 949.0)), (1512.0 - 360.0 - 16.0, 949.0 - 270.0 - 16.0));
        // A second screen to the left of the first.
        assert_eq!(corner((-1920.0, 0.0, 1920.0, 1080.0)), (-360.0 - 16.0, 1080.0 - 270.0 - 16.0));
    }

    #[test]
    fn the_main_windows_least_size_is_put_back() {
        let source = include_str!("main_window.rs");
        assert!(source.contains(&format!(".min_inner_size({:.1}, {:.1})", MAIN_MIN.0, MAIN_MIN.1)));
    }
}
