//! The tray (close-to-tray since 0.1; W-3 adds what it knows).
//!
//! Closing the main window hides it instead of quitting, so the web app keeps
//! its real-time connection and can still raise PUSH / meeting banners; the
//! tray icon brings the window back or quits for real.
//!
//! W-3 (founder decisions F1 and §2.1): the tray and the taskbar carry the
//! app's ONE number, `needsYouCount` — a "Needs you: N" line, the tooltip, and
//! the taskbar overlay badge (badge.rs) — and the tray menu lists Up next, the
//! next two timed events from `GET /api/calendar/next`, with **Join** only for
//! a link the server already checked AND that is on a known meeting host here
//! (`join_url`). The page feeds both through one command, `set_tray_state`
//! (main window only), polled by bridge.js; everything is re-checked here.
//! Quick Ask is one click away, and its global shortcut can be switched off.

use std::sync::{Mutex, MutexGuard};

use serde::Deserialize;
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Runtime, Url, Window};
use tauri_plugin_opener::OpenerExt;

use crate::banner::clean;
use crate::settings::{self, SettingsState, ShellSettings};
use crate::strings::{self, Strings};
use crate::{badge, quick};

const MAIN_WINDOW: &str = "main";
const TRAY_ID: &str = "klorn-tray";
const MENU_OPEN: &str = "open";
const MENU_QUIT: &str = "quit";
const MENU_QUICK: &str = "quick";
const MENU_QUICK_TOGGLE: &str = "quick-toggle";
const MENU_JOIN_PREFIX: &str = "join-";
const TITLE_MAX: usize = 60;
const WHEN_MAX: usize = 24;
const URL_MAX: usize = 2048;
const COUNT_MAX: i64 = 9_999;
pub const UP_NEXT_MAX: usize = 2;

/// Meeting hosts a Join may open (the server's own list, pim/calendar-next.ts:
/// Meet, Zoom, Teams, Webex).
const JOIN_HOSTS: [&str; 5] = [
    "meet.google.com",
    "teams.microsoft.com",
    "teams.live.com",
    "zoom.us",
    "webex.com",
];
const JOIN_HOST_SUFFIXES: [&str; 2] = [".zoom.us", ".webex.com"];

/// A join link the shell will open: https, no credentials, on a known
/// meeting host. Pure.
pub fn join_url(raw: Option<&str>) -> Option<String> {
    let raw = raw?;
    if raw.len() > URL_MAX {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let host = url.host_str()?.to_ascii_lowercase();
    let known = JOIN_HOSTS.contains(&host.as_str())
        || JOIN_HOST_SUFFIXES.iter().any(|s| host.ends_with(s));
    known.then(|| url.to_string())
}

/// One Up next event, as the page sends it.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UpNextInput {
    pub title: String,
    pub when: String,
    pub in_progress: bool,
    pub join_url: Option<String>,
}

/// What the page sends: the count (null while unknown or signed out) and
/// Up next.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct TrayInput {
    pub count: Option<i64>,
    pub events: Vec<UpNextInput>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpNext {
    pub title: String,
    pub when: String,
    pub in_progress: bool,
    pub join: Option<String>,
}

/// The checked state the tray shows.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TrayView {
    pub count: Option<u32>,
    pub events: Vec<UpNext>,
}

/// The page's input, checked: a count in range, at most two events with
/// plain-text titles, a join link only on a known host. Pure.
pub fn sanitize(input: &TrayInput) -> TrayView {
    let count = input
        .count
        .filter(|n| *n >= 0)
        .map(|n| n.min(COUNT_MAX) as u32);
    let events = input
        .events
        .iter()
        .filter_map(|e| {
            let title = clean(&e.title, TITLE_MAX);
            (!title.is_empty()).then(|| UpNext {
                title,
                when: clean(&e.when, WHEN_MAX),
                in_progress: e.in_progress,
                join: join_url(e.join_url.as_deref()),
            })
        })
        .take(UP_NEXT_MAX)
        .collect();
    TrayView { count, events }
}

