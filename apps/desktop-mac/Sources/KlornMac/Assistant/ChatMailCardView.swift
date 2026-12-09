import SwiftUI

/// The chat's clean-up card under an assistant reply (PR7b, the web's
/// mail-action-card.tsx): what the assistant proposed, its count, sample and
/// details, and Confirm / Cancel. Nothing moves until Confirm. The undo card
/// restores the user's own last clean-up with one press (decision 6).
///
/// Every server string (subjects, senders, accounts) is drawn as plain
/// `Text(verbatim:)`: never markdown, never a link.
struct ChatMailCardView: View {
    @Environment(AppModel.self) private var model
    let messageID: UUID
    let card: ChatMailCard

    var body: some View {
        if Theme.isRenderingOffscreen {
            content(now: Date())
        } else {
            // Redrawn at the expiry, so the buttons go when the card does.
            TimelineView(.explicit(card.draft.expiresAt.map { [$0] } ?? [])) { _ in
                content(now: Date())
            }
        }
    }

    private func content(now: Date) -> some View {
        VStack(alignment: .leading, spacing: Theme.s1) {
            Text(L("chatMail.badge"))
                .font(Theme.Typo.caption.weight(.semibold)).foregroundStyle(Theme.accentSolid)
                .padding(.horizontal, 6).padding(.vertical, 2)
                .background(Theme.accentSolid.opacity(0.10), in: RoundedRectangle(cornerRadius: Theme.Radius.chip))
            switch card.draft {
            case .plan(let plan): ChatMailPlanDetails(plan: plan)
            case .undo(let undo):
                Text(L("chatMail.undo.title")).font(Theme.Typo.label.weight(.semibold)).foregroundStyle(Theme.text)
                    .padding(.top, 2)
                Text(ChatMailCardRules.undoLine(undo)).font(Theme.Typo.meta).foregroundStyle(Theme.textDim)
            }
            footer(now: now)
        }
        .padding(Theme.s3)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Theme.Radius.card))
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.card).strokeBorder(Theme.line))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(ChatMailCardRules.cardLabel(card.draft))
    }

    /// The buttons, or the expired line in their place, then the outcome.
    @ViewBuilder
    private func footer(now: Date) -> some View {
        let actionable = ChatMailCardRules.actionable(card.phase)
        if actionable, ChatMailCardRules.expired(card.draft, now: now) {
            Text(ChatMailCardRules.expiredLine(card.draft))
                .font(Theme.Typo.meta).foregroundStyle(Theme.textDim)
                .padding(.top, Theme.s1)
        } else if actionable {
            buttons.padding(.top, Theme.s1)
        }
        switch card.phase {
        case .done(let text):
            outcome(text, color: Theme.successInk)
        case .refused(let text, _):
            outcome(text, color: Theme.dangerInk)
        case .idle, .running:
            EmptyView()
        }
    }

    private func outcome(_ text: String, color: Color) -> some View {
        Text(text).font(Theme.Typo.meta).foregroundStyle(color)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, Theme.s1)
    }

    @ViewBuilder
    private var buttons: some View {
        switch card.draft {
        case .plan(let plan):
            let confirm = button(
                ChatMailCardRules.confirmTitle(plan), .confirm,
                role: ChatMailCardRules.isDanger(plan.kind) ? .danger : .primary)
            let cancel = button(L("common.cancel"), .cancel, role: .quiet)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: Theme.s2) { confirm; cancel }
                VStack(alignment: .leading, spacing: Theme.s2) { confirm; cancel }
            }
        case .undo:
            button(L("chatMail.undo.action"), .restore, role: .primary)
        }
    }

    /// One 44pt button. While any request of the card runs, every button is
    /// off and the running one shows a spinner.
    private func button(_ title: String, _ which: ChatMailCardButton, role: ChatMailButtonStyle.Role) -> some View {
        Button {
            press(which)
        } label: {
            HStack(spacing: Theme.s1) {
                if card.phase == .running(which), !Theme.isRenderingOffscreen {
                    ProgressView().controlSize(.small)
                }
                Text(title).lineLimit(1)
            }
        }
        .buttonStyle(ChatMailButtonStyle(role: role))
        .disabled(ChatMailCardRules.isRunning(card.phase))
        .accessibilityLabel(title)
    }

    private func press(_ which: ChatMailCardButton) {
        let id = messageID
        Task {
            switch which {
            case .confirm: await model.confirmChatMailPlan(id)
            case .cancel: await model.cancelChatMailPlan(id)
            case .restore: await model.restoreChatMailBatch(id)
            }
        }
    }
}

