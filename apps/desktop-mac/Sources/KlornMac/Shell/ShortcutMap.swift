import SwiftUI

// W3-mac-shell: the Mac column of platform-design-system.md §6 as data. The
// v3 menus take every key equivalent from here (`ShortcutMap.shortcut(_:)`),
// Help ▸ Keyboard Shortcuts lists it, and the self-check proves it unique,
// free of macOS-reserved chords, and equal to the spec's table.

/// A key plus modifiers, the way a menu shows it (⌃⌥⇧⌘ then the key).
struct ShortcutChord: Hashable, Sendable {
    enum Key: Hashable, Sendable {
        case character(Character)
        case leftArrow, rightArrow
    }

    let key: Key
    var command = true
    var option = false
    var control = false
    var shift = false

    static func cmd(_ c: Character) -> ShortcutChord { ShortcutChord(key: .character(c)) }
    static func shiftCmd(_ c: Character) -> ShortcutChord { ShortcutChord(key: .character(c), shift: true) }
    static func optCmd(_ c: Character) -> ShortcutChord { ShortcutChord(key: .character(c), option: true) }
    static func ctrlCmd(_ c: Character) -> ShortcutChord { ShortcutChord(key: .character(c), control: true) }

    var keyboardShortcut: KeyboardShortcut {
        var modifiers: EventModifiers = []
        if command { modifiers.insert(.command) }
        if option { modifiers.insert(.option) }
        if control { modifiers.insert(.control) }
        if shift { modifiers.insert(.shift) }
        let equivalent: KeyEquivalent
        switch key {
        case .character(let c): equivalent = KeyEquivalent(c)
        case .leftArrow: equivalent = .leftArrow
        case .rightArrow: equivalent = .rightArrow
        }
        return KeyboardShortcut(equivalent, modifiers: modifiers)
    }

    /// "⌥⌘K", the macOS glyph order.
    var display: String {
        var out = ""
        if control { out += "⌃" }
        if option { out += "⌥" }
        if shift { out += "⇧" }
        if command { out += "⌘" }
        switch key {
        case .character(let c): out += String(c).uppercased()
        case .leftArrow: out += "←"
        case .rightArrow: out += "→"
        }
        return out
    }
}

/// Which list a shortcut belongs to in Help ▸ Keyboard Shortcuts.
enum ShortcutGroup: String, CaseIterable, Sendable {
    case global, mail, calendar, assistant

    var title: String { L("shortcuts.group.\(rawValue)") }
}

/// One row of the map. `id` is the §6 id (`go.today`, `mail.reply` …).
struct ShortcutEntry: Hashable, Sendable {
    let id: String
    let chord: ShortcutChord
    let group: ShortcutGroup
    /// The Localizable key of what the row does (the menu item's title).
    let titleKey: String
}

