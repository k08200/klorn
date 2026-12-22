import AppKit
import Observation

/// What the menu bar, the Dock and the keyboard can ask of the calendar
/// screen (platform-design-system.md §6). Each maps one-to-one onto a field
/// of the shell's `CalendarMenuActions`, which `CalendarV2Screen` publishes;
/// the keys themselves live in `ShortcutMap`.
@MainActor
protocol CalendarCommandHandling: AnyObject {
    /// New event at the next half hour (⇧⌘E).
    func commandNewEvent()
    /// Jump to today (⌘T).
    func commandGoToToday()
    /// ‹ / › by the scope's own unit (⌘← / ⌘→).
    func commandStep(_ direction: Int)
    /// Day / Work week / Week / Month (⌥⌘1–4).
    func commandSetScope(_ scope: CalendarV2Scope)
    /// Find a time (⌥⌘F).
    func commandFindATime()
    /// Edit the selected event (⌘I); nothing when none is selected.
    func commandEditSelected()
    /// Join the next meeting with a link (⌥⌘J).
    func commandJoinNext()
}

/// The redesigned calendar's state (calendar.md Phase 5): the flags, the
/// calendars with their colours and accounts, the events of the days on
/// screen, Up next, the composer and Find a time. Everything here is behind
/// CALENDAR_V2 (and SCHEDULING_PANEL for Find a time); with the flags off
/// the legacy screen shows and this store fetches nothing but `/me`.
///
/// Session hygiene, as `FilesStore`: `reset()` bumps `generation`; an
/// answer for an older generation writes nothing.
@MainActor
@Observable
final class CalendarV2Store: CalendarCommandHandling {
    enum Phase: Equatable, Sendable { case idle, loading, loaded, failed }

    private let api: APIClient

    // MARK: Flags
    private(set) var flags = CalendarClientFlags()
    @ObservationIgnored private var flagsFetchedAt: Date?
    static let flagsInterval: TimeInterval = 10 * 60
    /// The redesigned screen shows.
    var isOn: Bool { flags.calendarV2 }

    // MARK: Screen
    var scope: CalendarV2Scope = .week
    @ObservationIgnored var scopeChosen = false
    var anchor = Date()
    /// Calendars the user hid in the rail (by `CalendarRefWire.key`).
    var hiddenCalendars: Set<String> = []

    // MARK: Data
    private(set) var accounts: [CalendarAccountWire] = []
    private(set) var defaultRef: CalendarRefWire?
    private(set) var calendarsPhase: Phase = .idle
    private(set) var events: [CalendarEventV2Wire] = []
    private(set) var eventsPhase: Phase = .idle
    @ObservationIgnored private var eventsKey: String?
    private(set) var upNext: [NextEventWire] = []
    private(set) var upNextServerSkew: TimeInterval = 0

    // MARK: Composer
    var composer: EventComposerDraft?
    /// Bumped by every `beginDraft`: the composer pane's identity.
    private(set) var composerToken = 0
    /// The composer asked the user to confirm sending invitations.
    var confirmingInvites = false
    private(set) var saving = false
    private(set) var composerError: String?
    /// What the last save did, for the screen's one-line notice.
    private(set) var notice: String?

    // MARK: Find a time
    var showFindATime = false
    private(set) var slots: [SuggestedSlotWire] = []
    private(set) var slotsPhase: Phase = .idle
    private(set) var unknownMembers: [String] = []

    // MARK: Selection
    /// The event whose details are open (also the Assistant's event context).
    var selectedEventId: String?

    @ObservationIgnored private var generation = 0

    init(api: APIClient) {
        self.api = api
    }

    /// Everything the leaving account fetched; in-flight answers are dropped.
    func reset() {
        generation += 1
        flags = CalendarClientFlags()
        flagsFetchedAt = nil
        accounts = []
        defaultRef = nil
        calendarsPhase = .idle
        events = []
        eventsPhase = .idle
        eventsKey = nil
        upNext = []
        upNextServerSkew = 0
        composer = nil
        confirmingInvites = false
        saving = false
        composerError = nil
        notice = nil
        showFindATime = false
        slots = []
        slotsPhase = .idle
        unknownMembers = []
        selectedEventId = nil
        hiddenCalendars = []
        scopeChosen = false
    }

