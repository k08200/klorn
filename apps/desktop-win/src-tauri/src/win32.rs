//! The few Win32 / DWM calls the window chrome (chrome.rs) and
//! copying a sign-in code (clipboard.rs) need, declared
//! directly against their C signatures. Plain `extern "system"` bindings
//! instead of the `windows` crate keep this independent of that crate's
//! changing wrapper types (Option<HWND>, Result<()>, ...) across versions;
//! every declaration below is the documented ABI and nothing more.
//!
//! Handles are pointer-sized integers (`isize`), as in the Win32 headers.

#![allow(clippy::upper_case_acronyms, non_snake_case, dead_code)]

use std::ffi::c_void;

pub type HWND = isize;
pub type WPARAM = usize;
pub type LPARAM = isize;
pub type LRESULT = isize;
pub type BOOL = i32;
pub type HRESULT = i32;

pub type WNDPROC = unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT;

#[repr(C)]
pub struct WNDCLASSEXW {
    pub cbSize: u32,
    pub style: u32,
    pub lpfnWndProc: Option<WNDPROC>,
    pub cbClsExtra: i32,
    pub cbWndExtra: i32,
    pub hInstance: isize,
    pub hIcon: isize,
    pub hCursor: isize,
    pub hbrBackground: isize,
    pub lpszMenuName: *const u16,
    pub lpszClassName: *const u16,
    pub hIconSm: isize,
}

