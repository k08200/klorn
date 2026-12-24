import Foundation

// Wire types for the calendar redesign on the Mac (calendar.md Phase 5),
// mirroring packages/contract/src/calendar.ts. Every route here is behind
// CALENDAR_V2 or SCHEDULING_PANEL on the server: while off they answer 404,
// and this client keeps the legacy calendar screen.
//
// Decoding is tolerant: an optional field the server leaves out, or a value
// of an unexpected shape, is read as absent instead of costing the response.

/// `user.calendarV2` / `user.schedulingPanel` from `GET /api/auth/me`. Read by
/// the calendar store itself, so `ClientFlags` (shared with other screens)
/// stays untouched. A non-boolean value is not "on".
struct CalendarClientFlags: Equatable, Sendable, Decodable {
    var calendarV2 = false
    var schedulingPanel = false

    init(calendarV2: Bool = false, schedulingPanel: Bool = false) {
        self.calendarV2 = calendarV2
        self.schedulingPanel = schedulingPanel
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        calendarV2 = (try? c.decodeIfPresent(Bool.self, forKey: .calendarV2)) ?? false
        schedulingPanel = (try? c.decodeIfPresent(Bool.self, forKey: .schedulingPanel)) ?? false
    }

    private enum CodingKeys: String, CodingKey { case calendarV2, schedulingPanel }
}

/// `GET /api/auth/me`, the calendar flags only.
struct CalendarMeResponse: Decodable, Sendable {
    let user: CalendarClientFlags
}

/// Where an event is written: an account ("primary" or a linked calendar
/// account id) and one of its calendars ("primary" = the account's own).
struct CalendarRefWire: Codable, Sendable, Hashable {
    let account: String
    let calendarId: String

    static let primary = CalendarRefWire(account: "primary", calendarId: "primary")

    /// The key the rail and the picker use (one calendar of one account).
    var key: String { "\(account)/\(calendarId)" }
}

/// One calendar of an account. Only `writable` ones are composer targets.
struct WritableCalendarWire: Decodable, Sendable, Hashable, Identifiable {
    let ref: CalendarRefWire
    let name: String
    let color: String?
    let foregroundColor: String?
    let primary: Bool
    let timeZone: String?
    let writable: Bool

    var id: String { ref.key }

    init(
        ref: CalendarRefWire, name: String, color: String? = nil, foregroundColor: String? = nil,
        primary: Bool = false, timeZone: String? = nil, writable: Bool = true
    ) {
        self.ref = ref
        self.name = name
        self.color = color
        self.foregroundColor = foregroundColor
        self.primary = primary
        self.timeZone = timeZone
        self.writable = writable
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        ref = try c.decode(CalendarRefWire.self, forKey: .ref)
        name = (try? c.decodeIfPresent(String.self, forKey: .name)) ?? ""
        color = try? c.decodeIfPresent(String.self, forKey: .color)
        foregroundColor = try? c.decodeIfPresent(String.self, forKey: .foregroundColor)
        primary = (try? c.decodeIfPresent(Bool.self, forKey: .primary)) ?? false
        timeZone = try? c.decodeIfPresent(String.self, forKey: .timeZone)
        writable = (try? c.decodeIfPresent(Bool.self, forKey: .writable)) ?? false
    }

    private enum CodingKeys: String, CodingKey {
        case ref, name, color, foregroundColor, primary, timeZone, writable
    }
}

/// One account of `GET /api/calendar/calendars`.
struct CalendarAccountWire: Decodable, Sendable, Hashable, Identifiable {
    let account: String
    let provider: String
    let email: String?
    /// "read_only" | "not_connected" | "unavailable"; nil when listed.
    let readOnlyReason: String?
    let calendars: [WritableCalendarWire]

    var id: String { account }

    init(
        account: String, provider: String, email: String?, readOnlyReason: String? = nil,
        calendars: [WritableCalendarWire]
    ) {
        self.account = account
        self.provider = provider
        self.email = email
        self.readOnlyReason = readOnlyReason
        self.calendars = calendars
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        account = try c.decode(String.self, forKey: .account)
        provider = (try? c.decodeIfPresent(String.self, forKey: .provider)) ?? ""
        email = try? c.decodeIfPresent(String.self, forKey: .email)
        readOnlyReason = try? c.decodeIfPresent(String.self, forKey: .readOnlyReason)
        calendars = (try? c.decodeIfPresent([WritableCalendarWire].self, forKey: .calendars)) ?? []
    }

    private enum CodingKeys: String, CodingKey { case account, provider, email, readOnlyReason, calendars }
}

/// `GET /api/calendar/calendars`.
struct CalendarCalendarsResponse: Decodable, Sendable {
    let accounts: [CalendarAccountWire]
    let defaultRef: CalendarRefWire
}

/// One invitee of an event.
struct CalendarAttendeeWire: Codable, Sendable, Hashable {
    let email: String
}

