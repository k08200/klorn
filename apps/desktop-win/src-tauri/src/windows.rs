//! Extra windows (W-5) and the custom title bar's caption buttons (W-2).
//!
//! **Pop-out reader.** `open_popout("mail", id)` — from the page's Ctrl+O on
//! an open mail (bridge.js) or any other caller in the main window — opens
//! that mail in its own window, labelled `reader-<id>` (one per mail: asking
//! again focuses it). The window loads `/email/<id>?popout=1` on the app
//! origin; the id passes the same check as a toast's page (`open_path`). The
//! page cannot create windows itself: no `create-webview-window` permission
//! is granted, only this command, and the reader windows get their own
//! narrower capability (capabilities/reader.json). Closing a reader closes it
//! for real (only the main window hides to the tray).
//!
//! **Caption buttons.** With the custom title bar the page draws minimize /
//! maximize / close; `chrome_control` carries them out for the main window,
//! and close hides to the tray exactly like the system close button.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Manager, Runtime, Url, WebviewUrl, WebviewWindowBuilder, Window};

use crate::banner::open_path;
use crate::bar;
use crate::bridge::{self, Role, API_ORIGIN, APP_ORIGIN};
use crate::settings::{SettingsState, WindowChrome};
use crate::strings;

pub const READER_PREFIX: &str = "reader-";

/// The mail id a pop-out may open, or None. Pure.
pub fn reader_id(kind: &str, id: &str) -> Option<String> {
    if kind != "mail" {
        return None;
    }
    open_path(Some(&format!("/email/{id}"))).map(|_| id.to_string())
}

/// The reader window's label for a checked id. Pure.
pub fn reader_label(id: &str) -> String {
    format!("{READER_PREFIX}{id}")
}

/// The page a reader window loads for a checked id. Pure.
pub fn reader_url(id: &str) -> Option<Url> {
    Url::parse(APP_ORIGIN)
        .ok()?
        .join(&format!("/email/{id}?popout=1"))
        .ok()
}

/// Where the main window may go; any other site opens in the system browser
/// (main.rs). A sign-in with Naver or Apple leaves the app through the API and
/// comes back to it, so until then its pages stay in this window: finished in
/// the browser, it would sign in the browser.
#[derive(Default)]
pub struct Stay {
    signing_in: AtomicBool,
}

impl Stay {
    /// Whether the window goes to `url` itself. An address that is not the
    /// web's (`about:blank`, a file the page made) is the page's own business.
    pub fn here(&self, url: &Url) -> bool {
        if !matches!(url.scheme(), "http" | "https") {
            return true;
        }
        let origin = url.origin().ascii_serialization();
        if origin == APP_ORIGIN {
            self.signing_in.store(false, Ordering::Relaxed);
            return true;
        }
        if origin == API_ORIGIN && url.path().starts_with("/api/auth/") {
            self.signing_in.store(true, Ordering::Relaxed);
            return true;
        }
        url.scheme() == "https" && self.signing_in.load(Ordering::Relaxed)
    }
}

/// What the custom title bar asks for. Pure.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Caption {
    /// The bar is on the page: bar.rs waits for this.
    BarShown,
    Minimize,
    ToggleMaximize,
    Close,
}

impl Caption {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "barShown" => Some(Self::BarShown),
            "minimize" => Some(Self::Minimize),
            "toggleMaximize" => Some(Self::ToggleMaximize),
            "close" => Some(Self::Close),
            _ => None,
        }
    }
}

/// Open (or focus) a pop-out reader. Async: creating a window from a
/// synchronous command deadlocks on Windows.
#[tauri::command]
pub async fn open_popout<R: Runtime>(
    app: AppHandle<R>,
    window: Window<R>,
    kind: String,
    id: String,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("pop-outs open from the main window".into());
    }
    let id = reader_id(&kind, &id).ok_or("not a mail id")?;
    let label = reader_label(&id);
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }
    let url = reader_url(&id).ok_or("bad reader url")?;
    let settings = app.state::<SettingsState>().get();
    let script = bridge::script(Role::Reader, &settings, WindowChrome::System, strings::current());
    WebviewWindowBuilder::new(&app, label, WebviewUrl::External(url))
        .title("Klorn")
        .inner_size(880.0, 900.0)
        .min_inner_size(480.0, 400.0)
        .disable_drag_drop_handler()
        .initialization_script(script)
        .build()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// The custom title bar's caption buttons. Main window only. Answers whether
