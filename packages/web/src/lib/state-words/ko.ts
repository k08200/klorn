/** What the four states change in the words of the app: see ./index.ts. */
const ko: Record<string, string> = {
  "today.connect.body": "메일 계정을 추가하면 홈에 내 일과 캘린더가 보입니다.",
  "today.lane.push.older": "이전 메일 보기",
  "settings.interruptBudget.desc":
    "이 횟수를 넘으면 급한 메일도 알림 없이 내 일에만 보입니다. 항상 알리기로 정한 보낸 사람과 일정 메일은 세지 않습니다.",
  "today.mail.error": "메일을 불러오지 못했습니다.",
  "today.mail.moreInLane": "{count}개 더 보기",
  "today.strip.label": "오늘의 현황",
  "today.strip.lane": "{lane} {count}",
  "today.needsYou.queued": "급하지 않은 메일 {count}개",
  "today.needsYou.kind.pushMail": "내 일",
  "today.needsYou.kind.meeting": "일정 조율",
  "auth.subline":
    "Gmail, Google 캘린더, 네이버 메일, iCloud 메일을 연결할 수 있습니다. 메일마다 내 일, 기다림, 보기만, 끝 중 하나로 정리하고 이유를 한 줄로 알려 줍니다.",
  "auth.preview.label": "Klorn이 메일을 네 가지로 정리하는 예시",
  "auth.preview.caption":
    "메일마다 누가 할 차례인지와 그 이유를 알려 줍니다. 보내거나 지우거나 답장하지 않습니다.",
  "settings.apiKeys.permission.readWriteNote":
    "읽기 및 쓰기 키는 에이전트가 메일을 읽음으로 표시하고 분류를 바꿀 수 있게 하지만, 발송·삭제·전달은 절대 할 수 없습니다.",
  "settings.apiKeys.activity.tool.set_tier": "분류 변경",
  "settings.connectedApps.canWrite":
    "메일을 읽음으로 표시하고, 답장 초안을 만들고, 분류를 바꿀 수도 있습니다.",
  "settings.rules.placeholder":
    "예: acme.com에서 오는 건 전부 보기만, boss@acme.com은 항상 알려 줘",
  "inbox.tour.firewallLink": "메일",
  "inbox.tour.firewallBody": "메일마다 누가 할 차례인지 확인하고, 잘못된 것은 옮기세요.",
  "tool.label.classify_emails": "메일 분류",
  "screener.subtitle":
    "처음으로 메일을 보낸 주소입니다. 차단하면 새로 오는 메일이 내 일에 나오지 않고 알리지도 않습니다. 수락하면 이 목록에서만 빠집니다. 차단은 설정 → 규칙에서 풀 수 있습니다.",
  "screener.blocked":
    "{sender} 차단했습니다. 새로 오는 메일은 내 일에 나오지 않습니다. 설정 → 규칙에서 풀 수 있습니다.",
  "keys.group.lane": "상태",
  "keys.reason.notClassified": "아직 정리 전인 메일입니다.",
  "undo.lane.restored": "되돌렸습니다.",
  "undo.lane.notClassified": "아직 정리 전인 메일이라 옮길 수 없습니다.",
  "undo.lane.rateLimited": "너무 자주 옮겼습니다. 잠시 후 다시 시도해 주세요.",
  "settings.nav.lanes": "규칙",
  "firstRun.lanes.body": "모든 메일은 넷 중 하나입니다:",
  "mailV2.lanes.label": "상태",
  "lane.name.PUSH": "항상 알리기",
  "lane.name.MEETING": "내 일",
  "lane.name.QUEUE": "알림 없이",
  "lane.name.INFO": "보기만",
  "lane.name.SILENT": "보기만",
  "keys.lane.PUSH": "항상 알리기",
  "keys.lane.MEETING": "내 일로 이동",
  "keys.lane.QUEUE": "알림 없이 두기",
  "keys.lane.INFO": "보기만으로 이동",
  "keys.lane.SILENT": "보기만으로 이동",
  "mailV2.more.showSilenced": "숨긴 메일 보기",
  "mailV2.threads.note":
    "스레드는 상태나 계정으로 나뉘지 않아서, 이 보기에서는 두 컨트롤이 꺼집니다.",
  "mailV2.empty.queue.title": "비어 있습니다",
  "mailV2.empty.narrowed.body": "선택한 계정, 필터, 검색어에 맞는 메일이 없습니다.",
  "mailClean.error.notNarrowed": "먼저 범위를 좁혀 주세요. 보낸 사람이나 기간을 고르세요.",
  "mailClean.sheet.laneTitle": "메일 정리",
  "mailClean.sheet.laneBody":
    "오래된 메일을 보관하거나 삭제합니다. 별표한 메일은 건드리지 않습니다.",
  "mailV2.reader.moveTo": "옮기기",
  "mailV2.reader.whyLane": "이유:",
  "onboardingV2.connect.body":
    "Klorn 로그인은 한 번이면 됩니다. 이제 메일 계정마다 한 번씩만 연결하면 Klorn이 그 메일을 한곳에 모아 내가 할 일부터 보여 줍니다. 계정마다 무엇을 가져오는지는 각 카드에 적혀 있습니다.",
  "onboardingV2.connect.lanesNote":
    "Klorn은 메일을 내 일, 기다림, 보기만, 끝으로 나눕니다. 나누는 것만으로 메일이 발송·보관·삭제되지 않습니다.",
  "onboardingV2.sync.body":
    "Klorn이 계정마다 최근 메일을 읽고 누가 할 차례인지 나눕니다. 아래 숫자는 지금까지 들어온 양입니다. 계속 진행한 뒤에도 나머지는 백그라운드에서 들어옵니다.",
  "onboardingV2.sync.lanesNote": "아직 정리 전인 메일은 따로 보여 드립니다.",
  "onboardingV2.review.body":
    "내 메일 몇 통과 Klorn의 판단입니다. 맞으면 그대로 두고, 아니면 한 번 눌러 옮기세요. Klorn은 이 답을 학습에 반영합니다.",
  "onboardingV2.review.empty":
    "아직 정리된 메일이 없습니다. Klorn이 백그라운드에서 계속 정리하며, 나중에 옮길 수 있습니다.",
  "onboardingV2.review.note": "메일을 옮기면 상태만 바뀝니다. 발송·보관·삭제되는 것은 없습니다.",
  "onboardingV2.review.moveToLane": "{lane}: 여기로 옮기기",
  "onboardingV2.review.keptIn": "그대로 두었어요: {lane}",
  "onboardingV2.review.movedTo": "옮겼어요: {lane}",
  "onboardingV2.finish.bodyToday": "홈에서 내가 할 일과 캘린더를 함께 볼 수 있습니다.",
  "onboardingV2.finish.bodyLegacy": "연결한 계정의 메일이 정리되어 바로 확인할 수 있습니다.",
  "mcpConsent.permission.readWrite":
    "메일함의 읽음 표시와 답장 초안 만들기, Klorn의 분류 변경도 허용",
  "linkedInboxes.body":
    "받은편지함은 연결된 메일 계정 하나입니다. 두 번째 Google 계정(예: 회사)을 추가하면 Klorn이 기본 계정뿐 아니라 모든 메일을 똑같이 정리합니다.",
  "outlookInboxes.body":
    "Outlook 또는 Microsoft 계정을 연결하면 Klorn이 그 메일도 똑같이 정리합니다. 접근 승인은 Microsoft 로그인 페이지에서 하며, Klorn은 비밀번호를 볼 수 없습니다.",
  "imap.icloud.body":
    "IMAP으로 iCloud 메일함을 연결합니다. Klorn은 들어오는 모든 메일을 Gmail과 똑같이 정리합니다.",
  "imap.naver.body":
    "IMAP으로 네이버 메일함을 연결합니다. Klorn은 들어오는 모든 메일을 Gmail과 똑같이 정리합니다.",
  "imapPreset.body":
    "IMAP으로 {provider} 메일함을 연결합니다. Klorn은 들어오는 모든 메일을 Gmail과 똑같이 정리합니다.",
  "telegram.body.connected": "연결됨. 급한 메일 알림이 Telegram 채팅으로도 전달됩니다.",
  "telegram.body.idle": "급한 메일 알림을 Telegram 채팅으로 받습니다.",
  "senderUnsubscribe.alsoBlockNote":
    "Klorn이 동기화하면 이 발신자의 새 메일은 스팸함으로 갑니다. 이미 있는 메일은 스팸함으로 옮기지 않습니다. 설정 → 규칙 → 차단한 발신자에서 언제든 차단을 풀 수 있습니다.",
  "commandPalette.mailHint": "내 일부터 정리된 메일",
  "commandPalette.settingsHint": "계정, 규칙, 어시스턴트, 알림",
  "inboxLegacy.segment.lanes": "메일",
  "graph.relationships.body":
    "Klorn이 메일을 정리할 때 이미 사용하는 관계 그래프를 시각화한 것입니다. 순위가 매겨진 연락처(크기 = 상호작용 점수, 색 = 현재 신호)가 회사 도메인별로 묶여 있습니다. 실제로 답장하는 사람일수록 커지고 분홍색이 됩니다. Klorn은 내 행동에서 누가 중요한지 배웁니다.",
  "graph.decisions.title": "Klorn이 알림을 정하는 방식",
  "graph.decisions.body":
    "점수가 매겨지는 4개 특징과 내 수정 신호입니다. 아직 아무것도 수정하지 않았어도 표시됩니다.",
  "playground.lead":
    "메일을 붙여넣으면 누가 할 차례인지와 그 이유를 보여줍니다. 키도 로그인도 필요 없습니다.",
  "playground.legend.title": "모든 메일은 넷 중 하나입니다.",
  "playground.legend.scores": "결과마다 이유를 보여 줍니다.",
  "playground.wrong.prompt": "틀렸나요? 어디에 속하는지 알려 주세요.",
  "playground.wrong.short": "틀렸나요?",
  "laneTrial.title": "분류 시험",
  "laneTrial.intro":
    "시험 중인 분류 기준이라면 다르게 나눴을 최근 {days}일의 메일입니다. 이 때문에 옮겨지거나 울린 메일은 없습니다.",
  "laneTrial.how": "메일을 열어 확인하거나 옮기면 여기에 표시됩니다.",
  "laneTrial.yours": "내가 고른 것: ",
  "vaultExport.desc":
    "Klorn 데이터를 마크다운으로 내보냅니다. 분류, 발신자, 약속, 메일별 노트가 담기며 Obsidian이나 다른 편집기에서 바로 열 수 있습니다.",
  "slack.desc":
    "Klorn이 Slack DM, 그룹 DM, 회원님 멘션을 읽고 정리합니다. 글을 올리거나 반응하거나 읽음 처리하지 않습니다.",
  "rulesDsl.desc":
    "규칙을 일반 텍스트로 보고 고칠 수 있습니다. git이나 노트에 사본을 두고, 검사하고, 최근 메일로 미리 본 뒤 적용하세요.",
  "rulesDsl.preview.summary": "최근 정리된 메일 {examined}통 중 {changed}통이 달라집니다.",
  "rulesDsl.preview.none": "최근 정리된 메일 {examined}통 중 달라지는 메일은 없습니다.",
  "rulesDsl.preview.manualKept": "직접 옮긴 메일 {n}통은 그대로 둡니다.",
  "rulesDsl.preview.note": "규칙은 새 메일부터 적용됩니다. 이미 정리된 메일은 그대로 둡니다.",
  "rulesDsl.confirm.message":
    "규칙이 이 텍스트로 바뀝니다. 답장 규칙과 학습된 규칙은 그대로 둡니다. 새 메일은 새 규칙을 따릅니다.",
  "settings.org.never.attentionItems": "내 메일 정리와 알림",
  "teamInvite.body":
    "{org}은(는) 회원님의 이름, 이메일 주소, 역할, 시트를 볼 수 있습니다. 메일과 그 상태, 약속은 절대 볼 수 없습니다. 또한 모든 멤버의 자동 답장을 끄거나 에이전트를 제한할 수 있습니다.",
  "nativePush.priming.body":
    "오늘이나 내일까지인 내 일과 지금 생긴 문제만 알려 드려요. 나머지는 메일에서 조용히 기다려요.",
  "nativePush.priming.sampleTitle": "내 일 · 박서연",
  "nativePush.notUrgent": "급하지 않다고 표시했어요.",
  "nativePush.channel.push": "급한 메일",
  "mailV3.empty.next": "다음: {lane} · {count}",
  "keys.laneFilter.prev": "이전 상태",
  "keys.laneFilter.next": "다음 상태",
  "mailV3.drag.nothing": "옮길 메일이 없습니다: 이미 거기 있거나 아직 정리 전입니다.",
  "mailV3.search.heading.all": "전체 메일 검색",
  "mailV3.search.heading.lane": "메일 검색",
  "mailV3.search.chip.lane": "상태",
  "mailV3.search.op.lane": "한 상태에서",
  "playground.reason.pinned": "이 발신자에 대해 정해 둔 규칙입니다.",
  "playground.reason.kind": "메일 종류로 정했습니다.",
  "playground.reason.default_queue": "급하다는 신호가 없어 알리지 않습니다.",
  "playground.reason.held_budget": "이미 알림이 여러 번 가서 이 메일은 울리지 않습니다.",
  "playground.why.decided": "· 이것으로 정함",
  "playground.why.scheduling": "시간을 정하자는 메일입니다.",
  "playground.why.lowConfidence": "모델이 확신하지 못해 숨기지 않고 보이게 두었습니다.",
  "playground.why.transactional": "차분한 자동 안내로 보입니다. 이런 기록은 보기만 하면 됩니다.",
  "playground.why.default": "급하다는 신호가 없어 알리지 않습니다.",
  "playground.why.automated": "자동 발송 메일에는 알리지 않는 안전 규칙이 적용됩니다.",
  "playground.legend.QUEUE": "답장할 가치는 있지만 지금은 아닙니다.",
  "playground.inKlorn.PUSH": "홈 맨 위에 올라오고, Mac과 Windows의 Klorn 앱에서 배너로 도착합니다.",
  "playground.inKlorn.MEETING": "홈의 내 일에 표시됩니다.",
  "billing.faq.freeVsPro.a":
    "무료는 분류하고 설명합니다: 어느 서비스든 메일 계정 하나의 메일을 내 일, 기다림, 보기만, 끝으로 나누고 메일마다 이유를 표시하며, 아침 브리핑을 쓰고, 캘린더를 읽고, 어시스턴트에서 답합니다. 일일 AI 할당량 안에서 동작하며 할당량은 00:00 UTC에 초기화됩니다. Pro에는 실제 AI 비용이 드는 기능이 더해집니다: 승인 후 보내는 답장 초안, 메일 계정 여러 개, 더 넉넉한 하루 AI 사용량, 내 AI 키 사용.",
  "byok.assistantModelHelp":
    "Claude 모델만 제공합니다 — Klorn 어시스턴트가 대화할 때 쓰는 모델입니다. 메일, 캘린더, 할 일을 다루며 웹을 검색하지 않습니다. 일일 AI 할당량 안에서 동작하며, 위에 내 키를 추가하면 내 할당량을 사용합니다. 메일을 정리하는 모델은 별도로 조정되므로 영향을 받지 않습니다.",
  "byok.assistantModelHelpFree":
    "Claude 모델만 제공합니다 — Klorn 어시스턴트가 대화할 때 쓰는 모델입니다. 메일, 캘린더, 할 일을 다루며 웹을 검색하지 않습니다. 일일 AI 할당량 안에서 동작합니다. 메일을 정리하는 모델은 별도로 조정되므로 영향을 받지 않습니다.",
  "paywall.body":
    "Klorn Pro는 메일을 정리하고 할 일을 준비해 줍니다. 자동 답장을 켜지 않았다면 Klorn이 보내는 메일은 먼저 내 승인을 기다립니다.",
  "today.lane.push.hint": "내 일",
  "today.lane.push.empty": "급한 메일이 없습니다.",
  "mailV2.empty.push.title": "급한 메일이 없습니다",
  "mailV2.empty.queue.body": "급하지 않은 메일이 여기에 모입니다.",
  "firstRun.lanes.PUSH": "바로 봐야 하는 메일입니다. 알림을 보낼 수 있습니다.",
  "notifCenter.group.now": "지금",
  "shellV3.bell.forYouEmpty": "새로 알릴 것이 없어요.",
  "peopleHome.queue.note": "급하지 않음",
};

export default ko;
