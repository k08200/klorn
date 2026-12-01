import AppKit
import SwiftUI

/// "Manage on the web": opens the web app's Settings ▸ Assistant, where the
/// user gives and removes approvals.
///
/// The Mac app links to the Klorn web app in two places besides sign-in:
/// buying Pro (`PlanUpgrade`) and this. The Mac only shows approvals (epic
/// #1844: a read-only summary and a link to the web), so without it the
/// summary would be a dead end.
struct ReplyApprovalsLink: View {
    static let path = "/settings/assistant"

    static func url(webBase: String = Config.webBaseURL) -> URL? {
        URL(string: webBase + path)
    }

    var body: some View {
        if let url = Self.url() {
            Button(L("approvals.manage")) { NSWorkspace.shared.open(url) }
                .buttonStyle(.bordered).controlSize(.small)
                .help(url.absoluteString)
                .accessibilityHint(L("approvals.manage.a11yHint"))
        }
    }
}
