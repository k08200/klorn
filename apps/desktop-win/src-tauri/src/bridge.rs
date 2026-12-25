//! The bridge between the shell and the web app (W-1): one script, `bridge.js`,
//! injected into every Klorn window before the page's own scripts run
//! (`initialization_script`), with a per-window config object.
//!
//! What it gives the page (`window.__klornShell`, read-only):
//! - stamps on `<html>` before first paint: `data-shell="tauri"`,
//!   `data-os="win"`, `data-win-role="main|quick|reader"` and, with the custom
//!   frame, `data-win-chrome="custom"` (the web app's own pre-paint script
//!   stamps the first two as well; these make them right even before it runs);
//! - events from the shell as DOM events: `klorn-shell:<name>` on `window`,
//!   sent by `dispatch_script` (`quick-open`, `caption-max-hover`, ...);
//! - typed calls to the shell's own commands (settings, pop-outs, Quick Ask);
//! - the main window's tray feed: the one `needsYouCount`
//!   (`GET /api/today/needs-you`) and Up next (`GET /api/calendar/next`),
//!   polled every 60 s and on focus / reconnect, handed to `set_tray_state`;
//! - toast actions (W-4): Done / Later through the notification-action API
//!   (`POST /api/notification-actions/token`, then `/:id/done|later`), Join
//!   from the meeting's own checked link, Copy code by reading the code
//!   (`POST /api/notifications/desktop-verification-codes/:id`) for the shell's
//!   `copy_code`, or for `enter_code` when the shell asks (enter.rs);
//! - the custom title bar (W-2) when `windowChrome` is `custom`.
//!
//! The page's session is the page's: the bridge reads the same bearer token
//! the web app stores (`localStorage["klorn-token"]`) and calls the same API
//! origin. It never runs on another origin.

use serde::Serialize;

use crate::chrome::{
    css_hex, own_bar_supported, windows_build, BAR_DARK, BAR_LIGHT, CAPTION_W, TITLEBAR_H,
};
use crate::settings::{ShellSettings, WindowChrome};
use crate::strings::Strings;

/// The hosted web app: the only origin the capabilities expose IPC to.
pub const APP_ORIGIN: &str = "https://app.klorn.ai";
/// The API the hosted web app calls: its production API_BASE, the origin its
/// CSP lets a page connect to (docs/deploy/cloudflare-pages.md). Klorn's own
/// name, so the host behind it can move without a release
/// (docs/deploy/oracle-cloud.md).
pub const API_ORIGIN: &str = "https://api.klorn.ai";

const BRIDGE_JS: &str = include_str!("bridge.js");

/// Which window a script is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Main,
    Quick,
    Reader,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TitlebarConfig {
    height: i32,
    caption_width: i32,
    /// The bar's surfaces, light and dark (chrome.rs, the Mica fallbacks).
    light: String,
    dark: String,
    search: &'static str,
    minimize: &'static str,
    maximize: &'static str,
    restore: &'static str,
    close: &'static str,
    label: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    version: &'static str,
    role: Role,
    app_origin: &'static str,
    api_origin: &'static str,
    chrome: WindowChrome,
    /// Settings can offer Klorn's own title bar on this Windows.
    own_bar: bool,
    tray_up_next: bool,
    toast_actions: bool,
    titlebar: TitlebarConfig,
}

/// The config object the script is called with. Pure.
pub fn config_json(
    role: Role,
    settings: &ShellSettings,
    chrome: WindowChrome,
    strings: &Strings,
) -> String {
    let config = Config {
        version: env!("CARGO_PKG_VERSION"),
        role,
        app_origin: APP_ORIGIN,
        api_origin: API_ORIGIN,
        // Only the main window ever gets Klorn's own title bar.
        chrome: if role == Role::Main {
            chrome
        } else {
            WindowChrome::System
        },
        own_bar: own_bar_supported(windows_build()),
        tray_up_next: settings.tray_up_next,
        toast_actions: settings.toast_actions,
        titlebar: TitlebarConfig {
            height: TITLEBAR_H,
            caption_width: CAPTION_W,
            light: css_hex(BAR_LIGHT),
            dark: css_hex(BAR_DARK),
            search: strings.search,
            minimize: strings.minimize,
            maximize: strings.maximize,
            restore: strings.restore,
            close: strings.close,
            label: strings.title_bar,
        },
    };
    serde_json::to_string(&config).unwrap_or_else(|_| "null".into())
}

/// The initialization script for one window: bridge.js called with its
/// config. Pure.
pub fn script(role: Role, settings: &ShellSettings, chrome: WindowChrome, strings: &Strings) -> String {
    format!(
        "{}({});",
        BRIDGE_JS.trim_end().trim_end_matches(';'),
        config_json(role, settings, chrome, strings)
    )
}

