import Foundation

// Pure rules of the redesigned calendar (calendar.md Phase 5, Mac): which
// days a scope shows, where a timed event sits in the time grid, how
// overlapping events share a column, the composer's validation and wire body,
// Up next's wording and Find a time's request. No SwiftUI and no AppKit here,
// so `SelfCheckCalendarGrid` pins every rule without a window.

/// What the time grid shows. Year is gone (README §2.1); Month stays a
/// plain grid for orientation.
enum CalendarV2Scope: String, CaseIterable, Identifiable, Sendable {
    case day, workWeek, week, month

    var id: String { rawValue }
    var label: String { L("calendar.v2.scope.\(rawValue)") }

    /// The default view: Week, or Work week when the content is narrower
    /// than 1000pt (README §2.1, calendar.md Q3).
    static func defaultScope(contentWidth: Double) -> CalendarV2Scope {
        contentWidth < CalendarGridRules.workWeekBelowWidth ? .workWeek : .week
    }
}

enum CalendarGridRules {
    /// One hour of the time grid.
    static let hourHeight: Double = 44
    /// The shortest block a timed event draws (a 5-minute event stays legible
    /// and clickable).
    static let minimumBlockHeight: Double = 20
    /// The hour labels' column.
    static let timeGutterWidth: Double = 52
    /// Below this content width the default scope is Work week.
    static let workWeekBelowWidth: Double = 1000
    /// The grid opens scrolled to this hour.
    static let firstVisibleHour = 7

    // MARK: Days

    /// The days a scope shows around `anchor`, in the calendar's own week
    /// order. Work week keeps Monday–Friday of the anchor's week.
    static func days(scope: CalendarV2Scope, anchor: Date, calendar: Calendar) -> [Date] {
        switch scope {
        case .day:
            return [calendar.startOfDay(for: anchor)]
        case .week:
            return weekDays(containing: anchor, calendar: calendar)
        case .workWeek:
            return weekDays(containing: anchor, calendar: calendar).filter {
                let weekday = calendar.component(.weekday, from: $0)
                return weekday != 1 && weekday != 7  // Sunday = 1, Saturday = 7
            }
        case .month:
            let comps = calendar.dateComponents([.year, .month], from: anchor)
            return monthGridDays(year: comps.year ?? 2026, month: comps.month ?? 1, calendar: calendar)
        }
    }

    /// ‹ › moves by the scope's own unit.
    static func step(_ anchor: Date, scope: CalendarV2Scope, by direction: Int, calendar: Calendar) -> Date {
        let component: Calendar.Component =
            switch scope {
            case .day: .day
            case .week, .workWeek: .weekOfYear
            case .month: .month
            }
        return calendar.date(byAdding: component, value: direction, to: anchor) ?? anchor
    }

