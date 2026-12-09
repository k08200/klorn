import Carbon.HIToolbox
import Foundation
import SwiftUI

// Mail clean-up on the Mac (PR7a, docs/design/mail-cleanup-actions.md): the
// reading pane's More menu, the list's context menu, the Message menu, ⌘⌫,
// ⇧⌘J and ⌘Z. Pure rules, pinned by the self-check. Flags off is today's
// Mac exactly: no entry, Done dismisses.

/// The four `/me` flags folded the way the web folds them
/// (packages/web/src/app/email/_v2/mail-cleanup-model.ts `cleanupFlags`).
struct MailCleanupFlags: Equatable, Sendable {
    var cleanup = false
    var spam = false
    var senderBlock = false
    var unsubscribe = false
    /// The unsubscribe sheet's "Also block": the web reads the raw flags
    /// (`unsubscribeActions && senderBlock`, lib/sender-unsubscribe.ts), as
    /// the server does (`senderBlockOpenTo`), so it does not need the spam flag.
    var alsoBlock = false

    static let off = MailCleanupFlags()

    init(cleanup: Bool = false, spam: Bool = false, senderBlock: Bool = false, unsubscribe: Bool = false) {
        self.cleanup = cleanup
        self.spam = cleanup && spam
        self.senderBlock = self.spam && senderBlock
        self.unsubscribe = cleanup && unsubscribe
        alsoBlock = self.unsubscribe && senderBlock
    }

    init(_ client: ClientFlags) {
        self.init(
            cleanup: client.mailCleanup, spam: client.mailSpamActions,
            senderBlock: client.senderBlock, unsubscribe: client.unsubscribeActions)
    }
}

/// The action service's actions (`MAIL_ACTIONS` in mail-action-ledger.ts).
/// Delete is "trash": Klorn never deletes permanently (decision 7).
enum MailCleanupAction: String, CaseIterable, Sendable {
    case archive
    case trash
    case spam
    case notSpam = "not_spam"

    /// The mail leaves the lists (Not spam keeps it, relabelled).
    var leavesList: Bool { self != .notSpam }
}

/// One clean-up entry in a menu, in the web's order (`mailEntries`).
enum MailCleanupEntry: String, CaseIterable, Hashable, Sendable {
    case archive
    case reportSpam
    case notSpam
    case keepSpam
    case unsubscribe
    case blockSender
    case trash

    /// The service action it runs; nil for the two that open a sheet.
    var action: MailCleanupAction? {
        switch self {
        case .archive: .archive
        case .reportSpam, .keepSpam: .spam
        case .notSpam: .notSpam
        case .trash: .trash
        case .unsubscribe, .blockSender: nil
        }
    }

    /// Unsubscribe… and Block sender… open their own confirm sheet.
    var opensSheet: Bool { action == nil }

    /// Kept last, as the web keeps Delete last.
    var isDestructive: Bool { self == .trash }

    var title: String {
        switch self {
        case .archive: L("mailClean.entry.archive")
        case .reportSpam: L("mailClean.entry.reportSpam")
        case .notSpam: L("mailClean.entry.notSpam")
        case .keepSpam: L("mailClean.entry.keepSpam")
        case .unsubscribe: L("mailClean.entry.unsubscribe")
        case .blockSender: L("mailClean.entry.blockSender")
        case .trash: L("mailClean.entry.trash")
        }
    }

    var systemImage: String {
        switch self {
        case .archive: "archivebox"
        case .reportSpam, .keepSpam: "xmark.bin"
        case .notSpam: "tray.and.arrow.down"
        case .unsubscribe: "envelope.badge.shield.half.filled"
        case .blockSender: "hand.raised"
        case .trash: "trash"
        }
    }
}

/// What the menus know about the mail an entry acts on.
struct MailCleanupTarget: Equatable, Sendable {
    /// A mail attention item (source EMAIL): the only kind the service moves.
    var isMail: Bool
    /// The mail's provider labels, when its detail is loaded; nil = unknown.
    var labels: [String]?
    /// Its detail names a List-Unsubscribe method.
    var unsubscribable: Bool

