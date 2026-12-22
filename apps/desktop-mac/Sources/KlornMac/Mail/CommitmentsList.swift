import SwiftUI

struct CommitmentsList: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let groups = commitmentGroups(model.commitments ?? [])
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: Theme.s2) {
                Image(systemName: "checklist").font(Theme.Typo.body).foregroundStyle(Theme.accent)
                    .accessibilityHidden(true)
                Text(L("section.commitments")).font(Theme.Typo.title).foregroundStyle(Theme.text)
                Text("\(model.commitments?.count ?? 0)")
                    .font(Theme.Typo.head.weight(.regular).monospacedDigit()).foregroundStyle(Theme.textDim)
            }
            .padding(.horizontal, Theme.s6).padding(.vertical, Theme.s4)
            Divider().overlay(Theme.line)

            if model.commitmentUpdateNeedsPro {
                HStack(spacing: Theme.s2) {
                    Text(L("error.needsPro")).font(Theme.Typo.caption).foregroundStyle(Theme.warningInk)
                        .fixedSize(horizontal: false, vertical: true)
                    UpgradeToProLink()
                }
                .padding(.horizontal, Theme.s6).padding(.top, Theme.s2)
            }

            if model.commitments == nil {
                Spacer()
                switch model.commitmentsFailure {
                case .needsPro?:
                    VStack(spacing: Theme.s2) {
                        Text(L("commitments.needsPro"))
                            .font(Theme.Typo.meta).foregroundStyle(Theme.textDim)
                            .multilineTextAlignment(.center)
                        UpgradeToProLink()
                    }
                    .frame(maxWidth: .infinity)
                case .failed?:
                    Text(L("commitments.loadFailed"))
                        .font(Theme.Typo.meta).foregroundStyle(Theme.textDim)
                        .frame(maxWidth: .infinity).multilineTextAlignment(.center)
                case nil:
                    ProgressView().controlSize(.small).frame(maxWidth: .infinity)
                        .accessibilityLabel(L("bar.loading"))
                }
                Spacer()
            } else if groups.waitingOn.isEmpty && groups.iOwe.isEmpty {
                Spacer()
                // The standard quiet empty state (2026-12-22); a promise is
                // a seal (FeatureIcon's glyph rule).
                EmptyState(icon: "checkmark.seal", title: L("commitments.empty"))
                Spacer()
            } else {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        if !groups.waitingOn.isEmpty {
                            ColumnHeader(title: L("section.waitingOn"))
                                .padding(.horizontal, Theme.s6).padding(.top, Theme.s3).padding(.bottom, Theme.s1)
                            ForEach(groups.waitingOn) { CommitmentRow(item: $0) }
                        }
                        if !groups.iOwe.isEmpty {
                            ColumnHeader(title: L("section.iOwe"))
                                .padding(.horizontal, Theme.s6).padding(.top, Theme.s3).padding(.bottom, Theme.s1)
                            ForEach(groups.iOwe) { CommitmentRow(item: $0) }
                        }
                    }
                    .padding(.bottom, Theme.s3)
                }
            }
        }
    }
}

private struct CommitmentRow: View {
    @Environment(AppModel.self) private var model
    let item: CommitmentItem
    @State private var hovering = false
    /// The row's actions are revealed on hover; VoiceOver has no hover, so
    /// they stay shown while it runs (an invisible control is not offered).
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver

    var body: some View {
        HStack(alignment: .top, spacing: Theme.s2) {
            VStack(alignment: .leading, spacing: 2) {
                Text(decodeHTMLEntities(item.title))
                    .font(Theme.Typo.meta).foregroundStyle(Theme.text).lineLimit(2)
                HStack(spacing: Theme.s1) {
                    if let who = item.counterpartyLabel {
                        Text(who).font(Theme.Typo.caption).foregroundStyle(Theme.textDim).lineLimit(1)
                    }
                    if let due = item.dueText, !due.isEmpty {
                        Text(due).font(Theme.Typo.caption).foregroundStyle(Theme.accent)
                    }
                }
            }
            Spacer(minLength: 0)
            // Same hover-reveal language as the mail rows: quiet at rest.
            Button {
                Task { await model.resolveCommitment(item, as: "DONE") }
            } label: { Image(systemName: "checkmark").iconTarget() }
                .buttonStyle(.plain).foregroundStyle(Theme.textDim).help(L("commitments.markDone"))
                .accessibilityLabel(L("commitments.markDone.a11y", item.title))
                .opacity(hovering || voiceOver ? 1 : 0)
            Button {
                Task { await model.resolveCommitment(item, as: "DISMISSED") }
            } label: { Image(systemName: "xmark").iconTarget() }
                .buttonStyle(.plain).foregroundStyle(Theme.textDim).help(L("mail.dismiss"))
                .accessibilityLabel(L("commitments.dismiss.a11y", item.title))
                .opacity(hovering || voiceOver ? 1 : 0)
        }
        .padding(.horizontal, Theme.s6).padding(.vertical, Theme.s2)
        .background(hovering ? Theme.surfaceHover : .clear)
        .onHover { hovering = $0 }
    }
}
