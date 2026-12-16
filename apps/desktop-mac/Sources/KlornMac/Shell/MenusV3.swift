import AppKit
import SwiftUI

// W3-mac-shell: the menu bar under the native shell (shell-ia.md §5.3 item 4,
// platform-design-system.md §6 and §8.2 M-3 / M-8). The menu bar is the
// index of every command: File · Edit · View · Message · Go · Window · Help,
// each key from `ShortcutMap`. Screen actions come from what the active
// screen published (`MenuActions.swift`). Flag off (`nativeChrome` false),
// every view here draws nothing and `KlornCommands` keeps the shipped menus.

/// Routes the shell owns outside the model, wired by the app delegate.
@MainActor
final class ShellMenuRouter {
    /// Open (or raise) the main window if it is not up.
    var ensureMainWindow: () -> Void = {}
    /// Bring up Quick Ask (or, with Quick Ask off, the main window's panel).
    var openQuickAsk: () -> Void = {}
    /// Open the Settings window on a tab.
    var openSettings: (SettingsTab) -> Void = { _ in }
}

/// What the scoped menu items mean right now: Mail and Calendar give the
/// ⌘N and ⌥⌘1–4 items their titles and actions (§6.5).
enum MenuScope: Equatable, Sendable {
    case mail, calendar, other

    static func of(section: NavSection, mainWindowKey: Bool) -> MenuScope {
        guard mainWindowKey else { return .other }
        switch section {
        case .mail: return .mail
        case .calendar: return .calendar
        case .today, .files, .assistant: return .other
        }
    }
}

/// Pure menu rules for the v3 items, pinned by the self-check.
enum MenuRulesV3 {
    /// Message ▸ Undo Send: only while the Mail screen says its window is open.
    static func undoSendEnabled(live: Bool, mail: MailMenuActions?) -> Bool {
        live && mail?.undoSend != nil && mail?.canUndoSend == true
    }

    /// ⌘N's title: New Event in Calendar, New Email elsewhere.
    static func newItemTitleKey(scope: MenuScope) -> String {
        scope == .calendar ? "menu.newEvent" : "menu.compose"
    }

    /// The ⌥⌘N slot's title (n = 1…4): a lane in Mail, a view in Calendar.
    static func slotTitle(_ n: Int, scope: MenuScope) -> String {
        switch scope {
        case .calendar: CalendarViewSlot(rawValue: n)?.title ?? ""
        case .mail, .other: laneFilter(slot: n)?.title ?? ""
        }
    }

    /// The lane a ⌥⌘N slot filters to (PUSH, MEETING, QUEUE, INFO).
    static func laneFilter(slot n: Int) -> LaneFilter? {
        let lanes = LaneFilter.allCases.filter { $0 != .all }
        return (1...lanes.count).contains(n) ? lanes[n - 1] : nil
    }

    /// The section shortcut ids, in Go-menu order.
    static func goId(for section: NavSection) -> String? {
        switch section {
        case .today: "go.today"
        case .mail: "go.mail"
        case .calendar: "go.calendar"
        case .files: "go.files"
        case .assistant: nil
        }
    }

    /// Every §6 id a v3 menu item binds. The self-check proves each one is
    /// in `ShortcutMap` and that the map lists nothing no item binds.
    static let boundIds: [String] = [
        "help.open", "assistant.toggle", "sidebar.toggle", "search.focus",
        "go.today", "go.mail", "go.calendar", "go.files", "go.approvals", "go.notifications",
        "nav.back", "nav.forward", "new.item", "new.event", "window.main",
        "mail.reply", "mail.replyAll", "mail.forward", "mail.replyWithAI", "mail.done", "mail.later",
        "mail.markRead", "mail.star", "mail.reportSpam", "reader.popout",
        "lane.push", "lane.meeting", "lane.queue", "lane.info", "lane.silent",
        "slot.1", "slot.2", "slot.3", "slot.4", "lane.filter.all", "lane.filter.next", "lane.filter.prev",
        "mail.showSilenced",
        "cal.today", "cal.next", "cal.prev", "cal.goToDate", "cal.edit", "cal.findTime", "cal.joinNext",
        "chat.new",
    ]

