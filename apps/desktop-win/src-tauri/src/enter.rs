//! "Enter" on a sign-in code toast: one click types the code into the field
//! the cursor was in, without the clipboard.
//!
//! The web app offers it only when the server does (CODE_ENTER: `show_banner`'s
//! `enter`). On the click:
//!
//! 1. the page asks the server again, so closing CODE_ENTER, a newer code or no
//!    connection also stops the toasts already shown. The answer (`enter_code`)
//!    names the exact hosts the code may be typed into;
//! 2. the app that was in front gets the focus back (typing.rs), and its page is
//!    compared with those hosts, here and nowhere else: the address never
//!    leaves the computer. An equal host: go on. Another site, or a browser page
//!    whose address cannot be read: nothing is typed, and the notice says why.
//!    A native app, another host of the sender, or a sender that proves no
//!    site: a second click agrees to exactly this window and page;
//! 3. only then the page fetches the code and hands it to `enter_code`, which
//!    takes it once per click and types it.
//!
//! The code is copied by itself only when the typing stopped on a page that had
//! passed. Everywhere else the notice only offers the Copy code button.
//!
//! The web page cannot type whenever it likes: `enter_code` works only right
//! after a click on a toast. No notice holds the code or a window's title (a web
//! page chooses its own), and none of this is logged.

use std::collections::VecDeque;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, Runtime, Url, Window};

use crate::banner::{self, ToastButton};
use crate::strings::{self, Strings};
use crate::toast_link::{self, ToastAct, ToastClick};
use crate::{actions, bridge, clipboard};

/// The server offers a code for ten minutes after the mail arrived.
const OFFER_FOR: Duration = Duration::from_secs(10 * 60);
/// How long the page has to answer a click with the code: its session may
/// still be loading (bridge.rs polls about 10 s).
const ARMED_FOR: Duration = Duration::from_secs(20);
const OFFERS_KEPT: usize = 8;
const HOSTS_MAX: usize = 12;
const LABEL_MAX: usize = 60;

/// Where the code would go: one window and the page in it, None for an app of
/// its own.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Place {
    pub window: isize,
    pub page: Option<Page>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page {
    /// Lowercase, in the ASCII form the server's names have.
    pub host: String,
    pub secure: bool,
}

/// The page of a document's address; None for a file or an app's own. Pure.
pub fn page_of(address: &str) -> Option<Page> {
    let url = Url::parse(address).ok()?;
    let secure = match url.scheme() {
        "https" => true,
        "http" => false,
        _ => return None,
    };
    let host = url.host_str()?.trim_end_matches('.').to_ascii_lowercase();
    (!host.is_empty()).then_some(Page { host, secure })
}

/// What the server says about the sender (contract CodeEnterResponse).
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Deserialize)]
pub struct Sites {
    /// The domain the mail provably comes from; None when it proves none.
    sender: Option<String>,
    /// The exact hosts the code may be typed into without asking.
    #[serde(default)]
    hosts: Vec<String>,
}

fn is_host(name: &str) -> bool {
    (3..=253).contains(&name.len())
        && name.contains('.')
        && !name.starts_with('.')
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.' || b == b'-')
}

/// What is worth keeping of it: no sender, no hosts. Pure.
fn clean_sites(raw: Sites) -> Sites {
    let Some(sender) = raw.sender.filter(|name| is_host(name)) else {
        return Sites::default();
    };
    let hosts = raw.hosts.into_iter().filter(|name| is_host(name));
    Sites {
        sender: Some(sender),
        hosts: hosts.take(HOSTS_MAX).collect(),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Verdict {
    /// Exactly one of the reviewed hosts, over https.
    Same,
    /// A page of someone else.
    Other,
    /// Nothing proves it either way.
    Ask,
}

/// Only an equal host is typed into without a question. A host merely under the
/// sender's domain may be a stranger's page (sites.google.com): ask.
fn verdict(sites: &Sites, page: Option<&Page>) -> Verdict {
    let (Some(sender), Some(page)) = (sites.sender.as_deref(), page) else {
        return Verdict::Ask;
    };
    if sites.hosts.contains(&page.host) {
        // Without https anyone on the network can be this page.
        return if page.secure { Verdict::Same } else { Verdict::Ask };
    }
    let under = page
        .host
        .strip_suffix(sender)
        .is_some_and(|rest| rest.is_empty() || rest.ends_with('.'));
    if under {
        Verdict::Ask
    } else {
        Verdict::Other
    }
}

/// A toast with an Enter button that this running Klorn posted. Only its receipt
/// is kept: what the server allows is asked again on the click.
#[derive(Debug, Clone)]
struct Offer {
    receipt: String,
    /// What the user was asked about; the next click agrees to it.
    asked: Option<Place>,
    until: Instant,
}

/// Why the code is copied instead of typed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Why {
    Paste,
    ClearFirst,
}

/// What the page is to answer next for a click.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Step {
    /// The hosts. `window`: the one in front at the click.
    Sites {
        window: Option<isize>,
        asked: Option<Place>,
    },
    /// The code, for this place that has passed.
    Code(Place),
}

