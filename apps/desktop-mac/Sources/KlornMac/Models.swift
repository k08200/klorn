import Foundation

/// The firewall lane model — exactly five lanes: PUSH / MEETING / QUEUE /
/// INFO / SILENT (ontology v2, docs/design/tier-ontology-v2.md,
/// docs/product-vocabulary.md). `AUTO` and `CALL` are retired v1 values and
/// never render: a legacy "AUTO" row decodes as .queue (what the v2 flip
/// backfilled AUTO rows to — QUEUE + autoEligible) and the server already
/// folds "CALL" into PUSH via normalizeTier.
///
/// Any lane string this build doesn't know decodes as .queue — a server ahead
/// of the client must never crash or blank it (never a decode throw). See
/// `coreOrder` (what the guide teaches), `visibleOrder(counts:)` (what the
/// sidebar draws) and `sidebarLanes(counts:)` (the two-level presentation).
enum Tier: String, Codable, CaseIterable, Sendable, Identifiable {
    case push = "PUSH"
    case meeting = "MEETING"
    case queue = "QUEUE"
    case info = "INFO"
    case silent = "SILENT"

    init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = Tier(rawValue: raw) ?? .queue
    }

    var id: String { rawValue }

    /// Display order: loudest first (what interrupts you), quietest last.
    static let displayOrder: [Tier] = [.push, .meeting, .queue, .info, .silent]

    /// What the first-run guide teaches: the five live lanes.
    static let coreOrder: [Tier] = displayOrder

    /// Whether this tier existed before ontology v2. Pure for the harness.
    var isV2Lane: Bool { self == .meeting || self == .info }

    /// Rows worth drawing: the five live lanes ALWAYS (the sidebar is the
    /// classification scheme itself — a zero-count Meeting lane is
    /// information, founder 2026-08-19).
    static func visibleOrder(counts: (Tier) -> Int) -> [Tier] {
        displayOrder
    }

    /// The full sidebar's two-level presentation (founder 2026-08-20: nine
    /// always-on rows was too many — the CLASSIFICATION stays six lanes, the
    /// default VIEW earns its rows). Action lanes stay primary: PUSH/QUEUE
    /// always, MEETING only while it holds items (it notifies on arrival, so
    /// an empty row teaches nothing). INFO/SILENT — mail Klorn already filed —
    /// collapse into one "filed" disclosure row. Every lane stays one click
    /// away.
    /// Pure for the harness.
    struct SidebarLanes: Equatable {
        let primary: [Tier]
        let filed: [Tier]
        let filedTotal: Int
    }

    static func sidebarLanes(counts: (Tier) -> Int) -> SidebarLanes {
        var primary: [Tier] = [.push]
        if counts(.meeting) > 0 { primary.append(.meeting) }
        primary.append(.queue)
        let filed: [Tier] = [.info, .silent]
        return SidebarLanes(
            primary: primary,
            filed: filed,
            filedTotal: filed.reduce(0) { $0 + counts($1) })
    }

    var label: String {
        switch self {
        case .push: "Push"
        case .meeting: "Meeting"
        case .queue: "Queue"
        case .info: "Info"
        case .silent: "Silent"
        }
    }
}

/// The row's one non-lane chip (mail-first shell 2026-08-26): a Gmail
/// category, the user's reply history with this sender, or first contact.
/// Decodes the wire's discriminated union; an unknown kind decodes as nil so
/// a newer server can add signals without blanking older clients.
enum RowSignal: Sendable, Hashable {
    case category(String)
    case replied(Int)
    case first

    init?(from container: KeyedDecodingContainer<CodingKeysImpl>) {
        guard let kind = try? container.decode(String.self, forKey: .kind) else { return nil }
        switch kind {
        case "category":
            guard let c = try? container.decode(String.self, forKey: .category) else { return nil }
            self = .category(c)
        case "replied":
            guard let n = try? container.decode(Int.self, forKey: .count) else { return nil }
            self = .replied(n)
        case "first":
            self = .first
        default:
            return nil
        }
    }

    enum CodingKeysImpl: String, CodingKey { case kind, category, count, byUser }
}

/// The categories a user may pin on a sender (mirrors USER_LABEL_CATEGORIES
/// in the API's sender-labels.ts): the relationship / function words, not
/// Gmail's own tabs (social / updates / forums stay Gmail's call).
let userLabelCategories = ["internal", "customer", "investor", "system", "billing", "promotions"]

/// The bare address in a From header ("Sarah Kim <sarah@acme.com>" →
/// "sarah@acme.com", lowercase); nil when there is none. Pure.
func mailAddress(in from: String?) -> String? {
    guard let from else { return nil }
    let trimmed = from.trimmingCharacters(in: .whitespaces)
    var candidate = trimmed
    if trimmed.hasSuffix(">"), let open = trimmed.lastIndex(of: "<") {
        candidate = String(trimmed[trimmed.index(after: open)..<trimmed.index(before: trimmed.endIndex)])
    }
    let address = candidate.trimmingCharacters(in: .whitespaces).lowercased()
    guard let at = address.firstIndex(of: "@"), at != address.startIndex,
          address[address.index(after: at)...].contains("."),
          !address.contains(" ")
    else { return nil }
    return address
}

/// The domain of an address ("sarah@acme.com" → "acme.com"). Pure.
func mailDomain(of address: String) -> String? {
    guard let at = address.lastIndex(of: "@") else { return nil }
    let domain = String(address[address.index(after: at)...])
    return domain.isEmpty ? nil : domain
}

/// Email enrichment for a firewall row (best-effort; fields may be nil).
/// The connected account a mail arrived on (`email.source` on the firewall
/// wire). `provider` stays a string: one this build does not know draws the
/// generic badge instead of failing the decode.
struct MailSource: Codable, Sendable, Hashable {
    let provider: String
    /// The linked inbox account id; nil = the primary account.
    let accountId: String?
    /// The account's address.
    let label: String

    enum CodingKeys: String, CodingKey { case provider, accountId, label }

    init(provider: String, accountId: String?, label: String) {
        self.provider = provider
        self.accountId = accountId
        self.label = label
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        provider = try c.decode(String.self, forKey: .provider)
        accountId = try? c.decodeIfPresent(String.self, forKey: .accountId)
        label = (try? c.decodeIfPresent(String.self, forKey: .label)) ?? ""
    }
}

struct EmailContext: Codable, Sendable, Hashable {
    let emailDbId: String
    let subject: String?
    let from: String?
    let snippet: String?
    /// ISO arrival time (the row's right-aligned timestamp). Optional: rows
    /// synced before the column, and older servers, simply omit it — the row
    /// falls back to surfacedAt.
    let receivedAt: String?
    /// See RowSignal. Optional + failable: absent on older servers, and an
    /// unknown shape must never fail the whole queue decode.
    let signal: RowSignal?
    /// True when `signal` is the USER's own correction (a sender label) —
    /// the chip menu offers "clear" instead of a fresh pick. Absent = derived.
    let signalByUser: Bool
    /// The reply axis: "needsReply" (judged, no reply sent through Klorn) or
    /// "replied" (the user answered through Klorn — recorded). Nil = no
    /// claim, or an older server.
    let replyState: String?
    /// A reply Klorn drafted ahead of time is waiting for this mail
    /// (proactive drafts — server flag, default off). False on older servers.
    let draftReady: Bool
    /// The account the mail is on. Nil = the server makes no claim (an older
    /// server, a removed account) or sent a shape this build cannot read.
    let source: MailSource?
    /// The mail's read flag; nil = no claim, and the row reserves no dot.
    let unread: Bool?
    /// The mail carries an attached file; nil = no claim.
    let hasAttachment: Bool?
    /// Messages in the mail's thread; the row's chip shows from 2. nil = no
    /// claim (the server does not send it yet, or an older server).
    let threadCount: Int?

    enum CodingKeys: String, CodingKey {
        case emailDbId, subject, from, snippet, receivedAt, signal, replyState, draftReady
        case source, unread, hasAttachment, threadCount
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        emailDbId = try c.decode(String.self, forKey: .emailDbId)
        subject = try c.decodeIfPresent(String.self, forKey: .subject)
        from = try c.decodeIfPresent(String.self, forKey: .from)
        snippet = try c.decodeIfPresent(String.self, forKey: .snippet)
        receivedAt = try c.decodeIfPresent(String.self, forKey: .receivedAt)
        replyState = try? c.decodeIfPresent(String.self, forKey: .replyState)
        draftReady = (try? c.decodeIfPresent(Bool.self, forKey: .draftReady)) ?? false
        // Tolerant like the rest: a wrong shape is "no claim", never a failed queue.
        source = try? c.decodeIfPresent(MailSource.self, forKey: .source)
        unread = try? c.decodeIfPresent(Bool.self, forKey: .unread)
        hasAttachment = try? c.decodeIfPresent(Bool.self, forKey: .hasAttachment)
        threadCount = try? c.decodeIfPresent(Int.self, forKey: .threadCount)
        if let nested = try? c.nestedContainer(
            keyedBy: RowSignal.CodingKeysImpl.self, forKey: .signal)
        {
            signal = RowSignal(from: nested)
            signalByUser = (try? nested.decode(Bool.self, forKey: .byUser)) ?? false
        } else {
            signal = nil
            signalByUser = false
        }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(emailDbId, forKey: .emailDbId)
        try c.encodeIfPresent(subject, forKey: .subject)
        try c.encodeIfPresent(from, forKey: .from)
        try c.encodeIfPresent(snippet, forKey: .snippet)
        try c.encodeIfPresent(receivedAt, forKey: .receivedAt)
        // signal is read-only client-side; encoding drops it (only tests
        // round-trip EmailContext, and they construct via decode).
    }

    init(
        emailDbId: String, subject: String?, from: String?, snippet: String?,
        receivedAt: String?, signal: RowSignal? = nil, signalByUser: Bool = false,
        replyState: String? = nil, draftReady: Bool = false,
        source: MailSource? = nil, unread: Bool? = nil, hasAttachment: Bool? = nil,
        threadCount: Int? = nil
    ) {
        self.emailDbId = emailDbId
        self.subject = subject
        self.from = from
        self.snippet = snippet
        self.receivedAt = receivedAt
        self.signal = signal
        self.signalByUser = signalByUser
        self.replyState = replyState
        self.draftReady = draftReady
        self.source = source
        self.unread = unread
        self.hasAttachment = hasAttachment
        self.threadCount = threadCount
    }
}