    /// A screen action is live only while the main window is key, nothing
    /// modal covers it, and its section is the one on screen.
    static func screenActionEnabled(
        scope required: MenuScope, current: MenuScope, modalOpen: Bool, signedIn: Bool
    ) -> Bool {
        signedIn && !modalOpen && required == current
    }
}

// MARK: - A menu button with a §6 key

/// A menu item whose key equivalent comes from the shortcut map.
struct MapButton: View {
    let title: String
    let id: String
    var enabled = true
    let action: () -> Void

    var body: some View {
        Button(title, action: action)
            .keyboardShortcut(ShortcutMap.shortcut(id))
            .disabled(!enabled)
    }
}

/// Shared reads for the v3 items: the scope and the published actions.
@MainActor
private struct MenuContext {
    let model: AppModel
    let focusedMail: MailMenuActions?
    let focusedCalendar: CalendarMenuActions?
    let focusedAssistant: AssistantMenuActions?

    var signedIn: Bool { model.phase == .signedIn }
    var scope: MenuScope {
        MenuScope.of(section: model.mainNav.section, mainWindowKey: model.mailSurfaceIsKey)
    }
    var mail: MailMenuActions? { focusedMail ?? model.shell.menuActions.mail }
    var calendar: CalendarMenuActions? { focusedCalendar ?? model.shell.menuActions.calendar }
    var assistant: AssistantMenuActions? { focusedAssistant ?? model.shell.menuActions.assistant }

    func live(_ required: MenuScope) -> Bool {
        MenuRulesV3.screenActionEnabled(
            scope: required, current: scope, modalOpen: model.fullViewModalOpen, signedIn: signedIn)
    }
}

// MARK: - File

/// File ▸ New Email / New Event (⌘N, by section), New Event ⇧⌘E, Add Account…,
/// Import to Klorn Drive….
struct FileMenuItemsV3: View {
    let model: AppModel
    let router: ShellMenuRouter
    let perform: @MainActor (MenuCommand) -> Void
    @FocusedValue(\.calendarMenuActions) private var focusedCalendar

    var body: some View {
        if model.nativeChrome {
            let ctx = MenuContext(
                model: model, focusedMail: nil, focusedCalendar: focusedCalendar, focusedAssistant: nil)
            MapButton(
                title: L(MenuRulesV3.newItemTitleKey(scope: ctx.scope)), id: "new.item",
                enabled: ctx.signedIn && !model.fullViewModalOpen
            ) {
                ctx.scope == .calendar ? newEvent(ctx) : perform(.compose)
            }
            MapButton(title: L("menu.newEvent"), id: "new.event", enabled: ctx.signedIn && !model.fullViewModalOpen) {
                newEvent(ctx)
            }
            Divider()
            Button(L("account.add")) { Task { await model.addAccount() } }
                .disabled(!ctx.signedIn)
            if model.driveImport.availability == .available {
                Button(L("menu.importToDrive")) { perform(.importToDrive) }
                    .disabled(!MenuRules.isEnabled(.importToDrive, in: MenuState(model: model)))
            }
        }
    }

    private func newEvent(_ ctx: MenuContext) {
        if ctx.scope == .calendar, let action = ctx.calendar?.newEvent { return action() }
        router.ensureMainWindow()
        model.navigate(to: .calendar)
        model.beginNewEvent(at: Date())
    }
}

// MARK: - View

/// View ▸ Show/Hide Sidebar ⌃⌘S, the ⌥⌘1–4 slots (lanes in Mail, views in
/// Calendar), All ⌥⌘0, Next/Previous lane, Show Silenced, the calendar's
/// Today / Next / Previous / Go to Date / Edit / Find a Time / Join Next.
struct ViewMenuItemsV3: View {
    let model: AppModel
    @FocusedValue(\.mailMenuActions) private var focusedMail
    @FocusedValue(\.calendarMenuActions) private var focusedCalendar

