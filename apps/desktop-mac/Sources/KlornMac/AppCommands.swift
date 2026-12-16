import SwiftUI

/// Every app-menu command (productization plan, macOS M1). Each one maps to
/// an action the app already had — the menus add reach, not features.
enum MenuCommand: Hashable {
    case compose
    case find
    case reply
    case dismiss
    case moveTo(Tier)
    case go(ListMode)
    /// A main-window section (M4b).
    case section(NavSection)
    /// "Import to Klorn Drive…" (D7). Only offered while the server has the drive.
    case importToDrive
    /// Delete, the spam entries, Block sender…, Unsubscribe… (PR7a).
    case cleanUp(MailCleanupEntry)
}

/// A Reply request from the menu, bound to the item it was issued for.
struct ReplyRequest: Equatable, Sendable {
    let token: Int
    let itemId: String
}

/// The slice of app state that decides which commands are live.
struct MenuState: Equatable {
    var signedIn: Bool
    var fullViewOpen: Bool
    /// The main window (the full view) is key — not Settings or another
    /// window.
    var mailSurfaceIsKey: Bool
    var modalOpen: Bool
    /// The lane of the firewall item the reading pane shows, nil if none.
    var targetTier: Tier?
    var emailLoaded: Bool
    var readerReplying: Bool
    var teamModeAvailable: Bool
    /// The list column currently shows the search field (Find needs no
    /// mode switch, so it can't unmount the reading pane).
    var listHasSearchField: Bool
    /// A reading pane is on screen: only in Mail in the main window (M4b).
    /// Message commands need it.
    var readerVisible: Bool
    /// The Klorn drive is live with a quota and no import runs (D7).
    var driveImportReady: Bool
    /// The server reports a drive source (FD-7): Files is a section.
    var filesAvailable: Bool = false
    /// The clean-up entries the mail on screen has (PR7a); empty with the
    /// flags off or for an item that is not a mail.
    var cleanupEntries: [MailCleanupEntry] = []
    /// Done archives the mail on screen (decision 8).
    var doneArchives: Bool = false

    @MainActor
    init(model: AppModel) {
        signedIn = model.phase == .signedIn
        fullViewOpen = model.isFullViewOpen
        mailSurfaceIsKey = model.mailSurfaceIsKey
        modalOpen = model.fullViewModalOpen
        targetTier = model.menuTargetItem?.tier
        emailLoaded = model.openedEmail != nil
        readerReplying = model.readerReplying
        teamModeAvailable = model.teamModeAvailable
        listHasSearchField = model.listMode.hasSearchField
        readerVisible = model.readerVisible
        driveImportReady = model.driveImport.canImport
        filesAvailable = model.clientFlags.files
        let target = model.menuTargetItem
        cleanupEntries = model.mailCleanupEntries(for: target)
        doneArchives = target.map(model.doneArchives) ?? false
    }

    init(
        signedIn: Bool, fullViewOpen: Bool, mailSurfaceIsKey: Bool, modalOpen: Bool, targetTier: Tier?,
        emailLoaded: Bool, readerReplying: Bool, teamModeAvailable: Bool,
        listHasSearchField: Bool, readerVisible: Bool = true, driveImportReady: Bool = false,
        filesAvailable: Bool = false, cleanupEntries: [MailCleanupEntry] = [], doneArchives: Bool = false
    ) {
        self.filesAvailable = filesAvailable
        self.cleanupEntries = cleanupEntries
        self.doneArchives = doneArchives
        self.signedIn = signedIn
        self.fullViewOpen = fullViewOpen
        self.mailSurfaceIsKey = mailSurfaceIsKey
        self.modalOpen = modalOpen
        self.targetTier = targetTier
        self.emailLoaded = emailLoaded
        self.readerReplying = readerReplying
        self.teamModeAvailable = teamModeAvailable
        self.listHasSearchField = listHasSearchField
        self.readerVisible = readerVisible
        self.driveImportReady = driveImportReady
    }
}

/// Pure rules for the app menus, pinned by the self-check.
enum MenuRules {
    /// The Go menu's destinations, in menu order. Mirrors the sidebar; Teams
    /// is filtered by `isEnabled` like the sidebar row it stands for.
    static let destinations: [ListMode] = [
        .inbox, .calendar, .proposals, .commitments, .waitingOn,
        .mailbox(.sent), .mailbox(.drafts), .mailbox(.archived), .teams,
    ]