#[derive(Debug)]
struct Armed {
    receipt: String,
    open: Option<String>,
    step: Step,
    until: Instant,
}

#[derive(Debug, Default)]
struct Inner {
    offers: VecDeque<Offer>,
    armed: Option<Armed>,
}

/// The live offers and the one click being answered (managed).
#[derive(Debug, Default)]
pub struct EnterState(Mutex<Inner>);

impl EnterState {
    fn inner(&self) -> MutexGuard<'_, Inner> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn offer(&self, offer: Offer) {
        let mut inner = self.inner();
        inner.offers.retain(|o| o.receipt != offer.receipt);
        inner.offers.push_back(offer);
        while inner.offers.len() > OFFERS_KEPT {
            inner.offers.pop_front();
        }
    }

    /// The offer a click is for, taken: one click, one use.
    fn take_offer(&self, receipt: &str, now: Instant) -> Option<Offer> {
        let mut inner = self.inner();
        inner.offers.retain(|o| now < o.until);
        let at = inner.offers.iter().position(|o| o.receipt == receipt)?;
        inner.offers.remove(at)
    }

    fn any_live(&self, now: Instant) -> bool {
        self.inner().offers.iter().any(|o| now < o.until)
    }

    fn arm(&self, armed: Armed) {
        self.inner().armed = Some(armed);
    }

    /// The click waiting for this answer, taken: a code only once its place has
    /// passed.
    fn take_armed(&self, receipt: &str, has_code: bool, now: Instant) -> Option<Armed> {
        let mut inner = self.inner();
        let fits = inner
            .armed
            .as_ref()
            .is_some_and(|a| {
                a.receipt == receipt
                    && now < a.until
                    && has_code == matches!(a.step, Step::Code(_))
            });
        if fits {
            inner.armed.take()
        } else {
            None
        }
    }
}

/// A toast about to be posted offers Enter. Remembers which app
/// is in front from now on (typing.rs).
pub fn offer<R: Runtime>(app: &AppHandle<R>, receipt: &str) {
    put_offer(app, receipt, None);
}

fn put_offer<R: Runtime>(app: &AppHandle<R>, receipt: &str, asked: Option<Place>) {
    app.state::<EnterState>().offer(Offer {
        receipt: receipt.to_string(),
        asked,
        until: Instant::now() + OFFER_FOR,
    });
    #[cfg(windows)]
    {
        let app = app.clone();
        crate::typing::watch(move || app.state::<EnterState>().any_live(Instant::now()));
    }
}

/// What a look at the screen leads to.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Next {
    Type(Place),
    Ask(Place),
    /// Another site, by its host.
    Refuse(String),
    Unreadable,
    NoField,
    Administrator,
    /// The server does not offer Enter for this mail (any more), or no answer.
    Closed,
}

/// Pure: what to do about the field that has the focus now.
fn next_for(sites: &Sites, asked: Option<&Place>, here: Place) -> Next {
    match verdict(sites, here.page.as_ref()) {
        Verdict::Same => Next::Type(here),
        Verdict::Other => Next::Refuse(here.page.map(|p| p.host).unwrap_or_default()),
        Verdict::Ask if asked == Some(&here) => Next::Type(here),
        Verdict::Ask => Next::Ask(here),
    }
}

/// The place of a field; None for a page that cannot be read.
#[cfg(windows)]
fn place_of(window: isize, seen: &crate::typing::Seen) -> Option<Place> {
    use crate::typing::Seen;
    let page = match seen {
        Seen::Address(address) => Some(page_of(address)?),
        Seen::Unreadable => return None,
        Seen::App => None,
    };
    Some(Place { window, page })
}

