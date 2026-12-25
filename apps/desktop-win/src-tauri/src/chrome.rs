//! The main window's frame (W-2, founder decision F4: "Snap Layouts must keep
//! working, or fall back to the system title bar").
//!
//! `windowChrome` (settings.rs) picks one of three, `custom` by default:
//!
//! - **system** — Windows' title bar, untouched; the choice in Settings.
//! - **mica** — Windows' own title bar and caption buttons with the Mica
//!   backdrop behind them (`DWMWA_SYSTEMBACKDROP_TYPE`) and dark mode
//!   following the OS theme (`DWMWA_USE_IMMERSIVE_DARK_MODE`). Snap Layouts
//!   are Windows' own. Where Mica is unavailable (Windows 10, Windows 11
//!   before 22H2) the caption is painted in the app canvas colour instead, so
//!   the frame and the page never show two tones.
//! - **custom** — Klorn's 48px title bar with search, drawn by the page
//!   (bridge.js) over a window without decorations. HTML caption buttons
//!   cannot answer `WM_NCHITTEST` with `HTMAXBUTTON` — the WebView2 child
//!   covers the client area, so the window procedure is never asked — and
//!   without that answer Windows 11 shows no Snap Layouts flyout. So a small
//!   native child window sits on top of the page's maximize button
//!   (`SnapOverlay`): it never paints, answers every hit test with
//!   `HTMAXBUTTON`, maximizes / restores on click, and tells the page when the
//!   pointer enters and leaves so the button can still show its hover state.
//!   Its rectangle is computed from the same constants the page's CSS uses
//!   (`CAPTION_W`, `TITLEBAR_H`) and recomputed on every resize and DPI
//!   change. The custom bar paints the Mica fallback colours (#F3F3F3 /
//!   #202020), the surfaces the spec measured text contrast on.
//!
//! **High contrast**: with Windows' high-contrast mode on at start, both
//! `mica` and `custom` fall back to `system`, so every colour comes from the
//! user's theme. (A change while Klorn runs applies on the next start; the
//! custom bar's CSS also follows `forced-colors`.)
//!
//! **Before Windows 11** `custom` falls back to `system` too: rounded corners,
//! the shadow and Snap Layouts, which the bar is made for, are Windows 11's.

use tauri::window::Color;
use tauri::Theme;

use crate::settings::WindowChrome;

/// Width of one caption button, logical px (Fluent: 46).
pub const CAPTION_W: i32 = 46;
/// Height of the custom title bar, logical px (Fluent: 48 with search).
pub const TITLEBAR_H: i32 = 48;
/// The Mica fallback surfaces the custom bar paints (Fluent Mica fallback).
pub const BAR_LIGHT: Color = Color(0xF3, 0xF3, 0xF3, 0xFF);
pub const BAR_DARK: Color = Color(0x20, 0x20, 0x20, 0xFF);

/// The first Windows 11 build.
pub const WINDOWS_11: u32 = 22000;

/// Whether Klorn's own title bar can be used on this Windows. Pure.
pub fn own_bar_supported(build: u32) -> bool {
    build >= WINDOWS_11
}

/// The frame to build: high contrast always gets Windows' own, and so does
/// Klorn's bar where it is not supported. Pure.
pub fn effective(requested: WindowChrome, high_contrast: bool, build: u32) -> WindowChrome {
    if high_contrast || (requested == WindowChrome::Custom && !own_bar_supported(build)) {
        WindowChrome::System
    } else {
        requested
    }
}

/// Logical px at `dpi` → physical px, rounded to nearest (96 dpi = 100%). Pure.
pub fn scaled(logical: i32, dpi: u32) -> i32 {
    let dpi = dpi.max(1) as i64;
    let v = logical as i64;
    let sign = if v < 0 { -1 } else { 1 };
    (sign * ((v.abs() * dpi + 48) / 96)) as i32
}

/// The maximize button's rectangle in the window's client area, physical px:
/// (x, y, width, height). The page lays the three caption buttons out from
/// the right edge — close, maximize, minimize — each `CAPTION_W` wide and
/// `TITLEBAR_H` tall. Pure.
pub fn max_button_rect(client_width: i32, dpi: u32) -> (i32, i32, i32, i32) {
    let right = client_width - scaled(CAPTION_W, dpi);
    let left = client_width - scaled(2 * CAPTION_W, dpi);
    (left, 0, (right - left).max(0), scaled(TITLEBAR_H, dpi))
}

