import Foundation

// Fixtures for the chat clean-up card self-check (SelfCheckChatMailCard.swift):
// the API's `mailActionDraft` and the confirm / cancel / undo answers, served
// by the PR7a stub. No network, no real mailbox.

@MainActor
enum ChatMailScenarios {
    typealias S = MailCleanupScenarios
    typealias Stub = MailCleanupStubProtocol

    static let planID = "11111111-1111-4111-8111-111111111111"
    static let batchID = "22222222-2222-4222-8222-222222222222"
    static let hash = String(repeating: "0a", count: 32)
    static let later = "2099-01-01T00:00:00.000Z"
    static let earlier = "2020-01-01T00:00:00Z"
    static let ask = "tidy my newsletters"

    static let newConversation = "POST /api/chat/conversations"
    static let turn = "POST /api/chat/conversations/c1/messages"
    static let confirm = "POST /api/chat/mail-plans/\(planID)/confirm"
    static let cancel = "POST /api/chat/mail-plans/\(planID)/cancel"
    static let undo = "POST /api/email/actions/\(batchID)/undo"

    static let on = ClientFlags(
        mailCleanup: true, mailSpamActions: true, senderBlock: true, unsubscribeActions: true, chatMailActions: true)
    static let off = S.allOn

    // MARK: Drafts

    static func plan(_ kind: String, expires: String = later, details: String = "", count: Int = 12) -> String {
        "{" + #""type":"plan","planId":"\#(planID)","idsHash":"\#(hash)","expiresAt":"\#(expires)","# +
            #""kind":"\#(kind)","count":\#(count),"accounts":["me@example.com"],"# +
            #""topSenders":[{"address":"news@list.example","count":9},{"address":"deals@shop.example","count":3}],"# +
            #""sample":[{"id":"e1","from":"news@list.example","subject":"weekly digest","receivedAt":"2026-12-01T00:00:00.000Z"},"# +
            #"{"id":"e2","from":"deals@shop.example","subject":"","receivedAt":"2026-12-02T00:00:00.000Z"}],"# +
            #""undoable":\#(kind != "unsubscribe")\#(details)"# + "}"
    }

    static let blockDetails =
        #","block":{"scope":"SENDER","value":"news@list.example","mode":"SPAM","applyToExisting":true,"truncated":false}"#
    static let unsubscribeDetails =
        #","unsubscribe":{"senders":[{"sender":"news@list.example","account":null},"# +
        #"{"sender":"deals@shop.example","account":"work@corp.example"}],"# +
        #""needsConfirmation":[{"sender":"promo@x.example","code":"NEEDS_CONFIRMATION"}],"alsoArchive":true}"#

    /// A readable plan of each kind the API proposes.
    static func draft(_ kind: ChatMailKind, expires: String = later) -> String {
        switch kind {
        case .block: plan(kind.rawValue, expires: expires, details: blockDetails)
        case .unsubscribe: plan(kind.rawValue, expires: expires, details: unsubscribeDetails, count: 2)
        default: plan(kind.rawValue, expires: expires)
        }
    }

    static func undoCard(expires: String = later) -> String {
        #"{"type":"undo","batchId":"\#(batchID)","action":"archive","count":12,"# +
            #""createdAt":"2026-12-08T00:00:00.000Z","undoExpiresAt":"\#(expires)"}"#
    }

    /// The chat turn's answer, with or without a card.
    static func reply(_ draft: String?) -> String {
        let card = draft.map { #","mailActionDraft":"# + $0 } ?? ""
        return #"{"reply":"here is the plan","eventDraft":null"# + card + "}"
    }

    static func decoded(_ json: String) -> ChatTurnResponse? {
        try? JSONDecoder().decode(ChatTurnResponse.self, from: Data(json.utf8))
    }

    static func card(_ draftJSON: String) -> ChatMailCard? {
        decoded(reply(draftJSON))?.mailActionDraft.map { ChatMailCard(draft: $0) }
    }

    // MARK: Answers

    static func mailDone(_ kind: String, status: String = "DONE", succeeded: Int = 12, failed: String = "") -> String {
        #"{"success":true,"data":{"kind":"\#(kind)","result":{"batchId":"\#(batchID)","status":"\#(status)","# +
            #""requested":12,"succeeded":\#(succeeded),"failed":[\#(failed)]}}}"#
    }

    static func blockDone(_ existing: String) -> String {
        #"{"success":true,"data":{"kind":"block","block":{"id":"k1","scope":"SENDER","value":"news@list.example","# +
            #""mode":"SPAM","applyToExisting":true},"existing":\#(existing)}}"#
    }

    static let unsubscribed =
        #"{"success":true,"data":{"kind":"unsubscribe","result":{"items":[{"sender":"a@x.example","status":"done"},"# +
        #"{"sender":"b@x.example","status":"done"},{"sender":"c@x.example","status":"failed","code":"PROVIDER"}],"# +
        #""ledgerBatchId":null,"archive":null}}}"#
    static let cancelled = #"{"success":true,"data":{"planId":"\#(planID)","cancelled":true}}"#
    static let restored = #"{"success":true,"data":{"batchId":"\#(batchID)","restored":12,"failed":[],"late":0}}"#

    // MARK: Models

    /// A signed-in model on the stub that asked the assistant once; the
    /// reply carries `draftJSON` as its card.
    static func model(
        flags: ClientFlags = on, draft draftJSON: String?, _ replies: [String: Stub.Reply] = [:]
    ) async -> (AppModel, UUID?) {
        let chat: [String: Stub.Reply] = [
            newConversation: .init(body: #"{"id":"c1"}"#), turn: .init(body: reply(draftJSON)),
        ]
        let model = S.model(replies.merging(chat) { mine, _ in mine }, flags: flags)
        await model.sendChat(ask)
        return (model, model.chatMessages.first { $0.mailCard != nil }?.id)
    }

    /// A model whose thread already holds `card` (the restored history).
    static func seeded(flags: ClientFlags = on, _ card: ChatMailCard?, _ replies: [String: Stub.Reply] = [:])
        -> (AppModel, UUID)
    {
        let model = S.model(replies, flags: flags)
        let message = ChatMessage(role: .assistant, text: "here is the plan", mailCard: card)
        model.seedMainWindowForRender(inboxes: [], today: nil, pendingActions: [], commitments: [], chat: [message])
        return (model, message.id)
    }

    static func phase(_ model: AppModel, _ id: UUID?) -> ChatMailCardPhase? {
        id.flatMap { model.chatMailCard($0)?.phase }
    }

    /// Requests the model sent to the chat plan and undo routes.
    static var actionCalls: Int {
        Stub.calls.filter { $0.path.hasPrefix("/api/chat/mail-plans") || $0.path.hasPrefix("/api/email/actions") }.count
    }
}
