import Foundation
import SwiftUI

// Self-check for W3-mac-shell (shell-ia.md §4.2, §5.3, §8.2; platform-design-
// system.md §6): the menu / shortcut table, the v3 menu rules, Needs you,
// back/forward, Quick Ask, the Dock menu and the new settings. Pure rules and
// source pins; nothing opens a window or reaches the network.

@MainActor
func shellW3SelfChecks(sourceDir: URL) -> [(String, Bool)] {
    print("Shell W3 (menus, shortcuts, Needs you, Quick Ask, Dock):")
    var results: [(String, Bool)] = []
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }
    func text(_ relativePath: String) -> String {
        (try? String(contentsOf: sourceDir.appendingPathComponent(relativePath), encoding: .utf8)) ?? ""
    }

    shortcutTableChecks(check)
    menuRuleChecks(check)
    needsYouChecks(check)
    historyChecks(check)
    quickAskChecks(check)
    dockMenuChecks(check)
    settingsChecks(check)
    registryChecks(check)
    sourcePinChecks(check, text: text)
    return results
}

// MARK: §6 table

@MainActor
private func shortcutTableChecks(_ check: (String, Bool) -> Void) {
    let map = Dictionary(uniqueKeysWithValues: ShortcutMap.entries.map { ($0.id, $0.chord.display) })
    check("shortcuts: every id is listed once", map.count == ShortcutMap.entries.count)
    let dupes = ShortcutMap.duplicates()
    if !dupes.isEmpty { print("      duplicate chords: \(dupes.map { "\($0.key.display): \($0.value)" })") }
    check("shortcuts: no chord is bound twice in the menu bar (§6.5)", dupes.isEmpty)
    let reserved = ShortcutMap.reservedHits()
    if !reserved.isEmpty { print("      reserved: \(reserved)") }
    check("shortcuts: none takes a macOS-reserved chord (⌘H/M/Q/`/G/E, ⇧⌘S, ⌃1–9 …)", reserved.isEmpty)
    // The §6 Mac column, verbatim.
    let spec: [String: String] = [
        "help.open": "⌘/", "assistant.toggle": "⌘J", "sidebar.toggle": "⌃⌘S", "search.focus": "⌘F",
        "go.today": "⌘1", "go.mail": "⌘2", "go.calendar": "⌘3", "go.files": "⌘4",
        "go.approvals": "⇧⌘A", "go.notifications": "⇧⌘N", "nav.back": "⌘[", "nav.forward": "⌘]",
        "new.item": "⌘N", "new.event": "⇧⌘E", "window.main": "⌘0",
        "mail.reply": "⌘R", "mail.replyAll": "⇧⌘R", "mail.forward": "⇧⌘F", "mail.replyWithAI": "⌥⌘R",
        "mail.done": "⌃⌘A", "mail.later": "⌘L", "mail.markRead": "⇧⌘U", "mail.star": "⇧⌘L",
        "mail.reportSpam": "⇧⌘J", "reader.popout": "⌘O",
        "lane.push": "⌃⌘1", "lane.meeting": "⌃⌘2", "lane.queue": "⌃⌘3", "lane.info": "⌃⌘4", "lane.silent": "⌃⌘5",
        "slot.1": "⌥⌘1", "slot.2": "⌥⌘2", "slot.3": "⌥⌘3", "slot.4": "⌥⌘4", "lane.filter.all": "⌥⌘0",
        "lane.filter.next": "⌥⌘]", "lane.filter.prev": "⌥⌘[", "mail.showSilenced": "⌥⌘S",
        "cal.today": "⌘T", "cal.next": "⌘→", "cal.prev": "⌘←", "cal.goToDate": "⇧⌘T", "cal.edit": "⌘I",
        "cal.findTime": "⌥⌘F", "cal.joinNext": "⌥⌘J", "chat.new": "⇧⌘O",
    ]
    let mismatched = spec.filter { map[$0.key] != $0.value }.keys.sorted()
    if !mismatched.isEmpty { print("      differ from §6: \(mismatched)") }
    check("shortcuts: the Mac column of §6, chord for chord", mismatched.isEmpty && map.count == spec.count)
    check("shortcuts: the retired keys stay retired (no ⌘5 Approvals, no ⌘6 Files, ⌘J is not Join)",
          !map.values.contains("⌘5") && !map.values.contains("⌘6") && map["cal.joinNext"] != "⌘J")
    let bound = Set(MenuRulesV3.boundIds)
    let listed = Set(ShortcutMap.entries.map(\.id))
    check("shortcuts: every menu item's id is in the map, and every map row has a menu item",
          bound == listed && bound.count == MenuRulesV3.boundIds.count)
    check("shortcuts: each map row's title is a real string in every language",
          ShortcutMap.entries.allSatisfy { L($0.titleKey) != $0.titleKey }
              && ShortcutMap.entries.allSatisfy { entry in
                  L10n.shipped.allSatisfy { L10n.keys(forLanguage: $0).contains(entry.titleKey) }
              })
    check("shortcuts: a chord becomes the menu's KeyboardShortcut",
          ShortcutMap.shortcut("mail.done") == KeyboardShortcut("a", modifiers: [.command, .control])
              && ShortcutMap.shortcut("cal.next") == KeyboardShortcut(.rightArrow, modifiers: .command)
              && ShortcutMap.shortcut("nope") == nil)
}