/// The calendar event as the redesign reads it (`GET /api/calendar?start&end`):
/// the older fields plus `calendarRef`, `timeZone`, `attendees`, `description`.
struct CalendarEventV2Wire: Decodable, Sendable, Hashable, Identifiable {
    let id: String
    let title: String
    let description: String?
    let startTime: String
    let endTime: String
    let allDay: Bool
    let location: String?
    let meetingLink: String?
    let sourceAccountId: String?
    let calendarRef: CalendarRefWire?
    let timeZone: String?
    let attendees: [CalendarAttendeeWire]
    /// A linked calendar's read-only mirror (step C7).
    let readOnly: Bool
    let sourceLabel: String?

    init(
        id: String, title: String, description: String? = nil, startTime: String, endTime: String,
        allDay: Bool = false, location: String? = nil, meetingLink: String? = nil,
        sourceAccountId: String? = nil, calendarRef: CalendarRefWire? = nil, timeZone: String? = nil,
        attendees: [CalendarAttendeeWire] = [], readOnly: Bool = false, sourceLabel: String? = nil
    ) {
        self.id = id
        self.title = title
        self.description = description
        self.startTime = startTime
        self.endTime = endTime
        self.allDay = allDay
        self.location = location
        self.meetingLink = meetingLink
        self.sourceAccountId = sourceAccountId
        self.calendarRef = calendarRef
        self.timeZone = timeZone
        self.attendees = attendees
        self.readOnly = readOnly
        self.sourceLabel = sourceLabel
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = (try? c.decodeIfPresent(String.self, forKey: .title)) ?? ""
        description = try? c.decodeIfPresent(String.self, forKey: .description)
        startTime = try c.decode(String.self, forKey: .startTime)
        endTime = try c.decode(String.self, forKey: .endTime)
        allDay = (try? c.decodeIfPresent(Bool.self, forKey: .allDay)) ?? false
        location = try? c.decodeIfPresent(String.self, forKey: .location)
        meetingLink = try? c.decodeIfPresent(String.self, forKey: .meetingLink)
        sourceAccountId = try? c.decodeIfPresent(String.self, forKey: .sourceAccountId)
        calendarRef = try? c.decodeIfPresent(CalendarRefWire.self, forKey: .calendarRef)
        timeZone = try? c.decodeIfPresent(String.self, forKey: .timeZone)
        attendees = (try? c.decodeIfPresent([CalendarAttendeeWire].self, forKey: .attendees)) ?? []
        readOnly = (try? c.decodeIfPresent(Bool.self, forKey: .readOnly)) ?? false
        sourceLabel = try? c.decodeIfPresent(String.self, forKey: .sourceLabel)
    }

    private enum CodingKeys: String, CodingKey {
        case id, title, description, startTime, endTime, allDay, location, meetingLink
        case sourceAccountId, calendarRef, timeZone, attendees, readOnly, sourceLabel
    }
}

/// `GET /api/calendar?start&end` for the redesign's rows.
struct CalendarEventsV2Response: Decodable, Sendable {
    let events: [CalendarEventV2Wire]
}

/// `POST /api/calendar` / `PATCH /api/calendar/:id` with the CALENDAR_V2
/// fields. `sendInvites` is always sent explicitly, so a request with
/// attendees never falls back to the older "attendees are invited" meaning:
/// invitations leave only when the user turned them on and confirmed.
struct CalendarEventWriteV2Body: Encodable, Sendable, Equatable {
    let title: String
    let startTime: String
    let endTime: String
    let allDay: Bool
    let location: String
    let description: String
    let calendarRef: CalendarRefWire
    let timeZone: String
    let attendees: [CalendarAttendeeWire]
    let sendInvites: Bool
    let sourceEmailId: String?
    /// A chat card's id (new events only): the API saves the card once.
    var draftId: String? = nil
    /// The card's reminder, minutes before the start (new events only).
    var reminderMinutes: Int? = nil

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(title, forKey: .title)
        try c.encode(startTime, forKey: .startTime)
        try c.encode(endTime, forKey: .endTime)
        try c.encode(allDay, forKey: .allDay)
        try c.encode(location, forKey: .location)
        try c.encode(description, forKey: .description)
        try c.encode(calendarRef, forKey: .calendarRef)
        try c.encode(timeZone, forKey: .timeZone)
        try c.encode(attendees, forKey: .attendees)
        try c.encode(sendInvites, forKey: .sendInvites)
        try c.encodeIfPresent(sourceEmailId, forKey: .sourceEmailId)
        try c.encodeIfPresent(draftId, forKey: .draftId)
        try c.encodeIfPresent(reminderMinutes, forKey: .reminderMinutes)
    }

    private enum CodingKeys: String, CodingKey {
        case title, startTime, endTime, allDay, location, description, calendarRef, timeZone
        case attendees, sendInvites, sourceEmailId, draftId, reminderMinutes
    }
}

