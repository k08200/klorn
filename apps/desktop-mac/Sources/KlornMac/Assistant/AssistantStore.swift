import AppKit
import Foundation
import Observation

// The redesigned Assistant on the Mac (chat-assistant.md E1–E3), behind
// CHAT_PANEL_V2 (`GET /api/chat/features` → panelV2). One store for the right
// panel, its expanded mode and the compact answer view: the open chat and its
// turns, the streamed steps of the turn in flight, Chats history, and the
// send cards of the chat. A card is only a draft: sending happens through the
// existing approve route, which records the ActionReceipt; nothing here sends
// on its own.

/// The keyboard hookup for the app's menus: `commandNewChat` and
/// `commandFocusComposer` map onto the shell's `AssistantMenuActions`, which
/// `AssistantPanelV2` publishes; the keys live in `ShortcutMap`.
@MainActor
protocol AssistantCommandHandling: AnyObject {
    /// ⇧⌘O: a new, empty chat.
    func commandNewChat()
    /// ⌘J on an open panel: put the cursor in the composer.
    func commandFocusComposer()
    /// Esc while generating: stop the turn.
    func commandStop()
    /// Show or hide Chats history in the panel.
    func commandToggleHistory()
}

/// One bubble of the open chat.
struct AssistantTurnV2: Identifiable, Equatable, Sendable {
    enum Role: Equatable, Sendable { case user, assistant }

    let id: String
    let role: Role
    var text: String
    var steps: [ChatStepWire] = []
    var sources: [ChatSourceWire] = []
    var pendingActionIds: [String] = []
    var eventDraft: EventDraft?
    var cancelled = false
    var errorCode: String?
    /// The turn is still running (steps arrive, no reply yet).
    var streaming = false
}

/// What the next question is about: the open mail or a calendar event.
enum AssistantContextChip: Equatable, Sendable {
    case email(id: String, title: String)
    case event(id: String, title: String)

    var title: String {
        switch self {
        case .email(_, let title), .event(_, let title): title
        }
    }
}

enum AssistantStoreRules {
    static let featuresTTL: TimeInterval = 600
    /// The founder's rule: a chat's title is its first 60 characters.
    static let titleLength = 60
    static let minPanelWidth: Double = 320
    static let maxPanelWidth: Double = 520
    static let widthDefaultsKey = "assistant.v2.panelWidth"

    static func autoTitle(_ text: String) -> String {
        let flat = text.split(whereSeparator: \.isNewline).joined(separator: " ")
            .trimmingCharacters(in: .whitespaces)
        return flat.count > titleLength ? String(flat.prefix(titleLength)) : flat
    }

    static func clampWidth(_ width: Double) -> Double {
        min(max(width, minPanelWidth), maxPanelWidth)
    }

    /// The chip → the turn's `context` (nil when there is none).
    static func requestContext(_ chip: AssistantContextChip?) -> ChatTurnRequestV2.Context? {
        switch chip {
        case .email(let id, _)?: ChatTurnRequestV2.Context(emailId: id, eventId: nil)
        case .event(let id, _)?: ChatTurnRequestV2.Context(emailId: nil, eventId: id)
        case nil: nil
        }
    }

