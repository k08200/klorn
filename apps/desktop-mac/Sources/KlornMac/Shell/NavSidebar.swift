import SwiftUI

/// The main window's sidebar (M4b): the navigation items, Mail's secondary
/// facets while Mail is open, the connected accounts with their health, and
/// Settings at the foot. One unified list across accounts, so the accounts
/// group reports and never switches (FD-2).
///
/// Under the native chrome (sidebar v2, shell-ia §5.1): below the items, a
/// Me / Team switch for a member of an organization, then Me's mail lanes,
/// today's agenda and the accounts, or Team's organization and members, and
/// the profile at the foot instead of the Settings row.
struct NavSidebar: View {
    @Environment(AppModel.self) private var model
    let actions: ShellActions
    /// The Me / Team choice, kept on this Mac (`SidebarRules.effectiveScope`).
    @AppStorage(SidebarRules.scopeKey) private var storedScope = SidebarScope.me.rawValue

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            OffscreenFriendlyScroll {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(ChromeRules.navSections(native: model.nativeChrome, files: model.clientFlags.files)) { section in
                        sectionRow(section)
                        if section == .mail, model.mainNav.section == .mail {
                            MailFacetRows()
                        }
                    }
                    if model.nativeChrome {
                        sidebarV2Sections
                    } else {
                        NavGroupHeader(title: L("nav.accounts"))
                            .padding(.top, Theme.s4)
                        AccountRows(actions: actions)
                    }
                }
                .padding(.horizontal, Theme.s2).padding(.top, Theme.s3).padding(.bottom, Theme.s2)
                .frame(maxWidth: .infinity, alignment: .topLeading)
            }
            .frame(maxHeight: .infinity, alignment: .top)
            if model.nativeChrome { profileFooter } else { footer }
        }
        .frame(width: model.nativeChrome ? model.density.metrics.sidebarWidth : NavRules.sidebarWidth)
        // The native chrome's inks on the sidebar material (NativeChrome.swift).
        .environment(\.sidebarPalette, palette)
    }

    /// Read here, not from the environment: this view is the one that sets it.
    private var palette: SidebarPalette {
        model.nativeChrome ? .nativePalette(density: model.density) : .tinted
    }

    private func sectionRow(_ section: NavSection) -> some View {
        let selected = FilesRules.displayed(model.mainNav.section, files: model.clientFlags.files) == section
        let native = model.nativeChrome
        return Button { model.navigate(to: section) } label: {
            NavRowLabel(
                icon: native ? section.nativeIcon : section.icon,
                selectedIcon: native ? section.nativeSelectedIcon : section.selectedIcon, title: section.title,
                count: count(for: section), selected: selected)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(section.title)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    /// Mail counts what its lanes can show; Assistant counts what waits on
    /// the user. Today and Calendar carry no number. Under the native shell
    /// the ONE number (shell-ia §8.2) is Today's: the server's needsYouCount,
    /// and no other row carries a count.
    private func count(for section: NavSection) -> Int? {
        if model.nativeChrome {
            guard section == .today, let count = model.shell.needsYou?.needsYouCount, count > 0 else { return nil }
            return count
        }
        switch section {
        case .mail:
            guard let summary = model.queue?.summary else { return nil }
            let count = NavRules.mailCount(summary.count(for:))
            return count > 0 ? count : nil
        case .assistant:
            return model.pendingActions.isEmpty ? nil : model.pendingActions.count
        case .today, .calendar, .files:
            return nil
        }
    }

    /// Sidebar v2: Me (lanes, agenda, accounts) or Team (the organization),
    /// with the switch only when the user belongs to one.
    @ViewBuilder private var sidebarV2Sections: some View {
        let org = model.shell.org.view
        let scope = SidebarRules.effectiveScope(stored: storedScope, hasTeam: org != nil)
        if let org {
            SidebarScopeTabs(scope: scope, teamName: org.org.name) { storedScope = $0.rawValue }
        }
        if scope == .team, let org {
            SidebarTeamSection(view: org, store: model.shell.org)
        } else {
            SidebarLanesSection()
            SidebarAgendaSection()
            SidebarSectionHeader(title: L("nav.accounts")) {
                SidebarHeaderButton(symbol: "plus", label: L("sidebar.v2.accounts.manage")) {
                    actions.openSettings(.accounts)
                }
            }
            AccountRows(actions: actions)
        }
    }

    /// Sidebar v2's foot: updates above the profile, which replaces the
    /// Settings row (Settings is in its menu, and ⌘,).
    private var profileFooter: some View {
        VStack(alignment: .leading, spacing: 0) {
            SidebarUpdateButton()
                .padding(.horizontal, Theme.s4)
            SidebarProfile(actions: actions)
                .padding(.horizontal, Theme.s2)
        }
        .padding(.vertical, Theme.s2)
    }

    /// Updates above Settings (DMG feedback, 2026-11-13).
    private var footer: some View {
        VStack(alignment: .leading, spacing: 0) {
            SidebarUpdateButton()
            Button(action: actions.onOpenPreferences) {
                HStack(spacing: Theme.s2) {
                    Image(systemName: "gearshape").font(Theme.Typo.body)
                        .foregroundStyle(Theme.accent)
                        .frame(width: NavFooterLayout.iconWidth)
                        .accessibilityHidden(true)
                    Text(L("prefs.title")).font(Theme.Typo.body)
                    Spacer(minLength: 0)
                }
                .foregroundStyle(palette.inkDim)
                .frame(height: NavFooterLayout.rowHeight)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L("prefs.title"))
        }
        .padding(.horizontal, Theme.s4).padding(.vertical, Theme.s2)
    }
}

/// A sidebar row: icon, title, optional count, on the account-tinted
/// chrome: sidebar inks and a pill for the selected row (M1). The icon is an
/// outline SF Symbol in the accent at the label's own font (M3, HIG: sidebar
/// icons take the accent); a selected row may swap in its `.fill` variant.
struct NavRowLabel: View {
    let icon: String
    var selectedIcon: String? = nil
    let title: String
    var count: Int? = nil
    let selected: Bool
    var indented = false
    @State private var hovering = false
    @Environment(\.sidebarPalette) private var palette

    var body: some View {
        HStack(spacing: Theme.s2) {
            Image(systemName: selected ? (selectedIcon ?? icon) : icon)
                .font(Theme.Typo.body)
                .foregroundStyle(Theme.accent)
                .frame(width: 20)
                .accessibilityHidden(true)
            Text(title)
                .font(indented ? Theme.Typo.body : Theme.Typo.body.weight(selected ? .semibold : .regular))
                .foregroundStyle(palette.ink)
                .lineLimit(1)
            Spacer(minLength: Theme.s1)
            if let count {
                Text("\(count)")
                    .font(Theme.Typo.caption.monospacedDigit())
                    .foregroundStyle(palette.inkDim)
            }
        }
        .padding(.leading, indented ? Theme.s6 : Theme.s2).padding(.trailing, Theme.s3)
        .frame(height: indented ? palette.indentedRowHeight : palette.rowHeight)
        // On the tinted chrome (M1): a white (dark) / black (light) pill;
        // native, the v3 selected wash. The semibold title is the non-color cue.
        .sidebarRowBackground(selected: selected, hovering: hovering)
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
    }
}

/// Group label in the sidebar: 11pt caption, never the retired 10pt micro.
struct NavGroupHeader: View {
    @Environment(\.sidebarPalette) private var palette
    let title: String

    var body: some View {
        Text(title)
            .font(Theme.Typo.caption.weight(.semibold))
            .foregroundStyle(palette.inkDim)
            .padding(.horizontal, Theme.s2).padding(.bottom, Theme.s1)
            .accessibilityAddTraits(.isHeader)
    }
}

/// Mail's secondary facets: the folders, then the labels that hold mail.
/// Lanes are the primary filter and live above the list, not here.
private struct MailFacetRows: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        facet(.waitingOn, icon: "clock.arrow.circlepath", title: L("waiting.title"),
              count: model.waitingOn.isEmpty ? nil : model.waitingOn.count)
        ForEach(MailboxKind.allCases) { box in
            facet(.mailbox(box), icon: box.icon, title: box.label,
                  count: model.mailboxItems[box]?.count)
        }
        // The category axis: cut from the native chrome (README §2.1).
        ForEach(LabelFilter.allCases) { filter in
            let count = model.queue?.items(matching: filter).count ?? 0
            if ChromeRules.showsLabelFacet(
                native: model.nativeChrome, listed: count > 0, current: model.listMode == .label(filter))
            {
                facet(.label(filter), icon: filter.icon, title: filter.label, count: count)
            }
        }
    }

    private func facet(_ mode: ListMode, icon: String, title: String, count: Int?) -> some View {
        let selected = model.listMode == mode
        return Button { model.go(to: mode) } label: {
            NavRowLabel(icon: icon, title: title, count: count, selected: selected, indented: true)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// Connected inboxes, each with its identity color (M1, 2026-11-13). With
/// two or more, a row picks the scope the whole window shows — "All
/// accounts" or one account — and the chrome takes that account's tone.
/// A single account opens Settings, as before. The health is a word too
/// (tooltip, VoiceOver, and a visible line when it needs the user).
private struct AccountRows: View {
    @Environment(AppModel.self) private var model
    let actions: ShellActions

    @Environment(\.sidebarPalette) private var palette

    private var selects: Bool { model.inboxes.count >= 2 }

    var body: some View {
        if model.phase != .signedIn {
            Text(L("nav.accounts.signedOut"))
                .font(Theme.Typo.caption).foregroundStyle(palette.inkDim)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, Theme.s2)
        } else if model.inboxes.isEmpty {
            Text(L("nav.accounts.none"))
                .font(Theme.Typo.caption).foregroundStyle(palette.inkDim)
                .padding(.horizontal, Theme.s2)
        } else {
            if selects {
                Button { model.selectInbox("all") } label: {
                    AccountRowLabel(
                        title: L("nav.accounts.all"), detail: nil,
                        dot: AnyShapeStyle(allDot), selected: model.selectedInbox == "all")
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L("nav.accounts.all"))
                .accessibilityAddTraits(model.selectedInbox == "all" ? .isSelected : [])
            }
            // Sidebar v2: at most four rows, the ones that need sign-in first.
            let rows = model.nativeChrome
                ? SidebarRules.accounts(model.inboxes) : (shown: model.inboxes, more: 0)
            ForEach(rows.shown) { inbox in
                Button { pick(inbox) } label: { row(inbox) }
                    .buttonStyle(.plain)
                    .help(status(inbox))
                    .accessibilityLabel(a11yLabel(inbox))
                    .accessibilityAddTraits(isSelected(inbox) ? .isSelected : [])
            }
            if rows.more > 0 {
                SidebarCaptionRow(text: L("sidebar.v2.accounts.more", rows.more)) { actions.openSettings(.accounts) }
            }
        }
    }

    /// Every account's color around one dot: "all of them".
    private var allDot: AngularGradient {
        let colors = model.inboxes.indices.map { Theme.color(AccountIdentity.color(at: $0)) }
        return AngularGradient(colors: colors + colors.prefix(1), center: .center)
    }

    private func isSelected(_ inbox: InboxOption) -> Bool {
        selects && model.selectedInbox == inbox.selectionValue
    }

    private func pick(_ inbox: InboxOption) {
        if selects { model.selectInbox(inbox.selectionValue) } else { actions.onOpenPreferences() }
    }

    private func a11yLabel(_ inbox: InboxOption) -> String {
        let name = inboxDisplayLabel(email: inbox.email, kind: inbox.kind)
        let beta = MailSourceCatalog.isBeta(inbox.provider) ? ", \(L("common.beta"))" : ""
        let lead = selects ? L("nav.accounts.showOnly.a11y", name) : name
        return "\(lead)\(beta). \(status(inbox))"
    }

    private func status(_ inbox: InboxOption) -> String {
        inbox.needsReconnect ? L("nav.accounts.needsReconnect") : L("nav.accounts.connected")
    }

    private func row(_ inbox: InboxOption) -> some View {
        // No visible beta chip or source badge: they truncated the address.
        // VoiceOver still says "beta" (`a11yLabel`); Settings ▸ Accounts shows it.
        let color = AccountIdentity.color(for: inbox, among: model.inboxes).map(Theme.color)
        return AccountRowLabel(
            title: inboxDisplayLabel(email: inbox.email, kind: inbox.kind),
            detail: inbox.needsReconnect ? L("nav.accounts.needsReconnect") : nil,
            dot: AnyShapeStyle(color ?? palette.inkDim), selected: isSelected(inbox))
    }
}

/// One account row on the chrome: its color dot, the address, and a
/// reconnect line when it needs the user.
private struct AccountRowLabel: View {
    let title: String
    let detail: String?
    let dot: AnyShapeStyle
    let selected: Bool
    @State private var hovering = false
    @Environment(\.sidebarPalette) private var palette

    var body: some View {
        HStack(spacing: Theme.s2) {
            Circle().fill(dot).frame(width: 10, height: 10)
                .frame(width: 20)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(title)
                    .font(Theme.Typo.sidebarRow.weight(selected ? .semibold : .regular))
                    .foregroundStyle(palette.ink)
                    .lineLimit(1).truncationMode(.middle)
                if let detail {
                    Text(detail).font(Theme.Typo.caption).foregroundStyle(Theme.warningInk)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: Theme.s1)
        }
        .padding(.horizontal, Theme.s2)
        .frame(minHeight: palette.rowHeight)
        .sidebarRowBackground(selected: selected, hovering: hovering)
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
    }
}