/// One classified item in the decision queue. Mirrors the API's FirewallItem
/// (routes/firewall.ts); toolName/toolArgs/trust are intentionally omitted —
/// JSONDecoder ignores unknown keys, and the queue UI doesn't need them yet.
struct FirewallItem: Codable, Sendable, Identifiable, Hashable {
    let id: String
    let source: String
    let sourceId: String
    let type: String
    let title: String
    let tier: Tier
    let tierReason: String?
    let priority: Int
    let surfacedAt: String
    let email: EmailContext?
    let href: String?
    let hashStale: Bool?
    /// The deadline fields of the item's `v3` block (DUE_HORIZON); nil when
    /// the server sent none. Decoded leniently: a bad value never drops the row.
    var v3: MailDueBlock? = nil
}

/// DUE_HORIZON (deadline plan stage SD): the deadline fields of a v3 block
/// (packages/contract attention-v3.ts V3ItemBlock). The server picks the
/// bucket and the day count in the user's zone; `MailDueRules` words them.
struct MailDueBlock: Codable, Sendable, Hashable {
    let due: String?
    let dueBucket: String?
    let dueDays: Int?
    let dueEvidence: String?
    let dueSource: String?
    /// false: the mail does not give the hour, so only the day is shown.
    let dueTimeKnown: Bool?

    init(
        due: String? = nil, dueBucket: String? = nil, dueDays: Int? = nil,
        dueEvidence: String? = nil, dueSource: String? = nil, dueTimeKnown: Bool? = nil
    ) {
        self.due = due
        self.dueBucket = dueBucket
        self.dueDays = dueDays
        self.dueEvidence = dueEvidence
        self.dueSource = dueSource
        self.dueTimeKnown = dueTimeKnown
    }

    init(from decoder: Decoder) throws {
        let c = try? decoder.container(keyedBy: CodingKeys.self)
        func text(_ key: CodingKeys) -> String? {
            (try? c?.decodeIfPresent(String.self, forKey: key)) ?? nil
        }
        due = text(.due)
        dueBucket = text(.dueBucket)
        dueDays = (try? c?.decodeIfPresent(Int.self, forKey: .dueDays)) ?? nil
        dueEvidence = text(.dueEvidence)
        dueSource = text(.dueSource)
        dueTimeKnown = (try? c?.decodeIfPresent(Bool.self, forKey: .dueTimeKnown)) ?? nil
    }

    private enum CodingKeys: String, CodingKey {
        case due, dueBucket, dueDays, dueEvidence, dueSource, dueTimeKnown
    }
}

/// Per-tier open counts (the daily receipt header). The v2 lanes decode as
/// optional so a v1 server (no MEETING/INFO keys) still parses; absent = 0.
/// A retired "AUTO" count is ignored here; FirewallResponse folds it into
/// QUEUE together with the AUTO list it counts (see its decoder).
struct FirewallSummary: Codable, Sendable, Hashable {
    let silent: Int
    let queue: Int
    let push: Int
    let meeting: Int?
    let info: Int?
    let total: Int

    enum CodingKeys: String, CodingKey {
        case silent = "SILENT"
        case queue = "QUEUE"
        case push = "PUSH"
        case meeting = "MEETING"
        case info = "INFO"
        case total
    }

    func count(for tier: Tier) -> Int {
        switch tier {
        case .push: push
        case .meeting: meeting ?? 0
        case .queue: queue
        case .info: info ?? 0
        case .silent: silent
        }
    }
}

/// GET /api/inbox/firewall — open AttentionItems grouped by tier.
/// Today's "Needs you now" window (founder decision, LOCKED 2026-10-23):
/// which PUSH cards Today lists — mail received in the last `windowHours`,
/// decided on the server (packages/api/src/judge/today-push-window.ts). Mail's
/// lanes are not narrowed by it. Absent from older servers.
struct TodayPushWindow: Codable, Sendable, Equatable {
    let windowHours: Int
    /// ISO cutoff: the earliest received time inside the window.
    let since: String
    let ids: [String]

    func removing(_ removed: Set<String>) -> TodayPushWindow {
        TodayPushWindow(windowHours: windowHours, since: since, ids: ids.filter { !removed.contains($0) })
    }
}

struct FirewallResponse: Codable, Sendable {
    let tiers: [String: [FirewallItem]]
    let summary: FirewallSummary
    var todayPush: TodayPushWindow? = nil

    func items(for tier: Tier) -> [FirewallItem] {
        tiers[tier.rawValue] ?? []
    }

    var allItemIDs: Set<String> {
        Set(tiers.values.flatMap { $0 }.map(\.id))
    }

    /// The inbox as one chronological list (mail-first shell 2026-08-26):
    /// every lane merged, newest first — how every mail client orders a
    /// mailbox. The lane still rides on each row as a chip; only the
    /// NAVIGATION stopped being lane-first. Arrival time falls back to
    /// surfacedAt (pre-receivedAt rows), and ISO-8601 with a fixed-width date
    /// prefix sorts correctly as a STRING for both Z-suffixed variants — no
    /// parse needed on a hot path re-run each poll. Pure for the harness.
    var itemsByTime: [FirewallItem] {
        tiers.values.flatMap { $0 }.sorted { a, b in
            let ta = a.email?.receivedAt ?? a.surfacedAt
            let tb = b.email?.receivedAt ?? b.surfacedAt
            if ta != tb { return ta > tb }
            return a.id < b.id  // stable tie-break so polls don't reorder
        }
    }

    /// Find an item by its AttentionItem id across all tiers (reading-pane lookup).
    func item(id: String) -> FirewallItem? {
        tiers.values.flatMap { $0 }.first { $0.id == id }
    }

    /// A copy with one item moved to a different tier (optimistic tier
    /// correction — teach-the-firewall). The item is restamped with the new
    /// tier and prepended to its list; summary shifts one count over, total
    /// unchanged. Unknown id or same tier returns self.
    func movingItem(id: String, to tier: Tier) -> FirewallResponse {
        guard let item = item(id: id), item.tier != tier else { return self }
        let moved = FirewallItem(
            id: item.id, source: item.source, sourceId: item.sourceId, type: item.type,
            title: item.title, tier: tier, tierReason: item.tierReason,
            priority: item.priority, surfacedAt: item.surfacedAt, email: item.email,
            href: item.href, hashStale: item.hashStale, v3: item.v3)
        var newTiers = tiers
        newTiers[item.tier.rawValue] = (tiers[item.tier.rawValue] ?? []).filter { $0.id != id }
        newTiers[tier.rawValue] = [moved] + (tiers[tier.rawValue] ?? [])
        func shifted(_ t: Tier, _ count: Int) -> Int {
            if t == item.tier { return max(0, count - 1) }
            if t == tier { return count + 1 }
            return count
        }
        let summary = FirewallSummary(
            silent: shifted(.silent, self.summary.silent),
            queue: shifted(.queue, self.summary.queue),
            push: shifted(.push, self.summary.push),
            meeting: shifted(.meeting, self.summary.meeting ?? 0),
            info: shifted(.info, self.summary.info ?? 0),
            total: self.summary.total)
        // A card moved out of PUSH leaves Today's window; one moved in waits
        // for the next poll, where the server decides whether it belongs.
        return FirewallResponse(
            tiers: newTiers, summary: summary, todayPush: todayPush?.removing([id]))
    }

    /// A copy with the given item ids removed from every tier and the summary
    /// decremented by however many were actually present (never below zero).
    /// Decrement (not recompute) so a server-side list cap can't corrupt counts.
    func removingIDs(_ ids: Set<String>) -> FirewallResponse {
        guard !ids.isEmpty else { return self }
        var newTiers = tiers
        var removed: [Tier: Int] = [:]
        for tier in Tier.allCases {
            let original = tiers[tier.rawValue] ?? []
            let kept = original.filter { !ids.contains($0.id) }
            if kept.count != original.count {
                removed[tier] = original.count - kept.count
                newTiers[tier.rawValue] = kept
            }
        }
        // Broken into locals: the compiler timed out type-checking the single
        // multi-argument max() expression after the v2 fields joined.
        let removedTotal = removed.values.reduce(0, +)
        let newSilent = max(0, self.summary.silent - (removed[.silent] ?? 0))
        let newQueue = max(0, self.summary.queue - (removed[.queue] ?? 0))
        let newPush = max(0, self.summary.push - (removed[.push] ?? 0))
        let newMeeting = max(0, (self.summary.meeting ?? 0) - (removed[.meeting] ?? 0))
        let newInfo = max(0, (self.summary.info ?? 0) - (removed[.info] ?? 0))
        let summary = FirewallSummary(
            silent: newSilent, queue: newQueue, push: newPush,
            meeting: newMeeting, info: newInfo,
            total: max(0, self.summary.total - removedTotal))
        return FirewallResponse(
            tiers: newTiers, summary: summary, todayPush: todayPush?.removing(ids))
    }
}

extension FirewallResponse {
    private enum Keys: String, CodingKey { case tiers, summary, todayPush }
    private struct LegacyAutoCount: Decodable {
        let count: Int?
        enum CodingKeys: String, CodingKey { case count = "AUTO" }
    }

    /// Folds a retired "AUTO" list into QUEUE (its items already decode with
    /// tier .queue), so no retired lane key survives past the decoder.
    ///
    /// The server's summary counts each list separately (QUEUE =
    /// tiers.QUEUE.length, AUTO = tiers.AUTO.length — routes/firewall.ts), so
    /// the AUTO count is added to QUEUE only when its list actually moved
    /// into QUEUE here. A stray AUTO count with an empty list is dropped: those
    /// rows, if any, are already inside QUEUE and must not count twice.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        var tiers = try c.decode([String: [FirewallItem]].self, forKey: .tiers)
        let summary = try c.decode(FirewallSummary.self, forKey: .summary)
        // A malformed window is no window (every PUSH card shows), never a failed queue.
        let todayPush = try? c.decodeIfPresent(TodayPushWindow.self, forKey: .todayPush)
        guard let legacy = tiers.removeValue(forKey: "AUTO"), !legacy.isEmpty else {
            self.init(tiers: tiers, summary: summary, todayPush: todayPush)
            return
        }
        tiers[Tier.queue.rawValue] = (tiers[Tier.queue.rawValue] ?? []) + legacy
        let legacyCount = try c.decode(LegacyAutoCount.self, forKey: .summary).count ?? legacy.count
        self.init(tiers: tiers, summary: FirewallSummary(
            silent: summary.silent, queue: summary.queue + legacyCount, push: summary.push,
            meeting: summary.meeting, info: summary.info, total: summary.total),
            todayPush: todayPush)
    }
}

// MARK: - Email detail (reading pane)

