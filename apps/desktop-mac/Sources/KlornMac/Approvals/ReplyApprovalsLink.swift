import AppKit
import SwiftUI

/// The web page where approvals are given and removed. Not part of the view:
/// a view's members are main-actor isolated (CI's Swift 6.1 enforces it where
/// 6.3 did not), and this is pure.
enum ReplyApprovalsPage {
    static let path = "/settings/assistant"

    static func url(webBase: String = Config.webBaseURL) -> URL? {
        URL(string: webBase + path)
    }
}

/// "Manage on the web": opens the web app's Settings ▸ Assistant, where the
/// user gives and removes approvals.
///
/// The Mac app links to the Klorn web app in three places besides sign-in:
/// buying Pro (`PlanUpgrade`), running an organization (`TeamSettingsPage`)
/// and this. The Mac only shows approvals (epic
/// #1844: a read-only summary and a link to the web), so without it the
/// summary would be a dead end.
struct ReplyApprovalsLink: View {
    var body: some View {
        if let url = ReplyApprovalsPage.url() {
            Button(L("approvals.manage")) { NSWorkspace.shared.open(url) }
                .buttonStyle(.bordered).controlSize(.small)
                .help(url.absoluteString)
                .accessibilityHint(L("approvals.manage.a11yHint"))
        }
    }
}
