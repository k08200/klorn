import SwiftUI

// Search under Mail v3 (mail.md §7.5, A4), behind MAIL_V3: the field speaks
// the `?q=` operators (from: to: subject: is: has: account: lane: after:
// before: "phrases" -word OR). The chips above the results edit the same
// query string both ways: a chip on adds its operator, typing it lights it.

struct MailV3SearchPanel: View {
    @Environment(AppModel.self) private var model
    @Binding var query: String

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            chips
            Rectangle().fill(Theme.line).frame(height: Theme.hairline)
            results
        }
    }

    // MARK: Chips

    private var chips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: Theme.s1) {
                toggleChip(L("mail.v3.search.unread"), token: MailV3Rules.unreadToken)
                toggleChip(L("mail.v3.search.attachment"), token: MailV3Rules.attachmentToken)
                laneChip
                if model.inboxes.count >= 2 { accountChip }
            }
            .padding(.horizontal, Theme.s4).padding(.vertical, Theme.s2)
        }
    }

    private func toggleChip(_ title: String, token: String) -> some View {
        let on = MailV3Rules.has(token, in: query)
        return Button { query = MailV3Rules.toggling(token, in: query) } label: {
            chipLabel(title, on: on)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityHint(L("mail.v3.search.chip.a11y", token))
    }

    @ViewBuilder
    private var laneChip: some View {
        let current = MailV3Rules.value(of: "lane", in: query)
        let tier = Tier.displayOrder.first { MailV3Rules.laneOperator($0) == current?.lowercased() }
        if Theme.isRenderingOffscreen {
            chipLabel(tier?.label ?? L("mail.v3.search.lane"), on: tier != nil)
        } else {
            Menu {
                Button(L("mail.v3.search.anyLane")) { query = MailV3Rules.setting("lane", to: nil, in: query) }
                ForEach(Tier.displayOrder) { lane in
                    Button(lane.label) {
                        query = MailV3Rules.setting("lane", to: MailV3Rules.laneOperator(lane), in: query)
                    }
                }
            } label: {
                chipLabel(tier?.label ?? L("mail.v3.search.lane"), on: tier != nil, menu: true)
            }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .accessibilityLabel(L("mail.v3.search.lane"))
        }
    }

    @ViewBuilder
    private var accountChip: some View {
        let current = MailV3Rules.value(of: "account", in: query)
        let inbox = model.inboxes.first { MailV3Rules.accountOperator($0).lowercased() == current?.lowercased() }
        let title = inbox.map(MailV3Rules.accountName) ?? L("mail.v3.search.account")
        if Theme.isRenderingOffscreen {
            chipLabel(title, on: inbox != nil)
        } else {
            Menu {
                Button(L("mail.allInboxes")) { query = MailV3Rules.setting("account", to: nil, in: query) }
                ForEach(model.inboxes) { option in
                    Button(MailV3Rules.accountName(option)) {
                        query = MailV3Rules.setting("account", to: MailV3Rules.accountOperator(option), in: query)
                    }
                }
            } label: {
                chipLabel(title, on: inbox != nil, menu: true)
            }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .accessibilityLabel(L("mail.v3.search.account"))
        }
    }

    private func chipLabel(_ title: String, on: Bool, menu: Bool = false) -> some View {
        HStack(spacing: Theme.s1) {
            Text(title).font(Theme.Typo.label).lineLimit(1)
            if menu {
                Image(systemName: "chevron.down").font(Theme.Typo.caption).accessibilityHidden(true)
            }
        }
        .foregroundStyle(on ? Theme.onAccentSolid : Theme.text)
        .padding(.horizontal, Theme.s2)
        .frame(minHeight: Theme.Density.mac.metrics.controlHeightSmall)
        .background(on ? Theme.accentSolid : Theme.surfaceHover, in: Capsule())
        .contentShape(Capsule())
    }

    // MARK: Results

    @ViewBuilder
    private var results: some View {
        let store = model.mailV3
        if let error = store.searchError {
            Text(error)
                .font(Theme.Typo.meta).foregroundStyle(Theme.warningInk)
                .padding(Theme.s4)
            Spacer()
        } else if store.isSearching && store.searchResults == nil {
            Spacer()
            ProgressView().controlSize(.small).frame(maxWidth: .infinity)
            Spacer()
        } else if let hits = store.searchResults, !hits.isEmpty {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ignoredNote
                    ForEach(hits) { hit in
                        WindowSearchHitRow(hit: hit)
                        Rectangle().fill(Theme.line).frame(height: Theme.hairline)
                            .padding(.horizontal, Theme.s4 + Theme.s1)
                    }
                    scopeNote
                }
            }
        } else {
            ignoredNote
            Spacer()
            EmptyState(icon: "magnifyingglass", title: L("mail.v3.search.none"))
            scopeNote
            Spacer()
        }
    }

    @ViewBuilder
    private var ignoredNote: some View {
        let ignored = model.mailV3.searchIgnored
        if !ignored.isEmpty {
            Text(L("mail.v3.search.ignored", ignored.joined(separator: " ")))
                .font(Theme.Typo.meta).foregroundStyle(Theme.textDim)
                .padding(.horizontal, Theme.s4).padding(.vertical, Theme.s2)
        }
    }

    /// Honest about the range: the mail Klorn keeps, not the whole provider.
    private var scopeNote: some View {
        Text(L("mail.v3.search.scope"))
            .font(Theme.Typo.caption).foregroundStyle(Theme.textDim)
            .frame(maxWidth: .infinity, alignment: .center)
            .padding(Theme.s4)
    }
}