    var isClean: Bool {
        !flags.calendarV2 && !flags.schedulingPanel && accounts.isEmpty && events.isEmpty
            && upNext.isEmpty && composer == nil && slots.isEmpty && selectedEventId == nil
    }

    var calendar: Calendar { DisplayTimeZone.calendar }
    var days: [Date] { CalendarGridRules.days(scope: scope, anchor: anchor, calendar: calendar) }
    var selectedEvent: CalendarEventV2Wire? { events.first { $0.id == selectedEventId } }

    /// The events on screen, without the calendars hidden in the rail.
    var visibleEvents: [CalendarEventV2Wire] {
        guard !hiddenCalendars.isEmpty else { return events }
        return events.filter { event in
            guard let cal = CalendarAccountRules.calendar(for: event, in: accounts) else { return true }
            return !hiddenCalendars.contains(cal.ref.key)
        }
    }

    // MARK: Loading

    /// `/me`'s calendar flags, at most every `flagsInterval`.
    func refreshFlags(now: Date = Date()) async {
        if let fetched = flagsFetchedAt, now.timeIntervalSince(fetched) < Self.flagsInterval { return }
        let session = generation
        flagsFetchedAt = now
        do {
            let me = try await api.get("/api/auth/me", as: CalendarMeResponse.self)
            guard session == generation else { return }
            flags = me.user
        } catch {
            guard session == generation else { return }
            flagsFetchedAt = nil
            Log.app.debug("calendar flags fetch failed: \(String(describing: error), privacy: .private)")
        }
    }

    /// Takes flags directly (render harness and tests).
    func applyFlags(_ flags: CalendarClientFlags) {
        self.flags = flags
        flagsFetchedAt = Date()
    }

    /// The screen appeared or its days changed.
    func load() async {
        guard isOn else { return }
        async let calendars: Void = loadCalendars()
        async let range: Void = loadEvents()
        async let next: Void = loadUpNext()
        _ = await (calendars, range, next)
    }

    func loadCalendars(force: Bool = false) async {
        guard isOn, force || calendarsPhase == .idle || calendarsPhase == .failed else { return }
        let session = generation
        calendarsPhase = .loading
        do {
            let resp = try await api.get(
                "/api/calendar/calendars?include=readonly", as: CalendarCalendarsResponse.self)
            guard session == generation else { return }
            accounts = resp.accounts
            defaultRef = resp.defaultRef
            calendarsPhase = .loaded
        } catch {
            guard session == generation else { return }
            calendarsPhase = .failed
            Log.app.debug("calendars fetch failed: \(String(describing: error), privacy: .private)")
        }
    }

    func loadEvents(force: Bool = false) async {
        guard isOn, let range = CalendarGridRules.fetchRange(days: days, calendar: calendar) else { return }
        let start = CalendarGridRules.isoString(range.start)
        let end = CalendarGridRules.isoString(range.end)
        let key = start + "|" + end
        if !force, key == eventsKey, eventsPhase == .loaded { return }
        let session = generation
        eventsKey = key
        eventsPhase = .loading
        do {
            let query = "start=\(Self.queryValue(start))&end=\(Self.queryValue(end))"
            let resp = try await api.get("/api/calendar?\(query)", as: CalendarEventsV2Response.self)
            // Answers for a range the user already left write nothing.
            guard session == generation, eventsKey == key else { return }
            events = resp.events
            eventsPhase = .loaded
        } catch {
            guard session == generation, eventsKey == key else { return }
            eventsPhase = .failed
            Log.app.debug("calendar range fetch failed: \(String(describing: error), privacy: .private)")
        }
    }

    func loadUpNext() async {
        guard isOn else { return }
        let session = generation
        do {
            let resp = try await api.get("/api/calendar/next", as: NextEventResponse.self)
            guard session == generation else { return }
            upNext = resp.events
            if let server = CalendarGridRules.parseISO(resp.now) {
                upNextServerSkew = server.timeIntervalSinceNow
            }
        } catch {
            guard session == generation else { return }
            Log.app.debug("up next fetch failed: \(String(describing: error), privacy: .private)")
        }
    }

