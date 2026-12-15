# Calendar 재설계 스펙 (2026-12)

Status: **RESEARCH + SPEC (draft, 미승인)**. 제품 코드 변경 없음. 작성: design-calendar 세션, 2026-12-14.
기준: `main` @ `a6857cd`. UI 라벨은 영어(실제 화면 문구), 설명은 한국어.

관련 문서: `docs/product-vocabulary.md`, `docs/design/design-language-v2.md`,
`docs/design/productization-plan.md`, `docs/design/team-mode-v3.md`.
형제 스펙(같은 폴더): `chat.md`, `mail.md`, `shell.md`, `platform.md` — 접점은 §9에 명시.

---

## 0. 한 줄 요약

지금의 Klorn Calendar는 **"월 그리드 + 이벤트 상세 페이지"** 뿐이라, 창업자가 매일 하는 네 가지 일
(오늘/이번 주 보기, 메일에서 일정 잡기, 여러 사람·시간대에서 시간 찾기, 회의 들어가기) 중
어느 것도 한 화면에서 끝나지 않는다. 재설계는 **주간 타임 그리드를 기본 화면**으로 바꾸고,
**메일 → 일정 확정**을 메일 리더 안의 Scheduling 패널로 끌어오고, 흩어진 3개의 일정 생성 UI를
**하나의 Event composer**로 합치며, 데스크톱에서는 **트레이/메뉴바·알림의 Join**으로
"다음 회의"까지의 거리를 0 클릭에 가깝게 만든다.

---

## 0.1 핵심 결정 10 (승인 요청)

1. **기본 화면 = 주간 타임 그리드**(웹 데스크톱·Windows·Mac). 월은 계획용 보조, 폰은 Day agenda 유지. Mac Year 보기 삭제.
2. **이벤트 렌더 규칙 하나**(3px 소스 색 바 + SourceBadge + ⚠ 충돌 + 점선 Draft + Join 칩)를 Today와 Calendar가 공유.
3. **생성 UI 3종 → `EventComposer` 하나**: Save to(계정 캘린더), Time zone, Guests, `Send invitations`(기본 OFF) 포함.
4. **자연어 입력 바**(타이핑 + 마이크) — 기존 `/api/calendar/parse-event` 재사용, 단독 Voice 버튼 제거.
5. **메일 리더 Scheduling 패널**: MEETING 메일의 제안 시간을 내 캘린더와 자동 대조 → `Use this time` → 2클릭 확정.
6. **Find a time**: 사람·기간·시간대 → 공통 빈 시간(각자 현지 시각) → `Draft event` / `Copy times` / `Insert in reply`. 공개 booking link는 비목표.
7. **설정성 UI 퇴출**: Linked calendars 블록·수동 Sync 버튼을 화면에서 빼고 레일의 상태 줄 + Settings로.
8. **Google 관례 단축키**(t, j/k, d/w/m/a, c, f, ?) 캘린더 스코프 + 전역 Join next(⌘/Ctrl+Shift+J, 옵트인).
9. **데스크톱 "Up next"**: Windows 트레이 메뉴·툴팁 + 1분 전 Join 토스트; Mac 1분 전 Join 배너 + Dock 메뉴, 메뉴바는 옵트인(창업자 재결정 Q1).
10. **AI는 초안까지, 저장·초대·발송은 사용자**: 외부 참석자 회의 자동 이동 없음, 작업 자동 배치 없음; Phase 0 API 선행 후 웹/Win/Mac 병렬 6개 세션.

---

## 1. 경쟁 제품 분석

> 상세 원문(모든 주장에 URL)은 §1.9 "출처"와 `docs/design/redesign-2026-12/calendar-research.md`에 있다.

### 1.1 한눈 비교

| 제품 | 기본 레이아웃 | 자연어 생성 | 메일 → 일정 | 가용 시간 공유 | 시간대 | 데스크톱 "다음 회의" |
|---|---|---|---|---|---|---|
| **Notion Calendar** | Day/Week/멀티데이, 사이드 패널 | 문서상 파서 없음 | Notion Mail `/schedule` — **2026-09-22 Notion Mail 종료로 소멸**, 이제 에이전트 경유 | `S` → 그리드에서 슬롯 칠하기 → 링크(남은 슬롯 있는 동안 유효) | 이름 붙인 여러 시간대 열(기본 4), `Z` 여행 전환 | 메뉴바/트레이 캘린더 + 카운트다운 + Join, 전역 단축키(재지정 가능) |
| **Fantastical** (Mac/Win) | Day/Week/Month/Year + 리스트 사이드바 | **최강 파서**: `Haircut tomorrow at Quick Cuts 10am alert 30 minutes`, `/work`로 캘린더 지정, 따옴표로 파싱 방지 | 메일 포워딩으로 이벤트 생성 | Openings 예약 링크(바쁜 시간만 업로드) | Day/Week에 추가 타임라인 최대 6 | 메뉴바에 다음 이벤트·남은 시간, 다음 콜 아이콘 |
| **Google Calendar web** | Day/Week/Month/Year/Schedule/커스텀 | 그리드엔 없음(Gemini는 Workspace·영어 한정) | Gmail More › Create event(수신자 = 게스트); **Offer times to meet**: 상대가 고른 뒤에야 이벤트 생성, 상대 시간대로 표시 | Find a time(최대 50명), appointment schedules | 2·3차 시간대 열, 이벤트별 시작/끝 시간대, 여행 감지 | 네이티브 앱 없음 |
| **New Outlook** | Day/Work week/Week/Month, 리스트 없음 | 없음(Copilot 유료) | **Reply with meeting**: To=필수, Cc=선택 참석자; Schedule with Copilot | Scheduling Assistant(참석자별 free/busy 행), Bookings with me | 최대 20개 시간대 | 트레이 미니 캘린더 없음, Reminders 창에서 Join |
| **Apple Calendar** | Day/Week/Month/Year | Quick Event(`Soccer Game on Saturday from 11am-1pm`); macOS 27 "Describe Event"(3P 출처) | Siri Found in Apps 제안 | 없음 | 기본 OFF, 이벤트별·Floating, 보조 열 없음 | 메뉴바 없음, 알림 Options › Join |
| **Vimcal** | 그리드 + Slots 패널 + Meet With 오버레이(⌘J) | ⌘K 커맨드 메뉴 | **Free Time Finder**: 메일 텍스트/스크린샷 붙여넣기 → 제안 시간 중 내 빈 시간 하이라이트 | **Slots(A)**: 드래그한 시간을 **상대 시간대 텍스트**로 복사, Holds(예약되면 자동 해제되는 임시 블록) | Time Travel(Z) 최대 5열 | Mac/Win 메뉴바, **⌘/Ctrl+Shift+J 어디서나 Join** |
| **Amie** | 캘린더 + 할 일, 이제 "AI note taker" 중심 | 채팅이 여러 이벤트 일괄 초안, 후속 메시지로 초안 수정 | — | 일회용 링크(1회 예약 후 만료), 공동 호스트 | 예약자 현지 표시만 문서화 | 메뉴바 오늘·내일 + Join, ⌘⇧J |
| **Motion** | 작업 자동 배치 캘린더 | ⌥Space 작업 생성 | Gmail 확장 문서 없음 | 드래그 슬롯 → 링크 또는 **시간 목록 메시지 생성** | 기본 + 보조 1 | Mac 메뉴바/Win 트레이 다음 이벤트 + Join |
| **Reclaim 2.0** | 구글/아웃룩 위 에이전트 | — | Gmail add-on이 링크·시간 삽입 | 링크 우선순위 P1–P4가 "빈 시간" 범위 결정 | 여행 시 2개 시간대 | 데스크톱 앱 없음. **Preview Mode**(Apply 전엔 캘린더 미변경), **외부 참석자 회의는 자동 이동 안 함** |
| **Calendly** | 캘린더 뷰 없음 | Ask Callie | Gmail 확장: Offer time slots(표시 시간대 지정 → 복사), 일회용 링크, 투표(40슬롯·40명) | 라운드로빈 2모드 | 초대자 자동 감지 | 브라우저 확장만 |

