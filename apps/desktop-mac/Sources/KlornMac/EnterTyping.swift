import AppKit
import ApplicationServices
import Carbon.HIToolbox
import Foundation
import os

// Typing a sign-in code into the app in front (EnterCode.swift decides).
//
// Only an empty, plain one-line field is typed into, and each digit is read back
// from it before the next goes out: the first that does not arrive, a field that
// cannot be read, or a focus that moves to another app, window or page, stops
// the typing. While an input method would take the digits, none is sent. Events
// are posted to the target's process alone, so a digit never lands in another
// app. The Return key is never sent. No title, address or digit is logged.

struct SystemCodeTyper: CodeTyping {
    func isAllowed() -> Bool { AXIsProcessTrusted() }

    func askPermission() {
        // kAXTrustedCheckOptionPrompt, a C global Swift 6 will not read.
        _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
    }

    func look(at pid: pid_t) async -> EnterPlace? {
        await Self.offMain { TargetApp(pid: pid).place(within: 2) }
    }

    func type(_ code: String, into place: EnterPlace, while going: @escaping @Sendable () -> Bool) async -> EnterTyped {
        guard await Self.keyboardTypesDigits() else { return .stopped(clear: false) }
        return await Self.offMain { TargetApp(pid: place.pid).type(code, into: place, while: going) }
    }

