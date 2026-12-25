import AppKit
import Foundation
import Security
import SwiftUI
import UserNotifications

// MARK: - Which mail gets a banner (PUSH and MEETING lanes)

/// What has already been announced, for one account, across launches.
///
/// Founder decision 2026-10-15: PUSH mail is announced with standard macOS
/// notification banners (the pill and its cards are gone). The ledger is what
/// keeps that honest:
/// - the first sync for an account is a silent baseline, so signing in never
///   fires a banner per message already sitting in the inbox;
/// - an id is announced at most once, and the record survives relaunch, so a
///   restart neither repeats banners nor (unlike the old per-launch baseline)
///   silently swallows PUSH mail that arrived while Klorn was quit.
struct PushLedger: Codable, Equatable, Sendable {
    /// The account (JWT subject) the ids belong to. A ledger written for
    /// another account is never reused — that account starts a new baseline.
    var owner: String?
    var baselineEstablished: Bool
    /// Announced (or baselined, or dropped, or held for the catch-up) item
    /// ids, oldest first, capped at `cap`: no plan offers them again. One
    /// record for both lanes, so a mail re-tiered PUSH → MEETING is not
    /// announced twice.
    var notified: [String]
    /// The MEETING lane's own baseline (2026-11-07, when MEETING mail started
    /// getting banners). nil on a ledger saved before then: its baseline only
    /// covered PUSH, so the MEETING mail already sitting in the lane is
    /// recorded silently on the first sync after the update instead of
    /// arriving as a burst.
    var meetingBaselineEstablished: Bool? = nil
    /// PUSH mail held during quiet hours, or while the server's gate gave no
    /// answer, oldest first, waiting for the catch-up (`HeldBanners`). Also
    /// in `notified`, so it is never planned again. nil on a ledger saved
    /// before it (none held).
    var held: [String]? = nil
    /// Some of `held` arrived while Klorn was quit (N6): the catch-up's
    /// summary reads "while Klorn was closed". nil when nothing is held.
    var heldWhileClosed: Bool? = nil
    /// `held` was held because the server's gate gave no answer, and no
    /// quiet-hours answer has confirmed it since (2026-11-12): the catch-up's
    /// summary reads "N urgent emails need you", not "during quiet hours".
    /// nil when nothing is held, or quiet hours were confirmed.
    var heldUnconfirmed: Bool? = nil

    /// Ids kept. Far above any PUSH lane's size, so trimming only ever drops
    /// ids that left the lane long ago.
    static let cap = 2000
    /// Banners posted for one sync at most. More new mail than this at once
    /// (a long time offline) is never dropped: `BannerBatch` posts the first
    /// `maxBannersPerSync - 1` on their own and ONE "+N more need you" summary
    /// for the rest — a wall of banners is noise, not an interrupt.
    static let maxBannersPerSync = 5

    static func fresh(owner: String?) -> PushLedger {
        PushLedger(owner: owner, baselineEstablished: false, notified: [])
    }

    /// The ledger to use for `owner`: the stored one if it is theirs, else a
    /// new baseline. Pure.
    static func resolve(stored: PushLedger?, owner: String?) -> PushLedger {
        guard let stored, stored.owner == owner else { return fresh(owner: owner) }
        return stored
    }

    /// This ledger with `id` recorded (newest last, capped). Pure.
    func recording(_ id: String) -> PushLedger {
        var next = self
        next.notified = Array((notified.filter { $0 != id } + [id]).suffix(Self.cap))
        next.baselineEstablished = true
        return next
    }

    struct Plan: Equatable {
        /// Every new mail to announce, PUSH first (empty on a baseline).
        let toNotify: [FirewallItem]
        let next: PushLedger
        /// Every new PUSH mail of this sync (empty on a baseline): what quiet
        /// hours, or no answer from the server, hold for the catch-up.
        var unseenPush: [FirewallItem] = []
    }

