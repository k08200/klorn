# Shell & IA redesign — 앱 셸, 내비게이션, Today, 설정, 온보딩, 알림 (2026-12)

Status: **DRAFT — 리서치 + 스펙 단계.** 제품 코드 변경 없음. 창업자 승인 전까지 아무것도 잠기지 않음.
Owner: design-shell 세션. 기준 코드: `main` @ `a6857cd`.
와이어프레임: [`shell-wireframes.html`](shell-wireframes.html) (W1–W7, 아래 본문에서 번호로 참조).
병렬 문서 (같은 폴더, 다른 세션 소유): chat / mail / calendar / platform. 이 문서는 그 영역의 **화면 내부**를 정하지 않는다 — 어디에 놓이는지(셸 슬롯)만 정한다.

이 문서가 존중하는 잠긴 결정: 5 lanes (PUSH / MEETING / QUEUE / INFO / SILENT, 6번째 없음, AUTO·CALL 미표시) · "inbox" = 연결된 메일 계정 · home = **Today** · 승인 화면 = **Approvals** · FD-2 (계정 스위처 없음, 통합 리스트 + SourceBadge) · FD-5 (Mac = 메인 윈도우 + Dock, 떠다니는 Klorn 표면 없음, 2026-10-15) · FD-7 (Files 는 소스 있을 때만) · 새 기능은 OFF 기본 플래그 뒤.
이 문서가 **다시 열자고 제안**하는 잠긴 결정은 §10 "창업자 질문"에 따로 모았다 (FD-8 의 Assistant 를 nav 섹션으로 두는 형태, FD-5 의 메뉴바 아이콘 금지). 승인 없이는 기존 결정이 유지된다.

---

## 0. 한 페이지 요약

**진단:** 창업자가 매일 보는 사이드바는 `Today · Mail 99+ · Calendar · Assistant ▸ (Approvals · Briefing · Activity · Chat) · Admin · Accounts ×5 · Add account` — 최상위 5개 + 하위 4개 + 계정 6줄 = **15줄 이상**. "지금 내가 할 일"이 Today, Approvals, Briefing, 벨, Today 의 Assistant 카드, Mail 99+ 배지 **6곳에 흩어져** 있고 숫자가 서로 다르다. Admin 과 계정 목록이 매일 쓰는 내비 사이에 끼어 있다.

**처방 (Top 10 결정 — §9 에 근거와 함께):**

1. **사이드바 최상위 = 목적지 3개(+Files)**: Today · Mail · Calendar (· Files). Assistant 는 nav 섹션이 아니라 **어디서나 열리는 오른쪽 패널** (⌘J / Ctrl+J; 폰에선 탭).
2. **Approvals 는 Today 의 "Needs you" 로 합친다.** 전체 목록 라우트(`/assistant/approvals`)는 남기되 nav 항목이 아니다.
3. **Briefing 은 Today 상단의 "Brief" 한 단락**이 된다 (전체 브리핑은 그 안에서 펼침/링크).
4. **Activity 는 알림 센터의 두 번째 탭 "Activity"** (Klorn 이 한 일 + Undo). 별도 nav 항목 없음.
5. **숫자는 하나**: "Needs you" 카운트 하나가 Today 배지 · 벨 · Dock/작업표시줄/트레이 배지 · 탭 제목 `(4) Klorn` 에 똑같이. Mail 의 `99+` (reply-needed 총합) 배지는 폐기 → 새 PUSH 가 있을 때 **점**만.
6. **계정 목록은 사이드바 본문에서 나간다**: 하단 "계정 칩" 한 줄 (SourceBadge 스택 + 건강 상태), 문제가 있는 계정만 한 줄 경고로 노출. 전체 관리는 Settings → Accounts.
7. **Admin 은 nav 에서 계정 메뉴/팔레트로** (ADMIN 역할에만).
8. **⌘K / Ctrl+K 팔레트 = 유일한 전역 입력창**: 이동 · 현재 화면 액션 · 메일/사람/일정 검색 · 설정 섹션 · 마지막 줄 "Ask Klorn". 웹/Windows 는 타이틀바·헤더 검색창이 곧 팔레트, Mac 은 툴바 검색 필드 + 메뉴.
9. **설정은 3그룹 12섹션 + 설정 검색**; Billing 과 Usage 는 "Plan & usage" 하나로; SMS·수동 실행은 Admin 으로.
10. **플랫폼별 셸**: Web = URL·반응형·탭 제목 배지; Windows = 커스텀 타이틀바 + 트레이(배지·빠른 메뉴) + 전역 단축키 + 점프 리스트; Mac = 풀 메뉴바(모든 명령의 색인) + 툴바 + Settings scene + 전역 단축키 + Dock 배지·Dock 메뉴.

---

## 1. 경쟁/참고 제품 분석

> 원자료 (제품별 9개 질문, 모든 주장에 URL, [V]=공식 확인 / [R]=신뢰할 만한 3자 / [U]=미확인): [`shell-research.md`](shell-research.md). 아래는 Klorn 셸 결정에 쓰이는 것만 추린 요약. 2026-12-14 조사.

### 1.1 2026 시장 맥락

