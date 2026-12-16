import Foundation

// Formatted Assistant answers on the Mac (chat-assistant.md E1): the reply's
// Markdown split into blocks — paragraphs, headings, lists, quotes, code,
// tables and rules — the same subset the web's lib/chat-markdown.ts draws.
// Inline styling (bold, italics, code, links) goes through Foundation's
// Markdown parser; `[S1]` citations become numbered links the panel opens
// as the cited mail. Only http, https and mailto links stay links.

enum ChatMarkdownBlock: Equatable, Sendable {
    case paragraph(String)
    case heading(level: Int, text: String)
    case list(ordered: Bool, start: Int, items: [String])
    case quote(String)
    case code(language: String?, text: String)
    case table(header: [String], rows: [[String]])
    case rule
}

enum ChatMarkdownRules {
    /// The scheme of a citation link: `klorn-cite://S1`.
    static let citeScheme = "klorn-cite"

    // MARK: Blocks

    static func blocks(_ source: String) -> [ChatMarkdownBlock] {
        let lines = source.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var out: [ChatMarkdownBlock] = []
        var paragraph: [String] = []
        var i = 0

        func flushParagraph() {
            let text = paragraph.joined(separator: "\n").trimmingCharacters(in: .whitespaces)
            if !text.isEmpty { out.append(.paragraph(text)) }
            paragraph = []
        }

        while i < lines.count {
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if trimmed.isEmpty {
                flushParagraph()
                i += 1
                continue
            }
            if let fence = fenceMarker(trimmed) {
                flushParagraph()
                let language = String(trimmed.dropFirst(fence.count)).trimmingCharacters(in: .whitespaces)
                var body: [String] = []
                i += 1
                while i < lines.count, !lines[i].trimmingCharacters(in: .whitespaces).hasPrefix(fence) {
                    body.append(lines[i])
                    i += 1
                }
                i += 1  // the closing fence (or the end)
                out.append(.code(language: language.isEmpty ? nil : language, text: body.joined(separator: "\n")))
                continue
            }
            if let heading = heading(trimmed) {
                flushParagraph()
                out.append(heading)
                i += 1
                continue
            }
            if isRule(trimmed) {
                flushParagraph()
                out.append(.rule)
                i += 1
                continue
            }
            if trimmed.hasPrefix(">") {
                flushParagraph()
                var quoted: [String] = []
                while i < lines.count {
                    let t = lines[i].trimmingCharacters(in: .whitespaces)
                    guard t.hasPrefix(">") else { break }
                    var rest = t.dropFirst()
                    if rest.hasPrefix(" ") { rest = rest.dropFirst() }
                    quoted.append(String(rest))
                    i += 1
                }
                out.append(.quote(quoted.joined(separator: "\n")))
                continue
            }
            if trimmed.hasPrefix("|"), i + 1 < lines.count, isTableDelimiter(lines[i + 1]) {
                flushParagraph()
                let header = cells(trimmed)
                var rows: [[String]] = []
                i += 2
                while i < lines.count {
                    let t = lines[i].trimmingCharacters(in: .whitespaces)
                    guard t.hasPrefix("|") else { break }
                    var row = cells(t)
                    if row.count < header.count { row += Array(repeating: "", count: header.count - row.count) }
                    rows.append(Array(row.prefix(header.count)))
                    i += 1
                }
                out.append(.table(header: header, rows: rows))
                continue
            }
            if let first = listItem(trimmed) {
                flushParagraph()
                var items: [String] = [first.text]
                i += 1
                while i < lines.count {
                    let t = lines[i].trimmingCharacters(in: .whitespaces)
                    let indented = lines[i].hasPrefix("  ")
                    if indented, let nested = listItem(t) {
                        // A nested item: drawn flat, one level in.
                        items.append("  " + nested.text)
                        i += 1
                    } else if let next = listItem(t), next.ordered == first.ordered {
                        items.append(next.text)
                        i += 1
                    } else if !t.isEmpty, indented {
                        // A wrapped line of the item above.
                        items[items.count - 1] += " " + t
                        i += 1
                    } else {
                        break
                    }
                }
                out.append(.list(ordered: first.ordered, start: first.number, items: items))
                continue
            }
            paragraph.append(trimmed)
            i += 1
        }
        flushParagraph()
        return out
    }

