import AppKit
import Foundation
import Observation
import SwiftUI

/// A one-line notice in the main window after a clean-up: what happened,
/// with Undo while the batch can still be undone.
struct MailCleanupNotice: Equatable, Sendable {
    let id: Int
    let title: String
    /// The mail's subject, for one mail.
    let detail: String?
    let undoable: Bool
    /// Drawn as a failure (a block that was not saved).
    var isError = false
}

/// The Unsubscribe… sheet (the web's UnsubscribeSheet).
struct UnsubscribeSheetState: Equatable, Sendable {
    enum Phase: Equatable, Sendable {
        case loading
        case ready(SenderUnsubscribePreview)
        case failed(String)
    }

    let emailID: String
    var phase: Phase = .loading
    var alsoArchive = true
    var alsoBlock = false
    var running = false
    var runError: String?

    var preview: SenderUnsubscribePreview? {
        if case .ready(let preview) = phase { return preview }
        return nil
    }

    /// "Also archive" can run: something to archive, not too much.
    var canArchive: Bool { preview.map { $0.archivable > 0 && !$0.archiveTooMany } ?? false }
    var archiving: Bool { canArchive && alsoArchive }

    /// "Also block" is offered with unsubscribe and sender block on (the web's
    /// raw flags) and an address to block.
    func blockOffered(_ flags: MailCleanupFlags) -> Bool {
        flags.alsoBlock && preview?.sender != nil
    }

    func blocking(_ flags: MailCleanupFlags) -> Bool { blockOffered(flags) && alsoBlock }

    /// The confirm button's words.
    var confirmTitle: String {
        archiving ? L("senderUnsubscribe.confirmArchive") : L("senderUnsubscribe.confirm")
    }
}

/// The Block sender sheet (the web's BlockSenderSheet).
struct BlockSheetState: Equatable, Sendable {
    enum Phase: Equatable, Sendable {
        case loading
        case ready(SenderBlockPreview)
        case failed(String)
    }

    static let scopes = ["SENDER", "DOMAIN"]  // wire-value
    static let modes = ["SPAM", "TRASH", "ARCHIVE"]  // wire-value

    let emailID: String
    var phase: Phase = .loading
    var scope = "SENDER"  // wire-value
    var mode = "SPAM"  // wire-value
    var applyToExisting = true
    var running = false
    var runError: String?

    var preview: SenderBlockPreview? {
        if case .ready(let preview) = phase { return preview }
        return nil
    }

    /// The side the counts follow: the domain only when it can be blocked.
    var side: SenderBlockPreview.Side? {
        guard let preview else { return nil }
        if scope == "DOMAIN", let domain = preview.domain { return domain }  // wire-value
        return preview.sender
    }

    /// Nothing to move: the box is off and disabled.
    var canApply: Bool { (side?.count ?? 0) > 0 }

    static func modeTitle(_ mode: String) -> String {
        switch mode {
        case "TRASH": L("senderBlock.mode.trash")  // wire-value
        case "ARCHIVE": L("senderBlock.mode.archive")  // wire-value
        default: L("senderBlock.mode.spam")
        }
    }
}

/// Holds the window's undo manager for ⌘Z: one mail batch on it at a time,
/// under Edit ▸ Undo <action>.
@MainActor
final class MailUndoRegistrar {
    weak var manager: UndoManager?

    /// Replaces any batch registered before (only the last one undoes).
    func register(title: String, perform: @escaping @MainActor @Sendable () -> Void) {
        guard let manager else { return }
        manager.removeAllActions(withTarget: self)
        manager.registerUndo(withTarget: self) { _ in
            Task { @MainActor in perform() }
        }
        manager.setActionName(title)
    }

    func clear() {
        manager?.removeAllActions(withTarget: self)
    }
}

/// The Mac's mail clean-up state and its calls to the server. The routes
/// are the web's (MailCleanupWire); AppModel decides what the list does.
@MainActor
@Observable
final class MailCleanupStore {
    private let api: APIClient

    /// ⌘Z's batch: the user's last one.
    private(set) var lastBatch: MailUndoBatch?
    private(set) var notice: MailCleanupNotice?
    var unsubscribe: UnsubscribeSheetState?
    var block: BlockSheetState?

    @ObservationIgnored let undoRegistrar = MailUndoRegistrar()
    @ObservationIgnored private var noticeTask: Task<Void, Never>?
    @ObservationIgnored private var noticeSerial = 0
    /// Opens a link an unsubscribe hands back. Swapped in the self-check, so
    /// a check never opens a browser.
    @ObservationIgnored var openURL: @MainActor (URL) -> Void = { NSWorkspace.shared.open($0) }

    init(api: APIClient) {
        self.api = api
    }

    // MARK: Requests

    func execute(_ action: MailCleanupAction, emailID: String) async throws -> MailActionResult {
        try await post(MailCleanupPaths.actions, MailActionBody(action: action.rawValue, ids: [emailID]))
    }

