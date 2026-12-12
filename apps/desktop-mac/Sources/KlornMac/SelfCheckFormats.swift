import Foundation

// Self-check for localized format strings, run by `KlornMac --self-check`.
// `String(format:)` trusts the string: a "%@" fed an Int, or a specifier with
// no argument, reads a bad pointer and crashes, but only in the language and
// screen that use it. The rendered samples in SelfCheck.swift are a hand-kept
// list in one language, so these checks cover every key and every call that
// names its key as a literal. They compare specifiers and argument COUNTS.
// Still covered only by those samples: argument TYPES at the call site, and
// calls whose key is chosen at runtime (`L(title, n)`).

/// What a format string expects: position → conversion, e.g.
/// "%2$@ (%1$d)" → [1: ["d"], 2: ["@"]]. "%%" expects nothing.
func formatSignature(_ format: String) -> [Int: Set<String>] {
    let pattern = #"%(?:(\d+)\$)?[-+ #0]*\d*(?:\.\d+)?((?:hh|h|ll|l|q|z|t|j|L)?[@dDiuUxXoOfFeEgGcCsSpaA%])"#
    guard let regex = try? NSRegularExpression(pattern: pattern) else { return [:] }
    let text = format as NSString
    var signature: [Int: Set<String>] = [:]
    var nextPosition = 1
    for match in regex.matches(in: format, range: NSRange(location: 0, length: text.length)) {
        let conversion = text.substring(with: match.range(at: 2))
        if conversion == "%" { continue }
        let explicit = match.range(at: 1)
        let position: Int
        if explicit.location != NSNotFound {
            position = Int(text.substring(with: explicit)) ?? 0
        } else {
            position = nextPosition
            nextPosition += 1
        }
        signature[position, default: []].insert(conversion)
    }
    return signature
}

/// One `L("key", …)` call: the literal key and how many arguments follow it.
struct LocalizedCall: Equatable {
    let key: String
    let argumentCount: Int
    let line: Int
}

/// Every `L("…")` / `L10n.t("…")` call with a literal key in `source`.
/// Comment lines are skipped. A key built at runtime cannot be read here.
func localizedCalls(in source: String) -> [LocalizedCall] {
    let code = source.split(separator: "\n", omittingEmptySubsequences: false)
        .map { $0.drop(while: \.isWhitespace).hasPrefix("//") ? "" : String($0) }
        .joined(separator: "\n")
    let pattern = #"(?<![A-Za-z0-9_.])(?:L|L10n\.t)\(\s*"([^"\\]+)""#
    guard let regex = try? NSRegularExpression(pattern: pattern) else { return [] }
    let text = code as NSString
    let units = Array(code.utf16)
    return regex.matches(in: code, range: NSRange(location: 0, length: text.length)).compactMap { match -> LocalizedCall? in
        guard let count = trailingArgumentCount(units, from: NSMaxRange(match.range)) else { return nil }
        return LocalizedCall(
            key: text.substring(with: match.range(at: 1)), argumentCount: count,
            line: units[..<match.range.location].filter { $0 == asciiUnit("\n") }.count + 1)
    }
}

private func asciiUnit(_ scalar: Unicode.Scalar) -> UInt16 { UInt16(UInt8(ascii: scalar)) }

/// Counts the arguments between `start` (just past the key) and the call's
/// closing parenthesis. Commas inside nested brackets and strings belong to an
/// argument. nil when the call never closes.
private func trailingArgumentCount(_ units: [UInt16], from start: Int) -> Int? {
    // Each open bracket or string. A string's "\(" opens a bracket, so its
    // matching ")" drops back into that string.
    enum Scope { case bracket, string }
    let quote = asciiUnit("\""), backslash = asciiUnit("\\"), comma = asciiUnit(",")
    let open = asciiUnit("(")
    let openers = Set("([{".utf16), closers = Set(")]}".utf16)
    var scopes: [Scope] = []
    var count = 0
    var index = start
    while index < units.count {
        let unit = units[index]
        if scopes.last == .string {
            if unit == backslash {
                if index + 1 < units.count, units[index + 1] == open { scopes.append(.bracket) }
                index += 1
            } else if unit == quote {
                scopes.removeLast()
            }
        } else if unit == quote {
            scopes.append(.string)
        } else if openers.contains(unit) {
            scopes.append(.bracket)
        } else if closers.contains(unit) {
            if scopes.isEmpty { return count }
            scopes.removeLast()
        } else if unit == comma, scopes.isEmpty {
            count += 1
        }
        index += 1
    }
    return nil
}