    var body: some View {
        if model.nativeChrome {
            let ctx = MenuContext(
                model: model, focusedMail: focusedMail, focusedCalendar: focusedCalendar, focusedAssistant: nil)
            MapButton(
                title: model.shell.sidebarHidden ? L("menu.sidebar.show") : L("menu.sidebar.hide"),
                id: "sidebar.toggle", enabled: model.mainWindowOpen
            ) {
                model.shell.sidebarHidden.toggle()
            }
            Divider()
            ForEach(1...4, id: \.self) { n in
                MapButton(
                    title: MenuRulesV3.slotTitle(n, scope: ctx.scope), id: "slot.\(n)",
                    enabled: slotEnabled(ctx)
                ) {
                    runSlot(n, ctx)
                }
            }
            MapButton(title: L("mail.lane.all"), id: "lane.filter.all", enabled: ctx.live(.mail)) {
                filter(.all, ctx)
            }
            MapButton(title: L("menu.lane.next"), id: "lane.filter.next", enabled: ctx.live(.mail) && ctx.mail?.cycleLane != nil) {
                ctx.mail?.cycleLane?(1)
            }
            MapButton(title: L("menu.lane.previous"), id: "lane.filter.prev", enabled: ctx.live(.mail) && ctx.mail?.cycleLane != nil) {
                ctx.mail?.cycleLane?(-1)
            }
            MapButton(
                title: L("menu.lane.showSilenced"), id: "mail.showSilenced", enabled: ctx.live(.mail)
            ) {
                if let action = ctx.mail?.showSilenced { action() } else { model.showTier(.silent) }
            }
            Divider()
            calendarItems(ctx)
            Divider()
        }
    }

    @ViewBuilder
    private func calendarItems(_ ctx: MenuContext) -> some View {
        let cal = ctx.calendar
        let live = ctx.live(.calendar)
        MapButton(title: L("menu.calendar.today"), id: "cal.today", enabled: live && cal?.today != nil) { cal?.today?() }
        MapButton(title: L("menu.calendar.next"), id: "cal.next", enabled: live && cal?.next != nil) { cal?.next?() }
        MapButton(title: L("menu.calendar.previous"), id: "cal.prev", enabled: live && cal?.previous != nil) {
            cal?.previous?()
        }
        MapButton(title: L("menu.calendar.goToDate"), id: "cal.goToDate", enabled: live && cal?.goToDate != nil) {
            cal?.goToDate?()
        }
        MapButton(title: L("menu.calendar.edit"), id: "cal.edit", enabled: live && cal?.editEvent != nil) {
            cal?.editEvent?()
        }
        MapButton(title: L("menu.calendar.findTime"), id: "cal.findTime", enabled: live && cal?.findTime != nil) {
            cal?.findTime?()
        }
        MapButton(title: L("menu.calendar.joinNext"), id: "cal.joinNext", enabled: live && cal?.joinNext != nil) {
            cal?.joinNext?()
        }
    }

    private func slotEnabled(_ ctx: MenuContext) -> Bool {
        switch ctx.scope {
        case .mail: ctx.live(.mail)
        case .calendar: ctx.live(.calendar) && ctx.calendar?.showView != nil
        case .other: false
        }
    }

    private func runSlot(_ n: Int, _ ctx: MenuContext) {
        switch ctx.scope {
        case .calendar:
            if let view = CalendarViewSlot(rawValue: n) { ctx.calendar?.showView?(view) }
        case .mail:
            if let lane = MenuRulesV3.laneFilter(slot: n) { filter(lane, ctx) }
        case .other:
            break
        }
    }

    private func filter(_ lane: LaneFilter, _ ctx: MenuContext) {
        if let action = ctx.mail?.filterLane { action(lane) } else { model.showLane(lane) }
    }
}

/// View ▸ (after the toolbar items) Notifications ⇧⌘N lives in Go; here:
/// Ask Klorn… (Quick Ask, ⌥⌘K shown) and New Chat ⇧⌘O, below the shipped
/// Show/Hide Assistant ⌘J.
struct AssistantMenuItemsV3: View {
    let model: AppModel
    let router: ShellMenuRouter
    @FocusedValue(\.assistantMenuActions) private var focusedAssistant