/// the window is maximized: a new page's bar has no other way to know.
#[tauri::command]
pub fn chrome_control(window: Window, action: String) -> Result<bool, String> {
    if window.label() != "main" {
        return Err("only the main window has caption buttons".into());
    }
    let result = match Caption::parse(&action).ok_or("unknown caption action")? {
        Caption::BarShown => {
            bar::shown(window.app_handle());
            Ok(())
        }
        Caption::Minimize => window.minimize(),
        Caption::ToggleMaximize => {
            if window.is_maximized().unwrap_or(false) {
                window.unmaximize()
            } else {
                window.maximize()
            }
        }
        // Close-to-tray, as the system close button.
        Caption::Close => window.hide(),
    };
    result
        .map(|()| window.is_maximized().unwrap_or(false))
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_popout_opens_only_one_mail_by_id() {
        assert_eq!(reader_id("mail", "cm3abc_9-Z").as_deref(), Some("cm3abc_9-Z"));
        for bad in ["", "a/b", "a?x=1", "../today", "a'b", &"a".repeat(65)] {
            assert_eq!(reader_id("mail", bad), None, "{bad}");
        }
        assert_eq!(reader_id("compose", "x1"), None);
        assert_eq!(reader_id("window", "x1"), None);
    }

    #[test]
    fn one_reader_window_per_mail_on_the_app_origin() {
        assert_eq!(reader_label("x1"), "reader-x1");
        assert_eq!(
            reader_url("x1").unwrap().as_str(),
            "https://app.klorn.ai/email/x1?popout=1"
        );
    }

    #[test]
    fn only_the_web_app_stays_in_the_main_window() {
        let stay = Stay::default();
        let stays = |url: &str| stay.here(&Url::parse(url).unwrap());
        for app in [
            "https://app.klorn.ai/",
            "https://app.klorn.ai/email/x1?a=b",
            "about:blank",
            "blob:https://app.klorn.ai/0b1c",
        ] {
            assert!(stays(app), "{app}");
        }
        for other in [
            "https://klorn.ai/",
            "http://app.klorn.ai/",
            "https://app.klorn.ai:8443/",
            "https://api.klorn.ai/health",
            "https://api.klorn.ai.example.com/api/auth/naver/login",
            "https://app.klorn.ai.example.com/",
            "https://example.com/?u=https://app.klorn.ai",
        ] {
            assert!(!stays(other), "{other}");
        }
    }

    #[test]
    fn a_sign_in_stays_in_the_window_until_it_is_back() {
        let stay = Stay::default();
        let stays = |url: &str| stay.here(&Url::parse(url).unwrap());
        assert!(!stays("https://nid.example.com/login"));
        assert!(stays("https://api.klorn.ai/api/auth/naver/login?lb=x"));
        assert!(stays("https://nid.example.com/login"));
        assert!(!stays("http://nid.example.com/login"));
        assert!(stays("https://api.klorn.ai/api/auth/naver/callback?code=x"));
        assert!(stays("https://app.klorn.ai/auth/callback?code=x"));
        assert!(!stays("https://nid.example.com/login"));
    }

    #[test]
    fn caption_actions_are_a_closed_set() {
        assert_eq!(Caption::parse("barShown"), Some(Caption::BarShown));
        assert_eq!(Caption::parse("minimize"), Some(Caption::Minimize));
        assert_eq!(Caption::parse("toggleMaximize"), Some(Caption::ToggleMaximize));
        assert_eq!(Caption::parse("close"), Some(Caption::Close));
        assert_eq!(Caption::parse("quit"), None);
        assert_eq!(Caption::parse("setPosition"), None);
    }
}