/// Script that raises the DOM event `klorn-shell:<name>` with `detail` in a
/// page; a no-op where the bridge is absent. `name` is one of the shell's
/// fixed event names, `detail` serialized JSON. Pure.
pub fn dispatch_script(name: &'static str, detail: &serde_json::Value) -> String {
    let name = serde_json::Value::String(name.to_string());
    format!("window.__klornShell&&window.__klornShell.dispatch({name},{detail});")
}

/// Script that calls one of the bridge's toast actions once the bridge has a
/// session to act with (polled ~10 s: on a cold start the page is still
/// loading); after that it reports the action failed, so the shell can say
/// so. Arguments must already have passed the shell's checks (an act
/// name, a uuid, an `open_path`): serialized here as JSON strings regardless.
/// Pure.
pub fn toast_action_script(act: &str, receipt: &str, open: Option<&str>) -> String {
    let act = serde_json::Value::String(act.to_string());
    let receipt = serde_json::Value::String(receipt.to_string());
    let open = open
        .map(|o| serde_json::Value::String(o.to_string()))
        .unwrap_or(serde_json::Value::Null);
    format!(
        "(function(){{var n=0;(function t(){{var s=window.__klornShell;if(s&&s.ready()){{s.toastAction({act},{receipt},{open});}}else if(n++<50){{setTimeout(t,200);}}else if(s){{s.toastActionFailed({act},{receipt},{open});}}}})();}})();"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::strings::{EN, KO};

    fn parsed(role: Role, chrome: WindowChrome) -> serde_json::Value {
        serde_json::from_str(&config_json(role, &ShellSettings::default(), chrome, &EN)).unwrap()
    }

    #[test]
    fn the_config_names_the_window_and_the_origins() {
        let c = parsed(Role::Main, WindowChrome::Mica);
        assert_eq!(c["role"], "main");
        assert_eq!(c["appOrigin"], "https://app.klorn.ai");
        assert_eq!(c["apiOrigin"], "https://api.klorn.ai");
        assert_eq!(c["chrome"], "mica");
        assert!(c["ownBar"].is_boolean());
        assert_eq!(c["trayUpNext"], true);
        assert_eq!(c["toastActions"], false);
        assert_eq!(c["titlebar"]["height"], 48);
        assert_eq!(c["titlebar"]["captionWidth"], 46);
        assert_eq!(c["titlebar"]["light"], "#F3F3F3");
        assert_eq!(c["titlebar"]["dark"], "#202020");
    }

    #[test]
    fn only_the_main_window_gets_the_custom_title_bar() {
        assert_eq!(parsed(Role::Main, WindowChrome::Custom)["chrome"], "custom");
        assert_eq!(parsed(Role::Quick, WindowChrome::Custom)["chrome"], "system");
        assert_eq!(parsed(Role::Reader, WindowChrome::Custom)["chrome"], "system");
    }

    #[test]
    fn the_title_bar_speaks_the_shell_language() {
        let c: serde_json::Value = serde_json::from_str(&config_json(
            Role::Main,
            &ShellSettings::default(),
            WindowChrome::Custom,
            &KO,
        ))
        .unwrap();
        assert_eq!(c["titlebar"]["close"], "닫기");
    }

    #[test]
    fn the_script_calls_the_bridge_with_its_config() {
        let s = script(Role::Quick, &ShellSettings::default(), WindowChrome::System, &EN);
        assert!(s.starts_with("(function (C) {"), "{}", &s[..40]);
        assert!(s.ends_with("\"}});") || s.ends_with("});"));
        assert!(s.contains("\"role\":\"quick\""));
    }

    #[test]
    fn dispatch_serializes_its_detail() {
        assert_eq!(
            dispatch_script("caption-max-hover", &serde_json::Value::Bool(true)),
            "window.__klornShell&&window.__klornShell.dispatch(\"caption-max-hover\",true);"
        );
        let hostile = serde_json::Value::String("');alert(1);//".into());
        let s = dispatch_script("quick-open", &hostile);
        assert!(s.contains("\"');alert(1);//\""));
    }

    #[test]
    fn the_toast_action_script_waits_for_the_bridge() {
        let s = toast_action_script("done", "0b9f6c1e-4a51-4d1e-9c4f-2f7d1f0a9b3c", Some("/email/x1"));
        assert!(s.contains(
            "s.toastAction(\"done\",\"0b9f6c1e-4a51-4d1e-9c4f-2f7d1f0a9b3c\",\"/email/x1\")"
        ));
        assert!(s.contains("n++<50"));
        assert!(s.contains("s.toastActionFailed(\"done\""));
        assert!(toast_action_script("join", "r", None).contains(",null)"));
    }
}