    /// Whether the key window is one that shows the full view: only the
    /// main window, while it is open.
    static func mailSurfaceIsKey(mainWindowIsKey: Bool, mainWindowOpen: Bool) -> Bool {
        mainWindowIsKey && mainWindowOpen
    }

    static func isEnabled(_ command: MenuCommand, in s: MenuState) -> Bool {
        // Find, Go and the sections open the main window themselves, so
        // signed in they never wait for it to be open (2026-10-15).
        guard s.signedIn else { return false }
        // Message commands act on the mail visible in the reading pane, so
        // they need the full view up AND key (not Settings), no modal over
        // it, and a firewall item.
        let canActOnMessage =
            s.fullViewOpen && s.mailSurfaceIsKey && !s.modalOpen && s.targetTier != nil
            && s.readerVisible
        // Anything that clears the selection or switches the list mode
        // unmounts the inline reply composer and loses what was typed, so
        // those commands wait until the composer is closed.
        let keepsDraft = !s.readerReplying
        switch command {
        case .compose:
            return !s.modalOpen
        case .find:
            return !s.modalOpen && (s.listHasSearchField || keepsDraft)
        case .go(let mode):
            return !s.modalOpen && keepsDraft && (mode != .teams || s.teamModeAvailable)
        case .section(let section):
            // Same rule as Go: leaving Mail unmounts the inline reply.
            return !s.modalOpen && keepsDraft && (section != .files || s.filesAvailable)
        case .reply:
            // Re-drafting while the inline composer is open would wipe it.
            return canActOnMessage && s.emailLoaded && keepsDraft
        case .dismiss:
            return canActOnMessage && keepsDraft
        case .moveTo(let tier):
            return canActOnMessage && keepsDraft && s.targetTier != tier
        case .importToDrive:
            return !s.modalOpen && s.driveImportReady
        case .cleanUp(let entry):
            // The same guards as Dismiss, and only an entry this mail has.
            return canActOnMessage && keepsDraft
                && (s.cleanupEntries.contains(entry) || (entry == .archive && s.doneArchives))
        }
    }

    /// Whether the reading pane should act on a menu Reply: only for the
    /// item it was issued for, with the email loaded and no reply already
    /// being composed. Pure for the harness.
    static func shouldStartReply(
        _ request: ReplyRequest?, selectedItemId: String?, replying: Bool, emailLoaded: Bool
    ) -> Bool {
        guard let request, let selectedItemId else { return false }
        return request.itemId == selectedItemId && !replying && emailLoaded
    }

    /// Key equivalents. Every one carries ⌘ or ⌃: a bare key would be eaten
    /// by the menu before a text field sees it, and the reading pane already
    /// binds bare 1/2/3 to its quick replies. Lane moves use ⌃⌘1–5 (Mail's
    /// "move to" convention) rather than ⌃1–5, which macOS binds to
    /// "Switch to Desktop N" when Mission Control shortcuts are on.
    /// Dismiss has none on purpose: ⌘⌫ deletes to line start in the reply
    /// field, and a mis-aimed dismiss is not worth a chord. For the same
    /// reason Delete's ⌘⌫ is not a menu key equivalent: the list's key
    /// catcher takes it only while focus is on the list (`MailCleanupKeys`).
    /// Report spam is ⇧⌘J; ⌘Z is Edit ▸ Undo on the window's undo manager.
    static func shortcut(for command: MenuCommand) -> KeyboardShortcut? {
        switch command {
        case .cleanUp(.reportSpam): return MailCleanupKeys.reportSpam
        case .cleanUp: return nil
        case .compose: return KeyboardShortcut("n", modifiers: .command)
        case .find: return KeyboardShortcut("f", modifiers: .command)
        case .reply: return KeyboardShortcut("r", modifiers: .command)
        case .dismiss, .importToDrive: return nil
        case .moveTo(let tier):
            guard let index = Tier.allCases.firstIndex(of: tier) else { return nil }
            return KeyboardShortcut(
                KeyEquivalent(Character("\(index + 1)")), modifiers: [.control, .command])
        case .go(let mode):
            let numbered: [ListMode] = [.inbox, .calendar, .proposals, .commitments, .waitingOn]
            guard let index = numbered.firstIndex(of: mode) else { return nil }
            return KeyboardShortcut(KeyEquivalent(Character("\(index + 1)")), modifiers: .command)
        case .section(let section):
            return digitShortcut(NavRules.shortcutDigit(for: section))
        }
    }

