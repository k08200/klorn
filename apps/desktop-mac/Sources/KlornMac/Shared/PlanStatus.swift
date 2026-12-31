import Foundation

/// The slice of `GET /api/billing/status` (api routes/billing.ts) the plan
/// row reads. Every field is optional: an older server, or a field it stops
/// sending, degrades the row toward "Free" instead of failing the decode.
struct BillingPlanWire: Decodable, Sendable, Equatable {
    /// The account's own plan: FREE | PRO | MAX | TEAM | ENTERPRISE.
    var plan: String?
    /// The name of the plan the account actually gets ("Free" | "Pro" |
    /// "Team" | "Enterprise"): a Klorn Teams seat or an admin role raises it
    /// above `plan`.
    var planName: String?
    /// The provider's status: active | trialing | past_due | paused | canceled.
    var subscriptionStatus: String?
    /// The next charge (ISO). While trialing it is the first charge: the trial's end.
    var renewsAt: String?
    /// When a scheduled cancellation ends access (ISO), or nil.
    var cancelAt: String?
}

/// What Settings ▸ Accounts says about the plan. Pure: built from the wire,
/// a clock and a calendar, so the self-check pins every state.
enum PlanRowState: Equatable, Sendable {
    case free
    /// A Pro trial; `daysLeft` is nil when the server sent no end date.
    /// The trial's length is the server's, never assumed here.
    case trial(daysLeft: Int?)
    /// A paying Pro subscription; `endsOn` once a cancellation is scheduled.
    case active(endsOn: Date?)
    /// A paid plan with no subscription of its own: a team seat, a comp, an admin.
    case paid(name: String)
    /// The last charge failed: Pro is off until the payment method works.
    case pastDue
    case paused
    /// The subscription ended; the account is on Free again.
    case canceled

    /// The server's plan codes and the names `planName` uses for them.
    private static let paidPlanNames = ["PRO": "Pro", "MAX": "Max", "TEAM": "Team", "ENTERPRISE": "Enterprise"]

    /// A subscription's status decides first, as on the web (`planAction` in
    /// packages/web/src/lib/subscription.ts): the webhook moves a past_due
    /// account to FREE, so the plan alone would wrongly say "Free". A
    /// scheduled cancellation outranks past_due and paused, as in the web's
    /// `subscriptionStatusLine`: someone who asked to leave is not told to
    /// fix their payment method.
    init(_ wire: BillingPlanWire, now: Date, calendar: Calendar) {
        let cancelAt = PlanDates.parse(wire.cancelAt)
        switch wire.subscriptionStatus {
        case "past_due", "paused":
            if let cancelAt {
                self = .active(endsOn: cancelAt)
            } else {
                self = wire.subscriptionStatus == "paused" ? .paused : .pastDue
            }
        case "trialing":
            let end = PlanDates.parse(wire.renewsAt) ?? cancelAt
            self = .trial(daysLeft: end.map { Self.daysLeft(until: $0, now: now, calendar: calendar) })
        case "active": self = .active(endsOn: cancelAt)
        default:
            if let name = Self.paidName(wire) {
                self = .paid(name: name)
            } else {
                self = wire.subscriptionStatus == "canceled" ? .canceled : .free
            }
        }
    }

    /// The paid plan the account gets without a live subscription, or nil on Free.
    private static func paidName(_ wire: BillingPlanWire) -> String? {
        if let name = wire.planName, paidPlanNames.values.contains(name) { return name }
        return wire.plan.flatMap { paidPlanNames[$0] }
    }

    /// Whole days from today to the end's day in `calendar`; 0 on the last day
    /// and after it.
    static func daysLeft(until end: Date, now: Date, calendar: Calendar) -> Int {
        let days = calendar.dateComponents(
            [.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: end)).day ?? 0
        return max(0, days)
    }

    /// Free and an ended subscription can upgrade; every other state has a
    /// subscription (or a paid plan) to manage. Both open the web billing page.
    var action: PlanRowAction {
        switch self {
        case .free, .canceled: .upgrade
        case .trial, .active, .paid, .pastDue, .paused: .manage
        }
    }

    /// The row's status line, in the app's language.
    func text(calendar: Calendar = DisplayTimeZone.calendar, locale: Locale = L10n.activeLocale) -> String {
        switch self {
        case .free: L("plan.free")
        case .trial(nil): L("plan.trial")
        case .trial(0?): L("plan.trial.endsToday")
        case .trial(1?): L("plan.trial.oneDay")
        case .trial(let days?): L("plan.trial.days", days)
        case .active(nil): L("plan.pro")
        case .active(let end?): L("plan.pro.endsOn", PlanDates.label(end, calendar: calendar, locale: locale))
        case .paid(let name): name
        case .pastDue: L("plan.pastDue")
        case .paused: L("plan.paused")
        case .canceled: L("plan.canceled")
        }
    }
}

/// The row's one button. Both open the web billing page (`PlanUpgrade`).
enum PlanRowAction: Equatable, Sendable {
    case upgrade
    case manage

    var label: String { L(self == .upgrade ? "plan.upgrade" : "plan.manage") }
}

/// The plan row's load: read when Settings ▸ Accounts shows.
enum PlanRowLoad: Equatable, Sendable {
    case loading
    case loaded(PlanRowState)
    case failed

    /// A failed reload keeps what an earlier one showed; a first one says it failed.
    func failing() -> PlanRowLoad {
        if case .loaded = self { return self }
        return .failed
    }
}

/// The billing dates: the API writes `toISOString()` (with milliseconds).
enum PlanDates {
    static func parse(_ iso: String?) -> Date? {
        guard let iso else { return nil }
        let withMillis = ISO8601DateFormatter()
        withMillis.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return withMillis.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
    }

    /// "Jan 8, 2027" / "2027년 1월 8일" / "2027年1月8日".
    static func label(_ date: Date, calendar: Calendar, locale: Locale) -> String {
        let formatter = DateFormatter()
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        formatter.locale = locale
        formatter.setLocalizedDateFormatFromTemplate("yMMMd")
        return formatter.string(from: date)
    }
}
