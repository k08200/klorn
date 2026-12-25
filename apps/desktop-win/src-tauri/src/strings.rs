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
    /// The toast button that types the code (enter.rs), and its notices.
    pub enter: &'static str,
    pub entered_title: &'static str,
    pub enter_check_title: &'static str,
    pub enter_check_body: &'static str,
    /// "{where}" is the page's host or the window's title.
    pub enter_ask_title: &'static str,
    pub enter_ask_body: &'static str,
    pub enter_not_title: &'static str,
    pub enter_other_body: &'static str,
    pub enter_changed_body: &'static str,
    pub enter_field_body: &'static str,
    pub enter_unreadable_body: &'static str,
    pub enter_admin_body: &'static str,
    pub enter_closed_body: &'static str,
    pub copied_title: &'static str,
    pub copied_paste: &'static str,
    pub copied_clear: &'static str,
    pub this_app: &'static str,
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
    enter: "Enter",
    entered_title: "Code entered",
    enter_check_title: "Check the code",
    enter_check_body: "The page moved on before Klorn could check the last digit.",
    enter_ask_title: "Enter the code in \"{where}\"?",
    enter_ask_body: "Klorn can't tell whether this is the sender's site.",
    enter_not_title: "Code not entered",
    enter_other_body: "This page is {page}, but the code is from {sender}.",
    enter_changed_body: "The page changed before the code was in.",
    enter_field_body: "Click the field for the code, then choose Enter again.",
    enter_unreadable_body: "Klorn can't read the address of this page.",
    enter_admin_body: "This app runs as administrator, so Klorn can't type into it.",
    enter_closed_body: "Klorn can't enter this code now. Copy it instead.",
    copied_title: "Code copied",
    copied_paste: "Click the field and paste.",
    copied_clear: "Clear the field, then paste.",
    this_app: "this app",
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
    enter: "입력",
    entered_title: "인증번호를 입력했습니다",
    enter_check_title: "인증번호를 확인하세요",
    enter_check_body: "마지막 숫자를 확인하기 전에 페이지가 넘어갔습니다.",
    enter_ask_title: "\"{where}\"에 인증번호를 입력할까요?",
    enter_ask_body: "보낸 곳의 사이트가 맞는지 Klorn이 확인할 수 없습니다.",
    enter_not_title: "인증번호를 입력하지 않았습니다",
    enter_other_body: "지금 페이지는 {page}, 인증번호를 보낸 곳은 {sender}입니다.",
    enter_changed_body: "입력을 마치기 전에 페이지가 바뀌었습니다.",
    enter_field_body: "인증번호 칸을 누른 뒤 다시 입력을 누르세요.",
    enter_unreadable_body: "Klorn이 이 페이지의 주소를 읽을 수 없습니다.",
    enter_admin_body: "관리자 권한으로 실행된 앱이라 Klorn이 입력할 수 없습니다.",
    enter_closed_body: "지금은 Klorn이 입력할 수 없습니다. 번호를 복사해 넣으세요.",
    copied_title: "인증번호를 복사했습니다",
    copied_paste: "입력 칸을 누르고 붙여넣으세요.",
    copied_clear: "입력 칸을 비운 뒤 붙여넣으세요.",
    this_app: "지금 앱",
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
    enter: "填入",
    entered_title: "已填入验证码",
    enter_check_title: "请检查验证码",
    enter_check_body: "Klorn 核对最后一位之前，页面已跳转。",
    enter_ask_title: "在“{where}”中填入验证码？",
    enter_ask_body: "Klorn 无法确认这是否为发件方的网站。",
    enter_not_title: "未填入验证码",
    enter_other_body: "当前页面是 {page}，验证码来自 {sender}。",
    enter_changed_body: "验证码填完之前，页面已改变。",
    enter_field_body: "请点击验证码输入框，然后再次选择“填入”。",
    enter_unreadable_body: "Klorn 无法读取此页面的地址。",
    enter_admin_body: "该应用以管理员身份运行，Klorn 无法在其中输入。",
    enter_closed_body: "Klorn 现在无法填入此验证码，请复制后粘贴。",
    copied_title: "已复制验证码",
    copied_paste: "请点击输入框并粘贴。",
    copied_clear: "请先清空输入框，再粘贴。",
    this_app: "当前应用",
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
