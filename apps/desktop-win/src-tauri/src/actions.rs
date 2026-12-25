//! What a toast button does (W-4), without bringing the window forward.
//!
//! - **Done / Later** (a mail toast): the main window's page acts with its own
//!   session through the notification-action API (#1949) — it mints a token
//!   for that one bell row (`POST /api/notification-actions/token`) and calls
//!   `/:id/done` or `/:id/later` (bridge.js `toastAction`). Done dismisses the
//!   mail's attention item, Later sets its later-today reminder; both mark the
//!   notification read. Success is silent; a failure posts one notice whose
//!   click opens the mail.
//! - **Copy code** (a toast about a mail with a live sign-in code): the page
//!   asks for the code (`POST /api/notifications/desktop-verification-codes/:id`)
//!   and hands it to `copy_code` (clipboard.rs), which clears it after 45 s.
//!   The code is in no toast, link or log. Once it is gone, or when the copy
//!   fails, a notice says so and its click opens the mail.
//! - **Enter** (beside Copy code, only while the server offers it): types the
//!   code into the field the cursor was in (enter.rs).
//! - **Join** (a meeting toast): the page reads `GET /api/calendar/next` and
//!   opens the join link of the meeting under way or starting within 15
//!   minutes — a link the server checked (known meeting hosts only). None:
//!   a notice whose click opens Klorn.
//! - **Snooze** (a meeting toast): the shell posts the same toast again in
//!   five minutes. It needs the toast's text, which only a running Klorn has;
//!   after a restart Snooze does nothing.
//!
//! None of these can approve anything (founder rule: approvals are never
//! granted from a notification): the only API calls are Done and Later on
//! the user's own bell row, reading the user's own code and counting a refused
//! site, and Join opens a
//! link.
//!
//! Klorn quit when the button was clicked: Windows starts it with the URI.
//! It stays in the tray (main.rs), and the act waits here (`PendingAction`)
//! until the app's first page has loaded, then runs as above.

use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, Runtime, Url, Window};

use crate::banner::{self, RecentToasts};
use crate::bridge::{self, APP_ORIGIN};
use crate::enter;
use crate::settings::SettingsState;
use crate::strings::{self, Strings};
use crate::toast_link::{ToastAct, ToastClick};

pub const SNOOZE_FOR: Duration = Duration::from_secs(5 * 60);
/// How long a cold start's act waits for the app's first page.
pub const HOLD_FOR: Duration = Duration::from_secs(60);

/// Run a button's act in the running app.
pub fn run<R: Runtime>(app: &AppHandle<R>, click: &ToastClick) {
    let (Some(act), Some(receipt)) = (click.act, click.receipt.as_deref()) else {
        return;
    };
    match act {
        ToastAct::Snooze => snooze(app, receipt),
        ToastAct::Enter => enter::clicked(app, click),
        _ => {
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.eval(bridge::toast_action_script(
                    act.name(),
                    receipt,
                    click.open.as_deref(),
                ));
            }
        }
    }
}

fn snooze<R: Runtime>(app: &AppHandle<R>, receipt: &str) {
    let Some(posted) = app.state::<RecentToasts>().find(receipt) else {
        return;
    };
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(SNOOZE_FOR);
        let enabled = app.state::<SettingsState>().get().toast_actions;
        let actions = banner::buttons(
            Some("meeting"),
            None,
            Some(&posted.receipt),
            false,
            enabled,
            strings::current(),
        );
        if let Err(err) = banner::post(
            &app,
            posted.title,
            posted.body,
            None,
            Some(posted.receipt),
            &actions,
        ) {
            eprintln!("[actions] snooze repost failed: {err}");
        }
    });
}

#[derive(Debug)]
struct Held {
    click: ToastClick,
    until: Instant,
}

/// A cold start's act, waiting for the app's first page (managed).
#[derive(Debug, Default)]
pub struct PendingAction(Mutex<Option<Held>>);

