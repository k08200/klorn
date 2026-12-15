# Mail redesign — 2026-12 (research + spec)

Status: **DRAFT for founder review** (design-mail session, 2026-12-14). 이 문서는
리서치와 스펙만 담는다. 제품 코드는 바꾸지 않았다.
Grounded against `main` @ `a6857cd`.

관련 문서 (이 문서와 충돌하면 아래 LOCKED 결정이 이긴다. 이 문서가 뒤집자고
제안하는 LOCKED 결정은 §11 "Open questions"에 따로 적었다):

- `docs/product-vocabulary.md` — 단어. "inbox" = 연결된 메일 계정, 화면 이름 아님.
- `docs/design/productization-plan.md` (FD-1..FD-9 LOCKED) — Mail IA의 출발점.
- `docs/design/design-language-v2.md` — 토큰. 이 문서는 새 토큰을 만들지 않는다.
- `docs/design/mail-cleanup-actions.md` (LOCKED 2026-11-28) — Delete/Spam/Block/Unsubscribe.
- 형제 세션: `design-shell` (사이드바/내비/윈도 크롬), `design-platform` (플랫폼별
  셸 기능), `design-chat`, `design-calendar`. 이 문서는 **Mail 영역 안**만 정의하고,
  사이드바 그룹이나 전역 단축키 충돌은 §10에서 그 세션들로 넘긴다.
- 경쟁사 분석 원문: `docs/design/redesign-2026-12/mail-competitors.md` (같은 폴더).
- 로우파이 와이어프레임: `docs/design/redesign-2026-12/mail-wireframes.html`.

UI 라벨은 영어(제품의 기본 로케일 키 기준)로 쓰고, 설명은 한국어로 쓴다.

---

## 0. 한 줄 요약

Klorn Mail은 "레인으로 분류된 받은편지함"이 아니라 **"5개 계정의 메일을 레인 순서대로
비워 나가는 트리아지 도구"**가 되어야 한다. 그러려면 (1) 데스크톱에서는 밀도가 높은
한 줄 행 + 3-pane + 키보드가 기본, (2) 계정 구분이 항상 보이고, (3) 보내는 계정(From)을
고를 수 있고, (4) Done 후 자동으로 다음 메일로 넘어가고, (5) AI는 행이 아니라 리더
상단의 한 블록에 모여야 한다. 웹/Windows/Mac은 같은 IA를 쓰되 레이아웃·입력·OS 통합은
플랫폼마다 다르게 설계한다.

---

## 1. User jobs (창업자 실사용 기준: Gmail 3 + Naver + iCloud)

| # | Job | 지금 막히는 지점 (§3 감사 근거) | 성공 기준 |
|---|---|---|---|
| J1 | **Triage fast** — 아침에 5개 계정에 쌓인 메일을 레인 순서로 비운다 | 행이 3줄·아바타 34px로 낮은 밀도, Done 후 다음 메일 자동 이동 없음, 레인 간 이동 키 없음 | PUSH→MEETING→QUEUE를 마우스 없이 비움. 한 화면에 데스크톱 기준 ≥ 14행 |
| J2 | **Reply** — 받은 계정 그대로, 필요하면 AI 초안으로 | 새 메일 작성은 항상 primary 계정에서 발송 (`/api/email/compose`에 계정 필드 없음), Undo send 없음 | From이 항상 보이고 기본값이 맞음. 발송 후 10초 Undo |
| J3 | **Find** — "지난달 네이버로 온 세금계산서" | 검색이 ILIKE 단일 문자열, 연산자·계정 칩 없음, 결과에 레인 외 맥락 없음 | `from:` `in:` `account:` `has:attachment` `older_than:` 와 칩 UI |
| J4 | **Clean up across 5 inboxes** — 뉴스레터·프로모 정리 | 기능은 다 있음(PR1–PR8)이나 전부 플래그 OFF + More 메뉴 깊숙이 | INFO/SILENT에서 "Clean up…" 한 번, 발신자 단위 일괄 |
| J5 | **Know which inbox** — 이 메일이 어느 계정 것인가 | Gmail 3개는 모두 `G` 글리프 + `local@` 12자 잘림 닉네임; Mac은 별도 스위처 | 사용자가 정한 계정 라벨("Work", "Personal", "Naver")이 행·리더·From에 같은 이름으로 |

---

## 2. 경쟁사 teardown (요약)

원문(출처 URL 포함)은 `mail-competitors.md`. 여기서는 Klorn 결정에 쓰인 것만.

| 제품 | 핵심 패턴 | Klorn이 가져갈 것 |
|---|---|---|
| Superhuman | Split Inbox 탭(카운트, Tab/Shift-Tab 순환, 7개 이하 권장), `e` Done · `h` Remind · `z` Undo, ⌘K 팔레트(단축키 표시), Auto Summarize 한 줄을 스레드 위에(`i`로 펼침), Instant Reply 초안 3개를 마지막 메시지 아래, Get Me To Zero(7일 Undo) | 레인 = Split. 레인 순환 키, auto-advance, 팔레트, Brief 블록, Suggested 칩 |
| Shortwave | Splits + **Bundles**(같은 종류 N통을 한 행, 일괄 Done), 오른쪽 AI 사이드바, Ghostwriter(보낸 메일로 말투 학습), 통합 받은편지함 **없음** | INFO/SILENT 발신자 번들(v2), 짧은 답 기본 |
| Spark (+AI) | Classic / Unread Cards / Focused List 3가지 받은편지함, Gatekeeper, 통합 + 계정별 Group/Show/Hide, 단축키 프리셋(Spark/Apple Mail/Gmail) | 계정별 숨김, 단축키 프리셋은 v2 |
| HEY | Screener → Imbox / The Feed / Paper Trail, Reply Later · Set Aside 스택, **Focus & Reply**(답할 메일 전부를 한 페이지에) | Later를 1급 장소로, "Reply later" 일괄 답장 뷰는 v2 |
| Notion Mail | AI 라벨 = 사이드바 뷰, 저장 전 샘플 미리보기. **2026-09-22 서비스 종료**(사용자 절반 이상이 받은편지함을 안 열고 AI로 처리) | 메일 UI는 빠르고 얇은 기본기로, 에이전트/Approvals가 주 표면이라는 Klorn 방향을 뒷받침 |
| Gmail web | Density 3단, Reading pane none/right/below, 단일 키(`e b r a f j k x l v z / c # !`), Undo send 5/10/20/30s, 연산자 + 칩, 요약 카드는 메일 **상단** | Density, 키 체계 기반, Undo send, 연산자+칩 검색 |
| New Outlook (Win/Mac) | Focused/Other, Reading pane right/bottom/hidden, pop-out 창, 계정 **닉네임**, **Copilot 요약 상단 + 번호 인용**(원문으로 점프), Undo send 최대 30s, `Ctrl+R/Ctrl+Shift+R/Ctrl+F(forward)/Ctrl+N/Insert` | Windows 키 레이어, Why this lane에 인용→원문 점프, pop-out compose |
| Apple Mail | All Inboxes + 계정별 메일박스, Primary/Transactions/Updates/Promotions(혼란 보도), 미읽음 행에 AI 요약, 메시지 상단 Summarize, ⌃⌘A archive, 별도 창 compose, Quick Look | Mac 메뉴 관례(⌃⌘A, ⇧⌘F), Space = Quick Look |
| Mimestream | 네이티브 3-pane, compact/expanded, **계정 색 스와치 + Profiles(Work/Personal)**, Gmail/Apple Mail 키 프리셋, 별도 창 compose, Undo send 30s, 프로필별 알림 스케줄 | Mac 레퍼런스. 계정은 색 대신 라벨(MD-4, §11 Q11), 알림 스케줄은 v2 |