/// The §6 map (Mac column). One chord per row: a key that means different
/// things per section (⌘N, ⌥⌘1–4) is ONE row and ONE menu item whose title
/// follows the active section (§6.5 — never registered twice).
enum ShortcutMap {
    static let entries: [ShortcutEntry] = [
        // §6.1 Global
        .init(id: "help.open", chord: .cmd("/"), group: .global, titleKey: "menu.help.shortcuts"),
        .init(id: "assistant.toggle", chord: .cmd("j"), group: .global, titleKey: "menu.assistant.show"),
        .init(id: "sidebar.toggle", chord: .ctrlCmd("s"), group: .global, titleKey: "menu.sidebar.hide"),
        .init(id: "search.focus", chord: .cmd("f"), group: .global, titleKey: "menu.find"),
        .init(id: "go.today", chord: .cmd("1"), group: .global, titleKey: "nav.today"),
        .init(id: "go.mail", chord: .cmd("2"), group: .global, titleKey: "nav.mail"),
        .init(id: "go.calendar", chord: .cmd("3"), group: .global, titleKey: "nav.calendar"),
        .init(id: "go.files", chord: .cmd("4"), group: .global, titleKey: "nav.files"),
        .init(id: "go.approvals", chord: .shiftCmd("a"), group: .global, titleKey: "menu.go.approvals"),
        .init(id: "go.notifications", chord: .shiftCmd("n"), group: .global, titleKey: "menu.go.notifications"),
        .init(id: "nav.back", chord: .cmd("["), group: .global, titleKey: "menu.go.back"),
        .init(id: "nav.forward", chord: .cmd("]"), group: .global, titleKey: "menu.go.forward"),
        .init(id: "new.item", chord: .cmd("n"), group: .global, titleKey: "menu.compose"),
        .init(id: "new.event", chord: .shiftCmd("e"), group: .global, titleKey: "menu.newEvent"),
        .init(id: "window.main", chord: .cmd("0"), group: .global, titleKey: "menu.window.main"),
        // §6.2 Mail
        .init(id: "mail.reply", chord: .cmd("r"), group: .mail, titleKey: "menu.mail.reply"),
        .init(id: "mail.replyAll", chord: .shiftCmd("r"), group: .mail, titleKey: "menu.mail.replyAll"),
        .init(id: "mail.forward", chord: .shiftCmd("f"), group: .mail, titleKey: "menu.mail.forward"),
        .init(id: "mail.replyWithAI", chord: .optCmd("r"), group: .mail, titleKey: "reading.replyWithAI"),
        .init(id: "mail.done", chord: .ctrlCmd("a"), group: .mail, titleKey: "menu.mail.done"),
        .init(id: "mail.later", chord: .cmd("l"), group: .mail, titleKey: "menu.mail.later"),
        .init(id: "mail.markRead", chord: .shiftCmd("u"), group: .mail, titleKey: "menu.mail.toggleRead"),
        .init(id: "mail.star", chord: .shiftCmd("l"), group: .mail, titleKey: "menu.mail.star"),
        .init(id: "mail.reportSpam", chord: .shiftCmd("j"), group: .mail, titleKey: "menu.mail.reportSpam"),
        .init(id: "reader.popout", chord: .cmd("o"), group: .mail, titleKey: "menu.mail.openInNewWindow"),
        .init(id: "lane.push", chord: .ctrlCmd("1"), group: .mail, titleKey: "menu.mail.moveTo.push"),
        .init(id: "lane.meeting", chord: .ctrlCmd("2"), group: .mail, titleKey: "menu.mail.moveTo.meeting"),
        .init(id: "lane.queue", chord: .ctrlCmd("3"), group: .mail, titleKey: "menu.mail.moveTo.queue"),
        .init(id: "lane.info", chord: .ctrlCmd("4"), group: .mail, titleKey: "menu.mail.moveTo.info"),
        .init(id: "lane.silent", chord: .ctrlCmd("5"), group: .mail, titleKey: "menu.mail.moveTo.silent"),
        // The ⌥⌘1–4 slots: lanes in Mail, views in Calendar (§6.2 / §6.3).
        .init(id: "slot.1", chord: .optCmd("1"), group: .mail, titleKey: "menu.slot.1"),
        .init(id: "slot.2", chord: .optCmd("2"), group: .mail, titleKey: "menu.slot.2"),
        .init(id: "slot.3", chord: .optCmd("3"), group: .mail, titleKey: "menu.slot.3"),
        .init(id: "slot.4", chord: .optCmd("4"), group: .mail, titleKey: "menu.slot.4"),
        .init(id: "lane.filter.all", chord: .optCmd("0"), group: .mail, titleKey: "mail.lane.all"),
        .init(id: "lane.filter.next", chord: .optCmd("]"), group: .mail, titleKey: "menu.lane.next"),
        .init(id: "lane.filter.prev", chord: .optCmd("["), group: .mail, titleKey: "menu.lane.previous"),
        .init(id: "mail.showSilenced", chord: .optCmd("s"), group: .mail, titleKey: "menu.lane.showSilenced"),
        // §6.3 Calendar
        .init(id: "cal.today", chord: .cmd("t"), group: .calendar, titleKey: "menu.calendar.today"),
        .init(
            id: "cal.next", chord: ShortcutChord(key: .rightArrow), group: .calendar,
            titleKey: "menu.calendar.next"),
        .init(
            id: "cal.prev", chord: ShortcutChord(key: .leftArrow), group: .calendar,
            titleKey: "menu.calendar.previous"),
        .init(id: "cal.goToDate", chord: .shiftCmd("t"), group: .calendar, titleKey: "menu.calendar.goToDate"),
        .init(id: "cal.edit", chord: .cmd("i"), group: .calendar, titleKey: "menu.calendar.edit"),
        .init(id: "cal.findTime", chord: .optCmd("f"), group: .calendar, titleKey: "menu.calendar.findTime"),
        .init(id: "cal.joinNext", chord: .optCmd("j"), group: .calendar, titleKey: "menu.calendar.joinNext"),
        // §6.4 Assistant
        .init(id: "chat.new", chord: .shiftCmd("o"), group: .assistant, titleKey: "menu.assistant.newChat"),
    ]

    /// The chord for a §6 id. Every menu item asks here; an unknown id is a
    /// programming error the self-check catches (`allMenuIds`).
    static func chord(_ id: String) -> ShortcutChord? {
        entries.first { $0.id == id }?.chord
    }

    static func shortcut(_ id: String) -> KeyboardShortcut? {
        chord(id)?.keyboardShortcut
    }

    /// Chords macOS keeps for itself (§6.5): never a Klorn menu key.
    static let reserved: [ShortcutChord] = [
        .cmd("h"), .cmd("m"), .cmd("q"), .cmd("`"), .cmd("g"), .cmd("e"), .shiftCmd("s"),
        .cmd(" "), .cmd("w"), .cmd(","), .cmd("z"), .cmd("x"), .cmd("c"), .cmd("v"), .cmd("a"),
    ] + (1...9).map { ShortcutChord(key: .character(Character("\($0)")), command: false, control: true) }

    /// Chord collisions within the map: each listed chord with its ids.
    static func duplicates(_ list: [ShortcutEntry] = entries) -> [ShortcutChord: [String]] {
        Dictionary(grouping: list, by: \.chord).filter { $0.value.count > 1 }.mapValues { $0.map(\.id) }
    }

    /// Entries whose chord macOS reserves.
    static func reservedHits(_ list: [ShortcutEntry] = entries) -> [String] {
        list.filter { reserved.contains($0.chord) }.map(\.id)
    }

    /// The global summon chord, shown in the menus (registered with Carbon,
    /// not as a menu key: the Carbon hotkey consumes it system-wide).
    static let globalSummonDefault = "⌥⌘K"
}
