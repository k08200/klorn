import AppKit
import SwiftUI

// Design System v3, Mac column (docs/design/redesign-2026-12/
// platform-design-system.md §3, T-mac / M-1). v3 keeps every v2 value and
// adds the semantic overlays, a density axis, the Increase Contrast
// hairline and the native-chrome sidebar fallback. Pure components first, so
// `SelfCheckDesignV3.swift` measures them without AppKit; the Colors resolve
// per appearance (light / dark, and the high-contrast variants AppKit
// reports while "Increase contrast" is on).
extension Theme {
    // MARK: Appearance resolution

    /// Light/dark with an Increase Contrast variant of each. AppKit names the
    /// effective appearance `accessibilityHighContrast(Dark)Aqua` while the
    /// user has Increase contrast on, so the token follows the setting live
    /// with no per-view work.
    static func dyn(light: RGBA, dark: RGBA, lightHigh: RGBA, darkHigh: RGBA) -> Color {
        Color(nsColor: NSColor(name: nil) { appearance in
            let name = appearance.bestMatch(from: [
                .accessibilityHighContrastDarkAqua, .accessibilityHighContrastAqua, .darkAqua, .aqua,
            ]) ?? .aqua
            let c: RGBA = switch name {
            case .accessibilityHighContrastDarkAqua: darkHigh
            case .accessibilityHighContrastAqua: lightHigh
            case .darkAqua: dark
            default: light
            }
            return NSColor(srgbRed: c.r, green: c.g, blue: c.b, alpha: c.a)
        })
    }

    // MARK: Semantic overlays (§3.1)

    /// v3 overlays sit on any surface: ink 4% / white 6% for hover, ink 8% /
    /// white 10% for press. Ink is v2's #0B0D12.
    static func hoverComponents(dark: Bool) -> RGBA {
        dark ? (1, 1, 1, 0.06) : (11.0 / 255, 13.0 / 255, 18.0 / 255, 0.04)
    }

    static func pressedComponents(dark: Bool) -> RGBA {
        dark ? (1, 1, 1, 0.10) : (11.0 / 255, 13.0 / 255, 18.0 / 255, 0.08)
    }

    /// A selected row or sidebar item: the accent at 10% (light) / 18% (dark).
    static func selectedComponents(dark: Bool) -> RGBA {
        var accent = dark ? accentSolidDark : accentSolidLight
        accent.a = dark ? 0.18 : 0.10
        return accent
    }

    /// Behind a sheet or a palette.
    static func scrimComponents(dark: Bool) -> RGBA {
        dark ? (0, 0, 0, 0.55) : (10.0 / 255, 14.0 / 255, 20.0 / 255, 0.40)
    }

    static let hover = dyn(light: hoverComponents(dark: false), dark: hoverComponents(dark: true))
    static let pressed = dyn(light: pressedComponents(dark: false), dark: pressedComponents(dark: true))
    static let selected = dyn(light: selectedComponents(dark: false), dark: selectedComponents(dark: true))
    static let scrim = dyn(light: scrimComponents(dark: false), dark: scrimComponents(dark: true))

    // MARK: Hairlines and Increase Contrast (§3.1 forced colors, Mac row)

    /// A decorative rule (8%) and a control edge (14%). With Increase
    /// contrast on both step up: the control edge to the spec's 24%, the
    /// rule to the old control weight, so a divider never disappears.
    static func ruleOpacity(control: Bool, increaseContrast: Bool) -> Double {
        switch (control, increaseContrast) {
        case (false, false): hairlineOpacity
        case (false, true): 0.14
        case (true, false): 0.14
        case (true, true): 0.24
        }
    }

    /// The rule's ink: v2 shadow ink in light, white in dark.
    static func hairlineComponents(control: Bool, dark: Bool, increaseContrast: Bool) -> RGBA {
        let alpha = ruleOpacity(control: control, increaseContrast: increaseContrast)
        return dark ? (1, 1, 1, alpha) : (shadowInk.r, shadowInk.g, shadowInk.b, alpha)
    }