공통 교훈 → §4 결정에 반영. 피해야 할 것: 분류 축을 여러 개 노출(Gmail 탭, Apple
카테고리 혼란), 고칠 수 없는 분류, AI 전체 on/off 하나뿐인 스위치(표면별 토글 필요),
미리보기를 완전히 숨김(Spark Focused), 계정 표시 없는 통합 뷰(잘못된 계정에서 발송),
웹/데스크톱 단축키 불일치(new Outlook), 과하게 영업 투의 자동 초안(Superhuman 리뷰).

---

## 3. 현재 Klorn Mail 감사 (코드 근거)

대상: `MAIL_V2` 경로(웹 `app/email/_v2/*`, `app/email/[id]/_v2/*`)와 Mac `Mail/*`.
레거시 `app/email/page.tsx`(2468줄)·`[id]/email-detail-page.tsx`(2482줄)는 플래그 OFF
경로로 아직 살아 있다 (`app/email/page.tsx:200`).

### 3.1 레인 UX
- 웹: 레인이 1차 필터. 세그먼트 `PUSH · MEETING · QUEUE · INFO · All`, SILENT는 More →
  "Show silenced" (`_v2/model.ts:29-34`, `_v2/mail-header.tsx:206-228`). 기본 QUEUE
  (`model.ts:26`). 폰은 가로 스크롤 칩 (`_v2/lane-chips.tsx`).
- 문제: **레인 간 이동 키가 없다**. `1`–`5`는 "이 메일을 그 레인으로 재분류"
  (`lib/hotkeys.ts:107-117`)라서 "PUSH 다 봤으니 MEETING으로"는 마우스뿐.
- 문제: 기본이 QUEUE라 PUSH/MEETING이 남아 있어도 첫 화면에 안 보인다(카운트만).
- Mac: 기본 뷰가 **레인이 아니라 시간순 전체** `.inbox` (`Shell/ListMode.swift:18-20`),
  레인은 LaneBar 탭 (`Mail/MailSection.swift:38-60`). 웹과 기본값이 다르다.
- Mac 사이드바에 **카테고리(label) 축**이 별도로 있음 (`ListMode.label`). 레인과 두 번째
  분류 축이 경쟁한다.

### 3.2 행 해부
- 웹 `MailRow variant="brief"` (`components/ui/mail-row.tsx:25-32, 290-330`):
  34px 모노그램 · 발신자 14.5/600 · 스레드 수 · SourceBadge · LaneChip(혼합 뷰만) ·
  클립 · 시간 / 제목 14.5 / why(인용 또는 "Klorn's call · …") 또는 snippet.
  min-h 56px, 실측 ≈ 72px (3줄). 데스크톱 1080p 리스트에 ~11행.
- 밀도 설정 없음 (`density` 검색 결과 0). 데스크톱도 폰과 같은 3줄.
- `text-[0.90625rem]`, `text-[0.78125rem]` 하드코딩 (`mail-row.tsx:227,247,266,275`):
  v2 타입 롤 밖.
- 행 액션은 hover 오버레이 5개(Archive, Remind, Lanes, Read, More)
  (`_v2/mail-list.tsx:206-285`): 아이콘만, 라벨 없음, 순서가 Done 중심이 아님.
- Mac 행 (`Mail/WindowMailRow.swift:1-60`)은 같은 규칙의 SwiftUI 판. 계정 배지는
  "2개 이상일 때만" (`WindowRowRules`).

### 3.3 리더
- 웹 ≥600px 분할: 리스트 280–440px + 리더 (`app/email/layout.tsx:28-48`). 1440px
  화면에서도 리스트가 440px 상한이라 행이 3줄로 접힌다.
- 리더 순서: 상단 바(Back, ↑/↓) → 헤더(제목, 발신자, 계정, 레인+이유, facts) → 액션 줄 →
  본문 → "Klorn's reading"(분석)이 옆 또는 아래 (`[id]/_v2/reader-v2.tsx:1-21`).
  AI 요약·초안·분석이 헤더/옆/아래에 흩어져 있다.
- 리더 본문은 샌드박스 iframe (`components/mail-html-body.tsx`) — 좋음, 유지.
- Done 후: 리스트로 돌아가 undo 쿼리를 들고 감 (`_v2/mail-v2.tsx:83-102`). **다음 메일
  자동 이동 없음.**

### 3.4 다중 계정 명확성
- 웹: 계정은 facet 메뉴 (`mail-header.tsx:138-160, 412-420`), 2개 이상일 때만.
  SourceBadge는 모노크롬 글리프 (`components/ui/source-badge.tsx`). 같은 제공자가 2개
  이상일 때만 `local@` 닉네임(12자) (`_v2/model.ts:168-189`).
  → Gmail 3개: `G work@`, `G k0820…@` 같은 잘린 주소. Naver/iCloud는 글리프만.
- 계정 라벨 필드가 DB에 없다 (`LinkedInboxAccount.email`만, `schema.prisma:808-809`).
- **새 메일 작성은 항상 primary에서 발송**: 웹 `ComposeModal`은 to/subject/body만
  전송 (`components/compose-modal.tsx:171-184`), API `/compose`도 그 필드만 받음
  (`api/src/routes/email-mutations.ts:410-413`). 답장은 원 메일 계정 기준으로 맞음
  (`email-mutations.ts:223-232`). Mac `Mail/Compose.swift`도 From 없음.
  CLAUDE.md "Multi-inbox: never assume the primary account"에 정면으로 걸린다.
