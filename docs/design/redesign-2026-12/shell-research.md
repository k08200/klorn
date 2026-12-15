# App-shell reference research for Klorn (raw notes)

Researched 2026-12-14 with web search and page fetches only. Legend:
- **[V]** verified on an official page (help center, docs, changelog, HIG/Learn)
- **[R]** from a reputable third-party review or news source
- **[U]** unverified or inferred: the claim comes from memory, from a snippet only, or from conflicting sources. Check before relying on it.

Some pages refused automated fetches: help.superhuman.com `/hc/` articles returned 403, and the First Round onboarding article is paywalled. Where that happened, the claim relies on search snippets and is marked [U] or [R].

## 0. Market-context notes for 2026

- **Notion Mail is shutting down on 2026-09-22.** Notion announced in June 2026 that it is ending the inbox product "to focus on agents". Gmail-connected agent email tools keep working. Drafts, snippets and auto-label instructions must be exported first. [R][V] https://www.notion.com/help/notion-mail-inbox-is-going-away-what-to-do-next , https://www.androidauthority.com/notion-mail-is-shutting-down-3681674/
  - Lesson: a standalone AI inbox inside a broader workspace product did not survive. The vendor kept the agent layer that reads mail and dropped the mail UI.
- **Arc is sunset.** Dia is the successor. Arc AI features turn off and sign-in/sync end on 2026-11-23, and Arc import into Dia is possible until 2026-12-22. [V] https://arc.net/
- **Grammarly renamed itself Superhuman (2025-10-29).** The email app is now "Superhuman Mail". The company also launched "Superhuman Go", a cross-app assistant for 100+ apps. [R] https://techcrunch.com/2025/10/29/grammarly-rebrands-to-superhuman-launches-a-new-ai-assistant/
- **Linear shipped "Linear Agent" (2026-03)** and a **Priority inbox tab (2026-09)**. [V]
- **Sunsama now has an AI planning agent (beta).** It writes a plan and you review it. [V]

The overall trend: every product here is adding an "agent" surface. The winning shells keep the agent as a **panel or tab beside the work**, with a review/undo step. They do not replace the work list with chat.

---

## 1. Superhuman Mail

Sources:
- https://help.superhuman.com/article/441-splits
- https://help.superhuman.com/article/453-unified-inbox
- https://help.superhuman.com/article/503-get-me-to-zero
- https://help.superhuman.com/article/456-mass-archive
- https://blog.superhuman.com/the-next-superhuman-ai/
- https://blog.superhuman.com/new-in-superhuman-ai-agentic-writing-ask-ai-android/
- https://help.superhuman.com/hc/en-us/articles/38458628979091-Ask-AI
- https://superhuman.com/calendar
- https://techcrunch.com/2025/02/19/superhuman-introduces-ai-powered-categorization-to-reduce-spammy-emails-in-your-inbox

1. **Home / "what needs me now".** There is no dashboard: the home screen is the inbox, sliced into **Split Inbox** tabs across the top (e.g. Important / Other / Team / VIP / Calendar / custom). AI **Auto Labels** classify each message (respond-needed, meeting request, marketing, pitch, social, news) [V blog]. The help center says the set is "six fixed labels", while the blog lists four [U on the exact count]. **Auto Archive** skips marketing, pitches and social mail out of the inbox, while keeping it viewable under its label [V]. The inbox-zero end state shows a full-bleed image as a reward [R, widely documented].
   - **"Get Me To Zero"** bulk-moves mail older than a chosen time frame into Done. Done mail is never deleted. You can keep Unread or Starred mail in the inbox, and undo within 7 days via Cmd+K → Bulk Actions [V 503/456].
2. **Sidebar.** Historically there was **no persistent sidebar**: a slide-out folder/label list opened via Cmd+K or `g` shortcuts. Since 2025 there is a **left rail/sidebar** hosting **Ask AI** and the calendar [V blog]. Settings sit behind Cmd+K → "Settings" [U on exact menu path].
3. **AI + mail + calendar.**
   - The calendar is a **right-hand day panel inside the mail window**. Press `0` or Cmd+K → "Open Day"; `B` creates an event [V snippet].
   - **Ask AI** lives in a dedicated left sidebar; press `?`. It is chat-style and answers questions about mail (and scheduling). Business and Enterprise plans only [V].
   - **Write with AI** is Cmd/Ctrl+J. It pulls from inbox, calendar availability and the web, and opens Ask AI when it has a clarifying question [V].
   - Auto Drafts and Auto Reminders: when a reminder fires, the thread resurfaces with a pre-written follow-up draft [V blog].
4. **Command palette.** **Cmd/Ctrl+K ("Superhuman Command")** is the spine of the product. It handles navigation, every action, settings, account switching, split configuration and bulk actions. Each palette row teaches the single-key shortcut for that action [V/R]. A global system hotkey is not documented [U].
5. **Accounts.**
   - Cmd+K → "Switch Account". **Cmd/Ctrl+1, 2, …** jumps between accounts [V].
   - Desktop supports **tabs (Cmd/Ctrl+T)**, e.g. executive and assistant accounts side by side [V EA article].
   - A **Unified Inbox** option exists [V title]. Splits are configured per account [V mobile note].