    static func canSend(_ text: String, busy: Bool) -> Bool {
        !busy && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// Stored messages → bubbles. Tool and system rows are not shown.
    static func turns(_ stored: [ChatStoredMessageWire]) -> [AssistantTurnV2] {
        stored.compactMap { message in
            switch message.role {
            case "user":
                return AssistantTurnV2(id: message.id, role: .user, text: message.content ?? "")
            case "assistant":
                let meta = message.metadata
                return AssistantTurnV2(
                    id: message.id, role: .assistant, text: message.content ?? "",
                    steps: meta?.steps ?? [], sources: meta?.sources ?? [],
                    pendingActionIds: meta?.pendingActionIds ?? [], eventDraft: meta?.eventDraft,
                    cancelled: meta?.cancelled ?? false, errorCode: meta?.turnErrorCode)
            default:
                return nil
            }
        }
    }

    /// Applies one stream event to the turn in flight.
    static func apply(_ event: ChatTurnEventV2, to turn: inout AssistantTurnV2) {
        switch event {
        case .stepStart(let step):
            if let index = turn.steps.firstIndex(where: { $0.id == step.id }) {
                turn.steps[index] = step
            } else {
                turn.steps.append(step)
            }
        case .stepEnd(let id, let count, let ms):
            guard let index = turn.steps.firstIndex(where: { $0.id == id }) else { return }
            if let count { turn.steps[index].count = count }
            turn.steps[index].ms = ms
        case .sources(let items):
            turn.sources = items
        case .card(_, let id):
            if !turn.pendingActionIds.contains(id) { turn.pendingActionIds.append(id) }
        case .done(let done):
            finish(&turn, with: done)
        case .error(let code):
            turn.streaming = false
            turn.errorCode = code
        }
    }

    static func finish(_ turn: inout AssistantTurnV2, with done: ChatDoneWire) {
        turn.text = done.reply
        if !done.steps.isEmpty { turn.steps = done.steps }
        if !done.sources.isEmpty { turn.sources = done.sources }
        for id in done.pendingActionIds where !turn.pendingActionIds.contains(id) {
            turn.pendingActionIds.append(id)
        }
        turn.eventDraft = done.eventDraft
        turn.cancelled = done.cancelled
        turn.errorCode = done.errorCode
        turn.streaming = false
    }

    /// A send card's phase, from the row's status (the web's chat-action-model).
    enum ActionPhase: Equatable, Sendable { case pending, running, done, rejected, failed, unknown }

    static func phase(_ action: ChatPendingActionWire) -> ActionPhase {
        switch action.status.uppercased() {
        case "PENDING": .pending
        case "REJECTED": .rejected
        case "FAILED": action.outcome == "UNKNOWN" ? .unknown : .failed
        case "EXECUTED": action.result == nil ? .running : .done
        default: .running
        }
    }

    /// Only the fields the person changed go to the server.
    static func patch(original: ChatSendArgsWire, edited: ChatSendArgsWire) -> ChatDraftPatchWire {
        ChatDraftPatchWire(
            to: edited.to == original.to ? nil : edited.to,
            subject: edited.subject == original.subject ? nil : edited.subject,
            body: edited.body == original.body ? nil : edited.body)
    }

    /// The step's line in the app's words, by kind (the server's label is
    /// the English fallback).
    static func stepLabel(_ step: ChatStepWire) -> String {
        let key = "assistant.v2.step." + step.kind
        let worded = L(key)
        let base = worded == key ? step.label : worded
        guard let count = step.count else { return base }
        return L("assistant.v2.step.count", base, count)
    }
}

@MainActor
@Observable
final class AssistantStore: AssistantCommandHandling {
    @ObservationIgnored private let api: APIClient
    @ObservationIgnored private let streamer: ChatTurnStreamer
    @ObservationIgnored private var featuresFetchedAt: Date?
    @ObservationIgnored private var turnTask: Task<Void, Never>?
    @ObservationIgnored private var generation = 0

    private(set) var features = ChatFeaturesWire()
    var isOn: Bool { features.panelV2 }

    // The open chat.
    private(set) var conversationId: String?
    private(set) var conversationTitle: String?
    private(set) var turns: [AssistantTurnV2] = []
    private(set) var sending = false
    private(set) var stopping = false
    private(set) var reconnectAttempt: Int?
    private(set) var loadingThread = false
    var draftText = ""
    /// Bumped to ask the composer for keyboard focus.
    private(set) var composerFocusRequest = 0
    var errorMessage: String?

    // What the next question is about.
    var context: AssistantContextChip?

    // Chats history.
    var showHistory = false
    var historyQuery = ""
    private(set) var history: [ChatConversationSummaryWire] = []
    private(set) var historyCursor: String?
    private(set) var historyLoading = false
    private(set) var historyError: String?

    // Send cards.
    private(set) var actions: [String: ChatPendingActionWire] = [:]
    private(set) var actionBusy: Set<String> = []
    private(set) var actionErrors: [String: String] = [:]

    // Layout.
    var expanded = false
    /// The panel's width; set it through `setPanelWidth`, which clamps and
    /// remembers it.
    private(set) var panelWidth: Double

    func setPanelWidth(_ width: Double) {
        let clamped = AssistantStoreRules.clampWidth(width)
        panelWidth = clamped
        UserDefaults.standard.set(clamped, forKey: AssistantStoreRules.widthDefaultsKey)
    }

    /// Asks the session owner to end the session (a 401).
    @ObservationIgnored var onUnauthorized: (@MainActor () -> Void)?

