// Klorn for Windows — a Tauri shell around the hosted web app.
//
// This is deliberately thin: the window IS app.klorn.ai. Everything the shell
// adds is listed here, and nothing else:
//   • single instance — a second launch shows and focuses the first window
//   • the opener plugin — so the web app's shell.ts can hand Google OAuth to
//     the SYSTEM browser (Google rejects OAuth inside embedded webviews)
//   • OS banners for PUSH mail and meetings starting soon — the web app
//     (lib/native/tauri-notify.ts) calls our `show_banner` command (banner.rs,
//     title + body + the page a click opens: Today or one mail); the plugin's
//     own commands are NOT exposed to it. A click — on screen or from the
//     Action Center — launches `klorn://toast?…` (toast_link.rs): it brings
//     the window back and opens that page, starting Klorn if it was quit.
//     With `toastActions` on, mail toasts carry Later / Done and meeting
//     toasts Join / Snooze (actions.rs) — never an approval. A mail with a live
//     sign-in code gets Copy code whatever that setting says (clipboard.rs), and Enter,
//     which types it into the app in front, while the server offers it
//     (enter.rs, typing.rs)
//   • close-to-tray (tray.rs) — closing hides the window so banners keep
//     arriving; the tray's Quit really quits. The tray and the taskbar badge
//     show the one "needs you" count, the tray menu what is up next
//   • start at sign-in (autostart.rs) — opt-in, OFF until the user says yes
//     in the web app; a login launch starts in the tray
//   • a window background matched to the OS theme (theme.rs) — no white flash
//   • the shell bridge (bridge.rs / bridge.js) — `data-os="win"` and friends
//     on the page, `window.__klornShell` for the shell's own commands
//   • the window frame (chrome.rs) — Windows' title bar by default; Mica or
//     Klorn's own title bar by setting, Snap Layouts kept either way
//   • pop-out readers (windows.rs) — one mail in its own window
//   • Quick Ask (quick.rs, hotkey.rs) — Ctrl+Alt+K from anywhere, a small
//     Assistant that answers and never approves
//   • shell settings (settings.rs) — a JSON file in the app config folder
// The web app detects this shell via the injected IPC global
// (window.__TAURI_INTERNALS__) and takes its PKCE poll login flow; the deep
// link relay flow stays Capacitor-only.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod actions;
mod autostart;
mod badge;
mod banner;
mod bar;
mod bridge;
mod chrome;
mod clipboard;
mod enter;
mod hotkey;
mod quick;
mod settings;
mod strings;
mod theme;
mod toast_link;
mod tray;
#[cfg(windows)]
mod typing;
#[cfg(windows)]
mod win32;
mod windows;

use std::sync::OnceLock;
use std::time::Instant;