### 1.2 Klorn이 가져올 패턴 (채택 근거)

1. **메일 속 제안 시간 × 내 캘린더 오버레이** (Vimcal Free Time Finder) → §6 SchedulingPanel. Klorn은 이미 메일을 읽고 MEETING 레인으로 분류하므로 "붙여넣기"조차 필요 없다 — 경쟁 우위.
2. **초안 → 승인 후 커밋** (Reclaim Preview Mode, Amie 초안 편집, Outlook Copilot) → Klorn의 Approvals/Draft 원칙과 동일. 그리드 위 점선 Draft 블록.
3. **상대 시간대 텍스트로 시간 제안** (Vimcal Slots, Calendly Offer time slots, Motion generate message, Google Offer times) → Find a time의 `Copy times` / `Insert in reply`.
4. **Reply with meeting: To=필수, Cc=선택** (Outlook) → composer Guests 기본값.
5. **단일 문자 키맵 + `?` 오버레이** (Google: `t`, `n/j`, `p/k`, `1-6`/`d w m x a y`, `c`, `g`, `/`, `?`) → §7.
6. **전역 "다음 회의 Join" 단축키 ⌘/Ctrl+Shift+J + 메뉴바/트레이 카운트다운** (Vimcal, Amie, Notion, Fantastical, Motion) → §5.2/5.3.
7. **시작 직전에만 보이는 Join** (Fantastical) — 리스트·그리드·알림 공통.
8. **파서 토큰 가시화 + 모호성 질문** (Fantastical) → NL bar 미리보기, 기존 오전/오후 질문 유지.
9. **외부 참석자 회의는 자동 이동 금지, 제안만** (Reclaim) → AI 접점 안전 규칙.
10. **여러 시간대 열 + 여행 전환 `z`** (Notion, Vimcal, Google) → 레일 Time zones.

가져오지 않을 것: Motion/Reclaim식 작업 자동 배치(Klorn의 정체성 밖), Notion식 공개 예약 링크(이번 단계 비목표, §10), Amie식 녹음 오버레이.

### 1.9 출처 (대표; 전체 135개 URL은 `calendar-research.md`)

- Notion Calendar: https://www.notion.com/help/notion-calendar-keyboard-shortcuts · https://www.notion.com/help/guides/getting-started-with-notion-calendar · https://www.notion.com/help/guides/manage-your-inbox-and-calendar-with-custom-agents
- Fantastical: https://flexibits.com/fantastical-windows/help/adding-events-and-tasks · https://flexibits.com/fantastical/help/settings · https://flexibits.com/fantastical/help/conference-call-support · https://flexibits.com/fantastical-windows/help/keyboard-shortcuts
- Google: https://support.google.com/calendar/answer/13469141 (Gmail → event) · https://support.google.com/mail/answer/16865706?hl=en (Offer times) · https://support.google.com/calendar/answer/6294878?hl=en (Find a time)
- Outlook: https://support.microsoft.com/en-us/outlook/training/schedule-with-outlook-on-the-web · https://learn.microsoft.com/en-us/microsoft-365/bookings/bookings-in-outlook · https://support.microsoft.com/outlook/getstarted/manage-time-zone-settings-in-outlook
- Apple: https://support.apple.com/guide/calendar/icalwr13-events · https://support.apple.com/guide/calendar/icl4307cb2b5 · https://sixcolors.com/post/2026/11/describe-an-event-in-calendar-with-apple-intelligence/ (3P)
- Vimcal: https://docs.vimcal.com/most-popular-features/free-time-finder · https://www.vimcal.com/features/join-next-meeting
- Amie: https://amie.so/changelog · https://amie.so/documentation/scheduling-links
- Motion: https://help.usemotion.com/product-and-feature-guides/booking/generate-message-explained · https://www.usemotion.com/blog/mac-menu-bar
- Reclaim: https://help.reclaim.ai/en/articles/15280604-reclaim-2-0-faq · https://help.reclaim.ai/en/articles/12304566-share-your-meeting-availability-with-scheduling-links · https://help.reclaim.ai/en/articles/12304529-auto-schedule-breaks-travel-time-with-buffers
- Calendly / alternatives: https://calendly.com/help/how-to-offer-time-slots-in-an-email · https://calendly.com/help/how-to-use-the-calendly-extension-for-gmail · https://cal.com/help/event-types/round-robin

주의: 벤더 문서 공백("not documented")은 기능 부재를 뜻하지 않는다. Google의 `k`(이전) 키, Notion의 ⌘K 의미는 문서끼리 불일치 — 원문 참조.

---

## 2. 현재 Klorn Calendar 감사 (코드 기준)

### 2.1 웹 `/calendar` (Windows 앱도 동일 — Tauri 셸이 같은 웹앱을 띄움)

