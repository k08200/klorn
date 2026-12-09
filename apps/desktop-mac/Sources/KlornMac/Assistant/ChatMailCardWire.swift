import Foundation

// The chat's mail clean-up card on the Mac (PR7b, docs/design/mail-cleanup-actions.md).
// `mailActionDraft` as the API sends it (packages/api/src/mail/chat-mail-plan.ts
// MailActionDraft), read as strictly as the web reads it
// (packages/web/src/lib/chat-mail-card.ts readMailActionCard): a shape this app
// does not know is no card, and the reply above it still shows. The confirm and
// cancel answers are routes/chat-mail-actions.ts's envelope `data`.

/// What a chat plan does (`CHAT_PLAN_KINDS`).
enum ChatMailKind: String, CaseIterable, Sendable {
    case trash
    case archive
    case spam
    case notSpam = "not_spam"
    case block
    case unsubscribe

    /// The clean-up service's action; nil for a block or an unsubscribe.
    var mailAction: MailCleanupAction? { MailCleanupAction(rawValue: rawValue) }
}

/// A server id as the web's card accepts it: 36 hex digits and dashes.
enum ChatMailIDs {
    static func isID(_ value: String) -> Bool {
        value.count == 36 && value.unicodeScalars.allSatisfy { $0.properties.isASCIIHexDigit || $0 == "-" }
    }

    /// The plan's pinned hash: 64 lowercase hex digits.
    static func isHash(_ value: String) -> Bool {
        value.count == 64 && value.unicodeScalars.allSatisfy { ("0"..."9").contains($0) || ("a"..."f").contains($0) }
    }

    /// An ISO date with or without fractional seconds (`toISOString()`).
    static func date(_ iso: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
    }
}

/// The confirm card of a proposal (`MailPlanDraft`). Nothing ran yet.
struct ChatMailPlan: Hashable, Sendable, Decodable {
    struct Sender: Hashable, Sendable, Decodable {
        let address: String
        let count: Int
    }

    /// One mail of the plan. Subject and sender are the sender's own text:
    /// the card draws them as plain text, never as a link. Read as loosely
    /// as the web reads them: a row missing a field is a blank row, not a
    /// lost card.
    struct Sample: Hashable, Sendable, Decodable {
        let from: String
        let subject: String

        private enum CodingKeys: String, CodingKey { case from, subject }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            from = (try? c.decodeIfPresent(String.self, forKey: .from)) ?? ""
            subject = (try? c.decodeIfPresent(String.self, forKey: .subject)) ?? ""
        }
    }

    struct Block: Hashable, Sendable, Decodable {
        /// SENDER | DOMAIN.
        let scope: String
        let value: String
        /// SPAM | TRASH | ARCHIVE.
        let mode: String
        let applyToExisting: Bool
        /// More than 1,000 existing mails: the newest 1,000 move.
        let truncated: Bool

        private enum CodingKeys: String, CodingKey { case scope, value, mode, applyToExisting, truncated }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            scope = try c.decode(String.self, forKey: .scope)
            value = try c.decode(String.self, forKey: .value)
            mode = try c.decode(String.self, forKey: .mode)
            applyToExisting = (try? c.decodeIfPresent(Bool.self, forKey: .applyToExisting)) ?? false
            truncated = (try? c.decodeIfPresent(Bool.self, forKey: .truncated)) ?? false
        }
    }

    struct Unsubscribe: Hashable, Sendable, Decodable {
        struct Sender: Hashable, Sendable, Decodable {
            let sender: String
            /// The mailbox it is sent from; nil = the main account.
            let account: String?
        }

        /// A sender left off the card: confirmed one by one in the reader.
        struct Pending: Hashable, Sendable, Decodable {
            let sender: String
            let code: String
        }

        /// One-click senders only (decision 11).
        let senders: [Sender]
        let needsConfirmation: [Pending]
        let alsoArchive: Bool
    }

    let planId: String
    let idsHash: String
    /// Nil when the server's date does not read: the card counts as expired.
    let expiresAt: Date?
    let kind: ChatMailKind
    /// Mails the confirm acts on (a block: the existing mail it moves; an
    /// unsubscribe: its senders).
    let count: Int
    /// The user's own mailboxes the mails are in.
    let accounts: [String]
    let topSenders: [Sender]
    let sample: [Sample]
    /// False only for an unsubscribe.
    let undoable: Bool
    let block: Block?
    let unsubscribe: Unsubscribe?

    private enum CodingKeys: String, CodingKey {
        case planId, idsHash, expiresAt, kind, count, accounts, topSenders, sample, undoable, block, unsubscribe
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        planId = try c.decode(String.self, forKey: .planId)
        idsHash = try c.decode(String.self, forKey: .idsHash)
        let rawKind = try c.decode(String.self, forKey: .kind)
        guard ChatMailIDs.isID(planId), ChatMailIDs.isHash(idsHash), let kind = ChatMailKind(rawValue: rawKind) else {
            throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "not a chat plan card")
        }
        self.kind = kind
        expiresAt = ChatMailIDs.date(try c.decode(String.self, forKey: .expiresAt))
        count = try c.decode(Int.self, forKey: .count)
        accounts = try c.decode([String].self, forKey: .accounts)
        topSenders = try c.decode([Sender].self, forKey: .topSenders)
        sample = try c.decode([Sample].self, forKey: .sample)
        undoable = (try? c.decodeIfPresent(Bool.self, forKey: .undoable)) ?? (kind != .unsubscribe)
        block = try? c.decodeIfPresent(Block.self, forKey: .block)
        unsubscribe = try? c.decodeIfPresent(Unsubscribe.self, forKey: .unsubscribe)
        // A block or an unsubscribe card without its details can't say what it does.
        if kind == .block, block == nil {
            throw DecodingError.keyNotFound(CodingKeys.block, .init(codingPath: c.codingPath, debugDescription: "block"))
        }
        if kind == .unsubscribe, unsubscribe == nil {
            throw DecodingError.keyNotFound(
                CodingKeys.unsubscribe, .init(codingPath: c.codingPath, debugDescription: "unsubscribe"))
        }
    }
}

