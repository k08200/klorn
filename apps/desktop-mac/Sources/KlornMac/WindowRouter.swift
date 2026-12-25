import AppKit
import Carbon.HIToolbox
import Foundation

/// Klorn on Mac is a standard app (founder decision 2026-10-15, superseding
/// FD-5 "the pill stays" and the older Cmd+Tab compromise): one main window
/// plus a Dock icon, with PUSH mail announced by macOS notification banners.
/// These are the app-level rules, pure so the self-check pins them.
enum AppRules {
    /// Always `.regular`: Dock icon and Cmd+Tab whether or not a window is
    /// open. There is no ambient, Dock-less state anymore.
    static let activationPolicy: NSApplication.ActivationPolicy = .regular

    /// Closing the last window never quits: the poll loop and the PUSH
    /// banners keep working with no window open. ⌘Q quits.
    static let terminatesAfterLastWindowClosed = false

    /// What a launch opens.
    enum LaunchAction: Equatable {
        case onboarding
        case mainWindow(activate: Bool)
        case none
    }

    /// Launch-at-login decision (documented in apps/desktop-mac/README.md):
    /// a login launch must not steal focus, so it opens nothing — unless the
    /// main window was open when Klorn last quit, in which case it comes back
    /// without taking focus. Any other launch is the user opening the app:
    /// the main window when signed in, onboarding when not.
    static func launchAction(
        signedIn: Bool, loginLaunch: Bool, mainWindowOpenAtQuit: Bool
    ) -> LaunchAction {
        if loginLaunch {
            return signedIn && mainWindowOpenAtQuit ? .mainWindow(activate: false) : .none
        }
        return signedIn ? .mainWindow(activate: true) : .onboarding
    }

    /// Whether the launch Apple event says "launched as a login item".
    /// `SMAppService.mainApp` login launches carry it, as legacy login items
    /// did. Pure for testing.
    static func isLoginLaunch(eventID: AEEventID?, propData: OSType?) -> Bool {
        eventID == AEEventID(kAEOpenApplication) && propData == OSType(keyAELaunchedAsLogInItem)
    }

    /// What ⌥⌘K does.
    enum HotKeyAction: Equatable { case raise, hide }

    /// Raise and focus the main window; if it is already frontmost, hide
    /// the app (NSApp.hide) — the same press puts Klorn away again.
    static func hotKeyAction(mainWindowFrontmost: Bool) -> HotKeyAction {
        mainWindowFrontmost ? .hide : .raise
    }
}

/// The main window's open/close surface, behind a seam so the routing is
/// testable without a window server.
@MainActor
protocol MainWindowPresenting: AnyObject {
    func open(activate: Bool)
    func close()
    var isFrontmost: Bool { get }
}

/// The onboarding window, behind the same kind of seam.
@MainActor
protocol OnboardingPresenting: AnyObject {
    func open()
}

/// Every "show me Klorn" entry point lands here: launch, Dock click or
/// Finder reopen, ⌥⌘K, a tapped banner, and the shell's own actions.
@MainActor
final class WindowRouter {
    private let model: AppModel
    private let mainWindow: any MainWindowPresenting
    var onboarding: (any OnboardingPresenting)?
    /// Opens the Settings window (wired to `SettingsOpener`).
    var openSettings: () -> Void = {}
    /// Hides the app (NSApp.hide); a seam for the harness.
    var hideApp: () -> Void = { NSApp.hide(nil) }
    /// Opens a meeting's join link (a banner's Join); a seam for the harness.
    var openURL: (URL) -> Void = { NSWorkspace.shared.open($0) }

    init(model: AppModel, mainWindow: any MainWindowPresenting) {
        self.model = model
        self.mainWindow = mainWindow
    }

    func openMainWindow(activate: Bool = true) {
        mainWindow.open(activate: activate)
    }

    func launch(loginLaunch: Bool) {
        switch AppRules.launchAction(
            signedIn: model.phase == .signedIn, loginLaunch: loginLaunch,
            mainWindowOpenAtQuit: model.settings.mainWindowOpenAtQuit)
        {
        case .onboarding: onboarding?.open()
        case .mainWindow(let activate): openMainWindow(activate: activate)
        case .none: break
        }
    }

    /// Dock click, Finder double-click of a running Klorn, or ⌥⌘K raising:
    /// onboarding while it is open, else the main window.
    func reopen() {
        switch OnboardingRules.reopenTarget(onboardingOpen: model.onboardingWindowOpen) {
        case .onboarding: onboarding?.open()
        case .fullView: openMainWindow()
        }
    }

    func handleHotKey() {
        switch AppRules.hotKeyAction(mainWindowFrontmost: mainWindow.isFrontmost) {
        case .raise: reopen()
        case .hide: hideApp()
        }
    }

    /// Show one item in the main window's reading pane: the single in-app
    /// answer to "open this", shared by the shell and the banners.
    func openInApp(_ item: FirewallItem) {
        openMainWindow()
        // The window may be on Today or another section: bring Mail forward
        // on a facet that lists the item (M4b).
        model.revealInMail(item)
        Task { await model.select(item) }
    }

