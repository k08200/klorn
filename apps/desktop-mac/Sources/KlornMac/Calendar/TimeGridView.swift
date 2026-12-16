import SwiftUI

/// A calendar's colour as a SwiftUI colour; the accent when the provider
/// gave none. The block's text never sits on the solid colour (it sits on a
/// wash), so a provider colour cannot break text contrast.
enum CalendarSwatch {
    static func color(_ calendar: WritableCalendarWire?) -> Color {
        guard let rgba = CalendarGridRules.rgba(hex: calendar?.color) else { return Theme.accent }
        return Color(.sRGB, red: rgba.r, green: rgba.g, blue: rgba.b, opacity: 1)
    }

    /// The block's wash: the calendar colour at 18% (24% under Increase Contrast).
    static func wash(_ calendar: WritableCalendarWire?, increaseContrast: Bool) -> Color {
        color(calendar).opacity(increaseContrast ? 0.24 : 0.18)
    }
}

/// The Day / Work week / Week time grid (calendar.md Phase 5): a header row
/// with the days, an all-day row, then 24 hours that scroll, opening at 07:00.
/// Timed events are blocks that share a column's width when they overlap
/// (`CalendarGridRules.layout`). A double-click on an empty slot starts a new
/// event there; a click on a block opens its details.
struct TimeGridView: View {
    let days: [Date]
    let events: [CalendarEventV2Wire]
    let accounts: [CalendarAccountWire]
    let now: Date
    let calendar: Calendar
    @Binding var selectedEventId: String?
    let onCreate: (Date) -> Void
    let onEdit: (CalendarEventV2Wire) -> Void
    let onDelete: (CalendarEventV2Wire) -> Void
    let onAsk: (CalendarEventV2Wire) -> Void

    @Environment(\.colorSchemeContrast) private var contrast

    private var hourHeight: CGFloat { CGFloat(CalendarGridRules.hourHeight) }
    private var gutter: CGFloat { CGFloat(CalendarGridRules.timeGutterWidth) }
    private var blocks: [CalendarGridRules.TimedBlock] {
        CalendarGridRules.layout(events: events, days: days, calendar: calendar)
    }
    private var eventsById: [String: CalendarEventV2Wire] {
        Dictionary(events.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    }

    var body: some View {
        VStack(spacing: 0) {
            dayHeader
            if days.contains(where: { !CalendarGridRules.allDayEvents(events, on: $0, calendar: calendar).isEmpty }) {
                allDayRow
            }
            Rectangle().fill(Theme.line).frame(height: Theme.hairline)
            ScrollViewReader { proxy in
                ScrollView(.vertical) {
                    HStack(alignment: .top, spacing: 0) {
                        hourGutter
                        ForEach(Array(days.enumerated()), id: \.offset) { index, day in
                            dayColumn(index: index, day: day)
                        }
                    }
                    .frame(height: hourHeight * 24)
                }
                .onAppear { proxy.scrollTo("hour-\(CalendarGridRules.firstVisibleHour)", anchor: .top) }
            }
        }
    }

    // MARK: Header

    private var dayHeader: some View {
        HStack(spacing: 0) {
            Color.clear.frame(width: gutter, height: 1)
            ForEach(Array(days.enumerated()), id: \.offset) { _, day in
                let isToday = calendar.isDate(day, inSameDayAs: now)
                VStack(spacing: 2) {
                    Text(Self.weekday(day, calendar: calendar))
                        .font(Theme.Typo.caption).foregroundStyle(isToday ? Theme.accent : Theme.textDim)
                    Text("\(calendar.component(.day, from: day))")
                        .font(Theme.Typo.head)
                        .foregroundStyle(isToday ? Theme.onAccentSolid : Theme.text)
                        .frame(minWidth: 28, minHeight: 28)
                        .background(isToday ? Theme.accentSolid : Color.clear, in: Circle())
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, Theme.s2)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Self.longDay(day, calendar: calendar))
                .accessibilityAddTraits(isToday ? [.isHeader, .isSelected] : [.isHeader])
            }
        }
    }