    /// Plan the banners for the PUSH and MEETING lanes as they are now: ids
    /// not seen before, each once (PUSH first, a mail in both lanes counted
    /// once). All of them: how many get a banner of their own is
    /// `BannerBatch`'s call, so nothing is recorded without one. Pure.
    func plan(pushItems: [FirewallItem], meetingItems: [FirewallItem] = []) -> Plan {
        let known = Set(notified)
        var seenNow = Set<String>()
        let isNew = { (item: FirewallItem) in !known.contains(item.id) && seenNow.insert(item.id).inserted }
        let unseenPush = pushItems.filter(isNew)
        let unseenMeeting = meetingItems.filter(isNew)
        var next = self
        next.notified = Array((notified + (unseenPush + unseenMeeting).map(\.id)).suffix(Self.cap))
        next.baselineEstablished = true
        next.meetingBaselineEstablished = true
        guard baselineEstablished else { return Plan(toNotify: [], next: next) }
        let meetingDue = meetingBaselineEstablished == true ? unseenMeeting : []
        return Plan(
            toNotify: unseenPush + meetingDue, next: next, unseenPush: unseenPush)
    }
}

/// Where the ledger persists. A seam: the shipped app uses UserDefaults, the
/// self-check an in-memory store.
@MainActor
protocol PushLedgerStoring: AnyObject {
    func load() -> PushLedger?
    func save(_ ledger: PushLedger)
    func clear()
}

@MainActor
final class UserDefaultsPushLedgerStore: PushLedgerStoring {
    static let key = "klorn.push.ledger"
    /// The meeting-banner ledger: same shape, its own record.
    static let meetingKey = "klorn.meeting.ledger"
    private let defaults: UserDefaults
    private let key: String

    init(defaults: UserDefaults = .standard, key: String = UserDefaultsPushLedgerStore.key) {
        self.defaults = defaults
        self.key = key
    }

    func load() -> PushLedger? {
        guard let data = defaults.data(forKey: key) else { return nil }
        do {
            return try JSONDecoder().decode(PushLedger.self, from: data)
        } catch {
            // A corrupt record must not block banners forever: start a new
            // baseline (silent), which is the safe direction.
            Log.app.error("push ledger unreadable, starting a new baseline")
            return nil
        }
    }

    func save(_ ledger: PushLedger) {
        do {
            defaults.set(try JSONEncoder().encode(ledger), forKey: key)
        } catch {
            Log.app.error("push ledger not saved: \(String(describing: error), privacy: .private)")
        }
    }

    func clear() { defaults.removeObject(forKey: key) }
}

@MainActor
final class InMemoryPushLedgerStore: PushLedgerStoring {
    private(set) var stored: PushLedger?
    init(_ stored: PushLedger? = nil) { self.stored = stored }
    func load() -> PushLedger? { stored }
    func save(_ ledger: PushLedger) { stored = ledger }
    func clear() { stored = nil }
}

// MARK: - Posting banners

/// What one banner says. Sender, subject and the judge's reason
/// (`MailBannerContent`): never the mail's body text, so a banner on a
/// shared screen never shows the mail's contents. Pure.
///
/// NT3 layout (founder decision 2026-11-17): title = sender, subtitle =
/// subject, body = the reason line (a verified quote, else the reason). With
/// no reason the subject is the body and there is no subtitle.
struct PushBanner: Equatable, Sendable {
    let identifier: String
    let title: String
    let body: String
    /// The subject on a mail banner, led by the lane name on a MEETING-lane
    /// mail so it reads differently from PUSH at a glance. nil (no line) for
    /// summaries and meeting reminders.
    var subtitle: String? = nil
    /// Time Sensitive for one PUSH or MEETING mail and an imminent meeting;
    /// the default level for summaries (`BannerInterruption`).
    var interruption: BannerInterruption = .standard
    /// The buttons (`BannerActions`): Reply / Later / Done on a mail, Join on
    /// a meeting with a safe link. nil (none) for summaries.
    var category: BannerCategory? = nil
    /// The Notification Center group: per mail, the meetings', or the
    /// summaries' shared one.
    var thread: String = PushNotifier.threadIdentifier
    /// What a background button needs (the mail id for Later, the join
    /// link). Plain strings, never mail content.
    var userInfo: [String: String] = [:]

