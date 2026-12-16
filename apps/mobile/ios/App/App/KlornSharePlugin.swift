import Capacitor
import Foundation

/// The app's side of "Send with Klorn" (src/platform/share-intake.ts): hands
/// over — once — what the KlornShare share extension left in the App Group.
/// The app asks when it starts and each time it comes back to the foreground.
/// Registered in ShellBridgeViewController.
@objc(KlornSharePlugin)
public class KlornSharePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "KlornSharePlugin"
    public let jsName = "KlornShare"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "take", returnType: CAPPluginReturnPromise),
    ]

    /// Shared with KlornShare/ShareViewController.swift — keep both identical.
    static let appGroup = "group.ai.klorn.app"
    static let pendingKey = "klorn.share.pending"

    @objc func take(_ call: CAPPluginCall) {
        guard let defaults = UserDefaults(suiteName: Self.appGroup),
              let data = defaults.data(forKey: Self.pendingKey)
        else {
            call.resolve([:])
            return
        }
        defaults.removeObject(forKey: Self.pendingKey)
        guard let share = String(data: data, encoding: .utf8) else {
            call.resolve([:])
            return
        }
        call.resolve(["share": share])
    }
}
