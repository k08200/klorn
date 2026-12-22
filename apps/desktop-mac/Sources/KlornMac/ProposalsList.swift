import SwiftUI

/// The actions Klorn is waiting on approval for, with Approve / Decline.
///
/// This is the surface that closes the last non-login reason to leave the app:
/// the agent's daily receipt could show that N actions were pending, but the
/// only place to act on them was the web inbox.
///
/// Deliberately plain — an approval screen is not somewhere to be clever. Each
/// row states the action, what it targets, and why Klorn proposed it. Approve
/// is the primary button, Decline the secondary, and a 12pt line under them
/// says what Approve does (sends now / runs now), matching the web
/// (audit M4): the weight follows the decision, the consequence is in words.
struct ProposalsList: View {
    @Environment(AppModel.self) private var model
    /// The Assistant section calls this list "Approvals" (FD-1); the list
    /// mode switch in FullList keeps the default title.
    var title = L("proposals.title")

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: Theme.s2) {
                Text(title)
                    .font(Theme.Typo.head).foregroundStyle(Theme.text)
                    .accessibilityAddTraits(.isHeader)
                Text("\(model.pendingActions.count)")
                    .font(Theme.Typo.head.weight(.regular).monospacedDigit()).foregroundStyle(Theme.textDim)
                Spacer()
            }
            // On the rows' text: the list inset (s3) plus the card's (s3).
            .padding(.horizontal, Theme.s6).padding(.top, Theme.s4).padding(.bottom, Theme.s2)

            if let error = model.pendingActionError {
                Text(error).font(Theme.Typo.caption).foregroundStyle(Theme.warningInk)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, Theme.s6).padding(.bottom, Theme.s2)
                if PlanUpgrade.offersUpgrade(for: error) {
                    UpgradeToProLink().padding(.horizontal, Theme.s6).padding(.bottom, Theme.s2)
                }
            }

            if model.pendingActions.isEmpty {
                // The standard quiet empty state (2026-12-22); a proposal
                // awaits a signature (FeatureIcon's glyph rule).
                EmptyState(
                    icon: "signature", title: L("proposals.empty"), hint: L("proposals.empty.detail"))
                    .padding(.horizontal, Theme.s6).padding(.top, Theme.s12)
                Spacer()
            } else {
                OffscreenFriendlyScroll {
                    VStack(alignment: .leading, spacing: Theme.s2) {
                        ForEach(model.pendingActions) { action in
                            ProposalRow(
                                action: action,
                                busy: model.resolvingActions.contains(action.id),
                                onApprove: { model.resolvePendingAction(action, approve: true) },
                                onDecline: { model.resolvePendingAction(action, approve: false) })
                        }
                    }
                    .padding(.horizontal, Theme.s3).padding(.bottom, Theme.s3)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

private struct ProposalRow: View {
    let action: PendingActionsResponse.Action
    let busy: Bool
    let onApprove: () -> Void
    let onDecline: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.s1) {
            Text(action.title).font(Theme.Typo.body.weight(.semibold)).foregroundStyle(Theme.text)

            if let target = action.targetLabel, !target.isEmpty {
                Text(target).font(Theme.Typo.meta).foregroundStyle(Theme.text)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let reasoning = action.reasoning, !reasoning.isEmpty {
                Text(reasoning).font(Theme.Typo.caption).foregroundStyle(Theme.textDim)
                    .lineLimit(3).fixedSize(horizontal: false, vertical: true)
            }

            HStack(spacing: Theme.s2) {
                Button(action: onApprove) {
                    Text(ProposalRules.approveTitle(action)).fontWeight(.semibold)
                        .foregroundStyle(Theme.onAccentSolid)
                }
                .buttonStyle(.borderedProminent).tint(Theme.accentSolid).controlSize(.regular)
                Button(L("proposals.decline"), action: onDecline)
                    .buttonStyle(.bordered).controlSize(.regular)
                Spacer()
            }
            .disabled(busy)
            .padding(.top, Theme.s1)
            Text(ProposalRules.consequence(action))
                .font(Theme.Typo.meta)  // ProposalRules.captionSize
                .foregroundStyle(Theme.textDim)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(Theme.s3)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Theme.Radius.card))
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.card).strokeBorder(Theme.line))
        .opacity(busy ? 0.6 : 1)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(L("proposals.row.a11y", action.title, action.targetLabel ?? ""))
    }
}

/// The approval row's words, pure for the self-check.
enum ProposalRules {
    static let captionSize: CGFloat = 12

    static func approveTitle(_ action: PendingActionsResponse.Action) -> String {
        action.sendsMail ? L("proposals.approveSend") : L("proposals.approve")
    }

    static func consequence(_ action: PendingActionsResponse.Action) -> String {
        action.sendsMail ? L("proposals.sendsNow") : L("proposals.runsNow")
    }
}
