# Icon map — concept → SF Symbol → Lucide

Design System v3, `platform-design-system.md` §3.7. One metaphor per concept
on every platform: the Mac draws the SF Symbol, the web and Windows draw the
Lucide glyph (`lucide-react`, through `packages/web/src/components/icons`).
The web's concept names are the keys of `Icons` in
`packages/web/src/components/icons/concepts.ts`; add a concept there and here
together.

Sizes: 16 (compact / in-row, stroke 1.5) · 20 (toolbar / sidebar, 1.75) · 24
(touch navigation, 1.75). Colour is `currentColor`.

Home and Assistant are Klorn's own glyphs (`components/icons/glyphs.ts`). In
the sidebar, rail and tab bar the four destination icons carry a colour
(`--nav-*`): Home amber, Mail blue, Calendar green, Assistant violet.

Lanes are never icons — a lane is a dot plus its label.

| Concept | Web key | SF Symbol (Mac) | Lucide (web / Windows) |
|---|---|---|---|
| Home (the `/today` screen) | `today` | `house.fill` | `HomeSolid` (ours) |
| Mail | `mail` | `tray` | `Inbox` |
| Calendar | `calendar` | `calendar` | `Calendar` |
| Assistant | `assistant` | own shape | `AssistantBubble` (ours) |
| Files | `files` | `doc.on.doc` | `Files` |
| Approvals | `approvals` | `checkmark.seal` | `BadgeCheck` |
| Notifications | `notifications` | `bell` | `Bell` |
| Settings | `settings` | `gearshape` | `Settings` |
| Search | `search` | `magnifyingglass` | `Search` |
| Sidebar toggle | `sidebar` | `sidebar.left` | `PanelLeft` |
| Assistant panel | `assistantPanel` | `sidebar.right` | `PanelRight` |
| Reply | `reply` | `arrowshape.turn.up.left` | `Reply` |
| Reply all | `replyAll` | `arrowshape.turn.up.left.2` | `ReplyAll` |
| Forward | `forward` | `arrowshape.turn.up.right` | `Forward` |
| Done | `done` | `checkmark.circle` | `CircleCheck` |
| Later | `later` | `clock` | `Clock` |
| Mark unread | `markUnread` | `envelope.badge` | `MailOpen` |
| Star | `star` | `star` | `Star` |
| Label | `label` | `tag` | `Tag` |
| Archive | `archive` | `archivebox` | `Archive` |
| Delete | `delete` | `trash` | `Trash` |
| Send | `send` | `paperplane` | `Send` |
| Attach | `attach` | `paperclip` | `Paperclip` |
| Compose | `compose` | `square.and.pencil` | `Pencil` |
| Filter | `filter` | `line.3.horizontal.decrease` | `ListFilter` |
| Undo | `undo` | `arrow.uturn.backward` | `Undo2` |
| Add | `add` | `plus` | `Plus` |
| Close | `close` | `xmark` | `X` |
| Check | `check` | `checkmark` | `Check` |
| More | `more` | `ellipsis` | `Ellipsis` |
| Expand | `expand` | `chevron.down` | `ChevronDown` |
| Needs a higher plan | `locked` | `lock` | `Lock` |
| Disclosure | `disclosure` | `chevron.right` | `ChevronRight` |
| Back | `back` | `chevron.backward` / `arrow.left` | `ArrowLeft` |
| Forward (navigation) | `forwardNav` | `arrow.right` | `ArrowRight` |
| Open externally | `external` | `arrow.up.right.square` | `ExternalLink` |
| Keyboard shortcuts | `shortcuts` | `keyboard` | `Keyboard` |
