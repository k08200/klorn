import UIKit
import Capacitor
import UserNotifications

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        KlornNotificationCategories.register()
        KlornQuickActions.install()
        // Cold launch from a long-press action: hand its URL to Capacitor now
        // (App.getLaunchUrl reads it once the web app boots) and return false
        // so iOS does not also call performActionFor for the same item.
        if let item = launchOptions?[.shortcutItem] as? UIApplicationShortcutItem,
           let url = KlornQuickActions.url(for: item) {
            _ = ApplicationDelegateProxy.shared.application(application, open: url, options: [:])
            return false
        }
        return true
    }

    // Long-press action on a running app: the same URL, as an appUrlOpen event.
    func application(
        _ application: UIApplication,
        performActionFor shortcutItem: UIApplicationShortcutItem,
        completionHandler: @escaping (Bool) -> Void
    ) {
        guard let url = KlornQuickActions.url(for: shortcutItem) else {
            completionHandler(false)
            return
        }
        completionHandler(ApplicationDelegateProxy.shared.application(application, open: url, options: [:]))
    }

    func applicationWillResignActive(_ application: UIApplication) {
        // Sent when the application is about to move from active to inactive state. This can occur for certain types of temporary interruptions (such as an incoming phone call or SMS message) or when the user quits the application and it begins the transition to the background state.
        // Use this method to pause ongoing tasks, disable timers, and invalidate graphics rendering callbacks. Games should use this method to pause the game.
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        // Use this method to release shared resources, save user data, invalidate timers, and store enough application state information to restore your application to its current state in case it is terminated later.
        // If your application supports background execution, this method is called instead of applicationWillTerminate: when the user quits.
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
        // Called as part of the transition from the background to the active state; here you can undo many of the changes made on entering the background.
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        // Restart any tasks that were paused (or not yet started) while the application was inactive. If the application was previously in the background, optionally refresh the user interface.
    }

    func applicationWillTerminate(_ application: UIApplication) {
        // Called when the application is about to terminate. Save data if appropriate. See also applicationDidEnterBackground:.
    }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        // Called when the app was launched with a url. Feel free to add additional processing here,
        // but if you want the App API to support tracking app url opens, make sure to keep this call
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        // Called when the app was launched with an activity, including Universal Links.
        // Feel free to add additional processing here, but if you want the App API to support
        // tracking app url opens, make sure to keep this call
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }

    // --- Native push (APNs) ---
    // @capacitor/push-notifications needs these forwarded so the plugin receives
    // the APNs device token (the 'registration' event). Without them iOS push
    // silently never registers. The token is a raw APNs token (not FCM) — the
    // backend delivers to it via APNs directly (packages/api/src/push-apns.ts).
    func application(
        _ application: UIApplication,
        didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
    ) {
        NotificationCenter.default.post(
            name: .capacitorDidRegisterForRemoteNotifications,
            object: deviceToken
        )
    }

    func application(
        _ application: UIApplication,
        didFailToRegisterForRemoteNotificationsWithError error: Error
    ) {
        NotificationCenter.default.post(
            name: .capacitorDidFailToRegisterForRemoteNotifications,
            object: error
        )
    }

}

// --- Notification actions (long-press a Klorn notification) ---
// Decision N1 (2026-11-08). The server picks a category with `aps.category`
// on a mail push (packages/api/src/notify/push-apns.ts buildApnsBody; the
// identifiers are packages/contract/src/push.ts ApnsMailCategory — keep them
// identical), at most 4 actions, in this order:
//   KLORN_PUSH_MAIL_DRAFT — Send draft · Later · Not urgent · Done
//   KLORN_PUSH_MAIL       — Reply · Later · Not urgent · Done
//   KLORN_PUSH_MEETING    — Later (Join needs a verified meeting link; a mail has none)
//   KLORN_PUSH_CODE       — Copy code · Done (a mail with a live sign-in code; sent
//                           only to a build that registered `codeActions: true`)
// The app's JS handles each action id (src/push/route.ts):
//   KLORN_SEND       — "Send draft": requires the device to be unlocked AND
//                      opens the app on the approval card, where sending is
//                      one more explicit tap. Nothing is sent from the lock screen.
//   KLORN_REPLY      — "Reply": opens the app on the mail. Sending stays manual.
//   KLORN_LATER      — "Later": snoozes the mail until later today (no UI).
//   KLORN_NOT_URGENT — "Not urgent": moves the mail to QUEUE (no UI).
//   KLORN_DONE       — "Done": marks the mail done by its email id (no UI).
//   KLORN_COPY_CODE  — "Copy code": requires the device to be unlocked AND opens
//                      the app, which asks the server for the code and copies it
//                      (src/push/copy-code.ts). The notification never holds it.
// There is no Silent action: a misclick there costs too much.
enum KlornNotificationCategories {
    static let pushWithDraft = "KLORN_PUSH_MAIL_DRAFT"
    static let push = "KLORN_PUSH_MAIL"
    static let meeting = "KLORN_PUSH_MEETING"
    static let code = "KLORN_PUSH_CODE"

