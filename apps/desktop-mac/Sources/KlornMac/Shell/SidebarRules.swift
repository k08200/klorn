import Foundation

// Sidebar v2 (shell-ia.md §5.1 "사이드바 v2", 2026-12-21), the pure half:
// the Me / Team switch, today's agenda, the closed accounts row,
// the team's member order and initials, and the profile line. The same
// rules as the web's packages/web/src/lib/sidebar-v3.ts, pinned by
// `SelfCheckSidebarV2.swift`. The views live in SidebarSections.swift,
// SidebarAccounts.swift, SidebarTeam.swift and SidebarProfile.swift; native chrome only.

/// What the sidebar's lower half shows. `team` exists only for a member of
/// an organization (Klorn Teams); everyone else has `me` alone and no switch.
enum SidebarScope: String, CaseIterable, Sendable {
    case me, team

    var title: String { L("sidebar.v2.scope.\(rawValue)") }
}

enum SidebarRules {
    // MARK: Me / Team

    /// The UserDefaults key of the chosen tab (the web keeps the same name
    /// in localStorage).
    static let scopeKey = "klorn.sidebar.scope"

    /// The stored tab, but `me` whenever there is no team to show (no
    /// organization, the flag closed, still loading). A stored `team` is kept
    /// for when the organization answers.
    static func effectiveScope(stored: String?, hasTeam: Bool) -> SidebarScope {
        hasTeam && stored == SidebarScope.team.rawValue ? .team : .me
    }

    // MARK: Today's agenda

    static let agendaMax = 3
    /// Join is offered from this many minutes before the start (Calendar's
    /// Up next rule, calendar.md §7) and while the meeting runs.
    static let joinWindowMinutes = 10

    struct AgendaRow: Equatable, Identifiable, Sendable {
        let id: String
        let title: String
        let start: Date
        /// Length in whole minutes; 0 for an event with no usable end.
        let minutes: Int
        /// Running now (started, not yet ended).
        let isNow: Bool
        /// A known meeting service ("Zoom", "Google Meet"), else nil.
        let provider: String?
        /// The join link, only when `MeetingLink.safeURL` vouches for it AND
        /// the meeting is running or about to start.
        let joinURL: URL?
    }

    struct Agenda: Equatable, Sendable {
        let rows: [AgendaRow]
        /// Timed events still to come beyond the rows shown.
        let more: Int
        let allDay: Int
        /// No timed meeting is left, but some ran earlier today: "No more
        /// meetings today" rather than "No meetings today".
        let doneForToday: Bool
    }

    /// Whether Join is offered for a meeting running `start`…`end` at `now`.
    static func joinable(start: Date, end: Date, now: Date) -> Bool {
        let running = start <= now && now < end
        let soon = start >= now && start.timeIntervalSince(now) <= TimeInterval(joinWindowMinutes * 60)
        return running || soon
    }

    /// Today's timed events that have not ended, soonest first, at most
    /// `max` rows, from `GET /api/calendar/today/summary` (the running one
    /// and the ones still to start). nil while the summary is unknown.
    static func agenda(_ today: TodaySummary?, now: Date, max: Int = agendaMax) -> Agenda? {
        guard let today else { return nil }
        var seen = Set<String>()
        let listed = ([today.current].compactMap { $0 } + today.upcoming).filter { seen.insert($0.id).inserted }
        var allDay = 0
        var rows: [AgendaRow] = []
        for event in listed {
            if event.allDay {
                allDay += 1
                continue
            }
            guard let start = TodayTimelineRules.parseISO(event.startTime) else { continue }
            let end = TodayTimelineRules.parseISO(event.endTime).map { $0 < start ? start : $0 } ?? start
            // Still to come: not ended yet. A zero-length event counts until its start.
            guard end > now || start >= now else { continue }
            let url = MeetingLink.safeURL(event.meetingLink)
            rows.append(AgendaRow(
                id: event.id, title: event.title, start: start,
                minutes: Int((end.timeIntervalSince(start) / 60).rounded()),
                isNow: start <= now && now < end,
                provider: url.flatMap(MeetingProvider.name(for:)),
                joinURL: joinable(start: start, end: end, now: now) ? url : nil))
        }
        rows.sort { $0.start < $1.start }
        // The summary's total counts every event of the day; what it no
        // longer lists (and is not all-day) has ended.
        let timedToday = today.total - allDay
        return Agenda(
            rows: Array(rows.prefix(max)), more: Swift.max(0, rows.count - max), allDay: allDay,
            doneForToday: rows.isEmpty && timedToday > 0)
    }

    /// The date beside the label: "Mon, Dec 21" in the app language and the
    /// display zone.
    static func dateLabel(_ now: Date, locale: Locale = L10n.activeLocale) -> String {
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.timeZone = DisplayTimeZone.current
        formatter.setLocalizedDateFormatFromTemplate("EEEMMMd")
        return formatter.string(from: now)
    }

    /// "30 min", "1 h", "1 h 30 min"; nil for no usable length.
    static func durationText(minutes: Int) -> String? {
        guard minutes > 0 else { return nil }
        if minutes < 60 { return L("sidebar.v2.agenda.minutes", minutes) }
        let hours = minutes / 60
        let rest = minutes % 60
        return rest == 0
            ? L("sidebar.v2.agenda.hours", hours) : L("sidebar.v2.agenda.hoursMinutes", hours, rest)
    }