    private var allDayRow: some View {
        HStack(alignment: .top, spacing: 0) {
            Text(L("calendar.allDay")).font(Theme.Typo.caption).foregroundStyle(Theme.textDim)
                .frame(width: gutter, alignment: .trailing).padding(.trailing, Theme.s1)
            ForEach(Array(days.enumerated()), id: \.offset) { _, day in
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(CalendarGridRules.allDayEvents(events, on: day, calendar: calendar)) { event in
                        blockButton(event, compact: true)
                            .frame(height: 22)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .topLeading)
                .padding(.horizontal, 1)
            }
        }
        .padding(.vertical, Theme.s1)
    }

    // MARK: Grid

    private var hourGutter: some View {
        VStack(spacing: 0) {
            ForEach(0..<24, id: \.self) { hour in
                Text(Self.hourLabel(hour, calendar: calendar))
                    .font(Theme.Typo.caption).monospacedDigit().foregroundStyle(Theme.textDim)
                    .frame(width: gutter - Theme.s2, height: hourHeight, alignment: .topTrailing)
                    .padding(.trailing, Theme.s2)
                    .offset(y: -6)
                    .id("hour-\(hour)")
                    .accessibilityHidden(true)
            }
        }
    }

    private func dayColumn(index: Int, day: Date) -> some View {
        GeometryReader { geo in
            let columnBlocks = blocks.filter { $0.dayIndex == index }
            ZStack(alignment: .topLeading) {
                // Hour lines; a double-click on empty time starts an event there.
                VStack(spacing: 0) {
                    ForEach(0..<24, id: \.self) { _ in
                        VStack(spacing: 0) {
                            Rectangle().fill(Theme.todayLine).frame(height: Theme.hairline)
                            Spacer(minLength: 0)
                        }
                        .frame(height: hourHeight)
                    }
                }
                .contentShape(Rectangle())
                .onTapGesture(count: 2) { location in
                    onCreate(CalendarGridRules.instant(atOffset: Double(location.y), day: day, calendar: calendar))
                }
                .accessibilityElement()
                .accessibilityLabel(L("calendar.v2.grid.column.a11y", Self.longDay(day, calendar: calendar)))
                .accessibilityAddTraits(.isButton)
                .accessibilityAction {
                    onCreate(CalendarGridRules.instant(
                        atOffset: Double(CalendarGridRules.firstVisibleHour + 2) * CalendarGridRules.hourHeight,
                        day: day, calendar: calendar))
                }

                ForEach(columnBlocks) { block in
                    if let event = eventsById[block.eventId] {
                        let width = geo.size.width / CGFloat(max(1, block.columns))
                        blockButton(event, compact: block.height < 36)
                            .frame(width: max(0, width - 2), height: CGFloat(block.height) - 1)
                            .offset(x: width * CGFloat(block.column), y: CGFloat(block.top))
                    }
                }

                if let offset = CalendarGridRules.nowOffset(now: now, day: day, calendar: calendar) {
                    Rectangle().fill(Theme.dangerInk).frame(height: 2)
                        .offset(y: CGFloat(offset))
                        .accessibilityHidden(true)
                        .allowsHitTesting(false)
                }
            }
        }
        .frame(maxWidth: .infinity)
        .frame(height: hourHeight * 24)
        .overlay(alignment: .leading) {
            Rectangle().fill(Theme.todayLine).frame(width: Theme.hairline).accessibilityHidden(true)
        }
    }

    // MARK: Blocks