6. **Settings.** Reached through Cmd+K commands ("Split Inbox Settings", "Calendar Settings"…) rather than a browseable tree [V]. The full page layout is [U].
7. **Onboarding.**
   - The famous approach was a 30-minute human 1:1 onboarding call, which was later replaced by fully self-serve in-product onboarding. The rebuild took about 3 more years [R firstround snippet].
   - Self-serve teaches shortcuts by having the user act on their own real mail, and pushes "Get Me To Zero" on day 1 for an instant win [U on exact flow; the article is paywalled].
   - A product-led free trial replaced pay-before-you-try [R].
8. **Notifications.** Push and desktop notifications can be limited to important mail (VIP/Important split) [U]. Auto Reminders put mail back into the inbox instead of a separate bell [V].
9. **Desktop.** Mac/Windows apps exist (Electron, per the common understanding [U]). They support tabs for multi-account work [V]. No menu-bar extra or global quick-capture hotkey was found [U].

## 2. Linear

Sources:
- https://linear.app/docs/inbox
- https://linear.app/changelog/2026-09-03-priority-inbox
- https://linear.app/changelog/2024-12-18-personalized-sidebar
- https://linear.app/docs/account-preferences
- https://linear.app/changelog/2026-03-24-introducing-linear-agent
- https://linear.app/docs/get-the-app
- https://linear.app/changelog/2019-10-07-contextual-command-menu

1. **Home.** There is no dashboard. The personal entry points are **Inbox** (notifications for work needing you) and **My Issues** (Assigned / Created / Subscribed / Activity, plus a delegated-to-agent section) [V].
   - Inbox has a **Priority tab** (2026-09). Linear picks the defaults for it, and users can adjust sources or filters. The regular inbox stays available [V].
2. **Sidebar.**
   - Top personal block: Inbox, My Issues, plus optional Reviews/Pulse etc.
   - "Workspace" section: Projects, Views, Initiatives, Teams, Customers.
   - "Your teams": each team expands one level into Issues / Projects / Views / Triage / Cycles.
   - Nesting is **two levels max**.
   - The **personalized sidebar** (2024-12) lets you reorder, hide items into a **"More" menu**, and choose **count vs dot** badges. Right-click → "Customize sidebar" [V].
   - Collapse with `[` [V].
   - Settings are reached from the workspace name in the top-left [V].
3. **AI.** **Linear Agent** is a chat that opens in the **bottom-right of the desktop app**, Cmd/Ctrl+J [V]. You can select text and press Cmd+J to send it as context. It is also reachable via `@Linear` mentions, Slack and Teams [V]. Saved conversations become **skills** that run via slash command [V]. There is no separate AI tab.
4. **Command menu.** **Cmd/Ctrl+K** is contextual: actions apply to the current selection or issue, alongside navigation and creation [V 2019 changelog].
   - Two-key `G then X` navigation, e.g. `G I` for Inbox and `G S` for settings [V].
   - Cmd/Ctrl+N creates something based on the current view [V snippet].
   - `?` opens help/shortcuts [V].
5. **Workspaces.** Switch from the workspace-name menu, top-left. Multiple workspaces are supported; the shortcut is [U].
6. **Settings.** Redesigned 2024-12 into four groups: **Account** (Profile, Preferences, Notifications, …), **Features** (workspace features), **Administration** (admins only), and **Your teams**. Each team has a one-page summary. Notifications are organized **by channel** (desktop / mobile / email / Slack) [V]. It renders as a full-page settings view with its own left nav [V/R].
7. **Onboarding.** Workspace creation leads to an invite step, then a sample/template workspace [U].
8. **Notifications.** **Inbox is the notification center**; there is no bell.
   - Actions: snooze (`H`), delete (Backspace), mark read (`U`), reminders that arrive in Inbox. Inbox has no archive.
   - Retention cap: 2,000 notifications.
   - The badge count is configurable for the priority inbox [V].
9. **Desktop.** Mac (Intel and Apple Silicon) and Windows apps [V]. A preference makes links open in the desktop app [V]. Multi-window and global hotkey are [U]: not found in the docs.

## 3. Notion (workspace, Notion AI, Calendar; Mail is sunsetting)

Sources:
- https://www.notion.com/help/sidebar
- https://www.notion.com/help/notion-calendar-settings
- https://www.notion.com/releases/2025-04-15
- https://www.notion.com/help/notion-mail-inbox-is-going-away-what-to-do-next
- https://matthiasfrank.de/en/notion-updates/account-switching-in-notion-mail/

1. **Home.** The **Home** tab is "where you find pages and tasks that need attention". Its sections:
   - Upcoming events (from calendar), Recents, Favorites, Agents, Teamspaces, Shared, Private, Notion apps.
   - Pinned to the bottom: My Tasks, Library, Marketplace, Help, Trash.
   - Sections are sortable, hideable and item-capped [V].