/// A colour as CSS `#RRGGBB` (the bridge's title bar CSS). Pure.
pub fn css_hex(color: Color) -> String {
    let Color(r, g, b, _) = color;
    format!("#{r:02X}{g:02X}{b:02X}")
}

/// A COLORREF (0x00BBGGRR) for a colour. Pure.
pub fn colorref(color: Color) -> u32 {
    let Color(r, g, b, _) = color;
    ((b as u32) << 16) | ((g as u32) << 8) | (r as u32)
}

/// Caption colour and caption text colour when Mica is unavailable: the app
/// canvas (theme.rs) and its ink. Pure.
pub fn fallback_caption(theme: Theme) -> (u32, u32) {
    match theme {
        Theme::Dark => (colorref(crate::theme::DARK_CANVAS), colorref(Color(0xFF, 0xFF, 0xFF, 0xFF))),
        _ => (colorref(crate::theme::LIGHT_CANVAS), colorref(Color(0x1A, 0x1A, 0x1A, 0xFF))),
    }
}

#[cfg(windows)]
pub use native::*;

#[cfg(windows)]
mod native {
    use std::cell::Cell;
    use std::sync::OnceLock;

    use tauri::{Theme, WebviewWindow, Wry};

    use super::{fallback_caption, max_button_rect};
    use crate::win32::*;

    fn hwnd_of(win: &WebviewWindow<Wry>) -> Option<HWND> {
        win.hwnd().ok().map(|h| h.0 as isize)
    }

    pub fn high_contrast_on() -> bool {
        high_contrast()
    }

    pub fn windows_build() -> u32 {
        build_number()
    }

    /// `mica`: dark mode for the OS theme, then Mica; where Windows refuses
    /// Mica, the canvas colour on the caption. Re-run on every theme change.
    pub fn apply_mica(win: &WebviewWindow<Wry>, theme: Theme) {
        let Some(hwnd) = hwnd_of(win) else { return };
        let dark = matches!(theme, Theme::Dark);
        dwm_set_u32(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, dark as u32);
        if dwm_set_u32(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, DWMSBT_MAINWINDOW) {
            // Mica shows through the default caption colour.
            dwm_set_u32(hwnd, DWMWA_CAPTION_COLOR, DWMWA_COLOR_DEFAULT);
            dwm_set_u32(hwnd, DWMWA_TEXT_COLOR, DWMWA_COLOR_DEFAULT);
        } else {
            let (caption, text) = fallback_caption(theme);
            dwm_set_u32(hwnd, DWMWA_CAPTION_COLOR, caption);
            dwm_set_u32(hwnd, DWMWA_TEXT_COLOR, text);
        }
    }

    /// Tauri's own child window for the top edge of a window without
    /// decorations (tauri-runtime-wry, undecorated_resizing.rs).
    const EDGE_CLASS: &str = "TAURI_DRAG_RESIZE_BORDERS";

    /// Put that edge back above the page. A resize can leave the page on top
    /// of it, and the window can then no longer be made taller by its top edge.
    fn raise_top_edge(parent: HWND) {
        let class = wide(EDGE_CLASS);
        // SAFETY: a lookup among a live window's children; only the order of
        // the child found changes.
        unsafe {
            let edge = FindWindowExW(parent, 0, class.as_ptr(), std::ptr::null());
            if edge != 0 {
                SetWindowPos(edge, HWND_TOP, 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE);
            }
        }
    }

    /// Per-overlay state, owned by the overlay window (GWLP_USERDATA).
    struct OverlayState {
        parent: HWND,
        hovering: Cell<bool>,
        notify: Box<dyn Fn(bool)>,
    }

    const CLASS_NAME: &str = "KlornSnapOverlay";