/// The plan's title, accounts and kind-specific lines.
private struct ChatMailPlanDetails: View {
    let plan: ChatMailPlan

    var body: some View {
        Text(ChatMailCardRules.title(plan)).font(Theme.Typo.label.weight(.semibold)).foregroundStyle(Theme.text)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, 2)
        if !plan.accounts.isEmpty {
            dim(L("chatMail.accounts", plan.accounts.joined(separator: ", ")))
        }
        if let block = plan.block {
            dim(ChatMailCardRules.blockModeLine(block.mode))
            dim(ChatMailCardRules.blockExistingLine(plan))
        } else if let unsubscribe = plan.unsubscribe {
            dim(L("senderUnsubscribe.method.oneClick"))
            ForEach(Array(unsubscribe.senders.enumerated()), id: \.offset) { _, sender in
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: "• " + ChatMailCardRules.oneLine(sender.sender))
                        .font(Theme.Typo.meta).foregroundStyle(Theme.text).lineLimit(1).truncationMode(.middle)
                    if let account = sender.account {
                        Text(verbatim: "  " + account)
                            .font(Theme.Typo.caption).foregroundStyle(Theme.textDim).lineLimit(1)
                    }
                }
            }
            if unsubscribe.alsoArchive { dim(L("chatMail.unsubscribe.alsoArchive")) }
            if !unsubscribe.needsConfirmation.isEmpty {
                dim(L("chatMail.unsubscribe.needsConfirmation", unsubscribe.needsConfirmation.count))
            }
        } else {
            if let senders = ChatMailCardRules.topSendersLine(plan) { dim(senders) }
            let sample = ChatMailCardRules.sampleLines(plan)
            if !sample.isEmpty {
                Text(L("chatMail.sample")).font(Theme.Typo.caption).foregroundStyle(Theme.textDim)
                    .padding(.top, 2)
                ForEach(Array(sample.enumerated()), id: \.offset) { _, line in
                    Text(verbatim: "• " + line)
                        .font(Theme.Typo.meta).foregroundStyle(Theme.text).lineLimit(1).truncationMode(.tail)
                }
            }
            if plan.kind != .notSpam { dim(L("chatMail.starred")) }
        }
        dim(ChatMailCardRules.undoNote(plan))
    }

    private func dim(_ text: String) -> some View {
        Text(verbatim: text).font(Theme.Typo.meta).foregroundStyle(Theme.textDim)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// The card's buttons: 44pt, flat fills on the control radius. Danger is the
/// danger ink with the accent's on-color (6.5:1 light, 10:1 dark).
struct ChatMailButtonStyle: ButtonStyle {
    enum Role { case primary, danger, quiet }

    let role: Role
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Theme.Typo.label.weight(.semibold))
            .foregroundStyle(role == .quiet ? Theme.text : Theme.onAccentSolid)
            .padding(.horizontal, Theme.s4)
            .frame(minHeight: ChatMailCardRules.buttonHeight)
            .background(fill, in: RoundedRectangle(cornerRadius: Theme.Radius.control))
            .overlay(
                RoundedRectangle(cornerRadius: Theme.Radius.control)
                    .strokeBorder(role == .quiet ? Theme.line : Color.clear))
            .contentShape(RoundedRectangle(cornerRadius: Theme.Radius.control))
            .opacity(isEnabled ? (configuration.isPressed ? 0.8 : 1) : 0.5)
    }

    private var fill: Color {
        switch role {
        case .primary: Theme.accentSolid
        case .danger: Theme.dangerInk
        case .quiet: Theme.surfaceRaised
        }
    }
}