    /// `row`: the bell row for this mail (`NotificationCenterStore.row(forEmail:)`),
    /// when the store already holds it. Its verified quote is the reason line
    /// the server rang with (NC1); without one, the judge's reason on the item.
    static func make(for item: FirewallItem, row: NotificationWire? = nil) -> PushBanner {
        if VerificationAlert.isSensitive(item) {
            return PushBanner(
                identifier: PushNotifier.notificationIdentifier(for: item.id),
                title: L("verification.banner.title"), body: L("verification.banner.open"))
        }
        let words = MailBannerContent.lines(
            from: item.email?.from.map(decodeHTMLEntities),
            subject: decodeHTMLEntities(item.email?.subject ?? item.title),
            reason: bannerReason(item: item, row: row))
        let subject = words.reason.isEmpty ? nil : words.subject
        let lane = item.tier == .meeting ? Tier.meeting.label : nil
        let subtitle = [lane, subject].compactMap { $0 }.joined(separator: " · ")
        let emailID = item.email?.emailDbId
        return PushBanner(
            identifier: PushNotifier.notificationIdentifier(for: item.id),
            title: words.title,
            body: words.reason.isEmpty ? words.subject : words.reason,
            subtitle: subtitle.isEmpty ? nil : subtitle,
            interruption: .forLane(item.tier),
            category: emailID == nil ? nil : .mail,
            thread: emailID.map(PushNotifier.mailThreadIdentifier(for:)) ?? PushNotifier.threadIdentifier,
            userInfo: emailID.map { [BannerActions.emailIDKey: $0] } ?? [:])
    }

    /// The bell row's reason when it carries a verified quote; otherwise the
    /// item's tier reason as an unverified one (never a quote). Pure.
    static func bannerReason(item: FirewallItem, row: NotificationWire?) -> NotificationReason? {
        if let reason = row?.reason, reason.verified, let quote = reason.quote, !quote.isEmpty { return reason }
        return rowTierReason(item.tierReason).map {
            NotificationReason(text: $0, verified: false, quote: nil, quoteIn: nil)
        }
    }
}

/// How hard a banner may interrupt (2026-11-13). A banner about one PUSH- or
/// MEETING-lane mail, the two lanes the server rings for
/// (`ringForFirewallEmail`), is Time Sensitive: it gets through a Focus mode
/// and the scheduled Summary when the user allows that for Klorn. The
/// "+N more", held, while-closed and delayed summaries, and meeting reminders,
/// keep the default level. Pure.
enum BannerInterruption: Equatable, Sendable {
    case standard
    case timeSensitive

    static func forLane(_ tier: Tier) -> BannerInterruption {
        switch tier {
        case .push, .meeting: .timeSensitive
        case .queue, .info, .silent: .standard
        }
    }

    /// The level to post at. Time Sensitive needs a restricted entitlement
    /// that only the Developer ID release claims (`TimeSensitiveEntitlement`);
    /// any other build posts at the default level rather than rely on what
    /// macOS does with an unentitled request. `interruptionLevel` is macOS
    /// 12+; the package's floor is macOS 14, so the compiler is the guard.
    func level(entitled: Bool) -> UNNotificationInterruptionLevel {
        self == .timeSensitive && entitled ? .timeSensitive : .active
    }
}

/// Whether this build claims Time Sensitive notifications, read once from
/// its own code signature (Security's SecTask: synchronous, no notification
/// center, no actor). Only the Developer ID release does, authorized by the
/// provisioning profile embedded at Contents/embedded.provisionprofile
/// (desktop-release.yml); `swift run`, the ad-hoc build and a release without
/// the profile do not.
enum TimeSensitiveEntitlement {
    nonisolated static let key = "com.apple.developer.usernotifications.time-sensitive"

    nonisolated static let isClaimed: Bool = {
        guard let task = SecTaskCreateFromSelf(nil) else { return false }
        return claimed(SecTaskCopyValueForEntitlement(task, key as CFString, nil))
    }()