/// The undo card (decision 6): the user's own last clean-up, restored by its
/// one button through the clean-up's undo route.
struct ChatMailUndo: Hashable, Sendable, Decodable {
    let batchId: String
    let action: MailCleanupAction
    let count: Int
    let undoExpiresAt: Date?

    private enum CodingKeys: String, CodingKey { case batchId, action, count, undoExpiresAt }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        batchId = try c.decode(String.self, forKey: .batchId)
        guard ChatMailIDs.isID(batchId),
              let action = MailCleanupAction(rawValue: try c.decode(String.self, forKey: .action))
        else {
            throw DecodingError.dataCorruptedError(forKey: .action, in: c, debugDescription: "not an undo card")
        }
        self.action = action
        count = try c.decode(Int.self, forKey: .count)
        undoExpiresAt = ChatMailIDs.date(try c.decode(String.self, forKey: .undoExpiresAt))
    }
}

/// `mailActionDraft`: a plan to confirm, or the last clean-up to restore.
enum ChatMailDraft: Hashable, Sendable, Decodable {
    case plan(ChatMailPlan)
    case undo(ChatMailUndo)

    private enum CodingKeys: String, CodingKey { case type }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        switch try c.decode(String.self, forKey: .type) {
        case "plan": self = .plan(try ChatMailPlan(from: decoder))  // wire-value
        case "undo": self = .undo(try ChatMailUndo(from: decoder))  // wire-value
        default: throw DecodingError.dataCorruptedError(forKey: .type, in: c, debugDescription: "unknown card")
        }
    }

    /// When Confirm (or Restore) stops being offered; nil = unreadable, already.
    var expiresAt: Date? {
        switch self {
        case .plan(let plan): plan.expiresAt
        case .undo(let undo): undo.undoExpiresAt
        }
    }
}

/// `POST /api/chat/mail-plans/:id/confirm {idsHash}`.
struct ChatPlanConfirmBody: Encodable, Equatable, Sendable {
    let idsHash: String
}

/// `POST /api/chat/mail-plans/:id/cancel`: `{planId, cancelled}`.
struct ChatPlanCancelled: Decodable, Equatable, Sendable {
    let cancelled: Bool?
}

/// The confirm's `data` (mail/chat-mail-confirm.ts ChatConfirmData), as far
/// as the card reads it.
enum ChatMailConfirmAnswer: Decodable, Equatable, Sendable {
    /// Trash, archive, spam or not spam: the clean-up's own answer.
    case mail(MailCleanupAction, MailActionResult)
    /// What the block did to the mail already in Klorn (nil: not asked).
    case block(SenderBlockCreated.Existing?)
    /// Senders the list stopped (`done`), of those on the card.
    case unsubscribe(done: Int, total: Int)

    private enum CodingKeys: String, CodingKey { case kind, result, existing }
    private struct Items: Decodable {
        struct Item: Decodable { let status: String }
        let items: [Item]
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try c.decode(String.self, forKey: .kind)
        if let action = MailCleanupAction(rawValue: kind) {
            self = .mail(action, try c.decode(MailActionResult.self, forKey: .result))
        } else if kind == ChatMailKind.block.rawValue {
            self = .block(try c.decodeIfPresent(SenderBlockCreated.Existing.self, forKey: .existing))
        } else if kind == ChatMailKind.unsubscribe.rawValue {
            let items = try c.decode(Items.self, forKey: .result).items
            self = .unsubscribe(done: items.filter { $0.status == "done" }.count, total: items.count)  // wire-value
        } else {
            throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "unknown kind")
        }
    }
}
