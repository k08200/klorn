import Foundation

// W3-mac-shell (shell-ia.md §4.2, §8.2): "Needs you" is a VIEW, not a lane —
// one ranked list of what waits on the user's own decision, read from
// GET /api/today/needs-you (packages/contract/src/needs-you.ts). Its
// `needsYouCount` is the app's ONE number badge: Today's header, the Today
// row and the Dock all show the server's number and never compute their own.
// Behind `shellV3` (`AppModel.nativeChrome`); flag off, nothing here runs.

/// One row of the response. A kind or action this build does not know
/// decodes as `.unknown` (the row still shows; it opens Today's own list)
/// rather than failing the whole response.
struct NeedsYouItem: Decodable, Identifiable, Equatable, Sendable {
    enum Kind: String, Sendable, CaseIterable {
        case replyDeadline, pushMail, meeting, queueMail, approval, account, unknown
    }

    enum Action: String, Sendable, CaseIterable {
        case reply, open, respond, setDeadline, review, reconnect, checkAccount, unknown
    }

    let id: String
    let kind: Kind
    /// EmailMessage id, PendingAction id, or account id ("primary").
    let sourceId: String
    let title: String
    let why: String
    /// The LinkedInboxAccount id, nil for the primary account. Every follow-up
    /// call carries it on (multi-inbox rule).
    let inboxAccountId: String?
    let inboxLabel: String?
    let primaryAction: Action
    let href: String
    let at: String?
    let overdue: Bool
    /// The sender's From header, for the People home's faces; nil from a server without them.
    var from: String?
    var tier: Tier?
    /// false: the mail does not give the deadline's hour, so only the day is said.
    var dueTimeKnown: Bool?
    /// Start times the mail offers for a meeting (ISO).
    var offeredTimes: [String] = []
    /// Answered already, and the quote they asked for has not gone out.
    var quoteOwed = false

    private enum CodingKeys: String, CodingKey {
        case id, kind, sourceId, title, why, inboxAccountId, inboxLabel, primaryAction, href, at, overdue
        case from, tier, dueTimeKnown, offeredTimes, quoteStatus
    }

    init(
        id: String, kind: Kind, sourceId: String, title: String, why: String,
        inboxAccountId: String? = nil, inboxLabel: String? = nil, primaryAction: Action,
        href: String = "", at: String? = nil, overdue: Bool = false
    ) {
        self.id = id
        self.kind = kind
        self.sourceId = sourceId
        self.title = title
        self.why = why
        self.inboxAccountId = inboxAccountId
        self.inboxLabel = inboxLabel
        self.primaryAction = primaryAction
        self.href = href
        self.at = at
        self.overdue = overdue
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = Kind(rawValue: (try? c.decode(String.self, forKey: .kind)) ?? "") ?? .unknown
        sourceId = (try? c.decode(String.self, forKey: .sourceId)) ?? ""
        title = (try? c.decode(String.self, forKey: .title)) ?? ""
        why = (try? c.decode(String.self, forKey: .why)) ?? ""
        inboxAccountId = try? c.decodeIfPresent(String.self, forKey: .inboxAccountId)
        inboxLabel = try? c.decodeIfPresent(String.self, forKey: .inboxLabel)
        primaryAction =
            Action(rawValue: (try? c.decode(String.self, forKey: .primaryAction)) ?? "") ?? .unknown
        href = (try? c.decode(String.self, forKey: .href)) ?? ""
        at = try? c.decodeIfPresent(String.self, forKey: .at)
        overdue = (try? c.decode(Bool.self, forKey: .overdue)) ?? false
        from = try? c.decodeIfPresent(String.self, forKey: .from)
        // A lane this build does not know is no lane, not QUEUE.
        tier = (try? c.decodeIfPresent(String.self, forKey: .tier)).flatMap { Tier(rawValue: $0) }
        dueTimeKnown = try? c.decodeIfPresent(Bool.self, forKey: .dueTimeKnown)
        offeredTimes = (try? c.decodeIfPresent([String].self, forKey: .offeredTimes)) ?? []
        quoteOwed = (try? c.decodeIfPresent(String.self, forKey: .quoteStatus)) == "awaitingQuote"
    }
}

struct NeedsYouResponse: Decodable, Equatable, Sendable {
    let items: [NeedsYouItem]
    /// The one number. Always `items.count` on the server.
    let needsYouCount: Int
    /// Sources that failed this time: the list and count are a lower bound.
    let incomplete: [String]
    let generatedAt: String?

    private enum CodingKeys: String, CodingKey { case items, needsYouCount, incomplete, generatedAt }

