import Foundation

// Wire types for the redesigned Assistant panel on the Mac (chat-assistant.md
// E1–E3), mirroring packages/contract/src/chat.ts. Every new route sits
// behind CHAT_PANEL_V2 / CHAT_STEPS_ENABLED / CHAT_SOURCES_ENABLED /
// CHAT_DRAFT_EDIT_ENABLED on the server; `GET /api/chat/features` says which
// are open. Free-form JSON (message metadata, tool args) decodes tolerantly:
// a shape this app does not expect is read as absent, never as a failure.

/// `GET /api/chat/features`. A 404 (an older API) means every one is off.
struct ChatFeaturesWire: Decodable, Sendable, Equatable {
    var panelV2 = false
    var steps = false
    var sources = false
    var draftEdit = false

    init(panelV2: Bool = false, steps: Bool = false, sources: Bool = false, draftEdit: Bool = false) {
        self.panelV2 = panelV2
        self.steps = steps
        self.sources = sources
        self.draftEdit = draftEdit
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        func flag(_ key: CodingKeys) -> Bool { (try? c.decodeIfPresent(Bool.self, forKey: key)) ?? false }
        panelV2 = flag(.panelV2)
        steps = flag(.steps)
        sources = flag(.sources)
        draftEdit = flag(.draftEdit)
    }

    private enum CodingKeys: String, CodingKey { case panelV2, steps, sources, draftEdit }
}

/// One tool step of a turn (`metadata.steps`, `step.start` / `step.end`).
struct ChatStepWire: Decodable, Sendable, Hashable, Identifiable {
    let id: String
    /// search | read | read_thread | calendar | draft | cleanup | other.
    let kind: String
    /// The server's English fallback; the client words it by `kind`.
    let label: String
    var count: Int?
    let account: String?
    var ms: Int?

    init(id: String, kind: String, label: String = "", count: Int? = nil, account: String? = nil, ms: Int? = nil) {
        self.id = id
        self.kind = kind
        self.label = label
        self.count = count
        self.account = account
        self.ms = ms
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = (try? c.decodeIfPresent(String.self, forKey: .kind)) ?? "other"
        label = (try? c.decodeIfPresent(String.self, forKey: .label)) ?? ""
        count = try? c.decodeIfPresent(Int.self, forKey: .count)
        account = try? c.decodeIfPresent(String.self, forKey: .account)
        ms = try? c.decodeIfPresent(Int.self, forKey: .ms)
    }

    private enum CodingKeys: String, CodingKey { case id, kind, label, count, account, ms }
}

/// A mail the turn read (`metadata.sources`). The reply cites it as `[S1]`.
struct ChatSourceWire: Decodable, Sendable, Hashable, Identifiable {
    let ref: String
    let emailId: String
    let threadId: String?
    let account: String?
    let from: String
    let subject: String
    let date: String
    let cited: Bool

    var id: String { ref }

    init(
        ref: String, emailId: String, threadId: String? = nil, account: String? = nil, from: String,
        subject: String, date: String, cited: Bool
    ) {
        self.ref = ref
        self.emailId = emailId
        self.threadId = threadId
        self.account = account
        self.from = from
        self.subject = subject
        self.date = date
        self.cited = cited
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        ref = try c.decode(String.self, forKey: .ref)
        emailId = try c.decode(String.self, forKey: .emailId)
        threadId = try? c.decodeIfPresent(String.self, forKey: .threadId)
        account = try? c.decodeIfPresent(String.self, forKey: .account)
        from = (try? c.decodeIfPresent(String.self, forKey: .from)) ?? ""
        subject = (try? c.decodeIfPresent(String.self, forKey: .subject)) ?? ""
        date = (try? c.decodeIfPresent(String.self, forKey: .date)) ?? ""
        cited = (try? c.decodeIfPresent(Bool.self, forKey: .cited)) ?? false
    }

    private enum CodingKeys: String, CodingKey { case ref, emailId, threadId, account, from, subject, date, cited }
}

/// The reply of one turn: the JSON route's body and the SSE `done` payload.
struct ChatDoneWire: Decodable, Sendable, Equatable {
    let reply: String
    let eventDraft: EventDraft?
    let pendingActionIds: [String]
    let sources: [ChatSourceWire]
    let steps: [ChatStepWire]
    let cancelled: Bool
    let error: String?
    let errorCode: String?
    let messageId: String?

