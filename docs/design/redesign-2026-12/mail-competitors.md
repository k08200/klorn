# Mail client competitor teardown (for redesign spec)

Researched 2026-12-14. Sources are official help/product pages where reachable, otherwise reputable press. Superhuman's help center (help.superhuman.com/hc/...) returns HTTP 403 to automated fetches, so some Superhuman details come from search-result excerpts of those pages or third-party shortcut lists and are marked accordingly. "(unverified)" = from memory or a single secondary source and not confirmed on an official page.

> **Headline finding:** Notion Mail was **shut down on 2026-09-22** (announced 2026-06-25). Notion said more than half of its Mail users handled email without opening the inbox, and it moved to agents and a Gmail AI connector instead ([Notion help](https://www.notion.com/help/notion-mail-inbox-is-going-away-what-to-do-next), [9to5Mac](https://9to5mac.com/2026/06/25/notion-shutting-down-its-ai-powered-email-client-including-mac-and-ios-apps/), [TNW](https://thenextweb.com/news/notion-mail-shuts-down-ai-agents-email-productivity)). Treat its patterns as historical reference, not a live competitor. The reason it gave for shutting down supports Klorn's chief-of-staff positioning.

---

## 1. Superhuman

1. **List density / row anatomy:** one line per conversation: sender(s), subject plus snippet, and time on the right. There are no avatars in the list. Label chips and read-status indicators sit inline (unverified: visual details come from product familiarity, not a doc). There is no density setting.
2. **Triage keys** (third-party list mirroring the official PDF, [tutorialtactic](https://tutorialtactic.com/?p=6593)):
   - Mark done `E`, Remind me (snooze) `H`.
   - Reply `R`, Reply all `Enter`, Forward `F`.
   - Next/prev `J`/`K`, select `X`.
   - Label `L` and remove label `Y` ([search excerpt of help center](https://help.superhuman.com/article/478-superhuman-command)), Move `V`.
   - Undo `Z`, Search `/`, Compose `C`, Star `S`, toggle read `U`, Mute `Shift+M`.
   - Next/prev split `Tab` / `Shift+Tab`.
   - Command palette `Cmd/Ctrl+K`, which also lists every shortcut ([help](https://help.superhuman.com/article/478-superhuman-command)).
   - Send later `Cmd+Shift+L`, Instant send (skip the undo delay) `Cmd+Shift+Z`, Send and mark done `Cmd+Shift+Enter`.
   - Shortcuts cannot be customized.
3. **Reading:** opening a conversation takes over the full view, with no persistent split pane (unverified). Conversation view is always on.
4. **Multi-account:** any number of Gmail/Outlook accounts. Switch with `Cmd+K → Switch Accounts` or `Cmd/Ctrl+1..9` ([help excerpt](https://help.superhuman.com/hc/en-us/articles/38456013850899-Managing-Accounts)). A "Unified Inbox" help article exists ([help](https://help.superhuman.com/hc/en-us/articles/38456456380051-Unified-Inbox)), but historically Superhuman was per-account, and the desktop-tabs-per-account workaround is still documented. How unified view distinguishes accounts is unverified.
5. **AI placement:**
   - **Auto Summarize:** a one-line summary above each conversation. It updates as new mail arrives, and `i` expands it ([blog](https://blog.superhuman.com/auto-summarize)).
   - **Instant Reply:** 3 full drafts at the bottom of the latest message. `Tab` cycles through them; on mobile you tap one ([help excerpt](https://help.superhuman.com/article/551-instant-reply)).
   - **Auto Labels** (Response needed / Waiting on / Meetings / Marketing), Auto Archive (marketing and cold pitches skip the inbox but stay under their label), Auto Drafts, and Auto Reminders ([blog](https://blog.superhuman.com/the-next-superhuman-ai/)).
6. **Compose:** inline in the thread for replies. New mail opens as an overlay composer (unverified). Send later, snippets/templates (unverified key), and Ask AI writing.
7. **Undo:** sends are held "a few seconds" by default, and Instant Send bypasses the hold (exact window and setting unverified). `Z` undoes the last action. **Get Me To Zero** bulk-archives everything older than a chosen time frame into Done, with options to keep Unread/Starred. It can be undone for **7 days** and is desktop only ([help](https://help.superhuman.com/article/503-get-me-to-zero), [mass archive](https://help.superhuman.com/hc/en-us/articles/38458328563603-Mass-Archive)).
8. **Search:** `/` opens search. Gmail-style operators work (unverified detail). Ask AI handles natural-language questions.
9. **Split Inbox:** tabs across the top of the inbox, each showing a conversation count. The help center recommends 7 or fewer. A split can come from a query or a custom Auto Label prompt ([blog](https://blog.superhuman.com/solving-customer-success-email-overload/)). Typical presets are VIP, Team, Calendar, News, Other (unverified list).
10. **Desktop vs web:** Electron-style desktop app with tabs per account (documented workaround). Get Me To Zero is desktop only.

## 2. Shortwave

1. **Rows:** one row per thread or **bundle**: a bundle collapses many threads into a single row with bulk actions. Instant one-sentence AI summaries can show per thread ([TechCrunch](https://techcrunch.com/2024/01/29/shortwave-email-client-will-show-ai-powered-summaries-automatically)). Avatars and density options are unverified.
2. **Keys** ([docs](https://www.shortwave.com/docs/references/command-palette/)):
   - Done `D` or `E`, Snooze `B` or `H`.
   - Reply `R`, Reply all `A`, Forward `F`.
   - Next/prev `J`/`K` or arrows, Select `X`, Label `L`, Star `S`.
   - Undo `Z` or `Ctrl+Z`, Search `/`, Compose `C`.
   - Ask AI about a thread `Y`, AI Assistant panel `Cmd/Ctrl+J`.
   - Command palette `Cmd/Ctrl+K`, also `Ctrl+Shift+K` / `Ctrl+Shift+P`. `Shift+?` shows the cheat sheet.
   - Done, Snooze, Label, Move and Delete all work on a focused bundle.
3. **Reading:** the thread opens full-width. The AI Assistant lives in a **right sidebar** on web/desktop; on mobile it is the sparkle icon ([docs](https://www.shortwave.com/docs/guides/ai-assistant)).
4. **Multi-account:** add accounts from the avatar menu. Switch with `Ctrl+1/2/3`; on mobile, swipe on the avatar. **No unified inbox** by default; the documented workaround is Gmail forwarding plus aliases ([docs](https://www.shortwave.com/docs/how-tos/multi-account), [unified](https://shortwave.com/docs/how-tos/unified-universal-inbox-support)).
5. **AI:** sidebar assistant that knows what is on screen, so "this email" refers to the open thread. **Ghostwriter** learns your voice from sent mail and powers one-click instant replies, "Improve draft" in compose, and Tab autocomplete ([docs](https://www.shortwave.com/docs/guides/ai-assistant)). AI filters are natural-language rules.
6. **Compose:** inline. You can change the send-as alias from the compose box ([blog](https://www.shortwave.com/blog/2022-year-in-review/)).
7. **Undo:** `Z` undoes the last action. Undo-send length is unverified.
8. **Search:** `/`, plus AI search over the whole archive.
9. **Categorization:** **Splits** are inbox tabs; each can hide when empty, auto-bundle by sender, or turn bundling off. **Bundles** group related mail into one row. **Todos** pull emails across splits, with notes and priorities. **Delivery schedules** batch when certain mail arrives ([docs](https://www.shortwave.com/docs/guides/customize-your-shortwave-settings/), [blog](https://www.shortwave.com/blog/split-email-inbox-by-importance)). Pins and natural-language snooze ([App Store](https://apps.apple.com/app/shortwave-email/id1559784681)).
10. **Desktop:** desktop app with the same shortcuts. Offline is unverified.

## 3. Spark (Readdle; "Spark +AI" is the current app on Mac and Windows; Spark Classic is Mac-only)

1. **Rows / inbox styles** ([help](https://sparkmailapp.com/help/manage-your-inbox/customize-your-inbox)):
   - **Classic** (chronological simple list).
   - **Unread Cards:** cards for Gatekeeper, Priority, People, Notifications, Newsletters, Pins, Seen, Shared Drafts. Each card has one batch action: Mark Read / Done / Delete.
   - **Focused List:** important and Priority mail first, category groups on top, **no previews**.
   - A switcher sits top-left on desktop. **Priority** senders are highlighted and pinned on top ([features](https://sparkmailapp.com/features)).
2. **Keys:** four selectable presets (Spark, Apple Mail, Gmail, Custom) under Settings → Shortcuts. You can rebind each action ([Spark Classic help](https://support.readdle.com/spark/tips-tricks/use-keyboard-shortcuts); the +AI equivalent is unverified). **Command Center** `Cmd/Ctrl+K` ([help](https://sparkmailapp.com/help/manage-your-inbox/customize-your-inbox)). Swipes are configurable ("Swipes and shortcuts", [features](https://sparkmailapp.com/features)).
3. **Reading:** 3-pane on desktop (unverified for +AI).
4. **Multi-account:** "Every account in one inbox — or kept separate" ([features](https://sparkmailapp.com/features)).
   - Focused List: each account can be Group / Show All / Hide All, and Hide All drops it from the unified view.
   - Unread Cards: grouping is Unified / Grouped by address / Per Account, set per card ([help](https://sparkmailapp.com/help/manage-your-inbox/customize-your-inbox)).
5. **AI:** summarizes long threads into action items, drafts replies, rephrases and changes tone ([App Store](https://apps.apple.com/app/id6445813049)). "Auto-Drafts" ("Your replies, already drafted"). Plus tier advises, Pro tier acts on your behalf. Summary placement is unverified.
6. **Compose:** templates with variables that can be shared with a team. Real-time **shared drafts**. Send Later and follow-up reminders ([features](https://sparkmailapp.com/features)).
7. **Undo:** undo send exists (window unverified).
8. **Search:** natural-language search (unverified detail).
9. **Model:** Smart Inbox (people vs newsletters vs notifications) plus **Gatekeeper**, which pre-screens first-time senders. Gatekeeper can screen before the inbox, inside the inbox, or be off; it is a paid feature ([help](https://sparkmailapp.com/help/manage-your-inbox/customize-your-inbox)). **Mark as Done** archives and stays hidden unless the thread gets an update. **Set Aside** holds mail for later. Notifications can be limited to real people.
10. **Desktop:** native Mac and Windows apps with people-only notifications. User reviews complain that Spark 3 is slower and less stable ([clean.email](https://clean.email/blog/ai-for-work/spark-mail-ai-review)).

## 4. HEY (Basecamp)

1. **Rows:** the Imbox has two zones: **"New for You"** at the top and **"Previously Seen"** below ([features](https://hey.com/features/)). Sender avatars are prominent (unverified sizing). The Feed renders newsletters **already open**, as a scrollable stream.
2. **Keys** ([shortcuts](https://hey.com/keyboard-shortcuts/)):
   - HEY menu (command palette equivalent) `h` or `Meta+J`.
   - Imbox `1`, Reply Later `4`, Set Aside `5`.
   - Write `w`, Search `s` or `/`, next/prev row `j`/`k`.
3. **Reading:** each thread opens as a full page with no split pane. **Merge threads**, **Rename subjects** (changes your view only), and **Ignore** (mute) are available ([how it works](https://hey.com/how-it-works)).
4. **Multi-account:** built for HEY addresses and custom domains, not a multi-provider client (unverified details).
5. **AI:** minimal in the UI. The features page references AI agents, a HEY CLI, and use with ChatGPT/Claude ([features](https://hey.com/features/)).
6. **Compose:** Snippets live in the HEY menu. Send later is unverified.
7. **Undo:** unverified.
8. **Search:** `/` or `s`. **All Files** collects every attachment ([how it works](https://hey.com/how-it-works)). **Clips** save snippets of text.
9. **Model:** the **Screener** asks Yes or No for every first-time sender. Senders you admit are routed to **Imbox** (read now), **The Feed** (newsletters) or **Paper Trail** (receipts). **Reply Later** and **Set Aside** stacks sit at the bottom of the screen. **Focus & Reply** opens every Reply-Later email on one page, each with a reply box. **Bubble Up** resurfaces a thread later. **Speakeasy** codes let a sender bypass the Screener. Spy-pixel blocking shows who tried to track you ([features](https://hey.com/features/)).
10. **Desktop:** per-sender and per-thread push notification choice (from the web page; desktop specifics unverified).

## 5. Notion Mail (shut down 2026-09-22; historical reference)

- **Views:** each auto-label becomes a **sidebar view**. A label can **"Show in inbox"** (copy) or **"Filter from inbox"** (move out) ([guide](https://www.notion.com/help/guides/organize-your-inbox-with-notion-ai-auto-labeling); search excerpt, since the live page now redirects).
- **AI labeling:** you name a label and write instructions. Notion shows **sample matches before you confirm**, can backfill past mail over a chosen time range, and learns from manual add/remove. Editing a label can strip it from mail that no longer matches.
- **Keys:** compose `c`, send `Cmd+Enter`, send and archive `Cmd+Shift+Enter`, undo `z`, palette `Cmd+K` / `Cmd+P`. No custom bindings and no AZERTY support ([help](https://www.notion.com/help/notion-mail-keyboard-shortcuts)).
- Gmail only. Drafts and scheduled sends did not migrate when it shut down ([help](https://www.notion.com/help/notion-mail-inbox-is-going-away-what-to-do-next)).

## 6. Gmail (web)

1. **Density:** Default (attachment chips in the row), Comfortable, Compact ([Workspace help](https://support.google.com/a/users/answer/9696522?hl=en), [quick settings](https://workspaceupdates.googleblog.com/2020/05/new-gmail-quick-settings-optimize-inbox.html)). Row: checkbox, star, importance marker, sender, label chips, subject, snippet, attachment chips, date. Hovering shows archive / delete / mark read / snooze icons in place of the date.
2. **Keys** (keyboard shortcuts must be enabled; [help](https://support.google.com/mail/answer/6594)):
   - Archive `e`, Snooze `b`.
   - Reply `r`, Reply all `a`, Forward `f`.
   - Older/newer conversation `j`/`k`; next/prev message within a conversation `n`/`p`.
   - Select `x`, Label `l`, Move `v`, Mute `m`.
   - Undo `z`, Search `/`, Compose `c`, Go to inbox `g` then `i`.
   - Read / unread `Shift+i` / `Shift+u`, Spam `!`, Delete `#`.
   - No command palette.
   - Mobile swipes are configurable (archive / delete / mark read / move / snooze / none) (unverified list).
3. **Reading pane:** No split / Right of inbox / Below inbox. Conversation view on/off ([Workspace help](https://support.google.com/a/users/answer/9696522?hl=en)).
4. **Multi-account:** one account per tab, switched with the avatar menu. **No unified inbox** on web. Send-as aliases.
5. **AI:** Gemini **summary card at the top of the email** on longer threads; it updates with replies and can be collapsed. A "Summarize this email" chip is the manual fallback. English only, paid tiers, off by default in the EU and Japan ([Workspace Updates](https://workspaceupdates.googleblog.com/2025/05/gemini-summary-cards-gmail-app.html), [9to5Google](https://9to5google.com/2025/05/29/gmail-gemini-summary-cards/)). Smart Reply chips sit under the message. "Help me write" is in compose.
6. **Compose:** docked window bottom-right that you can stack, pop out, or make full screen. Inline reply. Schedule send. Templates (unverified menu path).
7. **Undo:** undo send of **5 / 10 / 20 / 30 s** ([help](https://support.google.com/mail/answer/2645922?hl=en)). A toast with "Undo" appears after archive, label, and other actions.
8. **Search:** full operator grammar (`from:`, `has:attachment`, `older_than:`, ...), an advanced-search form, and search chips ([help](https://support.google.com/mail/answer/7190)).
9. **Model:** category tabs (Primary / Social / Promotions / Updates / Forums), Priority Inbox, Multiple Inboxes, and importance markers.
10. **Desktop:** none (browser or PWA only).

## 7. Outlook: new Outlook for Windows and Outlook for Mac

1. **Rows:** avatar, sender, subject, preview, time, flag/pin icons. Density Full / Medium / Compact (unverified naming for new Outlook). Hovering shows quick actions (delete, flag, pin, read).
2. **Keys, new Outlook for Windows** ([support](https://support.microsoft.com/en-us/office/keyboard-shortcuts-for-outlook-3cdeb221-7ae5-4c1d-8c1d-9e63216c1efd)):
   - Reply `Ctrl+R`, Reply all `Ctrl+Shift+R`, Forward `Ctrl+F`.
   - Next/prev `Ctrl+>` / `Ctrl+<`, Flag `Insert`, Read / unread `Ctrl+Q` / `Ctrl+U`.
   - New `Ctrl+N`, Send `Ctrl+Enter`, Undo `Ctrl+Z`, Calendar `Ctrl+2`, Open in new window `Shift+Enter`, Folder pane `Ctrl+Y`.
   - Archive (`Backspace` in Windows, unverified) is not listed. Outlook on the web lets you pick a Gmail / Yahoo / Outlook shortcut preset (`E` = archive); new Outlook does not document presets.
   - `?` lists all shortcuts. Shortcuts cannot be customized, only disabled ([MS accessibility blog](https://blogs.microsoft.com/accessibility/accessibility-and-usability-improvements-in-the-new-outlook-for-windows/), [Q&A](https://learn.microsoft.com/en-us/answers/questions/4627876/outlook-keyboard-shortcuts)).
3. **Reading pane:** right / bottom / hidden. Conversation grouping is configurable, and messages pop out into their own window.
4. **Multi-account:** Gmail and iCloud supported, with **account nicknames** and per-account notifications ([what's new](https://support.microsoft.com/office/what-s-new-in-new-outlook-for-windows-c4c33813-1e9a-4304-8499-90fe7f164bd1)). A unified "All accounts" inbox is unverified.
5. **AI:** **"Summary by Copilot" box at the top of the thread** with **numbered citations** that jump to the source message. Copilot also summarizes attachments (Word / PPT / PDF) in the reading pane ([Copilot help](https://support.microsoft.com/en-us/outlook/welcome-to-copilot-in-outlook)).
6. **Compose:** inline reply or pop-out window. Schedule send. Templates via New → Mail from template.
7. **Undo send:** delay-send options were raised to **30 s** in the Jan 2026 release notes ([release notes](https://learn.microsoft.com/en-us/officeupdates/release-notes-outlook-new)). Pin and unpin became undoable in Apr 2026. On Mac, undo send works through a user-set delay or outbox rule ([Outlook 2024 Mac](https://support.microsoft.com/en-us/office/what-s-new-in-outlook-2024-for-mac-c2bb1caa-b789-4267-835c-e9701290d89e)).
8. **Search:** KQL-style operators (`from:`, `hasattachments:`) and filter dropdowns (unverified detail).
9. **Model:** **Focused / Other** tabs, plus Sweep, rules, categories (colored tags), Pin, Snooze (Mac confirmed; Windows unverified), Flag → To Do.
10. **Desktop:** offline store (30-day default sync window, offline search and attachments), drag attachments, multiple windows, and native notifications ([what's new](https://support.microsoft.com/office/what-s-new-in-new-outlook-for-windows-c4c33813-1e9a-4304-8499-90fe7f164bd1)). Legacy Outlook for Mac support ends Oct 2026 (per search excerpt; unverified).

## 8. Apple Mail (macOS 15.4+ with Apple Intelligence)

1. **Rows:** sender, subject, 2-line preview, time, contact photos (added with categories). **With Apple Intelligence, the preview is replaced by an AI summary under each unread email.** Settings → Viewing → "Summarize Message Previews" turns it off ([Apple](https://support.apple.com/guide/mac-help/mchlb2dbea8f)). Preview line count is configurable (unverified for 15.x).
2. **Keys:** standard menu shortcuts: `Cmd+R` reply, `Cmd+Shift+R` reply all, `Cmd+Shift+F` forward, `Ctrl+Cmd+A` archive, `Cmd+Shift+U` unread, `Cmd+N` new, `Cmd+Shift+D` send, `Cmd+Z` undo (unverified, from familiarity). No single-letter keys. Trackpad swipes in the list.
3. **Reading:** classic layout (pane below) or default (pane right); messages open in a window on double-click.
4. **Multi-account:** a unified "All Inboxes" mailbox plus per-account inboxes in the sidebar. You pick the sending account in the From field.
5. **AI:** list-row summaries; a **Summarize button at the top of an open message** that covers the whole thread; **Priority Messages** (View → Show Priority Messages pins time-sensitive mail at the top); **Smart Reply** suggestions in the message field, refined with Writing Tools ([Apple](https://support.apple.com/guide/mac-help/mchlb2dbea8f)).
6. **Compose:** separate windows (multi-window by design), Send Later, Remind Me, follow-up suggestions.
7. **Undo:** Undo Send with a configurable delay (Off / 10 / 20 / 30 s; unverified on Mac).
8. **Search:** natural-language search with tokenized suggestions (From: / Subject: chips) and Smart Mailboxes.
9. **Model:** **Primary / Transactions / Updates / Promotions** plus an All Mail view. Time-sensitive mail from other categories also appears in Primary. "Categorize Sender" sets the category for all future mail from that sender. No custom categories (Smart Mailboxes are the workaround). **Digest view** groups a sender's mail ([Computerworld](https://www.computerworld.com/article/3951741/how-to-use-apples-mail-categorization-ai-in-macos-15-4.html), [iCloud guide](https://support.apple.com/guide/icloud/mmafbebd3108/icloud)). Categorizing works without Apple Intelligence ([MacRumors](https://www.macrumors.com/2025/02/21/revamped-mail-app-mac-ipad/)). It can be turned off from the "..." menu above the list. Heise reported user confusion ([heise](https://heise.de/-10336514)).
10. **Desktop:** Quick Look on attachments, Services, Share sheet, Handoff, drag-and-drop of messages to Finder (.eml), notification actions, Focus filters, rules, AppleScript and Shortcuts (from general macOS familiarity).

## 9. Mimestream (native macOS Gmail client, Swift, Gmail API rather than IMAP)

1. **Rows:** **compact or expanded** list layouts. Each message shows an account color swatch, Google or Contacts profile photos, and Gmail-matched monogram colors ([MacStories](https://www.macstories.net/reviews/mimestream-the-perfect-email-app-for-gmail-users-on-the-mac/), [1.0 post](https://mimestream.com/blog/whats-new-in-1.0)).
2. **Keys:** Mimestream's own set, **or switch to the Gmail or Apple Mail preset**. Swipe actions are configurable per direction: Unread/Starred, Archive, Trash, Spam, Move, Label, Snooze, None ([MacStories](https://www.macstories.net/reviews/mimestream-the-perfect-email-app-for-gmail-users-on-the-mac/)). `Cmd+R` replies to the selected message inside a thread ([1.0](https://mimestream.com/blog/whats-new-in-1.0)).
3. **Reading:** three-pane layout: sidebar, list, message. Customizable toolbar with search field. The message header has star, reply, and a More menu ("Copy Gmail link").
4. **Multi-account:** **Profiles** (Work / Personal, each with icon and color) appear as buttons at the top of the sidebar with unread counts. Accounts within a profile are unified by default. **Per-account color** shows as a swatch on each message and as the label color in the sidebar. Compose from any Gmail alias ([site](https://mimestream.com/), [1.0](https://mimestream.com/blog/whats-new-in-1.0)).
5. **AI:** none advertised.
6. **Compose:** separate windows; **templates with variables** (predefined fields or custom fields that prompt for values); Send and Archive; per-account signatures for new mail vs replies; Markdown and code blocks; @mentions that add recipients.
7. **Undo send:** `Cmd+Z` reopens the draft. The window goes **up to 30 s** ([MacStories](https://www.macstories.net/reviews/mimestream-the-perfect-email-app-for-gmail-users-on-the-mac/)).
8. **Search:** Gmail-backed search (Gmail operators). The list can be filtered to unread or starred.
9. **Model:** Gmail categories and labels with colors; server-side Gmail filters are editable in the app.
10. **Native affordances:** **notification schedules per profile** (work alerts pause after hours, and the dock badge excludes those accounts), **Focus Filters**, menu bar extra listing unread mail, Dock badge, multiple windows, Share, image Markup, Continuity Camera, tracker blocking for 75+ services, and in-app calendar invite RSVP ([site](https://mimestream.com/)). No iOS app and no Shortcuts support ([MacStories](https://www.macstories.net/reviews/mimestream-the-perfect-email-app-for-gmail-users-on-the-mac/)).

---

## Cross-cutting patterns worth stealing

1. **Use the Gmail single-letter key set as the base.** Bind `e` Done, `h`/`b` snooze, `r` / `a` / `f`, `j` / `k`, `x` select, `l` label, `v` move, `z` undo, `/` search, `c` compose. Superhuman, Shortwave and Gmail agree on almost all of these. Offer a Gmail / Apple Mail preset like Spark and Mimestream do, and put `Cmd/Ctrl+K` on top as the palette, with the shortcut shown next to each command.
2. **Lanes as tab-style splits with live counts.** Superhuman's split tabs show conversation counts, and `Tab` / `Shift+Tab` cycles them. This maps directly onto Klorn's 5 lanes. Shortwave's option to hide a split when it is empty keeps the bar clean.
3. **Collapse noisy senders into one row (bundling).** Shortwave bundles, Spark cards and Apple's Digest view each turn N newsletters into one row with one Done. This fits INFO and SILENT.
4. **One-line AI summary pinned above the thread, updated live, expandable on one key.** Superhuman uses `i` to expand. Outlook adds numbered citations that jump to the source message, which is the trust pattern Klorn's "why this lane" reason should copy.
5. **Optional AI summary in place of the row preview.** Apple shows the summary under each unread row with a single toggle to revert. Make it opt-in and show it on unread only.
6. **Reply suggestions at the bottom of the latest message.** Superhuman offers 3 full drafts there and `Tab` cycles them. Gmail and Apple use chips. Both live where the eye already is when you decide to reply.
7. **Bulk "get me to zero" with a long undo.** Superhuman archives everything older than a chosen date, with Keep-Unread/Starred options and a 7-day undo. It is the safe way to clean up a backlog.
8. **Configurable undo send of 5–30 s** (Gmail, new Outlook, Mimestream), plus an explicit per-message "instant send" escape (Superhuman `Cmd+Shift+Z`). Pair it with an undo toast for every reversible action.
9. **Screen first-time senders (gatekeeper).** HEY's Screener and Spark's Gatekeeper ask a Yes/No question once per sender and remember the answer. "Categorize Sender → all future mail" (Apple) and "teach by relabeling" (Notion) are the lighter versions. They map to a "train this lane" affordance.
10. **Show labeled samples before saving a rule.** Notion showed matching emails before you confirmed a label and could backfill a chosen time range. This is useful for any user-defined classification.
11. **Reply Later stack plus Focus & Reply batch page.** HEY lays all pending replies out on one page, each with a reply box. Klorn's QUEUE and Approvals could use the same batch-processing layout.
12. **Per-account color swatch on every row** (Mimestream), plus profiles that group accounts (Work / Personal), per-account visibility in the unified view (Spark: Group / Show All / Hide All), and `Ctrl+1..9` account jump (Superhuman, Shortwave).
13. **Notification schedules per profile or account, tied to OS Focus.** Mimestream also keeps off-hours accounts out of the Dock badge. Spark limits notifications to real people only. Both are good fits for PUSH.
14. **Native desktop wins to target:** menu-bar extra with unread or PUSH list, compose in its own window, Quick Look and drag-out of attachments, notification actions (Archive / Reply), offline cache with a sync window (Outlook defaults to 30 days), Focus filters.
15. **Inline reply and send-and-done in one key.** `Cmd+Shift+Enter` in Superhuman and Notion; "Send and Archive" in Mimestream.

## Patterns to avoid

- **Too many category tabs or splits.** Superhuman itself recommends 7 or fewer. Gmail's 5 tabs and Apple's auto categories drew "where's my mail" confusion ([heise](https://heise.de/-10336514)). Klorn's fixed 5 lanes are already the right ceiling; do not add user tabs that look like lanes.
- **Classification you cannot correct.** Apple has no custom categories, and Spark users ask to recategorize mail manually. Always offer a one-key "move to lane / train sender".
- **An all-or-nothing AI switch.** Gmail's summary cards can only be disabled by turning off Gemini entirely. Give each AI surface its own toggle.
- **Hiding previews entirely.** Spark's Focused List drops previews, which makes scanning hard. Keep a snippet or summary line.
- **No unified inbox, or unified with no account cue.** Shortwave and Superhuman have no or weak unified view, and Gmail web has none. A unified view without color or account markers makes send-from mistakes likely.
- **Non-customizable, layout-specific shortcuts.** Superhuman, new Outlook and Notion do not allow rebinding, and Notion did not support AZERTY. Support non-US layouts and offer presets.
- **Separate shortcut sets per surface.** New Outlook lacks an archive key and the web presets that Outlook on the web has. Keep keys identical across web and desktop.
- **Shortcuts that only work in one place or need a setting.** Gmail requires keyboard shortcuts to be enabled first. Turn them on by default and show the hint in tooltips.
- **Building a whole client around AI while users bypass the inbox.** Notion Mail shut down after about a year because over half its users worked email through AI without opening the inbox. The lesson is to make the agent and Approvals the primary surface and keep the mail UI as a fast, lean fallback, not a feature-maximal destination.
- **Over-enthusiastic generated drafts.** Reviewers called Superhuman's auto-drafts too salesy ([TechCrunch](https://techcrunch.com/?p=3139498)). Learn voice from sent mail (Shortwave Ghostwriter) and default to short replies.