| # | 발견 | 근거 (file:line) | 영향 |
|---|---|---|---|
| A1 | **보기 = 월 그리드 하나뿐.** 주/일/타임 그리드가 없다. 데스크톱에서 "오늘 몇 시에 뭐가 있지"를 보려면 셀 안 20px 칩을 읽어야 한다. | `packages/web/src/app/calendar/page.tsx:490-517` (MonthGrid / CompactMonth만 렌더) | 핵심 잡(오늘/이번 주) 실패 |
| A2 | 셀의 날짜 숫자를 누르면 "그 날의 **첫 이벤트** 상세"로 이동 — 날짜 보기가 없어서 쓰는 대용품. "+N more"도 숨겨진 첫 이벤트로 감. | `page.tsx:642-663`, `page.tsx:693-699` | 하루 전체를 못 봄 |
| A3 | 이벤트 칩 색이 **모두 accent 한 색**. 서버는 `color`, `sourceLabel`을 주는데 월 그리드가 안 씀. 반면 Today의 캘린더 컬럼은 `eventBarColor` + source 라벨 + 겹침 표시를 한다 → 같은 데이터가 화면마다 다르게 보임. | `page.tsx:728-731` vs `packages/web/src/app/today/calendar-column.tsx:49-58,115-117` | 다중 계정 구분 불가 |
| A4 | 충돌(겹침) 표시가 Calendar 화면엔 없음 (Today에만 `findConflicts`). | `today/calendar-column.tsx:49` | |
| A5 | 페이지 최상단에 **Linked calendars 관리 블록**(연결/해제 버튼)이 상주 — 설정 콘텐츠가 매일 보는 화면의 첫 자리를 차지. | `page.tsx:411-415`, `components/linked-calendars.tsx:102-155` | 시선 낭비 |
| A6 | 헤더에 New event + Voice + **수동 Sync** 버튼. 동기화가 사용자 일이 되어 있음. | `page.tsx:359-408`, `page.tsx:158-201` | |
| A7 | **일정 생성 UI가 3개**: ① New event 모달(제목/날짜/시작/끝/장소만, 참석자·계정·시간대 없음) ② 채팅의 `EventDraftCard`(참석자 있음) ③ 메일 Smart action의 `SmartEventCard`(인용·오전/오후 질문·기간·리마인더·중복 감지·시간대). 같은 일을 세 가지 폼으로. | `components/new-event-modal.tsx:199-327`, `components/event-draft-card.tsx:14-21`, `components/smart-actions/smart-event-card.tsx:104-238` | 학습 비용, 기능 편차 |
| A8 | 어느 생성 경로도 **"어느 계정/캘린더에 저장할지"를 고를 수 없음** — 서버 `POST /api/calendar`는 primary Google에만 씀. 연결 캘린더는 read-only 미러. | `packages/api/src/routes/calendar.ts:262-275`, `month-utils.ts:17-21` (`readOnly`, `sourceLabel`) | 다중 계정 사용자의 실제 요구와 어긋남 |
| A9 | `EventDraftCard`의 시간 포맷이 **브라우저 기본 시간대**(`Intl.DateTimeFormat(undefined, …)`, timeZone 미지정). Calendar 페이지는 `useDisplayTimeZone()`을 쓰므로 같은 이벤트가 채팅과 캘린더에서 다른 시각으로 보일 수 있음. | `event-draft-card.tsx:23-39` vs `page.tsx:74` | 신뢰 손상 (버그성) |
| A10 | 이벤트 상세는 **풀 페이지 라우트**(`/calendar/[id]`). 삭제와 Join, Prep(관련 메일/할 일/약속)은 있으나 **편집 UI 없음** — API에는 `PATCH /:id`가 있음. | `app/calendar/[id]/calendar-event-page.tsx:205-220,237-396,412-521`; `routes/calendar.ts:311` | 수정하려면 Google로 가야 함 |
| A11 | 메일 → 일정: MEETING 레인 메일이라도 **자동으로 아무것도 안 뜬다**. 리더의 Smart actions 행에서 "Add to calendar"를 눌러야 파싱 시작. 제안된 시간들을 내 캘린더와 대조하는 화면 없음 (vocabulary는 MEETING = "proposed slot, conflicts, slots verified free for both sides"라고 약속). | `components/smart-actions/smart-actions-row.tsx:22-58`, `app/email/[id]/email-detail-page.tsx:1048,1266`; `docs/product-vocabulary.md` "The lanes" | 약속 대비 기능 공백 |
| A12 | 팀 가용 시간("When is everyone free?")은 Today 블록에만 있고 **결과에서 일정을 만들 수 없음**(의도적으로 "creates no event"). 시간대별 참가자 표시 없음. | `app/today/free-time.tsx:1-9` | 찾고 나서 다시 채팅으로 가야 함 |
| A13 | 단축키: 전역 `g c`(go.calendar)만. 캘린더 내부 키(오늘/이전/다음/보기 전환/생성) 없음. | `components/keyboard-shortcuts.tsx:22-54` | 파워 유저 불편 |
| A14 | 자연어 생성은 **Voice 버튼 → `/api/calendar/parse-event`** 경로에만 존재. 타이핑 NL 입력 없음 (API는 이미 텍스트 500자 파싱 가능). | `page.tsx:93-110`, `routes/calendar.ts:231-260` | 이미 있는 능력이 숨어 있음 |
| A15 | 폰(<600px): Day agenda + 이벤트 시트는 잘 되어 있음 — 유지 대상. | `app/calendar/phone-agenda.tsx:73-311` | 살릴 것 |

### 2.2 Mac (`apps/desktop-mac/Sources/KlornMac`)

| # | 발견 | 근거 | 영향 |
|---|---|---|---|
| M1 | 보기 = Day / Week / Month / **Year** 세그먼트. 그러나 Day는 **리스트**, Week는 **7열 칩 스택** — 시간축 그리드가 없다. Year는 미니 월 12개. | `Calendar/CalendarScreen.swift:18-19,105-116,180-205,207-222,358` | "몇 시가 비었나"를 못 봄 |
| M2 | 이벤트 편집기 = 제목/시작/끝 정도의 sheet (86줄). 참석자·캘린더 선택·시간대 없음. | `CalendarEditor.swift:9-86` | |
| M3 | 회의 10분 전 배너 + **Join 액션**(https만 허용하는 안전 게이트) 이미 있음 — 좋은 기반. 리드 타임 고정 10분. | `MeetingSupport.swift:6-40`, `BannerActions.swift:7-50`, `AppModel.swift:2786` | 유지·확장 |
| M4 | 전역 핫키 ⌥⌘K = 메인 창 띄우기만. 빠른 일정 생성/다음 회의 Join 없음. | `HotKey.swift:1-25` | |
| M5 | **메뉴바 아이템 없음** — 2026-10-15 LOCKED 결정으로 status item 제거(FD-5 개정). | `docs/design/productization-plan.md` §4 | 다음 회의 한눈 보기 불가 (§12 Q1) |
| M6 | Device calendar(EventKit) 옵트인 읽기 경로 존재 — iCloud/로컬 캘린더를 합쳐 볼 수 있는 기반. | `DeviceCalendarBridge.swift`, `DeviceCalendarOptIn.swift` | 살릴 것 |

### 2.3 Windows (`apps/desktop-win`, Tauri)

