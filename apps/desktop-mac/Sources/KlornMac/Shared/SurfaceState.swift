import SwiftUI

/// What a mail surface can be (productization plan, macOS M6). The loading
/// skeleton is for loading only; signed out, signing in, offline and failed
/// are their own states with a title, one line and one action.
enum SurfaceState: Equatable, Sendable {
    case signedOut
    case signingIn
    case loading
    /// The server could not be reached and there is nothing to show.
    case offline
    /// The server answered with an error and there is nothing to show.
    case failed(String)
    case ready
}

/// A notice over content that is on screen but no longer fresh.
enum ConnectionNotice: Equatable, Sendable {
    case offline
    case stale
}

/// Pure state → view rules, pinned by the self-check.
enum SurfaceStateRules {
    static func state(
        phase: AppModel.Phase, hasQueue: Bool, loadError: String?, offline: Bool
    ) -> SurfaceState {
        switch phase {
        case .signedOut: return .signedOut
        case .signingIn: return .signingIn
        case .signedIn:
            if hasQueue { return .ready }
            guard let loadError else { return .loading }
            return offline ? .offline : .failed(loadError)
        }
    }

    /// The "sorting every message into its lane" skeleton: loading, only.
    static func showsSkeleton(_ state: SurfaceState) -> Bool {
        state == .loading
    }

    /// States that replace the content with a message and an action.
    static func isBlocking(_ state: SurfaceState) -> Bool {
        state != .loading && state != .ready
    }

    /// The banner over loaded content whose refresh is failing. Never over a
    /// blocking state, which already says what is wrong.
    static func notice(
        phase: AppModel.Phase, hasQueue: Bool, loadError: String?, offline: Bool
    ) -> ConnectionNotice? {
        guard phase == .signedIn, hasQueue, loadError != nil else { return nil }
        return offline ? .offline : .stale
    }

    /// The `URLError` codes that mean this Mac has no usable network.
    /// Timeouts, TLS failures and the rest mean the server could not be
    /// reached, which is a failure, not "offline".
    static let offlineCodes: Set<Int> = Set([
        URLError.Code.notConnectedToInternet, .networkConnectionLost, .cannotFindHost,
        .dnsLookupFailed, .dataNotAllowed, .internationalRoamingOff,
    ].map(\.rawValue))

    enum FailureKind: Equatable { case offline, failed, ignored }

    /// Classify a failed request. A cancelled request (a superseded task)
    /// is no failure at all; a transport error with no code (bad URL,
    /// non-HTTP answer) and every HTTP error is a plain failure.
    static func failureKind(_ error: Error) -> FailureKind {
        guard case APIError.transport(_, let code) = error, let code else { return .failed }
        if code == URLError.Code.cancelled.rawValue { return .ignored }
        return offlineCodes.contains(code) ? .offline : .failed
    }

    enum CancelledLoadRecovery: Equatable { case none, retry, fail }

    /// What a cancelled load needs. With mail on screen or an error already
    /// showing, nothing: the surface has a state. With neither it would sit
    /// on "loading", so load once more, then fall back to the failed state.
    static func cancelledLoadRecovery(
        hasQueue: Bool, hasError: Bool, retried: Bool
    ) -> CancelledLoadRecovery {
        guard !hasQueue, !hasError else { return .none }
        return retried ? .fail : .retry
    }

    static func isOffline(_ error: Error) -> Bool {
        failureKind(error) == .offline
    }

    /// One load at a time from the retry controls.
    static func mayRetry(isLoading: Bool) -> Bool {
        !isLoading
    }
}

extension AppModel {
    var surfaceState: SurfaceState {
        SurfaceStateRules.state(
            phase: phase, hasQueue: queue != nil, loadError: loadError, offline: loadOffline)
    }

    var connectionNotice: ConnectionNotice? {
        SurfaceStateRules.notice(
            phase: phase, hasQueue: queue != nil, loadError: loadError, offline: loadOffline)
    }
}

extension ConnectionNotice {
    var icon: String {
        switch self {
        case .offline: "wifi.slash"
        case .stale: "exclamationmark.arrow.triangle.2.circlepath"
        }
    }

    var message: String {
        switch self {
        case .offline: L("banner.offline")
        case .stale: L("banner.stale")
        }
    }
}

