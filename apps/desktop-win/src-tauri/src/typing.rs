//! The Windows side of "Enter" on a sign-in code toast (enter.rs decides,
//! this acts): which window was in front, what field has the focus and on
//! which page, and typing the digits.
//!
//! What the runs on real browsers showed, and the code keeps to:
//! - only an empty field is typed into, and each digit is read back from it
//!   before the next one goes out. The first digit that does not arrive, or a
//!   focus that moves to another window, stops the typing;
//! - real digit keys, because some pages check key codes. Text instead while a
//!   Japanese or Chinese input method is on, which would swallow the keys;
//! - `SendInput` reports success for input Windows drops in front of a program
//!   running as administrator, so that is checked first.
//!
//! No title, address or digit is logged. Only one window handle is kept, in
//! memory, while a code toast is live. The enter key is never sent.

use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::time::{Duration, Instant};

use windows::core::PWSTR;
use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, LPARAM, WPARAM};
use windows::Win32::Security::{
    GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, TokenIntegrityLevel,
    TOKEN_MANDATORY_LABEL, TOKEN_QUERY,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::System::Threading::{
    OpenProcess, OpenProcessToken, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
    PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationValuePattern, SetWinEventHook,
    UIA_DocumentControlTypeId, UIA_ValuePatternId, UnhookWinEvent, HWINEVENTHOOK,
};
use windows::Win32::UI::Input::Ime::ImmGetDefaultIMEWnd;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, GetKeyboardLayout, MapVirtualKeyExW, SendInput, VkKeyScanExW, INPUT, INPUT_0,
    INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE,
    MAPVK_VK_TO_VSC, VIRTUAL_KEY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, GetClassNameW, GetForegroundWindow, GetGUIThreadInfo, GetMessageW,
    GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible, KillTimer,
    SendMessageTimeoutW, SetForegroundWindow, SetTimer, EVENT_SYSTEM_FOREGROUND, GUITHREADINFO,
    MSG, SMTO_ABORTIFHUNG, WINEVENT_OUTOFCONTEXT, WM_TIMER,
};

const POLL: Duration = Duration::from_millis(10);

fn h(window: isize) -> HWND {
    HWND(window as *mut _)
}

/// Whether `ok` came true within `limit`; asked at least once.
fn wait(limit: Duration, mut ok: impl FnMut() -> bool) -> bool {
    let until = Instant::now() + limit;
    loop {
        if ok() {
            return true;
        }
        if Instant::now() >= until {
            return false;
        }
        std::thread::sleep(POLL);
    }
}

// ---- the window that was in front ------------------------------------------

/// The app window last in front while watching; 0 for none.
static LAST: AtomicIsize = AtomicIsize::new(0);
static WATCHING: AtomicBool = AtomicBool::new(false);

/// Windows' own surfaces that come to the front around a toast click, and the
/// desktop. Store apps are not among them: theirs is ApplicationFrameWindow.
const SHELL_CLASSES: [&str; 13] = [
    "ApplicationManager_DesktopShellWindow",
    "Windows.UI.Core.CoreWindow",
    "XamlExplorerHostIslandWindow",
    "TopLevelWindowForOverflowXamlIsland",
    "ControlCenterWindow",
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
    "NotifyIconOverflowWindow",
    "MultitaskingViewFrame",
    "TaskSwitcherWnd",
    "ForegroundStaging",
    "Progman",
    "WorkerW",
];

pub fn is_shell_class(class: &str) -> bool {
    SHELL_CLASSES.contains(&class)
}

