//! The shell's own settings (W-1): a small JSON file in the app's config
//! directory (`%APPDATA%\ai.klorn.desktop.win\shell-settings.json`), read once
//! at start, written whenever the page or the tray changes one.
//!
//! Every new behaviour of the 2026-12 redesign sits behind one of these, and
//! all but two, which the founder decided, default to what the shell did
//! before (CLAUDE.md doctrine: new behaviour ships OFF):
//!
//! | key               | default      | why                                          |
//! |-------------------|--------------|----------------------------------------------|
//! | quickAskEnabled   | true         | founder decision F3 (2026-12-15): ON         |
//! | quickAskShortcut  | Ctrl+Alt+K   | F3; changeable, checked by `hotkey::parse`    |
//! | windowChrome      | see `DEFAULT_CHROME` | founder decision F4; Settings has both |
//! | toastActions      | false        | W-4 Later / Done / Join / Snooze buttons      |
//! | trayUpNext        | true         | founder decision §2.1: tray Up next ON        |
//!
//! `windowChromeChosen` says that a person picked the frame. Until 0.4.0 the
//! default was `system`, no screen offered another, and saving any setting
//! wrote it down: an unmarked `system` is that old default, not a choice.
//!
//! Two environment variables override a stored value for one run, so a build
//! can be tried without touching the file: `KLORN_WIN_CHROME=system|mica|custom`
//! and `KLORN_TOAST_ACTIONS=1|0`. They are never written back.
//!
//! The page reads and patches settings through `get_shell_settings` /
//! `set_shell_settings`; a patch is validated field by field and an unknown
//! field refuses the whole patch.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime, State};

use crate::hotkey;

pub const FILE_NAME: &str = "shell-settings.json";
pub const CHROME_ENV: &str = "KLORN_WIN_CHROME";
pub const TOAST_ACTIONS_ENV: &str = "KLORN_TOAST_ACTIONS";

/// The frame of a window nobody chose one for.
pub const DEFAULT_CHROME: WindowChrome = WindowChrome::System;

/// How the main window's frame is drawn (W-2).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WindowChrome {
    /// Windows' own title bar, untouched — what the shell always did.
    System,
    /// Windows' own title bar and caption buttons, Mica behind them, dark
    /// mode following the OS theme.
    Mica,
    /// Klorn's 48px title bar with search, drawn by the page; Snap Layouts
    /// kept by a native overlay on the maximize button (chrome.rs).
    Custom,
}

