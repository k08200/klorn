import AppKit
import SwiftUI

// The one summoned surface outside the main window (README F3, founder
// decision 2026-12-15): FD-5 "no floating Klorn surfaces" is lifted for
// Quick Ask ONLY because it shows when called and leaves on Esc, on focus
// loss, or on hand-off — it never stays up. `SelfCheckNoPill.swift` allows
// this file and no other.

/// The Quick Ask window: borderless, non-activating (the app the user is in
/// stays frontmost, as with Spotlight), able to take key for the field.
final class QuickAskWindow: NSPanel {
    var onCancel: () -> Void = {}

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    /// Esc.
    override func cancelOperation(_ sender: Any?) { onCancel() }
}

/// Shows, hides and sizes the Quick Ask window.
@MainActor
final class QuickAskPanelController: NSObject, NSWindowDelegate {
    private let model: AppModel
    private var window: QuickAskWindow?
    /// Hand the conversation to the main window (wired by the app delegate).
    var onContinue: () -> Void = {}

    init(model: AppModel) {
        self.model = model
        super.init()
    }

    var isVisible: Bool { window?.isVisible ?? false }

    func toggle() {
        isVisible ? hide() : show()
    }

    func show() {
        let window = self.window ?? makeWindow()
        self.window = window
        let store = model.shell.quickAsk
        store.prepareForShow()
        let height = store.messages.isEmpty ? QuickAskRules.collapsedHeight : QuickAskRules.expandedHeight
        // The screen the pointer is on: Quick Ask comes up where the user is.
        let mouse = NSEvent.mouseLocation
        let screen = NSScreen.screens.first { NSMouseInRect(mouse, $0.frame, false) } ?? NSScreen.main
        if let visible = screen?.visibleFrame {
            window.setFrame(QuickAskRules.frame(visible: visible, height: height), display: true)
        }
        window.makeKeyAndOrderFront(nil)
        store.requestFocus()
    }

    func hide() {
        window?.orderOut(nil)
    }

    /// Grow to show an answer, or shrink back; the top edge stays put.
    private func resize(expanded: Bool) {
        guard let window else { return }
        let height = expanded ? QuickAskRules.expandedHeight : QuickAskRules.collapsedHeight
        var frame = window.frame
        let top = frame.maxY
        frame.size.height = height
        frame.origin.y = top - height
        window.setFrame(frame, display: true, animate: false)
    }

    private func makeWindow() -> QuickAskWindow {
        let window = QuickAskWindow(
            contentRect: NSRect(x: 0, y: 0, width: QuickAskRules.width, height: QuickAskRules.collapsedHeight),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        window.level = .floating
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
        window.hidesOnDeactivate = false
        window.isMovableByWindowBackground = true
        window.backgroundColor = .clear
        window.isOpaque = false
        window.hasShadow = true
        window.title = L("quickAsk.title")
        window.setAccessibilityLabel(L("quickAsk.title"))
        window.delegate = self
        window.onCancel = { [weak self] in self?.hide() }
        let root = QuickAskView(
            onContinue: { [weak self] in self?.onContinue() },
            onExpand: { [weak self] expanded in self?.resize(expanded: expanded) }
        )
        .environment(model)
        window.contentView = NSHostingView(rootView: root)
        return window
    }

    /// Focus moved to another window or app: Quick Ask goes away (the
    /// conversation stays on the server and in the store).
    func windowDidResignKey(_ notification: Notification) {
        hide()
    }
}
