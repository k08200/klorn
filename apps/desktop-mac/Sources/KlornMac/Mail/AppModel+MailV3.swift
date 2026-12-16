import Foundation

// Mail v3's network paths and list moves (MAIL_V3, mail.md M1–M6). Every
// write here is one the app already makes (dismiss, snooze, tier override,
// send, reply); v3 adds where they lead: the next mail after Done, the held
// send's undo, the From account, the `?q=` search, the Brief's suggestions.
// Send / delete / forward keep the server's ActionReceipt floor: the server
// writes the receipt when the held mail is actually sent.

extension AppModel {
    /// The one read of the flag: the server's `mailV3`, or this Mac's override.
    var mailV3On: Bool {
        MailV3Rules.isOn(flags: clientFlags, override: MailV3Rules.localOverride())
    }

    /// Drops the last account's v3 state the first time a new session asks.
    func syncMailV3Session() {
        guard mailV3.session != sessionGeneration else { return }
        mailV3.reset()
        mailV3.session = sessionGeneration
    }

    // MARK: Lists (M2)

    /// What Mail's list shows now: the same rows FullList draws.
    func mailV3VisibleRows() -> [FirewallItem] {
        guard let queue else { return [] }
        switch listMode {
        case .tier(let tier): return queue.items(for: tier)
        case .label(let filter): return queue.items(matching: filter)
        case .inbox: return queue.itemsByTime
        default: return []
        }
    }

    func mailV3LaneCount(_ filter: LaneFilter) -> MailV3Rules.LaneCount? {
        guard let queue else { return nil }
        let items = filter.tier.map { queue.items(for: $0) } ?? queue.itemsByTime
        return MailV3Rules.laneCount(items, opened: openedEmailIds)
    }

    /// MD-1: the first arrival in Mail this run opens on the first lane that
    /// holds mail, PUSH first. Waits for the first queue; a deep link wins.
    func enterMailV3IfNeeded() {
        syncMailV3Session()
        guard mailV3On, !mailV3.enteredMail, let queue else { return }
        mailV3.enteredMail = true
        guard MailV3Rules.redirectsEntry(mode: listMode, hasSelection: selectedItemId != nil) else { return }
        let lane = MailV3Rules.firstNonEmptyLane { queue.items(for: $0).count }
        let target = ListMode.tier(lane)
        if target != listMode { go(to: target) }
    }

    func cycleLane(by step: Int) {
        showLane(MailV3Rules.cycled(from: NavRules.laneFilter(for: listMode), step: step))
    }

    // MARK: Triage with auto-advance (M3, README §2.1)

    /// Done, then the next mail opens (the one below, else above).
    func doneV3(_ item: FirewallItem) {
        let before = mailV3VisibleRows().map(\.id)
        let advance = selectedItemId == item.id
        Task { await done(item) }
        if advance { advanceSelection(after: item.id, ids: before) }
    }

    /// Later (`h`, the hover clock): snooze to the chosen time, then advance.
    func laterV3(_ item: FirewallItem, option: SnoozeOption? = nil) {
        let before = mailV3VisibleRows().map(\.id)
        let advance = selectedItemId == item.id
        let until = option?.resurface() ?? AppModel.tomorrow9am()
        Task { await snooze(item, until: until) }
        if advance { advanceSelection(after: item.id, ids: before) }
    }

    /// Move to a lane (`1`–`5`, ⌃1–⌃5, a drop on a lane). The mail leaves this
    /// lane's list, so the next one opens as after Done.
    func moveV3(_ item: FirewallItem, to tier: Tier) {
        guard item.tier != tier else { return }
        let before = mailV3VisibleRows().map(\.id)
        let advance = selectedItemId == item.id && NavRules.laneFilter(for: listMode)?.tier != nil
        Task { await setTier(item, to: tier) }
        if advance { advanceSelection(after: item.id, ids: before) }
    }

    /// A dropped row (`MailV3Rules.dragPayload`) onto a lane.
    @discardableResult
    func moveDropped(_ payloads: [String], to tier: Tier) -> Bool {
        let items = payloads.compactMap(MailV3Rules.droppedItemId).compactMap { queue?.item(id: $0) }
            .filter { MailV3Rules.dropMoves(from: $0.tier, to: tier) }
        for item in items { moveV3(item, to: tier) }
        return !items.isEmpty
    }

