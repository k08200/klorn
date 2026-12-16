import SwiftUI

// Drag and drop for Mail v3 (mail.md §6.3, M6), behind MAIL_V3: a row is
// dragged as `klorn-item:<id>` text and dropped on a lane of the switcher
// to move it there (the same tier override as Lane ▾, so the judge learns).
// A drag to Finder as `.eml` needs an export route the API does not have
// yet (Phase A7); it is not offered.

/// Makes a row draggable while Mail v3 is on; a no-op otherwise.
struct MailV3DragSource: ViewModifier {
    let enabled: Bool
    let itemId: String
    let title: String

    func body(content: Content) -> some View {
        if enabled, !Theme.isRenderingOffscreen {
            content.draggable(MailV3Rules.dragPayload(itemId: itemId)) {
                Text(title)
                    .font(Theme.Typo.body).foregroundStyle(Theme.text).lineLimit(1)
                    .padding(Theme.s2)
                    .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Theme.Radius.control))
            }
        } else {
            content
        }
    }
}

/// The lane reason as a hover tooltip, for the compact row that hides it.
struct MailV3ReasonTip: ViewModifier {
    let reason: String?

    func body(content: Content) -> some View {
        if let reason, !reason.isEmpty {
            content.help(reason)
        } else {
            content
        }
    }
}

/// A lane segment that takes dropped rows. Lit while a row hovers over it.
struct MailV3LaneDropTarget: ViewModifier {
    @Environment(AppModel.self) private var model
    let tier: Tier?
    @State private var targeted = false

    func body(content: Content) -> some View {
        if let tier, model.mailV3On, !Theme.isRenderingOffscreen {
            content
                .overlay {
                    if targeted {
                        RoundedRectangle(cornerRadius: Theme.Radius.control)
                            .strokeBorder(Theme.tint(tier), lineWidth: 2)
                            .allowsHitTesting(false)
                    }
                }
                .dropDestination(for: String.self) { payloads, _ in
                    model.moveDropped(payloads, to: tier)
                } isTargeted: { targeted = $0 }
                .accessibilityHint(L("mail.v3.lane.drop.a11y", tier.label))
        } else {
            content
        }
    }
}

/// The list row's right-click menu: v3's full menu, else the clean-up entries.
struct MailRowMenu: ViewModifier {
    let v3: Bool
    let item: FirewallItem
    let actions: ShellActions
    let entries: [MailCleanupEntry]

    func body(content: Content) -> some View {
        if v3 {
            content.contextMenu { MailV3RowContextMenu(item: item, actions: actions) }
        } else {
            content.modifier(MailCleanupContextMenu(entries: entries) { entry in
                actions.onCleanUp(item, entry)
            })
        }
    }
}
