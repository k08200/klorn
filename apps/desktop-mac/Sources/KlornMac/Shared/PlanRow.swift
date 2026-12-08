import AppKit
import SwiftUI

/// The row's sizes. A pure enum: a SwiftUI View holds no static stored
/// properties (Swift 6.1 on CI).
enum PlanRowMetrics {
    /// The button's hit target and the row's minimum height.
    static let minTarget: CGFloat = 44
}

/// Settings ▸ Accounts: the plan — Free, a Pro trial and its days left, Pro,
/// a failed payment — and the one way to change it. Free (or an ended
/// subscription) offers "Upgrade to Pro"; every other state "Manage billing".
/// Both open the web billing page in the browser: Pro is bought and managed
/// on the web only (founder decision 2026-10-24), and `PlanUpgrade` owns
/// that one link-out.
struct PlanRow: View {
    let load: PlanRowLoad

    var body: some View {
        HStack(alignment: .center, spacing: Theme.s3) {
            VStack(alignment: .leading, spacing: 2) {
                Text(L("plan.row.label")).font(.body).foregroundStyle(Theme.text)
                Text(status).font(.callout).foregroundStyle(statusInk)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel(L("prefs.infoRow.a11y", L("plan.row.label"), status))
            Spacer(minLength: Theme.s2)
            if let url = PlanUpgrade.billingURL() {
                Button { NSWorkspace.shared.open(url) } label: {
                    Text(action.label).frame(minHeight: PlanRowMetrics.minTarget)
                }
                .buttonStyle(SolidButtonStyle(prominent: action == .upgrade))
                .help(url.absoluteString)
                .accessibilityLabel(action.label)
                .accessibilityHint(L("plan.upgrade.a11yHint"))
            }
        }
        .frame(minHeight: PlanRowMetrics.minTarget)
    }

    private var status: String {
        switch load {
        case .loading: L("plan.loading")
        case .loaded(let state): state.text()
        case .failed: L("plan.loadFailed")
        }
    }

    /// A failed payment is the one state that needs the user's attention.
    private var statusInk: Color {
        if case .loaded(.pastDue) = load { return Theme.warningInk }
        return Theme.textDim
    }

    /// Unknown (loading or failed): "Manage billing" — the page itself shows
    /// the right next step, and it never claims the account is on Free.
    private var action: PlanRowAction {
        if case .loaded(let state) = load { return state.action }
        return .manage
    }
}
