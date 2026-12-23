import AppKit
import SwiftUI

// N-mac-chrome (platform-design-system.md §8.2, README F4): "content is
// Klorn, chrome is the OS". Behind `user.shellV3` (OFF by default; a local
// override for testing, `ChromeRules.overrideKey`), the main window drops
// the espresso / account-tinted gradient and the floating content card for
// the macOS sidebar material, a unified toolbar and the Today · Mail ·
// Calendar navigation (shell-ia F1: the Assistant is the ⌘J panel, not a
// nav item). The Mail category axis (label facets) leaves the sidebar too
// (README §2.1, mail.md MD-11). Flag off, every line of today's shell runs.

/// The pure rules, pinned by `SelfCheckDesignV3.swift`.
enum ChromeRules {
    /// `defaults write <bundle id> klorn.nativeChrome -bool YES` turns the
    /// native chrome on before the server flag does (NO forces it off).
    /// Absent: the server's `shellV3` decides.
    static let overrideKey = "klorn.nativeChrome"

    /// The native chrome is on when the override says so, else when the
    /// server's flag does.
    static func isNative(flags: ClientFlags, override: Bool?) -> Bool {
        override ?? flags.shellV3
    }

    /// The stored override, or nil when the user never set one.
    static func storedOverride(_ defaults: UserDefaults = .standard) -> Bool? {
        defaults.object(forKey: overrideKey) as? Bool
    }

    /// The sidebar's sections. Native: Today · Mail · Calendar (and Files
    /// with a drive source, FD-7); the Assistant is reached by ⌘J and the
    /// toolbar, and its Go-menu destinations stay. Off: today's list.
    static func navSections(native: Bool, files: Bool) -> [NavSection] {
        let sections = FilesRules.sections(files: files)
        return native ? sections.filter { $0 != .assistant } : sections
    }

    /// The category axis (Mail's label facets) is cut from the native
    /// sidebar; a label the user is on right now stays, so the selection
    /// never points at nothing.
    static func showsLabelFacet(native: Bool, listed: Bool, current: Bool) -> Bool {
        native ? current : (listed || current)
    }

    /// `.unified`: the title bar and the toolbar are one taller bar over
    /// the sidebar material, the Mail.app / Notes shape. Off: today's
    /// compact bar.
    static func toolbarStyle(native: Bool) -> NSWindow.ToolbarStyle {
        native ? .unified : .unifiedCompact
    }

    /// How the sidebar's ground is drawn.
    enum Backdrop: Equatable {
        /// The account-tinted gradient under the whole window (today).
        case tintedGradient
        /// The macOS sidebar material, behind-window blending.
        case material
        /// An opaque fill: Reduce transparency, or the offscreen renderer
        /// that cannot draw an AppKit material.
        case opaque
    }

    static func backdrop(native: Bool, reduceTransparency: Bool, offscreen: Bool) -> Backdrop {
        guard native else { return .tintedGradient }
        return reduceTransparency || offscreen ? .opaque : .material
    }
}

extension AppModel {
    /// Whether the main window wears the native chrome (`ChromeRules`).
    var nativeChrome: Bool {
        ChromeRules.isNative(flags: clientFlags, override: ChromeRules.storedOverride())
    }
}

extension NavSection {
    /// The native chrome's symbols: one metaphor per concept on every
    /// platform (docs/design/redesign-2026-12/icon-map.md).
    var nativeIcon: String {
        switch self {
        case .today: "house.fill"
        case .mail: "tray"
        case .calendar: "calendar"
        case .files: "doc.on.doc"
        case .assistant: "text.bubble"
        }
    }

    /// The selected row's `.fill` variant; `calendar` has none, and Home is
    /// solid in both states.
    var nativeSelectedIcon: String {
        self == .calendar || nativeIcon.hasSuffix(".fill") ? nativeIcon : "\(nativeIcon).fill"
    }

    /// The icon's own hue on the native chrome; the title keeps the text ink.
    var nativeTint: Color {
        switch self {
        case .today: Theme.navHome
        case .mail: Theme.navMail
        case .calendar: Theme.navCalendar
        case .files: Theme.navFiles
        case .assistant: Theme.navAssistant
        }
    }
}

