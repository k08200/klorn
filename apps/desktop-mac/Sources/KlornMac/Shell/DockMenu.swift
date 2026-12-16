import AppKit

// W3-mac-shell (shell-ia.md §5.3 item 6): the Dock icon's right-click menu —
// what is up next (with Join when the meeting has a safe link), then New
// Email, Ask Klorn… and Today. Native shell only; flag off, the Dock keeps
// the system's own menu.

/// Pure rules for the Dock menu, pinned by the self-check.
enum DockMenuRules {
    enum Item: Equatable, Sendable {
        /// "Up next: Standup · 10:00–10:30" (or "Now: …"), a label.
        case upNext(String)
        case join(URL)
        case separator
        case newMail
        case askKlorn
        case today(needsYou: Int)
    }

    /// The items, top to bottom. Signed out: none (the system menu only).
    static func items(
        native: Bool, signedIn: Bool, current: CalendarEventWire?, next: CalendarEventWire?,
        needsYouCount: Int?, timeLabel: (CalendarEventWire) -> String
    ) -> [Item] {
        guard native, signedIn else { return [] }
        var items: [Item] = []
        if let event = current ?? next {
            let key = current != nil ? "dock.now" : "dock.upNext"
            let time = timeLabel(event)
            let label = time.isEmpty ? event.title : "\(event.title) · \(time)"
            items.append(.upNext(L(key, label)))
            if let url = MeetingLink.safeURL(event.meetingLink) { items.append(.join(url)) }
            items.append(.separator)
        }
        items += [.newMail, .askKlorn, .today(needsYou: needsYouCount ?? 0)]
        return items
    }

    static func title(_ item: Item) -> String {
        switch item {
        case .upNext(let label): label
        case .join: L("dock.join")
        case .separator: ""
        case .newMail: L("menu.compose")
        case .askKlorn: L("dock.askKlorn")
        case .today(let count): count > 0 ? L("dock.today.count", count) : L("nav.today")
        }
    }
}

/// A menu item that runs a closure (the Dock menu is AppKit, not SwiftUI).
final class ClosureMenuItem: NSMenuItem {
    private let run: () -> Void

    init(title: String, run: @escaping () -> Void) {
        self.run = run
        super.init(title: title, action: #selector(fire), keyEquivalent: "")
        target = self
    }

    @available(*, unavailable)
    required init(coder: NSCoder) { fatalError("init(coder:) is not used") }

    @objc private func fire() { run() }
}

/// What the Dock menu's items do, wired by the app delegate.
@MainActor
struct DockMenuActions {
    var join: (URL) -> Void
    var newMail: () -> Void
    var askKlorn: () -> Void
    var today: () -> Void
}

@MainActor
enum DockMenuBuilder {
    static func menu(_ items: [DockMenuRules.Item], actions: DockMenuActions) -> NSMenu? {
        guard !items.isEmpty else { return nil }
        let menu = NSMenu()
        for item in items {
            let title = DockMenuRules.title(item)
            switch item {
            case .separator:
                menu.addItem(.separator())
            case .upNext:
                // A label: not clickable, still read by VoiceOver.
                let label = NSMenuItem(title: title, action: nil, keyEquivalent: "")
                label.isEnabled = false
                menu.addItem(label)
            case .join(let url):
                menu.addItem(ClosureMenuItem(title: title) { actions.join(url) })
            case .newMail:
                menu.addItem(ClosureMenuItem(title: title, run: actions.newMail))
            case .askKlorn:
                menu.addItem(ClosureMenuItem(title: title, run: actions.askKlorn))
            case .today:
                menu.addItem(ClosureMenuItem(title: title, run: actions.today))
            }
        }
        return menu
    }
}