    /// A row's second line: "30 min · Google Meet".
    static func agendaDetail(_ row: AgendaRow) -> String {
        [durationText(minutes: row.minutes), row.provider].compactMap { $0 }.joined(separator: " · ")
    }

    /// The line under the rows: "+2 more today · 1 all-day"; nil when neither.
    static func agendaFooter(_ agenda: Agenda) -> String? {
        let parts = [
            agenda.more > 0 ? L("sidebar.v2.agenda.more", agenda.more) : nil,
            agenda.allDay > 0 ? L("sidebar.v2.agenda.allDay", agenda.allDay) : nil,
        ].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    // MARK: Accounts

    /// The UserDefaults key and values of the accounts row's open / closed
    /// choice (the web keeps the same in localStorage).
    static let accountsKey = "klorn.sidebar.accounts"
    static let accountsOpen = "open"
    static let accountsClosed = "closed"
    /// At most this many marks on the closed row.
    static let accountMarksMax = 3

    /// What the closed accounts row says.
    struct AccountsSummary: Equatable, Sendable {
        let count: Int
        /// The one account the row is about: the one the window shows, else
        /// the only one that needs sign-in, else the only account. nil = several.
        let name: String?
        let needsSignIn: Bool
        /// The account that needs sign-in is another one than `name`.
        let signInIsElsewhere: Bool
        /// One provider per service, so the same mark is not drawn twice.
        let marks: [String]
    }

    /// nil with no account. `selected` is `AppModel.selectedInbox`.
    static func accountsSummary(_ inboxes: [InboxOption], selected: String) -> AccountsSummary? {
        guard !inboxes.isEmpty else { return nil }
        let broken = inboxes.filter(\.needsReconnect)
        let picked = inboxes.count > 1 ? inboxes.filter { $0.selectionValue == selected } : []
        let about = !picked.isEmpty ? picked : !broken.isEmpty ? broken : inboxes
        var marks: [String] = []
        for provider in about.map({ $0.provider?.uppercased() ?? "" }) where !marks.contains(provider) {
            marks.append(provider)
        }
        return AccountsSummary(
            count: inboxes.count,
            name: about.count == 1 ? about.first.map { inboxDisplayLabel(email: $0.email, kind: $0.kind) } : nil,
            needsSignIn: !broken.isEmpty,
            signInIsElsewhere: !broken.isEmpty && !about.contains(where: \.needsReconnect),
            marks: Array(marks.prefix(accountMarksMax)))
    }

    // MARK: Team

    /// At most this many member rows; the rest are one "N more" row.
    static let membersMax = 5
    /// Teammates' initials stacked beside the name at the foot.
    static let teammateStackMax = 3

    /// You first, then the owner, then by name (else address).
    static func ordered(_ members: [OrgMemberWire]) -> [OrgMemberWire] {
        func label(_ member: OrgMemberWire) -> String {
            let name = member.name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return (name.isEmpty ? member.email : name).lowercased()
        }
        return members.sorted { a, b in
            if a.isYou != b.isYou { return a.isYou }
            if a.isOwner != b.isOwner { return a.isOwner }
            return label(a).localizedStandardCompare(label(b)) == .orderedAscending
        }
    }

    /// Up to two initials from a name, else from the address.
    static func initials(name: String?, email: String) -> String {
        let trimmed = name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let source = trimmed.isEmpty ? email : trimmed
        return source
            .split(whereSeparator: { $0.isWhitespace || "@._-".contains($0) })
            .prefix(2)
            .compactMap { $0.first.map { String($0).uppercased() } }
            .joined()
    }

    // MARK: Profile

    enum PlanTier: String, CaseIterable, Sendable {
        case free = "FREE", pro = "PRO", max = "MAX", team = "TEAM", enterprise = "ENTERPRISE"
    }

    /// The line under the user's name at the foot: their role in the
    /// organization when they have one, else their plan. Never the address
    /// alone: it heads the menu.
    enum ProfileSubtitle: Equatable, Sendable {
        case org(owner: Bool, name: String)
        case plan(PlanTier)
    }

    static func profileSubtitle(_ profile: MeProfile, org: (name: String, owner: Bool)?) -> ProfileSubtitle {
        if let org { return .org(owner: org.owner, name: org.name) }
        let raw = (profile.effectiveTier ?? profile.plan ?? PlanTier.free.rawValue).uppercased()
        return .plan(PlanTier(rawValue: raw) ?? .free)
    }

    static func subtitleText(_ subtitle: ProfileSubtitle) -> String {
        switch subtitle {
        case .org(let owner, let name):
            L("sidebar.v2.profile.org", L(owner ? "sidebar.v2.team.owner" : "sidebar.v2.team.member"), name)
        case .plan(let tier):
            L("sidebar.v2.plan.\(tier.rawValue)")
        }
    }

    /// The name at the foot: the user's own, else the address.
    static func displayName(_ profile: MeProfile) -> String {
        let name = profile.name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return name.isEmpty ? (profile.email ?? "") : name
    }
}