| # | 발견 | 근거 |
|---|---|---|
| W1 | 셸은 의도적으로 얇다: single-instance, opener, `show_banner`(PUSH/회의 임박 토스트), close-to-tray(트레이 메뉴 = Open/Quit 뿐), autostart. | `apps/desktop-win/README.md`, `src-tauri/src/main.rs:14-35`, `src-tauri/src/tray.rs`, `src-tauri/src/banner.rs` |
| W2 | 회의 토스트에 Join 버튼이 있는지 불명확 — 웹 `tauri-notify.ts` 경유 `alert:"meeting"` 프레임. 트레이에 "다음 회의"가 없음. 전역 핫키 없음. | 같은 곳 |
| W3 | 화면은 웹과 100% 동일 → 데스크톱 전용 밀도/키보드 동작 없음. | |

### 2.4 감사 결론

1. **시간 그리드 부재**가 가장 큰 불편이다 (웹·Mac 공통).
2. **같은 이벤트, 다른 모습**: 색/소스/충돌/시간대가 화면마다 다름 (A3, A4, A9).
3. **생성 UI 3종 + 계정 선택 불가**(A7, A8).
4. **MEETING 레인의 약속(교차 확인)이 UI에 없다**(A11).
5. 데스크톱의 "다음 회의" 동선이 배너 한 장뿐(M3, M5, W2).

---

## 3. 사용자 잡 (Jobs to be done)

| Job | 성공 기준 (측정 가능) | 오늘 몇 단계 | 목표 |
|---|---|---|---|
| J1 **오늘/이번 주 보기** | 앱을 열고 1초 안에 "지금·다음·빈 시간"이 보인다 | 월 그리드 해독 | 기본 화면 = 이번 주 타임 그리드 + Now 라인 |
| J2 **메일에서 일정 잡기** | MEETING 메일을 열면 제안 시간이 내 캘린더와 대조되어 있고, 1클릭으로 초안 → 1클릭 저장 | 리더 → Add to calendar → 폼 → Save (4+) | 리더 Scheduling 패널: 슬롯 선택 → Save (2) |
| J3 **여러 사람·시간대에서 시간 찾기** | 참석자 + 기간 입력 → 공통 빈 시간이 각자의 현지 시각과 함께 나옴 → 이벤트 초안 또는 "시간 제안 답장" | Today 블록에서 보기만 | Find a time 패널 → Draft / Copy times |
| J4 **회의 들어가기** | 회의 1분 전 어디에 있든 Join 1클릭 | 배너(Mac) / 앱 열고 상세 → Join | 알림 Join + 트레이/메뉴바 Join + 그리드의 Join 칩 + 단축키 |

비목표(이번 재설계): 공개 예약 페이지(Calendly식 booking link), 작업 자동 배치(Motion식), 반복 이벤트 편집기 전체, 회의실 예약.

---

## 4. 정보 구조 (IA)

```
Calendar  (nav 3번째, g c)
├─ Main area ── view: Day · Week (기본) · Month · Agenda   [d / w / m / a]
│    └─ Event peek (오른쪽 패널, 라우트 /calendar/[id] 유지 = 딥링크·폰)
├─ Left rail
│    ├─ Mini month (주 범위 하이라이트)
│    ├─ Calendars  — 계정별 그룹, 체크박스 = 표시 토글, 색 = 소스 색 (관리 링크 → Settings › Accounts & sources)
│    └─ Time zones — 표시 시간대 + 보조 시간대(선택)
├─ Command bar ("New event…" 자연어 입력, c / ⌘K "New event")
├─ Find a time (패널, f) — people · duration · range → slots → Draft / Copy times
└─ Event composer (단일 컴포넌트; inline card · popover · sheet 3가지 프레젠테이션)

Mail reader (MEETING 레인 & 일정 언급 메일)
└─ Scheduling panel — 메일이 제안한 시간 × 내 캘린더 대조 → Pick slot → Event composer
                    — "Propose times" → Find a time 결과를 답장 초안에 삽입 (전송은 Approvals)

Today
└─ Calendar column — Calendar와 같은 EventRow/색/충돌 규칙 (컴포넌트 공유)

Desktop surfaces
├─ Windows: tray menu "Up next" + Join, toast Join, global hotkey
└─ Mac: banner Join (기존), Dock 메뉴 "Up next", 선택적 menu bar extra (창업자 결정 필요, §12 Q1)
```

**어휘 규칙** (`product-vocabulary.md` 준수): "inbox"는 계정이므로 캘린더 목록 그룹 제목은
계정 이메일 + SourceBadge. 레인은 분류일 뿐이므로 Scheduling 패널은 "MEETING 레인이라서 자동 확정" 같은
문구를 쓰지 않는다 — 항상 사용자 Save. 초대 발송은 Save의 결과로만(팀 모드 P2 규칙 유지).

신규 용어 후보(vocabulary에 행 추가 필요): **Find a time**, **Scheduling panel**(사용자 노출 라벨은 "Schedule"), **Up next**.

---

## 5. 레이아웃 — 플랫폼별

디바이스 클래스는 `design-language-v2.md` §Device classes를 따른다.

### 5.1 WEB (반응형)

#### desktop / wide (≥1200) — 기본 Week

```
┌ Sidebar 240 ┬─────────────────────────────────────────────────────────────────────────────┐
│ Today       │ Calendar      ‹  Dec 14 – 20, 2026  ›  Today   [Day|Week|Month|Agenda]  🔍 Find a time  [+ New event] │
│ Mail        ├──────────────┬──────────────────────────────────────────────────────────────┤
│ Calendar ●  │  December    │        Mon 14   Tue 15   Wed 16   Thu 17   Fri 18  Sat  Sun   │
│ Assistant   │ S M T W T F S│ all-day ▌Offsite ──────────────────▌                          │
│             │ ...mini...   │  KST  PST                                                     │
│             │              │  09   16  ▌Standup   ▌                ▌Standup                │
│             │ CALENDARS    │  10   17  ▌G 1:1 Mina ▌Investor call ⚠ overlap                │
│             │ ☑ ▌me@gmail  │ ─11───18──●──── now ─────────────────────────────────────────  │
│             │ ☑ ▌work@acme │  12   19       ▌Lunch                                          │
│             │ ☐ ▌iCloud    │  13   20  ┄┄ Draft: Call w/ Lee (from mail) ┄┄ [Save]         │
│             │ Manage…      │  14   21                                                       │
│             │ TIME ZONES   │                                                                │
│             │ KST (display)│                                                                │
│             │ + PST        │                                                                │
└─────────────┴──────────────┴──────────────────────────────────────────────────────────────┘
                                      Event peek (클릭 시 오른쪽 360px 패널로 슬라이드, ≥1600에서는 상시 3열)
```

