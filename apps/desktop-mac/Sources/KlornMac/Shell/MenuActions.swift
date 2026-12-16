import Observation
import SwiftUI

// W3-mac-shell: how a screen puts its actions in the menu bar
// (platform-design-system.md §6). The shell owns the menus and their key
// equivalents (`ShortcutMap`); a screen only says what it can do right now.
//
//     mailScreenRoot
//         .mailMenuActions(MailMenuActions(reply: { … }, done: { … }))
//
// Each screen publishes a value of its own type. The menus read it as a
// SwiftUI focused value (`@FocusedValue(\.mailMenuActions)`), and — because
// the main window is an AppKit `NSWindow` hosting SwiftUI, where focused
// scene values are not guaranteed to reach `Commands` — from the
// `MenuActionRegistry` the same modifier keeps. A nil action is a disabled
// item; nothing is ever invented for a screen that did not publish it.
// The menus also gate on the main window being key and the screen being
// the active section, so a screen never has to.

/// The Mail screen's menu actions (owner: the Mail screens).
struct MailMenuActions: Sendable {
    typealias Action = @MainActor @Sendable () -> Void
    /// Message ▸ Reply ⌘R / Reply All ⇧⌘R / Forward ⇧⌘F.
    var reply: Action?
    var replyAll: Action?
    var forward: Action?
    /// Message ▸ Reply with AI ⌥⌘R. Nil: the shipped AI reply (`model.requestReply`).
    var replyWithAI: Action?
    /// Message ▸ Done ⌃⌘A. Nil: the shipped Done on the mail on screen.
    var done: Action?
    /// Message ▸ Later ⌘L.
    var later: Action?
    /// Message ▸ Mark as Read / Unread ⇧⌘U (a toggle).
    var toggleRead: Action?
    /// Message ▸ Star / Unstar ⇧⌘L.
    var toggleStar: Action?
    /// Message ▸ Open in New Window ⌘O.
    var openInNewWindow: Action?
    /// View ▸ the lane slots ⌥⌘1–4 and All ⌥⌘0. Nil: the shipped `model.showLane`.
    var filterLane: (@MainActor @Sendable (LaneFilter) -> Void)?
    /// View ▸ Next / Previous Lane ⌥⌘] / ⌥⌘[ (+1 / -1).
    var cycleLane: (@MainActor @Sendable (Int) -> Void)?
    /// View ▸ Show Silenced ⌥⌘S.
    var showSilenced: Action?
    /// Message ▸ Move to Lane ⌃⌘1–5. Nil: the shipped lane move.
    var moveToLane: (@MainActor @Sendable (Tier) -> Void)?
    /// Message ▸ Undo Send (no key: ⌘Z stays Edit ▸ Undo). Enabled only
    /// while `canUndoSend` — the send's undo window is open.
    var undoSend: Action?
    var canUndoSend: Bool

    init(
        reply: Action? = nil, replyAll: Action? = nil, forward: Action? = nil,
        replyWithAI: Action? = nil, done: Action? = nil, later: Action? = nil,
        toggleRead: Action? = nil, toggleStar: Action? = nil, openInNewWindow: Action? = nil,
        filterLane: (@MainActor @Sendable (LaneFilter) -> Void)? = nil,
        cycleLane: (@MainActor @Sendable (Int) -> Void)? = nil, showSilenced: Action? = nil,
        moveToLane: (@MainActor @Sendable (Tier) -> Void)? = nil,
        undoSend: Action? = nil, canUndoSend: Bool = false
    ) {
        self.reply = reply
        self.replyAll = replyAll
        self.forward = forward
        self.replyWithAI = replyWithAI
        self.done = done
        self.later = later
        self.toggleRead = toggleRead
        self.toggleStar = toggleStar
        self.openInNewWindow = openInNewWindow
        self.filterLane = filterLane
        self.cycleLane = cycleLane
        self.showSilenced = showSilenced
        self.moveToLane = moveToLane
        self.undoSend = undoSend
        self.canUndoSend = canUndoSend
    }
}

/// The four calendar views ⌥⌘1–4 picks (§6.3). They share the lane slots'
/// key equivalents: one menu item per slot, titled by the active section.
enum CalendarViewSlot: Int, CaseIterable, Sendable {
    case day = 1, week, month, agenda

    var title: String { L("menu.calendar.view.\(String(describing: self))") }
}

/// The Calendar screen's menu actions (owner: the Calendar screens).
struct CalendarMenuActions: Sendable {
    typealias Action = @MainActor @Sendable () -> Void
    /// File ▸ New Event ⇧⌘E, and ⌘N while Calendar is the section.
    var newEvent: Action?
    /// View ▸ Go to Today ⌘T / Next ⌘→ / Previous ⌘← / Go to Date… ⇧⌘T.
    var today: Action?
    var next: Action?
    var previous: Action?
    var goToDate: Action?
    /// View ▸ Day / Week / Month / Agenda ⌥⌘1–4.
    var showView: (@MainActor @Sendable (CalendarViewSlot) -> Void)?
    /// Event ▸ Edit ⌘I, Find a Time ⌥⌘F, Join Next Meeting ⌥⌘J.
    var editEvent: Action?
    var findTime: Action?
    var joinNext: Action?