/// Every format-string check, as (name, passed).
func formatSelfChecks(sourceDir: URL) -> [(String, Bool)] {
    var results: [(String, Bool)] = []
    func check(_ name: String, _ problems: [String]) {
        results.append((name, problems.isEmpty))
        for problem in problems.prefix(10) { print("      \(problem)") }
    }
    func check(_ name: String, _ passed: Bool) { results.append((name, passed)) }

    // MARK: the readers themselves (a reader that finds nothing would pass everything)
    check("format reader: types, order, positions, precision and %%",
          formatSignature("%@ has %d") == [1: ["@"], 2: ["d"]]
              && formatSignature("%2$@ (%1$d)") == [1: ["d"], 2: ["@"]]
              && formatSignature("100%% of %.1f") == [1: ["f"]]
              && formatSignature("%ld") != formatSignature("%d")
              && formatSignature("%@") != formatSignature("%d")
              && formatSignature("no specifier").isEmpty)
    let sample = #"""
        // L("commented.out", 1)
        Text(L("plain"))
        Text(L("nested", f(a, b), [1, 2]))
        Text(L("interpolated", "x, \(g("y, z", 1)), w", n))
        Text(L10n.t(
            "wrapped", n))
        notL("other", 1)
        """#
    check("call reader: nesting, interpolation, line breaks and comments",
          localizedCalls(in: sample) == [
              LocalizedCall(key: "plain", argumentCount: 0, line: 2),
              LocalizedCall(key: "nested", argumentCount: 2, line: 3),
              LocalizedCall(key: "interpolated", argumentCount: 2, line: 4),
              LocalizedCall(key: "wrapped", argumentCount: 1, line: 5),
          ])

    // MARK: every key, in every shipped language
    let english = L10n.keys(forLanguage: "en").reduce(into: [String: [Int: Set<String>]]()) { table, key in
        table[key] = formatSignature(L10n.value(key, language: "en") ?? "")
    }
    check("format keys were found", english.values.contains { !$0.isEmpty })
    for code in L10n.shipped where code != "en" {
        check("\(code): the catalogue loads", !L10n.keys(forLanguage: code).isEmpty)
        check("\(code): every key takes the same arguments as English",
              english.keys.sorted().compactMap { key in
                  // A missing key is the catalogue check's finding, not this one's.
                  guard let text = L10n.value(key, language: code) else { return nil }
                  let found = formatSignature(text)
                  return found == english[key] ? nil : "\(key): \(found) vs en \(english[key] ?? [:])"
              })
    }

    // MARK: every call site
    // Self-check files are skipped: they read raw format strings on purpose.
    let sources = swiftSources(under: sourceDir)
        .filter { !$0.lastPathComponent.hasPrefix("SelfCheck") }
        .map { (file: $0.lastPathComponent, text: try? String(contentsOf: $0, encoding: .utf8)) }
    check("every source file could be read", sources.compactMap { $0.text == nil ? $0.file : nil })
    let calls = sources.flatMap { source -> [(file: String, call: LocalizedCall)] in
        localizedCalls(in: source.text ?? "").map { (source.file, $0) }
    }
    check("call sites with format arguments were found", calls.contains { $0.call.argumentCount > 0 })
    check("every literal-key L() call names a real key and passes the arguments it expects",
          calls.compactMap { file, call -> String? in
              guard let signature = english[call.key] else {
                  return "\(file):\(call.line) \(call.key): no such key"
              }
              // The highest position, not how many are used: "%2$@" alone needs two.
              let expected = signature.keys.max() ?? 0
              return expected == call.argumentCount
                  ? nil : "\(file):\(call.line) \(call.key): passes \(call.argumentCount), needs \(expected)"
          })
    return results
}