    init(items: [NeedsYouItem], needsYouCount: Int? = nil, incomplete: [String] = [], generatedAt: String? = nil) {
        self.items = items
        self.needsYouCount = needsYouCount ?? items.count
        self.incomplete = incomplete
        self.generatedAt = generatedAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        items = try c.decode([NeedsYouItem].self, forKey: .items)
        needsYouCount = (try? c.decode(Int.self, forKey: .needsYouCount)) ?? items.count
        incomplete = (try? c.decode([String].self, forKey: .incomplete)) ?? []
        generatedAt = try? c.decodeIfPresent(String.self, forKey: .generatedAt)
    }
}

/// Where a row's primary action takes the user. Approving a send never
/// happens from a row: `review` opens the Approvals list, where the draft is
/// read before anything is approved (deterministic floor, shell-ia §4.2).
enum NeedsYouDestination: Equatable, Sendable {
    /// A mail in Mail's reader (by EmailMessage id); `reply` starts a reply.
    case mail(emailId: String, reply: Bool)
    case approvals
    case accountSettings
    /// Unknown kind: stay on Today.
    case today
}

/// Pure rules, pinned by `SelfCheckShellW3.swift`.
enum NeedsYouRules {
    static let path = "/api/today/needs-you"
    /// Rows shown before "N more" (shell-ia §4.2: at most 7, the rest
    /// expand in place — Today can be worked to the end).
    static let collapsedLimit = 7
    /// The poll period while the native shell is on and a session is live.
    static let refreshSeconds: UInt64 = 60

    /// The request path. No `inbox`: the one number counts every account.
    /// `lang` is the app language, for the lane reasons the server words.
    static func requestPath(language: String) -> String {
        let code = language.isEmpty ? "en" : language
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
        let encoded = code.addingPercentEncoding(withAllowedCharacters: allowed) ?? "en"
        return "\(path)?lang=\(encoded)"
    }

    /// The rows on screen: the first seven, or all of them once expanded.
    static func visible(_ items: [NeedsYouItem], expanded: Bool) -> [NeedsYouItem] {
        expanded ? items : Array(items.prefix(collapsedLimit))
    }

    /// How many rows "N more" reveals (0: no button).
    static func hiddenCount(_ items: [NeedsYouItem], expanded: Bool) -> Int {
        expanded ? 0 : max(0, items.count - collapsedLimit)
    }

    /// The Dock's number. Native shell: the server's `needsYouCount` (0
    /// until the first answer — never a locally computed stand-in, so two
    /// different numbers never show). Off: the shipped count.
    static func dockCount(native: Bool, needsYou: NeedsYouResponse?, legacy: Int) -> Int {
        native ? (needsYou?.needsYouCount ?? 0) : legacy
    }

    static func destination(for item: NeedsYouItem) -> NeedsYouDestination {
        switch item.kind {
        case .replyDeadline, .pushMail, .meeting, .queueMail:
            guard !item.sourceId.isEmpty else { return .today }
            return .mail(emailId: item.sourceId, reply: item.primaryAction == .reply)
        case .approval: return .approvals
        case .account: return .accountSettings
        case .unknown: return .today
        }
    }

    /// The primary button's title. Never "Approve": an approval row says
    /// Review (it opens the draft first).
    static func actionTitle(_ action: NeedsYouItem.Action) -> String {
        switch action {
        case .reply: L("needsYou.action.reply")
        case .open, .unknown: L("needsYou.action.open")
        case .respond: L("needsYou.action.respond")
        case .setDeadline: L("needsYou.action.setDeadline")
        case .review: L("needsYou.action.review")
        case .reconnect: L("needsYou.action.reconnect")
        case .checkAccount: L("needsYou.action.checkAccount")
        }
    }

    /// The Today headline's count line: "Nothing needs you right now" only
    /// for a real, complete zero.
    static func header(count: Int, incomplete: Bool) -> String {
        if count == 0 { return incomplete ? L("needsYou.header.unknown") : L("needsYou.header.none") }
        return count == 1 ? L("needsYou.header.one") : L("needsYou.header.many", count)
    }

    /// VoiceOver: the row as one sentence — title, why, account.
    static func rowLabel(_ item: NeedsYouItem) -> String {
        var parts = [item.title, item.why]
        if let label = item.inboxLabel, !label.isEmpty { parts.append(label) }
        if item.overdue { parts.append(L("needsYou.overdue")) }
        return parts.filter { !$0.isEmpty }.joined(separator: ", ")
    }
}