    /// A claim is a boolean true; absent, false or any other type is none. Pure.
    nonisolated static func claimed(_ value: CFTypeRef?) -> Bool {
        guard let value, CFGetTypeID(value) == CFBooleanGetTypeID() else { return false }
        return (value as? Bool) == true
    }
}

/// The mail a sync may announce: the PUSH and MEETING lanes, the two the server
/// rings on web, mobile and Windows (packages/api judge/email-firewall.ts
/// `ringForFirewallEmail`). Pure.
struct BannerMail: Equatable, Sendable {
    let push: [FirewallItem]
    let meeting: [FirewallItem]

    var isEmpty: Bool { push.isEmpty && meeting.isEmpty }

    static func from(_ response: FirewallResponse) -> BannerMail {
        BannerMail(push: response.items(for: .push), meeting: response.items(for: .meeting))
    }

    func withoutAlreadyAnnouncedVerification(_ ids: Set<String>) -> BannerMail {
        func unannounced(_ item: FirewallItem) -> Bool {
            guard let id = item.email?.emailDbId else { return true }
            return !ids.contains(id)
        }
        return BannerMail(push: push.filter(unannounced), meeting: meeting.filter(unannounced))
    }
}

/// The "starting soon" banner for a meeting (NT3): the title, and a line
/// with the minutes left and the video service ("In 8 min · Google Meet").
/// No description, location, attendees or the link itself in the words; a
/// safe https join link rides along for the Join button. Imminent, so Time
/// Sensitive. Pure (`now` is an input).
enum MeetingBanner {
    static func make(for event: CalendarEventWire, now: Date) -> PushBanner {
        let start = meetingStart(event.startTime)
        let minutes = start.map { max(1, Int(($0.timeIntervalSince(now) / 60).rounded())) } ?? 1
        let link = MeetingLink.safeURL(event.meetingLink)
        let provider = link.flatMap(MeetingProvider.name(for:))
        return PushBanner(
            identifier: PushNotifier.meetingIdentifier(for: event.id),
            title: event.title.isEmpty ? "Klorn" : event.title,
            body: [L("meeting.banner.soon", minutes), provider].compactMap { $0 }.joined(separator: " · "),
            interruption: .timeSensitive,
            category: link == nil ? nil : .meetingJoin,
            thread: PushNotifier.meetingThreadIdentifier,
            userInfo: link.map { [BannerActions.meetingLinkKey: $0.absoluteString] } ?? [:])
    }
}

/// When Klorn asks macOS for banner permission (2026-11-12): signed in, not
/// yet asked this session, and macOS has no answer yet — whatever the launch
/// mode. The first sync asks, so a Mac that only ever starts Klorn at login
/// is asked too (before, it never was, and its banners were silently
/// refused). Once the user allowed or denied, Klorn never asks again: macOS
/// would not show the prompt anyway, and Settings ▸ Notifications points to
/// System Settings when it was denied. Pure.
enum NotificationPermissionRules {
    static func shouldRequest(signedIn: Bool, alreadyRequested: Bool, status: NotificationPermission) -> Bool {
        signedIn && !alreadyRequested && status == .notDetermined
    }
}

/// One sync's new mail as banners (2026-11-12). Up to
/// `PushLedger.maxBannersPerSync` mails each get their own; past that, the
/// first `maxBannersPerSync - 1` do and ONE "+N more need you" summary
/// covers the rest, so a burst never drops mail silently and never stacks
/// more than the cap. A tap on the summary opens Today, which lists the PUSH
/// and MEETING mail it counts. Pure.
enum BannerBatch {
    /// `each` gets a banner per mail, `more` the one summary (empty or two
    /// or more). Order kept: PUSH first, as planned.
    static func split(_ items: [FirewallItem], cap: Int = PushLedger.maxBannersPerSync)
        -> (each: [FirewallItem], more: [FirewallItem]) {
        guard items.count > cap else { return (items, []) }
        let shown = max(cap - 1, 0)
        return (Array(items.prefix(shown)), Array(items.dropFirst(shown)))
    }

