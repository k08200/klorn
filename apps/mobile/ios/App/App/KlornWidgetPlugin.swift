import Capacitor
import Foundation
import WidgetKit

/// The web app's side of the home screen widget (src/platform/widget-data.ts):
/// keeps the latest snapshot — counts and meeting times only, never mail
/// content — in the App Group the widget extension (KlornWidgets) reads, then
/// asks WidgetKit to redraw. Registered in ShellBridgeViewController.
@objc(KlornWidgetPlugin)
public class KlornWidgetPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "KlornWidgetPlugin"
    public let jsName = "KlornWidget"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "publish", returnType: CAPPluginReturnPromise),
    ]

    /// Shared with KlornWidgets/KlornWidgets.swift — keep both identical.
    static let appGroup = "group.ai.klorn.app"
    static let snapshotKey = "klorn.widget.snapshot"

    @objc func publish(_ call: CAPPluginCall) {
        guard let snapshot = call.getString("snapshot"), let data = snapshot.data(using: .utf8) else {
            call.reject("snapshot is required")
            return
        }
        guard let defaults = UserDefaults(suiteName: Self.appGroup) else {
            // No App Group in this build (e.g. an unsigned simulator build): nothing to feed.
            call.resolve()
            return
        }
        defaults.set(data, forKey: Self.snapshotKey)
        WidgetCenter.shared.reloadAllTimelines()
        call.resolve()
    }
}