    var body: some View {
        if model.nativeChrome {
            let ctx = MenuContext(
                model: model, focusedMail: nil, focusedCalendar: nil, focusedAssistant: focusedAssistant)
            // The global chord is Carbon's (it works from any app), so the
            // item shows it in its title rather than as a menu key.
            Button(L("menu.askKlorn", ShortcutFormat.display(model.settings.shortcut))) { router.openQuickAsk() }
                .disabled(!ctx.signedIn)
            MapButton(
                title: L("menu.assistant.newChat"), id: "chat.new",
                enabled: ctx.signedIn && ctx.assistant?.newChat != nil
            ) {
                ctx.assistant?.newChat?()
            }
        }
    }
}

// MARK: - Message

/// Message ▸ under the native shell: Reply ⌘R, Reply All ⇧⌘R, Forward ⇧⌘F,
/// Reply with AI ⌥⌘R, Done ⌃⌘A, Later ⌘L, Mark Read/Unread ⇧⌘U, Star ⇧⌘L,
/// Open in New Window ⌘O, the clean-up entries, Move to Lane ⌃⌘1–5.
struct MessageMenuItemsV3: View {
    let model: AppModel
    let perform: @MainActor (MenuCommand) -> Void
    @FocusedValue(\.mailMenuActions) private var focusedMail

    var body: some View {
        let ctx = MenuContext(model: model, focusedMail: focusedMail, focusedCalendar: nil, focusedAssistant: nil)
        let mail = ctx.mail
        let live = ctx.live(.mail)
        let state = MenuState(model: model)
        MapButton(title: L("menu.mail.reply"), id: "mail.reply", enabled: live && mail?.reply != nil) { mail?.reply?() }
        MapButton(title: L("menu.mail.replyAll"), id: "mail.replyAll", enabled: live && mail?.replyAll != nil) {
            mail?.replyAll?()
        }
        MapButton(title: L("menu.mail.forward"), id: "mail.forward", enabled: live && mail?.forward != nil) {
            mail?.forward?()
        }
        MapButton(
            title: L("reading.replyWithAI"), id: "mail.replyWithAI",
            enabled: mail?.replyWithAI != nil ? live : MenuRules.isEnabled(.reply, in: state)
        ) {
            if let action = mail?.replyWithAI { action() } else { perform(.reply) }
        }
        Button(L("menu.mail.undoSend")) { mail?.undoSend?() }
            .disabled(!MenuRulesV3.undoSendEnabled(live: live, mail: mail))
        Divider()
        MapButton(
            title: MailCleanupRules.doneTitle(archives: state.doneArchives), id: "mail.done",
            enabled: mail?.done != nil ? live : MenuRules.isEnabled(.dismiss, in: state)
        ) {
            if let action = mail?.done { action() } else { perform(.dismiss) }
        }
        MapButton(title: L("menu.mail.later"), id: "mail.later", enabled: live && mail?.later != nil) { mail?.later?() }
        MapButton(title: L("menu.mail.toggleRead"), id: "mail.markRead", enabled: live && mail?.toggleRead != nil) {
            mail?.toggleRead?()
        }
        MapButton(title: L("menu.mail.star"), id: "mail.star", enabled: live && mail?.toggleStar != nil) {
            mail?.toggleStar?()
        }
        MapButton(
            title: L("menu.mail.openInNewWindow"), id: "reader.popout",
            enabled: live && mail?.openInNewWindow != nil
        ) {
            mail?.openInNewWindow?()
        }
        // Delete, the spam entries (Report Spam ⇧⌘J), Block / Unsubscribe:
        // the shipped items, unchanged.
        ForEach(MailCleanupCommandRules.items(flags: model.mailCleanupFlags, opened: model.openedEmail), id: \.self) {
            entry in
            Button(entry.title) { perform(.cleanUp(entry)) }
                .keyboardShortcut(MenuRules.shortcut(for: .cleanUp(entry)))
                .disabled(!MenuRules.isEnabled(.cleanUp(entry), in: state))
        }
        Divider()
        Menu(L("menu.moveToLane")) {
            ForEach(Tier.allCases) { tier in
                MapButton(
                    title: tier.label, id: "lane.\(tier.rawValue.lowercased())",
                    enabled: mail?.moveToLane != nil ? live : MenuRules.isEnabled(.moveTo(tier), in: state)
                ) {
                    if let action = mail?.moveToLane { action(tier) } else { perform(.moveTo(tier)) }
                }
            }
        }
    }
}

