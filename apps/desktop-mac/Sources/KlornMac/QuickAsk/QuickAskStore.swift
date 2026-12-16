import Foundation
import Observation
import SwiftUI

// W3-mac-shell: Quick Ask (README F3, chat-assistant.md §8.2 alternative,
// platform-design-system.md §6.1 `global.summon`). ⌥⌘K from any app opens a
// small Spotlight-shaped panel: one question, one answer, and "Continue in
// Klorn" (⌘↩) hands the same conversation to the main window's Assistant
// panel. Quick Ask never approves anything — a reply that proposes a send, a
// clean-up or an event says "Review in Klorn" and opens the main window,
// where the full context is (deterministic floor, chat-assistant.md §5.5).
// Behind the native shell (`nativeChrome`) AND the Settings switch "Quick Ask
// with the global shortcut" (ON by default, founder decision 2026-12-15);
// either one off, ⌥⌘K raises the main window as it always did.

/// Pure Quick Ask rules, pinned by `SelfCheckShellW3.swift`.
enum QuickAskRules {
    /// After this long without a question, the next one starts a fresh
    /// conversation (the server keeps the old one in the Assistant's list).
    static let idleSeconds: TimeInterval = 5 * 60
    /// The panel: 680pt wide; input-only height, and the height with an answer.
    static let width: CGFloat = 680
    static let collapsedHeight: CGFloat = 64
    static let expandedHeight: CGFloat = 440

    static func startsNewConversation(lastActivity: Date?, now: Date) -> Bool {
        guard let lastActivity else { return true }
        return now.timeIntervalSince(lastActivity) >= idleSeconds
    }

    /// What ⌥⌘K does. Native shell + Quick Ask on: toggle the panel.
    /// Otherwise the shipped rule: raise the window, or hide Klorn when the
    /// main window is already frontmost.
    enum HotKeyAction: Equatable, Sendable { case showQuickAsk, hideQuickAsk, raise, hide }

    static func hotKeyAction(
        native: Bool, quickAskEnabled: Bool, panelVisible: Bool, mainWindowFrontmost: Bool
    ) -> HotKeyAction {
        if native && quickAskEnabled { return panelVisible ? .hideQuickAsk : .showQuickAsk }
        return mainWindowFrontmost ? .hide : .raise
    }

    /// A turn that proposes an action is never approved here: the answer
    /// shows "Review in Klorn" instead of any card.
    static func needsReview(_ turn: ChatTurnResponse) -> Bool {
        turn.eventDraft != nil || turn.mailActionDraft != nil
    }

    /// The panel's frame on a screen: centred, its top a quarter down the
    /// visible area (Spotlight's place), clamped inside the screen.
    static func frame(visible: CGRect, height: CGFloat) -> CGRect {
        let w = min(width, visible.width - 32)
        let x = visible.midX - w / 2
        let top = visible.maxY - visible.height / 4
        let y = max(visible.minY + 16, top - height)
        return CGRect(x: x.rounded(), y: y.rounded(), width: w.rounded(), height: height)
    }

    /// The answer read aloud on arrival, trimmed (VoiceOver).
    static func announcement(_ text: String) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.count > 200 ? String(trimmed.prefix(200)) + "…" : trimmed
    }
}

/// Quick Ask's conversation: its own server `Conversation`, the same kind
/// the Assistant panel lists. Owned by `ShellStore`.
@MainActor
@Observable
final class QuickAskStore {
    private let api: APIClient
    var input = ""
    private(set) var messages: [ChatMessage] = []
    private(set) var busy = false
    /// The last answer proposed an action: show "Review in Klorn".
    private(set) var needsReview = false
    private(set) var conversationId: String?
    /// Bumped each time the panel shows: the field takes focus again.
    private(set) var focusRequest = 0
    @ObservationIgnored private var lastActivity: Date?
    @ObservationIgnored private var generation = 0
    @ObservationIgnored var clock: () -> Date = { Date() }
    @ObservationIgnored var onUnauthorized: (() -> Void)?

    init(api: APIClient) { self.api = api }

    var canSend: Bool { canSendChat(input.trimmingCharacters(in: .whitespacesAndNewlines), busy: busy) }

    /// Called as the panel opens: a long-idle conversation starts over.
    func prepareForShow() {
        guard !busy, QuickAskRules.startsNewConversation(lastActivity: lastActivity, now: clock()) else { return }
        startOver()
    }

    func requestFocus() { focusRequest &+= 1 }

    /// New Question in the panel, or the idle rule: a blank question, a new conversation.
    func startOver() {
        generation &+= 1
        messages = []
        conversationId = nil
        needsReview = false
        busy = false
        input = ""
    }

    func send() async {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard canSendChat(text, busy: busy) else { return }
        let started = generation
        input = ""
        needsReview = false
        messages.append(ChatMessage(role: .user, text: text))
        busy = true
        lastActivity = clock()
        defer { if started == generation { busy = false } }
        do {
            if conversationId == nil {
                let conv: ChatConversation = try await api.post(
                    "/api/chat/conversations", json: [:], as: ChatConversation.self)
                guard started == generation else { return }
                conversationId = conv.id
            }
            guard let id = conversationId else { return }
            // No mail cards asked for: Quick Ask shows no approval surface.
            let turn: ChatTurnResponse = try await api.post(
                "/api/chat/conversations/\(id)/messages",
                encodable: ChatTurnRequest(text: text, context: nil, cards: nil),
                as: ChatTurnResponse.self)
            guard started == generation else { return }
            // The bubbles without any card: an event draft stays on the
            // message (for the hand-off), but Quick Ask never draws it.
            messages.append(contentsOf: chatTurnBubbles(turn, mailCards: false))
            needsReview = QuickAskRules.needsReview(turn)
            lastActivity = clock()
            if let reply = messages.last(where: { $0.role != .user }) {
                AccessibilityNotification.Announcement(QuickAskRules.announcement(reply.text)).post()
            }
        } catch APIError.unauthorized {
            guard started == generation else { return }
            onUnauthorized?()
        } catch {
            guard started == generation else { return }
            messages.append(ChatMessage(role: .failure, text: L("chat.send.failed", AppModel.describe(error))))
        }
    }

    /// Sign-out: nothing of the last session stays.
    func reset() { startOver() }
}
