import Foundation
import SwiftUI

// Mail v3 on the Mac (mail.md §6.3, phases M1–M6), behind MAIL_V3. The pure
// rules: what a compact row shows, which lane Mail opens on, how the lane
// switcher cycles, how a held send is read and undone, how the search chips
// edit the `?q=` string, which account a new mail is sent from. Pinned by
// `SelfCheckMailV3.swift`; the views and the store only apply them.

enum MailV3Rules {
    // MARK: Flag

    /// `defaults write <bundle id> klorn.mailV3 -bool YES|NO` forces Mail v3
    /// on or off for this Mac. Absent: the server's `mailV3` decides.
    static let overrideKey = "klorn.mailV3"

    static func isOn(flags: ClientFlags, override: Bool?) -> Bool {
        override ?? flags.mailV3
    }

    static func localOverride(_ defaults: UserDefaults = .standard) -> Bool? {
        defaults.object(forKey: overrideKey) as? Bool
    }

    // MARK: Density (M1)

    /// Compact (one 36pt line) is the desktop default; Default is the
    /// two-line 52pt row. View ▸ Density and the lane bar's ⋯ switch it.
    enum Density: String, CaseIterable, Sendable {
        case compact, standard

        var title: String { L(self == .compact ? "mail.v3.density.compact" : "mail.v3.density.default") }
    }

    static let densityKey = "klorn.mail.density"

    static func density(stored: String?) -> Density {
        stored.flatMap(Density.init(rawValue:)) ?? .compact
    }

    static func rowHeight(_ density: Density) -> CGFloat {
        let metrics = Theme.Density.mac.metrics
        switch density {
        case .compact: return metrics.mailRowOneLineHeight ?? metrics.mailRowHeight
        case .standard: return metrics.mailRowHeight
        }
    }

    /// The sender column of a compact row (§7.1: w 180).
    static let senderWidth: CGFloat = 180

    // MARK: Account chip (M1, §7.1 `[Acct]`)

    struct AccountChip: Equatable, Sendable {
        let monogram: String
        let label: String
        let needsReconnect: Bool
    }

    static let chipLabelMax = 10

    /// The account's name: its label, else the Gmail local part, else the
    /// provider's name (README §2.1: no colour swatches, labels only).
    static func accountName(_ inbox: InboxOption) -> String {
        if let label = inbox.label?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty {
            return label
        }
        let local = localPart(inbox.email)
        let provider = (inbox.provider ?? "GOOGLE").uppercased()
        if provider == "GOOGLE", !local.isEmpty { return local }
        if inbox.provider != nil { return sourceName(provider: inbox.provider) }
        return local.isEmpty ? L("mail.v3.account.primary") : local
    }

    static func localPart(_ address: String?) -> String {
        guard let address else { return "" }
        return address.split(separator: "@", maxSplits: 1).first.map(String.init) ?? ""
    }

    /// One or two letters: the initials of a two-word name, else its first two.
    static func monogram(_ name: String) -> String {
        let words = name.split { $0 == " " || $0 == "." || $0 == "-" || $0 == "_" }
        let initials = words.prefix(2).compactMap(\.first)
        let mono = initials.count >= 2 ? String(initials) : String(name.prefix(2))
        return mono.uppercased()
    }

    static func truncated(_ text: String, max: Int) -> String {
        text.count <= max ? text : String(text.prefix(max - 1)) + "…"
    }

    /// The chip for mail on `accountId` (nil = the primary account). Hidden
    /// with one account: there is nothing to tell apart.
    static func accountChip(accountId: String?, address: String?, inboxes: [InboxOption]) -> AccountChip? {
        guard inboxes.count >= 2 else { return nil }
        if let inbox = inboxes.first(where: { $0.id == accountId }) {
            let name = accountName(inbox)
            return AccountChip(
                monogram: monogram(name), label: truncated(name, max: chipLabelMax),
                needsReconnect: inbox.needsReconnect)
        }
        let name = localPart(address)
        guard !name.isEmpty else { return nil }
        return AccountChip(monogram: monogram(name), label: truncated(name, max: chipLabelMax), needsReconnect: false)
    }

    // MARK: Entry lane and the lane switcher (M2, MD-1)

    /// The lanes Mail may open on, loudest first. SILENT is never an entry.
    static let entryOrder: [Tier] = [.push, .meeting, .queue, .info]

    /// The first lane holding mail (PUSH first); QUEUE when all are empty.
    static func firstNonEmptyLane(count: (Tier) -> Int) -> Tier {
        entryOrder.first { count($0) > 0 } ?? .queue
    }

