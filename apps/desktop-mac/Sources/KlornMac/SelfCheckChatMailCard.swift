import Foundation
import SwiftUI

// Self-check for the chat's clean-up card on the Mac (PR7b, 2026-12-08), run
// by `KlornMac --self-check`. Pure rules, the PR7a stubbed server and source
// scans: no window, no browser, no real mailbox.

/// Every chat card check, as (name, passed).
@MainActor
func chatMailCardSelfChecks(sourceDir: URL) async -> [(String, Bool)] {
    var results = chatMailWireChecks()
    results += chatMailRuleChecks()
    results += chatMailStringChecks()
    results += await chatMailRequestChecks()
    results += await chatMailConfirmChecks()
    results += await chatMailRefusalFlowChecks()
    results += await chatMailCancelRestoreChecks()
    results += chatMailWiringChecks(sourceDir: sourceDir)
    // The W3 calendar and Assistant checks ride here, so SelfCheck.swift
    // (shared by every session) keeps its list.
    results += await calendarGridSelfChecks(sourceDir: sourceDir)
    results += await assistantV2SelfChecks(sourceDir: sourceDir)
    return results
}

// MARK: Wire

@MainActor
private func chatMailWireChecks() -> [(String, Bool)] {
    typealias C = ChatMailScenarios
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }

    for kind in ChatMailKind.allCases {
        guard case .plan(let plan)? = C.decoded(C.reply(C.draft(kind)))?.mailActionDraft else {
            check("the \(kind.rawValue) card decodes", false)
            continue
        }
        check("the \(kind.rawValue) card decodes with its id, hash, count and sample",
              plan.kind == kind && plan.planId == C.planID && plan.idsHash == C.hash
                  && plan.sample.count == 2 && plan.accounts == ["me@example.com"] && plan.expiresAt != nil)
    }
    if case .plan(let block)? = C.decoded(C.reply(C.draft(.block)))?.mailActionDraft {
        check("a block card carries its scope, value and mode",
              block.block?.scope == "SENDER" && block.block?.value == "news@list.example"
                  && block.block?.mode == "SPAM" && block.block?.applyToExisting == true)
    } else {
        check("a block card carries its scope, value and mode", false)
    }
    if case .plan(let unsub)? = C.decoded(C.reply(C.draft(.unsubscribe)))?.mailActionDraft {
        check("an unsubscribe card carries its senders, accounts and the ones left off",
              unsub.unsubscribe?.senders.map(\.account) == [nil, "work@corp.example"]
                  && unsub.unsubscribe?.needsConfirmation.count == 1 && unsub.unsubscribe?.alsoArchive == true
                  && !unsub.undoable)
    } else {
        check("an unsubscribe card carries its senders, accounts and the ones left off", false)
    }
    if case .undo(let undo)? = C.decoded(C.reply(C.undoCard()))?.mailActionDraft {
        check("an undo card decodes with its batch, action and count",
              undo.batchId == C.batchID && undo.action == .archive && undo.count == 12)
    } else {
        check("an undo card decodes with its batch, action and count", false)
    }

    // A card this app cannot read is no card; the reply above it still shows.
    let unreadable = [
        C.plan("delete"), C.plan("archive").replacingOccurrences(of: C.planID, with: "../../x"),
        C.plan("archive").replacingOccurrences(of: C.hash, with: C.hash.uppercased()),
        C.plan("block"), C.plan("unsubscribe"),
        C.plan("archive").replacingOccurrences(of: #""count":12"#, with: #""count":"12""#),
        C.undoCard().replacingOccurrences(of: #""action":"archive""#, with: #""action":"delete""#),
        #"{"type":"poll","planId":"x"}"#, #""a string""#, "[]", "42",
    ]
    check("an unknown kind, a bad id or hash, a missing detail or another type is no card, the reply kept",
          unreadable.allSatisfy { json in
              let turn = C.decoded(C.reply(json))
              return turn?.reply == "here is the plan" && turn?.mailActionDraft == nil
          })
    let loose = C.plan("block", details: #","block":{"scope":"DOMAIN","value":"x.example","mode":"TRASH"}"#)
        .replacingOccurrences(of: #""id":"e1","#, with: "")
    if case .plan(let plan)? = C.decoded(C.reply(loose))?.mailActionDraft {
        check("a sample row without an id and a block without its booleans still read, as on the web",
              plan.sample.count == 2 && plan.block?.applyToExisting == false && plan.block?.truncated == false)
    } else {
        check("a sample row without an id and a block without its booleans still read, as on the web", false)
    }
    check("sender text loses bidi overrides and zero-width marks, keeps its words",
          ChatMailCardRules.oneLine("pay\u{202E}lmth.exe\u{200B}\nnow") == "paylmth.exe now"
              && ChatMailCardRules.plain("news@list.example") == "news@list.example"
              && ChatMailCardRules.plain("\u{2066}a\u{2069}") == "a")
    check("a reply without a card decodes as before", C.decoded(C.reply(nil)).map { $0.mailActionDraft == nil } == true)
    let unreadableDate = C.card(C.draft(.archive, expires: "soon"))
    check("a date that does not read decodes, and the card counts as expired",
          unreadableDate.map { ChatMailCardRules.expired($0.draft, now: Date()) } == true)

    // The stored turn's metadata: a bad card never costs the cap code.
    let history = #"{"messages":[{"role":"ASSISTANT","content":"x","metadata":{"turnErrorCode":"DAILY_COST_CAP","mailActionDraft":{"type":"plan"}}},"# +
        #"{"role":"ASSISTANT","content":"here is the plan","metadata":{"mailActionDraft":"# + C.draft(.trash) + "}}]}"
    let bubbles = (try? JSONDecoder().decode(ChatHistory.self, from: Data(history.utf8)))?.messages.compactMap(\.bubble)
    check("history: a bad card keeps the cap notice, a good card comes back on its reply",
          bubbles?.count == 2 && bubbles?.first?.role == .failure && bubbles?.first?.mailCard == nil
              && bubbles?.last?.mailCard?.phase == .idle)

    let plain = (try? JSONEncoder().encode(ChatTurnRequest(text: "x", context: nil))).flatMap { MailCleanupScenarios.json($0) }
    let asking = (try? JSONEncoder().encode(
        ChatTurnRequest(text: "x", context: nil, cards: ChatMailCardRules.requestCards(enabled: true))))
        .flatMap { MailCleanupScenarios.json($0) }
    check("the request leaves cards out unless asked, and asks for mailAction",
          plain?.allKeys.count == 1 && plain?["cards"] == nil
              && (asking?["cards"] as? [String]) == ["mailAction"]  // wire-value
              && ChatMailCardRules.requestCards(enabled: false) == nil)
    check("a plan id reaches a path only as an id",
          MailCleanupPaths.chatPlan(C.planID, .confirm) == "/api/chat/mail-plans/\(C.planID)/confirm"
              && MailCleanupPaths.chatPlan("../me", .cancel) == nil
              && MailCleanupPaths.chatPlan("a@b.example?x", .confirm) == nil)
    return results
}

// MARK: Rules

@MainActor
private func chatMailRuleChecks() -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }

    // (status, code) → (text, final): the web's CHAT_ERROR_KEYS and FINAL_CODES.
    let table: [(Int, String?, String, Bool)] = [
        (404, "NOT_FOUND", L("chatMail.error.gone"), true),
        (404, nil, L("chatMail.error.gone"), true),
        (409, "PLAN_USED", L("chatMail.error.used"), true),
        (409, "PLAN_CANCELLED", L("chatMail.error.cancelled"), true),
        (409, "PLAN_EXPIRED", L("chatMail.expired"), true),
        (409, "PLAN_MISMATCH", L("chatMail.error.changed"), true),
        (500, "UNSUBSCRIBE_FAILED", L("chatMail.error.unsubscribeFailed"), true),
        (409, "ALREADY_UNDONE", L("mailClean.error.alreadyRestored"), true),
        (409, "UNDO_EXPIRED", L("mailClean.error.undoExpired"), true),
        (409, "NOT_UNDOABLE", L("mailClean.error.undoExpired"), true),
        (409, "UNDO_RUNNING", L("mailClean.error.restoring"), true),
        (409, "BATCH_RUNNING", L("mailClean.error.running"), false),
        (400, "PUBLIC_DOMAIN", L("senderBlock.error.publicDomain"), false),
        (400, "OWN_ADDRESS", L("senderBlock.error.ownAddress"), false),
        (400, "INVALID_VALUE", L("senderBlock.error.invalid"), false),
        (409, "TOO_MANY_BLOCKS", L("senderBlock.error.tooMany"), false),
        (429, nil, L("senderBlock.error.rateLimited"), false),
        (403, APIClient.entitlementRequiredCode, L("mailClean.error.generic"), false),
        (400, "SOMETHING_NEW", L("mailClean.error.generic"), false),
        (503, nil, L("chatMail.error.unknown"), false),
        (502, "UPSTREAM", L("chatMail.error.unknown"), false),
    ]
    let mismatched = table.filter { row in
        ChatMailCardRules.refusal(status: row.0, code: row.1) != .refused(row.2, final: row.3)
    }
    check("every refusal says the web's line and hides the buttons only when a retry can't help",
          mismatched.isEmpty)
    check("no answer at all may have partly run", ChatMailCardRules.refusal(status: nil, code: nil)
        == .refused(L("chatMail.error.unknown"), final: false))

    let card = ChatMailScenarios.card(ChatMailScenarios.draft(.archive))
    let now = Date()
    if let card {
        var used = card
        used.phase = .refused(L("chatMail.error.used"), final: true)
        var retry = card
        retry.phase = .refused(L("mailClean.error.running"), final: false)
        var running = card
        running.phase = .running(.confirm)
        var done = card
        done.phase = .done("x")
        check("buttons: idle and a retryable refusal show them; done and a final refusal don't",
              ChatMailCardRules.showsButtons(card, now: now) && ChatMailCardRules.showsButtons(retry, now: now)
                  && !ChatMailCardRules.showsButtons(used, now: now) && !ChatMailCardRules.showsButtons(done, now: now))
        check("a running card keeps its buttons but sends nothing more",
              ChatMailCardRules.showsButtons(running, now: now) && !ChatMailCardRules.maySend(running, now: now))
    } else {
        check("buttons: idle and a retryable refusal show them; done and a final refusal don't", false)
    }
    let expired = ChatMailScenarios.card(ChatMailScenarios.draft(.archive, expires: ChatMailScenarios.earlier))
    check("an expired card shows its line in place of the buttons",
          expired.map { !ChatMailCardRules.showsButtons($0, now: now) && ChatMailCardRules.expiredLine($0.draft) == L("chatMail.expired") } == true)

    check("trash, spam, block and unsubscribe confirm as danger; archive and not spam don't",
          ChatMailKind.allCases.filter(ChatMailCardRules.isDanger) == [.trash, .spam, .block, .unsubscribe])
    check("a confirmed clean-up goes under its PR7a Edit ▸ Undo name",
          MailCleanupAction.allCases.map(ChatMailCardRules.undoEntry) == [.archive, .trash, .reportSpam, .notSpam])
    return results
}

// MARK: Strings

@MainActor
private func chatMailStringChecks() -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }

    let keys = L10n.keys(forLanguage: "en").filter { $0.hasPrefix("chatMail.") }
    check("the chat card's strings are in the catalogue", keys.count >= 45)
    let missing = keys.filter { key in L10n.shipped.contains { L10n.value(key, language: $0) == nil } }
    check("every chat card string is in English, Korean and Chinese", missing.isEmpty)
    // The same specifiers in every language: `%@` with an Int crashes.
    func specifiers(_ text: String?) -> [String] {
        guard let text, let regex = try? NSRegularExpression(pattern: #"%(?:\d\$)?[@d]"#) else { return [] }
        let matches = regex.matches(in: text, range: NSRange(text.startIndex..., in: text))
        return matches.compactMap { Range($0.range, in: text).map { String(text[$0]) } }.sorted()
    }
    let drift = keys.filter { key in
        let english = specifiers(L10n.value(key, language: "en"))
        return L10n.shipped.contains { specifiers(L10n.value(key, language: $0)) != english }
    }
    check("every chat card string has the same %d / %@ in all three languages", drift.isEmpty)
    let counted = ["chatMail.title.trash", "chatMail.confirm.archive", "chatMail.done.spam", "chatMail.block.existing",
                   "chatMail.unsubscribe.needsConfirmation", "chatMail.done.blockMoved"]
    check("counts are %d, never %@", counted.allSatisfy { specifiers(L10n.value($0, language: "en")) == ["%d"] })
    check("the unsubscribe outcome reads done of total in every language",
          L10n.shipped.allSatisfy { specifiers(L10n.value("chatMail.done.unsubscribe", language: $0)) == ["%1$d", "%2$d"] }
              && L("chatMail.done.unsubscribe", 2, 3).contains("2") && L("chatMail.done.unsubscribe", 2, 3).contains("3"))
    return results
}