2. **Sidebar** (new 2025–26 "tabbed sidebar"). It has **top-level tabs**: **Home, Chats with Notion AI, Meetings, Inbox, Search** [V].
   - Each tab = shortcuts (buttons) + sections (lists). Tabs can be shown, hidden, reordered, added and reset [V].
   - **Fixed elements: Inbox (top-right, cannot hide or move) and the workspace name (bottom).** A "New" menu creates a page, AI chat or meeting note [V].
   - Settings and Templates sit at the sidebar bottom [V].
3. **AI + mail + calendar.**
   - AI is a **first-class sidebar tab** (chat history; a blue dot marks unread AI responses) and an item in the New menu [V].
   - The Meetings tab merges calendar events and AI meeting notes [V].
   - The calendar is a **separate app** (Notion Calendar). Notion Mail was a separate app with `/schedule` integration [V]. Mail is now being folded away: "agents keep email tools" [V].
4. **Command palette.** **Cmd/Ctrl+K** is search plus jump. The Search tab opens the same modal [V]. AI is reachable from the palette [U].
5. **Accounts and workspaces.** The workspace switcher opens from the workspace name. It switches or creates workspaces, adds accounts, logs out, and holds settings [V].
   - Notion Mail: one Notion Mail account per email address, switched without logging out, and **no combined inbox** [R]. Notifications are set per account and per view [R].
   - Notion Calendar lists each connected calendar account in the settings sidebar, with default conferencing per account [V].
6. **Settings.** A **modal** with a left section list (Account / Preferences / Notifications / Connections / Workspace: General, People, Teamspaces, Security, Billing…) [V/R]. A combined "Mail & Calendar" settings section for connected addresses has been reported [R third-party].
7. **Onboarding.** A use-case picker (personal / team / school), then a templated workspace [U].
8. **Notifications.** A dedicated **Inbox** tab: mentions, comments, page updates, reminders. You can filter by type and bulk-archive or mark read [V]. There is no bell.
9. **Desktop.**
   - **Notion Calendar menu-bar extra**: upcoming events, **join meeting**, email participants. You configure how many days it shows and whether to include all-day or no-link events, and can hide individual calendars from the menu bar [V].
   - The Notion app itself has no tray [U]. Quick-capture global hotkey: [U].

## 4. Arc → Dia (The Browser Company)

Sources:
- https://arc.net/
- https://resources.arc.net/hc/en-us/articles/20595231349911-Shortcuts
- https://diabrowser.com/getting-started
- https://9to5mac.com/2025/11/03/dia-browser-gets-arc-features/
- https://tidbits.com/2025/06/20/dia-browser-debuts-with-contextual-ai-chat-but-arc-users-feel-left-behind/

1. **Home.** In Arc, the sidebar is the home: pinned tabs, a Today tab list, and auto-archive of unpinned tabs after 12h by default [U for the default]. In Dia, the new-tab page is a **unified box that is both URL bar and chat** [R].
2. **Sidebar.**
   - Arc: a vertical sidebar with Favorites (icon grid), then Pinned, then Today. **Spaces** sit in a bottom switcher row. Folders nest [V/R].
   - Dia: horizontal tabs by default, with an opt-in "Sidebar mode" added in late 2025 after Arc users complained [R].
   - Hide the sidebar with Cmd/Ctrl+S [V].
3. **AI.** Dia **Chat** is a **right-side panel**, opened with **Cmd+E** [V]. It is context-aware of the current tab. `@` attaches tabs or connected tools (`@Gmail`, `@Google Calendar`) [R]. Sensitive sites (banking, health) are excluded by default [V].
4. **Command bar.**
   - Arc **Cmd+T** opens a command bar that does "anything a mouse can do": new tab, switch tab, create Space or folder, run actions [V]. Windows uses Ctrl+L [R].
   - **Little Arc** has a **global hotkey (Cmd+Opt+N)** that opens a small floating window from any app; rebindable [V].
   - Dia: command-bar text can be sent to Chat with Ctrl+Cmd+Return [R].
5. **Contexts.** Arc **Spaces** became **Profiles** in Dia. You **swipe or Ctrl+number between them**; each has its own color, theme and pinned set [V arc.net].
6. **Settings.** A standard preferences window with a Shortcuts tab where every shortcut is rebindable [V].
7. **Onboarding.** Arc's onboarding was ceremonial and slow (animated intro, then import, then sidebar tour), which some reviewers praised and others found too long [R/U]. Dia's onboarding is 5 short points (privacy, Chat, personalization, history, benefit) [V].
8. **Notifications.** Minimal: browser-native only.
9. **Desktop.** The **global mini-window (Little Arc)** is the standout. The menu bar is standard. Split View is supported.

## 5. Slack desktop (2023+ redesign)

