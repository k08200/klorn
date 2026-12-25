import AppKit
import ApplicationServices
import Foundation

// Typing a sign-in code into the app in front (EnterCode.swift decides).
//
// Only an empty text field is typed into, and each digit is read back from it
// before the next goes out: the first that does not arrive, or a focus that
// moves to another app or page, stops the typing. Events are posted to the
// target's process alone, so a digit never lands in another app. The Return
// key is never sent. No title, address or digit is logged.

struct SystemCodeTyper: CodeTyping {
    func isAllowed() -> Bool { AXIsProcessTrusted() }

    func askPermission() {
        // kAXTrustedCheckOptionPrompt, a C global Swift 6 will not read.
        _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
    }

    func look(at pid: pid_t) async -> EnterPlace? {
        await Self.offMain { TargetApp(pid: pid).place(within: 2) }
    }

    func type(_ code: String, into place: EnterPlace) async -> EnterTyped {
        await Self.offMain { TargetApp(pid: place.pid).type(code, into: place) }
    }

    /// Accessibility calls wait for the other app: never on the main thread,
    /// nor on Swift's own small pool.
    private static func offMain<T: Sendable>(_ work: @escaping @Sendable () -> T) async -> T {
        await withCheckedContinuation { done in
            DispatchQueue.global(qos: .userInitiated).async { done.resume(returning: work()) }
        }
    }
}

/// Whether a field's text is these digits, in whatever grouping the page puts
/// them ("481-592"). Pure.
func enterFieldShows(_ text: String, digits: String) -> Bool {
    !text.contains(where: \.isLetter) && text.filter(\.isNumber) == digits
}

/// Whether a number field's value is these digits. Chrome reports a number, not
/// the text: "048" reads as 48, so leading zeros are not in it. Pure.
func enterNumberShows(_ value: String, digits: String) -> Bool {
    !digits.isEmpty && value == (digits.drop { $0 == "0" }.isEmpty ? "0" : String(digits.drop { $0 == "0" }))
}

/// Another app through the Accessibility API. Used on one background thread.
private final class TargetApp {
    private let pid: pid_t
    private let app: AXUIElement
    /// Chromium builds its accessibility tree only for a client that says so.
    private var switchedOn: [String] = []

