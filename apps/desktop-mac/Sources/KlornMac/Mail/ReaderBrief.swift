import SwiftUI

// The reader's Brief (mail.md §7.3, M3), behind MAIL_V3: why the mail is in
// its lane, and three suggested one-line replies (A8). A chip fills the
// inline reply composer; nothing is sent until the user presses Send.
// Collapsible, and the choice is remembered. With nothing to say it is not
// drawn at all (no empty box). The summary and key points stay in the
// analysis band below, which already carries them and the "AI summary" action.

struct ReaderBrief: View {
    @Environment(AppModel.self) private var model
    let item: FirewallItem
    /// A chip was chosen: open the composer with this text.
    let onUse: (String) -> Void

    private var reason: String? { rowTierReason(item.tierReason) }
    private var emailId: String? { item.email?.emailDbId }
    private var state: SuggestionState? { emailId.flatMap { model.mailV3.suggestions[$0] } }

    var body: some View {
        if state == .unavailable && reason == nil {
            EmptyView()
        } else {
            VStack(alignment: .leading, spacing: Theme.s2) {
                header
                if !model.mailV3.briefCollapsed {
                    if let reason {
                        HStack(alignment: .firstTextBaseline, spacing: Theme.s2) {
                            Circle().fill(Theme.tint(item.tier))
                                .frame(width: WindowLaneChip.dot, height: WindowLaneChip.dot)
                                .accessibilityHidden(true)
                            Text(L("mail.v3.brief.why", item.tier.label, reason))
                                .font(Theme.Typo.meta).foregroundStyle(Theme.text)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    suggestions
                }
            }
            .padding(Theme.s3)
            .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Theme.Radius.control))
            .padding(.horizontal, Theme.s4).padding(.vertical, Theme.s2)
            .accessibilityElement(children: .contain)
            .accessibilityLabel(L("mail.v3.brief.title"))
        }
    }

    private var header: some View {
        Button {
            model.mailV3.briefCollapsed.toggle()
        } label: {
            HStack(spacing: Theme.s1) {
                Image(systemName: model.mailV3.briefCollapsed ? "chevron.right" : "chevron.down")
                    .font(Theme.Typo.caption).accessibilityHidden(true)
                Text(L("mail.v3.brief.title")).font(Theme.Typo.captionStrong)
                Spacer(minLength: 0)
            }
            .foregroundStyle(Theme.textDim)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L("mail.v3.brief.title"))
        .accessibilityValue(L(model.mailV3.briefCollapsed ? "mail.v3.brief.collapsed" : "mail.v3.brief.expanded"))
        .accessibilityHint(L("mail.v3.brief.toggle.a11y"))
    }

    @ViewBuilder
    private var suggestions: some View {
        switch state {
        case .ready(let replies) where !replies.isEmpty:
            VStack(alignment: .leading, spacing: Theme.s1) {
                Text(L("mail.v3.brief.suggested")).font(Theme.Typo.caption).foregroundStyle(Theme.textDim)
                ForEach(replies, id: \.self) { reply in
                    Button { onUse(reply.text) } label: {
                        Text(reply.text)
                            .font(Theme.Typo.meta).lineLimit(2)
                            .multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .buttonStyle(.bordered).controlSize(.regular)
                    .help(L("mail.v3.brief.use.help"))
                    .accessibilityLabel(L("mail.v3.brief.use.a11y", reply.text))
                }
                Text(L("mail.v3.brief.reviewNote")).font(Theme.Typo.caption).foregroundStyle(Theme.textDim)
            }
        case .ready, .unavailable:
            EmptyView()
        case .loading:
            HStack(spacing: Theme.s2) {
                ProgressView().controlSize(.mini)
                Text(L("push.draftingReplies")).font(Theme.Typo.caption).foregroundStyle(Theme.textDim)
            }
        case .needsPro:
            HStack(spacing: Theme.s2) {
                Text(L("push.proRequired")).font(Theme.Typo.caption).foregroundStyle(Theme.textDim)
                UpgradeToProLink()
            }
        case .failed(let message):
            HStack(spacing: Theme.s2) {
                Text(message).font(Theme.Typo.caption).foregroundStyle(Theme.warningInk)
                    .fixedSize(horizontal: false, vertical: true)
                Button(L("push.tryAgain")) { load(force: true) }
                    .buttonStyle(.bordered).controlSize(.small)
            }
        case nil:
            // Not fetched on open: each miss is three completions.
            Button(L("reading.suggestReplies")) { load(force: false) }
                .buttonStyle(.bordered).controlSize(.small)
        }
    }

    private func load(force: Bool) {
        if force, let emailId { model.mailV3.suggestions[emailId] = nil }
        Task { await model.loadSuggestedReplies(item) }
    }
}