    init(api: APIClient) {
        self.api = api
        self.streamer = ChatTurnStreamer(api: api)
        let stored = UserDefaults.standard.double(forKey: AssistantStoreRules.widthDefaultsKey)
        self.panelWidth = stored > 0 ? AssistantStoreRules.clampWidth(stored) : Double(AssistantPanelRules.width)
    }

    /// Sign-out / account switch: nothing of the last account stays.
    func reset() {
        generation += 1
        turnTask?.cancel()
        turnTask = nil
        featuresFetchedAt = nil
        features = ChatFeaturesWire()
        clearChat()
        showHistory = false
        historyQuery = ""
        history = []
        historyCursor = nil
        historyLoading = false
        historyError = nil
        expanded = false
    }

    var isClean: Bool {
        conversationId == nil && turns.isEmpty && history.isEmpty && actions.isEmpty && !sending && context == nil
    }

    private func clearChat() {
        conversationId = nil
        conversationTitle = nil
        turns = []
        sending = false
        stopping = false
        reconnectAttempt = nil
        loadingThread = false
        draftText = ""
        errorMessage = nil
        context = nil
        actions = [:]
        actionBusy = []
        actionErrors = [:]
    }

    // MARK: Features

    func refreshFeatures(now: Date = Date()) async {
        if let at = featuresFetchedAt, now.timeIntervalSince(at) < AssistantStoreRules.featuresTTL { return }
        let gen = generation
        do {
            let answer: ChatFeaturesWire = try await api.get("/api/chat/features", as: ChatFeaturesWire.self)
            guard gen == generation else { return }
            features = answer
            featuresFetchedAt = now
        } catch {
            guard gen == generation else { return }
            // An older API (404) or no answer: the legacy panel stays.
            features = ChatFeaturesWire()
            featuresFetchedAt = now
            Log.app.debug("chat features fetch failed: \(String(describing: error), privacy: .private)")
        }
    }

    func applyFeatures(_ features: ChatFeaturesWire) {
        self.features = features
        featuresFetchedAt = Date()
    }

    // MARK: Commands

    func commandNewChat() {
        guard !sending else { return }
        generation += 1
        clearChat()
        showHistory = false
    }

    func commandFocusComposer() {
        composerFocusRequest += 1
    }

    func commandStop() {
        Task { await stop() }
    }

    func commandToggleHistory() {
        showHistory.toggle()
        if showHistory { Task { await loadHistory(reset: true) } }
    }

    // MARK: Context

    /// The chip for the mail open in Mail; nil when none is.
    func syncContext(openedEmail: EmailDetail?) {
        if case .event? = context { return }
        guard let email = openedEmail else {
            if case .email? = context { context = nil }
            return
        }
        let title = email.subject?.isEmpty == false ? email.subject! : L("assistant.v2.context.untitled")
        context = .email(id: email.id, title: title)
    }

    /// The calendar's Ask: opens the panel with the event as context.
    func askAbout(event: CalendarEventV2Wire, model: AppModel) {
        context = .event(id: event.id, title: event.title)
        model.showAssistantPanel = true
    }

    func clearContext() { context = nil }

    // MARK: Turn

    /// Quick Ask (w3-mac-shell): one question into the open chat. The answer
    /// is `latestAnswer`, drawn with `AssistantCompactAnswerView`.
    func ask(_ text: String) {
        draftText = text
        send()
    }

    /// The newest answer, live while it streams.
    var latestAnswer: AssistantTurnV2? { turns.last { $0.role == .assistant } }

    /// Sends the composer's text. Creates the chat on the first question.
    func send() {
        let text = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard AssistantStoreRules.canSend(text, busy: sending) else { return }
        draftText = ""
        errorMessage = nil
        sending = true
        stopping = false
        let gen = generation
        let userTurn = AssistantTurnV2(id: "local-u-\(UUID().uuidString)", role: .user, text: text)
        let replyId = "local-a-\(UUID().uuidString)"
        turns.append(userTurn)
        turns.append(AssistantTurnV2(id: replyId, role: .assistant, text: "", streaming: true))
        let request = ChatTurnRequestV2(text: text, context: AssistantStoreRules.requestContext(self.context))
        turnTask = Task { [weak self] in
            await self?.runTurn(request: request, replyId: replyId, generation: gen)
        }
    }

