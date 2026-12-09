import Foundation

// What the clean-up notices and sheets say, from the server's answers and
// fixed codes. The same keys and choices as the web (mail-cleanup-model.ts,
// lib/sender-unsubscribe.ts, lib/sender-blocks.ts), in the Mac catalogue.

enum MailCleanupMessages {
    /// After one mail moved (DONE_KEYS `one`).
    static func done(_ entry: MailCleanupEntry) -> String {
        switch entry {
        case .archive: L("mailClean.done.archive")
        case .trash: L("mailClean.done.trash")
        case .reportSpam: L("mailClean.done.spam")
        case .keepSpam: L("mailClean.done.keepSpam")
        case .notSpam: L("mailClean.done.notSpam")
        case .unsubscribe, .blockSender: ""
        }
    }

    /// Why the mail was not moved: the shared cause, else the general line.
    static func failure(_ failures: [MailActionResult.Failure]) -> String {
        let codes = Set(failures.map(\.code))
        switch codes.count == 1 ? codes.first : nil {
        case "NOT_CONNECTED": return L("mailClean.failed.reconnect")  // wire-value
        case "UNSUPPORTED": return L("mailClean.failed.unsupported")  // wire-value
        case "CHANGED": return L("mailClean.failed.changed")  // wire-value
        case "PROVIDER_RATE_LIMITED": return L("mailClean.failed.busy")  // wire-value
        default: return L("mailClean.failed.some")
        }
    }

    /// A refused action or undo, by the route's code (ERROR_KEYS).
    static func refusal(_ code: String?) -> String {
        switch code {
        case "BATCH_RUNNING": L("mailClean.error.running")  // wire-value
        case "ALREADY_UNDONE": L("mailClean.error.alreadyRestored")  // wire-value
        case "UNDO_EXPIRED": L("mailClean.error.undoExpired")  // wire-value
        case "UNDO_RUNNING": L("mailClean.error.restoring")  // wire-value
        case "NOT_FOUND": L("mailClean.error.notFound")  // wire-value
        default: L("mailClean.error.generic")
        }
    }

    /// After an undo landed: restored, restored later (another account
    /// syncs it back), partly, or still running on the server.
    static func undone(_ result: MailUndoResult) -> String {
        if result.status == "UNDOING" { return L("mailClean.restoring") }  // wire-value
        if result.failed?.isEmpty == false { return L("mailClean.undo.partial") }
        if (result.late ?? 0) > 0 { return L("mailClean.undo.late") }
        return L("mailClean.undo.restored")
    }

    // MARK: Unsubscribe

    /// The sheet's refusal line (senderUnsubscribeErrorKey).
    static func unsubscribeRefusal(_ code: String?) -> String {
        switch code {
        case "RECEIPT_UNAVAILABLE": L("senderUnsubscribe.error.receipt")  // wire-value
        case "NO_UNSUBSCRIBE_INFO": L("senderUnsubscribe.error.noInfo")  // wire-value
        case "NOT_FOUND": L("senderUnsubscribe.error.notFound")  // wire-value
        case "CANNOT_SEND": L("senderUnsubscribe.error.cannotSend")  // wire-value
        case "RECIPIENT_CHANGED": L("senderUnsubscribe.error.recipientChanged")  // wire-value
        case "BLOCK_UNAVAILABLE": L("senderUnsubscribe.error.blockUnavailable")  // wire-value
        case "PUBLIC_DOMAIN": L("senderBlock.error.publicDomain")  // wire-value
        case "OWN_ADDRESS": L("senderBlock.error.ownAddress")  // wire-value
        case "INVALID_VALUE": L("senderBlock.error.invalid")  // wire-value
        case "TOO_MANY_BLOCKS": L("senderBlock.error.tooMany")  // wire-value
        default: L("senderUnsubscribe.error.failed")
        }
    }

    /// The account line: the account's address, or "your main account".
    static func account(_ preview: SenderUnsubscribePreview) -> String {
        preview.accountLabel ?? L("senderUnsubscribe.account.primary")
    }

    /// How this list unsubscribes, in the sheet's words (MethodLines).
    static func methodLines(_ preview: SenderUnsubscribePreview) -> [String] {
        let account = account(preview)
        let recipient = preview.mailtoRecipient
        switch preview.method {
        case "one-click":  // wire-value
            var lines = [L("senderUnsubscribe.method.oneClick")]
            if let recipient { lines.append(L("senderUnsubscribe.method.mailtoFallback", account, recipient)) }
            return lines
        case "mailto" where recipient != nil:  // wire-value
            return [L("senderUnsubscribe.method.mailto", account, recipient ?? "")]
        default:
            return [L("senderUnsubscribe.method.link", preview.linkHost ?? L("senderUnsubscribe.method.linkUnknownHost"))]
        }
    }

