//! Klorn's own title bar is used only while the page really shows it (W-2).
//!
//! The page draws the bar and its buttons work through the shell's IPC, so a
//! window that shows anything else (WebView2's error page without a network, a
//! server that does not answer) would have no way to be moved or closed. The
//! page therefore says when its bar is up (`chrome_control("barShown")`,
//! bridge.js). Until it does, each new page has `WAIT`; after that the window
//! gets Windows' own title bar, and gives it up again once the bar is there.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::chrome::SnapOverlay;

/// How long a new page may take to show the bar before Windows' own appears.
pub const WAIT: Duration = Duration::from_secs(2);

/// Which page load is current, and whether its bar is up.
#[derive(Default)]
pub struct BarWatch {
    load: AtomicU64,
    shown: AtomicBool,
}

impl BarWatch {
    /// A new page: its number, for `missing`.
    fn begin(&self) -> u64 {
        self.shown.store(false, Ordering::SeqCst);
        self.load.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn shown(&self) {
        self.shown.store(true, Ordering::SeqCst);
    }

    /// Whether that page is still the current one and has shown no bar.
    fn missing(&self, load: u64) -> bool {
        self.load.load(Ordering::SeqCst) == load && !self.shown.load(Ordering::SeqCst)
    }
}

/// A page starts loading in the main window: Windows' title bar if it shows no
/// bar in time. Only for the custom frame.
pub fn expect(app: &AppHandle) {
    wait(app, begin(app));
}

/// The window is about to be built: its wait starts with `wait`, once it is there.
pub fn begin(app: &AppHandle) -> u64 {
    app.state::<BarWatch>().begin()
}

/// Windows' title bar if page load `load` shows no bar in time.
pub fn wait(app: &AppHandle, load: u64) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(WAIT);
        let main = app.clone();
        let _ = app.run_on_main_thread(move || {
            if main.state::<BarWatch>().missing(load) {
                windows_bar(&main, true);
            }
        });
    });
}

/// The page's bar is up and its buttons reach the shell.
pub fn shown(app: &AppHandle) {
    app.state::<BarWatch>().shown();
    windows_bar(app, false);
}

fn windows_bar(app: &AppHandle, on: bool) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    if win.is_decorated().unwrap_or(on) != on {
        if let Err(err) = win.set_decorations(on) {
            eprintln!("[bar] could not change the window frame: {err}");
        }
    }
    app.state::<SnapOverlay>().position(&win);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_without_a_bar_is_noticed() {
        let watch = BarWatch::default();
        let first = watch.begin();
        assert!(watch.missing(first));
        watch.shown();
        assert!(!watch.missing(first));
        // The next page starts over, and the old page's wait no longer counts.
        let second = watch.begin();
        assert!(watch.missing(second));
        assert!(!watch.missing(first));
    }
}