    private func runTurn(request: ChatTurnRequestV2, replyId: String, generation gen: Int) async {
        defer {
            if gen == generation {
                sending = false
                stopping = false
                reconnectAttempt = nil
                turnTask = nil
            }
        }
        do {
            let id = try await ensureConversation(firstQuestion: request.text)
            guard gen == generation else { return }
            let body = try JSONEncoder().encode(request)
            let done = try await streamer.run(
                conversationId: id, body: body,
                onFrame: { [weak self] frame in
                    guard let self, gen == self.generation else { return }
                    self.reconnectAttempt = nil
                    self.update(replyId) { AssistantStoreRules.apply(frame.event, to: &$0) }
                },
                onReconnect: { [weak self] attempt in
                    guard let self, gen == self.generation else { return }
                    self.reconnectAttempt = attempt
                })
            guard gen == generation else { return }
            if let done {
                update(replyId) { AssistantStoreRules.finish(&$0, with: done) }
                await loadActions(for: done.pendingActionIds)
            } else {
                // The stream was lost: the persisted reply is on the server.
                await reloadThread()
            }
        } catch is CancellationError {
            return
        } catch ChatTurnStreamError.turn(let code) {
            guard gen == generation else { return }
            update(replyId) {
                $0.streaming = false
                $0.errorCode = code
            }
        } catch {
            // A local stop cancels the request: not a failure to report.
            guard gen == generation, !Task.isCancelled else { return }
            if case APIError.unauthorized = error {
                onUnauthorized?()
                return
            }
            turns.removeAll { $0.id == replyId && $0.text.isEmpty }
            errorMessage = AssistantStore.describe(error)
        }
    }

    private func ensureConversation(firstQuestion: String) async throws -> String {
        if let conversationId { return conversationId }
        let created: ChatConversation = try await api.post(
            "/api/chat/conversations", json: [:], as: ChatConversation.self)
        conversationId = created.id
        let title = AssistantStoreRules.autoTitle(firstQuestion)
        conversationTitle = title
        // The founder's rule: the first 60 characters name the chat.
        if !title.isEmpty {
            try? await api.patch(
                ChatTurnStreamRules.conversationPath(created.id),
                encodable: ChatConversationPatchWire(title: title))
        }
        return created.id
    }

    private func update(_ id: String, _ change: (inout AssistantTurnV2) -> Void) {
        guard let index = turns.firstIndex(where: { $0.id == id }) else { return }
        change(&turns[index])
    }

    /// Stop: the server ends the turn and its `done` says cancelled. When
    /// the server cannot be reached the local turn ends here.
    func stop() async {
        guard sending, !stopping, let id = conversationId else { return }
        stopping = true
        let gen = generation
        do {
            try await streamer.cancel(conversationId: id)
        } catch {
            guard gen == generation else { return }
            turnTask?.cancel()
            if let index = turns.lastIndex(where: { $0.role == .assistant && $0.streaming }) {
                turns[index].streaming = false
                turns[index].cancelled = true
            }
            sending = false
            stopping = false
        }
    }

    // MARK: Threads

    func open(conversation summary: ChatConversationSummaryWire) async {
        guard !sending else { return }
        generation += 1
        clearChat()
        conversationId = summary.id
        conversationTitle = summary.title
        showHistory = false
        await reloadThread()
    }

    /// Quick Ask's "Review in Klorn" hands its conversation over
    /// (`AppModel.adoptChatConversation`): the panel opens it from the server.
    func adopt(conversationId id: String) async {
        await open(conversation: ChatConversationSummaryWire(id: id, title: nil))
    }

    func reloadThread() async {
        guard let id = conversationId else { return }
        let gen = generation
        loadingThread = true
        defer { if gen == generation { loadingThread = false } }
        do {
            let answer: ChatStoredMessagesWire = try await api.get(
                ChatTurnStreamRules.messagesPath(id), as: ChatStoredMessagesWire.self)
            guard gen == generation else { return }
            turns = AssistantStoreRules.turns(answer.messages)
            await loadActions(for: turns.flatMap(\.pendingActionIds))
        } catch {
            guard gen == generation else { return }
            if case APIError.unauthorized = error { onUnauthorized?(); return }
            errorMessage = AssistantStore.describe(error)
        }
    }

    // MARK: History

