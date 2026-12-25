use super::*;

#[test]
fn a_field_shows_the_digits_in_any_grouping() {
    assert!(shows("481592", "481592"));
    assert!(shows("481-592", "481592"));
    assert!(shows("4 8 1", "481"));
    for text in ["", "48159", "4815922", "a481592", "481592ㅂ", "048159"] {
        assert!(!shows(text, "481592"), "{text}");
    }
}

#[test]
fn text_is_sent_only_while_a_japanese_or_chinese_input_method_is_on() {
    const KOREAN: usize = 0x412;
    const CHINESE: usize = 0x804;
    const JAPANESE: usize = 0x411;
    for on in [CHINESE, JAPANESE] {
        assert_eq!(how_for(on, Some(1), Some(1)), How::Text);
        // It will not say: text arrives either way.
        assert_eq!(how_for(on, None, None), How::Text);
        assert_eq!(how_for(on, Some(0), Some(1)), How::Key);
        assert_eq!(how_for(on, Some(1), Some(0)), How::Key);
    }
    assert_eq!(how_for(KOREAN, Some(1), Some(1)), How::Key);
    assert_eq!(how_for(0x409, None, None), How::Key);
}

#[test]
fn windows_own_surfaces_are_no_target() {
    for shell in ["Windows.UI.Core.CoreWindow", "Shell_TrayWnd", "Progman"] {
        assert!(is_shell_class(shell));
    }
    for app in ["Chrome_WidgetWin_1", "MozillaWindowClass", "ApplicationFrameWindow", "Notepad"] {
        assert!(!is_shell_class(app));
    }
}

#[test]
fn only_a_frames_own_read_only_address_names_the_page() {
    let root = |address: &str| Doc {
        value: Some((address.into(), true)),
        root: true,
    };
    let part = || Doc::default();
    let page = |docs: &[Doc]| seen(docs, true);
    let site = || Seen::Address("https://example.com/x".into());

    assert_eq!(page(&[root("https://example.com/x")]), site());
    // The inner frame decides, not the page that shows it.
    assert_eq!(page(&[root("https://example.com/x"), root("https://other.example/")]), site());
    // A part of a page, and a frame written into it, belong to the page around.
    assert_eq!(page(&[part(), root("https://example.com/x")]), site());
    for own in ["about:srcdoc", "about:blank", "about:blank#x", "about:blank?x"] {
        assert_eq!(page(&[root(own), part(), root("https://example.com/x")]), site(), "{own}");
    }

    let editable = Doc {
        value: Some(("https://example.com/x".into(), false)),
        root: false,
    };
    let silent = Doc {
        value: None,
        root: true,
    };
    for inner in [
        editable,
        silent,
        root(""),
        root("data:text/html,x"),
        root("file:///C:/x.html"),
        root("chrome://settings/"),
        root("blob:https://example.com/x"),
        root("about:blankx"),
    ] {
        let docs = [inner, root("https://example.com/x")];
        assert_eq!(page(&docs), Seen::Unreadable, "{:?}", docs[0]);
    }
    for docs in [vec![], vec![part()], vec![root("about:blank")]] {
        assert_eq!(page(&docs), Seen::Unreadable, "{docs:?}");
    }
    // An app's own document says nothing about a site.
    assert_eq!(seen(&[root("https://example.com/x")], false), Seen::App);
}

#[test]
fn browsers_are_known_by_their_window() {
    for class in ["Chrome_WidgetWin_1", "Chrome_WidgetWin_0", "MozillaWindowClass"] {
        assert!(is_web_class(class));
    }
    for class in ["Notepad", "ApplicationFrameWindow", "OpusApp", ""] {
        assert!(!is_web_class(class));
    }
}

/// Real Chrome and Edge windows, and Firefox when it shows its field; made-up digits. They need the screen for
/// themselves, so the Windows workflow runs them on their own.
mod live {
    use super::super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::process::Command;
    use std::sync::Arc;

