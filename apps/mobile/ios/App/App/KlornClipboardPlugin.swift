import Capacitor
import UIKit

/// Copies a sign-in code (src/platform/secret-clipboard.ts). iOS itself drops
/// the item after `seconds`, also when Klorn is no longer running, and it stays
/// on this device (no Universal Clipboard). Registered in
/// ShellBridgeViewController. The text is never logged.
@objc(KlornClipboardPlugin)
public class KlornClipboardPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "KlornClipboardPlugin"
    public let jsName = "KlornClipboard"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "copySecret", returnType: CAPPluginReturnPromise),
    ]

    @objc func copySecret(_ call: CAPPluginCall) {
        guard let text = call.getString("text"), !text.isEmpty,
              let seconds = call.getDouble("seconds"), seconds > 0
        else {
            call.reject("text and seconds are required")
            return
        }
        DispatchQueue.main.async {
            UIPasteboard.general.setItems(
                [["public.utf8-plain-text": text]],
                options: [
                    .localOnly: true,
                    .expirationDate: Date().addingTimeInterval(seconds),
                ]
            )
            call.resolve()
        }
    }
}
