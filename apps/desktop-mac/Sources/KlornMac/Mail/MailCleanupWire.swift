import Foundation

// The wire shapes of the mail clean-up routes (PR2 #1886, PR4 #1891, PR5
// #1890), exactly as the web sends and reads them:
//   POST /api/email/actions                     (packages/web/src/app/email/_v2/mail-cleanup-model.ts)
//   POST /api/email/actions/:batchId/undo       (use-mail-cleanup.ts: no body)
//   POST /api/email/senders/unsubscribe/preview (lib/sender-unsubscribe.ts)
//   POST /api/email/senders/unsubscribe
//   POST /api/email/senders/blocks/preview      (lib/sender-blocks.ts)
//   POST /api/email/senders/blocks
// Every answer is the `{ success, data }` envelope; a refusal carries a fixed
// `code`, which `MailCleanupFailure` keeps.

enum MailCleanupPaths {
    static let actions = "/api/email/actions"
    static let unsubscribePreview = "/api/email/senders/unsubscribe/preview"
    static let unsubscribe = "/api/email/senders/unsubscribe"
    static let blockPreview = "/api/email/senders/blocks/preview"
    static let blocks = "/api/email/senders/blocks"

    /// The chat card's routes (PR6 `routes/chat-mail-actions.ts`).
    static let chatPlans = "/api/chat/mail-plans"

    enum ChatPlanStep: String, Sendable {
        case confirm
        case cancel
    }

    /// `/api/chat/mail-plans/:id/confirm|cancel`: a plan id only (36 hex
    /// digits and dashes, the route's own pattern); addresses never travel in a URL.
    static func chatPlan(_ planId: String, _ step: ChatPlanStep) -> String? {
        guard ChatMailIDs.isID(planId) else { return nil }
        return "\(chatPlans)/\(planId)/\(step.rawValue)"
    }

    /// A batch id is the server's uuid; anything else never reaches a path.
    static func undo(batchId: String) -> String? {
        guard !batchId.isEmpty, batchId.count <= 128,
              batchId.unicodeScalars.allSatisfy({ $0.isASCII && (CharacterSet.alphanumerics.contains($0) || $0 == "_" || $0 == "-") })
        else { return nil }
        return "\(actions)/\(batchId)/undo"
    }
}

/// `{"action":"archive","ids":["…"]}` — one mail per request from the Mac.
struct MailActionBody: Encodable, Equatable, Sendable {
    let action: String
    let ids: [String]
}

/// `{"emailId":"…"}` — both previews.
struct MailEmailRefBody: Encodable, Equatable, Sendable {
    let emailId: String
}

/// The web's body: `confirmedRecipient` is always sent (null when the
/// preview showed none) and `alsoBlock` only when it is true.
struct SenderUnsubscribeBody: Encodable, Equatable, Sendable {
    let emailId: String
    let alsoArchive: Bool
    let confirmedRecipient: String?
    let alsoBlock: Bool

    private enum CodingKeys: String, CodingKey { case emailId, alsoArchive, confirmedRecipient, alsoBlock }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(emailId, forKey: .emailId)
        try c.encode(alsoArchive, forKey: .alsoArchive)
        if let confirmedRecipient {
            try c.encode(confirmedRecipient, forKey: .confirmedRecipient)
        } else {
            try c.encodeNil(forKey: .confirmedRecipient)
        }
        if alsoBlock { try c.encode(true, forKey: .alsoBlock) }
    }
}

/// `{"scope":"SENDER","emailId":"…","mode":"SPAM","applyToExisting":true}`.
struct SenderBlockBody: Encodable, Equatable, Sendable {
    let scope: String
    let emailId: String
    let mode: String
    let applyToExisting: Bool
}

/// The `data` of a `{ success, data }` answer.
struct MailCleanupEnvelope<T: Decodable>: Decodable {
    let data: T
}

/// One `POST /api/email/actions` answer (mail-actions.ts ExecuteResult).
struct MailActionResult: Decodable, Equatable, Sendable {
    struct Failure: Decodable, Equatable, Sendable {
        let id: String
        let code: String
    }

    /// Null when none of the ids were the caller's mail.
    let batchId: String?
    /// RUNNING | DONE | PARTIAL | FAILED.
    let status: String
    let requested: Int
    let succeeded: Int
    let failed: [Failure]
}

/// `POST /api/email/actions/:batchId/undo`: 200 `{batchId, restored, failed,
/// late}`, or 202 `{batchId, status: "UNDOING"}` for a batch restored in the
/// background.
struct MailUndoResult: Decodable, Equatable, Sendable {
    let batchId: String?
    let restored: Int?
    let failed: [MailActionResult.Failure]?
    let late: Int?
    let status: String?
}

/// contract `SenderUnsubscribePreview` (packages/contract/src/email.ts).
struct SenderUnsubscribePreview: Decodable, Equatable, Sendable {
    let emailId: String
    let sender: String?
    let displayName: String?
    let linkedInboxAccountId: String?
    /// The account's address; nil = the primary account.
    let accountLabel: String?
    /// "one-click" | "mailto" | "link".
    let method: String
    let mailtoRecipient: String?
    let linkHost: String?
    let archivable: Int
    let archiveTooMany: Bool
}

/// contract `SenderUnsubscribeResult`: what ran, plus the archive and the block.
struct SenderUnsubscribeResult: Decodable, Equatable, Sendable {
    struct Unsubscribe: Decodable, Equatable, Sendable {
        let method: String
        let done: Bool
        /// Only for a link the user finishes in the browser (done: false).
        let url: String?
    }

    struct Archive: Decodable, Equatable, Sendable {
        let batchId: String?
        /// RUNNING | DONE | PARTIAL | FAILED | SKIPPED.
        let status: String
        let requested: Int
        let code: String?
    }

    struct Block: Decodable, Equatable, Sendable {
        /// BLOCKED | FAILED.
        let status: String
        let scope: String?
        let value: String?
        let code: String?
    }

    let unsubscribe: Unsubscribe
    let archive: Archive?
    let block: Block?
}

/// `POST /api/email/senders/blocks/preview` (mail/sender-blocks.ts).
struct SenderBlockPreview: Decodable, Equatable, Sendable {
    struct Side: Decodable, Equatable, Sendable {
        let value: String
        let count: Int
        let truncated: Bool
        let blockId: String?
    }

    let sender: Side
    /// Null for a public mailbox domain or the user's own.
    let domain: Side?
}

/// `POST /api/email/senders/blocks`: the block, and what it did to the mail
/// already in Klorn (null when not asked).
struct SenderBlockCreated: Decodable, Equatable, Sendable {
    struct Block: Decodable, Equatable, Sendable {
        let id: String
        let scope: String
        let value: String
        let mode: String
    }

    struct Existing: Decodable, Equatable, Sendable {
        /// DONE | PARTIAL | FAILED | RUNNING (a move ran) or NONE | BUSY | ERROR.
        let status: String
        let requested: Int?
        let succeeded: Int?
    }

    let block: Block
    let existing: Existing?
}

/// A refused clean-up request: the HTTP status and the route's fixed `code`.
struct MailCleanupFailure: Error, Equatable, Sendable {
    let status: Int
    let code: String?

    /// The code out of an error body; only the route's fixed SHAPE counts.
    static func code(in body: Data) -> String? {
        struct Body: Decodable { let code: String? }
        guard let code = (try? JSONDecoder().decode(Body.self, from: body))?.code,
              code.range(of: #"^[A-Z][A-Z_]{1,40}$"#, options: .regularExpression) != nil
        else { return nil }
        return code
    }
}
