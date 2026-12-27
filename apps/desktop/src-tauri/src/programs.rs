//! Local program setup before a workspace exists and from this computer's settings. Only the app's own
//! layer can ask. The bundled runner owns the packages, verified downloads and readiness checks.

use std::process::Command;
use std::sync::{Mutex, TryLockError};
use std::time::Duration;

use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::local_server::{app_window, runner_binary};

static INSTALL: Mutex<()> = Mutex::new(());

/// A program is being installed now.
pub(crate) fn installing() -> bool {
    matches!(INSTALL.try_lock(), Err(TryLockError::WouldBlock))
}

/// The manual install buttons in ProgramHelp. No arbitrary path, query or redirect parameter.
pub(crate) fn is_program_page(url: &str) -> bool {
    matches!(
        url,
        "https://brew.sh/"
            | "https://git-scm.com/downloads/win"
            | "https://learn.microsoft.com/windows/package-manager/winget/"
            | "https://www.google.com/chrome/"
    )
}

/// Empty checks all. System tools and the Linux desktop can share one permission prompt. Each other
/// download is its own step so the person can see what failed and retry only that one.
fn valid_request(install: &[String]) -> bool {
    match install {
        [] => true,
        [one] => matches!(
            one.as_str(),
            "tools"
                | "desktop"
                | "browser"
                | "claude"
                | "codex"
                | "cursor"
                | "opencode"
                | "grok"
                | "antigravity"
                | "devin"
        ),
        [a, b] => a == "tools" && b == "desktop",
        _ => false,
    }
}

// A partial check must not look like "nothing missing" and silently skip the user's choices.
fn report(stdout: &str, install: &[String]) -> Result<Value, String> {
    let report: Value = serde_json::from_str(stdout).map_err(|_| "bad program report")?;
    let rows = report.as_array().ok_or("missing programs")?;
    let has = |id: &str| {
        let mut entries = rows.iter().filter(|row| row["id"].as_str() == Some(id));
        let state = entries.next().and_then(|row| row["state"].as_str());
        matches!(
            state,
            Some("ready" | "download" | "manual" | "apt" | "brew" | "winget")
        ) && entries.next().is_none()
    };
    let complete = if install.is_empty() {
        ["tools", "browser", "claude", "codex"].into_iter().all(has)
            && (!cfg!(target_os = "linux") || has("desktop"))
    } else {
        install.iter().all(|id| has(id))
    };
    if !complete {
        return Err("incomplete program report".into());
    }
    Ok(report)
}

#[tauri::command]
pub async fn app_programs(
    app: AppHandle,
    webview: tauri::Webview,
    install: Vec<String>,
) -> Result<Value, String> {
    app_window(&webview, &["main-app"])?;
    if !valid_request(&install) {
        return Err("unknown program".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let checking = install.is_empty();
        let _guard = if checking {
            None
        } else {
            Some(INSTALL.try_lock().map_err(|_| "already installing")?)
        };
        let mut command = Command::new(runner_binary().ok_or("missing runner")?);
        command.arg("app-programs").args(&install);
        let wait = Duration::from_secs(if checking { 60 } else { 45 * 60 });
        let ran = crate::run_program(&mut command, wait, &|| {
            app.state::<crate::runners::Runners>().is_quitting()
        })
        .map_err(|_| "couldn't check programs")?;
        if ran.code != Some(0) || ran.cut.is_some() {
            return Err("programs did not finish".to_string());
        }
        // Never return a log line or the package manager's output to the web view.
        report(&ran.out, &install)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn check_and_install_expect_different_reports() {
        let one = r#"[{"id":"codex","state":"ready"}]"#;
        assert!(report(one, &["codex".into()]).is_ok());
        assert!(report(one, &[]).is_err());
        assert!(report(one, &["claude".into()]).is_err());
        assert!(report("Done", &["codex".into()]).is_err());
        assert!(report(r#"[{"id":"codex","state":"done"}]"#, &["codex".into()]).is_err());
        let all = r#"[{"id":"codex","state":"download"},{"id":"claude","state":"ready"},
            {"id":"tools","state":"brew"},{"id":"browser","state":"ready"},{"id":"desktop","state":"manual"}]"#;
        assert!(report(all, &[]).is_ok());
    }

    #[test]
    fn manual_install_pages_are_exact() {
        assert!(is_program_page("https://brew.sh/"));
        assert!(is_program_page("https://git-scm.com/downloads/win"));
        assert!(is_program_page("https://www.google.com/chrome/"));
        assert!(is_program_page(
            "https://learn.microsoft.com/windows/package-manager/winget/"
        ));
        assert!(!is_program_page("https://brew.sh.example.com/"));
        assert!(!is_program_page(
            "https://www.google.com/chrome/?next=example.com"
        ));
    }

    #[test]
    fn only_named_programs_reach_the_bundled_binary() {
        assert!(valid_request(&[]));
        assert!(valid_request(&["codex".into()]));
        assert!(valid_request(&["tools".into(), "desktop".into()]));
        for arg in ["--home", "git", "tools --help", "/bin/sh", "install", ""] {
            assert!(!valid_request(&[arg.into()]));
            assert!(!valid_request(&["tools".into(), arg.into()]));
        }
    }
}