impl WindowChrome {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "system" => Some(Self::System),
            "mica" => Some(Self::Mica),
            "custom" => Some(Self::Custom),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ShellSettings {
    pub quick_ask_enabled: bool,
    pub quick_ask_shortcut: String,
    pub window_chrome: WindowChrome,
    /// A person picked `window_chrome`; false for the default.
    pub window_chrome_chosen: bool,
    pub toast_actions: bool,
    pub tray_up_next: bool,
}

impl Default for ShellSettings {
    fn default() -> Self {
        Self {
            quick_ask_enabled: true,
            quick_ask_shortcut: hotkey::DEFAULT_QUICK_ASK.to_string(),
            window_chrome: DEFAULT_CHROME,
            window_chrome_chosen: false,
            toast_actions: false,
            tray_up_next: true,
        }
    }
}

/// Settings from the file's text. A file that does not parse, or a field
/// that does not, reads as the default for that field, so a hand-edited or
/// half-written file can never stop the shell from starting. Pure.
pub fn parse(raw: Option<&str>) -> ShellSettings {
    let mut settings = raw
        .and_then(|text| serde_json::from_str::<serde_json::Value>(text).ok())
        .map(|value| {
            let mut out = ShellSettings::default();
            let get = |key: &str| value.get(key);
            if let Some(v) = get("quickAskEnabled").and_then(|v| v.as_bool()) {
                out.quick_ask_enabled = v;
            }
            if let Some(v) = get("quickAskShortcut").and_then(|v| v.as_str()) {
                out.quick_ask_shortcut = v.to_string();
            }
            out.window_chrome_chosen = get("windowChromeChosen")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if let Some(v) = get("windowChrome")
                .and_then(|v| v.as_str())
                .and_then(WindowChrome::parse)
                // An unmarked `system` is the old default (module docs).
                .filter(|v| out.window_chrome_chosen || *v != WindowChrome::System)
            {
                out.window_chrome = v;
            }
            if let Some(v) = get("toastActions").and_then(|v| v.as_bool()) {
                out.toast_actions = v;
            }
            if let Some(v) = get("trayUpNext").and_then(|v| v.as_bool()) {
                out.tray_up_next = v;
            }
            out
        })
        .unwrap_or_default();
    settings.quick_ask_shortcut = hotkey::parse(&settings.quick_ask_shortcut)
        .map(|accel| accel.canonical())
        .unwrap_or_else(|_| hotkey::DEFAULT_QUICK_ASK.to_string());
    settings
}

/// The settings this run uses: the stored ones with the environment's
/// one-run overrides applied. Pure.
pub fn with_env(
    mut settings: ShellSettings,
    chrome: Option<&str>,
    toast_actions: Option<&str>,
) -> ShellSettings {
    if let Some(chrome) = chrome.and_then(WindowChrome::parse) {
        settings.window_chrome = chrome;
    }
    match toast_actions.map(|v| v.trim().to_ascii_lowercase()) {
        Some(v) if v == "1" || v == "true" => settings.toast_actions = true,
        Some(v) if v == "0" || v == "false" => settings.toast_actions = false,
        _ => {}
    }
    settings
}

/// A change the page asks for. Absent fields stay as they are; an unknown
/// field refuses the whole patch.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SettingsPatch {
    pub quick_ask_enabled: Option<bool>,
    pub quick_ask_shortcut: Option<String>,
    pub window_chrome: Option<WindowChrome>,
    pub toast_actions: Option<bool>,
    pub tray_up_next: Option<bool>,
}

/// The settings after `patch`, or why it was refused. Pure.
pub fn apply_patch(current: &ShellSettings, patch: &SettingsPatch) -> Result<ShellSettings, String> {
    let mut next = current.clone();
    if let Some(v) = patch.quick_ask_enabled {
        next.quick_ask_enabled = v;
    }
    if let Some(raw) = &patch.quick_ask_shortcut {
        next.quick_ask_shortcut = hotkey::parse(raw)?.canonical();
    }
    if let Some(v) = patch.window_chrome {
        next.window_chrome = v;
        next.window_chrome_chosen = true;
    }
    if let Some(v) = patch.toast_actions {
        next.toast_actions = v;
    }
    if let Some(v) = patch.tray_up_next {
        next.tray_up_next = v;
    }
    Ok(next)
}

/// What `set_shell_settings` answers.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SettingsUpdate {
    pub settings: ShellSettings,
    /// The window frame is chosen when the window is built: a change to
    /// `windowChrome` shows after Klorn restarts.
    pub restart_required: bool,
}

/// The managed state: the settings this run uses and where they live.
pub struct SettingsState {
    current: Mutex<ShellSettings>,
    path: Option<PathBuf>,
    /// The frame the main window was built with (chrome changes need a restart).
    started_with: WindowChrome,
}

impl SettingsState {
    pub fn new(current: ShellSettings, path: Option<PathBuf>) -> Self {
        let started_with = current.window_chrome;
        Self {
            current: Mutex::new(current),
            path,
            started_with,
        }
    }

    fn slot(&self) -> MutexGuard<'_, ShellSettings> {
        self.current
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn get(&self) -> ShellSettings {
        self.slot().clone()
    }

    fn replace(&self, next: ShellSettings) -> Result<(), String> {
        if let Some(path) = &self.path {
            save(path, &next)?;
        }
        *self.slot() = next;
        Ok(())
    }
}

