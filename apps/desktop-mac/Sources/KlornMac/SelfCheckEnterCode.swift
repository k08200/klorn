import AppKit
import ApplicationServices
import Foundation

// Self-check for "Enter" on a sign-in code banner (EnterCode.swift), run by
// `KlornMac --self-check`. Nothing here types into another app: the typing sits
// behind a fake. Real browsers are scripts/enter-live-check.sh.

/// Answers as told and records what it was asked to type.
final class FakeCodeTyper: CodeTyping, @unchecked Sendable {
    var allowed = true
    var place: EnterPlace?
    var answer: EnterTyped = .all
    /// The answer once a newer click has ended the typing.
    var whenEnded: EnterTyped = .stopped(clear: true)
    private(set) var typed: [String] = []
    private(set) var prompts = 0
    /// Runs while a code is being typed, which then takes a while.
    var during: (@MainActor @Sendable () async -> Void)?
    private var active = 0
    private(set) var mostAtOnce = 0

    func isAllowed() -> Bool { allowed }
    func askPermission() { prompts += 1 }
    func look(at pid: pid_t) async -> EnterPlace? { place }
    func type(_ code: String, into place: EnterPlace, while going: @escaping @Sendable () -> Bool) async -> EnterTyped {
        typed.append(code)
        active += 1
        mostAtOnce = max(mostAtOnce, active)
        if let during {
            self.during = nil
            await during()
        }
        active -= 1
        return going() ? answer : whenEnded
    }
}

@MainActor private final class SecondClick { var task: Task<Void, Never>? }

