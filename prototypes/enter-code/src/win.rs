use std::time::{Duration, Instant};

use windows::core::{w, BOOL, HSTRING, PCWSTR};
use windows::Win32::Foundation::*;
use windows::Win32::Security::*;
use windows::Win32::System::Com::*;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::*;
use windows::Win32::UI::Accessibility::*;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;

fn h(hwnd: isize) -> HWND {
    HWND(hwnd as *mut _)
}

pub fn init() {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
}

pub fn title(hwnd: isize) -> String {
    let mut buf = [0u16; 1024];
    let n = unsafe { GetWindowTextW(h(hwnd), &mut buf) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

pub fn find_window(marker: &str) -> Option<isize> {
    struct Find<'a>(&'a str, Option<isize>);
    unsafe extern "system" fn each(hwnd: HWND, l: LPARAM) -> BOOL {
        let find = &mut *(l.0 as *mut Find);
        let id = hwnd.0 as isize;
        if IsWindowVisible(hwnd).as_bool() && title(id).contains(find.0) {
            find.1 = Some(id);
            return BOOL(0);
        }
        BOOL(1)
    }
    let mut find = Find(marker, None);
    unsafe {
        let _ = EnumWindows(Some(each), LPARAM(&mut find as *mut Find as isize));
    }
    find.1
}

pub fn foreground() -> isize {
    unsafe { GetForegroundWindow().0 as isize }
}

pub fn set_foreground(hwnd: isize) -> bool {
    unsafe {
        let _ = SetForegroundWindow(h(hwnd));
    }
    std::thread::sleep(Duration::from_millis(150));
    foreground() == hwnd
}

/// Test set-up only: get a window in front whatever Windows' rules say.
pub fn force_foreground(hwnd: isize) {
    unsafe {
        let me = GetCurrentThreadId();
        let front = GetWindowThreadProcessId(GetForegroundWindow(), None);
        let _ = AttachThreadInput(me, front, true);
        let _ = SetForegroundWindow(h(hwnd));
        let _ = BringWindowToTop(h(hwnd));
        let _ = AttachThreadInput(me, front, false);
    }
}

pub fn close(hwnd: isize) {
    unsafe {
        let _ = PostMessageW(Some(h(hwnd)), WM_CLOSE, WPARAM(0), LPARAM(0));
    }
}

pub fn pid_of(hwnd: isize) -> u32 {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(h(hwnd), Some(&mut pid)) };
    pid
}

pub fn integrity(pid: u32) -> Option<u32> {
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut token = HANDLE::default();
        OpenProcessToken(process, TOKEN_QUERY, &mut token).ok()?;
        let mut buf = [0u64; 16];
        let mut len = 0;
        GetTokenInformation(token, TokenIntegrityLevel, Some(buf.as_mut_ptr().cast()), 128, &mut len).ok()?;
        let label = &*(buf.as_ptr() as *const TOKEN_MANDATORY_LABEL);
        let count = *GetSidSubAuthorityCount(label.Label.Sid);
        let level = *GetSidSubAuthority(label.Label.Sid, count as u32 - 1);
        let _ = CloseHandle(token);
        let _ = CloseHandle(process);
        Some(level)
    }
}

// ---- the focused field ------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
#[allow(dead_code)]
pub struct Field {
    pub pid: u32,
    pub kind: i32,
    pub editable: bool,
    pub password: bool,
    /// The address of each document around the field, innermost first.
    pub pages: Vec<String>,
}

fn read_field() -> windows::core::Result<Field> {
    unsafe {
        let ui: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
        let el = ui.GetFocusedElement()?;
        let value = el.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId);
        let editable = value.and_then(|v| v.CurrentIsReadOnly()).map(|ro| !ro.as_bool()).unwrap_or(false);
        let mut pages = Vec::new();
        let walker = ui.ControlViewWalker()?;
        let mut at = el.clone();
        for _ in 0..40 {
            let Ok(up) = walker.GetParentElement(&at) else { break };
            if up.CurrentControlType()? == UIA_DocumentControlTypeId {
                if let Ok(v) = up.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) {
                    pages.push(v.CurrentValue()?.to_string());
                }
            }
            at = up;
        }
        Ok(Field {
            pid: el.CurrentProcessId()? as u32,
            kind: el.CurrentControlType()?.0,
            editable,
            password: el.CurrentIsPassword()?.as_bool(),
            pages,
        })
    }
}

/// The focused field, waiting for a browser to switch its accessibility on.
pub fn field(ms: u64) -> Option<Field> {
    let until = Instant::now() + Duration::from_millis(ms);
    let mut last = None;
    loop {
        if let Ok(f) = read_field() {
            if f.editable {
                return Some(f);
            }
            last = Some(f);
        }
        if Instant::now() >= until {
            return last;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

// ---- typing -----------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum How {
    /// The digit as text, whatever the layout.
    Unicode,
    /// The key that makes the digit on the target's layout.
    Key,
}

#[derive(Debug, PartialEq)]
pub enum Typed {
    All,
    Stopped(usize),
    Refused(usize),
}

fn key(vk: u16, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 },
        },
    }
}

