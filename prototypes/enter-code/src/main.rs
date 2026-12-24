//! Throwaway prototype for "Enter" on a sign-in code notification. It answers
//! which Windows calls work; none of this is product code. Made-up digits only.

mod win;

use std::io::{Read, Write};
use std::net::TcpListener;
use std::process::{Child, Command};
use std::time::{Duration, Instant};

use win::*;

const CODE: &str = "481592";
const PORT: u16 = 8123;

fn sleep(ms: u64) {
    std::thread::sleep(Duration::from_millis(ms));
}

fn serve() {
    let listener = TcpListener::bind(("127.0.0.1", PORT)).unwrap();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            std::thread::spawn(move || {
                let mut stream = stream;
                let mut buf = [0u8; 4096];
                let _ = stream.read(&mut buf);
                let page = include_str!("page.html");
                let _ = write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{page}",
                    page.len()
                );
            });
        }
    });
}

fn report(name: &str, ok: bool, detail: &str) {
    println!("RESULT|{}|{name}|{detail}", if ok { "PASS" } else { "FAIL" });
}

fn note(name: &str, detail: &str) {
    println!("RESULT|INFO|{name}|{detail}");
}

fn wait_title(marker: &str, ms: u64) -> Option<isize> {
    let until = Instant::now() + Duration::from_millis(ms);
    while Instant::now() < until {
        if let Some(w) = find_window(marker) {
            return Some(w);
        }
        sleep(50);
    }
    None
}

/// `v=` from a test window's title.
fn value(hwnd: isize) -> String {
    let t = title(hwnd);
    t.split('|').find_map(|p| p.strip_prefix("v=")).unwrap_or("?").to_string()
}

fn keys(hwnd: isize) -> String {
    let t = title(hwnd);
    t.split('|').find_map(|p| p.strip_prefix("k=")).unwrap_or("?").to_string()
}

fn native(kind: &str, name: &str) -> (Child, isize) {
    let exe = std::env::current_exe().unwrap();
    let child = Command::new(exe).args(["native", kind, name]).spawn().unwrap();
    let hwnd = wait_title(&format!("KPROTO|{name}|"), 8000).expect("native window");
    (child, hwnd)
}

struct Browser {
    name: &'static str,
    exe: String,
}