/// One line of the tray menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Entry {
    Info(String),
    Action { id: String, label: String },
    Check { id: String, label: String, checked: bool },
    Separator,
}

fn event_line(e: &UpNext, s: &Strings) -> String {
    let when = if e.in_progress { s.now } else { e.when.as_str() };
    if when.is_empty() {
        e.title.clone()
    } else {
        format!("{when} · {}", e.title)
    }
}

/// The tray menu for a state. Pure.
pub fn menu_model(view: &TrayView, settings: &ShellSettings, s: &Strings) -> Vec<Entry> {
    let mut out = Vec::new();
    if let Some(n) = view.count {
        out.push(Entry::Info(if n == 0 {
            s.needs_you_none.to_string()
        } else {
            s.needs_you_count.replace("{n}", &n.to_string())
        }));
    }
    if settings.tray_up_next && !view.events.is_empty() {
        if !out.is_empty() {
            out.push(Entry::Separator);
        }
        out.push(Entry::Info(s.up_next.to_string()));
        for (i, e) in view.events.iter().enumerate() {
            let line = event_line(e, s);
            out.push(match &e.join {
                Some(_) => Entry::Action {
                    id: format!("{MENU_JOIN_PREFIX}{i}"),
                    label: format!("{} · {line}", s.join),
                },
                None => Entry::Info(line),
            });
        }
    }
    if !out.is_empty() {
        out.push(Entry::Separator);
    }
    out.push(Entry::Action {
        id: MENU_QUICK.into(),
        label: s.quick_ask.into(),
    });
    out.push(Entry::Check {
        id: MENU_QUICK_TOGGLE.into(),
        label: s
            .quick_ask_shortcut
            .replace("{key}", &settings.quick_ask_shortcut),
        checked: settings.quick_ask_enabled,
    });
    out.push(Entry::Separator);
    out.push(Entry::Action {
        id: MENU_OPEN.into(),
        label: s.open.into(),
    });
    out.push(Entry::Action {
        id: MENU_QUIT.into(),
        label: s.quit.into(),
    });
    out
}

/// The tooltip: "Klorn", or "Klorn — Needs you: 3". Pure.
pub fn tooltip(view: &TrayView, s: &Strings) -> String {
    match view.count {
        Some(n) if n > 0 => format!(
            "Klorn — {}",
            s.needs_you_count.replace("{n}", &n.to_string())
        ),
        _ => "Klorn".into(),
    }
}

/// The join link behind a `join-N` menu id. Pure.
pub fn join_for(view: &TrayView, id: &str) -> Option<String> {
    let index: usize = id.strip_prefix(MENU_JOIN_PREFIX)?.parse().ok()?;
    view.events.get(index)?.join.clone()
}

/// The tray's live state (managed).
#[derive(Default)]
pub struct TrayData(Mutex<TrayView>);

