import AppKit
import Foundation

/// The web page where an organization is run: seats, invites, members
/// (Klorn Teams). The Mac shows the organization in the sidebar's Team view
/// but never changes it, so the owner's gear and invite button open this
/// page, the third link into the Klorn web app besides sign-in (with
/// `PlanUpgrade` and `ReplyApprovalsPage`). Pure, so it is not main-actor
/// isolated; pinned by `SelfCheckSidebarV2.swift`.
enum TeamSettingsPage {
    static let path = "/settings/team"

    static func url(webBase: String = Config.webBaseURL) -> URL? {
        URL(string: webBase + path)
    }

    /// Open it in the default browser; nothing when the URL cannot be built.
    @MainActor
    static func open() {
        guard let url = url() else { return }
        NSWorkspace.shared.open(url)
    }
}
