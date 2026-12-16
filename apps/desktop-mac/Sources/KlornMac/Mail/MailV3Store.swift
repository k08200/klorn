import Foundation
import Observation

// Mail v3's own state (MAIL_V3): the row density, the held send the undo
// toast offers back, the Brief's suggested replies, the `?q=` search. Owned
// by AppModel (`model.mailV3`); the network paths are in AppModel+MailV3.

/// A composed mail as it was sent: what Undo puts back in a compose window.
struct ComposeSnapshot: Equatable, Sendable {
    var to = ""
    var subject = ""
    var body = ""
    /// "primary" or a linked account id (the From picker's value).
    var from = "primary"
    /// The Gmail draft the mail was written from, deleted once it is sent.
    var draftGmailId: String?
    var draftInbox: String?

    var isEmpty: Bool {
        [to, subject, body].allSatisfy { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }
}

/// What a held send was, so Undo knows where the words go back to.
enum HeldKind: Equatable, Sendable {
    case compose(ComposeSnapshot)
    case reply(itemId: String, body: String)
}

struct PendingUndo: Equatable, Sendable {
    let outboxId: String
    let deadline: Date
    let kind: HeldKind
    /// The session it was sent in: another account never sees its toast.
    let session: Int
}

/// A cancelled reply, handed back to the reader that shows its mail.
struct RestoredReply: Equatable, Sendable {
    let itemId: String
    let body: String
    let token: Int
}

/// `POST /api/email/:id/suggested-replies` (A8).
struct SuggestedReply: Decodable, Equatable, Sendable, Hashable {
    /// "accept" | "decline" | "info".
    let tone: String
    let text: String
}

struct SuggestedRepliesWire: Decodable, Sendable {
    let replies: [SuggestedReply]
}

enum SuggestionState: Equatable, Sendable {
    case loading
    case ready([SuggestedReply])
    case needsPro
    /// MAIL_V3 closed for this account on the server (404): no chips at all.
    case unavailable
    case failed(String)
}

/// `GET /api/email?q=`: the list envelope plus the operators it ignored.
struct MailV3SearchResponse: Decodable, Sendable {
    let emails: [EmailSearchItem]
    let total: Int
    let searchIgnored: [String]

    enum CodingKeys: String, CodingKey { case emails, total, searchIgnored }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        emails = try c.decode([EmailSearchItem].self, forKey: .emails)
        total = (try? c.decodeIfPresent(Int.self, forKey: .total)) ?? emails.count
        searchIgnored = (try? c.decodeIfPresent([String].self, forKey: .searchIgnored)) ?? []
    }
}

@MainActor
@Observable
final class MailV3Store {
    @ObservationIgnored let api: APIClient

    var density: MailV3Rules.Density = .compact {
        didSet { UserDefaults.standard.set(density.rawValue, forKey: MailV3Rules.densityKey) }
    }
    /// The Brief folded away (remembered, §7.3).
    var briefCollapsed = false {
        didSet { UserDefaults.standard.set(briefCollapsed, forKey: Self.briefCollapsedKey) }
    }
    /// The account the last new mail was sent from.
    var lastFrom: String? {
        didSet { UserDefaults.standard.set(lastFrom, forKey: Self.lastFromKey) }
    }

    /// Mail opened once this run on its first non-empty lane (MD-1).
    @ObservationIgnored var enteredMail = false
    /// The session the state below belongs to (`AppModel.syncMailV3Session`).
    @ObservationIgnored var session = 0

    private(set) var pendingUndo: PendingUndo?
    /// One line under the toast's place: "Sending stopped", "Already sent".
    var notice: String?
    var restoredReply: RestoredReply?
    /// Why the reader's last v3 reply did not go.
    var replyError: String?
    var suggestions: [String: SuggestionState] = [:]

    var searchResults: [EmailSearchItem]?
    var searchTotal = 0
    var searchIgnored: [String] = []
    var isSearching = false
    var searchError: String?

    /// Wired by the compose window controller: open a compose window on a
    /// snapshot (Undo send, a restored draft).
    @ObservationIgnored var openDraftWindow: ((ComposeSnapshot) -> Void)?
    @ObservationIgnored private var undoExpiry: Task<Void, Never>?
    @ObservationIgnored private var noticeExpiry: Task<Void, Never>?

    static let briefCollapsedKey = "klorn.mail.briefCollapsed"
    static let lastFromKey = "klorn.mail.lastFrom"

    init(api: APIClient) {
        self.api = api
        let defaults = UserDefaults.standard
        density = MailV3Rules.density(stored: defaults.string(forKey: MailV3Rules.densityKey))
        briefCollapsed = defaults.bool(forKey: Self.briefCollapsedKey)
        lastFrom = defaults.string(forKey: Self.lastFromKey)
    }

    /// Show the toast for a held send until its window closes.
    func beginUndo(_ pending: PendingUndo) {
        pendingUndo = pending
        notice = nil
        undoExpiry?.cancel()
        let id = pending.outboxId
        let wait = max(0, pending.deadline.timeIntervalSinceNow)
        undoExpiry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            guard !Task.isCancelled, let self, self.pendingUndo?.outboxId == id else { return }
            self.pendingUndo = nil
        }
    }

    /// The toast's held send, taken once (Undo, or its window closed).
    func takePendingUndo() -> PendingUndo? {
        defer { pendingUndo = nil }
        undoExpiry?.cancel()
        return pendingUndo
    }

    func dropPendingUndo() {
        undoExpiry?.cancel()
        pendingUndo = nil
    }

    func showNotice(_ text: String, seconds: Double = 4) {
        notice = text
        noticeExpiry?.cancel()
        noticeExpiry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled, let self, self.notice == text else { return }
            self.notice = nil
        }
    }

    func clearSearch() {
        searchResults = nil
        searchTotal = 0
        searchIgnored = []
        searchError = nil
    }

    /// A new account starts with none of the last one's mail state.
    func reset() {
        dropPendingUndo()
        notice = nil
        restoredReply = nil
        replyError = nil
        suggestions = [:]
        clearSearch()
        isSearching = false
        enteredMail = false
    }
}