Sources:
- https://slack.com/blog/productivity/a-redesigned-slack-built-for-focus
- https://slack.com/help/articles/16764236868755-An-overview-of-Slacks-new-design
- https://slack.com/help/articles/19693583638803-Triage-notifications-with-Activity
- https://slack.com/help/articles/201374536-Slack-keyboard-shortcuts
- https://uit.stanford.edu/service/slack/redesign2023
- https://www.engadget.com/slacks-latest-redesign-has-a-dedicated-dm-tab-and-a-discord-style-activity-view-130032154.html

1. **Home.** The **Home** tab shows channels, conversations and custom sections. It covers **all workspaces by default** and can be filtered to one workspace [R].
2. **Sidebar** = a narrow **vertical icon rail**: **Home, DMs, Activity, Later (formerly Saved), More** (Files, Canvases, Lists, Agents & tools…). The current help page lists Files in the rail too [V/R].
   - The rail leads to a list pane (channels/sections), then the conversation.
   - **Hovering a rail icon shows a peek preview** without navigating [R].
   - A "+" create button and profile/preferences sit at the rail bottom [V].
3. **AI.** Slack AI recaps and search answers appear inside search and in channel headers. Agents live under "Agents & tools" [V]. The AI is distributed across surfaces, with no single AI tab [U for 2026 details].
4. **Command palette.** **Cmd/Ctrl+K = "Jump to"** (quick switcher). The desktop app also accepts Cmd/Ctrl+T [V]. Search is separate (Cmd/Ctrl+G) [U]. Shortcuts **cannot be customized** [V].
5. **Workspaces.**
   - The redesign **initially removed the workspace column**. After user backlash it was **restored as an optional switcher** [R].
   - **Cmd/Ctrl+1…9** switches to the numbered workspace. Ctrl+Tab and Ctrl+Shift+Tab cycle [V].
   - On mobile, each workspace icon shows its own unread badge [V].
6. **Settings.** **Preferences** is a **modal** with a left list (Notifications, VIP, Navigation, Home, Themes, Messages & media, Language & region, Accessibility, Mark as read, Audio & video, Connected accounts, Privacy & visibility, Advanced) [U from memory, consistent with the help pages]. Workspace admin settings open on the web.
7. **Onboarding.** Join or create a workspace, then go to the first channel. Slackbot runs a guided intro [U].
8. **Notifications.** **Activity** is one feed of mentions, threads, reactions, invitations and app notifications [V].
   - It has an **Unreads toggle** and per-type filter tabs [V].
   - **A numbered badge means mentions/invites/apps; a dot means thread replies only** [V legacy article].
   - The OS badge and tray reflect this split.
9. **Desktop.**
   - A **Windows tray icon** that can keep running when the window is closed [U].
   - Native menus with a Window menu; huddles can pop out [U].
   - Multi-window: a conversation can be opened in a new window [U].

## 6. Spark Mail (Readdle)

Sources:
- https://sparkmailapp.com/blog/all-new-spark
- https://sparkmailapp.com/features/home-screen
- https://sparkmailapp.com/help/manage-your-inbox/customize-your-inbox
- https://apps.apple.com/us/app/spark-mail-ai-email-assistant/id997102246
- https://9to5mac.com/2022/10/04/spark-mail-app-major-update/

1. **Home.** **Home Screen** (Premium) is a dashboard of "what arrived while you were away" plus a **suggested email schedule**: dedicated email times that encourage batching [V]. The default view is the **Smart Inbox** [V]:
   - People/personal mail at the top, with **Priority** senders pinned to the very top [V].
   - Notifications and Newsletters collapsed into bundles [V].
   - Inbox-zero verbs: **Done** and **Set Aside** [V].
2. **Sidebar.** An expandable sidebar shows the Unified Inbox, then per-account inboxes and folders, Pins, Set Aside, Sent, etc. [V/R]. It is one level per account plus folders, so effectively 2 levels.
3. **AI.** **+AI** handles composing, rephrasing, tone, thread summaries and reply suggestions, mostly **inline in the composer and thread** [V/R]. There is no assistant sidebar [U]. The calendar is built in on desktop [U].
4. **Command palette.** **Command Center** is a pop-up listing actions with their shortcuts [V]. The shortcut is reportedly Cmd/Ctrl+K [U].
5. **Accounts.**
   - **Unified inbox across Gmail, Outlook, iCloud, Yahoo and IMAP** is the default [V].
   - A per-account "Show this account in Unified Inbox" toggle exists, plus a "Hide All" per-account option [V help].
   - Smart Inbox grouping can be **Unified or per-account** [V].
6. **Settings.** Desktop uses a settings window with sections (General, Accounts, Smart Inbox, Gatekeeper, Notifications, Signatures, Templates, Shortcuts, Swipes) [U].
7. **Onboarding.**
   - Add the first account, then choose Gatekeeper on or off and Smart Inbox options, then the inbox [U].
   - A **7-day free Premium trial** (Home Screen, Priority, Gatekeeper) runs immediately [V App Store].