    fn class_atom() -> u16 {
        static ATOM: OnceLock<u16> = OnceLock::new();
        *ATOM.get_or_init(|| {
            let name = wide(CLASS_NAME);
            // SAFETY: plain class registration; the name buffer outlives the
            // call (Windows copies it), the brush is a stock object.
            unsafe {
                let class = WNDCLASSEXW {
                    cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                    style: 0,
                    lpfnWndProc: Some(overlay_proc),
                    cbClsExtra: 0,
                    cbWndExtra: 0,
                    hInstance: GetModuleHandleW(std::ptr::null()),
                    hIcon: 0,
                    hCursor: LoadCursorW(0, IDC_ARROW as *const u16),
                    hbrBackground: GetStockObject(NULL_BRUSH),
                    lpszMenuName: std::ptr::null(),
                    lpszClassName: name.as_ptr(),
                    hIconSm: 0,
                };
                RegisterClassExW(&class)
            }
        })
    }

    unsafe extern "system" fn overlay_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        let state = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const OverlayState;
        match msg {
            WM_NCHITTEST if !state.is_null() => {
                let state = &*state;
                if !state.hovering.get() {
                    state.hovering.set(true);
                    (state.notify)(true);
                    let mut track = TRACKMOUSEEVENT {
                        cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                        dwFlags: TME_LEAVE | TME_NONCLIENT,
                        hwndTrack: hwnd,
                        dwHoverTime: 0,
                    };
                    TrackMouseEvent(&mut track);
                }
                // The answer Windows 11 needs to offer Snap Layouts.
                HTMAXBUTTON
            }
            WM_NCMOUSELEAVE if !state.is_null() => {
                let state = &*state;
                if state.hovering.replace(false) {
                    (state.notify)(false);
                }
                0
            }
            WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK if wparam as isize == HTMAXBUTTON => 0,
            WM_NCLBUTTONUP if wparam as isize == HTMAXBUTTON && !state.is_null() => {
                let parent = (*state).parent;
                let command = if IsZoomed(parent) != 0 { SC_RESTORE } else { SC_MAXIMIZE };
                SendMessageW(parent, WM_SYSCOMMAND, command, 0);
                0
            }
            // Clicking the overlay must not take focus from the page.
            WM_MOUSEACTIVATE => MA_NOACTIVATE,
            // Never paints: the page's own button shows through.
            WM_ERASEBKGND => 1,
            WM_PAINT => {
                ValidateRect(hwnd, std::ptr::null());
                0
            }
            WM_NCDESTROY => {
                if !state.is_null() {
                    SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
                    drop(Box::from_raw(state as *mut OverlayState));
                }
                DefWindowProcW(hwnd, msg, wparam, lparam)
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    /// The overlay over the custom bar's maximize button. Lives as long as
    /// the main window (a child window is destroyed with its parent).
    #[derive(Default)]
    pub struct SnapOverlay(std::sync::Mutex<Option<isize>>);

    impl SnapOverlay {
        /// Create the overlay on `win` and place it. Main thread only.
        pub fn install(&self, win: &WebviewWindow<Wry>) {
            let Some(parent) = hwnd_of(win) else { return };
            let atom = class_atom();
            if atom == 0 {
                eprintln!("[chrome] could not register the snap overlay class");
                return;
            }
            let page = win.clone();
            let state = Box::new(OverlayState {
                parent,
                hovering: Cell::new(false),
                notify: Box::new(move |hover| {
                    let _ = page.eval(crate::bridge::dispatch_script(
                        "caption-max-hover",
                        &serde_json::Value::Bool(hover),
                    ));
                }),
            });
            let class = wide(CLASS_NAME);
            // SAFETY: a child of a live window; the state pointer is handed
            // to the window and freed in its WM_NCDESTROY.
            let child = unsafe {
                CreateWindowExW(
                    0,
                    class.as_ptr(),
                    std::ptr::null(),
                    WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                    0,
                    0,
                    0,
                    0,
                    parent,
                    0,
                    GetModuleHandleW(std::ptr::null()),
                    std::ptr::null(),
                )
            };
            if child == 0 {
                eprintln!("[chrome] could not create the snap overlay");
                return;
            }
            // SAFETY: child is the window just created.
            unsafe {
                SetWindowLongPtrW(child, GWLP_USERDATA, Box::into_raw(state) as isize);
            }
            if let Ok(mut slot) = self.0.lock() {
                *slot = Some(child);
            }
            self.position(win);
        }

        /// Re-place the overlay after a resize or a DPI change, on top of the
        /// page (the WebView2 child is re-ordered when it resizes).
        pub fn position(&self, win: &WebviewWindow<Wry>) {
            let Some(parent) = hwnd_of(win) else { return };
            let Some(child) = self.0.lock().ok().and_then(|slot| *slot) else {
                return;
            };
            // SAFETY: both handles are checked live before use.
            unsafe {
                if IsWindow(child) == 0 {
                    return;
                }
                let mut rect = RECT {
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                };
                if GetClientRect(parent, &mut rect) == 0 {
                    return;
                }
                let (x, y, w, h) = max_button_rect(rect.right - rect.left, GetDpiForWindow(parent));
                // Trial branch only: the same build without the fix.
                if std::env::var_os("KLORN_TRIAL_NO_RAISE").is_none() {
                    raise_top_edge(parent);
                }
                SetWindowPos(child, HWND_TOP, x, y, w, h, SWP_NOACTIVATE | SWP_SHOWWINDOW);
            }
        }
    }
}

/// Elsewhere (cargo check / test on macOS or Linux) the frame is Windows'.
#[cfg(not(windows))]
mod portable {
    use tauri::{Theme, WebviewWindow, Wry};

    pub fn high_contrast_on() -> bool {
        false
    }

    pub fn windows_build() -> u32 {
        super::WINDOWS_11
    }

    pub fn apply_mica(_win: &WebviewWindow<Wry>, _theme: Theme) {}

    #[derive(Default)]
    pub struct SnapOverlay;

    impl SnapOverlay {
        pub fn install(&self, _win: &WebviewWindow<Wry>) {}
        pub fn position(&self, _win: &WebviewWindow<Wry>) {}
    }
}

#[cfg(not(windows))]
pub use portable::*;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn high_contrast_always_gets_the_system_frame() {
        for requested in [WindowChrome::System, WindowChrome::Mica, WindowChrome::Custom] {
            assert_eq!(effective(requested, true, 26200), WindowChrome::System);
            assert_eq!(effective(requested, false, 26200), requested);
        }
    }

    #[test]
    fn klorns_bar_needs_windows_11() {
        let on = |build| effective(WindowChrome::Custom, false, build);
        assert_eq!(on(22000), WindowChrome::Custom);
        // Windows 10 22H2, and a version that could not be read.
        assert_eq!(on(19045), WindowChrome::System);
        assert_eq!(on(0), WindowChrome::System);
        // Mica has its own fallback (apply_mica).
        assert_eq!(effective(WindowChrome::Mica, false, 19045), WindowChrome::Mica);
    }

    #[test]
    fn logical_px_scale_with_rounding() {
        assert_eq!(scaled(46, 96), 46);
        assert_eq!(scaled(46, 144), 69);
        assert_eq!(scaled(48, 120), 60);
        // 46 × 1.25 = 57.5 → 58 (round half up), never truncated to 57.
        assert_eq!(scaled(46, 120), 58);
        assert_eq!(scaled(-46, 120), -58);
    }

    #[test]
    fn the_overlay_covers_exactly_the_maximize_button() {
        // 100 %: [close 46][max 46][min 46] from the right edge of 1200.
        assert_eq!(max_button_rect(1200, 96), (1108, 0, 46, 48));
        // 150 %: client 1800 physical px.
        assert_eq!(max_button_rect(1800, 144), (1662, 0, 69, 72));
        // 125 %: widths come from rounded edges, so no gap or overlap with
        // the neighbouring buttons.
        let (x, _, w, h) = max_button_rect(1500, 120);
        assert_eq!(x + w, 1500 - scaled(CAPTION_W, 120));
        assert_eq!(x, 1500 - scaled(2 * CAPTION_W, 120));
        assert_eq!(h, 60);
    }

    #[test]
    fn colours_become_colorrefs() {
        assert_eq!(colorref(Color(0x11, 0x22, 0x33, 0xFF)), 0x0033_2211);
        assert_eq!(fallback_caption(Theme::Dark).0, 0x000B_0A0A);
        assert_eq!(fallback_caption(Theme::Light).0, 0x00FF_FFFF);
    }

    #[test]
    fn the_bar_colours_are_the_mica_fallbacks() {
        assert_eq!(css_hex(BAR_LIGHT), "#F3F3F3");
        assert_eq!(css_hex(BAR_DARK), "#202020");
        assert_eq!(css_hex(Color(0x0a, 0xbc, 0x01, 0xFF)), "#0ABC01");
    }
}
