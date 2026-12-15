# Klorn 재설계 2026-12 — 통합안 (Synthesis)

5개 영역 스펙을 하나로 묶은 문서다. 세부 근거·경쟁사 분석·와이어프레임은 각 스펙에 있다.
이 문서는 **무엇을 결정했고, 어떤 순서로, 누가 어떤 파일을 만지는지**만 정한다.

| 영역 | 스펙 | 부속 |
|---|---|---|
| 앱 구조·Today·내비게이션 | [shell-ia.md](shell-ia.md) | shell-wireframes.html, shell-research.md |
| 메일 | [mail.md](mail.md) | mail-wireframes.html, mail-competitors.md |
| 캘린더 | [calendar.md](calendar.md) | calendar-research.md |
| Assistant(채팅) | [chat-assistant.md](chat-assistant.md) | chat-assistant-wireframes.html |
| 플랫폼 관례·디자인 시스템 v3·단축키 맵 | [platform-design-system.md](platform-design-system.md) | — |

**충돌 시 우선순위**: 이 문서 > platform-design-system.md §6(단축키 값) > 각 영역 스펙.

---

## 1. 한 문장 원칙

**내용은 Klorn, 크롬(창 틀·메뉴·단축키 modifier·알림·트레이/Dock)은 OS.**
웹은 반응형 웹답게, Windows/Mac 앱은 키보드·창·알림·시스템 통합이 되는 데스크톱 앱답게.

---

## 2. 창업자 결정 (2026-12-15)

| # | 결정 | 무엇을 뒤집나 |
|---|---|---|
| **F1 내비게이션** | 사이드바 최상위 = **Today · Mail · Calendar** (Files는 기존 유지). Assistant는 nav 항목이 아니라 어디서나 **⌘/Ctrl+J 로 여는 오른쪽 패널**(데스크톱은 밀어내기, 폰은 탭). **Approvals + Briefing → Today 상단 "Needs you" + "Brief"**, **Activity → 알림 종의 두 번째 탭**. Admin → 계정 메뉴. 숫자는 하나(`needsYouCount`) | FD-8은 이름만 잠금 → 이름 "Assistant" 유지, 형태만 패널 |
| **F2 메일 기본값** | 데스크톱(Windows·Mac 앱, 웹 ≥1200px + fine pointer)은 **Compact 한 줄 행(36px) 기본**, 웹 600–1199 Default(2줄), 폰 Comfortable(현행). 메일 진입 = **비어 있지 않은 가장 위 레인**(PUSH→MEETING→QUEUE) | productization plan "QUEUE default" 대체 |
| **F3 전역 단축키** | **Quick Ask 작은 창**(Spotlight/Raycast형, 호출 시에만 뜸, Esc/포커스 아웃 시 사라짐). Windows **Ctrl+Alt+K**, Mac **⌥⌘K**, **기본 ON**, 설정에 끄기·키 변경·테스트 버튼. 보내기 승인은 Quick Ask에서 하지 않음(메인 창으로 핸드오프) | FD-5 "떠 있는 표면 없음"을 *호출형 Quick Ask에 한해* 해제 |
| **F4 OS 크롬** | **Windows**: 통합 48px 타이틀바(검색 포함) + Mica, **Snap Layouts 유지가 출하 조건**(검증 실패 시 시스템 타이틀바 + 캡션 색 맞춤으로 폴백). **Mac**: 에스프레소 그라디언트 대신 **macOS 사이드바 머티리얼(vibrancy)**. 내용 영역의 색·글꼴·레인은 세 플랫폼 동일 | 2026-11-13 Mac 에스프레소 크롬 LOCKED 해제 |

### 2.1 나머지 질문 — 스펙 권장안을 기본으로 채택 (플래그 뒤, 되돌릴 수 있음)

