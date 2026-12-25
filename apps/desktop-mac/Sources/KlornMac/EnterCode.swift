import ApplicationServices
import Foundation
import os

// MARK: - "Enter" on a sign-in code banner (the server's CODE_ENTER)

// One click types the code into the field the cursor is in, without the
// clipboard. A background banner button leaves the app in front where it is,
// so that app is the target. Its page's address is compared here, on this
// Mac, and is sent nowhere:
//
// - its host EQUALS one the server named, over https: type;
// - another host under the sender's domain, http, a native app, or a sender
//   that proves no site: ask once; the next click agrees to that place only;
// - any other site, or a browser page whose address cannot be read: nothing is
//   typed or copied, and the banner says why.
//
// The code is copied by itself only when the typing stopped on a page that had
// passed. Without the Accessibility permission, a text field or the server's
// yes, the banner only offers Copy code. The server is asked again on every
// click, so closing CODE_ENTER also stops the banners already shown.
// No banner and no log holds the code. EnterTyping.swift does the typing.

/// `GET …/desktop-verification-codes/:id/enter` (contract CodeEnterResponse).
/// `app=mac`: the server opens Enter for each app on its own.
struct EnterSites: Decodable, Equatable, Sendable {
    /// The domain the mail provably comes from; nil when it proves none.
    let sender: String?
    /// The exact hosts the code may be typed into without asking.
    let hosts: [String]
}

/// The web page a field is in.
struct EnterPage: Equatable, Sendable {
    /// Lowercase, no trailing dot, in the ASCII form browsers use.
    let host: String
    let secure: Bool

    init?(_ url: URL?) {
        guard let url, let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
              var host = url.host(percentEncoded: true)?.lowercased() else { return nil }
        if host.hasSuffix(".") { host.removeLast() }
        guard !host.isEmpty else { return nil }
        self.host = host
        secure = scheme == "https"
    }
}

/// One window of another app, as Accessibility knows it.
struct EnterWindow: Equatable, @unchecked Sendable {
    /// Immutable and only compared here; read on EnterTyping's own thread.
    let element: AXUIElement
    static func == (a: Self, b: Self) -> Bool { CFEqual(a.element, b.element) }
}

/// Where the code would go: one window of an app, and the page in it.
struct EnterPlace: Equatable, Sendable {
    let pid: pid_t
    /// The app's name as macOS knows it.
    let app: String
    let page: EnterPage?
    /// The app is a browser, but no address could be read for the field.
    var unreadable = false
    /// A plain one-line field. Klorn types into no other kind: not search,
    /// password or multi-line fields.
    var plain = true
    let window: EnterWindow
    /// The window's title; only compared, never shown.
    let title: String

    /// The same window, and the same page in it (its title may change) or, for
    /// an app of its own, the same title.
    func isSame(as other: EnterPlace) -> Bool {
        pid == other.pid && window == other.window && page == other.page
            && unreadable == other.unreadable && (page != nil || title == other.title)
    }

    /// What the banners call it.
    @MainActor var label: String { page?.host ?? (app.isEmpty ? L("enter.thisApp") : app) }
}

enum EnterVerdict: Equatable, Sendable {
    case type, ask, refuse

    /// `agreed`: the place the user was asked about, if they clicked again. Pure.
    static func of(_ place: EnterPlace, sites: EnterSites, agreed: EnterPlace?) -> EnterVerdict {
        guard !place.unreadable else { return .refuse }
        let ask: EnterVerdict = agreed.map(place.isSame(as:)) == true ? .type : .ask
        guard let sender = sites.sender, !sender.isEmpty, let page = place.page else { return ask }
        // Without https the host is not proven.
        if sites.hosts.contains(page.host) { return page.secure ? .type : ask }
        return page.host == sender || page.host.hasSuffix("." + sender) ? ask : .refuse
    }
}

/// How the typing went.
enum EnterTyped: Equatable, Sendable {
    /// The page's own fields show the whole code.
    case all
    /// All were sent, but the fields do not show it: the page moved on, or all
    /// of it stands in one of several fields.
    case unsure
    /// Stopped. `clear`: the field holds something that has to go first.
    case stopped(clear: Bool)
    /// The field belongs to another page by now.
    case otherPlace
    /// The focus moved to another window of the app, or another field of the
    /// page, just as a digit went out: the digit may be there.
    case strayed
    /// The field is gone; nothing was typed.
    case noField
    /// A kind of field Klorn does not type into; nothing was typed.
    case otherKind
}