    /// Whether the sheet says "This can't be undone." (everything but a link).
    static func cannotUndo(_ preview: SenderUnsubscribePreview) -> Bool {
        preview.method != "link"  // wire-value
    }

    /// The receipt note for a mailto the user may send.
    static func showsReceiptNote(_ preview: SenderUnsubscribePreview) -> Bool {
        preview.mailtoRecipient != nil && preview.method != "link"  // wire-value
    }

    /// The notice after one unsubscribe (unsubscribeOutcomeMessage + the block part).
    static func unsubscribed(_ result: SenderUnsubscribeResult, chinese: Bool) -> String {
        let archive = result.archive
        let archived = archive?.status == "SKIPPED" ? 0 : (archive?.requested ?? 0)  // wire-value
        let first: String
        if !result.unsubscribe.done {
            first = archived > 0 ? L("senderUnsubscribe.toast.linkArchived", archived) : L("senderUnsubscribe.toast.link")
        } else if archive?.status == "SKIPPED", archive?.code == "BATCH_RUNNING" {  // wire-value
            first = L("senderUnsubscribe.toast.doneArchiveBusy")
        } else if archive?.status == "SKIPPED", archive?.code == "ARCHIVE_FAILED" {  // wire-value
            first = L("senderUnsubscribe.toast.doneArchiveFailed")
        } else {
            first = archived > 0 ? L("senderUnsubscribe.toast.doneArchived", archived) : L("senderUnsubscribe.toast.done")
        }
        guard let block = result.block else { return first }
        let second: String
        if block.status == "BLOCKED", let value = block.value {  // wire-value
            second = L("senderBlock.done", blockTarget(scope: block.scope, value: value))
        } else {
            second = block.code == "TOO_MANY_BLOCKS"  // wire-value
                ? L("senderBlock.error.tooMany") : L("senderUnsubscribe.toast.blockFailed")
        }
        // Chinese sentences end in "。" and take no space (joinToastParts).
        return first + (chinese ? "" : " ") + second
    }

    /// Whether the block half of an unsubscribe failed (the notice reads as an error).
    static func unsubscribeBlockFailed(_ result: SenderUnsubscribeResult) -> Bool {
        result.block.map { $0.status != "BLOCKED" } ?? false  // wire-value
    }

    // MARK: Block sender

    /// "someone@x.com", or "@x.com" for a whole domain.
    static func blockTarget(scope: String?, value: String) -> String {
        scope == "DOMAIN" ? "@\(value)" : value  // wire-value
    }

    /// The count line under a choice (countLabel).
    static func blockCount(_ side: SenderBlockPreview.Side) -> String {
        side.truncated
            ? L("senderBlock.sheet.existing.newest", side.count) : L("senderBlock.sheet.existing", side.count)
    }

    /// The notice after a block (blockedToast).
    static func blocked(_ created: SenderBlockCreated) -> String {
        let target = blockTarget(scope: created.block.scope, value: created.block.value)
        guard let existing = created.existing else { return L("senderBlock.done", target) }
        switch existing.status {
        case "RUNNING": return L("senderBlock.done.running", target, existing.requested ?? 0)  // wire-value
        case "FAILED", "ERROR": return L("senderBlock.done.existingFailed", target)  // wire-value
        case "BUSY": return L("senderBlock.done.busy", target)  // wire-value
        case "DONE", "PARTIAL": return L("senderBlock.done.moved", target, existing.succeeded ?? 0)  // wire-value
        default: return L("senderBlock.done", target)
        }
    }

    /// Whether a block moved (or is moving) mail already here: the list reloads.
    static func blockMovedExisting(_ created: SenderBlockCreated) -> Bool {
        guard let status = created.existing?.status else { return false }
        return ["DONE", "PARTIAL", "RUNNING"].contains(status)  // wire-value
    }

    /// The sheet's refusal line (senderBlockFailureKey).
    static func blockRefusal(_ failure: MailCleanupFailure) -> String {
        switch failure.code {
        case "PUBLIC_DOMAIN": return L("senderBlock.error.publicDomain")  // wire-value
        case "OWN_ADDRESS": return L("senderBlock.error.ownAddress")  // wire-value
        case "INVALID_VALUE": return L("senderBlock.error.invalid")  // wire-value
        case "TOO_MANY_BLOCKS": return L("senderBlock.error.tooMany")  // wire-value
        case "NOT_FOUND": return L("senderBlock.error.notFound")  // wire-value
        default: return failure.status == 429 ? L("senderBlock.error.rateLimited") : L("senderBlock.error.failed")
        }
    }
}
