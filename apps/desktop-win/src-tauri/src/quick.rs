//! Quick Ask (W-6, founder decision F3): a small window that the global
//! shortcut (hotkey.rs, Ctrl+Alt+K by default) or the tray opens over
//! whatever the user is doing — Spotlight / Raycast style. It loads
//! `/assistant/quick`, a compact Assistant that answers but never approves:
//! anything that would send, delete or forward hands off to the main window
//! ("Open in Klorn", `quick_handoff`).
//!
//! Shown only when called: Esc (the page calls `quick_hide`), a second press
//! of the shortcut, or focus moving elsewhere hides it. Built once, then kept
//! hidden, so the next call is instant and the conversation stays on screen.
//! No frame, no taskbar button, always on top; its page runs only the quick
//! route (capabilities/quick.json grants it nothing else).

use tauri::{AppHandle, Manager, Runtime, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Window};

use crate::bridge::{self, Role, APP_ORIGIN};
use crate::settings::{SettingsState, WindowChrome};
use crate::{strings, tray};

pub const LABEL: &str = "quick";
pub const PATH: &str = "/assistant/quick";
/// Where a handoff opens the conversation (the Assistant page).
pub const HANDOFF_PATH: &str = "/chat";
const WIDTH: f64 = 640.0;
const HEIGHT: f64 = 460.0;

/// The page the window loads. Pure.
pub fn quick_url() -> Option<Url> {
    Url::parse(APP_ORIGIN).ok()?.join(PATH).ok()
}

/// A conversation id a handoff may name (uuid / cuid characters). Pure.
pub fn conversation_id(raw: Option<&str>) -> Option<String> {
    let id = raw?;
    let valid = (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    valid.then(|| id.to_string())
}

fn build<R: Runtime>(app: &AppHandle<R>) -> Result<WebviewWindow<R>, String> {
    let url = quick_url().ok_or("bad quick url")?;
    let settings = app.state::<SettingsState>().get();
    let script = bridge::script(Role::Quick, &settings, WindowChrome::System, strings::current());
    WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(url))
        .title("Klorn Quick Ask")
        .inner_size(WIDTH, HEIGHT)
        .min_inner_size(420.0, 300.0)
        .decorations(false)
        .shadow(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .center()
        .disable_drag_drop_handler()
        .initialization_script(script)
        .build()
        .map_err(|e| e.to_string())
}

/// Show Quick Ask, building it on first use, and put the cursor in it.
pub fn show<R: Runtime>(app: &AppHandle<R>) {
    let win = match app.get_webview_window(LABEL) {
        Some(win) => win,
        None => match build(app) {
            Ok(win) => win,
            Err(err) => {
                eprintln!("[quick] could not open Quick Ask: {err}");
                return;
            }
        },
    };
    let _ = win.show();
    let _ = win.unminimize();
    let _ = win.set_focus();
    let _ = win.eval(bridge::dispatch_script("quick-open", &serde_json::Value::Null));
}

/// The shortcut: open Quick Ask, or hide it when it is already in front.
pub fn toggle<R: Runtime>(app: &AppHandle<R>) {
    if let Some(win) = app.get_webview_window(LABEL) {
        let in_front = win.is_visible().unwrap_or(false) && win.is_focused().unwrap_or(false);
        if in_front {
            let _ = win.hide();
            return;
        }
    }
    show(app);
}

/// Esc in the page. Quick window only.
#[tauri::command]
pub fn quick_hide<R: Runtime>(window: Window<R>) -> Result<(), String> {
    if window.label() != LABEL {
        return Err("not the Quick Ask window".into());
    }
    window.hide().map_err(|e| e.to_string())
}

/// "Open in Klorn": hide Quick Ask and bring the main window forward; with a
/// conversation, open the Assistant page on it (the quick page has already
/// stored it as the Assistant's current conversation, which the main window
/// reads on load). Quick window only.
#[tauri::command]
pub fn quick_handoff<R: Runtime>(
    app: AppHandle<R>,
    window: Window<R>,
    conversation: Option<String>,
) -> Result<(), String> {
    if window.label() != LABEL {
        return Err("not the Quick Ask window".into());
    }
    let _ = window.hide();
    tray::show_main(&app);
    if conversation_id(conversation.as_deref()).is_some() {
        if let (Some(main), Some(url)) = (
            app.get_webview_window("main"),
            Url::parse(APP_ORIGIN).ok().and_then(|o| o.join(HANDOFF_PATH).ok()),
        ) {
            main.navigate(url).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quick_ask_loads_its_own_route_on_the_app_origin() {
        assert_eq!(
            quick_url().unwrap().as_str(),
            "https://app.klorn.ai/assistant/quick"
        );
    }

    #[test]
    fn a_handoff_names_only_a_plain_conversation_id() {
        assert_eq!(
            conversation_id(Some("c0a8-12_z")).as_deref(),
            Some("c0a8-12_z")
        );
        for bad in ["", "a/b", "../x", "a b", "a'b", &"a".repeat(65)] {
            assert_eq!(conversation_id(Some(bad)), None, "{bad}");
        }
        assert_eq!(conversation_id(None), None);
    }
}