    /// Whether a digit key gives that digit now. A Japanese or Chinese input
    /// method can hold it back or change it, Vietnamese ones read digits as
    /// accents; the Korean one passes digits on. Main thread: macOS asks for it.
    @MainActor static func keyboardTypesDigits() -> Bool {
        guard let source = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue() else { return false }
        func read(_ key: CFString) -> AnyObject? {
            TISGetInputSourceProperty(source, key).map { Unmanaged<AnyObject>.fromOpaque($0).takeUnretainedValue() }
        }
        return enterKeyboardFits(
            isLayout: read(kTISPropertyInputSourceType) as? String == kTISTypeKeyboardLayout as String,
            isASCII: read(kTISPropertyInputSourceIsASCIICapable) as? Bool == true,
            language: (read(kTISPropertyInputSourceLanguages) as? [String])?.first)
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

/// A plain keyboard layout, an input method in its Latin mode, or Korean. Pure.
func enterKeyboardFits(isLayout: Bool, isASCII: Bool, language: String?) -> Bool {
    isLayout || isASCII || language?.split(separator: "-").first == "ko"
}

/// What an app answers when asked for its focused element.
enum EnterFocusAnswer: Equatable { case this, other, none, unknown }

/// Whether a field has the focus. Safari can answer that nothing has it while
/// the field in its focused window says it does: then both of those have to say
/// so, and anything unreadable is a no. Pure.
func enterFieldHasFocus(_ answer: EnterFocusAnswer, window: Bool?, field: Bool?) -> Bool {
    switch answer {
    case .this: true
    case .none: window == true && field == true
    case .other, .unknown: false
    }
}

/// How a digit ends that its field does not show. With the focus in another
/// window of the app or another text field by now it may have gone there,
/// whatever that one shows: a password field never tells. Pure.
func enterDigitNotShown(otherWindow: Bool, otherField: Bool, last: Bool) -> EnterTyped {
    otherWindow || otherField ? .strayed : last ? .unsure : .stopped(clear: true)
}

/// The one element of a tree that says it has the focus. A window, page, frame
/// or plain group around it (`holder`) may say so too. Anything else that does,
/// also around it, makes it two; then, as with none or with one that did not
/// answer, there is no result. Pure: elements by index, each with its parent.
func enterOnlyFocused(_ tree: [(parent: Int?, focused: Bool?, holder: Bool)]) -> Int? {
    guard tree.allSatisfy({ $0.focused != nil }) else { return nil }
    let claims = tree.indices.filter { tree[$0].focused == true }
    let innermost = enterInnermostFocused(tree)
    guard innermost.count == 1, claims.allSatisfy({ $0 == innermost[0] || tree[$0].holder }) else { return nil }
    return innermost[0]
}

/// The elements that say they have the focus and hold no other that does. Pure.
func enterInnermostFocused(_ tree: [(parent: Int?, focused: Bool?, holder: Bool)]) -> [Int] {
    let claims = tree.indices.filter { tree[$0].focused == true }
    var around: Set<Int> = []
    for claim in claims {
        var at = tree[claim].parent
        while let parent = at, around.insert(parent).inserted { at = tree[parent].parent }
    }
    return claims.filter { !around.contains($0) }
}

/// Whether an element only holds others: never one that takes text itself, and
/// not one of a kind Klorn does not know. Pure.
func enterIsHolder(role: String?, editable: Bool) -> Bool {
    let kinds = [kAXWindowRole, kAXSplitGroupRole, kAXScrollAreaRole, kAXGroupRole, "AXWebArea"]
    return !editable && role.map(kinds.contains) == true
}

/// Whether Klorn types into this kind of field: one line, not a search or
/// password field, and only when macOS says what it is. Pure.
func enterFieldIsPlain(role: String?, subrole: String?, subroleKnown: Bool) -> Bool {
    guard let role, subroleKnown else { return false }
    return [kAXTextFieldRole, kAXComboBoxRole, kAXIncrementorRole].contains(role)
        && ![kAXSecureTextFieldSubrole, kAXSearchFieldSubrole].contains(subrole)
}

/// Whether a field is one of a row of boxes for single digits: at least as many
/// fields of its size stand beside it as the code has digits. Pure.
func enterFieldIsBox(_ field: CGRect, among fields: [CGRect], digits: Int) -> Bool {
    digits > 1 && fields.filter {
        abs($0.minY - field.minY) <= 2 && abs($0.width - field.width) <= 2 && abs($0.height - field.height) <= 2
    }.count >= digits
}

/// Another app through the Accessibility API. Used on one background thread.
private final class TargetApp {
    private let pid: pid_t
    private let app: AXUIElement
    /// Chromium builds its accessibility tree only for a client that says so.
    private var switchedOn: [String] = []
    /// The field that said it has the focus when the app named none, and its
    /// window; and whether that was ever needed (for the browser checks).
    private var selfNamed: (field: AXUIElement, window: AXUIElement)?
    private(set) var usedSelfNamed = false
    /// Digits sent so far (for the browser checks).
    private(set) var sent = 0
    var goesBySelfNamed: Bool { usedSelfNamed || selfNamed != nil }

    init(pid: pid_t) {
        self.pid = pid
        app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 1)
    }

    deinit {
        for name in switchedOn { AXUIElementSetAttributeValue(app, name as CFString, kCFBooleanFalse) }
    }

    // MARK: reading

    /// An attribute; `known` is false when the app did not answer.
    private func read(_ element: AXUIElement, _ name: String) -> (value: CFTypeRef?, known: Bool) {
        var out: CFTypeRef?
        switch AXUIElementCopyAttributeValue(element, name as CFString, &out) {
        case .success: return (out, true)
        case .noValue, .attributeUnsupported: return (nil, true)
        default: return (nil, false)
        }
    }

    private func value(_ element: AXUIElement, _ name: String) -> CFTypeRef? { read(element, name).value }

    private func element(_ element: AXUIElement, _ name: String) -> AXUIElement? {
        guard let found = value(element, name), CFGetTypeID(found) == AXUIElementGetTypeID() else { return nil }
        return (found as! AXUIElement)
    }

    private var isFront: Bool { (value(app, kAXFrontmostAttribute) as? Bool) == true }

    private static let textRoles = [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole, kAXIncrementorRole]

    private var isSafari: Bool {
        NSRunningApplication(processIdentifier: pid)?.bundleIdentifier == "com.apple.Safari"
    }

    /// The element the app names. `nothing`: Safari's answer that none has the
    /// focus; no other error and no other app counts as that.
    private func appFocus() -> (element: AXUIElement?, nothing: Bool) {
        var out: CFTypeRef?
        let error = AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &out)
        if error == .success, let out, CFGetTypeID(out) == AXUIElementGetTypeID() {
            return ((out as! AXUIElement), false)
        }
        return (nil, error == .noValue && isSafari)
    }

    private func focusedElement() -> AXUIElement? {
        let named = appFocus()
        guard named.nothing else { return named.element }
        selfNamed = element(app, kAXFocusedWindowAttribute).flatMap { window in
            pageFocus(in: window).field.map { (field: $0, window: window) }
        }
        return selfNamed?.field
    }