    /// `+` and `:` in an ISO instant are not safe in a query value.
    nonisolated static func queryValue(_ text: String) -> String {
        var allowed = CharacterSet.urlQueryAllowed
        allowed.remove(charactersIn: "+:&=")
        return text.addingPercentEncoding(withAllowedCharacters: allowed) ?? text
    }

    // MARK: Commands

    func commandNewEvent() {
        let now = Date()
        let half: TimeInterval = 30 * 60
        let start = Date(timeIntervalSince1970: (now.timeIntervalSince1970 / half).rounded(.up) * half)
        beginNewEvent(at: start)
    }

    func commandGoToToday() { anchor = Date() }

    func commandStep(_ direction: Int) {
        anchor = CalendarGridRules.step(anchor, scope: scope, by: direction, calendar: calendar)
    }

    func commandSetScope(_ scope: CalendarV2Scope) {
        scopeChosen = true
        self.scope = scope
    }

    func commandEditSelected() {
        guard let event = selectedEvent, !event.readOnly else { return }
        selectedEventId = nil
        beginEditing(event)
    }

    func commandJoinNext() {
        guard let next = upNext.first(where: { UpNextRules.joinURL($0) != nil }) else { return }
        join(next)
    }

    func commandFindATime() {
        guard flags.schedulingPanel else { return }
        // One trailing pane: Find a time replaces an open composer.
        dismissComposer()
        slots = []
        slotsPhase = .idle
        unknownMembers = []
        showFindATime = true
    }

    // MARK: Composer

    /// The zone the composer starts in: the app's display zone.
    var displayZone: TimeZone { calendar.timeZone }

    /// A new draft at `start`, on the default calendar, in the display zone.
    func newDraft(at start: Date, allDay: Bool = false) -> EventComposerDraft {
        let target = CalendarAccountRules.defaultTarget(
            preferred: nil, defaultRef: defaultRef, accounts: accounts)
        return EventComposerRules.newDraft(start: start, zone: displayZone, target: target, allDay: allDay)
    }

    /// Opens the composer on `draft`. Each call is a new composer
    /// (`composerToken`), so an open one is replaced, never half-merged.
    func beginDraft(_ draft: EventComposerDraft) {
        composerError = nil
        confirmingInvites = false
        showFindATime = false
        composerToken += 1
        composer = draft
    }

    func beginNewEvent(at start: Date, allDay: Bool = false, sourceEmailId: String? = nil) {
        var draft = newDraft(at: start, allDay: allDay)
        draft.sourceEmailId = sourceEmailId
        beginDraft(draft)
    }

    /// A draft prefilled from Find a time: the slot, the people searched for.
    func beginNewEvent(slot: SuggestedSlotWire, attendees: [String]) {
        guard let start = CalendarGridRules.parseISO(slot.start),
              let end = CalendarGridRules.parseISO(slot.end) else { return }
        var draft = newDraft(at: start)
        draft.end = end
        draft.attendeesText = attendees.joined(separator: ", ")
        beginDraft(draft)
    }

    func beginEditing(_ event: CalendarEventV2Wire) {
        guard !event.readOnly else { return }
        let fallback = CalendarAccountRules.defaultTarget(
            preferred: nil, defaultRef: defaultRef, accounts: accounts)
        guard let draft = EventComposerRules.draft(editing: event, zone: displayZone, fallback: fallback) else {
            return
        }
        beginDraft(draft)
    }

    /// Told when a chat card's event is saved (card id, event id), so the
    /// card can read "Saved" without a reload. Set by the Assistant panel.
    var onChatDraftSaved: ((_ draftId: String, _ eventId: String) -> Void)?

    func dismissComposer() {
        composer = nil
        confirmingInvites = false
        composerError = nil
    }

    /// Save pressed. With invitations on it first asks (the confirmation is
    /// the approval the `send_invites` ActionReceipt records); otherwise it
    /// writes at once.
    func requestSave() async {
        guard let draft = composer, !saving else { return }
        if EventComposerRules.sendsInvites(draft), !confirmingInvites {
            confirmingInvites = true
            return
        }
        await save(draft)
    }