fn send(inputs: &[INPUT]) -> bool {
    unsafe { SendInput(inputs, std::mem::size_of::<INPUT>() as i32) as usize == inputs.len() }
}

pub fn tap(vk: u16) {
    let scan = unsafe { MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) } as u16;
    send(&[key(vk, scan, KEYBD_EVENT_FLAGS(0)), key(vk, scan, KEYEVENTF_KEYUP)]);
}

pub fn send_digit(target: isize, digit: char, how: How) -> bool {
    match how {
        How::Unicode => send(&[
            key(0, digit as u16, KEYEVENTF_UNICODE),
            key(0, digit as u16, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP),
        ]),
        How::Key => unsafe {
            let layout = GetKeyboardLayout(GetWindowThreadProcessId(h(target), None));
            let found = VkKeyScanExW(digit as u16, layout);
            if found == -1 {
                return false;
            }
            let (vk, shift) = ((found & 0xFF) as u16, found & 0x100 != 0);
            let scan = MapVirtualKeyExW(vk as u32, MAPVK_VK_TO_VSC, Some(layout)) as u16;
            let mut keys = Vec::new();
            if shift {
                keys.push(key(0x10, 0x2A, KEYBD_EVENT_FLAGS(0)));
            }
            keys.push(key(vk, scan, KEYBD_EVENT_FLAGS(0)));
            keys.push(key(vk, scan, KEYEVENTF_KEYUP));
            if shift {
                keys.push(key(0x10, 0x2A, KEYEVENTF_KEYUP));
            }
            send(&keys)
        },
    }
}

/// One digit at a time; the window in front and the field are checked again
/// before each one.
pub fn type_digits(target: isize, code: &str, how: How, gap: u64) -> Typed {
    let pid = read_field().map(|f| f.pid).unwrap_or(0);
    for (n, digit) in code.chars().enumerate() {
        let same = foreground() == target
            && read_field().map(|f| f.pid == pid && f.editable).unwrap_or(false)
            && foreground() == target;
        if !same {
            return Typed::Stopped(n);
        }
        if !send_digit(target, digit, how) {
            return Typed::Refused(n);
        }
        std::thread::sleep(Duration::from_millis(gap));
    }
    Typed::All
}

/// Switch the target's keyboard; returns the layout it then has.
pub fn use_layout(target: isize, id: &str) -> String {
    unsafe {
        let loaded = LoadKeyboardLayoutW(&HSTRING::from(id), KLF_ACTIVATE);
        if let Ok(hkl) = loaded {
            let _ = PostMessageW(Some(h(target)), WM_INPUTLANGCHANGEREQUEST, WPARAM(0), LPARAM(hkl.0 as isize));
        }
        std::thread::sleep(Duration::from_millis(400));
        let now = GetKeyboardLayout(GetWindowThreadProcessId(h(target), None));
        format!("{:x}", now.0 as usize)
    }
}

// ---- a native window with one edit box ----------------------------------------

static mut EDIT: isize = 0;
static mut NAME: String = String::new();

#[allow(static_mut_refs)]
unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        WM_SETFOCUS => {
            let _ = SetFocus(Some(h(EDIT)));
        }
        WM_TIMER => {
            let mut buf = [0u16; 64];
            let n = GetWindowTextW(h(EDIT), &mut buf).max(0) as usize;
            let text = String::from_utf16_lossy(&buf[..n]);
            let _ = SetWindowTextW(hwnd, &HSTRING::from(format!("KPROTO|{NAME}|v={text}|")));
        }
        WM_DESTROY => PostQuitMessage(0),
        _ => return DefWindowProcW(hwnd, msg, wp, lp),
    }
    LRESULT(0)
}

#[allow(static_mut_refs)]
pub fn native_window(kind: &str, name: &str) {
    unsafe {
        NAME = name.to_string();
        let instance: HINSTANCE = GetModuleHandleW(PCWSTR::null()).unwrap().into();
        let class = WNDCLASSW {
            lpfnWndProc: Some(wndproc),
            hInstance: instance,
            lpszClassName: w!("KlornPrototype"),
            ..Default::default()
        };
        RegisterClassW(&class);
        let first = HSTRING::from(format!("KPROTO|{name}|v=|"));
        let hwnd = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            w!("KlornPrototype"),
            &first,
            WS_OVERLAPPEDWINDOW | WS_VISIBLE,
            700,
            100,
            360,
            140,
            None,
            None,
            Some(instance),
            None,
        )
        .unwrap();
        // ES_PASSWORD 0x20, ES_NUMBER 0x2000.
        let style = match kind {
            "password" => 0x20,
            "number" => 0x2000,
            _ => 0,
        };
        let edit = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            w!("EDIT"),
            w!(""),
            WS_CHILD | WS_VISIBLE | WS_BORDER | WINDOW_STYLE(style),
            10,
            10,
            300,
            30,
            Some(hwnd),
            None,
            Some(instance),
            None,
        )
        .unwrap();
        EDIT = edit.0 as isize;
        let _ = SetFocus(Some(edit));
        SetTimer(Some(hwnd), 1, 50, None);
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}