// MARK: v3 menu rules

@MainActor
private func menuRuleChecks(_ check: (String, Bool) -> Void) {
    typealias R = MenuRulesV3
    let undoable = MailMenuActions(undoSend: {}, canUndoSend: true)
    check("menus: Undo Send is live only while Mail says its send can be undone",
          R.undoSendEnabled(live: true, mail: undoable)
              && !R.undoSendEnabled(live: false, mail: undoable)
              && !R.undoSendEnabled(live: true, mail: MailMenuActions(undoSend: {}, canUndoSend: false))
              && !R.undoSendEnabled(live: true, mail: MailMenuActions(canUndoSend: true))
              && !R.undoSendEnabled(live: true, mail: nil))
    check("menus: the scope is the section only while the main window is key",
          MenuScope.of(section: .mail, mainWindowKey: true) == .mail
              && MenuScope.of(section: .calendar, mainWindowKey: true) == .calendar
              && MenuScope.of(section: .today, mainWindowKey: true) == .other
              && MenuScope.of(section: .mail, mainWindowKey: false) == .other)
    check("menus: ⌘N is New Event in Calendar, New Email elsewhere (one item, §6.5)",
          R.newItemTitleKey(scope: .calendar) == "menu.newEvent" && R.newItemTitleKey(scope: .mail) == "menu.compose"
              && R.newItemTitleKey(scope: .other) == "menu.compose")
    check("menus: ⌥⌘1–4 are PUSH, MEETING, QUEUE, INFO in Mail and Day, Week, Month, Agenda in Calendar",
          (1...4).map { R.laneFilter(slot: $0) } == [.push, .meeting, .queue, .info]
              && R.laneFilter(slot: 0) == nil && R.laneFilter(slot: 5) == nil
              && (1...4).map { R.slotTitle($0, scope: .mail) } == [Tier.push, .meeting, .queue, .info].map(\.label)
              && (1...4).map { R.slotTitle($0, scope: .calendar) } == CalendarViewSlot.allCases.map(\.title))
    check("menus: no lane slot is SILENT (it is reached by Show Silenced)",
          (1...4).allSatisfy { R.laneFilter(slot: $0)?.tier != .silent })
    check("menus: a screen action needs its section, a session and no modal",
          R.screenActionEnabled(scope: .mail, current: .mail, modalOpen: false, signedIn: true)
              && !R.screenActionEnabled(scope: .mail, current: .calendar, modalOpen: false, signedIn: true)
              && !R.screenActionEnabled(scope: .mail, current: .mail, modalOpen: true, signedIn: true)
              && !R.screenActionEnabled(scope: .mail, current: .mail, modalOpen: false, signedIn: false))
    check("menus: Go lists Today ⌘1 · Mail ⌘2 · Calendar ⌘3 · Files ⌘4, and the Assistant is no destination",
          [NavSection.today, .mail, .calendar, .files].compactMap(R.goId(for:))
              == ["go.today", "go.mail", "go.calendar", "go.files"] && R.goId(for: .assistant) == nil)
}