/// GET /api/email/:id — a single email's content. Body is always plain text
/// (the API strips HTML server-side); we decode only what the reading pane needs
/// (JSONDecoder ignores the many other fields the endpoint returns).
struct EmailDetail: Codable, Sendable, Identifiable {
    let id: String
    let from: String?
    let subject: String?
    let body: String?
    let snippet: String?
    let date: String?
    let threadId: String?
    // Klorn's intelligence for this email (all optional/simple — decoding stays
    // resilient; JSONDecoder ignores the endpoint's other, richer fields).
    let summary: String?
    /// Klorn's category ("meeting", "business", …) — gates the calendar
    /// cross-reference fetch so ordinary mail costs nothing extra.
    let category: String?
    /// Server-sanitized HTML for rendering mail as the sender designed it
    /// (EmailHtmlView, JS-disabled). null for genuinely-plain mail.
    let renderHtml: String?
    /// AI-extracted bullets/tasks (same batch pass as `summary`; the detail
    /// endpoint always sent these — the pane just never decoded them).
    let keyPoints: [String]?
    let actionItems: [String]?
    let needsReply: Bool?
    /// Classifier code (e.g. "action_items_present") — never shown as text.
    let needsReplyReason: String?
    /// The reason as a sentence in the UI language (`lang=` on the request).
    /// Absent on older servers; null when the code has no reader line.
    let needsReplyReasonText: String?
    /// A reply Klorn drafted ahead of time for this mail (proactive drafts).
    /// Absent on older servers, null when none exists or the mail was answered.
    let proactiveDraft: String?
    /// Provider labels ("SPAM" = Gmail holds it in Spam): which spam entries
    /// the clean-up menus offer. Absent on older servers.
    var labels: [String]? = nil
    /// The List-Unsubscribe method ("one-click" | "mailto" | "link"); nil =
    /// no header, and no Unsubscribe… entry.
    var unsubscribe: String? = nil
    /// Learned engagement: how often the user has replied to/written this sender.
    /// null (absent) for strangers — only present when there's real engagement.
    let engagement: Engagement?

    /// A measured "you engage with this sender" signal, learned from the user's
    /// own replies/sends. Display-only in the reading pane.
    struct Engagement: Codable, Sendable {
        let outboundCount: Int
        /// 0…1 dismiss-adjusted importance the graph learned. Saturates to 1 after
        /// ~4 net engagements; dismisses pull it back down — so it says "does this
        /// sender still matter" beyond the raw reply count. (interaction-graph.ts)
        let learnedImportance: Double

        /// "You engage with this sender · replied once / N times" — the raw count.
        var replyCountLabel: String {
            return outboundCount == 1
                ? L("engagement.repliedOnce")
                : L("engagement.repliedTimes", outboundCount)
        }

        /// Meter fill fraction (0…1), clamped for display safety.
        var importanceFill: Double { max(0, min(1, learnedImportance)) }

        /// Whether the learned-importance strength is worth surfacing. When dismisses
        /// have fully cancelled the engagement (fill == 0) we show only the count.
        var showsImportance: Bool { importanceFill > 0 }

        /// Qualitative reading of the 0…1 strength — paired with the meter so the
        /// signal is never conveyed by color/graphic alone (WCAG 1.4.1).
        var importanceLabel: String {
            switch importanceFill {
            case let v where v >= 0.99: return L("engagement.consistent")
            case let v where v >= 0.5: return L("engagement.important")
            default: return L("engagement.building")
            }
        }

        /// One combined string for VoiceOver — count plus, when present, strength.
        var accessibilityLabel: String {
            showsImportance ? L("engagement.combined.a11y", replyCountLabel, importanceLabel) : replyCountLabel
        }
    }

    /// The ahead-of-time draft worth opening the composer with — nil when the
    /// server sent none or only whitespace, so the composer falls back to
    /// drafting on demand.
    var preparedDraft: String? {
        guard let draft = proactiveDraft?.trimmingCharacters(in: .whitespacesAndNewlines),
              !draft.isEmpty
        else { return nil }
        return draft
    }

    /// Body, falling back to the snippet when the body is empty (as the web does).
    var text: String {
        if let body, !body.isEmpty { return body }
        return snippet ?? ""
    }
}

/// GET /api/email/:id/meeting-context — the proposed slot parsed from a
/// meeting email, the live conflict verdict, and nearby local events. All
/// optional: the server degrades field-by-field (no parse → proposed null,
/// calendar unreachable → conflict null) and the pane renders what exists.
struct MeetingContextWire: Codable, Sendable {
    struct Proposed: Codable, Sendable {
        let title: String
        let startTime: String
        let endTime: String
    }

    struct Conflict: Codable, Sendable {
        let hasConflicts: Bool
        let message: String
    }

    struct NearbyEvent: Codable, Sendable, Identifiable {
        let id: String
        let title: String
        let startTime: String
        let endTime: String
        let allDay: Bool
    }

    struct AlternativeSlot: Codable, Sendable {
        let startTime: String
        let endTime: String
    }

    let proposed: Proposed?
    let conflict: Conflict?
    let nearby: [NearbyEvent]
    /// Team mode v2: slots verified free for BOTH sides when the proposal
    /// clashes. Optional — older servers omit it.
    let alternatives: [AlternativeSlot]?
}

/// GET /api/teams — a saved member group (team mode P1).
struct TeamWire: Codable, Sendable, Identifiable {
    let id: String
    let name: String
    let members: [String]
}

/// GET /api/teams/:id/availability — common free slots for a saved team.
struct TeamAvailabilityWire: Codable, Sendable {
    struct Slot: Codable, Sendable, Identifiable {
        let startTime: String
        let endTime: String
        var id: String { startTime }
    }
    let slots: [Slot]
    let checkedMembers: [String]
    let unknownMembers: [String]
    let timeZone: String
}

/// GET /api/email/:id/sender-dossier — relationship context for the sender.
/// GET /api/email/:id/thread-brief → { brief: … | null }. Why the sender wrote
/// NOW, read from the whole Gmail thread — including the user's own replies,
/// which the local INBOX mirror never stored.
struct ThreadBriefWire: Codable, Sendable {
    let whyNow: String
    let asks: [String]
    let weOwe: String?
    let theyOwe: String?
    let stance: String?
}

struct ThreadBriefResponse: Codable, Sendable {
    let brief: ThreadBriefWire?
}

struct SenderDossierWire: Codable, Sendable {
    let summary: String
    let openThreads: [String]
    let lastPromise: String?
    let emailCount: Int
}

// MARK: - Agent activity ("what Klorn did today")

/// GET /api/automations/today-actions — the day's autonomous-agent receipt.
struct TodayActions: Codable, Sendable {
    struct Entry: Codable, Sendable, Identifiable, Hashable {
        let id: String
        let toolName: String
        let summary: String?
    }

    struct Totals: Codable, Sendable, Hashable {
        let executed: Int
        let rejected: Int
        let pending: Int
        let urgent: Int
    }

    let executed: [Entry]
    let pending: [Entry]
    let totals: Totals
}

/// GET /api/chat/pending-actions — the actions Klorn wants approved.
///
/// Approving these was the last thing that only the web app could do, which is
/// what kept the "review the agent's work" link pointing out of the app.
struct PendingActionsResponse: Codable, Sendable {
    struct Action: Codable, Sendable, Identifiable, Hashable {
        let id: String
        let toolName: String
        let targetLabel: String?
        let reasoning: String?
        let createdAt: String?

        /// "메일 보내기" / "Send email" rather than "send_email" — the tool
        /// name is an internal identifier. Localized from the web's own
        /// `tool.label.*` map (`ToolLabels`).
        var title: String { ToolLabels.title(for: toolName) }

        /// Approving this sends mail, which can't be taken back (the web's
        /// MAIL_SENDING_TOOLS).
        var sendsMail: Bool { ToolLabels.mailSending.contains(toolName) }
    }

    let actions: [Action]
}

// MARK: - Assistant (chat)

/// POST /api/chat/conversations → the conversation the desktop lazily creates.
struct ChatConversation: Codable, Sendable {
    let id: String
}

/// `GET /api/chat/conversations`, newest first.
struct ChatConversationList: Decodable, Sendable {
    let conversations: [ChatConversation]
}

/// `GET /api/chat/conversations/:id/messages`, oldest first. Only the user's
/// and the assistant's text turns become bubbles; tool and system rows, and
/// empty contents, are not part of the visible thread.
struct ChatHistory: Decodable, Sendable {
    struct Item: Decodable, Sendable {
        /// The stored turn's `metadata`: the cap code (a turn the daily cost
        /// cap stopped was stored with the server's English reply) and a mail
        /// clean-up card (PR7b). Each is read on its own: a card this app
        /// cannot read is no card, and never costs the cap code.
        struct Metadata: Decodable, Sendable {
            let turnErrorCode: String?
            let mailActionDraft: ChatMailDraft?

            private enum CodingKeys: String, CodingKey { case turnErrorCode, mailActionDraft }

            init(from decoder: Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                turnErrorCode = try? c.decodeIfPresent(String.self, forKey: .turnErrorCode)
                mailActionDraft = try? c.decodeIfPresent(ChatMailDraft.self, forKey: .mailActionDraft)
            }
        }

        let role: String
        let content: String?
        let metadata: Metadata?

        private enum CodingKeys: String, CodingKey { case role, content, metadata }

        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            role = try container.decode(String.self, forKey: .role)
            content = try container.decodeIfPresent(String.self, forKey: .content)
            // Free-form JSON server-side: a shape this app does not expect must
            // not cost the whole thread.
            metadata = try? container.decodeIfPresent(Metadata.self, forKey: .metadata)
        }

        var bubble: ChatMessage? {
            if role.uppercased() == "ASSISTANT", let cap = ChatCapNotice(errorCode: metadata?.turnErrorCode) {
                return ChatMessage(role: .failure, text: cap.text, offersUpgrade: cap.offersUpgrade)
            }
            guard let text = content?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !text.isEmpty else { return nil }
            // The server's enum is USER / ASSISTANT / SYSTEM.
            switch role.uppercased() {
            case "USER": return ChatMessage(role: .user, text: text)
            case "ASSISTANT":
                // Shown only while `/me` says chat cards are on (ChatBubble).
                return ChatMessage(
                    role: .assistant, text: text,
                    mailCard: metadata?.mailActionDraft.map { ChatMailCard(draft: $0) })
            default: return nil
            }
        }
    }
    let messages: [Item]
}

