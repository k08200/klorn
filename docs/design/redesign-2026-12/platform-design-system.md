# Platform conventions & Design System v3 — 리서치 + 스펙

Status: **DRAFT for founder review** (2026-12-14, session `design-platform`).
Base: `main` @ `a6857cd`. 이 문서는 RESEARCH + SPEC 단계 산출물이며 코드는 바꾸지 않았다.

Sibling specs (같은 폴더, 각 세션 소유): `chat-*.md` (design-chat), `mail-*.md`
(design-mail), `calendar-*.md` (design-calendar), `shell-ia.md` (design-shell).
이 문서가 소유하는 것: **토큰/프리미티브 레이어, 플랫폼별 적응 규칙, 공용 단축키 맵(§6)**.
다른 영역 문서는 단축키를 §6의 `id`로 참조하고, 새 키는 §6.5 예약 범위 안에서만 추가한다.

Supersedes / amends: `docs/design/design-language-v2.md`(v2 값은 그대로 유지하고 v3는
**밀도 축·플랫폼 축·누락 토큰**을 더한다), `docs/design/productization-plan.md` §2–§3 (키맵 부분).

---

## 0. 한 줄 원칙 (Core principle)

> **Content is Klorn, chrome is the OS.**
> 메일 행·레인 칩·카드·타이포·색은 세 플랫폼에서 **같은 Klorn**이고,
> 창 테두리·메뉴·단축키 수식어·알림·트레이/Dock·설정 위치·드래그앤드롭은
> **그 OS 사람이 기대하는 방식**을 따른다.

근거: Apple HIG는 "플랫폼 관례를 따르면 사용자가 이미 아는 것을 재사용한다"고, Fluent 2는
Windows 11 앱이 Mica·타이틀바·키보드 가속키를 시스템과 일관되게 쓰라고 권한다(§1 출처).
Linear·Slack·Notion·Figma 모두 **콘텐츠는 동일, 셸(타이틀바·메뉴·트레이·알림)만 OS별**로
다르게 만든다(§1.4). 반대로 "웹 페이지를 창에 넣은 것"처럼 보이게 하는 주범은
(1) 브라우저식 밀도(44px 행, 큰 여백), (2) 네이티브 메뉴·컨텍스트 메뉴 부재,
(3) OS와 안 맞는 단축키, (4) 창 크롬과 앱 캔버스의 이음매, (5) 알림이 앱 안에만 있는 것이다.
현재 Windows 앱은 다섯 가지 모두에 해당하고(§2.3), Mac 앱은 (1)·(4) 일부만 남았다(§2.4).

### 0.1 Top 10 decisions (요약)

1. **Content is Klorn, chrome is the OS** — 색·타입·반경·레인은 세 플랫폼 동일, 창 크롬·메뉴·키 수식어·알림·트레이/Dock·설정 위치는 OS 관례(§0, §4).
2. **v3 = v2 값 유지 + 밀도 축**: `comfortable`(web 기본, 모든 touch) / `compact`(Windows·Mac 기본, web opt-in). `pointer: coarse`면 항상 44px(§3.3).
3. **레거시 토큰 은퇴**: slate 램프·`tier-auto`·`brand-cream`·`motion-enter/exit`를 zero-allowance 가드로 burn-down. 레인 다크 칩 잉크를 웹 값으로 3플랫폼 통일(§3.1).
4. **누락 프리미티브 7종을 먼저**: Tooltip·Kbd·ContextMenu·Checkbox·SplitPane·Toolbar·Dialog — "키보드 파워유저" 체감의 핵심(§3.8).
5. **`<html data-shell data-os data-density>`** pre-paint 스탬프 + `usePlatform()` 하나로 플랫폼 감지. 컴포넌트는 분기 대신 토큰(§4.1).
6. **공용 단축키 맵 §6이 단일 진실원**: bare-key 트리아지는 전 플랫폼 공통, chord는 Windows=Outlook / Mac=Mail.app 관례; 형제 스펙 충돌 11건 조정(§6.6). `mod+J` = Assistant, `mod+B` 은퇴.
7. **Windows W-1 기반 공사 먼저**: window-state, `dragDropEnabled:false`, WebView2 브라우저 키 끄기, **최소 폭 480**(Snap zone), F5 = refetch(§8.1).
8. **Windows에 메뉴바를 두지 않는다**: 팔레트 + 컨텍스트 메뉴 + 툴팁 키 힌트. 커스텀 타이틀바/Mica는 Snap Layouts 보존이 검증될 때만(W-2, Q1).
9. **전역 단축키 기본값은 하나** (`global.summon` Ctrl+Alt+K / ⌥⌘K). Space·수식키 더블탭은 한/영 IME 충돌로 금지, 선점 감지 불가라 설정에 테스트 UI(§6.1).
10. **구현 순서 T → P → N, src-tauri는 한 세션**: 토큰/프리미티브(웹·Mac·모바일 3병렬) → 플랫폼 감지 → 네이티브·영역 병렬. 네 스펙이 건드리는 `tray.rs`/`banner.rs`/`capabilities`는 N-win 한 세션이 순서대로(§9).

---

## 1. Research (with citations)

> 출처 URL은 §9 Sources에 번호로 모았다. 본문 `[S#]`는 그 번호다.

### 1.1 macOS (Apple HIG)

| Topic | 요지 | Klorn 적용 |
|---|---|---|
| Sidebars | 계층은 2단계 이하, SF Symbols 사용; macOS에선 View 메뉴의 Show/Hide Sidebar(상태 반영 제목) 또는 토글 버튼을 제공하고 기본 숨김 금지, 좁을 때 자동 접힘은 허용 [S1]. AppKit material `.sidebar` [S8]. 단축키는 HIG에 없음 — SwiftUI `SidebarCommands` 기본값을 쓴다 [S11] (Apple Support 문서끼리도 ⌃⌘S/⌥⌘S가 엇갈림 [S1]) | View ▸ Show/Hide Sidebar 추가(`SidebarCommands`). 계정 틴트 크롬(founder 2026-11-13 LOCKED)은 유지 → §7 Q3 |
| Toolbars | leading = 뒤로·사이드바 토글·타이틀, center = 자주 쓰는 컨트롤(overflow로 접힘), trailing = inspector 버튼·**검색 필드**·More. 그룹 3개 이하, **모든 툴바 항목은 메뉴 바 명령으로도 존재해야 함** [S2] | 툴바에 `NSSearchToolbarItem` 추가(⌘F 포커스). 테마 토글·벨·Assistant 버튼이 메뉴에도 있는지 점검 |
| Menu bar | 표준 순서 App·File·Edit·Format·View·(앱 메뉴)·Window·Help. View 메뉴 필수, show/hide 항목 제목은 현재 상태 반영 [S3] | Window·Help 메뉴 보강, Message·Go 유지 |
| Keyboard | ⌘, ⌘W ⌘Q ⌘H ⌘M ⌘F ⌘N ⌘Z 재정의 금지; 커스텀은 가장 잦은 명령에만, ⌘ 우선·⇧ 보조·⌥ 드물게·⌃ 피함; 표기 순서 ⌃⌥⇧⌘ [S4] | §6 맵이 표준과 충돌하지 않게 설계. 레인 이동 ⌃⌘1–5(현행)는 ⌃ 사용 예외 — Mission Control 충돌 회피 근거 있음(`AppCommands.swift:162-170`) |
| Menu bar extras | 앱이 비활성일 때도 자주 쓰는 기능만, 사용자가 Settings에서 켜도록, Dock 메뉴도 함께 [S5] | **founder 2026-10-15 LOCKED로 제거됨**. 재도입하지 않음. Dock 메뉴는 추가 가능 |
| Notifications | 최대 4개 액션, 짧은 Title Case, 비파괴 우선, **"앱만 여는" 액션 금지**, 텍스트 입력 액션(`UNTextInputNotificationAction`) 지원 [S6] | 이미 Reply/Later/Done/Join 존재(`BannerActions.swift:36-53`). Reply를 텍스트 입력 액션으로 → §8.2 M-5 |
| Settings | ⌘, 로 열고, **창 툴바에 설정 버튼을 두지 않음**, 비커스터마이즈 툴바 탭, 마지막 탭 복원 [S7] | 존재(`KlornApp.swift:310`), 유지 |
| Materials | Liquid Glass/material은 컨트롤·내비게이션 레이어(사이드바 포함)에만, 콘텐츠 레이어엔 쓰지 않음 [S8] | 콘텐츠 영역은 불투명 유지 |
| SF Symbols | 사이드바·툴바 아이콘은 SF Symbols(비트맵 대신) [S9][S1] | §3.7 아이콘 매핑표 |
| Typography | SF Pro, 기본 13pt, 최소 10pt, macOS는 Dynamic Type 미지원 [S10] | Mac body 13 유지 (v2와 일치). Klorn 하한은 더 엄격하게 11pt |
| NavigationSplitView / inspector | 2–3열, `.inspector`(trailing), `SidebarCommands` [S11] | 커스텀 split 유지 근거(`MainShell.swift:6-13`)는 타당. Assistant 패널은 inspector 관례(⌘J는 이미 학습됨, 유지) |
| macOS 26 (Liquid Glass) | 사이드바가 glass 레이어에 뜬다; 툴바·split view의 **커스텀 배경 제거**, scroll edge effect, sidebar+inspector는 split view 사용 권장 [S12] | 계정 틴트 그라디언트 크롬은 이 지침과 정면 충돌 → §7 Q3 |

### 1.2 Windows 11 / Fluent 2