impl PendingAction {
    fn slot(&self) -> MutexGuard<'_, Option<Held>> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn hold(&self, click: ToastClick, now: Instant) {
        *self.slot() = Some(Held {
            click,
            until: now + HOLD_FOR,
        });
    }

    /// The held act once a page of the app has loaded — taken, so it runs
    /// once. Dropped after `HOLD_FOR`. Pure but for the lock.
    pub fn take_for_page(&self, loaded: &Url, now: Instant) -> Option<ToastClick> {
        let mut slot = self.slot();
        let held = slot.as_ref()?;
        if now >= held.until {
            *slot = None;
            return None;
        }
        let app = Url::parse(APP_ORIGIN).ok()?;
        if loaded.origin() != app.origin() {
            return None;
        }
        slot.take().map(|held| held.click)
    }
}

/// The notice for an act that could not finish: (title, body, open the
/// mail?). Success, and Snooze, post nothing. Pure.
pub fn failure_notice(act: ToastAct, ok: bool, s: &Strings) -> Option<(&'static str, &'static str, bool)> {
    if ok {
        return None;
    }
    match act {
        ToastAct::Done | ToastAct::Later => Some((s.action_failed_title, s.action_failed_body, true)),
        ToastAct::Copy | ToastAct::Enter => Some((s.copy_failed_title, s.copy_failed_body, true)),
        ToastAct::Join => Some((s.join_failed_title, s.join_failed_body, false)),
        ToastAct::Snooze => None,
    }
}

/// The page reports how a button's act went (bridge.js). Main window only.
#[tauri::command]
pub fn toast_action_result<R: Runtime>(
    app: AppHandle<R>,
    window: Window<R>,
    act: String,
    ok: bool,
    open: Option<String>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("only the main window reports toast actions".into());
    }
    let act = ToastAct::parse(&act).ok_or("unknown toast action")?;
    if let Some((title, body, with_mail)) = failure_notice(act, ok, strings::current()) {
        banner::post_notice(&app, title, body, if with_mail { open } else { None });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::strings::EN;

    fn click(act: ToastAct) -> ToastClick {
        ToastClick {
            open: Some("/email/x1".into()),
            receipt: Some("0b9f6c1e-4a51-4d1e-9c4f-2f7d1f0a9b3c".into()),
            act: Some(act),
        }
    }

    #[test]
    fn a_held_act_runs_once_on_the_first_app_page() {
        let now = Instant::now();
        let pending = PendingAction::default();
        pending.hold(click(ToastAct::Done), now);
        let other = Url::parse("https://evil.example/today").unwrap();
        assert_eq!(pending.take_for_page(&other, now), None);
        let login = Url::parse("https://app.klorn.ai/login").unwrap();
        assert_eq!(pending.take_for_page(&login, now), Some(click(ToastAct::Done)));
        assert_eq!(pending.take_for_page(&login, now), None);
    }

    #[test]
    fn a_held_act_expires() {
        let now = Instant::now();
        let pending = PendingAction::default();
        pending.hold(click(ToastAct::Later), now);
        let page = Url::parse("https://app.klorn.ai/today").unwrap();
        assert_eq!(pending.take_for_page(&page, now + HOLD_FOR), None);
        assert_eq!(pending.take_for_page(&page, now), None);
    }

    #[test]
    fn only_a_failure_posts_a_notice() {
        assert_eq!(failure_notice(ToastAct::Done, true, &EN), None);
        assert_eq!(
            failure_notice(ToastAct::Later, false, &EN),
            Some(("Couldn't finish that", "Open the mail in Klorn to try again.", true))
        );
        assert_eq!(failure_notice(ToastAct::Copy, true, &EN), None);
        assert_eq!(
            failure_notice(ToastAct::Copy, false, &EN),
            Some(("Couldn't copy the code", "Open the mail in Klorn to see it.", true))
        );
        assert!(!failure_notice(ToastAct::Join, false, &EN).unwrap().2);
        assert_eq!(failure_notice(ToastAct::Snooze, false, &EN), None);
    }
}