    static let none = MailCleanupTarget(isMail: false, labels: nil, unsubscribable: false)
}

enum MailCleanupRules {
    /// Gmail's spam label as the detail route sends it.
    static let spamLabel = "SPAM"  // wire-value
    static let inboxLabel = "INBOX"  // wire-value
    static let emailSource = "EMAIL"  // wire-value

    /// A mail attention item: an EMAIL row with its message id. Approvals,
    /// tasks and calendar items keep their dismiss.
    static func isMail(_ item: FirewallItem) -> Bool {
        item.source == emailSource && item.email?.emailDbId.isEmpty == false
    }

    /// The message id the service is sent (EmailMessage.id, as the web's `email.id`).
    static func emailID(_ item: FirewallItem) -> String? {
        isMail(item) ? item.email?.emailDbId : nil
    }

    /// What the menus may know: labels and the unsubscribe method come from
    /// the reading pane's detail, only when it is this item's mail.
    static func target(_ item: FirewallItem?, opened: EmailDetail?) -> MailCleanupTarget {
        guard let item, let id = emailID(item) else { return .none }
        guard let opened, opened.id == id else {
            return MailCleanupTarget(isMail: true, labels: nil, unsubscribable: false)
        }
        return MailCleanupTarget(
            isMail: true, labels: opened.labels, unsubscribable: opened.unsubscribe != nil)
    }

    /// Decision 8: with the clean-up flag on, Done archives a mail through
    /// the action service; anything else keeps today's dismiss.
    static func doneArchives(_ item: FirewallItem, flags: MailCleanupFlags) -> Bool {
        flags.cleanup && isMail(item)
    }

    /// The entries beside Done (the reader's More menu, the Message menu):
    /// the web's `mailEntries` — spam entries, Unsubscribe…, Block sender…,
    /// then Delete last. Empty with the flags off or for a non-mail item.
    static func entries(flags: MailCleanupFlags, target: MailCleanupTarget) -> [MailCleanupEntry] {
        guard flags.cleanup, target.isMail else { return [] }
        var entries: [MailCleanupEntry] = []
        if flags.spam {
            // Unknown labels read as "not in spam": Report spam on a mail
            // already there is the web's Keep in Spam, the same action.
            if target.labels?.contains(spamLabel) == true {
                entries += [.notSpam, .keepSpam]
            } else {
                entries.append(.reportSpam)
            }
        }
        if flags.unsubscribe, target.unsubscribable { entries.append(.unsubscribe) }
        if flags.senderBlock { entries.append(.blockSender) }
        entries.append(.trash)
        return entries
    }

    /// The list's context menu: Archive first (the row has no Done of its
    /// own there), then the same entries.
    static func contextEntries(flags: MailCleanupFlags, target: MailCleanupTarget) -> [MailCleanupEntry] {
        let rest = entries(flags: flags, target: target)
        return rest.isEmpty ? [] : [.archive] + rest
    }

    /// Done's words: "Archive" when it archives, today's "Dismiss" otherwise.
    static func doneTitle(archives: Bool) -> String {
        archives ? L("mailClean.entry.archive") : L("mail.dismiss")
    }

    static func doneIcon(archives: Bool) -> String {
        archives ? MailCleanupEntry.archive.systemImage : ReaderActionRules.dismissIcon
    }

    /// The labels a mail carries after Not spam (the server relabels SPAM → INBOX).
    static func labelsAfterNotSpam(_ labels: [String]?) -> [String] {
        let kept = (labels ?? []).filter { $0 != spamLabel }
        return kept.contains(inboxLabel) ? kept : kept + [inboxLabel]
    }

    /// The labels after Not spam is undone: back in Spam, out of the inbox.
    static func labelsAfterNotSpamUndo(_ labels: [String]?) -> [String] {
        let kept = (labels ?? []).filter { $0 != inboxLabel }
        return kept.contains(spamLabel) ? kept : kept + [spamLabel]
    }

