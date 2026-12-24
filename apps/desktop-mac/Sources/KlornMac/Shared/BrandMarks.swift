import AppKit
import SwiftUI

// The marks that carry their own colour, the same on every platform
// (docs/design/redesign-2026-12/icon-map.md): the destinations' hues, the
// Assistant's speech bubble with Klorn's K, and each mail service's mark.
// The web twins are components/icons/glyphs.ts, --nav-* in globals.css and
// components/ui/provider-mark.tsx.

extension Theme {
    static let navHome = dyn(light: hex(0xCC7000), dark: hex(0xFBBF4D))
    static let navMail = dyn(light: hex(0x2563EB), dark: hex(0x7AA2FF))
    static let navCalendar = dyn(light: hex(0x15803D), dark: hex(0x5FD08A))
    static let navFiles = dyn(light: hex(0x0E7FB8), dark: hex(0x5CC8F5))
    static let navAssistant = dyn(light: hex(0x7C3AED), dark: hex(0xB79BFF))
}

// MARK: The Assistant

/// A solid speech bubble with Klorn's K cut out of it (even-odd), on the
/// web's 24-point grid.
struct AssistantBubble: Shape {
    static let grid: CGFloat = 24

    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width, rect.height) / Self.grid
        let origin = CGPoint(
            x: rect.midX - Self.grid * scale / 2, y: rect.midY - Self.grid * scale / 2)
        return Self.unitPath().applying(
            CGAffineTransform(translationX: origin.x, y: origin.y).scaledBy(x: scale, y: scale))
    }

    static func unitPath() -> Path {
        func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }
        var path = Path()
        path.move(to: at(7.5, 2.5))
        path.addLine(to: at(16.5, 2.5))
        path.addCurve(to: at(22, 8), control1: at(19.54, 2.5), control2: at(22, 4.96))
        path.addLine(to: at(22, 13.5))
        path.addCurve(to: at(16.5, 19), control1: at(22, 16.54), control2: at(19.54, 19))
        path.addLine(to: at(12.9, 19))
        path.addLine(to: at(8.6, 22.2))
        path.addCurve(to: at(7, 21.4), control1: at(7.94, 22.69), control2: at(7, 22.22))
        path.addLine(to: at(7, 19))
        path.addCurve(to: at(2, 13.5), control1: at(4.19, 18.75), control2: at(2, 16.38))
        path.addLine(to: at(2, 8))
        path.addCurve(to: at(7.5, 2.5), control1: at(2, 4.96), control2: at(4.46, 2.5))
        path.closeSubpath()
        // The K, in the box (8.1, 6) sized 8 by 9.4.
        let letter: [(CGFloat, CGFloat)] = [
            (0, 0), (0.3, 0), (0.3, 0.36), (0.62, 0), (1, 0), (0.57, 0.48), (1, 1), (0.62, 1),
            (0.3, 0.62), (0.3, 1), (0, 1),
        ]
        path.addLines(letter.map { at(8.1 + 8 * $0.0, 6 + 9.4 * $0.1) })
        path.closeSubpath()
        return path
    }
}

/// The Assistant's mark in its own violet, sized for the line it sits on.
struct AssistantMark: View {
    var side: CGFloat = 16

    var body: some View {
        AssistantBubble()
            .fill(Theme.navAssistant, style: FillStyle(eoFill: true))
            .frame(width: side, height: side)
            .accessibilityHidden(true)
    }

    /// The same mark for AppKit's toolbar button. The violet resolves when it
    /// is drawn, so it follows the appearance.
    static func toolbarImage(side: CGFloat = 17) -> NSImage {
        let image = NSImage(size: NSSize(width: side, height: side), flipped: true) { rect in
            guard let context = NSGraphicsContext.current?.cgContext else { return false }
            context.addPath(AssistantBubble().path(in: rect).cgPath)
            context.setFillColor(NSColor(Theme.navAssistant).cgColor)
            context.fillPath(using: .evenOdd)
            return true
        }
        image.cacheMode = .never
        return image
    }
}

// MARK: Mail services

/// A service's tile: its colour, its letters' colour and an edge where the
/// tile alone would not reach 3:1 on the light sidebar. Pure.
struct ServiceTile: Equatable, Sendable {
    let fill: UInt32
    var ink: UInt32 = 0xFFFFFF
    var edge: UInt32? = nil