    func loadHistory(reset: Bool) async {
        if historyLoading { return }
        if !reset, historyCursor == nil { return }
        let gen = generation
        historyLoading = true
        historyError = nil
        defer { if gen == generation { historyLoading = false } }
        var path = "/api/chat/conversations?limit=30"
        let query = historyQuery.trimmingCharacters(in: .whitespaces)
        if !query.isEmpty { path += "&q=" + CalendarV2Store.queryValue(query) }
        if !reset, let cursor = historyCursor { path += "&cursor=" + CalendarV2Store.queryValue(cursor) }
        do {
            let page: ChatConversationPageWire = try await api.get(path, as: ChatConversationPageWire.self)
            guard gen == generation else { return }
            history = reset ? page.conversations : history + page.conversations
            historyCursor = page.nextCursor
        } catch {
            guard gen == generation else { return }
            historyError = AssistantStore.describe(error)
        }
    }

    /// Pinned first, then most recent (the server's order inside each).
    var historySections: (pinned: [ChatConversationSummaryWire], recent: [ChatConversationSummaryWire]) {
        (history.filter(\.pinned), history.filter { !$0.pinned })
    }

    func rename(_ id: String, to title: String) async {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        await patchConversation(id, ChatConversationPatchWire(title: String(trimmed.prefix(200))))
    }

    func setPinned(_ id: String, _ pinned: Bool) async {
        await patchConversation(id, ChatConversationPatchWire(pinned: pinned))
    }

    private func patchConversation(_ id: String, _ patch: ChatConversationPatchWire) async {
        let gen = generation
        do {
            try await api.patch(ChatTurnStreamRules.conversationPath(id), encodable: patch)
            guard gen == generation else { return }
            if let index = history.firstIndex(where: { $0.id == id }) {
                let old = history[index]
                history[index] = ChatConversationSummaryWire(
                    id: id, title: patch.title ?? old.title, pinned: patch.pinned ?? old.pinned,
                    updatedAt: old.updatedAt)
            }
            if id == conversationId, let title = patch.title { conversationTitle = title }
        } catch {
            guard gen == generation else { return }
            historyError = AssistantStore.describe(error)
        }
    }

    /// Permanent delete (the founder's rule: no trash). The caller confirms
    /// first. 409 means a turn is still running there.
    func delete(_ id: String) async {
        let gen = generation
        do {
            try await api.delete(ChatTurnStreamRules.conversationPath(id))
            guard gen == generation else { return }
            history.removeAll { $0.id == id }
            if id == conversationId { commandNewChat() }
        } catch APIError.http(409, _) {
            guard gen == generation else { return }
            historyError = L("assistant.v2.history.deleteBusy")
        } catch {
            guard gen == generation else { return }
            historyError = AssistantStore.describe(error)
        }
    }

    // MARK: Send cards

    func loadActions(for ids: [String]) async {
        guard !ids.isEmpty, let id = conversationId else { return }
        let gen = generation
        do {
            let answer: ChatPendingActionsWire = try await api.get(
                ChatTurnStreamRules.conversationPath(id) + "/pending-actions", as: ChatPendingActionsWire.self)
            guard gen == generation else { return }
            for action in answer.actions { actions[action.id] = action }
        } catch {
            Log.app.debug("chat actions fetch failed: \(String(describing: error), privacy: .private)")
        }
    }

    /// Saves an edited draft (only what changed). The card stays a draft.
    func saveDraft(_ actionId: String, edited: ChatSendArgsWire) async -> Bool {
        guard features.draftEdit, let action = actions[actionId], !actionBusy.contains(actionId) else { return false }
        let patch = AssistantStoreRules.patch(original: action.args, edited: edited)
        if patch.isEmpty { return true }
        let gen = generation
        actionBusy.insert(actionId)
        actionErrors[actionId] = nil
        defer { if gen == generation { actionBusy.remove(actionId) } }
        do {
            try await api.patch("/api/chat/pending-actions/\(ChatTurnStreamRules.encode(actionId))", encodable: patch)
            guard gen == generation else { return false }
            actions[actionId] = ChatPendingActionWire(
                id: actionId, status: action.status, toolName: action.toolName, args: edited, result: action.result)
            return true
        } catch APIError.http(409, _) {
            guard gen == generation else { return false }
            actionErrors[actionId] = L("assistant.v2.card.stale")
            await loadActions(for: [actionId])
            return false
        } catch {
            guard gen == generation else { return false }
            actionErrors[actionId] = AssistantStore.describe(error)
            return false
        }
    }

