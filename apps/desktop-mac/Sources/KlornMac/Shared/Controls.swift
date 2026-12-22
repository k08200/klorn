import SwiftUI

/// Klorn wordmark ring — the small circular logo from the reference bar.
struct LogoRing: View {
    var size: CGFloat = 16
    var body: some View {
        // The K mark — the app icon in miniature, so the window and the
        // Dock say the same thing: Klorn. Ink on the light panel,
        // matching the B&W brand icon (founder direction 2026-07-20: no orange).
        Text("K")
            .font(.system(size: size * 0.82, weight: .heavy, design: .rounded))
            .foregroundStyle(Theme.text)
            .frame(width: size, height: size)
            .accessibilityHidden(true)  // decorative wordmark mark
    }
}

extension View {
    /// Enlarge an icon control's hit area to clear WCAG 2.5.8 Target Size (24pt AA;
    /// 28 gives margin) without changing the glyph size. Frame the label content.
    func iconTarget(_ side: CGFloat = 28) -> some View {
        frame(width: side, height: side).contentShape(Rectangle())
    }
}

/// Sidebar feature-row icon: a tinted rounded container in the System
/// Settings idiom. Two rules against the generic-AI look (founder
/// 2026-08-21, second pass): the GLYPH must carry product meaning — never
/// the first-search default (sparkles is banned; the assistant is a
/// conversation, a promise is a seal, a proposal awaits a signature) —
/// and the TINT comes from the palette's existing SEMANTIC tokens (engage =
/// relationships, accent = Klorn asking to act, meeting green = schedule),
/// so variety reads as meaning, not as a template rainbow.
/// Sidebar glyph container. Monochrome by default (pass 2026-08-25): nav
/// icons don't decorate. The exception is a glyph whose color IS data — the
/// 카테고리 rows pass their label tint (2026-08-27), matching the chip the
/// same label wears on every row. Decorative tints stay banned.
struct FeatureIcon: View {
    let systemName: String
    var tint: Color? = nil
    var body: some View {
        RoundedRectangle(cornerRadius: Theme.Radius.chip, style: .continuous)
            .fill(tint.map { AnyShapeStyle($0.opacity(0.13)) }
                ?? AnyShapeStyle(Theme.surfaceRaised))
            .frame(width: 20, height: 20)
            .overlay(
                Image(systemName: systemName)
                    .font(Theme.Typo.tileGlyph)
                    .foregroundStyle(tint ?? Theme.textDim))
            .accessibilityHidden(true)
    }
}

struct ColumnHeader: View {
    let title: String

    /// Wide tracking is a Latin small-caps device: it makes "RECENT PUSH" read
    /// as a deliberate micro-label rather than a shrunken heading. Hangul
    /// syllable blocks already carry their own internal spacing, so the same
    /// value pulls "최근 PUSH" apart and costs legibility. Tracking is
    /// script-specific; one value was always going to be wrong for one script.
    /// The Latin value is the sidebar v2 label's light tracking (2026-12-22,
    /// the Klorn glass tone): one section label across the window, the old
    /// 1.4 read as a different system next to the sidebar.
    nonisolated static func tracking(for title: String) -> CGFloat {
        title.contains(where: \.isHangul) ? 0 : SidebarLayout.headerTracking
    }

    var body: some View {
        Text(title).font(Theme.Typo.captionStrong)
            .foregroundStyle(Theme.textDim).tracking(Self.tracking(for: title))
            .accessibilityAddTraits(.isHeader)
    }
}

/// A section label inside a pane (the calendar rail, the assistant's
/// history, a turn's sources): the sidebar v2 label — 11pt semibold caps in
/// the locale's own uppercase, the light Latin tracking, a heading to
/// VoiceOver, which reads the words as written. Sans, never monospaced.
struct SectionLabel: View {
    let title: String
    var ink: Color = Theme.textDim

    var body: some View {
        Text(title.uppercased(with: L10n.activeLocale))
            .font(Theme.Typo.captionStrong)
            .tracking(ColumnHeader.tracking(for: title))
            .foregroundStyle(ink)
            .lineLimit(1)
            .accessibilityLabel(title)
            .accessibilityAddTraits(.isHeader)
    }
}

extension Character {
    /// Hangul syllables, plus the Jamo blocks a decomposed string can carry.
    var isHangul: Bool {
        unicodeScalars.contains { s in
            (0xAC00...0xD7A3).contains(s.value)  // syllables
                || (0x1100...0x11FF).contains(s.value)  // conjoining jamo
                || (0x3130...0x318F).contains(s.value)  // compatibility jamo
        }
    }
}

/// A quiet text action: dim at rest, full text color on hover. The standard
/// for secondary actions (headers, ACCOUNT rows) so emphasis stays reserved
/// for primary content and the accent.
struct SubtleTextButton: View {
    let title: String
    var dim = true
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Text(title).font(.body)
                .foregroundStyle(hovering || !dim ? Theme.text : Theme.textDim)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .animation(.easeOut(duration: 0.12), value: hovering)
    }
}

/// Stand-in for a `Menu` while the offscreen renderer runs. Menus are
/// AppKit-backed and ImageRenderer paints them as a "restricted" placeholder
/// glyph, which would otherwise end up in the screenshots the landing page
/// ships. Same size and chrome, no AppKit.
struct OffscreenMenuLabel: View {
    let title: String
    /// Set for an icon-only menu: the glyph replaces the words.
    var systemImage: String? = nil
    var body: some View {
        // Matches a regular-size `.bordered` button (13pt text, ~22pt tall,
        // the control radius) so the shots show the one button system.
        let lead = systemImage.map { Text(Image(systemName: $0)) } ?? Text(title)
        (lead + Text(verbatim: " ") + Text(Image(systemName: "chevron.down")))
            .font(Theme.Typo.body).foregroundStyle(Theme.text)
            .padding(.horizontal, 8).frame(height: 22)
            .background(Theme.surfaceHover, in: RoundedRectangle(cornerRadius: Theme.Radius.control))
    }
}

