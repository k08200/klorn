import AppKit
import Foundation
import SwiftUI
// @preconcurrency: the UNUserNotificationCenterDelegate completion handlers are
// annotated @Sendable in the macOS 26 SDK but not in the macOS 15 SDK the CI
// runner builds against, so a signature that satisfies one rejects the other.
// Importing preconcurrency lets one signature compile on both.
@preconcurrency import UserNotifications

/// Entry point. `--self-check` runs the verification harness and exits (so tests
/// work on a Command Line Tools toolchain with no XCTest); otherwise the app
/// launches as a standard app: a main window and a Dock icon (founder decision
/// 2026-10-15).
@main
enum Entry {
    static func main() {
        if CommandLine.arguments.contains("--self-check") {
            exit(runSelfChecksBlocking() ? 0 : 1)
        }
        #if DEBUG
        if let i = CommandLine.arguments.firstIndex(of: "--enter-live-check") {
            MainActor.assumeIsolated { EnterLiveCheck.run(Array(CommandLine.arguments.dropFirst(i + 1))) }
        }
        #endif
        // Design tooling: render the real surfaces to PNG and exit. Screen
        // capture is unavailable in some environments, and judging a UI change
        // by reading its diff does not work.
        if let i = CommandLine.arguments.firstIndex(of: "--render-previews") {
            let dir = CommandLine.arguments.count > i + 1
                ? CommandLine.arguments[i + 1] : "./previews"
            exit(MainActor.assumeIsolated { PreviewRender.run(outputDir: dir) } ? 0 : 1)
        }
        // Single instance: a second copy would poll and post every banner
        // twice. If Klorn is already running (e.g. `open -n`), hand focus to
        // it and exit instead of launching a duplicate.
        if let existing = existingInstance() {
            existing.activate()
            return
        }
        // A standard app: Dock icon and Cmd+Tab, always (AppRules).
        NSApplication.shared.setActivationPolicy(AppRules.activationPolicy)
        KlornApp.main()
    }

    /// The already-running Klorn, if any (excludes this process). nil for an
    /// unbundled `swift run` (no bundle id) so the dev loop never self-blocks.
    private static func existingInstance() -> NSRunningApplication? {
        guard let bundleID = Bundle.main.bundleIdentifier else { return nil }
        return NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
            .first { $0.processIdentifier != ProcessInfo.processInfo.processIdentifier }
    }

    /// Pure decision for the self-check: defer to an existing instance only for
    /// a real bundle with another copy already running.
    nonisolated static func shouldDeferToExistingInstance(
        bundleID: String?, otherInstanceCount: Int
    ) -> Bool {
        bundleID != nil && otherInstanceCount > 0
    }
}