    /// Only a plain arrival is redirected: a deep link (a lane, a label, a
    /// selected mail) keeps where it pointed.
    static func redirectsEntry(mode: ListMode, hasSelection: Bool) -> Bool {
        !hasSelection && (mode == NavRules.defaultMailMode || mode == .inbox)
    }

    /// `[` / `]` and ⌘[ / ⌘]: the switcher's segments in order, wrapping.
    static let cycle: [LaneFilter] = [.push, .meeting, .queue, .info, .all]

    static func cycled(from current: LaneFilter?, step: Int) -> LaneFilter {
        guard let current, let index = cycle.firstIndex(of: current) else {
            return step >= 0 ? cycle[0] : cycle[cycle.count - 1]
        }
        let n = cycle.count
        return cycle[((index + step) % n + n) % n]
    }

    /// The empty lane's "Next: INFO · 12": the next lane after it that
    /// holds mail, wrapping; nil when every lane is clear.
    static func nextLane(after tier: Tier, count: (Tier) -> Int) -> Tier? {
        guard let index = entryOrder.firstIndex(of: tier) else {
            return entryOrder.first { count($0) > 0 }
        }
        let rotated = Array(entryOrder[(index + 1)...]) + Array(entryOrder[..<index])
        return rotated.first { count($0) > 0 }
    }

    struct LaneCount: Equatable, Sendable {
        let unread: Int
        let total: Int
    }

    static func laneCount(_ items: [FirewallItem], opened: Set<String>) -> LaneCount {
        LaneCount(
            unread: items.filter { WindowRowRules.unread($0.email, opened: opened) == true }.count,
            total: items.count)
    }

    /// The segment's spoken value: "2 unread, 34 in total".
    static func laneCountA11y(_ count: LaneCount) -> String {
        L("mail.v3.lane.count.a11y", count.unread, count.total)
    }

    /// ⌃1…⌃5 / `1`…`5`: move the mail to this lane (SILENT last).
    static func lane(forDigit digit: Int) -> Tier? {
        (1...5).contains(digit) ? Tier.displayOrder[digit - 1] : nil
    }

    // MARK: Undo send (M4, MD-6)

    /// `202 { held, outboxId, sendAt, delaySeconds }` from /send and /:id/reply.
    struct HeldSend: Equatable, Sendable, Decodable {
        let held: Bool
        let outboxId: String
        let sendAt: String?
        let delaySeconds: Int?
    }

    static let defaultUndoSeconds = 10
    static let maxUndoSeconds = 30

    /// A held send, or nil for anything else (sent at once, an error, a
    /// shape this build cannot read, an id unfit for a request path).
    static func heldSend(status: Int, body: Data) -> HeldSend? {
        guard status == 202, let held = try? JSONDecoder().decode(HeldSend.self, from: body),
              held.held, BannerActions.isSafeID(held.outboxId)
        else { return nil }
        return held
    }

    /// When the toast stops offering Undo: the server's delay from now
    /// (its clock and ours may differ; the delay does not).
    static func undoDeadline(_ held: HeldSend, receivedAt: Date) -> Date {
        let delay = min(max(held.delaySeconds ?? defaultUndoSeconds, 0), maxUndoSeconds)
        return receivedAt.addingTimeInterval(TimeInterval(delay))
    }

    static func secondsLeft(until deadline: Date, now: Date) -> Int {
        max(0, Int(deadline.timeIntervalSince(now).rounded(.up)))
    }

    enum CancelOutcome: Equatable, Sendable {
        /// The send was stopped: the draft comes back.
        case cancelled
        /// 409: the queue already took it.
        case tooLate
        /// 404: nothing held under that id (sent, or another account's).
        case gone
        case failed
    }

    static func cancelOutcome(status: Int) -> CancelOutcome {
        switch status {
        case 200...299: return .cancelled
        case 409: return .tooLate
        case 404: return .gone
        default: return .failed
        }
    }

    static func cancelPath(_ outboxId: String) -> String? {
        BannerActions.isSafeID(outboxId) ? "/api/email/outbox/\(outboxId)/cancel" : nil
    }

    // MARK: From picker (M4, MD-5)

    struct FromOption: Equatable, Identifiable, Sendable {
        /// "primary" or the linked account id: the selector's own values.
        let value: String
        let title: String
        let address: String?
        let enabled: Bool
        let reason: String?
        var id: String { value }
    }

    /// An account mail cannot leave from is not offered.
    static func fromOptions(_ inboxes: [InboxOption]) -> [FromOption] {
        inboxes.filter { $0.canSend != false }.map { inbox in
            let enabled = !inbox.needsReconnect
            return FromOption(
                value: inbox.selectionValue, title: accountName(inbox), address: inbox.email,
                enabled: enabled, reason: enabled ? nil : L("mail.v3.from.needsReconnect"))
        }
    }

