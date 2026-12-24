//! Throwaway prototype for "Enter" on a sign-in code notification. It answers
//! which Windows calls work; none of this is product code. Made-up digits only.

#![windows_subsystem = "windows"]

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
        ("chrome", r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"),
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
    let w = wait_title(&format!("KPROTO|{page}|"), 12000);
    if w.is_none() {
        note(&format!("{}/{page}", b.name), &format!("page slow to open; on screen: {}", windows_seen()));
    }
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

/// Made-up codes, with a leading zero and with repeats.
const CODES: [&str; 3] = ["481592", "048159", "000111"];

#[derive(Default)]
struct Tally {
    good: u32,
    told_empty: u32,
    told_partial: u32,
    told_unsure: u32,
    silent: u32,
    wrong: u32,
}

impl Tally {
    /// Sorts one attempt. The dangerous two: `silent`, said to be done but the
    /// field holds something else, and `wrong`, a digit that is not the code's.
    fn add(&mut self, name: &str, code: &str, out: &Typed, got: &str) {
        let digits: String = got.chars().filter(|c| c.is_numeric()).collect();
        let kind = if !code.starts_with(&digits) {
            self.wrong += 1;
            "WRONG DIGIT"
        } else {
            match out {
                Typed::All if digits == code => { self.good += 1; "good" }
                Typed::All => { self.silent += 1; "SILENT" }
                Typed::Unsure => { self.told_unsure += 1; "told, unsure" }
                Typed::Stopped(..) if digits.is_empty() => { self.told_empty += 1; "told, nothing typed" }
                Typed::Stopped(..) => { self.told_partial += 1; "told, partly typed" }
            }
        };
        if kind != "good" {
            note(name, &format!("{kind}: code={code} got={got} {out:?}"));
        }
    }

    fn print(&self, name: &str) {
        println!(
            "RESULT|{}|TOTAL {name}|good={} told: nothing typed={} partly={} unsure={} | silent={} wrong={}",
            if self.silent + self.wrong == 0 { "PASS" } else { "FAIL" },
            self.good, self.told_empty, self.told_partial, self.told_unsure, self.silent, self.wrong
        );
    }
}

/// Fresh page each time, English keyboard, both ways of sending.
fn repeat(b: &Browser) {
    for (page, times) in [
        ("text", 25), ("box-keycode", 25), ("password", 4), ("number", 6), ("tel", 3), ("placeholder", 3),
        ("format", 3), ("submit", 3), ("box-input", 3), ("box-key", 3), ("box-slow", 3), ("iframe", 3),
    ] {
        let mut t = Tally::default();
        let mut slowest = 0;
        for n in 0..times {
            let name = format!("{}/{page} #{n}", b.name);
            let Some(w) = open(b, page) else {
                note(&name, "page did not open");
                continue;
            };
            let focused = front(w);
            let code = CODES[n % 3];
            let start = Instant::now();
            let out = type_code(w, code, choose(w));
            slowest = slowest.max(start.elapsed().as_millis());
            sleep(300);
            if !focused {
                note(&name, "window was not in front before typing");
            }
            t.add(&name, code, &out, &value(w));
            close(w);
            sleep(200);
        }
        t.print(&format!("{}/{page} x{times} slowest {slowest} ms", b.name));
    }
}

/// Another window jumps to the front at every moment of the typing.
fn steal(b: &Browser) {
    let (mut thief, tw) = native("text", "thief");
    for page in ["text", "box-keycode"] {
        let mut t = Tally::default();
        let mut leaked = 0;
        for n in 0..40u64 {
            let name = format!("{}/steal {page} at {} ms", b.name, n * 13);
            let Some(w) = open(b, page) else { continue };
            front(w);
            field(3000);
            let before = value(tw);
            let j = std::thread::spawn(move || {
                sleep(n * 13);
                force_foreground(tw);
            });
            let out = type_code(w, CODES[0], How::Key);
            let _ = j.join();
            sleep(300);
            let extra = value(tw).replacen(&before, "", 1);
            if !extra.is_empty() {
                leaked += 1;
                note(&name, &format!("LEAK {extra:?} into the other window, {out:?}"));
            }
            t.add(&name, CODES[0], &out, &value(w));
            close(w);
            sleep(150);
        }
        t.print(&format!("{}/steal {page} x40, leaked into the other window {leaked}", b.name));
    }
    let _ = thief.kill();
}

/// Each input method, on and off, with the way of sending the state asks for.
fn layouts(b: &Browser) {
    let mut t = Tally::default();
    for (id, lang) in [("00000412", "Korean"), ("00000804", "Chinese"), ("00000411", "Japanese"), ("0000040C", "French")] {
        for page in ["text", "password", "number", "box-input", "box-key", "box-keycode"] {
            for state in ["off", "on", "mid-word"] {
                if (state == "mid-word" && page != "text") || (lang == "French" && state != "off") {
                    continue;
                }
                let name = format!("{}/{lang} {state}/{page}", b.name);
                let Some(w) = open(b, page) else {
                    note(&name, "page did not open");
                    continue;
                };
                front(w);
                field(3000);
                use_layout(w, id);
                let fresh = ime(w);
                // Korean starts off and Chinese starts on; VK_HANGUL and a
                // Shift tap switch them. Japanese has a key for each.
                match (lang, state) {
                    ("Korean", "on" | "mid-word") => tap(0x15),
                    ("Chinese", "off") => tap(0x10),
                    ("Japanese", "off") => tap(0x1A),
                    ("Japanese", _) => tap(0x16),
                    _ => {}
                }
                sleep(400);
                if state == "mid-word" {
                    for k in if lang == "Korean" { [b'R', b'K'] } else { [b'N', b'I'] } {
                        tap(k as u16);
                        sleep(80);
                    }
                    sleep(400);
                }
                let (seen, how) = (ime(w), choose(w));
                let before = value(w);
                let out = type_code(w, CODE, how);
                sleep(500);
                let got = value(w);
                note(&name, &format!("fresh={fresh:x?} state={seen:x?} sent as {how:?} before={before:?} got={got:?} {out:?}"));
                t.add(&name, CODE, &out, &got);
                close(w);
                sleep(200);
            }
        }
    }
    t.print(&format!("{}/input methods", b.name));
}

fn ask_path() -> std::path::PathBuf {
    std::env::temp_dir().join("kproto-ask.txt")
}

fn answer_path() -> std::path::PathBuf {
    std::env::temp_dir().join("kproto-answer.txt")
}

/// Has the helper, another process, look at the shell or click: this process
/// then gets no right to the foreground from having sent the input itself.
fn ask(what: &str) -> String {
    let _ = std::fs::remove_file(answer_path());
    let part = ask_path().with_extension("part");
    let _ = std::fs::write(&part, what);
    let _ = std::fs::rename(&part, ask_path());
    let until = Instant::now() + Duration::from_secs(15);
    while Instant::now() < until {
        if let Ok(a) = std::fs::read_to_string(answer_path()) {
            if a.ends_with('.') {
                return a.trim_end_matches('.').to_string();
            }
        }
        sleep(10);
    }
    "no answer".into()
}

fn helper() {
    init();
    loop {
        sleep(10);
        let Ok(what) = std::fs::read_to_string(ask_path()) else { continue };
        let _ = std::fs::remove_file(ask_path());
        let said = match what.as_str() {
            "button" => match button("Enter code", 8000) {
                Some((x, y)) => {
                    sleep(400);
                    click(x, y);
                    "clicked".to_string()
                }
                None => format!("no toast button found: {}", shell_parts()),
            },
            "list" => {
                open_list();
                sleep(2000);
                let open = unfold();
                sleep(800);
                format!("unfolded={open}")
            }
            _ => {
                click(860, 112);
                "clicked".into()
            }
        };
        let _ = std::fs::write(answer_path(), said + ".");
    }
}

/// Without a toast click, Windows should refuse the plain call.
fn control(b: &Browser) {
    let (mut other, ow) = native("text", "other");
    let Some(w) = open(b, "text") else { return };
    front(w);
    force_foreground(ow);
    sleep(300);
    ask("own window");
    sleep(500);
    let was = title(foreground());
    let got = set_foreground(w);
    note(&format!("{}/control, no toast click", b.name), &format!("in front: {was:?}; plain call gave the browser the front={got}"));
    close(w);
    let _ = other.kill();
    sleep(500);
}

fn signal_file() -> std::path::PathBuf {
    std::env::temp_dir().join("kproto-signal.txt")
}

/// What Windows starts for the toast's button: hand over the right to set the
/// foreground, as the single-instance plugin does, and tell the running copy.
fn launched(uri: &str) {
    let running = find_window("KPROTO|klorn|").map(pid_of).unwrap_or(0);
    let main = std::fs::read_to_string(std::env::temp_dir().join("kproto-main.txt"))
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(running);
    let start = Instant::now();
    let mut tries = 1;
    let mut handed = allow_foreground(main);
    while !handed && start.elapsed() < Duration::from_millis(1000) {
        sleep(10);
        tries += 1;
        handed = allow_foreground(main);
    }
    let handed = format!("{handed} after {tries} tries, {} ms", start.elapsed().as_millis());
    let _ = std::fs::write(signal_file(), format!("{uri} handed={handed}"));
}

/// A real toast, its button clicked with the mouse, on screen and from the
/// notification list; then the browser gets the focus back and the digits.
fn toast(b: &Browser) {
    let _ = std::fs::write(std::env::temp_dir().join("kproto-main.txt"), std::process::id().to_string());
    let exe = std::env::current_exe().unwrap();
    let key = r"HKCU\Software\Classes\klornproto";
    let reg = |args: &[&str]| Command::new("reg").arg("add").args(args).arg("/f").output();
    let _ = reg(&[key, "/ve", "/d", "URL:klornproto"]);
    let _ = reg(&[key, "/v", "URL Protocol", "/d", ""]);
    let _ = reg(&[&format!(r"{key}\shell\open\command"), "/ve", "/d", &format!("\"{}\" \"%1\"", exe.display())]);
    let _ = reg(&[r"HKCU\Software\Classes\AppUserModelId\Klorn.Prototype", "/v", "DisplayName", "/d", "Klorn prototype"]);
    control(b);
    for (background, from_list) in [
        (false, false), (false, false), (false, false), (false, false), (false, false), (false, false),
        (true, false), (true, false), (true, false), (true, false), (true, false), (true, false),
        (false, true), (false, true), (false, true), (true, true), (true, true), (true, true),
    ] {
        let name = format!(
            "{}/{} toast {}", b.name, if background { "BACKGROUND" } else { "PROTOCOL" },
            if from_list { "from the list" } else { "on screen" }
        );
        let _ = std::fs::remove_file(signal_file());
        let Some(w) = open(b, "box-keycode") else {
            report(&name, false, "page did not open");
            continue;
        };
        front(w);
        field(3000);
        if let Err(e) = show_toast(background, signal_file()) {
            report(&name, false, &format!("toast not posted: {e}"));
            close(w);
            continue;
        }
        if from_list {
            sleep(9000);
            ask("list");
        }
        let watch = watch_foreground(5000);
        let pressed = ask("button");
        if pressed != "clicked" {
            report(&name, false, &pressed);
            close(w);
            continue;
        }
        let until = Instant::now() + Duration::from_secs(6);
        while Instant::now() < until && !signal_file().exists() {
            sleep(10);
        }
        sleep(20);
        let said = std::fs::read_to_string(signal_file()).unwrap_or_else(|_| "no launch".into());
        let before = foreground() == w;
        // Plain call only: what the product may do.
        let given = before || set_foreground(w);
        // Does it come back by itself?
        let later = given || { sleep(1500); foreground() == w };
        let seen = field(2000);
        let out = type_code(w, CODE, choose(w));
        sleep(500);
        let got = value(w);
        let trail = watch.join().unwrap_or_default();
        report(
            &name,
            got == CODE,
            &format!("{said}; browser still in front={before}, given back={given}, a little later={later} typed={out:?} got={got} field={seen:?} front was: {trail}"),
        );
        close(w);
        sleep(500);
    }
}

/// Our own process runs as administrator on the runner; a copy of it started
/// at the basic user level plays Klorn.
fn elevated() {
    let (mut child, w) = native("text", "admin");
    front(w);
    let out = std::env::temp_dir().join("kproto-basic.txt");
    let _ = std::fs::remove_file(&out);
    // A program file labelled medium starts at medium, as Klorn does.
    let exe = std::env::temp_dir().join("kproto-medium.exe");
    std::fs::copy(std::env::current_exe().unwrap(), &exe).unwrap();
    let _ = Command::new("icacls").arg(&exe).args(["/setintegritylevel", "M"]).output();
    let _ = Command::new(&exe).args(["basic", &w.to_string(), &out.display().to_string()]).status();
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

fn clear_front(kw: isize) {
    // The Windows 11 image starts with its search page open: close it, and click
    // our own window as a person would.
    for _ in 0..5 {
        if foreground() == kw {
            break;
        }
        note("in front before the tests", &title(foreground()));
        tap(0x1B);
        sleep(500);
        click(860, 112);
        sleep(500);
    }
    note("own window in front", &(foreground() == kw).to_string());
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("native") => return native_window(&args[2], &args[3]),
        Some(uri) if uri.starts_with("klornproto:") => return launched(uri),
        Some("helper") => return helper(),
        Some("basic") => return basic(args[2].parse().unwrap(), &args[3]),
        _ => {}
    }
    if args.get(1).map(String::as_str) == Some("toast") && std::env::var_os("KPROTO_MEDIUM").is_none() {
        // The rest runs without administrator rights, as Klorn does.
        init();
        elevated();
        let (mut own, kw) = native("text", "klorn");
        clear_front(kw);
        open_list();
        sleep(2500);
        note("do not disturb", &quiet_off());
        sleep(500);
        note("do not disturb after", &quiet_off_state());
        tap(0x1B);
        sleep(1000);
        let _ = own.kill();
        let mut helper = Command::new(std::env::current_exe().unwrap()).arg("helper").spawn().unwrap();
        let exe = std::env::temp_dir().join("kproto-medium.exe");
        let _ = Command::new(exe).arg("toast").env("KPROTO_MEDIUM", "1").status();
        let _ = helper.kill();
        return;
    }
    init();
    serve();
    note("foreground lock", &format!("{} ms", lock_timeout()));
    note("integrity", &format!("{:x?}", integrity(std::process::id())));
    let (mut klorn, kw) = native("text", "klorn");
    note("own window to front, plain call", &set_foreground(kw).to_string());
    if args.get(1).map(String::as_str) != Some("toast") {
        clear_front(kw);
    }
    let part = args.get(1).cloned().unwrap_or_default();
    let list = browsers();
    note("browsers", &list.iter().map(|b| b.name).collect::<Vec<_>>().join(" "));
    for b in &list {
        front(kw);
        match part.as_str() {
            "repeat" => repeat(b),
            "steal" => steal(b),
            "ime" => layouts(b),
            _ => toast(b),
        }
    }
    let _ = klorn.kill();
}
