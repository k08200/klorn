import SwiftUI

/// The event composer (calendar.md Phase 5, CALENDAR_V2): title, all-day,
/// start and end in a chosen time zone, the calendar (with its account),
/// attendees, location and notes. Invitations are OFF by default; turning
/// them on renames Save to "Save and send invites", and saving asks once
/// more — that confirmation is the approval the server's `send_invites`
/// ActionReceipt records. Nothing is emailed without it.
struct EventComposerV2: View {
    @Bindable var store: CalendarV2Store
    @State private var draft: EventComposerDraft
    @FocusState private var titleFocused: Bool

    init(store: CalendarV2Store, initial: EventComposerDraft) {
        self.store = store
        _draft = State(initialValue: initial)
    }

    private var calendar: Calendar { store.calendar }
    private var zone: TimeZone { TimeZone(identifier: draft.timeZone) ?? store.displayZone }
    private var problem: EventComposerRules.Problem? { EventComposerRules.problem(draft, calendar: calendar) }
    private var invitees: [String] { EventComposerRules.attendees(draft.attendeesText).valid }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(draft.eventId == nil ? L("calendar.v2.composer.new") : L("calendar.v2.composer.edit"))
                .font(Theme.Typo.title).foregroundStyle(Theme.text)
                .padding([.horizontal, .top], Theme.s4)
                .accessibilityAddTraits(.isHeader)
            Form {
                TextField(L("calendar.v2.composer.title"), text: $draft.title)
                    .focused($titleFocused)
                Toggle(L("calendar.allDay"), isOn: $draft.allDay)
                DatePicker(L("calendar.v2.composer.starts"), selection: $draft.start,
                           displayedComponents: draft.allDay ? [.date] : [.date, .hourAndMinute])
                DatePicker(L("calendar.v2.composer.ends"), selection: $draft.end,
                           displayedComponents: draft.allDay ? [.date] : [.date, .hourAndMinute])
                if !draft.allDay {
                    Picker(L("calendar.v2.composer.timeZone"), selection: zoneBinding) {
                        ForEach(TimeZoneChoices.list(including: [draft.timeZone, store.displayZone.identifier]),
                                id: \.self) { id in
                            Text(TimeZoneChoices.label(id)).tag(id)
                        }
                    }
                }
                Picker(L("calendar.v2.composer.calendar"), selection: $draft.calendar) {
                    ForEach(store.accounts) { account in
                        ForEach(account.calendars.filter(\.writable)) { cal in
                            Text(verbatim: "\(cal.name) — \(CalendarAccountRules.label(account))").tag(cal.ref)
                        }
                    }
                    if CalendarAccountRules.writable(store.accounts).isEmpty {
                        Text(L("calendar.v2.account.primary")).tag(CalendarRefWire.primary)
                    }
                }
                TextField(L("calendar.v2.composer.attendees"), text: $draft.attendeesText, axis: .vertical)
                    .lineLimit(1...3)
                    .help(L("calendar.v2.composer.attendees.help"))
                Toggle(isOn: $draft.sendInvites) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(L("calendar.v2.composer.sendInvites"))
                        Text(L("calendar.v2.composer.sendInvites.hint"))
                            .font(Theme.Typo.caption).foregroundStyle(Theme.textDim)
                    }
                }
                .disabled(invitees.isEmpty)
                TextField(L("calendar.v2.composer.location"), text: $draft.location)
                TextField(L("calendar.v2.composer.notes"), text: $draft.notes, axis: .vertical)
                    .lineLimit(2...6)
            }
            .formStyle(.grouped)
            // The pickers read and write wall-clock time in the composer's zone.
            .environment(\.timeZone, zone)

            if let message = problemMessage ?? store.composerError {
                Text(message).font(Theme.Typo.meta).foregroundStyle(Theme.dangerInk)
                    .padding(.horizontal, Theme.s4)
                    .accessibilityAddTraits(.isStaticText)
            }
            HStack {
                if store.saving { ProgressView().controlSize(.small) }
                Spacer()
                Button(L("calendar.v2.cancel")) { store.dismissComposer() }
                    .keyboardShortcut(.cancelAction)
                Button(EventComposerRules.saveTitle(draft)) {
                    store.composer = draft
                    Task { await store.requestSave() }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(problem != nil || store.saving)
            }
            .padding(Theme.s4)
        }
        .frame(maxWidth: .infinity)
        .onAppear { titleFocused = true }
        .onChange(of: draft) { _, next in store.composer = next }
        .confirmationDialog(
            L("calendar.v2.composer.confirmInvites", invitees.count),
            isPresented: $store.confirmingInvites, titleVisibility: .visible
        ) {
            Button(L("calendar.v2.composer.confirmInvites.send")) {
                Task { await store.confirmSendInvites() }
            }
            Button(L("calendar.v2.cancel"), role: .cancel) {}
        } message: {
            Text(invitees.joined(separator: ", "))
        }
    }

    /// Changing the zone keeps the wall-clock the pickers show.
    private var zoneBinding: Binding<String> {
        Binding(
            get: { draft.timeZone },
            set: { next in
                guard let from = TimeZone(identifier: draft.timeZone), let to = TimeZone(identifier: next) else {
                    draft.timeZone = next
                    return
                }
                draft.start = EventComposerRules.keepingWallClock(draft.start, from: from, to: to)
                draft.end = EventComposerRules.keepingWallClock(draft.end, from: from, to: to)
                draft.timeZone = next
            })
    }

    private var problemMessage: String? {
        switch problem {
        case .time: L("calendar.v2.composer.problem.time")
        case .attendees: L("calendar.v2.composer.problem.attendees")
        case .tooManyAttendees: L("calendar.v2.composer.problem.tooMany", EventComposerRules.maxAttendees)
        case .title, nil: nil
        }
    }
}

/// The composer's zone menu: the zones in play first, then a short list of
/// common ones. Pure.
enum TimeZoneChoices {
    static let common = [
        "UTC", "America/Los_Angeles", "America/Denver", "America/Chicago", "America/New_York",
        "Europe/London", "Europe/Paris", "Europe/Berlin", "Asia/Kolkata", "Asia/Singapore",
        "Asia/Shanghai", "Asia/Seoul", "Asia/Tokyo", "Australia/Sydney",
    ]

    static func list(including: [String]) -> [String] {
        var seen = Set<String>()
        return (including + common).filter { TimeZone(identifier: $0) != nil && seen.insert($0).inserted }
    }

    /// "Asia/Seoul (GMT+9)".
    static func label(_ identifier: String) -> String {
        guard let zone = TimeZone(identifier: identifier) else { return identifier }
        let seconds = zone.secondsFromGMT()
        let hours = seconds / 3600
        let minutes = abs(seconds % 3600) / 60
        let sign = seconds >= 0 ? "+" : "-"
        let offset = minutes == 0 ? "\(sign)\(abs(hours))" : "\(sign)\(abs(hours)):\(String(format: "%02d", minutes))"
        return "\(identifier.replacingOccurrences(of: "_", with: " ")) (GMT\(offset))"
    }
}