fn class_of(window: isize) -> String {
    let mut buf = [0u16; 128];
    // SAFETY: the buffer's own length bounds the write; a dead window gives 0.
    let n = unsafe { GetClassNameW(h(window), &mut buf) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

fn pid_of(window: isize) -> u32 {
    let mut pid = 0;
    // SAFETY: writes one u32; a dead window leaves it 0.
    unsafe { GetWindowThreadProcessId(h(window), Some(&mut pid)) };
    pid
}

fn foreground() -> isize {
    // SAFETY: no arguments.
    let front = unsafe { GetForegroundWindow() };
    front.0 as isize
}

fn note(window: isize) {
    if window != 0 && pid_of(window) != std::process::id() && !is_shell_class(&class_of(window)) {
        LAST.store(window, Ordering::Release);
    }
}

unsafe extern "system" fn on_front(
    _: HWINEVENTHOOK,
    _: u32,
    window: HWND,
    _: i32,
    _: i32,
    _: u32,
    _: u32,
) {
    note(window.0 as isize);
}

/// Remember the app in front for as long as `live` says so (asked each
/// second), then forget it. One watch at a time.
pub fn watch(live: impl Fn() -> bool + Send + 'static) {
    if WATCHING.swap(true, Ordering::AcqRel) {
        return;
    }
    note(foreground());
    std::thread::spawn(move || loop {
        // SAFETY: the hook and the timer belong to this thread, whose message
        // loop runs until both are removed again.
        unsafe {
            let hook = SetWinEventHook(
                EVENT_SYSTEM_FOREGROUND,
                EVENT_SYSTEM_FOREGROUND,
                None,
                Some(on_front),
                0,
                0,
                WINEVENT_OUTOFCONTEXT,
            );
            let timer = SetTimer(None, 0, 1000, None);
            let mut msg = MSG::default();
            while timer != 0 && GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                if msg.message == WM_TIMER && !live() {
                    break;
                }
                DispatchMessageW(&msg);
            }
            let _ = KillTimer(None, timer);
            let _ = UnhookWinEvent(hook);
        }
        LAST.store(0, Ordering::Release);
        WATCHING.store(false, Ordering::Release);
        // A toast posted while this watch was ending found it still running.
        if !live() || WATCHING.swap(true, Ordering::AcqRel) {
            return;
        }
        note(foreground());
    });
}

/// The app window that was in front before the toast was clicked, if it can
/// still be typed into.
pub fn last_window() -> Option<isize> {
    let window = LAST.load(Ordering::Acquire);
    // SAFETY: plain questions about a handle, dead or alive.
    let open = window != 0
        && unsafe {
            IsWindow(Some(h(window))).as_bool()
                && IsWindowVisible(h(window)).as_bool()
                && !IsIconic(h(window)).as_bool()
        };
    open.then_some(window)
}

/// The program a window belongs to ("KakaoTalk"), from its file's name. Not the
/// window's title: a web page chooses that. Empty when Windows will not say.
pub fn app_name(window: isize) -> String {
    let mut buf = [0u16; 1024];
    let mut len = buf.len() as u32;
    // SAFETY: the handle is closed by `Closed`; the length bounds the write.
    let path = unsafe {
        let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid_of(window))
        else {
            return String::new();
        };
        let process = Closed(process);
        let name = PWSTR(buf.as_mut_ptr());
        if QueryFullProcessImageNameW(process.0, PROCESS_NAME_WIN32, name, &mut len).is_err() {
            return String::new();
        }
        String::from_utf16_lossy(&buf[..len as usize])
    };
    let stem = std::path::Path::new(&path).file_stem();
    let name = stem.map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    // Windows' host for store apps, not the app.
    if name == "ApplicationFrameHost" {
        String::new()
    } else {
        name
    }
}

/// Give the window the focus back. Windows refuses while the clicked toast is
/// still closing, so it is asked again as long as nothing but Windows' own
/// surfaces or Klorn is in front; another app that came to the front keeps its
/// place. Not in time: false, and nothing is typed.
pub fn bring_front(window: isize) -> bool {
    let mut next = Instant::now();
    wait(Duration::from_millis(1500), || {
        let front = foreground();
        if front == window {
            return true;
        }
        let free = front == 0
            || pid_of(front) == std::process::id()
            || is_shell_class(&class_of(front));
        if free && Instant::now() >= next {
            next = Instant::now() + Duration::from_millis(100);
            // SAFETY: takes a handle; its answer is checked by asking again.
            let _ = unsafe { SetForegroundWindow(h(window)) };
        }
        false
    })
}

struct Closed(HANDLE);

impl Drop for Closed {
    fn drop(&mut self) {
        // SAFETY: owned by this value, closed once.
        let _ = unsafe { CloseHandle(self.0) };
    }
}

