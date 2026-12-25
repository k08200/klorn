//! The one IPC command the remote page may call to post an OS banner, and
//! what a click on that banner does.
//!
//! The notification plugin's own `notify` command accepts the whole
//! NotificationData (icon path, attachments, schedule, sound, ...). On Windows
//! an icon becomes a `file:///` image source, so a compromised page could
//! point it at a UNC path. Instead the remote capability grants only this
//! command: title and body as plain text, length-clamped here, plus the
//! in-app page a click opens — only Today or one mail (`open_path`);
//! everything else is fixed by the shell.
//!
//! A click (decision N1): bring the window back and open that page inside it.
//! On Windows the shell posts the toast itself, with a `klorn://toast?…`
//! launch URI and protocol activation, so a click reaches the app from the
//! Action Center too, and starts Klorn when it was quit (toast_link.rs). The
//! notification plugin only reports a click while the toast is on screen; it
//! still posts the toast elsewhere (dev builds) and if the shell's own post
//! fails.
//!
//! Buttons (W-4): Copy code, ON by default, on a toast about a mail the page
//! says carries a live sign-in code (`has_code`; the code itself never comes
//! with a toast), after Enter while the page also passes the hosts it may be
//! typed into (`enter`, enter.rs). The others need `toastActions`, OFF by default: Later and
//! Done on a mail toast, Join and Snooze on a meeting toast. Each is a protocol button with its
//! own `klorn://toast?act=…` URI (toast_link.rs `action_uri`), handled without
//! bringing the window forward (actions.rs). No "Open" button (the toast
//! itself opens), no Reply, and never an approval. The page says which kind
//! a toast is (`kind`: "push" or "meeting"); without it — a web build older
//! than the shell — a toast gets no buttons. Only the main window's page may
//! post: the same bell runs in a pop-out reader, which must not toast twice.
//!
//! Receipts (POST /api/notifications/desktop/receipts): the page passes the
//! bell row id as `receipt`; `show_banner` answers whether it posted the toast
//! (the page then reports `shown`), and a click hands the id back to the page
//! (`click_script`), which reports `clicked`. The shell itself sends nothing:
//! the session lives in the page.

use std::collections::VecDeque;
use std::path::{Component, Path};
use std::sync::Mutex;

use tauri::plugin::PermissionState;
use tauri::{AppHandle, Manager, Runtime, Window};
use tauri_plugin_notification::{ActionPerformed, NotificationExt};

use crate::settings::SettingsState;
use crate::strings::{self, Strings};
use crate::toast_link::{self, ToastAct, ToastClick};

pub const TITLE_MAX: usize = 120;
pub const BODY_MAX: usize = 240;
const FALLBACK_TITLE: &str = "Klorn";
/// Key of the toast's extra payload that holds the page a click opens.
const OPEN_KEY: &str = "open";
/// The action id the plugin reports for a click on the toast itself.
const TAP: &str = "tap";
const TODAY_PATH: &str = "/today";
const MAIL_PREFIX: &str = "/email/";
const MAIL_ID_MAX: usize = 64;
/// Key of the toast's extra payload that holds the bell row id a click reports.
const RECEIPT_KEY: &str = "receipt";
/// A bell row id: a uuid, the receipts endpoint's own `^[0-9a-fA-F-]{36}$`.
const RECEIPT_ID_LEN: usize = 36;

/// Plain text, control characters removed, clamped to `max` characters
/// (not bytes, so Korean text is never cut mid-codepoint). Pure.
pub fn clean(text: &str, max: usize) -> String {
    text.chars()
        .filter(|c| !c.is_control())
        .take(max)
        .collect::<String>()
        .trim()
        .to_string()
}

/// Like `clean`, but keeps one line break: an N1 body is the subject, then the
/// judge's reason on a second line. Further lines join the second. Pure.
pub fn clean_body(text: &str, max: usize) -> String {
    let mut lines = text
        .split('\n')
        .map(|line| clean(line, max))
        .filter(|line| !line.is_empty());
    let first = lines.next().unwrap_or_default();
    let rest: Vec<String> = lines.collect();
    let joined = if rest.is_empty() {
        first
    } else {
        format!("{first}\n{}", rest.join(" "))
    };
    joined
        .chars()
        .take(max)
        .collect::<String>()
        .trim()
        .to_string()
}