@MainActor
func enterCodeSelfChecks(sourceDir: URL) async -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ cond: Bool) { results.append((name, cond)) }
    func at(_ address: String?, window: String = "w") -> EnterPlace {
        // Any two different elements do for two windows.
        let number = pid_t(1000 + window.unicodeScalars.reduce(0) { $0 + Int($1.value) })
        return EnterPlace(
            pid: 7, app: "Notes", page: EnterPage(address.flatMap(URL.init(string:))),
            window: EnterWindow(element: AXUIElementCreateApplication(number)), title: window)
    }

    // MARK: which page

    let shop = EnterSites(sender: "shop.test", hosts: ["shop.test", "www.shop.test", "login.shop.test"])
    let nobody = EnterSites(sender: nil, hosts: [])
    func say(_ address: String?, _ sites: EnterSites? = nil, agreed: EnterPlace? = nil) -> EnterVerdict {
        EnterVerdict.of(at(address), sites: sites ?? shop, agreed: agreed)
    }
    check("the Enter action types by itself only on an equal host over https",
          ["https://shop.test/", "https://www.shop.test/x", "https://Login.Shop.Test.:443/v3?x=1"]
              .allSatisfy { say($0) == .type })
    check("another host under the sender's domain, http, a file or a native app is asked about",
          ["https://a.b.pages.shop.test/", "https://pages.shop.test/view/login.shop.test",
           "https://x.login.shop.test/", "http://login.shop.test/", "file:///x.html", nil]
              .allSatisfy { say($0) == .ask })
    check("any other site is refused, whatever its name looks like, even after a yes",
          ["https://shop.test.other.test/", "https://notshop.test/", "https://127.0.0.1/", "http://other.test/",
           "https://login.shop.test@other.test/"]
              .allSatisfy { say($0) == .refuse && say($0, agreed: at($0)) == .refuse })
    check("a sender that proves no site is asked about, and the yes is for that place only",
          say("https://shop.example/", nobody) == .ask
          && say("https://shop.example/b", nobody, agreed: at("https://shop.example/a")) == .type
          && say("https://shop.example/", nobody, agreed: at("https://shop.example/", window: "z")) == .ask
          && say("https://shop.example/", nobody, agreed: at("http://shop.example/")) == .ask
          && say("https://other.example/", nobody, agreed: at("https://shop.example/")) == .ask
          && EnterVerdict.of(at(nil, window: "Notes"), sites: nobody, agreed: at(nil, window: "Notes")) == .type
          && EnterVerdict.of(at(nil, window: "Notes"), sites: nobody, agreed: at(nil, window: "Mail")) == .ask)
    check("a browser page without a readable address is refused, even after a yes", {
        var hidden = at(nil)
        hidden.unreadable = true
        return [shop, nobody].allSatisfy { EnterVerdict.of(hidden, sites: $0, agreed: hidden) == .refuse }
    }())
    check("a banner names the app, never the title a page chose",
          at(nil, window: "shop.test").label == "Notes" && at("https://a.example/").label == "a.example")
    check("a field shows the digits in any grouping, never more or other digits",
          enterFieldShows("481-592", digits: "481592") && enterFieldShows("4 8 1", digits: "481")
          && !["", "48159", "4815922", "a481592", "481592ㅂ", "048159"]
              .contains { enterFieldShows($0, digits: "481592") })
    check("a number field shows the digits without their first zeros, never other digits",
          enterNumberShows("48", digits: "048") && enterNumberShows("0", digits: "00")
          && enterNumberShows("480", digits: "480")
          && ![("", "0"), ("4", "048"), ("0", "04"), ("48", "480"), ("48.5", "485"), ("0", "")]
              .contains { enterNumberShows($0.0, digits: $0.1) })

    let otherKinds: [(String?, String?, Bool)] = [
        (kAXTextAreaRole, nil, true), (kAXTextFieldRole, kAXSecureTextFieldSubrole, true),
        (kAXTextFieldRole, kAXSearchFieldSubrole, true), (kAXTextFieldRole, nil, false), (nil, nil, true),
    ]
    check("only plain one-line fields are typed into, and only when macOS says what they are",
          [kAXTextFieldRole, kAXComboBoxRole, kAXIncrementorRole]
              .allSatisfy { enterFieldIsPlain(role: $0, subrole: nil, subroleKnown: true) }
          && !otherKinds.contains { enterFieldIsPlain(role: $0.0, subrole: $0.1, subroleKnown: $0.2) })
    let box = CGRect(x: 10, y: 50, width: 40, height: 40)
    let row: [CGRect] = (0..<6).map { box.offsetBy(dx: CGFloat($0) * 48, dy: 0) }
    let below: [CGRect] = (0..<6).map { box.offsetBy(dx: 0, dy: CGFloat($0) * 48) }
    let wider: [CGRect] = [box] + row.dropFirst().map { $0.insetBy(dx: -30, dy: 0) }
    let otherFields: [[CGRect]] = [Array(row.prefix(5)), below, wider]
    check("a field beside enough others of its size is a box for one digit",
          enterFieldIsBox(box, among: row, digits: 6)
          && !otherFields.contains { enterFieldIsBox(box, among: $0, digits: 6) })
    check("the field's own word counts only when the app names no focus, and only from its focused window",
          enterFieldHasFocus(.this, window: nil, field: nil)
          && enterFieldHasFocus(.none, window: true, field: true)
          && !enterFieldHasFocus(.other, window: true, field: true)
          && !enterFieldHasFocus(.unknown, window: true, field: true)
          && !enterFieldHasFocus(.none, window: nil, field: true)
          && !enterFieldHasFocus(.none, window: true, field: nil)
          && !enterFieldHasFocus(.none, window: true, field: false))
    // Another window has the focus from the third digit on.
    let windows = [true, true, false, false, false, false]
    let typedUntil = windows.prefix { enterFieldHasFocus(.none, window: $0, field: true) }.count
    check("a digit its field does not show may be in another field or window, whatever that one shows", {
        let moved = [(true, false), (false, true), (true, true)]
        return moved.allSatisfy { window, field in
            [true, false].allSatisfy {
                enterDigitNotShown(otherWindow: window, otherField: field, last: $0) == .strayed
            }
        }
            && enterDigitNotShown(otherWindow: false, otherField: false, last: false) == .stopped(clear: true)
            && enterDigitNotShown(otherWindow: false, otherField: false, last: true) == .unsure
    }())
    check("a focused window that changes between two digits ends the typing", typedUntil == 2)
    // A window (0) with a page (1) that holds two fields (2, 3) and a frame (4) with a third (5).
    func onlyFocused(_ focused: [Bool?], around: (role: String?, editable: Bool) = (kAXGroupRole, false)) -> Int? {
        let holder = enterIsHolder(role: around.role, editable: around.editable)
        let parents: [Int?] = [nil, 0, 1, 1, 1, 4]
        return enterOnlyFocused(zip(parents, focused).map { (parent: $0, focused: $1, holder: holder) })
    }
    check("the one element that says it has the focus is taken, also when only what is around it says so too",
          onlyFocused([false, false, true, false, false, false]) == 2
          && onlyFocused([true, true, false, true, false, false]) == 3
          && onlyFocused([false, true, false, false, true, true]) == 5)
    let inFrame: [Bool?] = [false, false, false, false, true, true]
    let textAround: [(String?, Bool)] = [
        (kAXTextAreaRole, true), (kAXComboBoxRole, true), (kAXTextFieldRole, true), (kAXGroupRole, true),
        (kAXComboBoxRole, false), ("AXSomethingNew", false), (nil, false),
    ]
    check("a field inside an editable area, a combo box or an unknown kind that also says so is not taken",
          ["AXWebArea", kAXGroupRole, kAXScrollAreaRole, kAXWindowRole]
              .allSatisfy { onlyFocused(inFrame, around: ($0, false)) == 5 }
          && !textAround.contains { onlyFocused(inFrame, around: ($0.0, $0.1)) != nil })
    check("with none, a second one anywhere or one that did not answer, no field is taken",
          onlyFocused([false, false, false, false, false, false]) == nil
          && onlyFocused([false, true, true, true, false, false]) == nil
          && onlyFocused([false, true, true, false, true, true]) == nil
          && onlyFocused([false, true, true, nil, false, false]) == nil)
    check("a keyboard that may keep or change a digit is not typed through",
          enterKeyboardFits(isLayout: true, isASCII: false, language: "ru")
          && enterKeyboardFits(isLayout: false, isASCII: true, language: "ja")
          && enterKeyboardFits(isLayout: false, isASCII: false, language: "ko")
          && !["ja", "zh-Hans", "zh-Hant", "vi", nil]
              .contains { enterKeyboardFits(isLayout: false, isASCII: false, language: $0) })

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

    struct Run { let banner: PushBanner?; let copied: String? }
    let typer = FakeCodeTyper()
    var model: AppModel!
    var posted: FakePushNotifier!
    func start(sites: String = #"{"sender":"github.com","hosts":["github.com","www.github.com"]}"#, status: Int = 200,
               hold: Set<String> = []) {
        let base = SessionStubProtocol.reset([
            codePath: .init(body: #"{"code":"004219"}"#), sitesPath: .init(status: status, body: sites),
        ], hold: hold).replacingOccurrences(of: "http://", with: "https://")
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
        typer.whenEnded = .stopped(clear: true)
        typer.place = at("https://github.com/sessions/verified-device")
        pasteboard.clearContents()
    }
    func click(front: pid_t? = 7) async -> Run {
        await model.enterVerificationCode(emailID: emailID, front: front, to: pasteboard)
        return Run(banner: posted.posted.last, copied: pasteboard.string(forType: .string))
    }
    var typedBefore = 0
    func typedNow() -> [String] {
        defer { typedBefore = typer.typed.count }
        return Array(typer.typed.dropFirst(typedBefore))
    }

    start()
    var run = await click()
    check("on the sender's own host the code is typed at once, not copied, and the banner says where",
          typedNow() == ["004219"] && run.copied == nil
          && run.banner?.title == L("enter.entered.title") && run.banner?.body == "github.com"
          && run.banner?.category == nil)

    start()
    typer.place = at("https://other.example/login")
    run = await click()
    let calls = SessionStubProtocol.calls
    check("on another site nothing is typed, copied or even fetched; both names and Copy code are offered",
          typedNow().isEmpty && run.copied == nil && SessionStubProtocol.calls(codePath).isEmpty
          && run.banner?.body == L("enter.other.body", "other.example", "github.com")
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
    typer.place = at(nil, window: "Other")
    run = await click()
    check("a yes for one window is not a yes for another",
          typedNow().isEmpty && run.banner?.title == L("enter.ask.title", "Notes"))

    start()
    typer.allowed = false
    run = await click()
    let promptsAfterOne = typer.prompts
    let second = await click()
    check("without the Accessibility permission nothing is fetched or copied, and macOS asks once",
          typedNow().isEmpty && run.copied == nil && second.copied == nil
          && SessionStubProtocol.calls(codePath).isEmpty && run.banner?.body == L("enter.permission.body")
          && promptsAfterOne == 1 && typer.prompts == 1)

    start()
    typer.place = nil
    let noField = await click()
    start()
    let noApp = await click(front: nil)
    check("no text field, or no other app in front: nothing is copied by itself, Enter and Copy code are offered",
          [noField, noApp].allSatisfy {
              $0.copied == nil && $0.banner?.body == L("enter.noField.body")
                  && $0.banner?.category == .verificationEnter
          } && typedNow().isEmpty)

    start()
    var hidden = at(nil)
    hidden.unreadable = true
    typer.place = hidden
    run = await click()
    check("on an unreadable browser page nothing is typed, copied or counted",
          typedNow().isEmpty && run.copied == nil && run.banner?.body == L("enter.unreadable.body")
          && SessionStubProtocol.calls(mismatchPath).isEmpty)

    start()
    typer.place?.plain = false
    run = await click()
    check("in another kind of field nothing is typed, copied or fetched, and Copy code is offered",
          typedNow().isEmpty && run.copied == nil && SessionStubProtocol.calls(codePath).isEmpty
          && run.banner?.body == L("enter.otherKind.body") && run.banner?.category == .verification)

    // Two banners. The second mail's code is another one.
    let otherID = "0b7c6a55-1f3e-4a52-9d0e-2f5c8d1a7b63"
    let otherSites = "GET " + VerificationAlert.path + "/" + otherID + "/enter"
    let otherCode = "POST " + VerificationAlert.path + "/" + otherID
    func addOther() {
        SessionStubProtocol.set(otherSites, .init(body: #"{"sender":"github.com","hosts":["github.com"]}"#))
        SessionStubProtocol.set(otherCode, .init(body: #"{"code":"7310"}"#))
    }
    start(hold: [codePath])
    addOther()
    typedBefore = typer.typed.count
    let clicked = model!
    let older = Task { await clicked.enterVerificationCode(emailID: emailID, front: 7, to: pasteboard) }
    for _ in 0..<200 where SessionStubProtocol.parked(codePath) == 0 { try? await Task.sleep(for: .milliseconds(10)) }
    let waited = SessionStubProtocol.parked(codePath) == 1
    await model.enterVerificationCode(emailID: otherID, front: 7, to: pasteboard)
    SessionStubProtocol.release(codePath)
    await older.value
    /// The banners posted for each of the two mails.
    func banners(_ id: String) -> [PushBanner] {
        posted.posted.filter { $0.identifier == VerificationAlert.prefix + id }
    }
    check("a click still waiting for an answer types nothing once another banner was clicked, and says so",
          waited && typedNow() == ["7310"] && banners(emailID).map(\.body) == [L("enter.replaced.body")]
          && banners(emailID).last?.category == .verification
          && banners(otherID).map(\.title) == [L("enter.entered.title")])

    /// Clicks this mail's banner while the first one's code is being typed.
    func clickMidway(_ id: String) async {
        addOther()
        typedBefore = typer.typed.count
        let busy = model!
        let newer = SecondClick()
        let request = id == otherID ? otherCode : codePath
        let calls = SessionStubProtocol.calls(request).count + (id == otherID ? 1 : 2)
        typer.during = {
            newer.task = Task { await busy.enterVerificationCode(emailID: id, front: 7, to: pasteboard) }
            for _ in 0..<200 where SessionStubProtocol.calls(request).count < calls {
                try? await Task.sleep(for: .milliseconds(10))
            }
            try? await Task.sleep(for: .milliseconds(200))
        }
        _ = await click()
        await newer.task?.value
    }
    start()
    await clickMidway(otherID)
    check("a click made while a code is typed stops that one, which says so, then types its own",
          typedNow() == ["004219", "7310"] && typer.mostAtOnce == 1
          && pasteboard.string(forType: .string) == nil
          && banners(emailID).map(\.body) == [L("enter.replaced.midway")]
          && banners(emailID).last?.category == .verification
          && banners(otherID).map(\.title) == [L("enter.entered.title")])
    var told = true
    let whenEnded: [(EnterTyped, String)] = [
        (.strayed, "enter.strayed.body"), (.unsure, "enter.check.body"), (.otherPlace, "enter.changed.body"),
        (.stopped(clear: false), "enter.replaced.body"),
    ]
    for (answer, body) in whenEnded {
        start()
        typer.whenEnded = answer
        await clickMidway(otherID)
        told = told && typedNow().count == 2 && banners(emailID).map(\.body) == [L(body)]
            && banners(emailID).last?.category == .verification
    }
    check("a code ended by another click keeps its own result, a stray digit too, and offers Copy code", told)
    start()
    await clickMidway(emailID)
    check("a second click on the same banner leaves one result, its own",
          typedNow() == ["004219", "004219"] && banners(emailID).map(\.title) == [L("enter.entered.title")])
    let offers = EnterOffers(defaults: defaults)
    let one = offers.isNewest(offers.newClick())
    let before = one()
    let two = offers.isNewest(offers.newClick())
    check("only the newest click may go on", before && !one() && two())
    check("the app names itself when it asks to enter a code",
          VerificationAlert.listSuffix == "?app=mac" && VerificationAlert.enterSuffix == "/enter?app=mac"
          && VerificationAlert.codeToEnterSuffix == "?for=enter&app=mac")

    var endings: [(EnterTyped, String, Bool)] = []
    endings.append((.stopped(clear: true), L("enter.copied.clear"), true))
    endings.append((.stopped(clear: false), L("enter.copied.paste"), true))
    endings.append((.unsure, L("enter.check.body"), false))
    endings.append((.otherPlace, L("enter.changed.body"), false))
    endings.append((.strayed, L("enter.strayed.body"), false))
    endings.append((.noField, L("enter.noField.body"), false))
    endings.append((.otherKind, L("enter.otherKind.body"), false))
    var ended = true
    for (answer, body, copies) in endings {
        start()
        typer.answer = answer
        let run = await click()
        ended = ended && run.banner?.body == body && (run.copied == "004219") == copies
            && (copies || run.banner?.category != nil)
    }
    check("a typing that stops says what to do, and either copies or offers to", ended)

    let typedBeforeClosed = typer.typed.count
    start(status: 404)
    run = await click()
    check("once the server closes Enter, a banner already shown types and copies nothing by itself",
          typer.typed.count == typedBeforeClosed && run.copied == nil && run.banner?.category == .verification
          && run.banner?.body == L("enter.closed.body")
          && SessionStubProtocol.calls(codePath).isEmpty)

    var silent = true
    for reply in [SessionStubProtocol.Reply(status: 500), .init(cancelled: true), .init(body: "not json")] {
        start()
        SessionStubProtocol.set(sitesPath, reply)
        let before = typer.typed.count
        let run = await click()
        silent = silent && typer.typed.count == before && run.copied == nil
            && run.banner?.category == .verification && SessionStubProtocol.calls(codePath).isEmpty
    }
    start()
    typedBefore = typer.typed.count
    _ = await click()
    check("without a proper answer from the server Enter types, copies and fetches nothing; with one it types",
          silent && typedNow() == ["004219"])

    var offered = true
    for reply in [SessionStubProtocol.Reply(status: 404), .init(status: 500), .init(cancelled: true), .init(body: "{}")] {
        start()
        SessionStubProtocol.set(codePath, reply)
        typedBefore = typer.typed.count
        run = await click()
        offered = offered && typedNow().isEmpty && run.copied == nil
            && run.banner?.body == L("enter.closed.body") && run.banner?.category == .verification
    }
    check("a code that cannot be fetched is not typed, and Copy code is offered", offered)

    let every: [EnterOutcome] = [
        .entered("a.com"), .checkIt, .pageChanged, .ask("a.com"), .refused(page: "a.com", sender: "b.com"),
        .unreadable, .noField, .noPermission, .otherKind, .closed, .copied(clearFirst: false), .copied(clearFirst: true),
        .strayed, .replaced(midway: false), .replaced(midway: true),
    ]
    check("no banner holds a digit of the code", every.allSatisfy {
        let banner = $0.banner(emailID: emailID)
        return !(banner.title + banner.body).contains { $0.isNumber } && banner.userInfo.isEmpty
    })

    // The list of codes: each mail with what its mark says, or without one.
    let soon = ISO8601DateFormatter()
    soon.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let expires = soon.string(from: Date().addingTimeInterval(300))
    let marks = [",\"enter\":true", "", ",\"enter\":false", ",\"enter\":\"true\"", ",\"enter\":null"]
    let items = marks.enumerated().map { n, mark in
        "{\"id\":\"0b7c6a55-1f3e-4a52-9d0e-2f5c8d1a7b6\(n)\",\"expiresAt\":\"\(expires)\"\(mark)}"
    }
    start()
    let notified = model.settings.notificationsEnabled
    model.settings.notificationsEnabled = true
    SessionStubProtocol.set("GET " + VerificationAlert.path, .init(body: "{\"items\":[\(items.joined(separator: ","))]}"))
    await model.refreshVerificationAlerts()
    await model.refreshVerificationAlerts()
    model.settings.notificationsEnabled = notified
    check("only a code marked true gets Enter; any other mark or none leaves Copy code alone",
          posted.posted.map(\.category)
              == [.verificationEnter, .verification, .verification, .verification, .verification])
    check("each code is posted once, and only the list is asked",
          Set(posted.posted.map(\.identifier)).count == marks.count && posted.posted.count == marks.count
          && SessionStubProtocol.calls.map { "\($0.method) \($0.path)" }.filter { $0.contains(VerificationAlert.path) }
              == Array(repeating: "GET " + VerificationAlert.path, count: 2))

    // MARK: the button

    let alert = VerificationAlert(id: emailID, expiresAt: "2026-12-05T12:00:00.000Z")
    let category = BannerActions.categories().first { $0.identifier == BannerCategory.verificationEnter.rawValue }
    check("the Enter button comes before Copy code, runs in the background and needs an unlocked Mac",
          VerificationAlert(id: emailID, expiresAt: alert.expiresAt, enter: true).banner().category == .verificationEnter
          && alert.banner().category == .verification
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
    let keys = ["enter.action", "enter.banner.body", "enter.thisApp", "enter.entered.title", "enter.check.title",
                "enter.check.body", "enter.not.title", "enter.changed.body", "enter.other.body", "enter.ask.title",
                "enter.ask.body", "enter.copied.title", "enter.copied.paste", "enter.copied.clear",
                "enter.permission.body", "enter.noField.body", "enter.otherKind.body", "enter.closed.body",
                "enter.unreadable.body", "enter.strayed.body", "enter.replaced.body",
                "enter.replaced.midway"]
    check("the Enter strings exist in every locale", L10n.shipped.allSatisfy { locale in
        let file = sourceDir.appendingPathComponent("Resources/\(locale).lproj/Localizable.strings")
        let strings = (try? String(contentsOf: file, encoding: .utf8)) ?? ""
        return keys.allSatisfy { strings.contains("\"\($0)\" = ") }
    })
    return results
}