/// Owns the model, the windows and the banner wiring, driving the app's
/// lifecycle. They live here (not in the SwiftUI `App`) so the poll loop runs
/// from launch whether or not a window is open.
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    let model = AppModel()
    private var router: WindowRouter?
    private var alerter: PushAlerter?
    private var hotKey: HotKey?
    private var settingsOpener: SettingsOpener?
    private var mainWindow: MainWindowController?
    private var composeWindow: ComposeWindowController?
    private var onboarding: OnboardingWindowController?
    /// The native shell's menu routes (W3-mac-shell, `MenusV3.swift`).
    let shellRouter = ShellMenuRouter()
    /// Quick Ask (W3-mac-shell): built on first use.
    private var quickAsk: QuickAskPanelController?
    /// Read from the launch Apple event before it is gone (see
    /// `applicationWillFinishLaunching`).
    private var loginLaunch = false

    /// OAuth deep-link relay: the browser bounces `klorn://oauth-callback?code=…`
    /// back to us; the code goes to the RelayInbox where the sign-in loop
    /// exchanges it for the JWT. Structural defense against active login-CSRF
    /// (security audit 2026-07-20) — the JWT is never parked for polling.
    ///
    /// Account-link hand-off: `klorn://link-complete?h=…` carries a parked
    /// consent that the model attaches with this app's own session (or the
    /// next one, when none is restored yet). Never logged: the handle is a
    /// one-time secret until spent.
    func application(_ application: NSApplication, open urls: [URL]) {
        for url in urls {
            if let code = AuthFlow.relayCode(from: url) {
                RelayInbox.deposit(code)
            } else if let handle = AuthFlow.linkHandle(from: url) {
                Task { await model.completeLink(handle: handle) }
            }
        }
    }

    /// A tapped banner lands on the mail it announced; a button (Reply,
    /// Later, Done, Join) does what it says (WindowRouter).
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let identifier = response.notification.request.identifier
        // Plain strings, read here: neither the response nor its userInfo
        // is Sendable, so neither crosses into the main-actor task.
        let actionIdentifier = response.actionIdentifier
        let info = BannerActions.stringInfo(response.notification.request.content.userInfo)
        // The click's receipt, worked out here from plain strings (none for a
        // summary or another app's banner); reported fire-and-forget.
        let receipt = NotificationReceiptRules.event(forAction: response.actionIdentifier)
            .flatMap { NotificationReceiptRules.receipt(forIdentifier: identifier, event: $0) }
        // Hop the (main-actor) UI work off, then tell the system we're done.
        // The handler is called here rather than inside the Task because it is
        // not Sendable under every SDK we build against, and it only signals
        // "delivery handled" — opening the window does not need to precede it.
        Task { @MainActor [weak self] in
            if let receipt { self?.model.receipts.report(receipt) }
            self?.router?.handleNotificationResponse(
                identifier: identifier, actionIdentifier: actionIdentifier, info: info)
        }
        completionHandler()
    }

    /// Banners posted while Klorn is frontmost still show: the main window
    /// may be on another section, and a PUSH is exactly the interrupt the
    /// user asked for.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler:
            @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .sound])
    }

    /// The launch event is only current here, before didFinishLaunching.
    func applicationWillFinishLaunching(_ notification: Notification) {
        let event = NSAppleEventManager.shared().currentAppleEvent
        loginLaunch = AppRules.isLoginLaunch(
            eventID: event?.eventID,
            propData: event?.paramDescriptor(forKeyword: keyAEPropData)?.enumCodeValue)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(AppRules.activationPolicy)
        RetiredFiles.removePillTrace()
        // Appearance: system by default, or the Preferences override. Set
        // before any window draws so the first frame is already themed.
        NSApp.appearance = model.settings.appearance.nsAppearance
        model.settings.onAppearanceChanged = { choice in
            NSApp.appearance = choice.nsAppearance
        }
        // Claim notification taps before the first banner can be posted.
        if PushNotifier.isAvailable {
            UNUserNotificationCenter.current().delegate = self
        }
        // The banner buttons (Reply / Later / Done, Join), before any banner,
        // and again in the new language after an in-app language change.
        SystemPushNotifier.registerCategories()
        model.settings.onLanguageChanged = { SystemPushNotifier.registerCategories() }
        // Settings scene (M0): one opener for the shell, the in-app
        // Preferences buttons, and anything else outside SwiftUI's own ⌘,.
        let opener = SettingsOpener()
        settingsOpener = opener
        // An import shows its progress in Settings › Accounts (D7).
        model.driveImport.onImportStarted = { [weak opener] in
            UserDefaults.standard.set(SettingsTab.accounts.rawValue, forKey: SettingsTab.storageKey)
            opener?.open()
        }
        let mainWindow = MainWindowController(model: model)
        self.mainWindow = mainWindow
        let router = WindowRouter(model: model, mainWindow: mainWindow)
        router.openSettings = { [weak opener] in opener?.open() }
        mainWindow.actionsProvider = { [weak router] in router?.makeActions() }
        self.router = router
        // Compose window (M5): the model's composer state drives it.
        let composeWindow = ComposeWindowController(model: model)
        model.onComposePresentationChanged = { [weak composeWindow] in composeWindow?.sync() }
        self.composeWindow = composeWindow
        // PUSH mail is announced with macOS banners (founder decision
        // 2026-10-15); a tap routes through `router`.
        let alerter = PushAlerter(model: model)
        self.alerter = alerter
        model.onNewPush = { [weak alerter] items in alerter?.handleNewPush(items) }
        // Urgent mail held during quiet hours comes back as one summary.
        model.onHeldSummary = { [weak alerter] items in alerter?.handleHeldSummary(items) }
        // Urgent mail that arrived while Klorn was quit: one summary too (N6).
        model.onClosedSummary = { [weak alerter] items in alerter?.handleHeldSummary(items, kind: .whileClosed) }
        // Urgent mail held while the server's gate gave no answer: one summary.
        model.onDelayedSummary = { [weak alerter] items in alerter?.handleHeldSummary(items, kind: .delayed) }
        // A banner waiting only for macOS's permission prompt: VoiceOver now.
        model.onVoiceOverOnly = { [weak alerter] message in alerter?.announceOnly(message) }
        // The Dock badge: Today's "Needs you now" mail still unread (N4). Not
        // an interrupt, so quiet hours leave it alone; the Settings switch hides it.
        // Under the native shell it is the ONE number, the server's
        // needsYouCount (shell-ia §8.2, `NeedsYouRules.dockCount`).
        let applyDockBadge = { [weak model] in
            guard let model else { return }
            if model.nativeChrome {
                NSApp.dockTile.badgeLabel = DockBadge.label(
                    count: NeedsYouRules.dockCount(
                        native: true, needsYou: model.shell.needsYou, legacy: model.dockBadgeCount),
                    enabled: model.settings.showDockBadge)
                return
            }
            NSApp.dockTile.badgeLabel = DockBadge.label(
                count: model.dockBadgeCount, enabled: model.settings.showDockBadge)
        }
        model.onDockBadgeCountChanged = { _ in applyDockBadge() }
        model.settings.onDockBadgeChanged = { _ in applyDockBadge() }
        model.shell.onNeedsYouCountChanged = { applyDockBadge() }
        // Needs you is read every minute while the native shell is on.
        model.shell.startPolling(
            isActive: { [weak model] in model?.phase == .signedIn && model?.nativeChrome == true },
            language: { L10n.activeLocale.identifier })
        // Sign-out (and a rejected session, which signs out) drops the queue:
        // the count reports 0 and the badge goes.
        // A meeting entering its lead window is a banner too (the floating
        // meeting card was removed, 2026-10-15: no floating Klorn surfaces).
        model.onMeetingSoon = { [weak alerter] event in alerter?.handleMeetingSoon(event) ?? false }
        // Sign-out (or another account signing in): the banners still show
        // the account that left. Take them down with the session.
        model.onSessionEnded = { [weak model] in
            model?.pushNotifier.clearAll()
        }
        // The native shell's per-account state goes with the session too:
        // Needs you, the history and Quick Ask's conversation (W3-mac-shell).
        let clearBanners = model.onSessionEnded
        model.onSessionEnded = { [weak model, weak self] in
            clearBanners?()
            self?.quickAsk?.hide()
            model?.shell.reset()
        }
        // No account yet: the onboarding window. Signing in there continues
        // into the main window.
        let onboarding = OnboardingWindowController(model: model) { [weak router] in
            router?.openMainWindow()
        }
        self.onboarding = onboarding
        router.onboarding = onboarding
        router.launch(loginLaunch: loginLaunch)

        // Global shortcut (default ⌥⌘K, user-configurable in Settings): raise
        // and focus the main window; when it is already frontmost, hide Klorn.
        // Under the native shell with Quick Ask on (the default) it toggles
        // Quick Ask instead (W3-mac-shell, `QuickAskRules.hotKeyAction`).
        let key = HotKey(onFire: { [weak self] in self?.handleGlobalShortcut() })
        key.register(model.settings.shortcut)
        hotKey = key
        // Re-register live when the user records a new shortcut.
        model.settings.onShortcutChanged = { [weak key] shortcut in key?.register(shortcut) }
        // Suspend the hotkey while the recorder captures, so re-recording the
        // currently-bound chord reaches the recorder instead of firing.
        model.settings.onShortcutRecordingChanged = { [weak key, weak self] recording in
            guard let key else { return }
            if recording {
                key.unregister()
            } else if let self {
                key.register(self.model.settings.shortcut)
            }
        }

        // The v3 menus' routes (inert while the native shell is off).
        shellRouter.ensureMainWindow = { [weak self] in self?.ensureMainWindow() }
        shellRouter.openQuickAsk = { [weak self] in self?.askKlorn() }
        shellRouter.openSettings = { [weak opener] tab in
            UserDefaults.standard.set(tab.rawValue, forKey: SettingsTab.storageKey)
            opener?.open()
        }

        model.start()
    }

    // MARK: Quick Ask and the Dock menu (W3-mac-shell)

    /// ⌥⌘K: Quick Ask under the native shell with the switch on, else the
    /// shipped raise / hide. Quick Ask needs a session; signed out, the
    /// window comes forward instead.
    private func handleGlobalShortcut() {
        let action = QuickAskRules.hotKeyAction(
            native: model.nativeChrome, quickAskEnabled: model.settings.quickAskEnabled,
            panelVisible: quickAsk?.isVisible ?? false,
            mainWindowFrontmost: mainWindow?.isFrontmost ?? false)
        switch action {
        case .showQuickAsk where model.phase == .signedIn:
            quickAskController().show()
        case .hideQuickAsk:
            quickAsk?.hide()
        case .showQuickAsk, .raise, .hide:
            router?.handleHotKey()
        }
    }

    /// "Ask Klorn…" from a menu or the Dock: Quick Ask when it is on, else
    /// the main window's Assistant panel.
    private func askKlorn() {
        if model.nativeChrome, model.settings.quickAskEnabled, model.phase == .signedIn {
            quickAskController().show()
        } else {
            ensureMainWindow()
            model.showAssistantPanel = true
        }
    }

    private func quickAskController() -> QuickAskPanelController {
        if let quickAsk { return quickAsk }
        let controller = QuickAskPanelController(model: model)
        controller.onContinue = { [weak self] in self?.continueQuickAsk() }
        quickAsk = controller
        return controller
    }

    /// ⌘↩ / "Review in Klorn": the main window with the Assistant panel on
    /// the same conversation. Anything to approve is reviewed there.
    private func continueQuickAsk() {
        quickAsk?.hide()
        let store = model.shell.quickAsk
        if let id = store.conversationId {
            model.adoptChatConversation(id: id, messages: store.messages)
        }
        NSApp.activate()
        router?.openMainWindow()
        model.showAssistantPanel = true
        store.startOver()
    }

    /// The Dock icon's menu (native shell only; nil keeps the system's).
    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        let items = DockMenuRules.items(
            native: model.nativeChrome, signedIn: model.phase == .signedIn,
            current: model.today?.current, next: model.today?.nextEvent,
            needsYouCount: model.shell.needsYou?.needsYouCount,
            timeLabel: { eventTimeLabel(startISO: $0.startTime, endISO: $0.endTime, allDay: $0.allDay) })
        return DockMenuBuilder.menu(
            items,
            actions: DockMenuActions(
                join: { NSWorkspace.shared.open($0) },
                newMail: { [weak self] in
                    NSApp.activate()
                    self?.model.showCompose = true
                },
                askKlorn: { [weak self] in self?.askKlorn() },
                today: { [weak self] in
                    guard let self else { return }
                    NSApp.activate()
                    self.ensureMainWindow()
                    self.model.navigate(to: .today)
                }))
    }

    /// Remembered so a launch at login can bring the window back (AppRules).
    func applicationWillTerminate(_ notification: Notification) {
        model.settings.mainWindowOpenAtQuit = model.mainWindowOpen
    }

    /// App-menu dispatch (M1). Every case is an existing action; commands
    /// that need the main window open it first.
    func perform(_ command: MenuCommand) {
        switch command {
        case .compose:
            // The composer is its own window (M5) and needs no full view
            // under it; ⌘N on an open composer brings it forward.
            model.showCompose = true
        case .find:
            ensureMainWindow()
            if !model.listMode.hasSearchField { model.go(to: .inbox) }
            // The search field lives in Mail; the main window may be elsewhere.
            model.navigate(to: .mail)
            model.searchFocusPending = true
        case .go(let mode):
            ensureMainWindow()
            model.go(to: mode)
        case .section(let section):
            ensureMainWindow()
            model.navigate(to: section)
        case .reply:
            model.requestReply()
        case .dismiss:
            // Done: archive for a mail with the clean-up flag on (decision 8).
            guard let item = model.menuTargetItem else { return }
            Task { await model.done(item) }
        case .cleanUp(let entry):
            guard let item = model.menuTargetItem else { return }
            Task { await model.cleanUp(item, entry) }
        case .moveTo(let tier):
            guard let item = model.menuTargetItem else { return }
            Task { await model.setTier(item, to: tier) }
        case .importToDrive:
            // The open panel first; nothing is read unless the user picks something.
            Task { await model.driveImport.chooseAndImport() }
        }
    }

    /// Open the main window only if it isn't already up.
    private func ensureMainWindow() {
        if !model.isFullViewOpen { router?.openMainWindow() }
    }

    /// Closing the main window must never quit Klorn: the poll loop and the
    /// banners are the app, the window is only a view of it. Explicit so it
    /// never depends on SwiftUI's scene-derived default.
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        AppRules.terminatesAfterLastWindowClosed
    }

    /// Dock click, or Finder/Dock re-open of a running Klorn (LaunchServices
    /// sends reopen instead of spawning a second process): show the window.
    func applicationShouldHandleReopen(
        _ sender: NSApplication, hasVisibleWindows flag: Bool
    ) -> Bool {
        router?.reopen()
        return false
    }
}

/// SwiftUI owns the Settings window (M0) and the app menus (M1). The main
/// window is AppKit (`MainWindowController`), not a scene.
struct KlornApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate

    var body: some Scene {
        Settings {
            SettingsRoot().environment(appDelegate.model)
        }
        .commands {
            KlornCommands(model: appDelegate.model, router: appDelegate.shellRouter) { [appDelegate] command in
                appDelegate.perform(command)
            }
        }
    }
}