    private func blockButton(_ event: CalendarEventV2Wire, compact: Bool) -> some View {
        let cal = CalendarAccountRules.calendar(for: event, in: accounts)
        let selected = selectedEventId == event.id
        return Button {
            selectedEventId = event.id
        } label: {
            HStack(alignment: .top, spacing: Theme.s1) {
                Rectangle().fill(CalendarSwatch.color(cal)).frame(width: 3)
                VStack(alignment: .leading, spacing: 0) {
                    Text(event.title.isEmpty ? L("calendar.v2.untitled") : event.title)
                        .font(Theme.Typo.captionStrong).foregroundStyle(Theme.text)
                        .lineLimit(compact ? 1 : 2)
                    if !compact {
                        Text(eventTimeLabel(
                            startISO: event.startTime, endISO: event.endTime, allDay: event.allDay,
                            calendar: calendar))
                            .font(Theme.Typo.caption).foregroundStyle(Theme.textDim).lineLimit(1)
                    }
                }
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(CalendarSwatch.wash(cal, increaseContrast: contrast == .increased),
                        in: RoundedRectangle(cornerRadius: Theme.Radius.chip))
            .overlay(RoundedRectangle(cornerRadius: Theme.Radius.chip)
                .strokeBorder(selected ? Theme.accent : Color.clear, lineWidth: 2))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(event.title)
        .accessibilityLabel(EventDetailRules.a11yLabel(event, calendarName: cal?.name, calendar: calendar))
        .accessibilityAddTraits(selected ? .isSelected : [])
        .popover(isPresented: Binding(
            get: { selectedEventId == event.id },
            set: { if !$0, selectedEventId == event.id { selectedEventId = nil } }
        ), arrowEdge: .trailing) {
            EventV2DetailPopover(
                event: event, calendarInfo: cal,
                accountLabel: accounts.first { $0.account == cal?.ref.account }.map(CalendarAccountRules.label),
                calendar: calendar,
                onEdit: { selectedEventId = nil; onEdit(event) },
                onDelete: { selectedEventId = nil; onDelete(event) },
                onAsk: { selectedEventId = nil; onAsk(event) })
        }
    }

    // MARK: Formatting

    static func weekday(_ day: Date, calendar: Calendar) -> String {
        let formatter = DateFormatter()
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        formatter.locale = L10n.activeLocale
        formatter.setLocalizedDateFormatFromTemplate("EEE")
        return formatter.string(from: day)
    }

    static func longDay(_ day: Date, calendar: Calendar) -> String {
        let formatter = DateFormatter()
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        formatter.locale = L10n.activeLocale
        formatter.setLocalizedDateFormatFromTemplate("EEEEMMMMd")
        return formatter.string(from: day)
    }

    static func hourLabel(_ hour: Int, calendar: Calendar) -> String {
        guard hour > 0 else { return "" }
        var comps = DateComponents()
        comps.hour = hour
        comps.minute = 0
        let date = calendar.date(from: comps) ?? Date()
        let formatter = DateFormatter()
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        formatter.locale = L10n.activeLocale
        formatter.setLocalizedDateFormatFromTemplate("j")
        return formatter.string(from: date)
    }
}

/// Pure wording for an event's details and its VoiceOver label.
enum EventDetailRules {
    static func a11yLabel(_ event: CalendarEventV2Wire, calendarName: String?, calendar: Calendar) -> String {
        var parts = [event.title.isEmpty ? L("calendar.v2.untitled") : event.title]
        let time = eventTimeLabel(
            startISO: event.startTime, endISO: event.endTime, allDay: event.allDay, calendar: calendar)
        if !time.isEmpty { parts.append(time) }
        if let calendarName, !calendarName.isEmpty { parts.append(calendarName) }
        if let location = event.location, !location.isEmpty { parts.append(location) }
        return parts.joined(separator: ", ")
    }

    /// A meeting link the client may open: https only.
    static func joinURL(_ event: CalendarEventV2Wire) -> URL? {
        guard let raw = event.meetingLink, let url = URL(string: raw), url.scheme?.lowercased() == "https" else {
            return nil
        }
        return url
    }
}

/// The details of one event: when, where, which calendar of which account,
/// who is invited; Join (checked https link), Edit, Delete, Ask Assistant.
/// A linked calendar's read-only event offers neither Edit nor Delete.
struct EventV2DetailPopover: View {
    let event: CalendarEventV2Wire
    let calendarInfo: WritableCalendarWire?
    let accountLabel: String?
    let calendar: Calendar
    let onEdit: () -> Void
    let onDelete: () -> Void
    let onAsk: () -> Void
    @State private var confirmingDelete = false

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.s2) {
            Text(event.title.isEmpty ? L("calendar.v2.untitled") : event.title)
                .font(Theme.Typo.head).foregroundStyle(Theme.text)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            Label(eventTimeLabel(
                startISO: event.startTime, endISO: event.endTime, allDay: event.allDay, calendar: calendar),
                  systemImage: "clock")
                .font(Theme.Typo.body).foregroundStyle(Theme.text)
            if let calendarInfo {
                HStack(spacing: Theme.s1) {
                    Circle().fill(CalendarSwatch.color(calendarInfo)).frame(width: 10, height: 10)
                        .accessibilityHidden(true)
                    Text(accountLabel.map { "\(calendarInfo.name) · \($0)" } ?? calendarInfo.name)
                        .font(Theme.Typo.meta).foregroundStyle(Theme.textDim)
                }
            }
            if let location = event.location, !location.isEmpty {
                Label(location, systemImage: "mappin.and.ellipse")
                    .font(Theme.Typo.meta).foregroundStyle(Theme.textDim)
            }
            if !event.attendees.isEmpty {
                Label(event.attendees.map(\.email).joined(separator: ", "), systemImage: "person.2")
                    .font(Theme.Typo.meta).foregroundStyle(Theme.textDim).lineLimit(3)
            }
            if let notes = event.description, !notes.isEmpty {
                Text(notes).font(Theme.Typo.meta).foregroundStyle(Theme.textDim).lineLimit(6)
            }
            if event.readOnly {
                Text(L("calendar.v2.event.readOnly")).font(Theme.Typo.caption).foregroundStyle(Theme.textDim)
            }
            HStack(spacing: Theme.s2) {
                if let url = EventDetailRules.joinURL(event) {
                    Button(L("calendar.v2.event.join")) { NSWorkspace.shared.open(url) }
                        .buttonStyle(PrimaryButtonStyle())
                }
                if !event.readOnly {
                    Button(L("calendar.v2.event.edit"), action: onEdit)
                        .keyboardShortcut("i", modifiers: .command)
                    Button(L("calendar.v2.event.delete"), role: .destructive) { confirmingDelete = true }
                }
                Spacer(minLength: 0)
                Button(action: onAsk) {
                    Label(L("calendar.v2.event.ask"), systemImage: AssistantToolbar.symbol)
                }
                .help(L("calendar.v2.event.ask.help"))
            }
            .controlSize(.small)
        }
        .padding(Theme.s4)
        .frame(width: 320, alignment: .leading)
        .confirmationDialog(
            L("calendar.v2.event.delete.confirm", event.title), isPresented: $confirmingDelete
        ) {
            Button(L("calendar.v2.event.delete"), role: .destructive, action: onDelete)
            Button(L("calendar.v2.cancel"), role: .cancel) {}
        } message: {
            Text(L("calendar.v2.event.delete.message"))
        }
    }
}