    /// The banners for `items`, in posting order: the mails, then the summary.
    static func banners(
        for items: [FirewallItem], row: (FirewallItem) -> NotificationWire? = { _ in nil }
    ) -> [PushBanner] {
        let (each, more) = split(items)
        return each.map { PushBanner.make(for: $0, row: row($0)) } + (more.isEmpty ? [] : [moreSummary(for: more)])
    }

    /// "+N more need you", naming up to three senders — no subject, so one
    /// banner never lists several mails' contents.
    static func moreSummary(for items: [FirewallItem]) -> PushBanner {
        let senders = items.map { senderDisplayName($0.email?.from.map(decodeHTMLEntities)) }
        return PushBanner(
            identifier: PushNotifier.moreIdentifier(for: items.first?.id ?? ""),
            title: L("push.moreSummary.title", items.count),
            body: HeldBanners.formatSenders(senders))
    }
}

/// Banners cover every inbox, whatever the list is scoped to. With a scoped
/// selection the queue holds one inbox only, so a sync also reads the
/// unscoped lane for banners (the firewall endpoint has no lane filter; the
/// response is cached as the "all" snapshot, which a switch to All paints).
enum PushBannerSource {
    static func needsUnscopedFetch(selection: String) -> Bool {
        inboxQueryParam(selected: selection) != nil
    }
}

/// Whether macOS lets Klorn post banners.
enum NotificationPermission: Equatable, Sendable {
    case notDetermined, authorized, denied
    /// Unbundled `swift run`: there is no notification center to ask.
    case unavailable
}

/// The notification center, behind a seam so the self-check never posts a
/// real banner or raises a real permission prompt.
@MainActor
protocol PushNotifying: AnyObject {
    func requestAuthorization() async -> NotificationPermission
    func permission() async -> NotificationPermission
    func post(_ banner: PushBanner)
    /// The same banner with other buttons, without a sound; nothing once the
    /// user has used or closed it.
    func replace(_ banner: PushBanner) async
    func clearAll()
}

/// The real notification center. Gated on a bundle identifier: an unbundled
/// `swift run` has none and UNUserNotificationCenter is unusable there.
@MainActor
final class SystemPushNotifier: PushNotifying {
    private var isAvailable: Bool { PushNotifier.isAvailable }
    /// Where a posted banner's `shown` receipt goes (NotificationReceipts.swift);
    /// nil reports nothing.
    private let receipts: NotificationReceiptReporter?

    init(receipts: NotificationReceiptReporter? = nil) {
        self.receipts = receipts
    }

    func requestAuthorization() async -> NotificationPermission {
        guard isAvailable else { return .unavailable }
        do {
            _ = try await UNUserNotificationCenter.current()
                .requestAuthorization(options: [.alert, .sound])
        } catch {
            Log.app.error("notification permission request failed: \(String(describing: error), privacy: .private)")
        }
        return await permission()
    }

    func permission() async -> NotificationPermission {
        guard isAvailable else { return .unavailable }
        return PushNotifier.permission(for: await NotificationCenterCalls.authorizationStatus())
    }

    func post(_ banner: PushBanner) {
        guard isAvailable else {
            Log.app.debug("push banner skipped (unbundled run): \(banner.identifier, privacy: .public)")
            return
        }
        let content = Self.content(for: banner, entitled: TimeSensitiveEntitlement.isClaimed)
        let request = UNNotificationRequest(identifier: banner.identifier, content: content, trigger: nil)
        NotificationCenterCalls.add(request, receipts: receipts)
    }

    func replace(_ banner: PushBanner) async {
        guard isAvailable else { return }
        // macOS may take a moment to list a banner that was just posted.
        for wait in [0, 300, 700] {
            try? await Task.sleep(for: .milliseconds(wait))
            guard await NotificationCenterCalls.isDelivered(banner.identifier) else { continue }
            // Its `shown` receipt went out with the first one.
            NotificationCenterCalls.add(UNNotificationRequest(
                identifier: banner.identifier, content: Self.replacement(for: banner), trigger: nil), receipts: nil)
            return
        }
    }