| Topic | 요지 | Klorn 적용 |
|---|---|---|
| Title bar | 32px 기본 / 검색·프로필 포함 시 48px, 아이콘 16px, 비활성 창은 흐리게, 더블클릭=최대화, 우클릭=시스템 메뉴 [S13] | W-2: 커스텀 48px 타이틀바(검색 포함) — Snap Layouts 보존 조건부 |
| Mica | 오래 열려 있는 창의 **기반 레이어**에 한 번, 타이틀바까지 보이게; 콘텐츠는 그 위 레이어. 비활성 창·투명도 끔·배터리 절약·Win10에선 단색으로 폴백 [S14] | 사이드바+타이틀바 영역만 Mica, 콘텐츠는 불투명 surface. 텍스트 대비는 **폴백 단색**에서도 측정 |
| NavigationView (Left) | `Auto`: ≥1008px Left(펼침), 641–1007 LeftCompact(아이콘), 그 아래 LeftMinimal [S15] | v2 device class(≥840 사이드바, 600–839 rail)와 구조는 같고 경계값만 다름 — v2 유지 |
| Toasts | 버튼 최대 5개(컨텍스트 메뉴 항목 포함), `hint-inputId`로 quick reply 입력, 버튼은 foreground 또는 **protocol 활성화**; Windows App SDK에선 버튼 클릭이 항상 앱을 foreground로 띄움(백그라운드 활성화는 UWP 전용) [S16] | 버튼별 `klorn://` URI로 Later/Done → W-4 (Klorn이 창을 띄우지 않고 처리 — 실기 검증 필요). Quick reply 입력은 보류 |
| Keyboard accelerators | 공통 목록: Ctrl+N, Ctrl+F, F3, **F6/Shift+F6 창 영역 순환**, F5·Ctrl+R 새로고침, Ctrl+W, Ctrl+E(검색) 등. **Ctrl+, 는 Windows 표준 아님**. 툴팁·메뉴 라벨에 가속키 표시 [S17] | §6: F6 pane 순환, 툴팁 Kbd. Ctrl+R은 Windows 일반 관례로 새로고침이지만 **메일 앱 관례(Outlook) Reply**를 택함 |
| Snap layouts | 커스텀 타이틀바는 최대화 영역이 `WM_NCHITTEST`에 `HTMAXBUTTON`을 돌려줘야 flyout 유지; **최소 창 폭 ≤500 effective px(이상적으로 ≤330)** 이어야 zone snap 가능 [S18] | 현 최소 폭 760(`tauri.conf.json:18`)은 snap zone을 막는다 → W-1에서 ≤500으로 낮추고 좁은 폭은 v2 phone/rail 레이아웃이 받음 |
| Type ramp / shape | Segoe UI Variable: Caption 12/16, Body 14/20, Subtitle 20/28, Title 28/36 …; 모서리 컨트롤·툴팁 4, 창·플라이아웃·다이얼로그 8, 스냅/최대화 시 0 [S19] | 밀도 compact의 body 14/20이 Fluent Body와 일치. 폰트는 founder LOCKED(Geist+Pretendard) 유지 → §7 Q2 |

### 1.3 Tauri v2 on Windows — 가능/불가능

| Capability | 가능? | 메모 |
|---|---|---|
| Custom title bar | ✅ `decorations: false` + `data-tauri-drag-region`(자식에도), 권한 `core:window:allow-start-dragging/minimize/toggle-maximize/close`; 터치·펜은 CSS `app-region: drag` [S20] | HTML 캡션 버튼은 `HTMAXBUTTON`을 줄 수 없어 **Snap Layouts flyout을 잃는다** [S18]. 커뮤니티 플러그인(decorum / snap-layout)이 투명 네이티브 overlay로 보존하지만 비공식·Win11 전용·`:hover` 미발화 [S20]. `titleBarStyle: Overlay`는 macOS 전용 [S21] |
| Mica / Acrylic | ✅ `windowEffects`는 **투명 창 필수**; `mica`/`micaDark`/`tabbed`는 Win11 전용, `acrylic`은 리사이즈 성능 나쁨; `noRedirectionBitmap`이 흰 플래시 완화 [S21] | 원격 웹앱이 배경을 투명하게 칠해야 보임 → `data-shell=tauri` CSS 분기 |
| Tray + menu | ✅ (`tray-icon` feature) — 이미 사용 중, 좌클릭 메뉴 끔(`tray.rs:176`) [S22] | 메뉴 항목 확장(W-3) |
| Global shortcut | ✅ `register/unregister/isRegistered`; **다른 앱이 선점하면 핸들러가 안 불리고 감지도 불가** [S23] | Rust에서만 등록, 원격 origin에 권한 부여 금지. 선점 감지 불가 → Settings에 "작동 안 하면 다른 키로" 안내 + 변경 UI |
| Notification action buttons | ⚠️ 플러그인 문서: Actions API는 모바일 전용, Windows는 설치된 앱에서만 동작; 2.6.0 changelog는 데스크톱 액션 보고 추가 — Windows 렌더링 미확인 [S24] | 플러그인 대신 이미 `banner.rs`가 WinRT XML을 직접 post → `<actions>` 추가로 해결 |
| Deep link | ✅ 설치 시 스킴 등록, URL은 새 프로세스 argv → single-instance(`deep-link` feature)로 기존 인스턴스 전달 [S25] | 현행과 일치. 입력은 화이트리스트 파싱 유지(`toast_link::parse`) |
| Multi-window | ✅ Rust `WebviewWindowBuilder` / JS `new WebviewWindow`(JS는 `core:webview:allow-create-webview-window` 필요, 기본 미포함); 보안 경계는 window **label** 단위 [S26] | 팝아웃 Compose/Reader(W-5)는 Rust 명령으로 생성 — 원격 origin에 창 생성 권한 주지 않음 |
| Native menus | ✅ Windows에선 `Menu`가 창별 메뉴바(`setAsWindowMenu`), `Menu.popup` 컨텍스트 메뉴, `CmdOrCtrl+…` accelerator [S27] | Windows에선 메뉴바를 **두지 않는다**(§7 Q8). 컨텍스트 메뉴는 웹 프리미티브로 통일 → §5 |
| Window state | ✅ `tauri-plugin-window-state`, 창은 `visible:false`로 만들어 플래시 방지(현행과 일치) [S28] | 크기·위치·최대화 복원(W-1) |
| Taskbar badge / overlay | ⚠️ `setBadgeCount`는 **Windows 미지원 → `setOverlayIcon` 사용**; 진행률 `setProgressBar` [S29] | 배지 수(Q11)를 overlay 아이콘으로(W-3) |
| Updater | ✅ 서명 필수(`pubkey`), HTTPS, Windows installMode passive/basicUi/quiet [S29] | 셸 업데이트만 해당(웹은 라이브) — 코드 서명 결정과 묶임 |
| Drag & drop | ⚠️ "Windows에서 프론트엔드 HTML5 DnD를 쓰려면 `dragDropEnabled`를 꺼야 한다" [S30] | 첨부 드롭(웹 HTML5)을 위해 `dragDropEnabled: false` — W-1 필수 |
| Jump lists | ❌ Tauri API 없음(미확인); WinRT JumpList는 패키지 ID 필요, Win32 `ICustomDestinationList`는 직접 구현 [S29] | 생략 |
| WebView2 browser keys | ⚠️ `AreBrowserAcceleratorKeysEnabled` 기본 true → Ctrl+R/F5(새로고침), Ctrl+P, Ctrl+F 등 활성 [S31] (이번 세션에서 미검증) | Ctrl+R이 **reload**면 Reply와 충돌 → W-1에서 끄기. Tauri가 이 설정을 노출하는지 확인 필요 |

### 1.4 Responsive web / PWA

- `display_override: ["window-controls-overlay"]` + `env(titlebar-area-*)`로 설치형 PWA가 타이틀바 영역을 쓸 수 있다 [S32]. → 웹 설치형은 **우선순위 낮음**(Windows 사용자는 Tauri 앱으로 유도).
- Badging API `navigator.setAppBadge()` (설치형 PWA) [S33] → 웹 설치형에 PUSH 수 배지.
- `prefers-color-scheme` / `prefers-reduced-motion` / `prefers-contrast` / `forced-colors`(Windows High Contrast) [S34] — 현재 `forced-colors` 대응 0건.
- 밀도는 뷰포트 폭이 아니라 `pointer: coarse|fine` + 셸로 정한다 [S35] — 이미 `pointer-coarse:` 변형 사용 중(`button.tsx:61-66`).

### 1.5 Cross-platform products — 무엇이 OS별로 다른가

| Product | 관찰 [출처] | Klorn이 가져갈 것 |
|---|---|---|
| Linear | Mac·Windows 데스크톱 앱; 데스크톱에 뒤/앞 버튼(⌘←/⌘→)을 "웹 버전에 가깝게" 추가, 멀티윈도(⌘N/⌘W) [S36] (커스텀 타이틀바·Electron 여부는 미확인) | 데스크톱 전용 = 히스토리 내비·멀티윈도. 키 힌트 상시 노출 |
| Notion | ⌘/Ctrl+T 새 탭은 "desktop apps only", 탭 시스템은 Mac·Windows 공통 [S37] | 데스크톱에서만 의미 있는 기능(창/탭)만 데스크톱 전용 |
| Slack | Windows는 창을 닫아도 알림 영역에서 계속 실행(설정으로 끔); 배지는 Mac Dock / Windows 작업표시줄·트레이 [S38] | 현행 close-to-tray 일치. overlay 배지 추가 |
| Figma | 열린 파일 = 내비게이션 바의 탭(고정·음소거), 데스크톱은 설치 폰트 직접 사용 [S39] | 데스크톱 전용 기능은 "OS 통합" 한정 |
| Spotify | 네이티브 셸이 CEF로 **웹 플레이어와 공유하는 웹 UI**를 띄움 [S40] (Windows 커스텀 타이틀바는 미확인) | Klorn Windows와 같은 구조 — 웹 UI 공유 자체는 "웹 같음"의 원인이 아니다 |
| Superhuman | ⌘K/Ctrl+K가 모든 명령·단축키로 가는 길, 팔레트가 단축키를 가르친다, 100ms 규칙 [S41] | §6: bare-key 트리아지 + 팔레트·메뉴·툴팁에 키 표시 |
| Raycast | Windows 버전, 설정에서 핫키를 Windows 키로 대체 가능 [S42] (Alt+Space 기본값은 2차 출처) | 전역 런처는 opt-in + 변경 가능 |
| ChatGPT desktop | Windows Alt+Space companion 창(설정에서 변경, 다른 앱이 쥐고 있으면 실패), Mac ⌥Space Chat Bar [S43] | Quick Ask 후보 — 충돌 알림 필수 |
| Claude desktop | Quick Entry: 기본 ⌥ 더블탭, ⌥Space·커스텀 가능, **Mac 전용** [S44] | 수식키 더블탭은 IME 충돌 → 채택 안 함 |
| Arc | Windows 버전을 Swift로 작성해 Mac 코드 대부분 공유, 2024-04-30 출시 [S45] (2차 출처) | "네이티브 느낌"은 기술 스택보다 크롬·키·밀도에서 나옴 |

