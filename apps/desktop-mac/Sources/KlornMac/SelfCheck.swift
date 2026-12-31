import AppKit
import Carbon.HIToolbox
import Foundation
import SwiftUI
import os

// Runnable verification harness. The Command Line Tools toolchain ships no
// XCTest/Testing, so the auth state machine + decoding are checked here in
// plain Swift via `swift run KlornMac --self-check` (exit 0 = all pass). These
// mirror the TS desktop-login.ts unit tests one-for-one.

/// Sendable-safe holder so stubs can be captured by the flow's @Sendable closures.
private func locked<T: Sendable>(_ initial: T) -> OSAllocatedUnfairLock<T> {
    OSAllocatedUnfairLock(initialState: initial)
}

private func makeDeps(
    nonce: String? = "N1",
    opened: OSAllocatedUnfairLock<[String]> = locked([]),
    outcomes: [PollOutcome] = [.ok(token: "jwt-123")],
    clock: OSAllocatedUnfairLock<Double> = locked(0),
    cancelled: @escaping @Sendable () -> Bool = { false }
) -> AuthFlowDeps {
    let idx = locked(0)
    return AuthFlowDeps(
        fetchNonce: { nonce },
        openLogin: { url in opened.withLock { $0.append(url) } },
        pollToken: { _ in
            idx.withLock { i in
                let o = outcomes[min(i, outcomes.count - 1)]
                i += 1
                return o
            }
        },
        sleep: { clock.withLock { $0 += AuthFlow.pollIntervalSeconds } },
        now: { clock.withLock { $0 } },
        isCancelled: cancelled
    )
}

private let base = "http://localhost:3001"

/// Wait on the calling (main) thread while the async checks run (used from the CLI
/// entry). The main run loop keeps turning meanwhile, so checks that drive
/// main-actor code (the device-calendar bridge) can run; a semaphore here would
/// deadlock them.
func runSelfChecksBlocking() -> Bool {
    let out: OSAllocatedUnfairLock<Bool?> = locked(nil)
    Task {
        let ok = await runSelfChecks()
        out.withLock { $0 = ok }
    }
    while out.withLock({ $0 }) == nil {
        RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.05))
    }
    return out.withLock { $0 } ?? false
}

