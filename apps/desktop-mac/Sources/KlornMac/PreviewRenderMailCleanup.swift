import AppKit
import SwiftUI

// Offscreen shots of mail clean-up (PR7a), part of `--render-previews`: the
// reader with the flags on (Done reads Archive, the More menu beside it),
// the "Archived · Undo" notice, and the two confirm sheets. Demo data only;
// the views are the shipping ones on in-memory models. No network.

extension PreviewRender {
    private static let cleanupOneClickJSON = """
    {"emailId":"d6","sender":"news@list.example","displayName":"Northwind Weekly",
     "linkedInboxAccountId":"acc-2","accountLabel":"you@company.example","method":"one-click",
     "mailtoRecipient":"unsubscribe@list.example","linkHost":null,"archivable":23,"archiveTooMany":false}
    """

    private static let cleanupMailtoJSON = """
    {"emailId":"d6","sender":"digest@updates.example","displayName":null,
     "linkedInboxAccountId":null,"accountLabel":null,"method":"mailto",
     "mailtoRecipient":"leave@updates.example","linkHost":null,"archivable":4,"archiveTooMany":false}
    """

    private static let cleanupBlockBothJSON = """
    {"sender":{"value":"news@list.example","count":23,"truncated":false,"blockId":null},
     "domain":{"value":"list.example","count":41,"truncated":false,"blockId":null}}
    """

    private static let cleanupBlockPersonalJSON = """
    {"sender":{"value":"jamie.ortiz@gmail.com","count":3,"truncated":false,"blockId":null},"domain":null}
    """

    private static func cleanupDecoded<T: Decodable>(_ type: T.Type, _ json: String) -> T? {
        try? JSONDecoder().decode(type, from: Data(json.utf8))
    }

    static func renderMailCleanup(dir: URL, dark: Bool, actions: ShellActions) -> Bool {
        let date = ISO8601DateFormatter().date(from: "2026-07-29T08:30:00Z") ?? Date()
        var ok = true
        // Built here, in the function's own (main-actor) scope: see renderMainWindow.
        let shell = { MainShell(actions: actions, renderDate: date) }
        let flags = ClientFlags(mailCleanup: true, mailSpamActions: true, senderBlock: true, unsubscribeActions: true)
        // The nav fixtures say "email"; the server says "EMAIL", which is
        // what makes a row a mail the clean-up entries act on.
        let firewall = navFirewallJSON.replacingOccurrences(of: #""source":"email""#, with: #""source":"EMAIL""#)
        func cleanupModel() -> AppModel {
            let model = navModel(firewallJSON: firewall)
            model.seedP12ForRender(flags: flags, teams: [])
            model.listMode = NavRules.defaultMailMode
            return model
        }

        for width in [CGFloat(1440), 1100] {
            let model = cleanupModel()
            model.mailCleanup.seedForRender(
                notice: MailCleanupNotice(
                    id: 1, title: L("mailClean.done.archive"),
                    detail: model.openedEmail?.subject, undoable: true),
                unsubscribe: nil, block: nil)
            ok = writeShot(
                "mail-cleanup-reader-\(Int(width))", size: CGSize(width: width, height: 900), align: .top,
                model: model, dir: dir, dark: dark, shell) && ok
        }

        func sheet(_ name: String, height: CGFloat, _ prepare: (MailCleanupStore) -> Void, _ kind: MainSheet) {
            let model = cleanupModel()
            prepare(model.mailCleanup)
            ok = writeShot(
                name, size: CGSize(width: 440, height: height), align: .top, model: model, dir: dir, dark: dark
            ) {
                MainSheetContent(sheet: kind)
            } && ok
        }
        func unsubscribe(_ json: String) -> UnsubscribeSheetState {
            var state = UnsubscribeSheetState(emailID: "d6")
            if let preview = cleanupDecoded(SenderUnsubscribePreview.self, json) { state.phase = .ready(preview) }
            return state
        }
        func block(_ json: String) -> BlockSheetState {
            var state = BlockSheetState(emailID: "d6")
            if let preview = cleanupDecoded(SenderBlockPreview.self, json) { state.phase = .ready(preview) }
            return state
        }

        sheet("sheet-unsubscribe-oneclick", height: 470, {
            $0.seedForRender(notice: nil, unsubscribe: unsubscribe(cleanupOneClickJSON), block: nil)
        }, .unsubscribe)
        sheet("sheet-unsubscribe-mailto", height: 440, {
            var state = unsubscribe(cleanupMailtoJSON)
            state.alsoBlock = true
            $0.seedForRender(notice: nil, unsubscribe: state, block: nil)
        }, .unsubscribe)
        sheet("sheet-unsubscribe-loading", height: 200, {
            $0.seedForRender(notice: nil, unsubscribe: UnsubscribeSheetState(emailID: "d6"), block: nil)
        }, .unsubscribe)
        sheet("sheet-block-sender", height: 440, {
            $0.seedForRender(notice: nil, unsubscribe: nil, block: block(cleanupBlockBothJSON))
        }, .blockSender)
        sheet("sheet-block-sender-personal", height: 440, {
            $0.seedForRender(notice: nil, unsubscribe: nil, block: block(cleanupBlockPersonalJSON))
        }, .blockSender)
        return ok
    }
}
