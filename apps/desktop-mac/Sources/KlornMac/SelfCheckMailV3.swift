import Foundation

// Self-check for Mail v3 on the Mac (mail.md M1–M6, MAIL_V3), run by
// `KlornMac --self-check`: the pure rules in `MailV3Rules`, the store's undo
// bookkeeping, the wire shapes, and source pins that keep every v3 path
// behind the flag and every send explicit.

@MainActor
func mailV3SelfChecks(sourceDir: URL) -> [(String, Bool)] {
    print("Mail v3 (M1–M6, MAIL_V3):")
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    func text(_ relativePath: String) -> String {
        (try? String(contentsOf: sourceDir.appendingPathComponent(relativePath), encoding: .utf8)) ?? ""
    }
    typealias R = MailV3Rules

    // MARK: Flag

    func flags(_ json: String) -> ClientFlags? { try? JSONDecoder().decode(ClientFlags.self, from: Data(json.utf8)) }
    check("flag: off by default; the server's mailV3 turns it on; the local override wins both ways",
          !R.isOn(flags: ClientFlags(), override: nil)
              && R.isOn(flags: ClientFlags(mailV3: true), override: nil)
              && !R.isOn(flags: ClientFlags(mailV3: true), override: false)
              && R.isOn(flags: ClientFlags(), override: true))
    check("flag: mailV3 decodes from /me tolerantly and survives the account reset",
          flags(#"{"mailV3":true}"#)?.mailV3 == true && flags(#"{"mailV3":"yes"}"#)?.mailV3 == false
              && flags(#"{}"#)?.mailV3 == false
              && ClientFlags(mailCleanup: true, mailV3: true).withoutMailCleanup() == ClientFlags(mailV3: true))

    // MARK: M1 density and account chip

    check("density: compact by default (36pt one line), Default is 52pt, junk is compact",
          R.density(stored: nil) == .compact && R.density(stored: "standard") == .standard
              && R.density(stored: "huge") == .compact
              && R.rowHeight(.compact) == 36 && R.rowHeight(.standard) == 52)
    let primary = InboxOption(
        id: nil, email: "dana.lee@gmail.example", kind: "primary", needsReconnect: false,
        provider: "GOOGLE", purpose: nil)
    let naver = InboxOption(
        id: "li-1", email: "dana@naver.example", kind: "linked", needsReconnect: true,
        provider: "NAVER", purpose: nil)
    var named = InboxOption(
        id: "li-2", email: "ops@corp.example", kind: "linked", needsReconnect: false,
        provider: "GOOGLE", purpose: nil)
    named.label = "  work account  "
    let inboxes = [primary, naver, named]
    check("account name: the label, else the Gmail local part, else the provider's name",
          R.accountName(named) == "work account" && R.accountName(primary) == "dana.lee"
              && R.accountName(naver) == sourceName(provider: "NAVER"))
    check("monogram: initials of two words, else the first two letters, upper-cased",
          R.monogram("work account") == "WA" && R.monogram("dana.lee") == "DL" && R.monogram("ops") == "OP")
    let chip = R.accountChip(accountId: "li-2", address: nil, inboxes: inboxes)
    check("[Acct] chip: hidden with one account; label clipped to 10; reconnect flagged",
          R.accountChip(accountId: nil, address: nil, inboxes: [primary]) == nil
              && chip?.label == "work acco…" && chip?.label.count == 10 && chip?.monogram == "WA"
              && R.accountChip(accountId: "li-1", address: nil, inboxes: inboxes)?.needsReconnect == true
              && R.accountChip(accountId: nil, address: nil, inboxes: inboxes)?.label == "dana.lee")
    check("[Acct] chip: an account the list no longer has falls back to the address's local part",
          R.accountChip(accountId: "gone", address: "x@y.example", inboxes: inboxes)?.label == "x"
              && R.accountChip(accountId: "gone", address: nil, inboxes: inboxes) == nil)

    // MARK: M2 entry lane and switcher

    let counts: [Tier: Int] = [.push: 0, .meeting: 2, .queue: 5, .info: 9, .silent: 40]
    check("entry lane: the first non-empty lane, PUSH first, never SILENT, else QUEUE",
          R.firstNonEmptyLane { counts[$0] ?? 0 } == .meeting
              && R.firstNonEmptyLane { $0 == .push ? 1 : 0 } == .push
              && R.firstNonEmptyLane { $0 == .silent ? 3 : 0 } == .queue)
    check("entry lane: only a plain arrival is redirected; a deep link or a selection keeps its place",
          R.redirectsEntry(mode: NavRules.defaultMailMode, hasSelection: false)
              && R.redirectsEntry(mode: .inbox, hasSelection: false)
              && !R.redirectsEntry(mode: .tier(.info), hasSelection: false)
              && !R.redirectsEntry(mode: NavRules.defaultMailMode, hasSelection: true))
    check("switcher: [ ] cycle PUSH…INFO, All and wrap; nothing lit starts at an end",
          R.cycled(from: .all, step: 1) == .push && R.cycled(from: .push, step: -1) == .all
              && R.cycled(from: .meeting, step: 1) == .queue
              && R.cycled(from: nil, step: 1) == .push && R.cycled(from: nil, step: -1) == .all)
    check("empty lane: Next is the following lane that holds mail, wrapping; nil when all are clear",
          R.nextLane(after: .meeting) { counts[$0] ?? 0 } == .queue
              && R.nextLane(after: .info) { counts[$0] ?? 0 } == .meeting
              && R.nextLane(after: .queue) { _ in 0 } == nil)
    check("move keys: 1–5 are PUSH, MEETING, QUEUE, INFO, SILENT; others are nothing",
          R.lane(forDigit: 1) == .push && R.lane(forDigit: 5) == .silent
              && R.lane(forDigit: 0) == nil && R.lane(forDigit: 6) == nil)
    func item(_ id: String, tier: String, unread: Bool?) -> FirewallItem? {
        let read = unread.map { ",\"unread\":\($0)" } ?? ""
        let json = """
            {"id":"\(id)","source":"EMAIL","sourceId":"m-\(id)","type":"EMAIL","title":"t",
             "tier":"\(tier)","tierReason":null,"priority":1,"surfacedAt":"2026-12-01T00:00:00.000Z",
             "email":{"emailDbId":"e-\(id)"\(read)}}
            """
        return try? JSONDecoder().decode(FirewallItem.self, from: Data(json.utf8))
    }
    let rows = [item("a", tier: "PUSH", unread: true), item("b", tier: "PUSH", unread: false),
                item("c", tier: "PUSH", unread: nil), item("d", tier: "PUSH", unread: true)].compactMap { $0 }
    check("lane counts: unread is what the rows claim minus mail opened here; total is every row",
          rows.count == 4 && R.laneCount(rows, opened: ["e-d"]) == R.LaneCount(unread: 1, total: 4))

    // MARK: M4 undo send and From

    let held = Data(#"{"held":true,"outboxId":"ob_1","sendAt":"2026-12-16T00:00:10Z","delaySeconds":10}"#.utf8)
    let parsed = R.heldSend(status: 202, body: held)
    check("held send: read from a 202 only, with a path-safe outbox id",
          parsed?.outboxId == "ob_1" && R.heldSend(status: 200, body: held) == nil
              && R.heldSend(status: 202, body: Data(#"{"held":false,"outboxId":"ob_1"}"#.utf8)) == nil
              && R.heldSend(status: 202, body: Data(#"{"held":true,"outboxId":"../x"}"#.utf8)) == nil
              && R.heldSend(status: 202, body: Data("nope".utf8)) == nil)
    let now = Date(timeIntervalSince1970: 1_000)
    let longHold = R.HeldSend(held: true, outboxId: "x", sendAt: nil, delaySeconds: 600)
    let noDelay = R.HeldSend(held: true, outboxId: "x", sendAt: nil, delaySeconds: nil)
    check("undo window: the server's delay from now, 10 s by default, never past 30 s",
          parsed.map { R.undoDeadline($0, receivedAt: now) } == now.addingTimeInterval(10)
              && R.undoDeadline(noDelay, receivedAt: now) == now.addingTimeInterval(10)
              && R.undoDeadline(longHold, receivedAt: now) == now.addingTimeInterval(30)
              && R.secondsLeft(until: now.addingTimeInterval(9.2), now: now) == 10
              && R.secondsLeft(until: now, now: now.addingTimeInterval(3)) == 0)
    check("cancel: 2xx stops it, 409 is too late, 404 is gone, else a failure; ids are checked",
          R.cancelOutcome(status: 200) == .cancelled && R.cancelOutcome(status: 409) == .tooLate
              && R.cancelOutcome(status: 404) == .gone && R.cancelOutcome(status: 500) == .failed
              && R.cancelPath("ob_1") == "/api/email/outbox/ob_1/cancel" && R.cancelPath("a/b") == nil)
    let options = R.fromOptions(inboxes)
    check("From: every account by name; one that needs reconnecting is listed but not selectable",
          options.map(\.value) == ["primary", "li-1", "li-2"]
              && options.first { $0.value == "li-1" }?.enabled == false
              && options.first { $0.value == "li-1" }?.reason != nil
              && options.first { $0.value == "li-2" }?.title == "work account")
    check("From default: the list's account, else the last used, else the primary; never a dead one",
          R.defaultFrom(options: options, facet: "li-2", lastUsed: nil) == "li-2"
              && R.defaultFrom(options: options, facet: "all", lastUsed: "li-2") == "li-2"
              && R.defaultFrom(options: options, facet: "li-1", lastUsed: "li-1") == "primary"
              && R.defaultFrom(options: [], facet: "all", lastUsed: nil) == "primary")
    var noGoogle = primary
    noGoogle.canSend = false
    let withoutGoogle = R.fromOptions([noGoogle, named])
    check("From: an account mail cannot leave from is not offered and never the default",
          withoutGoogle.map(\.value) == ["li-2"]
              && R.defaultFrom(options: withoutGoogle, facet: "all", lastUsed: "primary") == "li-2")
    check("From on the wire: the primary sends no account id, a linked account its own",
          R.wireAccount("primary") == nil && R.wireAccount("") == nil && R.wireAccount("li-2") == "li-2")

    let store = MailV3Store(api: APIClient(token: { nil }))
    let pending = PendingUndo(
        outboxId: "ob_1", deadline: Date().addingTimeInterval(10),
        kind: .compose(ComposeSnapshot(to: "a@b.example", subject: "s", body: "b")), session: 0)
    store.beginUndo(pending)
    let shown = store.pendingUndo == pending
    let taken = store.takePendingUndo()
    check("undo: the toast holds the latest held send, and Undo takes it once",
          shown && taken == pending && store.pendingUndo == nil && store.takePendingUndo() == nil)
    store.suggestions["e1"] = .loading
    store.searchResults = []
    store.reset()
    check("a new account starts with none of the last one's suggestions, search or undo",
          store.suggestions.isEmpty && store.searchResults == nil && store.pendingUndo == nil)
    check("a compose snapshot with only whitespace is empty (closing asks nothing)",
          ComposeSnapshot(to: " ", subject: "\n", body: "").isEmpty
              && !ComposeSnapshot(to: "", subject: "", body: "x").isEmpty)

    // MARK: Search (A4)

    check("search tokens keep quoted phrases whole",
          R.tokens(#"from:anna "quarterly plan" -draft"#) == ["from:anna", "\"quarterly plan\"", "-draft"]
              && R.tokens("  ").isEmpty)
    let q = "from:anna budget"
    check("chips edit the query both ways: on adds the operator, off removes only it",
          R.toggling(R.unreadToken, in: q) == "from:anna budget is:unread"
              && R.toggling(R.unreadToken, in: "is:UNREAD budget") == "budget"
              && R.has(R.attachmentToken, in: "has:attachment x") && !R.has(R.attachmentToken, in: q))
    check("lane and account chips replace their operator, and clear it",
          R.setting("lane", to: "push", in: "lane:info x") == "x lane:push"
              && R.setting("lane", to: nil, in: "lane:info x") == "x"
              && R.value(of: "lane", in: "x lane:push") == "push" && R.value(of: "lane", in: "x") == nil
              && R.setting("account", to: "two words", in: "") == "account:\"two words\""
              && R.accountOperator(primary) == "primary" && R.accountOperator(named) == "ops@corp.example")
    check("the search asks with q alone (the server refuses q beside tier, search or threads)",
          R.searchPath(query: " from:anna is:unread ") == "/api/email?q=from%3Aanna%20is%3Aunread"
              && !R.searchPath(query: "x").contains("&"))
    let wire = try? JSONDecoder().decode(MailV3SearchResponse.self, from: Data(
        #"{"emails":[{"id":"s1","from":"a","subject":"b","snippet":null,"date":null,"isRead":false,"linkedInboxAccountId":null}],"total":7,"searchIgnored":["foo:bar"]}"#.utf8))
    let older = try? JSONDecoder().decode(MailV3SearchResponse.self, from: Data(#"{"emails":[]}"#.utf8))
    check("the q answer decodes, and an older shape without searchIgnored still does",
          wire?.emails.count == 1 && wire?.total == 7 && wire?.searchIgnored == ["foo:bar"]
              && older?.total == 0 && older?.searchIgnored == [])
    let suggested = try? JSONDecoder().decode(SuggestedRepliesWire.self, from: Data(
        #"{"emailId":"e1","replies":[{"tone":"accept","text":"thursday works."}],"cached":false}"#.utf8))
    check("suggested replies decode from the A8 shape", suggested?.replies.first?.text == "thursday works.")

    // MARK: M6 drag and M5 keys

    check("drag: a row travels as klorn-item:<id>; anything else is refused",
          R.droppedItemId(R.dragPayload(itemId: "i_1")) == "i_1"
              && R.droppedItemId("i_1") == nil && R.droppedItemId("klorn-item:../x") == nil
              && R.dropMoves(from: .queue, to: .push) && !R.dropMoves(from: .push, to: .push))
    check("list keys: [ ] lanes, 1–5 move, h Later, z Undo; never with a modifier",
          R.key(characters: "[", hasModifiers: false) == .previousLane
              && R.key(characters: "]", hasModifiers: false) == .nextLane
              && R.key(characters: "3", hasModifiers: false) == .moveToLane(.queue)
              && R.key(characters: "h", hasModifiers: false) == .later
              && R.key(characters: "z", hasModifiers: false) == .undo
              && R.key(characters: "z", hasModifiers: true) == nil
              && R.key(characters: "9", hasModifiers: false) == nil
              && R.key(characters: "e", hasModifiers: false) == nil)

    // MARK: Source pins: behind the flag, sends explicit

    let section = text("Mail/MailSection.swift")
    let list = text("Mail/FullList.swift")
    let row = text("Mail/WindowMailRow.swift")
    let reader = text("Mail/ReadingPane.swift")
    let brief = text("Mail/ReaderBrief.swift")
    let window = text("Mail/ComposeWindow.swift")
    let network = text("Mail/AppModel+MailV3.swift")
    check("every v3 surface is reached only through model.mailV3On",
          section.contains("} else if model.mailV3On {\n            v3Body")
              && list.contains("if model.mailV3On {\n                    MailV3SearchPanel(query: $query)")
              && row.contains("let density: MailV3Rules.Density? = v3 ? model.mailV3.density : nil")
              && row.contains("MailV3DragSource(enabled: v3,")
              && reader.contains("if model.mailV3On {\n                    // Mail v3: the Brief")
              && window.contains("if model.mailV3On, model.phase == .signedIn, model.showCompose {"))
    check("a suggested reply only fills the composer: the Brief sends nothing",
          brief.contains("onUse(reply.text)") && !brief.contains("replyV3(") && !brief.contains("sendComposeV3(")
              && !brief.contains("api."))
    check("send threads the From account to /api/email/send and the reply keeps its route",
          network.contains("exchange(\"/api/email/send\", method: \"POST\"")
              && network.contains("linkedInboxAccountId: MailV3Rules.wireAccount(draft.from)")
              && network.contains("\"/api/email/\\(emailDbId)/reply\", method: \"POST\""))
    check("done advances to the next mail from the row, the reader, e and the menus",
          network.contains("func doneV3(_ item: FirewallItem)")
              && text("Mail/MailV3Row.swift").contains("model.doneV3(item)")
              && reader.contains("onDone: model.mailV3On ? { model.doneV3(item) } : nil")
              && list.contains("model.doneV3(item)")
              && text("Mail/MailCommands.swift").contains("model.doneV3(item)"))
    let commands = text("Mail/MailCommands.swift")
    check("the shell's menus reach Mail v3 through MailMenuActions, republished as undo opens and closes",
          text("Mail/MailSection.swift").contains(
              ".mailMenuActions(MailCommands(model: model).menuActions, id: model.mailV3.pendingUndo?.outboxId)")
              && commands.contains("moveToLane: { tier in MailCommands(model: model).moveToLane(tier) }")
              && commands.contains("undoSend: { MailCommands(model: model).undoSend() }")
              && commands.contains("canUndoSend: canUndoSend)")
              && !commands.contains("FocusedValueKey") && !commands.contains(".keyboardShortcut("))

    // MARK: Strings

    let mailFiles = swiftSources(under: sourceDir.appendingPathComponent("Mail"))
        .compactMap { try? String(contentsOf: $0, encoding: .utf8) }
    var keys = Set<String>()
    for source in mailFiles {
        var rest = Substring(source)
        while let start = rest.range(of: "\"mail.v3.") {
            let tail = rest[start.lowerBound...].dropFirst()
            guard let end = tail.firstIndex(of: "\"") else { break }
            keys.insert(String(tail[..<end]))
            rest = tail[end...].dropFirst()
        }
    }
    let missing = keys.filter { key in L10n.shipped.contains { L10n.value(key, language: $0) == nil } }
    check("every mail.v3 string the Mail files use exists in en, ko and zh (\(keys.count) keys)",
          keys.count >= 30 && missing.isEmpty)
    if !missing.isEmpty { print("    missing: \(missing.sorted())") }
    return results
}