    /// Picked once the queued action has hidden the mail (its first step),
    /// from the rows still there, so a refresh in between can't select a ghost.
    private func advanceSelection(after removed: String, ids: [String]) {
        Task { @MainActor in
            await Task.yield()
            let live = mailV3VisibleRows()
            let next = ListKeyRules.selectionAfterRemoval(
                ids: ids, removed: removed, present: Set(live.map(\.id)))
            if let target = live.first(where: { $0.id == next }) { await select(target) }
        }
    }

    // MARK: Send with undo (M4)

    private struct SendBody: Encodable {
        let to: String
        let subject: String
        let body: String
        let linkedInboxAccountId: String?
    }

    private struct ReplyBody: Encodable {
        let body: String
    }

    /// A new mail from a v3 compose window. nil = sent or held (the toast
    /// takes over); else the message the window shows. The draft it was
    /// written from is deleted once the server has it.
    func sendComposeV3(_ draft: ComposeSnapshot) async -> String? {
        syncMailV3Session()
        let to = draft.to.trimmingCharacters(in: .whitespacesAndNewlines)
        let subject = draft.subject.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !to.isEmpty, !subject.isEmpty,
              !draft.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else { return L("compose.missingFields") }
        let session = sessionGeneration
        do {
            let payload = try JSONEncoder().encode(SendBody(
                to: to, subject: subject, body: draft.body,
                linkedInboxAccountId: MailV3Rules.wireAccount(draft.from)))
            let (status, bytes) = try await mailV3.api.exchange("/api/email/send", method: "POST", body: payload)
            guard isCurrent(session) else { return L("error.sessionExpired") }
            if let failure = sendFailure(status: status, body: bytes, needsPro: "compose.needsPro") {
                return failure
            }
            mailV3.lastFrom = draft.from
            if let held = MailV3Rules.heldSend(status: status, body: bytes) {
                mailV3.beginUndo(PendingUndo(
                    outboxId: held.outboxId, deadline: MailV3Rules.undoDeadline(held, receivedAt: Date()),
                    kind: .compose(draft), session: session))
            }
            if let draftId = draft.draftGmailId {
                // Best effort, as the legacy composer: the mail went either way.
                try? await mailV3.api.delete(
                    "/api/email/draft/by-message/\(draftId)\(mailboxItemQuery(inbox: draft.draftInbox))")
            }
            return nil
        } catch {
            return isCurrent(session) ? Self.describe(error) : L("error.sessionExpired")
        }
    }

    /// The reader's reply under v3: the same route, but a held reply gets
    /// the undo toast. Publishes `replyError` like `reply(_:body:)`.
    func replyV3(_ item: FirewallItem, body: String) async -> Bool {
        syncMailV3Session()
        guard let emailDbId = item.email?.emailDbId, BannerActions.isSafeID(emailDbId),
              !body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else {
            replyErrorV3(L("reply.nothingToSend"))
            return false
        }
        let session = sessionGeneration
        do {
            let payload = try JSONEncoder().encode(ReplyBody(body: body))
            let (status, bytes) = try await mailV3.api.exchange(
                "/api/email/\(emailDbId)/reply", method: "POST", body: payload)
            guard isCurrent(session) else { return false }
            if let failure = sendFailure(status: status, body: bytes, needsPro: "reply.needsPro") {
                replyErrorV3(failure)
                return false
            }
            replyErrorV3(nil)
            if let held = MailV3Rules.heldSend(status: status, body: bytes) {
                mailV3.beginUndo(PendingUndo(
                    outboxId: held.outboxId, deadline: MailV3Rules.undoDeadline(held, receivedAt: Date()),
                    kind: .reply(itemId: item.id, body: body), session: session))
            }
            return true
        } catch {
            if isCurrent(session) { replyErrorV3(Self.describe(error)) }
            return false
        }
    }

    /// The reply error slot the v3 reader shows (`replyError` is the model's own).
    private func replyErrorV3(_ message: String?) {
        mailV3.replyError = message
    }

    /// nil for 2xx; else the words for the refusal. 401 ends the session.
    private func sendFailure(status: Int, body: Data, needsPro: String) -> String? {
        switch status {
        case 200...299:
            return nil
        case 401:
            sessionRejected()
            return L("error.sessionExpired")
        case 403:
            if case .entitlementRequired = APIClient.forbiddenError(body) { return L(needsPro) }
            return Self.describe(APIClient.forbiddenError(body))
        default:
            return Self.describe(APIError.http(status, Self.serverError(body)))
        }
    }