    /// The user confirmed "Send invitations".
    func confirmSendInvites() async {
        guard let draft = composer else { return }
        await save(draft)
    }

    private func save(_ draft: EventComposerDraft) async {
        confirmingInvites = false
        guard let body = EventComposerRules.body(draft, calendar: calendar) else {
            composerError = L("calendar.v2.composer.invalid")
            return
        }
        let session = generation
        saving = true
        composerError = nil
        defer { if session == generation { saving = false } }
        do {
            let path = draft.eventId.map { "/api/calendar/\($0)" } ?? "/api/calendar"
            let bytes = try await api.data(
                path, method: draft.eventId == nil ? "POST" : "PATCH",
                body: try JSONEncoder().encode(body), contentType: "application/json")
            guard session == generation else { return }
            let result = try? JSONDecoder().decode(CalendarWriteV2Response.self, from: bytes)
            notice = Self.savedNotice(result, sentInvites: body.sendInvites)
            if let draftId = body.draftId, let eventId = result?.id, !eventId.isEmpty {
                onChatDraftSaved?(draftId, eventId)
            }
            composer = nil
            await loadEvents(force: true)
            await loadUpNext()
        } catch {
            guard session == generation else { return }
            composerError = Self.describe(error)
        }
    }

    nonisolated static func savedNotice(_ result: CalendarWriteV2Response?, sentInvites: Bool) -> String {
        if result?.invitesSent == true { return L("calendar.v2.notice.savedInvited") }
        if sentInvites { return L("calendar.v2.notice.savedInvitesPending") }
        if result?.calendarFallback == true { return L("calendar.v2.notice.savedFallback") }
        return L("calendar.v2.notice.saved")
    }

    func clearNotice() { notice = nil }

    func delete(_ event: CalendarEventV2Wire) async {
        guard !event.readOnly else { return }
        let session = generation
        do {
            try await api.delete("/api/calendar/\(event.id)")
            guard session == generation else { return }
            if selectedEventId == event.id { selectedEventId = nil }
            notice = L("calendar.v2.notice.deleted")
            await loadEvents(force: true)
            await loadUpNext()
        } catch {
            guard session == generation else { return }
            notice = Self.describe(error)
        }
    }

    // MARK: Find a time

    func findTimes(emails: [String], durationMin: Int) async {
        guard flags.schedulingPanel else { return }
        let session = generation
        slotsPhase = .loading
        let request = FindATimeRules.request(
            emails: emails, durationMin: durationMin, from: Date(), zone: displayZone)
        do {
            let resp = try await api.post(
                "/api/calendar/suggest-slots", encodable: request, as: SuggestSlotsResponseWire.self)
            guard session == generation else { return }
            slots = resp.slots
            unknownMembers = resp.unknownMembers
            slotsPhase = .loaded
        } catch {
            guard session == generation else { return }
            slots = []
            slotsPhase = .failed
        }
    }

    /// Opens a checked join link; never anything else.
    func join(_ event: NextEventWire) {
        guard let url = UpNextRules.joinURL(event) else { return }
        NSWorkspace.shared.open(url)
    }

    nonisolated static func describe(_ error: Error) -> String {
        switch error {
        case APIError.http(_, let message?): message
        case APIError.entitlementRequired: L("calendar.v2.error.plan")
        case APIError.transport: L("calendar.v2.error.offline")
        default: L("calendar.v2.error.generic")
        }
    }

    // MARK: Render seam

    /// Offscreen shots and the self-check seed a fixed state.
    func seedForRender(
        flags: CalendarClientFlags, accounts: [CalendarAccountWire], events: [CalendarEventV2Wire],
        upNext: [NextEventWire], anchor: Date, scope: CalendarV2Scope
    ) {
        self.flags = flags
        flagsFetchedAt = Date()
        self.accounts = accounts
        calendarsPhase = .loaded
        self.events = events
        eventsPhase = .loaded
        self.upNext = upNext
        self.anchor = anchor
        self.scope = scope
        scopeChosen = true
        if let range = CalendarGridRules.fetchRange(days: days, calendar: calendar) {
            eventsKey = CalendarGridRules.isoString(range.start) + "|" + CalendarGridRules.isoString(range.end)
        }
    }
}
