import AppKit
import SwiftUI

// Offscreen shots of the chat's clean-up card (PR7b), part of
// `--render-previews`: the assistant thread at the dock's width with a card
// in each state. Demo data only; the views are the shipping ones on
// in-memory models. No network.

extension PreviewRender {
    private static let chatMailFuture = "2099-01-01T00:00:00.000Z"
    private static let chatMailPast = "2020-01-01T00:00:00.000Z"
    private static let chatMailAsk = "Clean up this week's newsletters"
    private static let chatMailReply = "Here is what I'd clean up. Nothing moves until you confirm."

    private static func chatMailPlanJSON(_ kind: String, count: Int, expires: String, details: String = "") -> String {
        """
        {"type":"plan","planId":"11111111-1111-4111-8111-111111111111",
         "idsHash":"\(String(repeating: "0a", count: 32))","expiresAt":"\(expires)","kind":"\(kind)","count":\(count),
         "accounts":["you@company.example"],
         "topSenders":[{"address":"news@northwind.example","count":14},{"address":"deals@shop.example","count":6},
                       {"address":"digest@updates.example","count":3}],
         "sample":[{"id":"e1","from":"news@northwind.example","subject":"Northwind Weekly: 12 stories","receivedAt":"2026-12-01T00:00:00.000Z"},
                   {"id":"e2","from":"deals@shop.example","subject":"Last call: 40% off winter boots","receivedAt":"2026-12-02T00:00:00.000Z"},
                   {"id":"e3","from":"digest@updates.example","subject":"","receivedAt":"2026-12-03T00:00:00.000Z"}],
         "undoable":\(kind != "unsubscribe")\(details)}
        """
    }

    private static let chatMailBlockDetails = """
    ,"block":{"scope":"DOMAIN","value":"shop.example","mode":"SPAM","applyToExisting":true,"truncated":false}
    """

    private static let chatMailUnsubscribeDetails = """
    ,"unsubscribe":{"senders":[{"sender":"news@northwind.example","account":null},
     {"sender":"deals@shop.example","account":"you@company.example"}],
     "needsConfirmation":[{"sender":"digest@updates.example","code":"NEEDS_CONFIRMATION"}],"alsoArchive":true}
    """

    private static let chatMailUndoJSON = """
    {"type":"undo","batchId":"22222222-2222-4222-8222-222222222222","action":"archive","count":23,
     "createdAt":"2026-12-08T00:00:00.000Z","undoExpiresAt":"2099-01-01T00:00:00.000Z"}
    """

    private static func chatMailCard(_ json: String, _ phase: ChatMailCardPhase = .idle) -> ChatMailCard? {
        (try? JSONDecoder().decode(ChatMailDraft.self, from: Data(json.utf8))).map { ChatMailCard(draft: $0, phase: phase) }
    }

    static func renderChatMailCards(dir: URL, dark: Bool) -> Bool {
        let archive = chatMailPlanJSON("archive", count: 23, expires: chatMailFuture)
        let trash = chatMailPlanJSON("trash", count: 23, expires: chatMailFuture)
        let shots: [(String, String, ChatMailCard?)] = [
            ("archive-idle", chatMailAsk, chatMailCard(archive)),
            ("trash-idle", chatMailAsk, chatMailCard(trash)),
            ("block-idle", chatMailAsk,
             chatMailCard(chatMailPlanJSON("block", count: 41, expires: chatMailFuture, details: chatMailBlockDetails))),
            ("unsubscribe-idle", chatMailAsk,
             chatMailCard(chatMailPlanJSON("unsubscribe", count: 2, expires: chatMailFuture, details: chatMailUnsubscribeDetails))),
            ("archive-done", chatMailAsk, chatMailCard(archive, .done(L("chatMail.done.archive", 23)))),
            ("trash-refused-final", chatMailAsk,
             chatMailCard(trash, .refused(L("chatMail.error.used"), final: true))),
            ("trash-refused-retry", chatMailAsk,
             chatMailCard(trash, .refused(L("mailClean.error.running"), final: false))),
            ("archive-expired", chatMailAsk,
             chatMailCard(chatMailPlanJSON("archive", count: 23, expires: chatMailPast))),
            ("undo-idle", chatMailAsk, chatMailCard(chatMailUndoJSON)),
        ]
        var ok = true
        for (name, ask, card) in shots {
            guard let card else {
                FileHandle.standardError.write(Data("render: chat card \(name) did not decode\n".utf8))
                ok = false
                continue
            }
            let model = AppModel(tokenStore: InMemoryTokenStore())
            model.seedP12ForRender(flags: ClientFlags(mailCleanup: true, chatMailActions: true), teams: [])
            model.seedMainWindowForRender(
                inboxes: [], today: nil, pendingActions: [], commitments: [],
                chat: [
                    ChatMessage(role: .user, text: ask),
                    ChatMessage(role: .assistant, text: chatMailReply, mailCard: card),
                ])
            ok = writeShot(
                "chat-mail-card-\(name)", size: CGSize(width: 360, height: 760), align: .top,
                model: model, dir: dir, dark: dark
            ) {
                AssistantThread(showsStarters: false, inlineWhenOffscreen: true)
                    .background(Theme.panel)
            } && ok
        }
        return ok
    }
}