    init(pid: pid_t) {
        self.pid = pid
        app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 1)
    }

    deinit {
        for name in switchedOn { AXUIElementSetAttributeValue(app, name as CFString, kCFBooleanFalse) }
    }

    // MARK: reading

    private func value(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
        var out: CFTypeRef?
        return AXUIElementCopyAttributeValue(element, name as CFString, &out) == .success ? out : nil
    }

    private func element(_ element: AXUIElement, _ name: String) -> AXUIElement? {
        guard let found = value(element, name), CFGetTypeID(found) == AXUIElementGetTypeID() else { return nil }
        return (found as! AXUIElement)
    }

    private var isFront: Bool { (value(app, kAXFrontmostAttribute) as? Bool) == true }

    /// The focused element, when it is a text field that can be written.
    private func field() -> AXUIElement? {
        guard isFront, let focused = element(app, kAXFocusedUIElementAttribute),
              let role = value(focused, kAXRoleAttribute) as? String,
              [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole, kAXIncrementorRole].contains(role)
        else { return nil }
        var writable = DarwinBoolean(false)
        AXUIElementIsAttributeSettable(focused, kAXValueAttribute as CFString, &writable)
        return writable.boolValue ? focused : nil
    }

    private func text(_ field: AXUIElement) -> String {
        switch value(field, kAXValueAttribute) {
        case let text as String: text
        case let number as NSNumber: number.stringValue
        default: ""
        }
    }

    private func isSecure(_ field: AXUIElement) -> Bool {
        value(field, kAXSubroleAttribute) as? String == kAXSecureTextFieldSubrole
    }

    private func holds(_ field: AXUIElement, _ digits: String) -> Bool {
        let text = text(field)
        // A password field only shows how many characters it holds.
        if isSecure(field) { return text.count == digits.count }
        return enterFieldShows(text, digits: digits)
            || (isNumber(field) && enterNumberShows(text, digits: digits))
    }

    private func isNumber(_ field: AXUIElement) -> Bool {
        value(field, kAXRoleAttribute) as? String == kAXIncrementorRole
    }

    /// False when only a number was read, without the zeros the code starts with.
    private func zerosSeen(_ field: AXUIElement, _ digits: String) -> Bool {
        guard isNumber(field), digits.count > 1, digits.first == "0" else { return true }
        return enterFieldShows(text(field), digits: digits)
            || (value(field, kAXNumberOfCharactersAttribute) as? Int) == digits.count
    }

    /// The innermost web area with an address of its own decides: a frame's, not
    /// the page's that shows the frame. A frame written into its page
    /// (about:srcdoc, about:blank) has none and counts as that page. A browser
    /// field without any readable address is `unreadable`, never a guess.
    private func place(of field: AXUIElement) -> EnterPlace {
        var page: EnterPage?
        var at = field
        for _ in 0..<256 {
            guard let parent = element(at, kAXParentAttribute) else { break }
            at = parent
            guard value(at, kAXRoleAttribute) as? String == "AXWebArea" else { continue }
            let url = value(at, kAXURLAttribute) as? URL
            page = EnterPage(url)
            guard page == nil, let url, ["about:srcdoc", "about:blank"].contains(url.absoluteString) else { break }
        }
        let running = NSRunningApplication(processIdentifier: pid)
        return EnterPlace(
            pid: pid, app: running?.localizedName ?? "", page: page,
            unreadable: page == nil && Self.isBrowser(running?.bundleURL), window: windowTitle())
    }

    func windowTitle() -> String {
        element(app, kAXFocusedWindowAttribute).flatMap { value($0, kAXTitleAttribute) as? String } ?? ""
    }

    /// An app that opens web links.
    private static func isBrowser(_ bundle: URL?) -> Bool {
        guard let bundle, let web = URL(string: "https://klorn.ai") else { return false }
        return NSWorkspace.shared.urlsForApplications(toOpen: web)
            .contains { $0.standardizedFileURL == bundle.standardizedFileURL }
    }

    private func wait(_ seconds: Double, _ ready: () -> Bool) -> Bool {
        let until = Date().addingTimeInterval(seconds)
        while !ready() {
            if Date() >= until { return false }
            usleep(10_000)
        }
        return true
    }

    /// The focused field, turning a browser's accessibility on if it is off.
    private func findField(within seconds: Double) -> AXUIElement? {
        var found: AXUIElement?
        let look = { found = self.field(); return found != nil }
        if wait(0.2, look) { return found }
        for name in ["AXManualAccessibility", "AXEnhancedUserInterface"]
        where value(app, name) as? Bool != true {
            if AXUIElementSetAttributeValue(app, name as CFString, kCFBooleanTrue) == .success {
                switchedOn.append(name)
            }
        }
        _ = wait(seconds, look)
        return found
    }

    func place(within seconds: Double) -> EnterPlace? {
        findField(within: seconds).map(place(of:))
    }

    #if DEBUG
    /// What a number field tells about its text (made-up digits only).
    func numberReport() -> String {
        guard let field = field(), isNumber(field) else { return "" }
        var names: CFArray?
        AXUIElementCopyAttributeNames(field, &names)
        let inside = (value(field, kAXChildrenAttribute) as? [AXUIElement] ?? []).map {
            "\(value($0, kAXRoleAttribute) as? String ?? "?")=\(text($0))"
        }
        return "value=\(String(describing: value(field, kAXValueAttribute))) "
            + "description=\(value(field, kAXValueDescriptionAttribute) as? String ?? "-") "
            + "length=\(String(describing: value(field, kAXNumberOfCharactersAttribute))) "
            + "inside=\(inside) names=\((names as? [String] ?? []).joined(separator: ","))"
    }
    #endif

    // MARK: typing

    /// The top row's key codes; the text on the event makes the digit whatever
    /// the keyboard layout.
    private static let keys: [CGKeyCode] = [29, 18, 19, 20, 21, 23, 22, 26, 28, 25]

    private func send(_ digit: Character) -> Bool {
        guard let n = digit.wholeNumberValue, (0...9).contains(n) else { return false }
        var unit = UInt16(48 + n)
        for down in [true, false] {
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: Self.keys[n], keyDown: down)
            else { return false }
            event.flags = []
            event.keyboardSetUnicodeString(stringLength: 1, unicodeString: &unit)
            event.postToPid(pid)
        }
        return true
    }

    /// With a modifier held a digit is a shortcut.
    private func keysReleased() -> Bool {
        wait(1) {
            CGEventSource.flagsState(.combinedSessionState)
                .isDisjoint(with: [.maskShift, .maskControl, .maskAlternate, .maskCommand])
        }
    }

    /// Type the code into the focused, empty field, one digit at a time.
    func type(_ code: String, into place: EnterPlace) -> EnterTyped {
        guard var field = findField(within: 1) else { return .noField }
        guard self.place(of: field).isSame(as: place) else { return .otherPlace }
        guard text(field).isEmpty else { return .stopped(clear: true) }
        guard keysReleased() else { return .stopped(clear: false) }
        var held = ""
        // Whether the page has one box per digit; the first digit tells.
        var boxes = false
        for (n, digit) in code.enumerated() {
            guard let now = self.field(), CFEqual(now, field), send(digit) else {
                return .stopped(clear: n > 0)
            }
            held.append(digit)
            let last = n + 1 == code.count
            guard wait(0.5, { holds(field, held) }) else { return last ? .unsure : .stopped(clear: true) }
            if last { return zerosSeen(field, held) ? .all : .unsure }
            var next: AXUIElement?
            let moved = wait(n == 0 ? 0.25 : boxes ? 0.8 : 0.03) {
                next = self.field().flatMap { CFEqual($0, field) ? nil : $0 }
                return next != nil
            }
            if boxes, !moved { return .stopped(clear: true) }
            boxes = boxes || moved
            if let next {
                guard self.place(of: next).isSame(as: place) else { return .otherPlace }
                guard text(next).isEmpty else { return .stopped(clear: true) }
                field = next
                held = ""
            }
        }
        return .all
    }
}

#if DEBUG
/// `KlornMac --enter-live-check <pid> [code]`: types made-up digits into the
/// app in front and prints how it went and what its window's title says
/// arrived (scripts/enter-live-check.sh, run by the Desktop workflow).
enum EnterLiveCheck {
    static func run(_ arguments: [String]) -> Never {
        guard let pid = arguments.first.flatMap({ pid_t($0) }) else { exit(2) }
        guard AXIsProcessTrusted() else { print("no accessibility permission"); exit(3) }
        let target = TargetApp(pid: pid)
        guard let place = target.place(within: 5) else { print("no field"); exit(1) }
        let typed = target.type(arguments.dropFirst().first ?? "048159", into: place)
        usleep(400_000)
        // Asked of the window: the field is gone once a page has moved on.
        let title = TargetApp(pid: pid).windowTitle()
        print("\(typed) host=\(place.page?.host ?? "-") title=\(title)")
        let number = target.numberReport()
        if !number.isEmpty { print("     number field: \(number)") }
        exit(0)
    }
}
#endif
