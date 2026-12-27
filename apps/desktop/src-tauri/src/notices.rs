//! The one way the app shows a system notification, whoever sends it. A Mac's go through UNUserNotificationCenter, the
//! centre their permission is read and asked through (always_on.rs): macOS takes the older NSUserNotificationCenter,
//! which the notification plugin sends through, from no app that has used the new one, and drops what it sends without
//! a word to the app. Windows and Linux send through the plugin.

use serde_json::{json, Value};
use tauri::{AppHandle, Url};
use tauri_plugin_notification::{Action, ActionType, NotificationExt};

/// The Stop button's action, and the kind of notification that has it.
const STOP: &str = "stop";
const STOP_KIND: &str = "device-stop";

pub struct Notice {
    title: String,
    body: String,
    /// What it carries for its click: `url`, the page that opens (none: the app comes forward by itself), and `stop`,
    /// what its Stop button stops.
    carries: Value,
    /// The Stop button's label; none, no button.
    stop: Option<String>,
}

impl Notice {
    pub fn new(title: impl Into<String>, body: impl Into<String>) -> Self {
        Notice { title: title.into(), body: body.into(), carries: json!({}), stop: None }
    }

    /// The page its click opens.
    pub fn opens(mut self, url: &Url) -> Self {
        self.carries["url"] = json!(url.as_str());
        self
    }

    /// A Stop button, with what it stops.
    pub fn stops(mut self, label: String, what: Value) -> Self {
        self.carries["stop"] = what;
        self.stop = Some(label);
        self
    }
}

/// Shows it, silent, from any thread; nothing waits for the system.
pub fn show(app: &AppHandle, notice: Notice) {
    #[cfg(target_os = "macos")]
    if mac::show(app, &notice) {
        return;
    }
    let mut builder = app.notification().builder().title(notice.title).body(notice.body);
    if let Some(label) = notice.stop {
        let kind = ActionType::builder(STOP_KIND).actions(vec![Action::builder(STOP, label).build()]).build();
        let _ = app.notification().register_action_types(vec![kind]);
        builder = builder.action_type_id(STOP_KIND);
    }
    for (key, value) in notice.carries.as_object().into_iter().flatten() {
        builder = builder.extra(key.as_str(), value);
    }
    let _ = builder.show();
}