    /// The fetch range for the days on screen: the first day's start to the
    /// day after the last.
    static func fetchRange(days: [Date], calendar: Calendar) -> (start: Date, end: Date)? {
        guard let first = days.first, let last = days.last,
              let end = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: last))
        else { return nil }
        return (calendar.startOfDay(for: first), end)
    }

    // MARK: Instants

    /// Both ISO shapes the API writes (with and without milliseconds).
    static func parseISO(_ iso: String) -> Date? {
        let withMillis = ISO8601DateFormatter()
        withMillis.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = withMillis.date(from: iso) { return date }
        return ISO8601DateFormatter().date(from: iso)
    }

    static func isoString(_ date: Date) -> String {
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return iso.string(from: date)
    }

    // MARK: Time grid layout

    /// One timed event's piece inside one day column. An event crossing
    /// midnight gives one piece per day. `column` of `columns` is its lane
    /// among the events it overlaps.
    struct TimedBlock: Equatable, Sendable, Identifiable {
        let eventId: String
        let dayIndex: Int
        /// Minutes after the day's midnight, clamped to the day.
        let startMinute: Int
        let endMinute: Int
        var column: Int
        var columns: Int

        var id: String { "\(eventId)@\(dayIndex)" }

        /// The block's top and height in points.
        var top: Double { Double(startMinute) / 60 * CalendarGridRules.hourHeight }
        var height: Double {
            max(CalendarGridRules.minimumBlockHeight,
                Double(endMinute - startMinute) / 60 * CalendarGridRules.hourHeight)
        }
    }

    /// The timed events laid out in the day columns. All-day events are not
    /// here (`allDayEvents`); an event with an unreadable time is skipped.
    static func layout(events: [CalendarEventV2Wire], days: [Date], calendar: Calendar) -> [TimedBlock] {
        var pieces: [TimedBlock] = []
        for (index, day) in days.enumerated() {
            let dayStart = calendar.startOfDay(for: day)
            guard let dayEnd = calendar.date(byAdding: .day, value: 1, to: dayStart) else { continue }
            for event in events where !event.allDay {
                guard let start = parseISO(event.startTime), let end = parseISO(event.endTime) else { continue }
                // A zero-length event still shows at its start.
                let effectiveEnd = end > start ? end : start.addingTimeInterval(60)
                guard start < dayEnd, effectiveEnd > dayStart else { continue }
                let from = max(start, dayStart)
                let to = min(effectiveEnd, dayEnd)
                let startMinute = Int(from.timeIntervalSince(dayStart) / 60)
                let endMinute = max(startMinute + 1, Int((to.timeIntervalSince(dayStart) / 60).rounded(.up)))
                pieces.append(TimedBlock(
                    eventId: event.id, dayIndex: index, startMinute: startMinute,
                    endMinute: min(endMinute, 24 * 60), column: 0, columns: 1))
            }
        }
        return assignColumns(pieces)
    }

    /// Overlapping blocks of a day share its width: each cluster of blocks
    /// that overlap one another (transitively) gets as many lanes as it
    /// needs, and each block takes the first free lane in start order.
    static func assignColumns(_ blocks: [TimedBlock]) -> [TimedBlock] {
        var out: [TimedBlock] = []
        let byDay = Dictionary(grouping: blocks, by: \.dayIndex)
        for day in byDay.keys.sorted() {
            let sorted = (byDay[day] ?? []).sorted {
                ($0.startMinute, -$0.endMinute, $0.eventId) < ($1.startMinute, -$1.endMinute, $1.eventId)
            }
            var cluster: [TimedBlock] = []
            var clusterEnd = -1
            var laneEnds: [Int] = []
            func flush() {
                let lanes = max(1, laneEnds.count)
                out.append(contentsOf: cluster.map { block in
                    var block = block
                    block.columns = lanes
                    return block
                })
                cluster = []
                laneEnds = []
                clusterEnd = -1
            }
            for block in sorted {
                if !cluster.isEmpty, block.startMinute >= clusterEnd { flush() }
                var placed = block
                if let lane = laneEnds.firstIndex(where: { $0 <= block.startMinute }) {
                    placed.column = lane
                    laneEnds[lane] = block.endMinute
                } else {
                    placed.column = laneEnds.count
                    laneEnds.append(block.endMinute)
                }
                cluster.append(placed)
                clusterEnd = max(clusterEnd, block.endMinute)
            }
            if !cluster.isEmpty { flush() }
        }
        return out
    }

    /// The all-day events touching `day` (the wire's exclusive UTC-date end).
    static func allDayEvents(_ events: [CalendarEventV2Wire], on day: Date, calendar: Calendar) -> [CalendarEventV2Wire] {
        let key = localDayKey(day, calendar: calendar)
        return events.filter { event in
            guard event.allDay else { return false }
            let startKey = String(event.startTime.prefix(10))
            let endKey = String(event.endTime.prefix(10))
            // Exclusive end; a malformed or equal end still shows the first day.
            return key >= startKey && (key < endKey || (endKey <= startKey && key == startKey))
        }
    }

    /// The current time's offset in the grid, nil when `now` is not on `day`.
    static func nowOffset(now: Date, day: Date, calendar: Calendar) -> Double? {
        guard calendar.isDate(now, inSameDayAs: day) else { return nil }
        let minutes = now.timeIntervalSince(calendar.startOfDay(for: day)) / 60
        return minutes / 60 * hourHeight
    }

    /// The instant a click at `y` points in a day column, snapped down to 15
    /// minutes (a new event starts there).
    static func instant(atOffset y: Double, day: Date, calendar: Calendar) -> Date {
        let minutes = max(0, min(24 * 60 - 15, Int(y / hourHeight * 60)))
        let snapped = minutes - minutes % 15
        return calendar.date(byAdding: .minute, value: snapped, to: calendar.startOfDay(for: day)) ?? day
    }

    // MARK: Colours

    /// `#rrggbb` (or `rrggbb`) as RGBA components; nil for anything else.
    static func rgba(hex: String?) -> Theme.RGBA? {
        guard var text = hex?.trimmingCharacters(in: .whitespaces), !text.isEmpty else { return nil }
        if text.hasPrefix("#") { text.removeFirst() }
        guard text.count == 6, let value = UInt32(text, radix: 16) else { return nil }
        return Theme.hex(value)
    }
}

