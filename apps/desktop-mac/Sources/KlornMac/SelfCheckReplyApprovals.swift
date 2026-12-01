import Foundation

// Self-check for "Who Klorn may answer for you" (epic #1844, PR3), run by
// `KlornMac --self-check`.
//
// The Mac shows the server's answer (GET /api/autonomy/contacts) and changes
// nothing: approving and removing stay on the web. These checks pin that an
// answer the app cannot read is an error and never an empty list, that
// nothing is said about auto mode while the mode is unknown, that one
// account's answer never shows under another, and that the section writes
// nothing. Pure, stubbed network and source scans: no window, no browser.

@MainActor
func replyApprovalsSelfChecks(sourceDir: URL) async -> [(String, Bool)] {
    var results = replyApprovalsParseChecks()
    results += replyApprovalsRuleChecks()
    results += replyApprovalsTextChecks()
    results += await replyApprovalsStoreChecks()
    results += replyApprovalsWiringChecks(sourceDir: sourceDir)
    return results
}

private let grantJSON = #"""
    {"id":"g1","inbox":"primary","inboxAddress":"me@x.example","address":"pat@y.example",
     "grantedAt":"2026-12-01T07:30:00.000Z","grantedVia":"SETTINGS","expiresAt":null,"inEffect":true}
    """#

private func answerJSON(
    grants: String = "[\(grantJSON)]",
    inboxes: String = #"[{"inbox":"primary","address":"me@x.example","status":"ready"}]"#,
    autoSend: String = #""on""#
) -> String {
    #"{"grants":\#(grants),"suggestions":[],"inboxes":\#(inboxes),"autoSend":\#(autoSend)}"#
}

private func parse(_ json: String) -> ReplyApprovals? {
    try? JSONDecoder().decode(ReplyApprovals.self, from: Data(json.utf8))
}

private func grant(
    inbox: String = "primary", inboxAddress: String = "me@x.example", inEffect: Bool,
    expiresAt: Date? = nil
) -> ReplyApprovals.Grant {
    .init(
        id: "g", inbox: inbox, inboxAddress: inboxAddress, address: "pat@y.example",
        grantedAt: Date(timeIntervalSince1970: 0), expiresAt: expiresAt, inEffect: inEffect)
}

private func replyApprovalsParseChecks() -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    func withGrant(_ from: String, _ to: String) -> ReplyApprovals? {
        guard grantJSON.contains(from) else { return parse(answerJSON()) }  // a stale edit must fail the check
        return parse(answerJSON(grants: "[\(grantJSON.replacingOccurrences(of: from, with: to))]"))
    }

    let read = parse(answerJSON())
    check("the server's answer is read as it is",
          read?.grants.count == 1 && read?.grants.first?.address == "pat@y.example"
              && read?.grants.first?.inboxAddress == "me@x.example"
              && read?.grants.first?.inEffect == true && read?.grants.first?.expiresAt == nil
              && read?.grants.first?.grantedAt == ISO8601DateFormatter().date(from: "2026-12-01T07:30:00Z")
              && read?.inboxes == [.init(inbox: "primary", address: "me@x.example", status: .ready)]
              && read?.autoSend == .on)
    check("an approval with an end date keeps it",
          withGrant(#""expiresAt":null"#, #""expiresAt":"2027-01-01T00:00:00.000Z""#)?
              .grants.first?.expiresAt == ISO8601DateFormatter().date(from: "2027-01-01T00:00:00Z"))
    check("an inbox whose address is not known yet is readable",
          parse(answerJSON(inboxes: #"[{"inbox":"primary","address":null,"status":"pending"}]"#))?
              .inboxes.first?.address == nil
              && parse(answerJSON(inboxes: #"[{"inbox":"primary","address":null,"status":"pending"}]"#)) != nil)
    check("nobody allowed is an empty list", parse(answerJSON(grants: "[]"))?.grants.isEmpty == true)

    // Anything unreadable refuses the whole answer: a shorter list would
    // claim that someone Klorn may answer is not allowed.
    check("an empty answer is unreadable, never an empty list", parse("{}") == nil)
    check("a missing list is unreadable",
          parse(#"{"inboxes":[],"autoSend":"on"}"#) == nil && parse(#"{"grants":[],"autoSend":"on"}"#) == nil)
    check("one unreadable approval refuses the whole answer",
          parse(answerJSON(grants: "[\(grantJSON),{}]")) == nil
              && parse(answerJSON(grants: "[\(grantJSON),null]")) == nil)
    check("an approval without a readable field is unreadable",
          withGrant(#""address":"pat@y.example""#, #""address":"""#) == nil
              && withGrant(#""inboxAddress":"me@x.example""#, #""inboxAddress":null"#) == nil
              && withGrant(#""grantedAt":"2026-12-01T07:30:00.000Z""#, #""grantedAt":"soon""#) == nil)
    check("inEffect is the server's word: missing or not a boolean is unreadable",
          withGrant(#","inEffect":true"#, "") == nil && withGrant(#""inEffect":true"#, #""inEffect":"yes""#) == nil)
    check("a missing or unreadable end date is unreadable, never \"no end\"",
          withGrant(#""expiresAt":null,"#, "") == nil
              && withGrant(#""expiresAt":null"#, #""expiresAt":"soon""#) == nil)
    check("an inbox status or sending status this app does not know is unreadable",
          parse(answerJSON(inboxes: #"[{"inbox":"primary","address":null,"status":"new"}]"#)) == nil
              && parse(answerJSON(autoSend: #""new""#)) == nil && parse(answerJSON(autoSend: "null")) == nil)
    return results
}

private func replyApprovalsRuleChecks() -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    typealias Rules = ReplyApprovalsRules
    typealias Inbox = ReplyApprovals.Inbox

    let ready = Inbox(inbox: "primary", address: "me@x.example", status: .ready)
    let broken = Inbox(inbox: "primary", address: "me@x.example", status: .reconnect)
    let unknown = Inbox(inbox: "primary", address: nil, status: .pending)
    let another = Inbox(inbox: "primary", address: "other@x.example", status: .ready)
    check("an approval in effect has nothing to explain",
          Rules.inactiveReason(grant(inEffect: true), inboxes: []) == nil
              && Rules.inactiveReason(grant(inEffect: true), inboxes: [ready]) == nil)
    check("the same account that can't be used now may come back",
          Rules.inactiveReason(grant(inEffect: false), inboxes: [broken]) == .unavailable
              && Rules.inactiveReason(grant(inEffect: false), inboxes: [unknown]) == .unavailable)
    check("another account, or none, needs a new approval",
          Rules.inactiveReason(grant(inEffect: false), inboxes: [another]) == .changed
              && Rules.inactiveReason(grant(inEffect: false), inboxes: []) == .changed
              && Rules.inactiveReason(grant(inbox: "gone", inEffect: false), inboxes: [ready]) == .changed)

    func notice(
        _ autoSend: ReplyApprovals.AutoSend, _ mode: AttentionMode?, active: Bool = true
    ) -> Rules.Notice? {
        Rules.notice(
            .init(grants: [grant(inEffect: active)], inboxes: [], autoSend: autoSend), mode: mode)
    }
    check("the plan and the organization stop sending in every mode, known or not",
          [AttentionMode.basic, .auto, nil].allSatisfy { notice(.plan, $0) == .plan && notice(.org, $0) == .org })
    check("auto mode paused for everyone is said in auto mode only",
          notice(.paused, .auto) == .paused && notice(.paused, .basic) == nil)
    check("auto mode with nobody in effect says it sends nothing",
          notice(.on, .auto, active: false) == .nobody && notice(.on, .basic, active: false) == nil
              && Rules.notice(.init(grants: [], inboxes: [], autoSend: .on), mode: .auto) == .nobody)
    check("sending, with someone in effect, needs no notice", notice(.on, .auto) == nil)
    check("nothing is said about auto mode while the mode is unknown",
          notice(.paused, nil) == nil && notice(.on, nil, active: false) == nil)
    check("the mode is known once it was read, and not while a change is being saved",
          Rules.knownMode(.auto, loaded: true, saving: false) == .auto
              && Rules.knownMode(.auto, loaded: false, saving: false) == nil
              && Rules.knownMode(.auto, loaded: true, saving: true) == nil)
    return results
}

private func replyApprovalsTextChecks() -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    typealias Rules = ReplyApprovalsRules

    let english = Locale(identifier: "en")
    let late = ISO8601DateFormatter().date(from: "2026-12-31T20:00:00Z") ?? .distantPast
    let seoul = TimeZone(identifier: "Asia/Seoul") ?? .gmt
    let label = Rules.dayLabel(late, locale: english, timeZone: seoul)
    check("a date shows its year, in the display time zone",
          label.contains("2027") && label.contains("Jan") && !label.contains("2026"))

    let line = Rules.detail(grant(inEffect: true), locale: english, timeZone: seoul)
    let ending = Rules.detail(grant(inEffect: true, expiresAt: late), locale: english, timeZone: seoul)
    check("an approval names its inbox and date, and its end only when it has one",
          line.contains("me@x.example") && line.contains("1970") && !line.contains("2027")
              && ending.hasPrefix(line) && ending.contains(label))

    // Per language, not through L(): the harness runs in one language only.
    let keys = [
        "approvals.section", "approvals.detail", "approvals.rules", "approvals.empty", "approvals.grant",
        "approvals.until", "approvals.inactive.unavailable", "approvals.inactive.changed",
        "approvals.notice.plan", "approvals.notice.org", "approvals.notice.paused",
        "approvals.notice.nobody", "approvals.error", "approvals.error.detail", "approvals.retry",
        "approvals.loading", "approvals.allowed", "approvals.checking", "approvals.manage", "approvals.manage.a11yHint",
    ]
    let missing = L10n.shipped.flatMap { code in
        keys.filter { L10n.value($0, language: code) == nil }.map { "\(code):\($0)" }
    }
    check("every sentence exists in every shipped language", missing.isEmpty)
    if !missing.isEmpty { print("      missing: \(missing.joined(separator: ", "))") }
    func placeholders(_ key: String, _ code: String) -> [String] {
        (L10n.value(key, language: code) ?? "").matches(of: /%(?:\d+\$)?[@a-zA-Z]/).map { String($0.output) }.sorted()
    }
    check("every language fills the same values",
          placeholders("approvals.grant", "en") == ["%1$@", "%2$@"]
              && L10n.shipped.allSatisfy { code in
                  keys.allSatisfy { placeholders($0, code) == placeholders($0, "en") }
              })
    check("a value that contains % is shown as it is",
          Rules.detail(
              grant(inboxAddress: "100%@x.example", inEffect: true), locale: english, timeZone: seoul
          ).contains("100%@x.example"))
    let people = ["en": "people you allow", "ko": "허락한 사람", "zh": "你允许的人"]
    check("auto mode says it answers only people the user allows, in every language",
          Set(people.keys) == Set(L10n.shipped)
              && people.allSatisfy { L10n.value("mode.auto.detail", language: $0.key)?.contains($0.value) == true })
    return results
}

@MainActor
private func replyApprovalsStoreChecks() async -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    typealias Stub = SessionStubProtocol
    typealias S = SessionScenarios
    let contacts = "GET /api/autonomy/contacts"

    let model = S.model([contacts: .init(body: answerJSON())])
    let store = model.replyApprovals
    check("nothing is claimed before the first answer", store.approvals == nil && !store.failed)
    await store.refresh()
    check("an answer is shown", store.approvals?.grants.count == 1 && !store.failed)
    check("it asks the server once, and only reads",
          Stub.calls(contacts).count == 1 && !Stub.calls.contains { $0.path.hasPrefix("/api/autonomy") && $0.method != "GET" })

    Stub.set(contacts, .init(body: "{}"))
    await store.refresh()
    check("an unreadable answer is an error and drops the old list", store.failed && store.approvals == nil)
    Stub.set(contacts, .init(body: answerJSON(grants: "[]")))
    await store.refresh()
    check("a retry recovers", !store.failed && store.approvals?.grants.isEmpty == true)
    Stub.set(contacts, .init(status: 500))
    await store.refresh()
    check("a failed request is an error, never an empty list", store.failed && store.approvals == nil)

    Stub.set(contacts, .init(body: answerJSON()))
    await store.refresh()
    Stub.set(contacts, .init(cancelled: true))
    await store.refresh()
    check("a request that stopped by itself is a failed check: the old list is not kept as current",
          store.failed && store.approvals == nil && !store.loading)
    Stub.set(contacts, .init(body: answerJSON()))
    await store.refresh()

    let session = store.session
    store.reset()
    check("a reset clears the answer and asks the section to read again",
          store.approvals == nil && !store.failed && !store.loading && store.session != session)

    // An answer in flight across a sign-out belongs to the account that left.
    let leaving = S.model([contacts: .init(body: answerJSON())], hold: [contacts])
    let inFlight = Task { await leaving.replyApprovals.refresh() }
    let parked = await S.waitUntil { Stub.parked(contacts) == 1 }
    leaving.signOut()
    Stub.release(contacts)
    await inFlight.value
    check("an answer that lands after sign-out is dropped",
          parked && leaving.replyApprovals.approvals == nil && !leaving.replyApprovals.failed)

    // Signing in over a live session starts with nothing from the last account.
    let switching = S.model([contacts: .init(body: answerJSON())])
    await switching.replyApprovals.refresh()
    let hadAnswer = switching.replyApprovals.approvals != nil
    let before = switching.replyApprovals.session
    switching.beginSessionForCheck(token: "token-B")
    check("a new sign-in clears the last account's answer and reads again",
          hadAnswer && switching.replyApprovals.approvals == nil
              && switching.replyApprovals.session != before)

    // Closing the section cancels its request. That says nothing about the
    // approvals, so it must not show as an error.
    let closing = S.model([contacts: .init(body: answerJSON())], hold: [contacts])
    let abandoned = Task { await closing.replyApprovals.refresh() }
    let waiting = await S.waitUntil { Stub.parked(contacts) == 1 }
    let wasLoading = closing.replyApprovals.loading
    abandoned.cancel()
    await abandoned.value
    check("a request the section gave up on is not an error",
          waiting && wasLoading && !closing.replyApprovals.failed && !closing.replyApprovals.loading)
    Stub.release(contacts)

    // A slow older request is answered after a newer one: the newer one stands.
    let racing = S.model([contacts: .init(body: answerJSON())], hold: [contacts])
    let older = Task { await racing.replyApprovals.refresh() }
    let olderParked = await S.waitUntil { Stub.parked(contacts) == 1 }
    Stub.stopHolding(contacts)
    await racing.replyApprovals.refresh()
    let newerShown = racing.replyApprovals.approvals?.grants.count == 1
    Stub.set(contacts, .init(body: answerJSON(grants: "[]")))
    Stub.release(contacts)
    await older.value
    check("an older answer never replaces a newer one",
          olderParked && newerShown && racing.replyApprovals.approvals?.grants.count == 1
              && !racing.replyApprovals.loading)
    return results
}

private func replyApprovalsWiringChecks(sourceDir: URL) -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    let files = swiftSources(under: sourceDir)
    func text(_ name: String) -> String {
        files.first { $0.lastPathComponent == name }
            .flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""
    }

    check("the section follows the reply mode and needs a signed-in account",
          SettingsTab.assistant.sections.prefix(2) == [.mode, .approvals]
              && PrefsSection.approvals.requiresSignIn)
    check("the link opens <web base>/settings/assistant",
          ReplyApprovalsPage.url(webBase: "https://app.klorn.ai")?.absoluteString
              == "https://app.klorn.ai/settings/assistant"
              && ReplyApprovalsPage.url()?.absoluteString == Config.webBaseURL + "/settings/assistant")
    let link = text("ReplyApprovalsLink.swift")
    func count(_ needle: String, in source: String) -> Int { source.components(separatedBy: needle).count - 1 }
    check("and nothing else on the web",
          link.contains("\"/settings/assistant\"") && count("Config.webBaseURL", in: link) == 1
              && count("URL(string:", in: link) == 1 && count("NSWorkspace.shared.open(", in: link) == 1
              && !link.contains("queryItems"))

    let section = text("ReplyApprovalsSection.swift")
    check("the section uses the known mode only, and says when its answer is being checked",
          count("attentionMode", in: section) == 1 && section.contains("ReplyApprovalsRules.knownMode(")
              && section.contains("loaded: model.automationLoaded, saving: model.automationSaving")
              && section.contains("loading: store.loading") && section.contains("L(\"approvals.checking\")"))
    check("it reads again for a new account, a reopened window and a return to the app",
          section.contains(".task(id: RefreshKey(session: store.session, visits: visits))")
              && section.contains(".onChange(of: model.settingsWindowOpen)")
              && section.contains("NSApplication.didBecomeActiveNotification")
              && count("visits += 1", in: section) == 2)

    // Consent is given and withdrawn on the web only. These scans catch an
    // accident, not someone set on getting around them; the store also keeps
    // its path private, so no other file can reuse it.
    let callers = files.filter { url in
        !url.lastPathComponent.hasPrefix("SelfCheck")
            && text(url.lastPathComponent).split(separator: "\n").contains { line in
                !line.drop(while: \.isWhitespace).hasPrefix("//") && line.contains("api/autonomy")
            }
    }.map(\.lastPathComponent)
    check("one file calls the approvals API", callers == ["ReplyApprovalsStore.swift"])
    let store = text("ReplyApprovalsStore.swift")
    check("and it only reads: one call, a GET, to a path of its own",
          count("api.", in: store) == 1 && store.contains("api.get(")
              && store.contains("private nonisolated static let path")
              && ["method:", "httpMethod", "URLRequest", "URLSession"].allSatisfy { !store.contains($0) })
    return results
}