use tauri::webview::PageLoadEvent;
use tauri::{Manager, Theme, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

use actions::PendingAction;
use banner::RecentToasts;
use bar::BarWatch;
use bridge::Role;
use chrome::SnapOverlay;
use enter::EnterState;
use settings::{SettingsState, WindowChrome};
use toast_link::PendingReceipt;
use tray::TrayData;

const MAIN: &str = "main";

/// The frame the main window was built with this run (after the
/// high-contrast fallback). Set once in `setup`.
static CHROME: OnceLock<WindowChrome> = OnceLock::new();

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // A toast click (on screen or from the Action Center) while Klorn
            // runs arrives as a second launch with its klorn:// link.
            if let Some(click) = toast_link::from_args(&args) {
                toast_link::deliver(app, &click);
                return;
            }
            // A sign-in launch while Klorn already runs stays in the tray.
            if !autostart::launched_at_login(&args) {
                tray::show_main(app);
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(autostart::plugin())
        .plugin(hotkey::plugin())
        .invoke_handler(tauri::generate_handler![
            banner::show_banner,
            settings::get_shell_settings,
            settings::set_shell_settings,
            tray::set_tray_state,
            actions::toast_action_result,
            clipboard::copy_code,
            enter::enter_code,
            windows::chrome_control,
            windows::open_popout,
            quick::quick_hide,
            quick::quick_handoff,
        ])
        .manage(PendingReceipt::default())
        .manage(PendingAction::default())
        .manage(RecentToasts::default())
        .manage(EnterState::default())
        .manage(TrayData::default())
        .manage(SnapOverlay::default())
        .manage(BarWatch::default())
        // A toast click that started Klorn: its receipt waits for the page it
        // opened (toast_link::open_on_launch) and the web app's click hook; a
        // toast button's act waits for the first page of the app.
        .on_page_load(|webview, payload| {
            if webview.label() != MAIN {
                return;
            }
            if payload.event() != PageLoadEvent::Finished {
                if chrome_now() == WindowChrome::Custom {
                    bar::expect(webview.app_handle());
                }
                return;
            }
            let now = Instant::now();
            if let Some(id) = webview.state::<PendingReceipt>().for_page(payload.url(), now) {
                let _ = webview.eval(toast_link::pending_click_script(&id));
            }
            if let Some(click) = webview.state::<PendingAction>().take_for_page(payload.url(), now) {
                actions::run(webview.app_handle(), &click);
            }
        })
        .setup(|app| {
            app.manage(settings::load(app.handle()));
            let settings = app.state::<SettingsState>().get();
            let chrome = chrome::effective(
                settings.window_chrome,
                chrome::high_contrast_on(),
                chrome::windows_build(),
            );
            let _ = CHROME.set(chrome);

            // The main window: declared in tauri.conf.json with `create:
            // false`, built here so its bridge script and frame follow the
            // settings.
            let config = app
                .config()
                .app
                .windows
                .iter()
                .find(|w| w.label == MAIN)
                .cloned()
                .ok_or("tauri.conf.json declares no main window")?;
            let configured = match &config.url {
                WebviewUrl::External(url) => Some(url.clone()),
                _ => None,
            };
            let script = bridge::script(Role::Main, &settings, chrome, strings::current());
            let mut builder =
                WebviewWindowBuilder::from_config(app.handle(), &config)?.initialization_script(script);
            if chrome == WindowChrome::Custom {
                builder = builder.decorations(false);
            }
            // Trial branch only: a debugging port, so made-up mail can be shown.
            if let Ok(args) = std::env::var("KLORN_TRIAL_ARGS") {
                builder = builder.additional_browser_args(&args);
            }
            // Only the web app belongs in this window: elsewhere the shell's
            // IPC is refused, and with it the bar's buttons.
            let opener = app.handle().clone();
            builder = builder.on_navigation(move |url| {
                if windows::stays_in_app(url) {
                    return true;
                }
                if let Err(err) = opener.opener().open_url(url.as_str(), None::<&str>) {
                    eprintln!("[main] could not hand a page to the browser: {err}");
                }
                false
            });
            // Before the page can say that its bar is up.
            let load = bar::begin(app.handle());
            let win = builder.build()?;

            hotkey::install(app.handle(), &settings);
            // Fatal on purpose: close-to-tray below hides the window, so
            // without a tray there would be no way back to it.
            tray::install(app.handle())?;
            // A click on a banner opens its page in the main window.
            let handle = app.handle().clone();
            app.notification()
                .on_action(move |performed| banner::on_action(&handle, performed))?;

            // Built hidden: paint first, then show — unless Windows started
            // us at sign-in, or a toast button did (it acts in place).
            let theme = win.theme().unwrap_or(Theme::Light);
            theme::paint(&win, theme);
            match chrome {
                WindowChrome::Mica => chrome::apply_mica(&win, theme),
                WindowChrome::Custom => {
                    app.state::<SnapOverlay>().install(&win);
                    // From now, not from the first page: it may never come.
                    bar::wait(app.handle(), load);
                }
                WindowChrome::System => {}
            }
            let click = toast_link::from_args(std::env::args());
            let acting = click.as_ref().is_some_and(|c| c.act.is_some());
            if !autostart::launched_at_login(std::env::args()) && !acting {
                win.show()?;
            }
            match click {
                // A toast button that started Klorn: act once the app loads.
                Some(click) if click.act.is_some() => {
                    app.state::<PendingAction>().hold(click, Instant::now());
                }
                // Started by a click on a toast in the Action Center.
                Some(click) => toast_link::open_on_launch(
                    &win,
                    configured.as_ref(),
                    &click,
                    &app.state::<PendingReceipt>(),
                    Instant::now(),
                ),
                None => {}
            }
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. }
                if window.label() == MAIN || window.label() == quick::LABEL =>
            {
                api.prevent_close();
                let _ = window.hide();
            }
            WindowEvent::Focused(false) if window.label() == quick::LABEL => {
                // Quick Ask is transient: it goes when the user looks away.
                let _ = window.hide();
            }
            WindowEvent::ThemeChanged(theme) => {
                if let Some(win) = window.app_handle().get_webview_window(window.label()) {
                    theme::paint(&win, *theme);
                    if win.label() == MAIN && chrome_now() == WindowChrome::Mica {
                        chrome::apply_mica(&win, *theme);
                    }
                }
            }
            WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. }
                if window.label() == MAIN =>
            {
                let Some(win) = window.app_handle().get_webview_window(MAIN) else {
                    return;
                };
                if chrome_now() != WindowChrome::Custom {
                    return;
                }
                window.app_handle().state::<SnapOverlay>().position(&win);
                let maximized = win.is_maximized().unwrap_or(false);
                let _ = win.eval(bridge::dispatch_script(
                    "window-state",
                    &serde_json::json!({ "maximized": maximized }),
                ));
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("failed to launch Klorn")
        .run(|_app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                clipboard::clear_on_exit();
            }
        });
}

/// The frame the main window was built with this run.
fn chrome_now() -> WindowChrome {
    CHROME.get().copied().unwrap_or(WindowChrome::System)
}
