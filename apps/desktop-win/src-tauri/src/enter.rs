//! "Enter" on a sign-in code toast: one click types the code into the field
//! the cursor was in, without the clipboard.
//!
//! The web app offers it only when the server does (CODE_ENTER: `show_banner`'s
//! `enter`, the exact hosts the code may be typed into). On the click:
//!
//! 1. the app that was in front gets the focus back (typing.rs);
//! 2. its page is compared with those hosts, here and nowhere else: the
//!    address never leaves the computer. An equal host: go on. Another site:
//!    nothing is typed or copied, and the notice names both. Unknown (a native
//!    app, another host of the sender, or a sender that proves no site): a second click agrees to exactly
//!    this window and page;
//! 3. only then the page fetches the code and hands it to `enter_code`, which
//!    takes it once per click and types it.
//!
//! When Windows refuses the focus, there is no field, or the typing stops, the
//! code is copied as Copy code does (clipboard.rs) and the notice says to paste
//! it. Never on another site.
//!
//! The web page cannot type whenever it likes: `enter_code` works only right
//! after a click on a toast this running Klorn posted. No notice holds the
//! code, and none of this is logged.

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

/// Where the code would go: one window and the page in it, if it has one.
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
    /// Exactly one of the sender's hosts, over https.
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

/// A toast with an Enter button that this running Klorn posted.
#[derive(Debug, Clone)]
struct Offer {
    receipt: String,
    sites: Sites,
    /// What the user was asked about; the next click agrees to it.
    asked: Option<Place>,
    until: Instant,
}

/// Why the code is copied instead of typed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Why {
    Paste,
    ClearFirst,
    Administrator,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Plan {
    Type(Place),
    Copy(Why),
}

#[derive(Debug)]
struct Armed {
    receipt: String,
    open: Option<String>,
    plan: Plan,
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

    fn take_armed(&self, receipt: &str, now: Instant) -> Option<Armed> {
        let mut inner = self.inner();
        let fits = inner
            .armed
            .as_ref()
            .is_some_and(|a| a.receipt == receipt && now < a.until);
        if fits {
            inner.armed.take()
        } else {
            None
        }
    }
}

/// A toast about to be posted offers Enter. Remembers which app
/// is in front from now on (typing.rs).
pub fn offer<R: Runtime>(app: &AppHandle<R>, receipt: &str, sites: Sites) {
    put_offer(
        app,
        Offer {
            receipt: receipt.to_string(),
            sites: clean_sites(sites),
            asked: None,
            until: Instant::now() + OFFER_FOR,
        },
    );
}

fn put_offer<R: Runtime>(app: &AppHandle<R>, offer: Offer) {
    app.state::<EnterState>().offer(offer);
    #[cfg(windows)]
    {
        let app = app.clone();
        crate::typing::watch(move || app.state::<EnterState>().any_live(Instant::now()));
    }
}

/// What a look at the screen after a click leads to.
#[derive(Debug, PartialEq, Eq)]
enum Next {
    Go(Plan),
    Ask(Place),
    Refuse(String),
}

/// Pure: what to do about the field that has the focus now.
fn next_for(offer: &Offer, here: Place) -> Next {
    match verdict(&offer.sites, here.page.as_ref()) {
        Verdict::Same => Next::Go(Plan::Type(here)),
        Verdict::Other => Next::Refuse(here.page.map(|p| p.host).unwrap_or_default()),
        Verdict::Ask if offer.asked.as_ref() == Some(&here) => Next::Go(Plan::Type(here)),
        Verdict::Ask => Next::Ask(here),
    }
}

#[cfg(windows)]
fn look(offer: &Offer, window: Option<isize>) -> Next {
    use crate::typing;
    let paste = Next::Go(Plan::Copy(Why::Paste));
    let Some(window) = window else {
        return paste;
    };
    if typing::out_of_reach(window) {
        return Next::Go(Plan::Copy(Why::Administrator));
    }
    if !typing::bring_front(window) {
        return paste;
    }
    let field = typing::Eyes::new().and_then(|eyes| eyes.field(window, Duration::from_secs(2)));
    match field {
        Some(field) => next_for(
            offer,
            Place {
                window,
                page: field.page.as_deref().and_then(page_of),
            },
        ),
        None => paste,
    }
}

#[cfg(not(windows))]
fn look(offer: &Offer, window: Option<isize>) -> Next {
    match window {
        Some(window) => next_for(offer, Place { window, page: None }),
        None => Next::Go(Plan::Copy(Why::Paste)),
    }
}

