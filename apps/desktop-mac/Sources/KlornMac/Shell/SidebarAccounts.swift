import SwiftUI

/// The native sidebar's accounts: one row that opens and closes (the web's
/// sidebar-accounts-v3.tsx), closed until the user opens it. Closed it shows
/// the services' marks, which account the window is showing (or how many
/// there are) and whether one needs sign-in. Open, the rows pick the account
/// the window shows, as before (`AccountRows`).
struct SidebarAccountsSection: View {
    @Environment(AppModel.self) private var model
    @Environment(\.sidebarPalette) private var palette
    @AppStorage(SidebarRules.accountsKey) private var stored = SidebarRules.accountsClosed
    let actions: ShellActions
    @State private var hovering = false

    private var open: Bool { stored == SidebarRules.accountsOpen }

    var body: some View {
        if model.phase == .signedIn,
           let summary = SidebarRules.accountsSummary(model.inboxes, selected: model.selectedInbox)
        {
            VStack(alignment: .leading, spacing: 2) {
                Button {
                    stored = open ? SidebarRules.accountsClosed : SidebarRules.accountsOpen
                } label: {
                    toggleLabel(summary)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(a11yLabel(summary))
                .accessibilityValue(L(open ? "sidebar.v2.accounts.open" : "sidebar.v2.accounts.closed"))
                if open {
                    AccountRows(actions: actions)
                    SidebarCaptionRow(text: L("sidebar.v2.accounts.manage")) { actions.openSettings(.accounts) }
                }
            }
            .padding(.top, Theme.s4)
        } else {
            SidebarSectionHeader(title: L("nav.accounts")) {
                SidebarHeaderButton(symbol: "plus", label: L("sidebar.v2.accounts.manage")) {
                    actions.openSettings(.accounts)
                }
            }
            AccountRows(actions: actions)
        }
    }

    private func title(_ summary: SidebarRules.AccountsSummary) -> String {
        if !open, let name = summary.name { return name }
        return summary.count == 1 ? L("nav.accounts") : L("sidebar.v2.accounts.count", summary.count)
    }

    private func a11yLabel(_ summary: SidebarRules.AccountsSummary) -> String {
        let health = L(summary.needsSignIn ? "nav.accounts.needsReconnect" : "nav.accounts.connected")
        let about = summary.signInIsElsewhere ? L("nav.accounts") + ": " + health : health
        return [L("nav.accounts"), title(summary), about].joined(separator: ", ")
    }

    private func toggleLabel(_ summary: SidebarRules.AccountsSummary) -> some View {
        HStack(spacing: Theme.s2) {
            if !open {
                HStack(spacing: Theme.s1) {
                    ForEach(summary.marks, id: \.self) { ProviderMark(provider: $0) }
                }
                .fixedSize()
            }
            Text(title(summary))
                .font(Theme.Typo.sidebarRow)
                .foregroundStyle(palette.ink)
                .lineLimit(1).truncationMode(.middle)
                // The marks, the health and the chevron are fixed: the name
                // takes the rest before the spacer does.
                .layoutPriority(1)
            // No minimum: beside three marks, "12 accounts" needs every point.
            Spacer(minLength: 0)
            HStack(spacing: Theme.s1) {
                if !open { health(summary) }
                Image(systemName: "chevron.down")
                    .font(Theme.Typo.caption.weight(.semibold))
                    .foregroundStyle(palette.inkDim)
                    .rotationEffect(.degrees(open ? 180 : 0))
            }
        }
        .padding(.horizontal, Theme.s2)
        .frame(minHeight: palette.rowHeight)
        .sidebarRowBackground(selected: false, hovering: hovering)
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
    }

    /// The words only when the row is about the account that needs sign-in;
    /// a symbol when that is another one than the account named here.
    @ViewBuilder private func health(_ summary: SidebarRules.AccountsSummary) -> some View {
        if !summary.needsSignIn {
            Image(systemName: "checkmark")
                .font(Theme.Typo.caption.weight(.semibold))
                .foregroundStyle(Theme.successInk)
                .help(L("nav.accounts.connected"))
        } else if summary.signInIsElsewhere {
            Image(systemName: "exclamationmark.triangle")
                .font(Theme.Typo.caption.weight(.semibold))
                .foregroundStyle(Theme.warningInk)
                .help(L("nav.accounts.needsReconnect"))
        } else {
            Text(L("nav.accounts.needsReconnect"))
                .font(Theme.Typo.caption).foregroundStyle(Theme.warningInk)
                .lineLimit(1).fixedSize()
        }
    }
}