    use windows::core::BOOL;
    use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
    use windows::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, EnumWindows, GetWindowTextW, PostMessageW, WM_CLOSE,
    };

    const CODE: &str = "048159";

    fn title(window: isize) -> String {
        let mut buf = [0u16; 512];
        // SAFETY: the buffer's own length bounds the write.
        let n = unsafe { GetWindowTextW(h(window), &mut buf) };
        String::from_utf16_lossy(&buf[..n.max(0) as usize])
    }

    fn sleep(ms: u64) {
        std::thread::sleep(Duration::from_millis(ms));
    }

    fn serve() -> u16 {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                std::thread::spawn(move || {
                    let _ = stream.read(&mut [0u8; 4096]);
                    let page = include_str!("typing_test_page.html");
                    let _ = write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{page}",
                        page.len()
                    );
                });
            }
        });
        port
    }

    fn find_window(marker: &str) -> Option<isize> {
        struct Find<'a>(&'a str, Option<isize>);
        unsafe extern "system" fn each(window: HWND, find: LPARAM) -> BOOL {
            // SAFETY: the pointer passed to EnumWindows below, which outlives it.
            let find = unsafe { &mut *(find.0 as *mut Find) };
            let id = window.0 as isize;
            if title(id).contains(find.0) {
                find.1 = Some(id);
                return BOOL(0);
            }
            BOOL(1)
        }
        let mut find = Find(marker, None);
        // SAFETY: `each` runs only during the call.
        let _ = unsafe { EnumWindows(Some(each), LPARAM(&mut find as *mut Find as isize)) };
        find.1
    }

    /// Whatever Windows' rules say: a test has no click to earn the right.
    fn force_front(window: isize) {
        // SAFETY: joins two input queues for the length of the calls.
        unsafe {
            let me = GetCurrentThreadId();
            let front = GetWindowThreadProcessId(GetForegroundWindow(), None);
            let _ = AttachThreadInput(me, front, true);
            let _ = SetForegroundWindow(h(window));
            let _ = BringWindowToTop(h(window));
            let _ = AttachThreadInput(me, front, false);
        }
        sleep(300);
    }

    // The browser is closed by its window; Windows keeps no zombie processes.
    #[allow(clippy::zombie_processes)]
    fn open(exe: &str, profile: &str, port: u16, page: &str) -> isize {
        let dir = std::env::temp_dir().join(format!("klorn-typing-{profile}"));
        let mut command = Command::new(exe);
        if profile == "firefox" {
            std::fs::create_dir_all(&dir).unwrap();
            // No first-run pages or notices over the test page.
            let prefs = [
                ("browser.aboutwelcome.enabled", "false"),
                ("browser.shell.checkDefaultBrowser", "false"),
                ("datareporting.policy.dataSubmissionEnabled", "false"),
                ("termsofuse.bypassNotification", "true"),
                ("trailhead.firstrun.didSeeAboutWelcome", "true"),
            ]
            .map(|(name, value)| format!("user_pref(\"{name}\", {value});\n"));
            std::fs::write(dir.join("user.js"), prefs.concat()).unwrap();
            command.arg("-profile").arg(&dir).arg("-new-window");
        } else {
            command
                .arg(format!("--user-data-dir={}", dir.display()))
                .args(["--no-first-run", "--no-default-browser-check", "--new-window"]);
        }
        command
            .arg(format!("http://localhost:{port}/?p={page}"))
            .spawn()
            .unwrap();
        let mut window = None;
        wait(Duration::from_secs(30), || {
            window = find_window(&format!("KTEST|{page}|"));
            window.is_some()
        });
        let window = window.unwrap_or_else(|| panic!("{profile}/{page} did not open"));
        sleep(500);
        force_front(window);
        window
    }

    fn close(window: isize) {
        // SAFETY: asks the window to close.
        let _ = unsafe { PostMessageW(Some(h(window)), WM_CLOSE, WPARAM(0), LPARAM(0)) };
        sleep(200);
    }

    /// What has the focus, for a browser that shows no field.
    fn focus_of(eyes: &Eyes) -> String {
        // SAFETY: COM calls on live interfaces.
        unsafe {
            let Ok(at) = eyes.0.GetFocusedElement() else {
                return "nothing".into();
            };
            format!(
                "type {:?}, framework {:?}, class {:?}, editable {}",
                at.CurrentControlType().map(|t| t.0),
                at.CurrentFrameworkId().map(|t| t.to_string()),
                at.CurrentClassName().map(|t| t.to_string()),
                text_of(&at).is_some()
            )
        }
    }

    /// What the page says arrived.
    fn arrived(window: isize) -> String {
        sleep(300);
        title(window)
            .split('|')
            .find_map(|part| part.strip_prefix("v="))
            .unwrap_or("?")
            .replace('-', "")
    }

    #[test]
    #[ignore = "opens browser windows and types into them"]
    fn a_code_arrives_whole_or_the_shell_knows_it_did_not() {
        let port = serve();
        let eyes = Eyes::new().unwrap();
        let browsers = [
            ("chrome", r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
            ("edge", r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
            ("firefox", r"C:\Program Files\Mozilla Firefox\firefox.exe"),
        ];
        let mut others = Vec::new();
        for (name, exe) in browsers {
            // Stays open: a browser whose last window closes is on its way out
            // and may drop the next page.
            let other = open(exe, name, port, "other");
            others.push(other);
            if name == "firefox" {
                let window = open(exe, name, port, "text");
                let found = eyes.field(window, Duration::from_secs(10)).is_some();
                println!("firefox: field {found}, {}", focus_of(&eyes));
                close(window);
                if !found {
                    // Nothing is typed then: the notice offers Copy code.
                    continue;
                }
            }
            for page in [
                "text", "password", "number", "tel", "placeholder", "format", "submit", "iframe",
                "srcdoc", "blank", "part", "box-input", "box-key", "box-keycode", "box-slow",
            ] {
                let window = open(exe, name, port, page);
                let field = eyes.field(window, Duration::from_secs(5));
                let Seen::Address(address) = field.expect("no field").page else {
                    panic!("{name}/{page}: no address");
                };
                let host = if page == "iframe" { "127.0.0.1" } else { "localhost" };
                assert!(address.starts_with(&format!("http://{host}:{port}/")), "{name}/{page} {address}");
                assert!(!out_of_reach(window), "{name}/{page}");
                let typed = type_code(&eyes, window, CODE, |_| true);
                let got = arrived(window);
                println!("{name}/{page}: {typed:?} {got}");
                assert_eq!(got, CODE, "{name}/{page} {typed:?}");
                assert!(
                    typed == Typed::All || (page == "submit" && typed == Typed::Unsure),
                    "{name}/{page} {typed:?}"
                );
                if page == "text" {
                    // The field is no longer empty: nothing more goes in.
                    let again = type_code(&eyes, window, CODE, |_| true);
                    assert_eq!(again, Typed::Stopped { clear: true });
                    assert_eq!(arrived(window), CODE);
                }
                close(window);
            }

            // A frame with no address of a site is never taken for the page around.
            let window = open(exe, name, port, "data");
            let field = eyes.field(window, Duration::from_secs(5)).expect("no field");
            assert_eq!(field.page, Seen::Unreadable, "{name}/data");
            close(window);

            // A box that belongs to another page gets nothing.
            let window = open(exe, name, port, "box-input");
            eyes.field(window, Duration::from_secs(5)).expect("no field");
            assert_eq!(type_code(&eyes, window, CODE, |_| false), Typed::OtherPage);
            assert_eq!(arrived(window), CODE[..1]);
            close(window);

            // Another window jumps in at different moments of the typing.
            for delay in [0, 40, 80, 120, 200, 300] {
                let window = open(exe, name, port, "text");
                eyes.field(window, Duration::from_secs(5)).expect("no field");
                let thief = std::thread::spawn(move || {
                    sleep(delay);
                    force_front(other);
                });
                let typed = type_code(&eyes, window, CODE, |_| true);
                thief.join().unwrap();
                let got = arrived(window);
                println!("{name}/another window after {delay} ms: {typed:?} {got}");
                assert!(CODE.starts_with(&got), "{name} {delay} {got}");
                assert!(typed != Typed::All || got == CODE, "{name} {delay} {got}");
                close(window);
            }
        }

        // The app in front is remembered while a code toast is live, then not.
        let (name, exe) = browsers[1];
        let window = open(exe, name, port, "text");
        let live = Arc::new(AtomicBool::new(true));
        let asked = live.clone();
        watch(move || asked.load(Ordering::Acquire));
        assert_eq!(last_window(), Some(window));
        assert_eq!(app_name(window), "msedge");
        let next = others[1];
        force_front(next);
        assert!(wait(Duration::from_secs(3), || last_window() == Some(next)));
        assert!(bring_front(next));
        live.store(false, Ordering::Release);
        assert!(wait(Duration::from_secs(3), || last_window().is_none()));
        close(window);
        others.into_iter().for_each(close);
    }
}