---

## 2. Audit (main @ a6857cd)

### 2.1 Web tokens — `packages/web/src/app/globals.css`

| # | Finding | Ref |
|---|---|---|
| T1 | v2 토큰(ink/ink-2/ink-3, hairline)과 **레거시 램프**(ink-strong/soft/mid/dim/muted, line/line-soft/line-strong)가 공존. 의미가 겹쳐 같은 화면에서 섞임 | `globals.css:49-74`, `:178-192` |
| T2 | 레인 색이 3벌: `--tier-*-ink`(테마 전환), `--tier-*-chip-ink`, `@theme`의 정적 `--color-tier-*`(다크 값 고정) | `:108-122`, `:211-222`, `:367-377` |
| T3 | 은퇴한 AUTO 레인 토큰 잔존(`--tier-auto-ink`, `--color-tier-auto`) — CLAUDE.md "never emit" | `:125`, `:223`, `:377` |
| T4 | 구 브랜드 잔재: `brand-cream`, `accent-light/muted/dim` 정적 값 | `:340-349` |
| T5 | 모션 토큰 이중화: v2 `state/move/sheet` + P1 `enter/exit` | `:157-162` |
| T6 | 밀도 축 없음. 폰 브레이크포인트에서만 타입 축소 | `:588-597` |
| T7 | `forced-colors` / `prefers-contrast` 대응 0건 | (grep 0) |
| T8 | 포커스 링이 토큰이 아니라 `.focus-ring` 유틸 + `focus-visible:` 144곳 개별 지정 | (grep) |
| T9 | zh 로케일이 `--font-sans`를 통째 재정의 → Pretendard가 뒤로 밀림 | `:948-951` |

### 2.2 Web components — `packages/web/src/components/ui/*`

- 23개 프리미티브. Button은 v2를 잘 따름: 36px(fine)/44px(coarse), chip 28+32 hit (`button.tsx:61-73`).
- **Menu 항목이 포인터와 무관하게 `min-h-11`(44px)** → 데스크톱에서 메뉴가 웹 모바일처럼 큼 (`menu.tsx:84`). trigger는 coarse 분기 있음(`:187-191`).
- **없는 프리미티브**: Tooltip(`role="tooltip"` 0건), ContextMenu(`onContextMenu` 0건), Kbd(키캡), Checkbox, SplitPane/Resizer, Toolbar, Dialog(현재 `confirm-dialog.tsx`, `compose-modal.tsx` 등 개별 구현), Popover(menu 내부 전용).
- 아이콘: 라이브러리 없음, 인라인 `<svg>` 93곳 → 크기·stroke 불일치.
- 하드코딩 색 52곳(`#xxxxxx` in tsx), arbitrary size 47곳, 원시 팔레트 `bg-slate-*` 등 77곳 (가드 baseline으로 감소 중).
- `dark:` 변형 9곳뿐 — 다크는 변수 스왑으로 동작(좋음).
- PWA manifest가 **구 브랜드·구 어휘**: `theme_color #d8a45d`(금색), `background_color #10100d`, `start_url /chat`, "decision queue", "New decision thread" (`public/manifest.json:2-41`).

### 2.3 Windows — `apps/desktop-win` (Tauri v2, 0.3.0)

있음: single-instance, opener(OAuth), WinRT 토스트 + `klorn://` protocol 클릭(Action Center 포함), close-to-tray, autostart(opt-in), OS 테마 배경색 (`main.rs:1-21`, README). 보안 capability는 매우 잘 좁혀져 있음(`capabilities/default.json`).

없음/문제:

| # | Gap | Ref |
|---|---|---|
| W-a | 기본 Windows 타이틀바(흰/검은 시스템 바) + 웹 캔버스 → 이음매 2단. Mica 없음 | `tauri.conf.json:10-21` |
| W-b | 창 크기·위치 복원 없음(매번 1200×800) | 동 |
| W-c | `dragDropEnabled` 미설정 → 기본값이 HTML5 드롭을 가로챔(파일 첨부 드롭 불가 가능성) | 동 |
| W-d | WebView2 브라우저 가속키(Ctrl+R/F5 새로고침, Ctrl+P, Ctrl+Shift+I 등) 그대로 | 동 |
| W-e | 트레이 메뉴 2개(Open/Quit)뿐. 미읽음 PUSH 수·Compose·Pause notifications 없음 | `tray.rs:167-196` |
| W-f | 토스트에 버튼 없음(README "No Reply / Later buttons" — 근거가 "toast 하나에 URI 하나"인데, **액션별로 다른 protocol URI를 줄 수 있다** [S16]) | README "No Reply / Later buttons" |
| W-g | 작업표시줄 배지/overlay 없음, 전역 단축키 없음, 멀티윈도 없음 | — |
| W-h | 웹이 Windows 셸임을 `__TAURI_INTERNALS__`로만 앎 → CSS에서 분기 불가(속성 없음) | `lib/native/shell.ts:36-41` |
| W-i | 단축키 표시는 `isApplePlatform()`으로 ⌘/Ctrl만 분기 | `lib/platform.ts:9-30` |

### 2.4 Mac — `apps/desktop-mac` (SwiftUI + AppKit)

이미 네이티브: 단일 메인 창 + Dock(`.regular`), `NSToolbar .unifiedCompact` + 투명 타이틀바(`MainWindow.swift:298-312`), `Settings` scene + grouped Form(`KlornApp.swift:310`, `PreferencesView.swift:47-53`), 메뉴 `.commands`(New/Find/Message/Go, `AppCommands.swift:237-263`), 알림 카테고리 Reply/Later/Done/Join(`BannerActions.swift:36-53`), Compose 별도 창(`Mail/ComposeWindow.swift:95-109`), 로그인 항목·Dock 배지.

| # | Gap / inconsistency | Ref |
|---|---|---|
| M-a | 툴바에 검색 필드 없음(테마 토글·벨·Assistant만). HIG는 툴바 trailing 검색 | `MainWindow.swift:15-18` |
| M-b | 사이드바 접기(⌃⌘S / View ▸ Hide Sidebar) 없음; 사이드바 폭 220 고정 | `Shell/MainNav.swift:78` |
| M-c | Window·Help 메뉴 보강 없음; 섹션 키 ⌘1–4는 있으나 web의 `g t` 계열과 이름 매핑이 문서화 안 됨 | `AppCommands.swift:172-190` |
| M-d | 컨텍스트 메뉴(우클릭) 사용 여부가 화면마다 다름 — Mac 사용자는 행 우클릭을 기대 | (화면별) |
| M-e | 토큰 밖 폰트 크기: 8pt·9pt(캘린더), 10.5pt(`Controls.swift:48`), `Typo.micro` 10pt — v2 "retire 10px" 위반 | `Calendar/CalendarScreen.swift:315,384`, `Calendar/EventRows.swift:68,76`, `Theme.swift:241` |
| M-f | 다크 칩 잉크가 웹과 다름: MEETING `#A5B4FC`(Mac) vs `#C7D2FE`(web), QUEUE `#FBBF24` vs `#FCD34D` | `Shared/DesignTokens.swift:17-22` vs `globals.css:218-221` |
| M-g | 크롬이 따뜻한 에스프레소 틴트 그라디언트(Mac 전용) — 웹/Windows 캔버스 `#0A0A0B`와 다른 정체성 | `Shared/EditorialTokens.swift:60-80` |
| M-h | 앱 내 테마 토글이 툴바에 있음(Mac 관례상 비표준, 하지만 founder 2026-11-13 LOCKED) | `Shell/ThemeToggle.swift:3-6` |
| M-i | 알림 Reply 액션이 `.foreground`(앱을 염) — 텍스트 입력 액션이 아님 | `BannerActions.swift:37-38` |
| M-j | 커스텀 split이라 macOS 26 glass 사이드바 자동 적용 대상 아님 | `Shell/MainShell.swift:6-13` |

### 2.5 Cross-cutting

- 키맵 레지스트리(`lib/hotkeys.ts`)는 웹 단일 진실원으로 훌륭하나 Mac `MenuRules`와 **id 공유가 없다**. 예: Reply = web `r` / Mac ⌘R, 레인 이동 = web `1–5` / Mac ⌃⌘1–5, 섹션 = web `g t/m/c` / Mac ⌘1–4, Assistant = web `mod+b`(briefing) / Mac ⌘J.
- CRLF/토큰 baseline 문제는 범위 밖(지시대로 제외).

---

## 3. Design System v3 — 결정

v3 = **v2 값 유지** + (a) 밀도 축, (b) 셸/OS 축, (c) 누락 토큰(focus, selection, state, forced-colors), (d) 레거시 램프 은퇴 계획, (e) 프리미티브 보강.
값의 단일 진실원은 여전히 이 문서 표 + 플랫폼별 가드 테스트(v2 방식 유지; 생성기 도입은 하지 않음 — 세 코드베이스가 각자 테스트로 고정하는 현재 방식이 잘 작동 중).

### 3.1 Color

**Neutrals / accent** — v2 그대로 (canvas `#FAFAFA/#0A0A0B`, surface `#FFF/#141416`, raised `#FFF/#1C1C1F`, ink `#0B0D12/#F4F4F6`, ink-2 `#3B4250/#A2A2AD`, ink-3 `#5B6270/#8E8E9A`, accent `#0369A1/#38BDF8`, hairline `.08`, control hairline `.14`).

**새 시맨틱 토큰 (v3 추가)**