    /// The line between the native sidebar and the content.
    static let chromeSeparator = dyn(
        light: hairlineComponents(control: false, dark: false, increaseContrast: false),
        dark: hairlineComponents(control: false, dark: true, increaseContrast: false),
        lightHigh: hairlineComponents(control: false, dark: false, increaseContrast: true),
        darkHigh: hairlineComponents(control: false, dark: true, increaseContrast: true))

    /// A control's edge (a selected sidebar row under Increase contrast).
    static let controlHairline = dyn(
        light: hairlineComponents(control: true, dark: false, increaseContrast: false),
        dark: hairlineComponents(control: true, dark: true, increaseContrast: false),
        lightHigh: hairlineComponents(control: true, dark: false, increaseContrast: true),
        darkHigh: hairlineComponents(control: true, dark: true, increaseContrast: true))

    // MARK: Native chrome (N-mac-chrome)

    /// What the sidebar shows where the material cannot draw: Reduce
    /// transparency, and the offscreen renderer. Opaque, hue-free, one step
    /// off the canvas — the shade macOS's own sidebar falls back to.
    static func sidebarOpaqueComponents(dark: Bool) -> RGBA {
        dark ? hex(0x1C1C1F) : hex(0xEEEEF0)
    }

    static let sidebarOpaque = dyn(
        light: sidebarOpaqueComponents(dark: false), dark: sidebarOpaqueComponents(dark: true))

    /// `textDim`'s components (Theme.swift keeps them inside the Color).
    static func textDimComponents(dark: Bool) -> RGBA {
        dark ? (0.635, 0.635, 0.680, 1) : (0.320, 0.320, 0.360, 1)
    }

    static func textComponents(dark: Bool) -> RGBA {
        dark ? (0.957, 0.957, 0.965, 1) : textLight
    }

    // MARK: Type floor (§3.2)

    /// The smallest text on the Mac: 11pt. 8, 9, 10 and 10.5 are retired.
    static let minimumTextSize: CGFloat = TypeSize.caption

    // MARK: Density (§3.3)

    /// The two density modes. The Mac is compact (pointer: fine, HIG 13pt
    /// body); comfortable is the web's and every touch surface's.
    enum Density: String, CaseIterable, Sendable {
        case compact, comfortable

        /// The Mac's mode. There is no setting: a Mac always has a pointer.
        static let mac: Density = .compact

        struct Metrics: Equatable, Sendable {
            /// Button, field, select.
            let controlHeight: CGFloat
            /// A chip or an in-row control, and its hit area.
            let controlHeightSmall: CGFloat
            let controlHitSmall: CGFloat
            /// The two-line mail row, and the one-line row (compact only).
            let mailRowHeight: CGFloat
            let mailRowOneLineHeight: CGFloat?
            /// A settings or menu item.
            let listRowHeight: CGFloat
            let sidebarItemHeight: CGFloat
            let panePadding: CGFloat
            let sidebarWidth: CGFloat
            let listWidth: CGFloat
        }

        var metrics: Metrics {
            switch self {
            case .compact:
                Metrics(
                    controlHeight: 32, controlHeightSmall: 24, controlHitSmall: 28,
                    mailRowHeight: 52, mailRowOneLineHeight: 36, listRowHeight: 28,
                    sidebarItemHeight: 28, panePadding: 16, sidebarWidth: 220, listWidth: 360)
            case .comfortable:
                Metrics(
                    controlHeight: 36, controlHeightSmall: 28, controlHitSmall: 32,
                    mailRowHeight: 64, mailRowOneLineHeight: nil, listRowHeight: 40,
                    sidebarItemHeight: 36, panePadding: 24, sidebarWidth: 240, listWidth: 400)
            }
        }
    }
}

extension Theme.Typo {
    /// A glyph inside a 20pt icon tile (`IconTile`): the type floor, never
    /// the retired 10.5.
    static let tileGlyph = Font.system(size: Theme.TypeSize.caption, weight: .semibold)
    /// A small all-caps or count label that used the retired 10pt `micro`:
    /// the caption step, semibold.
    static let captionStrong = Font.system(size: Theme.TypeSize.caption, weight: .semibold)
}