- **타임 그리드**: 30분 행 48px(데스크톱), 근무 시간(설정, 기본 08–19)으로 스크롤 고정, Now 라인(accent 1px + 점).
- 이벤트 블록: 왼쪽 **3px 소스 색 바** + 제목 + 시간(블록 높이가 허락하면) + SourceBadge 글리프. 배경은 소스 색 8% 워시 — 단, 대비 4.5:1 보장 위해 텍스트는 `ink`. 레인 색은 쓰지 않는다(레인은 메일 분류).
- 충돌: 겹치면 나란히 배치 + 헤더에 "2 overlaps" 메타 + 블록에 ⚠ 글리프(색만으로 전달 금지).
- **초안(Draft)** 블록: 점선 테두리 + "Draft" 칩 — 채팅/메일에서 만들어진 아직 저장 안 된 이벤트가 그리드에 그림자처럼 보인다(Notion Calendar/Amie 패턴). 클릭 = composer popover.
- 빈 칸 드래그 = 새 이벤트 popover(composer). 이벤트 드래그 = 시간 이동(편집 가능한 소스만; read-only는 커서 not-allowed + 툴팁 "Read-only — linked calendar").
- 상단 바는 **하나의 primary**만: `New event`. Find a time은 secondary. Sync 버튼 제거(자동 동기화, 레일 하단 "Synced 2 min ago" 메타 + 실패 시만 Retry).
- Linked calendars 관리 블록은 Settings › Accounts & sources로 이동, 레일의 "Manage…" 링크만 남김.

#### large (840–1199)
레일 접힘(아이콘 토글), 기본 보기 Week 유지(5일 work-week 옵션 자동: 폭 < 1000이면 Mon–Fri). Peek은 오버레이 시트.

#### medium (600–839)
기본 보기 **3-day**(오늘 + 2일). 레일 없음 — 상단에 미니 월 드롭다운. Peek = 오른쪽 시트.

#### phone (<600) — 현재 PhoneAgenda 유지·강화
```
┌──────────────────────────┐
│ Mon, Dec 14     ‹ Today › │
│ [Agenda | Month]   🎤  ＋ │
├──────────────────────────┤
│ Up next · in 12 min       │
│ ▌10:00 1:1 Mina    [Join] │  ← 회의 링크 있으면 행 안에 Join(44px)
├──────────────────────────┤
│ ▌09:00 Standup           │
│ ▌10:00 1:1 Mina   G      │
│   ── now ──               │
│ ┄13:00 Draft: Call w/ Lee │
│ ▌15:00 Investor call ⚠   │
└──────────────────────────┘
＋ → bottom sheet composer, 맨 위 자연어 입력 한 줄
```

### 5.2 WINDOWS 데스크톱 (Tauri 셸 + 같은 웹)

원칙: **화면은 웹 desktop 레이아웃을 그대로 쓰되**, 셸이 "창을 안 열고도" 되는 동작을 더한다. 웹 코드에서 `isTauriShell()`(`lib/native/shell.ts`)일 때만 켜지는 것은 최소화한다.

| 요소 | 동작 |
|---|---|
| **Tray icon menu** | `Up next: 1:1 Mina · 10:00 (in 12 min)` → 클릭 = 앱의 해당 이벤트 peek / `Join 1:1 Mina` (링크 있을 때만) / 오늘 남은 일정 최대 3개 / 구분선 / `New event…` / `Open Klorn` / `Quit Klorn` |
| **Tray tooltip** | `Klorn — Next: 1:1 Mina in 12 min` (1분마다 갱신) |
| **Meeting toast** | 기본 1분 전(설정: Off / 1 / 5 / 10분), 버튼 `Join` · `Snooze 1 min`. Join은 https 게이트 동일(웹 `lib/meeting-link.ts` 미러). |
| **Global hotkey** | `Ctrl+Alt+K` 창 토글(Mac ⌥⌘K 대응), `Ctrl+Shift+J` 다음 회의 Join(Vimcal·Amie 관례)(5분 이내일 때만; 아니면 해당 이벤트 peek). 설정에서 변경/해제. |
| **Quick add** | 트레이 `New event…` 또는 `Ctrl+Alt+N` → 작은 always-on-top 창(420×160)에 자연어 한 줄 → Enter → composer 미리보기 → Enter 저장. |
| **창 크기 기억** | 마지막 보기(Week/Day)와 레일 상태 유지. |

### 5.3 MAC 데스크톱 (SwiftUI 네이티브)

| 요소 | 동작 |
|---|---|
| Calendar 화면 | `CalendarScreen` 보기 = **Day · Week · Month** (Year 제거). Day/Week는 시간축 그리드(웹과 같은 규칙: 3px 소스 바, 충돌 나란히, Now 라인, Draft 점선). Inspector(오른쪽 `.inspector`)로 event peek. |
| Sidebar | 기존 NavigationSplitView 사이드바 아래 섹션으로 "Calendars"(계정별 체크) — 또는 Calendar 화면 자체 레일(웹과 동일). |
| 알림 | 기존 10분 배너 유지 + **시작 1분 전 배너**(Join, Snooze). 리드 타임 설정화(`AppModel.meetingLeadMinutes` 상수 → 설정). |
| Dock 메뉴 | 우클릭 Dock: `Up next: …`, `Join …`, `New event…` — 메뉴바 아이템 없이도 가능한 표준 표면(FD-5 위반 아님). |
| **Menu bar extra (선택)** | `MenuBarExtra`로 `10:00 1:1 Mina · 12m` 텍스트 + 드롭다운(오늘 일정, Join, New event). **FD-5(2026-10-15 LOCKED)가 status item을 없앴으므로 기본 OFF + 창업자 재승인 필요** (§12 Q1). |
| 단축키 | 메뉴 `.commands`에 등록 (§7). `⌘N` New event(Calendar 화면에서), `⌘T` Today, `⌘1/2/3` Day/Week/Month, `⌘←/→` 이전/다음, `⇧⌘F` Find a time, `⌘J` Join next. 전역: ⌥⌘K(기존), ⇧⌘J Join next(옵트인, Vimcal·Amie 관례). |
| Quick add | ⌥⌘N(옵트인 전역) → Spotlight형 패널 한 줄 NL → 미리보기 → Return 저장. (패널은 일시적 입력창이며 상주 표면 아님 — FD-5의 "floating surface" 금지와 구분: 단축키로만 뜨고 Esc/저장 시 사라짐. §12 Q2) |
| Device calendars | EventKit 옵트인 소스를 Calendars 목록에 "On this Mac" 그룹으로 (read-only 표시). |

---

## 6. 컴포넌트