/// The banner text the shell will actually post. Pure.
pub fn sanitize(title: &str, body: &str) -> (String, String) {
    let title = clean(title, TITLE_MAX);
    let title = if title.is_empty() {
        FALLBACK_TITLE.to_string()
    } else {
        title
    };
    (title, clean_body(body, BODY_MAX))
}

/// The page a click may open: Today, or one mail by id (uuid / cuid
/// characters only). Anything else opens nothing. Pure.
pub fn open_path(raw: Option<&str>) -> Option<String> {
    let path = raw?;
    if path == TODAY_PATH {
        return Some(path.to_string());
    }
    let id = path.strip_prefix(MAIL_PREFIX)?;
    let valid = (1..=MAIL_ID_MAX).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    valid.then(|| path.to_string())
}

/// The page to open for a reported action: only a click on the toast itself
/// with a valid page. Pure.
pub fn tap_route(action_id: &str, open: Option<&str>) -> Option<String> {
    if action_id != TAP {
        return None;
    }
    open_path(open)
}

/// The bell row id a receipt names: exactly the endpoint's id shape, so it
/// can never break out of the script it is spliced into. Pure.
pub fn receipt_id(raw: Option<&str>) -> Option<String> {
    let id = raw?;
    let valid =
        id.len() == RECEIPT_ID_LEN && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-');
    valid.then(|| id.to_string())
}

/// The receipt to report for a reported action: only a click on the toast
/// itself, with a valid id. Pure.
pub fn tap_receipt(action_id: &str, receipt: Option<&str>) -> Option<String> {
    if action_id != TAP {
        return None;
    }
    receipt_id(receipt)
}

/// Script that hands a click's receipt to the web app
/// (lib/native/desktop-receipts.ts installToastClickHandler); a no-op while it
/// is not installed. `id` must come from `receipt_id` (no quotes possible).
pub fn click_script(id: &str) -> String {
    format!("window.__klornToastClicked && window.__klornToastClicked('{id}');")
}

/// Script that opens `path` in the running web app: the app's client-side
/// router when it registered one (components/desktop-toast-router.tsx), else a
/// plain navigation. `path` must come from `open_path` (no quotes possible).
pub fn open_script(path: &str) -> String {
    format!(
        "window.__klornOpenToast ? window.__klornOpenToast('{path}') : window.location.assign('{path}');"
    )
}

/// Handler for every action the plugin reports (registered in main.rs): a
/// click on a toast the plugin posted, while it is on screen.
pub fn on_action<R: Runtime>(app: &AppHandle<R>, performed: &ActionPerformed) {
    if performed.action_id() != TAP {
        return;
    }
    let extra = |key: &str| {
        performed
            .notification()
            .and_then(|n| n.extra().get(key))
            .and_then(|v| v.as_str())
    };
    let click = ToastClick {
        open: tap_route(performed.action_id(), extra(OPEN_KEY)),
        receipt: tap_receipt(performed.action_id(), extra(RECEIPT_KEY)),
        act: None,
    };
    toast_link::deliver(app, &click);
}

/// Text for an XML element or attribute value, without the characters XML
/// cannot hold. Pure.
#[cfg_attr(not(windows), allow(dead_code))]
fn xml_escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            // Not XML characters: LoadXml would refuse the whole toast.
            '\u{FFFE}' | '\u{FFFF}' => {}
            _ => out.push(c),
        }
    }
    out
}

/// One toast button: its label and the URI it launches.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToastButton {
    pub label: String,
    pub uri: String,
}

/// The buttons a toast gets (W-4): Later / Done on a toast about one mail, after
/// Copy code when the mail carries a live sign-in code (`has_code`),
/// Join / Snooze on a meeting toast, none otherwise. While `enabled` (the
/// `toastActions` setting) is off, only Copy code is left. Pure.
pub fn buttons(
    kind: Option<&str>,
    open: Option<&str>,
    receipt: Option<&str>,
    has_code: bool,
    enabled: bool,
    s: &Strings,
) -> Vec<ToastButton> {
    let acts: Vec<(ToastAct, &str)> = match kind {
        Some("push") if has_code => vec![
            (ToastAct::Copy, s.copy_code),
            (ToastAct::Later, s.later),
            (ToastAct::Done, s.done),
        ],
        Some("push") => vec![(ToastAct::Later, s.later), (ToastAct::Done, s.done)],
        Some("meeting") if open.is_none() => {
            vec![(ToastAct::Join, s.join), (ToastAct::Snooze, s.snooze)]
        }
        _ => Vec::new(),
    };
    acts.into_iter()
        .filter(|(act, _)| enabled || *act == ToastAct::Copy)
        .filter_map(|(act, label)| {
            toast_link::action_uri(act, open, receipt).map(|uri| ToastButton {
                label: label.to_string(),
                uri,
            })
        })
        .collect()
}