/// A calendar event the agent drafted from the conversation — the user
/// confirms before anything is written (deterministic-floor thinking: the
/// desktop never creates an event the user didn't click).
struct EventDraft: Codable, Sendable, Hashable {
    let title: String
    let startTime: String
    let endTime: String
    let location: String?
    /// Invitees (team mode P2) — approving the card is what sends invites.
    let attendees: [String]?
    /// All-day: then the times may be dates ("2027-06-01", end exclusive).
    var allDay: Bool? = nil
    /// Minutes before the start to remind (0 = at the start); nil = none.
    var reminderMinutes: Int? = nil
    var details: String? = nil
    /// Minted with the chat message: POST /api/calendar saves the card once.
    var draftId: String? = nil
    /// Set by the API once the card was saved: a restored card reads Saved.
    var savedEventId: String? = nil

    private enum CodingKeys: String, CodingKey {
        case title, startTime, endTime, location, attendees, allDay, reminderMinutes, draftId, savedEventId
        case details = "description"
    }
}

/// POST /api/calendar for a chat card: every field the card carries, so an
/// all-day card stays all-day, its reminder is set, and a second press saves
/// nothing new (the API keys the save on `draftId`). Nil fields are left out.
struct ChatEventSaveBody: Encodable, Equatable {
    let title: String
    let startTime: String
    let endTime: String
    let location: String?
    let attendees: [String]?
    let allDay: Bool?
    let reminderMinutes: Int?
    let description: String?
    let draftId: String?

    init(_ draft: EventDraft) {
        title = draft.title
        startTime = draft.startTime
        endTime = draft.endTime
        location = draft.location
        attendees = draft.attendees
        allDay = draft.allDay
        reminderMinutes = draft.reminderMinutes
        description = draft.details
        draftId = draft.draftId
    }
}

/// POST /api/chat/conversations/:id/messages → one synchronous agent turn.
/// POST /api/chat/conversations/:id/messages body. `context` tells the server
/// which mail the reading pane currently shows; omitted when nothing is open.
/// `cards` names the card types this client renders (`["mailAction"]`, the
/// web's); nil leaves the key out, so with the chat flag off the body is
/// today's and the server adds its "confirm on the web" line.
struct ChatTurnRequest: Codable, Sendable {
    struct Context: Codable, Sendable { let emailId: String }
    let text: String
    let context: Context?
    var cards: [String]? = nil
}

struct ChatTurnResponse: Decodable, Sendable {
    let reply: String
    let error: String?
    let eventDraft: EventDraft?
    /// "DAILY_COST_CAP_FREE" / "DAILY_COST_CAP" when the daily AI cost cap
    /// stopped the turn (`ChatCapNotice`). Absent from older servers.
    let errorCode: String?
    /// A mail clean-up card (PR6/PR7b). A shape this app cannot read is no
    /// card: the reply still decodes.
    let mailActionDraft: ChatMailDraft?

    private enum CodingKeys: String, CodingKey { case reply, error, eventDraft, errorCode, mailActionDraft }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        reply = try c.decode(String.self, forKey: .reply)
        error = try c.decodeIfPresent(String.self, forKey: .error)
        eventDraft = try c.decodeIfPresent(EventDraft.self, forKey: .eventDraft)
        errorCode = try c.decodeIfPresent(String.self, forKey: .errorCode)
        mailActionDraft = try? c.decodeIfPresent(ChatMailDraft.self, forKey: .mailActionDraft)
    }
}

/// One bubble in the desktop's in-memory thread. An assistant bubble may carry
/// an event draft, rendered as a confirm card until created or ignored.
struct ChatMessage: Identifiable, Hashable, Sendable {
    enum Role: Sendable { case user, assistant, failure }
    let id = UUID()
    let role: Role
    let text: String
    var eventDraft: EventDraft?
    /// A plan refusal: the bubble carries the upgrade link-out.
    let offersUpgrade: Bool
    /// A mail clean-up the assistant proposed, and how far its card got
    /// (PR7b). The model owns the phase, so the panel and the section show
    /// one card, and a second press finds the first one running.
    var mailCard: ChatMailCard?

    init(
        role: Role, text: String, eventDraft: EventDraft? = nil, offersUpgrade: Bool = false,
        mailCard: ChatMailCard? = nil
    ) {
        self.role = role
        self.text = text
        self.eventDraft = eventDraft
        self.offersUpgrade = offersUpgrade
        self.mailCard = mailCard
    }
}

/// The bubbles one agent turn adds. At the daily cost cap that is a single
/// localized line (the server's reply and error are English and say the same
/// thing twice); otherwise the reply, plus the server's error when it sent one.
func chatTurnBubbles(_ turn: ChatTurnResponse) -> [ChatMessage] {
    chatTurnBubbles(turn, mailCards: false)
}

/// `mailCards`: the request asked for clean-up cards, so the reply carries
/// the card and not the server's "confirm on the web" line. A card on a turn
/// that did not ask is dropped: that reply already says where to confirm.
func chatTurnBubbles(_ turn: ChatTurnResponse, mailCards: Bool) -> [ChatMessage] {
    if let cap = ChatCapNotice(errorCode: turn.errorCode) {
        return [ChatMessage(role: .failure, text: cap.text, offersUpgrade: cap.offersUpgrade)]
    }
    let card = mailCards ? turn.mailActionDraft.map { ChatMailCard(draft: $0) } : nil
    let reply = ChatMessage(role: .assistant, text: turn.reply, eventDraft: turn.eventDraft, mailCard: card)
    guard let error = turn.error else { return [reply] }
    return [reply, ChatMessage(role: .failure, text: error)]
}

/// "Title · 15:00–16:00 · Location" — one-line confirm-card label. Time falls
/// away on malformed ISO (never a crash); location only when present. Pure.
func eventDraftLabel(_ draft: EventDraft, calendar: Calendar = DisplayTimeZone.calendar) -> String {
    var parts = [draft.title]
    let time = eventTimeLabel(
        startISO: draft.startTime, endISO: draft.endTime, allDay: draft.allDay == true,
        calendar: calendar)
    if !time.isEmpty { parts.append(time) }
    if let location = draft.location, !location.isEmpty { parts.append(location) }
    return parts.joined(separator: " · ")
}

/// Whether the composer may send: non-blank text, no turn in flight, and
/// within the server's length cap (server rejects >4000). Pure.
func canSendChat(_ text: String, busy: Bool) -> Bool {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    return !busy && !trimmed.isEmpty && trimmed.count <= 4000
}

// MARK: - Commitments (promises made / replies awaited)

/// GET /api/commitments → { commitments: [...] } envelope.
struct CommitmentsResponse: Codable, Sendable {
    let commitments: [CommitmentItem]
}

/// One tracked promise. `owner == "USER"` is something
/// the user promised ("I owe"); `owner == "COUNTERPARTY"` is something the
/// other side promised ("waiting on"). Subset decode.
struct CommitmentItem: Codable, Sendable, Identifiable, Hashable {
    let id: String
    let title: String
    let owner: String?
    let counterpartyName: String?
    let counterpartyEmail: String?
    let dueText: String?
    let status: String?

    /// "Sarah" / "sarah@co.com" / nil — whoever is on the other side.
    var counterpartyLabel: String? {
        if let name = counterpartyName, !name.isEmpty { return name }
        if let email = counterpartyEmail, !email.isEmpty { return email }
        return nil
    }
}

/// Split OPEN commitments into the two lists the user thinks in: what THEY
/// are waiting on from others, and what they owe. Unknown/missing owner goes
/// to "I owe" — a promise with no clear counterparty is still the user's to
/// resolve. Pure for testing.
func commitmentGroups(_ items: [CommitmentItem]) -> (waitingOn: [CommitmentItem], iOwe: [CommitmentItem]) {
    var waiting: [CommitmentItem] = []
    var owe: [CommitmentItem] = []
    for item in items {
        if item.owner == "COUNTERPARTY" {
            waiting.append(item)
        } else {
            owe.append(item)
        }
    }
    return (waiting, owe)
}

// MARK: - Text hygiene

/// Decode the handful of HTML entities that leak through backend extraction
/// into user-visible strings ("it&#39;s" seen live in a commitment title,
/// 2026-07-20). Deliberately tiny — full HTML parsing does not belong in a
/// display path. Pure for testing.
func decodeHTMLEntities(_ text: String) -> String {
    guard text.contains("&") else { return text }
    var out = text
    for (entity, replacement) in [
        ("&amp;", "&"), ("&lt;", "<"), ("&gt;", ">"),
        ("&quot;", "\""), ("&#34;", "\""), ("&#39;", "'"), ("&apos;", "'"),
        ("&nbsp;", " "),
    ] {
        out = out.replacingOccurrences(of: entity, with: replacement)
    }
    return out
}

/// Row-level reason line, or nil when the stored reason is the tier-policy
/// boilerplate that only restates the tier ("Visible in queue for manual
/// review" — tier-policy.ts's generic QUEUE fallback). On the QUEUE list it
/// repeated verbatim on every row: zero information, one wasted line each
/// (design audit 2026-07-20). Specific reasons pass through untouched.
/// Pure for testing.
func rowTierReason(_ reason: String?) -> String? {
    guard let reason, !reason.isEmpty,
          reason != "Visible in queue for manual review"  // wire-value: matched, never shown
    else { return nil }
    return reason
}

