import Foundation

// What the chat's clean-up card says and when its buttons show (PR7b): the
// web's lib/chat-mail-card.ts and components/mail-action-card.tsx, in the Mac
// catalogue. Pure, pinned by the self-check.

/// The button a request belongs to (one at a time per card).
enum ChatMailCardButton: Hashable, Sendable {
    case confirm
    case cancel
    case restore
}

/// How far a card got (the web card's `Phase`).
enum ChatMailCardPhase: Hashable, Sendable {
    case idle
    case running(ChatMailCardButton)
    case done(String)
    /// `final`: a retry can't fix it (used, cancelled, expired, gone, or an
    /// unsubscribe that may have partly run), so the buttons go.
    case refused(String, final: Bool)
}

/// A card on an assistant message: the draft, and its phase.
struct ChatMailCard: Hashable, Sendable {
    let draft: ChatMailDraft
    var phase: ChatMailCardPhase = .idle
}

enum ChatMailCardRules {
    /// The card type the request names (`MAIL_ACTION_CARD`).
    static let cardType = "mailAction"  // wire-value
    /// Confirm, Cancel and Restore: the 44pt target of the web's `size="lg"`.
    static let buttonHeight: CGFloat = 44
    /// Rows of the sample and of the top senders (the web's 3 and 3).
    static let sampleRows = 3
    static let topSenderRows = 3

    /// `cards` for the chat request: only while `/me` says chat cards are on.
    static func requestCards(enabled: Bool) -> [String]? {
        enabled ? [cardType] : nil
    }

    // MARK: Phase

    /// Whether the buttons stay: idle, running, or a refusal a retry can fix.
    static func actionable(_ phase: ChatMailCardPhase) -> Bool {
        switch phase {
        case .idle, .running: true
        case .done: false
        case .refused(_, let final): !final
        }
    }

    static func isRunning(_ phase: ChatMailCardPhase) -> Bool {
        if case .running = phase { return true }
        return false
    }

    /// Past `expiresAt` (or a date that does not read).
    static func expired(_ draft: ChatMailDraft, now: Date) -> Bool {
        guard let at = draft.expiresAt else { return true }
        return at <= now
    }

    /// Confirm / Cancel / Restore show: actionable and not expired.
    static func showsButtons(_ card: ChatMailCard, now: Date) -> Bool {
        actionable(card.phase) && !expired(card.draft, now: now)
    }

    /// A press may send: the buttons show and nothing of this card is in flight.
    static func maySend(_ card: ChatMailCard, now: Date) -> Bool {
        showsButtons(card, now: now) && !isRunning(card.phase)
    }

    /// The line in place of the buttons once the card expired.
    static func expiredLine(_ draft: ChatMailDraft) -> String {
        switch draft {
        case .plan: L("chatMail.expired")
        case .undo: L("mailClean.error.undoExpired")
        }
    }

    // MARK: Refusals

    /// The phase after a refused request: the route's status and fixed code.
    /// Any 404 (the card's plan or batch, or the route switched off) means
    /// this card is gone.
    static func refusal(status: Int?, code: String?) -> ChatMailCardPhase {
        if status == 404 { return .refused(L("chatMail.error.gone"), final: true) }
        return .refused(refusalText(status: status, code: code), final: isFinal(code))
    }

    /// The web's FINAL_CODES and the PLAN_ / UNDO_ prefixes.
    static func isFinal(_ code: String?) -> Bool {
        guard let code else { return false }
        return ["NOT_FOUND", "UNSUBSCRIBE_FAILED", "ALREADY_UNDONE", "NOT_UNDOABLE"].contains(code)  // wire-value
            || code.hasPrefix("PLAN_") || code.hasPrefix("UNDO_")  // wire-value
    }