fn browsers() -> Vec<Browser> {
    let all = [
        ("chrome", r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
        ("edge", r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
    ];
    all.iter()
        .filter(|(_, p)| std::path::Path::new(p).exists())
        .map(|(name, p)| Browser { name, exe: p.to_string() })
        .collect()
}

fn open(b: &Browser, page: &str) -> Option<isize> {
    let profile = std::env::temp_dir().join(format!("kproto-{}", b.name));
    let _ = Command::new(&b.exe)
        .arg(format!("--user-data-dir={}", profile.display()))
        .args(["--no-first-run", "--no-default-browser-check", "--new-window"])
        .arg(format!("http://localhost:{PORT}/?p={page}"))
        .spawn();
    let w = wait_title(&format!("KPROTO|{page}|"), 25000);
    sleep(500);
    w
}

/// Klorn's window in front, then give the target the focus back, as after a
/// click on the notification.
fn front(hwnd: isize) -> bool {
    if foreground() == hwnd {
        return true;
    }
    let plain = set_foreground(hwnd);
    if !plain {
        force_foreground(hwnd);
    }
    sleep(300);
    foreground() == hwnd
}

fn typing(b: &Browser) {
    for page in ["text", "password", "number", "tel", "box-input", "box-key", "box-keycode", "iframe"] {
        for how in [How::Unicode, How::Key] {
            let name = format!("{}/{page}/{how:?}", b.name);
            let Some(w) = open(b, page) else {
                report(&name, false, "page did not open");
                continue;
            };
            let focused = front(w);
            let started = Instant::now();
            let seen = field(3000);
            let took = started.elapsed().as_millis();
            let out = type_digits(w, CODE, how, 30);
            sleep(500);
            let got = value(w);
            report(
                &name,
                got == CODE,
                &format!("front={focused} typed={out:?} got={got} keys={} field={seen:?} ({took} ms)", keys(w)),
            );
            close(w);
            sleep(300);
        }
    }
}

fn layouts(b: &Browser) {
    // Layout id, name, and whether it has an IME to switch on and compose with.
    for (id, lang, ime) in [
        ("0000040C", "French", false),
        ("00000407", "German", false),
        ("00000412", "Korean", true),
        ("00000804", "Chinese", true),
        ("00000411", "Japanese", true),
    ] {
        for how in [How::Unicode, How::Key] {
            for mid_word in [false, true] {
                if mid_word && !ime {
                    continue;
                }
                let name = format!("{}/{lang}{}/{how:?}", b.name, if mid_word { " mid-word" } else { "" });
                let Some(w) = open(b, "text") else {
                    report(&name, false, "page did not open");
                    continue;
                };
                front(w);
                let layout = use_layout(w, id);
                sleep(400);
                if lang == "Korean" {
                    tap(0x15); // VK_HANGUL
                } else if lang == "Japanese" {
                    tap(0x16); // VK_IME_ON
                }
                sleep(200);
                if mid_word {
                    // r, k is one Hangul syllable; n, i is a pinyin start.
                    let word = if lang == "Korean" { [b'R', b'K'] } else { [b'N', b'I'] };
                    for k in word {
                        tap(k as u16);
                        sleep(80);
                    }
                    sleep(300);
                }
                let before = value(w);
                let out = type_digits(w, CODE, how, 30);
                sleep(700);
                let got = value(w);
                let digits: String = got.chars().filter(char::is_ascii_digit).collect();
                report(
                    &name,
                    if mid_word { digits == CODE } else { got == CODE },
                    &format!("layout={layout} before={before} typed={out:?} got={got} keys={}", keys(w)),
                );
                close(w);
                sleep(300);
            }
        }
    }
}

fn focus_stolen(b: &Browser) {
    for how in [How::Unicode, How::Key] {
        let name = format!("{}/focus stolen/{how:?}", b.name);
        let (mut thief, tw) = native("text", "thief");
        let Some(w) = open(b, "text") else {
            report(&name, false, "page did not open");
            let _ = thief.kill();
            continue;
        };
        front(w);
        let t = std::thread::spawn(move || {
            sleep(350);
            force_foreground(tw);
        });
        let out = type_digits(w, CODE, how, 150);
        let _ = t.join();
        sleep(400);
        let leaked = value(tw);
        let ok = matches!(out, Typed::Stopped(n) if n < CODE.len()) && leaked.is_empty();
        report(&name, ok, &format!("typed={out:?} page={} thief={leaked:?}", value(w)));
        close(w);
        let _ = thief.kill();
        sleep(300);
    }
}

fn native_app() {
    for kind in ["text", "password", "number"] {
        for how in [How::Unicode, How::Key] {
            let (mut child, w) = native(kind, "native");
            let focused = front(w);
            let seen = field(1500);
            let out = type_digits(w, CODE, how, 30);
            sleep(400);
            let got = value(w);
            report(
                &format!("native {kind}/{how:?}"),
                got == CODE,
                &format!("front={focused} typed={out:?} got={got} field={seen:?}"),
            );
            let _ = child.kill();
            sleep(200);
        }
    }
}

/// Our own process runs as administrator on the runner; a copy of it started
/// at the basic user level plays Klorn.
fn elevated() {
    let (mut child, w) = native("text", "admin");
    front(w);
    let out = std::env::temp_dir().join("kproto-basic.txt");
    let _ = std::fs::remove_file(&out);
    let exe = std::env::current_exe().unwrap();
    let _ = Command::new("runas")
        .arg("/trustlevel:0x20000")
        .arg(format!("{} basic {w} {}", exe.display(), out.display()))
        .status();
    let until = Instant::now() + Duration::from_secs(10);
    let mut said = String::new();
    while Instant::now() < until && said.is_empty() {
        sleep(200);
        said = std::fs::read_to_string(&out).unwrap_or_default();
    }
    sleep(300);
    let got = value(w);
    report("administrator program is seen first", said.contains("higher=true"), &format!("{said} arrived={got:?}"));
    let _ = child.kill();
}

fn basic(hwnd: isize, out: &str) {
    let (mine, theirs) = (integrity(std::process::id()), integrity(pid_of(hwnd)));
    let higher = match (mine, theirs) {
        (Some(m), Some(t)) => t > m,
        _ => true,
    };
    let sent = send_digit(hwnd, '7', How::Unicode);
    let _ = std::fs::write(out, format!("mine={mine:x?} theirs={theirs:x?} higher={higher} SendInput said {sent}"));
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("native") => return native_window(&args[2], &args[3]),
        Some("basic") => return basic(args[2].parse().unwrap(), &args[3]),
        _ => {}
    }
    init();
    serve();
    note("integrity", &format!("{:x?}", integrity(std::process::id())));
    let (mut klorn, kw) = native("text", "klorn");
    note("own window to front, plain call", &set_foreground(kw).to_string());
    native_app();
    elevated();
    let list = browsers();
    for b in &list {
        front(kw);
        typing(b);
        focus_stolen(b);
    }
    if let Some(b) = list.first() {
        layouts(b);
    }
    let _ = klorn.kill();
}
