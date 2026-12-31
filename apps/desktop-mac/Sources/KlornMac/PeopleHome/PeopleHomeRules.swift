import Foundation

// The People home on the Mac: who waits for the user, who the user waits for.
// The twin of the web's lib/people-home.ts, pinned by the same made-up cases
// (SelfCheckPeopleHome.swift). It arranges what the server ranked
// (GET /api/today/needs-you) and never recounts it.

/// One row of GET /api/commitments/due-soon, as far as the strip needs it.
struct DueSoonRow: Decodable, Equatable, Sendable {
    let emailId: String?
    let dueAt: String
    let dueBucket: String
    /// false: the mail does not give the hour, so only the day is said.
    var dueTimeKnown: Bool?
}

/// A mail that waits for the user, on its sender's face.
struct WaitingMail: Equatable, Sendable {
    let emailId: String
    let title: String
    let why: String
    let kind: NeedsYouItem.Kind
    let tier: Tier?
    /// nil = the primary account; every call threads it on.
    let inboxAccountId: String?
    let inboxLabel: String?
    /// ISO arrival. A reply deadline carries only its due time.
    let receivedAt: String?
    let dueAt: String?
    let dueTimeKnown: Bool?
    let overdue: Bool
    /// A system's notice: something to do elsewhere, nobody to answer.
    let notice: Bool
    /// Start times the mail offers for a meeting (ISO).
    let offeredTimes: [String]
    /// Answered already, and the quote they asked for has not gone out.
    let quoteOwed: Bool
}

struct PersonWaiting: Equatable, Sendable, Identifiable {
    /// Stable while the person stays in the strip; never logged (it is an address).
    let key: String
    let name: String
    let address: String
    /// Best-ranked first; at least one.
    var mails: [WaitingMail]
    var id: String { key }
}

struct PersonAwaited: Equatable, Sendable, Identifiable {
    let key: String
    let name: String
    let address: String
    /// Longest wait first; at least one.
    var sent: [WaitingOnItem]
    var id: String { key }
}

struct PeopleClock: Sendable {
    let now: Date
    let zone: TimeZone
}

/// Words by their key in the string tables, so the rule stays testable in any language.
struct TimeWords: Equatable, Sendable {
    let key: String
    var value: String?
    /// Red is for today's deadline and what is past it, nothing else.
    let urgent: Bool
}

struct PeopleHeadline: Equatable, Sendable {
    let key: String
    let count: Int
    var topic: String?
}

enum PeopleHomeRules {
    // MARK: Addresses

