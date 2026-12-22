import SwiftUI

/// The sidebar's Team view (sidebar v2): the organization with its seats,
/// then its members (you first, the owner next), each with whether they
/// share free/busy. It shows what an organization is in Klorn and nothing
/// more: a scheduling and billing object that never sees a member's mail
/// (team-mode-v3.md), and it says so. Reads `SidebarOrgStore` only: the
/// organization and its member list, nothing of a member's mail.
struct SidebarTeamSection: View {
    let view: SidebarOrgStore.OrgView
    let store: SidebarOrgStore

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SidebarOrgCard(view: view, memberCount: store.members?.count)
            SidebarMembers(view: view, store: store)
        }
    }
}

private struct SidebarOrgCard: View {
    let view: SidebarOrgStore.OrgView
    let memberCount: Int?
    @Environment(\.sidebarPalette) private var palette

    /// "8 of 10 seats" when the team pays for seats, else "8 members".
    private var seatsLine: String? {
        let org = view.org
        if org.seatsPurchased > 0 { return L("sidebar.v2.team.seats", org.seatsUsed, org.seatsPurchased) }
        return memberCount.map { L("sidebar.v2.team.memberCount", $0) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.s2) {
            HStack(spacing: Theme.s2) {
                Text(String(SidebarRules.initials(name: view.org.name, email: view.org.slug).prefix(1)))
                    .font(Theme.Typo.label.weight(.semibold))
                    .foregroundStyle(Theme.onAccentSolid)
                    .frame(width: SidebarLayout.orgMark, height: SidebarLayout.orgMark)
                    .background(Theme.accentSolid, in: RoundedRectangle(cornerRadius: Theme.Radius.chip))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 0) {
                    Text(view.org.name)
                        .font(Theme.Typo.label.weight(.semibold))
                        .foregroundStyle(palette.ink)
                        .lineLimit(1).truncationMode(.tail)
                    if let seatsLine {
                        Text(seatsLine).font(Theme.Typo.caption).foregroundStyle(palette.inkDim).lineLimit(1)
                    }
                }
                Spacer(minLength: 0)
                if view.me.isOwner {
                    SidebarHeaderButton(symbol: "gearshape", label: L("sidebar.v2.team.settings")) {
                        TeamSettingsPage.open()
                    }
                }
            }
            Text(L("sidebar.v2.team.privacy"))
                .font(Theme.Typo.caption)
                .foregroundStyle(palette.inkDim)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(Theme.s3)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Theme.Radius.control))
        .overlay {
            RoundedRectangle(cornerRadius: Theme.Radius.control)
                .strokeBorder(Theme.line, lineWidth: Theme.hairline)
        }
        .padding(.horizontal, Theme.s2).padding(.top, Theme.s3)
        .accessibilityElement(children: .contain)
    }
}

private struct SidebarMembers: View {
    let view: SidebarOrgStore.OrgView
    let store: SidebarOrgStore

    var body: some View {
        let ordered = store.members.map(SidebarRules.ordered) ?? []
        let shown = Array(ordered.prefix(SidebarRules.membersMax))
        let more = ordered.count - shown.count
        VStack(alignment: .leading, spacing: 0) {
            SidebarSectionHeader(
                title: L("sidebar.v2.team.members"), meta: store.members.map { "\($0.count)" }
            ) {
                if view.me.isOwner {
                    SidebarHeaderButton(symbol: "plus", label: L("sidebar.v2.team.invite")) {
                        TeamSettingsPage.open()
                    }
                }
            }
            if store.membersLoading {
                ProgressView().controlSize(.small)
                    .padding(.horizontal, Theme.s2).padding(.vertical, Theme.s1)
            } else if store.membersFailed {
                HStack(spacing: Theme.s2) {
                    SidebarNote(text: L("sidebar.v2.team.error"))
                    Spacer(minLength: 0)
                    Button(L("sidebar.v2.retry")) { Task { await store.refreshMembers() } }
                        .buttonStyle(.borderless).controlSize(.small)
                }
                .padding(.trailing, Theme.s2)
            } else {
                ForEach(shown) { member in
                    SidebarMemberRow(member: member)
                }
                if more > 0 {
                    SidebarCaptionRow(text: L("sidebar.v2.team.more", more)) { TeamSettingsPage.open() }
                }
            }
        }
    }
}

/// One member: initials, name, "(You)", "Owner", and the free/busy dot,
/// which VoiceOver reads as words.
private struct SidebarMemberRow: View {
    let member: OrgMemberWire
    @Environment(\.sidebarPalette) private var palette

    private var sharing: String {
        L(member.sharesFreeBusy ? "sidebar.v2.team.sharing" : "sidebar.v2.team.notSharing")
    }

    var body: some View {
        HStack(spacing: Theme.s2) {
            SidebarInitials(text: SidebarRules.initials(name: member.name, email: member.email),
                            size: SidebarLayout.memberAvatar)
                .frame(width: NavFooterLayout.iconWidth)
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: Theme.s1) {
                    Text(member.displayName)
                        .font(Theme.Typo.body)
                        .foregroundStyle(palette.ink)
                        .lineLimit(1).truncationMode(.tail)
                    if member.isYou {
                        Text("(" + L("sidebar.v2.team.you") + ")")
                            .font(Theme.Typo.caption)
                            .foregroundStyle(palette.inkDim)
                            .lineLimit(1)
                    }
                }
                if member.isOwner {
                    Text(L("sidebar.v2.team.owner")).font(Theme.Typo.caption).foregroundStyle(palette.inkDim)
                }
            }
            Spacer(minLength: Theme.s1)
            FreeBusyDot(sharing: member.sharesFreeBusy)
                .help(sharing)
        }
        .padding(.horizontal, Theme.s2)
        .frame(minHeight: palette.rowHeight)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(a11yLabel)
    }

    private var a11yLabel: String {
        var parts = [member.displayName]
        if member.isYou { parts.append(L("sidebar.v2.team.you")) }
        if member.isOwner { parts.append(L("sidebar.v2.team.owner")) }
        parts.append(sharing)
        return parts.joined(separator: ", ")
    }
}

/// Filled in the success ink while free/busy is shared; an outline when not.
private struct FreeBusyDot: View {
    let sharing: Bool

    var body: some View {
        Group {
            if sharing {
                Circle().fill(Theme.successInk)
            } else {
                Circle().strokeBorder(Theme.textDim, lineWidth: Theme.hairline)
            }
        }
        .frame(width: SidebarLayout.freeBusyDot, height: SidebarLayout.freeBusyDot)
        .accessibilityHidden(true)
    }
}

/// A round initials avatar on the selected wash (members, the profile's
/// teammate stack).
struct SidebarInitials: View {
    let text: String
    let size: CGFloat
    var filled = false
    @Environment(\.sidebarPalette) private var palette

    var body: some View {
        Text(text.isEmpty ? "?" : text)
            .font(Theme.Typo.captionStrong)
            .foregroundStyle(filled ? Theme.onAccentSolid : palette.inkDim)
            .lineLimit(1)
            .minimumScaleFactor(0.8)
            .frame(width: size, height: size)
            .background(filled ? Theme.accentSolid : Theme.selected, in: Circle())
            .accessibilityHidden(true)
    }
}