    init(
        reply: String, eventDraft: EventDraft? = nil, pendingActionIds: [String] = [],
        sources: [ChatSourceWire] = [], steps: [ChatStepWire] = [], cancelled: Bool = false,
        error: String? = nil, errorCode: String? = nil, messageId: String? = nil
    ) {
        self.reply = reply
        self.eventDraft = eventDraft
        self.pendingActionIds = pendingActionIds
        self.sources = sources
        self.steps = steps
        self.cancelled = cancelled
        self.error = error
        self.errorCode = errorCode
        self.messageId = messageId
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        reply = (try? c.decodeIfPresent(String.self, forKey: .reply)) ?? ""
        eventDraft = try? c.decodeIfPresent(EventDraft.self, forKey: .eventDraft)
        pendingActionIds = ((try? c.decodeIfPresent([String].self, forKey: .pendingActionIds)) ?? nil) ?? []
        sources = ((try? c.decodeIfPresent([ChatSourceWire].self, forKey: .sources)) ?? nil) ?? []
        steps = ((try? c.decodeIfPresent([ChatStepWire].self, forKey: .steps)) ?? nil) ?? []
        cancelled = (try? c.decodeIfPresent(Bool.self, forKey: .cancelled)) ?? false
        error = try? c.decodeIfPresent(String.self, forKey: .error)
        errorCode = try? c.decodeIfPresent(String.self, forKey: .errorCode)
        messageId = try? c.decodeIfPresent(String.self, forKey: .messageId)
    }

    private enum CodingKeys: String, CodingKey {
        case reply, eventDraft, pendingActionIds, sources, steps, cancelled, error, errorCode, messageId
    }
}

/// `POST /api/chat/conversations/:id/messages` body. No `cards`: the panel
/// draws send cards from `pendingActionIds`, and clean-up proposals keep the
/// server's own wording.
struct ChatTurnRequestV2: Encodable, Sendable, Equatable {
    struct Context: Encodable, Sendable, Equatable {
        var emailId: String?
        var eventId: String?

        func encode(to encoder: Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encodeIfPresent(emailId, forKey: .emailId)
            try c.encodeIfPresent(eventId, forKey: .eventId)
        }

        private enum CodingKeys: String, CodingKey { case emailId, eventId }
    }

    let text: String
    let context: Context?

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(text, forKey: .text)
        try c.encodeIfPresent(context, forKey: .context)
    }

    private enum CodingKeys: String, CodingKey { case text, context }
}

/// One conversation in the Chats history.
struct ChatConversationSummaryWire: Decodable, Sendable, Hashable, Identifiable {
    let id: String
    let title: String?
    let pinned: Bool
    let updatedAt: String

    init(id: String, title: String?, pinned: Bool = false, updatedAt: String = "") {
        self.id = id
        self.title = title
        self.pinned = pinned
        self.updatedAt = updatedAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try? c.decodeIfPresent(String.self, forKey: .title)
        pinned = (try? c.decodeIfPresent(Bool.self, forKey: .pinned)) ?? false
        updatedAt = (try? c.decodeIfPresent(String.self, forKey: .updatedAt)) ?? ""
    }

    private enum CodingKeys: String, CodingKey { case id, title, pinned, updatedAt }
}

/// `GET /api/chat/conversations?q=&cursor=&pinned=`.
struct ChatConversationPageWire: Decodable, Sendable {
    let conversations: [ChatConversationSummaryWire]
    let nextCursor: String?

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        conversations = (try? c.decodeIfPresent([ChatConversationSummaryWire].self, forKey: .conversations)) ?? []
        nextCursor = try? c.decodeIfPresent(String.self, forKey: .nextCursor)
    }

    private enum CodingKeys: String, CodingKey { case conversations, nextCursor }
}

/// `PATCH /api/chat/conversations/:id`.
struct ChatConversationPatchWire: Encodable, Sendable, Equatable {
    var title: String?
    var pinned: Bool?

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(title, forKey: .title)
        try c.encodeIfPresent(pinned, forKey: .pinned)
    }

    private enum CodingKeys: String, CodingKey { case title, pinned }
}