8. **Notifications.** "Smart notifications" fire for people only, not bulk mail [U wording; long-standing feature].
   - **Gatekeeper** screens new senders, either before the inbox or inside the inbox with Accept/Block, or is turned off [V].
9. **Desktop.** Mac, Windows, iOS, Android and Watch [V]. Split View shows several mails at once [V]. Windows parity with Classic is still unfinished per the developer [R].

## 7. Shortwave

Sources:
- https://www.shortwave.com/docs/guides/ai-assistant
- https://www.shortwave.com/docs/references/command-palette/
- https://www.shortwave.com/docs/how-tos/multi-account
- https://shortwave.com/docs/how-tos/unified-universal-inbox-support
- https://www.shortwave.com/changelog/
- https://shortwave.com/pricing

1. **Home.** The inbox is treated as a **to-do list**. Threads are marked **Done** (not archived), and **Todos** let you convert email into a task with notes and priority ordering [V].
   - **Bundles** group automated mail; mark a whole bundle Done at once [V].
   - **Inbox Splits** are built on search queries and are AI-aware [V].
   - The AI can "identify urgent emails, group threads into todos, sweep clutter" [V].
2. **Sidebar.** The left nav holds Inbox, Todos, Snoozed, Done, Sent, Starred, Drafts, Labels, and favorited searches. `G 1..9` jumps to favorited searches [V]. Depth is 1–2.
3. **AI.** The **AI Assistant is a persistent right sidebar**, opened with **Cmd/Ctrl+J** [V]. On mobile, a ✨ button.
   - Scope: search ("about:" semantic search), summarize, drafting via Ghostwriter voice matching, **calendar** (check availability, create and send invites, extract events), bulk organize (archive/label/todo suggestions on groups of threads), integrations (Notion, Slack, Asana) [V].
   - The assistant suggests actions and the **user clicks to apply** ("fully in control at each step") [V].
   - Press **`Y` to ask AI about the current thread** [V].
4. **Command palette.** **Ctrl/Cmd+K** (also Cmd/Ctrl+Shift+P and Cmd/Ctrl+Shift+K). Global nav plus context-sensitive thread actions [V]. Shift+? shows all shortcuts [V].
   - AI shortcuts: Cmd/Ctrl+J for the assistant, Cmd/Ctrl+; for an AI snippet, Cmd/Ctrl+' for saved prompts [V].
5. **Accounts.**
   - **Per-account; no unified inbox**. The workaround is Gmail-side forwarding [V].
   - Switch with **Alt+1…9** (command palette doc) or **Ctrl+number** (multi-account doc) [V; the docs conflict].
   - Add accounts from the avatar menu [V]. The paid plan applies across all signed-in accounts [V].
6. **Settings.** A full-page Settings route reachable from the palette (`Settings`) [V nav list]. The section list is [U].
7. **Onboarding.** Gmail OAuth, then the inbox with AI bundles applied immediately. The AI assistant offers an inbox cleanup as an early win [U].
8. **Notifications.** "Important-only" notifications (AI-determined) [U].
9. **Desktop.** Mac/Windows apps. Ctrl+Shift+V pops the last sent mail out into its own window [V], so multi-window exists.

## 8. Motion

Sources:
- https://usemotion.com/help/getting-started/navigation-basics/sidebar-navigation-guide
- https://www.usemotion.com/help/time-management/ai-agenda
- https://www.usemotion.com/blog/ai-agenda

1. **Home.** **AI Agenda** answers "What should I focus on next?" [V]. It shows today's tasks and meetings in one document-like view, with a **timeline side panel** of meetings plus scheduled tasks [V].
   - Overdue tasks carry forward. A **"Resolve past due"** item with a badge count exists for "warn if past due" tasks [V].
   - Inline `/task` creation, quick edit of deadline and duration, and drag reorder; the schedule auto-recalculates [V].
2. **Sidebar.** Flat, about 15 items in this order:
   - AI Chat, Search, Inbox, AI Agenda, Resolve past due, Calendar, Projects & Tasks, Team schedule, AI Meeting notes
   - Favorites, Workspaces, Docs, Shared, Invite, Tutorials [V]
   - This is a **busy, feature-led list**: a cautionary example.
3. **AI.** **AI Chat is the first sidebar item.** The AI planner continuously rebuilds the calendar from tasks, deadlines and priorities [V/R].
4. **Command palette.** "Motion search" in the sidebar; the shortcut is [U].
5. **Workspaces.** A "Workspaces" sidebar item switches between or creates personal, team and client workspaces [V].
6. **Settings.** [U] Not covered on the nav page.
7. **Onboarding.** Connect calendar, set working hours, add tasks, then the AI schedules them [U, typical; not verified].
8. **Notifications.** "Inbox" sidebar item; the past-due badge [V].
9. **Desktop.** Mac and Windows apps (Microsoft Store listing exists) [V link]. Tray/hotkey: [U].

## 9. Sunsama