    private static func refusalText(status: Int?, code: String?) -> String {
        switch code {
        case "PUBLIC_DOMAIN": return L("senderBlock.error.publicDomain")  // wire-value
        case "OWN_ADDRESS": return L("senderBlock.error.ownAddress")  // wire-value
        case "INVALID_VALUE": return L("senderBlock.error.invalid")  // wire-value
        case "TOO_MANY_BLOCKS": return L("senderBlock.error.tooMany")  // wire-value
        case "PLAN_USED": return L("chatMail.error.used")  // wire-value
        case "PLAN_CANCELLED": return L("chatMail.error.cancelled")  // wire-value
        case "PLAN_MISMATCH": return L("chatMail.error.changed")  // wire-value
        case "PLAN_EXPIRED": return L("chatMail.expired")  // wire-value
        case "UNSUBSCRIBE_FAILED": return L("chatMail.error.unsubscribeFailed")  // wire-value
        case "BATCH_RUNNING": return L("mailClean.error.running")  // wire-value
        case "ALREADY_UNDONE": return L("mailClean.error.alreadyRestored")  // wire-value
        case "UNDO_EXPIRED", "NOT_UNDOABLE": return L("mailClean.error.undoExpired")  // wire-value
        case "UNDO_RUNNING": return L("mailClean.error.restoring")  // wire-value
        default: break
        }
        if status == 429 { return L("senderBlock.error.rateLimited") }
        // No code, no answer, or a 5xx: part of it may have run, so say
        // where to look. Any other refusal (a 403 included) is the generic one.
        guard code != nil, let status, status < 500 else { return L("chatMail.error.unknown") }
        return L("mailClean.error.generic")
    }

    // MARK: Words

    static func title(_ plan: ChatMailPlan) -> String {
        switch plan.kind {
        case .trash: L("chatMail.title.trash", plan.count)
        case .archive: L("chatMail.title.archive", plan.count)
        case .spam: L("chatMail.title.spam", plan.count)
        case .notSpam: L("chatMail.title.notSpam", plan.count)
        case .block: L("chatMail.title.block", blockTarget(plan))
        case .unsubscribe: L("chatMail.title.unsubscribe", plan.count)
        }
    }

    /// "someone@x.com", or "@x.com" for a whole domain (the Mac's block notices).
    static func blockTarget(_ plan: ChatMailPlan) -> String {
        guard let block = plan.block else { return "" }
        return MailCleanupMessages.blockTarget(scope: block.scope, value: plain(block.value))
    }

    static func confirmTitle(_ plan: ChatMailPlan) -> String {
        switch plan.kind {
        case .trash: L("chatMail.confirm.trash", plan.count)
        case .archive: L("chatMail.confirm.archive", plan.count)
        case .spam: L("chatMail.confirm.spam", plan.count)
        case .notSpam: L("chatMail.confirm.notSpam", plan.count)
        case .block: L("chatMail.confirm.block")
        case .unsubscribe: L("chatMail.confirm.unsubscribe", plan.count)
        }
    }

    /// Trash, spam, a block and an unsubscribe confirm in the danger style.
    static func isDanger(_ kind: ChatMailKind) -> Bool {
        kind != .archive && kind != .notSpam
    }

    static func blockModeLine(_ mode: String) -> String {
        switch mode {
        case "TRASH": L("chatMail.block.modeTrash")  // wire-value
        case "ARCHIVE": L("chatMail.block.modeArchive")  // wire-value
        default: L("chatMail.block.modeSpam")
        }
    }

    /// The block's line about the mail already in Klorn.
    static func blockExistingLine(_ plan: ChatMailPlan) -> String {
        guard let block = plan.block else { return "" }
        let line = block.applyToExisting && plan.count > 0
            ? L("chatMail.block.existing", plan.count) : L("chatMail.block.keep")
        return block.truncated ? line + " " + L("chatMail.block.truncated") : line
    }

    /// "a@x.com (5), b@y.com (3)" — the first three.
    static func topSendersLine(_ plan: ChatMailPlan) -> String? {
        let senders = plan.topSenders.prefix(topSenderRows)
        guard !senders.isEmpty else { return nil }
        return L("chatMail.topSenders", senders.map { "\(plain($0.address)) (\($0.count))" }.joined(separator: ", "))
    }

    /// The accounts line: the user's own mailboxes.
    static func accountsLine(_ plan: ChatMailPlan) -> String? {
        guard !plan.accounts.isEmpty else { return nil }
        return L("chatMail.accounts", plan.accounts.map(plain).joined(separator: ", "))
    }

