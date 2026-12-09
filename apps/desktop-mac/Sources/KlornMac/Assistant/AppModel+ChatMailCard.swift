import Foundation
import SwiftUI

// The chat's clean-up card on the Mac (PR7b). The assistant only proposes:
// nothing moves, blocks or unsubscribes until Confirm here, through the same
// MailCleanupStore and APIClient the PR7a actions use. One request per card at
// a time, set before the first await (a double press sends once).

extension AppModel {
    /// `/me` `user.chatMailActions`: the chat asks for cards and shows them.
    var chatMailCardsEnabled: Bool { clientFlags.chatMailActions }

    /// The card on one assistant message, as the model holds it.
    func chatMailCard(_ messageID: UUID) -> ChatMailCard? {
        chatMessages.first { $0.id == messageID }?.mailCard
    }

    /// Confirm: `POST /api/chat/mail-plans/:id/confirm {idsHash}`. A mail
    /// clean-up that moved something goes on ⌘Z (the PR7a undo), and the
    /// list reloads either way.
    func confirmChatMailPlan(_ messageID: UUID, now: Date = Date()) async {
        guard case .plan(let plan)? = chatMailCard(messageID)?.draft,
              beginChatMailRequest(messageID, .confirm, now: now)
        else { return }
        let session = sessionGeneration
        do {
            let answer = try await mailCleanup.confirmChatPlan(plan)
            guard isCurrent(session) else { return }
            finishChatMail(messageID, ChatMailCardRules.outcome(answer))
            if case .mail(let action, let result) = answer,
               let batch = MailUndoRules.batch(
                   from: result, entry: ChatMailCardRules.undoEntry(action), itemIDs: [], emailIDs: [],
                   subject: nil, at: Date())
            {
                rememberForUndo(batch)
            }
            Task { await loadQueue() }
        } catch _ where !isCurrent(session) {
            return
        } catch {
            failChatMail(messageID, error)
        }
    }

    /// Cancel: `POST /api/chat/mail-plans/:id/cancel`, no body. Nothing changed.
    func cancelChatMailPlan(_ messageID: UUID, now: Date = Date()) async {
        guard case .plan(let plan)? = chatMailCard(messageID)?.draft,
              beginChatMailRequest(messageID, .cancel, now: now)
        else { return }
        let session = sessionGeneration
        do {
            try await mailCleanup.cancelChatPlan(plan)
            guard isCurrent(session) else { return }
            finishChatMail(messageID, .done(L("chatMail.cancelled")))
        } catch _ where !isCurrent(session) {
            return
        } catch {
            failChatMail(messageID, error)
        }
    }

    /// The undo card's Restore (decision 6): the clean-up's own undo route,
    /// no body. The batch then leaves ⌘Z: it undoes once.
    func restoreChatMailBatch(_ messageID: UUID, now: Date = Date()) async {
        guard case .undo(let undo)? = chatMailCard(messageID)?.draft,
              beginChatMailRequest(messageID, .restore, now: now)
        else { return }
        let session = sessionGeneration
        do {
            let result = try await mailCleanup.undo(batchId: undo.batchId)
            guard isCurrent(session) else { return }
            mailCleanup.forgetBatch(id: undo.batchId)
            finishChatMail(messageID, .done(MailCleanupMessages.undone(result)))
            Task { await loadQueue() }
        } catch _ where !isCurrent(session) {
            return
        } catch {
            failChatMail(messageID, error)
        }
    }

    // MARK: Phase

    /// Takes the card for one request: cards on, its buttons showing, and
    /// nothing of it in flight. Marks it running before any await.
    private func beginChatMailRequest(_ messageID: UUID, _ button: ChatMailCardButton, now: Date) -> Bool {
        guard chatMailCardsEnabled, let card = chatMailCard(messageID),
              ChatMailCardRules.maySend(card, now: now)
        else { return false }
        setChatMailPhase(messageID, .running(button))
        return true
    }

    /// 401 ends the session; a refusal says why in the route's words; a plan
    /// refusal (403) is the generic line here (decision 12: never Pro-gated);
    /// anything else may have partly run.
    private func failChatMail(_ messageID: UUID, _ error: Error) {
        switch error {
        case APIError.unauthorized:
            sessionRejected()
        case let failure as MailCleanupFailure:
            finishChatMail(messageID, ChatMailCardRules.refusal(status: failure.status, code: failure.code))
        case APIError.entitlementRequired:
            finishChatMail(messageID, ChatMailCardRules.refusal(status: 403, code: APIClient.entitlementRequiredCode))
        default:
            finishChatMail(messageID, ChatMailCardRules.refusal(status: nil, code: nil))
        }
    }

    /// Sets the outcome and says it to VoiceOver (the web's aria-live line).
    private func finishChatMail(_ messageID: UUID, _ phase: ChatMailCardPhase) {
        setChatMailPhase(messageID, phase)
        switch phase {
        case .done(let text), .refused(let text, _):
            AccessibilityNotification.Announcement(text).post()
        case .idle, .running:
            break
        }
    }
}