Sources:
- https://help.sunsama.com/docs/daily-planning
- https://help.sunsama.com/docs/keyboard-shortcuts
- https://help.sunsama.com/docs/usage-guides/workspace-navigation
- https://www.sunsama.com/llms.txt
- https://www.sunsama.com/features/daily-planning-and-shutdown

1. **Home.** **Today** view: one day's task list beside **this week's objectives** column [V]. The product is **ritual-driven**:
   - A guided **morning planning** flow of about 10–15 min [V vendor claim]: pull tasks from connected tools (email, Slack, Asana, Jira, Todoist, Notion, Trello, GitHub…), estimate durations, timebox them onto the calendar.
   - An **evening shutdown** ritual with an auto-generated summary of completed work [V].
   - The **AI planning agent (beta)** works like this [V]:
     1. Describe today in free text.
     2. Click "Plan my day" (takes 2–4 min; you can leave, and the Plan nav item shows **Ready**).
     3. A **Review Plan** screen lists each action (+ created / → moved).
     4. **"Judgement calls"** flag things it was unsure about.
     5. A Sunny briefing flags items worth double-checking.
     6. **Undo per action / Undo all / Re-plan**.
     7. Next, "Get started".
   - "**You're out of time today**" warns when you plan within 2h of shutdown time [V].
2. **Sidebar.** A left panel with Today, This week, Board, Calendar, Plan, Shutdown, plus channels/contexts and Backlog [V/R]. Shallow.
3. **AI + mail + calendar.** Email and Slack messages become tasks in a side "integrations" panel (inbox items you can drag into today) [R]. The calendar is a **right-hand timeline** next to the task list [R]. AI (Sunny) appears as briefing and agent output, not a chat-first UI [V].
4. **Command palette.** **Cmd+K**; each command shows its shortcut on the right [V]. Single-key nav: `T` Today, `N` This week, `H` board, `J` calendar, `P` Plan, `O` Shutdown, `A` add task, `?` searchable shortcut list [V]. Left/Right arrows step through the ritual [V].
5. **Accounts.** Multiple calendars and email accounts feed one board [U].
6. **Settings.** Settings > Beta toggles the agent; shutdown is configurable [V].
7. **Onboarding.** The agent setup is 3 steps: connect tools (skippable), describe yourself, set **theme days** [V]. Time-to-value: the first plan is generated for you.
8. **Notifications.** Light; the ritual replaces notifications [U].
9. **Desktop.** Mac/Windows apps; focus mode and menu-bar timer [U].

## 10. Reflect

Sources:
- https://reflect.academy/tips-and-tricks
- https://reflectchangelog.substack.com/p/new-release-command-palette
- https://reflect.academy/calendar-and-contacts
- https://reflect.app/blog/reflect-ai

1. **Home.** It opens to **today's daily note**; capture defaults there [V]. The mobile app opens straight to today [V].
2. **Sidebar.** Minimal: Daily notes, All notes, Tasks, Bookmarks, Tags [U]. Backlinks do the organizing.
3. **AI + calendar.** An **AI palette** runs over the selection or note, with model choice in preferences [V]. **Calendar import puts meetings into the daily note** in one click [V].
4. **Command palette.** **Cmd/Ctrl+K = search and commands in one**, with natural-language dates ("tomorrow", "next week") to jump to a daily note [V]. **Cmd+D** goes to today [V]. A global capture hotkey exists only via third-party Raycast [V third-party / U native].
5. **Accounts.** Single graph; N/A.
6. **Settings.** Preferences window [U].
7. **Onboarding.** Lands directly in today's note, which is immediately usable [V/U].
8. **Notifications.** None to speak of.
9. **Desktop.** Mac app plus web; menu-bar quick capture [U].

## 11. Platform guidance

### Apple HIG (macOS)

Sources:
- https://developer.apple.com/design/human-interface-guidelines/sidebars
- https://developer.apple.com/design/human-interface-guidelines/the-menu-bar
- https://developer.apple.com/design/human-interface-guidelines/toolbars

**Sidebars** [V]:
- **"In general, show no more than two levels of hierarchy in a sidebar."** For deeper content, use a split view with a content list.
- Let people **customize** the sidebar's contents and order.
- Use SF Symbols, which follow the user's accent color. Use fixed colors only sparingly and with meaning (e.g. Mail's yellow VIP).
- Allow hiding via a button and **View > Show/Hide Sidebar**, but **don't hide it by default**.
- **Avoid critical items at the bottom of a sidebar** (window edges get offscreen).
- Auto-collapse when the window narrows (as Mail does).

**Menu bar** [V]:
- Order: App, File, Edit, Format, View, app menus, Window, Help.
- **Disable, don't hide**, unavailable items. Prefer one-word titles. Support standard shortcuts.

**Menu bar extras** [V]:
- **Show a menu, not a popover**, unless the feature is too complex.
- **Let the user decide whether the extra is shown**; offer it during setup.
- Don't rely on it being visible, since the system hides extras when space is short.
- Also expose a **Dock menu**.

