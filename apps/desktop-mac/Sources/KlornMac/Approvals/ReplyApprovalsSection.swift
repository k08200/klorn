import AppKit
import SwiftUI

/// Settings ▸ Assistant: whom Klorn may answer for the user, why an approval
/// is not in effect, and whether replies are sent at all. Read only; the
/// button opens the web settings, where approvals are given and removed.
struct ReplyApprovalsSection: View {
    @Environment(AppModel.self) private var model
    /// Bumped when the user may be back from changing something on the web.
    @State private var visits = 0

    private struct RefreshKey: Equatable {
        let session: Int
        let visits: Int
    }

    private var store: ReplyApprovalsStore { model.replyApprovals }

    var body: some View {
        ReplyApprovalsContent(
            approvals: store.approvals,
            failed: store.failed,
            loading: store.loading,
            mode: ReplyApprovalsRules.knownMode(
                model.automation.attentionMode,
                loaded: model.automationLoaded, saving: model.automationSaving),
            retry: { Task { await store.refresh() } })
            .task(id: RefreshKey(session: store.session, visits: visits)) { await store.refresh() }
            // SwiftUI may keep a closed Settings window's content alive, so
            // opening it again is not always an appearance.
            .onChange(of: model.settingsWindowOpen) { _, open in if open { visits += 1 } }
            .onReceive(
                NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)
            ) { _ in
                if model.settingsWindowOpen { visits += 1 }
            }
    }
}

/// The section's content for one state. Separate from the loading, so the
/// preview renderer can draw every state.
struct ReplyApprovalsContent: View {
    let approvals: ReplyApprovals?
    let failed: Bool
    let loading: Bool
    let mode: AttentionMode?
    let retry: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.s2) {
            note(L("approvals.detail"))
            note(L("approvals.rules"))
            if let approvals {
                summary(approvals)
            } else if failed {
                failure
            } else {
                note(L("approvals.loading"))
            }
            // In every state: an app too old to read the answer still leads
            // to the place that can.
            ReplyApprovalsLink().padding(.top, Theme.s1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private func summary(_ approvals: ReplyApprovals) -> some View {
        if let notice = ReplyApprovalsRules.notice(approvals, mode: mode) {
            warning(notice.text)
            if notice == .plan { UpgradeToProLink() }
        }
        // One line in both states, so checking again never moves the rows.
        HStack(spacing: Theme.s1) {
            Text(L("approvals.allowed")).font(.caption.weight(.semibold)).foregroundStyle(Theme.text)
            if loading { note("· " + L("approvals.checking")) }
        }
        .padding(.top, Theme.s1)
        .accessibilityElement(children: .combine)
        if approvals.grants.isEmpty {
            note(L("approvals.empty"))
        }
        ForEach(approvals.grants) { grant in
            row(grant, reason: ReplyApprovalsRules.inactiveReason(grant, inboxes: approvals.inboxes))
        }
    }

    private func row(
        _ grant: ReplyApprovals.Grant, reason: ReplyApprovalsRules.Inactive?
    ) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(grant.address).font(.body).foregroundStyle(Theme.text)
                .fixedSize(horizontal: false, vertical: true)
            note(ReplyApprovalsRules.detail(grant, locale: L10n.activeLocale))
            switch reason {
            case .unavailable: warning(L("approvals.inactive.unavailable", grant.inboxAddress))
            case .changed: warning(L("approvals.inactive.changed", grant.inboxAddress))
            case nil: EmptyView()
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, Theme.s1)
        .accessibilityElement(children: .combine)
    }

    private var failure: some View {
        VStack(alignment: .leading, spacing: Theme.s2) {
            warning(L("approvals.error"))
            note(L("approvals.error.detail"))
            Button(L("approvals.retry"), action: retry)
                .buttonStyle(.bordered).controlSize(.small)
                .disabled(loading)
        }
    }

    private func note(_ text: String) -> some View {
        Text(text).font(.caption).foregroundStyle(Theme.textDim)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func warning(_ text: String) -> some View {
        Text(text).font(.caption).foregroundStyle(Theme.warningInk)
            .fixedSize(horizontal: false, vertical: true)
    }
}
