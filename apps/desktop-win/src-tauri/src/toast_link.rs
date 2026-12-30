//! A click on a Klorn toast, delivered as a `klorn://toast?…` launch — the
//! only way one reaches the app from the Action Center.
//!
//! Why: the notification plugin learns of a click only while the toast is on
//! screen (tauri-plugin-notification 2.7 `NotificationBuilder::show` docs). Its
//! notify-rust wait thread takes ONE event per toast and ends when the toast
//! times out into the Action Center, so a later click there opened nothing and
//! reported no `clicked` receipt. This shell is unpackaged and its installer
//! registers no COM activator (Tauri's NSIS template only stamps the
//! AppUserModelID on the shortcut), so Windows has no in-process callback for
//! such a click. What Windows does run for any app is a toast whose `launch`
//! is a URI with `activationType="protocol"`: a click on it — on screen or in
//! the Action Center, with Klorn running or quit — launches
//! `Klorn.exe "<uri>"` through the `klorn` scheme the installer registers
//! (tauri.conf.json `plugins.deep-link.desktop`). A running Klorn gets the
//! URI from the single-instance plugin; a quit one starts with it.
//!
//! Any web page can open a `klorn://` link too, after the browser's own "Open
//! Klorn?" prompt. It can do no more than a toast click: show the window, open
//! Today or one mail by id (`open_path`), and report `clicked` for a bell row
//! id (`receipt_id`) — which the receipts endpoint accepts only for the
//! caller's own rows, stamping the first report only.
//!
//! **Toast buttons (W-4).** A button carries its own launch URI with an `act`:
//! `klorn://toast?act=done|later&open=/email/<id>&receipt=<row>` on a mail
//! toast (`act=copy` and `act=enter` too on one whose mail carries a live sign-in code: the
//! code itself is never in the link), `act=join|snooze&receipt=<row>` on a meeting toast. Windows runs a
//! button's URI the same way as the toast's own. An `act` survives `parse`
//! only with what it needs (Done / Later / Copy / Enter: one mail and its bell row; Join /
//! Snooze: the bell row) and is otherwise dropped, leaving a plain click.
//! A button never brings the window forward (actions.rs). It can do no more
//! than the in-app Done / Later on that bell row: the notification-action API
//! answers only for the signed-in user's own row, by its unguessable id.

use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, Runtime, Url, WebviewWindow};

use crate::banner::{click_script, open_path, open_script, receipt_id};
use crate::tray;

const PREFIX: &str = "klorn://toast";
const OPEN_PARAM: &str = "open";
const ACT_PARAM: &str = "act";
const RECEIPT_PARAM: &str = "receipt";
/// Longest argument read as a toast link. The longest valid one is about 130
/// characters (a 64-character mail id and a 36-character row id).
const URI_MAX: usize = 256;
/// Cold start: how long the receipt waits for the web app's click hook.
const HOOK_POLL_MS: u32 = 200;
const HOOK_POLL_TRIES: u32 = 50;

/// A toast button (W-4). Mail toasts: Enter / Copy code / Later / Done. Meeting toasts: Join /
/// Snooze. Never an approval: no button can send, delete or forward.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToastAct {
    Done,
    Later,
    Join,
    Snooze,
    Copy,
    Enter,
}

impl ToastAct {
    pub fn name(self) -> &'static str {
        match self {
            Self::Done => "done",
            Self::Later => "later",
            Self::Join => "join",
            Self::Snooze => "snooze",
            Self::Copy => "copy",
            Self::Enter => "enter",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "done" => Some(Self::Done),
            "later" => Some(Self::Later),
            "join" => Some(Self::Join),
            "snooze" => Some(Self::Snooze),
            "copy" => Some(Self::Copy),
            "enter" => Some(Self::Enter),
            _ => None,
        }
    }

    /// Whether a click carries what this act needs: Done / Later / Copy / Enter act on one
    /// mail's bell row, Join / Snooze on a meeting's bell row. Pure.
    pub fn fits(self, open: Option<&str>, receipt: Option<&str>) -> bool {
        let mail = open.is_some_and(|path| path.starts_with("/email/"));
        match self {
            Self::Done | Self::Later | Self::Copy | Self::Enter => mail && receipt.is_some(),
            Self::Join | Self::Snooze => receipt.is_some(),
        }
    }
}