| Token | Light | Dark | Use |
|---|---|---|---|
| `hover` | ink 4% (`rgba(11,13,18,.04)`) | white 6% | 행·아이콘 버튼 hover (현재 `--surface-hover` 고정색 → 오버레이로, 어떤 surface 위에서도 동작) |
| `pressed` | ink 8% | white 10% | press |
| `selected` | accent 10% wash | accent 18% wash | 선택된 행/사이드바 항목 |
| `selected-strong` | accent solid | accent solid | 다중 선택 체크, 포커스된 선택 행의 3px 리딩 바 |
| `focus` | accent, 2px ring + 2px offset (canvas색) | 동일 | **모든** focus-visible (→ `.focus-ring` 하나로) |
| `scrim` | `rgba(10,14,20,.40)` | `rgba(0,0,0,.55)` | 시트/팔레트 뒤 |
| `state-ok/warn/danger/info` ×(bg, line, ink) | 현행 `globals.css:91-134` 값 승격 | 현행 `:199-229` | 상태 — 레인 색과 혼동 금지 |

**Lanes** — 한 테이블, 세 플랫폼 동일(Mac M-f 수정):

| Lane | Dot/ink L | Dot/ink D | Chip ink L | Chip ink D |
|---|---|---|---|---|
| PUSH | `#BE123C` | `#FB7185` | `#9F1239` | `#FDA4AF` |
| MEETING | `#4F46E5` | `#818CF8` | `#4338CA` | `#C7D2FE` |
| QUEUE | `#B45309` | `#FBBF24` | `#92400E` | `#FCD34D` |
| INFO | `#0E7490` | `#22D3EE` | `#155E75` | `#A5F3FC` |
| SILENT | `#57534E` | `#A8A29E` | `#57534E` | `#A8A29E` |

웹 다크 값이 기준(AA 측정치가 `globals.css`에 주석으로 있음). Mac `DesignTokens.swift`를 웹에 맞춘다. 칩 wash = dot 12%(L) / 18%(D).

**Forced colors (Windows High Contrast)** — `@media (forced-colors: active)`: 레인 칩은 텍스트 라벨이 이미 있으므로 색을 버리고 `CanvasText` 테두리 1px; 선택 행은 `Highlight`/`HighlightText`; 포커스 링 `Highlight`; 장식 그라디언트·그림자 제거. Mac은 "Increase Contrast"에서 hairline `.14 → .24`.

**Retire (v3 Phase T)**: 레거시 램프(`ink-strong/soft/mid/dim/muted`, `line*`, `surface-hover/inset/raised(slate)`), `tier-auto*`, `brand-cream*`, `accent-light/muted/dim`, `--motion-enter/exit`. 가드 스크립트에 zero-allowance 규칙을 추가해 신규 사용을 막고 기존은 baseline으로 burn-down.

### 3.2 Type

역할(role)은 v2와 동일. **밀도별 값**을 추가:

| Role | Web comfortable (px) | Desktop compact (px, Win/Tauri·web opt-in) | Mac (pt) | Phone (px) | Weight |
|---|---|---|---|---|---|
| page | 34/40 | 26/32 | 28 | 30 | 650 (−0.025em) |
| title | 22/28 | 20/26 | 22 | 21 | 650 |
| head | 17/24 | 15/22 | 15 | 17 | 600 |
| body | 15/22 | 14/20 | 13 | 16 | 400 |
| label | 13/18 | 13/18 | 12 | 14 | 500 |
| meta | 13/18 | 12/16 | 12 | 14 | 400 |
| caption | 12/16 | 12/16 | 11 | 13 | 400 |
| mono | 13/20 | 12/18 | 12 | 13 | 400 |

- 하한: 웹/Windows 12px, Mac 11pt. 8·9·10·10.5pt는 금지(M-e 정리).
- compact body 14 = Fluent Body 14 [S19]; Mac body 13 = HIG 기본 [S10].
- 숫자 `tabular-nums` (시간·카운트·금액). Korean `word-break: keep-all` 유지.
- Faces: Geist + Pretendard (web, Windows, phone) / SF (Mac) — **founder LOCKED** 유지. zh 스택은 Pretendard를 Geist 바로 뒤로 (T9).

### 3.3 Spacing & density modes

4pt 그리드 `4·8·12·16·24·32·48` 유지. 밀도는 **두 모드**, HTML 속성 `data-density="comfortable|compact"`로 토큰을 스왑한다.

| Token | comfortable (web 기본, 모든 touch) | compact (Windows/Mac 데스크톱 기본, web 설정에서 opt-in) |
|---|---|---|
| `--control-h` (button/field/select) | 36 (coarse 44) | 32 |
| `--control-h-sm` (chip/in-row) | 28 (hit 32/44) | 24 (hit 28) |
| `--row-h-mail` (2-line) | 64 | 52 |
| `--row-h-mail-1` (1-line, 선택 가능 옵션) | — | 36 |
| `--row-h-list` (settings/menu item) | 40 (coarse 44) | 28 |
| `--sidebar-item-h` | 36 | 28 |
| `--pane-pad` | 24 | 16 |
| `--sidebar-w` | 240 | 220 (Mac과 동일) |
| `--list-w` | 400 | 360 (리사이즈 280–560) |

- 결정 규칙: `pointer: coarse`이면 **항상 comfortable**(44px, WCAG 2.5.8 + CLAUDE.md). compact는 `pointer: fine`에서만. compact 최소 타깃 24×24(WCAG 2.5.8 AA)는 hit 영역으로 보장 [S35].
- Windows 셸은 compact 기본, 웹은 comfortable 기본 + Settings ▸ Appearance ▸ Density.
- Mac은 이미 compact 상당(행 28/32, `NavSidebar.swift:117,277`) — 토큰 이름만 맞춘다.

### 3.4 Radius

v2 유지: chip 6 · control 10 · card 16 · sheet 24 · capsule. **플랫폼별로 바꾸지 않는다**(콘텐츠는 Klorn). 예외: 창 자체 모서리는 OS가 그린다(Win11 8px, macOS 시스템), compact에서도 control 10 유지(시각 일관성 > Fluent 4px).

### 3.5 Elevation

v2 그대로 2개 그림자(`menu`, `sheet`) + hairline. 추가: `--elev-chrome` = 그림자 없음, Windows Mica/Mac material 위에서는 surface 대신 투명. 다크에선 hairline이 깊이를 담당.

### 3.6 Motion

state 120 · move 200 · sheet 320 · `ease-fluid`. `enter/exit` 은퇴. Reduced motion: 슬라이드 없음·fade ≤120ms. Windows "애니메이션 효과 끄기"는 WebView2에서 `prefers-reduced-motion`으로 들어오므로 별도 처리 불필요(검증 항목). 리스트 행 제거(트리아지)는 높이 collapse 120ms + undo 토스트 6s(기존 결정).

### 3.7 Iconography

- Web/Windows: **`lucide-react` 1개 세트 채택**(ISC, 트리셰이킹) — 신규 의존성이므로 founder 확인(§7 Q5). 대안: 내부 `components/icons/*`로 93개 인라인 svg를 정리(의존성 0).
- 규격: 16 (compact/in-row) · 20 (toolbar/sidebar) · 24 (touch nav); stroke 1.5(16) / 1.75(20+); `currentColor`.
- Mac: SF Symbols. **개념→SF Symbol→Lucide 매핑표**를 `docs/design/redesign-2026-12/icon-map.md`(Phase T에서 작성)로 하나 두고 세 플랫폼이 같은 개념에 같은 메타포를 쓰게 한다. 예: Today=`sun.max`/`sun`, Mail=`tray`/`inbox`, Calendar=`calendar`/`calendar`, Assistant=`sparkles`/`sparkles`, Approvals=`checkmark.seal`/`badge-check`, Done=`checkmark.circle`/`circle-check`, Later=`clock`/`clock`, Reply=`arrowshape.turn.up.left`/`reply`.
- 레인은 아이콘이 아니라 **점(dot)+라벨**. 레인 아이콘을 만들지 않는다.

### 3.8 Component inventory (states)

모든 인터랙티브 컴포넌트 공통 상태: `default · hover · pressed · focus-visible · disabled · loading(해당 시)` + 해당 시 `selected · checked · invalid · dragging · drop-target`.

| Component | 위치 | 상태/변형 | v3 작업 |
|---|---|---|---|
| Button (primary/secondary/chip/danger/ghost/link, icon) | `ui/button.tsx` | 위 공통 + loading | 밀도 토큰 사용 |
| PendingButton | `ui/pending-button.tsx` | loading | — |
| Input / Search field / Textarea | `ui/input.tsx` | invalid, readOnly, with-kbd-hint | Search 변형 + `/` 힌트 |
| Switch / **Checkbox(신규)** / Radio(신규, settings) | `ui/switch.tsx` | checked, mixed(checkbox) | Checkbox 신규(다중 선택) |
| SegmentedControl / Tabs / ToggleChips | `ui/*` | selected, keyboard roving | — |
| Menu / **ContextMenu(신규)** / Listbox | `ui/menu.tsx`, `listbox.tsx` | item: hover, focus, disabled, checked, destructive, with-shortcut | 항목 높이 밀도 토큰(현재 44 고정 수정), 오른쪽 Kbd, 우클릭·Shift+F10·Menu 키로 열기 |
| **Tooltip(신규)** | — | delay 500ms, 키 힌트 포함 | 아이콘 버튼 전부 |
| **Kbd(신규)** | — | OS별 렌더(⌘ / Ctrl) | `hotkeyCaps()` 사용 |
| Sheet / Dialog(통합) | `ui/sheet.tsx`, `confirm-dialog.tsx` | open/close, destructive confirm | Dialog 프리미티브로 통합 |
| Toast (undo) | `components/toast.tsx` | info, success, error, with-action | ui로 이동 |
| MailRow / ListRow | `ui/mail-row.tsx` | unread, selected, focused(keyboard), multi-selected, dragging, swiping(touch) | 밀도·드래그 상태 |
| LaneChip / SourceBadge / StatusChip / BetaChip | `ui/*` | — | forced-colors |
| Avatar (monogram) | `ui/monogram-avatar.tsx` | — | — |
| EmptyState / Skeleton / LoadingState / ErrorAlert / Banner | `ui/*` | — | Banner(인라인 공지) 통합 |
| **SplitPane + Resizer(신규)** | — | dragging, keyboard resize(←/→), double-click reset | 데스크톱 3열 |
| **Toolbar(신규)** | — | roving tabindex, overflow | 리더/리스트 상단 |
| SwipeRow | `ui/swipe-row.tsx` | touch only | 데스크톱에선 비활성 |