// MARK: - Calendars and accounts

enum CalendarAccountRules {
    /// The label beside an account's calendars: its address, else the
    /// provider, else "Your calendar" for the primary login.
    static func label(_ account: CalendarAccountWire) -> String {
        if let email = account.email?.trimmingCharacters(in: .whitespaces), !email.isEmpty { return email }
        if account.account == "primary" { return L("calendar.v2.account.primary") }
        let provider = account.provider.trimmingCharacters(in: .whitespaces)
        return provider.isEmpty ? L("calendar.v2.account.linked") : provider.capitalized
    }

    /// Why nothing of an account can be written, in the UI language.
    static func readOnlyNote(_ account: CalendarAccountWire) -> String? {
        switch account.readOnlyReason {
        case "read_only": L("calendar.v2.account.readOnly")
        case "not_connected": L("calendar.v2.account.notConnected")
        case "unavailable": L("calendar.v2.account.unavailable")
        default: nil
        }
    }

    /// Every writable calendar, accounts in order.
    static func writable(_ accounts: [CalendarAccountWire]) -> [WritableCalendarWire] {
        accounts.flatMap { $0.calendars.filter(\.writable) }
    }

    /// The calendar a new event goes to: `preferred` when it is writable,
    /// else the server's default, else the first writable one, else the
    /// primary calendar (the server writes there when the request names
    /// none it can use).
    static func defaultTarget(
        preferred: CalendarRefWire?, defaultRef: CalendarRefWire?, accounts: [CalendarAccountWire]
    ) -> CalendarRefWire {
        let keys = Set(writable(accounts).map(\.ref.key))
        if let preferred, keys.contains(preferred.key) { return preferred }
        if let defaultRef, keys.contains(defaultRef.key) { return defaultRef }
        return writable(accounts).first?.ref ?? defaultRef ?? .primary
    }

    /// The calendar an event belongs to, for its colour. A row without a
    /// ref is the primary account's own calendar (local rows included).
    static func calendar(for event: CalendarEventV2Wire, in accounts: [CalendarAccountWire]) -> WritableCalendarWire? {
        let ref = event.calendarRef ?? CalendarRefWire(
            account: event.sourceAccountId ?? "primary", calendarId: "primary")
        let all = accounts.flatMap(\.calendars)
        return all.first { $0.ref.key == ref.key }
            ?? all.first { $0.ref.account == ref.account && $0.primary }
    }
}

// MARK: - Composer