// MARK: Request and render gate

@MainActor
private func chatMailRequestChecks() async -> [(String, Bool)] {
    typealias C = ChatMailScenarios
    typealias Stub = MailCleanupStubProtocol
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }

    // Flag off: today's body, and a card the server still sends stays hidden.
    let (off, offCard) = await C.model(flags: C.off, draft: C.draft(.archive))
    let offBody = Stub.calls(C.turn).first.flatMap { MailCleanupScenarios.json($0.body) }
    let offKeys = Set((offBody?.allKeys as? [String]) ?? [])
    check("flag off: the chat request has no cards key, the text as before",
          Stub.calls(C.turn).count == 1 && offBody?["cards"] == nil && (offBody?["text"] as? String) == C.ask
              && offKeys.isSubset(of: ["text", "context"]))
    check("flag off: the reply shows, with no card on it",
          offCard == nil && off.chatMessages.last?.text == "here is the plan" && !off.chatMailCardsEnabled)

    // Flag on: the request asks, and the card comes back on the reply.
    let (on, onCard) = await C.model(draft: C.draft(.trash))
    let onBody = Stub.calls(C.turn).first.flatMap { MailCleanupScenarios.json($0.body) }
    check("flag on: the chat request sends cards: [mailAction]",
          (onBody?["cards"] as? [String]) == ["mailAction"] && (onBody?["text"] as? String) == C.ask)  // wire-value
    check("flag on: the reply carries its card, idle",
          onCard != nil && C.phase(on, onCard) == .idle && on.chatMessages.last?.mailCard != nil)
    let (_, noCard) = await C.model(draft: nil)
    check("flag on: a reply without a card is a plain reply", noCard == nil)

    // A history card while the flag is off sends nothing.
    let (hidden, hiddenID) = C.seeded(flags: C.off, C.card(C.draft(.archive)), [C.confirm: .init(body: C.mailDone("archive"))])
    await hidden.confirmChatMailPlan(hiddenID)
    check("flag off: a restored card never confirms", Stub.calls(C.confirm).isEmpty && C.phase(hidden, hiddenID) == .idle)

    // Sign-out takes the thread, and its cards, with it.
    on.signOut()
    check("sign-out clears the cards with the thread", on.chatMessages.allSatisfy { $0.mailCard == nil })
    return results
}