    private static func trimmed(_ text: some StringProtocol) -> String {
        text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// "Seo Yeon <a@b.c>" → name and address. A bare address is its own name.
    static func mailbox(_ value: String) -> (name: String, address: String) {
        let text = trimmed(value)
        guard let open = text.lastIndex(of: "<"), let close = text[open...].firstIndex(of: ">") else {
            return (text, text.lowercased())
        }
        let address = trimmed(text[text.index(after: open)..<close]).lowercased()
        var name = Substring(trimmed(text[..<open]))
        if name.hasPrefix("\"") { name = name.dropFirst() }
        if name.hasSuffix("\"") { name = name.dropLast() }
        let plain = trimmed(name)
        return (plain.isEmpty ? address : plain, address)
    }

    /// The entries of a To header, split on commas outside quotes and angle brackets.
    static func recipients(_ value: String) -> [String] {
        var parts = [""]
        var quoted = false
        var angle = false
        for ch in value {
            if ch == "\"" { quoted.toggle() }
            if !quoted, ch == "<" { angle = true }
            if !quoted, ch == ">" { angle = false }
            if ch == ",", !quoted, !angle { parts.append("") } else { parts[parts.count - 1].append(ch) }
        }
        return parts.map { trimmed($0) }.filter { !$0.isEmpty }
    }

    // MARK: Who

    private static func isMail(_ kind: NeedsYouItem.Kind) -> Bool {
        switch kind {
        case .replyDeadline, .pushMail, .meeting, .queueMail: true
        case .approval, .account, .unknown: false
        }
    }

    /// The people waiting for the user, one face each, in the server's order; a person
    /// whose deadline is today or past comes first, soonest first.
    static func peopleWaiting(
        _ items: [NeedsYouItem], due: [DueSoonRow], clock: PeopleClock
    ) -> [PersonWaiting] {
        let dueByMail = Dictionary(
            due.compactMap { row in row.emailId.map { ($0, row) } }, uniquingKeysWith: { _, last in last })
        var people: [PersonWaiting] = []
        for item in items {
            guard isMail(item.kind), let from = item.from, !trimmed(from).isEmpty else { continue }
            let (name, address) = mailbox(from)
            let known = dueByMail[item.sourceId]
            let deadline = item.kind == .replyDeadline
            let mail = WaitingMail(
                emailId: item.sourceId, title: item.title, why: item.why, kind: item.kind,
                tier: item.tier, inboxAccountId: item.inboxAccountId, inboxLabel: item.inboxLabel,
                receivedAt: deadline ? nil : item.at,
                dueAt: (deadline ? item.at : nil) ?? known?.dueAt,
                dueTimeKnown: deadline ? item.dueTimeKnown : known?.dueTimeKnown,
                overdue: item.overdue || known?.dueBucket == "overdue",
                notice: item.kind == .queueMail && item.primaryAction == .open,
                offeredTimes: item.offeredTimes, quoteOwed: item.quoteOwed)
            if let at = people.firstIndex(where: { $0.address == address }) {
                people[at].mails.append(mail)
            } else {
                people.append(PersonWaiting(key: "me:\(address)", name: name, address: address, mails: [mail]))
            }
        }
        func urgency(_ person: PersonWaiting) -> Date {
            // A QUEUE mail keeps its place below the urgent ones; its date still shows.
            person.mails.filter { $0.kind != .queueMail && isDueNow($0, clock: clock) }
                .compactMap { MailDueRules.date($0.dueAt) }.min() ?? .distantFuture
        }
        // Everyone without a deadline today keeps the server's order (sort is not promised stable).
        return people.enumerated().map { (order: $0.offset, at: urgency($0.element), person: $0.element) }
            .sorted { $0.at == $1.at ? $0.order < $1.order : $0.at < $1.at }.map(\.person)
    }

    /// What still waits, of the rows the server lists. A mail answered or put off here is
    /// hidden before the server's list says so. A quote request returns when a list read
    /// after the answer left says that the quote is still owed.
    static func stillWaiting(
        _ items: [NeedsYouItem], hidden: Set<String>, left: [String: Date], readAt: Date
    ) -> [NeedsYouItem] {
        items.filter { item in
            guard hidden.contains(item.sourceId) else { return true }
            guard item.quoteOwed, let went = left[item.sourceId] else { return false }
            return readAt > went
        }
    }

    /// The people the user waits for, in the order given (longest wait first).
    static func peopleAwaited(_ items: [WaitingOnItem]) -> [PersonAwaited] {
        var people: [PersonAwaited] = []
        for item in items {
            // A group mail sits on its first recipient; the sheet says how many there were.
            let (name, address) = mailbox(recipients(item.to).first ?? "")
            if address.isEmpty { continue }
            if let at = people.firstIndex(where: { $0.address == address }) {
                people[at].sent.append(item)
            } else {
                people.append(PersonAwaited(key: "them:\(address)", name: name, address: address, sent: [item]))
            }
        }
        return people
    }

    /// The part of the one number that is not a person.
    static func otherNeeds(_ items: [NeedsYouItem]) -> (approvals: Int, accounts: Int) {
        (items.filter { $0.kind == .approval }.count, items.filter { $0.kind == .account }.count)
    }

    /// Due soon, but not already on a waiting face.
    static func looseDeadlines(_ due: [DueSoonRow], people: [PersonWaiting]) -> [DueSoonRow] {
        let shown = Set(people.flatMap(\.mails).map(\.emailId))
        return due.filter { row in row.emailId.map { !shown.contains($0) } ?? true }
    }

    /// Who comes after `key` among those waiting; nil when nobody is left.
    static func nextWaiting(_ people: [PersonWaiting], after key: String?) -> PersonWaiting? {
        guard let at = people.firstIndex(where: { $0.key == key }) else { return people.first }
        return people[(at + 1)...].first ?? people[..<at].first
    }

    /// The person as the list has them now, with the mail being answered put back if it left.
    static func withHeld(_ live: PersonWaiting?, person: PersonWaiting, emailId: String) -> PersonWaiting {
        var now = live ?? person
        guard let mail = person.mails.first(where: { $0.emailId == emailId }) else { return now }
        if let live, live.mails.contains(where: { $0.emailId == emailId }) { return live }
        now.mails = (live?.mails ?? []) + [mail]
        return now
    }

    // MARK: Words

    /// Whole calendar days from today to `at` in the zone (negative = past).
    static func daysFromToday(_ at: Date, clock: PeopleClock) -> Int {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = clock.zone
        return calendar.dateComponents(
            [.day], from: calendar.startOfDay(for: clock.now), to: calendar.startOfDay(for: at)).day ?? 0
    }

    static func isDueNow(_ mail: WaitingMail, clock: PeopleClock) -> Bool {
        if mail.overdue { return true }
        guard let due = MailDueRules.date(mail.dueAt) else { return false }
        return daysFromToday(due, clock: clock) <= 0
    }

    private static func words(_ at: Date, _ template: String, locale: Locale, zone: TimeZone) -> String {
        let f = DateFormatter()
        f.locale = locale
        f.timeZone = zone
        f.setLocalizedDateFormatFromTemplate(template)
        return f.string(from: at)
    }

    private static func hourAndMinute(_ at: Date, zone: TimeZone) -> (Int, Int) {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let parts = calendar.dateComponents([.hour, .minute], from: at)
        return (parts.hour ?? 0, parts.minute ?? 0)
    }

    /// "6 PM" / "오후 6시" on the hour, minutes only when there are any.
    static func time(_ at: Date, locale: Locale, zone: TimeZone) -> String {
        words(at, hourAndMinute(at, zone: zone).1 == 0 ? "j" : "jmm", locale: locale, zone: zone)
    }

    /// The line under a face: the deadline when there is one, else when it came.
    static func when(
        dueAt: String?, dueTimeKnown: Bool?, overdue: Bool, receivedAt: String?,
        locale: Locale, clock: PeopleClock
    ) -> TimeWords? {
        if overdue { return TimeWords(key: "peopleHome.when.overdue", urgent: true) }
        func day(_ at: Date) -> String { words(at, "MMMd", locale: locale, zone: clock.zone) }
        if let due = MailDueRules.date(dueAt) {
            let days = daysFromToday(due, clock: clock)
            if days < 0 { return TimeWords(key: "peopleHome.when.overdue", urgent: true) }
            // A deadline given as a day only is stored as its last minute.
            let endOfDay = hourAndMinute(due, zone: clock.zone) == (23, 59)
            if days == 0, dueTimeKnown == false || endOfDay {
                return TimeWords(key: "peopleHome.when.dueTodayOnly", urgent: true)
            }
            if days == 0 {
                return TimeWords(
                    key: "peopleHome.when.dueToday", value: time(due, locale: locale, zone: clock.zone),
                    urgent: true)
            }
            if days == 1 { return TimeWords(key: "peopleHome.when.dueTomorrow", urgent: false) }
            return TimeWords(key: "peopleHome.when.dueOn", value: day(due), urgent: false)
        }
        guard let came = MailDueRules.date(receivedAt) else { return nil }
        let days = daysFromToday(came, clock: clock)
        if days >= 0 {
            return TimeWords(
                key: "peopleHome.when.today", value: time(came, locale: locale, zone: clock.zone),
                urgent: false)
        }
        if days == -1 { return TimeWords(key: "peopleHome.when.yesterday", urgent: false) }
        return TimeWords(key: "peopleHome.when.on", value: day(came), urgent: false)
    }

    /// The two-line headline: today's deadlines, else who waits, else nothing. A zero is
    /// said only when every source was read.
    static func headline(
        people: [PersonWaiting], others: Int, loading: Bool, failed: Bool, incomplete: Bool,
        clock: PeopleClock, language: String
    ) -> PeopleHeadline {
        let mails = people.flatMap(\.mails)
        let due = mails.filter { isDueNow($0, clock: clock) }
        // One mail due today, and its subject names the matter: say it instead of "1".
        if due.count == 1, let only = due.first, !only.overdue, let at = MailDueRules.date(only.dueAt),
           daysFromToday(at, clock: clock) == 0,
           let topic = PeopleTopic.headline(only.title, language: language) {
            return PeopleHeadline(key: "peopleHome.headline.due.topic", count: 1, topic: topic)
        }
        if !due.isEmpty {
            return PeopleHeadline(
                key: "peopleHome.headline.due.\(due.count == 1 ? "one" : "many")", count: due.count)
        }
        if !people.isEmpty {
            // Somebody there waits for no answer: a system's notice asks for a deed.
            if mails.contains(where: \.notice) {
                return PeopleHeadline(key: "peopleHome.headline.turn", count: people.count)
            }
            return PeopleHeadline(
                key: "peopleHome.headline.waiting.\(people.count == 1 ? "one" : "many")", count: people.count)
        }
        if loading { return PeopleHeadline(key: "peopleHome.headline.loading", count: 0) }
        if failed || incomplete { return PeopleHeadline(key: "peopleHome.headline.unknown", count: 0) }
        if others > 0 { return PeopleHeadline(key: "peopleHome.headline.check", count: others) }
        return PeopleHeadline(key: "peopleHome.headline.none", count: 0)
    }
}