/// Hears what the person does with the app's notifications: a click (`tap`) or a button
/// (`main_window::notice_acted`). Before the app runs: macOS gives the click that opened the app to whoever hears it by
/// the end of its launch, and to nobody after.
pub fn listen(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    mac::listen(app);
    let handle = app.clone();
    // With this the plugin reports every click here, and the app may not come forward by itself. Windows reports a
    // click only while the toast is on screen, not from the Action Center: that one brings the app back where it was,
    // like its icon would.
    let _ = app.notification().on_action(move |acted| {
        let extra = |key: &str| acted.notification().and_then(|n| n.extra().get(key));
        crate::main_window::notice_acted(&handle, acted.action_id(), extra("url"), extra("stop"));
    });
}

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{c_char, CStr, CString};
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, SystemTime};

    use block2::{Block, RcBlock};
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::runtime::{AnyObject, AnyProtocol, ClassBuilder, NSObject, Sel};
    use objc2::{class, msg_send, sel, ClassType};
    use serde_json::Value;
    use tauri::AppHandle;

    use super::{Notice, STOP, STOP_KIND};
    use crate::always_on::mac::{center, request};

    /// `UNNotificationDefaultActionIdentifier`: the click on the notification itself.
    const CLICK: &str = "com.apple.UNNotificationDefaultActionIdentifier";
    /// `UNNotificationPresentationOptionList | Banner`: on screen while the app is in front too, with no sound.
    const PRESENT: usize = 1 << 3 | 1 << 4;
    /// The one key of a notification's `userInfo`: what it carries, as JSON.
    const CARRIES: &str = "carries";
    /// macOS's question stays on screen until it is answered: what waited longer for it is no news (a call that rang).
    const NEWS_FOR: Duration = Duration::from_secs(60);

    /// The app the delegate's methods, which carry nothing of ours, act in.
    static APP: OnceLock<AppHandle> = OnceLock::new();

    /// An NSString, autoreleased.
    fn ns(text: &str) -> *mut AnyObject {
        let text = CString::new(text.replace('\0', "")).unwrap_or_default();
        // SAFETY: NUL-terminated UTF-8 that lives for the call; the string copies it.
        unsafe { msg_send![class!(NSString), stringWithUTF8String: text.as_ptr()] }
    }

    /// SAFETY: `text` is an NSString or nil, alive for the call.
    unsafe fn string(text: *mut AnyObject) -> Option<String> {
        if text.is_null() {
            return None;
        }
        let utf8: *const c_char = msg_send![text, UTF8String];
        (!utf8.is_null()).then(|| CStr::from_ptr(utf8).to_string_lossy().into_owned())
    }

    /// `userNotificationCenter:willPresentNotification:withCompletionHandler:`: without it macOS shows nothing while
    /// the app is the one in use, with its window closed too.
    extern "C-unwind" fn will_present(
        _this: *mut AnyObject,
        _cmd: Sel,
        _center: *mut AnyObject,
        _notification: *mut AnyObject,
        done: *const Block<dyn Fn(usize)>,
    ) {
        // SAFETY: the framework's block, alive for the call.
        if let Some(done) = unsafe { done.as_ref() } {
            done.call((PRESENT,));
        }
    }

    /// `userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:`: a click or a button, also of a
    /// notification an earlier run of the app sent, which opens it.
    extern "C-unwind" fn did_receive(
        _this: *mut AnyObject,
        _cmd: Sel,
        _center: *mut AnyObject,
        response: *mut AnyObject,
        done: *const Block<dyn Fn()>,
    ) {
        // SAFETY: a UNNotificationResponse and the framework's block, both alive for the call; `userInfo` is as
        // `show` made it, and any other value there is no string of the key.
        unsafe {
            let action: *mut AnyObject = msg_send![response, actionIdentifier];
            let notification: *mut AnyObject = msg_send![response, notification];
            let request: *mut AnyObject = msg_send![notification, request];
            let content: *mut AnyObject = msg_send![request, content];
            let info: *mut AnyObject = msg_send![content, userInfo];
            let carries: *mut AnyObject = msg_send![info, objectForKey: ns(CARRIES)];
            let carries: Value = string(carries).and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
            let action = match string(action).as_deref() {
                Some(CLICK) => "tap",
                Some(STOP) => STOP,
                _ => "",
            };
            if let Some(app) = APP.get() {
                crate::main_window::notice_acted(app, action, carries.get("url"), carries.get("stop"));
            }
            if let Some(done) = done.as_ref() {
                done.call(());
            }
        }
    }

    pub fn listen(app: &AppHandle) {
        let Some(center) = center() else { return };
        let _ = APP.set(app.clone());
        let Some(mut builder) = ClassBuilder::new(c"AgentesNotices", NSObject::class()) else { return };
        if let Some(protocol) = AnyProtocol::get(c"UNUserNotificationCenterDelegate") {
            builder.add_protocol(protocol);
        }
        // SAFETY: the protocol's own signatures: objects, a block, no answer.
        unsafe {
            builder.add_method(
                sel!(userNotificationCenter:willPresentNotification:withCompletionHandler:),
                will_present as extern "C-unwind" fn(_, _, _, _, _),
            );
            builder.add_method(
                sel!(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:),
                did_receive as extern "C-unwind" fn(_, _, _, _, _),
            );
        }
        let class = builder.register();
        // SAFETY: a plain NSObject subclass; the center holds its delegate weakly, so this one is never let go.
        unsafe {
            let delegate: Option<Retained<AnyObject>> = msg_send![class, new];
            if let Some(delegate) = delegate {
                let _: () = msg_send![center, setDelegate: Retained::into_raw(delegate)];
            }
        }
    }

    /// The kind of notification with a Stop button, labelled in the app's language: named again with each one, as the
    /// language may have changed.
    ///
    /// SAFETY: `center` is the shared center; the framework's own factories, with the types they declare.
    unsafe fn stop_button(center: *mut AnyObject, label: &str) {
        let action: *mut AnyObject =
            msg_send![class!(UNNotificationAction), actionWithIdentifier: ns(STOP), title: ns(label), options: 0_usize];
        let actions: *mut AnyObject = msg_send![class!(NSArray), arrayWithObject: action];
        let none: *mut AnyObject = msg_send![class!(NSArray), array];
        let kind: *mut AnyObject = msg_send![
            class!(UNNotificationCategory),
            categoryWithIdentifier: ns(STOP_KIND),
            actions: actions,
            intentIdentifiers: none,
            options: 0_usize
        ];
        let kinds: *mut AnyObject = msg_send![class!(NSSet), setWithObject: kind];
        let _: () = msg_send![center, setNotificationCategories: kinds];
    }

    /// One that isn't shown leaves its reason in the app's log, the same one once, with the permission as it reads:
    /// macOS says the same of a person's no and of an app it doesn't take.
    fn dropped(app: &AppHandle, why: &str) {
        static LAST: Mutex<String> = Mutex::new(String::new());
        let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
        if *last == why {
            return;
        }
        *last = why.to_string();
        let (app, why) = (app.clone(), why.to_string());
        // Not here, on the framework's queue: the permission's read waits for an answer of its own.
        std::thread::spawn(move || {
            let reads = crate::always_on::notify_status();
            crate::health::note(&app, &format!("macOS shows no notification: {why} (the permission: {reads:?})"));
        });
    }

    /// SAFETY: `error` is an NSError or nil, alive for the call.
    unsafe fn reason(error: *mut AnyObject) -> String {
        if error.is_null() {
            return "no reason given".into();
        }
        string(msg_send![error, localizedDescription]).unwrap_or_default()
    }

    /// Sends it.
    fn add(app: &AppHandle, request: &AnyObject) {
        let Some(center) = center() else { return };
        let app = app.clone();
        let answer = RcBlock::new(move |error: *mut AnyObject| {
            if !error.is_null() {
                // SAFETY: an NSError alive for the call.
                dropped(&app, &unsafe { reason(error) });
            }
        });
        // SAFETY: the shared center and a UNNotificationRequest; the framework copies the block and calls it once.
        unsafe {
            let _: () = msg_send![center, addNotificationRequest: request, withCompletionHandler: &*answer];
        }
    }

    /// False outside the app's bundle (a development build), which macOS has no notifications for.
    pub fn show(app: &AppHandle, notice: &Notice) -> bool {
        let Some(center) = center() else { return false };
        autoreleasepool(|_| {
            // SAFETY: the framework's classes and setters with the types they declare; the center and what it is
            // given may be used on any thread, and the block keeps the request until it is sent.
            let sent: Option<Retained<AnyObject>> = unsafe {
                let content: Option<Retained<AnyObject>> = msg_send![class!(UNMutableNotificationContent), new];
                let Some(content) = content else { return };
                let _: () = msg_send![&*content, setTitle: ns(&notice.title)];
                let _: () = msg_send![&*content, setBody: ns(&notice.body)];
                let carries = ns(&notice.carries.to_string());
                let info: *mut AnyObject =
                    msg_send![class!(NSDictionary), dictionaryWithObject: carries, forKey: ns(CARRIES)];
                let _: () = msg_send![&*content, setUserInfo: info];
                if let Some(label) = &notice.stop {
                    stop_button(center, label);
                    let _: () = msg_send![&*content, setCategoryIdentifier: ns(STOP_KIND)];
                }
                let id: *mut AnyObject = msg_send![class!(NSUUID), UUID];
                let id: *mut AnyObject = msg_send![id, UUIDString];
                let now: *mut AnyObject = std::ptr::null_mut();
                msg_send![class!(UNNotificationRequest), requestWithIdentifier: id, content: &*content, trigger: now]
            };
            let Some(sent) = sent else { return };
            let app = app.clone();
            // Asks only while the person never answered (an update may have macOS forget it; the question closed is a
            // no to macOS), and answers at once from then on: the first thing worth telling is when they see why. The
            // wall clock: `Instant` stops while the Mac sleeps, and the question may wait through a night.
            let since = SystemTime::now();
            request(move |allowed, error| {
                if !allowed {
                    // SAFETY: the framework's NSError or nil, alive for the call.
                    dropped(&app, &unsafe { reason(error) });
                } else if since.elapsed().is_ok_and(|waited| waited < NEWS_FOR) {
                    add(&app, &sent);
                } else {
                    dropped(&app, "it was allowed too long after it came");
                }
            });
        });
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_notice_carries_its_page_and_what_its_button_stops() {
        let page: Url = "https://app.agentes.chat/org/o1/c/c1?m=9".parse().unwrap();
        let notice = Notice::new("Ana", "The draft is ready").opens(&page);
        assert_eq!(notice.carries, json!({ "url": "https://app.agentes.chat/org/o1/c/c1?m=9" }));
        assert_eq!(notice.stop, None);
        let what = json!({ "server": "https://app.agentes.chat", "orgId": "o1", "phoneId": "p1" });
        let notice = notice.stops("Stop".into(), what.clone());
        assert_eq!((notice.stop.as_deref(), &notice.carries["stop"]), (Some("Stop"), &what));
        // The app's own words alone: its click only brings the app.
        assert_eq!(Notice::new("agentes.chat", "Still running").carries, json!({}));
    }

    #[test]
    fn nothing_else_sends_through_the_plugin() {
        // On a Mac it would show nothing.
        let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut others: Vec<String> = std::fs::read_dir(src)
            .unwrap()
            .flatten()
            .filter(|f| std::fs::read_to_string(f.path()).is_ok_and(|text| text.contains("NotificationExt")))
            .map(|f| f.file_name().to_string_lossy().into_owned())
            .collect();
        others.sort();
        assert_eq!(others, ["notices.rs"]);
    }
}