    init(
        newEvent: Action? = nil, today: Action? = nil, next: Action? = nil, previous: Action? = nil,
        goToDate: Action? = nil, showView: (@MainActor @Sendable (CalendarViewSlot) -> Void)? = nil,
        editEvent: Action? = nil, findTime: Action? = nil, joinNext: Action? = nil
    ) {
        self.newEvent = newEvent
        self.today = today
        self.next = next
        self.previous = previous
        self.goToDate = goToDate
        self.showView = showView
        self.editEvent = editEvent
        self.findTime = findTime
        self.joinNext = joinNext
    }
}

/// The Assistant panel's menu actions (owner: the Assistant panel).
struct AssistantMenuActions: Sendable {
    typealias Action = @MainActor @Sendable () -> Void
    /// View ▸ New Chat ⇧⌘O.
    var newChat: Action?
    /// Focus the panel's composer (⌘J on an open panel whose input is not focused).
    var focusComposer: Action?

    init(newChat: Action? = nil, focusComposer: Action? = nil) {
        self.newChat = newChat
        self.focusComposer = focusComposer
    }
}

// MARK: Focused values

struct MailMenuActionsKey: FocusedValueKey { typealias Value = MailMenuActions }
struct CalendarMenuActionsKey: FocusedValueKey { typealias Value = CalendarMenuActions }
struct AssistantMenuActionsKey: FocusedValueKey { typealias Value = AssistantMenuActions }

extension FocusedValues {
    var mailMenuActions: MailMenuActions? {
        get { self[MailMenuActionsKey.self] }
        set { self[MailMenuActionsKey.self] = newValue }
    }

    var calendarMenuActions: CalendarMenuActions? {
        get { self[CalendarMenuActionsKey.self] }
        set { self[CalendarMenuActionsKey.self] = newValue }
    }

    var assistantMenuActions: AssistantMenuActions? {
        get { self[AssistantMenuActionsKey.self] }
        set { self[AssistantMenuActionsKey.self] = newValue }
    }
}

// MARK: Registry (the AppKit-window fallback)

/// The last actions each screen published, with the token of the view that
/// published them: a view disappearing after its replacement appeared never
/// clears the replacement's entry.
@MainActor
@Observable
final class MenuActionRegistry {
    private(set) var mail: MailMenuActions?
    private(set) var calendar: CalendarMenuActions?
    private(set) var assistant: AssistantMenuActions?
    @ObservationIgnored private var tokens: [Slot: UUID] = [:]

    enum Slot: Hashable, Sendable { case mail, calendar, assistant }

    func publish(_ actions: MailMenuActions, token: UUID) {
        tokens[.mail] = token
        mail = actions
    }

    func publish(_ actions: CalendarMenuActions, token: UUID) {
        tokens[.calendar] = token
        calendar = actions
    }

    func publish(_ actions: AssistantMenuActions, token: UUID) {
        tokens[.assistant] = token
        assistant = actions
    }

    /// Withdraw `slot` only if `token` still owns it.
    func withdraw(_ slot: Slot, token: UUID) {
        guard tokens[slot] == token else { return }
        tokens[slot] = nil
        switch slot {
        case .mail: mail = nil
        case .calendar: calendar = nil
        case .assistant: assistant = nil
        }
    }
}

// MARK: The modifiers screens use

extension View {
    /// Publish the Mail screen's menu actions. Re-publishes when `id`
    /// changes (pass the selection, say, when the closures capture it).
    func mailMenuActions(_ actions: MailMenuActions, id: AnyHashable = 0) -> some View {
        modifier(MenuActionsPublisher(id: id, publish: { $0.publish(actions, token: $1) }, slot: .mail))
            .focusedSceneValue(\.mailMenuActions, actions)
    }

    /// Publish the Calendar screen's menu actions.
    func calendarMenuActions(_ actions: CalendarMenuActions, id: AnyHashable = 0) -> some View {
        modifier(MenuActionsPublisher(id: id, publish: { $0.publish(actions, token: $1) }, slot: .calendar))
            .focusedSceneValue(\.calendarMenuActions, actions)
    }

    /// Publish the Assistant panel's menu actions.
    func assistantMenuActions(_ actions: AssistantMenuActions, id: AnyHashable = 0) -> some View {
        modifier(MenuActionsPublisher(id: id, publish: { $0.publish(actions, token: $1) }, slot: .assistant))
            .focusedSceneValue(\.assistantMenuActions, actions)
    }
}

private struct MenuActionsPublisher: ViewModifier {
    @Environment(AppModel.self) private var model
    let id: AnyHashable
    let publish: @MainActor (MenuActionRegistry, UUID) -> Void
    let slot: MenuActionRegistry.Slot
    @State private var token = UUID()

    func body(content: Content) -> some View {
        content
            .onAppear { publish(model.shell.menuActions, token) }
            .onChange(of: id) { _, _ in publish(model.shell.menuActions, token) }
            .onDisappear { model.shell.menuActions.withdraw(slot, token: token) }
    }
}