// ---- a real toast -------------------------------------------------------------

pub fn allow_foreground(pid: u32) -> bool {
    unsafe { AllowSetForegroundWindow(pid).is_ok() }
}

pub fn show_toast() -> windows::core::Result<()> {
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};
    let doc = XmlDocument::new()?;
    doc.LoadXml(&HSTRING::from(
        "<toast activationType=\"protocol\" launch=\"klornproto://open\"><visual><binding template=\"ToastGeneric\"><text>Prototype</text><text>Made-up code</text></binding></visual><actions><action content=\"Enter code\" activationType=\"protocol\" arguments=\"klornproto://enter\"/></actions></toast>",
    ))?;
    let toast = ToastNotification::CreateToastNotification(&doc)?;
    let id = "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(id))?.Show(&toast)
}

/// The middle of a button with this name, anywhere on the desktop.
pub fn button(name: &str, ms: u64) -> Option<(i32, i32)> {
    let until = Instant::now() + Duration::from_millis(ms);
    while Instant::now() < until {
        let found = unsafe {
            (|| -> windows::core::Result<(i32, i32)> {
                let ui: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
                let walker = ui.ControlViewWalker()?;
                let mut top = walker.GetFirstChildElement(&ui.GetRootElement()?)?;
                loop {
                    // Only the shell's own surfaces, not whole browser pages.
                    let class = top.CurrentClassName()?.to_string();
                    if class.contains("CoreWindow") || class.contains("ControlCenter") || class.contains("Xaml") {
                        let all = top.FindAll(TreeScope_Descendants, &ui.CreateTrueCondition()?)?;
                        for n in 0..all.Length()? {
                            let el = all.GetElement(n)?;
                            if el.CurrentName()?.to_string() == name {
                                let r = el.CurrentBoundingRectangle()?;
                                if r.right > r.left {
                                    return Ok(((r.left + r.right) / 2, (r.top + r.bottom) / 2));
                                }
                            }
                        }
                    }
                    top = walker.GetNextSiblingElement(&top)?;
                }
            })()
        };
        if let Ok(at) = found {
            return Some(at);
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    None
}

pub fn click(x: i32, y: i32) {
    unsafe {
        let _ = SetCursorPos(x, y);
        std::thread::sleep(Duration::from_millis(200));
        let mouse = |flags| INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT { dx: 0, dy: 0, mouseData: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 },
            },
        };
        send(&[mouse(MOUSEEVENTF_LEFTDOWN)]);
        std::thread::sleep(Duration::from_millis(60));
        send(&[mouse(MOUSEEVENTF_LEFTUP)]);
    }
}

/// Win+N, the notification list.
pub fn open_list() {
    let up = KEYEVENTF_KEYUP | KEYEVENTF_EXTENDEDKEY;
    send(&[
        key(0x5B, 0x5B, KEYEVENTF_EXTENDEDKEY),
        key(0x4E, 0x31, KEYBD_EVENT_FLAGS(0)),
        key(0x4E, 0x31, KEYEVENTF_KEYUP),
        key(0x5B, 0x5B, up),
    ]);
}

fn class(hwnd: HWND) -> String {
    let mut buf = [0u16; 128];
    let n = unsafe { GetClassNameW(hwnd, &mut buf) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

/// Every change of the window in front, by class name.
pub fn watch_foreground(ms: u64) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let start = Instant::now();
        let mut last = -1;
        let mut trail = Vec::new();
        while start.elapsed() < Duration::from_millis(ms) {
            let now = foreground();
            if now != last {
                trail.push(format!("{}ms {}", start.elapsed().as_millis(), class(h(now))));
                last = now;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        trail.join(" > ")
    })
}

pub fn windows_seen() -> String {
    unsafe extern "system" fn each(hwnd: HWND, l: LPARAM) -> BOOL {
        let list = &mut *(l.0 as *mut Vec<String>);
        if IsWindowVisible(hwnd).as_bool() {
            list.push(format!("{}:{}", class(hwnd), title(hwnd.0 as isize)));
        }
        BOOL(1)
    }
    let mut list: Vec<String> = Vec::new();
    unsafe {
        let _ = EnumWindows(Some(each), LPARAM(&mut list as *mut Vec<String> as isize));
    }
    list.join(", ")
}
