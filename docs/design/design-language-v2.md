# Design Language v2 — tokens

Status: approved by the founder 2026-10-31 (canvas "Klorn Design Language v2").
Wave 1 (this document + the token PR) puts the values below into all three
code bases. Screens migrate onto them in later waves.

**v3 (2026-12-15)** — Design System v3
(`docs/design/redesign-2026-12/platform-design-system.md` §3) keeps every v2
value and adds density modes, interaction-state tokens, forced colors and a
list of retired tokens. The tables below carry the v3 state; sections marked
**v3** are new.

This table is the single source of truth. If a platform file disagrees with
it, the platform file is wrong. The tests listed under **Guards** read the
platform files and fail when a value drifts.

## Tokens

### Colour

| Token   | Light     | Dark      | Notes |
|---------|-----------|-----------|-------|
| canvas  | `#FAFAFA` | `#0A0A0B` | The window background. Dark uses one neutral canvas on every platform (no navy). |
| surface | `#FFFFFF` | `#141416` | Panels, cards, list backgrounds. |
| raised  | `#FFFFFF` | `#1C1C1F` | Popovers and menus over a surface. The canvas gives no light value, so light raised = surface. |
| ink     | `#0B0D12` | `#F4F4F6` | Primary text. |
| ink-2   | `#3B4250` | `#A2A2AD` | Secondary text, field labels. |
| ink-3   | `#5B6270` | `#8E8E9A` | Metadata. The canvas gives no dark value; `#8E8E9A` is the existing dark ink-dim, measured ≥ 4.5:1 on every dark surface by the web token test. |
| accent  | `#0369A1` | `#38BDF8` | The one interaction colour: CTAs, focus, selection, links. Text on the fill: white (light) / `#0A0A0B` (dark). |
| hairline | `rgba(10,14,20,.08)` | `rgba(255,255,255,.08)` | 1px borders (flat depth). Control borders use `.14`. The dark value is an assumption (the canvas shows only a `.14` swatch border). |
| hover (v3) | `rgba(11,13,18,.04)` | `rgba(255,255,255,.06)` | Row and icon-button hover: an overlay, so it works on any surface. |
| pressed (v3) | `rgba(11,13,18,.08)` | `rgba(255,255,255,.10)` | Press. |
| selected (v3) | accent 10% `rgba(3,105,161,.10)` | accent 18% `rgba(56,189,248,.18)` | Selected row / sidebar item. |
| selected-strong (v3) | accent | accent | Multi-select check, the 3px leading bar of a focused selected row. |
| focus (v3) | accent | accent | Every focus-visible: 2px ring, 2px offset. |
| scrim (v3) | `rgba(10,14,20,.40)` | `rgba(0,0,0,.55)` | Behind sheets, dialogs, the palette. |

Lanes (v3: one table on every platform; dot = ink on a surface, chip = chip
ink on a 12% wash of the dot colour):

| Lane    | Dot / ink (light) | Dot / ink (dark) | Chip ink (light) | Chip ink (dark) |
|---------|-------------------|------------------|------------------|-----------------|
| Push    | `#BE123C` | `#FB7185` | `#9F1239` | `#FDA4AF` |
| Meeting | `#4F46E5` | `#818CF8` | `#4338CA` | `#C7D2FE` |
| Queue   | `#B45309` | `#FBBF24` | `#92400E` | `#FCD34D` |
| Info    | `#0E7490` | `#22D3EE` | `#155E75` | `#A5F3FC` |
| Silent  | `#57534E` | `#A8A29E` | `#57534E` | `#BCB6B1` |

The canvas proposes `#44403C` for the Silent chip ink. The existing
`#57534E` already clears 4.5:1 on the wash (web-lane-chip-contrast test), so
it stays. The dark Silent chip ink is `#BCB6B1`, one step above the spec
table's `#A8A29E`: with v3's overlays a chip on a selected or pressed dark row
measured 3.9:1, and `#BCB6B1` is the smallest step that clears 4.5:1 on every
surface under every overlay (4.6:1). The Mac's dark chip inks
(`DesignTokens.swift`) align to this table in T-mac.

The retired v1 AUTO lane has no token on any platform: a legacy AUTO row
renders in QUEUE's colours (`normalizeTier` folds AUTO into QUEUE).

