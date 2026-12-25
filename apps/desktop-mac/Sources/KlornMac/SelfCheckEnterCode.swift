import AppKit
import Foundation

// Self-check for "Enter" on a sign-in code banner (EnterCode.swift), run by
// `KlornMac --self-check`. Nothing here types into another app: the typing sits
// behind a fake. Real browsers are scripts/enter-live-check.sh.

/// Answers as told and records what it was asked to type.
final class FakeCodeTyper: CodeTyping, @unchecked Sendable {
    var allowed = true
    var place: EnterPlace?
    var answer: EnterTyped = .all
    private(set) var typed: [String] = []
    private(set) var prompts = 0

    func isAllowed() -> Bool { allowed }
    func askPermission() { prompts += 1 }
    func look(at pid: pid_t) async -> EnterPlace? { place }
    func type(_ code: String, into place: EnterPlace) async -> EnterTyped {
        typed.append(code)
        return answer
    }
}

@MainActor
func enterCodeSelfChecks(sourceDir: URL) async -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ cond: Bool) { results.append((name, cond)) }
    func at(_ address: String?, window: String = "w") -> EnterPlace {
        EnterPlace(pid: 7, page: EnterPage(address.flatMap(URL.init(string:))), window: window)
    }

    // MARK: which page

    let google = EnterSites(sender: "google.com", hosts: ["google.com", "www.google.com", "accounts.google.com"])
    let nobody = EnterSites(sender: nil, hosts: [])
    func say(_ address: String?, _ sites: EnterSites? = nil, agreed: EnterPlace? = nil) -> EnterVerdict {
        EnterVerdict.of(at(address), sites: sites ?? google, agreed: agreed)
    }
    check("Enter types by itself only on an equal host over https",
          ["https://google.com/", "https://www.google.com/x", "https://Accounts.Google.com.:443/v3?x=1"]
              .allSatisfy { say($0) == .type })
    check("another host under the sender's domain, http, a file or a native app is asked about",
          ["https://a.b.sites.google.com/", "https://sites.google.com/view/accounts.google.com",
           "https://x.accounts.google.com/", "http://accounts.google.com/", "file:///x.html", nil]
              .allSatisfy { say($0) == .ask })
    check("strangers' pages under a sender's domain are asked about",
          [("weebly.com", "x"), ("zendesk.com", "foo"), ("typeform.com", "x"), ("godaddysites.com", "x"),
           ("glitch.me", "x"), ("sharepoint.com", "x"), ("office.com", "forms")].allSatisfy { sender, sub in
              say("https://\(sub).\(sender)/", EnterSites(sender: sender, hosts: [sender, "www." + sender])) == .ask
          })
    check("any other site is refused, whatever its name looks like, even after a yes",
          ["https://google.com.evil.com/", "https://notgoogle.com/", "https://127.0.0.1/", "http://evil.com/",
           "https://accounts.google.com@evil.com/"]
              .allSatisfy { say($0) == .refuse && say($0, agreed: at($0)) == .refuse })
    check("a sender that proves no site is asked about, and the yes is for that place only",
          say("https://shop.example/", nobody) == .ask
          && say("https://shop.example/b", nobody, agreed: at("https://shop.example/a", window: "z")) == .type
          && say("https://evil.example/", nobody, agreed: at("https://shop.example/")) == .ask
          && EnterVerdict.of(at(nil, window: "Notes"), sites: nobody, agreed: at(nil, window: "Notes")) == .type
          && EnterVerdict.of(at(nil, window: "Notes"), sites: nobody, agreed: at(nil, window: "Mail")) == .ask)
    check("a field shows the digits in any grouping, never more or other digits",
          enterFieldShows("481-592", digits: "481592") && enterFieldShows("4 8 1", digits: "481")
          && !["", "48159", "4815922", "a481592", "481592ㅂ", "048159"]
              .contains { enterFieldShows($0, digits: "481592") })

    // MARK: the click

    let emailID = "f92dc8e4-2242-4a25-8a1f-643932627047"
    let codePath = "POST " + VerificationAlert.path + "/" + emailID
    let sitesPath = "GET " + VerificationAlert.path + "/" + emailID + "/enter"
    let mismatchPath = "POST " + VerificationAlert.path + "/enter-mismatch"
    let suite = "klorn.selfcheck.enter"
    let defaults = UserDefaults(suiteName: suite)!
    defaults.removePersistentDomain(forName: suite)
    defer { defaults.removePersistentDomain(forName: suite) }
    let pasteboard = NSPasteboard.withUniqueName()
    defer { pasteboard.releaseGlobally() }

    struct Run { let banner: PushBanner?; let copied: String?; let failure: String? }
    let typer = FakeCodeTyper()
    var model: AppModel!
    var posted: FakePushNotifier!
    func start(sites: String = #"{"sender":"github.com","hosts":["github.com","www.github.com"]}"#, status: Int = 200) {
        let base = SessionStubProtocol.reset([
            codePath: .init(body: #"{"code":"004219"}"#), sitesPath: .init(status: status, body: sites),
        ]).replacingOccurrences(of: "http://", with: "https://")
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [SessionStubProtocol.self]
        let token = InMemoryTokenStore(token: "token-A")
        model = AppModel(tokenStore: token, api: APIClient(
            base: base, session: URLSession(configuration: configuration), token: { token.load() }))
        model.codeTyper = typer
        model.enterOffers = EnterOffers(defaults: defaults)
        posted = FakePushNotifier()
        model.pushNotifier = posted
        typer.allowed = true
        typer.answer = .all
        typer.place = at("https://github.com/sessions/verified-device")
        pasteboard.clearContents()
    }
    func click(front: pid_t? = 7) async -> Run {
        let failure = await model.enterVerificationCode(emailID: emailID, front: front, to: pasteboard)
        return Run(banner: posted.posted.last, copied: pasteboard.string(forType: .string), failure: failure)
    }
    var typedBefore = 0
    func typedNow() -> [String] {
        defer { typedBefore = typer.typed.count }
        return Array(typer.typed.dropFirst(typedBefore))
    }

    start()
    var run = await click()
    check("on the sender's own host the code is typed at once, not copied, and the banner says where",
          typedNow() == ["004219"] && run.copied == nil && run.failure == nil
          && run.banner?.title == L("enter.entered.title") && run.banner?.body == "github.com"
          && run.banner?.category == nil)

    start()
    typer.place = at("https://evil.example/login")
    run = await click()
    let calls = SessionStubProtocol.calls
    check("on another site nothing is typed, copied or even fetched; both names and Copy code are offered",
          typedNow().isEmpty && run.copied == nil && SessionStubProtocol.calls(codePath).isEmpty
          && run.banner?.body == L("enter.other.body", "evil.example", "github.com")
          && run.banner?.category == .verification)
    check("a refused site is counted without a name",
          calls.contains { "\($0.method) \($0.path)" == mismatchPath })

    start()
    typer.place = at("https://gist.github.com/x")
    run = await click()
    let asked = run.banner
    let fetchedBeforeYes = SessionStubProtocol.calls(codePath).count
    run = await click()
    check("another host of the sender is asked about before the code is fetched; a second click types",
          asked?.title == L("enter.ask.title", "gist.github.com") && asked?.category == .verificationEnter
          && fetchedBeforeYes == 0 && typedNow() == ["004219"] && run.banner?.body == "gist.github.com")

    start(sites: #"{"sender":null,"hosts":[]}"#)
    typer.place = at(nil, window: "Notes")
    _ = await click()
    typer.place = at(nil, window: "Terminal")
    run = await click()
    check("a yes for one window is not a yes for another",
          typedNow().isEmpty && run.banner?.title == L("enter.ask.title", "Terminal"))

    start()
    typer.allowed = false
    run = await click()
    let promptsAfterOne = typer.prompts
    let second = await click()
    check("without the Accessibility permission the code is copied and macOS asks once, not every time",
          typedNow().isEmpty && run.copied == "004219" && run.banner?.body == L("enter.copied.permission")
          && promptsAfterOne == 1 && typer.prompts == 1 && second.copied == "004219")

    start()
    typer.place = nil
    let noField = await click()
    start()
    let noApp = await click(front: nil)
    check("no text field, or no other app in front: the code is copied and the banner says to paste",
          [noField, noApp].allSatisfy { $0.copied == "004219" && $0.banner?.body == L("enter.copied.paste") }
          && typedNow().isEmpty)

    var endings: [(EnterTyped, String, Bool)] = []
    endings.append((.stopped(clear: true), L("enter.copied.clear"), true))
    endings.append((.stopped(clear: false), L("enter.copied.paste"), true))
    endings.append((.unsure, L("enter.check.body"), false))
    endings.append((.otherPlace, L("enter.changed.body"), false))
    var ended = true
    for (answer, body, copies) in endings {
        start()
        typer.answer = answer
        let run = await click()
        ended = ended && run.banner?.body == body && (run.copied == "004219") == copies
    }
    check("a typing that stops says what to do, and copies only when it stayed on the page", ended)

    start(status: 404)
    run = await click()
    check("while the server does not offer Enter nothing is typed and the code is copied",
          run.banner?.body == L("enter.copied.paste") && run.copied == "004219")

    start()
    SessionStubProtocol.set(codePath, .init(status: 404))
    typedBefore = typer.typed.count
    run = await click()
    check("a code that is gone is said so, and nothing is typed",
          run.failure == L("verification.banner.unavailable") && typedNow().isEmpty && run.copied == nil)

    let every: [EnterOutcome] = [
        .entered("a.com"), .checkIt, .pageChanged, .ask("a.com"), .refused(page: "a.com", sender: "b.com"),
        .copied(.paste), .copied(.clearFirst), .copied(.permission),
    ]
    check("no banner holds a digit of the code", every.allSatisfy {
        let banner = $0.banner(emailID: emailID)
        return !(banner.title + banner.body).contains { $0.isNumber } && banner.userInfo.isEmpty
    })

    // MARK: the button

    let alert = VerificationAlert(id: emailID, expiresAt: "2026-12-05T12:00:00.000Z")
    let category = BannerActions.categories().first { $0.identifier == BannerCategory.verificationEnter.rawValue }
    check("Enter comes before Copy code, runs in the background and needs an unlocked Mac",
          alert.banner(enter: true).category == .verificationEnter && alert.banner().category == .verification
          && category?.actions.map(\.identifier)
              == [BannerAction.enterVerificationCode, .copyVerificationCode].map(\.rawValue)
          && category?.actions.allSatisfy { $0.options == [.authenticationRequired] } == true)
    check("the Enter action requires a verification identifier",
          PushNotifier.responseAction(
            identifier: alert.banner().identifier, actionIdentifier: BannerAction.enterVerificationCode.rawValue,
            info: [:], isKnownItem: { _ in false }) == .enterVerificationCode(emailID: emailID)
          && PushNotifier.responseAction(
            identifier: "klorn-push-x", actionIdentifier: BannerAction.enterVerificationCode.rawValue,
            info: [:], isKnownItem: { _ in false }) == .tap(.openApp))
    let keys = ["enter.action", "enter.banner.body", "enter.thisWindow", "enter.entered.title", "enter.check.title",
                "enter.check.body", "enter.not.title", "enter.changed.body", "enter.other.body", "enter.ask.title",
                "enter.ask.body", "enter.copied.title", "enter.copied.paste", "enter.copied.clear",
                "enter.copied.permission"]
    check("the Enter strings exist in every locale", L10n.shipped.allSatisfy { locale in
        let file = sourceDir.appendingPathComponent("Resources/\(locale).lproj/Localizable.strings")
        let strings = (try? String(contentsOf: file, encoding: .utf8)) ?? ""
        return keys.allSatisfy { strings.contains("\"\($0)\" = ") }
    })
    return results
}
