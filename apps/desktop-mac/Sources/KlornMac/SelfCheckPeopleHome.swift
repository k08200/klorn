import Foundation

// Self-check for the People home's rules: the made-up cases of the web's
// packages/api/src/__tests__/web-people-home.test.ts, one for one.

func peopleHomeSelfChecks() -> [(String, Bool)] {
    print("People home (who waits, order, words):")
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    typealias R = PeopleHomeRules

    // 12:00 in Seoul.
    let clock = PeopleClock(now: MailDueRules.date("2026-12-23T03:00:00Z")!, zone: TimeZone(identifier: "Asia/Seoul")!)
    func item(
        _ id: String = "x", kind: NeedsYouItem.Kind = .pushMail, from: String? = "A <a@x.com>",
        action: NeedsYouItem.Action = .reply, title: String = "T", at: String = "2026-12-23T00:00:00Z",
        overdue: Bool = false, tier: Tier? = nil, quoteOwed: Bool = false
    ) -> NeedsYouItem {
        var row = NeedsYouItem(
            id: id, kind: kind, sourceId: id, title: title, why: "W", primaryAction: action, at: at, overdue: overdue)
        row.from = from
        row.tier = tier
        row.quoteOwed = quoteOwed
        return row
    }
    func due(_ id: String) -> DueSoonRow {
        DueSoonRow(emailId: id, dueAt: "2026-12-23T09:00:00Z", dueBucket: "today")
    }
    func say(_ people: [PersonWaiting], _ language: String = "en", others: Int = 0, loading: Bool = false,
             incomplete: Bool = false) -> PeopleHeadline {
        R.headline(people: people, others: others, loading: loading, failed: false, incomplete: incomplete,
                   clock: clock, language: language)
    }

    let quoted = R.mailbox("\"Kim, Ha\" <Ha@X.com>")
    let bare = R.mailbox("a@x.com")
    check("reads a mailbox header", quoted.name == "Kim, Ha" && quoted.address == "ha@x.com"
        && bare.name == "a@x.com" && bare.address == "a@x.com")
    check("splits a To header outside quotes",
          R.recipients("\"Kim, Ha\" <ha@x.com>, b@x.com,") == ["\"Kim, Ha\" <ha@x.com>", "b@x.com"])

    let quote = item("q", kind: .replyDeadline, quoteOwed: true)
    let push = item("p")
    func ids(_ left: [String: Double], _ readAt: Double) -> [String] {
        R.stillWaiting([quote, push], hidden: ["q", "p"], left: left.mapValues { Date(timeIntervalSince1970: $0) },
                       readAt: Date(timeIntervalSince1970: readAt)).map(\.sourceId)
    }
    check("a quote request comes back after an answer that was not the quote; other mail does not",
          ids([:], 100).isEmpty && ids(["q": 50], 40).isEmpty && ids(["q": 50, "p": 50], 100) == ["q"])

    let people = R.peopleWaiting(
        [item("1"), item("2", from: "B <b@x.com>"), item("3", from: "a@X.com"), item("4", from: "C <c@x.com>"),
         item("5", kind: .approval, from: nil)],
        due: [due("4")], clock: clock)
    check("one face per person; today's deadline first, the rest in the server's order",
          people.map(\.name) == ["C", "A", "B"] && people[1].mails.map(\.emailId) == ["1", "3"])
    check("the next person comes round, and is nobody when nobody is left",
          R.nextWaiting(people, after: "me:b@x.com")?.name == "C"
              && R.nextWaiting(Array(people.prefix(1)), after: "me:c@x.com") == nil)

    let queue = R.peopleWaiting(
        [item("1"), item("2", kind: .queueMail, from: "Q <q@x.com>", tier: .queue)], due: [due("2")], clock: clock)
    let notice = R.peopleWaiting([item(kind: .queueMail, action: .open)], due: [], clock: clock)
    check("a QUEUE mail gets a face below the urgent ones, whatever its date",
          queue.map(\.name) == ["A", "Q"] && queue[1].mails[0].tier == .queue
              && queue[1].mails[0].dueAt == "2026-12-23T09:00:00Z" && !queue[1].mails[0].notice)
    check("a system's notice asks for a deed, not for an answer",
          notice[0].mails[0].notice && say([queue[0], notice[0]]).key == "peopleHome.headline.turn"
              && say([queue[0]]).key == "peopleHome.headline.waiting.one")
    let needs = R.otherNeeds([item(kind: .approval), item(kind: .account), item()])
    check("counts what is not a person", needs.approvals == 1 && needs.accounts == 1)

    func sent(_ id: String, _ to: String) -> WaitingOnItem {
        WaitingOnItem(gmailId: id, threadId: id, to: to, subject: "S", sentAt: "", daysWaiting: 3, inbox: "primary")
    }
    let awaited = R.peopleAwaited([sent("1", "A <a@x.com>"), sent("2", "a@x.com"), sent("3", "")])
    check("groups the people the user waits for; a group mail sits on its first recipient",
          awaited.count == 1 && awaited[0].sent.count == 2
              && R.peopleAwaited([sent("1", "a@x.com, Lee <b@x.com>")]).map(\.address) == ["a@x.com"])

    let both = R.peopleWaiting([item("1"), item("2")], due: [], clock: clock)[0]
    let other = R.peopleWaiting([item("3")], due: [], clock: clock)[0]
    check("keeps the mail being answered when the lists drop or reorder it",
          R.withHeld(nil, person: both, emailId: "2").mails.map(\.emailId) == ["2"]
              && R.withHeld(both, person: both, emailId: "2") == both
              && R.withHeld(other, person: both, emailId: "2").mails.map(\.emailId) == ["3", "2"])

    func when(due: String? = nil, known: Bool? = nil, came: String? = nil, _ locale: String = "en_US") -> TimeWords? {
        R.when(dueAt: due, dueTimeKnown: known, overdue: false, receivedAt: came,
               locale: Locale(identifier: locale), clock: clock)
    }
    check("reads dates in the user's zone",
          when(due: "2026-12-23T09:00:00Z")?.key == "peopleHome.when.dueToday"
              && when(due: "2026-12-23T09:00:00Z")?.urgent == true
              && when(due: "2026-12-23T14:59:59Z")?.key == "peopleHome.when.dueTodayOnly"
              && when(due: "2026-12-23T09:00:00Z", known: false)?.key == "peopleHome.when.dueTodayOnly"
              && when(due: "2026-12-23T16:00:00Z")?.key == "peopleHome.when.dueTomorrow"
              && when(due: "2026-12-22T09:00:00Z")?.key == "peopleHome.when.overdue"
              && when(came: "2026-12-22T14:00:00Z")?.key == "peopleHome.when.yesterday"
              && when(came: "nope") == nil && when() == nil)
    let hour = [when(due: "2026-12-23T09:00:00Z", "ko")?.value, when(due: "2026-12-23T09:30:00Z", "ko")?.value]
    if hour != ["오후 6시", "오후 6:30"] { print("      said: \(hour)") }
    check("says the hour as the web does, minutes only when there are any", hour == ["오후 6시", "오후 6:30"])
    check("never claims nobody waits when it does not know",
          say([]).key == "peopleHome.headline.none" && say([], incomplete: true).key == "peopleHome.headline.unknown"
              && say([], loading: true).key == "peopleHome.headline.loading"
              && say([], others: 2) == PeopleHeadline(key: "peopleHome.headline.check", count: 2)
              && say(R.peopleWaiting([item("1", overdue: true)], due: [], clock: clock)).key
                  == "peopleHome.headline.due.one")

    let topics: [(String, String?)] = [
        ("계약서 수정안 확인 부탁드립니다", "계약서 수정안"), ("Re: 계약서 수정본, 오늘 확인 가능할까요?", "계약서 수정본"),
        ("면접 가능 시간 회신 요청", "면접 가능 시간"), ("[외부] 명함 견적 문의드립니다", "명함 견적"),
        ("견적서 요청드립니다", "견적서"), ("사진을 보내드립니다", "사진"), ("커피챗 제안드립니다", "커피챗"),
        ("Contract: 30 or 45 days?", "Contract"), ("Fwd: Question about pricing", "Pricing"),
        ("Budget numbers for Q1", "Budget numbers"), ("안녕하세요", nil), ("확인 부탁드립니다", nil),
        ("지급일이 45일로 바뀌었어요", nil), ("이번 주 금요일까지 자료 보내주세요", nil),
        ("Can we move Thursday's review?", nil), ("Invoice #1234", nil), ("合同修改请确认", nil), ("", nil),
    ]
    let wrong = topics.filter { PeopleTopic.subject($0.0) != $0.1 }
    if !wrong.isEmpty { print("      topics: \(wrong.map { "\($0.0) → \(PeopleTopic.subject($0.0) ?? "nil")" })") }
    check("keeps the matter of a subject, or says nothing", wrong.isEmpty)

    let contract = "계약서 수정안 확인 부탁드립니다"
    func row(_ id: String, _ title: String, overdue: Bool = false) -> NeedsYouItem {
        item(id, kind: .replyDeadline, from: "\(id) <\(id)@mail.example>", title: title,
             at: overdue ? "2026-12-22T09:00:00Z" : "2026-12-23T09:00:00Z", overdue: overdue)
    }
    func said(_ rows: [NeedsYouItem], _ language: String) -> PeopleHeadline {
        say(R.peopleWaiting(rows, due: [], clock: clock), language)
    }
    check("the matter leads the headline only for one mail due today, in the user's language",
          said([row("a", contract)], "ko")
              == PeopleHeadline(key: "peopleHome.headline.due.topic", count: 1, topic: "계약서")
              && said([row("a", contract)], "en").key == "peopleHome.headline.due.one"
              && said([row("a", contract, overdue: true)], "ko").key == "peopleHome.headline.due.one"
              && said([row("a", "확인 부탁드립니다")], "ko").key == "peopleHome.headline.due.one"
              && said([row("a", contract), row("b", "명함 견적")], "ko").key == "peopleHome.headline.due.many")

    let json = """
        {"id":"pushMail:e1","kind":"queueMail","sourceId":"e1","title":"T","why":"W","primaryAction":"open",
         "from":"A <a@x.com>","tier":"QUEUE","quoteStatus":"awaitingQuote","dueTimeKnown":false,
         "offeredTimes":["2026-12-24T01:00:00Z"],"overdue":false}
        """
    let wire = try? JSONDecoder().decode(NeedsYouItem.self, from: Data(json.utf8))
    let old = try? JSONDecoder().decode(
        NeedsYouItem.self, from: Data("{\"id\":\"1\",\"kind\":\"pushMail\",\"tier\":\"NEW\"}".utf8))
    check("decodes the sender, the lane and the quote; an older server and an unknown lane stay readable",
          wire?.kind == .queueMail && wire?.from == "A <a@x.com>" && wire?.tier == .queue && wire?.quoteOwed == true
              && wire?.dueTimeKnown == false && wire?.offeredTimes.count == 1
              && old != nil && old?.from == nil && old?.tier == nil && old?.quoteOwed == false)
    return results
}