/// What a toast click asks for. Every part already passed the shell's checks.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ToastClick {
    /// The page to open (`open_path`).
    pub open: Option<String>,
    /// The bell row id to report `clicked` for (`receipt_id`).
    pub receipt: Option<String>,
    /// A toast button, when the click came from one.
    pub act: Option<ToastAct>,
}

/// The URI a toast launches when clicked. A value that fails the shell's
/// checks is left out; with neither, a click only brings the window back.
/// Pure.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn launch_uri(open: Option<&str>, receipt: Option<&str>) -> String {
    let mut params = Vec::new();
    if let Some(path) = open_path(open) {
        params.push(format!("{OPEN_PARAM}={path}"));
    }
    if let Some(id) = receipt_id(receipt) {
        params.push(format!("{RECEIPT_PARAM}={id}"));
    }
    if params.is_empty() {
        PREFIX.to_string()
    } else {
        format!("{PREFIX}?{}", params.join("&"))
    }
}

/// The URI a toast button launches, or None when the act lacks what it
/// needs (`ToastAct::fits`). Pure.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn action_uri(act: ToastAct, open: Option<&str>, receipt: Option<&str>) -> Option<String> {
    let open = open_path(open);
    let receipt = receipt_id(receipt);
    if !act.fits(open.as_deref(), receipt.as_deref()) {
        return None;
    }
    let mut params = vec![format!("{ACT_PARAM}={}", act.name())];
    if let Some(path) = open {
        params.push(format!("{OPEN_PARAM}={path}"));
    }
    if let Some(id) = receipt {
        params.push(format!("{RECEIPT_PARAM}={id}"));
    }
    Some(format!("{PREFIX}?{}", params.join("&")))
}

/// The click a launch argument carries, or None when it is not a toast link.
/// Unknown parameters and values that fail the shell's checks are dropped; of
/// a repeated parameter, the first valid value counts. Pure.
pub fn parse(arg: &str) -> Option<ToastClick> {
    if arg.len() > URI_MAX {
        return None;
    }
    let rest = arg.strip_prefix(PREFIX)?;
    let rest = rest.strip_prefix('/').unwrap_or(rest);
    let query = if rest.is_empty() {
        rest
    } else {
        rest.strip_prefix('?')?
    };
    let mut click = ToastClick::default();
    let mut act = None;
    for (key, value) in query.split('&').filter_map(|pair| pair.split_once('=')) {
        match key {
            OPEN_PARAM if click.open.is_none() => click.open = open_path(Some(value)),
            RECEIPT_PARAM if click.receipt.is_none() => click.receipt = receipt_id(Some(value)),
            ACT_PARAM if act.is_none() => act = ToastAct::parse(value),
            _ => {}
        }
    }
    click.act = act.filter(|a| a.fits(click.open.as_deref(), click.receipt.as_deref()));
    Some(click)
}

/// The toast click among a process's arguments (the first is the program).
/// Pure.
pub fn from_args<I, S>(args: I) -> Option<ToastClick>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter().skip(1).find_map(|arg| parse(arg.as_ref()))
}

/// A click while Klorn runs (the toast's own click, or a protocol launch the
/// single-instance plugin forwarded): bring the window back, hand the receipt
/// to the web app, then open the page.
pub fn deliver<R: Runtime>(app: &AppHandle<R>, click: &ToastClick) {
    // A button acts where it is (actions.rs): the window stays where it was.
    if click.act.is_some() {
        crate::actions::run(app, click);
        return;
    }
    tray::show_main(app);
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    // The receipt first, so its request is already queued when the page
    // routes. The hook is installed with the router (desktop-toast-router.tsx):
    // while neither is mounted, the click is not reported and the open script
    // falls back to a plain navigation.
    if let Some(id) = &click.receipt {
        let _ = win.eval(click_script(id));
    }
    if let Some(path) = &click.open {
        let _ = win.eval(open_script(path));
    }
}

/// How long a cold start's receipt waits for the page it was opened on.
pub const HOLD_FOR: Duration = Duration::from_secs(60);

/// The page a held receipt waits for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Wait {
    /// This page (origin and path): the one the click opened.
    Page(Url),
    /// Any page of this origin: a click with no page of its own (a meeting).
    AnyPageOf(Url),
}

impl Wait {
    fn matches(&self, loaded: &Url) -> bool {
        let same_origin = |want: &Url| want.origin() == loaded.origin();
        match self {
            Wait::Page(want) => same_origin(want) && want.path() == loaded.path(),
            Wait::AnyPageOf(want) => same_origin(want),
        }
    }
}