/// One stored message of `GET /api/chat/conversations/:id/messages`.
struct ChatStoredMessageWire: Decodable, Sendable {
    struct Metadata: Decodable, Sendable {
        let pendingActionIds: [String]
        let sources: [ChatSourceWire]
        let steps: [ChatStepWire]
        let eventDraft: EventDraft?
        let cancelled: Bool
        let turnErrorCode: String?

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            pendingActionIds = ((try? c.decodeIfPresent([String].self, forKey: .pendingActionIds)) ?? nil) ?? []
            sources = ((try? c.decodeIfPresent([ChatSourceWire].self, forKey: .sources)) ?? nil) ?? []
            steps = ((try? c.decodeIfPresent([ChatStepWire].self, forKey: .steps)) ?? nil) ?? []
            eventDraft = try? c.decodeIfPresent(EventDraft.self, forKey: .eventDraft)
            cancelled = (try? c.decodeIfPresent(Bool.self, forKey: .cancelled)) ?? false
            turnErrorCode = try? c.decodeIfPresent(String.self, forKey: .turnErrorCode)
        }

        private enum CodingKeys: String, CodingKey {
            case pendingActionIds, sources, steps, eventDraft, cancelled, turnErrorCode
        }
    }

    let id: String
    let role: String
    let content: String?
    let metadata: Metadata?

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decodeIfPresent(String.self, forKey: .id)) ?? UUID().uuidString
        role = (try? c.decodeIfPresent(String.self, forKey: .role)) ?? ""
        content = try? c.decodeIfPresent(String.self, forKey: .content)
        metadata = try? c.decodeIfPresent(Metadata.self, forKey: .metadata)
    }

    private enum CodingKeys: String, CodingKey { case id, role, content, metadata }
}

struct ChatStoredMessagesWire: Decodable, Sendable {
    let messages: [ChatStoredMessageWire]
    let turnInFlight: Bool

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        messages = (try? c.decodeIfPresent([ChatStoredMessageWire].self, forKey: .messages)) ?? []
        turnInFlight = (try? c.decodeIfPresent(Bool.self, forKey: .turnInFlight)) ?? false
    }

    private enum CodingKeys: String, CodingKey { case messages, turnInFlight }
}

/// A prepared send's arguments (`send_email` tool args): an object, or a
/// JSON string on older rows.
struct ChatSendArgsWire: Decodable, Sendable, Equatable {
    var to: String?
    var subject: String?
    var body: String?
    var inReplyToEmailId: String?

    init(to: String? = nil, subject: String? = nil, body: String? = nil, inReplyToEmailId: String? = nil) {
        self.to = to
        self.subject = subject
        self.body = body
        self.inReplyToEmailId = inReplyToEmailId
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        to = try? c.decodeIfPresent(String.self, forKey: .to)
        subject = try? c.decodeIfPresent(String.self, forKey: .subject)
        body = try? c.decodeIfPresent(String.self, forKey: .body)
        inReplyToEmailId = try? c.decodeIfPresent(String.self, forKey: .inReplyToEmailId)
    }

    private enum CodingKeys: String, CodingKey {
        case to, subject, body
        case inReplyToEmailId = "in_reply_to_email_id"
    }
}

/// One row of `GET /api/chat/conversations/:id/pending-actions`.
struct ChatPendingActionWire: Decodable, Sendable, Equatable, Identifiable {
    let id: String
    let status: String
    let toolName: String
    let args: ChatSendArgsWire
    let result: String?
    /// "UNKNOWN": a FAILED send that may still have gone out.
    let outcome: String?

    init(
        id: String, status: String, toolName: String, args: ChatSendArgsWire, result: String? = nil,
        outcome: String? = nil
    ) {
        self.id = id
        self.status = status
        self.toolName = toolName
        self.args = args
        self.result = result
        self.outcome = outcome
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        status = (try? c.decodeIfPresent(String.self, forKey: .status)) ?? ""
        toolName = (try? c.decodeIfPresent(String.self, forKey: .toolName)) ?? ""
        if let object = try? c.decodeIfPresent(ChatSendArgsWire.self, forKey: .toolArgs) {
            args = object
        } else if let text = try? c.decodeIfPresent(String.self, forKey: .toolArgs),
                  let parsed = try? JSONDecoder().decode(ChatSendArgsWire.self, from: Data(text.utf8)) {
            args = parsed
        } else {
            args = ChatSendArgsWire()
        }
        result = try? c.decodeIfPresent(String.self, forKey: .result)
        outcome = try? c.decodeIfPresent(String.self, forKey: .outcome)
    }

    private enum CodingKeys: String, CodingKey { case id, status, toolName, toolArgs, result, outcome }
}

struct ChatPendingActionsWire: Decodable, Sendable {
    let actions: [ChatPendingActionWire]

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        actions = (try? c.decodeIfPresent([ChatPendingActionWire].self, forKey: .actions)) ?? []
    }

    private enum CodingKeys: String, CodingKey { case actions }
}