규칙: 아이콘 전용 버튼은 Tooltip 필수(라벨 + 단축키). 키가 있는 모든 메뉴 항목은 오른쪽에 Kbd. 이것이 "키보드 파워유저" 체감의 70%다(Linear/Superhuman 패턴 [S36][S41]).

---

## 4. Per-platform adaptation matrix

| Concern | WEB (browser / installed PWA) | WINDOWS (Tauri) | MAC (SwiftUI) |
|---|---|---|---|
| Density 기본 | comfortable (설정에서 compact) | compact | compact (native) |
| Window chrome | 브라우저 소유. 앱 상단바는 페이지 내부 | **W-1**: 시스템 타이틀바 + 캔버스 색 일치(dark/light) → **W-2**: 48px 커스텀 타이틀바(검색·뒤/앞·사이드바 토글), Mica, Snap Layouts 보존 | 투명 타이틀바 + `.unifiedCompact` 툴바(현행), 툴바 검색 추가 |
| Navigation container | 좌 사이드바(≥840) / rail(600–839) / bottom tabs(<600) — v2 device classes | 동일 레이아웃, compact 치수. 창 폭이 class를 정함 | 커스텀 split 사이드바(현행), ⌃⌘S로 접기 |
| App menu | 없음. ⌘K 팔레트 + `?` 시트 | **메뉴바 없음**(Win11 관례). 팔레트 + 컨텍스트 메뉴 + 툴바 `⋯` 오버플로 | 네이티브 메뉴바(App·File·Edit·View·Message·Go·Window·Help) — 모든 명령 포함 |
| Context menu | 웹 ContextMenu 프리미티브(우클릭, Shift+F10) | 동일 웹 프리미티브(WebView2 기본 메뉴 끔) | SwiftUI `.contextMenu` |
| Shortcuts modifier | ⌘(Apple)/Ctrl. 브라우저 예약키 회피 | Ctrl, Outlook 관례 | ⌘, Mail.app 관례 |
| Tray / menu bar | 없음 | 트레이(현행) + 메뉴 확장(PUSH 수, Compose, 알림 일시중지, Open, Quit) | **없음**(founder LOCKED). Dock 배지 + Dock 메뉴 |
| Badge | 설치형 PWA `setAppBadge` | 작업표시줄 overlay 아이콘(수는 §7 Q11) | Dock 배지(현행, 수는 Q11) |
| Notifications | Web Push(기존) | WinRT 토스트(현행) + 버튼 Later/Done, 회의 Join(protocol URI) | UN 배너(현행) + Reply 텍스트 입력 |
| Global shortcut | 없음 | `global.summon` Ctrl+Alt+K (opt-in, Rust 등록) | `global.summon` ⌥⌘K (현행) |
| Drag & drop | HTML5: 파일→Compose/채팅, 행→레인/사이드바 | 동일(HTML5) — `dragDropEnabled:false` 필요 | 네이티브: 메일→Finder(.eml), 파일→Compose, 행→사이드바 |
| Multi-window | 탭(브라우저) — "새 창에서 열기"=새 탭 | 팝아웃 Compose / Reader 창 (W-5) | Compose 창(현행) + Reader 창(M-4) |
| Settings location | `/settings/[section]` (account menu) | 동일 페이지, Ctrl+, | `Settings` scene, ⌘, |
| Window state | — | window-state 플러그인 | frame autosave(현행) |
| Updates | 라이브 | 셸 updater(웹은 라이브) | 기존 |
| Reduced motion / contrast | media queries | 동일(WebView2가 OS 설정 전달) + forced-colors | NSWorkspace accessibility 설정 |

### 4.1 Platform detection in web code (Tauri)

현재: `shell.ts`가 `__TAURI_INTERNALS__` 존재만 본다(`lib/native/shell.ts:36-41`), `platform.ts`가 UA로 Apple 여부(`lib/platform.ts:9-14`).

v3:
1. **pre-paint 스크립트**(`app/layout.tsx:85-91`, 기존 `.dark` 스탬프와 같은 IIFE)에서 `<html>`에 세 속성을 찍는다:
   - `data-shell="web|tauri|capacitor"` — `__TAURI_INTERNALS__` / `Capacitor.isNativePlatform()`
   - `data-os="mac|win|linux|ios|android|other"` — `userAgentData.platform` → `navigator.platform` 폴백
   - `data-density="comfortable|compact"` — 저장값(`klorn-density`) > 셸 기본(tauri=compact) > comfortable; `pointer:coarse`는 CSS에서 항상 comfortable로 덮음
2. CSS 변형: `@custom-variant shell-win (&:where([data-shell=tauri][data-os=win], [data-shell=tauri][data-os=win] *));`, `compact`, `os-mac` 등. 컴포넌트는 **분기하지 말고 토큰을 쓴다**; 변형은 크롬(타이틀바 영역·드래그 영역) 전용.
3. JS: `lib/platform.ts`에 `usePlatform(): { shell, os, density, isDesktopShell }` 하나. `hotkeyCaps(keys, os)`가 `⌘⇧K` / `Ctrl+Shift+K` 렌더.
4. Tauri가 장래 Mac에서도 쓰일 일은 없음(Mac은 SwiftUI) → `shell=tauri`이면 사실상 Windows; 그래도 `data-os`로 정확히 판정.

---

## 5. 컨텍스트 메뉴 & 드래그앤드롭 공통 규칙

- 행 우클릭 = 그 행의 키보드 액션과 **같은 목록, 같은 순서, 같은 키 표시**: Open · Reply · Done · Later ▸ · Move to lane ▸ (1–5) · Mark unread · Copy link · (구분선) · Clean up ▸ (archive/spam/block/unsubscribe, 마지막에 destructive).
- 다중 선택에서 우클릭 = 선택 전체 대상, 헤더에 "N개 선택".
- 드래그: 메일 행 → 사이드바의 레인/섹션(=이동, 드롭 타깃 하이라이트 `selected`), 파일 → Compose/채팅 입력(첨부), 메일 행 → Mac Finder(.eml, Mac only). 모든 드래그에는 키보드 대안이 있어야 한다(WCAG 2.5.7 Dragging Movements).

---

## 6. Shared shortcut map (모든 영역 문서가 참조)

`mod` = Mac ⌘ / Windows·web Ctrl. 열: **Web** = 브라우저(bare key + 안전한 mod 조합), **Win** = Tauri(Web 열 + 아래 chord), **Mac** = 메뉴 key equivalent(+ 리스트 포커스 bare key).
bare key는 텍스트 입력·IME 조합·모달 중 발화하지 않는다(현행 `lib/hotkeys.ts:12-19`). Mac bare key는 리스트 key catcher(`ListKeys.swift`)가 받고, 메뉴에는 ⌘ 조합만.
**이 표가 형제 스펙(shell-ia.md §5, mail.md §6.2·§7, calendar.md §7, chat-assistant.md §7.2)의 키 제안을 조정한 최종본이다.** 조정 내역은 §6.6.

### 6.1 Global

| id | Web | Win | Mac | 비고 |
|---|---|---|---|---|
| `palette.toggle` | mod+K | Ctrl+K | ⌘K | 현행. 팔레트가 Ask/New event/Join next 명령의 진입점 |
| `help.open` | ? · mod+/ | ? · Ctrl+/ | ? · ⌘/ (Help ▸ Keyboard Shortcuts) | 현행 |
| `settings.open` | g s · mod+, | Ctrl+, | ⌘, | Ctrl+, 는 Windows 표준은 아니나 관례적(VS Code/Slack/Fantastical) [S17] |
| `assistant.toggle` | mod+J | Ctrl+J | ⌘J | **현 `mod+b`(briefing) 은퇴** — briefing은 Today 헤더(shell-ia) |
| `sidebar.toggle` | mod+\ | Ctrl+\ | View ▸ Show/Hide Sidebar (`SidebarCommands` 기본 ⌃⌘S) | shell-ia와 일치 |
| `search.focus` | / | / · Ctrl+F · Ctrl+E · F3 | / · ⌘F(툴바 검색) | 웹은 mod+F를 **브라우저 찾기에 남김** |
| `go.today` · `go.mail` · `go.calendar` · `go.files` | g t · g m · g c · g f | + Ctrl+1/2/3/4 | ⌘1/2/3/4 (현행) | 웹 mod+digit은 브라우저 탭 전환 → 금지 |
| `go.approvals` | g a | + Ctrl+Shift+A | ⇧⌘A | shell-ia. **Mac ⌘5 은퇴**(Approvals가 Today로 흡수) |
| `go.notifications` | g n | + Ctrl+Shift+N | ⇧⌘N | shell-ia |
| `pane.next` / `pane.prev` | F6 / Shift+F6 | F6 / Shift+F6 | F6 / ⇧F6 | Windows 표준 [S17]; 사이드바→리스트→리더→Assistant |
| `nav.back` / `nav.forward` | Alt+← / Alt+→ (브라우저) | Alt+← / Alt+→ | ⌘[ / ⌘] | Mac 시스템 관례. **mail.md의 ⌘[ ⌘] 레인 순환은 §6.2로 이동** |
| `undo` | z · mod+Z | z · Ctrl+Z | ⌘Z (Edit ▸ Undo, 단일 스택) | 현행 |
| `new.mail` | c | + Ctrl+N | ⌘N | |
| `new.event` | (calendar scope `c`) | + Ctrl+Shift+E | ⇧⌘E | shell-ia. calendar scope에서는 ⌘N/Ctrl+N도 새 일정(Apple Calendar처럼 화면 맥락 "New") |
| `window.new` / `reader.popout` | — | Ctrl+Shift+N? → **없음**(N은 알림) / Ctrl+O | ⌥⌘N / ⌘O | Win 팝아웃은 W-5 이후 |
| `data.refresh` | — (브라우저 F5 = 페이지 새로고침 유지) | F5 (웹뷰 reload 대신 데이터 refetch) | ⌘R? → **없음**(⌘R=Reply) | shell-ia·mail.md 합의 |
| `window.close` | — | Ctrl+W, Alt+F4 → 트레이로 숨김 | ⌘W | 앱은 계속 실행 |
| `app.quit` | — | 트레이 ▸ Quit | ⌘Q | |