/// The sidebar's inks, fills and row heights. Tinted is today's (on the
/// gradient); native sits on the sidebar material with the v3 tokens.
struct SidebarPalette: Sendable {
    let ink: Color
    let inkDim: Color
    let selectedFill: Color
    let hoverFill: Color
    let rowHeight: CGFloat
    let indentedRowHeight: CGFloat
    /// The native selection is outlined under Increase contrast, so it never
    /// rests on a 10% wash alone.
    let outlinesSelectionInHighContrast: Bool

    static let tinted = SidebarPalette(
        ink: Theme.sidebarInk, inkDim: Theme.sidebarInkDim, selectedFill: Theme.sidebarPill,
        hoverFill: Theme.sidebarHover, rowHeight: 32, indentedRowHeight: 28,
        outlinesSelectionInHighContrast: false)

    static let native = nativePalette(density: Theme.Density.mac)

    /// The native palette at a density (Settings ▸ General ▸ Density,
    /// W3-mac-shell): only the row heights move.
    static func nativePalette(density: Theme.Density) -> SidebarPalette {
        SidebarPalette(
            ink: Theme.text, inkDim: Theme.textDim, selectedFill: Theme.selected, hoverFill: Theme.hover,
            rowHeight: density.metrics.sidebarItemHeight,
            indentedRowHeight: density.metrics.sidebarItemHeight,
            outlinesSelectionInHighContrast: true)
    }
}

/// The density the native shell draws at (W3-mac-shell): the Settings
/// choice under the native chrome, the Mac's compact otherwise. Screens
/// read `@Environment(\.klornDensity)` and take their metrics from it.
private struct KlornDensityKey: EnvironmentKey {
    static let defaultValue = Theme.Density.mac
}

extension EnvironmentValues {
    var klornDensity: Theme.Density {
        get { self[KlornDensityKey.self] }
        set { self[KlornDensityKey.self] = newValue }
    }
}

extension AppModel {
    /// The density in force: the setting under the native chrome, else compact.
    var density: Theme.Density { nativeChrome ? settings.density : Theme.Density.mac }
}

private struct SidebarPaletteKey: EnvironmentKey {
    static let defaultValue = SidebarPalette.tinted
}

extension EnvironmentValues {
    var sidebarPalette: SidebarPalette {
        get { self[SidebarPaletteKey.self] }
        set { self[SidebarPaletteKey.self] = newValue }
    }
}

/// A sidebar row's ground: the palette's selected or hover fill, outlined in
/// the control hairline when the native selection meets Increase contrast.
struct SidebarRowBackground: ViewModifier {
    let selected: Bool
    let hovering: Bool
    @Environment(\.sidebarPalette) private var palette
    @Environment(\.colorSchemeContrast) private var contrast

    func body(content: Content) -> some View {
        content
            .background(
                selected ? palette.selectedFill : hovering ? palette.hoverFill : .clear,
                in: RoundedRectangle(cornerRadius: Theme.Radius.control))
            .overlay {
                if selected, palette.outlinesSelectionInHighContrast, contrast == .increased {
                    RoundedRectangle(cornerRadius: Theme.Radius.control)
                        .strokeBorder(Theme.controlHairline, lineWidth: Theme.hairline)
                }
            }
    }
}

extension View {
    func sidebarRowBackground(selected: Bool, hovering: Bool) -> some View {
        modifier(SidebarRowBackground(selected: selected, hovering: hovering))
    }
}

/// The native sidebar's ground, under the title bar too: the material, or
/// the opaque fallback when Reduce transparency is on.
struct SidebarBackdrop: View {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    var body: some View {
        switch ChromeRules.backdrop(
            native: true, reduceTransparency: reduceTransparency, offscreen: Theme.isRenderingOffscreen)
        {
        case .material: SidebarMaterial()
        case .opaque, .tintedGradient: Theme.sidebarOpaque
        }
    }
}

/// `NSVisualEffectView` with the `.sidebar` material, blending with what is
/// behind the window and dimming with it when the window is inactive.
/// AppKit itself turns it opaque under Reduce transparency too.
private struct SidebarMaterial: NSViewRepresentable {
    func makeNSView(context: Context) -> NSVisualEffectView {
        let view = NSVisualEffectView()
        view.material = .sidebar
        view.blendingMode = .behindWindow
        view.state = .followsWindowActiveState
        return view
    }

    func updateNSView(_ view: NSVisualEffectView, context: Context) {}
}
