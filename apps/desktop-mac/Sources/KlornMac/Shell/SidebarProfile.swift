import AppKit
import SwiftUI

/// The foot of the native sidebar (sidebar v2), replacing the bare Settings
/// row: who is signed in (avatar, name, and under it the role in their
/// organization, "Owner · Acme", or else their plan, "Pro plan") with up to
/// three teammates' initials beside it. It opens the account menu: the
/// signed-in address, Settings, Plan & usage, Help, Sign out. There is no
/// account switching anywhere (FD-2): one Klorn account, many mailboxes.
struct SidebarProfile: View {
    @Environment(AppModel.self) private var model
    let actions: ShellActions

    /// Klorn's help and guides, the page the web's account menu opens.
    static let helpURL = URL(string: "https://klorn.ai/blog/")

    private var org: SidebarOrgStore.OrgView? { model.shell.org.view }

    private var subtitle: String {
        SidebarRules.subtitleText(SidebarRules.profileSubtitle(
            model.meProfile, org: org.map { (name: $0.org.name, owner: $0.me.isOwner) }))
    }

    private var teammates: [OrgMemberWire] {
        guard org != nil, let members = model.shell.org.members else { return [] }
        return SidebarRules.ordered(members).filter { !$0.isYou }
    }

    var body: some View {
        let name = SidebarRules.displayName(model.meProfile)
        Menu {
            if let email = model.meProfile.email, !email.isEmpty {
                Text(email)
                Divider()
            }
            Button(L("prefs.title")) { actions.onOpenPreferences() }
            Button(L("sidebar.v2.menu.planUsage")) { actions.openSettings(.accounts) }
            Button(L("sidebar.v2.menu.help")) {
                if let url = Self.helpURL { NSWorkspace.shared.open(url) }
            }
            Divider()
            Button(L("prefs.account.signOut")) { model.signOut() }
        } label: {
            SidebarProfileLabel(
                name: name, initials: SidebarRules.initials(
                    name: model.meProfile.name, email: model.meProfile.email ?? ""),
                subtitle: subtitle, teammates: teammates)
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .accessibilityLabel(
            [name, subtitle].filter { !$0.isEmpty }.joined(separator: ", ") + ". " + L("sidebar.v2.profile.menu.a11y"))
    }
}

private struct SidebarProfileLabel: View {
    let name: String
    let initials: String
    let subtitle: String
    let teammates: [OrgMemberWire]
    @State private var hovering = false
    @Environment(\.sidebarPalette) private var palette

    var body: some View {
        HStack(spacing: Theme.s2) {
            SidebarInitials(text: initials, size: SidebarLayout.profileAvatar, filled: true)
            VStack(alignment: .leading, spacing: 0) {
                Text(name)
                    .font(Theme.Typo.label.weight(.semibold))
                    .foregroundStyle(palette.ink)
                    .lineLimit(1).truncationMode(.tail)
                Text(subtitle)
                    .font(Theme.Typo.caption)
                    .foregroundStyle(palette.inkDim)
                    .lineLimit(1).truncationMode(.tail)
            }
            Spacer(minLength: Theme.s1)
            if !teammates.isEmpty {
                HStack(spacing: SidebarLayout.stackOverlap) {
                    ForEach(teammates.prefix(SidebarRules.teammateStackMax)) { member in
                        SidebarInitials(
                            text: String(SidebarRules.initials(name: member.name, email: member.email).prefix(1)),
                            size: SidebarLayout.stackAvatar)
                    }
                }
                .help(L("sidebar.v2.profile.teammates", teammates.count))
            }
            Image(systemName: "chevron.up.chevron.down")
                .font(Theme.Typo.caption.weight(.semibold))
                .foregroundStyle(palette.inkDim)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, Theme.s2).padding(.vertical, Theme.s1)
        .sidebarRowBackground(selected: false, hovering: hovering)
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
    }
}

extension ShellActions {
    /// Open Settings on `tab` (the Settings window reads the stored tab).
    func openSettings(_ tab: SettingsTab) {
        UserDefaults.standard.set(tab.rawValue, forKey: SettingsTab.storageKey)
        onOpenPreferences()
    }
}