    /// Every banner response (2026-11-17): the banner itself is a tap; a
    /// button acts on the mail or meeting it names (`PushNotifier.responseAction`).
    /// Reply opens the mail with the composer: nothing is sent from a
    /// notification. Later and Done run in the background; a failure opens
    /// the window on the action notice, never silently.
    func handleNotificationResponse(identifier: String, actionIdentifier: String, info: [String: String]) {
        let action = PushNotifier.responseAction(
            identifier: identifier, actionIdentifier: actionIdentifier, info: info,
            isKnownItem: { self.model.knownItem(id: $0) != nil })
        if case .tap = action { return handleNotificationTap(identifier: identifier) }
        if case .join(let url) = action { return openURL(url) }
        // Mail buttons need the session they act for.
        guard model.phase == .signedIn else { return reopen() }
        switch action {
        case .reply(let itemID):
            guard let item = model.knownItem(id: itemID) else {
                // Cold launch: the tap path parks the mail until the first
                // sync; the composer rides along with it.
                handleNotificationTap(identifier: identifier)
                model.pendingRevealOpensReply = model.pendingRevealItemID == itemID
                return
            }
            openInApp(item)
            model.requestReply(to: item)
        case .later(let itemID, let emailID):
            Task { [weak self] in
                guard let failure = await self?.model.remindLaterFromBanner(emailID: emailID) else { return }
                self?.showBannerActionFailure(itemID: itemID, failure)
            }
        case .done(let itemID):
            Task { [weak self] in
                guard let failure = await self?.model.dismissFromBanner(itemID: itemID) else { return }
                self?.showBannerActionFailure(itemID: itemID, failure)
            }
        case .copyVerificationCode(let emailID):
            Task { [weak self] in
                guard let self, let failure = await model.copyVerificationCode(emailID: emailID) else { return }
                self.showBannerActionFailure(itemID: "", failure)
            }
        case .enterVerificationCode(let emailID):
            // Asked at the click: a background button leaves it in front.
            let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
            Task { [weak self] in
                guard let self,
                      let failure = await model.enterVerificationCode(emailID: emailID, front: front) else { return }
                self.showBannerActionFailure(itemID: "", failure)
            }
        case .tap, .join:
            return
        }
    }

    /// A background button failed: bring the window forward on that mail
    /// (or the window alone), where the action notice says what went wrong.
    private func showBannerActionFailure(itemID: String, _ failure: String) {
        Log.app.notice("banner action failed; showing the notice")
        if let item = model.knownItem(id: itemID) { openInApp(item) } else { openMainWindow() }
        if model.actionError == nil { model.showActionError(failure) }
    }

    /// A tapped banner lands on the mail it announced; if that mail is gone
    /// from the queue the main window still opens — a tap never does nothing.
    func handleNotificationTap(identifier: String) {
        // One lookup, reused: the item found while routing is the item we
        // open (the list on screen, or the all-inbox snapshot banners use).
        let queue = model.queue
        var found: FirewallItem?
        let action = PushNotifier.tapAction(identifier: identifier) { id in
            found = self.model.knownItem(id: id)
            return found != nil
        }
        switch action {
        case .ignore:
            return  // not ours — never claim another app's notification
        case .open:
            if let item = found { openInApp(item) } else { openMainWindow() }
        case .openApp:
            openMainWindow()
            // Cold launch: no queue yet, so the mail cannot be known. Open it
            // when the first sync lands instead of dropping the tap.
            if queue == nil, let id = PushNotifier.itemID(fromNotificationIdentifier: identifier) {
                model.pendingRevealItemID = id
                // A plain tap opens the mail only (a Reply sets this after).
                model.pendingRevealOpensReply = false
            }
        case .openMeeting:
            // The calendar shows the day's events with their join links.
            openMainWindow()
            model.navigate(to: .calendar)
        case .openToday:
            // A summary (held mail, or a burst's "+N more"): Today lists the
            // mail it counts.
            openMainWindow()
            model.navigate(to: .today)
        }
    }

    /// The main window shell's actions.
    func makeActions() -> ShellActions {
        ShellActions(
            onSignIn: { [weak self] in guard let self else { return }; Task { await self.model.signIn() } },
            onSignOut: { [weak self] in self?.model.signOut() },
            onOpenInApp: { [weak self] item in self?.openInApp(item) },
            onOpenTier: { [weak self] tier in
                guard let self else { return }
                self.model.showTier(tier)
                self.openMainWindow()
            },
            onOpenFull: { [weak self] in self?.openMainWindow() },
            onOpenProposals: { [weak self] in
                guard let self else { return }
                self.model.listMode = .proposals
                self.openMainWindow()
            },
            onDismiss: { [weak self] item in guard let self else { return }; Task { await self.model.done(item) } },
            onSnooze: { [weak self] item, option in
                guard let self else { return }
                Task { await self.model.snooze(item, until: option.resurface()) }
            },
            onSetTier: { [weak self] item, tier in
                guard let self else { return }
                Task { await self.model.setTier(item, to: tier) }
            },
            onPinSender: { [weak self] item, tier in
                guard let self else { return }
                Task { await self.model.pinSender(item, to: tier) }
            },
            onUnpinSender: { [weak self] item in
                guard let self else { return }
                Task { await self.model.unpinSender(item) }
            },
            onSelect: { [weak self] item in guard let self else { return }; Task { await self.model.select(item) } },
            onOpenPreferences: { [weak self] in self?.openSettings() },
            onQuit: { NSApplication.shared.terminate(nil) },
            onCleanUp: { [weak self] item, entry in
                guard let self else { return }
                Task { await self.model.cleanUp(item, entry) }
            })
    }
}