/// The receipt of an invitation send (`send_invites` on the deterministic floor).
struct InviteReceiptWire: Decodable, Sendable, Equatable {
    let id: String
    let payloadHash: String
    let approvedAt: String
}

/// What a CALENDAR_V2 write answers: the event plus where it went and
/// whether invitations left (with their receipt).
struct CalendarWriteV2Response: Decodable, Sendable {
    let id: String
    let calendarFallback: Bool
    let invitesSent: Bool
    let inviteReceipt: InviteReceiptWire?

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decodeIfPresent(String.self, forKey: .id)) ?? ""
        calendarFallback = (try? c.decodeIfPresent(Bool.self, forKey: .calendarFallback)) ?? false
        invitesSent = (try? c.decodeIfPresent(Bool.self, forKey: .invitesSent)) ?? false
        inviteReceipt = try? c.decodeIfPresent(InviteReceiptWire.self, forKey: .inviteReceipt)
    }

    private enum CodingKeys: String, CodingKey { case id, calendarFallback, invitesSent, inviteReceipt }
}

/// One event of `GET /api/calendar/next` (Up next).
struct NextEventWire: Decodable, Sendable, Hashable, Identifiable {
    let id: String
    let title: String
    let startTime: String
    let endTime: String
    let location: String?
    /// A join link the server checked (https, known meeting host); nil otherwise.
    let joinUrl: String?
    let joinProvider: String?
    let inProgress: Bool
    let sourceAccountId: String?

    init(
        id: String, title: String, startTime: String, endTime: String, location: String? = nil,
        joinUrl: String? = nil, joinProvider: String? = nil, inProgress: Bool = false,
        sourceAccountId: String? = nil
    ) {
        self.id = id
        self.title = title
        self.startTime = startTime
        self.endTime = endTime
        self.location = location
        self.joinUrl = joinUrl
        self.joinProvider = joinProvider
        self.inProgress = inProgress
        self.sourceAccountId = sourceAccountId
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = (try? c.decodeIfPresent(String.self, forKey: .title)) ?? ""
        startTime = try c.decode(String.self, forKey: .startTime)
        endTime = try c.decode(String.self, forKey: .endTime)
        location = try? c.decodeIfPresent(String.self, forKey: .location)
        joinUrl = try? c.decodeIfPresent(String.self, forKey: .joinUrl)
        joinProvider = try? c.decodeIfPresent(String.self, forKey: .joinProvider)
        inProgress = (try? c.decodeIfPresent(Bool.self, forKey: .inProgress)) ?? false
        sourceAccountId = try? c.decodeIfPresent(String.self, forKey: .sourceAccountId)
    }

    private enum CodingKeys: String, CodingKey {
        case id, title, startTime, endTime, location, joinUrl, joinProvider, inProgress, sourceAccountId
    }
}

/// `GET /api/calendar/next`.
struct NextEventResponse: Decodable, Sendable {
    let now: String
    let timeZone: String
    let events: [NextEventWire]
}

/// Working hours a suggested slot must sit inside.
struct WorkingHoursWire: Encodable, Sendable, Equatable {
    let start: String
    let end: String
    let days: [Int]
}

/// `POST /api/calendar/suggest-slots` body.
struct SuggestSlotsRequestWire: Encodable, Sendable, Equatable {
    struct Range: Encodable, Sendable, Equatable {
        let start: String
        let end: String
    }

    let emails: [String]
    let durationMin: Int
    let range: Range
    let workingHours: WorkingHoursWire
    let tzs: [String]
}

/// One slot's wall-clock reading in one zone.
struct SlotLocalTimeWire: Decodable, Sendable, Hashable {
    let timeZone: String
    let date: String
    let start: String
    let end: String
}

struct SuggestedSlotWire: Decodable, Sendable, Hashable, Identifiable {
    let start: String
    let end: String
    let local: [SlotLocalTimeWire]

    var id: String { start + "|" + end }

    init(start: String, end: String, local: [SlotLocalTimeWire] = []) {
        self.start = start
        self.end = end
        self.local = local
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        start = try c.decode(String.self, forKey: .start)
        end = try c.decode(String.self, forKey: .end)
        local = (try? c.decodeIfPresent([SlotLocalTimeWire].self, forKey: .local)) ?? []
    }

    private enum CodingKeys: String, CodingKey { case start, end, local }
}

/// `POST /api/calendar/suggest-slots` answer.
struct SuggestSlotsResponseWire: Decodable, Sendable {
    let slots: [SuggestedSlotWire]
    let durationMin: Int
    let unknownMembers: [String]

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        slots = (try? c.decodeIfPresent([SuggestedSlotWire].self, forKey: .slots)) ?? []
        durationMin = (try? c.decodeIfPresent(Int.self, forKey: .durationMin)) ?? 30
        unknownMembers = (try? c.decodeIfPresent([String].self, forKey: .unknownMembers)) ?? []
    }

    private enum CodingKeys: String, CodingKey { case slots, durationMin, unknownMembers }
}