**Forced colors (v3).** Under `@media (forced-colors: active)` (Windows
Contrast themes): the focus ring is `Highlight`; a selected item
(`aria-selected` / `data-selected`) is a `Highlight` fill with
`HighlightText`; pressed and current items keep a `Highlight` outline; lane
chips drop their colour for a 1px `CanvasText` border (the label carries the
lane); decorative gradients and glows are removed.

### Radius

| Role    | Value | Use |
|---------|-------|-----|
| chip    | 6  | Lane chips, fact chips, small in-row buttons, menu items inside a popover. |
| control | 10 | Buttons, fields, segmented tracks, list rows, popovers, menus, toasts. |
| card    | 16 | Bordered cards. |
| sheet   | 24 | Sheets (top corners on phones). |

Capsules (pills, avatars, switches) stay fully rounded and are not a radius token.

### Space

4pt grid: `4 · 8 · 12 · 16 · 24 · 32 · 48`. Touch targets ≥ 44. Pointer
controls 36 (32 in compact).

### Density (v3)

Three modes, set on `<html data-density>` before first paint
(`lib/platform.ts`). `default` is the web as it has always been sized;
`compact` is the desktop default (Windows app, and the web at ≥ 1200px with a
fine pointer); `comfortable` is touch. While the `DENSITY_V3` flag
(`NEXT_PUBLIC_DENSITY_V3`, default ON; `0` at build time turns it off) is off
every device is `default`. A
person's choice is stored in `localStorage` `klorn.density`. **A coarse
pointer always gets 44px targets, whatever the mode.**

| Token | default | compact | comfortable | Utility |
|-------|---------|---------|-------------|---------|
| `--control-h` (button / field / select) | 36 (coarse 44) | 32 | 44 | `h-control` |
| `--control-h-sm` (chip, in-row) | 28 | 24 | 32 | `h-control-sm` |
| `--control-hit-sm` (its hit area) | 32 (coarse 44) | 28 | 44 | `min-h-hit-sm` |
| `--row-h-mail` (2-line) | 64 | 52 | 64 | `h-row-mail` |
| `--row-h-mail-1` (1-line) | — | 36 | — | `h-row-mail-1` |
| `--row-h-list` (settings row, menu item) | 40 (coarse 44) | 28 | 44 | `min-h-row-list` |
| `--sidebar-item-h` | 36 (coarse 44) | 28 | 44 | `h-sidebar-item` |
| `--pane-pad` | 24 | 16 | 24 | `p-pane` |
| `--sidebar-w` | 240 | 220 | 240 | `w-sidebar` |
| `--list-w` | 400 | 360 (resizable 280–560) | 400 | `w-list` |

Compact type (fine pointer only): page 26/32 · title 20/26 · head 15/22 ·
body 14/20 · meta 12/16 · mono 12/18; label and caption keep their size. The
phone scale below 600px still wins on a narrow window. Nothing drops below
12px.

### Depth (hairline first)

| Level | Value | Use |
|-------|-------|-----|
| flat  | 1px border `rgba(10,14,20,.08)` | Default. Cards, rows, panels. |
| menu  | `0 1px 2px rgba(10,14,20,.06), 0 4px 12px -4px rgba(10,14,20,.10)` | Popovers, menus, listboxes, toasts. |
| sheet | `0 12px 32px -8px rgba(10,14,20,.18)` | Sheets, dialogs, the command palette (with a scrim). |

There are no other shadows. The same values are used in dark mode, where
the hairline does most of the work.

### Motion

| Token | Value | Use |
|-------|-------|-----|
| state | 120ms | Hover, press, toggle. |
| move  | 200ms | Popovers, toasts, anything that moves. |
| sheet | 320ms | Sheets and drawers, in and out. |
| ease  | `cubic-bezier(0.32, 0.72, 0, 1)` | Every transition. |

With Reduce Motion on, transitions are instant and nothing slides. The P1
names `--motion-enter` / `--motion-exit` are retired (v3) on the web.

### Type roles

| Role    | Web (px) | Mac (pt) | Phone (px @ default size) | Weight |
|---------|----------|----------|---------------------------|--------|
| page    | 34 | 28 | 30 | 650, tracking −0.025em (web) |
| title   | 22 | 22 | 21 | 650 |
| head    | 17 | 15 | 17 | 600 |
| body    | 15 | 13 | 16 | 400 |
| label   | 13 | 12 | 14 | 500 |
| meta    | 13 | 12 | 14 (`--role-label`) | 400 |
| caption | 12 | 11 | 13 | 400 |
| mono    | 13 Geist Mono | 12 SF Mono | 13 | 400 |

