//! The one system-wide shortcut (W-6, founder decision F3): Ctrl+Alt+K opens
//! the Quick Ask window from anywhere in Windows. ON by default, can be turned
//! off (tray, or `set_shell_settings`) and changed to another combination.
//!
//! Registered from Rust only: no global-shortcut plugin command is granted to
//! the remote origin (capabilities/*.json), so a page can never register keys
//! of its own. A new combination is checked here before Windows sees it:
//!
//! - two or three of Ctrl / Alt / Shift, at least one of them Ctrl or Alt —
//!   a single modifier (Ctrl+K) would steal an everyday key from every app;
//! - then one letter, digit or F1–F12;
//! - never the Windows key (Win+… belongs to the OS), never Space (Ctrl+Space,
//!   Shift+Alt and Space chords switch the Korean / Chinese input method,
//!   platform-design-system.md §6.5), never Alt+F4.
//!
//! Windows refuses a combination another app already registered
//! (`RegisterHotKey`), and that refusal comes back as an error, so a change
//! to a taken combination is refused and the working one stays. A
//! combination taken *after* Klorn registered it cannot be detected — the
//! settings copy says so.

use tauri::{AppHandle, Runtime};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::settings::ShellSettings;

pub const DEFAULT_QUICK_ASK: &str = "Ctrl+Alt+K";

/// A checked combination.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Accelerator {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    /// "K", "7", "F5".
    pub key: String,
}

impl Accelerator {
    /// "Ctrl+Alt+K": modifiers in Windows' own order, then the key.
    pub fn canonical(&self) -> String {
        let mut parts: Vec<&str> = Vec::new();
        if self.ctrl {
            parts.push("Ctrl");
        }
        if self.alt {
            parts.push("Alt");
        }
        if self.shift {
            parts.push("Shift");
        }
        parts.push(&self.key);
        parts.join("+")
    }

    /// The same combination in the global-shortcut plugin's key names
    /// ("ctrl+alt+KeyK", "ctrl+shift+Digit7", "alt+shift+F9").
    pub fn plugin_string(&self) -> String {
        let mut parts: Vec<String> = Vec::new();
        if self.ctrl {
            parts.push("ctrl".into());
        }
        if self.alt {
            parts.push("alt".into());
        }
        if self.shift {
            parts.push("shift".into());
        }
        let key = if self.key.len() == 1 && self.key.as_bytes()[0].is_ascii_digit() {
            format!("Digit{}", self.key)
        } else if self.key.len() == 1 {
            format!("Key{}", self.key)
        } else {
            self.key.clone()
        };
        parts.push(key);
        parts.join("+")
    }
}

fn key_name(raw: &str) -> Option<String> {
    let upper = raw.to_ascii_uppercase();
    let bytes = upper.as_bytes();
    if bytes.len() == 1 && (bytes[0].is_ascii_uppercase() || bytes[0].is_ascii_digit()) {
        return Some(upper);
    }
    let digits = upper.strip_prefix('F')?;
    let plain = !digits.is_empty()
        && digits.len() <= 2
        && !digits.starts_with('0')
        && digits.bytes().all(|b| b.is_ascii_digit());
    let n: u8 = digits.parse().ok().filter(|_| plain)?;
    (1..=12).contains(&n).then(|| format!("F{n}"))
}

/// Parse and check a combination typed as "Ctrl+Alt+K" (any case, any
/// modifier order, spaces ignored). Pure.
pub fn parse(raw: &str) -> Result<Accelerator, String> {
    let compact: String = raw.chars().filter(|c| !c.is_whitespace()).collect();
    if compact.is_empty() || compact.len() > 32 {
        return Err("Enter a shortcut such as Ctrl+Alt+K.".into());
    }
    let mut acc = Accelerator {
        ctrl: false,
        alt: false,
        shift: false,
        key: String::new(),
    };
    let parts: Vec<&str> = compact.split('+').collect();
    let (key, modifiers) = parts.split_last().ok_or("Enter a shortcut such as Ctrl+Alt+K.")?;
    for m in modifiers {
        let flag = match m.to_ascii_lowercase().as_str() {
            "ctrl" | "control" => &mut acc.ctrl,
            "alt" => &mut acc.alt,
            "shift" => &mut acc.shift,
            "win" | "super" | "meta" | "cmd" | "command" => {
                return Err("The Windows key is reserved for Windows.".into())
            }
            _ => return Err(format!("\"{m}\" is not a modifier (use Ctrl, Alt or Shift).")),
        };
        if *flag {
            return Err("Each modifier can appear once.".into());
        }
        *flag = true;
    }
    if key.eq_ignore_ascii_case("space") {
        return Err("Space chords switch the input language; choose a letter.".into());
    }
    acc.key = key_name(key).ok_or("Use a letter, a digit or F1–F12 as the key.")?;
    let count = [acc.ctrl, acc.alt, acc.shift].iter().filter(|m| **m).count();
    if count < 2 || !(acc.ctrl || acc.alt) {
        return Err("Use two modifiers, including Ctrl or Alt (for example Ctrl+Alt+K).".into());
    }
    if acc.alt && acc.key == "F4" {
        return Err("Alt+F4 closes windows.".into());
    }
    Ok(acc)
}