    /// A link the unsubscribe hands back opens only as a plain web page.
    static func externalUnsubscribeURL(_ raw: String?) -> URL? {
        guard let raw, let url = URL(string: raw),
              let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
              url.host?.isEmpty == false
        else { return nil }
        return url
    }
}

/// ⌘Z: the user's last batch, while the server still keeps it.
struct MailUndoBatch: Equatable, Sendable {
    let batchId: String
    let entry: MailCleanupEntry
    /// The attention items it hid, shown again once the undo lands.
    let itemIDs: [String]
    /// The mails it acted on (Not spam's undo puts the open one back in Spam).
    let emailIDs: [String]
    let subject: String?
    let performedAt: Date
}

enum MailUndoRules {
    /// The server keeps a batch undoable this long (`MAIL_ACTION_RETENTION_DAYS`
    /// = 30, mail-action-ledger.ts; `undoExpiresAt`).
    static let serverWindow: TimeInterval = 30 * 24 * 60 * 60
    /// How long the "Archived · Undo" notice stays (the web's UNDO_NOTICE_SECONDS).
    static let noticeSeconds = 6

    /// The batch an answer can undo: a real batch that moved something.
    static func batch(
        from result: MailActionResult, entry: MailCleanupEntry, itemIDs: [String], emailIDs: [String],
        subject: String?, at now: Date
    ) -> MailUndoBatch? {
        guard let id = result.batchId, MailCleanupPaths.undo(batchId: id) != nil, result.succeeded > 0,
              result.status != "FAILED"  // wire-value
        else { return nil }
        return MailUndoBatch(
            batchId: id, entry: entry, itemIDs: itemIDs, emailIDs: emailIDs, subject: subject, performedAt: now)
    }

    /// Strictly inside the server's window; a clock that runs backwards
    /// (before the batch) is not trusted either.
    static func canUndo(_ batch: MailUndoBatch?, now: Date) -> Bool {
        guard let batch else { return false }
        let age = now.timeIntervalSince(batch.performedAt)
        return age >= -60 && age < serverWindow
    }

    /// Whether a failed undo leaves the batch to try again (⌘Z still holds
    /// it): the request never landed, the server was busy or rate-limited it,
    /// or it failed on the server's side. A batch the server says is gone,
    /// undone or expired is not kept.
    static func keepsBatchAfterUndoFailure(status: Int?, code: String?) -> Bool {
        guard let status else { return true }
        switch code {
        case "BATCH_RUNNING", "UNDO_RUNNING": return true  // wire-value
        case "ALREADY_UNDONE", "UNDO_EXPIRED", "NOT_UNDOABLE", "NOT_FOUND": return false  // wire-value
        default: return status == 429 || status >= 500
        }
    }
}

/// The keys (decision record in the design doc, "PR7a as built").
enum MailCleanupKeys {
    /// ⇧⌘J reports spam (Mail's "Mark as Junk" chord). A menu key equivalent:
    /// nothing else in Klorn uses it (⌘J is the assistant panel).
    static let reportSpam = KeyboardShortcut("j", modifiers: [.command, .shift])

    /// ⌘⌫ deletes, but only from the list's key catcher, never as a menu key
    /// equivalent: in a text field ⌘⌫ deletes to the start of the line, and
    /// a menu item would take it from the field.
    static func isTrashChord(keyCode: UInt16, command: Bool, shift: Bool, option: Bool, control: Bool) -> Bool {
        Int(keyCode) == kVK_Delete && command && !shift && !option && !control
    }
}

/// The Message menu's clean-up items: a stable list while the flags are
/// on (disabled when the mail on screen can't take one), so the menu does
/// not grow and shrink with the selection. The spam pair follows the open
/// mail's labels.
enum MailCleanupCommandRules {
    static func items(flags: MailCleanupFlags, opened: EmailDetail?) -> [MailCleanupEntry] {
        MailCleanupRules.entries(
            flags: flags, target: MailCleanupTarget(isMail: true, labels: opened?.labels, unsubscribable: true))
    }
}