/// Assistant replies arrive as markdown-ish text (**bold**, lists). Render
/// the inline syntax when it parses; fall back to the raw string. Inline-only
/// so newlines survive as written. Pure for testing.
func chatMarkdown(_ text: String) -> AttributedString {
    (try? AttributedString(
        markdown: text,
        options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
        ?? AttributedString(text)
}

// MARK: - Multi-inbox

/// GET /api/email/inboxes → one mailbox row (routes/email.ts): the primary
/// Google account (id null) + every linked secondary inbox. Read-only wire —
/// no tokens; addresses come straight from the user's own rows.
struct InboxOption: Codable, Sendable, Identifiable, Hashable {
    let id: String?  // nil = the primary account
    let email: String?
    let kind: String  // "primary" | "linked"
    let needsReconnect: Bool
    /// "GOOGLE" | "NAVER" | … — the server sends it, older builds ignored it.
    /// Optional so a response without the field still decodes.
    let provider: String?
    /// "work" | "personal" | "mixed" — what this mailbox is FOR, declared by
    /// the user (feeds the analysis prompts). Nil = never answered, or an
    /// older server. Optional decode keeps both directions compatible.
    let purpose: String?
    /// The user's short name for the account (MAIL_V3 A2, `label: string | null`).
    /// nil = never named, or an older server.
    var label: String? = nil
    /// false = mail cannot leave from it (the primary address of a person who
    /// never connected Google, or a provider without sending). nil = an older
    /// server does not say.
    var canSend: Bool? = nil

    /// Selector value ("primary" for the nil-id primary row) — matches the
    /// web InboxSelector's value scheme and the API's `inbox=` param.
    var selectionValue: String { id ?? "primary" }
}

/// One IMAP mailbox from GET /api/naver-imap/status (routes/imap-connect.ts).
/// Richer than the inbox selector row — it carries the sync clock — and,
/// unlike /api/email/inboxes, it is not behind the provider-selector flag.
struct ImapAccount: Codable, Sendable, Identifiable, Hashable {
    let email: String
    let host: String?
    let connectedAt: String?
    let lastSyncedAt: String?
    let needsReconnect: Bool

    var id: String { email }
}

struct ImapStatusResponse: Codable, Sendable {
    let connected: Bool
    let accounts: [ImapAccount]?
    /// False while the provider's connect route is closed to this user (its
    /// flag or cohort is off) and only the way out — status and disconnect —
    /// is open (routes/imap-connect.ts). Absent from an older server.
    var connectOpen: Bool? = nil

    /// Whether the connect (and reconnect) form may be offered: an older
    /// server that does not say counts as open.
    var acceptsConnects: Bool { connectOpen != false }

    /// Accounts, tolerating an older server that only sent the single-account
    /// shape (`connected` + `email`).
    func resolvedAccounts(fallbackEmail: String?) -> [ImapAccount] {
        if let accounts, !accounts.isEmpty { return accounts }
        guard connected, let email = fallbackEmail else { return [] }
        return [
            ImapAccount(
                email: email, host: nil, connectedAt: nil, lastSyncedAt: nil,
                needsReconnect: false)
        ]
    }
}

/// Display label for a mailbox provider. Unknown/absent → a neutral "Mail"
/// rather than a raw enum string leaking into the UI. Pure for the harness.
func providerLabel(_ provider: String?) -> String {
    switch provider?.uppercased() {
    case "GOOGLE": "Gmail"
    case "NAVER": "Naver"
    case "ICLOUD": "iCloud"
    case "OUTLOOK": "Outlook"
    case "DAUM": "Daum"
    case "KAKAO": "Kakao"
    case "YAHOO": "Yahoo"
    case "AOL": "AOL"
    case "FASTMAIL": "Fastmail"
    case "ZOHO": "Zoho"
    // Same brand, its own hosts: the qualifier keeps the two rows apart.
    case "ZOHOPRO": L("account.zohopro.name")
    default: L("inbox.provider.generic")
    }
}

/// Whether an IMAP connect form may be submitted: an address that looks like
/// one, and an app password within the server's 4…200 characters. Permissive
/// on the address (the server verifies with a real LOGIN) but it must not be
/// blank, carry a second recipient, or hold what the server's format refuses
/// (':' and '\\' never reach a row id; 200 characters at most). Pure.
func canSubmitImapConnect(email: String, password: String) -> Bool {
    let mail = email.trimmingCharacters(in: .whitespacesAndNewlines)
    let pass = password.trimmingCharacters(in: .whitespacesAndNewlines)
    guard pass.count >= imapPasswordMin, password.count <= imapFieldMax else { return false }
    guard mail.count <= imapFieldMax else { return false }
    let refused: Set<Character> = [",", " ", ":", "\\", "\t", "\n"]
    guard !mail.contains(where: { refused.contains($0) }) else { return false }
    let parts = mail.split(separator: "@", omittingEmptySubsequences: false)
    guard parts.count == 2, !parts[0].isEmpty else { return false }
    let domain = parts[1]
    return domain.contains(".") && !domain.hasPrefix(".") && !domain.hasSuffix(".")
}

/// The server's connect schema bounds (routes/imap-connect.ts connectBodySchema).
private let imapPasswordMin = 4
private let imapFieldMax = 200

/// GET /api/email/inboxes response envelope.
struct InboxesResponse: Codable, Sendable {
    let inboxes: [InboxOption]
    /// The user's declared company email domains — a sender on one is 회사
    /// as a recorded fact. Optional decode: an older server omits it.
    let companyDomains: [String]?
    /// The user's own words about what matters ("investor mail first") —
    /// read by the lane judge and the analysis. Optional decode.
    let priorities: String?
}

/// Consumer mail providers — never a company, never prefilled as one.
/// Mirrors PUBLIC_MAIL_DOMAINS in the API's company-domains.ts; the server
/// re-validates, this list only decides what to SUGGEST.
let publicMailDomains: Set<String> = [
    "gmail.com", "googlemail.com", "naver.com", "daum.net", "hanmail.net", "kakao.com",
    "nate.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com",
    "yahoo.co.jp", "icloud.com", "me.com", "mac.com", "proton.me", "protonmail.com",
    "qq.com", "163.com", "126.com",
]

/// The account's own domain as the prefill for the company-domain question
/// — nil for public providers (no guess to offer). Pure.
func suggestedCompanyDomain(for email: String?) -> String? {
    guard let email, let at = email.lastIndex(of: "@") else { return nil }
    let domain = email[email.index(after: at)...].trimmingCharacters(in: .whitespaces).lowercased()
    guard domain.contains("."), !publicMailDomains.contains(domain) else { return nil }
    return domain
}

/// What the user typed in the domains field → the list the API validates.
/// Splits on commas, whitespace and newlines; the server does the real
/// validation (hostname shape, public providers, cap). Pure.
func parseCompanyDomainsInput(_ text: String) -> [String] {
    text.split(whereSeparator: { $0 == "," || $0.isWhitespace || $0.isNewline })
        .map { String($0) }
        .filter { !$0.isEmpty }
}

/// `inbox=` query value for a mail-list fetch: "all" (or blank) sends nothing —
/// the server treats an absent param as every inbox. Pure.
func inboxQueryParam(selected: String) -> String? {
    (selected.isEmpty || selected == "all") ? nil : selected
}

/// Mailbox list path: search plus the optional per-inbox scope. Both values
/// are percent-encoded to alphanumerics (server decodes; hyphenated linked
/// ids survive the round trip). Pure for testing.
func emailSearchPath(query: String, selectedInbox: String) -> String {
    let encoded = query.trimmingCharacters(in: .whitespaces)
        .addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
    let base = "/api/email?search=\(encoded)"
    guard let inbox = inboxQueryParam(selected: selectedInbox),
          let enc = inbox.addingPercentEncoding(withAllowedCharacters: .alphanumerics)
    else { return base }
    return base + "&inbox=\(enc)"
}

/// Firewall queue path with the optional per-inbox scope: "all" (or blank)
/// sends no `inbox=` — the server treats an absent `inbox=` as every inbox
/// (routes/firewall.ts mirrors routes/email.ts's param). Encoded like
/// emailSearchPath so hyphenated linked ids survive the round trip.
/// `lang` is the app UI language: the server renders template tier reasons in
/// it instead of the stored notification language. Pure.
func firewallPath(selected: String, lang: String) -> String {
    var query = [langQueryItem(lang)]
    if let inbox = inboxQueryParam(selected: selected),
       let enc = inbox.addingPercentEncoding(withAllowedCharacters: .alphanumerics) {
        query.insert("inbox=\(enc)", at: 0)
    }
    return "/api/inbox/firewall?" + query.joined(separator: "&")
}

/// Email detail path. `lang` is the app UI language, so server-composed lines
/// (the needs-reply reason) match the screen. Pure.
func emailDetailPath(id: String, lang: String) -> String {
    "/api/email/\(id)?" + langQueryItem(lang)
}

/// `lang=<code>` for the reader routes; the code is one of AppLanguage's raw
/// values, encoded anyway so a malformed one can never break the query.
func langQueryItem(_ lang: String) -> String {
    "lang=" + (lang.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "en")
}

/// Folder listing path with the per-inbox scope. Unlike firewallPath, "all"
/// is sent EXPLICITLY: a folder's server default is the primary account
/// (older builds only ever read that), and `inbox=all` is what asks it to
/// merge every connected account. Pure for testing.
func mailboxPath(box: MailboxKind, selectedInbox: String, pageToken: String? = nil) -> String {
    let scope = selectedInbox.isEmpty ? "all" : selectedInbox
    var query = URLComponents()
    query.queryItems =
        [URLQueryItem(name: "inbox", value: scope)]
        + (pageToken.map { [URLQueryItem(name: "pageToken", value: $0)] } ?? [])
    return "/api/email/mailbox/\(box.rawValue)?\(query.percentEncodedQuery ?? "")"
}

/// Single-message follow-ups (open, delete the draft) go back to the account
/// the row came from. A row from an older server carries no `inbox` and
/// reads as the primary — the only account that server ever listed.
func mailboxItemQuery(inbox: String?) -> String {
    let scope = (inbox ?? "primary").addingPercentEncoding(withAllowedCharacters: .alphanumerics)
    return "?inbox=\(scope ?? "primary")"
}

/// `GET /api/ops/readiness` — the per-account truth the app can show the user
/// instead of making them guess why mail stopped (founder, 2026-08-10).
struct ReadinessCheck: Decodable, Identifiable, Sendable {
    let key: String
    let label: String
    let status: String
    let message: String
    var id: String { key }
}

struct ReadinessResponse: Decodable, Sendable {
    let status: String
    let checks: [ReadinessCheck]
}

/// The checks worth showing on a small panel, in the order a stuck user needs
/// them: is the mailbox connected, is AI alive, is anything syncing.
func diagnosticHighlights(_ checks: [ReadinessCheck]) -> [ReadinessCheck] {
    let wanted = ["google", "aiProvider", "automations", "push", "db"]
    return wanted.compactMap { key in checks.first { $0.key == key } }
}

/// Caption label for a non-EMAIL firewall item (which has no sender):
/// currently only GitHub notifications reach the desktop board without an
/// email context. nil = render no caption line at all. Pure for the harness.
func sourceBadgeLabel(_ source: String) -> String? {
    source == "GITHUB" ? L("source.github") : nil
}

/// Never-empty sender for a11y label strings ("Snooze message from %@") —
/// a non-EMAIL item has no sender, and interpolating "" read as "Snooze
/// message from" mid-sentence to VoiceOver. Pure for the harness.
func a11ySenderLabel(_ item: FirewallItem) -> String {
    let sender = senderDisplayName(item.email?.from.map(decodeHTMLEntities))
    if !sender.isEmpty { return sender }
    return sourceBadgeLabel(item.source) ?? L("source.unknown")
}

/// Full menu-row label for one inbox: the address, falling back by kind
/// (mirrors the web selector's fallback copy). Pure.
func inboxDisplayLabel(email: String?, kind: String) -> String {
    if let email, !email.isEmpty { return email }
    return kind == "primary" ? L("mail.inboxPrimary") : L("mail.inboxLinked")
}

/// "Sarah Kim <sarah@x.io>" → "Sarah Kim". A mail client shows who wrote to
/// you, not the routing address: the raw form eats a list row and buries the
/// name that identifies the sender. Falls back to the address when there is no
/// display name, and strips the quotes some clients wrap names in. Pure.
func senderDisplayName(_ raw: String?) -> String {
    guard let raw, !raw.isEmpty else { return "" }
    guard let open = raw.lastIndex(of: "<") else {
        return raw.trimmingCharacters(in: .whitespaces)
    }
    let name = raw[raw.startIndex..<open]
        .trimmingCharacters(in: .whitespaces)
        .trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
    if !name.isEmpty { return name }
    // No display name — show the address itself, without the brackets.
    let inside = raw[raw.index(after: open)...].prefix { $0 != ">" }
    return inside.isEmpty ? raw : String(inside)
}

/// Compact mailbox marker — the address's local part ("yong" of "yong@x.io"),
/// capped so a long alias can't stretch a row. nil when unknown/blank. Pure.
func inboxShortName(_ email: String?) -> String? {
    guard let email, !email.isEmpty,
          // omittingEmptySubsequences: false — "@x.io" must yield an EMPTY
          // local part (→ nil), not silently fall through to the domain.
          let local = email.split(separator: "@", omittingEmptySubsequences: false).first,
          !local.isEmpty
    else { return nil }
    return String(local.prefix(14))
}

/// Selector button label: "All inboxes" or the selected address's short name.
/// An unknown selection (stale persisted id) reads as "All inboxes". Pure.
func inboxSelectorLabel(selected: String, inboxes: [InboxOption]) -> String {
    guard let value = inboxQueryParam(selected: selected),
          let match = inboxes.first(where: { $0.selectionValue == value })
    else { return L("mail.allInboxes") }
    return inboxShortName(match.email) ?? inboxDisplayLabel(email: match.email, kind: match.kind)
}

/// Row badge naming the mailbox a message lives on — meaningful only with 2+
/// inboxes (a single-inbox account never shows it). nil linkedId = the
/// primary inbox (the wire's null). Pure.
func inboxRowBadge(linkedId: String?, inboxes: [InboxOption]) -> String? {
    guard inboxes.count >= 2,
          let match = inboxes.first(where: { $0.id == linkedId })
    else { return nil }
    return inboxShortName(match.email)
}

// MARK: - Mailbox search

/// GET /api/email?search= — one row of the searchable mailbox (decodes the
/// subset the desktop list needs; JSONDecoder ignores the rest).
struct EmailSearchItem: Codable, Sendable, Identifiable, Hashable {
    let id: String
    let from: String?
    let subject: String?
    let snippet: String?
    let date: String?
    let isRead: Bool?
    /// null = the primary inbox; a string = the LinkedInboxAccount the message
    /// belongs to (routes/email.ts list mapping) — drives the row's inbox badge.
    let linkedInboxAccountId: String?
}

/// GET /api/email response envelope (subset).
struct EmailSearchResponse: Codable, Sendable {
    let emails: [EmailSearchItem]
    let total: Int
}

/// Search activates at ≥2 non-whitespace characters — a 1-char query would
/// match half the mailbox and thrash the API on every keystroke. Pure.
func isSearchActive(_ query: String) -> Bool {
    query.trimmingCharacters(in: .whitespaces).count >= 2
}

// MARK: - Daily briefing

/// GET /api/briefing/today → { briefing: { content } | null, structured }.
struct TodayBriefing: Codable, Sendable {
    struct Note: Codable, Sendable { let content: String }
    let briefing: Note?
    let structured: BriefingStructure?
}

/// Briefing v2 glanceable layer (pim/briefing-structure.ts): the server
/// computes AND localizes everything — the client only draws. `kind` stays a
/// raw string so unknown future kinds degrade to the free style, not a crash.
struct BriefingStructure: Codable, Sendable, Hashable {
    struct Segment: Codable, Sendable, Hashable {
        let label: String
        let summary: String
        let kind: String  // "busy" | "free" | "off"
    }
    struct Attention: Codable, Sendable, Hashable, Identifiable {
        let rank: Int
        let action: String
        let reason: String
        var id: Int { rank }
    }
    let dateLabel: String
    let headline: String
    let segments: [Segment]
    let curve: [Int]
    let dayStartHour: Int
    let attention: [Attention]
}

/// One-line preview of the briefing note for Today: strip markdown
/// bold, collapse whitespace/newlines to single spaces, cap length. nil when
/// there's nothing to show. Pure for testing.
func briefingPreview(_ content: String?) -> String? {
    guard let content else { return nil }
    let stripped = content.replacingOccurrences(of: "*", with: "")
    let collapsed = stripped.split(whereSeparator: { $0.isWhitespace || $0.isNewline })
        .joined(separator: " ")
    let trimmed = collapsed.trimmingCharacters(in: .whitespaces)
    if trimmed.isEmpty { return nil }
    return String(trimmed.prefix(140))
}

// MARK: - Calendar (today column)

/// One calendar event as serialized by /api/calendar (prisma row → ISO dates).
struct CalendarEventWire: Codable, Sendable, Identifiable, Hashable {
    let id: String
    let title: String
    let startTime: String
    let endTime: String
    let location: String?
    let meetingLink: String?
    let allDay: Bool
    /// `true` on a linked calendar's event, a read-only mirror the server refuses
    /// to edit or delete (409; step C7). Absent on every other row and on an older
    /// server, so it is optional: a row without it still decodes, and is editable.
    var readOnly: Bool?
    /// The linked account's email (`sourceLabel`), on a linked event only.
    var sourceLabel: String?
    /// How many people the invite lists; nil when unknown or from an older server.
    var attendeeCount: Int?
}

/// False for a linked calendar's event: Klorn holds read access there only, and the
/// next sync would undo an edit or bring a deleted event back. Edit and delete are
/// not offered (the server answers 409 anyway).
func calendarEventIsEditable(_ event: CalendarEventWire) -> Bool {
    event.readOnly != true
}

/// The small source label beside a read-only event: the linked account's email,
/// else "Linked". Nil for an editable event, which has no source to call out.
func calendarEventSourceLabel(_ event: CalendarEventWire) -> String? {
    guard !calendarEventIsEditable(event) else { return nil }
    let email = event.sourceLabel?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return email.isEmpty ? L("cal.source.linked") : email
}

/// GET /api/calendar?days=N → { events } (routes/calendar.ts list). Same wire
/// rows as the today summary; CalendarEventWire ignores the extra fields.
struct CalendarListResponse: Codable, Sendable {
    let events: [CalendarEventWire]
}

// MARK: - Calendar grid math (real calendar views, 2026-08-26)

/// Local-day bucket key ("2026-08-26"). LOCAL calendar deliberately: an event
/// at 26일 01:00 KST is a 26일 event to the user even though its UTC instant
/// is the 25th — bucketing by ISO prefix put events on the wrong day once
/// already (weekly-report dayKey trap, 2026-08-22).
func localDayKey(_ date: Date, calendar: Calendar = DisplayTimeZone.calendar) -> String {
    let c = calendar.dateComponents([.year, .month, .day], from: date)
    return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
}

/// The dates a month grid draws: complete weeks from the week containing the
/// 1st through the week containing the last day, honoring the calendar's own
/// firstWeekday (Sunday-first in ko/en_US, Monday-first in de/fr). Count is
/// always a multiple of 7; dates outside the month are included (drawn dim).
/// Pure for the harness.
func monthGridDays(year: Int, month: Int, calendar: Calendar = DisplayTimeZone.calendar) -> [Date] {
    var comps = DateComponents()
    comps.year = year
    comps.month = month
    comps.day = 1
    guard let first = calendar.date(from: comps),
          let range = calendar.range(of: .day, in: .month, for: first),
          let last = calendar.date(byAdding: .day, value: range.count - 1, to: first)
    else { return [] }

    func startOfWeek(_ date: Date) -> Date {
        let weekday = calendar.component(.weekday, from: date)
        let offset = (weekday - calendar.firstWeekday + 7) % 7
        return calendar.date(byAdding: .day, value: -offset, to: calendar.startOfDay(for: date))
            ?? date
    }
    let gridStart = startOfWeek(first)
    guard let lastWeekStart = calendar.date(
        byAdding: .day, value: 0, to: startOfWeek(last)),
        let gridEnd = calendar.date(byAdding: .day, value: 6, to: lastWeekStart)
    else { return [] }

    var days: [Date] = []
    var cursor = gridStart
    while cursor <= gridEnd {
        days.append(cursor)
        guard let next = calendar.date(byAdding: .day, value: 1, to: cursor) else { break }
        cursor = next
    }
    return days
}

/// The seven dates of the week containing `date`, from the calendar's own
/// firstWeekday (Sunday-first ko/en_US, Monday-first de/fr). Pure.
func weekDays(containing date: Date, calendar: Calendar = DisplayTimeZone.calendar) -> [Date] {
    let weekday = calendar.component(.weekday, from: date)
    let offset = (weekday - calendar.firstWeekday + 7) % 7
    guard let start = calendar.date(
        byAdding: .day, value: -offset, to: calendar.startOfDay(for: date))
    else { return [] }
    return (0..<7).compactMap { calendar.date(byAdding: .day, value: $0, to: start) }
}

/// A spanning event is drawn on at most this many days — a malformed or
/// absurd end date must not turn one row into thousands of chips.
let maxSpannedDays = 60

/// Every day an event covers, start day first (2026-09-10: a multi-day
/// event used to bucket on its start day only). Timed events span the LOCAL
/// days of [start, end) — an end exactly at local midnight adds no day.
/// All-day rows are DATE-based (Google: end exclusive) and are read as UTC
/// dates, so a KST reader never gets a phantom extra day from the 09:00
/// local instant. Malformed start → no days (the event is dropped, never a
/// crash); malformed end → the start day alone.
func eventDayKeys(_ event: CalendarEventWire, calendar: Calendar = DisplayTimeZone.calendar) -> [String] {
    let withMillis = ISO8601DateFormatter()
    withMillis.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let plain = ISO8601DateFormatter()
    func parse(_ iso: String) -> Date? { withMillis.date(from: iso) ?? plain.date(from: iso) }
    guard let start = parse(event.startTime) else { return [] }
    var cal = calendar
    if event.allDay, let utc = TimeZone(identifier: "UTC") { cal.timeZone = utc }
    guard let end = parse(event.endTime), end > start else {
        return [localDayKey(start, calendar: cal)]
    }
    var keys: [String] = []
    var day = cal.startOfDay(for: start)
    while day < end, keys.count < maxSpannedDays {
        keys.append(localDayKey(day, calendar: cal))
        guard let next = cal.date(byAdding: .day, value: 1, to: day) else { break }
        day = next
    }
    return keys
}

/// The day an event starts on — what a chip on a later day is "continued"
/// against. nil when the start is malformed.
func eventStartDayKey(_ event: CalendarEventWire, calendar: Calendar = DisplayTimeZone.calendar) -> String? {
    eventDayKeys(event, calendar: calendar).first
}

/// The order a day's events are drawn in: all-day rows first (they frame
/// the day), then by start time. Stable for equal keys. Pure.
func sortedForDay(_ events: [CalendarEventWire]) -> [CalendarEventWire] {
    events.sorted { ($0.allDay ? 0 : 1, $0.startTime) < ($1.allDay ? 0 : 1, $1.startTime) }
}

/// Events bucketed by day — a spanning event appears under EVERY day it
/// covers (see eventDayKeys). A malformed startTime drops that event.
func eventsByDay(
    _ events: [CalendarEventWire], calendar: Calendar = DisplayTimeZone.calendar
) -> [String: [CalendarEventWire]] {
    var out: [String: [CalendarEventWire]] = [:]
    for event in events {
        for key in eventDayKeys(event, calendar: calendar) {
            out[key, default: []].append(event)
        }
    }
    return out
}

// MARK: - Calendar editing (2026-09-11)

/// What the editor holds. Timed: two instants. All-day: the LOCAL days the
/// user picked, `end` INCLUSIVE (the last day shown) — the wire's exclusive
/// end is made in calendarEventPayload.
struct CalendarEventDraft: Equatable, Sendable {
    var title: String
    var allDay: Bool
    var start: Date
    var end: Date
    var location: String
}

/// POST /api/calendar and PATCH /api/calendar/:id body.
struct CalendarEventPayload: Encodable, Equatable, Sendable {
    let title: String
    let startTime: String
    let endTime: String
    let location: String
    let allDay: Bool
}

/// Wire body for a draft. Timed → UTC instants. All-day → the picked LOCAL
/// dates as UTC-midnight ISO with an EXCLUSIVE end (the API and Google read
/// all-day times as dates off the string): a one-day event on the 24th is
/// 24T00:00Z … 25T00:00Z. Pure.
func calendarEventPayload(
    _ draft: CalendarEventDraft, calendar: Calendar = DisplayTimeZone.calendar
) -> CalendarEventPayload {
    let title = draft.title.trimmingCharacters(in: .whitespacesAndNewlines)
    let location = draft.location.trimmingCharacters(in: .whitespacesAndNewlines)
    if draft.allDay {
        let lastDay = calendar.startOfDay(for: max(draft.end, draft.start))
        let endExclusive = calendar.date(byAdding: .day, value: 1, to: lastDay) ?? lastDay
        return CalendarEventPayload(
            title: title,
            startTime: "\(localDayKey(draft.start, calendar: calendar))T00:00:00.000Z",
            endTime: "\(localDayKey(endExclusive, calendar: calendar))T00:00:00.000Z",
            location: location, allDay: true)
    }
    let iso = ISO8601DateFormatter()
    iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return CalendarEventPayload(
        title: title, startTime: iso.string(from: draft.start), endTime: iso.string(from: draft.end),
        location: location, allDay: false)
}

/// Saveable: a title, and a timed end after the start (all-day: the last
/// day is not before the first). Pure.
func calendarDraftIsValid(_ draft: CalendarEventDraft, calendar: Calendar = DisplayTimeZone.calendar) -> Bool {
    guard !draft.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
    if draft.allDay {
        return calendar.startOfDay(for: draft.end) >= calendar.startOfDay(for: draft.start)
    }
    return draft.end > draft.start
}

/// A draft from an existing event, for editing. All-day: the wire's UTC
/// dates become local days, and the exclusive end becomes the inclusive
/// last day the editor shows. nil when a time is malformed. Pure.
func calendarDraft(from event: CalendarEventWire, calendar: Calendar = DisplayTimeZone.calendar) -> CalendarEventDraft? {
    let withMillis = ISO8601DateFormatter()
    withMillis.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let plain = ISO8601DateFormatter()
    func parse(_ iso: String) -> Date? { withMillis.date(from: iso) ?? plain.date(from: iso) }
    guard let start = parse(event.startTime), let end = parse(event.endTime) else { return nil }
    if event.allDay, let utcZone = TimeZone(identifier: "UTC") {
        var utc = calendar
        utc.timeZone = utcZone
        let startDay = calendar.date(from: utc.dateComponents([.year, .month, .day], from: start)) ?? start
        let endExclusive = calendar.date(from: utc.dateComponents([.year, .month, .day], from: end)) ?? end
        let lastDay = calendar.date(byAdding: .day, value: -1, to: endExclusive) ?? endExclusive
        return CalendarEventDraft(
            title: event.title, allDay: true, start: startDay, end: max(lastDay, startDay),
            location: event.location ?? "")
    }
    return CalendarEventDraft(
        title: event.title, allDay: false, start: start, end: end, location: event.location ?? "")
}

/// A fresh draft on a day: the next full hour today, 09:00 on any other
/// day, one hour long. Pure.
func newCalendarDraft(on day: Date, now: Date = Date(), calendar: Calendar = DisplayTimeZone.calendar) -> CalendarEventDraft {
    var comps = calendar.dateComponents([.year, .month, .day], from: day)
    comps.hour = calendar.isDate(day, inSameDayAs: now)
        ? min(calendar.component(.hour, from: now) + 1, 23) : 9
    comps.minute = 0
    let start = calendar.date(from: comps) ?? day
    let end = calendar.date(byAdding: .hour, value: 1, to: start) ?? start
    return CalendarEventDraft(title: "", allDay: false, start: start, end: end, location: "")
}

/// GET /api/calendar/today/summary.
struct TodaySummary: Codable, Sendable {
    let total: Int
    let current: CalendarEventWire?
    let upcoming: [CalendarEventWire]
    let nextEvent: CalendarEventWire?
}

/// "05:00–06:30" / "All day" — local-time label for an event row. Malformed
/// ISO degrades to an empty string (row shows just the title), never a crash.
/// Calendar injectable so the harness pins the math in UTC.
func eventTimeLabel(
    startISO: String,
    endISO: String,
    allDay: Bool,
    calendar: Calendar = DisplayTimeZone.calendar
) -> String {
    if allDay { return L("calendar.allDay") }
    // Both ISO shapes: the API's toISOString() carries millis, hand-written
    // rows (fixtures, older clients) do not — a missing time label on a
    // timed event is a real information gap, not a style choice.
    let withMillis = ISO8601DateFormatter()
    withMillis.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let plain = ISO8601DateFormatter()
    func parse(_ iso: String) -> Date? { withMillis.date(from: iso) ?? plain.date(from: iso) }
    guard let start = parse(startISO), let end = parse(endISO) else { return "" }
    func hhmm(_ date: Date) -> String {
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
    }
    return "\(hhmm(start))–\(hhmm(end))"
}

/// Right-aligned time for a mail row — the reference triage clients put a
/// received time on every row and its absence here was an information gap,
/// not a style choice (design pass 2026-08-25). Three grains, like theirs:
/// today → clock time, this year → month + day, older → adds the year.
/// Malformed ISO degrades to an empty string (row shows no time), never a
/// crash. Calendar + locale injectable so the harness pins the math in UTC.
/// `relativeDays` (offscreen preview renders only, see `MailClock`) swaps the
/// past week's month + day for "Yesterday" or the weekday.
func mailTimeLabel(
    iso: String?,
    now: Date,
    calendar: Calendar = DisplayTimeZone.calendar,
    locale: Locale = L10n.activeLocale,
    relativeDays: Bool = false
) -> String {
    guard let iso else { return "" }
    let withMillis = ISO8601DateFormatter()
    withMillis.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let plain = ISO8601DateFormatter()  // tolerate writers that omit millis
    guard let date = withMillis.date(from: iso) ?? plain.date(from: iso) else { return "" }

    let formatter = DateFormatter()
    formatter.calendar = calendar
    formatter.timeZone = calendar.timeZone
    formatter.locale = locale
    if calendar.isDate(date, inSameDayAs: now) {
        formatter.setLocalizedDateFormatFromTemplate("HHmm")
    } else if relativeDays,
              let day = relativeDayLabel(date, now: now, calendar: calendar, locale: locale) {
        return day
    } else if calendar.component(.year, from: date) == calendar.component(.year, from: now) {
        formatter.setLocalizedDateFormatFromTemplate("MMMd")
    } else {
        formatter.setLocalizedDateFormatFromTemplate("yMMMd")
    }
    return formatter.string(from: date)
}

// MARK: - Label categories (mail-first shell, 2026-08-27)

/// The sidebar's 카테고리, by what a mail IS rather than how loudly it
/// reaches you (founder 2026-08-27: categories should follow the labeling).
/// Same vocabulary as the row chips and as Gmail's own tabs, so the words
/// cost nothing to learn. The lanes — the attention axis — stay one click
/// away behind the 레인 disclosure and on every row as a chip.
enum LabelFilter: String, CaseIterable, Sendable, Identifiable {
    /// No category claim at all — mail from people, unclassified.
    case personal
    // The judge's verdicts (2026-08-27, founder: "더 디테일하고 정확하게") —
    // who the sender IS, read from the mail itself by the classifier.
    case company = "internal"
    case customer
    case investor
    case system
    /// Receipts / invoices / payment notices (the summarize pass's billing).
    case billing
    // Gmail's tabs.
    case promotions
    case social
    case updates
    case forums
    /// A sender the user has never replied to (and no category claim).
    case firstContact
    /// The reply axis (2026-09-14): a reply is owed and none went out
    /// through Klorn. Reads `replyState`, not the relationship signal.
    case needsReply

    var id: String { rawValue }

    var label: String {
        switch self {
        case .personal: L("label.personal")
        case .company: L("chip.internal")
        case .customer: L("chip.customer")
        case .investor: L("chip.investor")
        case .system: L("chip.system")
        case .billing: L("chip.billing")
        case .promotions: L("chip.promotions")
        case .social: L("chip.social")
        case .updates: L("chip.updates")
        case .forums: L("chip.forums")
        case .firstContact: L("chip.first")
        case .needsReply: L("chip.needsReply")
        }
    }

    var icon: String {
        switch self {
        case .personal: "person"
        case .company: "building.2"
        case .customer: "person.crop.circle.badge.checkmark"
        case .investor: "chart.line.uptrend.xyaxis"
        case .system: "gearshape"
        case .billing: "creditcard"
        case .promotions: "tag"
        case .social: "person.2"
        case .updates: "bell"
        case .forums: "bubble.left.and.bubble.right"
        case .firstContact: "hand.wave"
        case .needsReply: "arrowshape.turn.up.left"
        }
    }

    /// Whether an item belongs to this category — driven entirely by the
    /// row's recorded signal, the same fact the chip renders, so the filter
    /// can never disagree with what the row says about itself. Pure for the
    /// harness.
    func matches(_ signal: RowSignal?, replyState: String? = nil) -> Bool {
        switch self {
        case .personal:
            // Anything without a category claim (judge or Gmail).
            if case .category = signal { return false }
            return true
        case .company, .customer, .investor, .system, .billing,
             .promotions, .social, .updates, .forums:
            return signal == .category(rawValue)
        case .firstContact: return signal == .first
        case .needsReply: return replyState == "needsReply"
        }
    }
}

extension FirewallResponse {
    /// The chronological inbox, narrowed to one label category. Counting and
    /// filtering share this so the sidebar number always equals what a click
    /// shows (both run over the fetched window, never a separate DB count).
    func items(matching filter: LabelFilter) -> [FirewallItem] {
        itemsByTime.filter { filter.matches($0.email?.signal, replyState: $0.email?.replyState) }
    }
}

// MARK: - Mailbox folders (Sent / Drafts / Archived)

/// The standard mail-client folders (desktop shell restructure, 2026-08-26).
/// Raw values are the API's box names — GET /api/email/mailbox/:box.
enum MailboxKind: String, CaseIterable, Sendable, Identifiable {
    case drafts
    case sent
    case archived

    var id: String { rawValue }

    var label: String { L("mailbox.\(rawValue)") }

    var icon: String {
        switch self {
        case .drafts: "doc.badge.ellipsis"
        case .sent: "paperplane"
        case .archived: "archivebox"
        }
    }
}

/// One row of a live folder listing. Mirrors MailboxItemWire (gmail-mailbox.ts).
struct MailboxItem: Codable, Sendable, Identifiable, Hashable {
    let gmailId: String
    let threadId: String?
    let subject: String
    let from: String
    let to: String
    let snippet: String
    let receivedAt: String
    let isRead: Bool
    /// "primary" or a linked inbox id — which account issued this Gmail id,
    /// so opening / deleting goes back to the same account. Optional: an
    /// older server omits it, and that reads as the primary.
    let inbox: String?

    var id: String { gmailId }
}

/// One thread I am waiting on — the latest thing I sent, unanswered
/// (GET /api/email/waiting-on, mirrors WaitingOnItemWire).
struct WaitingOnItem: Codable, Sendable, Identifiable, Hashable {
    let gmailId: String
    let threadId: String
    let to: String
    let subject: String
    /// ISO — when I sent it.
    let sentAt: String
    let daysWaiting: Int
    /// "primary" | linked inbox id — where the live read must go.
    let inbox: String

    var id: String { gmailId }

    /// The live-read row for this thread: my sent message, opened through
    /// the same folder path the Sent list uses.
    var asMailboxItem: MailboxItem {
        MailboxItem(
            gmailId: gmailId, threadId: threadId, subject: subject, from: "", to: to,
            snippet: "", receivedAt: sentAt, isRead: true, inbox: inbox)
    }
}

struct WaitingOnResponse: Codable, Sendable {
    let items: [WaitingOnItem]
    let minDays: Int
}

struct MailboxListResponse: Codable, Sendable {
    struct Payload: Codable, Sendable {
        let items: [MailboxItem]
        /// Opaque Gmail cursor for the next page; nil on the final page (and
        /// on older servers, which simply omit it — no "load more" then).
        let nextPageToken: String?
        let demo: Bool
    }

    let success: Bool
    let data: Payload
}

/// GET /api/email/live/:gmailId — full detail for a folder row (these
/// messages are not in the local mirror, so GET /:id can never serve them).
struct LiveEmailDetail: Codable, Sendable {
    struct Payload: Codable, Sendable {
        let gmailId: String
        let threadId: String?
        let subject: String
        let from: String
        let to: String
        let cc: String
        let snippet: String
        let body: String
        /// Server-sanitized HTML (same sanitizer as the mirror detail route);
        /// nil for plain mail — `body` stays authoritative there.
        let renderHtml: String?
        let receivedAt: String
        let isRead: Bool
    }

    let success: Bool
    let data: Payload
}

// MARK: - Billing usage (ACCOUNT gauge)

/// GET /api/billing/models → the slice the desktop renders (daily AI quota).
struct BillingStatusWire: Codable, Sendable {
    struct Usage: Codable, Sendable {
        let rpmUsed: Int
        let rpmCap: Int
        let dailyUsed: Int
        let dailyCap: Int
    }

    let usage: Usage
}

/// Gauge fill 0…1, clamped; a zero/negative cap renders empty, never NaN.
func usageFillFraction(used: Int, cap: Int) -> Double {
    guard cap > 0 else { return 0 }
    return min(1, max(0, Double(used) / Double(cap)))
}

/// "137 / 500 today" — count label paired with the gauge (WCAG 1.4.1: the
/// signal is never conveyed by the bar alone).
func usageLabel(used: Int, cap: Int) -> String {
    "\(used) / \(cap) today"
}

/// Card footer link mirroring the reference video's "Show all N sessions" —
/// nil (hidden) unless more PUSH items wait behind the current card.
func showAllLabel(pendingCount: Int) -> String? {
    pendingCount > 0 ? "Show all \(pendingCount + 1)" : nil
}

// MARK: - Reply options (reading-pane quick reply)

/// One of the 3 tone-differentiated drafts from POST /api/email/:id/reply-options.
/// Mirrors packages/contract reply-options.ts — the array order (accept /
/// decline / info) is wire contract: the reading pane binds keys 1/2/3 positionally.
struct ReplyOption: Codable, Sendable, Hashable {
    let tone: String
    let body: String

    /// Display chip for the tone; unknown tones fall back to the capitalized raw
    /// value so a server-side tone addition degrades gracefully.
    var toneLabel: String {
        switch tone {
        case "accept": return L("reply.tone.accept")
        case "decline": return L("reply.tone.decline")
        case "info": return L("reply.tone.info")
        default: return tone.capitalized
        }
    }
}

/// POST /api/email/:id/reply-options response.
struct ReplyOptionsResponse: Codable, Sendable {
    let to: String
    let subject: String
    let options: [ReplyOption]
}

// MARK: - Snooze options

/// User-selectable snooze targets for a PUSH item; each resolves to a concrete
/// resurface time the server honours (POST /snooze accepts any ISO `snoozeUntil`).
/// Pure (Date/Calendar in) so the self-check harness can assert the math.
enum SnoozeOption: String, CaseIterable, Identifiable, Sendable {
    case oneHour, thisEvening, tomorrow, nextWeek

    var id: String { rawValue }

    var label: String {
        switch self {
        case .oneHour: return L("snooze.oneHour")
        case .thisEvening: return L("snooze.thisEvening")
        case .tomorrow: return L("snooze.tomorrow")
        case .nextWeek: return L("snooze.nextWeek")
        }
    }

    /// The concrete resurface time — always strictly in the future. An option whose
    /// natural time has already passed today rolls to its next sensible occurrence.
    func resurface(from now: Date = Date(), calendar: Calendar = DisplayTimeZone.calendar) -> Date {
        switch self {
        case .oneHour:
            return calendar.date(byAdding: .hour, value: 1, to: now) ?? now
        case .thisEvening:
            let sixToday = calendar.date(bySettingHour: 18, minute: 0, second: 0, of: now) ?? now
            if sixToday > now { return sixToday }
            // Already past 6pm → roll to tomorrow evening so it's never in the past.
            let tomorrow = calendar.date(byAdding: .day, value: 1, to: now) ?? now
            return calendar.date(bySettingHour: 18, minute: 0, second: 0, of: tomorrow) ?? tomorrow
        case .tomorrow:
            let tomorrow = calendar.date(byAdding: .day, value: 1, to: now) ?? now
            return calendar.date(bySettingHour: 9, minute: 0, second: 0, of: tomorrow) ?? tomorrow
        case .nextWeek:
            // 09:00 the next Monday (weekday 2, Gregorian) strictly after `now`.
            let monday9 = DateComponents(hour: 9, minute: 0, second: 0, weekday: 2)
            return calendar.nextDate(after: now, matching: monday9, matchingPolicy: .nextTime)
                ?? (calendar.date(byAdding: .day, value: 7, to: now) ?? now)
        }
    }
}

// MARK: - Auth (desktop nonce-poll flow)

struct DesktopNonce: Codable, Sendable {
    let nonce: String
}

/// GET /api/auth/desktop-token/:nonce → 200 {status:"ok",token} | 202 {status:"pending"}.
struct DesktopTokenResponse: Codable, Sendable {
    let status: String
    let token: String?
}

/// Tool identifiers → the words the UI shows, in the UI language (audit M3:
/// "Send Email" was English inside the Korean app). The keys and their
/// translations are the web's `tool.label.*` set
/// (packages/web/src/lib/locales), so both clients say the same thing.
enum ToolLabels {
    /// Tools with a `tool.label.<name>` string in every lproj.
    static let known: Set<String> = [
        "send_email", "draft_reply", "reply_to_email", "archive_email", "delete_email",
        "mark_read", "create_event", "delete_event", "schedule_meeting", "create_contact",
        "update_contact", "delete_contact", "create_note", "delete_note", "create_task",
        "delete_task", "record_skill", "execute_skill", "classify_emails",
    ]

    /// Server spellings of the same action.
    static let aliases: [String: String] = [
        "create_calendar_event": "create_event",
        "trash_email": "delete_email",
        "create_draft": "draft_reply",
        "draft_email": "draft_reply",
    ]

    /// Approving these sends mail now.
    static let mailSending: Set<String> = ["send_email", "reply_to_email"]

    static func key(for toolName: String) -> String? {
        let name = aliases[toolName] ?? toolName
        return known.contains(name) ? "tool.label.\(name)" : nil
    }

    /// Unknown tools degrade to a de-underscored form instead of being
    /// hidden: an action the user can't identify is still an action they
    /// must be able to decline.
    static func title(for toolName: String) -> String {
        if let key = key(for: toolName) { return L(key) }
        let words = toolName.split(separator: "_").map(\.capitalized).joined(separator: " ")
        return words.isEmpty ? L("tool.label.unknown") : words
    }
}