    static func register() {
        let t = titles()
        let send = UNNotificationAction(
            identifier: "KLORN_SEND",
            title: t.send,
            options: [.authenticationRequired, .foreground]
        )
        let reply = UNNotificationAction(identifier: "KLORN_REPLY", title: t.reply, options: [.foreground])
        let later = UNNotificationAction(identifier: "KLORN_LATER", title: t.later, options: [])
        let notUrgent = UNNotificationAction(identifier: "KLORN_NOT_URGENT", title: t.notUrgent, options: [])
        let done = UNNotificationAction(identifier: "KLORN_DONE", title: t.done, options: [])
        let copyCode = UNNotificationAction(
            identifier: "KLORN_COPY_CODE",
            title: t.copyCode,
            options: [.authenticationRequired, .foreground]
        )
        let withDraft = UNNotificationCategory(
            identifier: pushWithDraft,
            actions: [send, later, notUrgent, done],
            intentIdentifiers: [],
            options: []
        )
        let plain = UNNotificationCategory(
            identifier: push,
            actions: [reply, later, notUrgent, done],
            intentIdentifiers: [],
            options: []
        )
        let meetingMail = UNNotificationCategory(
            identifier: meeting,
            actions: [later],
            intentIdentifiers: [],
            options: []
        )
        let codeMail = UNNotificationCategory(
            identifier: code,
            actions: [copyCode, done],
            intentIdentifiers: [],
            options: []
        )
        UNUserNotificationCenter.current().setNotificationCategories([withDraft, plain, meetingMail, codeMail])
    }

    /// The action titles in the device's language (the app's 7 languages, English otherwise).
    private static func titles() -> (
        send: String, reply: String, later: String, notUrgent: String, done: String, copyCode: String
    ) {
        let lang = Locale.preferredLanguages.first.map { String($0.prefix(2)) } ?? "en"
        switch lang {
        case "ko": return ("초안 보내기", "답장", "나중에", "급하지 않음", "처리 완료", "번호 복사")
        case "ja": return ("下書きを送信", "返信", "あとで", "急ぎではない", "処理済み", "コードをコピー")
        case "zh": return ("发送草稿", "回复", "稍后", "不紧急", "已处理", "复制验证码")
        case "es": return ("Enviar borrador", "Responder", "Más tarde", "No urgente", "Hecho", "Copiar código")
        case "fr": return ("Envoyer le brouillon", "Répondre", "Plus tard", "Pas urgent", "Traité", "Copier le code")
        case "de": return ("Entwurf senden", "Antworten", "Später", "Nicht dringend", "Erledigt", "Code kopieren")
        default: return ("Send draft", "Reply", "Later", "Not urgent", "Done", "Copy code")
        }
    }
}

// --- Long-press the app icon (stage 3) ---
// New mail · Approvals · Search, each as ai.klorn.app://quick/<action>, which
// the web app routes (src/platform/quick-actions.ts). Android declares the
// same three in res/xml/shortcuts.xml. Set in code (not Info.plist) so the
// titles follow the device language like the notification actions above;
// iOS shows them from the second launch on.
enum KlornQuickActions {
    static let actions = ["compose", "approvals", "search"]

    static func install() {
        let t = titles()
        UIApplication.shared.shortcutItems = [
            item("compose", t.compose, "square.and.pencil"),
            item("approvals", t.approvals, "checkmark.circle"),
            item("search", t.search, "magnifyingglass"),
        ]
    }

    static func url(for item: UIApplicationShortcutItem) -> URL? {
        guard let action = item.type.split(separator: ".").last.map(String.init),
              actions.contains(action) else { return nil }
        return URL(string: "ai.klorn.app://quick/\(action)")
    }

    private static func item(_ action: String, _ title: String, _ symbol: String) -> UIApplicationShortcutItem {
        UIApplicationShortcutItem(
            type: "ai.klorn.app.quick.\(action)",
            localizedTitle: title,
            localizedSubtitle: nil,
            icon: UIApplicationShortcutIcon(systemImageName: symbol),
            userInfo: nil
        )
    }

    /// The titles in the device's language (the app's 7 languages, English otherwise).
    private static func titles() -> (compose: String, approvals: String, search: String) {
        let lang = Locale.preferredLanguages.first.map { String($0.prefix(2)) } ?? "en"
        switch lang {
        case "ko": return ("새 메일 쓰기", "승인", "검색")
        case "ja": return ("新規メール", "承認", "検索")
        case "zh": return ("写新邮件", "待批准", "搜索")
        case "es": return ("Nuevo correo", "Aprobaciones", "Buscar")
        case "fr": return ("Nouvel e-mail", "Approbations", "Rechercher")
        case "de": return ("Neue E-Mail", "Freigaben", "Suchen")
        default: return ("New email", "Approvals", "Search")
        }
    }
}
