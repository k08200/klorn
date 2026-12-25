use super::*;
use crate::strings::{EN, KO, ZH};

const ROW: &str = "0b9f6c1e-4a51-4d1e-9c4f-2f7d1f0a9b3c";

fn sites(names: &[&str]) -> Vec<String> {
    names.iter().map(|n| n.to_string()).collect()
}

fn offer_on(names: &[&str], asked: Option<Place>, until: Instant) -> Offer {
    Offer {
        receipt: ROW.into(),
        sites: sites(names),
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
fn the_same_site_needs_the_whole_name_and_https() {
    let ours = sites(&["example.co.kr", "login.example.net"]);
    let say = |address: &str| verdict(&ours, page_of(address).as_ref());
    for same in ["https://example.co.kr/", "https://a.b.example.co.kr/", "https://login.example.net/"] {
        assert_eq!(say(same), Verdict::Same, "{same}");
    }
    for other in [
        "https://example.co.kr.evil.com/",
        "https://notexample.co.kr/",
        "https://co.kr/",
        "https://example.net/",
        "https://other.co.kr/",
        "https://127.0.0.1/",
        "http://evil.com/",
    ] {
        assert_eq!(say(other), Verdict::Other, "{other}");
    }
    assert_eq!(say("http://example.co.kr/"), Verdict::Ask);
    assert_eq!(say("file:///C:/x.html"), Verdict::Ask);
    assert_eq!(verdict(&ours, None), Verdict::Ask);
    // A sender that proves no site.
    assert_eq!(verdict(&[], page_of("https://evil.com/").as_ref()), Verdict::Ask);
}

#[test]
fn only_plain_site_names_are_kept() {
    assert_eq!(
        clean_sites(sites(&["example.com", "", "com", ".com", "Example.com", "a b.com", "a.com/x", "예시.kr"])),
        sites(&["example.com"])
    );
    assert_eq!(clean_sites(vec!["a.com".into(); 50]).len(), SITES_MAX);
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