#[cfg(windows)]
fn look(sites: &Sites, asked: Option<&Place>, window: Option<isize>) -> Next {
    use crate::typing;
    let Some(window) = window else {
        return Next::NoField;
    };
    if typing::out_of_reach(window) {
        return Next::Administrator;
    }
    if !typing::bring_front(window) {
        return Next::NoField;
    }
    match typing::Eyes::new().and_then(|eyes| eyes.field(window, Duration::from_secs(2))) {
        Some(field) => match place_of(window, &field.page) {
            Some(here) => next_for(sites, asked, here),
            None => Next::Unreadable,
        },
        None => Next::NoField,
    }
}

#[cfg(not(windows))]
fn look(sites: &Sites, asked: Option<&Place>, window: Option<isize>) -> Next {
    match window {
        Some(window) => next_for(sites, asked, Place { window, page: None }),
        None => Next::NoField,
    }
}

/// The Enter button was clicked (actions.rs).
pub fn clicked<R: Runtime>(app: &AppHandle<R>, click: &ToastClick) {
    let Some(receipt) = click.receipt.clone() else {
        return;
    };
    // Asked at once: the watch ends when no offer is left.
    #[cfg(windows)]
    let window = crate::typing::last_window();
    #[cfg(not(windows))]
    let window = None;
    // No offer: Klorn was quit in between, or the link came from somewhere
    // else. There is no window to type into then.
    let step = match app.state::<EnterState>().take_offer(&receipt, Instant::now()) {
        Some(offer) => Step::Sites {
            window,
            asked: offer.asked,
        },
        None => Step::Sites {
            window: None,
            asked: None,
        },
    };
    ask_page(app, receipt, click.open.clone(), step);
}

/// Have the main window's page ask the server; it answers in `enter_code`.
fn ask_page<R: Runtime>(app: &AppHandle<R>, receipt: String, open: Option<String>, step: Step) {
    let act = match step {
        Step::Sites { .. } => "enter",
        Step::Code(_) => "enter-code",
    };
    let script = bridge::toast_action_script(act, &receipt, open.as_deref());
    app.state::<EnterState>().arm(Armed {
        receipt,
        open,
        step,
        until: Instant::now() + ARMED_FOR,
    });
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.eval(script);
    }
}

/// The page's answer for the click being handled: first the hosts (`sites`, None
/// when the server does not offer Enter), then the code. The errors are fixed
/// text: the code is in none of them.
#[tauri::command]
pub fn enter_code<R: Runtime>(
    app: AppHandle<R>,
    window: Window<R>,
    receipt: String,
    sites: Option<Sites>,
    code: Option<String>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("only the main window enters a code".into());
    }
    if code.as_deref().is_some_and(|code| !clipboard::is_code(code)) {
        return Err("not a sign-in code".into());
    }
    let Armed { open, step, .. } = app
        .state::<EnterState>()
        .take_armed(&receipt, code.is_some(), Instant::now())
        .ok_or("no click on Enter is waiting for this")?;
    // Off the main thread: looking and typing take a second or two.
    std::thread::spawn(move || match (step, code) {
        (Step::Code(place), Some(code)) => finish(&app, &place, open, &receipt, &code),
        (Step::Sites { window, asked }, None) => {
            let sites = sites.map(clean_sites);
            let next = match &sites {
                Some(sites) => look(sites, asked.as_ref(), window),
                None => Next::Closed,
            };
            let sender = sites.and_then(|s| s.sender).unwrap_or_default();
            go_on(&app, next, &sender, open, receipt);
        }
        // take_armed lets no other pair through.
        _ => {}
    });
    Ok(())
}