**전역(system-wide) 단축키 — 기본값 하나만 제안, 나머지는 사용자 지정:**

| id | Win | Mac | 기본 |
|---|---|---|---|
| `global.summon` | Ctrl+Alt+K | ⌥⌘K (현행 `HotKey.swift`) | Mac은 현행 유지 ON, Win은 OFF(설정에서 켬). 동작: 창 올리기 + 팔레트 열기(shell-ia) — Quick Ask 창 여부는 §7 Q6 |
| `global.joinNext` | 사용자 지정 | 사용자 지정 | **기본 키 없음** — calendar.md의 ⌘/Ctrl+Shift+J 제안은 ⇧⌘J(Mac Report Spam, 현행)·Ctrl+Shift+J(브라우저 콘솔)와 겹쳐 전역 선점 위험 |
| `global.quickAdd` | 사용자 지정 | 사용자 지정 | **기본 키 없음** — calendar.md의 ⌥⌘N은 in-app New Window와 충돌 |

전역 키는 다른 앱이 선점하면 조용히 실패하고 감지도 안 된다 [S23] → 설정 화면에 "눌러서 테스트" + 변경 UI 필수(chat-assistant.md의 "조용히 실패하지 말 것"과 동일). Space·수식키 더블탭 조합은 **한/영 입력 전환·IME와 충돌**하므로 금지.

### 6.2 Mail (design-mail이 화면 동작 소유)

