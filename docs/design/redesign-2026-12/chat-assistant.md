# Assistant (Chat · Approvals · Briefing · Activity) — redesign spec 2026-12

Status: **DRAFT, research + spec phase** (design-chat session, 2026-12-14). Nothing here is
built. Grounded against `main` @ `a6857cd` (after #1942).
Wireframes: [`chat-assistant-wireframes.html`](chat-assistant-wireframes.html) (W1–W6, static HTML).

Related: `docs/product-vocabulary.md` (word list; this doc adds no new nouns except
those flagged in §11), `docs/design/design-language-v2.md` (tokens), `docs/design/productization-plan.md`
(FD-1..FD-9, Mac 2026-10-15 lock), sibling specs in this folder — `shell-ia.md` (design-shell owns
navigation, Today, the palette, the Windows shell and Mac menu skeleton), `mail-*.md`, `calendar-*.md`, `platform-*.md`.

용어 규칙: UI에 나가는 라벨은 영어 원문(`Assistant`, `Approvals`, `Activity`, `Send`)으로 적고, 설명은 한국어로 쓴다.
"inbox"는 연결된 메일 계정만 뜻한다. 레인은 다섯 개(PUSH/MEETING/QUEUE/INFO/SILENT)뿐이다.

---

## 0. 한 페이지 요약

지금의 Assistant는 "화면 귀퉁이에 떠 있는 400×600 채팅 창"과 "Assistant 허브의 Chat 탭"이라는 두 벌의 UI이고,
둘 다 **답만 주고 근거와 과정은 숨긴다.** 경쟁 제품(Claude+Gmail 커넥터, Shortwave, Superhuman Ask AI, Outlook Copilot)은
이미 ① 읽은 메일을 출처로 보여 주고 ② 하는 일을 단계로 보여 주며 ③ 행동(보내기·정리)을 카드로 제안해 확인받는다.

이 스펙의 방향:

1. **Assistant는 nav 섹션이 아니라 "어디서나 여는 오른쪽 패널"** (web/Windows ⌘/Ctrl+J, Mac ⌘J — Mac은 이미 이 모델). 패널은 내용을 *밀어내고* 위에 *덮지 않는다*. 넓게 보기(Expanded)는 같은 패널의 전체 폭 모드이고 거기서만 대화 기록 목록이 늘 보인다.
2. **모든 답에 출처(Sources)** — 번호 인용 `[1]`과 출처 칩, 클릭하면 패널을 닫지 않고 그 메일을 reader에서 연다.
3. **진행 단계 스트리밍** — "메일 검색: Acme 단가 · 6건", "스레드 3개 읽음"이 실시간으로 쌓이고 끝나면 한 줄로 접힌다. 텍스트 토큰 스트리밍은 2단계.
4. **하나의 ActionCard** — 보내기/회신 초안, 정리(보관·휴지통·차단·구독취소), 일정 초안이 같은 카드 문법(제안 → 승인 → 실행 중 → 완료/실패 + Undo)을 쓰고, Approvals 목록도 같은 컴포넌트를 쓴다. 초안은 승인 전에 **Edit** 가능.
5. **데스크톱은 데스크톱답게** — Windows: 전역 단축키 Quick Ask 창 + 트레이 메뉴. Mac: 메뉴 막대 `Assistant` 메뉴, ⌘J 패널, Services "Ask Klorn", 전역 단축키(떠 있는 패널 여부는 창업자 결정).

---

## 1. 경쟁 제품 해부 (2026-12 기준)

방법: 공식 도움말·변경 기록·블로그 위주로 웹 조사. 확인 못 한 세부(정확한 폭, 카드 문구)는 "미확인"으로 표시했다.
시장 변화 두 가지: **Notion Mail은 2026-09-22 종료**(사용자 절반 이상이 받은편지함을 열지 않고 메일을 처리 → 에이전트 중심으로 전환,
[9to5Mac](https://9to5mac.com/2026/06/25/notion-shutting-down-its-ai-powered-email-client-including-mac-and-ios-apps/),
[Notion](https://www.notion.com/help/notion-mail-inbox-is-going-away-what-to-do-next)).
**ChatGPT 데스크톱은 2026-07-09 Chat/Work/Codex 통합 앱으로 교체**([release notes](https://help.openai.com/en/articles/9703738-desktop-app-release-notes)).
둘 다 "메일 클라이언트 + 채팅"보다 "에이전트가 읽고 행동하고, 사람은 확인한다" 쪽으로 움직인다는 신호다 — 창업자가 말한 "Claude Code/Codex 커넥터로 그냥 읽고 행동하는" 경험이 기준선이다.

| 제품 | 진입점 | 레이아웃 | 도구 실행·승인 | 출처 표시 | 진행/스트리밍 | 기록 | 단축키·전역 단축키 | 데스크톱 vs 웹 |
|---|---|---|---|---|---|---|---|---|
| **Claude** (desktop/claude.ai) | 메인 창; Mac Quick entry(기본 ⌥⌥, ⌥Space로 변경 가능, 화면/창 캡처, 받아쓰기) — Windows엔 없음 [support](https://support.claude.com/en/articles/12626668-use-quick-entry-with-claude-desktop-on-mac) | 왼쪽 기록 사이드바 + 가운데 대화, artifact는 옆 패널 | 도구마다 Always allow / Needs approval / Blocked, 읽기 vs 쓰기 그룹 [eesel](https://www.eesel.ai/blog/claude-for-gmail). Gmail 보내기는 기본 승인 필요, 2026-08부터 유료 사용자는 끌 수 있음(팀은 관리자 결정) [9to5Google](https://9to5google.com/2026-08-18/claude-can-now-send-emails-in-gmail-even-without-your-approval/) | 사용한 메일로 가는 링크 인용 (모양 미확인) | 접히는 한 줄 "Used X / Ran N" 행 + Stop. 버그 보고: 도구 사이 본문까지 접혀 버림 [issue](https://claudeissues.com/issue/90425-desktop-app-collapses-assistant-text-written-between-tool-calls-substantive-answ) | 사이드바 최근/Projects; Quick entry의 New chat에 최근 5개 | 공식 목록 없음 (⌘⇧O 새 대화 — 미확인). ⌥⌥는 악센트 입력 중 오작동 보고 [issue](https://claudeissues.com/issue/89741-bug-quick-entry-double-tap-option-fires-while-typing-accented-characters-macos-i) | 데스크톱만 Quick entry·MCP 로컬 |
| **ChatGPT desktop** (Win/Mac) | 메인 창; 동반 창 Windows Alt+Space, Mac ⌥Space "Chat Bar" [Win](https://help.openai.com/en/articles/9982051) [Mac](https://help.openai.com/en/articles/10119604-work-with-apps-on-macos) | 왼쪽 Recents/Projects; 상단 ChatGPT↔Codex, Chat↔Work 토글 [guide](https://help.openai.com/en/articles/20001276-moving-from-the-codex-app-and-chatgpt-app-to-the-new-chatgpt-app) | 새 앱의 승인 UI 미확인 | 미확인 | — | 7월 개편 때 사이드바 최근 5개만 → 반발 후 복구 약속 [TechRadar](https://techradar.com/ai-platforms-assistants/christ-almighty-this-is-so-bad-chatgpts-big-app-update-brings-huge-changes-to-your-workflows-and-users-seem-to-hate-it) | 동반 창 단축키는 다른 앱이 쥐고 있으면 **조용히 실패**; 포럼 요구: 토글로 닫기, 닫으면 이전 앱에 포커스 복귀 [1](https://community.openai.com/t/feature-request-make-the-windows-companion-window-hotkey-a-toggle/1393652) [2](https://community.openai.com/t/companion-window-no-longer-returns-focus-to-the-previous-app/1388206) | 동반 창은 위치 기억, 항상 위. Mac "Work with Apps"는 손쉬운 사용 권한으로 다른 앱 내용 읽음 |
| **Shortwave** | 오른쪽 사이드바 ⌘J; 모바일 ✨ [guide](https://www.shortwave.com/docs/guides/ai-assistant) | 메일 옆 사이드바, 화면 맥락 인식("this email", "these contacts") | 초안·Improve draft·보관/라벨/삭제·할 일·일정 생성/이동 [changelog](https://www.shortwave.com/changelog/); "Organize inbox"는 단계별 확인(구체 UI 미확인) | 일치한 스레드 목록 + `about:[topic]` 버튼 → **실제 검색 결과 목록**으로 열림 | 미확인 | 미확인 | x로 다중 선택 → 선택한 스레드에 질문; 저장 프롬프트(autosubmit 토글, 팀 공유) | 웹·데스크톱 동일 |
| **Superhuman** | `?` → 왼쪽 Ask AI 사이드바, ⌘K 팔레트에서도 [blog](https://blog.superhuman.com/new-in-superhuman-ai-agentic-writing-ask-ai-android/) | 사이드바, 기록은 우상단 아이콘 | Write with AI ⌘J(다른 메일 참조, 가용 시간 삽입), Instant Reply 3안(Tab 순환, Enter 삽입) [help](https://help.superhuman.com/article/551-instant-reply), Auto Drafts | "relevant emails 직접 인용" (클릭 동작 미확인) | 미확인 | 사이드바 기록 | 키보드 중심; Go 에이전트(Mail 베타, 2027 초 GA) [TechCrunch](https://techcrunch.com/2026/11/19/superhuman-pushes-its-go-assistant-everywhere/) | 동일 |
| **Gmail Gemini** | 우상단 "Ask Gemini" [help](https://support.google.com/mail/answer/14355636) | 오른쪽 패널, View: Side ↔ Wide | **가장 잘 문서화된 확인 모델**: 명시적 확인 전 변경 없음 → 확인 후 60초 Undo(새 프롬프트 보내면 종료) → 휴지통 30일. 1만 스레드 초과 요청 거부 | "Sources" 컨트롤에 사용 파일 목록 (문장 단위 칩은 없음) | — | 패널별 기록(이전 버전은 스레드 이동 시 대화 유실) | — | 웹 전용 |
| **Outlook Copilot** | 상단 Copilot 버튼, 스레드 위 "Summary by Copilot", 작성 툴바 Draft [support](https://support.microsoft.com/outlook/copilot-outlook/chat-with-copilot-in-outlook) | 메일 옆 나란히 | 플래그·자동회신·회의 잡기 실행; Draft는 톤/길이 → Retry / Keep it [welcome](https://support.microsoft.com/Outlook/welcome-to-copilot-in-outlook) | **참조 클릭 시 채팅 옆에 그 메일을 연다(이동하지 않음)** — MC1223826, 2026-05 [MC](https://mc.merill.net/message/MC1223826) | — | — | — | new Outlook·웹 동일 |
| **Notion AI** (Mail 종료) | 하단 모서리 Agent, 사이드바 "Chats with Notion AI" [help](https://notion.com/help/personal-agent) | 오른쪽 사이드바 ↔ 떠 있는 창 (사용자 선택) | — | 워크스페이스 vs 웹 출처 구분, **클릭하면 인용된 블록 자체로 점프** [2.41](https://www.notion.com/releases/2024-06-18) | — | 최근순 | @멘션 페이지·사람 | 동일 |
| **Perplexity** | 웹·데스크톱·떠 있는 작업 표시줄(Mac 양쪽 ⌘, Win 음성 Ctrl+Shift+X, 변경 가능) [help](https://www.perplexity.ai/help-center/en/articles/19800006-work-with-browsers-and-apps) | 답 + 오른쪽 출처 패널 | — | 주장 끝 칩(도메인 + "+N"), 클릭 시 주장에 붙은 팝오버(제목·발췌, 1/2 넘김), "10 sources" → 답을 가리지 않는 오른쪽 패널 [teardown](https://aiuxplayground.com/teardowns/perplexity/citations) | 접힌 "Completed N steps" → 펼치면 평이한 단계 문장 (API 이름 없음) | 메인 앱 | 단축키 설정 화면 | 작업 표시줄은 시작용, 기록은 메인 앱 |
| **Raycast AI** (Mac/Win) | Quick AI(루트에서 Tab, fallback 명령), AI Chat 창 [manual](https://manual.raycast.com/llms-full.txt) | 사이드바 Pinned/Projects/Recent/Archived + 대화 | 전역 Ask / Auto / Always Allow, 대화별 덮어쓰기, 카드의 "Always allow" 범위, 충돌 시 "Ask first wins" | — | — | **본문까지 검색**, 메시지에서 분기, 삭제 60일 복구 | ⌘B 사이드바, ⇧⌘F 대화 검색, ⌘1–9 대화 이동, 빈 입력창에서 ↑ = 마지막 메시지 편집, ⇧⌘A 첨부 [shortcuts](https://manual.raycast.com/keyboard-shortcuts.md) | AI Chat 전역 단축키는 사용자가 지정; Quick AI는 5분 유휴 후 새 대화 |

### 1.1 훔칠 패턴 → Klorn 결정으로

| 패턴 | 출처 제품 | Klorn에서 |
|---|---|---|
| 참조를 채팅 *옆*에 연다 | Outlook Copilot, Shortwave | 출처 칩 → reader에서 열고 패널 유지 (§5.3) |
| 주장 단위 칩 + "+N" + 팝오버 | Perplexity | 번호 인용 `[n]` + 호버/포커스 미리보기 + Sources 행 (§5.3) |
| 인용된 블록으로 점프 | Notion | 스레드를 인용된 *메시지*로 스크롤하고 강조 |
| "N건 모두 보기"를 실제 검색 뷰로 | Shortwave `about:` | Sources 행의 "모두 보기" → Mail 검색 결과 (Mail 소유 화면) |
| 평이한 단계 문장, 끝나면 접기 | Perplexity, Claude | StepTrace (§5.4) — 단 **본문은 절대 접지 않는다** (Claude 버그 교훈) |
| 확인 → 시간 제한 Undo → 휴지통 | Gmail Gemini | 정리 카드: Confirm 후 6초 undo 토스트(기존 P4 규칙) + Activity에서 Undo |
| 보내기는 기본 승인, 생략은 의도적 opt-in | Claude Gmail | Klorn 원칙 그대로: 채팅에서의 보내기는 항상 카드 승인. 자동 발송은 agent mode(AUTO)의 별개 영역이고 거기서도 send는 사전승인 제외 (vocabulary) |
| 컨텍스트 인식 + 다중 선택 → 질문 | Shortwave, Superhuman | 컨텍스트 칩, Mail의 x 선택 → "Ask about 3 selected" |
| 동반 창: 토글, 이전 앱으로 포커스 복귀, 위치 기억, 충돌 감지 | ChatGPT (교훈) | Windows Quick Ask (§7) |
| 기록: 고정/검색/본문 검색/↑ 편집 | Raycast | History 목록 (§5.7) |
| 초안 루프 Retry/Keep + 톤 칩 | Outlook | ActionCard의 Edit + "더 짧게 / 더 정중하게" 후속 칩 |

### 1.2 피할 것

- 새 모드를 밀려고 기록을 숨기기 (ChatGPT 7월 개편).
- 수정키만 두 번 누르는 전역 단축키 (⌥⌥ 오작동) — 한국어 IME 사용자에게 특히 위험. 코드 조합 + 변경 가능 + 충돌 시 **조용히 실패하지 말고 알린다**.
- 이동하면 대화가 사라짐 (Gemini 구버전) — Klorn은 #1942로 해결, 유지해야 함.
- 도구 폴드에 본문을 같이 접기.
- "당신이 통제합니다"라는 말만 있고 보이는 관문이 없음.

---

## 2. 현재 Klorn Assistant 감사 (코드 기준)

### 2.1 표면 지도 (지금)

| 표면 | 파일 | 무엇 |
|---|---|---|
| 떠 있는 dock (web/Windows) | `packages/web/src/components/assistant-dock.tsx` | 우하단 FAB(K) → 400×600 떠 있는 패널, phone은 전체 화면. `app-shell.tsx`가 모든 페이지에 마운트 |
| 허브 Chat | `app/assistant/chat/page.tsx` → `app/chat/chat-view.tsx` (`hub`) | 같은 대화, 페이지 폭 `max-w-3xl` |
| 레거시 /chat | `app/chat/page.tsx` | 같은 `ChatView`, 레거시 클래스 |
| 허브 프레임 | `app/assistant/hub-frame.tsx` | Approvals · Briefing · Activity · Chat 탭 (<840px), `/assistant` → Approvals로 리다이렉트 (`app/assistant/page.tsx:10`) |
| 공용 상태 | `lib/use-assistant-chat.ts`, `lib/chat-turn-store.ts` | 모듈 범위 turn, 활성 대화 = 가장 최근 대화 |
| 렌더 | `components/chat-markdown.tsx`, `chat-action-cards.tsx`, `mail-action-card.tsx`, `event-draft-card.tsx` | #1942 마크다운, send 승인 카드, 정리 카드, 일정 초안 |
| Today ask | `app/today/assistant-column.tsx:128` `AskBox` | dock 입력창에 텍스트를 *넣기만* 함 |
| Mac 패널 | `apps/desktop-mac/Sources/KlornMac/Assistant/AssistantPanel.swift` | 메인 창 안 오른쪽 360pt 열, ⌘J, 툴바 버튼 |
| Mac 섹션 | `Assistant/AssistantSection.swift` | 왼쪽 Approvals/Commitments/Briefing 세그먼트 + 오른쪽 thread |
| Mac thread | `Assistant/AssistantThread.swift` | TextField 1–4줄, 버블, 일정 초안 |

### 2.2 문제 (창업자 불만 → 코드 근거)

| # | 불만/문제 | 근거 | 상태 |
|---|---|---|---|
| A1 | **작은 입력창** | dock 입력 `text-role-meta`(13px), 최대 200px (`assistant-dock.tsx:58,310-314`); Mac `TextField ... .lineLimit(1...4)` `.font(.callout)` (`AssistantThread.swift:44-46`) | web은 #1942로 자동 확장, 여전히 1줄 시작·13px. Mac 미해결 |
| A2 | 마크다운 원문 노출 | web `ChatMarkdown` (#1942) 해결. **Mac은 인라인 마크다운만** (`AssistantThread.swift:141-142` `Text(chatMarkdown(...))`) — 제목·목록·표가 평문 | Mac 미해결 |
| A3 | 메일에 행동 못 함 | web: send 승인 카드(`chat-action-cards.tsx`), 정리 카드 있음. **초안 편집 불가** (Approve/Reject만, `chat-action-cards.tsx:226-235`). **Mac은 `pendingActionIds`를 렌더하지 않음** (grep 0건) — Mac에선 "승인 대기"라고 말만 하고 카드가 없다 | 부분 |
| A4 | 이동하면 turn 유실 | `chat-turn-store.ts` + 서버 `turnInFlight` 폴링 (#1942) | 해결 — 유지 |
| A5 | **답이 어떤 메일에 근거했는지 안 보임** | 엔진은 프롬프트로 "sender와 date를 인용하라"고만 함 (`chat-engine.ts:145`). 도구 결과에서 email id를 모으지 않고, 메시지 metadata에 출처 없음 (`chat-conversations.ts` 저장 형태: eventDraft/mailActionDraft/pendingActionIds/turnError) | 미해결 — API 필요 |
| A6 | **스트리밍 없음** | `createCompletion` 비스트리밍 루프 최대 8라운드·24 도구 호출 (`chat-engine.ts:401-480`); 클라이언트는 "Thinking…" 한 줄 + 2초 폴링 (`chat-view.tsx:175-185`). 긴 turn이면 10–30초 동안 아무 정보 없음 | 미해결 — API 필요 |
| A7 | **대화 기록 UI 없음** | API는 30개 목록 반환(`chat-conversations.ts:160-169`), `Conversation.pinned` 컬럼도 있음(`schema.prisma:580`). 그런데 web/Mac 어디에도 목록이 없다: "New chat"으로 새로 만들면 이전 대화로 돌아갈 길이 없음 (`use-assistant-chat.ts:169-173` 최신 대화만) | 미해결 |
| A8 | 떠 있는 dock이 내용을 가림 | `panelFrame` fixed 400×600 오버레이 (`assistant-dock.tsx:66-71`); 메일을 보며 묻는 게 핵심인데 reader 위에 덮인다. Mac은 이미 "밀어내는 열"로 바꿈 (`AssistantPanel.swift:4-16`, 창업자 2026-08-22 "탭을 옮겨가면서 해야해서 불편함") | web/Windows 미해결 |
| A9 | 컨텍스트가 보이지 않음 | dock은 `/email/<id>` 경로에서 조용히 `contextEmailId`를 보냄 (`assistant-dock.tsx:87`); 사용자에게 "이 메일이 붙었다" 표시 없음, 뗄 수 없음. Mac은 제목 한 줄 표시만 (`AssistantPanel.swift:25-34`) | 미해결 |
| A10 | 두 벌 구현 | `DockBubble`(dock) vs `MessageBubble`(chat-view) 중복, 사용자 버블 색도 다름(slate-900 vs accent) (`assistant-dock.tsx:261`, `chat-view.tsx:66-69`) | 정리 대상 |
| A11 | 정적·일반적 제안 | "Summarize my unread mail", "Find the last email from my boss" (`lib/locales/en.ts:1010-1011`) — 사용자 데이터와 무관 | 개선 |
| A12 | Today ask가 한 번 더 보내야 함 | `askAssistant`는 입력창에 넣고 dock을 열 뿐 (`assistant-dock.tsx:116-131`) — Enter 두 번 | 개선 |
| A13 | 승인이 두 곳, 다른 모양 | 채팅 send 카드(`chat-action-cards.tsx`)와 Approvals 카드(`approvals/approval-card.tsx`)가 같은 `PendingAction` 행을 다른 컴포넌트로 그림 | 통합 |
| A14 | ⌘K 팔레트에 "Ask" 없음 | productization-plan §2는 "CommandPalette (actions plus "Ask:")"라 했지만 `command-palette.tsx`엔 없음 | shell 스펙이 추가 예정 |
| A15 | 작은 타깃 | dock 헤더 버튼 `h-7 w-7`(28px) 데스크톱 (`assistant-dock.tsx:163`) — pointer 36 규칙 미달 | 수정 |
| A16 | Stop 없음 | 진행 중 취소 불가; 서버는 클라이언트가 끊어도 계속 실행 (의도된 동작) | 추가 |
| A17 | 오류 후 재시도 없음 | 실패 시 입력창에 문구 복원 + ErrorAlert만 (`use-assistant-chat.ts:135-140`) | Retry 버튼 |
| A18 | 브랜드 장식 | "K" 그라디언트 아바타가 모든 답 앞에 (`chat-view.tsx:269-274`) — v2 규칙(lane+accent 외 중립)과 어긋나고 폭만 먹음 | 삭제 |

### 2.3 Approvals / Briefing / Activity

- **Approvals** (`app/assistant/approvals/*`): 카드에 초안이 바로 보이고 j/k·키보드 결정이 있어 좋다. 문제는 채팅 카드와 별개 컴포넌트(A13)라는 것, 그리고 shell 스펙이 Approvals를 Today의 "Needs you" 블록으로 옮긴다는 것. → **ActionCard를 공용으로 만들어 두 곳이 같은 카드**를 쓰게 한다 (위치는 shell이 정한다).
- **Briefing** (`app/assistant/briefing/briefing-view.tsx`): 읽기 전용 문서 + Regenerate. shell 스펙은 Today 헤더 문단으로 옮긴다. → Assistant 쪽 요구는 하나: 브리핑의 각 항목에 **"Ask about this"** (브리핑 문단을 컨텍스트로 패널 열기)와 브리핑도 출처 칩을 쓰기.
- **Activity** (`app/assistant/activity/*`): 사후 기록 + Undo. → 채팅에서 승인된 행동은 Activity 항목에 **"from chat: <대화 제목>"** 링크를 달아 대화로 돌아갈 수 있게. Activity의 위치(History 뷰)는 shell 소유.
- **Mac Assistant 섹션**: 왼쪽 세그먼트(Approvals/Commitments/Briefing) + 오른쪽 thread는 "섹션 안의 두 앱"이다. shell이 Assistant nav 섹션을 없애면 thread는 패널/Expanded로, Approvals는 Today로 간다.

---

## 3. 사용자 job (우선순위)

1. **"이 메일 뭐야 / 뭐 하면 돼?"** — 지금 보는 메일·스레드를 요약하고 해야 할 일·기한을 뽑기. (가장 잦음, 패널에서)
2. **"찾아줘"** — 사람·주제·기간으로 메일을 찾아 답 + 근거 메일 목록. (출처가 핵심)
3. **"답장 써서 보내줘"** — 초안 → 편집 → 승인 → 보냄 → 기록. (행동 + 승인)
4. **"정리해줘"** — 뉴스레터·알림 대량 보관/구독취소/차단. (확인 + Undo)
5. **"일정 잡아줘 / 충돌 봐줘"** — 메일에서 일정 초안, 캘린더 교차 확인.
6. **"오늘 뭐가 중요해?"** — 브리핑·PUSH 요약을 대화로 파고들기.
7. **"다른 앱에서 바로 물어보기"** — 데스크톱에서 Klorn 창을 찾지 않고 한 줄 질문 (Quick Ask).
8. **"지난번에 물어본 거"** — 이전 대화로 돌아가 이어서. (기록)

---

## 4. 정보 구조 (IA)

shell 스펙(`shell-ia.md`)과 맞춘 결론. 상단 nav: **Today · Mail · Calendar · (Files)**. Assistant는 nav 섹션이 아니다.

```
Assistant (panel, everywhere)                 ⌘/Ctrl+J
├─ Thread (current conversation)              default view
├─ History (drawer in panel; column in Expanded)
├─ Expanded  = /assistant/chat                ⤢  full canvas, history column
└─ Quick Ask (desktop only, global hotkey)    Windows window / Mac (decision)

Approvals  → Today "Needs you" + /assistant/approvals (shell)  — renders ActionCard (this spec)
Briefing   → Today header (shell)                               — "Ask about this" hands to panel
Activity   → History view from bell/palette (shell)             — links back to the chat
```

규칙:
- **대화는 하나의 서버 객체**(`Conversation`)이고 패널·Expanded·Quick Ask·Mac·phone이 모두 같은 목록을 본다. Quick Ask에서 시작한 대화는 메인 앱에서 "이어서" 열린다.
- **패널 열림 상태와 현재 대화는 앱 전역 상태** — 페이지 이동, Mail↔Calendar 이동, 새로 고침 후에도 유지 (web: `localStorage`에 `{open, width, conversationId}`; 내용은 서버).
- **컨텍스트는 화면이 아니라 칩이 정한다**: 패널을 연 화면의 메일/일정/선택 항목이 칩으로 붙고, 사용자가 뗄 수 있다. 보내는 요청에는 칩에 보이는 것만 들어간다.
- `/chat`(레거시)은 `/assistant/chat`으로 리다이렉트하고 삭제.

---

## 5. 컴포넌트

모든 플랫폼 공통 문법. web 이름 / Mac 이름.

### 5.1 Thread / Message

- **User message**: 오른쪽 정렬 버블, `max-w 85%`, 배경 accent 8% wash + ink 텍스트 (현재의 solid accent·slate-900 두 벌 대체). 호버 시 `Edit`(마지막 메시지만, 빈 입력창에서 ↑도 동일) · `Copy`.
- **Assistant message**: 버블 없음, 문서처럼 전체 폭. 아바타 삭제(A18). 순서: `StepTrace` → 본문(`ChatMarkdown`, 인라인 인용 포함) → `Sources` 행 → `ActionCard`들 → 메시지 바(호버/포커스 시: `Copy` · `Retry` · 👍/👎(나중) · 시각).
- 본문 폭 최대 72ch (Expanded에서 760px 열).
- 타입: 패널 body 15px(web)/13pt(Mac) — **meta 13px 금지**(A1). phone 16px.
- 실패 메시지: `ErrorAlert` 대신 메시지 자리에 "답을 만들지 못했어요 — `Retry`" + 원인 코드 문장(기존 `turnErrorCode`).
- 일일 한도: 기존 `DailyCapLine` 유지.

### 5.2 Composer

| | Panel | Expanded | Phone | Mac panel | Quick Ask |
|---|---|---|---|---|---|
| 최소 높이 | 2줄 (≈56px) | 3줄 (≈80px) | 1줄 44px | 2줄 | 1줄 56px |
| 최대 | 패널 높이 40% | 50vh | 키보드 위 35% | 40% | 6줄 |
| 글자 | 15px | 15px | 16px | 13pt body | 17px |

- 구조: 위에 **컨텍스트 칩 줄**, 가운데 textarea, 아래 도구 줄: `＋`(메일 첨부 = 메일 선택기, 파일은 나중) · `@`(사람·계정·메일 멘션) · `/`(명령) · 마이크(기존 VoiceButton) · 오른쪽 Send/Stop.
- Enter 보내기, Shift+Enter 줄바꿈, IME 조합 중 Enter 무시 (현재 유지). Esc: 진행 중이면 Stop 확인 없이 정지(취소 의미만, 이미 실행된 도구는 그대로), 아니면 패널 닫기.
- **Stop**: 응답 중 Send 버튼이 Stop(■)으로 바뀐다. 서버에 cancel 요청 → 다음 라운드 전에 멈추고 "중단됨" 표시. 이미 만들어진 카드는 남는다.
- 드래프트 보존: 기존 `chat-turn-store`의 input 유지.
- `/` 명령 (처음엔 4개, 문장 템플릿일 뿐 새 기능 아님): `/summarize`, `/find`, `/reply`, `/schedule`. 한국어 별칭 `/요약` `/찾기` `/답장` `/일정`.
- `@` 멘션: 사람(연락처), 계정(`@work` = 연결된 inbox 하나 — 다계정 질문을 명시적으로), 메일(제목 검색). 선택하면 칩이 된다.

### 5.3 Sources (출처) — 신규, 가장 중요

- **인라인 인용**: 본문 안 `[1]` 위첨자 칩(accent 12% wash, 16px 이상 히트 영역은 주변 패딩으로 확보). 키보드 포커스 가능.
- **미리보기**: 호버(150ms 지연) 또는 포커스 → 팝오버: 발신자 · 날짜 · SourceBadge(계정) · 레인 점 · 제목 · 인용된 문장 1–2줄(서버가 준 `quote`, 없으면 snippet). 여러 출처면 "1/3" 넘김 (Perplexity).
- **Sources 행**: 메시지 끝 `1 · 박지훈 · Q1 견적서…` 칩 최대 3개 + `+N` → 펼치면 전체 목록(각 행 = 미니 메일 행). 목록 끝에 **"Mail에서 모두 보기"** — 엔진이 쓴 검색어를 Mail 검색으로 연다(Mail 소유 라우트, `?q=`).
- **클릭 동작** (Outlook·Notion 교훈):
  - desktop web / Windows / Mac: 패널을 닫지 않고 **reader에서 그 메일을 연다**, 인용된 메시지로 스크롤 + 2초 강조. 지금 Mail이 아닌 화면이면 Mail로 이동하되 패널 유지.
  - phone: 메일을 push로 열고, 뒤로 가면 같은 대화·같은 스크롤 위치.
  - Expanded: 오른쪽에 읽기 시트(560px)로 열기 — 대화를 떠나지 않음.
- 출처가 없는 답(일반 대화, 캘린더만)은 행이 없다. **"메일을 읽지 않고 한 주장"은 본문에 출처 칩이 없으니 자연히 구분된다** — 그 이상 별도 경고는 넣지 않는다.
- 접근성: 인용 칩 `aria-label="출처 1: 박지훈, 12월 14일, Q1 견적서 회신 요청"`.

### 5.4 StepTrace (진행 단계) — 신규

- 응답 중: 본문 위에 왼쪽 hairline이 있는 단계 목록, 각 줄은 **평이한 문장 + 숫자** — API 이름·도구 이름 금지(규칙: "No model names"와 같은 취지).
  - `메일 검색: "Acme 단가" · 6건` / `이 메일 읽음 — 박지훈 · 12/14` / `스레드 3개 읽음` / `캘린더 확인: 12/18–12/19` / `회신 초안 작성 중…` / `계정 2개에서 검색` (다계정일 때 SourceBadge 포함).
  - 현재 단계만 스피너(◌, reduced-motion이면 정적 점), 끝난 단계는 ✓.
- 완료 후: 한 줄로 접힘 `6건 검색 · 3개 스레드 읽음 · 4.2초 ▸`, 클릭/Enter로 펼침. **본문은 절대 접지 않는다.**
- 텍스트 스트리밍(2단계)이 오면 본문이 단계 아래에서 자라난다; 그 전(1단계)에는 단계가 실시간, 본문은 완성 후 한 번에 페이드 인.
- 15초 이상 새 단계가 없으면 "아직 작업 중 — 메일이 많아 오래 걸리고 있어요" 한 줄 (거짓 진행률 금지).
- 스크린리더: 단계는 `aria-live="polite"`로 **시작/완료만** 읽고(매 줄 읽지 않음), 본문 완성 시 "답변 완료" 한 번.

### 5.5 ActionCard — 통합 (send / reply / cleanup / event)

하나의 컴포넌트, 네 종류. 채팅 안과 Approvals(Today "Needs you")가 **같은 카드**를 쓴다.

```
┌ Reply · 승인 필요 ─────────────────────── [account badge] ┐
│ To jh.park@acme.example   Re: Q1 견적서 회신 요청          │
│ ┌ draft (clamped 6 lines, "더 보기") ─────────────────┐   │
│ └─────────────────────────────────────────────────────┘   │
│ [Send]  [Edit]  [Discard]          보내기 전엔 아무것도 안 나감 │
└────────────────────────────────────────────────────────────┘
```

- 머리줄: 행동 이름(`Reply` / `Send email` / `Archive 32 emails` / `Move to trash` / `Unsubscribe` / `Add event`) · 상태 · 보내는 계정 SourceBadge(다계정 — 엔진 규칙대로 linked inbox id를 끝까지).
- 상태 기계: `Proposed` → (`Edit` ↔ 편집 중) → `Approved/Running…` → `Done ✓ 시각` (+ `Undo`, 역연산이 있을 때만: 보관·읽음·일정. 보낸 메일엔 없음) / `Failed` (원인 + `Retry`) / `Discarded`. 지금의 `chat-action-model` 단계를 그대로 확장.
- **Edit** (신규): 카드 안에서 To/Subject/Body 편집(인라인 textarea). 저장 시 `PATCH /api/chat/pending-actions/:id` → **ActionReceipt 해시는 승인 시점의 최종 내용으로** 계산(결정론 바닥 유지). "더 짧게 / 더 정중하게 / 영어로" 후속 칩은 새 turn으로 새 카드를 만들고 이전 카드는 `Superseded`.
- 대량 정리 카드: 영향 개수 + 처음 5개 행 + "모두 보기", Confirm 후 6초 undo 토스트(기존 P4 규칙) + Activity에서 Undo (Gemini 모델).
- 버튼 하나만 primary (v2 규칙). 파괴적 빨강은 마지막 확인(휴지통/차단)에만.
- 승인은 어디서 해도 같은 행: 채팅에서 승인하면 Approvals에서 사라지고, Approvals에서 승인하면 채팅 카드가 `Done`이 된다 (같은 query key).
- 알림/Quick Ask에서는 **승인하지 않는다** — "Klorn에서 검토"로 패널을 연다. 보내기는 전체 맥락이 보이는 곳에서만.

### 5.6 Empty state

- 제목 "무엇을 도와드릴까요?" + 한 줄 범위 "메일 · 캘린더 · 브리핑을 읽고, 보내기 전에는 항상 묻습니다."
- **데이터 기반 제안 4개** (2×2, 각 카드에 근거 한 줄): PUSH n건 요약 / 기한 있는 요청에 회신 초안 / 일정 충돌 / 답장 안 한 메일. 출처: Today가 이미 가진 데이터(`use-today-data`) — 새 API 없음. 데이터 없으면 현재 정적 제안으로.
- 컨텍스트 칩이 있으면 제안이 그 메일용으로 바뀐다: "요약" / "해야 할 일과 기한" / "회신 초안" / "보낸 사람과의 지난 대화".
- 아래 "최근: …" 대화 3개 링크.

### 5.7 History

- 목록 항목: 제목(첫 turn 후 서버가 자동 생성, 60자) · 상대 시각 · 고정 핀. 그룹: 고정됨 / 오늘 / 지난 7일 / 이전.
- 검색: 제목 + 본문(서버 `?q=`, Raycast처럼 본문 포함).
- 항목 메뉴: Rename · Pin · Delete(확인 1회; 연결된 PendingAction이 PENDING이면 "승인 대기 중인 카드 n개도 사라집니다" 문구).
- 패널: 헤더 ☰ → 패널 안 드로어(패널 폭 그대로 덮음). Expanded(≥1200): 왼쪽 260px 열 상시.
- 단축키: 새 대화 ⌘/Ctrl+Shift+O, 대화 검색 ⌘/Ctrl+Shift+F(패널 포커스 시), 이전/다음 대화 ⌘/Ctrl+[ / ].

### 5.8 Context chip

- 종류: 메일(제목) · 스레드 · 선택한 메일 n개 · 일정 · 브리핑 · 사람 · 계정.
- 자동 첨부: 패널이 열려 있는 동안 reader가 다른 메일로 바뀌면 칩이 **교체**된다(누적 아님), 단 사용자가 직접 추가한 칩은 유지.
- 진입점: reader 툴바 `✦ Ask about this` (⇧⌘J / Ctrl+Shift+J), Mail 다중 선택 바 `Ask about n selected`, 브리핑 항목 `Ask about this`, 일정 상세 `Ask about this`.
- 서버로는 칩 목록이 `context: { emailIds?, threadId?, eventId?, briefing?: true }`로 간다 (지금은 `emailId` 하나).

---

## 6. WEB 레이아웃 (반응형)

device class는 design-language-v2 표를 따른다.

| Class | 진입 | 패널 형태 | 기록 | 출처 클릭 |
|---|---|---|---|---|
| phone ≤599 | 탭바 "Assistant" 탭(shell-ia) / Today ask / reader 상단바 ✦ | **전체 화면 시트**(현재 dock phone 모드 유지), 키보드 캡 유지 | ☰ → 전체 화면 목록 | push로 메일 |
| medium 600–839 | 상단바 ✦, ⌘J | 오른쪽 **오버레이 시트** 400px (내용 밀 공간 없음), scrim 없음, Esc 닫힘 | 드로어 | 시트 닫고 reader, "← 대화로" 칩 |
| large 840–1199 | 같음 | **밀어내는 열** 360–420px; reader 최소폭 미달 시 list 열이 먼저 접힘 | 드로어 | reader에서, 패널 유지 |
| desktop 1200–1599 | 같음 | 밀어내는 열, 기본 420px, **드래그로 360–560 조절**(폭 기억) | 드로어, ⤢ Expanded = 열 | reader에서 |
| wide ≥1600 | 같음 | 밀어내는 열 기본 480px | 같음 | 같음 |

- **FAB 삭제** (모든 폭). phone은 shell-ia의 탭바 "Assistant" 탭, medium 이상은 상단바/툴바 ✦ 버튼. unseen reply 점은 그 탭/버튼으로 옮긴다.
- Expanded `/assistant/chat`: shell nav + history 260 + thread(최대 760 가운데) + 출처는 오른쪽 읽기 시트.
- 패널 헤더(44px): 제목(대화 제목, 없으면 "Assistant") · ☰ History · ＋ New chat · ⤢ Expand · ✕ Close. 버튼 36px(pointer), 44px(coarse).
- 패널이 열린 채 Mail→Calendar 이동해도 유지; 컨텍스트 칩만 바뀜.
- Windows(Tauri) 메인 창은 이 web 레이아웃 그대로 + §7 추가분.

## 7. WINDOWS 데스크톱

Windows 앱은 Tauri 얇은 셸(`apps/desktop-win`)이 호스팅 웹 앱을 감싼다. "웹 페이지가 창에 들어간 것" 이상이 되려면 셸이 OS 기능을 몇 개 더 노출해야 한다. **셸 파일(`src-tauri/**`)은 design-shell 소유** — 아래는 Assistant가 요구하는 동작이고, 구현 단계(§12)에서 파일 경계를 나눈다.

### 7.1 창 모델
- 메인 창: 지금과 같음 (close-to-tray, 단일 인스턴스).
- **Quick Ask 창** (신규, 두 번째 webview 창 `quick`):
  - 프레임 없음, 항상 위, 작업 표시줄에 안 보임, 둥근 모서리(Win11 DWM), 그림자 v2 `sheet`.
  - 위치: 커서가 있는 모니터의 가로 가운데, 위에서 1/4. 사용자가 끌면 위치 기억 (ChatGPT 동반 창 동작).
  - 크기: 680×56 (입력만) → 답이 오면 최대 680×480까지 자람, 넘치면 스크롤.
  - 내용: 같은 웹 앱의 `/assistant/quick` 라우트 (shell 크롬 없음) — 입력 한 줄 + StepTrace + 본문 + Sources. ActionCard는 요약 한 줄 + "Klorn에서 검토".
  - 포커스를 잃으면 숨김(대화는 서버에 남음), **닫으면 이전 앱으로 포커스 복귀**.
  - 키: Enter 보내기 · Esc 닫기(응답 중이면 1번째 Esc=Stop) · **Ctrl+Enter = "Klorn에서 계속"**(메인 창을 열고 같은 대화를 패널로) · Ctrl+C(입력이 비었을 때) 답 복사 · Ctrl+N 새 질문(Quick AI처럼 **5분 유휴 후 자동 새 대화**, 그 전엔 이어서).
  - 선택 텍스트 붙이기: 단축키를 누를 때 **클립보드는 건드리지 않는다**. 선택 텍스트 캡처는 하지 않음(1단계). 대신 `+` → "클립보드 붙여넣기" 칩.

### 7.2 전역 단축키
- 기본 **Ctrl+Alt+K** (토글: 열려 있으면 닫음). `platform-design-system.md` §6.1 `quickask.global`과 같은 값. 이유: Space 조합은 한/영 전환(IME)과 충돌하고 Alt+Space는 창 메뉴·ChatGPT·PowerToys Run이 쓰며, Win+ 조합은 OS 예약이다. Ctrl+Alt는 유럽 자판에서 AltGr과 같으므로 그 지역 사용자에겐 변경을 안내한다.
- Settings → Notifications 옆 **Desktop** 섹션(shell 소유)에서 변경 가능. 등록 실패(다른 앱 점유) 시 **조용히 실패하지 않는다**: 토스트 "Ctrl+Alt+K를 다른 앱이 쓰고 있어요 — 단축키 바꾸기" (ChatGPT 교훈).
- 구현: `tauri-plugin-global-shortcut`을 **Rust에서만** 등록하고 원격 origin에는 권한을 주지 않는다 (platform W-6). 단축키 변경은 셸 명령 하나(허용 목록 검증).

### 7.3 트레이
- 왼쪽 클릭: 메인 창 열기 (현재). 
- 메뉴 (현재 Open/Quit에 추가): **Ask Klorn…  Ctrl+Alt+K** · **Approvals (n waiting)** → 메인 창의 Approvals · 구분선 · Open Klorn · Pause notifications 1h(shell 결정) · Quit Klorn.
- 아이콘 배지: 승인 대기 수 (Windows 트레이 오버레이 아이콘; 작업 표시줄 버튼 `setOverlayIcon`).

### 7.4 네이티브 메뉴
- Windows 관례상 메뉴 막대 없음(현재 유지). 대신 메인 창 **점프 리스트**(작업 표시줄 우클릭): `Ask Klorn`, `New chat`, `Approvals`. (낮은 우선순위)

### 7.5 단축키 (메인 창, web과 동일 + Ctrl)
| 동작 | 키 |
|---|---|
| 패널 토글 | Ctrl+J |
| 보고 있는 메일에 묻기 | Ctrl+Shift+J |
| 새 대화 | Ctrl+Shift+O |
| 대화 검색 | Ctrl+Shift+F (패널 포커스) |
| 이전/다음 대화 | Ctrl+[ / Ctrl+] |
| 입력창 포커스 | 패널이 열려 있고 포커스가 밖에 있을 때 Ctrl+J = 입력창 포커스(두 번째 Ctrl+J = 닫기). `/`는 Mail 검색 소유라 쓰지 않음 |
| Stop | Esc |
| 마지막 메시지 편집 | ↑ (빈 입력창) |
| 카드 승인 | 카드 포커스 시 Ctrl+Enter, 거절 Ctrl+Backspace |

### 7.6 알림
- 메인 창이 숨겨졌거나 최소화된 동안 turn이 끝나면 토스트: 제목 "Klorn 답변 준비됨", 본문 첫 문장 80자 — **단 사용자가 Quick Ask/패널을 닫고 떠난 경우만**(보고 있으면 안 띄움). 클릭 → 메인 창 + 패널 + 그 대화. 기존 `show_banner` 경로와 `open` 허용 목록에 `/assistant/chat?c=<id>` 추가 (Rust 쪽 재검증).
- 승인 카드가 생긴 경우 토스트 "답장 초안이 승인을 기다려요" — 토스트에 Send 버튼 없음(§5.5).
- 알림 언어는 Notification language(서버) 규칙을 따른다.

## 8. MAC 데스크톱 (SwiftUI 네이티브)

Mac 앱은 이미 "메인 창 하나 + Dock, 떠 있는 표면 없음" (LOCKED 2026-10-15)이고 Assistant는 ⌘J 오른쪽 열이다. 방향이 맞다 — 해야 할 것은 **내용 품질을 web과 같게** 하고 **메뉴·키보드를 네이티브답게** 하는 것.

### 8.1 창 모델
- 메인 창 + `AssistantPanel` 열(현재 360pt) → **드래그로 320–520pt 조절**, 폭은 `@AppStorage`. 창 최소폭 규칙(`AssistantPanelRules.minContentWidth`) 유지.
- Assistant nav 섹션은 shell 결정에 따라 제거 → **Expanded 모드는 별도 창**: `Window > Assistant` (⌥⌘J) — `WindowGroup(id: "assistant")` 하나, `NavigationSplitView`(왼쪽 History, 오른쪽 thread). Mac에선 "패널 넓히기"보다 독립 창이 관례(Messages·Notes처럼 Stage Manager·전체 화면·다른 모니터 배치 가능). 이것은 **떠 있는 패널이 아니라 표준 창**이므로 LOCKED 결정과 충돌하지 않는다.
- 출처 클릭: 메인 창의 reader에서 그 메일을 연다(Expanded 창에서 눌러도 메인 창으로 — 메일은 한 곳에서 읽는다).

### 8.2 전역 단축키 / Quick Ask — **창업자 결정 필요**
- **기본안 (LOCKED와 충돌 없음)**: 이미 있는 전역 단축키 **⌥⌘K**(`HotKey.swift` — 지금은 메인 창만 앞으로) → 메인 창을 앞으로 가져오고 **Assistant 패널을 열어 입력창에 포커스**까지 한다. 새 표면 없음. `HotKey.swift`는 shell 소유이므로 동작 변경만 요청.
- **대안 (LOCKED 재검토 필요)**: Quick Ask `NSPanel`(비활성 패널, 680pt, Spotlight형) — 다른 앱 위에서 한 줄 질문 → 답, ⌘Enter로 메인 창에서 계속, Esc로 닫고 이전 앱 복귀. Claude·ChatGPT·Perplexity·Raycast가 모두 이 모델이다. 2026-10-15 결정의 이유("세 표면이 동시에 보이고 pill이 사라지지 않음")는 *상주* 표면 문제였고 Quick Ask는 *호출할 때만* 뜬다는 점이 다르다.
- ⌥Space(ChatGPT·Raycast 기본), ⌘Space(Spotlight), ⌃Space(입력 소스)는 피한다. 수정키 두 번(⌥⌥)은 쓰지 않는다.

### 8.3 메뉴 막대 (`AppCommands.swift` — 골격은 shell 소유, Assistant 메뉴 항목은 이 스펙)
새 최상위 메뉴 **Assistant** (Mail 다음):
| 항목 | 키 |
|---|---|
| Ask Klorn… | ⌥⌘K (전역, 켠 경우 표시) |
| Show/Hide Assistant Panel | ⌘J (현재 View 메뉴에서 이동) |
| Open Assistant Window | ⌥⌘J |
| New Chat | ⇧⌘O |
| Chat History… | ⌘Y |
| Ask About Selected Mail | ⇧⌘J |
| Stop Responding | ⌘. |
| — | |
| Approvals | (shell의 Today 키 규칙 따름) |

- **Services**: `Ask Klorn` 서비스(NSServices, 다른 앱에서 선택한 텍스트 → Klorn 앞으로 + 패널에 칩으로). 표면을 늘리지 않으므로 기본안에 포함.
- 메일 우클릭 컨텍스트 메뉴: `Ask Klorn About This`.
- Dock 메뉴: `Ask Klorn…`, `New Chat`.

### 8.4 내용 품질 (web과 동등)
- **마크다운 블록 렌더** (A2): 제목·목록·인용·표·코드. `chat-markdown.ts`의 파서 규칙을 Swift로 이식(`ChatMarkdownBlocks.swift`), 렌더는 SwiftUI 뷰 트리 — `AttributedString(markdown:)`의 인라인 전용 한계 대체. 자체 점검에 web과 같은 픽스처.
- **ActionCard**: `pendingActionIds` send/reply 카드 (A3 — 지금 없음), 기존 `ChatMailCardView`·일정 초안을 같은 카드 문법으로.
- **Sources·StepTrace**: web과 같은 데이터, `Popover`로 미리보기.
- **Composer**: `TextField(axis:.vertical)` → `TextEditor` 기반 2줄 시작·최대 패널 40%, body 13pt, 컨텍스트 칩 줄, ⌘↩ 대안 보내기 설정(기본 ↩ 보내기).
- **History**: 패널 ☰ 팝오버(최근 20 + 검색), Expanded 창 사이드바.
- 스트리밍: `URLSession.bytes(for:)` SSE.

### 8.5 알림
- 메인 창이 key가 아니거나 앱이 비활성일 때 turn 완료 → `UNUserNotification` "Klorn 답변 준비됨" (카테고리 `assistant.reply`, 액션 없음 — 클릭 = 대화 열기). 승인 대기 카드는 카테고리 `assistant.approval`, 액션 버튼 "Review"만(보내기 버튼 없음).
- Dock 배지: 기존 정책(shell) — Assistant가 배지를 따로 추가하지 않는다.

---

## 9. 상호작용 세부

- **보내기 → 첫 피드백 ≤ 300ms**: 사용자 메시지 즉시 표시(현재 `pendingEcho`), 300ms 안에 첫 단계 "요청 이해 중…"이 없으면 그것을 클라이언트가 그린다.
- **동시성**: 대화당 turn 하나(서버 409 `TURN_IN_FLIGHT` 유지). 다른 대화에서는 보낼 수 있다(지금은 전역 하나 `busy` — `use-assistant-chat.ts:186` — 를 대화별로 완화).
- **다른 대화로 전환하면서 진행 중**: History 항목에 진행 점, 완료 시 점 → unseen 점.
- **스크롤**: 사용자가 위로 스크롤했으면 자동 스크롤 중지 + "새 내용 ↓" 칩 (지금은 무조건 `scrollIntoView`).
- **Retry**: 실패 메시지와 마지막 답에. 같은 질문으로 새 turn, 이전 답은 남김(접힘 "이전 답 보기").
- **Undo**: 카드의 Done 상태 옆, Activity, 6초 토스트 — 셋 다 같은 서버 역연산.
- **다계정**: 단계·출처·카드에 SourceBadge. 보내는 계정은 답장 원본의 계정; 새 메일은 카드에서 `From` 선택(연결된 inbox 목록).
- **오프라인/연결 끊김**: SSE 끊기면 지금처럼 `GET messages` 폴링으로 떨어지고 단계 대신 "연결이 끊겨 결과만 기다리는 중".

## 10. 접근성 (WCAG 2.2 AA)

- 패널은 `role="complementary"`(밀어내는 열) / `role="dialog" aria-modal`(phone·medium 시트). 열 때 입력창 포커스, 닫을 때 연 버튼으로 복귀.
- 단계 라이브 영역은 시작·완료만, 본문 완료 1회 알림(§5.4). 텍스트 스트리밍 중에는 본문 `aria-busy="true"`.
- 인용 칩·출처 행·카드 버튼 모두 탭 순서, 팝오버는 포커스로도 열림, Esc로 닫힘.
- 타깃: pointer 36px, coarse 44px (A15 수정). 인용 위첨자는 시각 16px + 투명 패딩으로 24×24 이상(2.5.8).
- 대비: accent wash 위 accent 텍스트 4.5:1 측정(토큰 테스트에 추가).
- Reduced motion: 스피너 → 정적 점, 페이드/슬라이드 없음, 패널 즉시 표시.
- 키보드만으로: 패널 열기 → 질문 → 출처 열기 → 카드 Edit → Send까지 마우스 없이 가능해야 함(수용 테스트).
- 한국어 `word-break: keep-all`, 위첨자 인용이 줄바꿈으로 단어와 분리되지 않게 `nowrap` 결합.

## 11. 없앨 것 / 바꿀 이름

| 없앰 | 이유 |
|---|---|
| 떠 있는 FAB + 400×600 dock (≥600) | 내용을 가림, 패널로 대체 (A8) |
| 레거시 `/chat` 페이지와 `LEGACY_USER_BUBBLE` | 중복 (A10) |
| `DockBubble` / `MessageBubble` 두 벌 | 하나의 `Thread` |
| "K" 그라디언트 아바타, `glow-primary` | v2 규칙 위반, 폭 낭비 (A18) |
| Assistant 허브 탭 행(`HubTabs`) | shell IA로 대체 |
| 정적 일반 제안 (기본값으로만 남김) | A11 |
| Today ask의 "넣기만 하고 안 보냄" | 바로 보냄 (A12) |
| Mac Assistant 섹션의 왼쪽 세그먼트 | Approvals→Today, Briefing→Today, Commitments→Today(shell) |

이름: UI 라벨은 기존 단어만 쓴다 — **Assistant**, **Approvals**, **Activity**, **Ask about this**, **New chat**, **History**(대화 기록 — shell의 Activity "History 뷰"와 충돌! → 대화 기록 라벨은 **"Chats"**로 한다. vocabulary에 추가 제안), **Sources**, **Stop**. "Quick Ask"는 Windows 창 내부 이름; UI 라벨은 "Ask Klorn…".

---

## 12. 구현 계획 (단계별, 병렬 세션용 파일 경계)

모든 새 동작은 OFF 기본 플래그 뒤: `CHAT_STEPS_ENABLED`(단계 스트림), `CHAT_SOURCES_ENABLED`(출처), `CHAT_PANEL_V2`(web 패널·기록), `CHAT_TOKEN_STREAM_ENABLED`(2단계), `CHAT_DRAFT_EDIT_ENABLED`. Mac은 같은 서버 플래그를 `/api/auth/me` 응답으로 읽는다.

### Phase A — API 계약 (먼저, 1 세션; 다른 단계의 전제)

| 작업 | 파일 |
|---|---|
| A1 turn 이벤트 버스 + SSE: `POST …/messages`는 지금처럼 동작(호환) + 헤더 `Accept: text/event-stream`이면 이벤트 스트림으로 응답; 재접속용 `GET /api/chat/conversations/:id/turn/events?after=<seq>` (진행 중 turn의 버퍼 재생, 끝났으면 204). 이벤트: `step.start{ id, kind: search\|read\|read_thread\|calendar\|draft\|cleanup\|other, label, count?, account? }`, `step.end{ id, count? }`, `sources{ items }`, `card{ kind, id }`, `text.delta`(Phase D), `done{ messageId }`, `error{ code }`. 단일 인스턴스 메모리 버퍼(Render 1 인스턴스 가정; 다중이면 폴링 폴백) | `packages/api/src/agentcore/chat-engine.ts`(onStep 콜백 주입), 신규 `packages/api/src/agentcore/chat-turn-events.ts`, `packages/api/src/routes/chat-conversations.ts` |
| A2 출처 수집: `list_emails`/`read_email`/`read_thread`/`search` 결과의 메시지 id·계정·발신자·제목·날짜를 turn 동안 모으고, 각 결과에 짧은 ref(`S1…`)를 붙여 모델에 주고, 프롬프트는 "주장 끝에 `[S1]`로 인용". 저장: `metadata.sources: [{ ref, emailId, threadId, account, from, subject, date, quote? }]`(최대 20), 본문의 `[S1]`은 렌더 시 `[1]`로 번호화. 모델이 인용하지 않은 읽은 메일은 `cited:false`로 Sources "+N"에만 | `chat-engine.ts`, 신규 `packages/api/src/agentcore/chat-sources.ts`, `packages/contract/src/chat.ts`(신규 타입) |
| A3 단계 저장: `metadata.steps`(접힌 요약용, 라벨·개수·소요 ms) | 위와 같음 |
| A4 취소: `POST /api/chat/conversations/:id/turn/cancel` → 다음 라운드 전에 중단, `metadata.cancelled` | `chat-conversations.ts`, `chat-engine.ts`(AbortSignal) |
| A5 기록: `GET /conversations?q=&cursor=`(제목+본문 검색, 페이지), `PATCH /conversations/:id { title?, pinned? }`, `DELETE /conversations/:id`, 첫 turn 후 자동 제목(저가 모델, 기존 비용 캡 안) | `chat-conversations.ts`, 신규 `packages/api/src/agentcore/chat-title.ts` |
| A6 초안 편집: `PATCH /api/chat/pending-actions/:id { to?, subject?, body? }` (PENDING만, 감사 로그) — 승인 시 ActionReceipt 해시는 최종 내용 | `packages/api/src/routes/chat-pending-actions.ts` |
| A7 컨텍스트 확장: `context: { emailIds?: string[] (≤20), threadId?, eventId?, briefing? }` (기존 `emailId` 호환) | `chat-conversations.ts`, `chat-engine.ts` |
| 테스트 | `packages/api/src/__tests__/chat-turn-events.test.ts`, `chat-sources.test.ts`, `chat-conversations-history.test.ts`, `chat-pending-edit.test.ts` |

Phase A 안에서도 A1+A3+A4 (이벤트) / A2 (출처) / A5 (기록) / A6 (편집)은 `chat-engine.ts`·`chat-conversations.ts`를 공유하므로 **한 세션이 순서대로** 하거나, A5·A6만 분리(파일 겹침 없음: A5는 라우트 핸들러 추가지만 같은 파일 → A5도 같은 세션 권장, A6만 별도 세션 가능).

### Phase B — Web (A 계약이 확정되면 병렬 4 세션, 파일 겹침 없음)

| 세션 | 범위 | 소유 파일 |
|---|---|---|
| **B1 thread 컴포넌트** | Thread, Message, StepTrace, Sources(칩·팝오버·행), Composer(칩 줄·/·@·Stop), 빈 상태; SSE 클라이언트; 대화별 busy | 신규 `packages/web/src/components/assistant/{thread,message,step-trace,sources,composer,empty-state,context-chips}.tsx`, 신규 `lib/chat-stream.ts`, `lib/use-assistant-chat.ts`, `lib/chat-turn-store.ts`, `components/chat-markdown.tsx` + `lib/chat-markdown.ts`(인용 토큰), `lib/locales/*.ts`의 `chat.*` 키만 |
| **B2 패널·Expanded·기록** | 밀어내는 패널(폭 조절·상태 기억), 시트(phone/medium), Expanded `/assistant/chat`, History 목록, `/chat` 리다이렉트, FAB 제거 | `components/assistant-dock.tsx` → `components/assistant/panel.tsx`(이름 변경), 신규 `components/assistant/history.tsx`, `lib/use-conversations.ts`, `app/assistant/chat/**`, `app/chat/**`. **app-shell.tsx에 패널 슬롯을 여는 한 줄은 shell 세션에 요청**(shell 소유) |
| **B3 ActionCard 통합** | 공용 카드(send/reply/cleanup/event) + Edit + 상태 기계; Approvals가 이 카드 사용 | 신규 `components/actions/{action-card,send-card,cleanup-card,event-card,action-model}.ts(x)`, 기존 `components/chat-action-cards.tsx`, `mail-action-card.tsx`, `event-draft-card.tsx`, `lib/chat-action-model.ts`, `lib/chat-mail-card.ts`, `app/assistant/approvals/approval-card.tsx`(카드만 — 목록 배치는 shell) |
| **B4 진입점** | reader "Ask about this", Mail 다중 선택 "Ask about n", 브리핑 "Ask about this", Today ask 즉시 보내기, 팔레트 "Ask Klorn:" (shell S4 이후 `lib/palette/sources/ask.ts`), `lib/assistant-ask.ts` 이벤트에 컨텍스트·autoSend | `lib/assistant-ask.ts`, 신규 `lib/palette/sources/ask.ts` + **각 소유 세션에 버튼 한 개씩 요청**: Mail(reader 툴바·선택 바), shell(Today ask·palette "Ask Klorn:"), 브리핑(shell). B4 자체는 `assistant-ask.ts`와 계약 문서만 소유 |

테스트: `packages/api/src/__tests__/web-chat-ui.test.ts`(기존) 확장 + B별 신규 소스 테스트; 토큰 가드(`check-design-tokens.mjs`) 기준선 낮추기.

### Phase C — Windows (B1·B2 후, 2 세션)

| 세션 | 범위 | 소유 파일 |
|---|---|---|
| **C1 Quick Ask 웹 라우트** | `/assistant/quick` 페이지(shell 크롬 없음), Ctrl+Enter 핸드오프(메인 창에 대화 id 전달), 5분 유휴 새 대화, 토스트 open 경로 | 신규 `packages/web/src/app/assistant/quick/**`, 신규 `lib/native/tauri-quick.ts` |
| **C2 셸 (platform의 N-win 세션이 수행 — `src-tauri`는 한 시점에 한 세션)** | 두 번째 창, `tauri-plugin-global-shortcut`, 등록 실패 토스트, 트레이 메뉴 항목·배지, `show_banner` `open` 허용 목록에 `/assistant/chat?c=` | `apps/desktop-win/src-tauri/src/{quick.rs(신규),tray.rs,banner.rs,main.rs}`, `Cargo.toml`, `capabilities/*.json` |

### Phase D — 텍스트 토큰 스트리밍 (A·B 후, 1 세션)
- `llm` 계층에 스트리밍 completion(BYOK 제공자별), 마지막 라운드(도구 호출 없는 답)만 `text.delta` 발행. 인용 토큰 `[S1]`은 클라이언트가 완성된 토큰만 칩으로 변환.
- 파일: `packages/api/src/llm/*`(스트리밍 함수), `chat-engine.ts`, `chat-turn-events.ts`; web `lib/chat-stream.ts`, `components/assistant/message.tsx`.

### Phase E — Mac (A 후 병렬 가능, B와 독립; 3 세션, Swift `--self-check` 필수)

| 세션 | 범위 | 소유 파일 |
|---|---|---|
| **E1 내용 품질** | 블록 마크다운, Sources, StepTrace(SSE), Composer(TextEditor, 칩) | `Assistant/AssistantThread.swift`(분할: `AssistantMessageView.swift`, `ChatMarkdownBlocks.swift`, `ChatSources.swift`, `ChatStepTrace.swift`, `ChatComposer.swift` 신규), 신규 `AppModel+Chat.swift`(AppModel.swift의 chat 부분 이동 — **AppModel.swift 편집은 이 세션만**), `Models.swift`의 Chat 타입, 신규 `SelfCheckChatThread.swift` |
| **E2 ActionCard** | send/reply 카드(+Edit), 기존 ChatMailCard·일정 초안 통일 | `Assistant/ChatMailCard*.swift`, 신규 `Assistant/ChatActionCard.swift`, `SelfCheckChatMailCard.swift` (E1 이후 — `AppModel+Chat.swift` 위에 얹음) |
| **E3 창·메뉴·단축키** | 패널 폭 조절, Assistant 창(`WindowGroup`), History, Assistant 메뉴, Services, 전역 단축키(기본안), 알림 카테고리 | `Assistant/AssistantPanel.swift`, 신규 `Assistant/AssistantWindow.swift`, `Assistant/ChatHistory.swift`; **`AppCommands.swift`·`HotKey.swift`·`KlornApp.swift`(Info.plist NSServices)는 shell 소유 → 항목 추가만 요청** |

### 의존 그래프
```
A ─┬─ B1 ─┬─ B2 ─ C1 ─ C2
   │      └─ D
   ├─ B3 (A6만 필요)
   ├─ B4 (계약만)
   └─ E1 ─ E2 ; E3 (E1과 병렬, 다른 파일)
```

### API 요구 요약 (타 세션 공유)
1. SSE turn 이벤트 + 재접속 재생 + 취소.
2. `metadata.sources` (인용 ref 매핑), `metadata.steps`.
3. 대화 검색·페이지·이름 변경·고정·삭제·자동 제목.
4. PendingAction 초안 PATCH.
5. 다중 컨텍스트(`emailIds[]`, thread, event, briefing).
6. (shell/Windows) `show_banner` open 허용 목록 확장.

---

## 13. 결정 (Top 10)

1. Assistant는 nav 섹션이 아니라 **어디서나 ⌘/Ctrl+J로 여는 오른쪽 패널**이며, 데스크톱 폭에서 내용을 **밀어낸다**(오버레이·FAB 폐지).
2. 넓게 보기(Expanded)는 web은 같은 패널의 전체 폭 모드(`/assistant/chat`), Mac은 표준 **Assistant 창**(⌥⌘J).
3. **모든 메일 근거 답에 출처**: 인라인 `[n]` + Sources 행, 클릭은 패널을 유지한 채 reader에서 인용 메시지로.
4. **단계 스트리밍을 먼저**(도구 진행 이벤트, SSE), 텍스트 토큰 스트리밍은 2단계. 본문은 절대 접지 않는다.
5. **ActionCard 하나**로 보내기·회신·정리·일정, 채팅과 Approvals가 같은 카드·같은 행. 초안은 승인 전 **Edit** 가능.
6. 알림·Quick Ask에서는 **보내기를 승인하지 않는다** — 검토는 맥락이 보이는 메인 창에서.
7. **컨텍스트 칩**으로 무엇이 질문에 붙었는지 보이고 뗄 수 있게; 다중 선택·브리핑·일정도 칩.
8. **대화 기록(Chats)** — 고정·본문 검색·이름 변경·삭제, 모든 플랫폼 같은 목록.
9. Windows: **Quick Ask 창 + Ctrl+Alt+K**(변경 가능, 충돌 시 알림, 토글, 포커스 복귀) + 트레이 "Ask Klorn… / Approvals (n)".
10. Mac: LOCKED를 지키는 기본안(전역 단축키 = 메인 창 패널 포커스, Services, Assistant 메뉴) + web과 동등한 내용 품질(블록 마크다운·send 카드·출처).

## 14. 창업자만 답할 수 있는 질문

1. **Mac Quick Ask 패널**: 2026-10-15 "떠 있는 표면 없음" LOCKED를, *호출할 때만 뜨는* Spotlight형 패널에 한해 풀 것인가? (아니면 기본안: 단축키가 메인 창 패널을 연다.)
2. **전역 단축키**: Windows Ctrl+Alt+K / Mac ⌥⌘K(platform 스펙과 동일)를 기본 ON으로 할 것인가, opt-in(기본 OFF)으로 할 것인가?
3. **phone 진입점**: FAB를 없애고 shell-ia의 탭바 "Assistant" 탭으로 대체해도 되는가? (메일을 보다가 묻는 흐름은 reader 상단바 ✦로 남긴다.)
4. **보내기 승인 생략 옵션**: Claude는 2026-08부터 유료 사용자가 Gmail 보내기 승인을 끌 수 있다. Klorn 채팅은 **항상 카드 승인**을 유지할 것인가? (이 스펙은 유지 전제; vocabulary의 "send는 사전승인 제외"와 일치.)
5. **초안 편집 후 해시**: 편집된 초안의 ActionReceipt를 "승인 시점 최종 내용"으로 계산해도 되는가, 아니면 원본·편집본 둘 다 기록할 것인가?
6. **자동 제목 비용**: 대화마다 저가 모델 호출 1회(사용자 BYOK 비용)를 써도 되는가, 아니면 첫 질문 앞 60자로 충분한가?
7. **대화 보존**: 대화·출처 메타데이터를 얼마나 보존하나(무기한 / 90일 / 사용자 설정)? 삭제 시 즉시 영구 삭제인가?
8. **Expanded on web**: 대화가 길어지면 "채팅 앱"처럼 쓰고 싶은가, 아니면 패널이 주 표면이고 Expanded는 가끔인가? (기본 진입을 어디로 할지 결정.)
9. **Superhuman식 Instant Reply**(메일 아래 답장 3안)를 Assistant 범위로 볼 것인가, Mail(reader) 범위로 넘길 것인가? (이 스펙은 Mail로 넘김 제안.)
10. **"Chats" 라벨**: 대화 기록을 "Chats"로 부르는 것(Activity의 History와 구분)을 vocabulary에 추가해도 되는가?