// MARK: - Go

/// Go ▸ Today ⌘1 · Mail ⌘2 · Calendar ⌘3 · Files ⌘4, Back ⌘[ / Forward ⌘],
/// Approvals ⇧⌘A, Notifications ⇧⌘N, then the other destinations (no key).
struct GoMenuItemsV3: View {
    let model: AppModel
    let router: ShellMenuRouter
    let perform: @MainActor (MenuCommand) -> Void

    var body: some View {
        let state = MenuState(model: model)
        ForEach(ChromeRules.navSections(native: true, files: model.clientFlags.files)) { section in
            if let id = MenuRulesV3.goId(for: section) {
                MapButton(title: section.title, id: id, enabled: MenuRules.isEnabled(.section(section), in: state)) {
                    perform(.section(section))
                }
            }
        }
        Divider()
        MapButton(
            title: L("menu.go.back"), id: "nav.back",
            enabled: model.mainWindowOpen && model.shell.history.canGoBack && keepsDraft(state)
        ) {
            if let section = model.shell.stepBack() { perform(.section(section)) }
        }
        MapButton(
            title: L("menu.go.forward"), id: "nav.forward",
            enabled: model.mainWindowOpen && model.shell.history.canGoForward && keepsDraft(state)
        ) {
            if let section = model.shell.stepForward() { perform(.section(section)) }
        }
        Divider()
        MapButton(
            title: L("menu.go.approvals"), id: "go.approvals",
            enabled: MenuRules.isEnabled(.go(.proposals), in: state)
        ) {
            perform(.go(.proposals))
        }
        MapButton(
            title: L("menu.go.notifications"), id: "go.notifications",
            enabled: state.signedIn && !state.modalOpen
        ) {
            router.ensureMainWindow()
            model.notificationCenter.panelOpen.toggle()
        }
        Divider()
        ForEach(NavRules.secondaryDestinations.filter { $0 != .proposals }, id: \.self) { mode in
            if mode != .teams || model.teamModeAvailable {
                Button(MenuRules.mainWindowTitle(for: mode)) { perform(.go(mode)) }
                    .disabled(!MenuRules.isEnabled(.go(mode), in: state))
            }
        }
    }

    private func keepsDraft(_ state: MenuState) -> Bool { !state.readerReplying && !state.modalOpen }
}

// MARK: - Window and Help

/// Window ▸ Klorn ⌘0: the main window, from anywhere (Mail.app's ⌘0).
struct WindowMenuItemsV3: View {
    let model: AppModel
    let router: ShellMenuRouter

    var body: some View {
        if model.nativeChrome {
            MapButton(title: L("menu.window.main"), id: "window.main") { router.ensureMainWindow() }
            Divider()
        }
    }
}

/// Help ▸ Keyboard Shortcuts ⌘/ (Settings ▸ General ▸ Keyboard, the whole
/// §6 list) and Klorn on the Web.
struct HelpMenuItemsV3: View {
    let model: AppModel
    let router: ShellMenuRouter

    var body: some View {
        if model.nativeChrome {
            MapButton(title: L("menu.help.shortcuts"), id: "help.open") {
                UserDefaults.standard.set(true, forKey: KeyboardShortcutsList.expandedKey)
                router.openSettings(.general)
            }
            Button(L("menu.help.web")) {
                if let url = URL(string: Config.webBaseURL) { NSWorkspace.shared.open(url) }
            }
        }
    }
}