**Toolbars** [R]: customizable; the system handles overflow; don't put toolbar and tab bar together.

### Microsoft Fluent / Windows 11

Sources:
- https://learn.microsoft.com/windows/apps/design/controls/navigationview
- https://learn.microsoft.com/windows/apps/design/basics/navigation-basics
- https://learn.microsoft.com/windows/apps/design/basics/titlebar-design
- https://learn.microsoft.com/windows/apps/design/style/mica
- https://learn.microsoft.com/windows/win32/uxguide/winenv-notification

**NavigationView** [V]:
- Left nav suits **5–10 equally important top-level categories**; top nav suits ≤5.
- Adaptive display modes:
  - **Expanded left pane at ≥1008px**
  - **LeftCompact (icons only) at 641–1007px**
  - Minimal (hamburger) below that
- **Settings item is built into the pane footer.** `FooterMenuItems` sit above Settings and should hold navigation items only.
- "Two levels is ideal" for hierarchy.

**Title bar** [V]:
- 32px standard height. Prefer **extending content and Mica into the title bar** so it blends with the window.
- Right-click opens the system menu; double-click maximizes.
- With a custom title bar, **move NavigationView's back and pane-toggle buttons into the title bar** (TitleBar control, Windows App SDK 1.7).

**Mica** [V]: the base layer for long-lived windows. Mica Alt for tabbed title bars. Falls back to a solid color when transparency is off or Battery Saver is on.

**Notification area (tray)** [V, Win7-era guidance, still canonical]:
- Use it for **notifications and status**.
- Icons are hidden by default and apps **cannot self-promote** into the visible area.
- Prefer putting status and frequent tasks on the **taskbar button** (badge/overlay, jump list).

---

## 12. Cross-product comparison (quick table)

| Product | Home answers | Top-level nav count | AI placement | Palette | Multi-account |
|---|---|---|---|---|---|
| Superhuman | Inbox splits + auto labels | ~0 persistent (palette-first) + AI rail | Left Ask AI sidebar (`?`), Cmd+J write | Cmd/Ctrl+K everything | Cmd+1..n, tabs, unified option |
| Linear | Inbox (Priority tab) + My Issues | ~2 personal + workspace + teams, 2 levels | Bottom-right agent, Cmd+J | Cmd+K contextual, G-chords | Workspace menu |
| Notion | Home (upcoming, recents, tasks) | 5 tabs (Home/AI/Meetings/Inbox/Search) | AI chats tab | Cmd+K search | Workspace switcher, no unified mail |
| Dia/Arc | Sidebar/today tabs; chat-URL box | Sidebar + Spaces/Profiles | Right chat panel Cmd+E | Cmd+T command bar; global mini-window | Profiles, swipe/Ctrl+n |
| Slack | Home (all workspaces) | 5 rail icons | Distributed (recaps/search/agents) | Cmd+K jump | Cmd+1..9, optional switcher |
| Spark | Smart Inbox / Home Screen | Unified + per-account folders | Inline +AI | Command Center | Unified default, per-account toggle |
| Shortwave | Inbox-as-todo, bundles | ~8 flat | Right sidebar Cmd+J | Cmd+K + G-chords | Per-account, Alt/Ctrl+1..9 |
| Motion | AI Agenda | ~15 flat | AI Chat first item | Search item | Workspaces item |
| Sunsama | Today + weekly objectives, ritual | ~6 | Agent plan + review screen | Cmd+K, single keys | Feeds merged |
| Reflect | Today's daily note | ~5 | AI palette on selection | Cmd+K = search+cmds | n/a |

---

## 13. Patterns to steal (each tied to its source)

