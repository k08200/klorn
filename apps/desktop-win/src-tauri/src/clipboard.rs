//! The sign-in code a toast's "Copy code" button puts on the clipboard.
//!
//! The page fetches the code with its own session on the user's click
//! (bridge.js `toastAction`) and hands it here, because a page whose window is
//! not focused may not write the clipboard. The shell accepts a code and
//! nothing else (4 to 8 digits), never logs it, and:
//!
//! - marks it for Windows to keep out of the clipboard history (Win+V) and the
//!   cloud clipboard, with the documented formats below. Other programs can
//!   still read the clipboard while it is there;
//! - clears it after 45 seconds, or when Klorn quits, but only while it is
//!   still what Klorn put there. A private format with a number of its own
//!   marks each copy, so anything copied since is left alone, the same digits
//!   included.
//!
//! The Mac app does the same (VerificationCodeAlerts.swift).

use std::time::Duration;

use tauri::{AppHandle, Manager, Runtime, WebviewWindow};

/// How long a copied code stays on the clipboard.
pub const CLEAR_AFTER: Duration = Duration::from_secs(45);

/// A sign-in code as the server reads one (api mail/verification-code.ts):
/// 4 to 8 ASCII digits. Pure.
pub fn is_code(raw: &str) -> bool {
    (4..=8).contains(&raw.len()) && raw.bytes().all(|b| b.is_ascii_digit())
}

/// Copy a code from the main window's page. The errors are fixed text: the
/// code is in none of them.
#[tauri::command]
pub fn copy_code<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    code: String,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("only the main window copies a code".into());
    }
    if !is_code(&code) {
        return Err("not a sign-in code".into());
    }
    copy(&app, &window, &code)
}

/// The same copy for the shell itself, when "Enter" could not type the code
/// (enter.rs). Called from a worker thread; the clipboard is the main window's.
pub fn copy_for_shell<R: Runtime>(app: &AppHandle<R>, code: &str) -> Result<(), String> {
    let (done, copied) = std::sync::mpsc::channel();
    let handle = app.clone();
    let code = code.to_string();
    app.run_on_main_thread(move || {
        let result = match handle.get_webview_window("main") {
            Some(window) => copy(&handle, &window, &code),
            None => Err("no main window".into()),
        };
        let _ = done.send(result);
    })
    .map_err(|_| "the main thread is gone")?;
    copied
        .recv_timeout(Duration::from_secs(5))
        .map_err(|_| "the main thread is busy")?
}

#[cfg(windows)]
fn copy<R: Runtime>(app: &AppHandle<R>, window: &WebviewWindow<R>, code: &str) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(|_| "no window handle")?.0 as isize;
    let mark = native::write(hwnd, code).ok_or("the clipboard is not available")?;
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(CLEAR_AFTER);
        let _ = app.run_on_main_thread(move || native::clear(hwnd, mark));
    });
    Ok(())
}

#[cfg(not(windows))]
fn copy<R: Runtime>(_: &AppHandle<R>, _: &WebviewWindow<R>, _: &str) -> Result<(), String> {
    Err("the clipboard is only wired up on Windows".into())
}

/// Klorn is quitting: the 45 seconds will not run out in this process, so
/// clear a code that is still there now.
pub fn clear_on_exit() {
    #[cfg(windows)]
    native::clear_last();
}

#[cfg(windows)]
mod native {
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::Duration;

    use crate::win32::*;

    /// Marks the clipboard as holding the copy with this number.
    const MARK_FORMAT: &str = "Klorn.CodeCopy";
    /// Windows' own "not in the history, not in the cloud" formats
    /// (learn.microsoft.com, "Clipboard Formats": Cloud Clipboard and
    /// Clipboard History Formats). The first covers both and only has to be
    /// present; the other two are a DWORD, 0 for no.
    pub const EXCLUDE_FORMAT: &str = "ExcludeClipboardContentFromMonitorProcessing";
    pub const HISTORY_FORMAT: &str = "CanIncludeInClipboardHistory";
    pub const CLOUD_FORMAT: &str = "CanUploadToCloudClipboard";

    /// Another program may hold the clipboard for a moment.
    const OPEN_TRIES: u32 = 5;
    const OPEN_WAIT: Duration = Duration::from_millis(20);

    /// The number of the latest copy; 0 before the first.
    static LAST: AtomicU32 = AtomicU32::new(0);

    /// The open clipboard, closed on drop.
    pub struct Open;

    impl Open {
        pub fn new(hwnd: HWND) -> Option<Self> {
            for attempt in 0..OPEN_TRIES {
                if attempt > 0 {
                    std::thread::sleep(OPEN_WAIT);
                }
                // SAFETY: takes a window handle or 0; closed by Drop.
                if unsafe { OpenClipboard(hwnd) } != 0 {
                    return Some(Self);
                }
            }
            None
        }
    }

    impl Drop for Open {
        fn drop(&mut self) {
            // SAFETY: this value exists only while the clipboard is open.
            unsafe { CloseClipboard() };
        }
    }

    pub fn format(name: &str) -> u32 {
        // SAFETY: a NUL-terminated string that outlives the call.
        unsafe { RegisterClipboardFormatW(wide(name).as_ptr()) }
    }