/// The one button look of the state and onboarding views: a flat fill on
/// the control radius. `prominent` is the single primary action.
struct SolidButtonStyle: ButtonStyle {
    var prominent = true
    var fullWidth = false
    /// The 24pt size, for a row of small controls (the reader's actions).
    var compact = false
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(compact ? Theme.Typo.label.weight(.semibold) : Theme.Typo.body.weight(.semibold))
            .foregroundStyle(prominent ? Theme.onAccentSolid : Theme.text)
            .padding(.horizontal, compact ? Theme.s3 : Theme.s4)
            .frame(maxWidth: fullWidth ? .infinity : nil, minHeight: compact ? 24 : 32)
            .background(
                prominent ? Theme.accentSolid : Theme.surfaceRaised,
                in: RoundedRectangle(cornerRadius: Theme.Radius.control))
            .overlay(
                RoundedRectangle(cornerRadius: Theme.Radius.control)
                    .strokeBorder(prominent ? Color.clear : Theme.line))
            .contentShape(RoundedRectangle(cornerRadius: Theme.Radius.control))
            .opacity(isEnabled ? (configuration.isPressed ? 0.8 : 1) : 0.5)
    }
}

/// The sign-in choices: Google always, then whatever else the server
/// offers. Every button is an existing entry point (`AppModel.signIn`).
struct SignInButtons: View {
    @Environment(AppModel.self) private var model
    var fullWidth = false

    var body: some View {
        VStack(spacing: Theme.s2) {
            // Provider buttons follow the providers' own branding (M5).
            Button(L("auth.continueGoogle")) { Task { await model.signIn() } }
                .buttonStyle(GoogleProviderButtonStyle(fullWidth: fullWidth))
            ForEach(model.loginProviders.filter { $0 != "google" }, id: \.self) { provider in
                if provider == "apple" {
                    Button(loginProviderLabel(provider)) {
                        Task { await model.signIn(provider: provider) }
                    }
                    .buttonStyle(AppleProviderButtonStyle(fullWidth: fullWidth))
                } else {
                    Button(loginProviderLabel(provider)) {
                        Task { await model.signIn(provider: provider) }
                    }
                    .buttonStyle(SolidButtonStyle(prominent: false, fullWidth: fullWidth))
                }
            }
            if let error = model.signInError {
                // The PUSH lane red: 4.5:1 or better on the canvas in both
                // modes (pinned), which system orange is not.
                Text(error).font(Theme.Typo.caption).foregroundStyle(Theme.tint(.push))
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, Theme.s1)
            }
        }
    }
}

/// A blocking state, drawn: icon, title, one line, one action. Used by the
/// main window's sections. Draws
/// nothing for `loading` and `ready`, which have their own content.
struct SurfaceStateView: View {
    @Environment(AppModel.self) private var model
    let state: SurfaceState
    /// The distance from the top of the surface to the glyph: one anchor
    /// for every empty, error and loading state (top + 96).
    var anchorInset: CGFloat = TodayLayout.stateAnchorTop

    var body: some View {
        switch state {
        case .signedOut:
            message(
                icon: "person.crop.circle", title: L("state.signedOut.title"),
                detail: L("today.signedOut.detail")
            ) { SignInButtons() }
        case .signingIn:
            message(
                icon: "safari", title: L("today.signingIn.title"),
                detail: L("today.signingIn.detail")
            ) {
                Button(L("today.signIn.restart")) { Task { await model.restartSignIn() } }
                    .buttonStyle(SolidButtonStyle(prominent: false))
            }
        case .offline:
            message(
                icon: "wifi.slash", title: L("state.offline.title"),
                detail: L("state.offline.detail")
            ) { retry }
        case .failed(let reason):
            message(
                icon: "exclamationmark.triangle", title: L("today.failed.title"), detail: reason
            ) { retry }
        case .loading, .ready:
            EmptyView()
        }
    }

    private var retry: some View {
        Button(L("today.retry")) { Task { await model.retryLoad() } }
            .buttonStyle(SolidButtonStyle())
            .disabled(model.isLoadingQueue)
    }