    /// nil for a service we do not know: it stays neutral.
    static func of(_ provider: String?) -> ServiceTile? {
        switch provider?.uppercased() {
        case "GOOGLE", "GMAIL": ServiceTile(fill: 0xFFFFFF, edge: 0xD9DEE7)
        case "MICROSOFT", "OUTLOOK": ServiceTile(fill: 0x0F6CBD)
        case "NAVER": ServiceTile(fill: 0x03C75A, edge: 0x00803A)
        case "ICLOUD", "APPLE": ServiceTile(fill: 0x1F7AE0)
        case "DAUM": ServiceTile(fill: 0x2F6BFF)
        case "KAKAO": ServiceTile(fill: 0xFEE500, ink: 0x191919)
        case "YAHOO": ServiceTile(fill: 0x6001D2)
        case "AOL": ServiceTile(fill: 0x111111)
        case "FASTMAIL": ServiceTile(fill: 0x0067B9)
        case "ZOHO", "ZOHOPRO": ServiceTile(fill: 0xD8232A)
        case "KLORN": ServiceTile(fill: 0x111111)
        default: nil
        }
    }
}

/// A mail service's mark in its own colours: Gmail's M, Naver's green tile,
/// and a tile in the service's colour with its letters for the rest. The
/// service is named beside it or in the row's label, never by colour alone.
struct ProviderMark: View {
    let provider: String?
    static let side: CGFloat = 18

    private var isGmail: Bool { ["GOOGLE", "GMAIL"].contains(provider?.uppercased() ?? "") }

    var body: some View {
        let tile = ServiceTile.of(provider)
        let shape = RoundedRectangle(cornerRadius: Theme.Radius.chip)
        ZStack {
            if let tile {
                shape.fill(Theme.color(Theme.hex(tile.fill)))
                if let edge = tile.edge {
                    shape.strokeBorder(Theme.color(Theme.hex(edge)))
                }
            } else {
                shape.fill(Theme.surfaceRaised)
                shape.strokeBorder(Theme.line)
            }
            if isGmail {
                GmailM().frame(width: 13, height: 9.75)
            } else {
                let letters = tile == nil ? "@" : sourceMonogram(provider: provider)
                Text(letters)
                    .font(letters.count > 1 ? Theme.Typo.monogramTight : Theme.Typo.monogram)
                    .foregroundStyle(tile.map { Theme.color(Theme.hex($0.ink)) } ?? Theme.textDim)
            }
        }
        .frame(width: Self.side, height: Self.side)
        .accessibilityHidden(true)
    }
}

/// Gmail's M in its five colours, on the logo's own 88 by 66 grid.
private struct GmailM: View {
    var body: some View {
        Canvas { context, size in
            let scale = min(size.width / 88, size.height / 66)
            let place = CGAffineTransform(scaleX: scale, y: scale).translatedBy(x: -52, y: -42)
            for part in Self.parts() {
                context.fill(part.path.applying(place), with: .color(Theme.color(Theme.hex(part.color))))
            }
        }
    }

    private static func parts() -> [(color: UInt32, path: Path)] {
        func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }
        var left = Path()
        left.addLines([at(58, 108), at(72, 108), at(72, 74), at(52, 59), at(52, 102)])
        left.addCurve(to: at(58, 108), control1: at(52, 105.32), control2: at(54.69, 108))
        var right = Path()
        right.addLines([at(120, 74), at(120, 108), at(134, 108)])
        right.addCurve(to: at(140, 102), control1: at(137.32, 108), control2: at(140, 105.31))
        right.addLine(to: at(140, 59))
        var upperRight = Path()
        upperRight.addLines([at(120, 48), at(120, 74), at(140, 59), at(140, 51)])
        upperRight.addCurve(to: at(125.6, 43.8), control1: at(140, 43.58), control2: at(131.53, 39.35))
        var middle = Path()
        middle.addLines([at(72, 74), at(72, 48), at(96, 66), at(120, 48), at(120, 74), at(96, 92)])
        var upperLeft = Path()
        upperLeft.addLines([at(52, 51), at(52, 59), at(72, 74), at(72, 48), at(66.4, 43.8)])
        upperLeft.addCurve(to: at(52, 51), control1: at(60.46, 39.35), control2: at(52, 43.58))
        return [
            (0x4285F4, left), (0x34A853, right), (0xFBBC04, upperRight), (0xEA4335, middle),
            (0xC5221F, upperLeft),
        ]
    }
}