| 주제 | 채택 |
|---|---|
| 웹 기본 밀도 | F2에 포함(≥1200 + fine pointer = Compact) — platform Q4 대체 |
| 계정 라벨 | 첫 실행에 "Name your accounts" 한 번(건너뛰면 Gmail 로컬파트/제공자명). 색 스와치 없음(라벨만) |
| Undo send | 10초 기본(설정 5/10/20/30). 영수증은 실제 발송 시점 |
| Done 후 | 다음 메일로 auto-advance |
| Ctrl+F (Windows) | 검색. Forward는 Ctrl+Shift+F/`f` |
| 대화 묶기 | 기본 ON(Threads 필터 → 토글) |
| Reading pane Off | 웹·Windows 옵션으로 제공 |
| Mac 카테고리 축 / 스위처 | 제거 → 계정 facet + 검색 칩 |
| Mac 알림에서 답장 | 초안 저장만(발송 없음) |
| AI 토글 | Settings → Assistant에 Summary / Suggested replies 스위치 |
| 캘린더 기본 보기 | Week(폭 <1000이면 Work week), Mac Year 제거 |
| 이벤트 저장 캘린더 | 출처 메일의 inbox 계정 캘린더 |
| 초대 발송 | 기본 OFF, 켜면 ActionReceipt 대상 |
| Hold / booking link | 이번 범위 밖 |
| Windows 트레이 Up next | ON(기존 트레이 확장) |
| Mac 메뉴바 아이콘 | 옵트인(기본 OFF), 팝오버 아닌 메뉴 |
| 회의 알림 | 10분 Prep + 1분 Join |
| 채팅 보내기 승인 | 항상 카드 승인(생략 옵션 없음), 편집 후 해시 = 승인 시점 최종본 |
| 채팅 자동 제목 | 첫 질문 앞 60자(추가 모델 호출 없음) |
| 대화 보존 | 무기한, 삭제 = 즉시 영구 삭제 |
| Instant Reply 3안 | Mail(reader Brief) 소유 |
| "Chats" 라벨 | vocabulary에 추가 |
| Needs you 범위 | QUEUE 제외(99+ 방지). Mail 배지 = 새 PUSH 점 |
| Graph | 팔레트 전용(사이드바에서 제거) |
| 사이드바 맞춤 | 고정(P3로 미룸) |
| 첫날 정리 제안 | 온보딩에 넣지 않음(Needs you에서 제안만) |
| 계정 필터 단축키 | ⌃⌘1–5 / Ctrl+Alt+1–5 (필터, 스위처 아님) |
| Windows 폰트 | Geist + Pretendard 유지 |
| 아이콘 | `lucide-react` 도입 |
| Windows 토스트 | mail: Later / Done, meeting: Join / Snooze. "Open" 버튼 없음 |
| Windows 메뉴바 | 없음(팔레트 + 우클릭 + 툴팁 단축키 표시) |
| mod+B | 은퇴, mod+J = Assistant |
| 팝아웃 Compose/Reader | Windows에도 제공 |
| Dock/작업표시줄 배지 | `needsYouCount` 하나 |

---

## 3. 구현 순서 (웨이브)

모든 새 동작은 **기본 OFF 플래그** 뒤(CLAUDE.md doctrine). 웨이브가 끝날 때마다 main에 머지하고 다음 웨이브는 최신 main에서 자른다.
**같은 파일을 두 세션이 동시에 만지지 않는다.** 공유가 불가피한 파일(`packages/contract/src/index.ts` 재-export, `docs/product-vocabulary.md`, `lib/locales/*.ts`)은 **추가만**, 키/줄 단위로.

### Wave 1 — 기반 (병렬 5)

| 세션 | 소유 파일 | 완료 조건 |
|---|---|---|
| **W1-tokens-web** | platform §9 T-web 전부(`globals.css`, `components/ui/**` 신규 프리미티브 7종: Tooltip, Kbd, ContextMenu, Checkbox, SplitPane, Toolbar, Dialog + toast 이동, `components/icons/**`, design-token 가드·테스트, design-language 문서) + P-web(`lib/platform.ts`, `app/layout.tsx` pre-paint 스탬프만, `public/manifest.json`) + `lib/hotkeys.ts` **값 표만 §6에 맞춤** | 밀도 토큰(`data-density`), `data-shell/os` 스탬프, `usePlatform()`, 레거시 램프 zero-allowance, 전 CI 녹색 |
| **W1-api-shell** | shell S0: `packages/contract/src/needs-you.ts`(신규), `packages/api/src/routes/today-needs-you.ts`(신규), 플래그 `SHELL_V3`, vocabulary 행 | `GET /api/today/needs-you` + `needsYouCount`, 테스트 |
| **W1-api-mail** | mail Phase A1–A4, A6, A8 (`email-mutations.ts`, `email-replies.ts`, 신규 `mail/send-queue.ts`, `routes/email.ts`, `mail-local-search.ts`, 신규 `routes/notification-actions.ts`, `prisma/schema.prisma` + 마이그레이션(expand-only), `contract/src/email.ts`) | From(linkedInboxAccountId) on compose, 계정 label, Undo send 큐+cancel, `?q=` 연산자, 알림 액션, suggested replies. 플래그 `MAIL_V3` |
| **W1-api-calendar** | calendar Phase 0 (`contract/src/calendar.ts`, `routes/calendar.ts`, 신규 `calendar-freebusy.ts`, 신규 `email-scheduling.ts`, `pim/calendar-providers/*`) | calendars 목록, calendarRef/tz/attendees/sendInvites, `/next`, freebusy, scheduling. 플래그 `CALENDAR_V2`, `SCHEDULING_PANEL` |
| **W1-api-chat** | chat Phase A1–A7 (`chat-engine.ts`, 신규 `chat-turn-events.ts`, `chat-sources.ts`, `chat-title.ts`, `routes/chat-conversations.ts`, `routes/chat-pending-actions.ts`, `contract/src/chat.ts`) | SSE 단계 스트림+재접속+취소, sources, 기록 검색/이름변경/삭제, 초안 편집. 플래그 `CHAT_STEPS_ENABLED`, `CHAT_SOURCES_ENABLED`, `CHAT_DRAFT_EDIT_ENABLED` |