    /// The Go menu while the main window is the full view (M4b): the
    /// sections take ⌘1–4 (Files ⌘6) and Approvals keeps a digit (⌘5); every other old
    /// destination stays in the menu without one.
    static func mainWindowShortcut(for command: MenuCommand) -> KeyboardShortcut? {
        switch command {
        case .go(NavRules.numberedSecondary): digitShortcut(NavRules.numberedSecondaryDigit)
        case .go: nil
        default: shortcut(for: command)
        }
    }

    private static func digitShortcut(_ digit: Int) -> KeyboardShortcut {
        KeyboardShortcut(KeyEquivalent(Character("\(digit)")), modifiers: .command)
    }

    /// Go-menu title in the main window: Proposals reads "Approvals" (FD-1).
    static func mainWindowTitle(for mode: ListMode) -> String {
        mode == .proposals ? AssistantPane.approvals.title : title(for: mode)
    }

    /// Menu title for a Go destination — the sidebar's own label for it.
    static func title(for mode: ListMode) -> String {
        switch mode {
        case .inbox: L("section.inbox")
        case .calendar: L("section.calendar")
        case .proposals: L("proposals.title")
        case .commitments: L("section.commitments")
        case .waitingOn: L("waiting.title")
        case .mailbox(let box): box.label
        case .teams: L("teams.title")
        case .tier(let tier): tier.label
        case .label(let filter): filter.label
        }
    }
}

/// The app menus. Klorn is always `.regular`, so they are there whenever it
/// is the frontmost app, with or without a window open.
struct KlornCommands: Commands {
    let model: AppModel
    /// The native shell's own routes (W3-mac-shell, `MenusV3.swift`).
    let router: ShellMenuRouter
    let perform: @MainActor (MenuCommand) -> Void

    var body: some Commands {
        // No document model: Compose is the app's "New". Under the native
        // shell (`nativeChrome`) the v3 items replace these (MenusV3.swift);
        // flag off, the shipped items below run unchanged.
        CommandGroup(replacing: .newItem) {
            LegacyNewItems(model: model, perform: perform)
            FileMenuItemsV3(model: model, router: router, perform: perform)
        }
        CommandGroup(after: .textEditing) {
            CommandButton(model: model, command: .find, title: L("menu.find"), perform: perform)
        }
        CommandGroup(before: .toolbar) {
            ViewMenuItemsV3(model: model)
        }
        // View ▸ Show/Hide Assistant, ⌘J: the toolbar button's key (M3).
        CommandGroup(after: .toolbar) {
            AssistantPanelMenuItem(model: model)
            AssistantMenuItemsV3(model: model, router: router)
        }
        CommandMenu(L("menu.message")) {
            MessageMenuItems(model: model, perform: perform)
        }
        CommandMenu(L("menu.go")) {
            GoMenuItems(model: model, router: router, perform: perform)
        }
        CommandGroup(before: .windowList) {
            WindowMenuItemsV3(model: model, router: router)
        }
        CommandGroup(after: .help) {
            HelpMenuItemsV3(model: model, router: router)
        }
    }
}

/// File ▸ New Email and Import to Klorn Drive…, as shipped (flag off).
private struct LegacyNewItems: View {
    let model: AppModel
    let perform: @MainActor (MenuCommand) -> Void

    var body: some View {
        if !model.nativeChrome {
            CommandButton(model: model, command: .compose, title: L("menu.compose"), perform: perform)
            DriveImportMenuItem(model: model, perform: perform)
        }
    }
}

/// The Message menu: the v3 items under the native shell, else as shipped.
private struct MessageMenuItems: View {
    let model: AppModel
    let perform: @MainActor (MenuCommand) -> Void

