//! Windows: a tap of Alt (or F10) in a window of the app's, which has no menu to open. The key goes to WebView2's
//! browser process, which asks our window for its menu and waits for the answer. Left to the system, the window enters a
//! menu mode nobody sees, and that wait lasts as long as it does. A question asked of WebView2 meanwhile (the page's
//! cookies, read every minute and as the window comes to the front) waits for the browser process in turn, and takes
//! the very keys and clicks that would end the menu: the app and its page stand still for good
//! (https://github.com/tauri-apps/muda/issues/462).

use tauri::Window;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::{ReplyMessage, SC_KEYMENU, WM_SYSCOMMAND};

/// The low four bits of a system command are the system's own.
const COMMAND: usize = 0xFFF0;

pub fn attach(window: &Window) {
    let Ok(hwnd) = window.hwnd() else { return };
    let hwnd = hwnd.0 as isize;
    let _ = window.run_on_main_thread(move || {
        // SAFETY: on the thread that owns the window, which lives as long as the app; the procedure below is static.
        let _ = unsafe { SetWindowSubclass(HWND(hwnd as *mut _), Some(procedure), 1, 0) };
    });
}

unsafe extern "system" fn procedure(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    _data: usize,
) -> LRESULT {
    if message == WM_SYSCOMMAND && wparam.0 & COMMAND == SC_KEYMENU as usize {
        // The key alone, with no letter.
        if lparam.0 == 0 {
            return LRESULT(0);
        }
        // Alt+Space, the window's own menu: the browser process has its answer before it opens.
        let _ = ReplyMessage(LRESULT(0));
    }
    DefSubclassProc(window, message, wparam, lparam)
}