`prisma/schema.prisma`는 W1-api-mail만 수정한다(다른 API 세션이 컬럼이 필요하면 mail 세션 PR 머지 후 다음 웨이브에서).

### Wave 2 — 화면 (W1 머지 후, 병렬)

| 세션 | 소유 | 근거 |
|---|---|---|
| **W2-web-shell** | shell S1+S3+S4+S7 (사이드바·레일·탭바·app-shell RightPanelSlot·알림 종·팔레트 프레임) | shell-ia §11 |
| **W2-web-today** | shell S2 (`app/today/**`: Needs you, Brief, first-run) | shell-ia §11 |
| **W2-web-settings** | shell S5+S6 (`app/settings/**`, billing/usage 리다이렉트, onboarding) — Density 행 포함 | shell-ia §11 |
| **W2-web-mail** | mail W1→W4 순차 (행/밀도, 리스트 셸·레인, Reader Brief, Compose) | mail §12 |
| **W2-web-calendar** | calendar Phase 1→2→3 순차 | calendar §11 |
| **W2-web-chat** | chat B1→B2→B3 순차 (패널은 shell의 RightPanelSlot에 꽂음) | chat §12 |
| **W2-mac-chrome+tokens** | platform T-mac + N-mac-chrome (vibrancy 사이드바, 토큰) | platform §8.2 |

### Wave 3 — 연결·네이티브 (W2 머지 후)

| 세션 | 소유 |
|---|---|
| **W3-web-keys** | mail W5→W6→W7 (액션 레지스트리, 우클릭, DnD, 검색) + chat B4 진입점 |
| **W3-win** | `apps/desktop-win/src-tauri/**` 전부 **한 세션 순차**: W-1 기반 → W-2 타이틀바+Mica → W-3 트레이/배지/Up next → W-4 토스트 액션 → W-5 팝아웃 → W-6 전역 키 + Quick Ask 창(+ 웹 `/assistant/quick`) |
| **W3-mac-shell** | shell M1–M4 + mac 메뉴/단축키(§6) + Quick Ask 패널 |
| **W3-mac-mail** | mail M1–M6 |
| **W3-mac-cal+chat** | calendar Phase 5 → chat E1–E3 |

### Wave 4 — 플래그 켜기·정리

창업자 계정(ROLLOUT_COHORT)에서 플래그 ON → 실사용 확인 → 기본 ON → 구 경로 삭제, design-token baseline 0.

---

## 4. 모든 세션 공통 규칙

- 각자 **자기 worktree·브랜치**, 자기 소유 파일만. 커밋은 영어, PR 본문은 `## Summary / ## Type / ## Checklist / ## Test plan`.
- 푸시 전에 로컬에서 CI Lint 잡 스크립트 전부 + 관련 vitest + `tsc --noEmit` 통과. Windows 체크아웃의 CRLF 때문에 로컬 `biome check`의 format 오류는 무시하고 `biome lint` + organizeImports만 본다.
- WCAG 2.2 AA: 대비 측정, 포커스 링, reduced-motion, forced-colors.
- 새 텍스트는 en/ko/zh 로케일 + i18n parity.
- send/delete/forward/초대 발송은 ActionReceipt 바닥을 지난다. 알림·Quick Ask에서는 승인하지 않는다.
- 멀티 인박스: linked account id를 끝까지 전달.