- Mac은 `InboxSelectorMenu` (`Mail/MailboxList.swift:1-40`) = 사실상 스위처.
  FD-2("no account switcher")와 웹 facet과 모양이 다르다.

### 3.5 액션 발견성
- 정리 액션(Delete, Spam, Block, Unsubscribe, Clean up, Recently cleaned)은 모두
  플래그 뒤 (`_v2/mail-v2.tsx:13-22`) + 행의 More / 헤더 More 안.
- Undo가 5갈래 (`_v2/mail-v2.tsx:254-261`: laneMove, archive, cleanup, reader, batch).
  사용자에게는 "가장 최근 것"만 보이지만 스택이 아니라 우선순위 체인.
- 컨텍스트 메뉴(우클릭) 없음 (웹 `onContextMenu` 0건). Mac은 정리 뷰에만 일부
  (`Mail/MailCleanupViews.swift:103`).
- 드래그 앤 드롭 없음 (Mac `onDrag/onDrop` 0건, 웹 0건).

### 3.6 밀도/상태
- 로딩: 스켈레톤 8행 (`_v2/mail-list.tsx:72`) 좋음. 빈 상태: `MailListEmpty`가 좁힘
  해제 제공 — 좋음. 하지만 **"레인 비움" 축하/다음 레인 제안이 없다** (Inbox Zero 순간).
- 동기화 버튼이 헤더에 상주 (`mail-header.tsx:364`) — 자동 동기화가 있는데 수동 버튼이
  1급 자리를 차지.

### 3.7 키보드
- 웹 레지스트리 (`lib/hotkeys.ts`): `j k o Enter Esc / e r c z ⌘Z x Shift+J/K 1-5 ? g t/m/c/…`
  — `KEYBOARD_TRIAGE` 플래그 뒤 (`lib/use-hotkeys.ts:9-13`). 없음: `a`(reply all),
  `f`(forward), `#`/Delete, `!`(spam), `h`(later), `u`(read toggle), `[`/`]`(레인 이동),
  `s`(star), `⌘Enter`(전송은 composer 안에만).
- Mac (`ListKeys.swift:8-18, 162-173`): `↑↓ j k Return o Esc e r /` + `⌘⌫`; 메뉴
  `⌘N ⌘F ⌘R(Reply with AI) ⌘1…`(`AppCommands.swift:172-205`). 웹과 키 세트가 다르다
  (`x`, `z`, `1-5` 없음, `⌘R`가 AI 답장).
- Mac 알림에 액션 버튼 없음 (`Notifications.swift`: `UNNotificationAction` 0건).
  Windows 토스트도 버튼 없음 (`apps/desktop-win/src-tauri/src/banner.rs:13-18`).

### 3.8 검색
- 웹 `?search=` → `emailSearchOr` = subject/from/snippet/body/summary/첨부 ILIKE OR
  (`api/src/routes/email.ts:635-652`). 연산자 없음. 동기화된 INBOX 미러만 검색.
- 한편 `api/src/mail/mail-local-search.ts`에 Gmail식 연산자 파서가 이미 있다
  (`from: to: subject: in: is: newer_than: older_than: after: before:`) — 챗봇
  전용. **UI 검색에 재사용 가능.**

---

## 4. Top decisions (제안)

| ID | 결정 | 근거 |
|---|---|---|
| MD-1 | **레인은 Split Inbox다.** 데스크톱 기본 진입은 "가장 위의 비어 있지 않은 레인"(PUSH→MEETING→QUEUE). `[` / `]`로 레인 순환, 레인이 비면 "Next: MEETING (3)" 빈 상태 | Superhuman Split, J1 |
| MD-2 | **Density 3단: Compact / Default / Comfortable.** Windows·Mac 데스크톱과 웹 ≥1200px 기본 Compact(한 줄 36px), 웹 600–1199 Default(두 줄 52px), 폰 Comfortable(현 brief) | Gmail/Outlook/Notion Mail, 3.2 |
| MD-3 | **Done은 다음 메일로 간다 (auto-advance).** 설정: After Done → Next (기본) / Previous / Back to list | Superhuman/Gmail, 3.3 |
| MD-4 | **계정 라벨.** 계정마다 사용자 지정 라벨(기본: Gmail은 로컬파트, 그 외 제공자명) + 1–2자 모노그램. 계정 2개 이상이면 **모든 행**에 라벨, 리더·From·알림도 같은 이름. 색은 쓰지 않는다 | 3.4, 디자인 규칙 "레인 색 외 색 없음" |
| MD-5 | **From 피커 필수.** 새 메일 기본 From = 현재 계정 facet → 마지막 사용 계정 → primary. 답장은 원 메일 계정(현행 유지). API `/compose`에 `linkedInboxAccountId` | CLAUDE.md multi-inbox, 3.4 |
| MD-6 | **Undo send 10초** (설정 5/10/20/30). 모든 플랫폼에서 동일한 토스트. 발송 영수증(`ActionReceipt`)은 실제 발송 시점에 | Gmail, 결정론적 바닥 유지 |
| MD-7 | **AI는 리더 상단 한 블록("Brief")에 모은다**: 요약 1–3줄 · Why this lane(인용) · Suggested replies 칩 3개. 행에는 why 한 줄만(Comfortable/Default), Compact에선 툴팁 | Shortwave/Superhuman, 3.3 |
| MD-8 | **하나의 액션 레지스트리** → 키, 행 hover, 우클릭 메뉴, ⌘K 팔레트, Mac 메뉴 바, 알림 버튼이 같은 표에서 나온다. Undo는 하나의 스택 | 3.5, 3.7 |
| MD-9 | **검색 = 연산자 + 칩 + Ask Klorn.** `mail-local-search` 파서를 UI 검색에 재사용, `account:` 추가 | 3.8 |
| MD-10 | **플랫폼별 셸**: 웹 = 반응형 2→3 pane, Windows = 웹 + Outlook 키 레이어·우클릭·토스트 버튼·pop-out compose 창, Mac = 네이티브 3-column·⌘ 메뉴·다중 compose 창·드래그·Quick Look·알림 액션 | 창업자 요청 |
| MD-11 | **Cut**: Mac 사이드바 카테고리 축, Mac 스위처, 헤더 Sync 버튼, "Threads" 필터(→ 대화 묶기 토글), 레거시 `/email` 경로(플래그 기본 ON 후) | §9 |

---

## 5. 정보 구조 (IA)

