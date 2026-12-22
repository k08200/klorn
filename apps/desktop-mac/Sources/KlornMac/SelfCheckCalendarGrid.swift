import Foundation
import SwiftUI

// Self-check for the redesigned calendar on the Mac (calendar.md Phase 5,
// CALENDAR_V2 / SCHEDULING_PANEL), run by `KlornMac --self-check`. Pure
// rules, wire decoding, the store's session hygiene and source pins: no
// window and no network.

/// Every calendar v2 check, as (name, passed).
@MainActor
func calendarGridSelfChecks(sourceDir: URL) async -> [(String, Bool)] {
    let fixtureId = "e"
    print("Calendar v2 (Phase 5: time grid, rail, composer, Find a time):")
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "Asia/Seoul") ?? .current
    cal.firstWeekday = 1
    func at(_ text: String) -> Date { CalendarGridRules.parseISO(text) ?? Date(timeIntervalSince1970: 0) }

    // MARK: Scopes
    let wednesday = at("2026-12-16T03:00:00Z")  // Wed 12:00 in Seoul
    let week = CalendarGridRules.days(scope: .week, anchor: wednesday, calendar: cal)
    let work = CalendarGridRules.days(scope: .workWeek, anchor: wednesday, calendar: cal)
    check("week shows seven days from the calendar's first weekday",
          week.count == 7 && cal.component(.weekday, from: week[0]) == 1)
    check("work week shows Monday to Friday",
          work.count == 5 && work.allSatisfy { ![1, 7].contains(cal.component(.weekday, from: $0)) })
    check("day shows one day; month whole weeks",
          CalendarGridRules.days(scope: .day, anchor: wednesday, calendar: cal).count == 1
              && CalendarGridRules.days(scope: .month, anchor: wednesday, calendar: cal).count % 7 == 0)
    check("default scope: Week, Work week under 1000pt (README §2.1)",
          CalendarV2Scope.defaultScope(contentWidth: 1000) == .week
              && CalendarV2Scope.defaultScope(contentWidth: 999) == .workWeek)
    check("year is gone from the scopes", CalendarV2Scope.allCases.map(\.rawValue) == ["day", "workWeek", "week", "month"])
    check("step moves by the scope's unit",
          cal.dateComponents([.day], from: wednesday,
                             to: CalendarGridRules.step(wednesday, scope: .week, by: 1, calendar: cal)).day == 7
              && cal.dateComponents([.day], from: wednesday,
                                    to: CalendarGridRules.step(wednesday, scope: .day, by: -1, calendar: cal)).day == -1)

    // MARK: Layout
    func event(_ id: String, _ start: String, _ end: String, allDay: Bool = false,
               ref: CalendarRefWire? = nil) -> CalendarEventV2Wire {
        CalendarEventV2Wire(id: id, title: id, startTime: start, endTime: end, allDay: allDay, calendarRef: ref)
    }
    let day = [cal.startOfDay(for: wednesday)]
    let overlapping = [
        event("a", "2026-12-16T01:00:00Z", "2026-12-16T02:00:00Z"),  // 10:00–11:00
        event("b", "2026-12-16T01:30:00Z", "2026-12-16T02:30:00Z"),  // 10:30–11:30
        event("c", "2026-12-16T05:00:00Z", "2026-12-16T05:30:00Z"),  // 14:00–14:30
    ]
    let blocks = CalendarGridRules.layout(events: overlapping, days: day, calendar: cal)
    let byId = Dictionary(uniqueKeysWithValues: blocks.map { ($0.eventId, $0) })
    check("overlapping events share the column; a later one has it alone",
          byId["a"]?.columns == 2 && byId["b"]?.columns == 2 && byId["a"]?.column != byId["b"]?.column
              && byId["c"]?.columns == 1 && byId["c"]?.column == 0)
    check("a block sits at its minutes and is never thinner than the floor",
          byId["a"]?.startMinute == 600 && byId["a"]?.endMinute == 660
              && byId["a"]?.top == 10 * CalendarGridRules.hourHeight
              && (CalendarGridRules.TimedBlock(eventId: "x", dayIndex: 0, startMinute: 0, endMinute: 1,
                                               column: 0, columns: 1).height
                  == CalendarGridRules.minimumBlockHeight))
    let twoDays = [cal.startOfDay(for: wednesday), cal.date(byAdding: .day, value: 1, to: cal.startOfDay(for: wednesday)) ?? wednesday]
    let overnight = CalendarGridRules.layout(
        events: [event("n", "2026-12-16T14:00:00Z", "2026-12-16T16:00:00Z")],  // 23:00–01:00
        days: twoDays, calendar: cal)
    check("an event across midnight gives one piece per day",
          overnight.count == 2 && overnight.map(\.dayIndex).sorted() == [0, 1]
              && overnight.first { $0.dayIndex == 0 }?.endMinute == 24 * 60
              && overnight.first { $0.dayIndex == 1 }?.startMinute == 0)
    check("all-day events are not in the timed layout and use an exclusive end",
          CalendarGridRules.layout(
            events: [event("d", "2026-12-16T00:00:00.000Z", "2026-12-17T00:00:00.000Z", allDay: true)],
            days: day, calendar: cal).isEmpty
              && CalendarGridRules.allDayEvents(
                [event("d", "2026-12-16T00:00:00.000Z", "2026-12-17T00:00:00.000Z", allDay: true)],
                on: day[0], calendar: cal).count == 1
              && CalendarGridRules.allDayEvents(
                [event("d", "2026-12-15T00:00:00.000Z", "2026-12-16T00:00:00.000Z", allDay: true)],
                on: day[0], calendar: cal).isEmpty)
    let snapped = cal.dateComponents([.hour, .minute], from: CalendarGridRules.instant(
        atOffset: 9.6 * CalendarGridRules.hourHeight, day: day[0], calendar: cal))
    check("a double-click snaps a new event to the quarter hour", snapped.hour == 9 && snapped.minute == 30)
    check("the now line shows only on today",
          CalendarGridRules.nowOffset(now: wednesday, day: day[0], calendar: cal) != nil
              && CalendarGridRules.nowOffset(now: wednesday, day: twoDays[1], calendar: cal) == nil)
    check("calendar colours parse #rrggbb only",
          CalendarGridRules.rgba(hex: "#0B8043") != nil && CalendarGridRules.rgba(hex: "0b8043") != nil
              && CalendarGridRules.rgba(hex: "red") == nil && CalendarGridRules.rgba(hex: nil) == nil
              && CalendarGridRules.rgba(hex: "#12345") == nil)

    // MARK: Wire
    let calendarsJSON = """
    {"accounts":[{"account":"primary","provider":"google","email":"me@acme.test","readOnlyReason":null,
    "calendars":[{"ref":{"account":"primary","calendarId":"primary"},"name":"me","color":"#0B8043",
    "foregroundColor":"#ffffff","primary":true,"timeZone":"Asia/Seoul","writable":true},
    {"ref":{"account":"primary","calendarId":"team@group"},"name":"team","color":null,
    "foregroundColor":null,"primary":false,"timeZone":null,"writable":true}]},
    {"account":"lca_1","provider":"outlook","email":null,"readOnlyReason":"read_only","calendars":[]}],
    "defaultRef":{"account":"primary","calendarId":"primary"}}
    """
    let calendars = try? JSONDecoder().decode(CalendarCalendarsResponse.self, from: Data(calendarsJSON.utf8))
    check("gET /api/calendar/calendars decodes accounts, colours and the default",
          calendars?.accounts.count == 2 && calendars?.accounts[0].calendars.count == 2
              && calendars?.accounts[0].calendars[0].color == "#0B8043"
              && calendars?.accounts[1].readOnlyReason == "read_only" && calendars?.defaultRef == .primary)
    let accounts = calendars?.accounts ?? []
    check("account labels: the address, else the provider; read-only says why",
          accounts.count == 2 && CalendarAccountRules.label(accounts[0]) == "me@acme.test"
              && CalendarAccountRules.label(accounts[1]) == "Outlook"
              && CalendarAccountRules.readOnlyNote(accounts[1]) == L("calendar.v2.account.readOnly")
              && CalendarAccountRules.readOnlyNote(accounts[0]) == nil)
    let team = CalendarRefWire(account: "primary", calendarId: "team@group")
    let elsewhere = CalendarRefWire(account: "lca_1", calendarId: "x")
    check("the composer's calendar: preferred, else default, else first writable, else primary",
          CalendarAccountRules.defaultTarget(preferred: team, defaultRef: .primary, accounts: accounts) == team
              && CalendarAccountRules.defaultTarget(preferred: elsewhere, defaultRef: .primary, accounts: accounts) == .primary
              && CalendarAccountRules.defaultTarget(preferred: nil, defaultRef: elsewhere, accounts: accounts) == .primary
              && CalendarAccountRules.defaultTarget(preferred: nil, defaultRef: nil, accounts: []) == .primary)
    check("an event's calendar comes from its ref; a row without one is the primary's",
          CalendarAccountRules.calendar(for: event("t", "2026-12-16T01:00:00Z", "2026-12-16T02:00:00Z", ref: team),
                                        in: accounts)?.name == "team"
              && CalendarAccountRules.calendar(for: event("p", "2026-12-16T01:00:00Z", "2026-12-16T02:00:00Z"),
                                               in: accounts)?.name == "me")
    let eventsJSON = """
    {"events":[{"id":"e1","title":"sync","startTime":"2026-12-16T01:00:00.000Z","endTime":"2026-12-16T02:00:00.000Z",
    "allDay":false,"location":null,"meetingLink":"https://meet.google.com/abc","sourceAccountId":null,
    "calendarRef":{"account":"primary","calendarId":"primary"},"timeZone":"Asia/Seoul",
    "attendees":[{"email":"a@acme.test"}],"description":"agenda"},
    {"id":"e2","title":"old","startTime":"2026-12-16T03:00:00Z","endTime":"2026-12-16T04:00:00Z"}]}
    """
    let events = try? JSONDecoder().decode(CalendarEventsV2Response.self, from: Data(eventsJSON.utf8))
    check("events decode with the v2 fields, and an older row without them",
          events?.events.count == 2 && events?.events[0].attendees.map(\.email) == ["a@acme.test"]
              && events?.events[0].calendarRef == .primary && events?.events[1].attendees.isEmpty == true
              && events?.events[1].allDay == false && events?.events[1].readOnly == false)
    let nextJSON = """
    {"now":"2026-12-16T00:55:00.000Z","timeZone":"Asia/Seoul","events":[
    {"id":"n1","title":"sync","startTime":"2026-12-16T01:00:00.000Z","endTime":"2026-12-16T02:00:00.000Z",
    "location":null,"joinUrl":"https://meet.google.com/abc","joinProvider":"meet","inProgress":false,"sourceAccountId":null},
    {"id":"n2","title":"call","startTime":"2026-12-16T00:30:00.000Z","endTime":"2026-12-16T01:30:00.000Z",
    "location":null,"joinUrl":"http://zoom.test/1","joinProvider":null,"inProgress":true,"sourceAccountId":"lca_1"}]}
    """
    let next = try? JSONDecoder().decode(NextEventResponse.self, from: Data(nextJSON.utf8))
    let nowish = at("2026-12-16T00:55:00Z")
    check("up next decodes; in-progress reads Now, five minutes ahead reads In 5 min",
          next?.events.count == 2
              && next.map { UpNextRules.when($0.events[1], now: nowish, calendar: cal) } == L("calendar.v2.upNext.now")
              && next.map { UpNextRules.when($0.events[0], now: nowish, calendar: cal) }
                  == L("calendar.v2.upNext.inMinutes", 5))
    check("join opens only an https link the server checked",
          next.map { UpNextRules.joinURL($0.events[0]) != nil && UpNextRules.joinURL($0.events[1]) == nil } == true
              && EventDetailRules.joinURL(event("j", "2026-12-16T01:00:00Z", "2026-12-16T02:00:00Z")) == nil)

    // MARK: Composer
    let zone = cal.timeZone
    var draft = EventComposerRules.newDraft(start: at("2026-12-16T01:00:00Z"), zone: zone, target: .primary)
    check("a new draft is an hour long, in the display zone, invitations off",
          draft.end.timeIntervalSince(draft.start) == 3600 && draft.timeZone == zone.identifier && !draft.sendInvites)
    check("an untitled draft cannot be saved", EventComposerRules.problem(draft, calendar: cal) == .title)
    draft.title = "sync"
    check("a titled draft saves with plain Save", EventComposerRules.problem(draft, calendar: cal) == nil
              && EventComposerRules.saveTitle(draft) == L("calendar.v2.composer.save"))
    let parsed = EventComposerRules.attendees("A@acme.test, b@acme.test;\nPark <c@acme.test>  a@acme.test nope")
    check("attendees split, deduplicate, read Name <addr>, and keep what is not an address",
          parsed.valid == ["a@acme.test", "b@acme.test", "c@acme.test"] && parsed.invalid == ["nope"])
    draft.attendeesText = "a@acme.test, b@acme.test"
    let quiet = EventComposerRules.body(draft, calendar: cal)
    check("attendees without the switch: invitations stay off (sendInvites false on the wire)",
          quiet?.sendInvites == false && quiet?.attendees.count == 2 && !EventComposerRules.sendsInvites(draft))
    draft.sendInvites = true
    let loud = EventComposerRules.body(draft, calendar: cal)
    check("the switch on with attendees: sendInvites true and the button says so",
          loud?.sendInvites == true && EventComposerRules.saveTitle(draft) == L("calendar.v2.composer.saveAndSend"))
    var nobody = draft
    nobody.attendeesText = ""
    check("the switch on with nobody to invite sends nothing",
          EventComposerRules.body(nobody, calendar: cal)?.sendInvites == false)
    var bad = draft
    bad.attendeesText = "a@acme.test, nope"
    check("a malformed attendee blocks the save", EventComposerRules.problem(bad, calendar: cal) == .attendees
              && EventComposerRules.body(bad, calendar: cal) == nil)
    var backwards = draft
    backwards.end = backwards.start.addingTimeInterval(-60)
    check("an end before the start blocks the save", EventComposerRules.problem(backwards, calendar: cal) == .time)
    let plainKeys = loud.flatMap { try? JSONSerialization.jsonObject(with: JSONEncoder().encode($0)) } as? [String: Any]
    check("a composer body without a chat card sends no draftId or reminderMinutes",
          plainKeys != nil && plainKeys?["draftId"] == nil && plainKeys?["reminderMinutes"] == nil)
    var fromCard = draft
    fromCard.chatDraftId = "6f1c2a4e-8b3d-4c5e-9f70-1a2b3c4d5e6f"
    fromCard.reminderMinutes = 30
    let cardBody = EventComposerRules.body(fromCard, calendar: cal)
    let cardKeys = cardBody.flatMap { try? JSONSerialization.jsonObject(with: JSONEncoder().encode($0)) } as? [String: Any]
    check("a new event from a chat card carries the card's id and reminder",
          cardKeys?["draftId"] as? String == "6f1c2a4e-8b3d-4c5e-9f70-1a2b3c4d5e6f"
              && cardKeys?["reminderMinutes"] as? Int == 30)
    var editingCard = fromCard
    editingCard.eventId = "ev-1"
    let editBody = EventComposerRules.body(editingCard, calendar: cal)
    check("an edit never sends a draftId (on PATCH it would apply an edit card)",
          editBody?.draftId == nil && editBody?.reminderMinutes == nil)
    let card = EventDraft(
        title: "sync", startTime: "2026-12-16T01:00:00Z", endTime: "2026-12-16T02:00:00Z",
        location: nil, attendees: nil, draftId: "d-1")
    let chatTurns = [
        AssistantTurnV2(id: "t1", role: .assistant, text: "", eventDraft: card),
        AssistantTurnV2(id: "t2", role: .assistant, text: "", eventDraft: EventDraft(
            title: "other", startTime: "2026-12-17T01:00:00Z", endTime: "2026-12-17T02:00:00Z",
            location: nil, attendees: nil, draftId: "d-2")),
    ]
    let marked = AssistantStore.markingSaved(chatTurns, draftId: "d-1", eventId: "ev-9")
    check("a card saved from the calendar reads Saved; other cards are untouched",
          marked[0].eventDraft?.savedEventId == "ev-9" && marked[1].eventDraft?.savedEventId == nil
              && ChatEventDraftCardView.isSaved(marked[0].eventDraft!))
    check("a timed body carries UTC instants and the zone",
          loud?.startTime == "2026-12-16T01:00:00.000Z" && loud?.endTime == "2026-12-16T02:00:00.000Z"
              && loud?.timeZone == zone.identifier && loud?.calendarRef == .primary)
    var allDay = draft
    allDay.allDay = true
    allDay.start = at("2026-12-15T15:00:00Z")  // Dec 16 00:00 in Seoul
    allDay.end = allDay.start
    let allDayBody = EventComposerRules.body(allDay, calendar: cal)
    check("an all-day body is the local day with an exclusive end",
          allDayBody?.startTime == "2026-12-16T00:00:00.000Z" && allDayBody?.endTime == "2026-12-17T00:00:00.000Z")
    if let encoded = loud.flatMap({ try? JSONEncoder().encode($0) }),
       let object = try? JSONSerialization.jsonObject(with: encoded) as? [String: Any] {
        check("the write body always names sendInvites and the calendar",
              object["sendInvites"] as? Bool == true && object["calendarRef"] != nil && object["sourceEmailId"] == nil)
    } else {
        check("the write body encodes", false)
    }
    let seoulNine = at("2026-12-16T00:00:00Z")
    let moved = EventComposerRules.keepingWallClock(
        seoulNine, from: TimeZone(identifier: "Asia/Seoul") ?? zone, to: TimeZone(identifier: "America/New_York") ?? zone)
    check("changing the zone keeps the wall-clock (09:00 Seoul → 09:00 New York)",
          CalendarGridRules.isoString(moved) == "2026-12-16T14:00:00.000Z")
    let editing = EventComposerRules.draft(
        editing: CalendarEventV2Wire(id: fixtureId, title: "x", startTime: "2026-12-16T00:00:00.000Z",
                                     endTime: "2026-12-18T00:00:00.000Z", allDay: true,
                                     attendees: [CalendarAttendeeWire(email: "a@acme.test")]),
        zone: zone, fallback: .primary)
    check("editing an all-day event shows its inclusive last day and its people",
          editing.map { cal.dateComponents([.day], from: $0.start, to: $0.end).day == 1 } == true
              && editing?.attendeesText == "a@acme.test" && editing?.sendInvites == false)
    check("the zone menu lists the zones in play first and only real zones",
          TimeZoneChoices.list(including: ["Asia/Seoul", "Not/AZone"]).first == "Asia/Seoul"
              && !TimeZoneChoices.list(including: ["Not/AZone"]).contains("Not/AZone")
              && TimeZoneChoices.label("UTC") == "UTC (GMT+0)")

    // MARK: Find a time
    let request = FindATimeRules.request(
        emails: ["a@acme.test"], durationMin: 30, from: at("2026-12-16T00:07:00Z"), zone: zone)
    check("find a time asks from the next quarter hour, for a week, inside working hours",
          request.range.start == "2026-12-16T00:15:00.000Z" && request.range.end == "2026-12-23T00:15:00.000Z"
              && request.workingHours.days == [1, 2, 3, 4, 5] && request.tzs == [zone.identifier]
              && request.durationMin == 30)
    let slotsJSON = """
    {"slots":[{"start":"2026-12-16T01:00:00.000Z","end":"2026-12-16T01:30:00.000Z",
    "local":[{"timeZone":"Asia/Seoul","date":"2026-12-16","start":"10:00","end":"10:30"}]}],
    "durationMin":30,"timeZones":["Asia/Seoul"],"checkedMembers":[],"unknownMembers":["x@other.test"]}
    """
    let slots = try? JSONDecoder().decode(SuggestSlotsResponseWire.self, from: Data(slotsJSON.utf8))
    check("suggested slots decode with who could not be checked",
          slots?.slots.count == 1 && slots?.unknownMembers == ["x@other.test"])
    check("copy times writes one line per slot with the zone",
          FindATimeRules.copyText(slots?.slots ?? [], zone: zone).contains("Asia/Seoul")
              && FindATimeRules.copyText(slots?.slots ?? [], zone: zone).hasPrefix("• "))

    // MARK: Store
    let store = CalendarV2Store(api: APIClient(base: "http://stub.invalid", token: { nil }))
    check("a new store is off and clean", !store.isOn && store.isClean)
    store.seedForRender(
        flags: CalendarClientFlags(calendarV2: true, schedulingPanel: true), accounts: accounts,
        events: overlapping + [event("t", "2026-12-16T06:00:00Z", "2026-12-16T07:00:00Z", ref: team)],
        upNext: next?.events ?? [], anchor: wednesday, scope: .day)
    store.hiddenCalendars = [team.key]
    check("hiding a calendar in the rail hides its events",
          store.isOn && store.visibleEvents.map(\.id).sorted() == ["a", "b", "c"])
    store.commandNewEvent()
    check("a new event starts on the half hour, to the default calendar, invitations off",
          store.composer.map {
              Int($0.start.timeIntervalSince1970) % 1800 == 0 && $0.calendar == .primary && !$0.sendInvites
          } == true)
    store.composer?.title = "sync"
    store.composer?.attendeesText = "a@acme.test"
    store.composer?.sendInvites = true
    await store.requestSave()
    check("save with invitations asks first and writes nothing yet",
          store.confirmingInvites && store.composer != nil && !store.saving)
    store.dismissComposer()
    store.selectedEventId = "a"
    let tokenBefore = store.composerToken
    store.commandEditSelected()
    check("⌘I edits the selected event in a fresh composer",
          store.composer?.eventId == "a" && store.composerToken == tokenBefore + 1 && store.selectedEventId == nil)
    store.commandFindATime()
    check("find a time replaces an open composer in the one pane", store.composer == nil && store.showFindATime)
    store.reset()
    check("sign-out clears everything the account fetched", store.isClean && store.hiddenCalendars.isEmpty)
    check("the saved notice says whether invitations went out",
          CalendarV2Store.savedNotice(nil, sentInvites: false) == L("calendar.v2.notice.saved")
              && CalendarV2Store.savedNotice(nil, sentInvites: true) == L("calendar.v2.notice.savedInvitesPending"))
    check("query values escape + and :", CalendarV2Store.queryValue("2026-12-16T00:00:00+09:00")
              == "2026-12-16T00%3A00%3A00%2B09%3A00")

    // MARK: Sources
    let files = swiftSources(under: sourceDir)
    func text(_ name: String) -> String {
        files.first { $0.lastPathComponent == name }.flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""
    }
    let section = text("CalendarSection.swift")
    check("flag off keeps today's calendar screen; flag on mounts the v2 screen",
          section.contains("if model.calendarV2.isOn") && section.contains("CalendarV2Screen(store: model.calendarV2)")
              && section.contains("CalendarScreen(\n"))
    let screenSource = text("CalendarV2Screen.swift")
    check("the calendar's keys are the shell menu's: actions published, no keys of its own",
          screenSource.contains(".calendarMenuActions(menuActions") && !screenSource.contains(".keyboardShortcut(")
              && !text("TimeGridView.swift").contains(".keyboardShortcut(\"i\""))
    check("view slots map onto the v2 scopes; agenda shows the work week",
          CalendarViewSlot.allCases.map(CalendarV2ScreenMenuRules.scope(for:)) == [.day, .week, .month, .workWeek])
    let storeSource = text("CalendarV2Store.swift")
    check("invitations need the extra confirmation; nothing else posts invites",
          storeSource.contains("if EventComposerRules.sendsInvites(draft), !confirmingInvites")
              && !files.filter { !$0.lastPathComponent.hasPrefix("SelfCheck") }.contains {
                  ((try? String(contentsOf: $0, encoding: .utf8)) ?? "").contains("sendInvites: true")
              })
    results += localizedKeyChecks(prefix: "calendar.v2.", files: files, label: "calendar v2")
    return results
}

/// Every `L("<prefix>…")` key used by a shipping file exists in English, and
/// in every shipped language (the parity check covers the rest).
@MainActor
func localizedKeyChecks(prefix: String, files: [URL], label: String) -> [(String, Bool)] {
    let english = L10n.keys(forLanguage: "en")
    guard let regex = try? NSRegularExpression(pattern: #"L\("("# + NSRegularExpression.escapedPattern(for: prefix)
                                                  + #"[A-Za-z0-9_.]+)""#) else { return [("\(label) key scan", false)] }
    var used = Set<String>()
    for url in files where !url.lastPathComponent.hasPrefix("SelfCheck") {
        guard let source = try? String(contentsOf: url, encoding: .utf8) else { continue }
        let range = NSRange(source.startIndex..., in: source)
        for match in regex.matches(in: source, range: range) {
            if let keyRange = Range(match.range(at: 1), in: source) { used.insert(String(source[keyRange])) }
        }
    }
    let missing = used.subtracting(english).sorted()
    if !missing.isEmpty { print("      missing \(label) keys: \(missing.joined(separator: ", "))") }
    return [("every \(label) string the code asks for is in the catalogue (\(used.count) keys)",
             !used.isEmpty && missing.isEmpty)]
}