| 컴포넌트 | 책임 | 웹 위치(제안) | Mac 대응 |
|---|---|---|---|
| **TimeGrid** | Day/3-day/Week 시간축, 겹침 레이아웃(열 배치 알고리즘 = 순수 함수), Now 라인, 드래그 생성/이동, 키보드 이동 | `components/calendar/time-grid/{time-grid.tsx,layout.ts,use-grid-keys.ts}` | `Calendar/TimeGridView.swift`, `Calendar/GridLayout.swift`(순수, self-check) |
| **EventBlock / EventRow** | 하나의 이벤트 렌더 규칙(소스 바, 배지, 충돌, Draft, read-only, Join 칩) — Today와 Calendar가 공유 | `components/calendar/event-block.tsx`, `event-row.tsx` (Today `calendar-column.tsx`가 import) | `Calendar/EventRows.swift` 확장 |
| **CalendarRail** | 미니 월 + 계정별 캘린더 토글 + 시간대 + 동기화 상태 | `components/calendar/calendar-rail.tsx` | `Calendar/CalendarRail.swift` |
| **EventPeek** | 상세(시간·장소·참석자·Join·Prep·Edit·Delete), 편집 인라인 | `components/calendar/event-peek.tsx` (`[id]/calendar-event-page.tsx`는 이것을 풀페이지로 감쌈) | Inspector |
| **EventComposer** | 단일 생성/확정 폼: Title, When(날짜·시작·기간/끝), **Time zone**, **Calendar (Save to)**, Guests, Location/Video, Reminder, 출처 인용(메일/채팅), 충돌 줄, 중복 경고. 프레젠테이션 3종: `inline`(채팅/리더 카드) · `popover`(그리드) · `sheet`(폰·New event) | `components/calendar/composer/{event-composer.tsx,composer-model.ts}` — `EventConfirmFrame`, `SmartEventCard` 필드, `NewEventModal`을 흡수 | `CalendarEditor.swift` 교체 |
| **CommandBar (NL)** | "Lunch with Mina Fri 12 at Cafe" → 라이브 파싱 미리보기(디바운스 400ms, `/api/calendar/parse-event`) → Enter = composer 열림(prefilled). 마이크 버튼 내장(Voice 흡수). | `components/calendar/nl-bar.tsx` | `Calendar/QuickAdd.swift` |
| **FindATimePanel** | People(팀·조직 grant·이메일), Duration, Range, Working hours → 슬롯 리스트(각 참가자 현지 시각 병기, unknown 명시) → `Draft event` / `Copy times` / `Insert in reply` | `components/calendar/find-a-time/*` | `Calendar/FindATimeView.swift` |
| **SchedulingPanel** (메일 리더용) | 메일의 제안 시간 추출 결과 × 내 free/busy → 각 슬롯 Free/Conflict(무엇과) → `Use this time` → composer inline / `Propose other times` → FindATime 결과를 답장 초안에 | `components/scheduling/scheduling-panel.tsx` (mail 세션이 리더에 마운트) | `Mail/SchedulingPanel.swift` (mail 세션과 조율) |
| **TimeZoneChip** | 표시 시간대 ≠ 이벤트/상대 시간대일 때만 노출: "14:00 KST · 21:00 PST (Lee)" | `components/calendar/tz-chip.tsx` | 동일 |

### 6.1 Event composer 상세 (모든 경로의 단일 확정 카드)

```
┌ Draft ─────────────────────────────── from mail: "Re: Thursday?" ┐
│ “…would Thursday 3pm your time work?”                 (인용, 1줄) │
│ Title     [Call with Lee                         ]                │
│ When      [Thu, Dec 17] [15:00] for [30 min ▾]   KST ▾           │
│           = Thu 22:00 PST for Lee                                 │
│ Calendar  [▌work@acme.com ▾]            ← 쓰기 가능한 캘린더만      │
│ Guests    [lee@partner.io ×] [+]   ☐ Send invitations            │
│ Video     [None ▾]  Location [          ]  Reminder [10 min ▾]    │
│ ⚠ Overlaps “Investor call” 15:00–15:45                            │
│                                     [Cancel]   [Save to calendar] │
└───────────────────────────────────────────────────────────────────┘
```
- **Send invitations**는 Guests가 있을 때만 보이고 기본 OFF → 켜면 버튼이 `Save and send invites`로 바뀜(초대 발송은 실제 세계 행동이므로 명시적).
- 기본 Calendar = 출처 메일이 들어온 inbox 계정의 캘린더(멀티 인박스 원칙: linked account id를 끝까지 전달) → 없으면 primary.
- 오전/오후 모호성 질문, 중복 감지(`SmartEventCard`의 기존 로직)는 그대로 흡수.
- 저장 후 카드 = 요약 + `Open in Calendar` + `Undo`(6초, Receipt/Activity에 기록).

---

## 7. 단축키 (웹·Windows 동일, Mac은 ⌘ 매핑)

Google Calendar / Notion Calendar 관례를 따른다(근육 기억 재사용). 메일의 `j/k`와 충돌하지 않도록 **Calendar 화면 포커스일 때만** 활성.

| 키 | 동작 | Mac |
|---|---|---|
| `t` | Today | ⌘T |
| `j` / `n` · `k` / `p` | 다음 / 이전 기간 | ⌘→ / ⌘← |
| `d` `w` `m` `a` (`x` = 3-day), 또는 `1` `2` `3` `5` (Google 관례) | Day / Week / Month / Agenda | ⌘1 ⌘2 ⌘3 ⌘4 |
| `c` | New event (NL bar 포커스) | ⌘N |
| `f` | Find a time | ⇧⌘F |
| `g` then `d` | Go to date… | ⌘G |
| `z` | 보조 시간대 토글 | — |
| `Enter` / `Space` | 선택 이벤트 peek | Return / Space(Quick Look 관례) |
| `e` | 편집, `Backspace`/`Delete` 삭제(확인) | ⌘E, ⌘⌫ |
| `J` (Shift+j) | 5분 이내 다음 회의 Join | ⌘J |
| 방향키 | 그리드 내 이벤트 간 이동 | 동일 |
| `?` | 단축키 시트 | ⌘/ |

모두 `keyboard-shortcuts.tsx` 레지스트리 한 곳에서(팔레트·`?` 시트 공급) — productization-plan §3 원칙 유지.
⌘K 팔레트: "New event: <자연어>", "Find a time with <이름>", "Join next meeting", "Go to <날짜>".

---

## 8. AI 접점

| 접점 | 동작 | 안전 규칙 |
|---|---|---|
| NL 생성 | 타이핑/음성 → parse-event → composer prefilled | 저장은 사용자 |
| MEETING 메일 Scheduling 패널 | 메일 내 제안 시간·기간·참석자·시간대 추출 → free/busy 대조 → "Free for you" / "Conflicts with X" | 추출 원문 인용 필수(디자인 규칙 "quote the mail"). 상대 free/busy는 팀 grant/Google 가시성 있을 때만, 없으면 "Their calendar isn't visible" |
| Propose times 답장 | Find a time 결과 3개를 상대 시간대로 포맷한 문장을 답장 초안에 삽입 | 전송은 Approvals(에이전트 모드 무관, send는 사전승인 제외) |
| 채팅 "find time with Mina next week" | 채팅 응답에 FindATime 결과 카드(inline) + Draft | 초대 발송은 composer의 명시 토글 |
| 회의 Prep | 기존 prep-pack을 Peek 상단 3줄 요약 + 관련 메일 링크로 | 모델 이름 노출 금지 |
| Today 브리핑 | "3 meetings, 2h free after 14:00, 1 overlap" — 실제 수치만 | 측정 안 된 주장 금지 |
| 충돌 감지 | 저장 전 composer와 그리드 둘 다 | 결정적 계산(LLM 아님) |

