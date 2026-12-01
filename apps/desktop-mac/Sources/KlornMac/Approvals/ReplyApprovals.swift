import Foundation

/// Whom Klorn may answer for the user (epic #1844), as
/// `GET /api/autonomy/contacts` states it. Read only: approving and removing
/// stay on the web.
///
/// Decoding is strict, unlike `AutomationSettings`: this says what the user
/// consented to, so an answer the app cannot read in full is an error, never
/// a shorter or empty list. The web is as strict
/// (packages/web reply-approvals-model.ts).
struct ReplyApprovals: Equatable, Sendable {
    struct Grant: Equatable, Sendable, Identifiable {
        let id: String
        /// "primary" or a linked inbox id.
        let inbox: String
        /// The user's own address the approval was given on.
        let inboxAddress: String
        let address: String
        let grantedAt: Date
        let expiresAt: Date?
        /// Whether the server honours it right now.
        let inEffect: Bool
    }

    struct Inbox: Equatable, Sendable {
        enum Status: String, Decodable, Sendable { case ready, pending, reconnect }

        let inbox: String
        /// The user's own address there; nil while it is unknown.
        let address: String?
        let status: Status
    }

    /// Whether automatic replies can be sent at all. `plan` and `org` stop
    /// every one, reply rules included; `paused` stops auto mode only, for
    /// everyone.
    enum AutoSend: String, Decodable, Sendable { case on, paused, plan, org }

    let grants: [Grant]
    let inboxes: [Inbox]
    let autoSend: AutoSend
}

extension ReplyApprovals: Decodable {}

extension ReplyApprovals.Grant: Decodable {
    private enum CodingKeys: String, CodingKey {
        case id, inbox, inboxAddress, address, grantedAt, expiresAt, inEffect
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.nonEmpty(.id)
        inbox = try c.nonEmpty(.inbox)
        inboxAddress = try c.nonEmpty(.inboxAddress)
        address = try c.nonEmpty(.address)
        grantedAt = try c.instant(.grantedAt)
        // `decodeNil` throws when the key is missing: no end date has to be
        // said (null), never assumed.
        expiresAt = try c.decodeNil(forKey: .expiresAt) ? nil : c.instant(.expiresAt)
        inEffect = try c.decode(Bool.self, forKey: .inEffect)
    }
}

extension ReplyApprovals.Inbox: Decodable {
    private enum CodingKeys: String, CodingKey { case inbox, address, status }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        inbox = try c.nonEmpty(.inbox)
        address = try c.decodeNil(forKey: .address) ? nil : c.nonEmpty(.address)
        status = try c.decode(Status.self, forKey: .status)
    }
}

private extension KeyedDecodingContainer {
    func nonEmpty(_ key: Key) throws -> String {
        let text = try decode(String.self, forKey: key)
        guard !text.isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: key, in: self, debugDescription: "empty")
        }
        return text
    }

    func instant(_ key: Key) throws -> Date {
        guard let date = FilesRules.parseInstant(try decode(String.self, forKey: key)) else {
            throw DecodingError.dataCorruptedError(forKey: key, in: self, debugDescription: "not a time")
        }
        return date
    }
}

/// What the section says about the answer. Pure; mirrors the web's rules.
enum ReplyApprovalsRules {
    /// Why an approval is not in effect.
    enum Inactive: Equatable, Sendable {
        /// Its inbox cannot be used right now. It may come back by itself.
        case unavailable
        /// Its inbox is gone or is another account now: only a new approval helps.
        case changed
    }

    static func inactiveReason(
        _ grant: ReplyApprovals.Grant, inboxes: [ReplyApprovals.Inbox]
    ) -> Inactive? {
        guard !grant.inEffect else { return nil }
        guard let inbox = inboxes.first(where: { $0.inbox == grant.inbox }) else { return .changed }
        return inbox.address == nil || inbox.address == grant.inboxAddress ? .unavailable : .changed
    }

    /// The one thing to know about sending.
    enum Notice: String, Equatable, Sendable {
        case plan, org, paused, nobody

        var text: String { L("approvals.notice.\(rawValue)") }
    }

    /// `plan` and `org` hold in every mode. The rest is about auto mode, so it
    /// is not said while the mode is unknown (nil).
    static func notice(_ approvals: ReplyApprovals, mode: AttentionMode?) -> Notice? {
        switch approvals.autoSend {
        case .plan: return .plan
        case .org: return .org
        case .paused: return mode == .auto ? .paused : nil
        case .on:
            return mode == .auto && !approvals.grants.contains(where: \.inEffect) ? .nobody : nil
        }
    }

    /// The mode the server confirmed. Before the first read it is only a
    /// default, and while a change is being saved it is only a wish.
    static func knownMode(_ mode: AttentionMode, loaded: Bool, saving: Bool) -> AttentionMode? {
        loaded && !saving ? mode : nil
    }

    /// "Dec 1, 2026": with the year, because an approval has no end by default.
    static func dayLabel(
        _ date: Date, locale: Locale, timeZone: TimeZone = DisplayTimeZone.current
    ) -> String {
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.timeZone = timeZone
        formatter.setLocalizedDateFormatFromTemplate("yMMMd")
        return formatter.string(from: date)
    }

    /// "On me@x.com · allowed Dec 1, 2026", and the end date when there is one.
    static func detail(
        _ grant: ReplyApprovals.Grant, locale: Locale, timeZone: TimeZone = DisplayTimeZone.current
    ) -> String {
        let given = L(
            "approvals.grant", grant.inboxAddress,
            dayLabel(grant.grantedAt, locale: locale, timeZone: timeZone))
        guard let end = grant.expiresAt else { return given }
        return given + " · " + L("approvals.until", dayLabel(end, locale: locale, timeZone: timeZone))
    }
}