fn integrity(pid: u32) -> Option<u32> {
    // SAFETY: the buffer is aligned for and larger than a mandatory label with
    // its one-part SID, and its size is passed along.
    unsafe {
        let process =
            Closed(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?);
        let mut token = HANDLE::default();
        OpenProcessToken(process.0, TOKEN_QUERY, &mut token).ok()?;
        let token = Closed(token);
        let mut buf = [0u64; 16];
        let mut len = 0;
        GetTokenInformation(
            token.0,
            TokenIntegrityLevel,
            Some(buf.as_mut_ptr().cast()),
            std::mem::size_of_val(&buf) as u32,
            &mut len,
        )
        .ok()?;
        let label = &*buf.as_ptr().cast::<TOKEN_MANDATORY_LABEL>();
        let parts = *GetSidSubAuthorityCount(label.Label.Sid);
        let last = u32::from(parts).checked_sub(1)?;
        Some(*GetSidSubAuthority(label.Label.Sid, last))
    }
}

/// Whether Windows would drop input sent to this window: it runs with higher
/// rights than Klorn, or will not say.
pub fn out_of_reach(window: isize) -> bool {
    match (integrity(std::process::id()), integrity(pid_of(window))) {
        (Some(mine), Some(theirs)) => theirs > mine,
        _ => true,
    }
}

// ---- the field with the focus ----------------------------------------------

/// The focused text field, as UI Automation shows it.
pub struct Field {
    pub page: Seen,
}

/// Which page a field is in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Seen {
    /// A web page's http(s) address.
    Address(String),
    /// A browser, but no address the browser itself vouches for.
    Unreadable,
    /// Not a web page: an app of its own.
    App,
}

/// One document around a field, from the inside out.
#[derive(Debug, Default)]
struct Doc {
    /// Its value, and whether that is read-only.
    value: Option<(String, bool)>,
    /// It says it is a frame's root. Any page can say so.
    root: bool,
}

/// The page those documents belong to. Only a frame's real root has a read-only
/// value, its address; a part of a page that calls itself a document has none
/// and is passed over. A frame written into its page (about:srcdoc,
/// about:blank) counts as the page around it. Anything else that is not
/// http(s) is no page to type into. Pure.
fn seen(docs: &[Doc], web: bool) -> Seen {
    if !web {
        return Seen::App;
    }
    for doc in docs {
        match &doc.value {
            None if doc.root => return Seen::Unreadable,
            None => {}
            Some((_, false)) => return Seen::Unreadable,
            Some((address, true)) => {
                let bare = address.split(['#', '?']).next().unwrap_or_default();
                if bare == "about:srcdoc" || bare == "about:blank" {
                    continue;
                }
                let http = ["https://", "http://"].iter().any(|s| address.starts_with(s));
                return if http {
                    Seen::Address(address.clone())
                } else {
                    Seen::Unreadable
                };
            }
        }
    }
    Seen::Unreadable
}

/// The windows of Chrome, Edge and other Chromium apps, and of Firefox. Pure.
fn is_web_class(class: &str) -> bool {
    class.starts_with("Chrome_WidgetWin_") || class == "MozillaWindowClass"
}

fn is_web_part(element: &IUIAutomationElement) -> bool {
    // SAFETY: a COM call on a live interface.
    unsafe { element.CurrentFrameworkId() }
        .is_ok_and(|name| ["Chrome", "Gecko"].contains(&name.to_string().as_str()))
}

/// UI Automation for one worker thread. Never on the main thread: Klorn's own
/// window answers there.
pub struct Eyes(IUIAutomation);

