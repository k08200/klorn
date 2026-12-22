import Foundation
import Observation

/// The redesigned shell's own state (W3-mac-shell): the Needs-you list and
/// its one number, the sidebar's shown/hidden state, the section history
/// behind Go ▸ Back / Forward, and the menu-action registry the Mail,
/// Calendar and Assistant screens plug into. Owned by `AppModel.shell`.
/// Every piece is inert while the native shell is off (`nativeChrome`).
@MainActor
@Observable
final class ShellStore {
    private let api: APIClient
    /// The last answer; nil until the first one (and after sign-out).
    private(set) var needsYou: NeedsYouResponse?
    /// The last read failed. The previous list (if any) stays on screen.
    private(set) var needsYouFailed = false
    private(set) var needsYouLoading = false
    /// Today's "N more" was pressed: every row shows.
    var needsYouExpanded = false
    /// View ▸ Hide Sidebar (⌃⌘S). Session-scoped like the Assistant panel.
    var sidebarHidden = false
    /// Go ▸ Back / Forward over the main window's sections.
    private(set) var history = NavHistory()
    /// What the active screens can do from the menu bar (`MenuActions`).
    let menuActions = MenuActionRegistry()
    /// Quick Ask's conversation (`QuickAsk/QuickAskStore.swift`).
    let quickAsk: QuickAskStore
    /// The organization behind the sidebar's Team view (`SidebarOrg.swift`).
    let org: SidebarOrgStore

    /// A 401: the session is over (the model signs out).
    @ObservationIgnored var onUnauthorized: (() -> Void)?
    /// Fired when the one number changes (the Dock badge listens).
    @ObservationIgnored var onNeedsYouCountChanged: (() -> Void)?
    @ObservationIgnored private var pollTask: Task<Void, Never>?
    /// Bumped by `reset()`: an answer for an older session is dropped.
    @ObservationIgnored private var generation = 0

    init(api: APIClient) {
        self.api = api
        self.quickAsk = QuickAskStore(api: api)
        self.org = SidebarOrgStore(api: api)
        quickAsk.onUnauthorized = { [weak self] in self?.onUnauthorized?() }
        org.onUnauthorized = { [weak self] in self?.onUnauthorized?() }
    }

    /// Read the list once. `language` is the app language code.
    func refreshNeedsYou(language: String) async {
        let started = generation
        needsYouLoading = true
        defer { if started == generation { needsYouLoading = false } }
        do {
            let response: NeedsYouResponse = try await api.get(
                NeedsYouRules.requestPath(language: language), as: NeedsYouResponse.self)
            guard started == generation else { return }
            let changed = response.needsYouCount != needsYou?.needsYouCount
            needsYou = response
            needsYouFailed = false
            if changed { onNeedsYouCountChanged?() }
        } catch APIError.unauthorized {
            guard started == generation else { return }
            onUnauthorized?()
        } catch {
            guard started == generation else { return }
            needsYouFailed = true
            Log.app.debug("needs-you read failed: \(String(describing: error), privacy: .private)")
        }
    }

    /// Re-read every minute while `isActive` (signed in, native shell on)
    /// says so. Idempotent: a second call keeps the running loop.
    func startPolling(
        isActive: @escaping @MainActor @Sendable () -> Bool,
        language: @escaping @MainActor @Sendable () -> String
    ) {
        guard pollTask == nil else { return }
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                if isActive() { await self?.refreshNeedsYou(language: language()) }
                try? await Task.sleep(nanoseconds: NeedsYouRules.refreshSeconds * 1_000_000_000)
            }
        }
    }

    func stopPolling() {
        pollTask?.cancel()
        pollTask = nil
    }

    /// Sign-out or another account signing in: nothing of the last session
    /// may show (the Dock badge goes with it).
    func reset() {
        generation &+= 1
        let hadCount = needsYou != nil
        needsYou = nil
        needsYouFailed = false
        needsYouLoading = false
        needsYouExpanded = false
        history = NavHistory()
        quickAsk.reset()
        org.reset()
        if hadCount { onNeedsYouCountChanged?() }
    }

    /// Record an arrival at `section` (the sidebar, ⌘1–4, a deep link).
    func recordVisit(_ section: NavSection) { history.visit(section) }

    /// Step back/forward; returns the section to show, or nil at the end.
    func stepBack() -> NavSection? { history.back() }
    func stepForward() -> NavSection? { history.forward() }

    /// Self-check / render seam: a list without the network.
    func seedNeedsYouForCheck(_ response: NeedsYouResponse?) {
        needsYou = response
        onNeedsYouCountChanged?()
    }
}

/// Back/forward over sections, the browser model: a new visit drops the
/// forward stack. Pure value type, pinned by the self-check.
struct NavHistory: Equatable, Sendable {
    private(set) var behind: [NavSection] = []
    private(set) var current: NavSection?
    private(set) var ahead: [NavSection] = []
    /// The most steps kept behind.
    static let limit = 50

    var canGoBack: Bool { !behind.isEmpty }
    var canGoForward: Bool { !ahead.isEmpty }

    mutating func visit(_ section: NavSection) {
        guard section != current else { return }
        if let current { behind.append(current) }
        if behind.count > Self.limit { behind.removeFirst(behind.count - Self.limit) }
        current = section
        ahead = []
    }

    mutating func back() -> NavSection? {
        guard let previous = behind.popLast() else { return nil }
        if let current { ahead.append(current) }
        current = previous
        return previous
    }

    mutating func forward() -> NavSection? {
        guard let next = ahead.popLast() else { return nil }
        if let current { behind.append(current) }
        current = next
        return next
    }
}
