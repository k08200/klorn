use super::*;
use crate::strings::{EN, KO, ZH};

const ROW: &str = "0b9f6c1e-4a51-4d1e-9c4f-2f7d1f0a9b3c";

/// The first name is the sender.
fn sites(hosts: &[&str]) -> Sites {
    Sites {
        sender: hosts.first().map(|name| name.to_string()),
        hosts: hosts.iter().map(|name| name.to_string()).collect(),
    }
}

fn offer_on(hosts: &[&str], asked: Option<Place>, until: Instant) -> Offer {
    Offer {
        receipt: ROW.into(),
        sites: sites(hosts),
        asked,
        until,
    }
}

fn at(address: Option<&str>) -> Place {
    Place {
        window: 7,
        page: address.and_then(page_of),
    }
}

#[test]
fn a_page_is_its_host_in_ascii() {
    let page = |a: &str| page_of(a).map(|p| (p.host, p.secure));
    assert_eq!(
        page("https://Accounts.Example.com:8443/x?y#z"),
        Some(("accounts.example.com".into(), true))
    );
    assert_eq!(page("https://example.com./"), Some(("example.com".into(), true)));
    assert_eq!(page("http://example.com/"), Some(("example.com".into(), false)));
    // A Korean name as a browser may show it.
    assert_eq!(
        page("https://예시.co.kr/login"),
        Some(("xn--vv4b11d.co.kr".into(), true))
    );
    // The user part of an address is not its host.
    assert_eq!(
        page("https://github.com@evil.example/"),
        Some(("evil.example".into(), true))
    );
    for none in ["", "about:blank", "about:srcdoc", "file:///C:/x.html", "chrome://settings", "github.com"] {
        assert_eq!(page_of(none), None, "{none}");
    }
}

#[test]
fn only_an_equal_host_over_https_is_typed_into_without_a_question() {
    let google = sites(&["google.com", "www.google.com", "accounts.google.com"]);
    let say = |address: &str| verdict(&google, page_of(address).as_ref());
    for same in [
        "https://google.com/",
        "https://www.google.com/x",
        "https://accounts.google.com/v3/signin?x=1",
    ] {
        assert_eq!(say(same), Verdict::Same, "{same}");
    }
    // Under the sender's domain anyone may have a page.
    for ask in [
        "https://a.b.sites.google.com/",
        "https://sites.google.com/view/accounts.google.com",
        "https://docs.google.com/forms",
        "https://x.accounts.google.com/",
        "http://accounts.google.com/",
        "http://google.com/",
        "file:///C:/x.html",
    ] {
        assert_eq!(say(ask), Verdict::Ask, "{ask}");
    }
    for other in [
        "https://google.com.evil.com/",
        "https://notgoogle.com/",
        "https://com/",
        "https://127.0.0.1/",
        "http://evil.com/",
        "https://accounts.google.com@evil.com/",
    ] {
        assert_eq!(say(other), Verdict::Other, "{other}");
    }
    assert_eq!(verdict(&google, None), Verdict::Ask);
    // A sender that proves no site.
    let nobody = Sites::default();
    assert_eq!(
        verdict(&nobody, page_of("https://evil.com/").as_ref()),
        Verdict::Ask
    );
}

#[test]
fn strangers_pages_under_a_senders_domain_are_asked_about() {
    for (sender, host) in [
        ("weebly.com", "x.weebly.com"),
        ("zendesk.com", "foo.zendesk.com"),
        ("typeform.com", "x.typeform.com"),
        ("godaddysites.com", "x.godaddysites.com"),
        ("glitch.me", "x.glitch.me"),
        ("sharepoint.com", "x.sharepoint.com"),
        ("office.com", "forms.office.com"),
    ] {
        let page = page_of(&format!("https://{host}/"));
        assert_eq!(verdict(&sites(&[sender]), page.as_ref()), Verdict::Ask, "{host}");
    }
}