fn save(path: &Path, settings: &ShellSettings) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    // Write then rename, so a crash mid-write never leaves half a file.
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// Load the settings file (or the defaults) and apply this run's overrides.
pub fn load<R: Runtime>(app: &AppHandle<R>) -> SettingsState {
    let path = app
        .path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join(FILE_NAME));
    let raw = path
        .as_ref()
        .and_then(|p| std::fs::read_to_string(p).ok());
    let stored = parse(raw.as_deref());
    let chrome = std::env::var(CHROME_ENV).ok();
    let toast = std::env::var(TOAST_ACTIONS_ENV).ok();
    SettingsState::new(with_env(stored, chrome.as_deref(), toast.as_deref()), path)
}

#[tauri::command]
pub fn get_shell_settings(state: State<'_, SettingsState>) -> ShellSettings {
    state.get()
}

#[tauri::command]
pub fn set_shell_settings<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, SettingsState>,
    patch: SettingsPatch,
) -> Result<SettingsUpdate, String> {
    let current = state.get();
    let next = apply_patch(&current, &patch)?;
    // The shortcut first: if Windows refuses it (another app holds it), the
    // stored value stays what works.
    hotkey::reconcile(&app, &current, &next)?;
    state.replace(next.clone())?;
    crate::tray::refresh(&app);
    Ok(SettingsUpdate {
        restart_required: next.window_chrome != state.started_with,
        settings: next,
    })
}

/// The tray's "Quick Ask shortcut" check item.
pub fn set_quick_ask_enabled<R: Runtime>(app: &AppHandle<R>, enabled: bool) -> Result<(), String> {
    let state = app.state::<SettingsState>();
    let current = state.get();
    let next = apply_patch(
        &current,
        &SettingsPatch {
            quick_ask_enabled: Some(enabled),
            ..SettingsPatch::default()
        },
    )?;
    hotkey::reconcile(app, &current, &next)?;
    state.replace(next)?;
    // The web app's Settings switch reads its own copy (bridge.js).
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.eval(quick_ask_pref_script(enabled));
    }
    Ok(())
}