impl TrayData {
    fn slot(&self) -> MutexGuard<'_, TrayView> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// Bring the main window back: un-hide, un-minimize, focus.
pub fn show_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(win) = app.get_webview_window(MAIN_WINDOW) {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

fn build_menu<R: Runtime>(app: &AppHandle<R>, model: &[Entry]) -> tauri::Result<Menu<R>> {
    let mut items: Vec<Box<dyn IsMenuItem<R>>> = Vec::new();
    for entry in model {
        match entry {
            Entry::Info(text) => {
                items.push(Box::new(MenuItem::new(app, text.as_str(), false, None::<&str>)?))
            }
            Entry::Action { id, label } => items.push(Box::new(MenuItem::with_id(
                app,
                id.as_str(),
                label.as_str(),
                true,
                None::<&str>,
            )?)),
            Entry::Check { id, label, checked } => items.push(Box::new(CheckMenuItem::with_id(
                app,
                id.as_str(),
                label.as_str(),
                true,
                *checked,
                None::<&str>,
            )?)),
            Entry::Separator => items.push(Box::new(PredefinedMenuItem::separator(app)?)),
        }
    }
    let refs: Vec<&dyn IsMenuItem<R>> = items.iter().map(|item| item.as_ref()).collect();
    Menu::with_items(app, &refs)
}

/// Rebuild the menu, tooltip and taskbar badge from the current state.
pub fn refresh<R: Runtime>(app: &AppHandle<R>) {
    let view = app.state::<TrayData>().slot().clone();
    let settings = app.state::<SettingsState>().get();
    let s = strings::current();
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        if let Ok(menu) = build_menu(app, &menu_model(&view, &settings, s)) {
            let _ = tray.set_menu(Some(menu));
        }
        let _ = tray.set_tooltip(Some(tooltip(&view, s)));
    }
    if let Some(win) = app.get_webview_window(MAIN_WINDOW) {
        let icon = view
            .count
            .and_then(badge::rgba)
            .map(|px| Image::new_owned(px, badge::SIZE, badge::SIZE));
        let _ = win.set_overlay_icon(icon);
    }
}

fn on_menu<R: Runtime>(app: &AppHandle<R>, id: &str) {
    match id {
        MENU_OPEN => show_main(app),
        MENU_QUIT => app.exit(0),
        MENU_QUICK => quick::show(app),
        MENU_QUICK_TOGGLE => {
            let enabled = app.state::<SettingsState>().get().quick_ask_enabled;
            if let Err(err) = settings::set_quick_ask_enabled(app, !enabled) {
                eprintln!("[tray] {err}");
            }
            // Re-render either way: a check item flips itself on click.
            refresh(app);
        }
        other => {
            let link = join_for(&app.state::<TrayData>().slot(), other);
            if let Some(url) = link {
                let _ = app.opener().open_url(url, None::<&str>);
            }
        }
    }
}

pub fn install<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let settings = app.state::<SettingsState>().get();
    let s = strings::current();
    let menu = build_menu(app, &menu_model(&TrayView::default(), &settings, s))?;
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Klorn")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| on_menu(app, event.id().as_ref()))
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

/// The page's tray feed (bridge.js `refreshTray`). Main window only.
#[tauri::command]
pub fn set_tray_state<R: Runtime>(
    app: AppHandle<R>,
    window: Window<R>,
    state: TrayInput,
) -> Result<(), String> {
    if window.label() != MAIN_WINDOW {
        return Err("only the main window feeds the tray".into());
    }
    let view = sanitize(&state);
    {
        let data = app.state::<TrayData>();
        let mut slot = data.slot();
        if *slot == view {
            return Ok(());
        }
        *slot = view;
    }
    refresh(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::strings::{EN, KO};

    fn input(count: Option<i64>, events: Vec<UpNextInput>) -> TrayInput {
        TrayInput { count, events }
    }

    fn event(title: &str, join: Option<&str>) -> UpNextInput {
        UpNextInput {
            title: title.into(),
            when: "10:30 AM".into(),
            in_progress: false,
            join_url: join.map(Into::into),
        }
    }

    #[test]
    fn join_opens_only_known_meeting_hosts_over_https() {
        for ok in [
            "https://meet.google.com/abc-defg-hij",
            "https://us02web.zoom.us/j/123?pwd=x",
            "https://zoom.us/j/1",
            "https://teams.microsoft.com/l/meetup-join/x",
            "https://teams.live.com/meet/1",
            "https://acme.webex.com/meet/kim",
        ] {
            assert!(join_url(Some(ok)).is_some(), "{ok}");
        }
        for bad in [
            "http://meet.google.com/abc",
            "https://evil.example/meet.google.com",
            "https://meet.google.com.evil.example/x",
            "https://notzoom.us/j/1",
            "https://user:pw@zoom.us/j/1",
            "javascript:alert(1)",
            "file:///C:/Windows/system32/calc.exe",
            "",
        ] {
            assert!(join_url(Some(bad)).is_none(), "{bad}");
        }
        assert!(join_url(Some(&format!("https://zoom.us/j/{}", "1".repeat(URL_MAX)))).is_none());
        assert!(join_url(None).is_none());
    }

    #[test]
    fn the_input_is_checked_before_it_is_shown() {
        let view = sanitize(&input(
            Some(-3),
            vec![
                event("  ", None),
                event("Standup\u{1b}[31m", Some("https://evil.example/x")),
                event("1:1 with Lee", Some("https://meet.google.com/x")),
                event("Third", None),
            ],
        ));
        assert_eq!(view.count, None);
        assert_eq!(view.events.len(), 2);
        assert_eq!(view.events[0].title, "Standup[31m");
        assert_eq!(view.events[0].join, None);
        assert_eq!(
            view.events[1].join.as_deref(),
            Some("https://meet.google.com/x")
        );
        assert_eq!(sanitize(&input(Some(1_000_000), vec![])).count, Some(9_999));
    }

    #[test]
    fn the_menu_shows_the_count_up_next_and_join_only_with_a_link() {
        let view = sanitize(&input(
            Some(3),
            vec![
                event("Standup", Some("https://zoom.us/j/1")),
                event("Lunch", None),
            ],
        ));
        let model = menu_model(&view, &ShellSettings::default(), &EN);
        assert_eq!(model[0], Entry::Info("Needs you: 3".into()));
        assert_eq!(model[1], Entry::Separator);
        assert_eq!(model[2], Entry::Info("Up next".into()));
        assert_eq!(
            model[3],
            Entry::Action {
                id: "join-0".into(),
                label: "Join · 10:30 AM · Standup".into()
            }
        );
        assert_eq!(model[4], Entry::Info("10:30 AM · Lunch".into()));
        assert_eq!(
            join_for(&view, "join-0").as_deref(),
            Some("https://zoom.us/j/1")
        );
        assert_eq!(join_for(&view, "join-1"), None);
        assert_eq!(join_for(&view, "join-9"), None);
        assert_eq!(join_for(&view, "quit"), None);
    }

    #[test]
    fn up_next_can_be_turned_off_and_an_unknown_count_is_not_shown() {
        let view = sanitize(&input(None, vec![event("Standup", None)]));
        let settings = ShellSettings {
            tray_up_next: false,
            ..ShellSettings::default()
        };
        let model = menu_model(&view, &settings, &EN);
        assert!(!model
            .iter()
            .any(|e| matches!(e, Entry::Info(t) if t == "Up next")));
        assert!(!model
            .iter()
            .any(|e| matches!(e, Entry::Info(t) if t.starts_with("Needs you"))));
        // Always there: Quick Ask, its shortcut switch, Open, Quit.
        let ids: Vec<&str> = model
            .iter()
            .filter_map(|e| match e {
                Entry::Action { id, .. } | Entry::Check { id, .. } => Some(id.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(ids, ["quick", "quick-toggle", "open", "quit"]);
    }

    #[test]
    fn an_event_under_way_reads_now() {
        let mut e = event("Standup", None);
        e.in_progress = true;
        let view = sanitize(&input(Some(0), vec![e]));
        let model = menu_model(&view, &ShellSettings::default(), &KO);
        assert_eq!(model[0], Entry::Info("처리할 일 없음".into()));
        assert!(model.contains(&Entry::Info("진행 중 · Standup".into())));
    }

    #[test]
    fn the_shortcut_switch_names_the_key_and_its_state() {
        let settings = ShellSettings {
            quick_ask_enabled: false,
            quick_ask_shortcut: "Ctrl+Shift+K".into(),
            ..ShellSettings::default()
        };
        let model = menu_model(&TrayView::default(), &settings, &EN);
        assert!(model.contains(&Entry::Check {
            id: "quick-toggle".into(),
            label: "Quick Ask shortcut (Ctrl+Shift+K)".into(),
            checked: false,
        }));
    }

    #[test]
    fn the_tooltip_carries_the_count() {
        let mut view = TrayView::default();
        assert_eq!(tooltip(&view, &EN), "Klorn");
        view.count = Some(0);
        assert_eq!(tooltip(&view, &EN), "Klorn");
        view.count = Some(12);
        assert_eq!(tooltip(&view, &EN), "Klorn — Needs you: 12");
    }
}