    /// False when the element has no such attribute, nil when it did not answer.
    private func saysFocused(_ element: AXUIElement) -> Bool? {
        let answer = read(element, kAXFocusedAttribute)
        return answer.known ? (answer.value as? Bool ?? false) : nil
    }

    /// True too when that cannot be told.
    private func isEditable(_ element: AXUIElement) -> Bool {
        var writable = DarwinBoolean(false)
        switch AXUIElementIsAttributeSettable(element, kAXValueAttribute as CFString, &writable) {
        case .success: return writable.boolValue
        case .attributeUnsupported, .noValue: return false
        default: return true
        }
    }

    /// What in the window's page says it has the focus. Only the page in the
    /// tab that shows is in the window's tree; with two pages side by side, too
    /// many elements or too little time there is no result.
    private func pageFocus(in window: AXUIElement) -> (field: AXUIElement?, seen: Int, claims: Int) {
        let until = Date().addingTimeInterval(0.5)
        defer { AXUIElementSetMessagingTimeout(window, 1) }
        var open: [(element: AXUIElement, parent: Int?, inPage: Bool)] = [(window, nil, false)]
        var tree: [(parent: Int?, focused: Bool?, holder: Bool)] = [], elements: [(element: AXUIElement, inPage: Bool)] = []
        var pages = 0
        func result(_ field: AXUIElement?) -> (field: AXUIElement?, seen: Int, claims: Int) {
            (field, tree.count, enterInnermostFocused(tree).count)
        }
        while let at = open.popLast() {
            guard tree.count < 3000, Date() < until else { return result(nil) }
            // Each question may wait only for what is left of the time.
            guard limit(at.element, until: until) else { return result(nil) }
            let role = read(at.element, kAXRoleAttribute)
            guard role.known, limit(at.element, until: until) else { return result(nil) }
            let below = read(at.element, kAXChildrenAttribute)
            guard below.known else { return result(nil) }
            let isPage = role.value as? String == "AXWebArea"
            if isPage, !at.inPage { pages += 1 }
            guard pages < 2 else { return result(nil) }
            let index = tree.count
            guard limit(at.element, until: until) else { return result(nil) }
            let focused = saysFocused(at.element)
            guard focused != true || limit(at.element, until: until) else { return result(nil) }
            // Only asked of an element that says it has the focus.
            let holder = focused == true
                && enterIsHolder(role: role.value as? String, editable: isEditable(at.element))
            tree.append((parent: at.parent, focused: focused, holder: holder))
            elements.append((element: at.element, inPage: at.inPage))
            open += (below.value as? [AXUIElement] ?? []).map {
                (element: $0, parent: index, inPage: at.inPage || isPage)
            }
        }
        guard Date() < until, let only = enterOnlyFocused(tree), elements[only].inPage else { return result(nil) }
        let field = elements[only].element
        AXUIElementSetMessagingTimeout(field, 1)
        return result(field)
    }

    /// Makes the next question to this element end by then; false when it is
    /// too late to ask.
    private func limit(_ element: AXUIElement, until: Date) -> Bool {
        let left = until.timeIntervalSinceNow
        return left > 0.001 && AXUIElementSetMessagingTimeout(element, Float(left)) == .success
    }

    /// The focused element, when it is a text field that can be written.
    private func field() -> AXUIElement? {
        guard isFront, let focused = focusedElement(),
              let role = value(focused, kAXRoleAttribute) as? String,
              Self.textRoles.contains(role)
        else { return nil }
        var writable = DarwinBoolean(false)
        AXUIElementIsAttributeSettable(focused, kAXValueAttribute as CFString, &writable)
        return writable.boolValue ? focused : nil
    }

    /// What the field holds; nil when that cannot be read, which is never
    /// taken for an empty field.
    private func text(_ field: AXUIElement) -> String? {
        let (value, known) = read(field, kAXValueAttribute)
        switch value {
        case let text as String: return text
        case let number as NSNumber: return number.stringValue
        case nil where known && (self.value(field, kAXNumberOfCharactersAttribute) as? Int) == 0: return ""
        default: return nil
        }
    }

    private func isPlain(_ field: AXUIElement) -> Bool {
        let subrole = read(field, kAXSubroleAttribute)
        return enterFieldIsPlain(
            role: value(field, kAXRoleAttribute) as? String,
            subrole: subrole.value as? String, subroleKnown: subrole.known)
    }