Mail 내부 IA (사이드바의 그룹 배치는 `design-shell` 결정을 따른다):

```
Mail
├─ Lanes (primary filter, 순서 고정)
│   PUSH (n) · MEETING (n) · QUEUE (n) · INFO (n) · All
│   └─ SILENT: "Show silenced" (토글, 세그먼트 행 끝 ⋯ 안)
├─ Places (secondary, 사이드바 또는 리스트 헤더 ⋯)
│   Later (리마인더) · Waiting on (보낸 뒤 답 없음) · Sent · Drafts ·
│   Subscriptions · Recently cleaned
├─ Accounts (facet — 스위처 아님, FD-2)
│   All accounts · [Work] · [Personal] · [Side] · [Naver] · [iCloud]
│   각 계정: 레인별 unread 합, 상태(Synced / Syncing / Needs reconnect / Actions limited)
└─ Search (operators + chips) / ⌘K palette
```

규칙:
- 레인은 5개 고정, 6번째 레인 없음. "Later/Waiting on/Sent/Drafts"는 레인이 아니라
  **장소(Places)**이며 레인 세그먼트에 섞지 않는다. Places를 열면 레인 세그먼트는
  비활성(아무것도 lit 아님, Mac 현행 규칙과 동일).
- 계정 facet × 레인 = 교차 필터. 레인 카운트는 facet을 반영 (`/api/email/lane-counts?inbox=` 현행).
- 대화 묶기(Conversation view) 토글: 기본 ON. 한 행 = 한 스레드, 스레드의 레인은
  가장 높은 레인(PUSH > MEETING > QUEUE > INFO > SILENT). API 필요 (§12).
- 카테고리(Mac `LabelFilter`)는 사이드바에서 빼고 검색 칩 `category:`로.

---

## 6. 레이아웃 — 플랫폼별

디바이스 클래스는 `design-language-v2.md`의 표를 따른다(phone <600, medium 600–839,
large 840–1199, desktop 1200–1599, wide ≥1600).

### 6.1 WEB (반응형)

웹은 "어디서나 열리는 Klorn": 브라우저 단축키와 충돌하지 않는 단일 키, 우클릭은
선택적, 새 창 대신 도킹 compose.

| 클래스 | 구조 | 행 밀도 기본 | 리더 |
|---|---|---|---|
| phone <600 | 1 column, 레인 칩, 하단 탭 | Comfortable (현 MB1 brief, LOCKED 스와이프 유지) | 풀스크린, 하단 Reply · Later · Done (LOCKED) |
| medium 600–839 | rail + list 45% + reader | Default | 오른쪽 |
| large 840–1199 | collapsible sidebar + list 360–440 + reader | Default | 오른쪽 |
| desktop 1200–1599 | sidebar 240 + list **480–560** + reader | Compact | 오른쪽, 또는 설정 "Reading pane: Right / Off" |
| wide ≥1600 | 위 + 리더 안에 Brief 레일 320 (본문 옆) | Compact | 오른쪽, 본문 max 760 |

변경점 (현행 대비):
- `.mail-split-list` 상한 440px → 데스크톱 클래스에서 480–560 (리스트 폭 드래그 가능,
  `localStorage` 저장). Compact 행은 한 줄이라 넓을수록 subject+snippet이 더 보인다.
- **Reading pane: Off** 옵션(Gmail식): 리스트 전폭, Enter로 풀 리더, Esc로 복귀.
  Superhuman 사용자에게 익숙한 "한 화면 한 메일" 모드.
- **도킹 compose**: 우하단 560×520 카드, 최소화하면 하단 탭(최대 3개 초안). ⇧ 클릭
  또는 "Pop out"은 웹에선 새 브라우저 창이 아니라 확대 모드(가운데 큰 시트).
- 우클릭 컨텍스트 메뉴: 행에서 제공(액션 레지스트리), 단 텍스트 선택 중이거나 링크
  위에서는 브라우저 기본 메뉴 유지. ⇧+우클릭 = 항상 브라우저 메뉴.
- 단축키는 단일 키(Gmail 계열) + `mod+k`, `mod+enter`. 브라우저 예약
  (`⌘W ⌘T ⌘L ⌘R ⌘N`)은 웹에서 쓰지 않는다.

### 6.2 WINDOWS desktop (Tauri 셸)

현재 Windows = 웹 그대로 (`apps/desktop-win/README.md`). 같은 웹 코드를 쓰되
`isTauri()`(lib/native/shell.ts)일 때 **데스크톱 모드**를 켠다:

- 레이아웃: 웹 desktop/wide와 동일 3-pane, 기본 Compact, 최소 창 1024×640.
- **Outlook 키 레이어** (Windows에서만 추가, 단일 키는 그대로 유지):
  `Delete` = Delete(휴지통), `Ctrl+N` new, `Ctrl+R` reply, `Ctrl+Shift+R` reply all,
  `Ctrl+Shift+F` forward, `Ctrl+F`는 forward가 아니라 검색(Outlook과 다름 — Klorn
  사용자는 브라우저 습관이 더 강하다는 판단, §11 Q7), `Ctrl+E`/`F3`도 검색, `Ctrl+Enter` send,
  `Ctrl+Z` undo, `F5` sync, `Ctrl+Q` mark read, `Ctrl+U` mark unread, `Insert` star,
  `Ctrl+1..5`는 메인 내비(셸 세션과 합의 필요).
- **Pop-out compose = 진짜 OS 창** (Tauri `WebviewWindow`, `/compose?draft=<id>`
  라우트). 여러 개 가능, 창 위치 기억. 닫아도 초안 보존.
- **토스트 버튼**: PUSH 토스트에 `Done` · `Later` 두 버튼. 각 버튼은 자기만의
  `klorn://toast?action=done&id=…` 프로토콜 URI를 가진다(Windows 토스트 `<action
  activationType="protocol">`는 버튼마다 arguments를 따로 가질 수 있음 → README의
  "one URI" 제약은 토스트 본문 클릭에만 해당). Reply 버튼은 앱을 열어 리더+composer.
  인라인 텍스트 답장은 COM activator가 필요하므로 v1에서 제외.
- **작업 표시줄**: 오버레이 배지 = PUSH unread 수, Jump List = `New mail`, `Today`,
  `Mail`. 트레이 메뉴에 `New mail` 추가.
- 드래그 앤 드롭: 파일을 compose 창/리더 Reply로 드롭 → 첨부(웹 HTML5 DnD로 이미
  가능). 행을 사이드바 레인으로 드래그 → 재분류 (웹과 공용).