/// Script that stores the Quick Ask choice where the web app's Settings
/// switch reads it (`klorn.quickAsk.enabled`, "1" / "0"). Pure.
pub fn quick_ask_pref_script(enabled: bool) -> String {
    let value = if enabled { "1" } else { "0" };
    format!("try{{localStorage.setItem(\"klorn.quickAsk.enabled\",\"{value}\")}}catch(e){{}}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tray_writes_the_web_apps_quick_ask_key() {
        assert_eq!(
            quick_ask_pref_script(false),
            r#"try{localStorage.setItem("klorn.quickAsk.enabled","0")}catch(e){}"#
        );
        assert!(quick_ask_pref_script(true).contains(r#","1")"#));
    }

    #[test]
    fn a_missing_or_broken_file_reads_as_the_defaults() {
        let defaults = ShellSettings::default();
        assert_eq!(parse(None), defaults);
        assert_eq!(parse(Some("")), defaults);
        assert_eq!(parse(Some("{not json")), defaults);
        assert_eq!(parse(Some("[]")), defaults);
    }

    #[test]
    fn the_defaults_are_the_founder_decisions_and_the_old_behaviour() {
        let d = ShellSettings::default();
        assert!(d.quick_ask_enabled, "F3: Quick Ask ON by default");
        assert_eq!(d.quick_ask_shortcut, "Ctrl+Alt+K");
        assert_eq!(d.window_chrome, DEFAULT_CHROME);
        assert!(!d.window_chrome_chosen);
        assert!(!d.toast_actions, "toast buttons are opt-in");
        assert!(d.tray_up_next, "§2.1: tray Up next ON");
    }

    #[test]
    fn stored_values_are_read_field_by_field() {
        let s = parse(Some(
            r#"{"quickAskEnabled":false,"quickAskShortcut":"ctrl+shift+space","windowChrome":"custom","toastActions":true,"trayUpNext":"yes"}"#,
        ));
        assert!(!s.quick_ask_enabled);
        // An unusable shortcut falls back to the default, not to nothing.
        assert_eq!(s.quick_ask_shortcut, "Ctrl+Alt+K");
        assert_eq!(s.window_chrome, WindowChrome::Custom);
        assert!(s.toast_actions);
        // A wrong type keeps that field's default.
        assert!(s.tray_up_next);
    }

    #[test]
    fn the_old_default_frame_is_not_a_choice() {
        // What 0.4.0 wrote when somebody only turned Quick Ask off.
        let old = r#"{"quickAskEnabled":false,"quickAskShortcut":"Ctrl+Alt+K","windowChrome":"system","toastActions":false,"trayUpNext":true}"#;
        let s = parse(Some(old));
        assert_eq!(s.window_chrome, DEFAULT_CHROME);
        assert!(!s.window_chrome_chosen);
        assert!(!s.quick_ask_enabled, "the other settings stay");
        // Edited into the file by hand.
        let s = parse(Some(r#"{"windowChrome":"mica"}"#));
        assert_eq!(s.window_chrome, WindowChrome::Mica);
    }

    #[test]
    fn going_back_to_the_windows_title_bar_lasts() {
        let patch: SettingsPatch = serde_json::from_str(r#"{"windowChrome":"system"}"#).unwrap();
        let chosen = apply_patch(&ShellSettings::default(), &patch).unwrap();
        assert!(chosen.window_chrome_chosen);
        let read = parse(Some(&serde_json::to_string(&chosen).unwrap()));
        assert_eq!(read.window_chrome, WindowChrome::System);
        // …also after another setting is changed and saved.
        let other: SettingsPatch = serde_json::from_str(r#"{"trayUpNext":false}"#).unwrap();
        let next = apply_patch(&read, &other).unwrap();
        let read = parse(Some(&serde_json::to_string(&next).unwrap()));
        assert_eq!(read.window_chrome, WindowChrome::System);
    }

    #[test]
    fn a_stored_shortcut_is_kept_in_canonical_form() {
        let s = parse(Some(r#"{"quickAskShortcut":"shift+ctrl+j"}"#));
        assert_eq!(s.quick_ask_shortcut, "Ctrl+Shift+J");
    }

    #[test]
    fn the_environment_overrides_one_run() {
        let base = ShellSettings::default();
        let s = with_env(base.clone(), Some("MICA"), Some("1"));
        assert_eq!(s.window_chrome, WindowChrome::Mica);
        assert!(s.toast_actions);
        let s = with_env(s, Some("bogus"), Some("0"));
        assert_eq!(s.window_chrome, WindowChrome::Mica);
        assert!(!s.toast_actions);
        assert_eq!(with_env(base.clone(), None, Some("maybe")), base);
    }

    #[test]
    fn a_patch_changes_only_what_it_names() {
        let current = ShellSettings::default();
        let patch: SettingsPatch =
            serde_json::from_str(r#"{"toastActions":true,"quickAskShortcut":"alt+shift+q"}"#)
                .unwrap();
        let next = apply_patch(&current, &patch).unwrap();
        assert!(next.toast_actions);
        assert_eq!(next.quick_ask_shortcut, "Alt+Shift+Q");
        assert_eq!(next.window_chrome, current.window_chrome);
        assert_eq!(next.quick_ask_enabled, current.quick_ask_enabled);
    }

    #[test]
    fn a_patch_with_a_bad_shortcut_or_an_unknown_field_is_refused() {
        let current = ShellSettings::default();
        let patch = SettingsPatch {
            quick_ask_shortcut: Some("K".into()),
            ..SettingsPatch::default()
        };
        assert!(apply_patch(&current, &patch).is_err());
        assert!(serde_json::from_str::<SettingsPatch>(r#"{"autostart":true}"#).is_err());
        assert!(serde_json::from_str::<SettingsPatch>(r#"{"windowChrome":"glass"}"#).is_err());
    }

    #[test]
    fn settings_round_trip_through_the_file_format() {
        let s = ShellSettings {
            quick_ask_enabled: false,
            quick_ask_shortcut: "Ctrl+Shift+K".into(),
            window_chrome: WindowChrome::Mica,
            window_chrome_chosen: true,
            toast_actions: true,
            tray_up_next: false,
        };
        let text = serde_json::to_string(&s).unwrap();
        assert!(text.contains("\"windowChrome\":\"mica\""));
        assert_eq!(parse(Some(&text)), s);
    }
}