| id | Web / Win bare | Win chord (Outlook 관례) | Mac menu (Mail.app 관례) |
|---|---|---|---|
| `mail.next` / `mail.prev` | j / k (↓/↑) | — | (bare) |
| `mail.open` / `mail.back` | o · Enter / Esc | — | (bare) |
| `mail.reply` | r | Ctrl+R | ⌘R |
| `mail.replyAll` | a | Ctrl+Shift+R | ⇧⌘R |
| `mail.forward` | f | Ctrl+Shift+F | ⇧⌘F |
| `mail.replyWithAI` | (palette) | — | ⌥⌘R (mail.md: 현행 ⌘R에서 이동) |
| `mail.send` | mod+Enter | Ctrl+Enter | ⌘↩ |
| `mail.done` | e | — | ⌃⌘A (Apple Mail Archive 관례; ⌘E는 표준 "Use Selection for Find") |
| `mail.later` | h | — | ⌘L |
| `mail.markRead` / `markUnread` | — / u | Ctrl+Q / Ctrl+U | ⇧⌘U (토글) |
| `mail.star` | s | Insert | ⇧⌘L |
| `mail.delete` | # · Delete | Delete | ⌘⌫ (리스트 포커스만, 현행) |
| `mail.reportSpam` | ! | — | ⇧⌘J (현행) |
| `lane.push`…`lane.silent` (reclassify) | 1–5 | — | ⌃⌘1–5 (현행 — **mail.md의 ⌃1–5는 Mission Control "Desktop N"과 충돌**, `AppCommands.swift:162-170`) |
| `lane.filter.next/prev` | ] / [ | — | ⌥⌘] / ⌥⌘[ |
| `lane.filter.push…info / all` | (palette) | — | ⌥⌘1–4 / ⌥⌘0 (mail scope) |
| `mail.showSilenced` | (palette) | — | ⇧⌘S → **⌥⌘S로 변경 권고**(⇧⌘S는 표준 Save As) |
| `select.toggle` / extend / all | x / Shift+J·K / mod+A | Ctrl+A | ⌘A |
| `mail.contextMenu` | Shift+F10 · Menu 키 | 동일 | ⌃클릭 |

`a`는 approvals scope에서 Approve(`lib/hotkeys.ts:254`), `x`는 Reject와 겹치나 scope가 달라 공존(`?` 시트에 scope별 표시). `h`(Later)는 Superhuman 관례(mail.md).

### 6.3 Calendar (design-calendar가 화면 동작 소유)

| id | Web / Win bare (calendar scope) | Win chord | Mac menu |
|---|---|---|---|
| `cal.today` | t | Ctrl+T? → **없음**(웹 금지 키라 Web/Win 공통 bare만) | ⌘T |
| `cal.next/prev` | n · j / p · k | Ctrl+Alt+→ / ← (Outlook) | ⌘→ / ⌘← |
| `cal.view.day/week/month/agenda` | d · 1 / w · 2 / m · 3 / a · 5 | Ctrl+Alt+1/2/4 (Outlook) | ⌥⌘1/2/3/4 — **calendar.md의 ⌘1/2/3은 섹션 키 ⌘1–4와 충돌하므로 ⌥⌘로** |
| `cal.new` | c | Ctrl+N(scope) · Ctrl+Shift+E | ⌘N(scope) · ⇧⌘E |
| `cal.findTime` | f | — | ⇧⌘F? → **⌥⌘F**(⇧⌘F는 Mail Forward와 같은 메뉴바에 공존 불가) |
| `cal.goToDate` | g d | Ctrl+G | ⇧⌘T (Apple Calendar) — **calendar.md의 ⌘G는 표준 Find Next** |
| `cal.edit` | e | — | ⌘I (Apple Calendar Info) — **⌘E 회피** |
| `cal.joinNext` | J (Shift+j) | — | ⌥⌘J — **calendar.md의 ⌘J는 Assistant와 충돌** |

### 6.4 Assistant / chat (design-chat이 화면 동작 소유)

`assistant.toggle` mod+J · 입력 중 Enter 전송 / Shift+Enter 줄바꿈 · `chat.new` mod+Shift+O(Win Ctrl+Shift+O, Mac ⇧⌘O) · `chat.stop` Esc(생성 중) · 승인 카드 포커스 시 `a`/`x`. 승인은 알림·Quick Ask에서 하지 않는다(chat-assistant.md §5.5와 일치, 결정론적 바닥 규칙).

### 6.5 규칙 & 예약 범위

- 새 bare key는 scope 단위로만. global bare key는 `?`, `/`, `g` 접두, `z`, `c` 다섯 개로 고정.
- 브라우저 예약(웹 금지): mod+T/W/N/Tab/1–9/L/D/P/R, F5, F11, F12, Ctrl+Shift+J/I. Win 셸에서는 해제(W-1).
- Mac 시스템 예약(금지): ⌘Space, ⌃Space·⌃⌥Space(입력 소스), ⌃1–9(데스크톱 전환), ⌘H/M/Q/Tab/\`, ⌘G(Find Next), ⌘E(Use Selection for Find), ⇧⌘S(Save As).
- Windows 시스템 예약(금지): Win+*, Alt+Tab, Alt+Space(창 메뉴), Ctrl+Shift+Esc, Ctrl+Space·Shift+Alt·한/영(IME).
- 한 메뉴바 안에서 key equivalent는 유일해야 한다 — scope별 의미(⌘N, ⌥⌘1…)는 **같은 메뉴 항목의 제목·동작을 활성 섹션에 따라 바꾸는 방식**으로 구현(메뉴에 중복 등록 금지).
- 구현: 웹 단일 테이블 `lib/hotkeys.ts`(shell 세션 소유)에 `win`/`mac` chord 열 추가. 진실원 fixture `docs/design/redesign-2026-12/shortcuts.json`(Phase T)을 웹 vitest와 Mac self-check가 둘 다 읽어 `MenuRules.shortcut(for:)`(`AppCommands.swift:172`)와 대조.

### 6.6 조정 내역 (형제 스펙 대비)

| 출처 제안 | 결정 | 이유 |
|---|---|---|
| calendar.md Mac ⌘1/2/3 views | ⌥⌘1–4 | 섹션 ⌘1–4(현행·shell-ia) |
| calendar.md Mac ⌘J Join next | ⌥⌘J, bare J | ⌘J = Assistant (shell·chat·현행) |
| calendar.md Mac ⌘G go to date / ⌘E edit | ⇧⌘T / ⌘I | 표준 Find Next / Use Selection |
| calendar.md 전역 ⌘/Ctrl+Shift+J, ⌥⌘N quick add | 기본 키 없음(사용자 지정) | 전역 선점·in-app 충돌, 전역 기본은 하나만 |
| calendar.md ⇧⌘F Find a time | ⌥⌘F | ⇧⌘F = Forward |
| mail.md ⌃1–5 move to lane | ⌃⌘1–5 유지 | Mission Control |
| mail.md ⌘[ ⌘] lane cycle | ⌥⌘[ ⌥⌘] | ⌘[ ⌘] = back/forward |
| mail.md ⇧⌘S Show silenced | ⌥⌘S | ⇧⌘S = Save As |
| mail.md Ctrl+F = search (Q7) | 동의 | 브라우저 습관; Forward는 Ctrl+Shift+F |
| shell-ia 전 항목 | 채택 | — |
| 현행 web `mod+b` briefing, Mac ⌘5 approvals | 은퇴 | IA 변경 |

## 7. Open questions for the founder

1. **Windows 커스텀 타이틀바**: W-1(시스템 타이틀바, 색만 맞춤, 위험 0)로 끝낼지, W-2(48px 통합 타이틀바 + Mica, Snap Layouts 보존 검증 필요)까지 갈지.
2. **Windows 폰트**: LOCKED된 Geist+Pretendard 유지(권장) vs Windows만 Segoe UI Variable(시스템 느낌↑, 브랜드↓, 한글은 Malgun Gothic로 떨어짐).
3. **Mac 크롬**: 계정 틴트 에스프레소 그라디언트(2026-11-13 LOCKED)를 유지할지, macOS sidebar material(시스템 vibrancy, macOS 26 glass 자동 적용)로 갈지. 웹/Windows 캔버스(`#0A0A0B`)와 Mac의 정체성이 갈라져 있다.
4. **웹 기본 밀도**: comfortable 유지(권장) vs 데스크톱 브라우저(fine pointer, ≥1200)도 compact 기본.
5. **아이콘 의존성**: `lucide-react` 도입(권장) vs 내부 아이콘 세트.
6. **전역 단축키와 Quick Ask**: 기본 전역 키는 `global.summon` 하나(Mac ⌥⌘K 현행 ON, Windows Ctrl+Alt+K는 OFF로 출하)로 할지. 동작은 shell-ia의 "창 + 팔레트"(떠 있는 창 없음, FD-5 정신)인가, chat-assistant.md의 별도 Quick Ask 창(`quick` webview)인가. Join next / Quick add 전역 키는 기본값 없이 사용자 지정(§6.1)으로 할지.
7. **Windows 토스트 버튼**: Later / Done 두 버튼(각각 protocol URI, Klorn이 창을 띄우지 않고 처리)을 넣을지 — README의 "버튼 없음" 결정 재검토. "Open" 버튼은 넣지 않는다(본문 클릭이 이미 열고, HIG도 "앱만 여는 액션" 금지 [S6]). 인라인 Reply 입력은 COM activator(패키징)가 필요해 별도 결정.
11. **작업표시줄/Dock 배지 숫자**: shell-ia의 needsYouCount vs mail.md의 PUSH unread — 한 값을 세 플랫폼(Dock, Windows overlay, PWA badge)에 공통 적용.
8. **Windows 메뉴바 부재**: Win11 관례대로 메뉴바 없이 팔레트+컨텍스트 메뉴로 갈지(권장), Alt 키 메뉴바를 둘지.
9. **`mod+B` briefing 은퇴** 후 mod+J = Assistant로 통일(브라우저에서 Ctrl+J는 다운로드 창 — preventDefault 가능하나 사용자 기대 충돌) 승인.
10. **멀티윈도(팝아웃 Compose/Reader)** 를 Windows에도 넣을지(Mac은 Compose 창 존재).

---

## 8. Native work items

### 8.1 Windows (Tauri shell) — `apps/desktop-win/src-tauri/**`

| ID | Work | Files | 위험/검증 |
|---|---|---|---|
| W-1 | **Foundation**: `tauri-plugin-window-state`(크기·위치·최대화), `dragDropEnabled: false`, WebView2 브라우저 가속키 비활성(Ctrl+R/F5/Ctrl+P/Ctrl+Shift+I in release), 기본 컨텍스트 메뉴 비활성, **최소 폭 760→480**(Snap zone은 ≤500 effective px 요구 [S18]; 좁은 폭은 v2 phone/rail 레이아웃이 받음 — 반쪽·삼분할 스냅에서 앱이 깨지지 않는 것이 데스크톱다움), F5 = 데이터 refetch | `tauri.conf.json`, `Cargo.toml`, `main.rs`, 신규 `webview_prefs.rs` | Tauri가 WebView2 settings를 노출하는 방식 확인 필요 [S31] |
| W-2 | **Title bar**: (a) 시스템 바 유지 + DWM caption color를 캔버스와 일치(1차), (b) flag 뒤 커스텀 48px 바: `decorations:false` + overlay 캡션(decorum류)로 Snap Layouts 유지 + `windowEffects: mica` + 웹이 `data-shell=tauri`일 때 사이드바/타이틀 영역 배경 투명 | `tauri.conf.json`, 신규 `chrome.rs`, `capabilities/default.json`(창 드래그 권한: `core:window:allow-start-dragging`만) | Snap Layouts·Mica·텍스트 대비(Mica fallback `#F3F3F3`/`#202020` 위 AA 측정) |
| W-3 | **Tray & taskbar**: 트레이 메뉴 확장(배지 수 N(§7 Q11) · New message · New event · Up next(calendar.md) · Pause notifications 1h/until tomorrow · Open · Quit), 툴팁에 수, 작업표시줄 overlay 아이콘(`setBadgeCount`는 Windows 미지원 [S29]). 웹→셸 명령은 정수 하나 `set_badge(count: u32)`와 calendar.md의 다음 일정 푸시만(둘 다 Rust 검증) | `tray.rs`, 신규 `badge.rs`, `capabilities/default.json` | 권한 최소화 원칙 유지 |
| W-4 | **Toast actions**: mail 토스트에 `<action>` 2개(Later / Done), meeting 토스트에 Join/Snooze(calendar.md) — 각각 `klorn://toast?open=…&act=later&id=…` protocol URI; `toast_link::parse`에 `act` 화이트리스트; Later/Done은 창을 띄우지 않고 웹 컨텍스트(숨겨진 창)에서 API 호출 → 성공 시 조용히, 실패 시 토스트 | `banner.rs`, `toast_link.rs`, web `lib/native/tauri-notify.ts`, `components/desktop-toast-router.tsx` | 앱 종료 상태에서 액션 → 실행·처리·트레이 잔류 흐름 검증 |
| W-5 | **Multi-window**: 팝아웃 Compose / Reader 창(label `compose-*`, `reader-*`), capability에 label 패턴 추가, 웹은 `?popout=1` 레이아웃 | `main.rs`, 신규 `windows.rs`, `capabilities/default.json` | 원격 origin에 `create window` 권한을 주지 않고 셸 명령 `open_popout(kind, id)`로 고정 |
| W-6 | **Global shortcut**(opt-in): `tauri-plugin-global-shortcut`을 Rust에서만 등록(`hotkey.rs`, calendar.md와 같은 파일), `global.summon` = 창 + 팔레트; Q6 결정 시 Quick Ask 창(label `quick`, chat-assistant.md) / Quick add 창(calendar.md)을 같은 모듈에서. 선점 감지 불가 [S23] → 설정에 테스트 버튼 | 신규 `hotkey.rs`, `quick.rs`, `Cargo.toml` | 플러그인 권한은 원격 origin에 **부여하지 않음**; 키 변경은 셸 명령 `set_global_shortcut(id, accel)`에 화이트리스트 id + accelerator 파싱 검증 |

### 8.2 Mac (SwiftUI) — `apps/desktop-mac/**`

| ID | Work | Files |
|---|---|---|
| M-1 | **Tokens v3**: 다크 칩 잉크 웹과 일치(M-f), 8/9/10/10.5pt 제거(M-e), `Typo.micro` 은퇴, 밀도 토큰 이름 정렬 | `Theme.swift`, `Shared/DesignTokens.swift`, `Shared/Controls.swift`, `SelfCheckTokens.swift` (+ 캘린더 2파일은 calendar 세션에 위임: `Calendar/CalendarScreen.swift:315,384`, `Calendar/EventRows.swift:68,76`) |
| M-2 | **Toolbar search**: `NSSearchToolbarItem` trailing, ⌘F 포커스, 검색어는 Mail 검색으로 라우팅 | `MainWindow.swift` |
| M-3 | **Sidebar toggle**: View ▸ Show/Hide Sidebar(`SidebarCommands`, 상태 반영 제목), 툴바 leading 토글 | `MainWindow.swift`(툴바), `Shell/*`·`AppCommands.swift`는 shell 세션 |
| M-4 | **Reader window**: 메일을 별도 창으로 열기(⌘O / 더블클릭) | 신규 `Mail/ReaderWindow.swift` (mail 세션 화면 재사용) |
| M-5 | **Notifications**: Reply를 `UNTextInputNotificationAction`으로(앱 열지 않고 답장 초안 → 승인 흐름에 올림; 자동 전송 금지 — 결정론적 바닥 규칙), Later 옵션 | `BannerActions.swift`, `Notifications.swift` |
| M-6 | **Context menus**: 행 `.contextMenu`를 §5 순서로 통일 | mail/calendar 세션 화면 파일 — 규칙만 제공 |
| M-7 | **Global Quick Ask**(opt-in, Q6) | `HotKey.swift` (shell 세션 소유 — 규칙만 제공) |
| M-8 | Help 메뉴: "Keyboard Shortcuts" (웹 `?` 시트와 같은 표), "Klorn Help" | `AppCommands.swift` (shell 세션) |

---

## 9. Phased implementation plan (파일 소유 분리)

원칙: **토큰/프리미티브 레이어가 먼저 머지**되고, 그 다음 영역 세션들이 병렬. 같은 파일을 두 세션이 만지지 않는다. 모든 새 동작은 OFF 기본 플래그 뒤(`DENSITY_V3`, `WIN_CHROME_V2`, `TOAST_ACTIONS`, `QUICK_ASK`) — CLAUDE.md doctrine.

### Phase T — Tokens & primitives (먼저, 3개 병렬 세션)

| Session | Owns (only these) | Done when |
|---|---|---|
| **T-web** | `packages/web/src/app/globals.css`, `packages/web/src/components/ui/**`(신규 tooltip/kbd/checkbox/context-menu/split-pane/toolbar/dialog 포함), `components/toast.tsx`→`ui/toast.tsx`, `components/icons/**`(신규), `.github/scripts/check-design-tokens.mjs` + baseline, `packages/api/src/__tests__/web-design-tokens-v2.test.ts`(→v3), `packages/api/src/__tests__/web-lane-chip-contrast.test.ts`, `docs/design/design-language-v2.md`(→v3 표 갱신), `docs/design/redesign-2026-12/icon-map.md`, `shortcuts.json` | 레거시 램프 zero-allowance 규칙, 밀도 토큰, forced-colors, menu 항목 높이 수정, 새 프리미티브 + 가드 녹색 |
| **T-mac** | `apps/desktop-mac/Sources/KlornMac/Theme.swift`, `Shared/DesignTokens.swift`, `Shared/EditorialTokens.swift`, `Shared/Controls.swift`, `SelfCheckTokens.swift` | M-1 완료, `swift run KlornMac --self-check` 녹색 |
| **T-mobile** | `apps/mobile/src/styles/tokens.css`, `tokens.test.ts` | 레인 다크 표 정렬, 은퇴 토큰 제거 |

### Phase P — Platform plumbing (T-web 머지 후, 1 세션)

| Session | Owns | Done when |
|---|---|---|
| **P-web** | `packages/web/src/lib/platform.ts`, `lib/native/shell.ts`, `app/layout.tsx`(pre-paint 속성 스탬프만), `public/manifest.json`, `app/settings/_sections/appearance*`(Density 행만 — shell 세션과 사전 합의) | `data-shell/os/density` 스탬프, `usePlatform()`, manifest 어휘·색 수정, `hotkeyCaps` OS 렌더 |

### Phase N — Native & areas (P 이후 병렬, 파일 겹침 없음)

| Session | Owns | 포함 작업 |
|---|---|---|
| **N-win** | `apps/desktop-win/src-tauri/**`, `packages/web/src/lib/native/tauri-*.ts`(calendar.md의 신규 `tauri-calendar.ts` 포함), `components/desktop-toast-router.tsx` | W-1 → W-3 → W-4 → (W-2b, W-5, W-6 founder 결정 후). **shell-ia·calendar.md·chat-assistant.md가 src-tauri에 정의한 항목(트레이 Up next, Join/Snooze 액션, hotkey.rs, quick_add/quick 창)도 이 한 세션이 순서대로 수행** — 네 문서가 같은 `tray.rs`/`banner.rs`/`capabilities`를 건드리므로 병렬 금지(§10). 웹 쪽 화면(Quick Ask/Quick add 페이지)은 각 영역 세션 |
| **N-mac-chrome** | `MainWindow.swift`, `BannerActions.swift`, `Notifications.swift`, 신규 `Mail/ReaderWindow.swift` | M-2, M-4, M-5 |
| **S (shell)** | shell-ia가 선언한 파일들 + `lib/hotkeys.ts`, `AppCommands.swift`, `KlornApp.swift`, `HotKey.swift`, `Shell/*` | §6 맵을 레지스트리에 반영(win/mac chord 열), M-3, M-7, M-8, 사이드바 토글 |
| **Mail / Calendar / Chat** | 각 영역 문서가 선언한 파일 | 새 프리미티브·밀도 토큰 소비, §5 컨텍스트 메뉴, §6 예약 키 |

순서 의존: T-web → P-web → (N-win ∥ N-mac-chrome ∥ S ∥ 영역들). T-mac·T-mobile은 T-web과 동시에 가능(값 표만 공유).
검증: 각 세션은 CLAUDE.md 게이트 + (Mac) self-check + (Win) `cargo test`, 그리고 WCAG 체크(대비 측정·포커스·reduced-motion·forced-colors 스크린샷).

---

## 10. 다른 세션과의 조율 메모

- **design-shell**: `lib/hotkeys.ts` 레지스트리 소유는 shell, **키 값 표는 이 문서 §6**(shell-ia §5 표는 전부 채택). src-tauri는 N-win 한 세션.
- **design-calendar**: §6.6의 Mac 키 5건 변경(⌘1–3→⌥⌘1–4, ⌘J→⌥⌘J, ⌘G→⇧⌘T, ⌘E→⌘I, ⇧⌘F→⌥⌘F)과 전역 Join/Quick add 기본 키 제거를 반영 요청. 캘린더 8/9pt 폰트(M-e)는 calendar 세션 파일.
- **design-mail**: ⌃1–5→⌃⌘1–5 유지, ⌘[ ⌘]→⌥⌘[ ⌥⌘], ⇧⌘S→⌥⌘S 반영 요청. 배지 수(Q11)는 shell과 공동 founder 질문.
- **design-chat**: 전역 키는 `global.summon` 하나로 묶고 Quick Ask 창 여부는 Q6으로. 알림·Quick Ask에서 승인 금지 원칙은 동일.
- 공통: 프리미티브(Tooltip/Kbd/ContextMenu/SplitPane/Checkbox/Dialog/Toast)는 Phase T 산출물을 쓰고 자체 구현하지 않는다. 노트: 공유 노트 폴더 `design-platform.md`.

---

## 11. Sources

(URL 검증: 리서치 서브에이전트가 2026-12-14에 확인. "unverified" 표시는 공식 출처를 못 찾은 항목.)

- [S1] Apple HIG — Sidebars: https://developer.apple.com/design/human-interface-guidelines/sidebars · Apple Support Mac shortcuts (sidebar key, sources disagree): https://support.apple.com/127254
- [S2] Apple HIG — Toolbars: https://developer.apple.com/design/human-interface-guidelines/toolbars
- [S3] Apple HIG — The menu bar: https://developer.apple.com/design/human-interface-guidelines/the-menu-bar
- [S4] Apple HIG — Keyboards: https://developer.apple.com/design/human-interface-guidelines/keyboards
- [S5] Apple HIG — Menu bar extras (the-menu-bar, macOS) + `MenuBarExtra`: https://developer.apple.com/documentation/swiftui/menubarextra
- [S6] Apple HIG — Notifications: https://developer.apple.com/design/human-interface-guidelines/notifications · https://developer.apple.com/documentation/usernotifications/unnotificationaction · https://developer.apple.com/documentation/usernotifications/untextinputnotificationaction
- [S7] Apple HIG — Settings: https://developer.apple.com/design/human-interface-guidelines/settings · https://developer.apple.com/documentation/swiftui/settings
- [S8] Apple HIG — Materials: https://developer.apple.com/design/human-interface-guidelines/materials · https://developer.apple.com/documentation/appkit/nsvisualeffectview/material-swift.enum/sidebar
- [S9] Apple HIG — SF Symbols: https://developer.apple.com/design/human-interface-guidelines/sf-symbols
- [S10] Apple HIG — Typography: https://developer.apple.com/design/human-interface-guidelines/typography
- [S11] SwiftUI: https://developer.apple.com/documentation/swiftui/navigationsplitview · https://developer.apple.com/documentation/swiftui/view/inspector(ispresented:content:) · https://developer.apple.com/documentation/swiftui/sidebarcommands
- [S12] Adopting Liquid Glass: https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass
- [S13] Windows title bar design: https://learn.microsoft.com/en-us/windows/apps/design/basics/titlebar-design
- [S14] Mica material: https://learn.microsoft.com/en-us/windows/apps/design/style/mica
- [S15] NavigationView: https://learn.microsoft.com/en-us/windows/apps/develop/ui/controls/navigationview
- [S16] App notification content / UX guidance: https://learn.microsoft.com/en-us/windows/apps/develop/notifications/app-notifications/app-notifications-content · https://learn.microsoft.com/en-us/windows/apps/develop/notifications/app-notifications/app-notifications-ux-guidance (unpackaged activation details: unverified)
- [S17] Keyboard accelerators: https://learn.microsoft.com/en-us/windows/apps/develop/input/keyboard-accelerators
- [S18] Snap layouts: https://learn.microsoft.com/en-us/windows/apps/desktop/modernize/ui/apply-snap-layout-menu
- [S19] Fluent 2 typography: https://fluent2.microsoft.design/typography · Geometry/radius: https://learn.microsoft.com/en-us/windows/apps/design/signature-experiences/geometry
- [S20] Tauri window customization: https://v2.tauri.app/learn/window-customization/ · community: https://lib.rs/crates/tauri-plugin-decorum · https://docs.rs/crate/tauri-plugin-snap-layout/1.0.8/source/README.md (unofficial)
- [S21] Tauri config reference (`windowEffects`, `titleBarStyle`): https://v2.tauri.app/reference/config/
- [S22] Tauri system tray: https://v2.tauri.app/learn/system-tray/
- [S23] Tauri global shortcut: https://v2.tauri.app/plugin/global-shortcut/ · https://v2.tauri.app/reference/javascript/global-shortcut/
- [S24] Tauri notification plugin: https://v2.tauri.app/plugin/notification/ · changelog: https://v2.tauri.app/release/notification/all-versions/
- [S25] Tauri deep linking: https://v2.tauri.app/plugin/deep-linking/
- [S26] Tauri WebviewWindow: https://v2.tauri.app/reference/javascript/api/namespacewebviewwindow/ · capabilities: https://v2.tauri.app/security/capabilities/
- [S27] Tauri menu: https://v2.tauri.app/reference/javascript/api/namespacemenu/ · https://v2.tauri.app/learn/window-menu/
- [S28] Tauri window-state: https://v2.tauri.app/plugin/window-state/
- [S29] Tauri window API (overlay/badge/progress): https://v2.tauri.app/reference/javascript/api/namespacewindow/ · updater: https://v2.tauri.app/plugin/updater/ · Jump list: https://learn.microsoft.com/en-us/windows/apps/develop/windows-integration/jump-list · https://learn.microsoft.com/en-us/windows/win32/shell/taskbar-extensions
- [S30] Tauri config `dragDropEnabled`: https://v2.tauri.app/reference/config/
- [S31] WebView2 `AreBrowserAcceleratorKeysEnabled`: https://learn.microsoft.com/en-us/dotnet/api/microsoft.web.webview2.core.corewebview2settings.arebrowseracceleratorkeysenabled (**not fetched this session — verify in W-1**)
- [S32] Window Controls Overlay: https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/display_override · https://web.dev/articles/window-controls-overlay
- [S33] Badging API: https://developer.mozilla.org/en-US/docs/Web/API/Navigator/setAppBadge · https://developer.chrome.com/docs/capabilities/web-apis/badging-api
- [S34] Media features: https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion · …/prefers-contrast · …/forced-colors · …/prefers-color-scheme
- [S35] `pointer`: https://developer.mozilla.org/en-US/docs/Web/CSS/@media/pointer · container queries: https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_containment/Container_size_and_style_queries · WCAG 2.2 SC 2.5.8 Target Size (Minimum)
- [S36] Linear: https://linear.app/docs/get-the-app · https://linear.app/changelog/2021-09-23-desktop-navigation · https://linear.app/changelog/2020-03-19-desktop-app-improvements-multi-window-support
- [S37] Notion: https://www.notion.com/help/new-tabs-in-the-notion-desktop-app · https://www.notion.com/help/keyboard-shortcuts
- [S38] Slack: https://slack.com/help/articles/201355156
- [S39] Figma: https://help.figma.com/hc/en-us/articles/5601429983767
- [S40] Spotify engineering: https://engineering.atspotify.com/2021/4/building-the-future-of-our-desktop-apps
- [S41] Superhuman: https://help.superhuman.com/article/478-superhuman-command · https://blog.superhuman.com/how-to-build-a-remarkable-command-palette/
- [S42] Raycast for Windows: https://manual.raycast.com/windows · https://manual.raycast.com/windows/settings
- [S43] ChatGPT Windows app: https://help.openai.com/en/articles/9982051-using-the-chatgpt-windows-app · Mac: https://help.openai.com/en/articles/9295241
- [S44] Claude Quick Entry: https://support.claude.com/en/articles/12626668-use-quick-entry-with-claude-desktop-on-mac
- [S45] Arc for Windows (secondary): https://techcrunch.com/2024/04/30/the-browser-company-releases-arc-for-windows/ · https://speakinginswift.substack.com