    /// Silent, but not `.passive`: macOS presents a replaced notification again
    /// at its own level, and a passive one goes to the list without a banner.
    nonisolated static func replacement(for banner: PushBanner) -> UNMutableNotificationContent {
        let content = content(for: banner, entitled: false)
        content.sound = nil
        return content
    }

    /// What a banner posts: no notification center involved, so the
    /// self-check inspects it. `entitled`: this build claims Time Sensitive.
    nonisolated static func content(for banner: PushBanner, entitled: Bool) -> UNMutableNotificationContent {
        let content = UNMutableNotificationContent()
        content.title = banner.title
        if let subtitle = banner.subtitle { content.subtitle = subtitle }
        content.body = banner.body
        content.sound = .default
        content.threadIdentifier = banner.thread
        content.interruptionLevel = banner.interruption.level(entitled: entitled)
        if let category = banner.category { content.categoryIdentifier = category.rawValue }
        if !banner.userInfo.isEmpty { content.userInfo = banner.userInfo }
        return content
    }

    /// The Reply / Later / Done and Join buttons, registered once at launch
    /// before the first banner can be posted. Unbundled `swift run`: nothing.
    static func registerCategories() {
        guard PushNotifier.isAvailable else { return }
        UNUserNotificationCenter.current().setNotificationCategories(BannerActions.categories())
    }

    /// Sign-out: take this account's banners out of Notification Center —
    /// the sender and subject on them belong to the account that left.
    func clearAll() {
        guard isAvailable else { return }
        let center = UNUserNotificationCenter.current()
        center.removeAllDeliveredNotifications()
        center.removeAllPendingNotificationRequests()
    }
}

/// The notifier of a model that is not the shipped app's (built with an
/// injected token store: the self-check). It answers as an unbundled
/// `swift run` does — `.unavailable`, nothing posted — so the harness gives
/// the same result packaged or not. Through the assembled Klorn.app the real
/// center would answer with the Mac's own permission (a CI runner's is never
/// answered, which held every banner and failed desktop-v0.4.80120's
/// release), and could prompt or clear that Mac's real Klorn banners.
@MainActor
final class NoPushNotifier: PushNotifying {
    func requestAuthorization() async -> NotificationPermission { .unavailable }
    func permission() async -> NotificationPermission { .unavailable }
    func post(_ banner: PushBanner) {}
    func replace(_ banner: PushBanner) async {}
    func clearAll() {}
}

/// UNUserNotificationCenter's callback APIs, called from outside any actor.
///
/// Their completion handlers run on the notification center's own queue. A
/// closure written inside a @MainActor type inherits main-actor isolation, and
/// Swift 6 checks that isolation when the closure runs: 0.4.80106 crashed at
/// every launch with EXC_BREAKPOINT in `closure #1 in
/// SystemPushNotifier.permission()` on the
/// `UNUserNotificationServiceConnection.call-out` thread. Closures created in
/// these nonisolated functions carry no isolation, so nothing is asserted when
/// the callback arrives. (The async `notificationSettings()` is no way out:
/// UNNotificationSettings is not Sendable on the Xcode 16 SDK CI builds with,
/// so it cannot cross the await. UNAuthorizationStatus, a plain enum, can.)
enum NotificationCenterCalls {
    nonisolated static func authorizationStatus() async -> UNAuthorizationStatus {
        await withCheckedContinuation { continuation in
            UNUserNotificationCenter.current().getNotificationSettings { settings in
                continuation.resume(returning: settings.authorizationStatus)
            }
        }
    }

    nonisolated static func isDelivered(_ identifier: String) async -> Bool {
        await withCheckedContinuation { continuation in
            UNUserNotificationCenter.current().getDeliveredNotifications { delivered in
                continuation.resume(returning: delivered.contains { $0.request.identifier == identifier })
            }
        }
    }