    /// Put `bytes` on the open, emptied clipboard as `format`.
    fn put(_open: &Open, format: u32, bytes: &[u8]) -> bool {
        if format == 0 {
            return false;
        }
        // SAFETY: the block is as long as what is copied into it, and is
        // freed here unless the clipboard took ownership of it.
        unsafe {
            let block = GlobalAlloc(GMEM_MOVEABLE, bytes.len());
            if block == 0 {
                return false;
            }
            let to = GlobalLock(block);
            if to.is_null() {
                GlobalFree(block);
                return false;
            }
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), to.cast::<u8>(), bytes.len());
            GlobalUnlock(block);
            if SetClipboardData(format, block) == 0 {
                GlobalFree(block);
                return false;
            }
        }
        true
    }

    /// The first `N` bytes the open clipboard holds as `format`.
    pub fn get<const N: usize>(_open: &Open, format: u32) -> Option<[u8; N]> {
        // SAFETY: the clipboard owns the block and stays open while it is
        // read; no more than its own size is read.
        unsafe {
            let block = GetClipboardData(format);
            if block == 0 || GlobalSize(block) < N {
                return None;
            }
            let from = GlobalLock(block) as *const c_void;
            if from.is_null() {
                return None;
            }
            let mut out = [0u8; N];
            std::ptr::copy_nonoverlapping(from.cast::<u8>(), out.as_mut_ptr(), N);
            GlobalUnlock(block);
            Some(out)
        }
    }

    /// Replace the clipboard with `code`. Returns the copy's number, or None
    /// with nothing of the code left there. The markers go first: a code that
    /// cannot be kept out of the history is not copied.
    pub fn write(hwnd: HWND, code: &str) -> Option<u32> {
        let open = Open::new(hwnd)?;
        // SAFETY: the clipboard is open.
        if unsafe { EmptyClipboard() } == 0 {
            return None;
        }
        let mark = LAST.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
        let no = 0u32.to_ne_bytes();
        let text: Vec<u8> = wide(code).into_iter().flat_map(u16::to_ne_bytes).collect();
        let done = put(&open, format(EXCLUDE_FORMAT), &no)
            && put(&open, format(HISTORY_FORMAT), &no)
            && put(&open, format(CLOUD_FORMAT), &no)
            && put(&open, format(MARK_FORMAT), &mark.to_ne_bytes())
            && put(&open, CF_UNICODETEXT, &text);
        if !done {
            // SAFETY: the clipboard is still open.
            unsafe { EmptyClipboard() };
            return None;
        }
        Some(mark)
    }

    /// Empty the clipboard if it still holds the copy numbered `mark`.
    pub fn clear(hwnd: HWND, mark: u32) {
        let Some(open) = Open::new(hwnd) else {
            return;
        };
        if get(&open, format(MARK_FORMAT)) == Some(mark.to_ne_bytes()) {
            // SAFETY: the clipboard is open.
            unsafe { EmptyClipboard() };
        }
    }

    pub fn clear_last() {
        let last = LAST.load(Ordering::Relaxed);
        if last != 0 {
            clear(0, last);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_four_to_eight_digits_are_a_code() {
        for code in ["1234", "274815", "00000000"] {
            assert!(is_code(code), "{code}");
        }
        for other in ["", "123", "123456789", "12 34", "12a456", "１２３４", "1234\n", "-1234"] {
            assert!(!is_code(other), "{other:?}");
        }
    }

    /// One test, because there is one clipboard. It replaces what the machine
    /// running it had copied.
    #[cfg(windows)]
    #[test]
    fn a_code_is_marked_private_and_cleared_only_while_it_is_still_there() {
        use super::native::*;
        use crate::win32::*;

        // SAFETY: a message-only window of a system class, destroyed below.
        let hwnd = unsafe {
            CreateWindowExW(
                0,
                wide("STATIC").as_ptr(),
                std::ptr::null(),
                0,
                0,
                0,
                0,
                0,
                HWND_MESSAGE,
                0,
                0,
                std::ptr::null(),
            )
        };
        assert_ne!(hwnd, 0);
        // "4815" and its NUL, as UTF-16.
        let text = || {
            let open = Open::new(hwnd).unwrap();
            get::<10>(&open, CF_UNICODETEXT)
        };
        let expected: Vec<u8> = wide("4815").into_iter().flat_map(u16::to_ne_bytes).collect();

        let first = write(hwnd, "4815").unwrap();
        assert_eq!(text().unwrap().to_vec(), expected);
        {
            let open = Open::new(hwnd).unwrap();
            for name in [EXCLUDE_FORMAT, HISTORY_FORMAT, CLOUD_FORMAT] {
                assert_eq!(get::<4>(&open, format(name)), Some([0; 4]), "{name}");
            }
        }

        // The same digits copied again: the first copy's timer leaves them.
        let second = write(hwnd, "4815").unwrap();
        clear(hwnd, first);
        assert_eq!(text().unwrap().to_vec(), expected);
        clear(hwnd, second);
        assert_eq!(text(), None);

        // Quitting clears the latest copy.
        write(hwnd, "4815").unwrap();
        clear_on_exit();
        assert_eq!(text(), None);

        // SAFETY: created above, on this thread.
        unsafe { DestroyWindow(hwnd) };
    }
}