#[test]
fn only_plain_host_names_are_kept() {
    let raw = |sender: Option<&str>, hosts: &[&str]| Sites {
        sender: sender.map(str::to_string),
        hosts: hosts.iter().map(|h| h.to_string()).collect(),
    };
    let odd = ["example.com", "", "com", ".com", "Example.com", "a b.com", "a.com/x", "예시.kr"];
    assert_eq!(
        clean_sites(raw(Some("example.com"), &odd)),
        sites(&["example.com"])
    );
    for nobody in [None, Some(""), Some("com"), Some("Example.com")] {
        assert_eq!(clean_sites(raw(nobody, &["example.com"])), Sites::default());
    }
    let many = clean_sites(raw(Some("a.com"), &["a.com"; 50]));
    assert_eq!(many.hosts.len(), HOSTS_MAX);
}

#[test]
fn the_servers_answer_is_read_as_it_is() {
    let read = |json: &str| serde_json::from_str::<Sites>(json).ok();
    assert_eq!(
        read(r#"{"sender":"example.com","hosts":["example.com"]}"#),
        Some(sites(&["example.com"]))
    );
    assert_eq!(read(r#"{"sender":null,"hosts":[]}"#), Some(Sites::default()));
}

#[test]
fn a_second_click_agrees_to_one_window_and_page_only() {
    let until = Instant::now() + OFFER_FOR;
    let here = at(Some("https://app.example.com/a"));
    let first = offer_on(&[], None, until);
    assert_eq!(next_for(&first, here.clone()), Next::Ask(here.clone()));

    let agreed = offer_on(&[], Some(here.clone()), until);
    let same_host = at(Some("https://app.example.com/b"));
    assert_eq!(
        next_for(&agreed, same_host.clone()),
        Next::Go(Plan::Type(same_host))
    );
    let elsewhere = at(Some("https://evil.example/"));
    assert_eq!(next_for(&agreed, elsewhere.clone()), Next::Ask(elsewhere));
    let other_window = Place { window: 8, ..here };
    assert_eq!(next_for(&agreed, other_window.clone()), Next::Ask(other_window));
}

#[test]
fn another_site_is_refused_even_after_a_yes() {
    let place = at(Some("https://evil.example/"));
    let until = Instant::now() + OFFER_FOR;
    let agreed = offer_on(&["example.com"], Some(place.clone()), until);
    assert_eq!(next_for(&agreed, place), Next::Refuse("evil.example".into()));
}

#[test]
fn an_offer_is_used_once_and_expires() {
    let now = Instant::now();
    let state = EnterState::default();
    assert!(state.take_offer(ROW, now).is_none());
    state.offer(offer_on(&["example.com"], None, now + OFFER_FOR));
    assert!(state.any_live(now));
    assert!(state.take_offer("another", now).is_none());
    assert!(state.take_offer(ROW, now).is_some());
    assert!(state.take_offer(ROW, now).is_none());
    assert!(!state.any_live(now));

    state.offer(offer_on(&["example.com"], None, now + OFFER_FOR));
    assert!(!state.any_live(now + OFFER_FOR));
    assert!(state.take_offer(ROW, now + OFFER_FOR).is_none());
}

#[test]
fn the_page_hands_over_a_code_once_per_click() {
    let now = Instant::now();
    let state = EnterState::default();
    let arm = || {
        state.arm(Armed {
            receipt: ROW.into(),
            open: None,
            plan: Plan::Copy(Why::Paste),
            until: now + ARMED_FOR,
        });
    };
    assert!(state.take_armed(ROW, now).is_none());
    arm();
    assert!(state.take_armed("another", now).is_none());
    assert!(state.take_armed(ROW, now).is_some());
    assert!(state.take_armed(ROW, now).is_none());
    arm();
    assert!(state.take_armed(ROW, now + ARMED_FOR).is_none());
}

#[test]
fn every_language_names_the_places_and_what_to_do_first() {
    for s in [&EN, &KO, &ZH] {
        assert!(s.enter_ask_title.contains("{where}"));
        assert!(s.enter_other_body.contains("{page}") && s.enter_other_body.contains("{sender}"));
        let bodies = [Why::Paste, Why::ClearFirst, Why::Administrator].map(|why| copied_body(why, s));
        assert!(bodies[0] != bodies[1] && bodies[1] != bodies[2] && bodies[0] != bodies[2]);
    }
    assert_eq!(copied_body(Why::Paste, &EN), "Click the field and paste.");
    assert_eq!(copied_body(Why::ClearFirst, &EN), "Clear the field, then paste.");
}