/// Put Enter before a toast's Copy code; a toast without one is left as it is.
/// True when it was added. Pure.
pub fn add_enter(actions: &mut Vec<ToastButton>, open: Option<&str>, receipt: Option<&str>, s: &Strings) -> bool {
    let copy = toast_link::action_uri(ToastAct::Copy, open, receipt);
    let enter = toast_link::action_uri(ToastAct::Enter, open, receipt);
    match (actions.first(), copy, enter) {
        (Some(first), Some(copy), Some(uri)) if first.uri == copy => {
            actions.insert(
                0,
                ToastButton {
                    label: s.enter.to_string(),
                    uri,
                },
            );
            true
        }
        _ => false,
    }
}

/// The toast the shell posts on Windows: the title, then each body line, as
/// plain text, a click that launches `launch` by protocol activation
/// (toast_link.rs), and its buttons, each launching its own URI. Inputs come
/// from `sanitize` (no control characters but the body's one line break),
/// `toast_link::launch_uri` and `buttons`. Pure.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn toast_xml(title: &str, body: &str, launch: &str, actions: &[ToastButton]) -> String {
    let texts: String = std::iter::once(title)
        .chain(body.lines().filter(|line| !line.is_empty()))
        .map(|text| format!("<text>{}</text>", xml_escape(text)))
        .collect();
    let actions = if actions.is_empty() {
        String::new()
    } else {
        let buttons: String = actions
            .iter()
            .map(|b| {
                format!(
                    "<action content=\"{}\" activationType=\"protocol\" arguments=\"{}\"/>",
                    xml_escape(&b.label),
                    xml_escape(&b.uri)
                )
            })
            .collect();
        format!("<actions>{buttons}</actions>")
    };
    format!(
        "<toast activationType=\"protocol\" launch=\"{}\"><visual><binding template=\"ToastGeneric\">{texts}</binding></visual>{actions}</toast>",
        xml_escape(launch)
    )
}

/// PowerShell's AppUserModelID: what the notification plugin posts under when
/// Klorn runs from a cargo build, which has no Start-menu shortcut of its own.
#[cfg_attr(not(windows), allow(dead_code))]
pub const POWERSHELL_APP_ID: &str =
    "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";

/// The AppUserModelID the shell's toasts post under — the plugin's rule
/// (tauri-plugin-notification 2.7 desktop.rs): the bundle identifier, which
/// the installer stamps on the Start-menu shortcut, unless the exe runs from
/// `target/debug` or `target/release`. Pure.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn toast_app_id(exe_dir: &Path, identifier: &str) -> String {
    let mut tail = exe_dir.components().rev().filter_map(|c| match c {
        Component::Normal(name) => name.to_str(),
        _ => None,
    });
    let profile = tail.next();
    let parent = tail.next();
    let cargo_build = parent == Some("target") && matches!(profile, Some("debug" | "release"));
    if cargo_build {
        POWERSHELL_APP_ID.to_string()
    } else {
        identifier.to_string()
    }
}

/// Windows: post the toast with WinRT directly. The plugin builds its own
/// toast XML with no launch URI, so it cannot ask for protocol activation.
#[cfg(windows)]
fn post_protocol_toast<R: Runtime>(app: &AppHandle<R>, xml: &str) -> windows::core::Result<()> {
    use windows::core::HSTRING;
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};

    let identifier = &app.config().identifier;
    let app_id = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| toast_app_id(dir, identifier)))
        .unwrap_or_else(|| identifier.clone());
    let doc = XmlDocument::new()?;
    doc.LoadXml(&HSTRING::from(xml))?;
    let toast = ToastNotification::CreateToastNotification(&doc)?;
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app_id))?.Show(&toast)
}