fn shortcut_for(accel: &str) -> Result<Shortcut, String> {
    let checked = parse(accel)?;
    checked
        .plugin_string()
        .parse::<Shortcut>()
        .map_err(|e| format!("{e}"))
}

/// The plugin, with the one handler every registered shortcut shares: a key
/// press opens (or, when it is in front, hides) Quick Ask.
pub fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, _shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                crate::quick::toggle(app);
            }
        })
        .build()
}

/// Register the start-up shortcut. A failure (taken by another app) is
/// logged and leaves Quick Ask reachable from the tray.
pub fn install<R: Runtime>(app: &AppHandle<R>, settings: &ShellSettings) {
    if !settings.quick_ask_enabled {
        return;
    }
    match shortcut_for(&settings.quick_ask_shortcut) {
        Ok(shortcut) => {
            if let Err(err) = app.global_shortcut().register(shortcut) {
                eprintln!(
                    "[hotkey] {} is unavailable: {err}",
                    settings.quick_ask_shortcut
                );
            }
        }
        Err(err) => eprintln!("[hotkey] {err}"),
    }
}

/// Move the registration from `current` to `next`. When Windows refuses the
/// new combination the old one is registered again and the error returned.
pub fn reconcile<R: Runtime>(
    app: &AppHandle<R>,
    current: &ShellSettings,
    next: &ShellSettings,
) -> Result<(), String> {
    let was = current
        .quick_ask_enabled
        .then(|| current.quick_ask_shortcut.clone());
    let will = next
        .quick_ask_enabled
        .then(|| next.quick_ask_shortcut.clone());
    if was == will {
        return Ok(());
    }
    let shortcuts = app.global_shortcut();
    if let Some(old) = &was {
        if let Ok(s) = shortcut_for(old) {
            let _ = shortcuts.unregister(s);
        }
    }
    let Some(new) = will else {
        return Ok(());
    };
    let attempt = shortcut_for(&new).and_then(|s| {
        shortcuts
            .register(s)
            .map_err(|_| format!("{new} is already used by another app. Choose another shortcut."))
    });
    if attempt.is_err() {
        if let Some(old) = was.and_then(|old| shortcut_for(&old).ok()) {
            let _ = shortcuts.register(old);
        }
    }
    attempt
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_default_is_ctrl_alt_k() {
        assert_eq!(parse(DEFAULT_QUICK_ASK).unwrap().canonical(), "Ctrl+Alt+K");
    }

    #[test]
    fn any_case_and_order_reads_canonically() {
        for raw in ["ctrl+alt+k", "Alt+Ctrl+K", " CONTROL + alt + k "] {
            assert_eq!(parse(raw).unwrap().canonical(), "Ctrl+Alt+K", "{raw}");
        }
        assert_eq!(parse("shift+ctrl+f9").unwrap().canonical(), "Ctrl+Shift+F9");
        assert_eq!(parse("Alt+Shift+7").unwrap().canonical(), "Alt+Shift+7");
        assert_eq!(parse("Ctrl+Alt+Shift+Q").unwrap().canonical(), "Ctrl+Alt+Shift+Q");
    }

    #[test]
    fn one_modifier_or_shift_alone_is_refused() {
        for raw in ["Ctrl+K", "Alt+K", "Shift+K", "K", "Ctrl+Shift", ""] {
            assert!(parse(raw).is_err(), "{raw}");
        }
        // Two modifiers, but neither Ctrl nor Alt: impossible with three
        // modifier kinds, kept as a guard for the rule itself.
        assert!(parse("Shift+Shift+K").is_err());
    }

    #[test]
    fn os_and_input_method_keys_are_refused() {
        for raw in [
            "Win+Alt+K",
            "Ctrl+Super+K",
            "Ctrl+Alt+Space",
            "Ctrl+Shift+Space",
            "Ctrl+Alt+F4",
            "Ctrl+Alt+F13",
            "Ctrl+Alt+F0",
            "Ctrl+Alt+F01",
            "Ctrl+Alt+Enter",
            "Ctrl+Alt+가",
            "Ctrl+Alt+KK",
            "Ctrl+Ctrl+K",
            "Ctrl+Hyper+K",
        ] {
            assert!(parse(raw).is_err(), "{raw}");
        }
    }

    #[test]
    fn the_plugin_gets_its_own_key_names() {
        assert_eq!(parse("Ctrl+Alt+K").unwrap().plugin_string(), "ctrl+alt+KeyK");
        assert_eq!(parse("Ctrl+Shift+7").unwrap().plugin_string(), "ctrl+shift+Digit7");
        assert_eq!(parse("Alt+Shift+F9").unwrap().plugin_string(), "alt+shift+F9");
    }

    #[test]
    fn every_valid_combination_is_one_the_plugin_accepts() {
        for raw in ["Ctrl+Alt+K", "Ctrl+Shift+7", "Alt+Shift+F12", "Ctrl+Alt+Shift+Z"] {
            assert!(shortcut_for(raw).is_ok(), "{raw}");
        }
    }

    #[test]
    fn overlong_input_is_refused() {
        assert!(parse(&format!("Ctrl+Alt+{}", "K".repeat(40))).is_err());
    }
}