    var body: some View {
        if model.nativeChrome {
            MessageMenuItemsV3(model: model, perform: perform)
        } else {
            CommandButton(
                model: model, command: .reply, title: L("reading.replyWithAI"), perform: perform)
            DoneMenuItem(model: model, perform: perform)
            MailCleanupCommandItems(model: model, perform: perform)
            Divider()
            Menu(L("menu.moveToLane")) {
                ForEach(Tier.allCases) { tier in
                    CommandButton(
                        model: model, command: .moveTo(tier), title: tier.label, perform: perform)
                }
            }
        }
    }
}

/// Go menu body. A View (not inline Commands content) so it observes the
/// model and can hide Teams exactly when the sidebar does.
private struct GoMenuItems: View {
    let model: AppModel
    let router: ShellMenuRouter
    let perform: @MainActor (MenuCommand) -> Void

    var body: some View {
        if model.nativeChrome {
            GoMenuItemsV3(model: model, router: router, perform: perform)
        } else {
            legacy
        }
    }

    @ViewBuilder
    private var legacy: some View {
        ForEach(FilesRules.sections(files: model.clientFlags.files)) { section in
            CommandButton(
                model: model, command: .section(section), title: section.title,
                perform: perform)
        }
        Divider()
        ForEach(NavRules.secondaryDestinations, id: \.self) { mode in
            if mode != .teams || model.teamModeAvailable {
                CommandButton(
                    model: model, command: .go(mode),
                    title: MenuRules.mainWindowTitle(for: mode), perform: perform,
                    shortcut: MenuRules.mainWindowShortcut(for: .go(mode)))
            }
        }
    }
}

/// View ▸ Show / Hide Assistant (⌘J): the same toggle as the main window's
/// "Assistant" toolbar button (M3). A View so the title and enablement
/// follow the model.
private struct AssistantPanelMenuItem: View {
    let model: AppModel

    var body: some View {
        Button(model.assistantPanelVisible ? L("menu.assistant.hide") : L("menu.assistant.show")) {
            model.showAssistantPanel.toggle()
        }
        .keyboardShortcut(KeyboardShortcut("j", modifiers: .command))
        .disabled(!model.mainWindowOpen || !model.canToggleAssistantPanel)
    }
}

/// Message ▸ Dismiss, which reads "Archive" while it archives the mail on
/// screen (decision 8).
private struct DoneMenuItem: View {
    let model: AppModel
    let perform: @MainActor (MenuCommand) -> Void

    var body: some View {
        CommandButton(
            model: model, command: .dismiss,
            title: MailCleanupRules.doneTitle(archives: MenuState(model: model).doneArchives),
            perform: perform)
    }
}

/// Message ▸ Delete, the spam entries, Block Sender…, Unsubscribe… (PR7a):
/// present while /me opens the clean-up, enabled for the mail on screen.
private struct MailCleanupCommandItems: View {
    let model: AppModel
    let perform: @MainActor (MenuCommand) -> Void

    var body: some View {
        ForEach(MailCleanupCommandRules.items(flags: model.mailCleanupFlags, opened: model.openedEmail), id: \.self) {
            entry in
            CommandButton(model: model, command: .cleanUp(entry), title: entry.title, perform: perform)
        }
    }
}

/// File › "Import to Klorn Drive…" (D7): present only while the server has the
/// Klorn drive (its dark 404 hides it, as it hides the Settings section).
private struct DriveImportMenuItem: View {
    let model: AppModel
    let perform: @MainActor (MenuCommand) -> Void

    var body: some View {
        if model.driveImport.availability == .available {
            Divider()
            CommandButton(
                model: model, command: .importToDrive, title: L("menu.importToDrive"), perform: perform)
        }
    }
}

/// One menu item: title, shortcut and enablement all come from MenuRules.
/// A View so SwiftUI observation re-evaluates enablement as the model moves.
private struct CommandButton: View {
    let model: AppModel
    let command: MenuCommand
    let title: String
    let perform: @MainActor (MenuCommand) -> Void
    /// Set only by the main-window Go menu, which renumbers its items.
    var shortcut: KeyboardShortcut?? = nil

    var body: some View {
        Button(title) { perform(command) }
            .keyboardShortcut(shortcut ?? MenuRules.shortcut(for: command))
            .disabled(!MenuRules.isEnabled(command, in: MenuState(model: model)))
    }
}
