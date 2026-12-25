//! Whose a folder is. `~/.agentes` (the server here, `local_server.rs`) and `~/.agentes-runner/orgs` (this computer's
//! connections, `runners.rs`) have fixed names, so another app built on agentes.chat may keep its own data in the same
//! places, and leaves it there when it is uninstalled. An owner key or a connection in them says nothing about who made
//! it: this app opens what is its own, and asks before it opens the rest (ADR 0066 §9).
//!
//! What this app makes from now on carries its identifier (`STAMP`). For what was made before there was a stamp, the
//! folder's own files tell: the `.env` names the app that wrote it, and each copy of the server kept there carries its
//! app's web page.

use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

/// The identifier of the app that made the folder.
const STAMP: &str = "made-by";
/// This app's name, as the head of `.env` and the web page's title start with it.
const NAME: &str = "agentes.chat";
/// How much of a file is read for the name in it: `<title>` is in the page's first lines.
const HEAD: u64 = 16 * 1024;

fn head(path: &Path) -> Option<String> {
    let mut bytes = Vec::new();
    fs::File::open(path).ok()?.take(HEAD).read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// Marks `dir` as made by the app `id`.
pub fn stamp(dir: &Path, id: &str) -> io::Result<()> {
    if stamped(dir).as_deref() == Some(id) {
        return Ok(());
    }
    fs::write(dir.join(STAMP), id)
}

/// The app `dir` is marked with, when it is.
pub fn stamped(dir: &Path) -> Option<String> {
    let id = fs::read_to_string(dir.join(STAMP)).ok()?.trim().to_string();
    (!id.is_empty()).then_some(id)
}

/// The app a `.env`'s first line says it is of (`# <app> on this computer, run by the <app> app`); None for any other
/// line: a person may have rewritten the file.
fn env_app(env: &str) -> Option<&str> {
    let (app, rest) = env.lines().next()?.strip_prefix("# ")?.split_once(" on this computer")?;
    rest.starts_with(", run by the ").then_some(app)
}

/// The page's title: the last `<title>` before the first `</title>`, since a comment above it may name the tag.
fn page_title(html: &str) -> Option<&str> {
    let title = html.split_once("</title>")?.0.rsplit_once("<title>")?.1.trim();
    (!title.is_empty()).then_some(title)
}

/// Whether the page at `path` is another app's; one that isn't there or has no title says nothing.
fn others_page(path: &Path) -> bool {
    head(path).as_deref().and_then(page_title).is_some_and(|title| !title.starts_with(NAME))
}

/// Whether the server's data folder is another app's, seen from the app `id`. `env`: its settings. `page`: the web page
/// of the copy of the server it ran last. That copy comes first: an app that took over a folder made by this one ran it
/// with its own. `before`: the pages of the other copies there. This app opened such data before it could tell, and
/// kept that app's copy as its previous one; the `.env` may still say `NAME`, from an app that didn't change that line.
pub fn others_server(folder: &Path, env: &Path, page: Option<&Path>, before: &[PathBuf], id: &str) -> bool {
    if page.is_some_and(others_page) {
        return true;
    }
    if let Some(app) = stamped(folder) {
        return app != id;
    }
    if before.iter().any(|page| others_page(page)) {
        return true;
    }
    head(env).as_deref().and_then(env_app).is_some_and(|app| app != NAME)
}

/// Whether a computer's connection in `dir`, to `server`, is the app `id`'s: made by it, or, with no stamp, to a server
/// it opens (`servers`). One it leaves alone stays on disk, and works again once the person opens its server here.
pub fn own_home(dir: &Path, server: Option<&str>, servers: &[String], id: &str) -> bool {
    match stamped(dir) {
        Some(app) => app == id,
        None => server.is_some_and(|server| servers.iter().any(|s| s == server)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "chat.agentes.desktop";

    struct Data(PathBuf);

    impl Data {
        /// A server's folder whose `.env` and last copy of the server name these apps.
        fn new(test: &str, env: &str, page: &str) -> Data {
            let dir = std::env::temp_dir().join(format!("agentes-ownership-{test}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join(".env"), format!("# {env} on this computer, run by the {env} app. Help:\nPORT=4310\n")).unwrap();
            fs::write(dir.join("index.html"), format!("<head>\n<title>{page}</title>\n</head>")).unwrap();
            Data(dir)
        }
        fn others(&self) -> bool {
            others_server(&self.0, &self.0.join(".env"), Some(&self.0.join("index.html")), &[self.0.join("before.html")], ID)
        }
    }

    impl Drop for Data {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn what_another_app_left_is_not_this_app_s() {
        assert!(Data::new("left", "Acme", "Acme").others());
        assert!(Data::new("adopted", "Acme", "agentes.chat").others(), "this app ran it before it could tell");
        assert!(Data::new("took-over", "agentes.chat", "Acme").others(), "made here, then run by the other app");
    }

    #[test]
    fn data_opened_here_before_this_app_could_tell_is_asked_about_once() {
        let data = Data::new("opened", "agentes.chat", "agentes.chat · Your team and your agents");
        fs::write(data.0.join("before.html"), "<title>Acme</title>").unwrap();
        assert!(data.others());
        stamp(&data.0, ID).unwrap();
        assert!(!data.others(), "the person said to use it");
    }

    #[test]
    fn an_install_from_before_the_stamp_opens_without_a_question() {
        let data = Data::new("ours", "agentes.chat", "agentes.chat · Your team and your agents");
        assert!(!data.others());
        // A person's own .env, and a copy that isn't there: nothing says it is another app's.
        fs::write(data.0.join(".env"), "PORT=4310\n").unwrap();
        fs::remove_file(data.0.join("index.html")).unwrap();
        assert!(!data.others());
    }

    #[test]
    fn data_the_person_kept_is_this_app_s_until_another_app_runs_it() {
        let data = Data::new("kept", "Acme", "agentes.chat");
        stamp(&data.0, ID).unwrap();
        assert!(!data.others());
        fs::write(data.0.join("index.html"), "<title>Acme</title>").unwrap();
        assert!(data.others());
        fs::remove_file(data.0.join("index.html")).unwrap();
        stamp(&data.0, "app.example.desktop").unwrap();
        assert!(data.others());
    }

    /// The names this app is told by are the ones it writes: a page renamed without `NAME` would ask every person
    /// whether their own data is theirs.
    #[test]
    fn this_app_s_own_page_and_settings_name_it() {
        let page = include_str!("../../../web/index.html");
        assert!(page_title(page).unwrap().starts_with(NAME));
        assert!(page.find("</title>").unwrap() < HEAD as usize);
        assert_eq!(env_app(crate::local_server::ENV_HEADER), Some(NAME));
    }

    #[test]
    fn a_connection_another_app_left_runs_only_once_its_server_is_opened_here() {
        let data = Data::new("home", "Acme", "Acme");
        let (dir, server) = (&data.0, Some("https://acme.example.com"));
        let opened = vec!["https://acme.example.com".to_string()];
        assert!(!own_home(dir, server, &[], ID));
        assert!(own_home(dir, server, &opened, ID));
        // Paired here through a link, with a server the app doesn't open.
        stamp(dir, ID).unwrap();
        assert!(own_home(dir, server, &[], ID));
        stamp(dir, "app.example.desktop").unwrap();
        assert!(!own_home(dir, server, &opened, ID));
    }
}
