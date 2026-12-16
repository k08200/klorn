import AppKit
import SwiftUI

// Mail's half of the menu bar and shortcuts (mail.md §6.3), behind MAIL_V3.
// The shell owns the menus and their chords (`MailMenuActions`,
// Shell/MenuActions.swift); `MailSection`'s v3 body publishes
// `menuActions` below. Reply, Reply with AI and the lane filters stay nil:
// the shell's fallbacks (`requestReply`, `showLane`) are already what v3
// does. The bare list keys (`[ ] 1-5 h z`) reach the same paths through
// `MailV3KeyCatcher`; no chord here carries a .keyboardShortcut.

/// What the Mail screen answers to from the menus and shortcuts.
@MainActor
protocol MailCommandHandling {
    /// A mail is on screen for the Message menu.
    var canAct: Bool { get }
    /// A held send can still be undone.
    var canUndoSend: Bool { get }
    var density: MailV3Rules.Density { get }
    func done()
    func later()
    func reply()
    func moveToLane(_ tier: Tier)
    func nextLane()
    func previousLane()
    /// nil = All.
    func showLane(_ tier: Tier?)
    func undoSend()
    func find()
    func setDensity(_ density: MailV3Rules.Density)
    func newMessage()
}

/// The model-backed handler `MailSection` publishes.
@MainActor
struct MailCommands: MailCommandHandling {
    let model: AppModel

    var canAct: Bool { model.mailV3On && model.menuTargetItem != nil }
    var canUndoSend: Bool { model.mailV3On && model.mailV3.pendingUndo != nil }
    var density: MailV3Rules.Density { model.mailV3.density }

    func done() {
        guard model.mailV3On, let item = model.menuTargetItem else { return }
        model.doneV3(item)
    }

    func later() {
        guard model.mailV3On, let item = model.menuTargetItem else { return }
        model.laterV3(item)
    }

    func reply() {
        guard model.mailV3On else { return }
        model.requestReply()
    }

    func moveToLane(_ tier: Tier) {
        guard model.mailV3On, let item = model.menuTargetItem else { return }
        model.moveV3(item, to: tier)
    }

    func nextLane() {
        guard model.mailV3On else { return }
        model.cycleLane(by: 1)
    }

    func previousLane() {
        guard model.mailV3On else { return }
        model.cycleLane(by: -1)
    }

    func showLane(_ tier: Tier?) {
        guard model.mailV3On else { return }
        model.go(to: tier.map { ListMode.tier($0) } ?? .inbox)
    }

    func undoSend() {
        guard canUndoSend else { return }
        Task { await model.undoHeldSend() }
    }

    func find() {
        guard model.mailV3On else { return }
        model.searchFocusPending = true
    }

    func setDensity(_ density: MailV3Rules.Density) {
        guard model.mailV3On else { return }
        model.mailV3.density = density
    }

    func newMessage() {
        model.showCompose = true
    }

    /// The menu bar's view of Mail v3. Each action reads the model when it
    /// runs, so only `canUndoSend` is a snapshot: republish on its change.
    var menuActions: MailMenuActions {
        let model = model
        return MailMenuActions(
            done: { MailCommands(model: model).done() },
            later: { MailCommands(model: model).later() },
            cycleLane: { step in model.cycleLane(by: step) },
            moveToLane: { tier in MailCommands(model: model).moveToLane(tier) },
            undoSend: { MailCommands(model: model).undoSend() },
            canUndoSend: canUndoSend)
    }
}

/// v3's bare list keys the base table (`ListKeys.swift`) does not take:
/// `[` `]` lanes, `1`–`5` move to lane, `h` Later, `z` Undo send. Same guard
/// as the base keys: only while the list itself holds the keyboard, never
/// in a text field, the message, a control, a sheet or mid-composition.
struct MailV3KeyCatcher: NSViewRepresentable {
    let onKey: @MainActor (MailV3Rules.Key) -> Bool

    func makeNSView(context _: Context) -> MailV3KeyView {
        let view = MailV3KeyView()
        view.onKey = onKey
        return view
    }

    func updateNSView(_ view: MailV3KeyView, context _: Context) {
        view.onKey = onKey
    }

    static func dismantleNSView(_ view: MailV3KeyView, coordinator _: ()) {
        view.removeMonitor()
    }
}

final class MailV3KeyView: NSView {
    var onKey: (@MainActor (MailV3Rules.Key) -> Bool)?
    nonisolated(unsafe) private var monitor: Any?

    deinit {
        if let monitor { NSEvent.removeMonitor(monitor) }
    }

    override func hitTest(_: NSPoint) -> NSView? { nil }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        removeMonitor()
        guard window != nil else { return }
        monitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown]) { [weak self] event in
            guard let self else { return event }
            return self.handle(event) ? nil : event
        }
    }

    func removeMonitor() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
    }

    private func handle(_ event: NSEvent) -> Bool {
        guard let window, event.window === window, window.isKeyWindow, window.attachedSheet == nil,
              !event.isARepeat
        else { return false }
        let modifiers = event.modifierFlags.intersection([.command, .control, .option, .shift])
        guard let key = MailV3Rules.key(characters: event.charactersIgnoringModifiers, hasModifiers: !modifiers.isEmpty)
        else { return false }
        let first = window.firstResponder
        guard MailKeyResponder.classify(first, listAnchor: self) == .list else { return false }
        if (first as? NSTextInputClient)?.hasMarkedText() == true { return false }
        return onKey?(key) ?? false
    }
}