/// What the event composer holds. Times are instants; the zone decides how
/// they read as wall-clock (the pickers show the composer's zone).
struct EventComposerDraft: Equatable, Sendable {
    /// Editing an existing event; nil for a new one.
    var eventId: String?
    var title = ""
    var allDay = false
    var start: Date
    var end: Date
    var timeZone: String
    var calendar: CalendarRefWire
    var attendeesText = ""
    var sendInvites = false
    var location = ""
    var notes = ""
    /// The mail the event comes from (its inbox account picks the default
    /// calendar on the server).
    var sourceEmailId: String?
    /// The chat card this new event comes from ("Review in Calendar"): the API
    /// keys the save on it, so a second Save returns the first event.
    var chatDraftId: String?
    /// The card's reminder (minutes before the start). No field shows it; it
    /// is carried so the reminder the assistant set is not lost.
    var reminderMinutes: Int?
}

enum EventComposerRules {
    static let maxAttendees = 50

    /// Addresses typed into the attendees field, split on commas,
    /// semicolons, spaces and new lines, deduplicated (case-insensitive),
    /// "Name <addr>" read as the address. `invalid` keeps what is not an
    /// address so the field can say so.
    static func attendees(_ text: String) -> (valid: [String], invalid: [String]) {
        var valid: [String] = []
        var invalid: [String] = []
        var seen = Set<String>()
        // "Jihoon Park <jh@acme.com>" → " jh@acme.com ": the display name goes.
        var flattened = text
        if let named = try? NSRegularExpression(pattern: "[^,;<>\\n]*<([^<>]+)>") {
            flattened = named.stringByReplacingMatches(
                in: text, range: NSRange(text.startIndex..., in: text), withTemplate: " $1 ")
        }
        let separators = CharacterSet(charactersIn: ",;").union(.whitespacesAndNewlines)
        for raw in flattened.components(separatedBy: separators) {
            let part = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if !part.isEmpty {
                let address = part.lowercased()
                if isAddress(address) {
                    if seen.insert(address).inserted { valid.append(address) }
                } else {
                    invalid.append(part)
                }
            }
        }
        return (valid, invalid)
    }

    static func isAddress(_ text: String) -> Bool {
        let parts = text.split(separator: "@", omittingEmptySubsequences: false)
        guard parts.count == 2, !parts[0].isEmpty, parts[1].contains("."),
              !parts[1].hasPrefix("."), !parts[1].hasSuffix(".")
        else { return false }
        return !text.contains(where: { $0.isWhitespace })
    }

    /// Invitations go out only when the user turned them on AND there is
    /// someone to invite (README §2.1: off by default).
    static func sendsInvites(_ draft: EventComposerDraft) -> Bool {
        draft.sendInvites && !attendees(draft.attendeesText).valid.isEmpty
    }

    /// Why the draft cannot be saved yet; nil when it can.
    enum Problem: Equatable, Sendable { case title, time, attendees, tooManyAttendees }