// MARK: Confirm

@MainActor
private func chatMailConfirmChecks() async -> [(String, Bool)] {
    typealias C = ChatMailScenarios
    typealias Stub = MailCleanupStubProtocol
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }

    // Archive 12: the hash the card pinned, the list reloads, ⌘Z holds the batch.
    let (model, id) = await C.model(draft: C.draft(.archive), [
        C.confirm: .init(body: C.mailDone("archive")), C.undo: .init(body: C.restored),
    ])
    let manager = UndoManager()
    manager.groupsByEvent = false
    model.mailCleanup.undoRegistrar.manager = manager
    let reloadsBefore = Stub.calls(MailCleanupScenarios.firewall).count
    manager.beginUndoGrouping()
    if let id { await model.confirmChatMailPlan(id) }
    manager.endUndoGrouping()
    await MailCleanupScenarios.settle()
    check("confirm posts {idsHash} to the plan's confirm route",
          MailCleanupScenarios.sent(C.confirm, #"{"idsHash":"\#(C.hash)"}"#)
              && Stub.calls(C.confirm).first?.contentType == "application/json")
    check("confirm says what moved", C.phase(model, id) == .done(L("chatMail.done.archive", 12)))
    check("confirm reloads the list", Stub.calls(MailCleanupScenarios.firewall).count > reloadsBefore)
    check("confirm puts the batch on ⌘Z under its PR7a name",
          model.mailCleanup.lastBatch?.batchId == C.batchID && model.mailCleanup.lastBatch?.entry == .archive
              && manager.canUndo && manager.undoActionName == L("mailClean.entry.archive"))
    let reloadsBeforeUndo = Stub.calls(MailCleanupScenarios.firewall).count
    await model.undoLastMailBatch()
    await MailCleanupScenarios.settle()
    check("⌘Z after a chat confirm restores that batch once and reloads the list",
          Stub.calls(C.undo).count == 1 && model.mailCleanup.lastBatch == nil
              && Stub.calls(MailCleanupScenarios.firewall).count > reloadsBeforeUndo)
    if let id { await model.confirmChatMailPlan(id) }
    check("a used card sends nothing more", Stub.calls(C.confirm).count == 1)

    // A double press sends once: the card runs before the first await.
    let (twice, twiceID) = await C.model(draft: C.draft(.trash), [C.confirm: .init(body: C.mailDone("trash"))])
    if let twiceID {
        // The two later presses queue on the main actor; the direct call runs
        // first, up to its request, so the order is fixed (async let's isn't).
        let second = Task { await twice.confirmChatMailPlan(twiceID) }
        let third = Task { await twice.cancelChatMailPlan(twiceID) }
        await twice.confirmChatMailPlan(twiceID)
        await second.value
        await third.value
    }
    check("a double press (and a cancel beside it) sends one request",
          C.actionCalls == 1 && C.phase(twice, twiceID) == .done(L("chatMail.done.trash", 12)))

    // One mail: the singular line.
    let (one, oneID) = await C.model(draft: C.draft(.spam), [C.confirm: .init(body: C.mailDone("spam", succeeded: 1))])
    if let oneID { await one.confirmChatMailPlan(oneID) }
    check("one mail reads the singular line", C.phase(one, oneID) == .done(L("mailClean.done.spam")))

    // Still running (202): says so, nothing on ⌘Z yet.
    let (running, runningID) = await C.model(draft: C.draft(.archive), [
        C.confirm: .init(status: 202, body: C.mailDone("archive", status: "RUNNING", succeeded: 0)),
    ])
    if let runningID { await running.confirmChatMailPlan(runningID) }
    check("a clean-up still running says so and leaves ⌘Z empty",
          C.phase(running, runningID) == .done(L("chatMail.done.stillRunning")) && running.mailCleanup.lastBatch == nil)

    // Nothing moved: why, and the card is used.
    let (failed, failedID) = await C.model(draft: C.draft(.trash), [
        C.confirm: .init(body: C.mailDone("trash", status: "FAILED", succeeded: 0, failed: #"{"id":"e1","code":"NOT_CONNECTED"}"#)),
    ])
    if let failedID { await failed.confirmChatMailPlan(failedID) }
    check("a clean-up that moved nothing says why and ends the card",
          C.phase(failed, failedID) == .refused(L("mailClean.failed.reconnect"), final: true)
              && failed.mailCleanup.lastBatch == nil)

    // Block: what happened to the mail already in Klorn.
    let blocks: [(String, String)] = [
        (#"{"status":"DONE","requested":12,"succeeded":12}"#, L("chatMail.done.blockMoved", 12)),
        (#"{"status":"RUNNING"}"#, L("chatMail.done.blockMoving")),
        (#"{"status":"ERROR"}"#, L("chatMail.done.blockNotMoved")),
        (#"{"status":"BUSY"}"#, L("chatMail.done.blockNotMoved")),
        ("null", L("chatMail.done.block")),
    ]
    var blockOK = true
    for (existing, line) in blocks {
        let (m, mid) = await C.model(draft: C.draft(.block), [C.confirm: .init(body: C.blockDone(existing))])
        if let mid { await m.confirmChatMailPlan(mid) }
        blockOK = blockOK && C.phase(m, mid) == .done(line) && m.mailCleanup.lastBatch == nil
    }
    check("a block says what it did to the existing mail, and adds nothing to ⌘Z", blockOK)

    // Unsubscribe: done of total.
    let (unsub, unsubID) = await C.model(draft: C.draft(.unsubscribe), [C.confirm: .init(body: C.unsubscribed)])
    if let unsubID { await unsub.confirmChatMailPlan(unsubID) }
    check("an unsubscribe says how many of its senders stopped",
          C.phase(unsub, unsubID) == .done(L("chatMail.done.unsubscribe", 2, 3)) && unsub.mailCleanup.lastBatch == nil)

    // Expired: no request.
    let (late, lateID) = await C.model(draft: C.draft(.archive, expires: C.earlier), [C.confirm: .init(body: C.mailDone("archive"))])
    if let lateID { await late.confirmChatMailPlan(lateID) }
    check("an expired card sends nothing", Stub.calls(C.confirm).isEmpty && C.phase(late, lateID) == .idle)
    return results
}

@MainActor
private func chatMailRefusalFlowChecks() async -> [(String, Bool)] {
    typealias C = ChatMailScenarios
    typealias Stub = MailCleanupStubProtocol
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    let refusal = MailCleanupScenarios.refusal

    let flows: [(String, Stub.Reply, ChatMailCardPhase)] = [
        ("PLAN_USED", refusal(409, "PLAN_USED"), .refused(L("chatMail.error.used"), final: true)),
        ("NOT_FOUND", refusal(404, "NOT_FOUND"), .refused(L("chatMail.error.gone"), final: true)),
        ("plain 404", .init(status: 404, body: #"{"message":"Route not found","statusCode":404}"#),  // wire-value
         .refused(L("chatMail.error.gone"), final: true)),
        ("BATCH_RUNNING", refusal(409, "BATCH_RUNNING"), .refused(L("mailClean.error.running"), final: false)),
        ("PUBLIC_DOMAIN", refusal(400, "PUBLIC_DOMAIN"), .refused(L("senderBlock.error.publicDomain"), final: false)),
        ("UNSUBSCRIBE_FAILED", refusal(500, "UNSUBSCRIBE_FAILED"),
         .refused(L("chatMail.error.unsubscribeFailed"), final: true)),
        ("503", .init(status: 503, body: "<html>"), .refused(L("chatMail.error.unknown"), final: false)),
        ("403 entitlement", refusal(403, APIClient.entitlementRequiredCode),
         .refused(L("mailClean.error.generic"), final: false)),
        ("garbage 200", .init(body: #"{"success":true,"data":{"kind":"archive"}}"#),
         .refused(L("chatMail.error.unknown"), final: false)),
    ]
    for (name, reply, expected) in flows {
        let (m, mid) = await C.model(draft: C.draft(.archive), [C.confirm: reply])
        if let mid { await m.confirmChatMailPlan(mid) }
        check("confirm refused (\(name)): the card says why, buttons per the web",
              C.phase(m, mid) == expected && m.phase == .signedIn && m.mailCleanup.lastBatch == nil)
    }

    // A retryable refusal lets the same card try again.
    let (retry, retryID) = await C.model(draft: C.draft(.archive), [C.confirm: refusal(409, "BATCH_RUNNING")])
    if let retryID {
        await retry.confirmChatMailPlan(retryID)
        Stub.set(C.confirm, .init(body: C.mailDone("archive")))
        await retry.confirmChatMailPlan(retryID)
    }
    check("after a retryable refusal the same card confirms",
          Stub.calls(C.confirm).count == 2 && C.phase(retry, retryID) == .done(L("chatMail.done.archive", 12)))

    let (expired, expiredID) = await C.model(draft: C.draft(.archive), [C.confirm: .init(status: 401, body: "{}")])
    if let expiredID { await expired.confirmChatMailPlan(expiredID) }
    check("a 401 on confirm ends the session", expired.phase == .signedOut)
    return results
}

// MARK: Cancel and Restore

@MainActor
private func chatMailCancelRestoreChecks() async -> [(String, Bool)] {
    typealias C = ChatMailScenarios
    typealias Stub = MailCleanupStubProtocol
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }

    let (cancel, cancelID) = await C.model(draft: C.draft(.trash), [C.cancel: .init(body: C.cancelled)])
    if let cancelID { await cancel.cancelChatMailPlan(cancelID) }
    let body = Stub.calls(C.cancel).first?.body
    check("cancel posts no body and changes nothing",
          Stub.calls(C.cancel).count == 1 && (body?.isEmpty ?? true) && Stub.calls(C.confirm).isEmpty
              && C.phase(cancel, cancelID) == .done(L("chatMail.cancelled")))
    let (used, usedID) = await C.model(draft: C.draft(.trash), [C.cancel: MailCleanupScenarios.refusal(409, "PLAN_USED")])
    if let usedID { await used.cancelChatMailPlan(usedID) }
    check("cancel on a used card says so", C.phase(used, usedID) == .refused(L("chatMail.error.used"), final: true))

    // Restore: the clean-up's undo route, no body; ⌘Z lets go of that batch.
    let (restore, restoreID) = await C.model(draft: C.undoCard(), [C.undo: .init(body: C.restored)])
    restore.rememberForUndo(MailUndoBatch(
        batchId: C.batchID, entry: .archive, itemIDs: [], emailIDs: [], subject: nil, performedAt: Date()))
    let reloadsBefore = Stub.calls(MailCleanupScenarios.firewall).count
    if let restoreID { await restore.restoreChatMailBatch(restoreID) }
    await MailCleanupScenarios.settle()
    let restoredPhase: ChatMailCardPhase? = (try? JSONDecoder().decode(
        MailCleanupEnvelope<MailUndoResult>.self, from: Data(C.restored.utf8)))
        .map { .done(MailCleanupMessages.undone($0.data)) }
    check("restore posts to the batch's undo route with no body",
          Stub.calls(C.undo).count == 1 && (Stub.calls(C.undo).first?.body?.isEmpty ?? true))
    check("restore says what came back, reloads the list and leaves ⌘Z",
          restoredPhase != nil && C.phase(restore, restoreID) == restoredPhase && restore.mailCleanup.lastBatch == nil
              && Stub.calls(MailCleanupScenarios.firewall).count > reloadsBefore)
    let (again, againID) = await C.model(draft: C.undoCard(), [C.undo: MailCleanupScenarios.refusal(409, "ALREADY_UNDONE")])
    if let againID { await again.restoreChatMailBatch(againID) }
    check("restoring twice says it was already restored",
          C.phase(again, againID) == .refused(L("mailClean.error.alreadyRestored"), final: true))
    let (late, lateID) = await C.model(draft: C.undoCard(expires: C.earlier), [C.undo: .init(body: C.restored)])
    if let lateID { await late.restoreChatMailBatch(lateID) }
    check("an undo card past its window sends nothing",
          Stub.calls(C.undo).isEmpty
              && late.chatMailCard(lateID ?? UUID()).map { ChatMailCardRules.expiredLine($0.draft) } == L("mailClean.error.undoExpired"))
    return results
}

// MARK: Wiring

@MainActor
private func chatMailWiringChecks(sourceDir: URL) -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    func text(_ path: String) -> String {
        (try? String(contentsOf: sourceDir.appendingPathComponent(path), encoding: .utf8)) ?? ""
    }

    let thread = text("Assistant/AssistantThread.swift")
    check("the thread draws the card only while the flag is on",
          thread.contains("if let card = message.mailCard, model.chatMailCardsEnabled")
              && thread.contains("ChatMailCardView(messageID: message.id, card: card)"))
    let send = text("AppModel.swift")
    check("the chat send asks for cards from the flag, read once",
          send.contains("cards: ChatMailCardRules.requestCards(enabled: mailCards)")
              && send.contains("chatTurnBubbles(turn, mailCards: mailCards)"))
    let view = text("Assistant/ChatMailCardView.swift")
    check("the card draws server text verbatim: no markdown, no links",
          view.contains("Text(verbatim:") && !view.contains("Link(") && !view.contains("AttributedString(markdown")
              && !view.contains("openURL") && !view.contains("Text(plan.") && !view.contains("Text(sender"))
    check("the card's buttons are 44pt, labelled and off while one runs",
          ChatMailCardRules.buttonHeight >= 44 && view.contains(".frame(minHeight: ChatMailCardRules.buttonHeight)")
              && view.contains(".accessibilityLabel(title)")
              && view.contains(".disabled(ChatMailCardRules.isRunning(card.phase))"))
    let flow = text("Assistant/AppModel+ChatMailCard.swift")
    check("every outcome is announced to VoiceOver",
          flow.contains("AccessibilityNotification.Announcement(text).post()"))
    check("the card's requests go through the PR7a store, never the chat send",
          flow.contains("mailCleanup.confirmChatPlan(") && flow.contains("mailCleanup.cancelChatPlan(")
              && flow.contains("mailCleanup.undo(batchId:") && !flow.contains("api.post"))
    return results
}