- **Notion Mail 종료 (2026-09-22)** — "to focus on agents". 메일 UI 는 접고 Gmail 연동 에이전트만 남김 ([공지](https://www.notion.com/help/notion-mail-inbox-is-going-away-what-to-do-next)). 교훈: 메일과 AI 를 **별도 앱/별도 셸로 쪼개지 말 것** — 하나의 셸, 하나의 주의(attention) 모델.
- **Arc 종료, Dia 로 승계** (sync 종료 2026-11-23, [arc.net](https://arc.net/)). Grammarly → **Superhuman** 리브랜드, 메일 앱은 "Superhuman Mail" ([TechCrunch](https://techcrunch.com/2025/10/29/grammarly-rebrands-to-superhuman-launches-a-new-ai-assistant/)).
- 모든 제품이 "에이전트" 표면을 추가 중. 살아남는 셸은 에이전트를 **작업 옆 패널/탭 + 검토·Undo 단계**로 둔다. 작업 목록을 채팅으로 대체하지 않는다.

### 1.2 비교표

| 제품 | 첫 화면이 답하는 것 | 최상위 nav | AI 위치 | 팔레트 | 다중 계정 |
|---|---|---|---|---|---|
| Superhuman Mail | Split Inbox 탭 + Auto Labels; 대시보드 없음 | 거의 없음 (팔레트 우선) + 2025 AI 레일 | 왼쪽 Ask AI 레일, ⌘J Write with AI | ⌘K 가 모든 것 (각 행에 단축키 표기) | ⌘1..n, 탭(⌘T), Unified 옵션 |
| Linear | Inbox (+2026-09 **Priority 탭**) + My Issues | 개인 2 + Workspace + Teams, **2단계 상한** | 오른쪽 아래 Agent, ⌘J | ⌘K 컨텍스트 + `G` 코드 | 워크스페이스 메뉴 |
| Notion | Home: 다가오는 일정·최근·할 일 | 탭 5 (Home/AI/Meetings/Inbox/Search) | AI 채팅 탭 | ⌘K 검색 | 워크스페이스 스위처 |
| Dia / Arc | 사이드바/URL+채팅 박스 | 사이드바 + Spaces/Profiles | 오른쪽 채팅 패널 ⌘E | ⌘T 커맨드 바, **전역 미니 창** | Profiles, Ctrl+n |
| Slack | Home (모든 워크스페이스) | 레일 5 (Home/DMs/Activity/Later/More) | 분산 (요약·검색·에이전트) | ⌘K Jump to | ⌘1..9, 스위처 (반발 후 복구) |
| Spark | Smart Inbox / Home Screen | Unified + 계정별 폴더 | 인라인 +AI | Command Center | **Unified 기본** + 계정별 토글 |
| Shortwave | 할 일로서의 inbox, Bundles | 평면 ~8 | **오른쪽 사이드바 ⌘J** | ⌘K + G 코드 | 계정별, Unified 없음 |
| Motion | AI Agenda "다음에 뭘?" | **평면 ~15 (반면교사)** | AI Chat 이 첫 항목 | 검색 항목 | Workspaces 항목 |
| Sunsama | Today + 주간 목표, 의식(ritual) | ~6 | 에이전트 계획 + **Review 화면** | ⌘K, 단일 키 | 하나의 보드로 합침 |
| Reflect | 오늘의 데일리 노트 | ~5 | 선택 영역 AI 팔레트 | ⌘K = 검색+명령 | 해당 없음 |

### 1.3 질문별 관찰 → Klorn 에 대한 함의

1. **첫 화면** — 메일 제품(Superhuman, Shortwave, Spark)은 첫 화면이 *inbox 자체*이고 우선순위는 탭/번들로 자른다. 계획 제품(Sunsama, Motion, Reflect)은 "오늘" 한 화면. Linear 는 2026-09 에 새 화면 대신 **Inbox 안에 Priority 탭**을 추가 ([changelog](https://linear.app/changelog/2026-09-03-priority-inbox)). → Klorn Today = "오늘" 화면 + 맨 위 Needs you (Priority 탭에 해당), 나머지 레인은 한 클릭 아래.
2. **사이드바 깊이** — Apple HIG "일반적으로 사이드바에 2단계 이상의 계층을 보이지 말 것" ([HIG Sidebars](https://developer.apple.com/design/human-interface-guidelines/sidebars)), Fluent "5–10개 최상위, 2단계가 이상적" ([NavigationView](https://learn.microsoft.com/windows/apps/design/controls/navigationview)). Linear 는 개인화 사이드바로 숨김→"More", 카운트 vs 점 배지 선택 ([2024-12](https://linear.app/changelog/2024-12-18-personalized-sidebar)). Motion 의 15개 평면 목록은 반면교사 ([Motion](https://usemotion.com/help/getting-started/navigation-basics/sidebar-navigation-guide)).
3. **AI + 메일 + 캘린더** — **⌘/Ctrl+J = AI** 가 사실상 표준: Shortwave 오른쪽 사이드바 ([docs](https://www.shortwave.com/docs/guides/ai-assistant)), Linear Agent ([2026-03](https://linear.app/changelog/2026-03-24-introducing-linear-agent)), Superhuman Write with AI. Dia 는 ⌘E 오른쪽 패널. Shortwave 는 제안 후 **사용자가 클릭해 적용**. Superhuman 캘린더 = 메일 창 안 오른쪽 Day 패널. → Assistant = ⌘J 오른쪽 패널 (Mac 현행과 일치), Today 레일 = 오늘 일정.
4. **팔레트** — 모두 ⌘K. Superhuman·Sunsama 는 **각 행에 단축키를 표기해 팔레트가 단축키 교사** 역할 ([Sunsama shortcuts](https://help.sunsama.com/docs/keyboard-shortcuts)). Reflect ⌘K 는 검색+명령+자연어 날짜. Slack 은 Jump to 와 검색 분리. 데스크톱 전역 단축키는 Little Arc (⌘⌥N, 어느 앱에서든 작은 창) 가 대표 ([Arc shortcuts](https://resources.arc.net/hc/en-us/articles/20595231349911-Shortcuts)).
5. **다중 계정** — Superhuman·Slack·Shortwave: 수정키+숫자로 점프. Spark: **Unified 기본** + 계정별 "Unified 에 표시" 토글 ([help](https://sparkmailapp.com/help/manage-your-inbox/customize-your-inbox)). Shortwave·Notion Mail 은 Unified 없음 → 다중 계정 사용자에게 고통. **Slack 2023 재설계는 워크스페이스 스위처를 없앴다가 반발로 옵션 복구** ([Engadget](https://www.engadget.com/slacks-latest-redesign-has-a-dedicated-dm-tab-and-a-discord-style-activity-view-130032154.html)). → FD-2 (Unified + SourceBadge) 는 옳다; 다만 "한 눈에 계정 맥락"을 빼앗지 말 것 → 계정 칩 + 필터 단축키(Q5).
6. **설정** — Linear 4그룹 (Account / Features / Administration / Teams), 알림은 **채널별** ([docs](https://linear.app/docs/account-preferences)). Notion·Slack 은 모달, Linear·Shortwave 는 전체 페이지. Fluent: Settings 는 nav 푸터. → Klorn 3그룹 + 검색, 페이지 (웹) / Settings scene (Mac).
7. **온보딩** — Superhuman "Get Me To Zero": 오래된 메일을 Done 으로 일괄 이동, 삭제 안 함, 7일 Undo — 첫날 즉시 성취 ([help](https://help.superhuman.com/article/503-get-me-to-zero)). Sunsama 에이전트 설정 3단계, connect 는 건너뛰기 가능. Arc 의 의식적 긴 인트로는 호불호. → OAuth 1번 + 화면 1개 후 Today.
8. **알림 센터** — Linear·Notion 은 벨 대신 **Inbox** (Notion Inbox 는 고정, 숨길 수 없음). Slack Activity: **숫자 = 멘션/초대/앱, 점 = 스레드 답장만** ([help](https://slack.com/help/articles/19693583638803-Triage-notifications-with-Activity)). → 숫자는 "나에게 필요한 것"에만, 나머지는 점.
9. **데스크톱** — HIG 메뉴바 엑스트라: **팝오버 말고 메뉴, 사용자가 표시 여부 선택, Dock 메뉴도 제공** ([HIG menu bar](https://developer.apple.com/design/human-interface-guidelines/the-menu-bar)). Notion Calendar 메뉴바 엑스트라 = 다음 일정 + Join. Windows: 트레이는 **알림과 상태용**, 자주 쓰는 작업은 **작업표시줄 버튼 (배지/오버레이, 점프 리스트)** ([UX guide](https://learn.microsoft.com/windows/win32/uxguide/winenv-notification)); 타이틀바 32px, 콘텐츠를 타이틀바로 확장 권장 ([titlebar](https://learn.microsoft.com/windows/apps/design/basics/titlebar-design)).

### 1.4 가져올 패턴 / 피할 패턴 (Klorn 결정과 연결)

| 가져온다 | 출처 | Klorn 적용 |
|---|---|---|
| 팔레트 = 단축키 교사 | Superhuman, Sunsama | §5 팔레트 각 행에 키 표기 |
| 기존 목록 안의 Priority 탭 | Linear | Today 의 Needs you |
| 검토 후 확정 (+created/→moved, Judgement calls, 항목별/전체 Undo) | Sunsama 계획 에이전트 | `/assistant/approvals` "All approvals" 화면 모델 (§4.2) |
| 백그라운드 에이전트 + nav "Ready" 상태 | Sunsama | Assistant 패널 토글 버튼에 "Ready" 점 (chat 과 협의) |
| ⌘/Ctrl+J = AI 패널 | Shortwave, Linear, Superhuman | §5 |
| 숫자 vs 점 배지 | Linear, Slack | §8.2 하나의 숫자 + Mail 은 점 |
| 사이드바 2단계 상한, 사용자 맞춤 | HIG, Fluent, Linear | §3, §5 (맞춤은 P3) |
| Unified 기본 + 계정 필터 | Spark | FD-2 유지 + Q5 |
| 첫날 즉시 성취 | Superhuman Get Me To Zero | §7 "File older mail as INFO" 제안 (Q11) |
| Dock 메뉴 / 점프 리스트 | HIG, Windows | §5.2, §5.3 |

| 피한다 | 출처 | Klorn 에서 |
|---|---|---|
| 재설계에서 계정 맥락 제거 | Slack 2023 | 계정 칩은 항상 보임 |
| 기능 나열형 평면 사이드바 | Motion | 최상위 3–4개 |
| 메일과 AI 를 별도 앱/셸로 | Notion Mail | Assistant = 같은 셸의 패널 |
| 지속 nav 없는 팔레트 전용 | 초기 Superhuman | 사이드바 유지, 팔레트는 가속기 |
| AI 가 조용히 재배치 | Motion (리뷰 지적) | send/delete/forward 는 항상 검토 + ActionReceipt |
| 강제 노출되는 트레이/메뉴바 아이콘 | HIG, Windows | Mac 메뉴바 아이콘은 opt-in 만 (Q3) |
| 사이드바 하단에 중요한 것 | HIG | 재인증 경고는 Needs you 맨 위에도 |

---

## 2. 현재 Klorn 셸 감사 (코드 기준)

### 2.1 내비게이션 깊이와 중복

| 관찰 | 근거 (file:line) | 문제 |
|---|---|---|
| UNIFIED_HOME 사이드바: Today · Mail · Calendar · (Files) · Assistant + Assistant 하위 4개 (Approvals, Briefing, Activity, Chat) | `packages/web/src/components/sidebar.tsx:112-129` | 하위 4개가 **항상 펼쳐짐** (접기 없음). 최상위 5 + 하위 4 = 9줄이 매일 쓰는 nav. |
| 하위 링크 렌더링은 모든 최상위 항목 **다음에** 별도 루프로 그려짐 | `sidebar.tsx:226-251` | Files 가 켜지면 Assistant 는 마지막이라 우연히 맞지만, 구조상 "부모 밑 자식"이 아니다. 키보드 순서·스크린리더 구조가 시각 구조와 어긋날 위험. |
| Admin 이 메인 nav 에 (ADMIN 역할) | `sidebar.tsx:252-273` | 매일 쓰는 목적지 사이에 운영 도구. 창업자 본인이 ADMIN 이라 매일 보임. |
| 계정 5개 + "Add account" 가 nav 바로 밑 | `components/sidebar-accounts.tsx:58-109`, 삽입 `sidebar.tsx:279` | 상태 목록일 뿐 클릭하면 모두 같은 `/settings/accounts` (`sidebar-accounts.tsx:18,66`). 6줄이 정보 0 (전부 synced 일 때). |
| Mail 배지 `99+` = **reply-needed 총합** | `sidebar.tsx:41-48,69`, 표시 `:79` | "답장 필요" 전체 누계라 줄지 않음 → 불안 숫자. Mac 은 같은 자리에 lane summary 기준 숫자 (`Shell/NavSidebar.swift:49-53`) — **플랫폼 간 숫자 정의가 다름**. |
| Assistant 클릭 = Approvals 로 이동 | `lib/home.ts` `assistantHref()` → `ASSISTANT_APPROVALS`; `/assistant` 는 redirect (`app/assistant/page.tsx`) | "Assistant(=AI 대화)"를 누르면 승인 목록이 나옴. 이름과 목적지가 다름. |
| Assistant 허브의 폰 탭 줄 (4탭) | `app/assistant/hub-frame.tsx:27-32,57-80` | 폰에서 하단 탭 → 상단 탭 2단 내비. |
| Mac 은 Assistant 하위가 **다른 3개** (approvals, commitments, briefing) — Activity·Chat 없음, Chat 은 ⌘J 패널 | `apps/desktop-mac/Sources/KlornMac/Shell/MainNav.swift:36-37`, `AppCommands.swift:291-300` | 같은 제품인데 플랫폼마다 Assistant 의 의미가 다름. **Mac 의 ⌘J 패널 모델이 더 낫다** — 웹이 이쪽으로 수렴해야. |

### 2.2 "지금 내 할 일"의 분산 (Today / Approvals / Briefing / Activity / 벨)

| 장소 | 무엇을 보여주나 | 근거 |
|---|---|---|
| Today 헤더 DayStrip | PUSH·MEETING 수 | `app/today/today-header.tsx:92-120` |
| Today CustomerReplies | 고객 답장 기한 | `app/today/today-view.tsx:83`, `customer-replies.tsx` (467줄) |
| Today 배너 3종 (AlertHealth, AiAllowance, TrialEnding) | 시스템 상태 — **동시에 3개까지 쌓임** | `today-view.tsx:84-86` |
| Today 레인 컬럼 | PUSH·MEETING 펼침, QUEUE 상위, INFO 접힘 | `app/today/mail-column.tsx:1-14` |
| Today Assistant 카드 | 브리핑 단락 + 승인 대기 수 + free time + Ask | `app/today/assistant-column.tsx:26-40` |
| Assistant ▸ Approvals | 승인 대기 + screener + commitments | `app/assistant/approvals/*` |
| Assistant ▸ Briefing | 전체 브리핑 | `app/assistant/briefing/*` |
| Assistant ▸ Activity | Klorn 이 한 일 (Receipt) | `app/assistant/activity/*` |
| 벨 | 알림 + **인라인 Approve/Reject** + Later | `components/notification-bell.tsx:325,358,413` |
| 사이드바 배지 | Assistant = pending 수, Mail = reply-needed | `sidebar.tsx:66-71` |

→ 승인 하나가 **Today 카드 · Approvals · 벨 · 사이드바 배지 · 채팅 카드** 다섯 곳에 등장. 브리핑은 Today 카드와 Briefing 페이지 두 곳. 사용자는 "어디가 정본인가"를 매번 판단해야 한다.

### 2.3 커맨드 팔레트

- 웹 팔레트는 **고정 목적지 목록 + (KEYBOARD_TRIAGE 시) 현재 화면 단축키 액션**뿐 (`components/command-palette.tsx:67-180`). 부분 문자열 필터 (`:191`).
- **메일 검색, 사람, 일정, 설정 섹션, "Ask:" 없음.** productization-plan §2 가 약속한 "CommandPalette (actions plus 'Ask:')" 미구현.
- Mac 에는 **팔레트 자체가 없음** (Mac 소스에 palette/searchable 없음; `Shell/MainNav.swift:193-200` 의 Go 목적지는 메뉴로만).
- 전역 단축키: Mac ⌥⌘K = 메인 윈도우 올리기 (`HotKey.swift:4-8,27-29`). Windows 셸은 **전역 단축키·메뉴 없음**, 트레이는 Open/Quit 2개 (`apps/desktop-win/src-tauri/src/tray.rs:47-50`).

### 2.4 반응형 셸 (웹)

- 클래스: <600 하단 탭 / 600–839 레일 / ≥840 사이드바 (`components/app-shell.tsx:155-158`, `sidebar.tsx:85-91`) — design-language-v2 의 device classes 와 일치. **구조는 좋다**; 문제는 내용물.
- 폰 하단 탭 (UNIFIED): Today · Mail · Calendar · Assistant (+Files) (`components/bottom-tabs.tsx:41-47`) — 4개로 이미 적절. 계정/설정은 아바타 시트 (`bottom-tabs.tsx:127-220`).
- 플로팅 Assistant 독이 오른쪽 아래에 항상 (`app-shell.tsx:193-196`) → 모든 페이지에 하단 여백 계산 4종 (`app-shell.tsx:59-83`). 데스크톱에서 오른쪽 패널로 바꾸면 이 복잡도가 사라진다.
- 레거시 라우트 리다이렉트 표 (`lib/home.ts` HUB_BY_LEGACY / LEGACY_BY_HUB) — UNIFIED_HOME OFF 경로가 아직 살아 있어 nav 정의가 2벌 (`sidebar.tsx:103-108` vs `:116-129`, `bottom-tabs.tsx:32-44`).

### 2.5 설정

- 9섹션 단일 레벨 (`app/settings/sections.ts:8-18`): Accounts · Lanes · Assistant · Notifications · Team · Integrations · Appearance · Account & billing · Data. 그룹 없음, 검색 없음.
- Billing(`/billing`) 과 Usage(`/usage`) 는 **설정 밖 별도 페이지**이고 계정 메뉴에 3개 항목(Billing, Usage, Settings)으로 나란히 (`sidebar.tsx:345-366`).
- `/settings/sms` 는 ADMIN 전용인데 사용자 라우트 (web-polish-plan 에 이미 지적).
- Mac 은 Settings scene (`KlornApp.swift:310`, `SettingsWindow.swift`) — 올바른 플랫폼 관례.

### 2.6 온보딩 / 빈 상태

- 두 벌: 레거시 4단계 (`app/onboarding/page.tsx:34-99`: Welcome → Syncing → Review → Ready) 와 `ONBOARDING_V2` 4단계 (`app/onboarding/v2/flow.tsx`: connect → sync → review → finish).
- Today 의 "소스 없음" 빈 상태는 Settings → Accounts 로 보냄 (`today-view.tsx:87-98`) — 온보딩이 아니라 설정 화면으로 떨어진다.
- 첫 가치(정리된 Today)까지 화면 4개 + "review" 단계가 Today 와 별개.

### 2.7 알림

- 벨 = 675줄 단일 컴포넌트, 인라인 승인/거절/Later, 웹소켓, 데스크톱 배너 라우팅까지 (`notification-bell.tsx`). OS 배너는 PUSH·meeting 만 (Windows README, Mac FD-5) — **이 규칙은 좋다, 유지.**
- 벨 배지 수 ≠ 사이드바 Assistant 배지 수 ≠ Today 카운트 (각자 다른 쿼리: `/api/notifications`, `/api/chat/pending-actions`, lane-counts).

---

## 3. 제안 IA / 사이트맵

### 3.1 원칙

1. **한 질문, 한 장소.** "지금 내가 할 일?" = Today. "메일 찾기/읽기" = Mail. "언제?" = Calendar. "Klorn 에게 시키기" = Assistant 패널. "Klorn 이 뭘 했지?" = 벨 ▸ Activity.
2. **nav 는 목적지, 패널은 도구.** AI 는 장소가 아니라 어디서든 부르는 도구 (Shortwave·Superhuman·Notion 의 사이드 패널 패턴 — §1).
3. **숫자는 하나의 정의.** Needs-you 카운트 = 서버의 단일 엔드포인트.
4. **매일 안 쓰는 것은 nav 에서 뺀다** (Admin, 계정 관리, Billing, Usage, Graph).
5. **기존 라우트는 죽이지 않는다** — 리다이렉트로 보존 (외부 링크, 알림 딥링크, 이메일 속 링크).

### 3.2 사이트맵 (신규 플래그 `SHELL_V3`, 기본 OFF; UNIFIED_HOME ON 전제)

```
Today                      /today                     [shell]
 ├─ Needs you (ranked)     (Today 안 블록)              ← Approvals·PUSH·MEETING·답장기한·재인증 통합
 ├─ Brief                  (Today 안 단락)              ← Briefing
 │   └─ Full brief         /today/brief               ← /assistant/briefing 리다이렉트 [shell]
 ├─ All approvals          /assistant/approvals       (라우트 유지, nav 항목 아님) [shell]
 ├─ Later today / Filed    (Today 안 블록 → Mail 링크)
 └─ Your day               (Today 안 레일 → Calendar 링크)
Mail                       /email/**                  [mail 소유]
 └─ Subscriptions          /email/subscriptions       [mail]
Calendar                   /calendar/**               [calendar 소유]
Files (FD-7)               /files                     [shell, 현행 유지]
Assistant (panel)          오른쪽 패널; 폰/딥링크용 /assistant/chat  [chat 소유 — 내용; shell — 슬롯]
Notification center        벨 팝오버; 탭 For you / Activity
 └─ Activity (full)        /activity                  ← /assistant/activity, /inbox/receipt 리다이렉트 [shell]
Settings                   /settings/[section]        [shell]
 └─ Plan & usage           /settings/plan             ← /billing, /usage 리다이렉트
Admin (ADMIN only)         /admin/**                  계정 메뉴 + 팔레트 [shell]
Onboarding                 /onboarding                [shell]
Graph                      /graph                     팔레트 전용 (nav 없음)
```

### 3.3 무엇이 합쳐지고 / 잘리고 / 옮겨지나

| 현재 | 결정 | 새 위치 |
|---|---|---|
| Assistant (nav 섹션) | **패널로 전환** | ⌘J / Ctrl+J, 툴바 버튼, 폰 탭 "Assistant" |
| Assistant ▸ Approvals | **합침** | Today "Needs you" (상위 N) + `/assistant/approvals` 전체 목록 (Today·벨·팔레트에서) |
| Assistant ▸ Briefing | **합침** | Today "Brief" 단락 + `/today/brief` |
| Assistant ▸ Activity | **이동** | 벨 ▸ Activity 탭 + `/activity` |
| Assistant ▸ Chat | **이동** | Assistant 패널 (내용은 chat 소유) |
| Today Assistant 카드 | **분해** | 브리핑 → Brief, 승인 수 → Needs you, Ask → 패널/팔레트, free time → Your day 레일 |
| Today 배너 3종 | **하나의 슬롯** | "System notice" 1개 (우선순위: 재인증 > 알림 장애 > AI 한도 > 체험 종료), 나머지는 벨 |
| 사이드바 Accounts ×5 + Add | **축소** | 하단 계정 칩 1줄 + 문제 계정 경고 1줄; 관리 = Settings → Accounts |
| Admin (nav) | **이동** | 계정 메뉴 "Admin" + 팔레트 |
| Billing, Usage (계정 메뉴 2항목 + 페이지 2개) | **합침** | Settings → Plan & usage |
| `/settings/sms`, 수동 실행 | **이동** | Admin |
| Mail 배지 99+ | **재정의** | 확인 안 한 새 PUSH 가 있으면 점 (숫자 없음) |
| Commitments (Mac Assistant 하위, 웹 Approvals 보조 목록) | **이동** | Today "Needs you" 안 "Promised" 항목 + Mail ▸ Waiting on 과 짝 (mail 과 협의) |
| 실시간 상태 카드 (레거시) | 삭제 | 계정 칩 상태로 대체 (`sidebar.tsx:284-302`) |

### 3.4 어휘 변경 (product-vocabulary.md 에 먼저 추가해야 함)

| 새 용어 | 뜻 | 대체 |
|---|---|---|
| **Needs you** | Today 맨 위 랭크 목록: 사용자의 결정·행동이 필요한 모든 것 (PUSH 메일, MEETING 제안, Approvals, 답장 기한, 재인증). 레인이 아님 — 레인 항목과 비레인 항목을 함께 담는 **뷰**. | Today 의 PUSH/MEETING 블록 + Assistant 카드의 approvals 줄 |
| **Brief** | Today 상단의 오늘 요약 단락. 전체는 "Full brief". | "Briefing" (nav 이름) |
| **Assistant panel** | 어디서든 여는 오른쪽 대화 패널. "Assistant" 는 계속 AI 의 이름. | Assistant nav 섹션 |
| **Activity** | 기존 정의 유지 (Receipt 를 보여주는 화면); 위치만 벨 탭 + `/activity`. | — |
| **Plan & usage** | 요금제·결제·사용량 한 화면. 기존 "Plan and billing" 확장. | Billing, Usage |

5 lanes 는 그대로. "Needs you" 는 6번째 레인이 **아니다** — 카피에서 레인처럼 칩/색을 주지 않는다 (비레인 항목은 중립 회색 바, 와이어 W1).

---

## 4. Today 재설계

### 4.1 Today 가 답하는 질문 (순서대로)

1. **"지금 내가 할 일이 있나? 몇 개?"** → 헤더 한 줄: `Mon, Dec 14 · 3 meetings · 4 need you` (0 이면 "Nothing needs you" — 진짜 0일 때만).
2. **"그게 뭐고, 바로 처리할 수 있나?"** → Needs you 목록, 각 행에 **1차 액션 1개 + 보조 1개** (Reply / Accept / Review / Reconnect + Later).
3. **"오늘 무슨 일이 있었고 있을 건가?"** → Brief 단락 + Your day (일정 타임라인, now 선).
4. **"나머지는 어디 있나?"** → Later today (QUEUE 수 + 상위 5) → Mail; Filed (INFO 수, 접힘); Done by Klorn (Activity 요약) → 벨.

### 4.2 Needs you 랭킹 (서버 단일 엔드포인트 제안: `GET /api/today/needs-you`)

| 순위 키 | 항목 | 1차 액션 | 소스 |
|---|---|---|---|
| 1 | 마감 임박 답장 기한 (≤ 오늘) | Reply | customer-replies |
| 2 | PUSH 메일 (Today 윈도우 안) | Reply / Open | lane mail |
| 3 | MEETING 제안 (슬롯 검증 포함) | Accept slot | lane mail + calendar |
| 4 | Approvals (send 초안, 메일 정리 제안) | Review (→ 패널/시트에서 승인) | pending-actions |
| 5 | 계정 재인증 | Reconnect | account health |
| 6 | Promised (내가 약속한 것, 기한 있음) | Done / Snooze | commitments |

- 같은 메일이 PUSH 이면서 답장 기한이면 **한 행** (dedupe by threadId).
- 최대 7행, 나머지는 "N more" → `/assistant/approvals` 가 아니라 **Today 안에서 펼침** (Today 는 끝까지 처리 가능한 화면).
- 처리하면 행이 사라지고 6s Undo 토스트 (productization-plan §3 규칙).
- **All approvals** (`/assistant/approvals`, 7개 초과 시 또는 벨·팔레트에서) 는 Sunsama 계획 에이전트의 검토 화면 모델을 따른다: 항목마다 무엇을 할지 (+ 보낼 초안 / → 옮길 메일 수), Klorn 이 확신하지 못한 것은 "Judgement calls" 묶음으로 위에, 항목별 Approve/Reject + 되돌릴 수 있는 것은 Undo. (화면 내부 디자인 상세는 chat 과 협의.)
- 승인(send) 은 Today 에서 **바로 Approve 하지 않는다**: Review → 초안 시트(내용 확인) → Approve. 보내기는 deterministic floor (ActionReceipt) 대상이므로 한 번 더 보게 한다. (벨의 인라인 Approve 도 같은 이유로 Review 로 바꾸자고 제안 — §8.)

### 4.3 레이아웃 (와이어 W1, W3)

| 클래스 | Today 레이아웃 |
|---|---|
| desktop 1200–1599 | 본문 `Needs you → Later today → Filed` + 320 레일 `Your day → Done by Klorn`. Assistant 패널 열면 레일이 본문 아래로 접힘. |
| wide ≥1600 | 3열: Needs you / Later today+Filed / Your day (+ 패널 공간) |
| large 840–1199 | 1열, 레일은 Needs you 다음 |
| medium 600–839 | 1열, Your day 는 "Next: Standup 10:00" 한 줄로 축약 |
| phone | MB1 Editorial Brief (잠김, `phone-today.tsx`) 유지 + Needs you 를 PushBriefCard 아래 같은 목록으로. 스와이프 = Later / Done. |
| cover ≤359 | 현행 compact 유지 |

### 4.4 빈 상태 / 첫 실행 / 실패

- 계정 0 → Settings 로 보내지 말고 **온보딩 connect 단계를 Today 안에 인라인**으로 (§6).
- 동기화 중 → Needs you 자리에 "Sorting your mail · 1,240 of ~3,000" 진행률 + 이미 분류된 행부터 표시 (첫 가치 앞당기기).
- Needs you 0 → "Nothing needs you right now" + 다음 일정 + Later today 수. **축하 연출 없음** (design-language: 측정된 사실만).
- 블록별 독립 실패/재시도 (현행 `use-today-data` 패턴 유지).

---

## 5. 플랫폼별 내비게이션

공통 단축키 레지스트리는 `lib/hotkeys.ts` 한 표 (웹·Windows 공유) + Mac `AppCommands.swift` 가 같은 표를 미러 (productization-plan §3 규칙 유지).

| 명령 | Web | Windows | Mac |
|---|---|---|---|
| 팔레트 | Ctrl/⌘+K | Ctrl+K | ⌘K |
| Today / Mail / Calendar / Files | `g t` `g m` `g c` `g f` | + Ctrl+1..4 | ⌘1..4 |
| Assistant 패널 | Ctrl/⌘+J | Ctrl+J | ⌘J (현행) |
| 알림 센터 | `g n` | Ctrl+Shift+N | ⇧⌘N |
| All approvals | `g a` | Ctrl+Shift+A | ⇧⌘A |
| 사이드바 토글 | Ctrl/⌘+\ | Ctrl+\ | ⌃⌘S (HIG 표준) |
| 설정 | `g s` | Ctrl+, | ⌘, |
| 새 메일 / 새 일정 | `c` / — | Ctrl+N / Ctrl+Shift+E | ⌘N / ⇧⌘E |
| 전역 (앱 밖에서) | — (브라우저 한계) | Ctrl+Alt+K | ⌥⌘K (현행) |
| 단축키 도움말 | `?` | Ctrl+/ | ⌘/ |

### 5.1 WEB (브라우저 + PWA) — 웹의 성격을 살린다

- **URL 이 상태다**: 모든 화면·필터·열린 메일이 공유 가능한 URL. 팔레트 검색 결과도 `/email?q=` 로 착지.
- **브라우저 탭 제목 배지**: `(4) Today — Klorn`; 파비콘에 점 (Needs you > 0). 탭이 여러 개인 웹 사용자의 "다른 탭에 있을 때 알기" 수단.
- **사이드바 (≥840)**: 와이어 W1.
  ```
  [K] Klorn                    🔔
  ───────────────────────────────
  ● Today                    4   ← Needs-you 수 (유일하게 강조된 배지)
    Mail                     •   ← 새 PUSH 있으면 점
    Calendar
    Files                        (FD-7)
  ── Mail views (Mail 일 때만) ──  ← mail 세션이 내용 결정
  (flex)
  ⚠ k…@naver.com needs sign-in   ← 문제 있을 때만
  [G G M N iC] 5 accounts · synced ⌄   ← 계정 칩 → 계정 팝오버
  (◯) Kim Y.                  ⚙   ← 계정 메뉴: Settings · Plan & usage · Admin* · Help · Sign out
  ```
- **사이드바 v2 (2026-12-21, 창업자 요청; 위 W1 를 대체)**: 참고 사례(Roster·Tempo·Accord 의
  "오늘 일정 · 받은 편지 · 팀 탭 · 연결 상태 · 하단 프로필" 구성)를 Klorn 에 맞춘 것. 목적지
  (Today · Mail · Calendar · Assistant)와 프로필은 고정, 그 사이 섹션만 스크롤.
  ```
  [K] Klorn                          🔔
  [ Search or ask…             Ctrl K ]
  ☀ Today                         [4]   ← 여전히 유일한 숫자 배지 (§8.2)
  ✉ Mail / ▦ Calendar / ✦ Assistant Ctrl J
  ( 나 | 팀 )                             ← 조직 멤버에게만 (TEAMS_ENABLED + 조직 있음)
  ── 나 ──
  MAIL LANES  ▬▬▬▬▬▬ (Push·Meeting·Queue·Info 비율)   ← 행 = 레인 점 · 이름 · 개수(Mail 레인
     컨트롤과 같은 total). 누르면 그 레인으로 Mail 열기. SILENT 는 행 없음, 6번째 레인 없음.
  TODAY · Mon, Dec 21           [▦]     ← 남은 미팅 최대 3개: 시작 시각 · 캘린더 색 막대 · 제목 ·
     "30 min · Google Meet". Join 은 진행 중이거나 10분 안에 시작할 때만, 알려진 서비스 +
     safeMeetingHref 통과 링크에만. "+N more today · N all-day".
  ACCOUNTS                       [+]    ← 계정 이름(사용자 라벨) · 상태(✓ / 다시 로그인 필요). 스위처 아님(FD-2).
  ── 팀 ──
  [A] Acme  7 of 10 seats  ⚙            ← "팀에는 바쁨 여부만 보이고 메일은 보이지 않아요"
  MEMBERS · 7                    [+]    ← 나 → 소유자 → 이름순, 바쁨 여부 공유 점. 초대(+)는 소유자만.
  ──────────────────────────────────
  (NK) Nora Kim  Owner · Acme  (A I J) ⌄ ← 이름 + 조직 역할(없으면 요금제). 메뉴 첫 줄에 주소.
  ```
  개수는 정보일 뿐 배지가 아니다 (채운 알약 모양은 Today 의 needs-you 하나). 팀 보기는
  `/api/orgs/current`·`/members` 만 읽는다 — 멤버의 메일·캘린더·가용성은 읽지 않는다.
  Pinned by `web-sidebar-v3.test.ts`.
- **레일 (600–839)**: 아이콘 4–5개 + 하단 아바타. **폰 (<600)**: 하단 탭 4개 Today · Mail · Calendar · Assistant (현행 유지); Files 가 켜지면 5개. 상단 헤더 = 화면 제목 + 벨 + 아바타 (계정 시트, W3).
- **Assistant 패널 (≥1200)**: 오른쪽 360px, 내용 영역을 밀어냄 (덮지 않음). 840–1199 에선 오버레이 시트, <600 에선 탭(전체 화면). 플로팅 독 버튼은 **데스크톱에서 제거**, 폰에선 탭이 대신. (패널 내부 = design-chat 소유.)
- **페이지 헤더**: 각 화면 상단 오른쪽에 검색창 모양 버튼 "Search or ask… Ctrl K" — 마우스 사용자에게 팔레트를 발견시킴 (Linear/Slack 패턴).

### 5.2 WINDOWS 데스크톱 (Tauri) — "웹 래퍼"에서 "Windows 앱"으로

현재: 웹과 픽셀 동일 + 트레이 Open/Quit + 배너 + 자동 시작. 추가할 것 (Windows 11 관례 기준, §1):

1. **커스텀 타이틀바** (Tauri `decorations:false` + 드래그 영역 + 시스템 캡션 버튼 or Windows 11 snap layout 지원 오버레이): 왼쪽 앱 이름, **가운데 검색창 = 팔레트** (새 Outlook / Teams / Slack 데스크톱 관례), 오른쪽 벨·아바타. 웹 사이드바 상단의 로고/벨은 Windows 에서 숨김 (중복 제거).
2. **메뉴바 없음** — Windows 11 앱(새 Outlook, Teams)은 메뉴바를 쓰지 않음. 대신 Alt 키로 단축키 힌트 오버레이 *(선택, P3)*.
3. **트레이 = 상태 전용** (Windows 가이드: 트레이는 알림·상태, 작업은 작업표시줄): 아이콘에 Needs-you 점/숫자, 클릭 = 창 토글, 메뉴 = `Klorn — 4 need you` / Open Klorn / Pause notifications for 1 hour / Quit (W5). 새 작업 항목은 넣지 않는다.
4. **작업표시줄 = 작업**: 오버레이 아이콘 배지(같은 숫자), **점프 리스트** (Today · New mail · Ask Klorn), 깜빡임은 PUSH 만.
5. **전역 단축키 Ctrl+Alt+K** (`tauri-plugin-global-shortcut`): 창을 올리고 팔레트를 연 상태로 (별도 떠다니는 창 없음 — Mac FD-5 와 같은 원칙). 사용자가 설정에서 변경 (Settings → Keyboard & app).
6. **다중 창**: 메일을 새 창으로 열기 (Shift+Enter) — 웹 라우트를 두 번째 WebviewWindow 로. *(P3, 선택)*
7. **Ctrl+, = 설정**, Ctrl+N = 새 메일, F5 = 새로고침 (웹뷰 기본 리로드 대신 데이터 refetch).
8. Mica/Acrylic 배경은 **하지 않는다** (토큰 canvas 와 충돌, 접근성 대비 측정 불가).

### 5.3 MAC 데스크톱 (SwiftUI) — 네이티브의 성격을 살린다

현재가 이미 가장 좋은 출발점: 메인 윈도우 + 사이드바 + ⌘J Assistant 패널 + 메뉴 + ⌥⌘K + Settings scene + Dock 배지. 바꿀 것:

1. **사이드바 = 웹과 같은 목적지** (Today · Mail · Calendar · Files) — `NavSection.assistant` 제거, Assistant 는 ⌘J 패널 전용 (`Shell/MainNav.swift:6-7,36-37`). Approvals/Commitments/Briefing 페인은 Today 로 흡수.
2. **계정 그룹 축소**: `NavSidebar.swift:22-23` 의 AccountRows → 하단 계정 칩 + 문제 계정 경고 (웹과 동일 규칙).
3. **팔레트 신설** (⌘K): 툴바 검색 필드를 누르면 시트형 팔레트 (scrim + sheet depth). 결과 그룹은 웹과 동일. 메뉴바 Go ▸ Command palette.
4. **메뉴바 = 모든 명령의 색인** (HIG): File (New Mail ⌘N, New Event ⇧⌘E, New Window ⌥⌘N, Add Account…, Import to Klorn Drive…) · Edit · View (Show Sidebar ⌃⌘S, Show Assistant ⌘J, Notifications ⇧⌘N, Lanes ▸, Filter by account ▸) · Go (⌘1–4, Approvals ⇧⌘A, Waiting on, Sent/Drafts/Archive, Palette ⌘K) · Message (현행) · Window · Help (Keyboard shortcuts ⌘/, What's new). W6.
5. **툴바** (unified): 사이드바 토글 · 섹션 제목 · (가운데) 검색 필드 · 벨 (현행 `BellToolbar.swift`) · Assistant 토글 (현행).
6. **Dock**: 배지 = Needs-you 수 (현재 정의 확인 후 통일, `DockBadge.swift`); **Dock 메뉴** (우클릭): New Mail · Ask Klorn · Today.
7. **전역 단축키 ⌥⌘K** 유지 — 동작을 "창 올리기 + 팔레트 열기"로 (현재는 창만).
8. **Settings scene** 섹션을 웹 12섹션 그룹과 같은 이름·순서로 (TabView 대신 사이드바형 Settings — macOS 13+ System Settings 관례).
9. **다중 창**: 메일/작성 창 (현행 Compose WindowGroup) 유지, "Open in New Window" 메뉴.
10. **메뉴바 아이콘(MenuBarExtra)** 은 FD-5 로 금지됨 — §10 Q3 에서 재검토 질문만.

---

## 6. 설정 & 계정 구조

### 6.1 설정 (와이어 W4)

`/settings/[section]` (웹·Windows), Settings scene (Mac). 상단에 **설정 검색** (섹션 안 항목 라벨까지 색인; 결과 클릭 = 섹션 이동 + 해당 항목 하이라이트, 기존 legacy anchor 매핑 `sections.ts:49-73` 재사용).

| 그룹 | 섹션 (id) | 내용 | 현재 위치 |
|---|---|---|---|
| **You** | Profile & sign-in (`profile`) | 이름, 비밀번호, 보안 | account-billing 의 일부 |
| | Appearance & language (`appearance`) | 테마, 앱 언어, 시간대 | 동일 |
| | Notifications (`notifications`) | 배너 규칙, quiet hours, 알림 언어, 브리핑 시각, 인터럽트 예산 | 동일 |
| **Mail & AI** | Accounts (`accounts`) | 연결된 메일 계정·캘린더·드라이브, 건강, 재연결, 추가 | 동일 |
| | Lanes & rules (`lanes`) | 규칙 DSL, 차단 발신자 | 동일 |
| | Assistant (`assistant`) | 에이전트 모드 SHADOW/SUGGEST/AUTO, 답장 톤, BYOK | 동일 |
| | Keyboard & app (`app`) **신규** | 단축키 목록, 전역 단축키 변경, 로그인 시 시작, 데스크톱 배너 권한 | notifications 의 launch-at-login + Mac Preferences |
| **Workspace** | Plan & usage (`plan`) | 요금제, 결제, 사용량 대시보드, AI 한도 | `/billing`, `/usage`, account-billing |
| | Team (`team`) | | 동일 |
| | Integrations (`integrations`) | MCP 키, Connected apps, Telegram, Slack | 동일 |
| | Data & privacy (`data`) | 내보내기, 삭제 | 동일 |

`account-billing` id 는 리다이렉트로 보존 (`profile` 또는 `plan`). 레거시 앵커 표 갱신.

### 6.2 계정 (FD-2 준수: 스위처 아님)

- **계정 칩** (사이드바 하단, W1): SourceBadge 스택 + "5 accounts · synced" / "1 needs sign-in". 클릭 = 팝오버: 계정별 한 줄 (배지, 주소, 동기화 시각, 문제 시 Reconnect) + "Add account" + "Manage accounts".
- **필터, 스위처 아님**: Mail 의 계정 facet (mail 소유) 과 팔레트 "Filter by account: work@…" 가 같은 필터를 건다. 화면 전체를 한 계정으로 바꾸지 않는다.
- **Add account** = 온보딩 connect 그리드를 시트로 재사용 (provider-tile 공유) — 설정과 온보딩의 연결 UI 를 하나로.
- 문제 계정은 세 곳에 같은 문장으로: Needs you 행 · 사이드바 경고 · 계정 칩.

---

## 7. 온보딩 (첫 가치까지)

목표: **가입 → 정리된 Today 까지 2화면, 첫 Needs you 행까지 ≤ 90초** (측정 목표, 카피에 쓰지 않음).

| 단계 | 화면 | 현재 대비 |
|---|---|---|
| 1 | Sign in (Google 이면 그 계정이 첫 연결) | 동일 |
| 2 | **Connect** — provider 그리드 (ONBOARDING_V2 그대로), "Add more later" 강조 | 동일 |
| 3 | **Today (첫 실행 모드)** — 상단 진행 스트립 "Sorting your mail · 1,240 / ~3,000", 분류된 행부터 Needs you 에 등장; 각 행에 "Why this lane" 펼침 (=기존 review 단계가 하던 신뢰 형성) | sync + review + finish 3화면을 Today 하나로 |
| 4 | Today 안 코치 3개 (닫을 수 있음): ① Needs you 행 처리 ② ⌘K ③ ⌘J — 키는 플랫폼 표기 | 신규 |
| 3b | **첫날 정리 제안** (Superhuman Get Me To Zero 모델, Q11): 동기화가 끝나면 Needs you 맨 아래 한 행 "1,820 older mails need nothing from you — File them" → 기존 INFO/보관으로 이동, **삭제 없음**, 7일 Undo. 레인을 바꾸는 게 아니라 Mail 의 보관 동작 (mail 과 협의) | 신규 |
| 5 | 24시간 뒤 Needs you 마지막 행 (한 번만): "Add another account" / "Get PUSH banners" (권한) | 신규 |

- Mac: 첫 실행 온보딩 윈도우 (`Onboarding/OnboardingWindow.swift`) 는 1–2단계만, 끝나면 메인 윈도우 Today 첫 실행 모드.
- Windows: 1단계 후 자동 시작 프롬프트 대신 **트레이 안내 1회** ("Klorn keeps running in the tray").
- 데스크톱 배너 권한 요청은 첫 PUSH 가 실제로 왔을 때 (맥락 있는 요청), 온보딩 중이 아님.

---

## 8. 알림 모델

### 8.1 세 층

| 층 | 무엇 | 규칙 |
|---|---|---|
| **Interrupt** — OS 배너 / 폰 푸시 | PUSH 메일, MEETING 시작 임박 | 현행 유지 (서버 `alert` 태그, quiet hours, 인터럽트 예산). 클릭 = 해당 메일/Today. |
| **For you** — 벨 탭 1 | 내 행동이 필요한 것 = **Needs you 와 같은 집합** | 배지 숫자의 유일한 원천. 읽음 ≠ 처리: 처리해야 사라짐. |
| **Activity** — 벨 탭 2 | Klorn 이 한 일 (Receipt): 정리, 초안, 일정 추가, 외부 에이전트 쓰기 | 배지 없음. 항목별 Undo (역연산 있는 것만). "View all" → `/activity`. |

### 8.2 하나의 숫자

`needsYouCount` (서버) = Today 헤더 · Today nav 배지 · 벨 For-you 배지 · Mac Dock 배지 · Windows 트레이/작업표시줄 오버레이 · 브라우저 탭 제목 · 폰 앱 아이콘 배지. **앱 전체에서 숫자 배지는 이것 하나.** 나머지 nav 항목은 숫자 대신 **점** (Slack/Linear 패턴): Mail = 확인 안 한 새 PUSH 가 있으면 점, Assistant 패널 버튼 = 백그라운드 턴 완료("Ready") 점.

### 8.3 바꾸는 것

- 벨의 인라인 **Approve 를 Review 로** (send 는 내용 확인 후; 정리 제안은 인라인 유지 가능 — chat/mail 과 협의).
- 벨 "Clear" 는 For you 에선 불가 (처리해야 사라짐), Activity 에서만 "Clear".
- 배너 3종 (AlertHealth / AiAllowance / TrialEnding) → For you 항목 + Today System notice 슬롯 1개.

---

## 9. Top 10 결정 — 근거

| # | 결정 | 근거 (감사 §2 / 리서치 §1) |
|---|---|---|
| D1 | 사이드바 최상위 = Today · Mail · Calendar (· Files) | §2.1 9줄 nav; Linear·Superhuman·Spark 는 최상위 목적지 소수 + 나머지 팔레트 |
| D2 | Approvals → Today "Needs you" | §2.2 승인 5곳 중복; Sunsama/Motion 의 "오늘 할 일 한 목록", Linear Inbox |
| D3 | Briefing → Today "Brief" 단락 | §2.2 브리핑 2곳; Reflect 데일리 노트·Spark Home 요약 |
| D4 | Activity → 벨 탭 | Slack Activity, Linear Inbox 의 "알림 + 이력" 분리 |
| D5 | 숫자 하나 (needsYouCount), Mail 99+ 폐기 | §2.1 웹/Mac 배지 정의 불일치, §2.7 세 쿼리 |
| D6 | 계정 목록 → 계정 칩 + 문제 경고 | §2.1 6줄 0정보; FD-2 유지 |
| D7 | Admin → 계정 메뉴 | §2.1 |
| D8 | ⌘K = 이동·액션·검색·Ask | §2.3 팔레트가 목적지 목록뿐, Mac 은 없음; Superhuman/Linear/Arc/Reflect |
| D9 | 설정 3그룹 + 검색, Plan & usage 통합 | §2.5 |
| D10 | 플랫폼별 셸 (Win 타이틀바·트레이·점프리스트·전역키 / Mac 풀 메뉴·Dock 메뉴·팔레트) | §2.3, §2.4; Windows 11·Apple HIG |

(추가 결정: Assistant = 패널 — Mac ⌘J 모델을 웹으로 수렴, 데스크톱 플로팅 독 제거. 온보딩 sync/review/finish 를 Today 첫 실행 모드로.)

---

## 10. 창업자에게 묻는 것

1. **Assistant 를 nav 에서 빼고 패널로만** 두는 것에 동의하나? (FD-8 은 "Assistant" 라는 nav 이름을 잠갔음 — 이름은 유지, 형태만 변경. 반대 시 대안: nav 에 "Assistant" 한 줄, 클릭 = 패널 토글.)
2. **Approvals 를 nav 항목에서 완전히 뺄까, 아니면 Needs you > 0 일 때만 Today 아래 들여쓴 줄로 보일까?**
3. **Mac 메뉴바 아이콘 / Windows 트레이 비대칭**: Windows 는 트레이가 관례라 넣고 Mac 은 FD-5 대로 없음. HIG 대로 **사용자가 켜는 (기본 OFF), 팝오버가 아닌 메뉴**인 메뉴바 아이콘 (Needs-you 수 · 다음 MEETING + Join · Open Klorn) 을 허용할까? Notion Calendar 가 같은 형태.
4. **전역 단축키 동작**: "창 + 팔레트" (제안) vs "창만" (현행 Mac). 떠다니는 Quick Ask 창은 FD-5 정신에 어긋나 제안하지 않음 — 원하면 말해 달라.
5. **FD-2 재검토 여부**: 계정 5개 파워 유저로서 데스크톱에 "계정 필터 ⌥1..5" 단축키를 원하나? (스위처 아님, 필터) 
6. **Needs you 에 QUEUE 를 절대 넣지 않는 것**이 맞나? (넣으면 다시 99+ 가 된다 — 제안은 "넣지 않음")
7. **Mail 배지**: 새 PUSH 점 (제안) vs 배지 없음 vs PUSH 미읽음 숫자.
8. **Graph** (`/graph`) 는 팔레트 전용으로 숨겨도 되나, 아니면 삭제 후보인가?
9. **Windows 커스텀 타이틀바**: 웹과 픽셀 동일성을 포기해도 되나? (Windows 는 "웹과 같다"가 현재 사실이자 장점이기도 함)
10. 설정 섹션 이름 **"Keyboard & app"** 신설 — 데스크톱 전용 항목(자동 시작, 전역 단축키) 을 모으는 것에 동의?
11. **첫날 정리 제안** ("older mails need nothing from you — File them", 삭제 없음, 7일 Undo) 을 온보딩에 넣을까? 일괄 동작이라 신뢰 비용이 있음.
12. **사이드바 사용자 맞춤** (항목 숨김 → "More", Linear 방식) 을 P3 로 넣을까, 아예 고정할까?

---

## 11. 단계별 구현 계획 (병렬 세션이 같은 파일을 만지지 않도록)

플래그: `SHELL_V3` (웹/Windows, 서버 `user.shellV3`, 기본 OFF, UNIFIED_HOME ON 일 때만 의미). Mac 은 FD-5 이후 플래그 없는 단일 경로 → **서버 플래그 `shellV3` 를 clientFlags 로 읽어** 같은 날 전환.

### S0 — 어휘·계약 (선행, 1 PR, 단독)
- `docs/product-vocabulary.md` (Needs you, Brief, Assistant panel, Plan & usage)
- `packages/contract/src/**` 에 `NeedsYouItem`, `NeedsYouResponse`, `needsYouCount`
- API: `packages/api/src/routes/today-needs-you.ts` (신규), 플래그 `SHELL_V3` 등록 파일 — **api 측 shell 전용 신규 파일만**

### 병렬 트랙 (S0 머지 후; 서로 파일 겹침 없음)

| 트랙 | 플랫폼 | 파일 (이 트랙만 수정) | 의존 |
|---|---|---|---|
| **S1 Web nav 셸** | web | `components/sidebar.tsx`, `sidebar-accounts.tsx` (→ account-chip), `nav-rail.tsx`, `bottom-tabs.tsx`, `app-shell.tsx` (패널 슬롯 `RightPanelSlot` 포함, 데스크톱 독 제거), `nav-icons.tsx`, `phone-header-actions.tsx`, `lib/home.ts`, 신규 `components/account-chip.tsx`, `lib/doc-title-badge.ts` | S0 |
| **S2 Today** | web | `app/today/**` 전부, 신규 `app/today/brief/page.tsx`, `app/today/needs-you*.tsx` | S0 |
| **S3 알림 센터** | web | `components/notification-bell.tsx`, `components/notification-center/**`, `lib/notification-center.ts`, 신규 `app/activity/page.tsx` (activity-view 를 import 만) | S0 |
| **S4 팔레트** | web | `components/command-palette.tsx`, 신규 `lib/palette/**` (프레임 + sources: go, actions, mail-search, people, events, settings, ask), `lib/hotkeys.ts` **shell 행만** | S0; mail-search 는 기존 `/api/email?search=` 사용 (mail 파일 불변). **mail W5 보다 먼저** 머지 (아래 조정표) |
| **S5 설정** | web | `app/settings/**`, `app/billing/page.tsx`·`app/usage/page.tsx` (리다이렉트화), `app/admin/**` (sms 이동) | 없음 (S0 불필요) |
| **S6 온보딩** | web | `app/onboarding/**`, `components/onboarding-return.tsx` | S2 의 first-run 슬롯 API (props 계약만 합의) |
| **S7 Assistant 허브 정리** | web | `app/assistant/layout.tsx`, `hub-frame.tsx`, `page.tsx`, `app/assistant/briefing/page.tsx`·`activity/page.tsx` (리다이렉트) — **`app/assistant/chat/**` 는 건드리지 않음** | S1·S2·S3 머지 후 |
| **W1 Windows 셸** | win | `apps/desktop-win/src-tauri/**` (tray.rs 배지·메뉴, 신규 global_shortcut.rs, jumplist.rs, tauri.conf decorations), `packages/web/src/lib/native/shell.ts`, 신규 `packages/web/src/components/native/win-titlebar.tsx` | S1 (타이틀바가 사이드바 헤더를 숨기는 prop) |
| **M1 Mac 셸** | mac | `Shell/NavSidebar.swift`, `Shell/MainNav.swift`, `Shell/MainShell.swift`, `Shell/BellToolbar.swift`, 신규 `Shell/AccountChip.swift`, `Shell/CommandPalette*.swift`, `AppCommands.swift`, `HotKey.swift`, `DockBadge.swift`, `KlornApp.swift` (Dock 메뉴) | S0 |
| **M2 Mac Today** | mac | `Today/**` | S0 |
| **M3 Mac 설정·온보딩** | mac | `SettingsWindow.swift`, `PreferencesView.swift`, `Settings.swift`, `Onboarding/**` | 없음 |
| **M4 Mac 알림** | mac | `NotificationCenter/**` | S0 |

모든 Mac 트랙은 해당 `SelfCheck*.swift`/`PreviewRender*.swift` 를 **자기 트랙 이름의 새 파일**로 추가 (공유 SelfCheck.swift 등록 한 줄은 M1 이 마지막에 모아서).

### 다른 영역 소유 — 셸은 건드리지 않음 (플래그)

| 라우트/파일 | 소유 | 셸이 요구하는 것 |
|---|---|---|
| `app/email/**`, Mac `Mail/**` | design-mail | 사이드바 "Mail views" 하위 목록 내용, 계정 facet 과 팔레트 "Filter by account" 공유 파라미터, PUSH 미읽음 카운트 엔드포인트 |
| `app/calendar/**`, Mac `Calendar/**` | design-calendar | Today "Your day" 레일 컴포넌트를 export (Today 가 import) |
| `app/assistant/chat/**`, `app/chat/**`, `components/assistant-dock.tsx`, `chat-*.tsx`, Mac `Assistant/**` | design-chat | `RightPanelSlot` 에 들어갈 패널 컴포넌트, 컨텍스트 (현재 화면/선택 메일) prop, 팔레트 "Ask Klorn: …" 진입점 함수 (`lib/assistant-ask.ts` 이미 존재) |
| `app/files/**` | (현행 유지) | 없음 |

### 형제 스펙과의 조정 (mail.md, calendar.md 를 2026-12-14 에 읽고 반영)

| 충돌/접점 | mail/calendar 쪽 | 셸 제안 (해결) |
|---|---|---|
| 사이드바의 계정 | mail.md §331: 데스크톱 계정 facet 1차 = 사이드바 Accounts 그룹 | **문맥 섹션 규칙**: 사이드바 최상위 아래에 *현재 목적지의* 문맥 섹션 하나만 펼친다 (Mac `MailFacetRows` 현행 방식). Mail 이 열려 있으면 "Mail views" (Places + 계정 필터 — mail 이 내용 결정), Calendar 면 "Calendars" (계정별 체크 — calendar.md §265). Today 에서는 계정 칩만. → 2단계 상한(HIG/Fluent) 준수, mail 의 facet 요구도 충족. |
| 계정 이름 | mail.md J5: 사용자가 정한 계정 라벨 ("Work", "Naver") | 계정 칩·팝오버·Needs you 행·Settings → Accounts 가 **같은 라벨** 사용. 라벨 편집은 Settings → Accounts (셸), 저장 필드는 mail 과 공용 계약 (S0 에 포함). |
| 작업표시줄/Dock 배지 | mail.md §256: 오버레이 배지 = PUSH unread | 셸: `needsYouCount` (PUSH 포함한 상위 집합). **한 숫자 원칙 때문에 셸 정의를 제안** — 창업자 Q6/Q7 과 함께 결정. |
| 팔레트·단축키 파일 | mail.md W5: `lib/hotkeys.ts`, `command-palette.tsx`, `shortcut-sheet.tsx` 수정 | **순서로 분리**: 셸 S4 가 먼저 팔레트 프레임 + 소스 플러그인 API (`lib/palette/sources/*.ts`) 를 만든다. mail W5 는 그 뒤 `lib/palette/sources/mail-actions.ts` 와 자기 `lib/mail-actions-registry.ts` 만 추가, `command-palette.tsx` 는 수정하지 않는다. `lib/hotkeys.ts` 는 S4 머지 후 mail 이 자기 행 추가 (같은 PR 창에서 동시 수정 금지). |
| 점프 리스트 | mail.md: New mail · Today | 동일 + Ask Klorn. W1 (셸) 이 구현, mail 은 항목만 요구. |
| Today 의 일정 | calendar.md: 이벤트 렌더 규칙 하나를 Today 와 Calendar 가 공유 | Today "Your day" 레일은 calendar 가 export 하는 컴포넌트를 import 만 (셸은 레일 자리·높이만 정함). |

### 롤아웃

1. S0 → 2. S1–S6, W1, M1–M4 병렬 → 3. S7 → 4. 창업자 계정에만 `SHELL_V3` 코호트 ON (featureOpenTo) → 5. 1주 사용 후 전체 ON 결정 (별도 결정) → 6. UNIFIED_HOME OFF 경로와 레거시 nav 정의 삭제 (`sidebar.tsx:103-108`, `bottom-tabs.tsx:32-36`).

### 검증 (각 PR)
- CLAUDE.md 게이트 전체; `web-device-classes.test.ts` 확장 (5 클래스 × 셸); 접근성: 사이드바 랜드마크, 패널 `role=complementary`, 팔레트 combobox 패턴, 44px 터치, reduced-motion.
- Mac `swift run KlornMac --self-check`; Windows 는 tray/hotkey Rust 단위 테스트 (tray.rs 기존 테스트 패턴).