    /// Posts `request`; once macOS accepted it (no error), its `shown`
    /// receipt goes to `receipts` — none for a summary (NotificationReceiptRules).
    /// The receipt is built here, before the callback, and both captures are
    /// Sendable: nothing in the closure touches an actor.
    nonisolated static func add(_ request: UNNotificationRequest, receipts: NotificationReceiptReporter?) {
        let receipt = NotificationReceiptRules.receipt(forIdentifier: request.identifier, event: .shown)
        UNUserNotificationCenter.current().add(request) { error in
            if let error {
                Log.app.error("push banner not posted: \(String(describing: error), privacy: .private)")
                return
            }
            if let receipt { receipts?.report(receipt) }
        }
    }
}

/// Announces newly arrived PUSH and MEETING mail: a VoiceOver announcement
/// always, and a banner per item while the Settings ▸ Notifications switch is
/// on. Posting acts on nothing — lanes classify; a banner's buttons act only
/// when the user presses one (`WindowRouter.handleNotificationResponse`).
@MainActor
final class PushAlerter {
    private let model: AppModel
    private let announce: @MainActor (String) -> Void

    init(model: AppModel, announce: @escaping @MainActor (String) -> Void = PushAlerter.voiceOver) {
        self.model = model
        self.announce = announce
    }

    /// Every item is announced; past the per-sync cap the rest share one
    /// summary banner (`BannerBatch`). Returns what was posted, for the harness.
    @discardableResult
    func handleNewPush(_ items: [FirewallItem]) -> [PushBanner] {
        guard !items.isEmpty else { return [] }
        // WCAG 4.1.3 Status Messages: fires whatever the banner switch says.
        announce(Self.announcement(for: items))
        guard model.settings.notificationsEnabled else { return [] }
        // The bell rows already in memory: no network on the banner path.
        // An empty store asks for its rows in the background, for the next one.
        let bell = model.notificationCenter
        if bell.rows.isEmpty { bell.nudge() }
        let banners = BannerBatch.banners(for: items) { bell.row(forEmail: $0.email?.emailDbId) }
        banners.forEach { model.pushNotifier.post($0) }
        return banners
    }

    /// A meeting enters its lead window: one banner while the banner switch
    /// is on. Always reports it handled, so each meeting is offered once —
    /// a muted switch must not queue the banner for later.
    @discardableResult
    func handleMeetingSoon(_ event: CalendarEventWire, now: Date = Date()) -> Bool {
        let banner = MeetingBanner.make(for: event, now: now)
        announce(banner.title)
        if model.settings.notificationsEnabled { model.pushNotifier.post(banner) }
        return true
    }

    /// Urgent mail held during quiet hours, two or more: ONE summary banner
    /// (`HeldBanners.summaryBanner`) while the banner switch is on, and its
    /// title for VoiceOver either way. Returns what was posted, for the harness.
    @discardableResult
    func handleHeldSummary(_ items: [FirewallItem], kind: HeldBanners.SummaryKind = .quietHours) -> PushBanner? {
        guard !items.isEmpty else { return nil }
        let banner = HeldBanners.summaryBanner(for: items, kind: kind)
        announce(banner.title)
        guard model.settings.notificationsEnabled else { return nil }
        model.pushNotifier.post(banner)
        return banner
    }

    /// VoiceOver alone, for mail or a meeting whose banner waits only for
    /// macOS's permission prompt (`AppModel.onVoiceOverOnly`). WCAG 4.1.3:
    /// whatever the banner switch, and whatever macOS says about banners.
    func announceOnly(_ message: String) {
        announce(message)
    }

    /// VoiceOver announcement for newly arrived PUSH. Pure for testing.
    nonisolated static func pushAnnouncement(newCount n: Int) -> String {
        L("push.announce", n)
    }

    /// The announcement for one sync's new mail: each lane with its own count,
    /// PUSH first. Pure for testing.
    nonisolated static func announcement(for items: [FirewallItem]) -> String {
        let meeting = items.filter { $0.tier == .meeting }.count
        let push = items.count - meeting
        return [push > 0 ? pushAnnouncement(newCount: push) : nil,
                meeting > 0 ? L("push.announce.meeting", meeting) : nil]
            .compactMap { $0 }
            .joined(separator: " ")
    }