Cut(지금 안 함): 작업/집중시간 자동 배치(Motion/Reclaim식), 회의 자동 재조정. Klorn은 "메일 비서"이지 플래너가 아니며, 이 기능들은 캘린더 쓰기 권한을 자동으로 행사한다 → 에이전트 모드 문서화 없이 넣으면 신뢰 리스크.

---

## 9. 접근성 · 형제 스펙 접점

**접근성 (WCAG 2.2 AA)**
- TimeGrid는 `role="grid"`; 각 이벤트는 `button`(aria-label: "Call with Lee, Thursday 15:00 to 15:30, work@acme.com, overlaps Investor call"). 방향키 이동, 로빙 tabindex.
- 드래그로만 가능한 동작 금지(2.5.7 Dragging Movements): 이동/길이 변경은 peek의 시간 필드와 키보드(`Alt+↑/↓` 15분 이동)로 동일하게 가능.
- 소스 색은 3px 바 + 텍스트 배지(색만으로 구분 금지). 충돌은 ⚠ 글리프 + 텍스트.
- 터치 타깃 ≥44px: 그리드 블록 최소 높이 22px(30분 행의 절반)이어도 `pointer-coarse`에서는 탭 영역을 44px로 확장(현 page.tsx:681 패턴 재사용), 폰은 Agenda 기본.
- Reduced motion: Now 라인/peek 슬라이드 없음, 즉시.
- 시간 표기 24h 기본 유지(month-utils.ts:30-41의 근거), 사용자 설정으로 12h.
- 스크린리더 라이브 영역: "Saved to work@acme.com", "Meeting starts in 1 minute".

**형제 스펙 접점 (파일 소유권 충돌 방지)**
- `mail.md`: 메일 리더 레이아웃은 mail 소유. Calendar는 `components/scheduling/*`를 제공하고, mail 세션이 리더에 마운트 한 줄(`email/[id]/_v2/*`)을 담당.
- `chat.md`: 채팅 카드 컨테이너는 chat 소유. Calendar는 `EventComposer` inline 변형을 제공; `chat-view.tsx`/`assistant-dock.tsx`의 `EventDraftCard` import 교체는 chat 세션.
- `shell.md`: 사이드바/nav/팔레트 프레임은 shell 소유. Calendar는 레지스트리에 항목만 추가.
- `platform.md`: Tauri 트레이/핫키 인프라(`tray.rs`, 신규 `hotkey.rs`)와 Mac 메뉴바/Dock 표면 정책은 platform 소유 가능 → Calendar는 **내용 스펙**(§5.2/5.3)과 `GET /api/calendar/next` 계약을 제공. 겹치면 platform 문서가 인프라, 이 문서가 내용을 정한다.

---

## 10. 자를 것 (Cut)

| 대상 | 이유 | 근거 |
|---|---|---|
| Mac **Year** 보기 | 일상 잡과 무관, 유지비 | `CalendarScreen.swift:18-19,358` |
| 페이지 상단 **Linked calendars** 블록 | 설정 콘텐츠 → Settings | `page.tsx:411-415` |
| 수동 **Sync** 버튼 (상시) | 자동 동기화 + 실패 시만 Retry | `page.tsx:384-407` |
| 단독 **Voice** 버튼 | NL bar 안 마이크로 흡수 | `page.tsx:380-383` |
| `NewEventModal`, `EventDraftCard`, `SmartEventCard`의 개별 폼 | `EventComposer` 하나로 | §6.1 |
| "+N more" → 숨은 첫 이벤트 이동, 날짜 숫자 → 첫 이벤트 이동 | Day 보기로 이동으로 대체 | `page.tsx:661-663,693-699` |
| 데스크톱 기본 Month | Week가 기본, Month는 계획용 | A1 |
| 공개 booking page / Calendly식 링크 (이번 단계) | J3는 "Copy times" + 답장 삽입으로 충족; 공개 페이지는 인증·스팸·브랜딩 부담 | §3 비목표 |

---

## 11. 단계별 구현 계획 (병렬 세션 간 파일 비충돌)

모든 신규 동작은 **기본 OFF 플래그** 뒤: `CALENDAR_V2`(웹 그리드·rail·peek·composer·단축키), `SCHEDULING_PANEL`(메일 리더 패널·Find a time), Mac은 `Preferences` 내부 플래그 `calendarV2`, Windows 셸 기능은 설정 토글(기본 OFF: 핫키·quick add; 기본 ON 후보: 트레이 Up next — 창업자 결정).

### Phase 0 — API·계약 (세션 **cal-api**) ✱ 다른 모든 단계의 선행

| 파일 | 변경 |
|---|---|
| `packages/contract/src/calendar.ts` (신규) | `CalendarEventWire` 확장(`sourceAccountId`, `calendarRef`, `timeZone`, `attendees`, `isDraft?`), `WritableCalendar`, `FreeBusyResponse`, `SchedulingProposal`, `NextEventResponse` |
| `packages/api/src/routes/calendar.ts` | `GET /api/calendar/calendars`(계정별 쓰기 가능 캘린더+색), `POST /` 와 `PATCH /:id`에 `calendarRef`·`timeZone`·`attendees`·`sendInvites` 수용(기본 primary·false — 하위 호환), `GET /api/calendar/next`(다음 2개, 링크 안전 검증 포함 — 트레이/메뉴바/Dock용 경량) |
| `packages/api/src/routes/calendar-freebusy.ts` (신규) | `POST /api/calendar/freebusy` {emails[], start, end} → self + 가시 멤버, `unknownMembers` 유지(팀 v3 grant 리졸버 재사용) ; `POST /api/calendar/suggest-slots` {emails, durationMin, range, workingHours, tzs} |
| `packages/api/src/routes/email-scheduling.ts` (신규) | `GET /api/email/:id/scheduling` → 메일 제안 시간 추출(기존 smart-actions 이벤트 추출 재사용) × free/busy 대조; inbox account id 관통 |
| `packages/api/src/pim/calendar-providers/{google,outlook}.ts` | 특정 calendarId 쓰기 + attendees/sendUpdates |
| `packages/api/src/__tests__/calendar-*.test.ts` | 라우트·권한(타 계정 캘린더 거부)·ActionReceipt(초대 발송 시) |
| `docs/product-vocabulary.md` | Find a time / Schedule / Up next 행 추가 |