    /// New mail: the account the list is filtered to, else the last one
    /// used, else the primary. A reply is the server's (the mail's own account).
    static func defaultFrom(options: [FromOption], facet: String, lastUsed: String?) -> String {
        let usable = options.filter(\.enabled).map(\.value)
        if facet != "all", usable.contains(facet) { return facet }
        if let lastUsed, usable.contains(lastUsed) { return lastUsed }
        if usable.contains("primary") || usable.isEmpty { return "primary" }
        return usable[0]
    }

    /// The wire value: nil for the primary (the server's default), else the id.
    static func wireAccount(_ from: String) -> String? {
        from.isEmpty || from == "primary" ? nil : from
    }

    // MARK: Search (`?q=` operators, A4)

    static func tokens(_ query: String) -> [String] {
        var out: [String] = []
        var current = ""
        var quoted = false
        for character in query {
            if character == "\"" {
                quoted.toggle()
                current.append(character)
            } else if character.isWhitespace, !quoted {
                if !current.isEmpty { out.append(current) }
                current = ""
            } else {
                current.append(character)
            }
        }
        if !current.isEmpty { out.append(current) }
        return out
    }

    static func has(_ token: String, in query: String) -> Bool {
        tokens(query).contains { $0.lowercased() == token.lowercased() }
    }

    /// A chip on → its operator is added; off → removed. The rest of the
    /// query is kept as typed.
    static func toggling(_ token: String, in query: String) -> String {
        var parts = tokens(query)
        if let index = parts.firstIndex(where: { $0.lowercased() == token.lowercased() }) {
            parts.remove(at: index)
        } else {
            parts.append(token)
        }
        return parts.joined(separator: " ")
    }

    /// `lane:push` → "push" for op "lane".
    static func value(of op: String, in query: String) -> String? {
        let prefix = op.lowercased() + ":"
        return tokens(query).last { $0.lowercased().hasPrefix(prefix) }.map { String($0.dropFirst(prefix.count)) }
    }

    /// Replace every `op:` token with `op:value`, or drop them for nil.
    static func setting(_ op: String, to value: String?, in query: String) -> String {
        let prefix = op.lowercased() + ":"
        var parts = tokens(query).filter { !$0.lowercased().hasPrefix(prefix) }
        if let value, !value.isEmpty {
            parts.append(op + ":" + (value.contains(" ") ? "\"\(value)\"" : value))
        }
        return parts.joined(separator: " ")
    }

    static let unreadToken = "is:unread"
    static let attachmentToken = "has:attachment"

    static func laneOperator(_ tier: Tier) -> String { tier.rawValue.lowercased() }

    /// `account:` names an account by its address (unambiguous), or `primary`.
    static func accountOperator(_ inbox: InboxOption) -> String {
        inbox.kind == "primary" ? "primary" : (inbox.email ?? inbox.selectionValue)
    }

    /// `GET /api/email?q=`. No other filter rides along: the server refuses
    /// `q` with tier / search / threads (400). The account scope is `account:`.
    static func searchPath(query: String) -> String {
        let encoded = query.trimmingCharacters(in: .whitespaces)
            .addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        return "/api/email?q=\(encoded)"
    }

    // MARK: Drag to lanes (M6)

    static let dragPrefix = "klorn-item:"

    static func dragPayload(itemId: String) -> String { dragPrefix + itemId }

    static func droppedItemId(_ payload: String) -> String? {
        guard payload.hasPrefix(dragPrefix) else { return nil }
        let id = String(payload.dropFirst(dragPrefix.count))
        return BannerActions.isSafeID(id) ? id : nil
    }

    /// A drop moves the mail only to another live lane.
    static func dropMoves(from current: Tier, to target: Tier) -> Bool { current != target }

    // MARK: List keys (M5, the web's table)

    enum Key: Equatable, Sendable {
        case previousLane, nextLane, moveToLane(Tier), undo, later
    }

    /// The v3 keys the base list keys do not take. Bare keys only: a
    /// modifier belongs to the menus.
    static func key(characters: String?, hasModifiers: Bool) -> Key? {
        guard !hasModifiers, let characters, characters.count == 1, let c = characters.first else { return nil }
        switch c {
        case "[": return .previousLane
        case "]": return .nextLane
        case "z": return .undo
        case "h": return .later
        default:
            if let digit = c.wholeNumberValue, let tier = lane(forDigit: digit) { return .moveToLane(tier) }
            return nil
        }
    }
}
