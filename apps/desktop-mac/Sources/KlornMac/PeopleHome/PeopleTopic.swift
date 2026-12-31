import Foundation

/// What a mail is about in a few words, cut from its own subject: "계약서 수정안 확인
/// 부탁드립니다" → "계약서 수정안". The Mac twin of the web's lib/people-topic.ts, with
/// the same patterns. No model call; nil when what is left would not read well.
enum PeopleTopic {
    /// "Re:", "[External]", "(광고)" and the like, before the words.
    private static let prefix = #"(?i)^\s*(?:(?:re|fwd?|aw|回复|转发|답장|전달)\s*[:：]|\[[^\]]*\]|\([^)]*\)|【[^】]*】)\s*"#
    /// Asking, telling and politeness at the end of a Korean subject; taken off one by one.
    private static let koAsk = #"\s*(?:(?:좀\s*)?(?:부탁|요청|문의|안내|공유|회신|전달|송부)(?:\s?(?:드립니다|드려요|드릴게요|드리겠습니다|합니다|해요|해 ?주세요|바랍니다))?|(?:보내|제안\s?)\s?(?:드립니다|드려요|드릴게요|드리겠습니다)|확인(?:해)?\s?(?:주세요|바랍니다)?|(?:주|하)시기 바랍니다|어떠세요|어떠신가요|어떨까요|가능(?:할까요|하신가요|한가요)|(?:에\s*)?(?:관련|대한|관한)(?:하여|해서)?|(?:의|에)?\s?건)$"#
    /// An ending that makes it a sentence, or a word that points at a missing one.
    private static let koSentence = #"(?:다|요|까|죠|네|나|는지|던지|면|[아어해려면]서|고|며|은|는|이|가|에|의|로|와|과|도|만|한|된|할|해)$"#
    /// Names that only look like such an ending.
    private static let koNoun = #"(?:회의|문의|논의|이의|차이|나이|높이|길이|단가|휴가|평가|허가|원가|시가|증가|추가|이해|결과|효과|성과|가족여행|경로|통로|진로|제도|지도|속도|한도|의사|공고|보고|광고|재고|창고|원고|사고|신고)$"#
    /// Words that hold a sentence, not a name.
    private static let enSentence = #"(?i)^(?:i|we|you|they|it|he|she|this|that|there|here|can|could|would|will|shall|should|may|might|do|does|did|is|are|am|was|were|have|has|had|please|let|let's|what|when|where|who|why|how|which|if|just|thanks|thank|hi|hello|hey|don't|a|an|new|your|my|our|quick|following|checking|reminder|re|no|yes|not|still|any|all|some|last|next|final|\d.*)$"#
    private static let enLead = #"(?i)^(?:(?:question|request|inquiry|enquiry|reminder|update|follow[- ]?up)\s+(?:about|on|for|regarding|re)\s+|(?:about|regarding|concerning)\s+)?(?:(?:the|your|our|my)\s+)?"#
    private static let enJoin = #"(?i)\s+(?:for|on|in|at|to|by|from|with|about|of|and|or|is|are|was|has|before|after|until|due|needs?|please|&)\s.*$"#
    /// Said after the document it is a version of: "계약서 수정안" → "계약서".
    private static let koVersion = #"\s+(?:수정안|수정본|최종본|최종안|초안|사본|원본|검토|변경|견적|서명)$"#

    private static func has(_ text: String, _ pattern: String) -> Bool {
        text.range(of: pattern, options: .regularExpression) != nil
    }
    /// `text` without the first match of `pattern`.
    private static func without(_ text: String, _ pattern: String) -> String {
        guard let range = text.range(of: pattern, options: .regularExpression) else { return text }
        return text.replacingCharacters(in: range, with: "")
    }
    private static func trimmed(_ text: String) -> String {
        text.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    private static func words(_ text: String) -> [Substring] { text.split(whereSeparator: \.isWhitespace) }
    private static func isKorean(_ text: String) -> Bool { has(text, "[가-힣]") }

    private static func korean(_ subject: String) -> String? {
        var text = subject
        for _ in 0..<4 {
            let next = trimmed(without(text, koAsk))
            if next == text { break }
            text = next
        }
        if text != subject { text = without(text, "[을를]$") }
        if text.isEmpty || text.utf16.count > 9 || words(text).count > 3 { return nil }
        // What was not cut at all may be a name ("투자 제안서") or half a thought.
        return has(text, koSentence) && !has(text, koNoun) ? nil : text
    }

    private static func english(_ subject: String) -> String? {
        let text = trimmed(without(without(subject, enLead), enJoin))
        guard let first = words(text).first, text.utf16.count <= 18, words(text).count <= 3,
              !has(String(first), enSentence)
        else { return nil }
        return text.prefix(1).uppercased() + text.dropFirst()
    }

    static func subject(_ subject: String) -> String? {
        var text = trimmed(subject)
        for _ in 0..<5 { text = without(text, prefix) }
        // The first part carries the matter: "Contract: 30 or 45 days?", "계약서 수정본, 오늘 …".
        let part = #"\s*[,，:：?？!！;|]\s*|\s+[-–—]\s+|\s*[.。](?:\s|$)"#
        if let end = text.range(of: part, options: .regularExpression) {
            text = trimmed(String(text[..<end.lowerBound]))
        }
        if text.isEmpty || has(text, #"[@/\\<>_#]|\d{4,}"#) { return nil }
        if isKorean(text) { return korean(text) }
        return has(text, #"^[\p{Script=Latin}\d\s'’&\-]+$"#) ? english(text) : nil
    }

    /// The same, short enough to lead the headline; nil: the headline counts instead.
    static func headline(_ subject: String, language: String) -> String? {
        guard let topic = self.subject(subject) else { return nil }
        // A Korean word in an English sentence, or the other way round, is no headline.
        if language == "ko", isKorean(topic) {
            let short = without(topic, koVersion)
            return (2...6).contains(short.utf16.count) && !has(short, #"\d"#) ? short : nil
        }
        return language == "en" && !isKorean(topic) && topic.utf16.count <= 14 ? topic : nil
    }
}