/// `PATCH /api/chat/pending-actions/:id`: only the fields that changed.
struct ChatDraftPatchWire: Encodable, Sendable, Equatable {
    var to: String?
    var subject: String?
    var body: String?

    var isEmpty: Bool { to == nil && subject == nil && body == nil }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(to, forKey: .to)
        try c.encodeIfPresent(subject, forKey: .subject)
        try c.encodeIfPresent(body, forKey: .body)
    }

    private enum CodingKeys: String, CodingKey { case to, subject, body }
}

// MARK: - Turn events (SSE)

/// One event of a turn's stream.
enum ChatTurnEventV2: Sendable, Equatable {
    case stepStart(ChatStepWire)
    case stepEnd(id: String, count: Int?, ms: Int)
    case sources([ChatSourceWire])
    case card(kind: String, id: String)
    case done(ChatDoneWire)
    case error(code: String)
}

/// One SSE frame: `id: <seq>` / `event: <type>` / `data: <json>`.
struct ChatTurnFrame: Sendable, Equatable {
    let seq: Int
    let event: ChatTurnEventV2
}

/// The SSE grammar of the turn stream, line by line (the same rules as the
/// web's lib/chat-stream.ts): a blank line ends a block; `:` lines are
/// comments (the server's keep-alive); unknown events, a block without an
/// id, and data that is not a JSON object are skipped.
struct ChatSSEParser: Sendable {
    private var lines: [String] = []

    /// Feed one line (without its line break). Returns a frame when the line
    /// ended a block that was one.
    mutating func feed(line raw: String) -> ChatTurnFrame? {
        let line = raw.hasSuffix("\r") ? String(raw.dropLast()) : raw
        if line.isEmpty {
            defer { lines = [] }
            return Self.parse(block: lines)
        }
        lines.append(line)
        return nil
    }

    /// A whole chunk of text (tests, and a body read at once).
    mutating func feed(text: String) -> [ChatTurnFrame] {
        text.replacingOccurrences(of: "\r\n", with: "\n")
            .split(separator: "\n", omittingEmptySubsequences: false)
            .compactMap { feed(line: String($0)) }
    }

    static func parse(block: [String]) -> ChatTurnFrame? {
        var seq: Int?
        var type: String?
        var data: [String] = []
        for line in block where !line.isEmpty && !line.hasPrefix(":") {
            let field: Substring
            var value: Substring
            if let colon = line.firstIndex(of: ":") {
                field = line[..<colon]
                value = line[line.index(after: colon)...]
                if value.hasPrefix(" ") { value = value.dropFirst() }
            } else {
                field = Substring(line)
                value = ""
            }
            switch field {
            case "id": if let n = Int(value), n >= 0 { seq = n }
            case "event": type = String(value)
            case "data": data.append(String(value))
            default: break
            }
        }
        guard let seq, let type,
              let event = event(type: type, data: Data(data.joined(separator: "\n").utf8))
        else { return nil }
        return ChatTurnFrame(seq: seq, event: event)
    }

    static func event(type: String, data: Data) -> ChatTurnEventV2? {
        // Data must be a JSON object, like the web's parser requires.
        guard (try? JSONSerialization.jsonObject(with: data)) is [String: Any] else { return nil }
        let decoder = JSONDecoder()
        switch type {
        case "step.start":
            return (try? decoder.decode(ChatStepWire.self, from: data)).map { .stepStart($0) }
        case "step.end":
            struct End: Decodable { let id: String; let count: Int?; let ms: Int? }
            return (try? decoder.decode(End.self, from: data)).map { .stepEnd(id: $0.id, count: $0.count, ms: $0.ms ?? 0) }
        case "sources":
            struct Items: Decodable { let items: [ChatSourceWire] }
            return (try? decoder.decode(Items.self, from: data)).map { .sources($0.items) }
        case "card":
            struct Card: Decodable { let kind: String; let id: String }
            return (try? decoder.decode(Card.self, from: data)).map { .card(kind: $0.kind, id: $0.id) }
        case "done":
            return (try? decoder.decode(ChatDoneWire.self, from: data)).map { .done($0) }
        case "error":
            struct Failure: Decodable { let code: String? }
            return (try? decoder.decode(Failure.self, from: data)).map { .error(code: $0.code ?? "TURN_FAILED") }
        default:
            return nil
        }
    }
}
