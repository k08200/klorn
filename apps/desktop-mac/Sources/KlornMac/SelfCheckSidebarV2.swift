import Foundation

// Self-check for sidebar v2 under the native chrome (shell-ia.md §5.1, the
// "사이드바 v2" block, 2026-12-21): the lanes without SILENT, the agenda and
// its Join window, the account cap, the member order and initials, the
// profile line, the /me and /api/orgs decoding, and source pins. Pure rules
// and source scans; nothing opens a window or reaches the network.

@MainActor
func sidebarV2SelfChecks(sourceDir: URL) -> [(String, Bool)] {
    print("Sidebar v2 (lanes, agenda, Me / Team, profile):")
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    let files = swiftSources(under: sourceDir)
    func text(_ name: String) -> String {
        files.first { $0.lastPathComponent == name }
            .flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""
    }

    sidebarV2LaneChecks(check)
    sidebarV2AgendaChecks(check)
    sidebarV2AccountChecks(check)
    sidebarV2TeamChecks(check)
    sidebarV2ProfileChecks(check)
    sidebarV2DecodeChecks(check)
    sidebarV2StringChecks(check, sourceDir: sourceDir)
    sidebarV2SourcePins(check, text: text)
    return results
}

// MARK: lanes and scope

@MainActor
private func sidebarV2LaneChecks(_ check: (String, Bool) -> Void) {
    let R = SidebarRules.self
    check("lanes: Push · Meeting · Queue · Info, never SILENT, never a sixth lane",
          R.lanes == [.push, .meeting, .queue, .info] && !R.lanes.contains(.silent))
    check("lanes: unknown counts draw no section (never a fake zero)", R.laneRows(nil) == nil)
    let summary = try? JSONDecoder().decode(FirewallSummary.self, from: Data(
        #"{"PUSH":4,"MEETING":2,"QUEUE":18,"INFO":40,"SILENT":99,"total":163}"#.utf8))
    let rows = R.laneRows(summary) ?? []
    check("lanes: each row's total is Mail's own lane count",
          rows.map(\.tier) == R.lanes && rows.map(\.total) == [4, 2, 18, 40])
    check("lanes: the bar splits the four listed lanes only (SILENT's 99 left out)",
          abs(rows.reduce(0) { $0 + $1.share } - 1) < 0.0001 && abs((rows.last?.share ?? 0) - 40.0 / 64) < 0.0001)
    let empty = try? JSONDecoder().decode(FirewallSummary.self, from: Data(
        #"{"PUSH":0,"QUEUE":0,"SILENT":3,"total":3}"#.utf8))
    check("lanes: an empty inbox lists zeros with an empty bar (v1 server without MEETING/INFO too)",
          (R.laneRows(empty) ?? []).allSatisfy { $0.total == 0 && $0.share == 0 }
              && R.laneRows(empty)?.count == 4)
    check("scope: Team only with an organization; a stored Team waits for it",
          R.effectiveScope(stored: "team", hasTeam: true) == .team
              && R.effectiveScope(stored: "team", hasTeam: false) == .me
              && R.effectiveScope(stored: nil, hasTeam: true) == .me
              && R.effectiveScope(stored: "x", hasTeam: true) == .me
              && R.scopeKey == "klorn.sidebar.scope")
}

// MARK: agenda

@MainActor
private func sidebarV2Event(
    _ id: String, _ start: String, _ end: String, link: String? = nil, allDay: Bool = false
) -> String {
    let linkJSON = link.map { "\"\($0)\"" } ?? "null"
    return #"{"id":"\#(id)","title":"\#(id) title","startTime":"\#(start)","endTime":"\#(end)","#
        + #""location":null,"meetingLink":\#(linkJSON),"allDay":\#(allDay)}"#
}

@MainActor
private func sidebarV2Today(total: Int, current: String?, upcoming: [String]) -> TodaySummary? {
    let json = #"{"total":\#(total),"current":\#(current ?? "null"),"upcoming":[\#(upcoming.joined(separator: ","))],"#
        + #""nextEvent":null}"#
    return try? JSONDecoder().decode(TodaySummary.self, from: Data(json.utf8))
}

@MainActor
private func sidebarV2AgendaChecks(_ check: (String, Bool) -> Void) {
    let R = SidebarRules.self
    let now = ISO8601DateFormatter().date(from: "2026-12-21T09:00:00Z") ?? Date()
    let at = { (offset: TimeInterval) in now.addingTimeInterval(offset) }
    check("join: offered while running and from 10 minutes before, never after the end",
          R.joinable(start: at(-600), end: at(600), now: now)
              && R.joinable(start: at(600), end: at(1800), now: now)
              && !R.joinable(start: at(601), end: at(1800), now: now)
              && !R.joinable(start: at(-1800), end: now, now: now)
              && R.joinWindowMinutes == 10)
    let day = sidebarV2Today(
        total: 8,
        current: sidebarV2Event("c1", "2026-12-21T08:45:00Z", "2026-12-21T09:15:00Z", link: "https://meet.google.com/abc"),
        upcoming: [
            sidebarV2Event("a1", "2026-12-21T00:00:00Z", "2026-12-22T00:00:00Z", allDay: true),
            sidebarV2Event("u2", "2026-12-21T09:20:00Z", "2026-12-21T10:20:00Z", link: "https://zoom.us/j/2"),
            sidebarV2Event("u1", "2026-12-21T09:05:00.000Z", "2026-12-21T09:35:00.000Z", link: "https://zoom.us/j/1"),
            sidebarV2Event("u3", "2026-12-21T11:00:00Z", "2026-12-21T11:30:00Z", link: "http://zoom.us/j/3"),
            sidebarV2Event("u4", "2026-12-21T13:00:00Z", "2026-12-21T13:45:00Z"),
        ])
    let agenda = R.agenda(day, now: now)
    let rows = agenda?.rows ?? []
    check("agenda: the fixture decodes", day != nil)
    check("agenda: at most three timed rows, soonest first; the rest are counted",
          rows.map(\.id) == ["c1", "u1", "u2"] && agenda?.more == 2 && agenda?.allDay == 1
              && agenda?.doneForToday == false && R.agendaMax == 3)
    check("agenda: the running meeting reads Now, the others their start",
          rows.first?.isNow == true && rows.dropFirst().allSatisfy { !$0.isNow })
    check("agenda: Join only for a safe link running or within 10 minutes",
          rows[safe: 0]?.joinURL?.absoluteString == "https://meet.google.com/abc"
              && rows[safe: 1]?.joinURL?.absoluteString == "https://zoom.us/j/1"
              && rows[safe: 2]?.joinURL == nil && rows[safe: 2]?.provider == L("meeting.provider.zoom"))
    let insecure = R.agenda(
        sidebarV2Today(total: 1, current: nil, upcoming: [
            sidebarV2Event("x", "2026-12-21T09:05:00Z", "2026-12-21T09:30:00Z", link: "http://zoom.us/j/3"),
        ]), now: now)?.rows.first
    check("agenda: an http link is neither joinable nor named",
          insecure != nil && insecure?.joinURL == nil && insecure?.provider == nil)
    check("agenda: length · service on the second line",
          rows[safe: 2].map(R.agendaDetail) == L("sidebar.v2.agenda.hours", 1) + " · " + L("meeting.provider.zoom")
              && R.durationText(minutes: 30) == L("sidebar.v2.agenda.minutes", 30)
              && R.durationText(minutes: 90) == L("sidebar.v2.agenda.hoursMinutes", 1, 30)
              && R.durationText(minutes: 0) == nil)
    check("agenda: the footer joins more and all-day",
          agenda.flatMap(R.agendaFooter)
              == L("sidebar.v2.agenda.more", 2) + " · " + L("sidebar.v2.agenda.allDay", 1))
    let done = R.agenda(sidebarV2Today(total: 3, current: nil, upcoming: []), now: now)
    let none = R.agenda(sidebarV2Today(total: 0, current: nil, upcoming: []), now: now)
    let allDayOnly = R.agenda(sidebarV2Today(
        total: 1, current: sidebarV2Event("a1", "2026-12-21T00:00:00Z", "2026-12-22T00:00:00Z", allDay: true),
        upcoming: []), now: now)
    check("agenda: \"No more meetings today\" once they ended, \"No meetings today\" when there were none",
          done?.rows.isEmpty == true && done?.doneForToday == true
              && none?.doneForToday == false && allDayOnly?.doneForToday == false && allDayOnly?.allDay == 1)
    check("agenda: an unknown day draws nothing", R.agenda(nil, now: now) == nil)
}

// MARK: accounts

@MainActor
private func sidebarV2AccountChecks(_ check: (String, Bool) -> Void) {
    func inbox(_ id: String, reconnect: Bool = false) -> InboxOption {
        InboxOption(
            id: id, email: "\(id)@x.example", kind: "linked", needsReconnect: reconnect,
            provider: "GOOGLE", purpose: nil)
    }
    let six = ["i1", "i2", "i3", "i4"].map { inbox($0) } + [inbox("i5", reconnect: true), inbox("i6", reconnect: true)]
    let capped = SidebarRules.accounts(six)
    check("accounts: at most four rows, the ones needing sign-in first, the rest one \"N more\"",
          SidebarRules.accountsMax == 4 && capped.shown.compactMap(\.id) == ["i5", "i6", "i1", "i2"]
              && capped.more == 2)
    let few = SidebarRules.accounts(Array(six.prefix(3)))
    check("accounts: three accounts show all three, in order, no more row",
          few.shown.compactMap(\.id) == ["i1", "i2", "i3"] && few.more == 0)
}

// MARK: team

@MainActor
private func sidebarV2Member(_ id: String, _ name: String?, role: String = "MEMBER", you: Bool = false) -> OrgMemberWire {
    OrgMemberWire(
        membershipId: id, name: name, email: "\(id)@x.example", role: role, sharesFreeBusy: id != "z", isYou: you)
}

@MainActor
private func sidebarV2TeamChecks(_ check: (String, Bool) -> Void) {
    let R = SidebarRules.self
    let members = [
        sidebarV2Member("z", "Zed"), sidebarV2Member("o", "Amy Owner", role: "OWNER"),
        sidebarV2Member("y", "Yuna", you: true), sidebarV2Member("carl", nil), sidebarV2Member("a", "anna"),
    ]
    check("members: you, then the owner, then by name (else address)",
          R.ordered(members).map(\.membershipId) == ["y", "o", "a", "carl", "z"])
    check("members: the owner who is you stays first",
          R.ordered([sidebarV2Member("o", "Amy", role: "OWNER"), sidebarV2Member("b", "Bo", role: "OWNER", you: true)])
              .map(\.membershipId) == ["b", "o"])
    check("members: at most five rows; three teammates in the profile stack",
          R.membersMax == 5 && R.teammateStackMax == 3)
    check("initials: two from a name, else from the address",
          R.initials(name: "Kim Yong", email: "k@x.example") == "KY"
              && R.initials(name: nil, email: "nora.kim@acme.com") == "NK"
              && R.initials(name: "  ", email: "a@b.example") == "AB"
              && R.initials(name: "Madonna", email: "m@x.example") == "M"
              && R.initials(name: "김 용", email: "k@x.example") == "김용")
    check("members: a missing name reads as the address", sidebarV2Member("carl", nil).displayName == "carl@x.example")
    let store = SidebarOrgStore(api: APIClient(base: "http://stub.invalid", token: { nil }))
    let view = SidebarOrgStore.OrgView(
        org: OrgViewWire.Org(id: "org1", name: "Acme", slug: "acme", seatsPurchased: 10, seatsUsed: 8),
        me: OrgViewWire.Me(membershipId: "y", role: "MEMBER"))
    store.seedForCheck(view: view, members: members)
    let seeded = store.view == view && store.members?.count == 5
    store.reset()
    check("org store: reset (sign-out, Teams off) forgets the organization and its members",
          seeded && store.view == nil && store.members == nil && !store.membersFailed)
}

// MARK: profile

@MainActor
private func sidebarV2ProfileChecks(_ check: (String, Bool) -> Void) {
    let R = SidebarRules.self
    check("profile: the plan when there is no organization; a team seat wins over the own plan",
          R.profileSubtitle(MeProfile(plan: "PRO"), org: nil) == .plan(.pro)
              && R.profileSubtitle(MeProfile(plan: "PRO", effectiveTier: "TEAM"), org: nil) == .plan(.team)
              && R.profileSubtitle(MeProfile(plan: "pro"), org: nil) == .plan(.pro)
              && R.profileSubtitle(MeProfile(plan: "GOLD"), org: nil) == .plan(.free)
              && R.profileSubtitle(MeProfile(), org: nil) == .plan(.free))
    check("profile: the role in the organization when there is one",
          R.profileSubtitle(MeProfile(plan: "PRO"), org: (name: "Acme", owner: true)) == .org(owner: true, name: "Acme")
              && R.subtitleText(.org(owner: true, name: "Acme")) == L("sidebar.v2.team.owner") + " · Acme"
              && R.subtitleText(.org(owner: false, name: "Acme")) == L("sidebar.v2.team.member") + " · Acme"
              && R.subtitleText(.plan(.pro)) == L("sidebar.v2.plan.PRO"))
    check("profile: the name, else the address",
          R.displayName(MeProfile(name: "Kim Yong", email: "k@x.example")) == "Kim Yong"
              && R.displayName(MeProfile(name: " ", email: "k@x.example")) == "k@x.example")
}

// MARK: decoding

@MainActor
private func sidebarV2DecodeChecks(_ check: (String, Bool) -> Void) {
    let decoder = JSONDecoder()
    let me = try? decoder.decode(MeFlagsResponse.self, from: Data(
        #"{"user":{"id":"u","email":"k@x.example","name":"Kim Yong","plan":"PRO","effectiveTier":"TEAM","teams":true,"shellV3":true}}"#
            .utf8))
    check("/me: name, address, plan and the Teams flag decode",
          me?.profile == MeProfile(name: "Kim Yong", email: "k@x.example", plan: "PRO", effectiveTier: "TEAM")
              && me?.user.teams == true && me?.user.shellV3 == true)
    let older = try? decoder.decode(MeFlagsResponse.self, from: Data(#"{"user":{"files":false}}"#.utf8))
    let wrong = try? decoder.decode(MeFlagsResponse.self, from: Data(#"{"user":{"name":5,"plan":true,"teams":"yes"}}"#.utf8))
    check("/me: an older server or a wrong type still decodes, with no profile and Teams off",
          older?.profile == MeProfile() && older?.user.teams == false
              && wrong?.profile == MeProfile() && wrong?.user.teams == false)
    check("/me: Teams off survives the clean-up reset; on is carried",
          ClientFlags(teams: true).withoutMailCleanup().teams && !ClientFlags().teams)
    let none = try? decoder.decode(OrgViewWire.self, from: Data(#"{"org":null}"#.utf8))
    check("/api/orgs/current: no organization", none != nil && none?.org == nil && none?.me == nil)
    let full = try? decoder.decode(OrgViewWire.self, from: Data(
        (#"{"org":{"id":"o1","name":"Acme","slug":"acme","companyDomains":[],"autoReplyDisabled":false,"#
            + #""agentModeCap":null,"seats":{"purchased":10,"used":8,"status":"active","interval":"month","#
            + #""active":true,"checkoutIntervals":[],"cancelAt":null}},"#
            + #""me":{"membershipId":"m1","role":"OWNER","seated":true,"sharesFreeBusy":true}}"#).utf8))
    check("/api/orgs/current: the name, the seats and the role",
          full?.org?.name == "Acme" && full?.org?.seatsPurchased == 10 && full?.org?.seatsUsed == 8
              && full?.me?.isOwner == true)
    let noSeats = try? decoder.decode(OrgViewWire.self, from: Data(
        #"{"org":{"id":"o1","name":"Acme","slug":"acme"},"me":{"membershipId":"m1","role":"MEMBER"}}"#.utf8))
    check("/api/orgs/current: no seats object reads as none (\"N members\")",
          noSeats?.org?.seatsPurchased == 0 && noSeats?.me?.isOwner == false)
    let members = try? decoder.decode(OrgMembersWire.self, from: Data(
        (#"{"members":[{"membershipId":"m1","name":null,"email":"a@x.example","role":"OWNER","#
            + #""joinedAt":"2026-12-01T00:00:00.000Z","seated":true,"sharesFreeBusy":false,"isYou":true}]}"#).utf8))
    check("/api/orgs/current/members: a row decodes (extra fields ignored)",
          members?.members.first?.isOwner == true && members?.members.first?.isYou == true
              && members?.members.first?.sharesFreeBusy == false)
}

// MARK: strings

@MainActor
private func sidebarV2StringChecks(_ check: (String, Bool) -> Void, sourceDir: URL) {
    let keys = [
        "sidebar.v2.scope.a11y", "sidebar.v2.scope.me", "sidebar.v2.scope.team", "sidebar.v2.lanes.title",
        "sidebar.v2.agenda.title", "sidebar.v2.agenda.openCalendar", "sidebar.v2.agenda.now",
        "sidebar.v2.agenda.join", "sidebar.v2.agenda.join.a11y", "sidebar.v2.agenda.none", "sidebar.v2.agenda.done",
        "sidebar.v2.accounts.manage", "sidebar.v2.team.members", "sidebar.v2.team.you", "sidebar.v2.team.owner",
        "sidebar.v2.team.member", "sidebar.v2.team.sharing", "sidebar.v2.team.notSharing", "sidebar.v2.team.invite",
        "sidebar.v2.team.settings", "sidebar.v2.team.privacy", "sidebar.v2.team.error", "sidebar.v2.retry",
        "sidebar.v2.plan.FREE", "sidebar.v2.plan.PRO", "sidebar.v2.plan.TEAM", "sidebar.v2.plan.ENTERPRISE",
        "sidebar.v2.profile.org", "sidebar.v2.profile.menu.a11y", "sidebar.v2.menu.planUsage", "sidebar.v2.menu.help",
    ]
    check("strings: every sidebar v2 key is in every catalogue",
          L10n.shipped.allSatisfy { code in keys.allSatisfy { L10n.value($0, language: code)?.isEmpty == false } })
    check("strings: the integer formats render", [
        L("sidebar.v2.agenda.minutes", 30), L("sidebar.v2.agenda.hours", 2), L("sidebar.v2.agenda.hoursMinutes", 1, 30),
        L("sidebar.v2.agenda.more", 2), L("sidebar.v2.agenda.allDay", 1), L("sidebar.v2.accounts.more", 3),
        L("sidebar.v2.team.seats", 8, 10), L("sidebar.v2.team.memberCount", 7), L("sidebar.v2.team.more", 2),
        L("sidebar.v2.profile.teammates", 3),
    ].allSatisfy { $0.contains(where: \.isNumber) && !$0.contains("%") })
    check("strings: the string formats render",
          !L("sidebar.v2.agenda.join.a11y", "x").contains("%") && !L("sidebar.v2.profile.org", "x", "y").contains("%"))
    let korean = keys.compactMap { L10n.value($0, language: "ko") }
    check("strings: ko says 비서, never 어시스턴트, in the new lines", !korean.contains { $0.contains("어시스턴트") })
}

// MARK: source pins

@MainActor
private func sidebarV2SourcePins(_ check: (String, Bool) -> Void, text: (String) -> String) {
    let sidebar = text("NavSidebar.swift")
    let sections = text("SidebarSections.swift")
    let team = text("SidebarTeam.swift")
    let profile = text("SidebarProfile.swift")
    let org = text("SidebarOrg.swift")
    let link = text("TeamSettingsLink.swift")
    let model = text("AppModel.swift")
    check("sidebar: native draws v2 and the profile foot; the tinted shell keeps its Settings row",
          sidebar.contains("if model.nativeChrome {\n                        sidebarV2Sections")
              && sidebar.contains("if model.nativeChrome { profileFooter } else { footer }")
              && sidebar.contains("Button(action: actions.onOpenPreferences)"))
    let foot = sidebar.range(of: "private var profileFooter").map { String(sidebar[$0.lowerBound...]) } ?? ""
    check("sidebar: the update row sits above the profile",
          (foot.range(of: "SidebarUpdateButton()")?.lowerBound ?? foot.endIndex)
              < (foot.range(of: "SidebarProfile(actions: actions)")?.lowerBound ?? foot.startIndex))
    check("sidebar: the switch shows only with an organization, and the choice is kept",
          sidebar.contains("if let org {\n            SidebarScopeTabs(")
              && sidebar.contains("@AppStorage(SidebarRules.scopeKey)"))
    check("sidebar: native accounts are capped, the rest one row to Settings ▸ Accounts",
          sidebar.contains("SidebarRules.accounts(model.inboxes)")
              && sidebar.contains("actions.openSettings(.accounts)"))
    check("lanes: a row opens Mail on its lane; the count is a caption, never a badge",
          sections.contains("model.go(to: .tier(row.tier))")
              && sections.contains("Text(row.total.formatted(") && !sections.contains("Capsule()"))
    check("labels: small semibold sans, lightly tracked, never monospaced",
          sections.contains(".font(Theme.Typo.captionStrong)") && sections.contains(".tracking(SidebarLayout.tracking(for: title))")
              && !sections.contains(".monospaced)") && !sections.contains("Typo.mono"))
    check("agenda: rows open Calendar; Join opens only the vouched link",
          sections.contains("model.navigate(to: .calendar)") && sections.contains("if let url = row.joinURL")
              && sections.contains("NSWorkspace.shared.open(url)"))
    check("team: read only from /api/orgs/current and its members, only while Teams is open",
          org.components(separatedBy: "\"/api/").count == 3
              && org.contains("\"/api/orgs/current\"") && org.contains("\"/api/orgs/current/members\"")
              && !team.contains("/api/") && !team.contains("api.")
              && model.contains("if flags.teams, nativeChrome {\n            Task { await shell.org.refresh() }"))
    check("team: the gear and the invite button are the owner's only",
          team.components(separatedBy: "if view.me.isOwner {").count == 3
              && team.components(separatedBy: "TeamSettingsPage.open()").count == 4)
    check("team: it says the team never sees your mail", team.contains("L(\"sidebar.v2.team.privacy\")"))
    check("profile: settings, plan, help and sign-out; no account switching (FD-2)",
          profile.contains("actions.onOpenPreferences()") && profile.contains("actions.openSettings(.accounts)")
              && profile.contains("model.signOut()") && !profile.contains("selectInbox")
              && !profile.contains("switchAccount"))
    check("team settings: one page on the web, opened in the browser",
          TeamSettingsPage.url()?.absoluteString == Config.webBaseURL + "/settings/team"
              && link.components(separatedBy: "Config.webBaseURL").count == 2
              && link.components(separatedBy: "NSWorkspace.shared.open(").count == 2)
    check("the v2 sidebar files are held to the main window's token guard",
          ["Shell/SidebarSections.swift", "Shell/SidebarTeam.swift", "Shell/SidebarProfile.swift"]
              .allSatisfy(TokenGuard.inScope))
    let lengths = [sidebar, sections, team, profile, org, text("SidebarRules.swift")]
        .map { $0.split(separator: "\n", omittingEmptySubsequences: false).count }
    check("every sidebar v2 file exists and stays under 400 lines", lengths.allSatisfy { $0 > 1 && $0 <= 400 })
}

private extension Array {
    subscript(safe index: Int) -> Element? { indices.contains(index) ? self[index] : nil }
}