/// Reading the field in front and typing into it; a seam, so the self-check
/// never touches another app.
protocol CodeTyping: Sendable {
    /// Whether macOS lets Klorn type into other apps (Accessibility).
    func isAllowed() -> Bool
    /// macOS's own prompt for it, which leads to System Settings.
    func askPermission()
    /// Where the focused, editable text field of this app is; nil when there is none.
    func look(at pid: pid_t) async -> EnterPlace?
    /// `going` is asked before every digit; false stops the typing.
    func type(_ code: String, into place: EnterPlace, while going: @escaping @Sendable () -> Bool) async -> EnterTyped
}

/// What an Enter click ended in; each has its banner.
enum EnterOutcome: Equatable, Sendable {
    case entered(String), checkIt, pageChanged, strayed
    /// The user chose another code. `midway`: digits of this one were in.
    case replaced(midway: Bool)
    case ask(String)
    case refused(page: String, sender: String)
    /// A browser page without a readable address.
    case unreadable
    case noField, noPermission
    /// A search, password or multi-line field.
    case otherKind
    /// The server does not offer Enter (any more), or did not answer.
    case closed
    /// The typing stopped: the code is on the clipboard.
    case copied(clearFirst: Bool)

    @MainActor func banner(emailID: String) -> PushBanner {
        let (title, body, category): (String, String, BannerCategory?) = switch self {
        case .entered(let place): (L("enter.entered.title"), place, nil)
        case .checkIt: (L("enter.check.title"), L("enter.check.body"), .verification)
        case .pageChanged: (L("enter.not.title"), L("enter.changed.body"), .verification)
        case .strayed: (L("enter.not.title"), L("enter.strayed.body"), .verification)
        case .replaced(let midway):
            (L("enter.not.title"), L(midway ? "enter.replaced.midway" : "enter.replaced.body"), .verification)
        case .ask(let place): (L("enter.ask.title", place), L("enter.ask.body"), .verificationEnter)
        case .refused(let page, let sender):
            (L("enter.not.title"), L("enter.other.body", page, sender), .verification)
        case .unreadable: (L("enter.not.title"), L("enter.unreadable.body"), .verification)
        case .noField: (L("enter.not.title"), L("enter.noField.body"), .verificationEnter)
        case .noPermission: (L("enter.not.title"), L("enter.permission.body"), .verificationEnter)
        case .otherKind: (L("enter.not.title"), L("enter.otherKind.body"), .verification)
        case .closed: (L("enter.not.title"), L("enter.closed.body"), .verification)
        case .copied(let clearFirst):
            (L("enter.copied.title"), L(clearFirst ? "enter.copied.clear" : "enter.copied.paste"), nil)
        }
        return PushBanner(
            identifier: VerificationAlert.prefix + emailID, title: title, body: body, category: category)
    }
}

/// What Enter remembers between clicks, for this session only.
@MainActor
final class EnterOffers {
    private var asked: [String: EnterPlace] = [:]
    private let defaults: UserDefaults
    private static let promptedKey = "klorn.enter.askedAccessibility"

    init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    /// The newest click: from then on an older one types nothing more. Read
    /// from the typing's own thread too.
    private let newest = OSAllocatedUnfairLock(initialState: 0)
    /// One code is typed at a time.
    var typing = false

    /// The mail of the newest click.
    private(set) var newestMail: String?

    func newClick(_ emailID: String? = nil) -> Int {
        newestMail = emailID
        return newest.withLock { $0 += 1; return $0 }
    }

    /// Whether this click is still the newest, for any thread.
    func isNewest(_ click: Int) -> @Sendable () -> Bool {
        let newest = newest
        return { newest.withLock { $0 == click } }
    }

    func ask(_ emailID: String, about place: EnterPlace) { asked[emailID] = place }
    /// One yes, one use.
    func takeAsked(_ emailID: String) -> EnterPlace? { asked.removeValue(forKey: emailID) }

    /// macOS's Accessibility prompt is raised once; true the first time.
    func shouldPrompt() -> Bool {
        guard !defaults.bool(forKey: Self.promptedKey) else { return false }
        defaults.set(true, forKey: Self.promptedKey)
        return true
    }

    /// Signed out: also stops what is being typed.
    func reset() {
        asked = [:]
        _ = newClick()
    }
}

extension APIClient {
    /// Where this mail's code may be typed. nil: offer Copy code alone (the
    /// default 404 while CODE_ENTER is closed, a gone code, or no answer).
    func codeEnterSites(emailID: String) async -> EnterSites? {
        guard VerificationAlert.id(from: VerificationAlert.prefix + emailID) != nil else { return nil }
        return try? await get(
            VerificationAlert.path + "/" + emailID + VerificationAlert.enterSuffix, timeout: 3, as: EnterSites.self)
    }

    /// Enter refused another site: a count, with no name in it.
    func reportEnterMismatch() async {
        _ = try? await data(VerificationAlert.path + "/enter-mismatch", method: "POST", timeout: 8)
    }
}