- 창 크롬: Mica/다크 배경은 `design-platform` 소관.

### 6.3 MAC desktop (SwiftUI 네이티브)

Mimestream/Apple Mail 관례를 따른다. 현행 `MainShell` 커스텀 2-column 구조
(`Shell/MainShell.swift:1-13`)는 유지하되 Mail 섹션 내부를 정리한다.

- **3-column**: 사이드바(셸) | 리스트 360–520 (드래그 가능) | 리더. 기본 Compact
  (36pt 한 줄), View ▸ Density로 Default(52pt) 전환.
- 기본 진입: 웹과 같은 MD-1 (현행 `.inbox` 시간순 기본을 레인 기본으로 바꿈; 시간순은
  `All` 세그먼트).
- **메뉴 바(앱 메뉴, NSMenu)** = 액션 레지스트리 전체:
  - File: New Message ⌘N, New Window ⌥⌘N, Open Message in New Window ⌘O, Close ⌘W
  - Edit: Undo ⌘Z (하나의 스택), Find… ⌘F, Find in Message ⌥⌘F
  - View: Density ▸, Reading Pane ▸ Right/Off, Show Silenced ⇧⌘S, Conversation View,
    Show Assistant ⌘J (현행)
  - Message: Reply ⌘R, Reply All ⇧⌘R, Forward ⇧⌘F, **Reply with AI ⌥⌘R** (현행 ⌘R에서
    이동), Done ⌃⌘A (Apple Mail의 Archive 관례; ⌘E는 macOS 표준 "Use Selection for
    Find"라 피함), Later… ⌘L, Delete ⌘⌫ (현행), Report Spam ⇧⌘J (현행), Block
    Sender…, Unsubscribe…, Mark Read/Unread ⇧⌘U, Star ⇧⌘L, Move to Lane ▸ ⌃1…⌃5
  - Go: Next Lane ⌘], Previous Lane ⌘[, PUSH…INFO ⌥⌘1…⌥⌘4, All ⌥⌘0, Later, Sent, Drafts
- 리스트 단일 키(포커스가 리스트일 때, 현행 `ListKeys.swift` 확장): `j k ↑ ↓ o Return
  Esc e r a f # ! h x u s z [ ] 1-5 / ?` — 웹과 **같은 표**.
- **다중 창**: compose는 창마다 하나의 초안 (현행은 단일 compose 창,
  `Mail/ComposeWindow.swift:5-34` → `WindowGroup(for: DraftID.self)`), 메일 더블클릭 =
  독립 리더 창.
- **컨텍스트 메뉴**: 리스트 행·리더 본문 링크·첨부·발신자 이름에 각각.
- **드래그 앤 드롭**: 행 → 사이드바 레인(재분류) / Later(리마인더) / 휴지통 아이콘;
  행 → Finder = `.eml` 파일 (API 필요); 첨부 → Finder/다른 앱 (파일 프로미스);
  파일 → compose 창/Reply = 첨부.
- **Quick Look**: 첨부 선택 후 Space. 리더의 첨부 칩에서도.
- **알림 액션** (`UNNotificationCategory "PUSH_MAIL"`): `Done`, `Later`, `Reply`
  (`UNTextInputNotificationAction` → 승인 필요한 답장 초안으로 저장, **바로 보내지 않음**
  — 결정론적 바닥과 agent 정책 유지. 사용자가 명시적으로 Send를 누른 텍스트이므로
  "Send" 버튼으로 만드는 것은 §11 Q5). MEETING 알림: `Open`, `Accept slot`(calendar
  세션과 합의).
- Dock 배지 = PUSH unread (현행 유지). 메뉴 바 엑스트라는 만들지 않는다(LOCKED 2026-10-15).
- Services / Share: 리더 텍스트 선택 → "Ask Klorn about selection"(chat 세션 소관),
  Share 메뉴는 v2.

---

## 7. 컴포넌트 스펙

### 7.1 Mail row

| Density | 높이 | 구성 (왼→오) |
|---|---|---|
| **Compact** (desktop 기본) | 36px / 36pt | ☐(hover) · unread dot · **Sender** (w 180, 600 if unread) · `[Acct]` 라벨 · LaneChip(혼합 뷰만) · **Subject** — snippet(ink-3) · 📎 · thread n · time (tabular) |
| **Default** | 52px | 1줄: unread · Sender · `[Acct]` · LaneChip · time / 2줄: Subject — why 또는 snippet |
| **Comfortable** (phone) | 현행 MB1 brief (avatar 34, 3줄) | 변경 없음, 단 `[Acct]` 라벨 규칙만 MD-4로 교체 |

- `[Acct]` = 계정 라벨 칩: 모노그램 1–2자 + 라벨(≤10자) neutral, `SourceBadge` 확장.
  계정 1개면 숨김.
- hover 액션(데스크톱, 오른쪽 오버레이, 시간 자리): **Done · Later · Lane ▾ · ⋯**
  (4개로 축소; Read 토글과 정리 항목은 ⋯ 안). 각 버튼 툴팁에 키 표시 `Done (E)`.
- 선택 상태: accent 3px 바 + 6% tint (현행 유지). 다중 선택 시 체크박스 고정.
- why 한 줄: Compact에선 행에 안 보이고 hover 툴팁 + 리더 Brief. Default/Comfortable은
  2–3줄째.
- 타이포: `text-[0.90625rem]` 등 하드코딩 제거 → `text-role-label`(sender),
  `text-role-body`(subject), `text-role-meta`(snippet/why/time).

### 7.2 Lane bar (리스트 헤더)

```
[● PUSH 2] [● MEETING 1] [● QUEUE 34] [● INFO 120] [All]   ⋯     [Search  /]  [✎ New]
```
- 세그먼트에 unread 수(굵게)와 total(작게). 0이면 흐리게 하지만 클릭 가능.
- `[` `]` 순환, 현재 레인이 비면 빈 상태에 "Next: MEETING · 1" 버튼 (MD-1).
- `⋯`: Show silenced, Conversation view, Density, Clean up… (INFO/SILENT), Recently
  cleaned, Subscriptions, Sync now. **Sync 버튼은 헤더에서 내린다.**
- 계정 facet은 사이드바 Accounts 그룹이 1차(데스크톱), 리스트 헤더 칩이 2차(phone/medium).

### 7.3 Reader

```
┌ ← Back to QUEUE   ↑ ↓   (3 of 34)                  Done  Later  ⋯ ┐
│ Subject (title 22)                                                 │
│ ◯ Sender name  <addr>  · to [Work]  · 09:41          [● QUEUE ▾]  │
│ ┌ Brief ───────────────────────────────────────────────────────┐  │
│ │ Summary: 2–3 lines                                            │  │
│ │ Why QUEUE: “…quoted line from the mail…”   [Not right? ▾]     │  │
│ │ Suggested: [Sounds good, Thursday works] [Can we do Fri?] [✎] │  │
│ └───────────────────────────────────────────────────────────────┘  │
│ Body (sandboxed iframe)                                            │
│ Attachments (Quick Look / Download)                                │
│ Thread (older messages collapsed)                                  │
│ [Reply] [Reply all] [Forward]   — inline composer opens here       │
└────────────────────────────────────────────────────────────────────┘
```
- 액션 위치 고정: 상단 바 오른쪽 `Done` `Later` `⋯`(Reply는 본문 아래 + 키 `r`).
- Brief는 접기 가능, 상태를 기억. 요약이 없으면 블록 자체를 생략(빈 박스 금지).
- Suggested reply 칩 클릭 → 인라인 composer에 그 초안을 채움(**자동 발송 없음**).
- "Not right? ▾" = 레인 재분류 + 피드백 (현행 lane menu + done-feedback 통합).
- wide(≥1600)에선 Brief가 본문 오른쪽 320 레일로.
- facts(needs reply, first contact, category, priority)는 Brief 아래 한 줄 메타.

### 7.4 Compose / Reply

- 필드: **From [Work ▾]** · To · Cc/Bcc(접힘) · Subject · Body · Attach · Send ▾
  (Send later는 v2) · Discard.
- From 기본값 (MD-5): reply = 원 메일 계정(API가 이미 그렇게 함), new = 현재 facet
  계정 → 마지막 사용 → primary. IMAP 계정이 "Actions limited"면 From 목록에서 비활성 +
  이유("This account can read only").
- 발송: `⌘/Ctrl+Enter`. 발송 후 **Undo send 토스트 10초** (MD-6). 토스트는 모든 플랫폼
  하단 중앙, 키 `z`/`⌘Z`.
- Reply with AI: composer 툴바의 `✦ Draft` 버튼 + 리더 Suggested 칩. 초안은 회색
  "Draft by Klorn — review before sending" 표시.
- 플랫폼: web = 인라인(답장) / 도킹 카드(새 메일), Windows = 인라인 / OS pop-out 창,
  Mac = 인라인 / 다중 NSWindow, phone = 시트(현행 PR4 유지).

### 7.5 Search

- 필드 placeholder: `Search mail — try from:anna has:attachment`
- 입력 시 드롭다운: 연산자 제안, 최근 검색, 연락처, 그리고 마지막 줄 `Ask Klorn: "…"`
  (chat으로 넘김, `design-chat`과 합의).
- 결과 위 칩 행: `[Account ▾] [Lane ▾] [Has attachment] [Unread] [Date ▾]` — 칩은
  쿼리 문자열과 양방향 동기화.
- 결과 행은 레인 칩을 항상 표시(혼합 뷰 규칙, 현행 `showsLaneChip`).
- 범위: Klorn이 보유한 미러. Gmail 계정은 "Search all of Gmail" 링크로 라이브 검색
  (v2, API 필요). 범위 밖임을 결과 하단에 정직하게 적는다.

### 7.6 Command palette (⌘K / Ctrl+K)

- 선택된 메일이 있으면 상단에 그 메일의 액션(Done, Later…, Move to lane…, Reply,
  Block sender…), 그 아래 Go to(lanes, places, accounts), 그 아래 Ask Klorn.
- 각 항목에 키 표시. 레지스트리에서 생성 (MD-8).

### 7.7 Undo

- 하나의 스택(최근 20개, 세션 한정). 토스트는 가장 최근 1개만 표시하고 `z`로 연속
  되돌리기. Unsubscribe·발송된 메일 등 되돌릴 수 없는 것은 토스트에 "Can't be undone"
  (LOCKED cleanup 규칙).
- 웹 현행 5갈래 우선순위 체인(`mail-v2.tsx:254-261`)을 `lib/undo-stack.ts`로 대체.

### 7.8 Empty / loading / error

- 레인 비움: "QUEUE is clear." + `Next: INFO · 12` 버튼 + 마지막 Done 시각. 축하
  일러스트 없음(차분한 톤).
- 계정 동기화 중: 리스트 상단 얇은 바 "Syncing iCloud… 240 of ~1,200" (실제 수치만).
- Needs reconnect: 해당 계정 행의 `[Acct]` 칩에 ⚠ + 리스트 상단 배너 1개(계정별 중복 금지).

---

## 8. AI touchpoints

| 위치 | 내용 | 규칙 |
|---|---|---|
| 행 (Default/Comfortable) | Why this lane 한 줄 (인용 우선, 없으면 "Klorn's call · …") | 현행 `pushWhy` 유지. Compact는 툴팁 |
| 리더 Brief | Summary · Why this lane(인용) · Suggested replies 3 | 모델명 금지, 측정 안 된 주장 금지(디자인 규칙). 없는 항목은 숨김 |
| Composer | ✦ Draft / Rewrite shorter / Translate to sender's language | 답장 언어 = 받은 메일 언어(vocabulary 규칙) |
| 레인 헤더 (INFO/SILENT) | "12 newsletters from 5 senders — Clean up…" | 정리 플랜 dry-run 결과 수치(현행 plans API) |
| 검색 | 마지막 줄 Ask Klorn | chat으로 핸드오프 |
| 알림 | 제목 = 발신자, 본문 = 제목 + why 한 줄 | 현행 N1 결정 유지 |

AI가 하지 않는 것: 자동 발송, 행마다 요약 반복, 레인 이름 바꾸기, 6번째 레인 제안.

---

## 9. 접근성 (WCAG 2.2 AA)

- 행 = 단일 인터랙티브 요소 + 형제 액션(현행 원칙 유지). Compact 36px 행은 포인터
  전용 밀도이며 `pointer: coarse`에선 자동으로 Default(≥44px)로 올린다.
- 모든 키 액션은 보이는 버튼·메뉴로도 도달 가능(키 전용 기능 없음). 단일 키 단축키는
  Settings에서 끌 수 있어야 함(WCAG 2.1.4 Character Key Shortcuts) — 현행
  `KEYBOARD_TRIAGE`를 사용자 토글로.
- 레인은 색 + 텍스트(PUSH 등) + 점. 계정은 색을 쓰지 않음(MD-4).
- 포커스: 리스트 ↔ 리더 ↔ composer pane 순환은 web/Windows `F6` / `Shift+F6`, Mac은
  Tab 루프(현행 `MailKeyZone`) + `⌥⌘←/→`. 포커스 링은 `.focus-ring` 토큰.
- auto-advance 시 스크린리더에 "Done. Next: {sender}, {subject}" live region.
- Reduce motion: 행 제거 애니메이션 없음, 즉시 다음 메일.
- 한국어: `word-break: keep-all` (현행), Pretendard.

---

## 10. 형제 세션과의 경계

- `design-shell`: 사이드바에 Lanes/Places/Accounts 그룹을 둘지, Mail 진입 시 사이드바가
  2단으로 바뀌는지. 이 문서는 Mail이 그 세 그룹을 **필요로 한다**는 것만 정한다.
  `Ctrl/⌘+1..5` 전역 내비와 Mail 레인 키(`[ ]`, `⌥⌘1…`) 충돌 없음을 확인 요청.
- `design-platform`: Windows 토스트 버튼·Jump List·pop-out 창, Mac 다중 창·알림
  카테고리의 셸 구현. 이 문서의 §6.2/6.3이 요구사항.
- `design-chat`: 검색의 Ask Klorn 핸드오프, 리더 선택 텍스트 → Ask, Suggested reply와
  chat 초안의 단일화.
- `design-calendar`: MEETING 레인 리더의 slot 카드, 알림 `Accept slot`.

---

## 11. Open questions (창업자 결정 필요)

1. **Q1 기본 진입 레인**: productization plan은 "QUEUE (default)" (LOCKED 성격). 이 문서는
   "가장 위의 비어 있지 않은 레인"(PUSH 먼저)을 제안. 바꿀까?
2. **Q2 Compact 기본값**: 데스크톱(Windows/Mac/웹 ≥1200) 기본을 한 줄 Compact로 할지,
   현행 3줄 brief를 유지하고 Compact를 옵션으로 둘지.
3. **Q3 계정 라벨 기본값**: Gmail 3개의 기본 라벨을 로컬파트(`k0820086`)로 할지, 첫
   실행 때 "Name your accounts" 한 번 묻게 할지.
4. **Q4 Mac 카테고리 축 제거**: 사이드바 카테고리(라벨 필터)를 검색 칩으로 내려도 되는지.
5. **Q5 알림에서 답장**: Mac 알림 텍스트 답장을 (a) 초안으로 저장만 / (b) 바로 발송
   (Undo send 10초 포함). 현행 agent 정책상 기본은 (a).
6. **Q6 Undo send 기본 시간**: 10초 제안 (Gmail 기본 5초).
7. **Q7 Windows 키 레이어**: `Ctrl+F` = 검색(브라우저 습관) vs Forward(Outlook 습관).
   제안은 검색.
8. **Q8 Reading pane Off 모드**를 웹/Windows에 둘지(Superhuman식 한 화면 한 메일).
9. **Q9 대화 묶기 기본 ON**: 현행은 메시지 단위 + "Threads" 필터.
10. **Q10 플래그 정리**: 창업자 계정에서 `MAIL_V2`, `KEYBOARD_TRIAGE`, `MAIL_CLEANUP_ENABLED`
    등이 실제 켜져 있는가? (render.yaml엔 없음 = 대시보드 값). 재설계는 v2 경로를 전제로 함.
11. **Q11 계정 색**: 디자인 규칙("레인 색과 accent 외 색 없음") 때문에 계정은 라벨만
    쓴다. Mimestream처럼 계정별 작은 색 스와치를 허용하는 예외를 둘지.
12. **Q12 AI 토글**: Brief의 Summary / Suggested replies를 각각 끌 수 있게(표면별 토글) —
    Settings → Assistant에 두 스위치를 추가해도 되는지.

---

## 12. Phased implementation plan

원칙: 새 동작은 OFF 기본 플래그 `MAIL_V3` (웹·Windows) / Mac은 다음 릴리스 빌드 플래그.
**한 파일은 한 phase 한 세션만** 만진다. 각 세션은 자기 열의 파일만 쓴다. 공용 허브
파일(`_v2/mail-v2.tsx`, `AppModel.swift`)은 각 phase의 "Hub owner"만 수정하고, 다른
세션은 새 파일 + props/extension으로 붙는다.

### Phase A — API & contract (먼저, 1 세션)

| 항목 | 파일 | 내용 |
|---|---|---|
| A1 From on compose | `api/src/routes/email-mutations.ts`, `packages/contract/src/email.ts` | `/compose` multipart에 `linkedInboxAccountId` (기존 `/send`의 resolve 규칙 재사용), 테스트 |
| A2 Account label | `api/prisma/schema.prisma`(+migration, expand-only), `api/src/routes/email.ts`(inboxes), `routes/settings*` | `LinkedInboxAccount.label String?`, primary용 `User.primaryInboxLabel String?`; `/api/email/inboxes`가 `label` 반환; PATCH 라우트 |
| A3 Undo send | 새 `api/src/mail/send-queue.ts`, `routes/email-mutations.ts`, `routes/email-replies.ts` | `sendDelaySeconds`(0–30) 보류 큐 + `POST /api/email/outbox/:id/cancel`. 영수증은 실제 발송 시. 서버 재시작 시 보류분 즉시 처리 정책 문서화 |
| A4 Search operators | `api/src/routes/email.ts`, `api/src/mail/mail-local-search.ts`(재사용, `account:` `has:attachment` `lane:` 추가) | `?q=` 파라미터(기존 `search=` 유지) |
| A5 Conversation list | `api/src/routes/email-lanes.ts` 또는 새 `routes/email-conversations.ts` | 스레드 단위 페이지, 스레드 레인 = 최고 레인, 카운트 |
| A6 Notification actions | 새 `api/src/routes/notification-actions.ts` | 알림 id + 단기 토큰으로 Done/Later (Mac/Windows 공용), 소유권 404 가드 |
| A7 Export .eml | 새 `api/src/routes/email-export.ts` | Mac 드래그→Finder용 raw RFC822 (Gmail `format=raw`, IMAP fetch) |
| A8 Suggested replies | `api/src/routes/email-replies.ts` | 짧은 답 3개 (기존 draft 생성 재사용), 캐시 |

**A3 restart policy (as implemented, `api/src/mail/send-queue.ts`).** Held items are
flushed immediately on boot, whatever `MAIL_V3` says at that moment: a `HeldSend` still
`HELD` is sent at once, and a held chat `send_email` (ActionOutbox, never attempted,
`nextAttemptAt` ahead) is made due now. The undo window is lost across a restart; the
mail never is. A row cut off mid-send (`SENDING` for more than 5 minutes at boot) is
marked `FAILED` / `OUTCOME_UNKNOWN` and is never resent, because the provider may already
have accepted it. The ActionReceipt is written at the actual send (mail routes) or minted
at approve and verified at execution (chat): a cancelled mail-route send leaves no
receipt; a cancelled chat send keeps its approve-time receipt on an action marked REJECTED.

### Phase W — Web (+ Windows 공용 웹 코드). A 이후 병렬 4 세션

| 세션 | 소유 파일 (이 세션만 수정) | 내용 |
|---|---|---|
| W1 Row & density | `components/ui/mail-row.tsx`, `components/ui/source-badge.tsx` → 새 `components/ui/account-chip.tsx`, `app/email/_v2/mail-list.tsx`, 새 `lib/mail-density.ts` | Compact/Default/Comfortable, `[Acct]` 칩, hover 4버튼, 타입 롤 정리 |
| W2 List shell & lanes (**Hub owner**) | `app/email/_v2/mail-v2.tsx`, `mail-header.tsx`, `lane-chips.tsx`, `model.ts`, `use-view-state.ts`, `app/email/layout.tsx`, `globals.css`의 `.mail-split-*` | MD-1 진입, `[ ]`, Next-lane 빈 상태, 리스트 폭 드래그, Reading pane Off, Places, Sync 버튼 이동 |
| W3 Reader & Brief | `app/email/[id]/_v2/reader-v2.tsx`, `reader-header.tsx`, `reader-actions.tsx`, `reader-why.tsx`, 새 `reader-brief.tsx`, `use-reader-triage.ts` | Brief 블록, 액션 위치 고정, auto-advance(MD-3) |
| W4 Compose | `components/compose-modal.tsx` → 새 `components/compose/*` (dock, from-picker, undo-send-toast), `app/email/[id]/_v2/reply-composer.tsx`, `app/email/[id]/reply-draft-send.ts` | From 피커, Undo send, 도킹·최소화, Suggested 칩 → composer |
| W5 Keys, palette, undo (W1–W4 뒤) | `lib/hotkeys.ts`, `lib/use-hotkeys.ts`, `app/email/use-list-triage.ts`, `components/command-palette.tsx`, `components/shortcut-sheet.tsx`, 새 `lib/mail-actions-registry.ts`, 새 `lib/undo-stack.ts` | 단일 레지스트리, 새 키(`a f # ! h u s [ ]`), Windows 키 레이어(isTauri), 팔레트 |
| W6 Context menu & DnD (W5 뒤) | 새 `app/email/_v2/row-context-menu.tsx`, 새 `app/email/_v2/use-row-drag.ts` | 우클릭 메뉴(레지스트리), 행→레인 드래그 |
| W7 Search (A4 뒤, W2와 다른 파일) | 새 `app/email/_v2/search-bar.tsx`, 새 `app/email/_v2/search-model.ts` | 연산자 제안, 칩 양방향, Ask Klorn 핸드오프. W2가 헤더에 슬롯만 연다 |

### Phase WIN — Windows 셸 (W와 병렬 가능, 파일 겹침 없음)

| 세션 | 소유 파일 | 내용 |
|---|---|---|
| WIN1 Toast actions | `apps/desktop-win/src-tauri/src/banner.rs`, `toast_link.rs`, `packages/web/src/lib/native/tauri-notify.ts` | Done/Later 버튼(버튼별 protocol URI) → A6 |
| WIN2 Pop-out compose & jump list | `apps/desktop-win/src-tauri/src/main.rs`, `tray.rs`, 새 `src/compose_window.rs`, `tauri.conf.json`, `packages/web/src/app/compose/page.tsx`(새 라우트) | 다중 compose 창, Jump List, 트레이 New mail, 작업 표시줄 배지 |

### Phase M — Mac (A 이후, W와 병렬)

| 세션 | 소유 파일 | 내용 |
|---|---|---|
| M1 Row density & account chip | `Mail/WindowMailRow.swift`, `Mail/MailListMetrics.swift`, `Mail/WindowLaneChip.swift`, `Theme.swift`(추가만) | Compact/Default, `[Acct]` 라벨 |
| M2 List shell (**Hub owner** for `AppModel.swift`) | `Mail/MailSection.swift`, `Mail/FullList.swift`, `Shell/ListMode.swift`, `Mail/MailboxList.swift`, `AppModel.swift` | MD-1 기본 레인, 스위처→facet, 카테고리 축 제거, 리스트 폭, Next-lane 빈 상태 |
| M3 Reader & Brief | `Mail/ReadingPane.swift`, `Mail/ReaderActionBar.swift`, `Mail/ReadingPaneMetrics.swift`, 새 `Mail/ReaderBrief.swift` | Brief, auto-advance, Quick Look |
| M4 Compose windows | `Mail/Compose.swift`, `Mail/ComposeWindow.swift`, 새 `Mail/FromPicker.swift`, `KlornApp.swift`(WindowGroup) | 다중 창, From, Undo send |
| M5 Keys & menus (M1–M4 뒤) | `ListKeys.swift`, `AppCommands.swift` | §6.3 키맵/메뉴, 웹과 같은 표 |
| M6 Notifications & DnD | `Notifications.swift`, 새 `Mail/MailDrag.swift` | 알림 카테고리/액션(A6), 드래그(레인, Finder .eml A7, 첨부) |

각 Mac 세션은 `swift run KlornMac --self-check`에 자기 규칙 테스트를 추가한다
(`SelfCheck*.swift` 새 파일, 기존 파일 수정 금지 → 충돌 방지).

### 순서

```
A (API) ──┬─ W1 ─┐
          ├─ W2 ─┼─ W5 ─ W6
          ├─ W3 ─┤
          ├─ W4 ─┘
          ├─ W7 (A4 뒤)
          ├─ WIN1, WIN2
          └─ M1 ─┐
             M2 ─┼─ M5
             M3 ─┤
             M4 ─┘   M6 (A6, A7 뒤)
```

### 검증

- 웹: CLAUDE.md gate + `web-design-tokens-v2`, `web-lane-chip-contrast`,
  `check-design-tokens.mjs` (새 하드코딩 금지), `web-mail-v2-model.test.ts` 확장.
- Mac: `--self-check`. Windows: `cargo check` + 토스트 수동 확인.
- 창업자 계정 5개(3 Gmail + Naver + iCloud)로 J1–J5 시나리오 스크립트를 각 phase 끝에.