/// Month: a plain grid for orientation (the time grid is the working view).
/// A day opens in Day.
struct MonthGridV2: View {
    let days: [Date]
    let anchor: Date
    let events: [CalendarEventV2Wire]
    let accounts: [CalendarAccountWire]
    let now: Date
    let calendar: Calendar
    let onOpenDay: (Date) -> Void

    private var buckets: [String: [CalendarEventV2Wire]] {
        var out: [String: [CalendarEventV2Wire]] = [:]
        for event in events {
            guard let start = CalendarGridRules.parseISO(event.startTime) else { continue }
            let key = event.allDay ? String(event.startTime.prefix(10)) : localDayKey(start, calendar: calendar)
            out[key, default: []].append(event)
        }
        return out
    }

    var body: some View {
        let columns = Array(repeating: GridItem(.flexible(), spacing: 0), count: 7)
        LazyVGrid(columns: columns, spacing: 0) {
            ForEach(days, id: \.self) { day in
                let key = localDayKey(day, calendar: calendar)
                let dayEvents = buckets[key] ?? []
                let inMonth = calendar.isDate(day, equalTo: anchor, toGranularity: .month)
                Button { onOpenDay(day) } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("\(calendar.component(.day, from: day))")
                            .font(Theme.Typo.captionStrong)
                            .foregroundStyle(calendar.isDate(day, inSameDayAs: now)
                                ? Theme.accent : (inMonth ? Theme.text : Theme.textDim))
                        ForEach(dayEvents.prefix(3)) { event in
                            HStack(spacing: 3) {
                                Circle().fill(CalendarSwatch.color(CalendarAccountRules.calendar(for: event, in: accounts)))
                                    .frame(width: 6, height: 6)
                                Text(event.title).font(Theme.Typo.caption).foregroundStyle(Theme.text).lineLimit(1)
                            }
                        }
                        if dayEvents.count > 3 {
                            Text(L("calendar.v2.month.more", dayEvents.count - 3))
                                .font(Theme.Typo.caption).foregroundStyle(Theme.textDim)
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(Theme.s1)
                    .frame(maxWidth: .infinity, minHeight: 88, alignment: .topLeading)
                    .overlay(Rectangle().strokeBorder(Theme.todayLine, lineWidth: Theme.hairline))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L("calendar.v2.month.day.a11y",
                                      TimeGridView.longDay(day, calendar: calendar), dayEvents.count))
            }
        }
    }
}