    private func holds(_ field: AXUIElement, _ digits: String) -> Bool {
        guard let text = text(field) else { return false }
        return enterFieldShows(text, digits: digits)
            || (isNumber(field) && enterNumberShows(text, digits: digits))
    }

    private func isNumber(_ field: AXUIElement) -> Bool {
        value(field, kAXRoleAttribute) as? String == kAXIncrementorRole
    }

    /// False when only a number was read, without the zeros the code starts with.
    private func zerosSeen(_ field: AXUIElement, _ digits: String) -> Bool {
        guard isNumber(field), digits.count > 1, digits.first == "0" else { return true }
        return text(field).map { enterFieldShows($0, digits: digits) } == true
            || (value(field, kAXNumberOfCharactersAttribute) as? Int) == digits.count
    }

    /// The innermost web area with an address of its own decides: a frame's, not
    /// the page's that shows the frame. A frame written into its page
    /// (about:srcdoc, about:blank) has none and counts as that page. A browser
    /// field without any readable address is `unreadable`, never a guess, and so
    /// is one where the app did not answer. nil without a window.
    private func place(of field: AXUIElement) -> EnterPlace? {
        guard let window = element(field, kAXWindowAttribute) ?? element(app, kAXFocusedWindowAttribute)
        else { return nil }
        var page: EnterPage?
        var answered = true
        var at = field
        for _ in 0..<256 {
            let above = read(at, kAXParentAttribute)
            answered = above.known
            guard let parent = above.value, CFGetTypeID(parent) == AXUIElementGetTypeID() else { break }
            at = parent as! AXUIElement
            let role = read(at, kAXRoleAttribute)
            answered = role.known
            guard answered else { break }
            guard role.value as? String == "AXWebArea" else { continue }
            let address = read(at, kAXURLAttribute)
            answered = address.known
            let url = address.value as? URL
            page = EnterPage(url)
            guard page == nil, let url, ["about:srcdoc", "about:blank"].contains(url.absoluteString) else { break }
        }
        let running = NSRunningApplication(processIdentifier: pid)
        return EnterPlace(
            pid: pid, app: running?.localizedName ?? "", page: page,
            unreadable: page == nil && (!answered || Self.isBrowser(running?.bundleURL)),
            plain: isPlain(field), window: EnterWindow(element: window),
            title: value(window, kAXTitleAttribute) as? String ?? "")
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
        findField(within: seconds).flatMap(place(of:))
    }

    #if DEBUG
    /// This app's window that shows this test page, and whether it is in front.
    private func window(showing page: String) -> AXUIElement? {
        (value(app, kAXWindowsAttribute) as? [AXUIElement] ?? []).first { title(of: $0).contains("KTEST|\(page)|") }
    }
    func isInFront(_ page: String) -> Bool { isFront && windowTitle().contains("KTEST|\(page)|") }
    func title(showing page: String) -> String { window(showing: page).map(title(of:)) ?? "" }

    /// Clicks into the field of this test page, as a person does, and says
    /// whether the cursor is there. A new Safari window may have it nowhere.
    func prepare(_ page: String) -> Bool {
        let ready = {
            self.isInFront(page) && self.place(within: 0.3)?.page?.host == "localhost"
        }
        for _ in 0..<12 {
            if ready() { usleep(300_000); if ready() { return true } }
            show(page)
            usleep(300_000)
            if isInFront(page), let window = focusedWindow, let field = pageField(in: window) { click(field) }
            usleep(300_000)
        }
        print("not ready: front=\(isFront) window=\(windowTitle())")
        return false
    }

    /// What the search in the page finds, whatever the app itself names.
    /// `frozen`: while the app does not answer at all.
    func searchReport(frozen: Bool) -> String {
        guard let window = focusedWindow else { return "no window" }
        if frozen { kill(pid, SIGSTOP) }
        let started = Date()
        let (field, seen, claims) = pageFocus(in: window)
        let ms = Int(Date().timeIntervalSince(started) * 1000)
        if frozen { kill(pid, SIGCONT) }
        let kind = field.map { isPlain($0) ? "plain" : "other kind" } ?? "nothing"
        // `claims`: apart from what only stands around another one.
        return "\(kind) claims=\(claims) seen=\(seen) ms=\(ms) "
            + "app names one=\(appFocus().element != nil)"
    }