    private func message(
        icon: String, title: String, detail: String, @ViewBuilder action: () -> some View
    ) -> some View {
        VStack(alignment: .center, spacing: Theme.s3) {
            Image(systemName: icon)
                .font(Theme.Typo.stateGlyph)
                .foregroundStyle(Theme.textDim)
                .accessibilityHidden(true)
            Text(title).font(Theme.Typo.head).foregroundStyle(Theme.text)
                .multilineTextAlignment(.center)
                .accessibilityAddTraits(.isHeader)
            Text(detail).font(Theme.Typo.body).foregroundStyle(Theme.textDim)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            action().padding(.top, Theme.s1)
        }
        .frame(maxWidth: 360, alignment: .center)
        .padding(.top, anchorInset)
        .padding(.horizontal, Theme.s6)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }
}

/// A pane's own error or empty state (the calendar grid that could not
/// load): the glyph, title, optional line and single action of
/// `SurfaceStateView`, centred in the pane it replaces. One look for every
/// state, never a bare dim line and a bare button (2026-12-22).
struct PaneStateView: View {
    let icon: String
    let title: String
    var detail: String? = nil
    var actionTitle: String? = nil
    var action: (() -> Void)? = nil

    var body: some View {
        VStack(alignment: .center, spacing: Theme.s3) {
            Image(systemName: icon)
                .font(Theme.Typo.stateGlyph)
                .foregroundStyle(Theme.textDim)
                .accessibilityHidden(true)
            Text(title).font(Theme.Typo.head).foregroundStyle(Theme.text)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            if let detail {
                Text(detail).font(Theme.Typo.body).foregroundStyle(Theme.textDim)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let actionTitle, let action {
                Button(actionTitle, action: action)
                    .buttonStyle(SolidButtonStyle())
                    .padding(.top, Theme.s1)
            }
        }
        .frame(maxWidth: 360, alignment: .center)
        .padding(.horizontal, Theme.s6)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// The banner over loaded content whose refresh is failing: what is wrong,
/// what is on screen, and a way to try again.
struct ConnectionBanner: View {
    @Environment(AppModel.self) private var model
    let notice: ConnectionNotice

    var body: some View {
        HStack(spacing: Theme.s2) {
            Image(systemName: notice.icon).font(Theme.Typo.icon)
                .foregroundStyle(Theme.textDim).accessibilityHidden(true)
            Text(notice.message).font(Theme.Typo.label).foregroundStyle(Theme.text)
                .lineLimit(2).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: Theme.s3)
            Button(L("today.retry")) { Task { await model.retryLoad() } }
                .buttonStyle(.plain).font(Theme.Typo.label.weight(.semibold))
                .foregroundStyle(Theme.accentSolid)
                .disabled(model.isLoadingQueue)
                .frame(minHeight: 28).contentShape(Rectangle())
        }
        .padding(.horizontal, Theme.s4)
        .frame(minHeight: 36)
        .frame(maxWidth: .infinity)
        .background(Theme.surfaceRaised)
        .overlay(alignment: .bottom) { Rectangle().fill(Theme.line).frame(height: 1) }
        .accessibilityElement(children: .contain)
    }
}

/// A failed action on one mail, shown for a few seconds or until dismissed.
/// Separate from `ConnectionBanner`: it does not mean the list is stale.
struct ActionErrorBanner: View {
    @Environment(AppModel.self) private var model
    let message: String

    var body: some View {
        HStack(spacing: Theme.s2) {
            Image(systemName: "exclamationmark.circle").font(Theme.Typo.icon)
                .foregroundStyle(Theme.textDim).accessibilityHidden(true)
            Text(message).font(Theme.Typo.label).foregroundStyle(Theme.text)
                .lineLimit(2).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: Theme.s3)
            Button {
                model.dismissActionError()
            } label: {
                Image(systemName: "xmark").font(Theme.Typo.icon).iconTarget(28)
            }
            .buttonStyle(.plain).foregroundStyle(Theme.textDim)
            .accessibilityLabel(L("banner.dismiss.a11y"))
        }
        .padding(.horizontal, Theme.s4)
        .frame(minHeight: 36)
        .frame(maxWidth: .infinity)
        .background(Theme.surfaceRaised)
        .overlay(alignment: .bottom) { Rectangle().fill(Theme.line).frame(height: 1) }
        .accessibilityElement(children: .contain)
    }
}