    nonisolated static func serverError(_ body: Data) -> String? {
        guard let object = try? JSONSerialization.jsonObject(with: body) as? [String: Any] else { return nil }
        return object["error"] as? String
    }

    /// Undo (the toast, `z`, Mail's Undo Send): stop the held send and put
    /// the words back where they were written.
    func undoHeldSend() async {
        guard let pending = mailV3.takePendingUndo(), isCurrent(pending.session),
              let path = MailV3Rules.cancelPath(pending.outboxId)
        else { return }
        let outcome: MailV3Rules.CancelOutcome
        do {
            let (status, _) = try await mailV3.api.exchange(path, method: "POST", body: nil)
            if status == 401 { sessionRejected() }
            outcome = MailV3Rules.cancelOutcome(status: status)
        } catch {
            outcome = .failed
        }
        guard isCurrent(pending.session) else { return }
        switch outcome {
        case .cancelled:
            mailV3.showNotice(L("mail.v3.undo.cancelled"))
            switch pending.kind {
            case .compose(let snapshot):
                mailV3.openDraftWindow?(snapshot)
            case .reply(let itemId, let body):
                // Back on its mail, so the reader can reopen the reply.
                if selectedItemId != itemId, let item = queue?.item(id: itemId) { await select(item) }
                guard isCurrent(pending.session) else { return }
                mailV3.restoredReply = RestoredReply(
                    itemId: itemId, body: body, token: (mailV3.restoredReply?.token ?? 0) &+ 1)
            }
        case .tooLate, .gone:
            mailV3.showNotice(L("mail.v3.undo.tooLate"))
        case .failed:
            mailV3.showNotice(L("mail.v3.undo.failed"))
        }
    }

    // MARK: Brief suggestions (M3, A8)

    /// Three one-line replies for the open mail. Fetched on request (each
    /// miss is three completions), cached per mail for the session.
    func loadSuggestedReplies(_ item: FirewallItem) async {
        syncMailV3Session()
        guard let emailDbId = item.email?.emailDbId, BannerActions.isSafeID(emailDbId) else { return }
        if case .ready = mailV3.suggestions[emailDbId] { return }
        if mailV3.suggestions[emailDbId] == .loading { return }
        let session = sessionGeneration
        mailV3.suggestions[emailDbId] = .loading
        let state: SuggestionState
        do {
            let (status, bytes) = try await mailV3.api.exchange(
                "/api/email/\(emailDbId)/suggested-replies", method: "POST", body: nil)
            switch status {
            case 200...299:
                if let wire = try? JSONDecoder().decode(SuggestedRepliesWire.self, from: bytes) {
                    state = .ready(wire.replies.filter { reply in !reply.text.isEmpty })
                } else {
                    state = .failed(L("mail.v3.brief.failed"))
                }
            case 401:
                sessionRejected()
                state = .failed(L("error.sessionExpired"))
            case 403:
                if case .entitlementRequired = APIClient.forbiddenError(bytes) {
                    state = .needsPro
                } else {
                    state = .failed(L("mail.v3.brief.failed"))
                }
            case 404:
                state = .unavailable
            case 429:
                state = .failed(L("mail.v3.brief.rateLimited"))
            default:
                state = .failed(L("mail.v3.brief.failed"))
            }
        } catch {
            state = .failed(L("mail.v3.brief.failed"))
        }
        guard isCurrent(session) else { return }
        mailV3.suggestions[emailDbId] = state
    }

    // MARK: Search (A4)

    func searchV3(_ query: String) async {
        syncMailV3Session()
        guard isSearchActive(query) else {
            mailV3.clearSearch()
            return
        }
        let session = sessionGeneration
        mailV3.isSearching = true
        defer { if isCurrent(session) { mailV3.isSearching = false } }
        do {
            let response = try await mailV3.api.get(
                MailV3Rules.searchPath(query: query), as: MailV3SearchResponse.self)
            guard isCurrent(session) else { return }
            mailV3.searchResults = response.emails
            mailV3.searchTotal = response.total
            mailV3.searchIgnored = response.searchIgnored
            mailV3.searchError = nil
        } catch _ where !isCurrent(session) {
            return
        } catch APIError.unauthorized {
            sessionRejected()
        } catch APIError.http(400, let message) {
            mailV3.searchResults = []
            mailV3.searchTotal = 0
            mailV3.searchError = message ?? L("mail.v3.search.invalid")
        } catch {
            Log.app.debug("v3 search failed: \(String(describing: error), privacy: .private)")
        }
    }
}