func runSelfChecks() async -> Bool {
    var failures = 0
    func check(_ name: String, _ cond: Bool) {
        print(cond ? "  ✓ \(name)" : "  ✗ \(name)")
        if !cond { failures += 1 }
    }
    func reason(_ r: SignInResult) -> SignInFailure? {
        if case .failure(let reason, _) = r { return reason }
        return nil
    }

    print("AuthFlow:")
    let opened = locked([String]())
    let happy = await AuthFlow.run(makeDeps(opened: opened), apiBase: base)
    check("happy path → success", happy == .success(token: "jwt-123"))
    let url = opened.withLock { $0.first } ?? ""
    check("opens desktop login URL", url.contains("/api/auth/google/login")
        && url.contains("source=desktop") && url.contains("nonce=N1"))

    let pending = await AuthFlow.run(
        makeDeps(outcomes: [.pending, .pending, .ok(token: "jwt-late")]), apiBase: base)
    check("polls through pending → token", pending == .success(token: "jwt-late"))

    let blip = await AuthFlow.run(makeDeps(outcomes: [.retry, .ok(token: "j")]), apiBase: base)
    check("retries transient → success", blip == .success(token: "j"))

    let opened2 = locked([String]())
    let noNonce = await AuthFlow.run(makeDeps(nonce: nil, opened: opened2), apiBase: base)
    check("nonce failure → nonceFailed", reason(noNonce) == .nonceFailed)
    check("nonce failure does not open browser", opened2.withLock { $0.isEmpty })

    let inv = await AuthFlow.run(makeDeps(outcomes: [.invalidNonce]), apiBase: base)
    check("404 → invalidNonce", reason(inv) == .invalidNonce)

    let exp = await AuthFlow.run(makeDeps(outcomes: [.expired]), apiBase: base)
    check("410 → expired", reason(exp) == .expired)

    let timeout = await AuthFlow.run(makeDeps(outcomes: [.pending]), apiBase: base)
    check("never completes → timeout", reason(timeout) == .timeout)

    let cancelled = await AuthFlow.run(makeDeps(outcomes: [.pending], cancelled: { true }), apiBase: base)
    check("cancelled → cancelled", reason(cancelled) == .cancelled)

    print("Decoding:")
    let fwJSON = """
    {"tiers":{"PUSH":[{"id":"1","source":"email","sourceId":"e1","type":"email","title":"Hi",
    "tier":"PUSH","tierReason":"VIP sender","priority":5,"surfacedAt":"2026-06-24T10:00:00Z",
    "email":{"emailDbId":"d1","subject":"Invoice due","from":"boss@co.com","snippet":"…"},
    "hashStale":false}],"QUEUE":[],"SILENT":[],"AUTO":[]},
    "summary":{"PUSH":1,"QUEUE":0,"SILENT":0,"AUTO":0,"total":1}}
    """
    if let fw = try? JSONDecoder().decode(FirewallResponse.self, from: Data(fwJSON.utf8)) {
        check("FirewallResponse counts", fw.summary.push == 1 && fw.summary.total == 1)
        check("FirewallResponse items", fw.items(for: .push).first?.email?.subject == "Invoice due"
            && fw.items(for: .queue).isEmpty)
    } else {
        check("FirewallResponse decodes", false)
    }
    // A pre-v2 row still filed under the retired AUTO key surfaces in QUEUE
    // (what the v2 flip backfilled AUTO to) — never as a sixth lane.
    let legacyFwJSON = """
    {"tiers":{"QUEUE":[],"AUTO":[{"id":"9","source":"email","sourceId":"e9","type":"email",
    "title":"Old","tier":"AUTO","priority":1,"surfacedAt":"2026-06-24T10:00:00Z"}]},
    "summary":{"PUSH":0,"QUEUE":0,"SILENT":0,"AUTO":1,"total":1}}
    """
    if let fw = try? JSONDecoder().decode(FirewallResponse.self, from: Data(legacyFwJSON.utf8)) {
        check("legacy AUTO list folds into QUEUE",
              fw.items(for: .queue).map(\.id) == ["9"] && fw.items(for: .queue).first?.tier == .queue
              && fw.tiers["AUTO"] == nil && fw.summary.count(for: .queue) == 1)
    } else {
        check("legacy AUTO list decodes", false)
    }
    // A stray AUTO count beside an EMPTY AUTO list: those rows (if any) are
    // already in QUEUE, so the count must not be added a second time.
    let strayAutoJSON = """
    {"tiers":{"QUEUE":[{"id":"9","source":"email","sourceId":"e9","type":"email",
    "title":"Old","tier":"QUEUE","priority":1,"surfacedAt":"2026-06-24T10:00:00Z"}],"AUTO":[]},
    "summary":{"PUSH":0,"QUEUE":1,"SILENT":0,"AUTO":1,"total":1}}
    """
    if let fw = try? JSONDecoder().decode(FirewallResponse.self, from: Data(strayAutoJSON.utf8)) {
        check("AUTO count with an empty AUTO list is not double-counted",
              fw.summary.count(for: .queue) == 1 && fw.items(for: .queue).count == 1)
    } else {
        check("stray AUTO count decodes", false)
    }

    let okTok = try? JSONDecoder().decode(
        DesktopTokenResponse.self, from: Data(#"{"status":"ok","token":"jwt"}"#.utf8))
    check("DesktopToken ok", okTok?.status == "ok" && okTok?.token == "jwt")
    let pendTok = try? JSONDecoder().decode(
        DesktopTokenResponse.self, from: Data(#"{"status":"pending"}"#.utf8))
    check("DesktopToken pending", pendTok?.status == "pending" && pendTok?.token == nil)

    // EmailDetail learned-engagement signal — present decodes, absent stays nil
    // (decoding must be resilient: strangers omit the field entirely).
    let engJSON = #"{"id":"e1","from":"a@co.com","engagement":{"outboundCount":5,"learnedImportance":0.9}}"#
    let engDetail = try? JSONDecoder().decode(EmailDetail.self, from: Data(engJSON.utf8))
    check("EmailDetail engagement decodes", engDetail?.engagement?.outboundCount == 5)
    let noEng = try? JSONDecoder().decode(
        EmailDetail.self, from: Data(#"{"id":"e2","from":"b@co.com"}"#.utf8))
    check("EmailDetail no-engagement is nil", noEng != nil && noEng?.engagement == nil)
    // The server always sent these; the pane once dropped them (#1150), and
    // nothing failed. An unsummarized mail sends [] (routes/email.ts); null
    // must leave the rest readable too.
    let cardDetail = try? JSONDecoder().decode(EmailDetail.self, from: Data(
        #"{"id":"e3","summary":"S","keyPoints":["k1","k2"],"actionItems":["a1"],"needsReply":true}"#.utf8))
    check("EmailDetail decodes the summary card's fields",
          cardDetail?.summary == "S" && cardDetail?.keyPoints == ["k1", "k2"]
              && cardDetail?.actionItems == ["a1"] && cardDetail?.needsReply == true)
    let emptyDetail = try? JSONDecoder().decode(EmailDetail.self, from: Data(
        #"{"id":"e5","summary":null,"keyPoints":[],"actionItems":[]}"#.utf8))
    check("EmailDetail for an unsummarized mail decodes to empty lists",
          emptyDetail?.keyPoints == [] && emptyDetail?.actionItems == [])
    let bareDetail = try? JSONDecoder().decode(EmailDetail.self, from: Data(
        #"{"id":"e4","subject":"Hi","summary":null,"keyPoints":null,"actionItems":null}"#.utf8))
    check("EmailDetail without a summary still decodes",
          bareDetail?.subject == "Hi" && bareDetail?.keyPoints == nil && bareDetail?.actionItems == nil)

    // Engagement display logic — reply-count phrasing, learned-importance buckets,
    // clamping, and the color-independent accessibility label.
    check("engagement reply count (plural)",
          engDetail?.engagement?.replyCountLabel == L("engagement.repliedTimes", 5))
    check("engagement reply count (singular)",
          EmailDetail.Engagement(outboundCount: 1, learnedImportance: 0.25).replyCountLabel
              == L("engagement.repliedOnce"))
    let saturated = EmailDetail.Engagement(outboundCount: 6, learnedImportance: 1.0)
    check("importance label: consistent", saturated.importanceLabel == L("engagement.consistent"))
    check("importance label: important",
          EmailDetail.Engagement(outboundCount: 2, learnedImportance: 0.5).importanceLabel == L("engagement.important"))
    check("importance label: building",
          EmailDetail.Engagement(outboundCount: 1, learnedImportance: 0.25).importanceLabel == L("engagement.building"))
    check("importance fill clamps high", EmailDetail.Engagement(outboundCount: 9, learnedImportance: 1.5).importanceFill == 1.0)
    let faded = EmailDetail.Engagement(outboundCount: 2, learnedImportance: 0.0)
    check("faded engagement hides meter", faded.importanceFill == 0.0 && !faded.showsImportance)
    check("faded a11y label omits importance", faded.accessibilityLabel == faded.replyCountLabel)
    check("engaged a11y label combines count + strength",
          saturated.accessibilityLabel
              == L("engagement.combined.a11y", L("engagement.repliedTimes", 6), L("engagement.consistent")))

    print("Notifications:")
    func push(_ id: String) -> FirewallItem {
        FirewallItem(id: id, source: "email", sourceId: id, type: "email", title: id,
                     tier: .push, tierReason: nil, priority: 0, surfacedAt: "",
                     email: nil, href: nil, hashStale: nil)
    }
    // Planning + persistence live in SelfCheckNoPill.swift (PushLedger).

    // Notification identity round-trips, so a banner tap can find its item.
    // Without this the OS banner is a dead end: it interrupts you and then has
    // nowhere to take you (dogfood: "the notification does nothing").
    check("notification id encodes the item id",
          PushNotifier.notificationIdentifier(for: "item-42") == "klorn-push-item-42")
    check("notification id round-trips back to the item id",
          PushNotifier.itemID(fromNotificationIdentifier: "klorn-push-item-42") == "item-42")
    check("item ids containing the prefix survive the round trip",
          PushNotifier.itemID(
              fromNotificationIdentifier: PushNotifier.notificationIdentifier(
                  for: "klorn-push-nested")) == "klorn-push-nested")
    check("a foreign notification id is not claimed",
          PushNotifier.itemID(fromNotificationIdentifier: "other-app-1") == nil)

    // Tap routing: a known item opens in the reading pane; one that has since
    // left the queue still opens the main window (a tap must never be a
    // no-op); a foreign banner is left alone.
    check("tapping a live item opens it",
          PushNotifier.tapAction(identifier: "klorn-push-i1", isKnownItem: { $0 == "i1" })
              == .open(itemID: "i1"))
    check("tapping a vanished item falls back to opening the main window",
          PushNotifier.tapAction(identifier: "klorn-push-gone", isKnownItem: { _ in false })
              == .openApp)
    check("tapping another app's notification is ignored",
          PushNotifier.tapAction(identifier: "someone-else", isKnownItem: { _ in true })
              == .ignore)

    print("Reply options:")
    // Reply options — wire shape from POST /api/email/:id/reply-options
    // (packages/contract reply-options.ts): exactly 3 drafts, fixed tone order.
    let optJSON = """
    {"to":"boss@co.com","subject":"Re: Invoice due","options":[
    {"tone":"accept","body":"Yes, works for me."},
    {"tone":"decline","body":"Sorry, I can't."},
    {"tone":"info","body":"Which invoice?"}]}
    """
    if let opts = try? JSONDecoder().decode(ReplyOptionsResponse.self, from: Data(optJSON.utf8)) {
        check("ReplyOptions decodes 3 drafts", opts.options.count == 3 && opts.to == "boss@co.com")
        check("ReplyOptions keeps tone order",
              opts.options.map(\.tone) == ["accept", "decline", "info"])
        check("tone labels", opts.options.map(\.toneLabel)
              == [L("reply.tone.accept"), L("reply.tone.decline"), L("reply.tone.info")])
    } else {
        check("ReplyOptions decodes", false)
    }
    check("unknown tone label falls back",
          ReplyOption(tone: "urgent", body: "x").toneLabel == "Urgent")

    print("Window fit:")
    check("GitHub items get a source caption; mail items keep their sender line",
          sourceBadgeLabel("GITHUB") != nil && sourceBadgeLabel("GITHUB") != ""
          && sourceBadgeLabel("EMAIL") == nil && sourceBadgeLabel("PENDING_ACTION") == nil)
    // The clamp every window shares: whatever sets the frame, the top edge
    // stays reachable and the size fits the screen.
    let vis = NSRect(x: 0, y: 0, width: 1440, height: 875)
    check("clamp pulls a top-lodged frame back under the menu bar",
          WindowGeometry.clamped(NSRect(x: 100, y: 400, width: 800, height: 600), into: vis)
              == NSRect(x: 100, y: 275, width: 800, height: 600))
    check("clamp shrinks an oversized frame to the visible area",
          WindowGeometry.clamped(NSRect(x: 0, y: -100, width: 2000, height: 1200), into: vis)
              == NSRect(x: 0, y: 0, width: 1440, height: 875))
    check("clamp leaves a healthy frame untouched",
          WindowGeometry.clamped(NSRect(x: 100, y: 100, width: 800, height: 600), into: vis)
              == NSRect(x: 100, y: 100, width: 800, height: 600))

    print("Link inbox:")
    check("link URL parses from the start response",
          LinkInboxFlow.url(from: Data(#"{"url":"https://accounts.google.com/o/oauth2/v2/auth?x=1"}"#.utf8))
          != nil)
    check("non-https link URL is refused",
          LinkInboxFlow.url(from: Data(#"{"url":"javascript:alert(1)"}"#.utf8)) == nil)
    check("malformed link body is refused",
          LinkInboxFlow.url(from: Data("nope".utf8)) == nil)

    print("Sender name:")
    // The raw From header is routing data. A list row that leads with
    // "<sarah.kim@northwind-partners.com>" hides the one thing that identifies
    // the sender, and truncates before it gets there.
    check("display name wins over the address",
          senderDisplayName("Sarah Kim <sarah@x.io>") == "Sarah Kim")
    check("quoted display names are unwrapped",
          senderDisplayName("\"Kim, Sarah\" <sarah@x.io>") == "Kim, Sarah")
    check("a bare address is shown as-is",
          senderDisplayName("billing@vendor.io") == "billing@vendor.io")
    check("an address with no name loses only the brackets",
          senderDisplayName("<billing@vendor.io>") == "billing@vendor.io")
    check("non-Latin display names survive",
          senderDisplayName("이준호 <junho@team.co.kr>") == "이준호")
    check("empty input stays empty",
          senderDisplayName(nil).isEmpty && senderDisplayName("").isEmpty)

    print("No web escape:")
    // Klorn is a native client, not a launcher for its own web app: the only
    // link out is sign-in (AuthFlow) and the GitHub release page (UpdateCheck).
    // A new NSWorkspace.open on a Klorn URL would quietly reintroduce the
    // "finish this on the web" round trip the app exists to remove, so the rule
    // is checked against the sources rather than trusted to review.
    // Two exceptions, each one page and nothing else:
    //   - buying Pro: checkout lives on the web and the app has no billing
    //     screen (2026-10-24), so PlanUpgrade.swift opens <web>/billing (pinned
    //     in SelfCheckPlanUpgrade.swift; the Settings plan row borrows its URL);
    //   - whom Klorn may answer: the Mac shows approvals but never changes
    //     them (epic #1844), so ReplyApprovalsLink.swift opens
    //     <web>/settings/assistant (pinned in SelfCheckReplyApprovals.swift);
    //   - running an organization: the sidebar's Team view shows it but never
    //     changes it (sidebar v2), so TeamSettingsLink.swift opens
    //     <web>/settings/team (pinned in SelfCheckSidebarV2.swift).
    let sourceDir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
    let swiftFiles = swiftSources(under: sourceDir)
    check("sources are readable", !swiftFiles.isEmpty)
    let allowedWebBaseUsers: Set<String> = [
        "AuthFlow.swift", "Config.swift", "SelfCheck.swift", "PlanUpgrade.swift", "SelfCheckPlanUpgrade.swift",
        "ReplyApprovalsLink.swift", "SelfCheckReplyApprovals.swift",
        "TeamSettingsLink.swift", "SelfCheckSidebarV2.swift",
    ]
    let offenders = swiftFiles.filter { url in
        guard !allowedWebBaseUsers.contains(url.lastPathComponent),
              let text = try? String(contentsOf: url, encoding: .utf8) else { return false }
        return text.contains("Config.webBaseURL")
    }
    check("nothing navigates to the Klorn web app",
          offenders.isEmpty)
    if !offenders.isEmpty {
        print("      offenders: \(offenders.map(\.lastPathComponent).joined(separator: ", "))")
    }

    print("Dismiss:")
    let fw2JSON = """
    {"tiers":{"PUSH":[{"id":"p1","source":"email","sourceId":"e1","type":"email","title":"a",
    "tier":"PUSH","tierReason":null,"priority":1,"surfacedAt":"","email":null,"hashStale":null},
    {"id":"p2","source":"email","sourceId":"e2","type":"email","title":"b","tier":"PUSH",
    "tierReason":null,"priority":1,"surfacedAt":"","email":null,"hashStale":null}],
    "QUEUE":[],"SILENT":[],"AUTO":[]},"summary":{"PUSH":2,"QUEUE":0,"SILENT":0,"AUTO":0,"total":2}}
    """
    if let fw = try? JSONDecoder().decode(FirewallResponse.self, from: Data(fw2JSON.utf8)) {
        let after = fw.removingIDs(["p1"])
        check("removingIDs drops the item", after.items(for: .push).map(\.id) == ["p2"])
        check("removingIDs decrements summary", after.summary.push == 1 && after.summary.total == 1)
        check("removingIDs ignores unknown id",
              fw.removingIDs(["nope"]).summary.push == 2)
        check("allItemIDs collects across tiers", fw.allItemIDs == ["p1", "p2"])

        // Tier correction (teach-the-firewall): optimistic move between tiers.
        let moved = fw.movingItem(id: "p1", to: .silent)
        check("movingItem removes from the old tier", moved.items(for: .push).map(\.id) == ["p2"])
        check("movingItem prepends to the new tier", moved.items(for: .silent).map(\.id) == ["p1"])
        check("movingItem restamps the item's tier", moved.item(id: "p1")?.tier == .silent)
        check("movingItem shifts summary, total unchanged",
              moved.summary.push == 1 && moved.summary.silent == 1 && moved.summary.total == 2)
        check("movingItem to the same tier is a no-op",
              fw.movingItem(id: "p1", to: .push).items(for: .push).map(\.id) == ["p1", "p2"])
        check("movingItem unknown id is a no-op",
              fw.movingItem(id: "nope", to: .silent).summary.push == 2)
    } else {
        check("dismiss fixture decodes", false)
    }
    // Snooze target: 9am the next day, strictly in the future.
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "UTC")!
    let noonJan1 = cal.date(from: DateComponents(year: 2026, month: 1, day: 1, hour: 12))!
    let snoozeTo = AppModel.tomorrow9am(from: noonJan1, calendar: cal)
    let parts = cal.dateComponents([.year, .month, .day, .hour, .minute], from: snoozeTo)
    check("snooze = next day 09:00",
          parts.year == 2026 && parts.month == 1 && parts.day == 2 && parts.hour == 9 && parts.minute == 0)
    check("snooze is in the future", snoozeTo > noonJan1)

    // Snooze options — each resolves to its concrete target, always in the future.
    // noonJan1 = Thu 2026-01-01 12:00 UTC.
    func at(_ opt: SnoozeOption) -> DateComponents {
        cal.dateComponents([.year, .month, .day, .hour, .minute, .weekday],
                           from: opt.resurface(from: noonJan1, calendar: cal))
    }
    let oneHour = at(.oneHour)
    check("snooze 1h = +1 hour same day", oneHour.day == 1 && oneHour.hour == 13 && oneHour.minute == 0)
    let evening = at(.thisEvening)
    check("snooze evening = today 18:00", evening.day == 1 && evening.hour == 18)
    let tom = at(.tomorrow)
    check("snooze tomorrow = next day 09:00", tom.day == 2 && tom.hour == 9)
    let week = at(.nextWeek)  // next Monday after Thu Jan 1 → Mon Jan 5, 09:00
    check("snooze next week = next Monday 09:00", week.weekday == 2 && week.day == 5 && week.hour == 9)
    check("every snooze option is in the future",
          SnoozeOption.allCases.allSatisfy { $0.resurface(from: noonJan1, calendar: cal) > noonJan1 })
    // Past-6pm evening rolls to tomorrow so it's never in the past.
    let latePM = cal.date(from: DateComponents(year: 2026, month: 1, day: 1, hour: 22))!
    let rolled = cal.dateComponents([.day, .hour], from: SnoozeOption.thisEvening.resurface(from: latePM, calendar: cal))
    check("evening after 6pm rolls to tomorrow", rolled.day == 2 && rolled.hour == 18)

    print("Realtime:")
    check("wakes on notification", RealtimeClient.shouldWake(#"{"type":"notification","payload":{}}"#))
    check("wakes on sync", RealtimeClient.shouldWake(#"{"type":"sync"}"#))
    check("ignores connection chatter", !RealtimeClient.shouldWake(#"{"type":"client_joined"}"#))
    check("ignores non-JSON", !RealtimeClient.shouldWake("pong"))
    let ws = RealtimeClient.wsURL()
    let wantScheme = Config.apiBaseURL.hasPrefix("https") ? "wss" : "ws"
    check("ws url = scheme+/ws+desktop, no token in URL",
          ws?.scheme == wantScheme && ws?.path == "/ws"
          && ws?.query?.contains("type=desktop") == true
          && ws?.query?.contains("token=") != true)
    // Heartbeat: a half-open socket (mac sleep, NAT rebind) never errors
    // receive(), so liveness rests on these — pin the pure parts.
    check("backoff doubles", RealtimeClient.nextBackoff(1) == 2)
    check("backoff caps at 30 s",
          RealtimeClient.nextBackoff(20) == 30 && RealtimeClient.nextBackoff(30) == 30)
    // Close codes of the server's handshake session check (websocket.ts). The
    // socket never signs out — a 401 on the HTTP poll does (sessionRejected).
    check("a 4001 close (session over) waits out the capped backoff before retrying",
          RealtimeClient.backoffAfterClose(code: 4001, current: 1) == 30)
    check("a 1013 close (session check unavailable) keeps the exponential backoff",
          RealtimeClient.backoffAfterClose(code: 1013, current: 1) == 1
          && RealtimeClient.backoffAfterClose(code: 1013, current: 8) == 8)
    check("any other close keeps the exponential backoff",
          RealtimeClient.backoffAfterClose(code: 1006, current: 4) == 4
          && RealtimeClient.backoffAfterClose(code: 0, current: 2) == 2)
    check("ping cadence comfortably exceeds the pong timeout",
          RealtimeClient.pingIntervalSeconds > RealtimeClient.pongTimeoutSeconds
          && RealtimeClient.pongTimeoutSeconds > 0)
    let pongBox = PongBox()
    check("pong flag starts clear", !pongBox.isMarked)
    pongBox.mark()
    check("pong flag latches", pongBox.isMarked)

    print("Accessibility:")
    check("reduce transparency → opaque panel",
          Theme.panelOpacity(reduceTransparency: true) == 1.0)
    check("normal transparency keeps the translucent panel",
          Theme.panelOpacity(reduceTransparency: false) == Theme.panelDefaultOpacity)
    check("push announcement is localized and carries the count",
          L("push.announce") != "push.announce"
          && PushAlerter.pushAnnouncement(newCount: 3).contains("3"))

    print("Settings:")
    check("notifications default ON when unset", AppSettings.resolveNotifications(nil))
    check("notifications honor stored false", !AppSettings.resolveNotifications(false))
    check("notifications honor stored true", AppSettings.resolveNotifications(true))
    check("notifications ignore non-bool", AppSettings.resolveNotifications("nope"))
    print("Briefing:")
    // Today's assistant strip shows a one-line preview of the briefing note:
    // markdown bold stripped, whitespace collapsed, capped; nil when empty.
    check("briefing preview strips markdown + collapses",
          briefingPreview("**Top 3 Today**\n1. Handle the contract email\n2. Reply to Alex")
              == "Top 3 Today 1. Handle the contract email 2. Reply to Alex")
    check("briefing preview caps length",
          (briefingPreview(String(repeating: "word ", count: 100))?.count ?? 999) <= 140)
    check("briefing preview nil when blank", briefingPreview("  \n  ") == nil)
    check("briefing preview nil when absent", briefingPreview(nil) == nil)

    let customerJSON = """
    {"replies":[{"emailId":"11111111-1111-4111-8111-111111111111","threadKey":"quote",
    "from":"Dana Park <dana@example.com>","subject":"Quote","reason":"Please reply by 5pm today",
    "deadline":"5pm today","dueAt":"2026-12-07T08:00:00.000Z","overdue":true}],
    "gmailCheckIncomplete":false,"nextCursor":null}
    """
    if let page = try? JSONDecoder().decode(TodayCustomerRepliesPage.self, from: Data(customerJSON.utf8)) {
        let rows = TodayCustomerRepliesPage.visibleRows(in: [page, page])
        check("today customer replies decode and deduplicate", rows.count == 1
              && rows.first?.deadline == "5pm today" && rows.first?.overdue == true)
    } else {
        check("today customer replies decode and deduplicate", false)
    }

    // What the server adds for a request the user may close: the control's
    // flag, its scope, and the undated quote requests (omitted when empty).
    let customerDoneJSON = """
    {"replies":[{"emailId":"m1","threadKey":"t1","from":"Dana Park <dana@example.com>",
    "subject":"Quote","reason":"r","deadline":"5pm today","dueAt":"2026-12-07T08:00:00.000Z",
    "overdue":false,"canMarkDone":true,"doneScope":"thread","quoteStatus":"awaitingQuote",
    "linkedInboxAccountId":null}],
    "undatedQuotes":[{"emailId":"m2","threadKey":"t1","from":"a@example.com","subject":"s","reason":"r"},
    {"emailId":"m3","threadKey":"t3","from":"b@example.com","subject":"s","reason":"r","canMarkDone":true},
    {"emailId":"m4","threadKey":"t3","from":"b@example.com","subject":"s","reason":"r"}],
    "gmailCheckIncomplete":false,"nextCursor":null}
    """
    if let page = try? JSONDecoder().decode(TodayCustomerRepliesPage.self, from: Data(customerDoneJSON.utf8)),
       let old = try? JSONDecoder().decode(TodayCustomerRepliesPage.self, from: Data(customerJSON.utf8)) {
        let dated = TodayCustomerRepliesPage.visibleRows(in: [page])
        let undated = TodayCustomerRepliesPage.undatedRows(in: [page, page])
        check("a gmail customer reply can be closed, for its thread",
              dated.first?.marksDone == true && dated.first?.closesThread == true)
        check("an undated quote request is listed once, after its thread's dated row",
              undated.map(\.emailId) == ["m3"])
        check("a mail closed alone names no scope",
              undated.first?.marksDone == true && undated.first?.closesThread == false)
        check("an older customer replies page offers nothing to close",
              old.replies.first?.marksDone == false
                  && TodayCustomerRepliesPage.undatedRows(in: [old]).isEmpty)
    } else {
        check("today customer replies decode the done control", false)
    }

    print("Calendar:")
    // GET /api/calendar/today/summary wire — prisma dates arrive as ISO strings
    // with millis; decoding must be resilient to null current/nextEvent.
    let calJSON = """
    {"total":2,"current":{"id":"c1","title":"Standup","startTime":"2026-07-16T00:30:00.000Z",
    "endTime":"2026-07-16T01:00:00.000Z","location":null,"meetingLink":"https://meet.example/a",
    "allDay":false},"upcoming":[{"id":"c2","title":"Design review","startTime":"2026-07-16T05:00:00.000Z",
    "endTime":"2026-07-16T06:30:00.000Z","location":"Room 3","meetingLink":null,"allDay":false}],
    "nextEvent":null}
    """
    if let today = try? JSONDecoder().decode(TodaySummary.self, from: Data(calJSON.utf8)) {
        check("TodaySummary decodes", today.total == 2 && today.current?.title == "Standup")
        check("TodaySummary upcoming", today.upcoming.first?.location == "Room 3"
              && today.nextEvent == nil)
    } else {
        check("TodaySummary decodes", false)
    }
    // Linked calendar rows (step C7): a linked calendar's event is a read-only mirror
    // with a small source label; a row from an older server, without either field, still
    // decodes and stays editable.
    do {
        func wire(_ extra: String) -> CalendarEventWire? {
            let json = """
            {"id":"e","title":"Offsite","startTime":"2026-07-16T00:30:00.000Z",
            "endTime":"2026-07-16T01:00:00.000Z","location":null,"meetingLink":null,
            "allDay":false\(extra)}
            """
            return try? JSONDecoder().decode(CalendarEventWire.self, from: Data(json.utf8))
        }
        let plain = wire("")
        check("calendar wire — a row without readOnly/sourceLabel still decodes and is editable",
              plain?.title == "Offsite" && plain?.readOnly == nil && plain?.sourceLabel == nil
              && plain.map(calendarEventIsEditable) == true
              && plain.flatMap(calendarEventSourceLabel) == nil)
        let linked = wire(#","readOnly":true,"sourceLabel":"work@company.com""#)
        check("calendar wire — a linked row is read-only and labelled with the account email",
              linked?.readOnly == true && linked.map(calendarEventIsEditable) == false
              && linked.flatMap(calendarEventSourceLabel) == "work@company.com")
        check("calendar wire — a linked row with no (or a blank) email is labelled Linked",
              wire(#","readOnly":true"#).flatMap(calendarEventSourceLabel) == L("cal.source.linked")
              && wire(#","readOnly":true,"sourceLabel":"  ""#).flatMap(calendarEventSourceLabel)
                  == L("cal.source.linked"))
        check("calendar wire — readOnly false is editable and has no source label",
              wire(#","readOnly":false,"sourceLabel":"x@y.z""#).map(calendarEventIsEditable) == true
              && wire(#","readOnly":false,"sourceLabel":"x@y.z""#).flatMap(calendarEventSourceLabel) == nil)
        let summary = try? JSONDecoder().decode(
            TodaySummary.self,
            from: Data(#"{"total":1,"current":null,"upcoming":[{"id":"l","title":"Offsite","startTime":"2026-07-16T05:00:00.000Z","endTime":"2026-07-16T06:00:00.000Z","location":null,"meetingLink":null,"allDay":false,"readOnly":true,"sourceLabel":"work@company.com"}],"nextEvent":null}"#.utf8))
        check("calendar wire — the today summary carries the linked row's fields",
              summary?.upcoming.first?.readOnly == true
              && summary?.upcoming.first?.sourceLabel == "work@company.com")
        check("calendar wire — the source label exists in every shipped language",
              L10n.shipped.allSatisfy { code in
                  let keys = L10n.keys(forLanguage: code)
                  return keys.contains("cal.source.linked") && keys.contains("cal.source.a11y")
                      && keys.contains("cal.readOnly")
              })
    }
    var utc = Calendar(identifier: .gregorian)
    utc.timeZone = TimeZone(identifier: "UTC")!
    check("event time label — range",
          eventTimeLabel(startISO: "2026-07-16T05:00:00.000Z", endISO: "2026-07-16T06:30:00.000Z",
                         allDay: false, calendar: utc) == "05:00–06:30")
    check("event time label — all day",
          eventTimeLabel(startISO: "2026-07-16T00:00:00.000Z", endISO: "2026-07-17T00:00:00.000Z",
                         allDay: true, calendar: utc) == L("calendar.allDay"))
    check("event time label — malformed ISO degrades",
          eventTimeLabel(startISO: "not-a-date", endISO: "also-no", allDay: false, calendar: utc) == "")

    // Mail-row time (design pass 2026-08-25): three grains pinned in UTC/en_US
    // so the boundaries are the contract — same day flips to a date at
    // midnight, same year drops the year, and the grain decision comes from
    // the CALENDAR's day/year, never from a raw 24h subtraction.
    let mailNow = ISO8601DateFormatter().date(from: "2026-07-16T12:00:00Z")!
    let en = Locale(identifier: "en_US")
    check("mail time — today shows clock",
          mailTimeLabel(iso: "2026-07-16T05:04:00.000Z", now: mailNow, calendar: utc, locale: en)
          == "05:04")
    check("mail time — yesterday is a date even within 24h",
          mailTimeLabel(iso: "2026-07-15T23:30:00.000Z", now: mailNow, calendar: utc, locale: en)
          == "Jul 15")
    check("mail time — same year omits the year",
          mailTimeLabel(iso: "2026-01-02T08:00:00Z", now: mailNow, calendar: utc, locale: en)
          == "Jan 2")
    check("mail time — older year carries the year",
          mailTimeLabel(iso: "2025-12-31T08:00:00.000Z", now: mailNow, calendar: utc, locale: en)
          == "Dec 31, 2025")
    check("mail time — malformed/absent ISO degrades",
          mailTimeLabel(iso: "nope", now: mailNow, calendar: utc, locale: en) == ""
          && mailTimeLabel(iso: nil, now: mailNow, calendar: utc, locale: en) == "")

    // Row signals (mail-first shell 2026-08-26): the wire union decodes into
    // chips, unknown kinds decode to nil (a newer server must never blank an
    // older client), and the chronological inbox sorts newest-first with
    // receivedAt beating surfacedAt.

    // Calendar grid math (real calendar views 2026-08-26): whole weeks,
    // firstWeekday honored, local-day bucketing (the dayKey trap: a 01:00 KST
    // event belongs to its LOCAL day, not its UTC day).
    print("Calendar grid:")
    var sunFirst = Calendar(identifier: .gregorian)
    sunFirst.timeZone = TimeZone(identifier: "Asia/Seoul")!
    sunFirst.firstWeekday = 1  // Sunday
    let aug = monthGridDays(year: 2026, month: 8, calendar: sunFirst)
    // August 2026: the 1st is a Saturday, the 31st a Monday → Sun-first grid
    // runs Jul 26 … Sep 5, exactly 6 weeks.
    check("month grid — whole weeks, multiple of 7", aug.count == 42)
    check("month grid — starts on the week containing the 1st",
          localDayKey(aug.first ?? Date(), calendar: sunFirst) == "2026-07-26")
    check("month grid — ends on the week containing the 31st",
          localDayKey(aug.last ?? Date(), calendar: sunFirst) == "2026-09-05")
    var monFirst = sunFirst
    monFirst.firstWeekday = 2  // Monday (de/fr locales)
    let augMon = monthGridDays(year: 2026, month: 8, calendar: monFirst)
    check("month grid — honors firstWeekday",
          localDayKey(augMon.first ?? Date(), calendar: monFirst) == "2026-07-27"
          && augMon.count == 42)

    let kstEvent = CalendarEventWire(
        id: "e1", title: "Late sync", startTime: "2026-08-25T16:30:00.000Z",
        endTime: "2026-08-25T17:00:00.000Z", location: nil, meetingLink: nil, allDay: false)
    let buckets = eventsByDay([kstEvent,
        CalendarEventWire(id: "bad", title: "x", startTime: "not-a-date",
                          endTime: "also-no", location: nil, meetingLink: nil, allDay: false)],
        calendar: sunFirst)
    // 16:30Z on the 25th is 01:30 KST on the 26th — LOCAL day wins.
    check("events bucket on the local day, malformed dropped",
          buckets["2026-08-26"]?.map(\.id) == ["e1"] && buckets.count == 1)

    // Spanning (2026-09-10): an event shows on EVERY day it covers.
    func ev(_ id: String, _ start: String, _ end: String, allDay: Bool) -> CalendarEventWire {
        CalendarEventWire(id: id, title: id, startTime: start, endTime: end,
                          location: nil, meetingLink: nil, allDay: allDay)
    }
    // 01:30 KST on the 26th → 12:00 KST on the 27th: two local days.
    check("spanning — a timed event covers each local day",
          eventDayKeys(ev("s", "2026-08-25T16:30:00.000Z", "2026-08-27T03:00:00.000Z",
                          allDay: false), calendar: sunFirst)
              == ["2026-08-26", "2026-08-27"])
    // 15:00Z is exactly 00:00 KST on the 27th — the 27th is not covered.
    check("spanning — an end at local midnight adds no day",
          eventDayKeys(ev("m", "2026-08-26T05:00:00Z", "2026-08-26T15:00:00Z", allDay: false),
                       calendar: sunFirst) == ["2026-08-26"])
    // All-day rows are dates with an EXCLUSIVE end (Google) — read as dates,
    // so the KST reader's 09:00 local instant never adds a phantom day.
    check("spanning — all-day dates, exclusive end",
          eventDayKeys(ev("a", "2026-08-30T00:00:00Z", "2026-09-01T00:00:00Z", allDay: true),
                       calendar: sunFirst) == ["2026-08-30", "2026-08-31"])
    check("spanning — a one-day all-day event is one day",
          eventDayKeys(ev("o", "2026-07-24T00:00:00Z", "2026-07-25T00:00:00Z", allDay: true),
                       calendar: sunFirst) == ["2026-07-24"])
    check("spanning — capped at maxSpannedDays",
          eventDayKeys(ev("r", "2026-01-01T00:00:00Z", "2030-01-01T00:00:00Z", allDay: true),
                       calendar: sunFirst).count == maxSpannedDays)
    check("spanning — malformed end keeps the start day",
          eventDayKeys(ev("x", "2026-08-26T05:00:00Z", "nope", allDay: false),
                       calendar: sunFirst) == ["2026-08-26"])
    check("spanning — buckets carry the event under both days",
          eventsByDay([ev("s", "2026-08-25T16:30:00.000Z", "2026-08-27T03:00:00.000Z",
                          allDay: false)], calendar: sunFirst).keys.sorted()
              == ["2026-08-26", "2026-08-27"])
    // Week view: seven days from the calendar's firstWeekday, around Aug 5.
    let aug5 = aug.count > 10 ? aug[10] : Date()
    let sunWeek = weekDays(containing: aug5, calendar: sunFirst)
    check("week — seven days from Sunday",
          sunWeek.count == 7
          && localDayKey(sunWeek[0], calendar: sunFirst) == "2026-08-02"
          && localDayKey(sunWeek[6], calendar: sunFirst) == "2026-08-08")
    check("week — Monday-first locales start on Monday",
          localDayKey(weekDays(containing: aug5, calendar: monFirst).first ?? Date(),
                      calendar: monFirst) == "2026-08-03")
    // Calendar editor (2026-09-11): the wire body a draft becomes, and the
    // draft an existing event opens as — all-day dates must round-trip
    // without gaining or losing a day across the UTC/local seam.
    do {
        let sept26 = ISO8601DateFormatter().date(from: "2026-08-26T01:00:00Z") ?? Date()  // 10:00 KST 26일
        let timed = calendarEventPayload(
            CalendarEventDraft(title: " Sync ", allDay: false, start: sept26,
                               end: sept26.addingTimeInterval(3600), location: " HQ "),
            calendar: sunFirst)
        check("event payload — timed: UTC instants, trimmed text",
              timed.startTime == "2026-08-26T01:00:00.000Z"
              && timed.endTime == "2026-08-26T02:00:00.000Z"
              && timed.title == "Sync" && timed.location == "HQ" && timed.allDay == false)
        let oneDay = calendarEventPayload(
            CalendarEventDraft(title: "Offsite", allDay: true, start: sept26, end: sept26, location: ""),
            calendar: sunFirst)
        check("event payload — all-day: local date, exclusive next-day end",
              oneDay.startTime == "2026-08-26T00:00:00.000Z"
              && oneDay.endTime == "2026-08-27T00:00:00.000Z" && oneDay.allDay)
        let twoDays = calendarEventPayload(
            CalendarEventDraft(title: "Offsite", allDay: true, start: sept26,
                               end: sept26.addingTimeInterval(86_400), location: ""),
            calendar: sunFirst)
        check("event payload — all-day: inclusive last day → exclusive end",
              twoDays.endTime == "2026-08-28T00:00:00.000Z")
        check("draft validity — title required, timed end after start",
              !calendarDraftIsValid(CalendarEventDraft(
                  title: " ", allDay: false, start: sept26, end: sept26.addingTimeInterval(60),
                  location: ""))
              && !calendarDraftIsValid(CalendarEventDraft(
                  title: "x", allDay: false, start: sept26, end: sept26, location: ""))
              && calendarDraftIsValid(CalendarEventDraft(
                  title: "x", allDay: true, start: sept26, end: sept26, location: "")))
        // The fixture's 오프사이트: 24T00Z … 25T00Z (all-day) opens as ONE day,
        // the 24th, in the editor — not the 25th, and not two days.
        let opened = calendarDraft(
            from: CalendarEventWire(
                id: "o", title: "오프사이트", startTime: "2026-07-24T00:00:00Z",
                endTime: "2026-07-25T00:00:00Z", location: nil, meetingLink: nil, allDay: true),
            calendar: sunFirst)
        check("draft from all-day event — exclusive end becomes the inclusive last day",
              opened.map { localDayKey($0.start, calendar: sunFirst) } == "2026-07-24"
              && opened.map { localDayKey($0.end, calendar: sunFirst) } == "2026-07-24"
              && opened?.allDay == true)
        check("draft from event — malformed time is nil, never a crash",
              calendarDraft(from: CalendarEventWire(
                  id: "b", title: "x", startTime: "nope", endTime: "nope", location: nil,
                  meetingLink: nil, allDay: false), calendar: sunFirst) == nil)
        let fresh = newCalendarDraft(on: sept26, now: sept26, calendar: sunFirst)
        check("new draft — next full hour, one hour long",
              sunFirst.component(.hour, from: fresh.start) == 11
              && fresh.end.timeIntervalSince(fresh.start) == 3600 && !fresh.allDay)
    }

    // Waiting on (2026-09-18): the wire decodes, and a row opens through the
    // live folder path as MY message on the right account.
    do {
        let resp = try? JSONDecoder().decode(
            WaitingOnResponse.self,
            from: Data(#"{"items":[{"gmailId":"g","threadId":"t","to":"Sarah <s@x.com>","subject":"S","sentAt":"2026-09-10T00:00:00.000Z","daysWaiting":8,"inbox":"li-1"}],"minDays":2}"#.utf8))
        let row = resp?.items.first?.asMailboxItem
        check("waiting on — decodes; row opens live on its account",
              resp?.minDays == 2 && resp?.items.first?.daysWaiting == 8
              && row?.gmailId == "g" && row?.inbox == "li-1" && row?.to == "Sarah <s@x.com>"
              && row?.receivedAt == "2026-09-10T00:00:00.000Z")
        check("waiting on — live mode flag covers folders and waiting-on only",
              ListMode.waitingOn.showsLiveMessages && ListMode.mailbox(.sent).showsLiveMessages
              && !ListMode.inbox.showsLiveMessages && !ListMode.calendar.showsLiveMessages)
    }

    check("day order — all-day first, then by start time",
          sortedForDay([
              ev("t2", "2026-08-26T08:00:00Z", "2026-08-26T09:00:00Z", allDay: false),
              ev("a", "2026-08-26T00:00:00Z", "2026-08-27T00:00:00Z", allDay: true),
              ev("t1", "2026-08-26T05:00:00Z", "2026-08-26T06:00:00Z", allDay: false),
          ]).map(\.id) == ["a", "t1", "t2"])
    // The chip's time label must not vanish on a plain (no-millis) ISO row —
    // fixtures and older clients write those, the API writes millis.
    check("event time label — plain ISO renders too",
          eventTimeLabel(startISO: "2026-08-26T05:00:00Z", endISO: "2026-08-26T06:30:00Z",
                         allDay: false, calendar: sunFirst) == "14:00–15:30"
          && eventTimeLabel(startISO: "2026-08-26T05:00:00.000Z",
                            endISO: "2026-08-26T06:30:00.000Z",
                            allDay: false, calendar: sunFirst) == "14:00–15:30")


    // Label categories (2026-08-27): the filter reads the SAME signal the
    // chip renders, so sidebar counts can never disagree with row labels.
    print("Label categories:")
    check("label — promotions matches only its category",
          LabelFilter.promotions.matches(.category("promotions"))
          && !LabelFilter.promotions.matches(.category("social"))
          && !LabelFilter.promotions.matches(.replied(3))
          && !LabelFilter.promotions.matches(nil))
    check("label — personal is Gmail's own definition (no category label)",
          LabelFilter.personal.matches(nil)
          && LabelFilter.personal.matches(.replied(6))
          && LabelFilter.personal.matches(.first)
          && !LabelFilter.personal.matches(.category("updates")))
    check("label — first contact is exact",
          LabelFilter.firstContact.matches(.first)
          && !LabelFilter.firstContact.matches(.replied(1))
          && !LabelFilter.firstContact.matches(nil))
    check("label — every category chip has a filter (gmail + judge families)",
          ["promotions", "social", "updates", "forums",
           "internal", "customer", "investor", "system"].allSatisfy { name in
              LabelFilter.allCases.contains { $0.matches(.category(name)) }
          })
    check("label — 회사 is the judge's internal verdict, and only that",
          LabelFilter.company.matches(.category("internal"))
          && !LabelFilter.company.matches(.category("social"))
          && !LabelFilter.company.matches(.replied(9)))
    check("label — a judge category is NOT 개인 (the claim excludes it)",
          !LabelFilter.personal.matches(.category("system")))
    // Reply axis (2026-09-14): its filter reads replyState, never the
    // relationship signal — and no other filter reads replyState.
    check("label — needsReply reads the reply axis only",
          LabelFilter.needsReply.matches(.category("customer"), replyState: "needsReply")
          && !LabelFilter.needsReply.matches(nil, replyState: "replied")
          && !LabelFilter.needsReply.matches(nil)
          && LabelFilter.customer.matches(.category("customer"), replyState: "needsReply"))
    do {
        let owed = try? JSONDecoder().decode(
            EmailContext.self,
            from: Data(#"{"emailDbId":"e","replyState":"needsReply"}"#.utf8))
        let older = try? JSONDecoder().decode(
            EmailContext.self, from: Data(#"{"emailDbId":"e"}"#.utf8))
        check("replyState — decoded when present, nil on an older server",
              owed?.replyState == "needsReply" && older?.replyState == nil)
        // Proactive drafts (2026-09-28): the row flag and the chip wording.
        let drafted = try? JSONDecoder().decode(
            EmailContext.self,
            from: Data(#"{"emailDbId":"e","replyState":"needsReply","draftReady":true}"#.utf8))
        check("draftReady — decoded when present, false on an older server",
              drafted?.draftReady == true && owed?.draftReady == false
              && older?.draftReady == false)
        check("reply chip — a waiting draft replaces 'needs reply', never 'answered'",
              ReplyStateChip.kind(state: "needsReply", draftReady: true) == .draftReady
              && ReplyStateChip.kind(state: "needsReply", draftReady: false) == .needsReply
              && ReplyStateChip.kind(state: "replied", draftReady: true) == .answered
              && ReplyStateChip.kind(state: "other", draftReady: true) == nil)
        func detail(_ json: String) -> EmailDetail? {
            try? JSONDecoder().decode(EmailDetail.self, from: Data(json.utf8))
        }
        check("prepared draft — trimmed when present, nil when blank or absent",
              detail(#"{"id":"e","proactiveDraft":"  3pm works.  "}"#)?.preparedDraft == "3pm works."
              && detail(#"{"id":"e","proactiveDraft":"   "}"#)?.preparedDraft == nil
              && detail(#"{"id":"e","proactiveDraft":null}"#)?.preparedDraft == nil
              && detail(#"{"id":"e"}"#) != nil
              && detail(#"{"id":"e"}"#)?.preparedDraft == nil)
    }

    print("Row signals + chronological inbox:")
    func ctx(_ json: String) -> EmailContext? {
        try? JSONDecoder().decode(EmailContext.self, from: Data(json.utf8))
    }
    check("signal — replied decodes",
          ctx(#"{"emailDbId":"x","signal":{"kind":"replied","count":6}}"#)?.signal
          == .replied(6))
    check("signal — category decodes",
          ctx(#"{"emailDbId":"x","signal":{"kind":"category","category":"promotions"}}"#)?
              .signal == .category("promotions"))
    check("signal — first decodes",
          ctx(#"{"emailDbId":"x","signal":{"kind":"first"}}"#)?.signal == .first)
    check("signal — unknown kind degrades to nil, row still decodes",
          {
              let c = ctx(#"{"emailDbId":"x","signal":{"kind":"astral"}}"#)
              return c != nil && c?.signal == nil
          }())
    check("signal — absent stays nil",
          ctx(#"{"emailDbId":"x"}"#)?.signal == nil)

    let chronoJSON = #"""
    {"tiers":{"PUSH":[
       {"id":"old","source":"email","sourceId":"e1","type":"email","title":"old",
        "tier":"PUSH","tierReason":null,"priority":5,"surfacedAt":"2026-08-20T00:00:00Z",
        "email":{"emailDbId":"d1","subject":null,"from":null,"snippet":null,
                 "receivedAt":"2026-08-20T09:00:00Z"}}],
      "SILENT":[
       {"id":"new","source":"email","sourceId":"e2","type":"email","title":"new",
        "tier":"SILENT","tierReason":null,"priority":1,
        "surfacedAt":"2026-08-26T00:00:00Z"}]},
     "summary":{"PUSH":1,"QUEUE":0,"SILENT":1,"AUTO":0,"total":2}}
    """#
    if let chrono = try? JSONDecoder().decode(FirewallResponse.self, from: Data(chronoJSON.utf8)) {
        // The SILENT row is NEWER (surfacedAt fallback) than the PUSH row's
        // receivedAt — chronology must beat lane loudness in the inbox.
        check("inbox — newest first across lanes, receivedAt/surfacedAt mixed",
              chrono.itemsByTime.map(\.id) == ["new", "old"])
    } else {
        check("inbox — chrono fixture decodes", false)
    }


    print("Calendar list:")
    // GET /api/calendar list envelope ({events}) decodes the wire subset.
    let calListJSON = """
    {"events":[{"id":"u1","title":"Offsite","description":null,"startTime":"2026-07-23T01:00:00.000Z",
    "endTime":"2026-07-23T02:00:00.000Z","location":"HQ","meetingLink":null,"color":null,
    "allDay":false,"googleId":"g1"}]}
    """
    if let list = try? JSONDecoder().decode(CalendarListResponse.self, from: Data(calListJSON.utf8)) {
        check("calendar list wire decodes", list.events.first?.title == "Offsite"
              && list.events.first?.location == "HQ")
    } else {
        check("calendar list wire decodes", false)
    }

    print("Text hygiene:")
    check("decodes the live-observed apostrophe entity",
          decodeHTMLEntities("We will alert you when it&#39;s up again")
              == "We will alert you when it's up again")
    check("decodes amp/lt/gt/quot",
          decodeHTMLEntities("a &amp; b &lt;c&gt; &quot;d&quot;") == "a & b <c> \"d\"")
    check("plain text passes through untouched", decodeHTMLEntities("plain") == "plain")
    check("ampersand-free fast path", decodeHTMLEntities("no entities here") == "no entities here")

    print("Self update:")
    check("release zip URL is tag-scoped",
          SelfUpdate.releaseZipURL(version: "0.4.1")?.absoluteString
              == "https://github.com/k08200/klorn/releases/download/desktop-v0.4.1/Klorn-macos.zip")
    check("translocated path detected",
          SelfUpdate.isTranslocated(bundlePath: "/private/var/folders/x/T/AppTranslocation/ID/d/Klorn.app"))
    check("real path not flagged", !SelfUpdate.isTranslocated(bundlePath: "/Applications/Klorn.app"))
    check("real bundle is its own install target",
          SelfUpdate.installTarget(bundlePath: "/Applications/Klorn.app",
                                   homeDirectory: "/Users/u", exists: { _ in false })
              == "/Applications/Klorn.app")
    check("translocated resolves to existing known location",
          SelfUpdate.installTarget(
              bundlePath: "/x/AppTranslocation/y/d/Klorn.app", homeDirectory: "/Users/u",
              exists: { $0 == "/Users/u/Applications/Klorn.app" })
              == "/Users/u/Applications/Klorn.app")
    check("translocated with no known install → nil (fallback path)",
          SelfUpdate.installTarget(bundlePath: "/x/AppTranslocation/y/d/Klorn.app",
                                   homeDirectory: "/Users/u", exists: { _ in false }) == nil)
    check("team id parsed from codesign output",
          SelfUpdate.parseTeamID("Format=app bundle\nTeamIdentifier=P89M32649C\n") == "P89M32649C")
    check("unset team id rejected", SelfUpdate.parseTeamID("TeamIdentifier=not set\n") == nil)
    // Relaunch must WAIT for the old pid — launching early loses to the
    // single-instance guard (observed live 2026-07-20: nobody left running).
    let relaunch = SelfUpdate.relaunchScript(pid: 123, appPath: "/Users/u/Applications/Klorn.app")
    check("relaunch waits on the old pid", relaunch.contains("kill -0 123"))
    check("relaunch opens the app after the wait",
          relaunch.hasSuffix("/usr/bin/open \"/Users/u/Applications/Klorn.app\""))
    check("relaunch quotes embedded double-quotes",
          SelfUpdate.relaunchScript(pid: 1, appPath: "/x/\"odd\"/K.app")
              .contains("open \"/x/\\\"odd\\\"/K.app\""))

    check("swap: copy ok → installed",
          SelfUpdate.swapResult(copySucceeded: true, restoreSucceeded: false) == .installed)
    check("swap: copy failed, restore ok → previous app restored",
          SelfUpdate.swapResult(copySucceeded: false, restoreSucceeded: true) == .restoredPrevious)
    check("swap: copy failed, restore failed → previous app stranded",
          SelfUpdate.swapResult(copySucceeded: false, restoreSucceeded: false) == .previousAppStranded)
    check("swap backup sits next to the target",
          SelfUpdate.backupPath(forTarget: "/Applications/Klorn.app")
              == "/Applications/Klorn.app.updating")
    check("stranded: backup only → a new update must not run",
          SelfUpdate.previousAppOnlyInBackup(targetExists: false, backupExists: true))
    check("stale backup next to an installed app → update may run",
          !SelfUpdate.previousAppOnlyInBackup(targetExists: true, backupExists: true))
    check("no backup → update may run",
          !SelfUpdate.previousAppOnlyInBackup(targetExists: true, backupExists: false)
              && !SelfUpdate.previousAppOnlyInBackup(targetExists: false, backupExists: false))
    for lang in L10n.shipped {
        let body = L10n.value("update.restoreFailed.body", language: lang)
        check("restore-failed body (\(lang)) names the path slot", body?.contains("%@") == true)
    }

    print("Calendar write:")
    var utcCal = Calendar(identifier: .gregorian)
    utcCal.timeZone = TimeZone(identifier: "UTC")!
    let draft = EventDraft(
        title: "Sync with Sarah", startTime: "2026-07-21T05:00:00.000Z",
        endTime: "2026-07-21T06:00:00.000Z", location: "Zoom", attendees: nil)
    check("draft label = title · time · location",
          eventDraftLabel(draft, calendar: utcCal) == "Sync with Sarah · 05:00–06:00 · Zoom")
    check("draft label omits missing location",
          eventDraftLabel(
              EventDraft(title: "T", startTime: "2026-07-21T05:00:00.000Z",
                         endTime: "2026-07-21T06:00:00.000Z", location: nil, attendees: nil),
              calendar: utcCal) == "T · 05:00–06:00")
    check("draft label survives malformed time",
          eventDraftLabel(
              EventDraft(title: "T", startTime: "not-a-date", endTime: "nope", location: nil, attendees: nil),
              calendar: utcCal) == "T")
    let draftTurn = try? JSONDecoder().decode(ChatTurnResponse.self, from: Data("""
    {"reply":"일정 잡을까요?","eventDraft":{"title":"Sync","startTime":"2026-07-21T05:00:00Z",
    "endTime":"2026-07-21T06:00:00Z","location":null}}
    """.utf8))
    check("turn decodes an event draft", draftTurn?.eventDraft?.title == "Sync")
    // A chat card saves with everything it carries (calendar plan F8): all-day,
    // reminder, notes and the draft id the API saves once on.
    let allDayTurn = try? JSONDecoder().decode(ChatTurnResponse.self, from: Data("""
    {"reply":"ok","eventDraft":{"title":"Rent","startTime":"2027-06-01","endTime":"2027-06-02",
    "allDay":true,"reminderMinutes":900,"description":"Pay rent","draftId":"d-1"}}
    """.utf8))
    let allDayDraft = allDayTurn?.eventDraft
    check("turn decodes an all-day card with its reminder, notes and draft id",
          allDayDraft?.allDay == true && allDayDraft?.reminderMinutes == 900
              && allDayDraft?.details == "Pay rent" && allDayDraft?.draftId == "d-1")
    check("all-day card label says all day, not a midnight time",
          allDayDraft.map { eventDraftLabel($0, calendar: utcCal) } == "Rent · \(L("calendar.allDay"))")
    let saveJSON = allDayDraft.flatMap { try? JSONEncoder().encode(ChatEventSaveBody($0)) }
    let saved = saveJSON.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    check("saving a chat card posts allDay, reminderMinutes, description and draftId",
          saved?["allDay"] as? Bool == true && saved?["reminderMinutes"] as? Int == 900
              && saved?["description"] as? String == "Pay rent" && saved?["draftId"] as? String == "d-1")
    check("a date-only card value reads as its UTC midnight; instants stay as they are",
          EventComposerRules.instantISO("2027-06-01") == "2027-06-01T00:00:00Z"
              && EventComposerRules.instantISO("2027-06-01T09:00:00+09:00") == "2027-06-01T09:00:00+09:00"
              && EventComposerRules.instantISO("2027/06/01") == "2027/06/01")
    if let seoul = TimeZone(identifier: "Asia/Seoul"), let la = TimeZone(identifier: "America/Los_Angeles"),
       let s0 = CalendarGridRules.parseISO("2027-06-01T00:00:00Z"),
       let e0 = CalendarGridRules.parseISO("2027-06-02T00:00:00Z"),
       let e2 = CalendarGridRules.parseISO("2027-06-04T00:00:00Z") {
        func dayKey(_ date: Date, _ zone: TimeZone) -> String {
            var cal = Calendar(identifier: .gregorian)
            cal.timeZone = zone
            let c = cal.dateComponents([.year, .month, .day], from: date)
            return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
        }
        let one = EventComposerRules.allDayDays(start: s0, endExclusive: e0, zone: la)
        let three = EventComposerRules.allDayDays(start: s0, endExclusive: e2, zone: seoul)
        check("an all-day card opens on its own date in any zone (exclusive end → last day)",
              dayKey(one.start, la) == "2027-06-01" && dayKey(one.end, la) == "2027-06-01"
                  && dayKey(three.start, seoul) == "2027-06-01" && dayKey(three.end, seoul) == "2027-06-03")
    } else {
        check("an all-day card opens on its own date in any zone (exclusive end → last day)", false)
    }
    check("the V2 panel card labels an all-day card all day, not 00:00–00:00",
          allDayDraft.map { ChatEventDraftCardView.timeLabel($0, calendar: utcCal) } == L("calendar.allDay"))
    let savedTurn = try? JSONDecoder().decode(ChatTurnResponse.self, from: Data("""
    {"reply":"ok","eventDraft":{"title":"Rent","startTime":"2027-06-01","endTime":"2027-06-02",
    "allDay":true,"draftId":"d-1","savedEventId":"ev-1","timeZone":"America/Los_Angeles"}}
    """.utf8))
    check("a card the API marked saved reads Saved and offers no second save",
          savedTurn?.eventDraft.map(ChatEventDraftCardView.isSaved) == true
              && allDayDraft.map(ChatEventDraftCardView.isSaved) == false)
    let savedBodyJSON = savedTurn?.eventDraft.flatMap { try? JSONEncoder().encode(ChatEventSaveBody($0)) }
    let savedBody = savedBodyJSON.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    check("a save body never carries the card's savedEventId or timeZone",
          savedBody != nil && savedBody?["savedEventId"] == nil && savedBody?["timeZone"] == nil)
    let plainSaveJSON = try? JSONEncoder().encode(ChatEventSaveBody(draft))
    let plainSave = plainSaveJSON.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    check("a card without them leaves the keys out",
          plainSave != nil && plainSave?["draftId"] == nil && plainSave?["allDay"] == nil
              && plainSave?["reminderMinutes"] == nil)
    check("turn without a draft stays nil-draft",
          (try? JSONDecoder().decode(ChatTurnResponse.self,
                                     from: Data(#"{"reply":"ok"}"#.utf8)))?.eventDraft == nil)

    print("Agent activity:")
    let taJSON = """
    {"executed":[],"rejected":[],"urgent":[],"sinceUtc":"2026-07-19T00:00:00Z",
    "pending":[{"id":"p1","toolName":"send_email","summary":"[확인 필요] send_email",
    "conversationId":"c1","at":"2026-07-03T18:35:54Z"}],
    "totals":{"executed":0,"rejected":0,"pending":1,"urgent":0}}
    """
    if let ta = try? JSONDecoder().decode(TodayActions.self, from: Data(taJSON.utf8)) {
        check("today-actions decodes subset",
              ta.totals.pending == 1 && ta.pending.first?.toolName == "send_email")
    } else {
        check("today-actions decodes", false)
    }

    print("Assistant:")
    check("send allowed for normal text", canSendChat("what matters today?", busy: false))
    check("send blocked while a turn is in flight", !canSendChat("hi", busy: true))
    check("send blocked for blank text", !canSendChat("   \n ", busy: false))
    check("send blocked beyond the server cap",
          !canSendChat(String(repeating: "x", count: 4001), busy: false))
    let turnJSON = #"{"reply":"Here's what matters.","eventDraft":null}"#
    let turn = try? JSONDecoder().decode(ChatTurnResponse.self, from: Data(turnJSON.utf8))
    check("turn response decodes without error field",
          turn?.reply == "Here's what matters." && turn?.error == nil)
    let errTurn = try? JSONDecoder().decode(
        ChatTurnResponse.self,
        from: Data(#"{"reply":"(partial)","error":"provider timeout"}"#.utf8))
    check("turn response carries the error", errTurn?.error == "provider timeout")

    print("Commitments:")
    // The API returns a WRAPPER — {"commitments":[...]} — not a bare array
    // (decoding the bare array silently failed in prod: infinite spinner,
    // 2026-07-20). This fixture mirrors the real wire shape.
    let cJSON = """
    {"commitments":[{"id":"c1","title":"I'll send the SOW","owner":"USER","counterpartyName":"Sarah",
    "counterpartyEmail":"s@co.com","dueText":"by Friday","status":"OPEN","confidence":0.9},
    {"id":"c2","title":"They'll confirm budget","owner":"COUNTERPARTY","counterpartyName":null,
    "counterpartyEmail":"cfo@co.com","dueText":null,"status":"OPEN"},
    {"id":"c3","title":"orphan promise","owner":null,"counterpartyName":null,
    "counterpartyEmail":null,"dueText":null,"status":"OPEN"}]}
    """
    if let cs = (try? JSONDecoder().decode(CommitmentsResponse.self, from: Data(cJSON.utf8)))?
        .commitments {
        check("commitments decode subset", cs.count == 3 && cs[0].title == "I'll send the SOW")
        let groups = commitmentGroups(cs)
        check("counterparty promises → waiting-on", groups.waitingOn.map(\.id) == ["c2"])
        check("user + unknown owner → I-owe", groups.iOwe.map(\.id) == ["c1", "c3"])
        check("counterparty label prefers name", cs[0].counterpartyLabel == "Sarah")
        check("counterparty label falls back to email", cs[1].counterpartyLabel == "cfo@co.com")
        check("counterparty label nil when absent", cs[2].counterpartyLabel == nil)
    } else {
        check("commitments decode", false)
    }

    print("Mailbox search:")
    check("2+ chars activates search", isSearchActive("re"))
    check("1 char does not", !isSearchActive("r"))
    check("whitespace-padded 1 char does not", !isSearchActive("  r  "))
    check("blank does not", !isSearchActive("   "))
    let searchJSON = """
    {"emails":[{"id":"e9","from":"Boss <b@co.com>","subject":"Deal","snippet":"can you…",
    "date":"2026-07-19","isRead":false,"linkedInboxAccountId":"li-1","extraField":123}],
    "total":1,"source":"gmail","unread":1,"page":1}
    """
    if let sr = try? JSONDecoder().decode(EmailSearchResponse.self, from: Data(searchJSON.utf8)) {
        check("search response decodes subset", sr.total == 1 && sr.emails.first?.subject == "Deal")
        check("search row tolerates unknown fields", sr.emails.first?.isRead == false)
        check("search row carries its inbox id", sr.emails.first?.linkedInboxAccountId == "li-1")
    } else {
        check("search response decodes", false)
    }

    print("Sections & mode:")
    check("unknown attention mode decodes as BASIC (fail-closed)",
          AttentionMode(rawValue: "WEIRD") == nil
          && (AttentionMode(rawValue: "AUTO") ?? .basic) == .auto)

    print("Tier v2 lanes:")
    check("exactly five lanes; retired AUTO is not one of them",
          Tier.allCases == [.push, .meeting, .queue, .info, .silent]
          && Tier(rawValue: "AUTO") == nil)
    check("the five live lanes always show",
          Tier.visibleOrder(counts: { _ in 0 }) == [.push, .meeting, .queue, .info, .silent]
          && Tier.visibleOrder(counts: { _ in 1 }) == [.push, .meeting, .queue, .info, .silent])
    if let t = try? JSONDecoder().decode([Tier].self, from: Data(#"["AUTO","CALL"]"#.utf8)) {
        check("legacy AUTO/unknown lane strings decode as QUEUE", t == [.queue, .queue])
    } else {
        check("legacy AUTO/unknown lane strings decode as QUEUE", false)
    }
    // Two-level sidebar (founder 2026-08-20): action lanes primary, filed
    // lanes behind one disclosure — MEETING earns its row with items.
    check("sidebar defaults to PUSH/QUEUE primary; filed = INFO+SILENT",
          Tier.sidebarLanes(counts: { _ in 0 })
              == Tier.SidebarLanes(primary: [.push, .queue], filed: [.info, .silent], filedTotal: 0))
    check("MEETING becomes primary only while it holds items",
          Tier.sidebarLanes(counts: { $0 == .meeting ? 2 : 0 }).primary
              == [.push, .meeting, .queue])
    check("filed total sums its lanes",
          Tier.sidebarLanes(counts: { [.info: 4, .silent: 91][$0] ?? 0 })
              == Tier.SidebarLanes(
                  primary: [.push, .queue], filed: [.info, .silent], filedTotal: 95))
    check("guide teaches the five live lanes",
          Tier.coreOrder == [.push, .meeting, .queue, .info, .silent])
    // A v1 server's summary (no MEETING/INFO keys) must still decode.
    let v1Summary = """
    {"SILENT":1,"QUEUE":2,"PUSH":3,"AUTO":4,"total":10}
    """
    if let sum = try? JSONDecoder().decode(FirewallSummary.self, from: Data(v1Summary.utf8)) {
        check("v1 summary decodes; absent v2 lanes count zero",
              sum.count(for: .meeting) == 0 && sum.count(for: .info) == 0
              && sum.count(for: .push) == 3)
        check("a bare summary ignores the retired AUTO count", sum.count(for: .queue) == 2)
    } else {
        check("v1 summary decodes", false)
    }

    print("IMAP mailboxes:")
    // GET /api/naver-imap/status wire (routes/imap-connect.ts).
    let imapJSON = """
    {"connected":true,"email":"me@naver.com","host":"imap.naver.com:993",
    "accounts":[{"email":"me@naver.com","host":"imap.naver.com:993",
    "connectedAt":"2026-08-17T00:00:00.000Z","lastSyncedAt":null,"needsReconnect":false}]}
    """
    if let imap = try? JSONDecoder().decode(ImapStatusResponse.self, from: Data(imapJSON.utf8)) {
        let accounts = imap.resolvedAccounts(fallbackEmail: nil)
        check("imap status decodes its accounts", accounts.count == 1 && accounts[0].email == "me@naver.com")
        check("null lastSyncedAt is tolerated", accounts[0].lastSyncedAt == nil)
    } else {
        check("imap status decodes", false)
    }
    // An older server sent only {connected, email} — keep showing the mailbox.
    let legacyImap = ImapStatusResponse(connected: true, accounts: nil)
    check("legacy single-account shape still lists one mailbox",
          legacyImap.resolvedAccounts(fallbackEmail: "old@naver.com").count == 1)
    check("disconnected legacy shape lists nothing",
          ImapStatusResponse(connected: false, accounts: nil)
              .resolvedAccounts(fallbackEmail: "old@naver.com").isEmpty)
    check("provider labels are human, unknown falls back",
          providerLabel("GOOGLE") == "Gmail" && providerLabel("naver") == "Naver"
          && providerLabel(nil) == L("inbox.provider.generic")
          && providerLabel("WEIRD") == L("inbox.provider.generic"))
    // The connect form must not fire a request that the server will only
    // reject: blank/short password, or an address that smuggles a second one.
    check("connect form accepts a plain mailbox + app password",
          canSubmitImapConnect(email: "me@naver.com", password: "abcd1234"))
    check("connect form rejects blank/short password",
          !canSubmitImapConnect(email: "me@naver.com", password: "")
          && !canSubmitImapConnect(email: "me@naver.com", password: "ab"))
    check("connect form rejects a malformed or multi address",
          !canSubmitImapConnect(email: "menaver.com", password: "abcd1234")
          && !canSubmitImapConnect(email: "me@naver", password: "abcd1234")
          && !canSubmitImapConnect(email: "a@naver.com, b@evil.com", password: "abcd1234")
          && !canSubmitImapConnect(email: "", password: "abcd1234"))

    print("Multi-inbox:")
    // GET /api/email/inboxes wire (routes/email.ts): the primary row has a
    // NULL id; linked rows carry the LinkedInboxAccount id.
    let inboxJSON = """
    {"inboxes":[{"id":null,"email":"me@co.com","kind":"primary","needsReconnect":false},
    {"id":"li-1","email":"side.acct@gmail.com","kind":"linked","needsReconnect":true}]}
    """
    if let inboxResp = try? JSONDecoder().decode(InboxesResponse.self, from: Data(inboxJSON.utf8)) {
        let two = inboxResp.inboxes
        check("inboxes wire decodes", two.count == 2 && two[0].id == nil && two[1].needsReconnect)
        check("primary selection value is \"primary\"", two[0].selectionValue == "primary")
        check("absent provider decodes as nil (older server)", two[0].provider == nil)
        check("selector label — all", inboxSelectorLabel(selected: "all", inboxes: two) == L("mail.allInboxes"))
        check("selector label — short name of the selection",
              inboxSelectorLabel(selected: "primary", inboxes: two) == "me"
              && inboxSelectorLabel(selected: "li-1", inboxes: two) == "side.acct")
        check("selector label — stale id reads as all",
              inboxSelectorLabel(selected: "gone", inboxes: two) == L("mail.allInboxes"))
        check("row badge maps null → primary", inboxRowBadge(linkedId: nil, inboxes: two) == "me")
        check("row badge maps a linked id", inboxRowBadge(linkedId: "li-1", inboxes: two) == "side.acct")
        check("row badge hidden with one inbox", inboxRowBadge(linkedId: nil, inboxes: [two[0]]) == nil)
    } else {
        check("inboxes wire decodes", false)
    }
    check("inbox param — all omits", inboxQueryParam(selected: "all") == nil)
    check("inbox param — primary passes", inboxQueryParam(selected: "primary") == "primary")
    check("inbox param — linked id passes", inboxQueryParam(selected: "li-1") == "li-1")
    check("search path scopes to the inbox",
          emailSearchPath(query: "deal", selectedInbox: "primary")
              == "/api/email?search=deal&inbox=primary")
    check("search path omits all-inboxes scope",
          emailSearchPath(query: "deal", selectedInbox: "all") == "/api/email?search=deal")
    check("firewall path — all unscoped, carries lang",
          firewallPath(selected: "all", lang: "ko") == "/api/inbox/firewall?lang=ko")
    check("firewall path — primary scoped, carries lang",
          firewallPath(selected: "primary", lang: "ko")
              == "/api/inbox/firewall?inbox=primary&lang=ko")
    check("firewall path — linked id scoped (hyphen encoded), carries lang",
          firewallPath(selected: "li-1", lang: "zh") == "/api/inbox/firewall?inbox=li%2D1&lang=zh")
    // Reader language: server-composed reasons follow the app UI language
    // (AppLanguage / -klorn.appLanguage), not the stored notification language.
    check("email detail path carries lang",
          emailDetailPath(id: "e1", lang: "ko") == "/api/email/e1?lang=ko")
    check("lang for every AppLanguage is its UI code",
          AppLanguage.allCases.filter { $0 != .system }.allSatisfy {
              firewallPath(selected: "all", lang: L10n.resolvedCode(override: $0))
                  == "/api/inbox/firewall?lang=\($0.rawValue)"
          })
    check("lang for system language resolves to a shipped code",
          L10n.resolvedCode(override: .system, preferred: ["ko-KR"], available: ["en", "ko"]) == "ko")
    check("lang value is encoded, never raw",
          langQueryItem("a&b") == "lang=a%26b")
    let replyReasonJSON = Data(#"{"id":"e1","needsReply":true,"needsReplyReason":"action_items_present","needsReplyReasonText":"처리할 요청이 들어 있음"}"#.utf8)
    let replyReasonDetail = try? JSONDecoder().decode(EmailDetail.self, from: replyReasonJSON)
    check("email detail decodes the reader-language reply reason, keeps the code apart",
          replyReasonDetail?.needsReplyReasonText == "처리할 요청이 들어 있음"
              && replyReasonDetail?.needsReplyReason == "action_items_present")
    let olderServerJSON = Data(#"{"id":"e1","needsReplyReason":"action_items_present"}"#.utf8)
    check("email detail from an older server decodes with no reply-reason text",
          (try? JSONDecoder().decode(EmailDetail.self, from: olderServerJSON))
              .map { $0.needsReplyReasonText == nil } == true)
    // Folders: "all" is EXPLICIT (the server's folder default is the primary),
    // and the page token rides along verbatim.
    check("mailbox path — all is explicit",
          mailboxPath(box: .sent, selectedInbox: "all") == "/api/email/mailbox/sent?inbox=all")
    check("mailbox path — blank selection is all",
          mailboxPath(box: .drafts, selectedInbox: "") == "/api/email/mailbox/drafts?inbox=all")
    check("mailbox path — linked id + page token",
          mailboxPath(box: .archived, selectedInbox: "li-1", pageToken: "tok 2")
              == "/api/email/mailbox/archived?inbox=li-1&pageToken=tok%202")
    check("mailbox item query — row from an older server reads as primary",
          mailboxItemQuery(inbox: nil) == "?inbox=primary")
    check("mailbox item query — linked id (hyphen encoded)",
          mailboxItemQuery(inbox: "li-1") == "?inbox=li%2D1")
    check("inbox display label falls back by kind",
          inboxDisplayLabel(email: nil, kind: "primary") == L("mail.inboxPrimary")
          && inboxDisplayLabel(email: nil, kind: "linked") == L("mail.inboxLinked")
          && inboxDisplayLabel(email: "a@b.c", kind: "linked") == "a@b.c")
    check("inbox short name splits + caps",
          inboxShortName("averylongalias.mail@x.io") == "averylongalias"
          && inboxShortName(nil) == nil && inboxShortName("@x.io") == nil)

    print("Auto update check:")
    // Quiet background cadence: first run always checks; then every 6h.
    let t0 = Date(timeIntervalSince1970: 1_000_000)
    check("never checked → due", AppModel.updateCheckDue(now: t0, last: nil))
    check("5h later → not due",
          !AppModel.updateCheckDue(now: t0.addingTimeInterval(5 * 3600), last: t0))
    check("6h later → due",
          AppModel.updateCheckDue(now: t0.addingTimeInterval(6 * 3600), last: t0))
    check(
        "panel interval: 10min after check → not due",
        !AppModel.updateCheckDue(
            now: t0.addingTimeInterval(10 * 60), last: t0,
            intervalSeconds: AppModel.updateCheckPanelIntervalMinutes * 60))
    check(
        "panel interval: 15min after check → due",
        AppModel.updateCheckDue(
            now: t0.addingTimeInterval(15 * 60), last: t0,
            intervalSeconds: AppModel.updateCheckPanelIntervalMinutes * 60))

    print("Shortcut:")
    check("default toggle displays as ⌥⌘K", ShortcutFormat.display(.defaultToggle) == "⌥⌘K")
    check("NS flags → carbon modifiers",
          ShortcutFormat.carbonModifiers(from: [.command, .option]) == UInt32(cmdKey | optionKey))
    check("control+shift maps both",
          ShortcutFormat.carbonModifiers(from: [.control, .shift]) == UInt32(controlKey | shiftKey))
    check("a command shortcut is valid", ShortcutFormat.isValid(carbonModifiers: UInt32(cmdKey)))
    check("shift-only is rejected", !ShortcutFormat.isValid(carbonModifiers: UInt32(shiftKey)))
    check("no modifier is rejected", !ShortcutFormat.isValid(carbonModifiers: 0))
    check("glyph order is ⌃⌥⇧⌘",
          ShortcutFormat.modifierSymbols(UInt32(cmdKey | shiftKey | optionKey | controlKey)) == "⌃⌥⇧⌘")
    check("named key label", ShortcutFormat.keyLabel(UInt32(kVK_Space)) == "Space")
    check("custom shortcut round-trips display",
          ShortcutFormat.display(Shortcut(keyCode: UInt32(kVK_ANSI_J),
                                          carbonModifiers: UInt32(controlKey | cmdKey))) == "⌃⌘J")
    check("settings default shortcut is ⌥⌘K",
          AppSettings.resolveShortcut(nil) == .defaultToggle)
    check("settings restores a stored shortcut",
          AppSettings.resolveShortcut(["keyCode": 38, "carbonModifiers": UInt32(cmdKey)])
              == Shortcut(keyCode: 38, carbonModifiers: UInt32(cmdKey)))

    print("Single instance:")
    // A second launch must defer to the running one (the "two stacked bars"
    // bug) — but only for a real bundle; unbundled `swift run` (nil id) never
    // defers so the harness/dev loop keeps working.
    check("defers when another instance is running",
          Entry.shouldDeferToExistingInstance(bundleID: "ai.klorn.desktop", otherInstanceCount: 1))
    check("launches when it's the only instance",
          !Entry.shouldDeferToExistingInstance(bundleID: "ai.klorn.desktop", otherInstanceCount: 0))
    check("unbundled run never defers",
          !Entry.shouldDeferToExistingInstance(bundleID: nil, otherInstanceCount: 2))

    print("Snooze options:")
    // The snooze menus offer the same four options everywhere, each with a
    // concrete future resurface time.
    check("snooze menu = all four options",
          SnoozeOption.allCases.map(\.rawValue) == ["oneHour", "thisEvening", "tomorrow", "nextWeek"])
    check("snooze menu labels are human",
          SnoozeOption.allCases.map(\.label)
              == [L("snooze.oneHour"), L("snooze.thisEvening"), L("snooze.tomorrow"), L("snooze.nextWeek")])
    check("snooze resurfaces in the future",
          SnoozeOption.oneHour.resurface(from: noonJan1, calendar: cal) > noonJan1)

    print("Usage gauge:")
    // /api/billing/models usage → the AI usage meter in Settings ▸ Accounts.
    let usageJSON = #"{"usage":{"rpmUsed":3,"rpmCap":15,"dailyUsed":137,"dailyCap":500,"dailyResetAt":"2026-07-17T00:00:00.000Z"}}"#
    if let status = try? JSONDecoder().decode(BillingStatusWire.self, from: Data(usageJSON.utf8)) {
        check("usage wire decodes", status.usage.dailyUsed == 137 && status.usage.dailyCap == 500)
    } else {
        check("usage wire decodes", false)
    }
    check("usage fill fraction", usageFillFraction(used: 250, cap: 500) == 0.5)
    check("usage fill clamps over-cap", usageFillFraction(used: 900, cap: 500) == 1.0)
    check("usage fill safe on zero cap", usageFillFraction(used: 10, cap: 0) == 0)
    check("usage label", usageLabel(used: 137, cap: 500) == "137 / 500 today")

    // Card footer "Show all N" mirrors the reference video's session link:
    // only when more items wait behind the current card, N = total queued.
    check("show-all label counts the whole queue", showAllLabel(pendingCount: 2) == "Show all 3")
    check("show-all hidden with an empty queue", showAllLabel(pendingCount: 0) == nil)

    print("Meeting banner plan:")
    // Lead-window planner: surface the FIRST upcoming event whose start is
    // within leadMinutes, once per event id — never one that already started,
    // never twice, never outside the window.
    func event(_ id: String, minutesAway: Int) -> CalendarEventWire {
        let fmt = ISO8601DateFormatter()
        fmt.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let now = fmt.date(from: "2026-07-16T09:00:00.000Z")!
        let start = now.addingTimeInterval(Double(minutesAway) * 60)
        return CalendarEventWire(
            id: id, title: id,
            startTime: fmt.string(from: start),
            endTime: fmt.string(from: start.addingTimeInterval(1800)),
            location: nil, meetingLink: nil, allDay: false)
    }
    let planNow = ISO8601DateFormatter().date(from: "2026-07-16T09:00:00Z")!
    check("inside the lead window → surfaces",
          meetingAlertPlan(now: planNow, events: [event("m1", minutesAway: 8)],
                          leadMinutes: 10, shown: [])?.id == "m1")
    check("too early → nil",
          meetingAlertPlan(now: planNow, events: [event("m2", minutesAway: 45)],
                          leadMinutes: 10, shown: []) == nil)
    check("already started → nil",
          meetingAlertPlan(now: planNow, events: [event("m3", minutesAway: -5)],
                          leadMinutes: 10, shown: []) == nil)
    check("already shown → nil",
          meetingAlertPlan(now: planNow, events: [event("m4", minutesAway: 8)],
                          leadMinutes: 10, shown: ["m4"]) == nil)
    check("earliest qualifying event wins",
          meetingAlertPlan(now: planNow, events: [event("m6", minutesAway: 9), event("m5", minutesAway: 4)],
                          leadMinutes: 10, shown: [])?.id == "m5")
    check("all-day events never interrupt", {
        var allDay = event("m7", minutesAway: 5)
        allDay = CalendarEventWire(id: allDay.id, title: allDay.title, startTime: allDay.startTime,
                                   endTime: allDay.endTime, location: nil, meetingLink: nil, allDay: true)
        return meetingAlertPlan(now: planNow, events: [allDay], leadMinutes: 10, shown: []) == nil
    }())

    check("start times parse with or without fractional seconds",
          meetingStart("2026-07-16T09:10:00.000Z") != nil && meetingStart("2026-07-16T09:10:00Z") != nil
          && meetingStart("nope") == nil)

    print("Meeting links:")
    // meetingLink is invite data anyone can set. Only an absolute https URL with
    // a host and no userinfo is ever opened (mirror of web safeMeetingHref).
    check("https link → allowed",
          MeetingLink.safeURL("https://meet.google.com/abc")?.absoluteString
              == "https://meet.google.com/abc")
    check("upper-case scheme and host → allowed",
          MeetingLink.safeURL("HTTPS://Zoom.us/j/1")?.absoluteString.lowercased()
              == "https://zoom.us/j/1")
    check("zoom join link keeps its query",
          MeetingLink.safeURL("https://us02web.zoom.us/j/123?pwd=abc")?.absoluteString
              == "https://us02web.zoom.us/j/123?pwd=abc")
    let refusedLinks: [(String, String?)] = [
        ("http", "http://meet.google.com/abc"),
        ("javascript:", "javascript:alert(1)"),
        ("data:", "data:text/html,<script>alert(1)</script>"),
        ("file:", "file:///etc/passwd"),
        ("zoommtg:", "zoommtg://zoom.us/join?confno=1"),
        ("msteams:", "msteams://teams.microsoft.com/l/meetup-join/x"),
        ("ftp:", "ftp://example.com/x"),
        ("user:pass@", "https://user:pass@host/"),
        ("user@", "https://user@host/"),
        ("host look-alike userinfo", "https://meet.google.com@evil.example/abc"),
        ("nil", nil),
        ("empty", ""),
        ("leading whitespace", " https://x.example/"),
        ("trailing whitespace", "https://x.example/ "),
        ("leading tab", "\thttps://x.example/"),
        ("embedded newline", "https://x.exa\nmple/"),
        ("relative path", "/x"),
        ("scheme-relative", "//evil.example/x"),
        ("no scheme", "meet.google.com/abc"),
        ("https without a host", "https:evil.example"),
    ]
    for (label, raw) in refusedLinks {
        check("refused: \(label)", MeetingLink.safeURL(raw) == nil)
    }
    // IDNA is Foundation's and may differ across macOS releases: opening the
    // punycode https form or refusing are both safe; anything else is not.
    let idnLink = MeetingLink.safeURL("https://bücher.example/room")
    check("IDN host → punycode https or refused",
          idnLink == nil || idnLink?.absoluteString == "https://xn--bcher-kva.example/room")
    check("punycode host → allowed as-is",
          MeetingLink.safeURL("https://xn--bcher-kva.example/room")?.absoluteString
              == "https://xn--bcher-kva.example/room")

    print("Launch at login:")
    // Only a packaged .app can register as a login item (SMAppService needs a
    // bundle); the unbundled `swift run` must degrade to a visible explanation,
    // never a silent no-op toggle.
    check("available for a bundled app", LoginItem.availability(hasBundleId: true) == .available)
    check("unbundled run explains itself",
          LoginItem.availability(hasBundleId: false)
              == .unavailable(reason: L("prefs.launchAtLogin.unavailable.value")))

    print("Update check:")
    // Tag comparison: strict semver on the desktop-v prefix; equal or older
    // tags are "up to date", malformed tags never claim an update exists.
    check("newer tag → update", UpdateCheck.compare(current: "0.2.2", latestTag: "desktop-v0.3.0") == .updateAvailable("0.3.0"))
    check("same tag → up to date", UpdateCheck.compare(current: "0.2.2", latestTag: "desktop-v0.2.2") == .upToDate)
    check("older tag → up to date", UpdateCheck.compare(current: "0.3.0", latestTag: "desktop-v0.2.2") == .upToDate)
    check("minor beats patch", UpdateCheck.compare(current: "0.2.9", latestTag: "desktop-v0.3.0") == .updateAvailable("0.3.0"))
    check("malformed tag → unknown", UpdateCheck.compare(current: "0.2.2", latestTag: "v1") == .unknown)
    check("dev build → unknown", UpdateCheck.compare(current: "dev", latestTag: "desktop-v9.9.9") == .unknown)

    print("Support tools:")
    // Restart is a support tool: listed only when the App & support
    // disclosure (Settings ▸ General) is Option-clicked. Pure flag check.
    check("Restart is revealed only with Option held",
          MaintenanceDisclosure.isRevealGesture([.option])
          && MaintenanceDisclosure.isRevealGesture([.option, .command])
          && !MaintenanceDisclosure.isRevealGesture([])
          && !MaintenanceDisclosure.isRevealGesture([.command]))
    check("accessibility action reveals support tools",
          MaintenanceDisclosure.revealed == .init(expanded: true, supportTools: true))
    // A plain click never shows Restart /
    // connection status; an Option-click does, and collapsing hides them.
    let closed = MaintenanceDisclosure.State(expanded: false, supportTools: false)
    let plain = MaintenanceDisclosure.toggled(closed, optionHeld: false)
    let revealed = MaintenanceDisclosure.toggled(closed, optionHeld: true)
    check("plain click opens App & support without support tools",
          plain == .init(expanded: true, supportTools: false))
    check("Option-click reveals support tools (also when already open)",
          revealed == .init(expanded: true, supportTools: true)
          && MaintenanceDisclosure.toggled(plain, optionHeld: true) == revealed)
    check("collapsing hides support tools again",
          MaintenanceDisclosure.toggled(revealed, optionHeld: false) == closed
          && MaintenanceDisclosure.toggled(revealed, optionHeld: true) == closed)

    print("PKCE + relay + TLS (security audit 2026-07-20):")
    // Challenge must match the server's createHash("sha256").digest("base64url").
    check("PKCE challenge matches server digest",
          PKCE.challenge(for: "test-verifier") == "JBbiqONGWPaAmwXk_8bT6UnlPfrn65D32eZlJS-zGG0")
    let pkce = PKCE.generate()
    check("PKCE verifier is 32 bytes base64url (43 chars, no padding)",
          pkce.verifier.count == 43 && !pkce.verifier.contains("=")
          && pkce.challenge == PKCE.challenge(for: pkce.verifier))
    check("login URL carries nonce + relay scheme",
          AuthFlow.loginURL(apiBase: base, nonce: "n1")
          == "\(base)/api/auth/google/login?source=desktop&nonce=n1&appScheme=klorn")
    check("relay URL → code",
          AuthFlow.relayCode(from: URL(string: "klorn://oauth-callback?code=abc")!) == "abc")
    check("wrong scheme → nil",
          AuthFlow.relayCode(from: URL(string: "evil://oauth-callback?code=abc")!) == nil)
    check("missing code → nil",
          AuthFlow.relayCode(from: URL(string: "klorn://oauth-callback")!) == nil)
    // Relay short-circuits the poll: token arrives via exchange-code, and a
    // poll that would say "pending" forever never blocks the sign-in.
    let relayDeps = AuthFlowDeps(
        fetchNonce: { "N1" }, openLogin: { _ in }, pollToken: { _ in .pending },
        sleep: {}, now: { 0 }, isCancelled: { false },
        takeRelayCode: { "relay-code" }, exchangeCode: { $0 == "relay-code" ? "jwt-relay" : nil })
    let relayResult = await AuthFlow.run(relayDeps, apiBase: base)
    check("relay code → success without polling", relayResult == .success(token: "jwt-relay"))
    // Plaintext http is dev-localhost only; a remote http env override is refused.
    check("https remote allowed", Config.validated("https://klorn-api.onrender.com") != nil)
    check("http localhost allowed", Config.validated("http://localhost:3001") != nil)
    check("http remote refused", Config.validated("http://evil.example.com") == nil)

    print("Row reason + chat markdown:")
    // The generic QUEUE fallback restates the tier — suppressed on rows so the
    // list doesn't repeat one noise line 65 times. Specific reasons survive.
    check("boilerplate queue reason suppressed",
          rowTierReason("Visible in queue for manual review") == nil)
    check("specific reason passes through",
          rowTierReason("Manual override — user moved to PUSH")
              == "Manual override — user moved to PUSH")
    check("nil/empty reason → nil",
          rowTierReason(nil) == nil && rowTierReason("") == nil)
    check("markdown bold renders (asterisks consumed)",
          String(chatMarkdown("**Sentry** alert").characters) == "Sentry alert")
    check("plain text untouched", String(chatMarkdown("hello").characters) == "hello")
    check("newlines preserved", String(chatMarkdown("a\nb").characters) == "a\nb")

    print("Automation settings:")
    // Decoding must survive an older desktop build meeting a newer server (and
    // vice versa): every field absent has to land on the server's own defaults,
    // not on false/empty, or the panel would show "all notifications off" for a
    // user whose notifications are in fact all on.
    if let sparse = try? JSONDecoder().decode(
        AutomationSettings.self, from: Data("{}".utf8))
    {
        check("absent fields default to server defaults",
              sparse.agentMode == .suggest && sparse.replyTone == .matchMe
              && sparse.isEverything && sparse.quietHoursStart == nil)
    } else {
        check("AutomationSettings decodes an empty object", false)
    }

    let autoJSON = """
    {"agentMode":"AUTO","replyTone":"FORMAL","notifyEmailUrgent":true,"notifyMeeting":true,
    "notifyTaskDue":false,"notifyAgentProposal":false,"notifyDailyBriefing":false,
    "notifyEmailCandidate":false,"quietHoursStart":"22:00","quietHoursEnd":"08:00"}
    """
    if let s = try? JSONDecoder().decode(AutomationSettings.self, from: Data(autoJSON.utf8)) {
        check("decodes mode + tone", s.agentMode == .auto && s.replyTone == .formal)
        check("decodes quiet hours", s.quietHoursStart == "22:00" && s.quietHoursEnd == "08:00")
        check("essentials-only state is recognised", s.isEssentialsOnly && !s.isEverything)
    } else {
        check("AutomationSettings decodes a full payload", false)
    }

    // An unknown mode/tone from a newer server must not crash or silently
    // become a *more* autonomous setting.
    let unknownJSON = #"{"agentMode":"OVERDRIVE","replyTone":"SASSY"}"#
    if let s = try? JSONDecoder().decode(AutomationSettings.self, from: Data(unknownJSON.utf8)) {
        check("unknown mode falls back to ask-first", s.agentMode == .suggest)
        check("unknown tone falls back to match-me", s.replyTone == .matchMe)
    } else {
        check("AutomationSettings tolerates unknown enum values", false)
    }

    // The six notify toggles were decoded and PATCHed but never consulted before
    // presenting anything, so switching a category off changed nothing on this
    // Mac (dogfood: "I turned meetings off and still got the card").
    let allOn = AutomationSettings()
    check("urgent-mail interrupts are allowed when the category is on",
          allOn.allowsInterrupt(for: .emailUrgent))
    check("meeting interrupts are allowed when the category is on",
          allOn.allowsInterrupt(for: .meeting))
    let essentialsOnly = AutomationSettings().applyingEssentialsOnly()
    check("essentials-only still allows urgent mail and meetings",
          essentialsOnly.allowsInterrupt(for: .emailUrgent)
          && essentialsOnly.allowsInterrupt(for: .meeting))
    let mutedMail = AutomationSettings(notifyEmailUrgent: false)
    check("urgent mail off suppresses the mail interrupt",
          !mutedMail.allowsInterrupt(for: .emailUrgent))
    check("urgent mail off leaves meetings alone",
          mutedMail.allowsInterrupt(for: .meeting))
    let mutedMeeting = AutomationSettings(notifyMeeting: false)
    check("meetings off suppresses the meeting banner",
          !mutedMeeting.allowsInterrupt(for: .meeting))
    check("meetings off leaves urgent mail alone",
          mutedMeeting.allowsInterrupt(for: .emailUrgent))

    // Before the server's settings arrive the model holds AutomationSettings(),
    // so the defaults decide what happens on a cold start. They must fail OPEN:
    // dropping an urgent interrupt because a fetch was slow is the one failure
    // a firewall cannot make.
    check("a cold start (no settings loaded yet) still interrupts",
          AutomationSettings().allowsInterrupt(for: .emailUrgent)
          && AutomationSettings().allowsInterrupt(for: .meeting))

    let essentials = AutomationSettings().applyingEssentialsOnly()
    check("essentials keeps urgent mail + meetings",
          essentials.notifyEmailUrgent && essentials.notifyMeeting)
    check("essentials mutes the rest",
          !essentials.notifyTaskDue && !essentials.notifyAgentProposal
          && !essentials.notifyDailyBriefing && !essentials.notifyEmailCandidate)
    check("everything preset turns all categories on",
          essentials.applyingEverything().isEverything)

    // Clearing quiet hours has to reach the server as an explicit null; a
    // dropped key would leave the old window in place.
    let cleared = AutomationSettings().patchPayload
    check("cleared quiet hours PATCH as null",
          cleared["quietHoursStart"] is NSNull && cleared["quietHoursEnd"] is NSNull)
    check("PATCH carries mode, tone and all six categories",
          cleared["agentMode"] as? String == "SUGGEST"
          && cleared["replyTone"] as? String == "MATCH_ME"
          && NotifyCategory.all.allSatisfy { cleared[$0.id] != nil })

    check("quiet hours normalize pads to HH:mm", QuietHours.normalize("9:5") == "09:05")
    check("quiet hours normalize accepts 4 digits", QuietHours.normalize("2200") == "22:00")
    check("quiet hours normalize passes through", QuietHours.normalize("22:00") == "22:00")
    check("quiet hours reject out-of-range",
          QuietHours.normalize("24:00") == nil && QuietHours.normalize("22:60") == nil)
    check("quiet hours reject junk",
          QuietHours.normalize("later") == nil && QuietHours.normalize("22") == nil
          && QuietHours.normalize("") == nil)
    check("half a window is discarded",
          QuietHours.pair(start: "22:00", end: "").start == nil)
    check("a full window survives", QuietHours.pair(start: "22:00", end: "8:00")
          == (start: "22:00", end: "08:00"))

    print("Activation policy:")
    // Klorn is a standard app since the 2026-10-15 founder decision: always
    // in the Dock and Cmd+Tab. Pinned in SelfCheckNoPill.swift as well.
    check("activation policy is always .regular", AppRules.activationPolicy == .regular)

    print("One way out:")
    // Both panels offered sign-out twice: once in the header, once under the
    // account heading. Two controls for one destructive action is the kind of
    // thing that makes a user wonder whether they differ — and the header copy
    // sat directly beside the ✕, so the riskiest action lived next to the most
    // reflexive one. Sign-out now lives only where account actions belong.
    // Checked against the sources, like the web-escape rule, because a future
    // header could quietly add it back.
    // Count real call sites, skipping this file (its own literals would match).
    let signOutCallSites = swiftFiles.reduce(0) { total, url in
        guard url.lastPathComponent != "SelfCheck.swift",
              let text = try? String(contentsOf: url, encoding: .utf8) else { return total }
        return total + text.components(separatedBy: "actions.onSignOut()").count - 1
    }
    // The Settings window's Accounts tab is the one account area left (the
    // expanded panel's account column went with the panel, 2026-10-15); it
    // calls the model directly, so no shell action signs out. None in a header.
    let settingsSignOut = (try? String(
        contentsOf: sourceDir.appendingPathComponent("PreferencesView.swift"), encoding: .utf8))
        .map { $0.components(separatedBy: "model.signOut()").count - 1 } ?? 0
    check("sign-out is offered once per surface, not twice",
          signOutCallSites == 0 && settingsSignOut == 1)
    let headerSignOut = swiftFiles.contains { url in
        guard let text = try? String(contentsOf: url, encoding: .utf8) else { return false }
        return text.contains("Button(L(\"auth.signOut\")")
    }
    check("no header offers sign-out beside the ✕", !headerSignOut)

    print("Column header tracking:")
    // Wide tracking is a Latin small-caps device: it makes "RECENT PUSH" read
    // as a deliberate micro-label. Hangul syllable blocks already carry their
    // own internal spacing, so the same value pulls "최근 PUSH" apart and
    // costs legibility — the one tracking value was wrong for one of the two
    // scripts (apple-design: tracking is script- and size-specific).
    // Since the Klorn glass pass (2026-12-22) the Latin value is the sidebar
    // v2 label's light tracking: one section label across the window.
    check("Latin headers take the sidebar's light tracking",
          ColumnHeader.tracking(for: "RECENT PUSH") == SidebarLayout.headerTracking
              && SidebarLayout.headerTracking == 0.6)
    check("Hangul headers drop it", ColumnHeader.tracking(for: "최근 PUSH") == 0)
    check("a pure-Hangul header drops it", ColumnHeader.tracking(for: "수신함") == 0)
    check("an empty title is treated as Latin", ColumnHeader.tracking(for: "") == SidebarLayout.headerTracking)

    print("Korean josa:")
    // "%@(으)로" is a workaround, not Korean. Pick the particle from the
    // final consonant of the preceding word.
    check("no final consonant takes 로", L10n.josaRo(after: "Queue") == "로")
    // Push is spoken 푸시 — no final consonant, so 로 (audit M1).
    check("Push is spoken 푸시, so it takes 로", L10n.josaRo(after: "Push") == "로")
    check("Meeting is spoken 미팅, so it takes 으로", L10n.josaRo(after: "Meeting") == "으로")
    check("Info is spoken 인포, so it takes 로", L10n.josaRo(after: "Info") == "로")
    check("Silent is spoken 사일런트, so it takes 로", L10n.josaRo(after: "Silent") == "로")
    check("a final consonant takes 으로", L10n.josaRo(after: "Inbox 3") == "으로")
    check("Hangul without a final consonant takes 로", L10n.josaRo(after: "메모") == "로")
    check("Hangul with a final consonant takes 으로", L10n.josaRo(after: "받은편지함") == "으로")
    // ㄹ is the exception: 서울로, never 서울으로.
    check("a final ㄹ still takes 로", L10n.josaRo(after: "서울") == "로")
    check("digits are read as spoken, so 3 takes 으로", L10n.josaRo(after: "3") == "으로")
    check("2 has no final consonant when spoken, so it takes 로", L10n.josaRo(after: "2") == "로")
    check("an empty string falls back to the plain particle", L10n.josaRo(after: "") == "로")

    check("no final consonant takes 와", L10n.josaWa(after: "Queue") == "와")
    check("Push takes 와 (푸시와)", L10n.josaWa(after: "Push") == "와")
    check("Meeting takes 과 (미팅과)", L10n.josaWa(after: "Meeting") == "과")
    check("Queue, Info and Silent take 와",
          ["Queue", "Info", "Silent"].allSatisfy { L10n.josaWa(after: $0) == "와" })
    check("Hangul without a final consonant takes 와", L10n.josaWa(after: "메모") == "와")
    check("Hangul with a final consonant takes 과", L10n.josaWa(after: "받은편지함") == "과")

    print("Tier guide:")
    // The one first run is the only one there is: showing the explainer over a
    // signed-out shell spends it on someone with no mail to explain.
    check("offered on a first run with a mailbox",
          GuideSeen.shouldPresent(seen: false, signedIn: true))
    check("not offered before sign-in",
          !GuideSeen.shouldPresent(seen: false, signedIn: false))
    check("not offered twice", !GuideSeen.shouldPresent(seen: true, signedIn: true))

    // Every tier must explain itself: a blank blurb would leave the sidebar
    // exactly as unexplained as before, and only for that one tier.
    check("every tier has a distinct meaning",
          Set(Tier.allCases.map(\.blurb)).count == Tier.allCases.count
          && Tier.allCases.allSatisfy { !$0.blurb.isEmpty && !$0.blurb.hasPrefix("tier.") })
    check("every tier has an empty state",
          Set(Tier.allCases.map(\.emptyTitle)).count == Tier.allCases.count
          && Tier.allCases.allSatisfy { !$0.emptyTitle.hasPrefix("tier.") })

    print("Device calendars (C6):")
    for (name, ok) in await deviceCalendarSelfChecks(sourceDir: sourceDir) { check(name, ok) }

    print("Drive import (D7):")
    for (name, ok) in await driveImportSelfChecks(sourceDir: sourceDir) { check(name, ok) }

    print("Token store:")
    for (name, ok) in tokenStoreSelfChecks(sourceDir: sourceDir) { check("token store — \(name)", ok) }

    print("Main window navigation and Today (M4b):")
    for (name, ok) in await navSelfChecks(sourceDir: sourceDir) { check(name, ok) }

    print("Compose window and sheets (M5):")
    for (name, ok) in await windowSelfChecks(sourceDir: sourceDir) { check(name, ok) }
    print("M8 follow-ups:")
    for (name, ok) in await m8SelfChecks(sourceDir: sourceDir) { check(name, ok) }
    print("No pill — standard app + PUSH banners (2026-10-15):")
    for (name, ok) in await noPillSelfChecks(sourceDir: sourceDir) { check(name, ok) }
    print("MEETING-mail banners and the server's alert gate (2026-11-07):")
    for (name, ok) in await meetingMailBannerSelfChecks(sourceDir: sourceDir) { check(name, ok) }
    print("Quiet-hours summary, as on Windows (N6, 2026-11-08):")
    for (name, ok) in await quietHoursSummarySelfChecks(sourceDir: sourceDir) { check(name, ok) }
    print("Dock badge, Open-at-login question, closed-app catch-up (N4–N6, 2026-11-11):")
    for (name, ok) in await notifyBadgeLoginSelfChecks(sourceDir: sourceDir) { check(name, ok) }
    print("Notification drops: overflow, permission, fail-closed gate, unread badge (2026-11-12):")
    for (name, ok) in await notificationDropsSelfChecks(sourceDir: sourceDir) { check(name, ok) }
    print("Packaged harness + VoiceOver while macOS's banner prompt waits (2026-11-13):")
    for (name, ok) in await permissionWaitSelfChecks(sourceDir: sourceDir) { check(name, ok) }
    print("Time Sensitive banners: PUSH and MEETING mail, Developer ID build only (2026-11-13):")
    for (name, ok) in await timeSensitiveSelfChecks(sourceDir: sourceDir) { check(name, ok) }
    print("Banner actions and the NT3 layout (2026-11-17):")
    for (name, ok) in await bannerActionSelfChecks(sourceDir: sourceDir) { check(name, ok) }
    for (name, ok) in await enterCodeSelfChecks(sourceDir: sourceDir) { check(name, ok) }
    for (name, ok) in await notificationCenterSelfChecks(sourceDir: sourceDir) { check(name, ok) }
    for (name, ok) in await notificationContractSelfChecks() { check(name, ok) }
    print("Notification receipts: shown / clicked to the server (2026-11-12):")
    for (name, ok) in await notificationReceiptSelfChecks(sourceDir: sourceDir) { check(name, ok) }
    print("Files and team free-time (P12):")
    for (name, ok) in await filesSelfChecks(sourceDir: sourceDir) { check(name, ok) }
    print("Locale-native preview fixtures (landing captures):")
    for (name, ok) in await previewFixtureSelfChecks(sourceDir: sourceDir) { check(name, ok) }
    print("Polish pass (2026-10-23): dock clearance, no beta tags, Auto labels, display zone:")
    for (name, ok) in await polishOct23SelfChecks(sourceDir: sourceDir) { check(name, ok) }
    print("IMAP connect form (Naver + iCloud Mail):")
    for (name, ok) in await imapConnectSelfChecks(sourceDir: sourceDir) { check(name, ok) }
    print("Format strings (every key, every literal-key call):")
    for (name, ok) in formatSelfChecks(sourceDir: sourceDir) { check(name, ok) }
    print("Account-link hand-off (link binding):")
    for (name, ok) in await linkHandoffSelfChecks(sourceDir: sourceDir) { check(name, ok) }

    print("States and first launch (M6):")
    for (name, ok) in await stateSelfChecks(sourceDir: sourceDir) { check(name, ok) }

    print("Session scope:")
    for (name, ok) in await sessionSelfChecks(sourceDir: sourceDir) { check(name, ok) }

    print("FREE plan refusals:")
    for (name, ok) in await planUpgradeSelfChecks(sourceDir: sourceDir) { check(name, ok) }

    print("Plan row and plan refusals (launch audit B7):")
    for (name, ok) in await planRowSelfChecks(sourceDir: sourceDir) { check(name, ok) }

    print("Who Klorn may answer (read only, epic #1844):")
    for (name, ok) in await replyApprovalsSelfChecks(sourceDir: sourceDir) { check(name, ok) }

    print("Mail clean-up: archive, delete, spam, block, unsubscribe, ⌘Z (PR7a):")
    for (name, ok) in await mailCleanupSelfChecks(sourceDir: sourceDir) { check(name, ok) }
    for (name, ok) in await customerReplyDoneSelfChecks() { check(name, ok) }

    print("Chat clean-up card: confirm, cancel, restore (PR7b):")
    for (name, ok) in await chatMailCardSelfChecks(sourceDir: sourceDir) { check(name, ok) }

    // Design tokens and the one-badge row rule in the main window (M7).
    for (name, ok) in tokenSelfChecks(sourceDir: sourceDir) { check(name, ok) }
    // The editorial Today and the account-tinted chrome (M1/M2, 2026-11-13).
    for (name, ok) in todayBriefSelfChecks() { check(name, ok) }
    // One style per view: no bar, legacy or overlay variant (2026-10-15).
    for (name, ok) in oneStyleSelfChecks(sourceDir: sourceDir) { check(name, ok) }
    // The design detail pass (2026-10-16).
    for (name, ok) in await detailPassSelfChecks(sourceDir: sourceDir) { check(name, ok) }
    // M3/M4: sidebar symbols, the assistant toolbar panel, five Settings tabs (2026-11-13).
    for (name, ok) in await m34SelfChecks(sourceDir: sourceDir) { check(name, ok) }
    // The founder's DMG feedback: panel, Today column, sidebar update, theme (2026-11-13).
    for (name, ok) in await macFeedbackSelfChecks(sourceDir: sourceDir) { check(name, ok) }
    // Design System v3 tokens and the native chrome (T-mac, N-mac-chrome, 2026-12-15).
    for (name, ok) in await designV3SelfChecks(sourceDir: sourceDir) { check(name, ok) }
    // Mail v3: rows, lanes, Brief, compose, undo send, search, keys (M1–M6, 2026-12-16).
    for (name, ok) in await mailV3SelfChecks(sourceDir: sourceDir) { check(name, ok) }
    // Mail deadlines: the D-n chip and the reader's deadline line (DUE_HORIZON stage SD, 2026-12-16).
    for (name, ok) in await mailDueSelfChecks(sourceDir: sourceDir) { check(name, ok) }
    // Menus, shortcuts, Needs you, Quick Ask, the Dock (W3-mac-shell, 2026-12-16).
    for (name, ok) in await shellW3SelfChecks(sourceDir: sourceDir) { check(name, ok) }
    // The People home's rules, with the web's cases.
    for (name, ok) in peopleHomeSelfChecks() { check(name, ok) }
    // Sidebar v2: lanes, agenda, Me / Team, the profile foot (shell-ia §5.1, 2026-12-21).
    for (name, ok) in await sidebarV2SelfChecks(sourceDir: sourceDir) { check(name, ok) }
    // The main screens in the sidebar v2 / Klorn glass tone (2026-12-22).
    for (name, ok) in await glassPolishSelfChecks(sourceDir: sourceDir) { check(name, ok) }

    print("Localization:")
    // A key present in one language and missing in another ships a raw key
    // ("prefs.done") to whoever runs the other language — the kind of bug that
    // only the untested locale ever sees.
    let english = L10n.keys(forLanguage: "en")
    check("English catalogue loads", !english.isEmpty)
    // A catalogue outside the shipped set would be dead weight the picker can't
    // reach — and for InfoPlist, a language macOS would still advertise.
    let lprojs = { (dir: URL) -> [String] in
        ((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? [])
            .filter { $0.hasSuffix(".lproj") }.map { String($0.dropLast(".lproj".count)) }.sorted()
    }
    let catalogues = lprojs(sourceDir.appendingPathComponent("Resources"))
    check("the string catalogues are exactly en, ko, zh", catalogues == L10n.shipped.sorted())
    if catalogues != L10n.shipped.sorted() { print("      found: \(catalogues.joined(separator: ", "))") }
    let infoPlists = lprojs(sourceDir.deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("Resources/InfoPlist"))
    check("the InfoPlist catalogues are exactly en, ko, zh", infoPlists == L10n.shipped.sorted())
    if infoPlists != L10n.shipped.sorted() { print("      found: \(infoPlists.joined(separator: ", "))") }
    let bundled = Bundle.module.localizations.filter { $0 != "Base" }.sorted()
    check("the built resource bundle carries exactly en, ko, zh", bundled == L10n.shipped.sorted())
    if bundled != L10n.shipped.sorted() {
        print("      bundled: \(bundled.joined(separator: ", ")) — a stale build? rm -rf apps/desktop-mac/.build and rebuild")
    }
    for code in L10n.shipped where code != "en" {
        let other = L10n.keys(forLanguage: code)
        let missing = english.subtracting(other).sorted()
        let extra = other.subtracting(english).sorted()
        check("\(code) has every English key", missing.isEmpty)
        if !missing.isEmpty { print("      missing: \(missing.joined(separator: ", "))") }
        check("\(code) defines no unknown keys", extra.isEmpty)
        if !extra.isEmpty { print("      unknown: \(extra.joined(separator: ", "))") }
    }

    // Every key carrying a format specifier, exercised with the argument type
    // its call site passes. A "%@" fed an Int makes String(format:) read the
    // integer as a pointer and segfault — a crash that only fires in the
    // language and screen that owns the bad key, so it must be checked here
    // rather than found in dogfood.
    check("integer formats render", [
        L("commitments.a11y", 4), L("aiUsage.a11y", 7, 20), L("push.announce", 9),
        L("engagement.repliedTimes", 5), L("waiting.days", 3), L("waiting.hint", 2),
        L("deviceCalendars.count", 3), L("push.moreSummary.title", 4), L("push.delayedSummary.title", 2),
    ].allSatisfy { $0.contains(where: \.isNumber) })
    check("string formats render", [
        L("briefing.a11y", "x"), L("commitments.markDone.a11y", "x"),
        L("commitments.dismiss.a11y", "x"), L("calendar.join.a11y", "x"),
        L("calendar.proposed.a11y", "x"), L("mail.filterByInbox.a11y", "x"),
        L("mail.inbox.a11y", "x"), L("mail.searchResult.a11y", "x", "y"),
        L("mail.snooze.a11y", "x"), L("mail.dismiss.a11y", "x"),
        L("mail.changeTier.a11y", "x", "y"), L("mail.whyTier", "x", "y"),
        L("reading.replyTo", "x"),
        L("prefs.updates.get", "x"), L("prefs.updates.upToDate", "x"),
        L("prefs.shortcut.change.a11y", "x"), L("prefs.infoRow.a11y", "x", "y"),
        L("engagement.combined.a11y", "x", "y"), L("proposals.row.a11y", "x", "y"),
        L("mail.needsReconnect", "x"), L("calendar.eventRow.a11y", "x", "y"),
        L("mail.noMatches", "x", "y"), L("purpose.title.linked", "x"),
        L("label.correct.domain", "x"), L("label.correct.a11y", "x"),
        L("today.customerReplies.done.mark.a11y", "x"), L("today.customerReplies.done.closed", "x"),
    ].allSatisfy { $0.contains("x") && !$0.contains("%") })
    // Mixed string+integer formats: the argument ORDER must survive too, since
    // a "%1$@ %2$d" fed the wrong way round is the same pointer-read crash.
    check("mixed formats render", [
        L("tier.row.a11y", "x", 3, "y"), L("proposals.a11y", 2),
        L("waiting.row.a11y", "x", "y", 2),
    ].allSatisfy { !$0.contains("%") })

    // "Add account" → the purpose question for the NEW mailbox. Id-based
    // detection: a count would miss a concurrent unlink + link, and must
    // never pick the primary (id nil) or an account that was already there.
    do {
        func inbox(_ id: String?, _ kind: String) -> InboxOption {
            InboxOption(
                id: id, email: id.map { "\($0)@x.test" }, kind: kind, needsReconnect: false,
                provider: "GOOGLE", purpose: nil)
        }
        let before = [inbox(nil, "primary"), inbox("l1", "linked")]
        let baseline = Set(before.compactMap(\.id))
        check("link watch — nothing new yet",
              AppModel.newlyLinkedInbox(baseline: baseline, now: before) == nil)
        check("link watch — the new linked id is the target",
              AppModel.newlyLinkedInbox(
                baseline: baseline, now: before + [inbox("l2", "linked")])?.id == "l2")
        check("link watch — unlink + link (same count) still finds the new one",
              AppModel.newlyLinkedInbox(
                baseline: baseline, now: [inbox(nil, "primary"), inbox("l3", "linked")])?.id == "l3")
        check("link watch — primary is never 'new'",
              AppModel.newlyLinkedInbox(baseline: [], now: [inbox(nil, "primary")]) == nil)
    }

    // Company domains (2026-09-10): the connect-time question offers the
    // account's own domain — never a public provider — and the field splits
    // on what people type. The SERVER validates; these only shape the ask.
    check("company domain — suggested from the account's address",
          suggestedCompanyDomain(for: "yong@Acme.com") == "acme.com")
    check("company domain — public providers suggest nothing",
          suggestedCompanyDomain(for: "k0820086@gmail.com") == nil
          && suggestedCompanyDomain(for: "x@naver.com") == nil
          && suggestedCompanyDomain(for: nil) == nil
          && suggestedCompanyDomain(for: "not-an-address") == nil)
    // Sender labels (2026-09-11): the chip menu needs the bare address, and
    // the wire says when a chip is the user's own correction.
    check("mail address — bare address from a display-name From",
          mailAddress(in: "Sarah Kim <Sarah@Acme.com>") == "sarah@acme.com"
          && mailAddress(in: "bob@acme.io") == "bob@acme.io"
          && mailAddress(in: "no address here") == nil
          && mailAddress(in: nil) == nil)
    check("mail domain — of an address",
          mailDomain(of: "sarah@acme.com") == "acme.com" && mailDomain(of: "nope") == nil)
    do {
        let byUser = try? JSONDecoder().decode(
            EmailContext.self,
            from: Data(#"{"emailDbId":"e","signal":{"kind":"category","category":"customer","byUser":true}}"#.utf8))
        let derived = try? JSONDecoder().decode(
            EmailContext.self,
            from: Data(#"{"emailDbId":"e","signal":{"kind":"category","category":"customer"}}"#.utf8))
        check("signal byUser — decoded when present, false when absent",
              byUser?.signal == .category("customer") && byUser?.signalByUser == true
              && derived?.signalByUser == false)
    }
    check("company domains — input splits on commas, spaces, newlines",
          parseCompanyDomainsInput(" acme.com, acme.io\nsub.acme.co.kr  ")
              == ["acme.com", "acme.io", "sub.acme.co.kr"]
          && parseCompanyDomainsInput("").isEmpty)

    // Three separate passes each missed strings here, because the misses were
    // never in `Text("…")` — they were in helpers that take a plain String
    // (ColumnHeader, EmptyState, sidebarAction, SubtleTextButton). Grepping for
    // the helpers is what actually finds them, so the harness does it.
    let localizingHelpers = [
        "ColumnHeader(title: \"", "EmptyState(icon: \"", "sidebarAction(\"",
        "SubtleTextButton(title: \"", "actionItem(\"",
    ]
    let unlocalized = swiftFiles.filter { url in
        guard url.lastPathComponent != "SelfCheck.swift",
              let text = try? String(contentsOf: url, encoding: .utf8) else { return false }
        // EmptyState's first argument is an SF Symbol name, not a string the
        // user reads; only its `title:` matters.
        return localizingHelpers.contains { helper in
            helper == "EmptyState(icon: \"" ? text.contains("\", title: \"") : text.contains(helper)
        }
    }
    check("no user-facing string bypasses the catalogue", unlocalized.isEmpty)
    if !unlocalized.isEmpty {
        print("      offenders: \(unlocalized.map(\.lastPathComponent).joined(separator: ", "))")
    }

    // The helper grep above still only knows the helpers it was told about, and
    // three rounds of misses were three different shapes. This one is
    // shape-agnostic: any literal that reads like a sentence — two or more
    // words, starting with a capital — is prose, and prose belongs in the
    // catalogue. Comments, keys, symbol names and format strings don't match.
    let proseLiteral = try! NSRegularExpression(
        pattern: #""[A-Z][a-z]+(?: [A-Za-z,'’]+){1,}\.?""#)
    var proseOffenders: [String] = []
    // The preview harness files hold fixture DATA (demo mail), not UI copy.
    // The contract fixtures are the server's own words: its test mail text,
    // copied verbatim, and its 404 bodies. The sidebar fixtures are people's
    // names (initials need two words).
    let proseExempt: Set<String> = [
        "SelfCheck.swift", "SelfCheckDetailPass.swift", "SelfCheckNotificationContract.swift",
        "SelfCheckSidebarV2.swift",
    ]
    for url in swiftFiles
    where !proseExempt.contains(url.lastPathComponent)
        && !url.lastPathComponent.hasPrefix("PreviewRender")
    {
        guard let text = try? String(contentsOf: url, encoding: .utf8) else { continue }
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            // Skip comments and the catalogue-facing call itself.
            if trimmed.hasPrefix("//") || trimmed.hasPrefix("///") || trimmed.hasPrefix("*") {
                continue
            }
            if trimmed.contains("Log.") || trimmed.contains("Announcement(") { continue }
            // Explicitly marked server values: compared against, never displayed.
            if trimmed.contains("// wire-value") { continue }
            let range = NSRange(trimmed.startIndex..., in: trimmed)
            if proseLiteral.firstMatch(in: trimmed, range: range) != nil {
                proseOffenders.append("\(url.lastPathComponent): \(trimmed.prefix(60))")
            }
        }
    }
    check("no sentence-shaped literal outside the catalogue", proseOffenders.isEmpty)
    for offender in proseOffenders.prefix(8) { print("      \(offender)") }

    check("override wins over the system language",
          L10n.resolvedCode(override: .korean, preferred: ["en-US"]) == "ko")
    check("system follows the preferred language",
          L10n.resolvedCode(override: .system, preferred: ["ko-KR", "en-US"]) == "ko")
    check("region tags are matched on the base language",
          L10n.resolvedCode(override: .system, preferred: ["ko-Hang-KR"]) == "ko")
    check("an unshipped language falls back to English",
          L10n.resolvedCode(override: .system, preferred: ["pt-BR", "it-IT"]) == "en")
    // ja/es/fr/de were retired 2026-11-17: a macOS in one of them reads English,
    // or the next Preferred Language Klorn still ships.
    check("a retired system language falls back to English",
          ["ja-JP", "es-ES", "fr-FR", "de-DE"].allSatisfy {
              L10n.resolvedCode(override: .system, preferred: [$0]) == "en"
          })
    check("a retired system language yields to the next shipped preferred language",
          L10n.resolvedCode(override: .system, preferred: ["ja-JP", "ko-KR"]) == "ko")
    check("Traditional Chinese reads Simplified Chinese",
          L10n.resolvedCode(override: .system, preferred: ["zh-Hant-TW"]) == "zh"
          && L10n.resolvedCode(override: .system, preferred: ["zh-Hans-CN"]) == "zh")
    check("a saved retired in-app language reads as English, not a crash or raw keys",
          ["ja", "es", "fr", "de"].allSatisfy { AppLanguage(stored: $0) == .english }
          && L10n.resolvedCode(override: AppLanguage(stored: "ja")) == "en")
    check("a saved regional tag folds onto its shipped base",
          AppLanguage(stored: "zh-Hans") == .chinese && AppLanguage(stored: "ko_KR") == .korean
          && AppLanguage(stored: "EN-us") == .english && AppLanguage(stored: "system-x") == .english)
    // The fold above only helps if the persisted override is read through it.
    check("the saved in-app language is read through the fold",
          ((try? String(contentsOf: sourceDir.appendingPathComponent("Localization.swift"), encoding: .utf8)) ?? "")
              .contains("AppLanguage(stored: UserDefaults.standard.string(forKey: storageKey))"))
    check("nothing saved follows macOS; a shipped choice is kept",
          AppLanguage(stored: nil) == .system && AppLanguage(stored: "") == .system
          && AppLanguage(stored: "system") == .system
          && AppLanguage(stored: "ko") == .korean && AppLanguage(stored: "zh") == .chinese)
    check("Klorn ships exactly English, Korean and Simplified Chinese",
          L10n.shipped == ["en", "ko", "zh"]
          && AppLanguage.allCases.filter { $0 != .system }.map(\.rawValue) == L10n.shipped)
    check("the picker offers exactly the shipped languages",
          AppLanguage.allCases.map(\.rawValue) == ["system"] + L10n.shipped)
    check("every shipped language is actually selectable",
          L10n.shipped.allSatisfy { code in
              L10n.resolvedCode(override: .system, preferred: ["\(code)-XX"]) == code
          })
    // A language in the picker with no catalogue would render raw keys.
    check("every shipped language has a catalogue",
          L10n.shipped.allSatisfy { !L10n.keys(forLanguage: $0).isEmpty })
    check("no preferred language falls back to English",
          L10n.resolvedCode(override: .system, preferred: []) == "en")

    // WCAG 2.2 AA contrast (the CLAUDE.md baseline). textDim carries
    // caption-sized text on the glass panel AND on surfaceRaised cards, so both
    // stacks must clear the 4.5:1 text floor (1.4.3), and so must the accent,
    // which colors links and text actions. Ratios are computed from the live Theme colors — a future
    // palette tweak that drops below the floor fails here, not in dogfood.
    func srgba(_ color: Color) -> (r: Double, g: Double, b: Double, a: Double) {
        // Fail loudly: a silent black fallback would make every fg-on-light
        // check pass at 21:1 and hide a real regression.
        guard let ns = NSColor(color).usingColorSpace(.sRGB) else {
            fatalError("theme color is not sRGB-convertible")
        }
        return (ns.redComponent, ns.greenComponent, ns.blueComponent, ns.alphaComponent)
    }
    func luminance(_ c: (r: Double, g: Double, b: Double, a: Double)) -> Double {
        func lin(_ v: Double) -> Double { v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4) }
        return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b)
    }
    func contrast(_ fg: Color, on bg: (r: Double, g: Double, b: Double, a: Double)) -> Double {
        let (a, b) = (luminance(srgba(fg)) + 0.05, luminance(bg) + 0.05)
        return max(a, b) / min(a, b)
    }
    /// Composite a translucent color over an opaque backdrop (source-over).
    func over(_ top: Color, _ bottom: (r: Double, g: Double, b: Double, a: Double))
        -> (r: Double, g: Double, b: Double, a: Double) {
        let t = srgba(top)
        return (t.r * t.a + bottom.r * (1 - t.a),
                t.g * t.a + bottom.g * (1 - t.a),
                t.b * t.a + bottom.b * (1 - t.a), 1)
    }
    let white: (r: Double, g: Double, b: Double, a: Double) = (1, 1, 1, 1)
    // The Theme colors are appearance-dynamic since dark mode — every block
    // must PIN the appearance it audits, or the verdict silently depends on
    // the OS of the machine running the check (caught 2026-08-15: a dark-OS
    // machine resolved the light block against dark values and failed it,
    // while light-OS CI passed).
    NSAppearance(named: .aqua)!.performAsCurrentDrawingAppearance {
        let canvas = srgba(Theme.bg)
        // Worst real stack: a raised card over the translucent panel with the
        // canvas showing through — darker backdrop than pure white, lower ratio.
        let raisedOnCanvas = over(Theme.surfaceRaised, canvas)
        // NOTE: these are the two statically checkable backdrops. The live glass
        // panel is a blur over arbitrary desktop content, so its contrast is only
        // bounded when reduce-transparency forces it opaque — the white case here.
        check("textDim clears 4.5:1 on opaque white (reduce-transparency panel)",
              contrast(Theme.textDim, on: white) >= 4.5)
        check("textDim clears 4.5:1 on a raised card over the canvas",
              contrast(Theme.textDim, on: raisedOnCanvas) >= 4.5)
        check("text clears 4.5:1 on a raised card over the canvas",
              contrast(Theme.text, on: raisedOnCanvas) >= 4.5)
        // X2 (2026-10-16): the accent carries text, links and selection.
        check("accent clears 4.5:1 as text on the canvas",
              contrast(Theme.accent, on: canvas) >= 4.5)
        check("accent clears 4.5:1 as text on a raised card",
              contrast(Theme.accent, on: raisedOnCanvas) >= 4.5)
    }

    // Dark appearance (2026-08-15): the same floors, resolved under darkAqua —
    // the dynamic Theme colors re-resolve inside this scope, so a future dark
    // palette tweak that drops below a floor fails here, not in dogfood.
    NSAppearance(named: .darkAqua)!.performAsCurrentDrawingAppearance {
        let darkCanvas = srgba(Theme.bg)
        let darkRaised = over(Theme.surfaceRaised, darkCanvas)
        let darkPanel = over(Theme.panel, darkCanvas)
        check("dark: textDim clears 4.5:1 on the panel over the canvas",
              contrast(Theme.textDim, on: darkPanel) >= 4.5)
        check("dark: textDim clears 4.5:1 on a raised card",
              contrast(Theme.textDim, on: darkRaised) >= 4.5)
        check("dark: text clears 4.5:1 on a raised card",
              contrast(Theme.text, on: darkRaised) >= 4.5)
        check("dark: accent clears 4.5:1 as text on a raised card",
              contrast(Theme.accent, on: darkRaised) >= 4.5)
    }
    // Lane palette (FD-4, 2026-10-02): one palette with the web. Pure math on
    // Theme.laneComponents — no NSColor resolution — so the verdict never
    // depends on the running machine's appearance. Two guards: the five lane
    // colors stay pairwise distinct per appearance (the old ramp shipped INFO
    // and SILENT as near-identical slates), and each one clears the 4.5:1
    // text floor on the canvas, because `tint` colors text (errors).
    func rawContrast(_ a: Theme.RGBA, _ b: Theme.RGBA) -> Double {
        let (x, y) = (luminance(a) + 0.05, luminance(b) + 0.05)
        return max(x, y) / min(x, y)
    }
    let lanes = Tier.allCases
    for dark in [false, true] {
        let mode = dark ? "dark" : "light"
        let canvas = dark ? Theme.bgDark : Theme.bgLight
        let colors = lanes.map { Theme.laneComponents($0, dark: dark) }
        // Distinct = some channel differs by ≥ 0.15 (≈ 38/255). INFO vs SILENT
        // on the old ramp differed by at most 0.07 — that is the regression.
        var distinct = true
        for i in colors.indices {
            for j in colors.indices where j > i {
                let (a, b) = (colors[i], colors[j])
                if max(abs(a.r - b.r), abs(a.g - b.g), abs(a.b - b.b)) < 0.15 { distinct = false }
            }
        }
        check("\(mode): the five lane colors are pairwise distinct", distinct)
        for (tier, color) in zip(lanes, colors) {
            check("\(mode): \(tier.rawValue) lane ink clears 4.5:1 on the canvas",
                  rawContrast(color, canvas) >= 4.5)
        }
    }

    // textDim IS the floor: any extra .opacity() on top drops caption text
    // back under 4.5:1, so both single-line shapes are banned — thinning the
    // color (`textDim.opacity(…)`) and thinning an inline chain
    // (`…(Theme.textDim).opacity(…)`). Decorative
    // (accessibilityHidden) views that want a fainter look put `.opacity(…)`
    // on the view, on its own line. Line-level grep: a multi-line chain or a
    // container-inherited style still slips through — the render-preview pass
    // is the backstop for those.
    func lineOffenders(_ isOffense: (Substring) -> Bool) -> [String] {
        swiftFiles.filter { url in
            guard url.lastPathComponent != "SelfCheck.swift",
                  let text = try? String(contentsOf: url, encoding: .utf8) else { return false }
            return text.split(separator: "\n").contains(where: isOffense)
        }.map(\.lastPathComponent)
    }
    let dimmedTextOffenders = lineOffenders {
        $0.contains("textDim.opacity") || $0.contains("textDim).opacity")
    }
    check("nothing thins textDim below the AA floor", dimmedTextOffenders.isEmpty)
    if !dimmedTextOffenders.isEmpty {
        print("      offenders: \(dimmedTextOffenders.joined(separator: ", "))")
    }
    // X2: the pink importance tone is retired; nothing may bring it back.
    let engageOffenders = lineOffenders { $0.contains("Theme.engage") }
    check("the pink engage tone is retired", engageOffenders.isEmpty)
    if !engageOffenders.isEmpty {
        print("      offenders: \(engageOffenders.joined(separator: ", "))")
    }

    // Content-driven growth (a sidebar section handle making the SwiftUI tree
    // taller) resized the window UP off-screen without live-resize or move
    // events (clipping recording, 2026-08-19). Two walls, both source-pinned
    // here because the delegate needs a window and the harness has none:
    // sizingOptions=[] stops SwiftUI from driving the window frame at all,
    // and windowDidResize re-clamps whatever still resizes it.
    let hostSizingPinned = lineOffenders { $0.contains("host.sizingOptions = []") }
    check("SwiftUI content size never drives the window frame",
          hostSizingPinned.contains("MainWindow.swift"))
    let screenClamped = lineOffenders { $0.contains("WindowGeometry.clamped(window.frame, into: visible)") }
    check("the main and compose windows are clamped on screen when they open",
          screenClamped.contains("MainWindow.swift") && screenClamped.contains("ComposeWindow.swift"))

    // Overflow must never eat the header: the root pins content to the TOP
    // (a centered NSHostingView/ZStack clipped the header first when the
    // sections' minimum exceeded the window — screenshots, 2026-08-20).
    let rootTopPinned = lineOffenders {
        $0.contains("maxHeight: .infinity, alignment: .top")
    }
    check("root content pins to the top (overflow clips at the bottom)",
          rootTopPinned.contains("MainWindow.swift"))
    check("sidebar scrolls instead of clipping when the window is short",
          (swiftFiles.first { $0.lastPathComponent == "NavSidebar.swift" }
              .flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? "")
              .contains("OffscreenFriendlyScroll {"))

    // Mail HTML is authored against a white page; the reading surface must
    // pin one regardless of app theme (dark mode ghost-text recording,
    // 2026-08-19) and must keep WebKit from auto-darkening the canvas.
    let mailWrap = EmailHtmlView.wrap("<p>hi</p>")
    check("mail surface pins a light card in every theme",
          mailWrap.contains("background: #ffffff")
          && mailWrap.contains("color-scheme: light"))

    print("Settings window (M0):")
    // Every section the old overlay showed lands in exactly one tab — a
    // regroup that drops one silently removes a setting from the app.
    let tabbed = SettingsTab.allCases.flatMap(\.sections)
    check("every Preferences section is in exactly one tab",
          tabbed.count == PrefsSection.allCases.count
          && Set(tabbed) == Set(PrefsSection.allCases))
    check("General is the first tab (macOS convention)",
          SettingsTab.allCases.first == .general)
    check("signed out hides only server-backed sections",
          SettingsTab.allCases.allSatisfy { tab in
              tab.visibleSections(signedIn: false) == tab.sections.filter { !$0.requiresSignIn }
              && tab.visibleSections(signedIn: true) == tab.sections
          })
    check("signed-out Assistant tab is empty (shows the sign-in note)",
          SettingsTab.assistant.visibleSections(signedIn: false).isEmpty)
    check("signed-out Accounts tab still shows sign-in status",
          SettingsTab.accounts.visibleSections(signedIn: false) == [.account])
    check("unknown persisted tab falls back to General",
          SettingsTab.restored("billing") == .general
          && SettingsTab.restored("privacy") == .privacy)
    check("every tab title is localized",
          SettingsTab.allCases.allSatisfy { $0.title != $0.titleKey && !$0.title.isEmpty })
    check("Settings window fits the smallest supported display",
          SettingsMetrics.maxHeight + SettingsMetrics.chromeHeight
              <= SettingsMetrics.smallestVisibleHeight)
    check("only a real close clears the Settings-open flag",
          !SettingsWindowEvent.willClose.openState(current: true)
          && SettingsWindowEvent.becameKey.openState(current: false)
          && SettingsWindowEvent.attached(visible: true).openState(current: false))
    check("hiding or covering Settings (⌘H) keeps it counted as open",
          SettingsWindowEvent.occlusionChanged(visible: false).openState(current: true)
          && SettingsWindowEvent.attached(visible: false).openState(current: true)
          && !SettingsWindowEvent.occlusionChanged(visible: false).openState(current: false))
    check("Settings tracking uses the real window, not a private id or a timer",
          lineOffenders { $0.contains("com_apple_SwiftUI_Settings_window") }.isEmpty
          && !lineOffenders { $0.contains(".onDisappear { model.settingsWindowOpen") }
              .contains("SettingsWindow.swift"))
    // Source pins: the overlay path is gone and the scene is real.
    check("Preferences is no longer an in-window overlay",
          lineOffenders { $0.contains("showPreferences") }.isEmpty
          && lineOffenders { $0.contains("PreferencesView(") } == ["SettingsWindow.swift"])
    check("the Settings scene hosts SettingsRoot",
          lineOffenders { $0.contains("SettingsRoot().environment") }.contains("KlornApp.swift")
          && lineOffenders { $0.contains("Settings { EmptyView() }") }.isEmpty)

    print("App menus (M1):")
    let signedInFull = MenuState(
        signedIn: true, fullViewOpen: true, mailSurfaceIsKey: true, modalOpen: false, targetTier: .queue,
        emailLoaded: true, readerReplying: false, teamModeAvailable: false,
        listHasSearchField: true)
    var everyCommand: [MenuCommand] = [.compose, .find, .reply, .dismiss]
    everyCommand += Tier.allCases.map { MenuCommand.moveTo($0) }
    everyCommand += MenuRules.destinations.map { MenuCommand.go($0) }
    var loggedOut = signedInFull
    loggedOut.signedIn = false
    check("logged out disables every command",
          everyCommand.allSatisfy { !MenuRules.isEnabled($0, in: loggedOut) })
    var noSelection = signedInFull
    noSelection.targetTier = nil
    check("no selection disables message commands",
          [MenuCommand.reply, .dismiss, .moveTo(.push)]
              .allSatisfy { !MenuRules.isEnabled($0, in: noSelection) })
    check("no selection keeps compose, find and go live",
          [MenuCommand.compose, .find, .go(.inbox), .go(.calendar)]
              .allSatisfy { MenuRules.isEnabled($0, in: noSelection) })
    check("with a selection, reply / dismiss / other lanes are live",
          MenuRules.isEnabled(.reply, in: signedInFull)
          && MenuRules.isEnabled(.dismiss, in: signedInFull)
          && MenuRules.isEnabled(.moveTo(.push), in: signedInFull))
    check("moving to the current lane is disabled",
          !MenuRules.isEnabled(.moveTo(.queue), in: signedInFull))
    var composing = signedInFull
    composing.readerReplying = true
    check("reply is disabled while the inline composer is open",
          !MenuRules.isEnabled(.reply, in: composing))
    check("an open inline reply blocks everything that would unmount it",
          !MenuRules.isEnabled(.dismiss, in: composing)
          && Tier.allCases.allSatisfy { !MenuRules.isEnabled(.moveTo($0), in: composing) }
          && MenuRules.destinations.allSatisfy { !MenuRules.isEnabled(.go($0), in: composing) })
    check("compose and in-place Find stay live while replying",
          MenuRules.isEnabled(.compose, in: composing) && MenuRules.isEnabled(.find, in: composing))
    var composingElsewhere = composing
    composingElsewhere.listHasSearchField = false
    check("Find that would switch modes waits for the reply to close",
          !MenuRules.isEnabled(.find, in: composingElsewhere))
    var settingsKey = signedInFull
    settingsKey.mailSurfaceIsKey = false
    check("message commands are off while another window (Settings) is key",
          [MenuCommand.reply, .dismiss, .moveTo(.push)]
              .allSatisfy { !MenuRules.isEnabled($0, in: settingsKey) }
          && MenuRules.isEnabled(.go(.inbox), in: settingsKey))
    let request = ReplyRequest(token: 1, itemId: "a")
    check("menu Reply only lands on the item it was issued for",
          MenuRules.shouldStartReply(request, selectedItemId: "a", replying: false, emailLoaded: true)
          && !MenuRules.shouldStartReply(request, selectedItemId: "b", replying: false, emailLoaded: true)
          && !MenuRules.shouldStartReply(request, selectedItemId: nil, replying: false, emailLoaded: true)
          && !MenuRules.shouldStartReply(nil, selectedItemId: "a", replying: false, emailLoaded: true))
    check("menu Reply never overwrites a reply in progress or races the load",
          !MenuRules.shouldStartReply(request, selectedItemId: "a", replying: true, emailLoaded: true)
          && !MenuRules.shouldStartReply(request, selectedItemId: "a", replying: false, emailLoaded: false))
    check("⌘N has a single owner (the app menu)",
          lineOffenders { $0.contains(".keyboardShortcut(\"n\"") }.isEmpty)
    var loading = signedInFull
    loading.emailLoaded = false
    check("reply waits for the email to load",
          !MenuRules.isEnabled(.reply, in: loading))
    var collapsed = signedInFull
    collapsed.fullViewOpen = false
    check("message commands need the full view; navigation opens it",
          !MenuRules.isEnabled(.dismiss, in: collapsed)
          && MenuRules.isEnabled(.go(.inbox), in: collapsed)
          && MenuRules.isEnabled(.compose, in: collapsed))
    var modal = signedInFull
    modal.modalOpen = true
    check("a modal overlay disables every command",
          everyCommand.allSatisfy { !MenuRules.isEnabled($0, in: modal) })
    var teams = signedInFull
    check("Teams follows the server grant",
          !MenuRules.isEnabled(.go(.teams), in: teams)
          && { teams.teamModeAvailable = true; return MenuRules.isEnabled(.go(.teams), in: teams) }())
    let shortcuts = everyCommand.compactMap { MenuRules.shortcut(for: $0) }
    check("no two commands share a key equivalent",
          Set(shortcuts.map { "\($0.key.character)|\($0.modifiers.rawValue)" }).count == shortcuts.count)
    check("every key equivalent carries ⌘ or ⌃ (bare keys belong to text and quick replies)",
          shortcuts.allSatisfy { !$0.modifiers.intersection([.command, .control]).isEmpty })
    check("lane moves are ⌃⌘1–5 in lane order",
          Tier.allCases.enumerated().allSatisfy { index, tier in
              let sc = MenuRules.shortcut(for: .moveTo(tier))
              return sc?.key.character == Character("\(index + 1)")
                  && sc?.modifiers == [.control, .command]
          })
    check("Dismiss has no shortcut (⌘⌫ edits text in the reply field)",
          MenuRules.shortcut(for: .dismiss) == nil)
    check("Go destinations mirror the sidebar modes",
          Set(MenuRules.destinations).count == MenuRules.destinations.count
          && MenuRules.destinations.first == .inbox)
    check("every Go destination has a localized title",
          MenuRules.destinations.allSatisfy {
              let title = MenuRules.title(for: $0)
              return !title.isEmpty && !title.contains(".")
          })
    check("menu titles are localized",
          ["menu.message", "menu.go", "menu.compose", "menu.find", "menu.moveToLane"]
              .allSatisfy { L($0) != $0 })
    check("Find lands on a mode with the search field",
          ListMode.inbox.hasSearchField && !ListMode.calendar.hasSearchField)
    check("Go puts mail destinations on the mail sidebar level",
          ListMode.waitingOn.isMailFamily && ListMode.mailbox(.sent).isMailFamily
          && !ListMode.proposals.isMailFamily && !ListMode.calendar.isMailFamily)

    print("Main window (M2):")
    check("mail surface is key: only the main window, only while open",
          MenuRules.mailSurfaceIsKey(mainWindowIsKey: true, mainWindowOpen: true)
          && !MenuRules.mailSurfaceIsKey(mainWindowIsKey: true, mainWindowOpen: false)
          && !MenuRules.mailSurfaceIsKey(mainWindowIsKey: false, mainWindowOpen: true)
          && !MenuRules.mailSurfaceIsKey(mainWindowIsKey: false, mainWindowOpen: false))
    var mainKey = signedInFull
    mainKey.mailSurfaceIsKey = MenuRules.mailSurfaceIsKey(mainWindowIsKey: true, mainWindowOpen: true)
    check("message commands work against a key main window",
          MenuRules.isEnabled(.reply, in: mainKey) && MenuRules.isEnabled(.dismiss, in: mainKey)
          && MenuRules.isEnabled(.moveTo(.push), in: mainKey))
    let titleBarHeight: CGFloat = 28
    check("main window floor holds the full view and fits the smallest display",
          MainWindowRules.minSize == NSSize(width: 880, height: 520)
          && MainWindowRules.minSize.height + titleBarHeight <= SettingsMetrics.smallestVisibleHeight
          && MainWindowRules.defaultSize.width >= MainWindowRules.minSize.width
          && MainWindowRules.defaultSize.height >= MainWindowRules.minSize.height
          && MainWindowRules.defaultSize.width <= 1280
          && MainWindowRules.defaultSize.height + titleBarHeight <= SettingsMetrics.smallestVisibleHeight)
    let mainWindowSource = swiftFiles.first { $0.lastPathComponent == "MainWindow.swift" }
        .flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""
    let windowPart = mainWindowSource
    let openBody = windowPart.components(separatedBy: "func open(activate: Bool) {").dropFirst().first?
        .components(separatedBy: "func close()").first ?? ""
    check("no SwiftUI Window scene: nothing is instantiated at launch",
          lineOffenders { $0.contains("Window(\"") || $0.contains("WindowGroup") }.isEmpty)
    check("the main window is created lazily, in open() only",
          windowPart.components(separatedBy: "NSWindow(").count == 2
          && windowPart.components(separatedBy: "makeWindow()").count == 3  // decl + one call
          && openBody.contains("makeWindow()")
          && !windowPart.contains("mayOpen("))
    check("the main window is reused and remembers its frame",
          windowPart.contains("isReleasedWhenClosed = false")
          && windowPart.contains("setFrameAutosaveName(MainWindowRules.frameAutosaveName)")
          && windowPart.contains("usable: MainWindowRules.minSize, titlebarInset: titlebar)")
          && windowPart.contains("sizingOptions = []"))
    check("main window state comes from NSWindow callbacks, never onAppear/onDisappear",
          windowPart.contains("func windowWillClose(")
          && windowPart.contains("func windowDidBecomeKey(")
          && !windowPart.contains("onAppear") && !windowPart.contains("onDisappear")
          && lineOffenders {
              ($0.contains("onAppear") || $0.contains("onDisappear")) && $0.contains("mainWindowOpen")
          }.isEmpty)
    check("the main window hosts the five-item shell (M4b), not the bar's FullView",
          windowPart.contains("MainShell(actions: actions)")
          && !windowPart.contains("FullView(actions: actions)"))
    let appSource = swiftFiles.first { $0.lastPathComponent == "KlornApp.swift" }
        .flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""
    check("closing the main window never quits the app",
          appSource.contains("func applicationShouldTerminateAfterLastWindowClosed")
          && appSource.contains("-> Bool {\n        AppRules.terminatesAfterLastWindowClosed\n    }")
          && !AppRules.terminatesAfterLastWindowClosed)
    check("no bar state remains (pill and panel removed 2026-10-15)",
          lineOffenders { $0.contains("enum BarState") || $0.contains("setState(.full)") }.isEmpty)

    print("Mail list keyboard (M3):")
    // Every combination of the inputs the decision reads, for every key.
    var keyStates: [ListKeyState] = []
    let bools = [false, true]
    for bits in 0..<(1 << 10) {
        func bit(_ n: Int) -> Bool { bools[(bits >> n) & 1] }
        for targetTier in [Tier?.none, .queue] {
            for responder in MailKeyResponder.allCases {
                for zone in [MailKeyZone.list, .reader] {
                    keyStates.append(ListKeyState(
                        menu: MenuState(
                            signedIn: bit(0), fullViewOpen: bit(1), mailSurfaceIsKey: bit(2),
                            modalOpen: bit(3), targetTier: targetTier, emailLoaded: bit(4),
                            readerReplying: bit(5), teamModeAvailable: false,
                            listHasSearchField: bit(6)),
                        responder: responder, composingText: bit(7), zone: zone,
                        showsRows: bit(8), itemCount: bit(9) ? 3 : 0))
                }
            }
        }
    }
    func fires(_ key: ListKey, _ s: ListKeyState, isRepeat: Bool = false) -> ListKeyAction? {
        ListKeyRules.action(for: key, isRepeat: isRepeat, in: s)
    }
    func noKeyFires(_ s: ListKeyState) -> Bool {
        ListKey.allCases.allSatisfy { fires($0, s) == nil && fires($0, s, isRepeat: true) == nil }
    }
    check("no key fires while a text field or editor has focus",
          keyStates.filter { $0.responder == .text }.allSatisfy(noKeyFires))
    check("no key fires while a focused control owns the keyboard (Return, arrows, Esc included)",
          keyStates.filter { $0.responder == .control }.allSatisfy(noKeyFires))
    check("no key fires while an input method is composing, Esc included",
          keyStates.filter(\.composingText).allSatisfy(noKeyFires))
    check("no key fires under a modal, signed out, or off the key mail surface",
          keyStates.filter {
              $0.menu.modalOpen || !$0.menu.signedIn || !$0.menu.mailSurfaceIsKey
                  || !$0.menu.fullViewOpen || !$0.menu.listHasSearchField
          }.allSatisfy(noKeyFires))
    check("in the reading pane only Esc is taken, and it returns to the list",
          keyStates.filter(\.readerFocused).allSatisfy { s in
              ListKey.allCases.allSatisfy { key in
                  let action = fires(key, s)
                  return action == nil || (key == .escape && action == .backToList)
              }
          })
    check("Esc in the list is left to the system",
          keyStates.filter { !$0.readerFocused }.allSatisfy { fires(.escape, $0) == nil })
    func responder(
        windowOrNil: Bool = false, text: Bool = false, web: Bool = false, containsList: Bool = false
    ) -> MailKeyResponder {
        MailKeyResponder.classify(MailKeyResponder.Facts(
            isWindowOrNil: windowOrNil, isText: text, inWebView: web, containsList: containsList))
    }
    check("focus counts as the list only on the window, nothing, or a container of the list",
          responder(windowOrNil: true) == .list && responder(containsList: true) == .list
          && responder() == .control)
    check("a text field or the message web view is never mistaken for the list",
          responder(text: true) == .text && responder(text: true, containsList: true) == .text
          && responder(web: true) == .web && responder(web: true, containsList: true) == .web
          && responder(windowOrNil: true, text: true) == .text)
    check("the opening focus is released only from the search field's default focus",
          ListKeyRules.releasesOpeningFocus(
              responder: .text, fieldIsSearch: true, searchRequested: false, modalOpen: false)
          && !ListKeyRules.releasesOpeningFocus(
              responder: .text, fieldIsSearch: true, searchRequested: true, modalOpen: false)
          && !ListKeyRules.releasesOpeningFocus(
              responder: .text, fieldIsSearch: true, searchRequested: false, modalOpen: true)
          && !ListKeyRules.releasesOpeningFocus(
              responder: .text, fieldIsSearch: false, searchRequested: false, modalOpen: false)
          && MailKeyResponder.allCases.filter { $0 != .text }.allSatisfy {
              !ListKeyRules.releasesOpeningFocus(
                  responder: $0, fieldIsSearch: true, searchRequested: false, modalOpen: false)
          })
    check("e and r fire only where the Message menu enables Dismiss and Reply",
          keyStates.allSatisfy { s in
              (fires(.e, s) == nil || MenuRules.isEnabled(.dismiss, in: s.menu))
                  && (fires(.r, s) == nil || MenuRules.isEnabled(.reply, in: s.menu))
                  && (fires(.slash, s) == nil || MenuRules.isEnabled(.find, in: s.menu))
          })
    check("selection never moves while an inline reply is open, or with no rows",
          keyStates.filter { $0.menu.readerReplying || !$0.showsRows || $0.itemCount == 0 }
              .allSatisfy { s in [ListKey.up, .down, .j, .k].allSatisfy { fires($0, s) == nil } })
    check("a held key repeats moves only: never open, dismiss, reply or search",
          keyStates.allSatisfy { s in
              ListKey.allCases.allSatisfy { key in
                  switch fires(key, s, isRepeat: true) {
                  case nil, .move, .backToList: true
                  default: false
                  }
              }
          })
    let listReady = ListKeyState(
        menu: signedInFull, responder: .list, composingText: false, zone: .list,
        showsRows: true, itemCount: 3)
    check("in the list every key maps to its action",
          fires(.j, listReady) == .move(1) && fires(.down, listReady) == .move(1)
          && fires(.k, listReady) == .move(-1) && fires(.up, listReady) == .move(-1)
          && fires(.returnKey, listReady) == .openReader && fires(.o, listReady) == .openReader
          && fires(.e, listReady) == .dismiss && fires(.r, listReady) == .reply
          && fires(.slash, listReady) == .focusSearch)
    var noTarget = listReady
    noTarget.menu.targetTier = nil
    check("with nothing selected only moves and search are live",
          fires(.j, noTarget) == .move(1) && fires(.slash, noTarget) == .focusSearch
          && fires(.returnKey, noTarget) == nil && fires(.e, noTarget) == nil
          && fires(.r, noTarget) == nil)
    func resolve(
        _ characters: String?, _ keyCode: Int, shift: Bool = false, chord: Bool = false
    ) -> ListKey? {
        ListKeyRules.key(
            characters: characters, keyCode: UInt16(keyCode), shift: shift,
            commandControlOrOption: chord)
    }
    check("keys resolve by character, arrows and Return/Esc by key code",
          resolve("j", kVK_ANSI_J) == .j && resolve("k", kVK_ANSI_K) == .k
          && resolve("o", kVK_ANSI_O) == .o && resolve("e", kVK_ANSI_E) == .e
          && resolve("r", kVK_ANSI_R) == .r && resolve("/", kVK_ANSI_Slash) == .slash
          && resolve("\u{F700}", kVK_UpArrow) == .up && resolve("\u{F701}", kVK_DownArrow) == .down
          && resolve("\r", kVK_Return) == .returnKey
          && resolve("\u{3}", kVK_ANSI_KeypadEnter) == .returnKey
          && resolve("\u{1B}", kVK_Escape) == .escape)
    check("a non-Latin input source falls back to the key position",
          resolve("ㅓ", kVK_ANSI_J) == .j && resolve("ㅏ", kVK_ANSI_K) == .k
          && resolve("ㄷ", kVK_ANSI_E) == .e && resolve("ㄱ", kVK_ANSI_R) == .r)
    check("a Latin layout is read by character, not position (Dvorak)",
          resolve("h", kVK_ANSI_J) == nil && resolve("j", kVK_ANSI_C) == .j)
    check("⌘/⌃/⌥ chords never resolve: those belong to the menus",
          ["j", "k", "o", "e", "r", "/", "\r"].allSatisfy { resolve($0, kVK_ANSI_J, chord: true) == nil }
          && resolve(nil, kVK_UpArrow, chord: true) == nil)
    check("Shift resolves nothing but a layout's shifted slash",
          resolve("J", kVK_ANSI_J, shift: true) == nil && resolve("?", kVK_ANSI_Slash, shift: true) == nil
          && resolve(nil, kVK_DownArrow, shift: true) == nil
          && resolve("ㅓ", kVK_ANSI_J, shift: true) == nil
          && resolve("/", kVK_ANSI_7, shift: true) == .slash)
    check("the reading pane's bare 1/2/3 quick replies are not list keys",
          ["1", "2", "3", "4", "5"].allSatisfy { resolve($0, kVK_ANSI_1) == nil }
          && lineOffenders {
              $0.contains(".keyboardShortcut(KeyEquivalent(Character(\"\\(index + 1)\")), modifiers: [])")
          }.contains("ReadingPane.swift"))
    let rowIds = ["a", "b", "c"]
    check("moves step one row, clamp at the edges and start at the top",
          ListKeyRules.movedSelection(ids: rowIds, selected: "a", delta: 1) == "b"
          && ListKeyRules.movedSelection(ids: rowIds, selected: "b", delta: -1) == "a"
          && ListKeyRules.movedSelection(ids: rowIds, selected: "c", delta: 1) == nil
          && ListKeyRules.movedSelection(ids: rowIds, selected: "a", delta: -1) == nil
          && ListKeyRules.movedSelection(ids: rowIds, selected: nil, delta: 1) == "a"
          && ListKeyRules.movedSelection(ids: rowIds, selected: nil, delta: -1) == "a"
          && ListKeyRules.movedSelection(ids: rowIds, selected: "gone", delta: 1) == "a"
          && ListKeyRules.movedSelection(ids: [], selected: nil, delta: 1) == nil)
    check("after a dismiss the next row is selected, else the previous, else none",
          ListKeyRules.selectionAfterRemoval(ids: rowIds, removed: "a", present: ["b", "c"]) == "b"
          && ListKeyRules.selectionAfterRemoval(ids: rowIds, removed: "c", present: ["a", "b"]) == "b"
          && ListKeyRules.selectionAfterRemoval(ids: ["a"], removed: "a", present: []) == nil
          && ListKeyRules.selectionAfterRemoval(ids: rowIds, removed: "gone", present: ["a"]) == nil)
    check("the auto-advance target must still exist: nearest surviving row, never a ghost",
          ListKeyRules.selectionAfterRemoval(ids: rowIds, removed: "a", present: ["c"]) == "c"
          && ListKeyRules.selectionAfterRemoval(ids: rowIds, removed: "b", present: ["a"]) == "a"
          && ListKeyRules.selectionAfterRemoval(ids: rowIds, removed: "b", present: []) == nil
          // A failed dismiss leaves the row in place; it is never its own successor.
          && ListKeyRules.selectionAfterRemoval(ids: ["a"], removed: "a", present: ["a"]) == nil
          && ListKeyRules.selectionAfterRemoval(
              ids: ["a", "b", "c", "d", "e"], removed: "c", present: ["a", "b", "e"]) == "e")
    func source(named name: String) -> String {
        swiftFiles.first { $0.lastPathComponent == name }
            .flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""
    }
    // "Get update" must install in place; the release page is only
    // SelfUpdate's fallback (0.4.80105 shipped a button that just opened it).
    let prefsSource = source(named: "PreferencesView.swift")
    check("Settings update button runs SelfUpdate",
          prefsSource.contains("SelfUpdate.run(version: version)")
          && !prefsSource.contains("UpdateCheck.openReleasePage()"))
    let mailSectionSource = source(named: "MailSection.swift")
    // FullList's own source: the struct is the only declaration in its file.
    let fullListFile = source(named: "FullList.swift")
    let fullListSource = fullListFile.components(separatedBy: "struct FullList: View").dropFirst().first ?? ""
    check("FullList.swift holds FullList and nothing else",
          fullListFile.components(separatedBy: "\nstruct ").count == 2
          && !fullListFile.contains("\nprivate struct ") && !fullListFile.contains("\nextension "))
    check("list keys run the click and menu paths, never their own",
          fullListSource.contains("ListKeyRules.action(for:")
          && fullListSource.contains("actions.onSelect(") && fullListSource.contains("actions.onDismiss(")
          && fullListSource.contains("model.requestReply()")
          && fullListSource.contains("model.searchFocusPending = true")
          && !fullListSource.contains("model.select(") && !fullListSource.contains("model.dismiss("))
    check("the mail list keeps ScrollView + LazyVStack (no List migration in M3)",
          lineOffenders { $0.contains("List(selection:") }.isEmpty
          && fullListSource.contains("ScrollViewReader") && fullListSource.contains("LazyVStack(")
          && fullListSource.contains("proxy.scrollTo("))
    check("the key zone is per window: owned by MailSection, not the shared model",
          lineOffenders { $0.contains("mailKeyZone") }.isEmpty
          && mailSectionSource.contains("@State private var keyZone: MailKeyZone")
          && fullListSource.contains("@Binding var keyZone: MailKeyZone"))
    let listKeysSource = swiftFiles.first { $0.lastPathComponent == "ListKeys.swift" }
        .flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""
    check("the key monitor is removed with its view",
          listKeysSource.contains("deinit {") && listKeysSource.contains("dismantleNSView")
          && listKeysSource.components(separatedBy: "NSEvent.removeMonitor(").count >= 3)
    let readmeText = (try? String(
        contentsOf: sourceDir.deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("README.md"), encoding: .utf8)) ?? ""
    check("the README documents every list key",
          ["`↑` / `↓`", "`j` / `k`", "`Return` / `o`", "`Esc`", "`e`", "`r`", "`/`"]
              .allSatisfy { readmeText.contains($0) }
          && readmeText.contains("form field inside an email"))

    print(failures == 0 ? "\nALL CHECKS PASSED" : "\n\(failures) CHECK(S) FAILED")
    return failures == 0
}

/// Every Swift source of the target, feature subfolders included. The source
/// pins read files by name, so a flat listing would silently skip Pill/,
/// Shell/, Mail/, Calendar/, Assistant/ and Shared/.
func swiftSources(under dir: URL) -> [URL] {
    let walker = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: nil)
    return (walker?.compactMap { $0 as? URL } ?? []).filter { $0.pathExtension == "swift" }
}