    /// The focus moves to another field of the page ("two") after the field was
    /// checked: where does a digit go then?
    func gap() -> Never {
        guard let first = findField(within: 2), let window = focusedWindow,
              let second = pageField(in: window, not: first) else { print("no field"); exit(1) }
        AXUIElementSetAttributeValue(second, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        let moved = wait(2) { self.hasFocus(second) }
        for event in press("7") ?? [] { event.postToPid(pid) }
        usleep(1_500_000)
        print("moved=\(moved) checked=\(text(first) ?? "nil") other=\(text(second) ?? "nil")")
        exit(moved ? 0 : 1)
    }

    private func click(_ field: AXUIElement) {
        guard let box = frame(of: field) else { return }
        let point = CGPoint(x: box.midX, y: box.midY)
        for type in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
            CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: .left)?
                .post(tap: .cghidEventTap)
            usleep(30_000)
        }
    }

    private func pageField(in window: AXUIElement, not other: AXUIElement? = nil) -> AXUIElement? {
        var open: [(AXUIElement, Bool)] = [(window, false)]
        for _ in 0..<2000 {
            guard let (at, inPage) = open.popLast() else { return nil }
            let role = value(at, kAXRoleAttribute) as? String
            if inPage, role == kAXTextFieldRole, other.map({ !CFEqual($0, at) }) ?? true { return at }
            let below = value(at, kAXChildrenAttribute) as? [AXUIElement] ?? []
            open += below.map { ($0, inPage || role == "AXWebArea") }
        }
        return nil
    }

    var focusedWindow: AXUIElement? { element(app, kAXFocusedWindowAttribute) }
    func title(of window: AXUIElement) -> String { value(window, kAXTitleAttribute) as? String ?? "" }

    /// Bring that window to the front as another program would.
    func show(_ page: String) {
        AXUIElementSetAttributeValue(app, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
        guard let window = window(showing: page), !isInFront(page) else { return }
        AXUIElementSetAttributeValue(window, kAXMainAttribute as CFString, kCFBooleanTrue)
        AXUIElementPerformAction(window, kAXRaiseAction as CFString)
    }

    /// What a number field tells about its text (made-up digits only).
    func numberReport() -> String {
        guard let field = field(), isNumber(field) else { return "" }
        var names: CFArray?
        AXUIElementCopyAttributeNames(field, &names)
        let inside = (value(field, kAXChildrenAttribute) as? [AXUIElement] ?? []).map {
            "\(value($0, kAXRoleAttribute) as? String ?? "?")=\(text($0) ?? "-")"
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

    private func press(_ digit: Character) -> [CGEvent]? {
        guard let n = digit.wholeNumberValue, (0...9).contains(n) else { return nil }
        var unit = UInt16(48 + n)
        let events = [true, false].compactMap { down in
            CGEvent(keyboardEventSource: nil, virtualKey: Self.keys[n], keyDown: down)
        }
        for event in events {
            event.flags = []
            event.keyboardSetUnicodeString(stringLength: 1, unicodeString: &unit)
        }
        return events.count == 2 ? events : nil
    }

    private func frame(of field: AXUIElement) -> CGRect? {
        var at = CGPoint.zero, size = CGSize.zero
        guard let position = value(field, kAXPositionAttribute), CFGetTypeID(position) == AXValueGetTypeID(),
              let extent = value(field, kAXSizeAttribute), CFGetTypeID(extent) == AXValueGetTypeID(),
              AXValueGetValue(position as! AXValue, .cgPoint, &at),
              AXValueGetValue(extent as! AXValue, .cgSize, &size) else { return nil }
        return CGRect(origin: at, size: size)
    }

    /// Looks around the field, a few levels up, for the other boxes.
    /// `anywhere`: as many text fields as digits, whatever their size and order.
    private func isBox(_ field: AXUIElement, digits: Int, anywhere: Bool = false) -> Bool {
        guard digits > 1, let mine = frame(of: field) else { return false }
        var top = field
        for _ in 0..<4 {
            guard let above = element(top, kAXParentAttribute) else { return false }
            top = above
            var open = [top], fields: [CGRect] = []
            for _ in 0..<150 {
                guard let at = open.popLast() else { break }
                let role = value(at, kAXRoleAttribute) as? String
                if role == kAXTextFieldRole || role == kAXIncrementorRole {
                    if let box = frame(of: at) { fields.append(box) }
                } else {
                    open += value(at, kAXChildrenAttribute) as? [AXUIElement] ?? []
                }
            }
            if anywhere, fields.count >= digits { return true }
            if enterFieldIsBox(mine, among: fields, digits: digits) { return true }
            if value(top, kAXRoleAttribute) as? String == "AXWebArea" { return false }
        }
        return false
    }

    /// Whether the app's keys go to another of its windows by now.
    private func hasOtherWindow(than place: EnterPlace) -> Bool {
        element(app, kAXFocusedWindowAttribute).map { EnterWindow(element: $0) != place.window } == true
    }

    /// Whether another text field has the focus now, of any kind.
    private func hasOtherField(than field: AXUIElement) -> Bool {
        self.field().map { !CFEqual($0, field) } == true
    }

    /// Where the focus went when it is not in this field any more: another
    /// window of the app or field of the page, or another page. nil for another
    /// app, or none of these.
    private func movedOn(from field: AXUIElement, _ place: EnterPlace) -> EnterTyped? {
        guard isFront else { return nil }
        if hasOtherWindow(than: place) { return .strayed }
        guard let now = self.field(), !CFEqual(now, field) else { return nil }
        return self.place(of: now)?.isSame(as: place) == true ? .strayed : .otherPlace
    }

    private func hasFocus(_ field: AXUIElement) -> Bool {
        let named = appFocus()
        if let element = named.element {
            return enterFieldHasFocus(CFEqual(element, field) ? .this : .other, window: nil, field: nil)
        }
        guard named.nothing, let last = selfNamed, CFEqual(last.field, field) else { return false }
        usedSelfNamed = true
        // The field last: its answer is the freshest when the key goes out.
        let window = element(app, kAXFocusedWindowAttribute).map { CFEqual($0, last.window) }
        return enterFieldHasFocus(.none, window: window, field: saysFocused(field))
    }

    /// With a modifier held a digit is a shortcut.
    private func keysReleased() -> Bool {
        wait(1) {
            CGEventSource.flagsState(.combinedSessionState)
                .isDisjoint(with: [.maskShift, .maskControl, .maskAlternate, .maskCommand])
        }
    }

    /// Type the code into the focused, empty field, one digit at a time.
    func type(_ code: String, into place: EnterPlace, while going: () -> Bool = { true }) -> EnterTyped {
        guard var field = findField(within: 1) else { return .noField }
        guard let here = self.place(of: field), here.isSame(as: place) else { return .otherPlace }
        guard here.plain else { return .otherKind }
        guard let already = text(field) else { return .stopped(clear: false) }
        guard already.isEmpty else { return .stopped(clear: true) }
        guard keysReleased() else { return .stopped(clear: false) }
        var held = ""
        // Whether the page has one box per digit; the first digit tells.
        var boxes = false
        var filled: [(field: AXUIElement, digits: String)] = []
        for (n, digit) in code.enumerated() {
            // A limit of macOS: a key goes to an app, which gives it to whatever
            // has the focus when it arrives. The focus is therefore the last
            // thing asked. A window of the same app, or a field of the page,
            // that gets it in the moment after can still get this one digit,
            // never a second:
            // the field does not show it, the typing ends and says so.
            guard let now = self.field(), CFEqual(now, field), let events = press(digit),
                  going(), hasFocus(field) else {
                return n == 0 ? .stopped(clear: false) : movedOn(from: field, place) ?? .stopped(clear: true)
            }
            for event in events { event.postToPid(pid) }
            sent += 1
            held.append(digit)
            let last = n + 1 == code.count
            guard wait(0.5, { holds(field, held) }) else {
                return enterDigitNotShown(
                    otherWindow: hasOtherWindow(than: place), otherField: hasOtherField(than: field), last: last)
            }
            if last {
                let shown = zerosSeen(field, held) && filled.allSatisfy { holds($0.field, $0.digits) }
                // One field with all of it, among as many as there are digits,
                // may be the first of boxes that were not told apart.
                return shown && (boxes || !isBox(field, digits: code.count, anywhere: true)) ? .all : .unsure
            }
            var next: AXUIElement?
            let jumped = {
                next = self.field().flatMap { CFEqual($0, field) ? nil : $0 }
                return next != nil
            }
            var moved = wait(n == 0 ? 0.25 : boxes ? 0.8 : 0.03, jumped)
            // Beside other boxes the rest must not all go into the first one.
            if n == 0, !moved, isBox(field, digits: code.count) {
                boxes = true
                moved = wait(0.6, jumped)
            }
            if boxes, !moved { return .stopped(clear: true) }
            if let next {
                guard let there = self.place(of: next), there.isSame(as: place) else { return .otherPlace }
                // Boxes move on from the first digit; later it is another field.
                // "Clear the field" would point at that one.
                guard n == 0 || boxes, there.plain, text(next)?.isEmpty == true else { return .strayed }
                boxes = true
                filled.append((field, held))
                field = next
                held = ""
            }
        }
        return .all
    }
}

#if DEBUG
/// `KlornMac --enter-live-check …`: types made-up digits into the app in front
/// and prints how it went and what its window's title says arrived
/// (scripts/enter-live-check.sh, run by desktop-enter.yml).
///
/// - `<pid> <code>`: the page in front.
/// - `<pid> <code> stop`: the same, told to stop after two digits.
/// - `<pid> <code> <other pid> <other page> <ms>`: the same while a window with
///   another test page comes to the front, that long after the first digit went
///   in, of another app or (the same pid) of this one. `none` leaves it where it
///   is, as a control.
/// - `ready <pid> <page>`: puts the cursor into that test page first.
/// - `search <pid>`: what the search for the focused field in the page finds;
///   with `frozen`, while the app does not answer.
/// - `gap <pid>`: a digit sent after the focus moved on within the page.
/// - `keyboard <input source>`: switches the keyboard's input source.
enum EnterLiveCheck {
    @MainActor static func run(_ arguments: [String]) -> Never {
        if arguments.count == 2, arguments[0] == "keyboard" { exit(select(arguments[1]) ? 0 : 1) }
        if arguments.count == 3, arguments[0] == "ready", let pid = pid_t(arguments[1]) {
            exit(TargetApp(pid: pid).prepare(arguments[2]) ? 0 : 1)
        }
        if arguments.count >= 2, arguments[0] == "search", let pid = pid_t(arguments[1]) {
            print(TargetApp(pid: pid).searchReport(frozen: arguments.last == "frozen"))
            exit(0)
        }
        if arguments.count == 2, arguments[0] == "gap", let pid = pid_t(arguments[1]) { TargetApp(pid: pid).gap() }
        guard arguments.count >= 2, let pid = pid_t(arguments[0]) else { exit(2) }
        let code = arguments[1]
        guard AXIsProcessTrusted() else { print("no accessibility permission"); exit(3) }
        let target = TargetApp(pid: pid)
        guard let place = target.place(within: 5) else { print("no field"); exit(arguments.count == 5 ? 4 : 1) }
        if place.unreadable { print("unreadable title=\(target.windowTitle())"); exit(0) }
        if arguments.count == 5, let other = pid_t(arguments[2]) {
            focusChange(target, place, code: code, other: other, page: arguments[3], delay: UInt32(arguments[4]))
        }
        let stops = arguments.last == "stop"
        var asked = 0
        let going = { asked += 1; return !stops || asked <= 2 }
        let typed = SystemCodeTyper.keyboardTypesDigits()
            ? target.type(code, into: place, while: going) : .stopped(clear: false)
        usleep(400_000)
        // Asked of the window: the field is gone once a page has moved on.
        let title = TargetApp(pid: pid).windowTitle()
        print("\(typed) host=\(place.page?.host ?? "-") title=\(title)")
        let number = target.numberReport()
        if !number.isEmpty { print("     number field: \(number)") }
        exit(0)
    }

    /// Another app that comes to the front must get no digit; another window of
    /// the same app at most one, and only when the result says `strayed`.
    /// The typing must end soon after with a stop, and the result may say "all"
    /// only when all arrived. Then the other field is typed into, unless it got
    /// a digit: it had the focus and takes digits.
    ///
    /// A try counts only when at least one digit was sent before the other
    /// window was called, the typing had not ended by itself, and the other
    /// field was shown to take digits.
    private static func focusChange(
        _ target: TargetApp, _ place: EnterPlace, code: String, other: pid_t, page: String, delay: UInt32?
    ) -> Never {
        guard let window = target.focusedWindow else { print("no window"); exit(1) }
        let jumped = DispatchSemaphore(value: 0), underWay = DispatchSemaphore(value: 0)
        let frontAt = OSAllocatedUnfairLock(initialState: UInt64.max)
        if let delay {
            DispatchQueue.global(qos: .userInteractive).async {
                underWay.wait()
                usleep(delay * 1000)
                let thief = TargetApp(pid: other)
                thief.show(page)
                for _ in 0..<300 where !thief.isInFront(page) { usleep(10_000) }
                if thief.isInFront(page) { frontAt.withLock { $0 = DispatchTime.now().uptimeNanoseconds } }
                jumped.signal()
            }
        }
        // The way the field was found, before another window can change it.
        let bySelf = target.goesBySelfNamed
        // Asked before every digit: the second time one has gone in.
        var asked = 0
        let typed = target.type(code, into: place, while: {
            asked += 1
            if asked == 2 { underWay.signal() }
            return true
        })
        let endedAt = DispatchTime.now().uptimeNanoseconds
        let midway = asked >= 2 && target.sent > 0 && typed != .all && typed != .unsure
        underWay.signal()
        if delay != nil { jumped.wait() }
        let changedAt = frontAt.withLock { $0 }
        // One digit may be on its way, and is waited for up to half a second.
        let late = endedAt > changedAt && endedAt - changedAt > (typed == .all ? 100_000_000 : 900_000_000)
        // Browsers slow the timers of a page that is covered.
        usleep(1_500_000)
        let thief = TargetApp(pid: other)
        let came = thief.isInFront(page)
        let got = arrived(target.title(of: window)) ?? "?", stray = arrived(thief.title(showing: page)) ?? "?"
        let honest = switch typed {
        case .all: got == code
        case .unsure: got.count + 1 >= code.count
        case .stopped, .otherPlace, .strayed, .noField: got.count < code.count
        case .otherKind: false
        }
        if delay == nil { thief.show(page); usleep(1_000_000) }
        let accepts = thief.place(within: 2).map { thief.type(code, into: $0) }
        usleep(1_500_000)
        let took = arrived(thief.title(showing: page)) ?? "?"
        let one = other == place.pid && stray.count == 1 && stray != "?" && typed == .strayed
        // Whether the app did right, and whether the try proves it.
        let right = (delay != nil || typed == .all) && !late && (got == "?" || honest) && (got == "?" || code.hasPrefix(got))
            && (one || ["", "?"].contains(stray))
        let counts = came == (delay != nil) && (delay == nil || midway) && got != "?" && (one || (stray == "" && accepts == .all && took == code))
        print("\(!right ? "bad" : counts ? "ok" : "no proof") \(typed) sent=\(target.sent) arrived=\(got) other=\(stray) came=\(came) "
            + "late=\(late) named=\(bySelf || target.usedSelfNamed ? "field" : "app") otherTakes=\(took)")
        exit(!right ? 1 : counts ? 0 : 4)
    }

    /// The digits a test page's title says it holds; nil without such a page.
    private static func arrived(_ title: String) -> String? {
        title.split(separator: "|", omittingEmptySubsequences: false)
            .first { $0.hasPrefix("v=") }.map { String($0.dropFirst(2)) }
    }

    @MainActor private static func select(_ id: String) -> Bool {
        let wanted = [kTISPropertyInputSourceID as String: id] as CFDictionary
        guard let list = TISCreateInputSourceList(wanted, true)?.takeRetainedValue() as? [TISInputSource],
              let source = list.first else { print("\(id): not on this Mac"); return false }
        // A mode of an input method needs the method itself switched on too.
        let method = [kTISPropertyInputSourceID as String: id.split(separator: ".").dropLast().joined(separator: ".")]
        for owner in TISCreateInputSourceList(method as CFDictionary, true)?.takeRetainedValue() as? [TISInputSource] ?? [] {
            TISEnableInputSource(owner)
        }
        TISEnableInputSource(source)
        let status = TISSelectInputSource(source)
        RunLoop.current.run(until: Date().addingTimeInterval(1))
        let now = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue()
        let name = now.flatMap { TISGetInputSourceProperty($0, kTISPropertyInputSourceID) }
            .map { Unmanaged<CFString>.fromOpaque($0).takeUnretainedValue() as String } ?? "-"
        print("keyboard \(name) (\(status)), digits=\(SystemCodeTyper.keyboardTypesDigits())")
        return name == id
    }
}
#endif