/// The Enter button was clicked (actions.rs).
pub fn clicked<R: Runtime>(app: &AppHandle<R>, click: &ToastClick) {
    let Some(receipt) = click.receipt.clone() else {
        return;
    };
    let open = click.open.clone();
    // Asked at once: the watch ends when no offer is left.
    #[cfg(windows)]
    let window = crate::typing::last_window();
    #[cfg(not(windows))]
    let window = None;
    let Some(offer) = app.state::<EnterState>().take_offer(&receipt, Instant::now()) else {
        // Klorn was quit in between, or the link came from somewhere else:
        // no more than Copy code.
        ask_page(app, receipt, open, Plan::Copy(Why::Paste));
        return;
    };
    let app = app.clone();
    std::thread::spawn(move || match look(&offer, window) {
        Next::Go(plan) => ask_page(&app, receipt, open, plan),
        Next::Ask(place) => {
            let s = strings::current();
            let title = s.enter_ask_title.replace("{where}", &label(&place, s));
            let buttons = [(ToastAct::Enter, s.enter), (ToastAct::Copy, s.copy_code)];
            put_offer(
                &app,
                Offer {
                    asked: Some(place),
                    ..offer
                },
            );
            notice(&app, &title, s.enter_ask_body, open, Some(&receipt), &buttons);
        }
        Next::Refuse(page) => {
            let s = strings::current();
            let sender = offer.sites.sender.as_deref().unwrap_or_default();
            let body = s
                .enter_other_body
                .replace("{page}", &page)
                .replace("{sender}", sender);
            if let Some(main) = app.get_webview_window("main") {
                // Counted on the server, with no name in it.
                let _ = main.eval(bridge::toast_action_script("mismatch", &receipt, None));
            }
            let buttons = [(ToastAct::Copy, s.copy_code)];
            notice(&app, s.enter_not_title, &body, open, Some(&receipt), &buttons);
        }
    });
}

/// Have the main window's page fetch the code; it comes back in `enter_code`.
fn ask_page<R: Runtime>(app: &AppHandle<R>, receipt: String, open: Option<String>, plan: Plan) {
    let script = bridge::toast_action_script("enter", &receipt, open.as_deref());
    app.state::<EnterState>().arm(Armed {
        receipt,
        open,
        plan,
        until: Instant::now() + ARMED_FOR,
    });
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.eval(script);
    }
}

/// The page hands over the code for the click being answered. The errors are
/// fixed text: the code is in none of them.
#[tauri::command]
pub fn enter_code<R: Runtime>(
    app: AppHandle<R>,
    window: Window<R>,
    receipt: String,
    code: String,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("only the main window enters a code".into());
    }
    if !clipboard::is_code(&code) {
        return Err("not a sign-in code".into());
    }
    let armed = app
        .state::<EnterState>()
        .take_armed(&receipt, Instant::now())
        .ok_or("no click on Enter is waiting for a code")?;
    // Off the main thread: typing takes a second or two.
    std::thread::spawn(move || finish(&app, armed, &receipt, &code));
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Outcome {
    Entered,
    CheckIt,
    PageChanged,
    Copy(Why),
}

#[cfg(windows)]
fn type_into(place: &Place, code: &str) -> Outcome {
    use crate::typing::{self, Typed};
    let paste = Outcome::Copy(Why::Paste);
    let Some(eyes) = typing::Eyes::new() else {
        return paste;
    };
    if !typing::bring_front(place.window) {
        return paste;
    }
    let same_page = |address: Option<&str>| address.and_then(page_of) == place.page;
    match eyes.field(place.window, Duration::from_secs(1)) {
        Some(field) if same_page(field.page.as_deref()) => {}
        Some(_) => return Outcome::PageChanged,
        None => return paste,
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
    Outcome::Copy(Why::Paste)
}

fn finish<R: Runtime>(app: &AppHandle<R>, armed: Armed, receipt: &str, code: &str) {
    let s = strings::current();
    let Armed { open, plan, .. } = armed;
    let (outcome, place) = match plan {
        Plan::Type(place) => (type_into(&place, code), label(&place, s)),
        Plan::Copy(why) => (Outcome::Copy(why), String::new()),
    };
    let (title, body, buttons) = match outcome {
        Outcome::Entered => (s.entered_title, place.as_str(), None),
        Outcome::CheckIt => (s.enter_check_title, s.enter_check_body, None),
        Outcome::PageChanged => (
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
        Why::Administrator => s.copied_admin,
    }
}

/// What the notices call a place: the page's host, else the window's title.
fn label(place: &Place, s: &Strings) -> String {
    if let Some(page) = &place.page {
        return page.host.clone();
    }
    #[cfg(windows)]
    let title = banner::clean(&crate::typing::title(place.window), LABEL_MAX);
    #[cfg(not(windows))]
    let title = banner::clean("", LABEL_MAX);
    if title.is_empty() {
        s.this_window.to_string()
    } else {
        title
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