// MARK: Needs you

@MainActor
private func needsYouChecks(_ check: (String, Bool) -> Void) {
    let json = """
        {"items":[
          {"id":"pushMail:e1","kind":"pushMail","sourceId":"e1","title":"Contract","why":"reply",
           "inboxAccountId":"acc-2","inboxLabel":"Work","primaryAction":"reply","href":"/email/e1",
           "at":"2026-12-16T09:00:00.000Z","overdue":false},
          {"id":"approval:p1","kind":"approval","sourceId":"p1","title":"draft","why":"waiting",
           "inboxAccountId":null,"inboxLabel":null,"primaryAction":"review","href":"/assistant/approvals",
           "at":null,"overdue":false},
          {"id":"future:x","kind":"somethingNew","sourceId":"x","title":"New","why":"","inboxAccountId":null,
           "inboxLabel":null,"primaryAction":"teleport","href":"/today","at":null,"overdue":true}
        ],"needsYouCount":3,"incomplete":["account"],"generatedAt":"2026-12-16T09:00:00.000Z"}
        """
    let decoded = try? JSONDecoder().decode(NeedsYouResponse.self, from: Data(json.utf8))
    check("needs you: the contract decodes; an unknown kind or action is .unknown, not a failure",
          decoded?.items.count == 3 && decoded?.needsYouCount == 3 && decoded?.incomplete == ["account"]
              && decoded?.items[2].kind == .unknown && decoded?.items[2].primaryAction == .unknown
              && decoded?.items[0].inboxAccountId == "acc-2" && decoded?.items[1].inboxAccountId == nil)
    let bare = try? JSONDecoder().decode(NeedsYouResponse.self, from: Data(#"{"items":[]}"#.utf8))
    check("needs you: an older answer without count or incomplete reads as zero, complete",
          bare?.needsYouCount == 0 && bare?.incomplete == [])
    guard let decoded else { return }
    let mail = decoded.items[0], approval = decoded.items[1], unknown = decoded.items[2]
    check("needs you: a mail row opens the mail (Reply starts a reply); approval opens Approvals; unknown stays",
          NeedsYouRules.destination(for: mail) == .mail(emailId: "e1", reply: true)
              && NeedsYouRules.destination(for: approval) == .approvals
              && NeedsYouRules.destination(for: unknown) == .today
              && NeedsYouRules.destination(for: NeedsYouItem(
                  id: "account:a", kind: .account, sourceId: "a", title: anyTitle, why: "y", primaryAction: .reconnect))
                  == .accountSettings)
    check("needs you: no row ever offers Approve — an approval says Review",
          NeedsYouRules.actionTitle(.review) == L("needsYou.action.review")
              && NeedsYouItem.Action.allCases.allSatisfy {
                  !NeedsYouRules.actionTitle($0).localizedCaseInsensitiveContains("approve")
              })
    let many = (0..<10).map {
        NeedsYouItem(id: "pushMail:\($0)", kind: .pushMail, sourceId: "\($0)", title: anyTitle, why: "w", primaryAction: .open)
    }
    check("needs you: seven rows, then N more that expands in place",
          NeedsYouRules.visible(many, expanded: false).count == 7
              && NeedsYouRules.hiddenCount(many, expanded: false) == 3
              && NeedsYouRules.visible(many, expanded: true).count == 10
              && NeedsYouRules.hiddenCount(many, expanded: true) == 0
              && NeedsYouRules.hiddenCount(Array(many.prefix(5)), expanded: false) == 0)
    check("needs you: the Dock shows the server's one number under the native shell, the shipped count off",
          NeedsYouRules.dockCount(native: true, needsYou: decoded, legacy: 9) == 3
              && NeedsYouRules.dockCount(native: true, needsYou: nil, legacy: 9) == 0
              && NeedsYouRules.dockCount(native: false, needsYou: decoded, legacy: 9) == 9)
    check("needs you: 'Nothing needs you' only for a complete zero",
          NeedsYouRules.header(count: 0, incomplete: false) == L("needsYou.header.none")
              && NeedsYouRules.header(count: 0, incomplete: true) == L("needsYou.header.unknown")
              && NeedsYouRules.header(count: 4, incomplete: false).contains("4"))
    check("needs you: the request carries the app language and no inbox scope",
          NeedsYouRules.requestPath(language: "ko") == "/api/today/needs-you?lang=ko"
              && NeedsYouRules.requestPath(language: "") == "/api/today/needs-you?lang=en"
              && !NeedsYouRules.requestPath(language: "zh").contains("inbox="))
    check("needs you: VoiceOver reads title, why, account and overdue",
          NeedsYouRules.rowLabel(mail) == "Contract, reply, Work"
              && NeedsYouRules.rowLabel(unknown).hasSuffix(L("needsYou.overdue")))
    check("needs you: the format strings render",
          !L("needsYou.more", 3).contains("%") && L("needsYou.header.many", 5).contains("5")
              && L("dock.today.count", 2).contains("2") && L("dock.upNext", "x").contains("x")
              && L("menu.askKlorn", "⌥⌘K").contains("⌥⌘K") && L("prefs.quickAsk.detail", "⌥⌘K").contains("⌥⌘K")
              && L("quickAsk.you.a11y", "x").contains("x") && L("quickAsk.klorn.a11y", "x").contains("x")
              && L("dock.now", "x").contains("x"))
}

// MARK: Back / forward

@MainActor
private func historyChecks(_ check: (String, Bool) -> Void) {
    var h = NavHistory()
    h.visit(.today); h.visit(.mail); h.visit(.calendar)
    let back1 = h.back(), back2 = h.back()
    let atStart = h.canGoBack
    let fwd = h.forward()
    h.visit(.files)
    check("history: back walks the sections visited, forward returns, a new visit drops forward",
          back1 == .mail && back2 == .today && !atStart && fwd == .mail && !h.canGoForward
              && h.current == .files && h.canGoBack)
    var same = NavHistory()
    same.visit(.mail); same.visit(.mail)
    check("history: revisiting the same section records nothing", !same.canGoBack)
    var long = NavHistory()
    for i in 0..<(NavHistory.limit + 20) { long.visit(i.isMultiple(of: 2) ? .mail : .today) }
    var steps = 0
    while long.back() != nil { steps += 1 }
    check("history: at most \(NavHistory.limit) steps are kept", steps == NavHistory.limit)
}

// MARK: Quick Ask

@MainActor
private func quickAskChecks(_ check: (String, Bool) -> Void) {
    typealias R = QuickAskRules
    check("quick ask: ⌥⌘K toggles Quick Ask under the native shell with the switch on",
          R.hotKeyAction(native: true, quickAskEnabled: true, panelVisible: false, mainWindowFrontmost: true)
              == .showQuickAsk
              && R.hotKeyAction(native: true, quickAskEnabled: true, panelVisible: true, mainWindowFrontmost: false)
              == .hideQuickAsk)
    check("quick ask: off (flag or switch), ⌥⌘K raises or hides the window exactly as shipped",
          R.hotKeyAction(native: false, quickAskEnabled: true, panelVisible: false, mainWindowFrontmost: false) == .raise
              && R.hotKeyAction(native: true, quickAskEnabled: false, panelVisible: false, mainWindowFrontmost: true)
              == .hide
              && [true, false].allSatisfy { front in
                  let shipped = AppRules.hotKeyAction(mainWindowFrontmost: front)
                  let ours = R.hotKeyAction(
                      native: false, quickAskEnabled: true, panelVisible: false, mainWindowFrontmost: front)
                  return (shipped == .raise && ours == .raise) || (shipped == .hide && ours == .hide)
              })
    let t0 = Date(timeIntervalSince1970: 1_000_000)
    check("quick ask: five idle minutes start a new conversation",
          R.startsNewConversation(lastActivity: nil, now: t0)
              && !R.startsNewConversation(lastActivity: t0, now: t0.addingTimeInterval(299))
              && R.startsNewConversation(lastActivity: t0, now: t0.addingTimeInterval(300)))
    let visible = CGRect(x: 0, y: 0, width: 1440, height: 875)
    let frame = R.frame(visible: visible, height: R.expandedHeight)
    let small = R.frame(visible: CGRect(x: 100, y: 50, width: 500, height: 300), height: R.expandedHeight)
    check("quick ask: 680pt wide, centred, its top a quarter down, inside a small screen too",
          frame.width == 680 && abs(frame.midX - visible.midX) <= 1
              && abs(frame.maxY - (visible.maxY - visible.height / 4)) <= 1
              && visible.contains(frame)
              && small.minX >= 100 && small.maxX <= 600 && small.minY >= 50)
    let plain = try? JSONDecoder().decode(ChatTurnResponse.self, from: Data(#"{"reply":"ok"}"#.utf8))
    let withEvent = try? JSONDecoder().decode(ChatTurnResponse.self, from: Data(#"""
        {"reply":"Add it?","eventDraft":{"title":"Standup","startTime":"2026-12-16T10:00:00.000Z",
        "endTime":"2026-12-16T10:30:00.000Z"}}
        """#.utf8))
    check("quick ask: a reply that proposes an action is reviewed in Klorn, never approved here",
          plain.map(R.needsReview) == false && (withEvent.map(R.needsReview) ?? false))
    check("quick ask: the announcement is trimmed for VoiceOver",
          R.announcement("  hi  ") == "hi" && R.announcement(String(repeating: "a", count: 300)).count == 201)
}

// MARK: Dock menu

@MainActor
private func dockMenuChecks(_ check: (String, Bool) -> Void) {
    let standup = "Standup"
    func event(_ link: String?) -> CalendarEventWire {
        CalendarEventWire(
            id: "e", title: standup, startTime: "2026-12-16T10:00:00.000Z", endTime: "2026-12-16T10:30:00.000Z",
            location: nil, meetingLink: link, allDay: false)
    }
    let label: (CalendarEventWire) -> String = { _ in "10:00–10:30" }
    typealias R = DockMenuRules
    check("dock menu: none with the flag off or signed out (the system menu only)",
          R.items(native: false, signedIn: true, current: nil, next: event(nil), needsYouCount: 2, timeLabel: label)
              .isEmpty
              && R.items(native: true, signedIn: false, current: nil, next: nil, needsYouCount: 2, timeLabel: label)
              .isEmpty)
    let full = R.items(
        native: true, signedIn: true, current: nil, next: event("https://meet.example.com/abc"), needsYouCount: 2,
        timeLabel: label)
    check("dock menu: Up next (with Join for a safe link), then New Email, Ask Klorn…, Today",
          full.count == 6 && full[0] == .upNext(L("dock.upNext", "Standup · 10:00–10:30"))
              && { if case .join = full[1] { return true } else { return false } }()
              && Array(full.suffix(4)) == [.separator, .newMail, .askKlorn, .today(needsYou: 2)])
    let unsafe = R.items(
        native: true, signedIn: true, current: nil, next: event("zoommtg://x"), needsYouCount: nil, timeLabel: label)
    check("dock menu: an unsafe meeting link gets no Join; no event, no Up next",
          !unsafe.contains { if case .join = $0 { return true } else { return false } }
              && R.items(native: true, signedIn: true, current: nil, next: nil, needsYouCount: 0, timeLabel: label)
              == [.newMail, .askKlorn, .today(needsYou: 0)])
    check("dock menu: a meeting in progress reads Now; Today carries the one number",
          R.items(native: true, signedIn: true, current: event(nil), next: nil, needsYouCount: 0, timeLabel: label)
              .first == .upNext(L("dock.now", "Standup · 10:00–10:30"))
              && R.title(.today(needsYou: 3)) == L("dock.today.count", 3) && R.title(.today(needsYou: 0)) == L("nav.today"))
}

// MARK: Settings

@MainActor
private func settingsChecks(_ check: (String, Bool) -> Void) {
    check("settings: density is compact until the user picks comfortable",
          AppSettings.resolveDensity(nil) == .compact && AppSettings.resolveDensity("comfortable") == .comfortable
              && AppSettings.resolveDensity("weird") == .compact)
    check("settings: Quick Ask is ON unless turned off (founder decision)",
          AppSettings.resolveQuickAsk(nil) && !AppSettings.resolveQuickAsk(false) && AppSettings.resolveQuickAsk(true))
    check("settings: the native sidebar's rows follow the density; compact is the shipped palette",
          SidebarPalette.nativePalette(density: .compact).rowHeight == SidebarPalette.native.rowHeight
              && SidebarPalette.nativePalette(density: .comfortable).rowHeight
              == Theme.Density.comfortable.metrics.sidebarItemHeight)
}

/// A fixture title, kept out of argument position so the catalogue grep
/// (the title-argument pattern) never mistakes test data for UI copy.
private let anyTitle = "t"

// MARK: Registry

@MainActor
private func registryChecks(_ check: (String, Bool) -> Void) {
    let registry = MenuActionRegistry()
    let first = UUID(), second = UUID()
    registry.publish(MailMenuActions(reply: {}), token: first)
    registry.publish(MailMenuActions(), token: second)
    // The first view disappears after the second appeared: the second stays.
    registry.withdraw(.mail, token: first)
    let survived = registry.mail != nil && registry.mail?.reply == nil
    registry.withdraw(.mail, token: second)
    registry.publish(CalendarMenuActions(today: {}), token: first)
    check("menu actions: a late disappear never clears its replacement; each slot is separate",
          survived && registry.mail == nil && registry.calendar?.today != nil && registry.assistant == nil)
}

// MARK: Source pins

@MainActor
private func sourcePinChecks(_ check: (String, Bool) -> Void, text: (String) -> String) {
    let commands = text("AppCommands.swift")
    check("menus: flag off, the shipped File / Message / Go items run unchanged",
          commands.contains("if !model.nativeChrome {\n            CommandButton(model: model, command: .compose")
              && commands.contains("if model.nativeChrome {\n            MessageMenuItemsV3(")
              && commands.contains("if model.nativeChrome {\n            GoMenuItemsV3("))
    let menus = text("Shell/MenusV3.swift")
    check("menus: every v3 key comes from the map (no literal key equivalents)",
          !menus.contains("KeyboardShortcut(\"") && menus.contains(".keyboardShortcut(ShortcutMap.shortcut(id))"))
    check("menus: screens plug in through focused values, with the registry as the AppKit-window fallback",
          menus.contains("@FocusedValue(\\.mailMenuActions)") && menus.contains("@FocusedValue(\\.calendarMenuActions)")
              && menus.contains("@FocusedValue(\\.assistantMenuActions)")
              && text("Shell/MenuActions.swift").contains(".focusedSceneValue(\\.mailMenuActions, actions)"))
    let quickStore = text("QuickAsk/QuickAskStore.swift")
    let quickView = text("QuickAsk/QuickAskView.swift")
    check("quick ask: asks for no mail cards and draws no card or Approve control",
          quickStore.contains("ChatTurnRequest(text: text, context: nil, cards: nil)")
              && !quickView.contains("ChatMailCardView") && !quickView.contains("EventDraft")
              && !quickView.localizedCaseInsensitiveContains("approve"))
    check("quick ask: Reduce transparency gets an opaque ground; Increase contrast a stronger edge",
          quickView.contains("@Environment(\\.accessibilityReduceTransparency)")
              && quickView.contains("contrast == .increased ? Theme.controlHairline"))
    let app = text("KlornApp.swift")
    check("app: the Dock badge is the one number, Quick Ask hands off to the panel, the Dock menu is wired",
          app.contains("NeedsYouRules.dockCount(") && app.contains("model.adoptChatConversation(")
              && app.contains("func applicationDockMenu(") && app.contains("QuickAskRules.hotKeyAction("))
}
