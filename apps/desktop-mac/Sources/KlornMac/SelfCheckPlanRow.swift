import Foundation

// Self-check for the plan row and the plan refusal (launch audit B7,
// 2026-12-08), run by `KlornMac --self-check`.
//
// Two rules. Only a 403 whose body says `"code":"ENTITLEMENT_REQUIRED"` (the
// API's entitlement guards) means "needs Pro": team mode off, an owner-only
// action or a demo account is a refusal no upgrade fixes, and must not show
// the upgrade. And Settings ▸ Accounts names the plan — Free, a Pro trial and
// its days left, Pro, a failed payment — with the one way to change it.
// Pure, stubbed network and source scans only: no window, no browser.

/// Every plan-row and refusal check, as (name, passed).
@MainActor
func planRowSelfChecks(sourceDir: URL) async -> [(String, Bool)] {
    var results = forbiddenParseChecks()
    results += await forbiddenModelChecks()
    results += planRowMappingChecks()
    results += planRowTextChecks()
    results += await planRowModelChecks()
    results += planRowWiringChecks(sourceDir: sourceDir)
    return results
}

@MainActor
private func forbiddenParseChecks() -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    func parse(_ body: String) -> APIError { APIClient.forbiddenError(Data(body.utf8)) }

    check("403 ENTITLEMENT_REQUIRED (requireEntitled) → needs Pro",
          parse(#"{"error":"An active subscription is required to use this feature.","code":"ENTITLEMENT_REQUIRED"}"#)  // wire-value
              == .entitlementRequired)
    check("403 ENTITLEMENT_REQUIRED (second mailbox, app access) → needs Pro",
          parse(#"{"error":"Connecting a second mail account is a Pro feature.","code":"ENTITLEMENT_REQUIRED"}"#)  // wire-value
              == .entitlementRequired
              && parse(#"{"code":"ENTITLEMENT_REQUIRED","error":"An active subscription is required."}"#)  // wire-value
              == .entitlementRequired)
    check("403 with another code (team mode off) → a plain refusal with its message",
          parse(#"{"error":"Team mode is not enabled.","code":"TEAM_REQUIRED"}"#)  // wire-value
              == .http(403, "Team mode is not enabled."))  // wire-value
    check("403 with no code (admin, demo user, another browser) → a plain refusal",
          parse(#"{"error":"Admin access required"}"#) == .http(403, "Admin access required")  // wire-value
              && parse(#"{"error":"This sign-in was started in another browser"}"#)
              == .http(403, "This sign-in was started in another browser"))
    check("403 with an empty, non-JSON or odd body → a plain refusal, never needs Pro",
          parse("") == .http(403, nil) && parse("<html>Forbidden</html>") == .http(403, nil)
              && parse(#"{"code":42}"#) == .http(403, nil) && parse("[]") == .http(403, nil))
    check("the code is matched exactly",
          parse(#"{"code":"entitlement_required"}"#) == .http(403, nil)
              && parse(#"{"code":" ENTITLEMENT_REQUIRED"}"#) == .http(403, nil))
    check("only the plan refusal classifies as needs Pro",
          ActionFailure.classify(APIError.entitlementRequired) == .needsPro
              && ActionFailure.classify(APIError.http(403, "Team mode is not enabled.")) == .failed  // wire-value
              && ActionFailure.classify(APIError.http(403, nil)) == .failed)
    check("a mailbox connect: only the plan refusal is needs Pro",
          ImapConnectFailure.classify(APIError.entitlementRequired) == .needsPro
              && ImapConnectFailure.classify(APIError.http(403, nil)) == .generic
              && ImapConnectFailure.classify(
                  ImapConnectRejection(status: 403, code: "ENTITLEMENT_REQUIRED", message: "x")) == .needsPro
              && ImapConnectFailure.classify(ImapConnectRejection(status: 403, code: nil, message: nil)) == .generic
              && ImapConnectFailure.classify(
                  ImapConnectRejection(status: 403, code: "TEAM_REQUIRED", message: "x")) == .generic)
    check("a plain refusal reads as its reason, never as needs Pro",
          AppModel.describe(APIError.http(403, "Admin access required")) == "Admin access required"  // wire-value
              && AppModel.describe(APIError.http(403, nil)) != L("error.needsPro")
              && AppModel.describe(APIError.entitlementRequired) == L("error.needsPro"))
    check("a refused notification receipt is dropped either way",
          NotificationReceiptRules.verdict(after: APIError.entitlementRequired) == .drop
              && NotificationReceiptRules.verdict(after: APIError.http(403, nil)) == .drop)
    return results
}

/// End to end through the model: the same 403 status, two bodies.
@MainActor
private func forbiddenModelChecks() async -> [(String, Bool)] {
    typealias S = SessionScenarios
    typealias Reply = SessionStubProtocol.Reply
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    let plan = Reply(status: 403, body: #"{"error":"x","code":"ENTITLEMENT_REQUIRED"}"#)
    let other = Reply(status: 403, body: #"{"error":"Demo user"}"#)  // wire-value
    let bare = Reply(status: 403, body: "")

    let summarize = "POST /api/email/e1/summarize"
    let summarizeOther = S.model([summarize: other])
    summarizeOther.seedForPreview(firewallJSON: "", emailJSON: #"{"id":"e1"}"#, selectedItemId: nil)
    await summarizeOther.summarizeOpenedEmail()
    check("a summarize refused for another reason is the retry state, not needs Pro",
          summarizeOther.summarizeFailure == .failed)

    let action = try? JSONDecoder().decode(
        PendingActionsResponse.Action.self, from: Data(#"{"id":"a1","toolName":"send_email"}"#.utf8))
    let approveKey = "POST /api/chat/pending-actions/a1/approve"
    let approvalsOther = S.model([approveKey: bare])
    if let action { approvalsOther.resolvePendingAction(action, approve: true) }
    _ = await S.waitUntil { approvalsOther.pendingActionError != nil }
    check("an approval refused for another reason shows no upgrade",
          action != nil && approvalsOther.pendingActionError != nil
              && approvalsOther.pendingActionError != L("proposals.needsPro")
              && !PlanUpgrade.offersUpgrade(for: approvalsOther.pendingActionError))
    let approvalsPlan = S.model([approveKey: plan])
    if let action { approvalsPlan.resolvePendingAction(action, approve: true) }
    _ = await S.waitUntil { approvalsPlan.pendingActionError != nil }
    check("and the plan's refusal still shows the approvals sentence with the upgrade",
          approvalsPlan.pendingActionError == L("proposals.needsPro")
              && PlanUpgrade.offersUpgrade(for: approvalsPlan.pendingActionError))

    let event = CalendarEventWire(
        id: "ev1",
        title: "t", startTime: "2026-12-08T10:00:00Z", endTime: "2026-12-08T11:00:00Z",
        location: nil, meetingLink: nil, allDay: false)
    let deleteKey = "DELETE /api/calendar/ev1"
    let deleteOther = await S.model([deleteKey: other]).deleteEvent(event)
    let deletePlan = await S.model([deleteKey: plan]).deleteEvent(event)
    check("an event delete: only the plan's refusal is needs Pro",
          deleteOther == .failed && deletePlan == .needsPro)

    let draft = EventDraft(
        title: "t", startTime: "2026-12-08T10:00:00Z", endTime: "2026-12-08T11:00:00Z",
        location: nil, attendees: nil)
    let calendarOther = S.model(["POST /api/calendar": other])
    await calendarOther.createEvent(from: draft, messageId: UUID())
    check("a chat event refused for another reason carries no upgrade",
          calendarOther.chatMessages.last?.text != L("error.needsPro")
              && calendarOther.chatMessages.last?.offersUpgrade == false)

    let sendKey = "POST /api/email/send"
    let composeOther = S.model([sendKey: other])
    let composeOtherError = await composeOther.sendNewEmail(to: "a@b.example", subject: "s", body: "b")
    let composePlan = S.model([sendKey: plan])
    let composePlanError = await composePlan.sendNewEmail(to: "a@b.example", subject: "s", body: "b")
    check("sending: only the plan's refusal is the needs-Pro sentence",
          composeOtherError != nil && composeOtherError != L("compose.needsPro")
              && composePlanError == L("compose.needsPro"))

    let teamsOff = S.model([
        "GET /api/teams": Reply(status: 403, body: #"{"error":"Team mode is not enabled.","code":"TEAM_REQUIRED"}"#),  // wire-value
    ])
    await teamsOff.refreshTeams()
    check("team mode refused (TEAM_REQUIRED) still reads as unavailable", !teamsOff.teamModeAvailable)
    return results
}

private func planRowMappingChecks() -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    var utc = Calendar(identifier: .gregorian)
    utc.timeZone = TimeZone(identifier: "UTC") ?? .current
    // 2026-12-08 12:00 UTC.
    let now = Date(timeIntervalSince1970: 1_796_731_200)
    func state(_ json: String) -> PlanRowState? {
        guard let wire = try? JSONDecoder().decode(BillingPlanWire.self, from: Data(json.utf8)) else { return nil }
        return PlanRowState(wire, now: now, calendar: utc)
    }

    check("the server's whole billing status decodes",
          state(#"""
          {"plan":"FREE","planName":"Free","messageLimit":-1,"messageCount":3,"tokenLimit":-1,
           "tokenUsage":10,"estimatedCost":0.01,"stripeId":null,"hasPaddleCustomer":false,
           "webCheckoutAvailable":true,"subscriptionStatus":null,"renewsAt":null,"cancelAt":null,
           "canCancelInApp":false,"teamSeatCoversPersonalPlan":false}
          """#) == .free)
    check("an empty answer (an older server) is Free, not a failure", state("{}") == .free)
    check("trialing: days left to the first charge",
          state(#"{"plan":"PRO","subscriptionStatus":"trialing","renewsAt":"2026-12-13T09:30:00.000Z"}"#)
              == .trial(daysLeft: 5))
    check("trialing with a cancel scheduled: days left to the end of access",
          state(#"{"plan":"PRO","subscriptionStatus":"trialing","renewsAt":null,"cancelAt":"2026-12-10T00:00:00Z"}"#)
              == .trial(daysLeft: 2))
    check("trialing, ending later today or already past: 0 days",
          state(#"{"subscriptionStatus":"trialing","renewsAt":"2026-12-08T23:00:00.000Z"}"#) == .trial(daysLeft: 0)
              && state(#"{"subscriptionStatus":"trialing","renewsAt":"2026-12-01T00:00:00.000Z"}"#)
              == .trial(daysLeft: 0))
    check("trialing with no date the app can read: a trial without a count",
          state(#"{"subscriptionStatus":"trialing"}"#) == .trial(daysLeft: nil)
              && state(#"{"subscriptionStatus":"trialing","renewsAt":"soon"}"#) == .trial(daysLeft: nil))
    check("active: Pro, with the end date once a cancel is scheduled",
          state(#"{"plan":"PRO","subscriptionStatus":"active","renewsAt":"2027-01-08T00:00:00.000Z"}"#)
              == .active(endsOn: nil)
              && state(#"{"plan":"PRO","subscriptionStatus":"active","cancelAt":"2027-01-08T00:00:00.000Z"}"#)
              == .active(endsOn: Date(timeIntervalSince1970: 1_799_366_400)))
    check("past_due is the failed payment, even with the plan already back on FREE",
          state(#"{"plan":"FREE","planName":"Free","subscriptionStatus":"past_due"}"#) == .pastDue)
    check("paused is its own state", state(#"{"plan":"PRO","subscriptionStatus":"paused"}"#) == .paused)
    check("a scheduled cancel outranks past_due and paused (as on the web): no payment nag for a leaver",
          state(#"{"plan":"FREE","subscriptionStatus":"past_due","cancelAt":"2027-01-08T00:00:00.000Z"}"#)
              == .active(endsOn: Date(timeIntervalSince1970: 1_799_366_400))
              && state(#"{"plan":"PRO","subscriptionStatus":"paused","cancelAt":"2027-01-08T00:00:00Z"}"#)
              == .active(endsOn: Date(timeIntervalSince1970: 1_799_366_400))
              && state(#"{"plan":"FREE","subscriptionStatus":"past_due","cancelAt":null}"#) == .pastDue)
    check("canceled on FREE: the subscription ended",
          state(#"{"plan":"FREE","planName":"Free","subscriptionStatus":"canceled"}"#) == .canceled)
    check("a paid plan with no subscription of its own (seat, comp, admin) names that plan",
          state(#"{"plan":"FREE","planName":"Team","subscriptionStatus":"canceled"}"#) == .paid(name: "Team")
              && state(#"{"plan":"PRO","planName":"Pro","subscriptionStatus":null}"#) == .paid(name: "Pro")
              && state(#"{"plan":"FREE","planName":"Enterprise"}"#) == .paid(name: "Enterprise")
              && state(#"{"plan":"MAX"}"#) == .paid(name: "Max")
              && state(#"{"plan":"ENTERPRISE"}"#) == .paid(name: "Enterprise"))
    check("an unknown status or plan name on FREE stays Free",
          state(#"{"plan":"FREE","planName":"Free","subscriptionStatus":"incomplete"}"#) == .free
              && state(#"{"plan":"FREE","planName":"Gold"}"#) == .free)
    check("Free and an ended subscription offer the upgrade; everything else manages billing",
          [PlanRowState.free, .canceled].allSatisfy { $0.action == .upgrade }
              && [PlanRowState.trial(daysLeft: 3), .trial(daysLeft: nil), .active(endsOn: nil),
                  .active(endsOn: now), .paid(name: "Team"), .pastDue, .paused]
              .allSatisfy { $0.action == .manage })
    check("a failed reload keeps what an earlier one showed",
          PlanRowLoad.loaded(.free).failing() == .loaded(.free)
              && PlanRowLoad.loading.failing() == .failed && PlanRowLoad.failed.failing() == .failed)
    return results
}

private func planRowTextChecks() -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    var utc = Calendar(identifier: .gregorian)
    utc.timeZone = TimeZone(identifier: "UTC") ?? .current
    let en = Locale(identifier: "en")
    let end = Date(timeIntervalSince1970: 1_799_366_400)  // 2027-01-08 UTC
    func text(_ state: PlanRowState) -> String { state.text(calendar: utc, locale: en) }

    let keys = [
        "plan.row.label", "plan.free", "plan.trial", "plan.trial.endsToday", "plan.trial.oneDay",
        "plan.trial.days", "plan.pro", "plan.pro.endsOn", "plan.pastDue", "plan.paused", "plan.canceled",
        "plan.loading", "plan.loadFailed", "plan.manage", "plan.upgrade", "plan.upgrade.a11yHint",
    ]
    check("every plan-row sentence is in every shipped catalogue",
          L10n.shipped.allSatisfy { code in keys.allSatisfy { L10n.value($0, language: code) != nil } })
    check("the trial's days render as a number (%d, never %@)",
          text(.trial(daysLeft: 5)).contains("5") && !text(.trial(daysLeft: 5)).contains("%")
              && L10n.shipped.allSatisfy { code in
                  L10n.value("plan.trial.days", language: code)?.contains("%d") == true
                      && L10n.value("plan.trial.days", language: code)?.contains("%@") == false
              })
    check("one day, the last day and an unknown count each have their own line",
          text(.trial(daysLeft: 1)) == L("plan.trial.oneDay") && text(.trial(daysLeft: 0)) == L("plan.trial.endsToday")
              && text(.trial(daysLeft: nil)) == L("plan.trial"))
    check("a scheduled cancel names the day access ends",
          text(.active(endsOn: end)).contains("2027") && !text(.active(endsOn: end)).contains("%")
              && text(.active(endsOn: nil)) == L("plan.pro"))
    let states: [PlanRowState] = [
        .free, .trial(daysLeft: 4), .trial(daysLeft: 1), .trial(daysLeft: 0), .trial(daysLeft: nil),
        .active(endsOn: nil), .active(endsOn: end), .pastDue, .paused, .canceled,
    ]
    let lines = states.map(text)
    check("every state reads differently, and none shows a raw key",
          Set(lines).count == lines.count && lines.allSatisfy { !$0.hasPrefix("plan.") && !$0.isEmpty })
    check("a seat or comp shows the plan's own name", text(.paid(name: "Team")) == "Team")
    check("the action labels are the upgrade and Manage billing",
          PlanRowAction.upgrade.label == L("plan.upgrade") && PlanRowAction.manage.label == L("plan.manage")
              && L("plan.manage") != L("plan.upgrade"))
    check("the approvals sentence says declining is free",
          L10n.value("proposals.needsPro", language: "en") == "Approving needs Klorn Pro. Declining is free."
              && L10n.shipped.allSatisfy { code in
                  L10n.value("proposals.needsPro", language: code) != L10n.value("error.needsPro", language: code)
              }
              && L10n.value("proposals.needsPro", language: "ko")?.contains("거절은 무료") == true
              && L10n.value("proposals.needsPro", language: "zh")?.contains("拒绝免费") == true)
    return results
}

@MainActor
private func planRowModelChecks() async -> [(String, Bool)] {
    typealias S = SessionScenarios
    typealias Reply = SessionStubProtocol.Reply
    typealias Stub = SessionStubProtocol
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    let statusKey = "GET /api/billing/status"
    let now = Date(timeIntervalSince1970: 1_796_731_200)  // 2026-12-08 12:00 UTC

    let fresh = S.model()
    check("before the first answer the row is loading", fresh.planRow == .loading)

    let trial = S.model([
        statusKey: Reply(body: #"{"plan":"PRO","subscriptionStatus":"trialing","renewsAt":"2026-12-20T12:00:00.000Z"}"#),
    ])
    await trial.refreshPlan(now: now)
    if case .loaded(.trial(let days?)) = trial.planRow {
        check("a trial loads with its days left (12, in any display zone ±1)", (11...12).contains(days))
    } else {
        check("a trial loads with its days left (12, in any display zone ±1)", false)
    }
    check("the row reads GET /api/billing/status once", Stub.calls(statusKey).count == 1)

    let down = S.model([statusKey: Reply(status: 500, body: "{}")])
    await down.refreshPlan(now: now)
    check("a failed first load says so", down.planRow == .failed)

    let cancelled = S.model([statusKey: Reply(cancelled: true)])
    await cancelled.refreshPlan(now: now)
    check("a load cancelled by leaving the tab is not shown as a failure", cancelled.planRow == .loading)

    let flaky = S.model([statusKey: Reply(body: #"{"plan":"FREE","planName":"Free"}"#)])
    await flaky.refreshPlan(now: now)
    Stub.set(statusKey, Reply(status: 503, body: "{}"))
    await flaky.refreshPlan(now: now)
    check("a failed reload keeps the plan it showed", flaky.planRow == .loaded(.free))

    let leaving = S.model([statusKey: Reply(body: #"{"plan":"PRO","subscriptionStatus":"active"}"#)])
    await leaving.refreshPlan(now: now)
    let wasLoaded = leaving.planRow == .loaded(.active(endsOn: nil))
    leaving.signOut()
    check("sign-out forgets the plan", wasLoaded && leaving.planRow == .loading)
    return results
}

private func planRowWiringChecks(sourceDir: URL) -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    let files = swiftSources(under: sourceDir)
    func text(_ name: String) -> String {
        files.first { $0.lastPathComponent == name }
            .flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""
    }
    let prefs = text("PreferencesView.swift")
    check("Settings ▸ Accounts draws the plan row and reads the plan each time the row shows",
          prefs.contains("PlanRow(load: model.planRow)\n                    .task { await model.refreshPlan() }"))
    let row = text("PlanRow.swift")
    check("the row's action opens the billing page through PlanUpgrade, not its own URL",
          row.contains("PlanUpgrade.billingURL()") && row.contains("NSWorkspace.shared.open")
              && !row.contains("URL(string:"))
    check("the row's control is a 44pt target with a VoiceOver label and hint",
          row.contains("PlanRowMetrics.minTarget") && row.contains(".accessibilityLabel(")
              && row.contains(".accessibilityHint(L(\"plan.upgrade.a11yHint\"))"))
    check("the row keeps its constants in a pure enum, not on the View",
          row.contains("enum PlanRowMetrics") && row.components(separatedBy: "static let").count == 2)
    let client = text("APIClient.swift")
    check("every 403 the client maps goes through the one body check",
          client.components(separatedBy: "case 403: throw Self.forbiddenError(bytes)").count == 3
              && !client.contains("case 403: throw APIError.forbidden"))
    let sources = files.filter { !$0.lastPathComponent.hasPrefix("SelfCheck") }
        .compactMap { try? String(contentsOf: $0, encoding: .utf8) }
    check("no source treats a bare 403 as needs Pro any more",
          sources.allSatisfy { !$0.contains("APIError.forbidden") && !$0.contains("case 403: return .needsPro") })
    return results
}