    /// Send or discard through the existing approval route — the same one
    /// Approvals uses, which records the ActionReceipt. Only on the
    /// person's press.
    func resolve(_ actionId: String, approve: Bool) async {
        guard let action = actions[actionId], AssistantStoreRules.phase(action) == .pending,
              !actionBusy.contains(actionId) else { return }
        let gen = generation
        actionBusy.insert(actionId)
        actionErrors[actionId] = nil
        defer { if gen == generation { actionBusy.remove(actionId) } }
        do {
            try await api.post(
                "/api/chat/pending-actions/\(ChatTurnStreamRules.encode(actionId))/\(approve ? "approve" : "reject")")
            guard gen == generation else { return }
            await loadActions(for: [actionId])
        } catch {
            guard gen == generation else { return }
            // 502 = nobody knows whether the mail went out. The row has ended, so
            // load it: a card left pending would offer Send again.
            if case APIError.http(502, _) = error {
                await loadActions(for: [actionId])
                guard gen == generation else { return }
                if actions[actionId].map(AssistantStoreRules.phase) != .unknown {
                    actionErrors[actionId] = L("proposals.sendUnknown")
                }
                return
            }
            actionErrors[actionId] = AssistantStore.describe(error)
        }
    }

    // MARK: Sources

    func source(_ ref: String, in turn: AssistantTurnV2) -> ChatSourceWire? {
        turn.sources.first { $0.ref.caseInsensitiveCompare(ref) == .orderedSame }
    }

    /// Opens a cited mail in Mail.
    func openSource(_ source: ChatSourceWire, model: AppModel) {
        model.navigate(to: .mail)
        Task { await model.selectEmail(id: source.emailId) }
    }

    /// The chat's event draft → the calendar composer, where saving (and
    /// any invitations, which ask first) goes through the calendar's own
    /// floor.
    func reviewEventDraft(_ draft: EventDraft, model: AppModel) {
        let calendar = model.calendarV2
        let allDay = draft.allDay == true
        // An all-day card carries dates ("2027-06-01"): read as UTC midnights.
        guard calendar.isOn,
              let start = CalendarGridRules.parseISO(EventComposerRules.instantISO(draft.startTime)),
              let end = CalendarGridRules.parseISO(EventComposerRules.instantISO(draft.endTime)) else { return }
        var prefill = calendar.newDraft(at: start, allDay: allDay)
        prefill.end = end
        if allDay {
            let days = EventComposerRules.allDayDays(
                start: start, endExclusive: end, zone: TimeZone(identifier: prefill.timeZone) ?? .current)
            prefill.start = days.start
            prefill.end = days.end
        }
        prefill.notes = draft.details ?? ""
        prefill.title = draft.title
        prefill.location = draft.location ?? ""
        prefill.attendeesText = (draft.attendees ?? []).joined(separator: ", ")
        // The card's id and reminder ride along: the API saves the card once
        // (a second Save returns the first event) and keeps its reminder.
        prefill.chatDraftId = draft.draftId
        prefill.reminderMinutes = draft.reminderMinutes
        calendar.onChatDraftSaved = { [weak self] draftId, eventId in
            guard let self else { return }
            self.turns = AssistantStore.markingSaved(self.turns, draftId: draftId, eventId: eventId)
        }
        model.navigate(to: .calendar)
        calendar.beginDraft(prefill)
    }

    /// The turns with the card `draftId` marked saved as `eventId`, so it
    /// reads "Saved" and offers no second Review.
    nonisolated static func markingSaved(
        _ turns: [AssistantTurnV2], draftId: String, eventId: String
    ) -> [AssistantTurnV2] {
        turns.map { turn in
            guard turn.eventDraft?.draftId == draftId else { return turn }
            var marked = turn
            marked.eventDraft?.savedEventId = eventId
            return marked
        }
    }

    // MARK: Render seeds (self-check, snapshots)

    func seedForRender(
        features: ChatFeaturesWire, conversationId: String?, turns: [AssistantTurnV2],
        actions: [ChatPendingActionWire] = [], history: [ChatConversationSummaryWire] = [], sending: Bool = false
    ) {
        self.features = features
        featuresFetchedAt = Date()
        self.conversationId = conversationId
        self.turns = turns
        self.actions = Dictionary(uniqueKeysWithValues: actions.map { ($0.id, $0) })
        self.history = history
        self.sending = sending
    }

    nonisolated static func describe(_ error: Error) -> String {
        switch error {
        case APIError.http(_, let message?): message
        case APIError.entitlementRequired: L("assistant.v2.error.plan")
        case APIError.transport: L("assistant.v2.error.offline")
        default: L("assistant.v2.error.generic")
        }
    }
}