impl Eyes {
    pub fn new() -> Option<Self> {
        // SAFETY: joins this worker thread to COM until it ends; joining twice
        // is allowed.
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
                .ok()
                .map(Self)
        }
    }

    fn focused(&self) -> Option<IUIAutomationElement> {
        // SAFETY: a COM call on a live interface.
        let element = unsafe { self.0.GetFocusedElement() }.ok()?;
        text_of(&element).map(|_| element)
    }

    fn same(&self, a: &IUIAutomationElement, b: &IUIAutomationElement) -> bool {
        // SAFETY: as above.
        unsafe { self.0.CompareElements(a, b) }.is_ok_and(|same| same.as_bool())
    }

    fn page_of(&self, element: &IUIAutomationElement, window: isize) -> Seen {
        let mut web = is_web_class(&class_of(window)) || is_web_part(element);
        let mut docs = Vec::new();
        // SAFETY: COM calls on live interfaces.
        unsafe {
            let Ok(walker) = self.0.ControlViewWalker() else {
                return Seen::Unreadable;
            };
            let mut at = element.clone();
            for _ in 0..256 {
                let Ok(parent) = walker.GetParentElement(&at) else {
                    break;
                };
                at = parent;
                if !at.CurrentControlType().is_ok_and(|t| t == UIA_DocumentControlTypeId) {
                    continue;
                }
                web |= is_web_part(&at);
                let value = at
                    .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                    .ok()
                    .map(|v| {
                        let read_only = v.CurrentIsReadOnly().is_ok_and(|is| is.as_bool());
                        (v.CurrentValue().unwrap_or_default().to_string(), read_only)
                    });
                let id = at.CurrentAutomationId();
                docs.push(Doc {
                    value,
                    root: !id.is_ok_and(|id| id != "RootWebArea"),
                });
            }
        }
        seen(&docs, web)
    }

    /// The focused field of the window in front, waiting for a browser to turn
    /// its accessibility on.
    pub fn field(&self, window: isize, limit: Duration) -> Option<Field> {
        let mut found = None;
        wait(limit, || {
            found = self.focused().filter(|_| foreground() == window);
            found.is_some()
        });
        let element = found?;
        Some(Field {
            page: self.page_of(&element, window),
        })
    }
}

/// The text in an editable field; None for anything else.
fn text_of(element: &IUIAutomationElement) -> Option<String> {
    // SAFETY: COM calls on a live interface.
    unsafe {
        let value: IUIAutomationValuePattern =
            element.GetCurrentPatternAs(UIA_ValuePatternId).ok()?;
        if value.CurrentIsReadOnly().ok()?.as_bool() {
            return None;
        }
        Some(value.CurrentValue().ok()?.to_string())
    }
}

/// Whether a field's text is these digits, in whatever grouping the page puts
/// them ("481-592"). Pure.
pub fn shows(text: &str, digits: &str) -> bool {
    !text.chars().any(char::is_alphabetic)
        && text.chars().filter(|c| c.is_numeric()).collect::<String>() == digits
}

fn holds(element: &IUIAutomationElement, digits: &str) -> bool {
    let Some(text) = text_of(element) else {
        return false;
    };
    // SAFETY: a COM call on a live interface.
    if unsafe { element.CurrentIsPassword() }.is_ok_and(|is| is.as_bool()) {
        // It only shows how many characters it holds.
        return text.chars().count() == digits.len();
    }
    shows(&text, digits)
}

// ---- typing ----------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum How {
    /// The key that makes the digit on the target's layout.
    Key,
    /// The digit as text, whatever the layout.
    Text,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Typed {
    /// Every digit was read back from the field.
    All,
    /// All were sent, but the last could not be read back: the page moved on.
    Unsure,
    /// Stopped. `clear`: the field holds something that has to go first.
    Stopped { clear: bool },
    /// The next box belongs to another page.
    OtherPage,
}