    static func problem(_ draft: EventComposerDraft, calendar: Calendar) -> Problem? {
        if draft.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return .title }
        if draft.allDay {
            if calendar.startOfDay(for: draft.end) < calendar.startOfDay(for: draft.start) { return .time }
        } else if draft.end <= draft.start {
            return .time
        }
        let people = attendees(draft.attendeesText)
        if !people.invalid.isEmpty { return .attendees }
        if people.valid.count > maxAttendees { return .tooManyAttendees }
        return nil
    }

    /// The primary button's words: "Save", or "Save and send invites" when
    /// invitations will leave (calendar.md Q5).
    static func saveTitle(_ draft: EventComposerDraft) -> String {
        sendsInvites(draft) ? L("calendar.v2.composer.saveAndSend") : L("calendar.v2.composer.save")
    }

    /// The wire body. Timed: UTC instants plus the zone they were entered
    /// in. All-day: the picked local days as UTC midnights with an EXCLUSIVE
    /// end (the API and Google read all-day times as dates). nil while the
    /// draft has a problem.
    static func body(_ draft: EventComposerDraft, calendar: Calendar) -> CalendarEventWriteV2Body? {
        guard problem(draft, calendar: calendar) == nil else { return nil }
        let title = draft.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let startTime: String
        let endTime: String
        if draft.allDay {
            var zoned = calendar
            zoned.timeZone = TimeZone(identifier: draft.timeZone) ?? calendar.timeZone
            let lastDay = zoned.startOfDay(for: max(draft.end, draft.start))
            let endExclusive = zoned.date(byAdding: .day, value: 1, to: lastDay) ?? lastDay
            startTime = "\(localDayKey(draft.start, calendar: zoned))T00:00:00.000Z"
            endTime = "\(localDayKey(endExclusive, calendar: zoned))T00:00:00.000Z"
        } else {
            startTime = CalendarGridRules.isoString(draft.start)
            endTime = CalendarGridRules.isoString(draft.end)
        }
        let people = attendees(draft.attendeesText).valid
        return CalendarEventWriteV2Body(
            title: title, startTime: startTime, endTime: endTime, allDay: draft.allDay,
            location: draft.location.trimmingCharacters(in: .whitespacesAndNewlines),
            description: draft.notes.trimmingCharacters(in: .whitespacesAndNewlines),
            calendarRef: draft.calendar, timeZone: draft.timeZone,
            attendees: people.map { CalendarAttendeeWire(email: $0) },
            sendInvites: sendsInvites(draft), sourceEmailId: draft.sourceEmailId,
            // A new event only: on PATCH a draftId means "apply an edit card".
            draftId: draft.eventId == nil ? draft.chatDraftId : nil,
            reminderMinutes: draft.eventId == nil ? draft.reminderMinutes : nil)
    }

    /// The same wall-clock reading in another zone: 09:00 in Seoul becomes
    /// 09:00 in New York when the user changes the composer's zone (the
    /// pickers keep what they show; the instant moves).
    static func keepingWallClock(_ date: Date, from: TimeZone, to: TimeZone) -> Date {
        var source = Calendar(identifier: .gregorian)
        source.timeZone = from
        var target = Calendar(identifier: .gregorian)
        target.timeZone = to
        let parts = source.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
        return target.date(from: parts) ?? date
    }

    /// A new draft starting at `start` (an hour long), in `zone`, to `target`.
    static func newDraft(start: Date, zone: TimeZone, target: CalendarRefWire, allDay: Bool = false) -> EventComposerDraft {
        EventComposerDraft(
            eventId: nil, allDay: allDay, start: start, end: start.addingTimeInterval(allDay ? 0 : 3600),
            timeZone: zone.identifier, calendar: target)
    }

    /// A date-only wire value ("2027-06-01", calendar plan D2) as the UTC
    /// midnight it stands for; any other value as is.
    static func instantISO(_ value: String) -> String {
        let isDateOnly = value.count == 10
            && value.enumerated().allSatisfy { index, ch in
                index == 4 || index == 7 ? ch == "-" : ch.isASCII && ch.isNumber
            }
        return isDateOnly ? "\(value)T00:00:00Z" : value
    }

    /// All-day bounds as the wire keeps them (UTC midnights, end exclusive,
    /// D1) → the composer's local days (end inclusive, never before the start).
    static func allDayDays(start: Date, endExclusive: Date, zone: TimeZone) -> (start: Date, end: Date) {
        guard let utc = TimeZone(identifier: "UTC") else { return (start, max(start, endExclusive)) }
        var utcCal = Calendar(identifier: .gregorian)
        utcCal.timeZone = utc
        var local = Calendar(identifier: .gregorian)
        local.timeZone = zone
        let startDay = local.date(from: utcCal.dateComponents([.year, .month, .day], from: start)) ?? start
        let endDay = local.date(from: utcCal.dateComponents([.year, .month, .day], from: endExclusive)) ?? endExclusive
        return (startDay, max(startDay, local.date(byAdding: .day, value: -1, to: endDay) ?? endDay))
    }

    /// The draft for an existing event (edit). nil when its times are unreadable.
    static func draft(editing event: CalendarEventV2Wire, zone: TimeZone, fallback: CalendarRefWire) -> EventComposerDraft? {
        guard let start = CalendarGridRules.parseISO(event.startTime),
              let end = CalendarGridRules.parseISO(event.endTime) else { return nil }
        var draft = EventComposerDraft(
            eventId: event.id, title: event.title, allDay: event.allDay, start: start, end: end,
            timeZone: event.timeZone ?? zone.identifier, calendar: event.calendarRef ?? fallback)
        if event.allDay {
            // The wire's UTC dates are local days; the end is exclusive.
            let days = allDayDays(
                start: start, endExclusive: end, zone: TimeZone(identifier: draft.timeZone) ?? zone)
            draft.start = days.start
            draft.end = days.end
        }
        draft.attendeesText = event.attendees.map(\.email).joined(separator: ", ")
        draft.location = event.location ?? ""
        draft.notes = event.description ?? ""
        return draft
    }
}