`label` is identity and controls (senders, buttons, chips); `meta` is
secondary metadata at the same size, regular weight (sender · time rows,
snippets, one-line reasons). Never write label with its weight overridden
(`text-role-label font-normal`, `Typo.label.weight(.regular)`): both are
guarded. Phone roles are sizes only (weight is set per CSS rule), so the phone
has no separate meta variable.

Faces: Geist + Pretendard (Hangul) on web, Windows and phones; SF on Mac.
Phones follow the OS text size (Dynamic Type / font scale) up to 200%.

## Per-platform mapping

### Web — `packages/web/src/app/globals.css`

| v2 | CSS variable / utility |
|----|------------------------|
| canvas / surface / raised | `--surface-app` / `--surface-canvas` / `--surface-elevated` (also `bg-canvas`, `bg-surface`, `bg-raised`) |
| ink / ink-2 / ink-3 | `--ink` / `--ink-2` / `--ink-3` (`text-ink`, `text-ink-2`, `text-ink-3`) |
| accent | `--accent-solid` (`bg-accent`, `bg-accent-solid`) |
| hairline | `--hairline`, `--hairline-control` (`border-hairline`) |
| radius | `rounded-chip` / `rounded-control` / `rounded-card` / `rounded-sheet` |
| depth | `shadow-menu` / `shadow-sheet` |
| motion | `--motion-state` / `--motion-move` / `--motion-sheet`; classes `duration-120` / `duration-200` / `duration-320` + `ease-fluid` |
| type | `text-role-page` … `text-role-mono` |
| hover / pressed / selected / selected-strong / focus / scrim (v3) | `--hover` … `--scrim` (`bg-hover`, `bg-pressed`, `bg-selected`, `bg-selected-strong`, `bg-scrim`; the `.focus-ring` utility reads `--focus`) |
| density (v3) | `--control-h` … `--list-w` per `[data-density]`; utilities in the Density table |
| shell / OS (v3) | `<html data-shell="web\|tauri\|capacitor" data-os="win\|mac\|other">`; variants `shell-tauri:`, `shell-win:`, `os-mac:`, `compact:` — for window chrome only, components read tokens |

The legacy type steps (`text-display` / `text-title` / `text-head` /
`text-body` / `text-label` / `text-caption`, 28/20/15/14/13/12) are retired:
every web call site uses the role utilities, the tokens are gone from
`globals.css`, and the `legacy-type` rule in
`.github/scripts/check-design-tokens.mjs` keeps them out. Its `label-as-meta`
rule (zero allowance) fails on `text-role-label` + `font-normal` in one class
expression — use `text-role-meta`.

**Retired in v3.** The legacy slate ramp — `ink-strong` / `ink-soft` /
`ink-mid` / `ink-dim` / `ink-muted`, `line` / `line-soft` / `line-strong`,
`surface-hover` / `surface-inset` / `surface-raised` — and the static accent
tints `accent-light` / `accent-muted` / `accent-dim` keep their values so
existing screens render unchanged, but the `retired-token` rule allows them in
no new file and a file in the baseline may only lose uses (Wave 4 takes the
baseline to 0). Use ink / ink-2 / ink-3, hairline / hairline-control, the
surface tokens and the hover / pressed / selected overlays. Already deleted,
with zero allowance: the AUTO lane tokens (`tier-auto*`, rule
`retired-auto-lane`), `brand-cream*` / `brand-ink*` and `--motion-enter` /
`--motion-exit` (rule `retired-token-gone`).

**Primitives (v3)**, in `packages/web/src/components/ui/`: Tooltip (label +
shortcut, 500ms), Kbd (caps per OS: ⌘ ⇧ ⌥ ⌃ on a Mac, Ctrl / Shift / Alt
elsewhere), ContextMenu (right-click, Shift+F10, Menu key), Checkbox (with a
mixed state), SplitPane (draggable, keyboard-resizable, remembers its width),
Toolbar (one Tab stop, roving focus), Dialog (alertdialog for destructive
confirms) and Toast (moved from `components/toast.tsx`, which re-exports it).
Menu items follow `--row-h-list`. Icons: `lucide-react` through
`components/icons` (`<Icon>` at 16 / 20 / 24 with stroke 1.5 / 1.75 / 1.75;
concept names in `docs/design/redesign-2026-12/icon-map.md`).

### Phone — `apps/mobile/src/styles/tokens.css`