fn key(vk: u16, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(vk),
                wScan: scan,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn send(inputs: &[INPUT]) -> bool {
    // SAFETY: a slice of INPUT and the size of one.
    unsafe { SendInput(inputs, std::mem::size_of::<INPUT>() as i32) as usize == inputs.len() }
}

fn send_digit(window: isize, digit: char, how: How) -> bool {
    let down = KEYBD_EVENT_FLAGS(0);
    if how == How::Text {
        return send(&[
            key(0, digit as u16, KEYEVENTF_UNICODE),
            key(0, digit as u16, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP),
        ]);
    }
    // SAFETY: plain questions about the target's keyboard layout.
    let (found, scan) = unsafe {
        let layout = GetKeyboardLayout(GetWindowThreadProcessId(h(window), None));
        let found = VkKeyScanExW(digit as u16, layout);
        let vk = (found & 0xFF) as u32;
        (found, MapVirtualKeyExW(vk, MAPVK_VK_TO_VSC, Some(layout)) as u16)
    };
    // Not on this layout, or only with Ctrl or Alt.
    if found == -1 || found & 0x600 != 0 {
        return false;
    }
    let vk = (found & 0xFF) as u16;
    let mut keys = vec![key(vk, scan, down), key(vk, scan, KEYEVENTF_KEYUP)];
    if found & 0x100 != 0 {
        // French and others: the digits are on Shift.
        keys.insert(0, key(0x10, 0x2A, down));
        keys.push(key(0x10, 0x2A, KEYEVENTF_KEYUP));
    }
    send(&keys)
}

/// Text only while a Japanese or Chinese input method is on. Pure.
fn how_for(language: usize, open: Option<usize>, mode: Option<usize>) -> How {
    let takes_keys = matches!(language & 0x3FF, 0x04 | 0x11);
    let off = open == Some(0) || mode.is_some_and(|m| m & 1 == 0);
    if takes_keys && !off {
        How::Text
    } else {
        How::Key
    }
}

fn choose(window: isize) -> How {
    const WM_IME_CONTROL: u32 = 0x283;
    const IMC_GETCONVERSIONMODE: usize = 1;
    const IMC_GETOPENSTATUS: usize = 5;
    // SAFETY: plain questions; the message has a time limit.
    unsafe {
        let mut gui = GUITHREADINFO {
            cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
            ..Default::default()
        };
        let thread = GetWindowThreadProcessId(h(window), None);
        let _ = GetGUIThreadInfo(thread, &mut gui);
        let at = if gui.hwndFocus.0.is_null() {
            h(window)
        } else {
            gui.hwndFocus
        };
        let ime = ImmGetDefaultIMEWnd(at);
        let ask = |what: usize| {
            let mut answer = 0usize;
            let sent = SendMessageTimeoutW(
                ime,
                WM_IME_CONTROL,
                WPARAM(what),
                LPARAM(0),
                SMTO_ABORTIFHUNG,
                200,
                Some(&mut answer),
            );
            (sent.0 != 0).then_some(answer)
        };
        let layout = GetKeyboardLayout(GetWindowThreadProcessId(at, None));
        how_for(
            layout.0 as usize & 0xFFFF,
            ask(IMC_GETOPENSTATUS),
            ask(IMC_GETCONVERSIONMODE),
        )
    }
}

/// Wait for Shift, Ctrl, Alt and the Windows keys to be let go: with one held
/// a digit is a shortcut.
pub fn keys_released(limit: Duration) -> bool {
    wait(limit, || {
        [0x10, 0x11, 0x12, 0x5B, 0x5C]
            .iter()
            // SAFETY: takes a key code.
            .all(|vk| unsafe { GetAsyncKeyState(*vk) } >= 0)
    })
}

/// Type the code into the focused, empty field of `window`, one digit at a
/// time (module docs). `page_ok` is asked for each further box a page moves to.
pub fn type_code(
    eyes: &Eyes,
    window: isize,
    code: &str,
    page_ok: impl Fn(&Seen) -> bool,
) -> Typed {
    let ms = Duration::from_millis;
    let how = choose(window);
    let Some(mut element) = eyes.focused().filter(|_| foreground() == window) else {
        return Typed::Stopped { clear: false };
    };
    if text_of(&element).as_deref() != Some("") {
        return Typed::Stopped { clear: true };
    }
    let mut held = String::new();
    // Whether the page has one box per digit; the first digit tells.
    let mut boxes = false;
    let count = code.chars().count();
    for (n, digit) in code.chars().enumerate() {
        let here = foreground() == window
            && eyes.focused().is_some_and(|f| eyes.same(&f, &element));
        if !here || !send_digit(window, digit, how) {
            return Typed::Stopped { clear: n > 0 };
        }
        held.push(digit);
        let last = n + 1 == count;
        if !wait(ms(500), || holds(&element, &held)) {
            return if last {
                Typed::Unsure
            } else {
                Typed::Stopped { clear: true }
            };
        }
        if last {
            break;
        }
        let limit = match (n, boxes) {
            (0, _) => ms(250),
            (_, true) => ms(800),
            (_, false) => ms(30),
        };
        let mut next = None;
        let moved = wait(limit, || {
            next = eyes.focused().filter(|f| !eyes.same(f, &element));
            next.is_some()
        });
        if boxes && !moved {
            return Typed::Stopped { clear: true };
        }
        boxes |= moved;
        if let Some(next) = next {
            if !page_ok(&eyes.page_of(&next, window)) {
                return Typed::OtherPage;
            }
            if text_of(&next).as_deref() != Some("") {
                return Typed::Stopped { clear: true };
            }
            element = next;
            held.clear();
        }
    }
    Typed::All
}

#[cfg(test)]
#[path = "typing_tests.rs"]
mod tests;
