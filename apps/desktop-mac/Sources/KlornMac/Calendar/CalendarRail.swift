import SwiftUI

/// The calendar's leading rail (calendar.md Phase 5): Up next (the next two
/// timed events from `GET /api/calendar/next`, Join on a checked link) and
/// the calendars of every account, each with its colour and the account it
/// belongs to. A calendar can be hidden from the grid; an account Klorn can
/// only read says so.
struct CalendarRail: View {
    @Bindable var store: CalendarV2Store
    let now: Date

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.s4) {
                upNext
                calendars
            }
            .padding(Theme.s3)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(width: CalendarRailRules.width)
        .background(Theme.todayRaised)
    }

    // MARK: Up next

    private var upNext: some View {
        VStack(alignment: .leading, spacing: Theme.s2) {
            Text(L("calendar.v2.upNext.title"))
                .font(Theme.Typo.captionStrong).foregroundStyle(Theme.textDim)
                .accessibilityAddTraits(.isHeader)
            if store.upNext.isEmpty {
                Text(L("calendar.v2.upNext.empty")).font(Theme.Typo.meta).foregroundStyle(Theme.textDim)
            }
            ForEach(store.upNext) { event in
                VStack(alignment: .leading, spacing: 2) {
                    Text(UpNextRules.when(
                        event, now: now.addingTimeInterval(store.upNextServerSkew), calendar: store.calendar))
                        .font(Theme.Typo.captionStrong)
                        .foregroundStyle(event.inProgress ? Theme.accent : Theme.textDim)
                    Text(event.title.isEmpty ? L("calendar.v2.untitled") : event.title)
                        .font(Theme.Typo.body).foregroundStyle(Theme.text).lineLimit(2)
                    if let location = event.location, !location.isEmpty {
                        Text(location).font(Theme.Typo.caption).foregroundStyle(Theme.textDim).lineLimit(1)
                    }
                    if UpNextRules.joinURL(event) != nil {
                        Button(L("calendar.v2.event.join")) { store.join(event) }
                            .buttonStyle(PrimaryButtonStyle())
                            .controlSize(.small)
                            .accessibilityLabel(L("calendar.v2.upNext.join.a11y", event.title))
                    }
                }
                .padding(Theme.s2)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.bg, in: RoundedRectangle(cornerRadius: Theme.Radius.control))
                .accessibilityElement(children: .combine)
            }
        }
    }

    // MARK: Calendars

    private var calendars: some View {
        VStack(alignment: .leading, spacing: Theme.s2) {
            Text(L("calendar.v2.calendars.title"))
                .font(Theme.Typo.captionStrong).foregroundStyle(Theme.textDim)
                .accessibilityAddTraits(.isHeader)
            if store.calendarsPhase == .failed {
                Button(L("calendar.v2.calendars.retry")) { Task { await store.loadCalendars(force: true) } }
                    .controlSize(.small)
            }
            ForEach(store.accounts) { account in
                VStack(alignment: .leading, spacing: Theme.s1) {
                    Text(CalendarAccountRules.label(account))
                        .font(Theme.Typo.label).foregroundStyle(Theme.text).lineLimit(1)
                        .truncationMode(.middle)
                    if let note = CalendarAccountRules.readOnlyNote(account) {
                        Text(note).font(Theme.Typo.caption).foregroundStyle(Theme.textDim)
                    }
                    ForEach(account.calendars) { cal in
                        calendarRow(cal, account: account)
                    }
                }
            }
        }
    }

    private func calendarRow(_ cal: WritableCalendarWire, account: CalendarAccountWire) -> some View {
        let shown = !store.hiddenCalendars.contains(cal.ref.key)
        return Toggle(isOn: Binding(
            get: { shown },
            set: { on in
                if on { store.hiddenCalendars.remove(cal.ref.key) } else { store.hiddenCalendars.insert(cal.ref.key) }
            }
        )) {
            HStack(spacing: Theme.s1) {
                Circle().fill(CalendarSwatch.color(cal)).frame(width: 10, height: 10)
                    .accessibilityHidden(true)
                Text(cal.name.isEmpty ? L("calendar.v2.untitled") : cal.name)
                    .font(Theme.Typo.meta).foregroundStyle(Theme.text).lineLimit(1)
                if !cal.writable {
                    Image(systemName: "lock").font(Theme.Typo.caption).foregroundStyle(Theme.textDim)
                        .accessibilityHidden(true)
                }
            }
        }
        .toggleStyle(.checkbox)
        .accessibilityLabel(CalendarRailRules.a11yLabel(cal, account: account))
        .accessibilityValue(shown ? L("calendar.v2.calendars.shown") : L("calendar.v2.calendars.hidden"))
    }
}

enum CalendarRailRules {
    static let width: CGFloat = 240

    static func a11yLabel(_ cal: WritableCalendarWire, account: CalendarAccountWire) -> String {
        let name = cal.name.isEmpty ? L("calendar.v2.untitled") : cal.name
        let base = L("calendar.v2.calendars.row.a11y", name, CalendarAccountRules.label(account))
        return cal.writable ? base : base + ", " + L("calendar.v2.calendars.readOnly")
    }
}
