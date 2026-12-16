import AppIntents
import Capacitor
import UIKit

// --- Siri & Shortcuts (stage 3) ---
// "What's urgent in Klorn?" opens Mail on the PUSH lane; "Open approvals in
// Klorn" opens the approval list. Each runs in the app (openAppWhenRun) and
// hands the web app ai.klorn.app://quick/<action>, the same path as the
// long-press icon menu (src/platform/quick-actions.ts). Nothing is read
// aloud and nothing is sent: Siri only opens the right screen, so the app
// lock and every approval stay in front of any action.
//
// Phrases per language: <lang>.lproj/AppShortcuts.strings (iOS 15 target;
// AppShortcuts.xcstrings would need iOS 17); titles: Localizable.xcstrings.

@available(iOS 16.0, *)
enum KlornIntentRoute {
    @MainActor
    static func open(_ action: String) {
        guard let url = URL(string: "ai.klorn.app://quick/\(action)") else { return }
        _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, open: url, options: [:])
    }
}

@available(iOS 16.0, *)
struct KlornUrgentMailIntent: AppIntent {
    static let title: LocalizedStringResource = "Show urgent mail"
    static let description = IntentDescription("Opens Klorn on your PUSH mail.")
    static let openAppWhenRun: Bool = true

    @MainActor
    func perform() async throws -> some IntentResult {
        KlornIntentRoute.open("urgent")
        return .result()
    }
}

@available(iOS 16.0, *)
struct KlornApprovalsIntent: AppIntent {
    static let title: LocalizedStringResource = "Open approvals"
    static let description = IntentDescription("Opens the approvals waiting for you in Klorn.")
    static let openAppWhenRun: Bool = true

    @MainActor
    func perform() async throws -> some IntentResult {
        KlornIntentRoute.open("approvals")
        return .result()
    }
}

@available(iOS 16.0, *)
struct KlornShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: KlornUrgentMailIntent(),
            phrases: [
                "What's urgent in \(.applicationName)",
                "Show urgent mail in \(.applicationName)",
            ]
        )
        AppShortcut(
            intent: KlornApprovalsIntent(),
            phrases: [
                "Open approvals in \(.applicationName)",
                "Show \(.applicationName) approvals",
            ]
        )
    }
}
