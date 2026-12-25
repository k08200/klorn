import Foundation

// MARK: - "Enter" on a sign-in code banner (the server's CODE_ENTER)

// One click types the code into the field the cursor is in, without the
// clipboard. A background banner button leaves the app in front where it is,
// so that app is the target. Its page's address is compared here, on this
// Mac, and is sent nowhere:
//
// - its host EQUALS one the server named, over https: type;
// - another host under the sender's domain, http, a native app, or a sender
//   that proves no site: ask once; the next click agrees to that place only.
//   Strangers publish pages under many companies' domains (sites.google.com),
//   so "ends with" is never enough;
// - any other site: nothing is typed or copied, and the banner names both.
//
// Without the Accessibility permission, a text field, or when the typing
// stops, the code is copied as Copy code does and the banner says to paste it.
// No banner and no log holds the code. EnterTyping.swift does the typing.

/// `GET …/desktop-verification-codes/:id/enter` (contract CodeEnterResponse).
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

/// Where the code would go: the app, and its page or else its window.
struct EnterPlace: Equatable, Sendable {
    let pid: pid_t
    let page: EnterPage?
    let window: String

    /// A page is known by its host (titles change); anything else by its title.
    func isSame(as other: EnterPlace) -> Bool {
        pid == other.pid && page == other.page && (page != nil || window == other.window)
    }

    /// What the banners call it.
    @MainActor var label: String {
        if let page { return page.host }
        let title = window.components(separatedBy: .controlCharacters).joined(separator: " ")
            .trimmingCharacters(in: .whitespaces)
        return title.isEmpty ? L("enter.thisWindow") : String(title.prefix(60))
    }
}

enum EnterVerdict: Equatable, Sendable {
    case type, ask, refuse

    /// `agreed`: the place the user was asked about, if they clicked again. Pure.
    static func of(_ place: EnterPlace, sites: EnterSites, agreed: EnterPlace?) -> EnterVerdict {
        let ask: EnterVerdict = agreed.map(place.isSame(as:)) == true ? .type : .ask
        guard let sender = sites.sender, !sender.isEmpty, let page = place.page else { return ask }
        // Without https anyone on the network can be this page.
        if sites.hosts.contains(page.host) { return page.secure ? .type : ask }
        return page.host == sender || page.host.hasSuffix("." + sender) ? ask : .refuse
    }
}

/// How the typing went.
enum EnterTyped: Equatable, Sendable {
    /// Every digit was read back from the field.
    case all
    /// All were sent, but the last could not be read back: the page moved on.
    case unsure
    /// Stopped. `clear`: the field holds something that has to go first.
    case stopped(clear: Bool)
    /// The field belongs to another page by now.
    case otherPlace
}

/// Reading the field in front and typing into it; a seam, so the self-check
/// never touches another app.
protocol CodeTyping: Sendable {
    /// Whether macOS lets Klorn type into other apps (Accessibility).
    func isAllowed() -> Bool
    /// macOS's own prompt for it, which leads to System Settings.
    func askPermission()
    /// Where the focused text field of this app is; nil when there is none.
    func look(at pid: pid_t) async -> EnterPlace?
    func type(_ code: String, into place: EnterPlace) async -> EnterTyped
}

/// What an Enter click ended in; each has its banner.
enum EnterOutcome: Equatable, Sendable {
    enum Copied: Equatable, Sendable { case paste, clearFirst, permission }
    case entered(String), checkIt, pageChanged
    case ask(String)
    case refused(page: String, sender: String)
    case copied(Copied)

    @MainActor func banner(emailID: String) -> PushBanner {
        let (title, body, category): (String, String, BannerCategory?) = switch self {
        case .entered(let place): (L("enter.entered.title"), place, nil)
        case .checkIt: (L("enter.check.title"), L("enter.check.body"), nil)
        case .pageChanged: (L("enter.not.title"), L("enter.changed.body"), .verification)
        case .ask(let place): (L("enter.ask.title", place), L("enter.ask.body"), .verificationEnter)
        case .refused(let page, let sender):
            (L("enter.not.title"), L("enter.other.body", page, sender), .verification)
        case .copied(.paste): (L("enter.copied.title"), L("enter.copied.paste"), nil)
        case .copied(.clearFirst): (L("enter.copied.title"), L("enter.copied.clear"), nil)
        case .copied(.permission): (L("enter.copied.title"), L("enter.copied.permission"), nil)
        }
        return PushBanner(
            identifier: VerificationAlert.prefix + emailID, title: title, body: body, category: category)
    }
}

/// What Enter remembers between clicks, for this session only.
@MainActor
final class EnterOffers {
    private var sites: [String: EnterSites] = [:]
    private var asked: [String: EnterPlace] = [:]
    private let defaults: UserDefaults
    private static let promptedKey = "klorn.enter.askedAccessibility"

    init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    func offer(_ emailID: String, _ answer: EnterSites) { sites[emailID] = answer }
    func sites(for emailID: String) -> EnterSites? { sites[emailID] }
    func ask(_ emailID: String, about place: EnterPlace) { asked[emailID] = place }
    /// One yes, one use.
    func takeAsked(_ emailID: String) -> EnterPlace? { asked.removeValue(forKey: emailID) }

    /// macOS's Accessibility prompt is raised once; true the first time.
    func shouldPrompt() -> Bool {
        guard !defaults.bool(forKey: Self.promptedKey) else { return false }
        defaults.set(true, forKey: Self.promptedKey)
        return true
    }

    func reset() {
        sites = [:]
        asked = [:]
    }
}

extension APIClient {
    /// Where this mail's code may be typed. nil: offer Copy code alone (the
    /// default 404 while CODE_ENTER is closed, a gone code, or no answer).
    func codeEnterSites(emailID: String) async -> EnterSites? {
        guard VerificationAlert.id(from: VerificationAlert.prefix + emailID) != nil else { return nil }
        return try? await get(
            VerificationAlert.path + "/" + emailID + "/enter", timeout: 3, as: EnterSites.self)
    }

    /// Enter refused another site: a count, with no name in it.
    func reportEnterMismatch() async {
        _ = try? await data(VerificationAlert.path + "/enter-mismatch", method: "POST", timeout: 8)
    }
}
