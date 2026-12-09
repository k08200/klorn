import Carbon.HIToolbox
import Foundation
import SwiftUI

// Self-check for mail clean-up on the Mac (PR7a, 2026-12-08), run by
// `KlornMac --self-check`. Pure rules, a stubbed server and source scans:
// no window, no browser, no real mailbox.

/// Every clean-up check, as (name, passed).
@MainActor
func mailCleanupSelfChecks(sourceDir: URL) async -> [(String, Bool)] {
    var results = mailCleanupFlagChecks()
    results += mailCleanupEntryChecks()
    results += mailCleanupBodyChecks()
    results += await mailCleanupUndoRuleChecks()
    results += mailCleanupKeyChecks()
    results += await mailCleanupDoneChecks()
    results += await mailCleanupUndoFlowChecks()
    results += await mailCleanupSheetChecks()
    results += mailCleanupWiringChecks(sourceDir: sourceDir)
    return results
}

// MARK: Flags and entries

@MainActor
private func mailCleanupFlagChecks() -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }

    let combos = (0..<16).map { bits in
        ClientFlags(
            mailCleanup: bits & 1 != 0, mailSpamActions: bits & 2 != 0,
            senderBlock: bits & 4 != 0, unsubscribeActions: bits & 8 != 0)
    }
    check("the four /me flags fold like the web's in all 16 combinations",
          combos.allSatisfy { raw in
              let f = MailCleanupFlags(raw)
              let spam = raw.mailCleanup && raw.mailSpamActions
              return f.cleanup == raw.mailCleanup && f.spam == spam
                  && f.senderBlock == (spam && raw.senderBlock)
                  && f.unsubscribe == (raw.mailCleanup && raw.unsubscribeActions)
                  && f.alsoBlock == (raw.mailCleanup && raw.unsubscribeActions && raw.senderBlock)
          })
    check("an older /me without the flags reads all off",
          (try? JSONDecoder().decode(ClientFlags.self, from: Data(#"{"files":true}"#.utf8)))
              .map { MailCleanupFlags($0) == .off } == true)
    check("a non-boolean flag is not on",
          (try? JSONDecoder().decode(ClientFlags.self, from: Data(#"{"mailCleanup":"yes"}"#.utf8)))
              .map { !$0.mailCleanup } == true)
    check("a new account starts with the clean-up flags off, the others kept",
          MailCleanupScenarios.allOn.withoutMailCleanup() == ClientFlags()
              && ClientFlags(files: true, teamMode: true, mailCleanup: true).withoutMailCleanup()
                  == ClientFlags(files: true, teamMode: true))
    return results
}

@MainActor
private func mailCleanupEntryChecks() -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    typealias R = MailCleanupRules
    typealias S = MailCleanupScenarios
    let mail = MailCleanupTarget(isMail: true, labels: ["INBOX"], unsubscribable: true)  // wire-value
    let inSpam = MailCleanupTarget(isMail: true, labels: ["SPAM"], unsubscribable: true)  // wire-value
    let unopened = MailCleanupTarget(isMail: true, labels: nil, unsubscribable: false)
    let on = MailCleanupFlags(S.allOn)

    check("flags off: no entry anywhere, for any mail",
          [mail, inSpam, unopened].allSatisfy {
              R.entries(flags: .off, target: $0).isEmpty && R.contextEntries(flags: .off, target: $0).isEmpty
          })
    check("an item that is not a mail never gets an entry",
          R.entries(flags: on, target: .none).isEmpty && R.contextEntries(flags: on, target: .none).isEmpty)
    check("clean-up alone: Delete only (Archive is Done)",
          R.entries(flags: MailCleanupFlags(cleanup: true), target: mail) == [.trash])
    check("all on, in the inbox: the web's order — Report spam, Unsubscribe…, Block sender…, Delete",
          R.entries(flags: on, target: mail) == [.reportSpam, .unsubscribe, .blockSender, .trash])
    check("all on, in Spam: Not spam and Keep in Spam replace Report spam",
          R.entries(flags: on, target: inSpam) == [.notSpam, .keepSpam, .unsubscribe, .blockSender, .trash])
    check("an unopened row: Report spam, no Unsubscribe… (its method is unknown)",
          R.entries(flags: on, target: unopened) == [.reportSpam, .blockSender, .trash])
    check("sender block needs the spam flag; unsubscribe needs clean-up",
          R.entries(flags: MailCleanupFlags(S.noSpam), target: mail) == [.unsubscribe, .trash]
              && R.entries(flags: MailCleanupFlags(ClientFlags(unsubscribeActions: true)), target: mail).isEmpty)
    check("the context menu is Archive, then the same entries",
          R.contextEntries(flags: on, target: mail) == [.archive] + R.entries(flags: on, target: mail))
    check("the Delete entry is last and the only destructive one",
          R.entries(flags: on, target: inSpam).last == .trash
              && MailCleanupEntry.allCases.filter(\.isDestructive) == [.trash])
    check("only Unsubscribe… and Block sender… open a sheet",
          MailCleanupEntry.allCases.filter(\.opensSheet) == [.unsubscribe, .blockSender])
    check("each entry runs the web's action",
          MailCleanupEntry.archive.action == .archive && MailCleanupEntry.trash.action == .trash
              && MailCleanupEntry.reportSpam.action == .spam && MailCleanupEntry.keepSpam.action == .spam
              && MailCleanupEntry.notSpam.action == .notSpam
              && MailCleanupAction.allCases.map(\.rawValue) == ["archive", "trash", "spam", "not_spam"])  // wire-value
    check("Not spam keeps the mail in the list; every other action takes it out",
          MailCleanupAction.allCases.filter { !$0.leavesList } == [.notSpam])
    check("every entry has a title and an icon",
          MailCleanupEntry.allCases.allSatisfy {
              !$0.title.isEmpty && !$0.title.hasPrefix("mailClean.") && !$0.systemImage.isEmpty
          })

    // The target reads labels only from this item's own open mail.
    let item = S.item()
    let task = S.item(source: "TASK")  // wire-value
    check("the item's open mail gives its labels and unsubscribe method",
          R.target(item, opened: S.decodedDetail(labels: ["SPAM"], unsubscribe: "one-click"))  // wire-value
              == MailCleanupTarget(isMail: true, labels: ["SPAM"], unsubscribable: true))  // wire-value
    check("another mail's detail is not read",
          R.target(item, opened: S.decodedDetail(id: "e2", labels: ["SPAM"], unsubscribe: "one-click")) == unopened  // wire-value
              && R.target(item, opened: nil) == unopened)
    check("a task row is not a mail, even with an email context",
          task.map { !R.isMail($0) && R.emailID($0) == nil } == true && R.target(task, opened: nil) == .none)
    check("Done archives only a mail with the clean-up flag on",
          item.map { R.doneArchives($0, flags: on) && !R.doneArchives($0, flags: .off) } == true
              && task.map { !R.doneArchives($0, flags: on) } == true)
    check("the reader's Done reads Archive only when it archives",
          R.doneTitle(archives: true) == L("mailClean.entry.archive")
              && R.doneTitle(archives: false) == L("mail.dismiss")
              && R.doneIcon(archives: true) == "archivebox"
              && R.doneIcon(archives: false) == ReaderActionRules.dismissIcon)
    check("Not spam relabels SPAM → INBOX once",
          R.labelsAfterNotSpam(["SPAM", "CATEGORY_UPDATES"]) == ["CATEGORY_UPDATES", "INBOX"]  // wire-value
              && R.labelsAfterNotSpam(["SPAM", "INBOX"]) == ["INBOX"] && R.labelsAfterNotSpam(nil) == ["INBOX"])  // wire-value
    check("the Message menu's list is stable while the flags are on",
          MailCleanupCommandRules.items(flags: on, opened: nil) == [.reportSpam, .unsubscribe, .blockSender, .trash]
              && MailCleanupCommandRules.items(flags: .off, opened: nil).isEmpty)
    return results
}

// MARK: Request bodies

@MainActor
private func mailCleanupBodyChecks() -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    typealias S = MailCleanupScenarios
    func same(_ value: some Encodable, _ web: String) -> Bool {
        guard let mine = S.encoded(value), let theirs = S.json(web) else { return false }
        return mine.isEqual(theirs)
    }

    check("an action is the web's {action, ids}",
          same(MailActionBody(action: "archive", ids: ["e1"]), #"{"action":"archive","ids":["e1"]}"#)
              && same(MailActionBody(action: "not_spam", ids: ["e1"]), #"{"action":"not_spam","ids":["e1"]}"#))
    check("a preview is the web's {emailId}",
          same(MailEmailRefBody(emailId: "e1"), #"{"emailId":"e1"}"#))
    check("unsubscribe sends confirmedRecipient as null and leaves alsoBlock out unless ticked",
          same(SenderUnsubscribeBody(emailId: "e1", alsoArchive: false, confirmedRecipient: nil, alsoBlock: false),
               #"{"emailId":"e1","alsoArchive":false,"confirmedRecipient":null}"#))
    check("unsubscribe with a mailto and Also block is the web's body",
          same(SenderUnsubscribeBody(
                   emailId: "e1", alsoArchive: true, confirmedRecipient: "unsub@list.example", alsoBlock: true),
               #"{"emailId":"e1","alsoArchive":true,"confirmedRecipient":"unsub@list.example","alsoBlock":true}"#))
    check("a block is the web's {scope, emailId, mode, applyToExisting}",
          same(SenderBlockBody(scope: "SENDER", emailId: "e1", mode: "SPAM", applyToExisting: true),
               #"{"scope":"SENDER","emailId":"e1","mode":"SPAM","applyToExisting":true}"#))
    let fresh = BlockSheetState(emailID: "e1")
    check("the block sheet starts on the web's defaults",
          fresh.scope == "SENDER" && fresh.mode == "SPAM" && fresh.applyToExisting  // wire-value
              && BlockSheetState.modes == ["SPAM", "TRASH", "ARCHIVE"])  // wire-value
    check("the routes are the web's",
          MailCleanupPaths.actions == "/api/email/actions"
              && MailCleanupPaths.unsubscribePreview == "/api/email/senders/unsubscribe/preview"
              && MailCleanupPaths.unsubscribe == "/api/email/senders/unsubscribe"
              && MailCleanupPaths.blockPreview == "/api/email/senders/blocks/preview"
              && MailCleanupPaths.blocks == "/api/email/senders/blocks")
    check("an undo path takes only a plain batch id",
          MailCleanupPaths.undo(batchId: "0b6f-4c2e_9") == "/api/email/actions/0b6f-4c2e_9/undo"
              && ["", "../x", "a/b", "a?b", "é1", String(repeating: "a", count: 129)]
                  .allSatisfy { MailCleanupPaths.undo(batchId: $0) == nil })
    check("a refusal code is read only when it looks like one",
          MailCleanupFailure.code(in: Data(#"{"code":"UNDO_EXPIRED"}"#.utf8)) == "UNDO_EXPIRED"
              && MailCleanupFailure.code(in: Data(#"{"code":"<b>x</b>"}"#.utf8)) == nil
              && MailCleanupFailure.code(in: Data(#"{"message":"Route not found"}"#.utf8)) == nil)  // wire-value
    let result = try? JSONDecoder().decode(
        MailCleanupEnvelope<MailActionResult>.self, from: Data(S.archived.utf8)).data
    check("the action answer decodes",
          result?.batchId == "b-1" && result?.succeeded == 1 && result?.failed.isEmpty == true)
    let preview = try? JSONDecoder().decode(
        MailCleanupEnvelope<SenderUnsubscribePreview>.self, from: Data(S.mailtoPreview.utf8)).data
    let primary = L("senderUnsubscribe.account.primary")
    check("the unsubscribe preview decodes; no account label reads as the main account",
          preview?.mailtoRecipient == "unsub@list.example" && preview.map(MailCleanupMessages.account) == primary)
    check("a mailto names the account it is sent from and the recipient, and can't be undone",
          preview.map(MailCleanupMessages.methodLines)
              == [L("senderUnsubscribe.method.mailto", primary, "unsub@list.example")]
              && preview.map(MailCleanupMessages.cannotUndo) == true)
    let link = try? JSONDecoder().decode(
        MailCleanupEnvelope<SenderUnsubscribePreview>.self, from: Data(S.linkPreview.utf8)).data
    check("a linked account is named by its label",
          link.map(MailCleanupMessages.account) == "work@corp.example"
              && link.map(MailCleanupMessages.cannotUndo) == false)
    return results
}

// MARK: Undo window

@MainActor
private func mailCleanupUndoRuleChecks() async -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    let day: TimeInterval = 24 * 60 * 60
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    func batch(_ batchId: String?, status: String = "DONE", succeeded: Int = 1) -> MailUndoBatch? {  // wire-value
        let id = batchId.map { "\"\($0)\"" } ?? "null"
        let text = #"{"batchId":\#(id),"status":"\#(status)","requested":1,"succeeded":\#(succeeded),"failed":[]}"#
        guard let result = try? JSONDecoder().decode(MailActionResult.self, from: Data(text.utf8)) else { return nil }
        return MailUndoRules.batch(
            from: result, entry: .archive, itemIDs: ["p1"], emailIDs: ["e1"], subject: nil, at: now)
    }
    let kept = batch("b-1")

    check("a batch that moved a mail can be undone",
          kept?.batchId == "b-1" && batch("b-1", status: "PARTIAL") != nil)  // wire-value
    check("nothing to undo when nothing moved, it failed, or the id is missing or odd",
          batch("b-1", succeeded: 0) == nil && batch("b-1", status: "FAILED") == nil  // wire-value
              && batch(nil) == nil && batch("../x") == nil)
    check("the window is the server's 30 days and the notice the web's 6 s",
          MailUndoRules.serverWindow == 30 * day && MailUndoRules.noticeSeconds == 6)
    check("inside the window ⌘Z undoes",
          MailUndoRules.canUndo(kept, now: now) && MailUndoRules.canUndo(kept, now: now.addingTimeInterval(29 * day)))
    check("at 30 days and after, it does not",
          !MailUndoRules.canUndo(kept, now: now.addingTimeInterval(30 * day))
              && !MailUndoRules.canUndo(kept, now: now.addingTimeInterval(31 * day)))
    check("a clock set back a little is tolerated, a lot is not; no batch never undoes",
          MailUndoRules.canUndo(kept, now: now.addingTimeInterval(-30))
              && !MailUndoRules.canUndo(kept, now: now.addingTimeInterval(-120))
              && !MailUndoRules.canUndo(nil, now: now))
    let keeps = MailUndoRules.keepsBatchAfterUndoFailure
    check("a failed undo keeps the batch when the server may get past it",
          keeps(nil, nil) && keeps(409, "BATCH_RUNNING") && keeps(409, "UNDO_RUNNING")  // wire-value
              && keeps(429, nil) && keeps(503, nil))
    check("a batch the server says is gone, undone or expired is not kept",
          !keeps(409, "ALREADY_UNDONE") && !keeps(410, "UNDO_EXPIRED") && !keeps(409, "NOT_UNDOABLE")  // wire-value
              && !keeps(404, "NOT_FOUND") && !keeps(404, nil) && !keeps(400, nil))  // wire-value

    // Edit ▸ Undo holds one batch: a newer one replaces the older.
    let manager = UndoManager()
    manager.groupsByEvent = false
    let registrar = MailUndoRegistrar()
    registrar.manager = manager
    let log = MailCleanupRunLog()
    manager.beginUndoGrouping()
    registrar.register(title: "First") { log.ran.append("first") }
    manager.endUndoGrouping()
    manager.beginUndoGrouping()
    registrar.register(title: L("mailClean.entry.archive")) { log.ran.append("second") }
    manager.endUndoGrouping()
    check("Edit ▸ Undo names the last action",
          manager.canUndo && manager.undoActionName == L("mailClean.entry.archive"))
    manager.undo()
    await MailCleanupScenarios.settle()
    check("⌘Z runs only the newest batch's undo", log.ran == ["second"])
    // Text typed before the batch sits below it on the window's one stack.
    let field = NSObject()
    manager.beginUndoGrouping()
    manager.registerUndo(withTarget: field) { _ in Task { @MainActor in log.ran.append("typing") } }
    manager.endUndoGrouping()
    manager.beginUndoGrouping()
    registrar.register(title: "Third") { log.ran.append("third") }
    manager.endUndoGrouping()
    registrar.clear()
    manager.undo()
    await MailCleanupScenarios.settle()
    check("a batch undone from the notice leaves ⌘Z to the text below it", log.ran == ["second", "typing"])
    return results
}

// MARK: Keys

@MainActor
private func mailCleanupKeyChecks() -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    let spam = MenuRules.shortcut(for: .cleanUp(.reportSpam))

    check("Report spam is ⇧⌘J",
          spam?.key.character == "j" && spam?.modifiers == [.command, .shift])
    check("no other clean-up entry has a key equivalent (⌘⌫ never becomes one)",
          MailCleanupEntry.allCases.filter { $0 != .reportSpam }
              .allSatisfy { MenuRules.shortcut(for: .cleanUp($0)) == nil })
    var every: [MenuCommand] = [.compose, .find, .reply, .dismiss, .importToDrive]
    every += Tier.allCases.map { MenuCommand.moveTo($0) }
    every += MenuRules.destinations.map { MenuCommand.go($0) }
    every += MailCleanupEntry.allCases.map { MenuCommand.cleanUp($0) }
    let shortcuts = every.compactMap { MenuRules.shortcut(for: $0) }
    check("⇧⌘J collides with no menu command",
          Set(shortcuts.map { "\($0.key.character)|\($0.modifiers.rawValue)" }).count == shortcuts.count)
    check("⇧⌘J is not the assistant panel's ⌘J", spam.map { $0.modifiers != .command } == true)

    let delete = UInt16(kVK_Delete)
    func chord(_ key: UInt16, cmd: Bool = true, shift: Bool = false, option: Bool = false, control: Bool = false) -> Bool {
        MailCleanupKeys.isTrashChord(keyCode: key, command: cmd, shift: shift, option: option, control: control)
    }
    check("⌘⌫ is the Delete chord",
          chord(delete)
              && ListKeyRules.chord(keyCode: delete, command: true, shift: false, option: false, control: false) == .trash)
    check("⌫ alone, ⇧⌘⌫, ⌥⌘⌫, ⌃⌘⌫ and ⌘⌦ are not",
          !chord(delete, cmd: false) && !chord(delete, shift: true) && !chord(delete, option: true)
              && !chord(delete, control: true) && !chord(UInt16(kVK_ForwardDelete))
              && ListKeyRules.chord(
                  keyCode: UInt16(kVK_ANSI_J), command: true, shift: true, option: false, control: false) == nil)

    let menuOn = MenuState(
        signedIn: true, fullViewOpen: true, mailSurfaceIsKey: true, modalOpen: false, targetTier: .push,
        emailLoaded: true, readerReplying: false, teamModeAvailable: false, listHasSearchField: true,
        cleanupEntries: [.reportSpam, .trash], doneArchives: true)
    var menuOff = menuOn
    menuOff.cleanupEntries = []
    menuOff.doneArchives = false
    let list = ListKeyState(
        menu: menuOn, responder: .list, composingText: false, zone: .list, showsRows: true, itemCount: 1)
    func fires(_ s: ListKeyState, isRepeat: Bool = false) -> ListKeyAction? {
        ListKeyRules.action(for: .trash, isRepeat: isRepeat, in: s)
    }
    check("⌘⌫ in the list deletes the mail when Delete is offered", fires(list) == .cleanUp(.trash))
    var off = list
    off.menu = menuOff
    var typing = list
    typing.responder = .text
    var reader = list
    reader.zone = .reader
    var modal = list
    modal.menu.modalOpen = true
    var replying = list
    replying.menu.readerReplying = true
    check("⌘⌫ does nothing with the flags off, in a text field, in the reader, under a sheet, while replying or held",
          fires(off) == nil && fires(typing) == nil && fires(reader) == nil && fires(modal) == nil
              && fires(replying) == nil && fires(list, isRepeat: true) == nil)
    check("the Message menu offers only the entries the mail has; Archive follows Done",
          MenuRules.isEnabled(.cleanUp(.trash), in: menuOn) && MenuRules.isEnabled(.cleanUp(.archive), in: menuOn)
              && !MenuRules.isEnabled(.cleanUp(.notSpam), in: menuOn)
              && MailCleanupEntry.allCases.allSatisfy { !MenuRules.isEnabled(.cleanUp($0), in: menuOff) })
    return results
}

// MARK: Done and the actions, on a stubbed server

@MainActor
private func mailCleanupDoneChecks() async -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    typealias S = MailCleanupScenarios
    typealias Stub = MailCleanupStubProtocol
    guard let item = S.item(), let task = S.item(source: "TASK") else {  // wire-value
        return [("clean-up fixtures decode", false)]
    }

    // Flags off: today's dismiss, nothing else.
    let offModel = S.model([S.dismiss: .init(body: "{}")], flags: ClientFlags())
    await offModel.done(item)
    await offModel.cleanUp(item, .trash)
    await S.settle()
    check("flags off: Done dismisses as before and nothing reaches the action service",
          Stub.calls(S.dismiss).count == 1 && Stub.calls(S.execute).isEmpty
              && offModel.mailCleanup.notice == nil && offModel.mailCleanupEntries(for: item).isEmpty
              && !offModel.doneArchives(item))

    // Flags on, a task: still dismiss.
    let taskModel = S.model([S.dismiss: .init(body: "{}")], source: "TASK")  // wire-value
    await taskModel.done(task)
    await S.settle()
    check("flags on: Done on a non-mail item still dismisses",
          Stub.calls(S.dismiss).count == 1 && Stub.calls(S.execute).isEmpty)

    // Flags on, a mail: Done archives through the action service.
    let model = S.model([S.execute: .init(body: S.archived)])
    await model.done(item)
    check("flags on: Done on a mail archives it with the web's body",
          S.sent(S.execute, #"{"action":"archive","ids":["e1"]}"#) && Stub.calls(S.dismiss).isEmpty
              && Stub.calls(S.execute).first?.contentType == "application/json")
    check("the mail leaves the list and the notice offers Undo",
          !S.shown(model) && model.mailCleanup.notice?.title == L("mailClean.done.archive")
              && model.mailCleanup.notice?.undoable == true
              && model.mailCleanup.notice?.detail == "Invoice & receipt")
    check("⌘Z holds that batch",
          model.mailCleanup.lastBatch?.batchId == "b-1" && model.mailCleanup.lastBatch?.itemIDs == ["p1"])

    for (entry, action) in [(MailCleanupEntry.trash, "trash"), (.reportSpam, "spam")] {
        let m = S.model([S.execute: .init(body: S.archived)])
        await m.cleanUp(item, entry)
        check("\(entry.rawValue) sends {action:\(action)} for the one mail",
              S.sent(S.execute, #"{"action":"\#(action)","ids":["e1"]}"#) && !S.shown(m))
    }

    let notInSpam = S.model([S.execute: .init(body: S.archived)])
    await notInSpam.cleanUp(item, .notSpam)
    check("an entry the mail is not offered sends nothing", Stub.calls(S.execute).isEmpty)

    let spamMail = S.model(
        [S.execute: .init(body: S.archived)], emailJSON: S.detail(labels: ["SPAM"], unsubscribe: nil))  // wire-value
    await spamMail.cleanUp(item, .notSpam)
    check("the Not spam entry keeps a mail in Spam listed and relabels it",
          S.sent(S.execute, #"{"action":"not_spam","ids":["e1"]}"#) && S.shown(spamMail)
              && spamMail.openedEmail?.labels == ["INBOX"]  // wire-value
              && spamMail.mailCleanupEntries(for: item).first == .reportSpam)

    let failed = S.model([S.execute: .init(body: S.nothingMoved)])
    await failed.done(item)
    await S.settle()
    check("nothing moved: the mail comes back, the reason shows, no undo",
          S.shown(failed)
              && failed.actionError == MailCleanupMessages.failure([.init(id: "e1", code: "NOT_CONNECTED")])
              && failed.mailCleanup.lastBatch == nil)

    let refused = S.model([S.execute: S.refusal(409, "BATCH_RUNNING")])
    await refused.done(item)
    await S.settle()
    check("a refusal: the mail comes back with the route's reason",
          S.shown(refused) && refused.actionError == MailCleanupMessages.refusal("BATCH_RUNNING"))

    let routeOff = S.model()
    await routeOff.done(item)
    await S.settle()
    check("the route switched off on the server (plain 404): the mail comes back with an error",
          S.shown(routeOff) && routeOff.actionError == MailCleanupMessages.refusal(nil))
    return results
}

@MainActor
private func mailCleanupUndoFlowChecks() async -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    typealias S = MailCleanupScenarios
    typealias Stub = MailCleanupStubProtocol
    guard let item = S.item() else { return [("clean-up fixture decodes", false)] }

    let model = S.model([S.execute: .init(body: S.archived), S.undo: .init(body: S.undone)])
    await model.done(item)
    await model.undoLastMailBatch()
    await S.settle()
    let undoCalls = Stub.calls(S.undo)
    check("⌘Z posts the batch's undo with no body and no JSON content type, as the web does",
          undoCalls.count == 1 && (undoCalls.first?.body ?? Data()).isEmpty && undoCalls.first?.contentType == nil)
    check("the undone mail is back in the list and the notice says so",
          S.shown(model) && model.mailCleanup.notice?.title == L("mailClean.undo.restored")
              && model.mailCleanup.lastBatch == nil)
    await model.undoLastMailBatch()
    check("a batch undoes once", Stub.calls(S.undo).count == 1)

    let late = S.model([S.execute: .init(body: S.archived), S.undo: .init(body: S.undone)])
    await late.done(item)
    await late.undoLastMailBatch(now: Date().addingTimeInterval(MailUndoRules.serverWindow + 60))
    check("past the server's window ⌘Z asks nothing and says it expired",
          Stub.calls(S.undo).isEmpty && late.actionError == MailCleanupMessages.refusal("UNDO_EXPIRED"))

    let expired = S.model([S.execute: .init(body: S.archived), S.undo: S.refusal(409, "UNDO_EXPIRED")])
    await expired.done(item)
    await expired.undoLastMailBatch()
    check("the server's refusal is shown in its words",
          expired.actionError == MailCleanupMessages.refusal("UNDO_EXPIRED"))

    let undoing = S.model([
        S.execute: .init(body: S.archived),
        S.undo: .init(status: 202, body: #"{"success":true,"data":{"batchId":"b-1","status":"UNDOING"}}"#),
    ])
    await undoing.done(item)
    await undoing.undoLastMailBatch()
    check("a large undo still running says it is being restored",
          undoing.mailCleanup.notice?.title == L("mailClean.restoring"))

    let leaving = S.model([S.execute: .init(body: S.archived)])
    await leaving.done(item)
    leaving.signOut()
    check("sign-out drops the batch, the notice and the clean-up flags",
          leaving.mailCleanup.lastBatch == nil && leaving.mailCleanup.notice == nil
              && leaving.mailCleanupFlags == .off)

    let flaky = S.model([S.execute: .init(body: S.archived), S.undo: .init(status: 503, body: "{}")])
    await flaky.done(item)
    await flaky.undoLastMailBatch()
    check("an undo the server failed keeps the batch for another ⌘Z",
          Stub.calls(S.undo).count == 1 && flaky.mailCleanup.lastBatch?.batchId == "b-1" && !S.shown(flaky))
    Stub.set(S.undo, .init(body: S.undone))
    await flaky.undoLastMailBatch()
    await S.settle()
    check("the next ⌘Z undoes it", Stub.calls(S.undo).count == 2 && S.shown(flaky)
              && flaky.mailCleanup.lastBatch == nil)
    check("a batch the server refused as expired is dropped",
          expired.mailCleanup.lastBatch == nil)

    let spamMail = S.model(
        [S.execute: .init(body: S.archived), S.undo: .init(body: S.undone)],
        emailJSON: S.detail(labels: ["SPAM"], unsubscribe: nil))  // wire-value
    await spamMail.cleanUp(item, .notSpam)
    await spamMail.undoLastMailBatch()
    check("undoing Not spam puts the open mail back in Spam",
          spamMail.openedEmail?.labels == ["SPAM"]  // wire-value
              && spamMail.mailCleanupEntries(for: item).prefix(2) == [.notSpam, .keepSpam])

    let rejected = S.model([S.execute: .init(status: 401, body: "{}")])
    await rejected.done(item)
    check("a 401 on an action ends the session", rejected.phase == .signedOut)
    return results
}

// MARK: Sheets

@MainActor
private func mailCleanupSheetChecks() async -> [(String, Bool)] {
    var results = await mailCleanupUnsubscribeChecks()
    results += await mailCleanupBlockChecks()
    results.append((
        "one sheet at a time: the clean-up sheets sit after the guide and editor, before the prompts",
        MainSheetRules.active(
            showTierGuide: false, showEventEditor: false, showPurposePrompt: true, showUnsubscribe: true) == .unsubscribe
            && MainSheetRules.active(
                showTierGuide: true, showEventEditor: false, showPurposePrompt: false, showBlockSender: true) == .tierGuide
            && MainSheetRules.active(
                showTierGuide: false, showEventEditor: false, showPurposePrompt: false,
                showUnsubscribe: true, showBlockSender: true) == .unsubscribe
            && MainSheetRules.blocksSurface(
                showTierGuide: false, showEventEditor: false, showPurposePrompt: false, showBlockSender: true)))
    return results
}

@MainActor
private func mailCleanupUnsubscribeChecks() async -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    typealias S = MailCleanupScenarios
    typealias Stub = MailCleanupStubProtocol
    let listed = S.detail(labels: ["INBOX"], unsubscribe: "mailto")  // wire-value
    let mailtoDone = S.unsubscribed(method: "mailto", done: true, url: nil)  // wire-value
    guard let item = S.item() else { return [("clean-up fixture decodes", false)] }

    let off = S.model(flags: ClientFlags(mailCleanup: true), emailJSON: listed)
    await off.cleanUp(item, .unsubscribe)
    off.openUnsubscribe(emailID: "e1")
    off.openBlockSender(emailID: "e1")
    await S.settle()
    check("without their flags neither sheet opens nor asks the server",
          off.mailCleanup.unsubscribe == nil && off.mailCleanup.block == nil
              && Stub.calls.allSatisfy { $0.method == "GET" })

    let model = S.model(
        [S.unsubscribePreview: .init(body: S.mailtoPreview), S.unsubscribe: .init(body: mailtoDone)], emailJSON: listed)
    await model.cleanUp(item, .unsubscribe)
    check("Unsubscribe… opens the sheet before anything is sent",
          model.mailCleanup.unsubscribe?.phase == .loading && Stub.calls(S.unsubscribe).isEmpty)
    await S.settle()
    check("the preview asks with the web's body and fills the sheet",
          S.sent(S.unsubscribePreview, #"{"emailId":"e1"}"#) && model.mailCleanup.unsubscribe?.preview?.archivable == 4)
    check("the Also block box follows the web's raw flags: unsubscribe and sender block, spam not needed",
          model.mailCleanup.unsubscribe?.blockOffered(model.mailCleanupFlags) == true
              && model.mailCleanup.unsubscribe?.blockOffered(MailCleanupFlags(S.noSpam)) == true
              && model.mailCleanup.unsubscribe?.blockOffered(
                  MailCleanupFlags(ClientFlags(mailCleanup: true, mailSpamActions: true, unsubscribeActions: true))) == false)
    model.mailCleanup.unsubscribe?.alsoBlock = true
    await model.confirmUnsubscribe()
    check("Confirm sends the web's body: archive, the recipient shown, also block",
          S.sent(S.unsubscribe,
                 #"{"emailId":"e1","alsoArchive":true,"confirmedRecipient":"unsub@list.example","alsoBlock":true}"#))
    check("the sheet closes on success, a notice says what happened, no page opens",
          model.mailCleanup.unsubscribe == nil && model.mailCleanup.notice != nil && S.opened.isEmpty)

    let noBlock = S.model(
        [S.unsubscribePreview: .init(body: S.mailtoPreview), S.unsubscribe: .init(body: mailtoDone)],
        flags: ClientFlags(mailCleanup: true, unsubscribeActions: true), emailJSON: listed)
    noBlock.openUnsubscribe(emailID: "e1")
    await S.settle()
    noBlock.mailCleanup.unsubscribe?.alsoBlock = true
    noBlock.mailCleanup.unsubscribe?.alsoArchive = false
    await noBlock.confirmUnsubscribe()
    check("without sender block, alsoBlock is never sent even if ticked",
          S.sent(S.unsubscribe, #"{"emailId":"e1","alsoArchive":false,"confirmedRecipient":"unsub@list.example"}"#))

    let pages = [("https://list.example/u?id=1", true), ("javascript:alert(1)", false), ("file:///etc/hosts", false)]
    for (url, opens) in pages {
        let link = S.model(
            [S.unsubscribePreview: .init(body: S.linkPreview),
             S.unsubscribe: .init(body: S.unsubscribed(method: "link", done: false, url: url))],  // wire-value
            emailJSON: listed)
        link.openUnsubscribe(emailID: "e1")
        await S.settle()
        await link.confirmUnsubscribe()
        check("a list's own page opens only over http(s): \(url.prefix(10))",
              S.opened.map(\.absoluteString) == (opens ? [url] : []))
        if opens {
            check("a link list archives nothing here and sends no recipient",
                  S.sent(S.unsubscribe, #"{"emailId":"e1","alsoArchive":false,"confirmedRecipient":null}"#))
        }
    }

    let refused = S.model(
        [S.unsubscribePreview: .init(body: S.mailtoPreview), S.unsubscribe: S.refusal(409, "RECIPIENT_CHANGED")],
        emailJSON: listed)
    refused.openUnsubscribe(emailID: "e1")
    await S.settle()
    await refused.confirmUnsubscribe()
    check("a refused unsubscribe keeps the sheet open with the reason",
          refused.mailCleanup.unsubscribe?.runError == L("senderUnsubscribe.error.recipientChanged")
              && refused.mailCleanup.unsubscribe?.running == false)
    refused.mailCleanup.unsubscribe?.running = true
    refused.closeUnsubscribe()
    check("the sheet does not close while its request runs", refused.mailCleanup.unsubscribe != nil)

    let free = S.model(
        [S.unsubscribePreview: .init(status: 403, body: #"{"success":false,"error":"x","code":"ENTITLEMENT_REQUIRED"}"#)],
        emailJSON: listed)
    free.openUnsubscribe(emailID: "e1")
    await S.settle()
    check("a plan refusal in a sheet says it needs Pro",
          free.mailCleanup.unsubscribe?.phase == .failed(L("error.needsPro")))
    return results
}

@MainActor
private func mailCleanupBlockChecks() async -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    typealias S = MailCleanupScenarios
    guard let item = S.item() else { return [("clean-up fixture decodes", false)] }

    let block = S.model([S.blockPreview: .init(body: S.blockPreviewBoth), S.blocks: .init(body: S.blockCreated)])
    await block.cleanUp(item, .blockSender)
    await S.settle()
    check("Block sender… previews both choices with their counts",
          S.sent(S.blockPreview, #"{"emailId":"e1"}"#)
              && block.mailCleanup.block?.preview?.sender.count == 12
              && block.mailCleanup.block?.preview?.domain?.count == 40)
    await block.confirmBlock()
    check("the Block button sends the web's defaults and closes",
          S.sent(S.blocks, #"{"scope":"SENDER","emailId":"e1","mode":"SPAM","applyToExisting":true}"#)
              && block.mailCleanup.block == nil && block.mailCleanup.notice != nil)

    let domain = S.model([S.blockPreview: .init(body: S.blockPreviewBoth), S.blocks: .init(body: S.blockCreated)])
    domain.openBlockSender(emailID: "e1")
    await S.settle()
    domain.mailCleanup.block?.scope = "DOMAIN"  // wire-value
    domain.mailCleanup.block?.mode = "TRASH"  // wire-value
    domain.mailCleanup.block?.applyToExisting = false
    await domain.confirmBlock()
    check("the other choices are sent as picked",
          S.sent(S.blocks, #"{"scope":"DOMAIN","emailId":"e1","mode":"TRASH","applyToExisting":false}"#))

    let personal = S.model([S.blockPreview: .init(body: S.blockPreviewNoDomain), S.blocks: .init(body: S.blockCreated)])
    personal.openBlockSender(emailID: "e1")
    await S.settle()
    personal.mailCleanup.block?.scope = "DOMAIN"  // wire-value
    await personal.confirmBlock()
    check("a domain the server did not offer is never sent",
          S.sent(S.blocks, #"{"scope":"SENDER","emailId":"e1","mode":"SPAM","applyToExisting":true}"#))
    return results
}

// MARK: Wiring

private func mailCleanupWiringChecks(sourceDir: URL) -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    let files = swiftSources(under: sourceDir)
    func text(_ name: String) -> String {
        files.first { $0.lastPathComponent == name }
            .flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""
    }
    let app = files.filter { !$0.lastPathComponent.hasPrefix("SelfCheck") }
        .compactMap { try? String(contentsOf: $0, encoding: .utf8) }

    check("the reader's Done, the row's Done, e and the Message menu all go through done(_:)",
          text("WindowRouter.swift").contains("model.done(item)")
              && text("KlornApp.swift").contains("await model.done(item)")
              && text("WindowRouter.swift").contains("model.cleanUp(item, entry)")
              && text("KlornApp.swift").contains("case .cleanUp(let entry)"))
    check("⌘Z is the main window's own undo manager",
          text("MainWindow.swift").contains("mailCleanup.undoRegistrar.manager = window.undoManager")
              && !text("AppCommands.swift").contains("replacing: .undoRedo"))
    check("⌘⌫ is no menu key equivalent anywhere",
          app.allSatisfy { !$0.contains("keyboardShortcut(.delete") && !$0.contains("KeyboardShortcut(.delete") })
    check("⇧⌘J is declared once",
          app.map { $0.components(separatedBy: #"KeyboardShortcut("j", modifiers: [.command, .shift])"#).count - 1 }
              .reduce(0, +) == 1)
    check("the notice sits under the action-error banner",
          text("MainShell.swift").contains("MailCleanupNoticeBanner"))
    check("the list rows carry the context menu",
          text("FullList.swift").contains("cleanupMenu(item)"))
    check("sign-out and a new session reset clean-up state",
          text("AppModel.swift").contains("mailCleanup.reset()")
              && text("AppModel.swift").contains("clientFlags.withoutMailCleanup()"))
    return results
}