    static func voiceOver(_ message: String) {
        AccessibilityNotification.Announcement(message).post()
    }
}

/// Identifiers and permission mapping for our banners (PUSH and meetings).
enum PushNotifier {
    /// Namespace for our request identifiers. The item id is appended verbatim,
    /// so a tap can recover it — see `itemID(fromNotificationIdentifier:)`.
    nonisolated static let identifierPrefix = "klorn-push-"
    /// Meeting banners: the event id appended verbatim, like PUSH.
    nonisolated static let meetingPrefix = "klorn-meeting-"
    /// The quiet-hours summary: the newest held item's id appended, so each
    /// summary is its own notification. Never parsed back into an item.
    nonisolated static let summaryPrefix = "klorn-held-"
    /// The "+N more need you" summary of a burst (`BannerBatch`): the first
    /// mail it counts appended, so each is its own notification. Never parsed
    /// back into an item; a tap opens Today.
    nonisolated static let morePrefix = "klorn-more-"
    /// Groups Klorn's summary banners into one stack in Notification Center
    /// (mail and meetings have their own: `mailThreadIdentifier`,
    /// `meetingThreadIdentifier`).
    nonisolated static let threadIdentifier = "klorn-push"

    @MainActor static var isAvailable: Bool { Bundle.main.bundleIdentifier != nil }

    /// Pure, testable identity for a posted banner.
    nonisolated static func notificationIdentifier(for itemID: String) -> String {
        identifierPrefix + itemID
    }

    nonisolated static func meetingIdentifier(for eventID: String) -> String {
        meetingPrefix + eventID
    }

    nonisolated static func summaryIdentifier(for itemID: String) -> String {
        summaryPrefix + itemID
    }

    nonisolated static func moreIdentifier(for itemID: String) -> String {
        morePrefix + itemID
    }

    /// Recover the item id a banner was posted for. Returns nil for anything we
    /// did not post, so a foreign notification can never be mistaken for ours.
    /// Uses a single leading-prefix strip (not a replace) so an item id that
    /// itself contains the prefix survives the round trip.
    nonisolated static func itemID(fromNotificationIdentifier identifier: String) -> String? {
        guard identifier.hasPrefix(identifierPrefix) else { return nil }
        return String(identifier.dropFirst(identifierPrefix.count))
    }

    nonisolated static func permission(for status: UNAuthorizationStatus) -> NotificationPermission {
        switch status {
        case .notDetermined: .notDetermined
        case .denied: .denied
        case .authorized, .provisional, .ephemeral: .authorized
        @unknown default: .notDetermined
        }
    }

    nonisolated static func tapAction(
        identifier: String,
        isKnownItem: (String) -> Bool
    ) -> NotificationTapAction {
        if VerificationAlert.id(from: identifier) != nil { return .openApp }
        if identifier.hasPrefix(meetingPrefix) {
            return .openMeeting(eventID: String(identifier.dropFirst(meetingPrefix.count)))
        }
        if identifier.hasPrefix(summaryPrefix) || identifier.hasPrefix(morePrefix) { return .openToday }
        guard let id = itemID(fromNotificationIdentifier: identifier) else { return .ignore }
        return isKnownItem(id) ? .open(itemID: id) : .openApp
    }
}

/// What a tapped banner should do. Pure so the routing is verifiable without
/// a notification centre, a window server, or a running app.
enum NotificationTapAction: Equatable {
    /// Not our notification — leave it alone.
    case ignore
    /// Open this item in the main window's reading pane.
    case open(itemID: String)
    /// Ours, but the item is no longer in the queue (handled elsewhere, or the
    /// queue refreshed). Open the main window anyway: a tap never does nothing.
    case openApp
    /// A meeting banner: open the main window on Calendar.
    case openMeeting(eventID: String)
    /// A summary (held mail, or a burst's "+N more"): open the main window
    /// on Today, where the mail it counts is listed (as the Windows summary
    /// opens Today).
    case openToday
}