/// A meeting toast's text, kept so Snooze can post it again (actions.rs).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Posted {
    pub receipt: String,
    pub title: String,
    pub body: String,
}

/// The last few meeting toasts (managed): Snooze reposts one of them.
#[derive(Default)]
pub struct RecentToasts(Mutex<VecDeque<Posted>>);

impl RecentToasts {
    const KEEP: usize = 16;

    pub fn remember(&self, posted: Posted) {
        let mut slot = self.0.lock().unwrap_or_else(|p| p.into_inner());
        slot.retain(|p| p.receipt != posted.receipt);
        slot.push_back(posted);
        while slot.len() > Self::KEEP {
            slot.pop_front();
        }
    }

    pub fn find(&self, receipt: &str) -> Option<Posted> {
        let slot = self.0.lock().unwrap_or_else(|p| p.into_inner());
        slot.iter().find(|p| p.receipt == receipt).cloned()
    }
}

/// Post a toast whose text, page, receipt and buttons already passed the
/// shell's checks. `Ok(false)` when the OS refused permission.
pub fn post<R: Runtime>(
    app: &AppHandle<R>,
    title: String,
    body: String,
    open: Option<String>,
    receipt: Option<String>,
    actions: &[ToastButton],
) -> Result<bool, String> {
    let notifier = app.notification();
    // Desktop reports Granted; ask anyway so a future platform that prompts
    // still asks on first need, never before.
    let state = notifier.permission_state().map_err(|e| e.to_string())?;
    let state = match state {
        PermissionState::Granted => state,
        _ => notifier.request_permission().map_err(|e| e.to_string())?,
    };
    if state != PermissionState::Granted {
        return Ok(false);
    }
    #[cfg(windows)]
    {
        let launch = toast_link::launch_uri(open.as_deref(), receipt.as_deref());
        match post_protocol_toast(app, &toast_xml(&title, &body, &launch, actions)) {
            Ok(()) => return Ok(true),
            // Still a toast, through the plugin: only an on-screen click
            // reaches the app then (on_action), not one from the Action Center,
            // and without buttons.
            Err(err) => eprintln!("[banner] protocol toast failed, posting via the plugin: {err}"),
        }
    }
    #[cfg(not(windows))]
    let _ = actions;
    let mut builder = notifier.builder().title(title).body(body);
    if let Some(path) = open {
        builder = builder.extra(OPEN_KEY, path);
    }
    if let Some(id) = receipt {
        builder = builder.extra(RECEIPT_KEY, id);
    }
    builder.show().map_err(|e| e.to_string())?;
    Ok(true)
}

/// A notice from the shell itself (a toast button that could not finish):
/// fixed text, no receipt, no buttons.
pub fn post_notice<R: Runtime>(app: &AppHandle<R>, title: &str, body: &str, open: Option<String>) {
    let (title, body) = sanitize(title, body);
    if let Err(err) = post(app, title, body, open_path(open.as_deref()), None, &[]) {
        eprintln!("[banner] notice failed: {err}");
    }
}

