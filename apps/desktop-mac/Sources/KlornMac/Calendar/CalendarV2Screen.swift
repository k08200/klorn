import SwiftUI

/// The redesigned calendar screen (calendar.md Phase 5, CALENDAR_V2): a
/// header with ‹ Today › and the scope, the rail (Up next, calendars), and
/// the Day / Work week / Week time grid or the Month grid. Year is gone.
/// `CalendarSection` shows it only while `/me` grants CALENDAR_V2.
struct CalendarV2Screen: View {
    @Environment(AppModel.self) private var model
    @Bindable var store: CalendarV2Store
    /// Render seam: the offscreen shots pin the clock.
    var now: Date? = nil

    var body: some View {
        TimelineView(.everyMinute) { context in
            let clock = now ?? context.date
            VStack(spacing: 0) {
                header
                Rectangle().fill(Theme.line).frame(height: Theme.hairline)
                if let notice = store.notice {
                    noticeBar(notice)
                }
                HStack(spacing: 0) {
                    CalendarRail(store: store, now: clock)
                    Rectangle().fill(Theme.line).frame(width: Theme.hairline)
                    grid(now: clock)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                    // The composer and Find a time open as a trailing pane:
                    // the main window presents no SwiftUI sheets.
                    if store.composer != nil || store.showFindATime {
                        Rectangle().fill(Theme.line).frame(width: Theme.hairline)
                        editorPane.frame(width: CalendarV2HeaderRules.editorPaneWidth)
                    }
                }
            }
        }
        .background(alignment: .topLeading) { commandShortcuts }
        .background {
            GeometryReader { geo in
                Color.clear.onAppear {
                    if !store.scopeChosen {
                        store.scope = CalendarV2Scope.defaultScope(contentWidth: Double(geo.size.width))
                    }
                }
            }
        }
        .task(id: reloadKey) { await store.load() }
    }

    @ViewBuilder
    private var editorPane: some View {
        ScrollView {
            if let draft = store.composer {
                EventComposerV2(store: store, initial: draft).id(store.composerToken)
            } else {
                FindATimeView(store: store)
            }
        }
        .background(Theme.bg)
    }

    /// Reload when the days on screen change.
    private var reloadKey: String {
        let days = store.days
        guard let first = days.first, let last = days.last else { return store.scope.rawValue }
        return "\(store.scope.rawValue)|\(localDayKey(first, calendar: store.calendar))|\(localDayKey(last, calendar: store.calendar))"
    }

    // MARK: Header

