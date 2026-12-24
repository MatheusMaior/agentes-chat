//! The main window's social sign-in on macOS (`/desktop/sign-in`, ADR 0036) in the system's sign-in sheet
//! (ASWebAuthenticationSession) instead of a browser tab. The system runs it in the person's default browser where that
//! browser takes it (Safari otherwise), with that browser's cookies, so an account already signed in there is offered;
//! Google and Apple allow it, unlike an embedded web view. The page's last step goes to
//! `agenteschat://desktop/signed-in` (apps/web DesktopSignInPage.tsx), which ends the session: the sheet closes itself,
//! with no tab left behind and no "open this app?" question. When the sheet can't start, the browser as before.

use std::cell::{Cell, RefCell};
use std::ffi::CString;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;

use block2::RcBlock;
use objc2::rc::{Allocated, Retained};
use objc2::runtime::{AnyClass, AnyObject, AnyProtocol, Bool, ClassBuilder, NSObject, Sel};
use objc2::{msg_send, sel, ClassType};
use tauri::{AppHandle, Manager, Url};
use tauri_plugin_opener::OpenerExt;

// ASWebAuthenticationSession's framework, which nothing else in the app links.
#[link(name = "AuthenticationServices", kind = "framework")]
extern "C" {}

/// A session's id, so the end of one cancelled by a newer one never takes the newer one with it.
static NEXT: AtomicU64 = AtomicU64::new(0);

/// The session open now: its id, itself and its presentation context provider (which it holds only weakly).
type Open = (u64, Retained<AnyObject>, Retained<AnyObject>);

thread_local! {
    /// The session open now, kept alive until it ends (the system drops one nobody holds). Main thread only.
    static SESSION: RefCell<Option<Open>> = const { RefCell::new(None) };
    /// The window the sheet shows over (`presentationAnchorForWebAuthenticationSession:`). Main thread only.
    static ANCHOR: Cell<*mut AnyObject> = const { Cell::new(std::ptr::null_mut()) };
}

/// `presentationAnchorForWebAuthenticationSession:`: the main window, which lives as long as the app.
extern "C-unwind" fn anchor(_this: *mut AnyObject, _cmd: Sel, _session: *mut AnyObject) -> *mut AnyObject {
    ANCHOR.with(Cell::get)
}

/// The presentation context provider: an NSObject subclass answering the one method above.
fn provider_class() -> Option<&'static AnyClass> {
    static CLASS: OnceLock<Option<&'static AnyClass>> = OnceLock::new();
    *CLASS.get_or_init(|| {
        let mut builder = ClassBuilder::new(c"AgentesSignInSheetAnchor", NSObject::class())?;
        if let Some(protocol) = AnyProtocol::get(c"ASWebAuthenticationPresentationContextProviding") {
            builder.add_protocol(protocol);
        }
        // SAFETY: the selector takes an ASWebAuthenticationSession and returns an NSWindow (or nil), both objects.
        unsafe {
            builder.add_method(
                sel!(presentationAnchorForWebAuthenticationSession:),
                anchor as extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> *mut AnyObject,
            );
        }
        Some(builder.register())
    })
}

/// `url` (the server's `/desktop/sign-in`) in the sheet, from any thread; in the browser when there is no sheet.
pub fn open(app: &AppHandle, url: Url) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if !start(&handle, &url) {
            let _ = handle.opener().open_url(url.as_str(), None::<&str>);
        }
    });
}

/// The session `id` forgotten, if it is still the one open.
fn forget(id: u64) {
    let gone = SESSION.with(|s| {
        let mut open = s.borrow_mut();
        if open.as_ref().is_some_and(|(at, _, _)| *at == id) {
            open.take()
        } else {
            None
        }
    });
    drop(gone);
}

/// On the main thread: false when the system has no sheet for it (the caller opens the browser).
fn start(app: &AppHandle, url: &Url) -> bool {
    let Some(window) = app.get_webview_window(crate::main_window::LABEL) else { return false };
    let Ok(ns_window) = window.ns_window() else { return false };
    let (Some(session_class), Some(provider_class)) = (AnyClass::get(c"ASWebAuthenticationSession"), provider_class())
    else {
        return false;
    };
    let (Ok(address), Ok(scheme)) = (CString::new(url.as_str()), CString::new(crate::deep_link::SCHEME)) else {
        return false;
    };
    // Another sign-in started over this one (the page's "Open the browser again"): the first one goes.
    cancel();
    ANCHOR.with(|a| a.set(ns_window as *mut AnyObject));

    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let back = app.clone();
    let done = RcBlock::new(move |callback: *mut AnyObject, error: *mut AnyObject| {
        // The page's last step reached the app's link: the sheet is gone, the app comes forward. A cancel (the person
        // closed the sheet) leaves the window where it waits, with its own way to start again.
        if !callback.is_null() && error.is_null() {
            let app = back.clone();
            std::thread::spawn(move || crate::open_app(&app));
        }
        let _ = back.run_on_main_thread(move || forget(id));
    });

    // SAFETY: on the main thread, as AppKit and AuthenticationServices need. The strings are NUL-terminated and live
    // for the calls; NSString copies them and NSURL keeps its own. The session copies the block and calls it once.
    unsafe {
        let Some(ns_string) = AnyClass::get(c"NSString") else { return false };
        let Some(ns_url) = AnyClass::get(c"NSURL") else { return false };
        let text: *mut AnyObject = msg_send![ns_string, stringWithUTF8String: address.as_ptr()];
        let scheme: *mut AnyObject = msg_send![ns_string, stringWithUTF8String: scheme.as_ptr()];
        if text.is_null() || scheme.is_null() {
            return false;
        }
        let page: *mut AnyObject = msg_send![ns_url, URLWithString: text];
        if page.is_null() {
            return false;
        }
        let made: Allocated<AnyObject> = msg_send![session_class, alloc];
        let session: Option<Retained<AnyObject>> =
            msg_send![made, initWithURL: page, callbackURLScheme: scheme, completionHandler: &*done];
        let provider: Option<Retained<AnyObject>> = msg_send![provider_class, new];
        let (Some(session), Some(provider)) = (session, provider) else { return false };
        let _: () = msg_send![&*session, setPresentationContextProvider: &*provider];
        let started: Bool = msg_send![&*session, start];
        if !started.as_bool() {
            return false;
        }
        SESSION.with(|s| *s.borrow_mut() = Some((id, session, provider)));
    }
    true
}

/// The sheet, if one is open, closed once the window signed itself in: a server whose page never sends the app's link
/// (one from before `signedInLink`) would leave it open on its done page.
pub fn close(app: &AppHandle) {
    let _ = app.run_on_main_thread(cancel);
}

/// The session open now, if any, cancelled: its block runs with a cancel and brings nothing forward.
fn cancel() {
    let Some((_, session, _)) = SESSION.with(|s| s.borrow_mut().take()) else { return };
    // SAFETY: a live ASWebAuthenticationSession, on the main thread.
    unsafe {
        let _: () = msg_send![&*session, cancel];
    }
}