    private static func fenceMarker(_ line: String) -> String? {
        if line.hasPrefix("```") { return "```" }
        if line.hasPrefix("~~~") { return "~~~" }
        return nil
    }

    private static func heading(_ line: String) -> ChatMarkdownBlock? {
        let hashes = line.prefix { $0 == "#" }
        guard (1...6).contains(hashes.count) else { return nil }
        let rest = line.dropFirst(hashes.count)
        guard rest.isEmpty || rest.hasPrefix(" ") else { return nil }
        var text = rest.trimmingCharacters(in: .whitespaces)
        while text.hasSuffix("#") { text = String(text.dropLast()) }
        return .heading(level: hashes.count, text: text.trimmingCharacters(in: .whitespaces))
    }

    private static func isRule(_ line: String) -> Bool {
        let compact = line.replacingOccurrences(of: " ", with: "")
        guard compact.count >= 3, let mark = compact.first, "-*_".contains(mark) else { return false }
        return compact.allSatisfy { $0 == mark }
    }

    private static func isTableDelimiter(_ line: String) -> Bool {
        let t = line.trimmingCharacters(in: .whitespaces)
        guard t.contains("-") else { return false }
        return t.allSatisfy { "|:- \t".contains($0) }
    }

    private static func cells(_ line: String) -> [String] {
        var t = line.trimmingCharacters(in: .whitespaces)
        if t.hasPrefix("|") { t.removeFirst() }
        if t.hasSuffix("|") { t.removeLast() }
        return t.components(separatedBy: "|").map { $0.trimmingCharacters(in: .whitespaces) }
    }

    struct ListItemMatch: Equatable {
        let ordered: Bool
        let number: Int
        let text: String
    }

    static func listItem(_ line: String) -> ListItemMatch? {
        for bullet in ["- ", "* ", "+ "] where line.hasPrefix(bullet) {
            return ListItemMatch(ordered: false, number: 1, text: String(line.dropFirst(2)))
        }
        let digits = line.prefix { $0.isASCII && $0.isNumber }
        guard (1...9).contains(digits.count), let number = Int(digits) else { return nil }
        let rest = line.dropFirst(digits.count)
        guard let mark = rest.first, mark == "." || mark == ")", rest.dropFirst().hasPrefix(" ") else { return nil }
        return ListItemMatch(ordered: true, number: number, text: String(rest.dropFirst(2)))
    }

    // MARK: Inline

    /// `[S1]` (not a link label) → `[1](klorn-cite://S1)`.
    static func linkingCitations(_ text: String) -> String {
        guard let regex = try? NSRegularExpression(pattern: #"\[S(\d{1,2})\](?!\()"#) else { return text }
        let range = NSRange(text.startIndex..., in: text)
        return regex.stringByReplacingMatches(
            in: text, range: range, withTemplate: "[$1](\(citeScheme)://S$1)")
    }

    /// The source ref a citation link names, or nil.
    static func citationRef(_ url: URL) -> String? {
        guard url.scheme == citeScheme, let host = url.host, host.hasPrefix("S") || host.hasPrefix("s") else {
            return nil
        }
        return host.uppercased()
    }

    /// A link this panel may open: http, https or mailto (and citations).
    static func isSafeLink(_ url: URL) -> Bool {
        switch url.scheme?.lowercased() {
        case "http", "https", "mailto", citeScheme: return true
        default: return false
        }
    }

    /// Inline Markdown → AttributedString. A link with any other scheme is
    /// kept as plain text; a parse failure keeps the raw text.
    static func inline(_ text: String) -> AttributedString {
        let source = linkingCitations(text)
        let options = AttributedString.MarkdownParsingOptions(
            interpretedSyntax: .inlineOnlyPreservingWhitespace, failurePolicy: .returnPartiallyParsedIfPossible)
        guard var attributed = try? AttributedString(markdown: source, options: options) else {
            return AttributedString(text)
        }
        for run in attributed.runs {
            if let link = run.link, !isSafeLink(link) {
                attributed[run.range].link = nil
            }
        }
        return attributed
    }

    /// Plain text of a reply, for Copy and VoiceOver: citations as `[1]`.
    static func plainText(_ source: String) -> String {
        String(inline(source).characters)
    }
}