    private var header: some View {
        HStack(spacing: Theme.s2) {
            Button { store.commandStep(-1) } label: {
                Image(systemName: "chevron.left").frame(width: 28, height: 28).contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .help(L("calendar.v2.previous"))
            .accessibilityLabel(L("calendar.v2.previous"))
            Button(L("calendar.v2.today")) { store.commandGoToToday() }
                .help(L("calendar.v2.today.help"))
            Button { store.commandStep(1) } label: {
                Image(systemName: "chevron.right").frame(width: 28, height: 28).contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .help(L("calendar.v2.next"))
            .accessibilityLabel(L("calendar.v2.next"))
            Text(CalendarV2HeaderRules.title(days: store.days, scope: store.scope, anchor: store.anchor,
                                              calendar: store.calendar))
                .font(Theme.Typo.head).foregroundStyle(Theme.text)
                .lineLimit(1)
                .accessibilityAddTraits(.isHeader)
            if store.eventsPhase == .loading { ProgressView().controlSize(.small) }
            Spacer(minLength: Theme.s2)
            Picker(L("calendar.v2.scope.label"), selection: Binding(
                get: { store.scope }, set: { store.commandSetScope($0) }
            )) {
                ForEach(CalendarV2Scope.allCases) { scope in
                    Text(scope.label).tag(scope)
                }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .frame(maxWidth: 300)
            .help(L("calendar.v2.scope.help"))
            if store.flags.schedulingPanel {
                Button { store.commandFindATime() } label: {
                    Label(L("calendar.v2.find.title"), systemImage: "person.2.badge.gearshape")
                }
                .help(L("calendar.v2.find.help"))
            }
            Button { store.commandNewEvent() } label: {
                Label(L("calendar.v2.newEvent"), systemImage: "plus")
            }
            .help(L("calendar.v2.newEvent.help"))
        }
        .padding(.horizontal, Theme.s4)
        .frame(height: NavRules.topBarHeight)
    }

    private func noticeBar(_ notice: String) -> some View {
        HStack(spacing: Theme.s2) {
            Image(systemName: "checkmark.circle").foregroundStyle(Theme.successInk).accessibilityHidden(true)
            Text(notice).font(Theme.Typo.meta).foregroundStyle(Theme.text)
            Spacer()
            Button { store.clearNotice() } label: {
                Image(systemName: "xmark").frame(width: 24, height: 24).contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(L("calendar.v2.notice.dismiss"))
        }
        .padding(.horizontal, Theme.s4).padding(.vertical, Theme.s1)
        .background(Theme.surfaceRaised)
        .accessibilityElement(children: .contain)
    }

    // MARK: Grid

    @ViewBuilder
    private func grid(now: Date) -> some View {
        if store.isOn, store.eventsPhase == .failed, store.events.isEmpty {
            VStack(spacing: Theme.s2) {
                Text(L("calendar.v2.loadFailed")).font(Theme.Typo.body).foregroundStyle(Theme.textDim)
                Button(L("calendar.v2.calendars.retry")) { Task { await store.loadEvents(force: true) } }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if store.scope == .month {
            ScrollView {
                MonthGridV2(
                    days: store.days, anchor: store.anchor, events: store.visibleEvents,
                    accounts: store.accounts, now: now, calendar: store.calendar,
                    onOpenDay: { day in
                        store.anchor = day
                        store.commandSetScope(.day)
                    })
                    .padding(Theme.s2)
            }
        } else {
            TimeGridView(
                days: store.days, events: store.visibleEvents, accounts: store.accounts, now: now,
                calendar: store.calendar, selectedEventId: $store.selectedEventId,
                onCreate: { start in store.beginNewEvent(at: start) },
                onEdit: { event in store.beginEditing(event) },
                onDelete: { event in Task { await store.delete(event) } },
                onAsk: { event in model.assistantV2.askAbout(event: event, model: model) })
        }
    }

    // MARK: Keyboard

    /// The calendar's own keys (platform-design-system.md §6): ⇧⌘E new
    /// event, ⌘T today, ⌘← / ⌘→ previous / next, ⌥⌘1–4 the scopes, ⌥⌘F
    /// Find a time, ⌥⌘J join the next meeting. Zero-size buttons, so the
    /// keys work while the calendar is on screen; the shell's menu items
    /// (w3-mac-shell) call the same `CalendarCommandHandling` methods.
    private var commandShortcuts: some View {
        Group {
            Button("") { store.commandNewEvent() }.keyboardShortcut("e", modifiers: [.command, .shift])
            Button("") { store.commandGoToToday() }.keyboardShortcut("t", modifiers: .command)
            Button("") { store.commandStep(-1) }.keyboardShortcut(.leftArrow, modifiers: .command)
            Button("") { store.commandStep(1) }.keyboardShortcut(.rightArrow, modifiers: .command)
            ForEach(Array(CalendarV2Scope.allCases.enumerated()), id: \.offset) { index, scope in
                Button("") { store.commandSetScope(scope) }
                    .keyboardShortcut(KeyEquivalent(Character("\(index + 1)")), modifiers: [.command, .option])
            }
            Button("") { store.commandFindATime() }.keyboardShortcut("f", modifiers: [.command, .option])
            Button("") {
                if let next = store.upNext.first { store.join(next) }
            }
            .keyboardShortcut("j", modifiers: [.command, .option])
        }
        .buttonStyle(.plain)
        .frame(width: 0, height: 0)
        .opacity(0)
        .accessibilityHidden(true)
    }
}

enum CalendarV2HeaderRules {
    /// The trailing composer / Find a time pane.
    static let editorPaneWidth: CGFloat = 420

    /// "December 2026" for a month, "Dec 14 – 20, 2026" for a week, the full
    /// date for a day.
    static func title(days: [Date], scope: CalendarV2Scope, anchor: Date, calendar: Calendar) -> String {
        switch scope {
        case .day:
            let formatter = DateFormatter()
            formatter.calendar = calendar
            formatter.timeZone = calendar.timeZone
            formatter.locale = L10n.activeLocale
            formatter.setLocalizedDateFormatFromTemplate("yMMMMdEEEE")
            return formatter.string(from: anchor)
        case .week, .workWeek:
            guard let first = days.first, let last = days.last else { return "" }
            let interval = DateIntervalFormatter()
            interval.calendar = calendar
            interval.timeZone = calendar.timeZone
            interval.locale = L10n.activeLocale
            interval.dateTemplate = "yMMMd"
            return interval.string(from: first, to: last)
        case .month:
            let formatter = DateFormatter()
            formatter.calendar = calendar
            formatter.timeZone = calendar.timeZone
            formatter.locale = L10n.activeLocale
            formatter.setLocalizedDateFormatFromTemplate("yMMMM")
            return formatter.string(from: anchor)
        }
    }
}