| v2 | CSS variable |
|----|--------------|
| canvas / surface / raised | `--surface-app` / `--surface-card` / `--surface-raised` |
| ink / ink-2 / ink-3 | `--ink` / `--ink-2` / `--ink-3` |
| accent | `--accent` |
| radius | `--radius-chip` 6 · `--radius-control` 10 · `--radius-row` 10 · `--radius-card` 16 · `--radius-sheet` 24 |
| depth | `--hairline`, `--shadow-menu`, `--shadow-sheet` (legacy `--shadow-card` / `--shadow-float` / `--shadow-fab` map onto them) |
| motion | `--motion-state` / `--motion-move` / `--motion-sheet`, `--ease` |
| type | `--role-page` … `--role-mono` (with `-lh`); `--type-large-title` / `title` / `headline` / `body` / `callout` / `subhead` follow the roles. `--type-footnote` (12), `--type-caption` (11) and `--type-tab` (10.5) are below the role set and burn down per screen. |

### Mac — `apps/desktop-mac/Sources/KlornMac/Theme.swift`, `Shared/DesignTokens.swift`

| v2 | Swift |
|----|-------|
| canvas (dark) | `Theme.bgDark` = `#0A0A0B` |
| ink (light) | `Theme.textLight` = `#0B0D12` |
| accent | `Theme.accentSolidLight` / `accentSolidDark` |
| radius | `Theme.Radius.chip` 6 · `.control` 10 · `.card` 16 · `.sheet` 24 (rungs `sm/md/lg/xl`) |
| depth | `.elevation(.menu)` / `.elevation(.sheet)`, `Theme.hairlineOpacity` |
| motion | `Theme.Motion.state` / `.move` / `.sheet`, `Theme.Motion.fluid(_:)` |
| type | `Theme.TypeSize.*` (pure) → `Theme.Typo.page` / `title` / `head` / `body` / `label` / `meta` / `caption` / `mono` |

Every Mac call site names a role (buttons and fields are `.control`); the
rungs and raw numbers stay in Theme.swift, held there by the self-check's
radius guard.

## Device classes

The window decides the class, not the device. Web, the phone app and
Windows share the thresholds. The Mac maps its window width onto them.

| Class | Width | Shell |
|-------|-------|-------|
| cover | ≤ 359 | Push only, two actions, no nav. |
| phone | 360–599 | Five bottom tabs, one column, bottom sheets. |
| phone landscape | height < 500 | Thin rail, one column, collapsed top bar. |
| medium | 600–839 | Rail + list + reader. Hinge-aware: panes split at the hinge, nothing crosses it. |
| large | 840–1199 | Collapsible sidebar + list + reader. |
| desktop | 1200–1599 | Sidebar 240, list 400, reader. Today is list + 320 rail. |
| wide | ≥ 1600 | Content max 1440, centred. Today gets a third column. |

Phones at large text sizes drop to one column earlier. Safe areas apply on
every edge. Rotating, folding or resizing never loses the open item.

## Rules

- Lane colours are the only colours besides the accent. Everything else is neutral.
- One primary button per view. Destructive red appears only at the final confirm.
- No model names anywhere in the UI.
- No unmeasured claims in copy. Real dates, real counts, real states.
- Every lane decision shows its reason and quotes the mail.

## Guards

- `packages/api/src/__tests__/web-design-tokens-v2.test.ts`: web values, AA
  for the ink ramp, exactly two shadow tokens, role utilities, the ui
  primitives on the v2 system, and v3: the state tokens, the density table,
  compact type, forced colors and the retirements.
- `packages/api/src/__tests__/web-lane-chip-contrast.test.ts`: chip ink AA,
  the v3 lane table, and chip AA on hovered / pressed / selected rows.
- `packages/api/src/__tests__/web-ui-primitives-v3.test.ts`: the v3
  primitives' accessibility contract (roles, aria-*, keyboard).
- `packages/api/src/__tests__/web-platform.test.ts`: the data-shell / data-os
  / data-density stamp and the density defaults.
- `.github/scripts/check-design-tokens.mjs`: burn-down rules. `shadow-l2` and
  `shadow-l3` are retired with zero allowance; v3 adds `retired-token`
  (baseline burn-down) and `retired-token-gone`, and makes
  `retired-auto-lane` zero-allowance.
- `apps/mobile/src/styles/tokens.test.ts`: phone values, identical dark
  blocks, no navy literal left in the app.
- `KlornMac --self-check` (SelfCheckTokens.swift): Mac radii, depth, motion,
  type sizes, canvas, ink and accent.