    /// No body, as the web sends it.
    func undo(batchId: String) async throws -> MailUndoResult {
        guard let path = MailCleanupPaths.undo(batchId: batchId) else {
            throw MailCleanupFailure(status: 404, code: "NOT_FOUND")  // wire-value
        }
        return try await call(path, body: nil)
    }

    func previewUnsubscribe(emailID: String) async throws -> SenderUnsubscribePreview {
        try await post(MailCleanupPaths.unsubscribePreview, MailEmailRefBody(emailId: emailID))
    }

    func unsubscribe(_ body: SenderUnsubscribeBody) async throws -> SenderUnsubscribeResult {
        try await post(MailCleanupPaths.unsubscribe, body)
    }

    func previewBlock(emailID: String) async throws -> SenderBlockPreview {
        try await post(MailCleanupPaths.blockPreview, MailEmailRefBody(emailId: emailID))
    }

    func createBlock(_ body: SenderBlockBody) async throws -> SenderBlockCreated {
        try await post(MailCleanupPaths.blocks, body)
    }

    /// The chat card's Confirm (PR7b): the hash the card pinned.
    func confirmChatPlan(_ plan: ChatMailPlan) async throws -> ChatMailConfirmAnswer {
        guard let path = MailCleanupPaths.chatPlan(plan.planId, .confirm) else {
            throw MailCleanupFailure(status: 404, code: "NOT_FOUND")  // wire-value
        }
        return try await post(path, ChatPlanConfirmBody(idsHash: plan.idsHash))
    }

    /// The chat card's Cancel: no body, as the web sends it.
    func cancelChatPlan(_ plan: ChatMailPlan) async throws {
        guard let path = MailCleanupPaths.chatPlan(plan.planId, .cancel) else {
            throw MailCleanupFailure(status: 404, code: "NOT_FOUND")  // wire-value
        }
        let _: ChatPlanCancelled = try await call(path, body: nil)
    }

    private func post<B: Encodable, T: Decodable>(_ path: String, _ body: B) async throws -> T {
        try await call(path, body: try JSONEncoder().encode(body))
    }

    /// 2xx → the envelope's data; 401 → `.unauthorized`; 403 → the plan's
    /// refusal or a plain one; anything else → the route's fixed code.
    private func call<T: Decodable>(_ path: String, body: Data?) async throws -> T {
        let (status, bytes) = try await api.exchange(path, method: "POST", body: body)
        switch status {
        case 200...299:
            do {
                return try JSONDecoder().decode(MailCleanupEnvelope<T>.self, from: bytes).data
            } catch {
                Log.net.debug("decode failed for \(path, privacy: .public): \(String(describing: error), privacy: .private)")
                throw APIError.decoding(path)
            }
        case 401: throw APIError.unauthorized
        case 403 where MailCleanupFailure.code(in: bytes) == APIClient.entitlementRequiredCode:
            throw APIError.entitlementRequired
        default:
            throw MailCleanupFailure(status: status, code: MailCleanupFailure.code(in: bytes))
        }
    }

    // MARK: State

    /// Remembers the batch for ⌘Z and the notice's Undo.
    func remember(_ batch: MailUndoBatch, perform: @escaping @MainActor @Sendable () -> Void) {
        lastBatch = batch
        undoRegistrar.register(title: batch.entry.title, perform: perform)
    }

    /// Takes the batch for an undo: it undoes once.
    func takeLastBatch() -> MailUndoBatch? {
        defer {
            lastBatch = nil
            undoRegistrar.clear()
        }
        return lastBatch
    }

    /// A batch restored elsewhere (the chat's undo card) leaves ⌘Z: it undoes once.
    func forgetBatch(id: String) {
        guard lastBatch?.batchId == id else { return }
        lastBatch = nil
        undoRegistrar.clear()
    }

    func showNotice(title: String, detail: String? = nil, undoable: Bool = false, isError: Bool = false) {
        noticeSerial += 1
        let id = noticeSerial
        notice = MailCleanupNotice(id: id, title: title, detail: detail, undoable: undoable, isError: isError)
        // The notice goes in 6 s: VoiceOver hears it now (⌘Z undoes it later).
        AccessibilityNotification.Announcement(title).post()
        noticeTask?.cancel()
        noticeTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(MailUndoRules.noticeSeconds))
            guard !Task.isCancelled, self?.notice?.id == id else { return }
            self?.notice = nil
        }
    }

    func dismissNotice() {
        noticeTask?.cancel()
        notice = nil
    }

    /// Another account, or none: no batch, notice or sheet carries over.
    func reset() {
        lastBatch = nil
        undoRegistrar.clear()
        dismissNotice()
        unsubscribe = nil
        block = nil
    }

    // MARK: Render seams

    func seedForRender(notice: MailCleanupNotice?, unsubscribe: UnsubscribeSheetState?, block: BlockSheetState?) {
        self.notice = notice
        self.unsubscribe = unsubscribe
        self.block = block
    }
}