#[repr(C)]
pub struct RECT {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[repr(C)]
pub struct TRACKMOUSEEVENT {
    pub cbSize: u32,
    pub dwFlags: u32,
    pub hwndTrack: HWND,
    pub dwHoverTime: u32,
}

#[repr(C)]
pub struct HIGHCONTRASTW {
    pub cbSize: u32,
    pub dwFlags: u32,
    pub lpszDefaultScheme: *mut u16,
}

// Messages, hit-test codes and flags (WinUser.h).
pub const WM_SETCURSOR: u32 = 0x0020;
pub const WM_MOUSEACTIVATE: u32 = 0x0021;
pub const WM_NCDESTROY: u32 = 0x0082;
pub const WM_NCHITTEST: u32 = 0x0084;
pub const WM_NCLBUTTONDOWN: u32 = 0x00A1;
pub const WM_NCLBUTTONUP: u32 = 0x00A2;
pub const WM_NCLBUTTONDBLCLK: u32 = 0x00A3;
pub const WM_SYSCOMMAND: u32 = 0x0112;
pub const WM_NCMOUSELEAVE: u32 = 0x02A2;
pub const WM_PAINT: u32 = 0x000F;
pub const WM_ERASEBKGND: u32 = 0x0014;
pub const HTMAXBUTTON: isize = 9;
pub const MA_NOACTIVATE: isize = 3;
pub const SC_MAXIMIZE: usize = 0xF030;
pub const SC_RESTORE: usize = 0xF120;
pub const TME_LEAVE: u32 = 0x0000_0002;
pub const TME_NONCLIENT: u32 = 0x0000_0010;
pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_VISIBLE: u32 = 0x1000_0000;
pub const WS_CLIPSIBLINGS: u32 = 0x0400_0000;
pub const GWLP_USERDATA: i32 = -21;
pub const SWP_NOSIZE: u32 = 0x0001;
pub const SWP_NOMOVE: u32 = 0x0002;
pub const SWP_NOACTIVATE: u32 = 0x0010;
pub const SWP_SHOWWINDOW: u32 = 0x0040;
pub const HWND_TOP: HWND = 0;
pub const HWND_MESSAGE: HWND = -3;
pub const NULL_BRUSH: i32 = 5;
pub const IDC_ARROW: usize = 32512;
pub const SPI_GETHIGHCONTRAST: u32 = 0x0042;
pub const HCF_HIGHCONTRASTON: u32 = 0x0000_0001;

// Clipboard and global memory (WinUser.h, WinBase.h).
pub const CF_UNICODETEXT: u32 = 13;
pub const GMEM_MOVEABLE: u32 = 0x0002;

// DWM window attributes (dwmapi.h).
pub const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
pub const DWMWA_BORDER_COLOR: u32 = 34;
pub const DWMWA_CAPTION_COLOR: u32 = 35;
pub const DWMWA_TEXT_COLOR: u32 = 36;
pub const DWMWA_SYSTEMBACKDROP_TYPE: u32 = 38;
pub const DWMSBT_AUTO: u32 = 0;
pub const DWMSBT_MAINWINDOW: u32 = 2;
pub const DWMWA_COLOR_DEFAULT: u32 = 0xFFFF_FFFF;

#[link(name = "user32")]
extern "system" {
    pub fn RegisterClassExW(class: *const WNDCLASSEXW) -> u16;
    pub fn CreateWindowExW(
        ex_style: u32,
        class_name: *const u16,
        window_name: *const u16,
        style: u32,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        parent: HWND,
        menu: isize,
        instance: isize,
        param: *const c_void,
    ) -> HWND;
    pub fn DestroyWindow(hwnd: HWND) -> BOOL;
    pub fn IsWindow(hwnd: HWND) -> BOOL;
    pub fn FindWindowExW(
        parent: HWND,
        after: HWND,
        class: *const u16,
        title: *const u16,
    ) -> HWND;
    pub fn DefWindowProcW(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT;
    pub fn SetWindowPos(
        hwnd: HWND,
        insert_after: HWND,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        flags: u32,
    ) -> BOOL;
    pub fn GetClientRect(hwnd: HWND, rect: *mut RECT) -> BOOL;
    pub fn GetDpiForWindow(hwnd: HWND) -> u32;
    pub fn IsZoomed(hwnd: HWND) -> BOOL;
    pub fn SendMessageW(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT;
    pub fn TrackMouseEvent(event: *mut TRACKMOUSEEVENT) -> BOOL;
    pub fn SetWindowLongPtrW(hwnd: HWND, index: i32, value: isize) -> isize;
    pub fn GetWindowLongPtrW(hwnd: HWND, index: i32) -> isize;
    pub fn LoadCursorW(instance: isize, name: *const u16) -> isize;
    pub fn SetCursor(cursor: isize) -> isize;
    pub fn SystemParametersInfoW(action: u32, param: u32, pv: *mut c_void, win_ini: u32) -> BOOL;
    pub fn ValidateRect(hwnd: HWND, rect: *const RECT) -> BOOL;
    pub fn OpenClipboard(owner: HWND) -> BOOL;
    pub fn CloseClipboard() -> BOOL;
    pub fn EmptyClipboard() -> BOOL;
    pub fn SetClipboardData(format: u32, memory: isize) -> isize;
    pub fn GetClipboardData(format: u32) -> isize;
    pub fn RegisterClipboardFormatW(name: *const u16) -> u32;
}

#[link(name = "gdi32")]
extern "system" {
    pub fn GetStockObject(object: i32) -> isize;
}

#[link(name = "kernel32")]
extern "system" {
    pub fn GetModuleHandleW(name: *const u16) -> isize;
    pub fn GlobalAlloc(flags: u32, bytes: usize) -> isize;
    pub fn GlobalLock(memory: isize) -> *mut c_void;
    pub fn GlobalUnlock(memory: isize) -> BOOL;
    pub fn GlobalSize(memory: isize) -> usize;
    pub fn GlobalFree(memory: isize) -> isize;
}

#[repr(C)]
pub struct OSVERSIONINFOW {
    pub dwOSVersionInfoSize: u32,
    pub dwMajorVersion: u32,
    pub dwMinorVersion: u32,
    pub dwBuildNumber: u32,
    pub dwPlatformId: u32,
    pub szCSDVersion: [u16; 128],
}

#[link(name = "ntdll")]
extern "system" {
    pub fn RtlGetVersion(info: *mut OSVERSIONINFOW) -> i32;
}

#[link(name = "dwmapi")]
extern "system" {
    pub fn DwmSetWindowAttribute(
        hwnd: HWND,
        attribute: u32,
        value: *const c_void,
        size: u32,
    ) -> HRESULT;
}

/// A NUL-terminated UTF-16 copy of `text`, for the `*const u16` parameters.
pub fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

/// True while Windows' high-contrast mode is on. Any failure reads as off.
pub fn high_contrast() -> bool {
    let mut hc = HIGHCONTRASTW {
        cbSize: std::mem::size_of::<HIGHCONTRASTW>() as u32,
        dwFlags: 0,
        lpszDefaultScheme: std::ptr::null_mut(),
    };
    // SAFETY: SPI_GETHIGHCONTRAST fills a HIGHCONTRASTW of the size given in
    // cbSize and nothing else.
    let ok = unsafe {
        SystemParametersInfoW(
            SPI_GETHIGHCONTRAST,
            hc.cbSize,
            (&mut hc as *mut HIGHCONTRASTW).cast(),
            0,
        )
    };
    ok != 0 && hc.dwFlags & HCF_HIGHCONTRASTON != 0
}

/// Windows' build number (22000 is the first Windows 11), 0 if it cannot be
/// read. RtlGetVersion, unlike GetVersionEx, never answers with the version an
/// app's manifest names.
pub fn build_number() -> u32 {
    let mut info = OSVERSIONINFOW {
        dwOSVersionInfoSize: std::mem::size_of::<OSVERSIONINFOW>() as u32,
        dwMajorVersion: 0,
        dwMinorVersion: 0,
        dwBuildNumber: 0,
        dwPlatformId: 0,
        szCSDVersion: [0; 128],
    };
    // SAFETY: fills a structure of the size given in its first field.
    if unsafe { RtlGetVersion(&mut info) } >= 0 {
        info.dwBuildNumber
    } else {
        0
    }
}

/// Set one DWM attribute to a u32 / BOOL / COLORREF value. True on S_OK.
pub fn dwm_set_u32(hwnd: HWND, attribute: u32, value: u32) -> bool {
    // SAFETY: every attribute this module sets takes a 4-byte value.
    let hr = unsafe {
        DwmSetWindowAttribute(
            hwnd,
            attribute,
            (&value as *const u32).cast(),
            std::mem::size_of::<u32>() as u32,
        )
    };
    hr >= 0
}
