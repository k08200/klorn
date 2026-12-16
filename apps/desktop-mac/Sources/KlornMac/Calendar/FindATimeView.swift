import AppKit
import SwiftUI

/// Find a time (calendar.md Phase 5, SCHEDULING_PANEL): who, how long →
/// the free slots of the next week inside working hours, checked against
/// everyone's free/busy the user can see. A slot opens the composer with
/// the time and the people filled in; "Copy times" puts the list on the
/// clipboard to paste into a reply. Nothing is written or sent from here.
struct FindATimeView: View {
    @Bindable var store: CalendarV2Store
    @State private var people = ""
    @State private var duration = 30
    @FocusState private var peopleFocused: Bool

    private var emails: [String] { EventComposerRules.attendees(people).valid }
    private var invalid: [String] { EventComposerRules.attendees(people).invalid }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.s3) {
            Text(L("calendar.v2.find.title")).font(Theme.Typo.title).foregroundStyle(Theme.text)
                .accessibilityAddTraits(.isHeader)
            TextField(L("calendar.v2.find.people"), text: $people, axis: .vertical)
                .lineLimit(1...3)
                .textFieldStyle(.roundedBorder)
                .focused($peopleFocused)
            if !invalid.isEmpty {
                Text(L("calendar.v2.composer.problem.attendees"))
                    .font(Theme.Typo.caption).foregroundStyle(Theme.dangerInk)
            }
            HStack {
                Picker(L("calendar.v2.find.duration"), selection: $duration) {
                    ForEach(FindATimeRules.durations, id: \.self) { minutes in
                        Text(L("calendar.v2.find.minutes", minutes)).tag(minutes)
                    }
                }
                .frame(maxWidth: 220)
                Spacer()
                Button(L("calendar.v2.find.search")) {
                    Task { await store.findTimes(emails: emails, durationMin: duration) }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(!invalid.isEmpty || store.slotsPhase == .loading)
            }

            Group {
                switch store.slotsPhase {
                case .idle:
                    Text(L("calendar.v2.find.hint")).font(Theme.Typo.meta).foregroundStyle(Theme.textDim)
                case .loading:
                    ProgressView().controlSize(.small)
                case .failed:
                    Text(L("calendar.v2.find.failed")).font(Theme.Typo.meta).foregroundStyle(Theme.dangerInk)
                case .loaded where store.slots.isEmpty:
                    Text(L("calendar.v2.find.none")).font(Theme.Typo.meta).foregroundStyle(Theme.textDim)
                case .loaded:
                    slotList
                }
            }
            if !store.unknownMembers.isEmpty {
                Text(L("calendar.v2.find.unknown", store.unknownMembers.joined(separator: ", ")))
                    .font(Theme.Typo.caption).foregroundStyle(Theme.textDim)
            }
            HStack {
                if !store.slots.isEmpty {
                    Button(L("calendar.v2.find.copy")) {
                        let pasteboard = NSPasteboard.general
                        pasteboard.clearContents()
                        pasteboard.setString(
                            FindATimeRules.copyText(store.slots, zone: store.displayZone), forType: .string)
                    }
                }
                Spacer()
                Button(L("calendar.v2.close")) { store.showFindATime = false }
                    .keyboardShortcut(.cancelAction)
            }
        }
        .padding(Theme.s4)
        .frame(maxWidth: .infinity)
        .onAppear { peopleFocused = true }
    }

    private var slotList: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.s1) {
                ForEach(store.slots) { slot in
                    HStack {
                        Text(FindATimeRules.copyText([slot], zone: store.displayZone)
                            .replacingOccurrences(of: "• ", with: ""))
                            .font(Theme.Typo.body).foregroundStyle(Theme.text)
                        Spacer()
                        Button(L("calendar.v2.find.use")) {
                            store.beginNewEvent(slot: slot, attendees: emails)
                        }
                        .controlSize(.small)
                    }
                    .padding(.vertical, Theme.s1)
                }
            }
        }
        .frame(maxHeight: 260)
    }
}