    /// The sample's lines: the subject, or the sender when there is none.
    static func sampleLines(_ plan: ChatMailPlan) -> [String] {
        plan.sample.prefix(sampleRows).map { oneLine($0.subject.isEmpty ? $0.from : $0.subject) }
    }

    /// A sender's text on one line.
    static func oneLine(_ text: String) -> String {
        plain(text).components(separatedBy: .newlines).joined(separator: " ").trimmingCharacters(in: .whitespaces)
    }

    /// Sender-controlled text without invisible format and control
    /// characters (bidi overrides, zero-width marks), which could make a
    /// card read other than what it does. Line breaks stay for `oneLine`.
    static func plain(_ text: String) -> String {
        let kept = text.unicodeScalars.filter { scalar in
            if scalar == "\n" || scalar == "\r" { return true }
            switch scalar.properties.generalCategory {
            case .format, .control: return false
            default: return true
            }
        }
        return String(String.UnicodeScalarView(kept))
    }

    /// The note under the details: where to restore it, or that it can't be.
    static func undoNote(_ plan: ChatMailPlan) -> String {
        plan.undoable ? L("chatMail.undoNote") : L("chatMail.noUndo")
    }

    /// "12 archived" — what the last clean-up did, on the undo card.
    static func undoLine(_ undo: ChatMailUndo) -> String {
        doneMany(undo.action, undo.count)
    }

    static func cardLabel(_ draft: ChatMailDraft) -> String {
        switch draft {
        case .plan(let plan): L("chatMail.card.a11y", title(plan))
        case .undo: L("chatMail.card.a11y", L("chatMail.undo.title"))
        }
    }

    // MARK: Outcomes

    /// What the card says after Confirm. A clean-up the server still runs
    /// (its 202) says so; one that moved nothing says why, and the card is used.
    static func outcome(_ answer: ChatMailConfirmAnswer) -> ChatMailCardPhase {
        switch answer {
        case .mail(let action, let result):
            if result.status == "RUNNING" { return .done(L("chatMail.done.stillRunning")) }  // wire-value
            if result.succeeded == 0, !result.failed.isEmpty {
                return .refused(MailCleanupMessages.failure(result.failed), final: true)
            }
            return .done(result.succeeded == 1 ? doneOne(action) : doneMany(action, result.succeeded))
        case .block(let existing):
            return .done(blockDone(existing))
        case .unsubscribe(let done, let total):
            return .done(L("chatMail.done.unsubscribe", done, total))
        }
    }

    private static func blockDone(_ existing: SenderBlockCreated.Existing?) -> String {
        switch existing?.status {
        case "ERROR", "BUSY", "FAILED": return L("chatMail.done.blockNotMoved")  // wire-value
        case "RUNNING": return L("chatMail.done.blockMoving")  // wire-value
        default:
            let moved = existing?.succeeded ?? 0
            return moved > 0 ? L("chatMail.done.blockMoved", moved) : L("chatMail.done.block")
        }
    }

    private static func doneOne(_ action: MailCleanupAction) -> String {
        switch action {
        case .archive: L("mailClean.done.archive")
        case .trash: L("mailClean.done.trash")
        case .spam: L("mailClean.done.spam")
        case .notSpam: L("mailClean.done.notSpam")
        }
    }

    private static func doneMany(_ action: MailCleanupAction, _ count: Int) -> String {
        switch action {
        case .archive: L("chatMail.done.archive", count)
        case .trash: L("chatMail.done.trash", count)
        case .spam: L("chatMail.done.spam", count)
        case .notSpam: L("chatMail.done.notSpam", count)
        }
    }

    /// The ⌘Z entry a confirmed mail plan goes under (Edit ▸ Undo <action>).
    static func undoEntry(_ action: MailCleanupAction) -> MailCleanupEntry {
        switch action {
        case .archive: .archive
        case .trash: .trash
        case .spam: .reportSpam
        case .notSpam: .notSpam
        }
    }
}