### Phase 1 — 웹 그리드 & 레일 (세션 **cal-web-grid**)
`components/calendar/time-grid/*`, `components/calendar/event-block.tsx`, `event-row.tsx`, `calendar-rail.tsx`, `event-peek.tsx`, `components/calendar/view-model.ts`, `app/calendar/page.tsx`(플래그 분기), `app/calendar/[id]/calendar-event-page.tsx`(peek 래핑), `app/today/calendar-column.tsx`(EventRow 공유로 교체), `components/keyboard-shortcuts.tsx`(캘린더 스코프 키), `lib/i18n` 캘린더 키(en/ko 등).
테스트: `layout.ts` 겹침 배치 순수함수 테스트, 키보드 내비 테스트.

### Phase 2 — Event composer & NL bar (세션 **cal-web-composer**) — Phase 1과 병렬 가능
`components/calendar/composer/*`, `components/calendar/nl-bar.tsx`, `components/calendar/tz-chip.tsx`, `components/event-draft-card.tsx`(composer 위임하는 얇은 래퍼로 — import 지점은 그대로 두어 chat 파일 미변경), `components/smart-actions/smart-event-card.tsx`(동일), `components/new-event-modal.tsx`(동일).
A9 시간대 버그 수정 포함.

### Phase 3 — Find a time & Scheduling panel (세션 **cal-web-scheduling**) — Phase 0 이후, 1·2와 병렬
`components/calendar/find-a-time/*`, `components/scheduling/*`, `app/today/free-time.tsx`(결과에서 Draft 가능하게, FindATime 재사용).
리더 마운트(`app/email/[id]/_v2/*`)는 **mail 세션**에 1줄 PR 요청.

### Phase 4 — Windows 셸 (세션 **cal-win**) — Phase 0의 `/api/calendar/next` 이후
`apps/desktop-win/src-tauri/src/tray.rs`(Up next 메뉴·툴팁), `src-tauri/src/banner.rs`(Join/Snooze 액션), `src-tauri/src/hotkey.rs`(신규, `tauri-plugin-global-shortcut`), `src-tauri/src/quick_add.rs`(신규 작은 창), `src-tauri/Cargo.toml`, `src-tauri/capabilities/*`; 웹 측 `packages/web/src/lib/native/tauri-calendar.ts`(신규 — 다음 일정 푸시). platform 세션의 트레이 인프라 변경과 겹치면 순서 조율.

### Phase 5 — Mac (세션 **cal-mac**) — Phase 0 이후, 웹과 병렬
`Calendar/TimeGridView.swift`(신규), `Calendar/GridLayout.swift`(신규, 순수), `Calendar/CalendarScreen.swift`(Year 제거, Day/Week 그리드), `Calendar/EventRows.swift`, `Calendar/CalendarRail.swift`(신규), `Calendar/FindATimeView.swift`(신규), `Calendar/QuickAdd.swift`(신규), `CalendarEditor.swift`(composer 동등 필드), `MeetingSupport.swift`(1분 리드·Snooze), `BannerActions.swift`, `AppCommands.swift`(캘린더 commands), `KlornApp.swift`(Dock 메뉴; MenuBarExtra는 Q1 승인 후 별도 PR), `SelfCheckCalendarGrid.swift`(신규). `swift run KlornMac --self-check` 필수.

### Phase 6 — 플래그 플립 & 정리 (창업자 결정 후)
구 MonthGrid 기본값 제거, `NewEventModal` 등 래퍼 삭제, design-tokens baseline 갱신.

병렬 매트릭스: Phase 0 → {1, 2, 3, 4, 5} 동시. 1·2·3은 디렉터리로 분리(`time-grid`/`composer`/`find-a-time`+`scheduling`); 공유 파일은 `app/calendar/page.tsx`(Phase 1만 수정, 2·3은 export만 제공) 와 i18n 파일(각 세션이 자기 키 prefix — `calendar.grid.*`, `calendar.composer.*`, `calendar.findTime.*` — 머지 충돌은 키 단위라 경미).

---

## 12. 창업자에게 묻는 질문

| # | 질문 | 추천 | 왜 지금 결정이 필요한가 |
|---|---|---|---|
| Q1 | **Mac 메뉴바 "Up next"**(MenuBarExtra, 텍스트 + 드롭다운)를 옵트인으로 되살려도 되는가? FD-5(2026-10-15 LOCKED)가 status item을 없앴다. | 예 — 기본 OFF, 설정에서 켬. 회의 카운트다운은 경쟁 제품 전부가 가진 최상위 데스크톱 기능이고, 당시 문제였던 "세 개의 Klorn 표면 동시 노출"과 달리 텍스트 한 줄. | Phase 5 범위 |
| Q2 | Mac/Windows **Quick add**(전역 단축키로 뜨는 한 줄 입력창)는 FD-5의 "floating surface 금지"에 해당하는가? | 해당 안 됨으로 해석 — 단축키로만 열리고 Esc/저장 시 사라짐. 기본 OFF. | Phase 4·5 |
| Q3 | 기본 보기: 데스크톱 **Week**(7일) vs **Work week**(Mon–Fri)? | Week, 단 폭 < 1000이면 Work week | Phase 1 |
| Q4 | 이벤트 저장 기본 캘린더 = **출처 메일의 inbox 계정 캘린더**(멀티 인박스 원칙) — 동의? (Outlook/CalDAV 쓰기는 API 확장 필요) | 예, 계정에 쓰기 가능한 캘린더 없으면 primary + 명시 표시 | Phase 0 API 형태 |
| Q5 | **Send invitations 기본 OFF** (켜면 버튼 문구가 `Save and send invites`로) — 초대 발송을 send/delete/forward처럼 ActionReceipt 대상으로 올릴까? | 예, 초대 발송 = 실제 세계 행동이므로 receipt + payload hash | Phase 0 |
| Q6 | 메일 Scheduling 패널에서 상대에게 **시간 제안 답장**을 Klorn이 초안까지 만드는 것 OK? (전송은 Approvals) | 예 | Phase 3 |
| Q7 | Vimcal식 **Hold**(제안한 시간에 임시 블록, 확정 시 나머지 자동 해제)를 넣을까? 캘린더 자동 쓰기가 생김. | 다음 단계로 미룸 — 에이전트 모드 문서화 후 | 범위 |
| Q8 | 공개 **booking link**(Calendly식)는 계속 비목표로? | 예, `Copy times`/`Insert in reply`로 J3 충족 확인 후 재검토 | 범위 |
| Q9 | Windows 트레이 **Up next 기본 ON**? (트레이 아이콘은 이미 존재) | 예 — 새 표면이 아니라 기존 트레이 메뉴 확장 | Phase 4 |
| Q10 | 회의 알림 기본 리드 타임: 지금 Mac 10분. **1분 전 Join 배너 추가**(10분 배너는 Prep 링크 중심으로 유지)? | 예, 두 개(10분 Prep / 1분 Join), 설정에서 조정 | Phase 4·5 |