// MARK: - Up next

enum UpNextRules {
    /// "Now", "In 5 min", "In 2 h", or the start time for later today and
    /// beyond. `now` is the server's clock when it sent one.
    static func when(_ event: NextEventWire, now: Date, calendar: Calendar) -> String {
        if event.inProgress { return L("calendar.v2.upNext.now") }
        guard let start = CalendarGridRules.parseISO(event.startTime) else { return "" }
        let minutes = Int((start.timeIntervalSince(now) / 60).rounded(.up))
        if minutes <= 0 { return L("calendar.v2.upNext.now") }
        if minutes < 60 { return L("calendar.v2.upNext.inMinutes", minutes) }
        if minutes < 6 * 60, calendar.isDate(start, inSameDayAs: now) {
            return L("calendar.v2.upNext.inHours", minutes / 60)
        }
        let formatter = DateFormatter()
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        formatter.locale = L10n.activeLocale
        formatter.setLocalizedDateFormatFromTemplate(
            calendar.isDate(start, inSameDayAs: now) ? "jmm" : "EEEjmm")
        return formatter.string(from: start)
    }

    /// Join shows only for a link the server checked (https, a known
    /// meeting host) — the client opens nothing else.
    static func joinURL(_ event: NextEventWire) -> URL? {
        guard let raw = event.joinUrl, let url = URL(string: raw), url.scheme?.lowercased() == "https" else {
            return nil
        }
        return url
    }
}

// MARK: - Find a time

enum FindATimeRules {
    static let durations = [15, 30, 45, 60, 90]
    static let searchDays = 7

    /// The request: these people, this long, from the start of `from`'s
    /// next quarter hour for `days` days, working hours 09:00–18:00
    /// Monday–Friday in the user's zone.
    static func request(
        emails: [String], durationMin: Int, from: Date, days: Int = searchDays, zone: TimeZone
    ) -> SuggestSlotsRequestWire {
        let quarter: TimeInterval = 15 * 60
        let start = Date(timeIntervalSince1970: (from.timeIntervalSince1970 / quarter).rounded(.up) * quarter)
        let end = start.addingTimeInterval(TimeInterval(days) * 24 * 3600)
        return SuggestSlotsRequestWire(
            emails: emails, durationMin: durationMin,
            range: .init(start: CalendarGridRules.isoString(start), end: CalendarGridRules.isoString(end)),
            workingHours: WorkingHoursWire(start: "09:00", end: "18:00", days: [1, 2, 3, 4, 5]),
            tzs: [zone.identifier])
    }

    /// One line per slot for "Copy times", in `zone`.
    static func copyText(_ slots: [SuggestedSlotWire], zone: TimeZone) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let formatter = DateIntervalFormatter()
        formatter.calendar = calendar
        formatter.timeZone = zone
        formatter.locale = L10n.activeLocale
        formatter.dateTemplate = "EEEMMMdjmm"
        return slots.compactMap { slot -> String? in
            guard let start = CalendarGridRules.parseISO(slot.start),
                  let end = CalendarGridRules.parseISO(slot.end) else { return nil }
            return "• " + formatter.string(from: start, to: end) + " (\(zone.identifier))"
        }.joined(separator: "\n")
    }
}