#[derive(Debug)]
struct Held {
    id: String,
    wait: Wait,
    until: Instant,
}

/// A receipt held for the page a cold start opens: reported once that page
/// has loaded, not on the sign-in page loading underneath it.
#[derive(Debug, Default)]
pub struct PendingReceipt(Mutex<Option<Held>>);

impl PendingReceipt {
    fn slot(&self) -> MutexGuard<'_, Option<Held>> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Hold `id` until the page `wait` names has loaded, for `HOLD_FOR`.
    pub fn hold(&self, id: String, wait: Wait, now: Instant) {
        *self.slot() = Some(Held {
            id,
            wait,
            until: now + HOLD_FOR,
        });
    }

    /// The held receipt when `loaded` is the page it waits for. Not taken:
    /// WebView2 can report a load finished that the cold start's navigation
    /// cancelled, so the next finished load of that page gets it again (a
    /// repeat `clicked` is a no-op: the endpoint stamps the first report).
    /// Dropped once `HOLD_FOR` has passed, so a receipt whose page never
    /// loaded (signed out, say) is not reported on some later visit.
    pub fn for_page(&self, loaded: &Url, now: Instant) -> Option<String> {
        let mut slot = self.slot();
        let held = slot.as_ref()?;
        if now >= held.until {
            *slot = None;
            return None;
        }
        held.wait.matches(loaded).then(|| held.id.clone())
    }
}

/// Script for a cold start's receipt: the web app installs its click hook
/// only after it hydrates, so wait for it (about 10 s at most) instead of
/// dropping the report. `id` must come from `receipt_id`. Pure.
pub fn pending_click_script(id: &str) -> String {
    format!(
        "(function(){{var n=0;(function t(){{if(window.__klornToastClicked){{window.__klornToastClicked('{id}');}}else if(n++<{HOOK_POLL_TRIES}){{setTimeout(t,{HOOK_POLL_MS});}}}})();}})();"
    )
}

/// The web origin a cold start opens pages on: the main window's configured
/// start page, else the window's current page — either only when it is
/// http(s): right after creation WebView2 may still report about:blank. Pure.
pub fn launch_base(configured: Option<&Url>, current: Option<&Url>) -> Option<Url> {
    let web = |url: &&Url| matches!(url.scheme(), "https" | "http");
    configured.filter(web).or(current.filter(web)).cloned()
}

/// The page to load for a click that started Klorn: the click's path on the
/// `launch_base` origin. Pure.
pub fn launch_url(configured: Option<&Url>, current: Option<&Url>, path: &str) -> Option<Url> {
    launch_base(configured, current)?.join(path).ok()
}