1. **Palette-as-teacher** (Superhuman, Sunsama): every Cmd/Ctrl+K row shows its single-key shortcut on the right, so the palette is the shortcut-training tool. Make Cmd+K the place where *every* action, setting and account switch is reachable.
2. **Priority tab inside the attention inbox, not a new screen** (Linear 2026-09): the system picks the defaults, the user can tune sources, and the full list remains one tab away. This maps directly to Klorn's PUSH lane at the top of Today, with the other lanes one click away.
3. **Review-then-commit agent output** (Sunsama AI planning): a plan screen showing "+ created / → moved" per action, a **"Judgement calls"** section for uncertain items, and **Undo per action / Undo all / Re-plan**. Ideal model for Klorn **Approvals**.
4. **Background agent with a nav-badge "Ready" state** (Sunsama): the user can leave while the agent works, and the nav item flips to "Ready". Use this for long AI chat turns or drafts, so state survives navigation.
5. **AI as a side panel beside the work, on one consistent hotkey** (Shortwave Cmd+J right sidebar, Linear Cmd+J bottom-right, Superhuman Cmd+J write / `?` ask, Dia Cmd+E). The de-facto standard is **Cmd/Ctrl+J = AI**. Add **"ask about this thread"** (Shortwave `Y`) and "send selection as context" (Linear).
6. **Count vs dot badges, user-chosen** (Linear personalized sidebar; Slack numbered = mentions, dot = threads only). Use a number only for things needing *you* (PUSH/MEETING/Approvals) and a dot for FYI.
7. **Customizable sidebar with a "More" overflow** (Linear; Notion tabs show/hide/reorder/reset; HIG "let people customize"). Ship 5–7 defaults; let power users hide the rest into More.
8. **Hard two-level cap on the sidebar** (Apple HIG, Fluent "two levels is ideal", Linear teams→views). Accounts (inboxes) are level 2 under Mail, never level 3.
9. **Cmd/Ctrl+1..9 account or workspace jump plus an all-accounts default** (Superhuman, Slack, Shortwave; Spark's unified default with per-account "show in unified" toggle). Klorn: unified Today/Mail by default, a per-inbox filter chip, and Ctrl+1..9 to scope to an inbox.
10. **Fixed, unmovable notification entry** (Notion: Inbox pinned top-right, cannot hide). Klorn's Approvals/attention count should have one fixed home.
11. **Global mini-window quick capture** (Little Arc, Cmd+Opt+N from any app). Klorn desktop: a global hotkey that opens a small "Ask Klorn / quick approve" window. This also maps to the HIG menu-bar extra **as a menu** and to the Windows **taskbar badge + jump list**.
12. **Menu-bar extra for "next meeting + join"** (Notion Calendar): days-ahead setting, hide calendars, **user opts in** (HIG). A Klorn menu-bar extra could show the next MEETING-lane item and a PUSH count.
13. **Instant-win onboarding** (Superhuman "Get Me To Zero": bulk-move old mail to Done, never delete, 7-day undo; Sunsama's 3-step setup with skippable connect). Klorn: after OAuth, show "here are the N things that need you", with a one-click "file everything older than X as INFO".
14. **Ritual framing for Today** (Sunsama planning and shutdown; Spark Home Screen "what arrived while you were away" plus suggested email times). Pair a morning briefing with an end-of-day "you cleared X, Y waiting on others" summary.
15. **Settings by grouped, channel-oriented sections** (Linear: Account / Features / Administration / Teams; notifications organized **by channel**; Fluent Settings in the nav footer). Klorn has three language settings (app, notification and reply language), so a grouped "Language" section avoids confusion.

## 14. Anti-patterns (each tied to its source)

1. **Removing the multi-workspace switcher in a redesign** (Slack 2023): the backlash forced it back as an option. Never make many-inbox users lose one-glance account context.
2. **Flat, feature-led sidebar of about 15 items** (Motion): AI Chat, Search, Inbox, Agenda, Past-due, Calendar, Projects, Team schedule, Meeting notes, Favorites, Workspaces, Docs, Shared, Invite, Tutorials. This exceeds the Fluent 5–10 guidance and buries "what needs me".
3. **A separate mail app bolted onto a workspace product** (Notion Mail: launched 2025-04, shut down 2026-09-22, replaced by agents). Don't split mail and the AI into separate apps or shells; one shell, one attention model.
4. **No unified inbox** (Shortwave requires a Gmail-forwarding workaround; Notion Mail switches accounts like workspaces). This is painful for multi-inbox users, Klorn's core audience.
5. **Palette-only discoverability with no persistent nav** (early Superhuman): great for experts, opaque for new users. Superhuman itself added a left rail for AI and calendar. Keep a visible sidebar; the palette is an accelerator.
6. **Gating core AI surfaces behind top tiers** (Superhuman Ask AI and Auto Drafts are Business/Enterprise only; Spark Home Screen and Gatekeeper are Premium). Free users never see the core "chief-of-staff" value.
7. **Inconsistent help vocabulary** (Superhuman help says "Switch Account" in one place and "Switch Accounts" in another; Auto Labels counted as four or six; Shortwave account-switch shortcut given as Alt+n in one doc and Ctrl+n in another). Klorn's single product-vocabulary doc is an advantage; enforce it in palette labels.
8. **Inbox without archive or retention clarity** (Linear Inbox: delete only, 2,000 cap). For mail-derived attention items, always have a reversible "done".
9. **AI that silently rearranges** (contrast: Sunsama explicitly "doesn't rearrange your calendar on its own"; Motion auto-reschedules continuously, which reviewers flag as a loss of control [R]). Klorn's deterministic floor (send/delete/forward → ActionReceipt) should stay visible in the UI.
10. **Ceremonial, long onboarding** (Arc's intro tour [R/U]; Superhuman's original pay-then-call model led to "pay, call, cancel" [R]). Time-to-first-value should be one OAuth plus one screen.
11. **Menu-bar or tray extras that are forced on or show popovers for simple things** (Apple HIG, Windows tray guidance). Make them opt-in and use menus.
12. **Critical actions at the bottom of the sidebar** (Apple HIG warning; Notion places Settings and Trash at the bottom, which is fine only because they are non-critical). Don't put Approvals or the account switcher at the bottom.
