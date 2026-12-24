//! The shell's own copy: tray menu, toast buttons, the custom title bar.
//! The shell has no web-side i18n, so the few strings live here, in the web
//! app's three languages (English, Korean, Chinese) and its wording
//! (`packages/web/src/lib/locales/*.ts`: "Up next" = calendar.v2.upNext,
//! "Needs you" = today.needsYou.title, Later / Done = mailV2.reader.*,
//! Join = calendar.v2.join, Copy code = codeCopy.copy). The language follows Windows' display language;
//! anything that is not Korean or Chinese reads English.

#[derive(Debug, PartialEq, Eq)]
pub struct Strings {
    pub open: &'static str,
    pub quit: &'static str,
    /// "{n}" is replaced by the count.
    pub needs_you_count: &'static str,
    pub needs_you_none: &'static str,
    pub up_next: &'static str,
    pub nothing_next: &'static str,
    pub join: &'static str,
    pub now: &'static str,
    pub quick_ask: &'static str,
    /// "{key}" is replaced by the shortcut.
    pub quick_ask_shortcut: &'static str,
    pub later: &'static str,
    pub done: &'static str,
    pub snooze: &'static str,
    pub copy_code: &'static str,
    pub action_failed_title: &'static str,
    pub action_failed_body: &'static str,
    pub copy_failed_title: &'static str,
    pub copy_failed_body: &'static str,
    pub join_failed_title: &'static str,
    pub join_failed_body: &'static str,
    pub search: &'static str,
    pub minimize: &'static str,
    pub maximize: &'static str,
    pub restore: &'static str,
    pub close: &'static str,
    pub title_bar: &'static str,
}

pub const EN: Strings = Strings {
    open: "Open Klorn",
    quit: "Quit Klorn",
    needs_you_count: "Needs you: {n}",
    needs_you_none: "Nothing needs you",
    up_next: "Up next",
    nothing_next: "Nothing else today",
    join: "Join",
    now: "Now",
    quick_ask: "Quick Ask…",
    quick_ask_shortcut: "Quick Ask shortcut ({key})",
    later: "Later",
    done: "Done",
    snooze: "Snooze 5 min",
    copy_code: "Copy code",
    action_failed_title: "Couldn't finish that",
    action_failed_body: "Open the mail in Klorn to try again.",
    copy_failed_title: "Couldn't copy the code",
    copy_failed_body: "Open the mail in Klorn to see it.",
    join_failed_title: "No join link found",
    join_failed_body: "Open Calendar in Klorn to find the meeting.",
    search: "Search Klorn",
    minimize: "Minimize",
    maximize: "Maximize",
    restore: "Restore",
    close: "Close",
    title_bar: "Klorn title bar",
};

pub const KO: Strings = Strings {
    open: "Klorn 열기",
    quit: "Klorn 종료",
    needs_you_count: "처리할 일: {n}",
    needs_you_none: "처리할 일 없음",
    up_next: "다음 일정",
    nothing_next: "오늘 남은 일정 없음",
    join: "참여",
    now: "진행 중",
    quick_ask: "빠른 질문…",
    quick_ask_shortcut: "빠른 질문 단축키 ({key})",
    later: "나중에",
    done: "완료",
    snooze: "5분 뒤 다시 알림",
    copy_code: "번호 복사",
    action_failed_title: "처리하지 못했습니다",
    action_failed_body: "Klorn에서 메일을 열어 다시 시도하세요.",
    copy_failed_title: "인증번호를 복사하지 못했습니다",
    copy_failed_body: "Klorn에서 메일을 열어 확인하세요.",
    join_failed_title: "참여 링크를 찾지 못했습니다",
    join_failed_body: "Klorn의 캘린더에서 회의를 확인하세요.",
    search: "Klorn 검색",
    minimize: "최소화",
    maximize: "최대화",
    restore: "이전 크기로",
    close: "닫기",
    title_bar: "Klorn 제목 표시줄",
};

pub const ZH: Strings = Strings {
    open: "打开 Klorn",
    quit: "退出 Klorn",
    needs_you_count: "待你处理：{n}",
    needs_you_none: "没有待你处理的事项",
    up_next: "即将开始",
    nothing_next: "今天没有其他日程",
    join: "加入",
    now: "进行中",
    quick_ask: "快速提问…",
    quick_ask_shortcut: "快速提问快捷键（{key}）",
    later: "稍后",
    done: "完成",
    snooze: "5 分钟后提醒",
    copy_code: "复制验证码",
    action_failed_title: "未能完成操作",
    action_failed_body: "请在 Klorn 中打开邮件后重试。",
    copy_failed_title: "未能复制验证码",
    copy_failed_body: "请在 Klorn 中打开邮件查看。",
    join_failed_title: "未找到加入链接",
    join_failed_body: "请在 Klorn 的日历中查看会议。",
    search: "搜索 Klorn",
    minimize: "最小化",
    maximize: "最大化",
    restore: "还原",
    close: "关闭",
    title_bar: "Klorn 标题栏",
};

/// Strings for a BCP-47 locale tag ("ko-KR", "zh-Hans-CN", "en-US"). Pure.
pub fn for_locale(locale: Option<&str>) -> &'static Strings {
    match locale.map(|tag| tag.to_ascii_lowercase()) {
        Some(tag) if tag.starts_with("ko") => &KO,
        Some(tag) if tag.starts_with("zh") => &ZH,
        _ => &EN,
    }
}

/// Strings for Windows' display language.
pub fn current() -> &'static Strings {
    for_locale(sys_locale::get_locale().as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn korean_and_chinese_locales_get_their_language() {
        assert_eq!(for_locale(Some("ko-KR")), &KO);
        assert_eq!(for_locale(Some("KO")), &KO);
        assert_eq!(for_locale(Some("zh-Hans-CN")), &ZH);
        assert_eq!(for_locale(Some("zh-TW")), &ZH);
    }

    #[test]
    fn everything_else_reads_english() {
        for tag in [Some("en-US"), Some("ja-JP"), Some(""), None] {
            assert_eq!(for_locale(tag), &EN, "{tag:?}");
        }
    }

    #[test]
    fn templates_carry_their_placeholder_in_every_language() {
        for s in [&EN, &KO, &ZH] {
            assert!(s.needs_you_count.contains("{n}"));
            assert!(s.quick_ask_shortcut.contains("{key}"));
        }
    }
}