/// A click that started Klorn: open its page in place of the start page, and
/// hold its receipt until that page has loaded (main.rs `on_page_load`).
/// `configured` is the main window's start URL from tauri.conf.json.
pub fn open_on_launch<R: Runtime>(
    win: &WebviewWindow<R>,
    configured: Option<&Url>,
    click: &ToastClick,
    pending: &PendingReceipt,
    now: Instant,
) {
    let current = win.url().ok();
    let Some(base) = launch_base(configured, current.as_ref()) else {
        return;
    };
    let target = click
        .open
        .as_deref()
        .and_then(|path| launch_url(configured, current.as_ref(), path));
    if let Some(id) = &click.receipt {
        let wait = match &target {
            Some(page) => Wait::Page(page.clone()),
            None => Wait::AnyPageOf(base.clone()),
        };
        pending.hold(id.clone(), wait, now);
    }
    if let Some(page) = target {
        let _ = win.navigate(page);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROW: &str = "0b9f6c1e-4a51-4d1e-9c4f-2f7d1f0a9b3c";

    #[test]
    fn a_toast_launches_its_page_and_receipt() {
        assert_eq!(
            launch_uri(Some("/email/cm3abc_9-Z"), Some(ROW)),
            format!("klorn://toast?open=/email/cm3abc_9-Z&receipt={ROW}")
        );
        assert_eq!(
            launch_uri(Some("/today"), None),
            "klorn://toast?open=/today"
        );
        assert_eq!(launch_uri(None, None), "klorn://toast");
    }

    #[test]
    fn a_launch_drops_what_the_shell_would_refuse() {
        assert_eq!(
            launch_uri(Some("https://evil.example"), Some("n1")),
            "klorn://toast"
        );
    }

    #[test]
    fn a_launch_round_trips() {
        let uri = launch_uri(Some("/email/x1"), Some(ROW));
        assert_eq!(
            parse(&uri),
            Some(ToastClick {
                open: Some("/email/x1".into()),
                receipt: Some(ROW.into()),
                act: None,
            })
        );
        assert_eq!(parse("klorn://toast"), Some(ToastClick::default()));
        assert_eq!(
            parse("klorn://toast/?open=/today"),
            Some(ToastClick {
                open: Some("/today".into()),
                receipt: None,
                act: None,
            })
        );
    }

    #[test]
    fn only_a_toast_link_is_a_click() {
        for other in [
            "C:\\Program Files\\Klorn\\Klorn.exe",
            "--autostart",
            "klorn://other?open=/today",
            "klorn://toastx?open=/today",
            "klorn://toast#open=/today",
            "https://app.klorn.ai/today",
            "",
        ] {
            assert_eq!(parse(other), None, "{other}");
        }
        assert_eq!(
            parse(&format!(
                "klorn://toast?open=/today&pad={}",
                "a".repeat(URI_MAX)
            )),
            None
        );
    }

    #[test]
    fn a_link_cannot_smuggle_a_page_or_a_script() {
        let cases: [(&str, Option<&str>, Option<&str>); 8] = [
            ("klorn://toast?open=//evil.example", None, None),
            ("klorn://toast?open=/settings", None, None),
            ("klorn://toast?open=/email/a'b", None, None),
            ("klorn://toast?open=javascript:alert(1)", None, None),
            ("klorn://toast?receipt=n1&open=/today", Some("/today"), None),
            (
                "klorn://toast?open=/email/a%27b&receipt=0b9f6c1e-4a51-4d1e-9c4f-2f7d1f0a9b3'",
                None,
                None,
            ),
            (
                "klorn://toast?open=/settings&open=/today",
                Some("/today"),
                None,
            ),
            ("klorn://toast?open", None, None),
        ];
        for (uri, open, receipt) in cases {
            assert_eq!(
                parse(uri),
                Some(ToastClick {
                    open: open.map(Into::into),
                    receipt: receipt.map(Into::into),
                    act: None,
                }),
                "{uri}"
            );
        }
    }

    #[test]
    fn the_click_is_found_among_the_launch_arguments() {
        let args = [
            "C:\\Klorn\\Klorn.exe".to_string(),
            "klorn://toast?open=/today".to_string(),
        ];
        assert_eq!(
            from_args(args),
            Some(ToastClick {
                open: Some("/today".into()),
                receipt: None,
                act: None,
            })
        );
        // The program path is never read as a link, even a hostile one.
        assert_eq!(from_args(["klorn://toast?open=/today"]), None);
        assert_eq!(from_args(["Klorn.exe", "--autostart"]), None);
    }

    fn url(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn a_cold_start_opens_the_page_on_the_configured_origin() {
        let configured = url("https://app.klorn.ai/login");
        assert_eq!(
            launch_url(Some(&configured), None, "/email/x1")
                .unwrap()
                .as_str(),
            "https://app.klorn.ai/email/x1"
        );
        // Right after creation WebView2 may still report about:blank.
        assert_eq!(
            launch_url(Some(&configured), Some(&url("about:blank")), "/today")
                .unwrap()
                .as_str(),
            "https://app.klorn.ai/today"
        );
        // No configured web origin: the window's own, if it is one.
        assert_eq!(
            launch_url(None, Some(&url("https://app.klorn.ai/login")), "/today")
                .unwrap()
                .as_str(),
            "https://app.klorn.ai/today"
        );
        assert_eq!(launch_url(None, Some(&url("about:blank")), "/today"), None);
        assert_eq!(launch_url(None, None, "/today"), None);
    }

    #[test]
    fn a_held_receipt_waits_for_its_own_page() {
        let now = Instant::now();
        let pending = PendingReceipt::default();
        pending.hold(
            ROW.into(),
            Wait::Page(url("https://app.klorn.ai/email/x1")),
            now,
        );
        assert_eq!(
            pending.for_page(&url("https://app.klorn.ai/login"), now),
            None
        );
        // Same path on another origin: never.
        assert_eq!(
            pending.for_page(&url("https://evil.example/email/x1"), now),
            None
        );
        assert_eq!(
            pending.for_page(&url("https://app.klorn.ai/email/x1?x=1"), now),
            Some(ROW.into())
        );
    }

    #[test]
    fn a_held_receipt_survives_a_load_that_was_cancelled_then_expires() {
        let now = Instant::now();
        let pending = PendingReceipt::default();
        let page = url("https://app.klorn.ai/email/x1");
        pending.hold(ROW.into(), Wait::Page(page.clone()), now);
        // WebView2 can report a cancelled load finished: offer it again on
        // the next finished load (a repeat report is a no-op server-side).
        assert_eq!(pending.for_page(&page, now), Some(ROW.into()));
        assert_eq!(
            pending.for_page(&page, now + Duration::from_secs(5)),
            Some(ROW.into())
        );
        // Never reported long after the click (a redirect to sign-in, say).
        assert_eq!(pending.for_page(&page, now + HOLD_FOR), None);
        assert_eq!(pending.for_page(&page, now), None);
    }

    #[test]
    fn a_receipt_without_a_page_waits_for_any_page_of_the_app() {
        let now = Instant::now();
        let pending = PendingReceipt::default();
        pending.hold(
            ROW.into(),
            Wait::AnyPageOf(url("https://app.klorn.ai/login")),
            now,
        );
        assert_eq!(
            pending.for_page(&url("https://app.klorn.ai/today"), now),
            Some(ROW.into())
        );
        assert_eq!(
            pending.for_page(&url("https://evil.example/today"), now),
            None
        );
    }

    #[test]
    fn a_button_launches_its_act_with_what_it_needs() {
        assert_eq!(
            action_uri(ToastAct::Done, Some("/email/x1"), Some(ROW)).as_deref(),
            Some(&format!("klorn://toast?act=done&open=/email/x1&receipt={ROW}")[..])
        );
        assert_eq!(
            action_uri(ToastAct::Snooze, None, Some(ROW)).as_deref(),
            Some(&format!("klorn://toast?act=snooze&receipt={ROW}")[..])
        );
        assert_eq!(
            action_uri(ToastAct::Copy, Some("/email/x1"), Some(ROW)).as_deref(),
            Some(&format!("klorn://toast?act=copy&open=/email/x1&receipt={ROW}")[..])
        );
        // Copy / Done / Later need one mail; every act needs a bell row.
        assert_eq!(action_uri(ToastAct::Later, Some("/today"), Some(ROW)), None);
        assert_eq!(action_uri(ToastAct::Done, Some("/email/x1"), None), None);
        assert_eq!(action_uri(ToastAct::Copy, None, Some(ROW)), None);
        assert_eq!(action_uri(ToastAct::Join, None, Some("n1")), None);
    }

    #[test]
    fn a_button_round_trips_and_a_misfit_act_is_dropped() {
        let uri = action_uri(ToastAct::Later, Some("/email/x1"), Some(ROW)).unwrap();
        assert_eq!(
            parse(&uri),
            Some(ToastClick {
                open: Some("/email/x1".into()),
                receipt: Some(ROW.into()),
                act: Some(ToastAct::Later),
            })
        );
        // No such act, or one missing what it needs: a plain click.
        for uri in [
            format!("klorn://toast?act=approve&open=/email/x1&receipt={ROW}"),
            format!("klorn://toast?act=send&receipt={ROW}"),
            format!("klorn://toast?act=done&open=/today&receipt={ROW}"),
            format!("klorn://toast?act=copy&open=/today&receipt={ROW}"),
            format!("klorn://toast?act=enter&open=/today&receipt={ROW}"),
            "klorn://toast?act=join".to_string(),
            format!("klorn://toast?act=DONE&open=/email/x1&receipt={ROW}"),
        ] {
            assert_eq!(parse(&uri).unwrap().act, None, "{uri}");
        }
        // The first act counts.
        assert_eq!(
            parse(&format!("klorn://toast?act=join&act=snooze&receipt={ROW}"))
                .unwrap()
                .act,
            Some(ToastAct::Join)
        );
    }

    #[test]
    fn the_cold_start_script_waits_for_the_web_app_hook() {
        let script = pending_click_script(ROW);
        assert!(script.contains(&format!("window.__klornToastClicked('{ROW}')")));
        assert!(script.contains("setTimeout(t,200)"));
        assert!(script.contains("n++<50"));
    }
}