fn go_on<R: Runtime>(
    app: &AppHandle<R>,
    next: Next,
    sender: &str,
    open: Option<String>,
    receipt: String,
) {
    let s = strings::current();
    let copy = [(ToastAct::Copy, s.copy_code)];
    let enter_or_copy = [(ToastAct::Enter, s.enter), (ToastAct::Copy, s.copy_code)];
    let not = |body: &str, buttons: &[(ToastAct, &'static str)]| {
        notice(app, s.enter_not_title, body, open.clone(), Some(&receipt), buttons);
    };
    match next {
        Next::Type(place) => ask_page(app, receipt, open, Step::Code(place)),
        Next::Ask(place) => {
            let title = s.enter_ask_title.replace("{where}", &label(&place, s));
            put_offer(app, &receipt, Some(place));
            notice(app, &title, s.enter_ask_body, open, Some(&receipt), &enter_or_copy);
        }
        Next::NoField => {
            put_offer(app, &receipt, None);
            not(s.enter_field_body, &enter_or_copy);
        }
        Next::Refuse(page) => {
            if let Some(main) = app.get_webview_window("main") {
                // Counted on the server, with no name in it.
                let _ = main.eval(bridge::toast_action_script("mismatch", &receipt, None));
            }
            let body = s
                .enter_other_body
                .replace("{page}", &page)
                .replace("{sender}", sender);
            not(&body, &copy);
        }
        Next::Unreadable => not(s.enter_unreadable_body, &copy),
        Next::Administrator => not(s.enter_admin_body, &copy),
        Next::Closed => not(s.enter_closed_body, &copy),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Outcome {
    Entered,
    CheckIt,
    PageChanged,
    /// The field is gone before anything was typed.
    NoField,
    Copy(Why),
}

#[cfg(windows)]
fn type_into(place: &Place, code: &str) -> Outcome {
    use crate::typing::{self, Typed};
    let paste = Outcome::Copy(Why::Paste);
    let Some(eyes) = typing::Eyes::new() else {
        return Outcome::NoField;
    };
    if !typing::bring_front(place.window) {
        return Outcome::NoField;
    }
    let same_page = |seen: &typing::Seen| place_of(place.window, seen).as_ref() == Some(place);
    match eyes.field(place.window, Duration::from_secs(1)) {
        Some(field) if same_page(&field.page) => {}
        Some(_) => return Outcome::PageChanged,
        None => return Outcome::NoField,
    }
    if !typing::keys_released(Duration::from_secs(1)) {
        return paste;
    }
    match typing::type_code(&eyes, place.window, code, same_page) {
        Typed::All => Outcome::Entered,
        Typed::Unsure => Outcome::CheckIt,
        Typed::OtherPage => Outcome::PageChanged,
        Typed::Stopped { clear: true } => Outcome::Copy(Why::ClearFirst),
        Typed::Stopped { clear: false } => paste,
    }
}

#[cfg(not(windows))]
fn type_into(_: &Place, _: &str) -> Outcome {
    Outcome::NoField
}

fn finish<R: Runtime>(
    app: &AppHandle<R>,
    place: &Place,
    open: Option<String>,
    receipt: &str,
    code: &str,
) {
    let s = strings::current();
    let outcome = type_into(place, code);
    if outcome == Outcome::NoField {
        go_on(app, Next::NoField, "", open, receipt.to_string());
        return;
    }
    let place = label(place, s);
    let (title, body, buttons) = match outcome {
        Outcome::Entered => (s.entered_title, place.as_str(), None),
        Outcome::CheckIt => (s.enter_check_title, s.enter_check_body, None),
        Outcome::PageChanged | Outcome::NoField => (
            s.enter_not_title,
            s.enter_changed_body,
            Some((ToastAct::Copy, s.copy_code)),
        ),
        Outcome::Copy(why) => match clipboard::copy_for_shell(app, code) {
            Ok(()) => (s.copied_title, copied_body(why, s), None),
            Err(_) => {
                if let Some((title, body, _)) = actions::failure_notice(ToastAct::Enter, false, s) {
                    banner::post_notice(app, title, body, open);
                }
                return;
            }
        },
    };
    notice(app, title, body, open, Some(receipt), buttons.as_slice());
}

fn copied_body(why: Why, s: &Strings) -> &'static str {
    match why {
        Why::Paste => s.copied_paste,
        Why::ClearFirst => s.copied_clear,
    }
}

/// What the notices call a place: the page's host, else the program's name. Never
/// the window's title: a web page chooses that.
fn label(place: &Place, s: &Strings) -> String {
    if let Some(page) = &place.page {
        return page.host.clone();
    }
    #[cfg(windows)]
    let name = banner::clean(&crate::typing::app_name(place.window), LABEL_MAX);
    #[cfg(not(windows))]
    let name = banner::clean("", LABEL_MAX);
    if name.is_empty() {
        s.this_app.to_string()
    } else {
        name
    }
}

fn notice<R: Runtime>(
    app: &AppHandle<R>,
    title: &str,
    body: &str,
    open: Option<String>,
    receipt: Option<&str>,
    acts: &[(ToastAct, &'static str)],
) {
    let buttons: Vec<ToastButton> = acts
        .iter()
        .filter_map(|(act, label)| {
            toast_link::action_uri(*act, open.as_deref(), receipt).map(|uri| ToastButton {
                label: (*label).to_string(),
                uri,
            })
        })
        .collect();
    let (title, body) = banner::sanitize(title, body);
    if let Err(err) = banner::post(app, title, body, open, None, &buttons) {
        eprintln!("[enter] notice failed: {err}");
    }
}

#[cfg(test)]
#[path = "enter_tests.rs"]
mod tests;