/// Posts the toast. `Ok(true)` once posted, `Ok(false)` when the OS refused
/// permission (nothing shown, so no `shown` receipt) or when a window other
/// than the main one asks (a pop-out's bell: the main window posts it).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn show_banner<R: Runtime>(
    app: AppHandle<R>,
    window: Window<R>,
    title: String,
    body: String,
    open: Option<String>,
    receipt: Option<String>,
    kind: Option<String>,
    has_code: Option<bool>,
    enter: Option<crate::enter::Sites>,
) -> Result<bool, String> {
    if window.label() != "main" {
        return Ok(false);
    }
    let (title, body) = sanitize(&title, &body);
    let open = open_path(open.as_deref());
    let receipt = receipt_id(receipt.as_deref());
    let enabled = app.state::<SettingsState>().get().toast_actions;
    let mut actions = buttons(
        kind.as_deref(),
        open.as_deref(),
        receipt.as_deref(),
        has_code.unwrap_or(false),
        enabled,
        strings::current(),
    );
    // Whether to offer it; the hosts are asked for again on the click.
    if let (Some(_), Some(id)) = (enter, receipt.as_deref()) {
        if add_enter(&mut actions, open.as_deref(), Some(id), strings::current()) {
            crate::enter::offer(&app, id);
        }
    }
    if let (Some("meeting"), Some(id)) = (kind.as_deref(), receipt.as_deref()) {
        app.state::<RecentToasts>().remember(Posted {
            receipt: id.to_string(),
            title: title.clone(),
            body: body.clone(),
        });
    }
    post(&app, title, body, open, receipt, &actions)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamps_by_characters_not_bytes() {
        let (title, body) = sanitize(&"가".repeat(TITLE_MAX + 10), &"b".repeat(BODY_MAX + 10));
        assert_eq!(title.chars().count(), TITLE_MAX);
        assert_eq!(body.chars().count(), BODY_MAX);
    }

    #[test]
    fn strips_control_characters() {
        assert_eq!(sanitize("Kim\u{0}\n\u{1b}", "a\r\nb").0, "Kim");
        assert_eq!(sanitize("x", "a\u{1b}b").1, "ab");
    }

    #[test]
    fn body_keeps_one_line_break_for_the_reason() {
        assert_eq!(
            sanitize("x", "Subject\r\nWhy it matters").1,
            "Subject\nWhy it matters"
        );
        assert_eq!(sanitize("x", "a\nb\nc").1, "a\nb c");
        assert_eq!(sanitize("x", "\n\nonly").1, "only");
    }

    #[test]
    fn opens_only_today_or_one_mail() {
        assert_eq!(open_path(Some("/today")), Some("/today".into()));
        assert_eq!(
            open_path(Some("/email/cm3abc_9-Z")),
            Some("/email/cm3abc_9-Z".into())
        );
        for bad in [
            "/email/",
            "/email/a/b",
            "/email/a?focus=reply",
            "/email/a'b",
            "/email/%2e%2e",
            "https://evil.example/email/a",
            "//evil.example",
            "/settings",
            "/today/x",
            "javascript:alert(1)",
        ] {
            assert_eq!(open_path(Some(bad)), None, "{bad}");
        }
        assert_eq!(open_path(Some(&format!("/email/{}", "a".repeat(65)))), None);
        assert_eq!(open_path(None), None);
    }

    #[test]
    fn only_a_click_on_the_toast_routes() {
        assert_eq!(
            tap_route("tap", Some("/email/x1")),
            Some("/email/x1".into())
        );
        assert_eq!(tap_route("reply", Some("/email/x1")), None);
        assert_eq!(tap_route("tap", None), None);
    }

    #[test]
    fn the_open_script_prefers_the_app_router() {
        assert_eq!(
            open_script("/email/x1"),
            "window.__klornOpenToast ? window.__klornOpenToast('/email/x1') : window.location.assign('/email/x1');"
        );
    }

    const ROW: &str = "0b9f6c1e-4a51-4d1e-9c4f-2f7d1f0a9b3c";

    #[test]
    fn a_receipt_id_is_only_a_bell_row_uuid() {
        assert_eq!(receipt_id(Some(ROW)), Some(ROW.into()));
        assert_eq!(
            receipt_id(Some(&ROW.to_uppercase())),
            Some(ROW.to_uppercase())
        );
        for bad in [
            "",
            "n1",
            &format!("missed:{ROW}")[..],
            &ROW[1..],
            &format!("{ROW}0")[..],
            "0b9f6c1e-4a51-4d1e-9c4f-2f7d1f0a9b3'",
            "0b9f6c1e-4a51-4d1e-9c4f-2f7d1f0a9b3g",
            "0b9f6c1e-4a51-4d1e-9c4f-2f7d1f0a9b3\n",
            "0b9f6c1e-4a51-4d1e-9c4f-2f7d1f0a9b3\\",
            "0b9f6c1e-4a51-4d1e-9c4f-2f7d1f0a9b3<",
            // 36 bytes, 34 characters: never mistaken for a uuid.
            "0b9f6c1e-4a51-4d1e-9c4f-2f7d1f0a9가",
        ] {
            assert_eq!(receipt_id(Some(bad)), None, "{bad}");
        }
        assert_eq!(receipt_id(None), None);
    }

    #[test]
    fn only_a_click_on_the_toast_reports_its_receipt() {
        assert_eq!(tap_receipt("tap", Some(ROW)), Some(ROW.into()));
        assert_eq!(tap_receipt("reply", Some(ROW)), None);
        assert_eq!(tap_receipt("tap", Some("n1")), None);
        assert_eq!(tap_receipt("tap", None), None);
    }

    #[test]
    fn the_click_script_reports_through_the_web_app_hook() {
        assert_eq!(
            click_script(ROW),
            format!("window.__klornToastClicked && window.__klornToastClicked('{ROW}');")
        );
    }

    #[test]
    fn the_windows_toast_launches_its_click_by_protocol() {
        assert_eq!(
            toast_xml("Kim", "Signed contract\nWhy it matters", "klorn://toast?open=/today", &[]),
            "<toast activationType=\"protocol\" launch=\"klorn://toast?open=/today\"><visual><binding template=\"ToastGeneric\"><text>Kim</text><text>Signed contract</text><text>Why it matters</text></binding></visual></toast>"
        );
    }

    #[test]
    fn the_windows_toast_keeps_mail_text_as_text() {
        // A subject is attacker-chosen: it must never become markup.
        let xml = toast_xml(
            "<b>\"Kim\" & 'Lee'</b>",
            "</text><action/>",
            &toast_link::launch_uri(Some("/email/x1"), Some(ROW)),
            &[],
        );
        assert!(
            xml.contains("<text>&lt;b&gt;&quot;Kim&quot; &amp; &apos;Lee&apos;&lt;/b&gt;</text>")
        );
        assert!(xml.contains("<text>&lt;/text&gt;&lt;action/&gt;</text>"));
        assert!(xml.contains(&format!(
            "launch=\"klorn://toast?open=/email/x1&amp;receipt={ROW}\""
        )));
        assert_eq!(xml.matches("<text>").count(), 2);
    }

    #[test]
    fn the_windows_toast_drops_characters_xml_cannot_hold() {
        // U+FFFE / U+FFFF are no control characters (`clean` keeps them) but
        // are not XML: LoadXml would refuse the whole toast.
        let xml = toast_xml("Kim\u{FFFE}", "a\u{FFFF}b", "klorn://toast", &[]);
        assert!(xml.contains("<text>Kim</text><text>ab</text>"));
    }

    #[test]
    fn toasts_post_under_the_installed_app_id_or_powershell_for_a_cargo_build() {
        let id = "ai.klorn.desktop.win";
        for installed in ["C:/Users/u/AppData/Local/Klorn", "/opt/Klorn", "C:/target"] {
            assert_eq!(toast_app_id(Path::new(installed), id), id, "{installed}");
        }
        for cargo in ["C:/src/klorn/target/debug", "/src/target/release"] {
            assert_eq!(
                toast_app_id(Path::new(cargo), id),
                POWERSHELL_APP_ID,
                "{cargo}"
            );
        }
    }

    #[test]
    fn a_mail_toast_gets_later_and_done_only_when_turned_on() {
        let on = buttons(Some("push"), Some("/email/x1"), Some(ROW), false, true, &crate::strings::EN);
        assert_eq!(
            on,
            vec![
                ToastButton {
                    label: "Later".into(),
                    uri: format!("klorn://toast?act=later&open=/email/x1&receipt={ROW}"),
                },
                ToastButton {
                    label: "Done".into(),
                    uri: format!("klorn://toast?act=done&open=/email/x1&receipt={ROW}"),
                },
            ]
        );
        assert!(buttons(Some("push"), Some("/email/x1"), Some(ROW), false, false, &crate::strings::EN).is_empty());
    }

    #[test]
    fn a_toast_about_a_code_mail_offers_copy_first() {
        let b = buttons(
            Some("push"),
            Some("/email/x1"),
            Some(ROW),
            true,
            true,
            &crate::strings::EN,
        );
        let labels: Vec<&str> = b.iter().map(|b| b.label.as_str()).collect();
        assert_eq!(labels, ["Copy code", "Later", "Done"]);
        assert_eq!(
            b[0].uri,
            format!("klorn://toast?act=copy&open=/email/x1&receipt={ROW}")
        );
        let ko = &crate::strings::KO;
        // Never on a meeting or a toast with no mail.
        assert!(buttons(Some("push"), None, Some(ROW), true, true, ko).is_empty());
        assert_eq!(buttons(Some("meeting"), None, Some(ROW), true, true, ko).len(), 2);
    }

    #[test]
    fn enter_goes_before_copy_code_and_nowhere_else() {
        let en = &crate::strings::EN;
        let mail = Some("/email/x1");
        let mut b = buttons(Some("push"), mail, Some(ROW), true, true, en);
        assert!(add_enter(&mut b, mail, Some(ROW), en));
        let labels: Vec<&str> = b.iter().map(|b| b.label.as_str()).collect();
        assert_eq!(labels, ["Enter", "Copy code", "Later", "Done"]);
        assert_eq!(
            b[0].uri,
            format!("klorn://toast?act=enter&open=/email/x1&receipt={ROW}")
        );
        // No code, or a meeting: nothing to type.
        let mut plain = buttons(Some("push"), mail, Some(ROW), false, true, en);
        assert!(!add_enter(&mut plain, mail, Some(ROW), en));
        assert_eq!(plain.len(), 2);
        let mut meeting = buttons(Some("meeting"), None, Some(ROW), true, true, en);
        assert!(!add_enter(&mut meeting, None, Some(ROW), en));
        assert_eq!(meeting.len(), 2);
        assert!(!add_enter(&mut Vec::new(), mail, Some(ROW), en));
    }

    #[test]
    fn with_the_setting_off_only_copy_code_is_offered() {
        let labels = |kind, open, has_code| -> Vec<String> {
            buttons(kind, open, Some(ROW), has_code, false, &crate::strings::EN)
                .into_iter()
                .map(|b| b.label)
                .collect()
        };
        assert_eq!(labels(Some("push"), Some("/email/x1"), true), ["Copy code"]);
        assert!(labels(Some("push"), Some("/email/x1"), false).is_empty());
        assert!(labels(Some("meeting"), None, false).is_empty());
        assert!(labels(Some("meeting"), None, true).is_empty());
    }

    #[test]
    fn a_meeting_toast_gets_join_and_snooze() {
        let b = buttons(Some("meeting"), None, Some(ROW), false, true, &crate::strings::KO);
        let labels: Vec<&str> = b.iter().map(|b| b.label.as_str()).collect();
        assert_eq!(labels, ["참여", "5분 뒤 다시 알림"]);
        assert!(b[0].uri.starts_with("klorn://toast?act=join&receipt="));
    }

    #[test]
    fn no_buttons_without_what_they_act_on() {
        let en = &crate::strings::EN;
        // Unknown kind (an older web build), a summary (no row), a PUSH frame
        // that names no single mail, a meeting with a page.
        assert!(buttons(None, Some("/email/x1"), Some(ROW), false, true, en).is_empty());
        assert!(buttons(Some("push"), Some("/today"), None, false, true, en).is_empty());
        assert!(buttons(Some("push"), None, Some(ROW), false, true, en).is_empty());
        assert!(buttons(Some("meeting"), Some("/today"), Some(ROW), false, true, en).is_empty());
        assert!(buttons(Some("approval"), Some("/email/x1"), Some(ROW), false, true, en).is_empty());
    }

    #[test]
    fn buttons_are_protocol_actions_in_the_toast() {
        let b = buttons(Some("push"), Some("/email/x1"), Some(ROW), false, true, &crate::strings::EN);
        let xml = toast_xml("Kim", "Hi", "klorn://toast?open=/email/x1", &b);
        assert!(xml.contains(&format!(
            "<actions><action content=\"Later\" activationType=\"protocol\" arguments=\"klorn://toast?act=later&amp;open=/email/x1&amp;receipt={ROW}\"/>"
        )));
        assert!(xml.ends_with("</actions></toast>"));
        // Never more than Windows' five.
        assert!(xml.matches("<action ").count() <= 5);
    }

    #[test]
    fn snooze_remembers_only_recent_meeting_toasts() {
        let recent = RecentToasts::default();
        for i in 0..20 {
            recent.remember(Posted {
                receipt: format!("r{i}"),
                title: format!("t{i}"),
                body: String::new(),
            });
        }
        assert_eq!(recent.find("r0"), None);
        assert_eq!(recent.find("r19").unwrap().title, "t19");
        recent.remember(Posted {
            receipt: "r19".into(),
            title: "again".into(),
            body: String::new(),
        });
        assert_eq!(recent.find("r19").unwrap().title, "again");
    }

    #[test]
    fn blank_title_falls_back_to_klorn() {
        assert_eq!(sanitize("  \n", "body").0, "Klorn");
    }
}
