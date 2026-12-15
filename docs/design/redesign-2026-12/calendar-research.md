# Calendar competitor research (raw, 2026-12-14)

Collected by design-calendar research subagents from vendor help pages; (3P) = third-party source. Companion to calendar.md §1.

# Calendar competitor teardown (researched 2026-12-14)

Sources are official help/docs pages unless marked (3P) = third-party or community. "Not documented" means the vendor's help pages don't cover it. It does not mean the feature is missing.

---

## 1. Notion Calendar (formerly Cron): desktop Mac/Win, web, iOS

- **Layouts:** Week view by default, with Month in the top-right dropdown (https://www.notion.com/help/guides/getting-started-with-notion-calendar). On desktop, the ± control next to the last date sets the number of days shown. Mobile offers 1, 2 or 3 days. Settings can hide weekends, declined events and week numbers. View > Zoom Hours changes density (https://www.notion.com/help/notion-calendar-settings). The help pages don't document an agenda/list view.
- **NL creation:** No natural-language parser is documented. You create events by double-clicking the grid, then add participants, a Zoom or Meet link, a location and "Docs and links" (https://www.notion.com/help/guides/getting-started-with-notion-calendar). Cmd/Ctrl+K opens the command menu (https://www.notion.com/help/time-zones).
- **From email:** In a Notion Mail draft, the calendar icon or `/schedule` opened a mini calendar. You dragged across free slots and it inserted a scheduling link that checked all connected calendars (https://www.notion.com/help/schedule-meetings-with-notion-mail, en-gb copy). **Notion Mail shut down on 2026-09-22** (https://www.notion.com/help/notion-mail-inbox-is-going-away-what-to-do-next). Notion now routes email work through agents (https://www.notion.com/help/guides/manage-your-inbox-and-calendar-with-custom-agents).
- **Availability:** Press `S` to open Share availability, then mark slots directly on the grid. One link stays live while open slots remain, and links can be one-off or recurring. "Avoid conflicts" checks the calendars you choose. Guests can reschedule or cancel from a link in the event (https://www.notion.com/help/guides/getting-started-with-notion-calendar).
- **Multi-account/colors:** "+ Add calendar account" supports Google and iCloud. You can hide calendars, and "event blocking" mirrors personal events as busy blocks on the work calendar (https://www.notion.com/help/guides/getting-started-with-notion-calendar). In the sidebar, ••• changes a calendar's color and the eye icon hides it (https://www.notion.com/help/manage-your-calendars-and-events).
- **Time zones:** Multiple zone columns, each renamable. The primary zone sits next to the grid. Drag to reorder (the right-most is primary), or right-click > "Make time zone primary". Up to 4 zones by default. `Z` temporarily switches the primary zone for travel (https://www.notion.com/help/time-zones). The app can also prompt you to change zone when your location changes (https://www.notion.com/help/notion-calendar-settings).
- **Shortcuts:** `T` today, `J`/`K` next/prev week or month, `←`/`→` move, `N` next event, `B` or `Shift+N` previous event, `S` share availability, `?` shortcut list (https://www.notion.com/help/guides/getting-started-with-notion-calendar). `Cmd/Ctrl+K` opens the command menu (https://www.notion.com/help/time-zones). The settings page instead says `Cmd/Ctrl+K` collapses the all-day section, so the docs contradict each other (https://www.notion.com/help/notion-calendar-settings). The help pages don't give view-switch keys.
- **Desktop:** A menu-bar (Mac) or tray (Win) calendar lists upcoming events, with actions to join the meeting or email the participants. You configure how many days it covers, which events it includes (all-day, no participants, no conferencing) and how far ahead it previews. Upcoming-meeting notifications have a lead time and a sound (https://www.notion.com/help/notion-calendar-settings). The menu bar can show a countdown to the next event (https://www.notion.com/help/guides/getting-started-with-notion-calendar). There are system-wide hotkeys for show/hide menu bar and **join meeting**, both remappable (https://www.notion.com/help/notion-calendar-keyboard-shortcuts).

---

## 2. Fantastical (Mac and Windows)

- **Layouts:** The Mac Full Calendar Window has Day, Week, Month, Quarter and Year views. Its sidebar has a mini month plus an event summary for the current view. The Mini Window is a menu-bar popover with Day, Week, Month, Quarter and Task views plus an input field. It can be detached or pinned with `⌃⌘A` (https://flexibits.com/fantastical/help/calendar-views). The Windows help mentions the Mini Window and a Full Calendar Window with day, week and month views (https://flexibits.com/fantastical-windows/help/adding-events-and-tasks).
- **NL creation (signature feature):** You type into the Mini Window field, which has an event/task toggle. Examples (https://flexibits.com/fantastical/help/adding-events-and-tasks):
  - `Soccer practice every Tuesday with John at 6pm`
  - `Lunch every Tuesday until 2/5`
  - `Family vacation from August 9-18`
  - `Haircut tomorrow at Quick Cuts 10am alert 30 minutes`
  - `Important meeting at 2pm on Tuesday /work`: `/w` picks a calendar
  - `task … !!!`: makes a task with priority

  Text in "quotes" is never parsed. The parser shows a live preview you can drag to retime. Windows uses the same syntax (https://flexibits.com/fantastical-windows/help/adding-events-and-tasks).
- **From email:** Forward any email to Fantastical and it becomes an event or task, shown as a notification you review before it's added. Processing uses Gemini (https://flexibits.com/fantastical/forwardemails, https://flexibits.com/blog/2025/06/feature-spotlight-forward-emails-to-fantastical/).
- **Availability:** "Openings" are Calendly-style meeting templates, each with its own link. Templates set durations (up to 12h), buffers, lead time, a daily or weekly cap, custom questions, auto or manual approval and a conferencing service. Only *unavailable* times are uploaded, never event details. Availability is checked against a chosen calendar set (https://flexibits.com/fantastical/help/openings?lang=en). "Proposals" polls invitees on several candidate times (https://flexibits.com/fantastical/help/proposals). Free/busy glyphs show availability: solid dot, circle, dotted circle, forbidden sign (https://flexibits.com/fantastical/help/calendar-views).
- **Multi-account/colors:** Supported accounts are iCloud, Google, Exchange, M365, CalDAV, Todoist, Zoom and Meetup. **Calendar Sets** ("Work", "Home") control which calendars are visible and can switch automatically by location or time (https://flexibits.com/fantastical/help/settings).
- **Time zones:** Up to 6 extra timelines in Day and Week view, a time zone override, and "Favorite Time Zones" shown inside event details (https://flexibits.com/fantastical/help/settings).
- **Shortcuts (Mac):** `⌘T` today, `⌘N` new, `⌘F` search, `⌘R` task list. Arrow keys move by month, `⇧→`/`⇧←` by day and `⇧↓`/`⇧↑` by week. `⌃⌥Space` toggles Fantastical globally (https://flexibits.com/fantastical/help/keyboard-shortcuts). **Windows:** `Ctrl+T`, `Ctrl+N`, `Ctrl+F`, `Ctrl+R`, `Ctrl+,` (https://flexibits.com/fantastical-windows/help/keyboard-shortcuts). The help pages don't give view-switch keys.
- **Desktop:** The menu-bar icon can show the date, the next event, and the time remaining in the current item. An optional call icon appears in the menu bar for the next conference call (https://flexibits.com/fantastical/help/settings). Events with call links get a badge, then a **Join** button near start time in the list, day and week views (https://flexibits.com/fantastical/help/conference-call-support). The global hotkey is recordable (https://flexibits.com/fantastical/help/customize-your-shortcut). On Windows, the Mini Window lives in the system tray (https://apps.microsoft.com/detail/9p0kn9s5rp86).

---

## 3. Google Calendar (web)

- **Layouts:** Day, Week, Month, Year, Schedule and 4 days. The chosen view becomes the default (https://support.google.com/calendar/answer/37189). Settings > View options sets the custom-view length and "View calendars side by side in Day View" (https://support.google.com/calendar/answer/6294878?hl=en). The left rail holds a mini month and the calendar list.
- **NL creation:** No natural-language parser in the web grid. `c` opens the event editor and `Shift+c` picks an event type (https://support.google.com/calendar/answer/6101541). Gemini can add events from Gmail's Gemini side panel, but only for eligible Workspace accounts and only in English (https://workspaceupdates.googleblog.com/2024/11/reference-google-calendar-using-gemini-in-gmail.html).
- **From email (Gmail):** More > **Create event** turns a message into an event: the subject becomes the title, the body the description, and all recipients become guests (https://support.google.com/calendar/answer/13469141). In compose you can insert an event or booking page, or use **Offer times to meet** (1:1 only), where the event is created only once the recipient picks a time, shown in their own time zone. Gemini can suggest times (https://support.google.com/mail/answer/16865706?hl=en). The Gmail side panel shows a Calendar you can edit (https://support.google.com/mail/answer/7542474?hl=en).
- **Availability:** **Find a time** compares up to 50 guests, with a filter for required or optional guests and rooms (https://support.google.com/calendar/answer/6294878?hl=en). Gemini "Suggested times" is Workspace-only and unavailable on mobile (https://support.google.com/calendar/answer/16690875). **Appointment schedules** are public booking pages that block conflicts; personal accounts get one page (https://support.google.com/calendar/answer/10729749, https://support.google.com/calendar/answer/11608416).
- **Multi-calendar/colors:** Under My calendars, ••• opens a color palette with custom hex colors. Calendars can be hidden from the list and restored from Settings (https://support.google.com/calendar/answer/37095). Event color sets and density are adjustable (https://support.google.com/calendar/answer/15619910?hl=en). There is no multi-account merge; each Google account is separate.
- **Time zones:** Primary plus secondary and tertiary columns. A world clock lives in the side rail. Each event can carry a time zone, with separate zones for start and end allowed. Calendar can ask to update the primary zone when you travel (https://support.google.com/calendar/answer/37064).
- **Shortcuts:** `t` today, `n`/`j` next, `p`/`k` previous, `1/d` day, `2/w` week, `3/m` month, `4/x` custom, `5/a` schedule, `6/y` year, `c` create, `g` go to date, `/` search, `s` settings, `e` details, `z` undo, `?` list (https://support.google.com/calendar/answer/37034, https://support.google.com/calendar/answer/6101541). The sources only document `p`; `k` is untested. On a focused event, `j` reaches the "Join meeting" button (https://support.google.com/calendar/answer/6101541).
- **Desktop:** No native app, menu-bar item or global hotkey; only browser notifications. Meet links appear as a Join button in the event.

---

## 4. New Outlook for Windows / Outlook on the web

- **Layouts:** Day, Work Week, Week and Month. Calendar Peek, List and Schedule views are "not available in new Outlook" (https://support.microsoft.com/en-us/office/change-how-you-view-your-calendar-a4e0dfd2-89a1-4770-9197-a3e786f4cd8f). Day view can show 1–7 days: `Alt+1…7` starts from today (https://support.microsoft.com/en-gb/office/use-a-screen-reader-to-explore-and-navigate-outlook-calendar-b5fdd8af-3054-4b4c-8049-440be280d3af). The **My Day** pane shows upcoming events and tasks beside mail (3P: https://learn.microsoft.com/en-us/answers/questions/5874644/new-outlook-calendar).
- **NL creation:** No natural-language parser in the event form. With a Copilot licence, **Schedule with Copilot** in the thread toolbar drafts an invite: title and agenda from the thread, thread attached, participants invited (https://techcommunity.microsoft.com/t5/microsoft-365-copilot/effortless-scheduling-with-copilot-transform-email-threads-into/ba-p/4358034).
- **From email:** **Reply with meeting** (Respond > Meeting) puts To recipients in as required attendees and Cc recipients as optional. It needs a Business Exchange account and doesn't work on IRM or sensitivity-labelled mail (https://support.microsoft.com/en-us/outlook/respond-to-an-email-message-with-a-meeting-request-in-outlook).
- **Availability:** The **Scheduling Assistant** shows a free/busy row per attendee with the selected slot as a blue bar, and can send from that view (https://support.microsoft.com/en-us/outlook/training/schedule-with-outlook-on-the-web). **Bookings with me** is a personal 1:1 booking page at outlook.office.com/bookwithme, shareable by link or email (https://support.microsoft.com/office/bookings-with-me-setup-and-sharing-ad2e28c4-4abd-45c7-9439-27a789d254a2, https://learn.microsoft.com/en-us/microsoft-365/bookings/bookings-in-outlook). Attendees can propose a new time (https://support.microsoft.com/en-us/outlook/calendar/propose-a-new-meeting-time-in-outlook).
- **Multi-calendar:** Calendars can be overlaid or shown split (side by side) (3P: https://learn.microsoft.com/en-us/answers/a/1218641).
- **Time zones:** Settings > Calendar > View > Add time zone, with labels and the option to swap positions (https://support.microsoft.com/outlook/getstarted/manage-time-zone-settings-in-outlook). Up to 20 zones, against 3 in classic Outlook (https://techcommunity.microsoft.com/t5/outlook-blog/new-outlook-for-windows-a-guide-for-executive-assistants-and/ba-p/4208779). On a DST-change day, two time bars appear (https://support.microsoft.com/en-us/outlook/daylight-saving-time-in-new-outlook-calendar).
- **Shortcuts (new Outlook for Windows):** `Ctrl+2` calendar, `Alt+Shift+Y`/`Home` today, `Ctrl+Alt+→/←` next/prev, `Ctrl+Alt+1` day, `Ctrl+Alt+2` work week, `Alt+-` week, `Ctrl+Alt+4`/`Alt+=` month, `Alt+3` three-day, `Ctrl+N` new. **OWA in Outlook mode:** `Shift+→/←` next/prev, `Shift+Alt+1–4` views, `N` new, `Alt+Q` search. OWA can switch to Gmail, Yahoo or Outlook.com keymaps; `?` lists them all (https://support.microsoft.com/en-us/office/keyboard-shortcuts-for-outlook-3cdeb221-7ae5-4c1d-8c1d-9e63216c1efd).
- **Desktop:** No tray mini calendar or global hotkey. The pop-out **Reminders window** can snooze, dismiss or **Join** a Teams meeting; it requires notification style = Reminder (https://support.office.com/Article/7a992377-ca93-4ddd-a711-851ef3597925?omkt=en-US). Users report reminders are unreliable (3P: https://learn.microsoft.com/en-us/answers/questions/5492144/new-outlook-notifications-not-appearing).

---

## 5. Apple Calendar (macOS)

- **Layouts:** Day, Week, Month and Year buttons, with Today plus arrows and trackpad swipes. Week view shows 5 or 7 days. Year view can shade busy days as a heatmap (https://support.apple.com/guide/calendar/icl26668/mac, https://support.apple.com/guide/calendar/icle574a4381). View > Show Calendar List opens the sidebar; `Cmd`-click a checkbox toggles all calendars (https://support.apple.com/guide/calendar/icl1006/mac).
- **NL creation:** The toolbar **Create Quick Event** (+) button takes `Party Feb 6`, `Soccer Game on Saturday from 11am-1pm` or `Vacation in Bahamas Mon-Fri`. Click-and-hold picks a calendar. In Month view you can double-click and type `Dinner at 6-7`. Spotlight accepts `Movie tonight at 7pm` (https://support.apple.com/guide/calendar/icalwr13-events). macOS 27 adds an Apple Intelligence "Title or Describe Event" field: recognised tokens turn red and ambiguous ones gray for you to choose (3P: https://sixcolors.com/post/2026/11/describe-an-event-in-calendar-with-apple-intelligence/).
- **From email:** Mail's data detectors mean you hover a date and click its arrow. Siri suggestions land in a "Siri Found in Apps" calendar with Add or Ignore. Mail can add invitations automatically (https://support.apple.com/guide/mail/mlhleed80167, https://support.apple.com/guide/calendar/iclc121e66ee/mac).
- **Availability:** **Check Availability** appears under the invitees on CalDAV or Exchange calendars and can jump to the "Next Available Time" (https://support.apple.com/guide/calendar/icl1016/mac). There's also an Availability Panel window (3P: https://www.idownloadblog.com/2020/02/04/mac-calendar-check-availability/). No booking links.
- **Multi-account/colors:** Accounts come from Internet Accounts. `Cmd-I` opens a calendar's info, where you set its color (https://support.apple.com/guide/calendar/keyboard-shortcuts-ical002/mac).
- **Time zones:** Off by default; turn it on in Settings > Advanced. It adds a toolbar menu that changes the whole view's zone. Events can have their own zone or be **Floating** (https://support.apple.com/guide/calendar/icalwr13-events). There's no secondary zone column, and an event can't have separate start and end zones (3P: https://tidbits.com/2025/03/19/understand-calendar-app-time-zone-support-to-avoid-scheduling-mishaps/).
- **Shortcuts:** `⌘T` today, `⌘→/⌘←` next/prev, `⌘1/2/3/4` day/week/month/year, `⌘N` new, `⌘F` search, `⇧⌘T` go to date, `⌘R` refresh, `⌘I` / `⌥⌘I` info and inspector (https://support.apple.com/guide/calendar/keyboard-shortcuts-ical002/mac). No command menu.
- **Desktop:** No menu-bar calendar or global hotkey. FaceTime events get a **Join** button in the event, and the notification offers Options > Join (https://support.apple.com/guide/calendar/icl4307cb2b5). The gap is filled by 3P menu-bar apps (e.g. https://raw.githubusercontent.com/Poliuk/join/main/README.md).

---

## Patterns worth stealing (10)

1. **Single-letter, Gmail-style keymap plus a `?` overlay:** `t`, `j`/`k` (or `n`/`p`), `1–6` for views, `c`, `g`, `/`. Google and Notion converge on this, and the OWA keymap switcher shows that users bring their muscle memory with them (https://support.google.com/calendar/answer/6101541).
2. **Global "join next meeting" hotkey plus a menu-bar countdown:** Notion and Fantastical both do this; it's the highest-value desktop affordance (https://www.notion.com/help/notion-calendar-keyboard-shortcuts, https://flexibits.com/fantastical/help/settings).
3. **A Join button that appears only near start time**, in the list, the grid and the notification (https://flexibits.com/fantastical/help/conference-call-support).
4. **Paint-to-share availability:** press `S`, drag over free slots, get a link that expires once the slots are booked (https://www.notion.com/help/guides/getting-started-with-notion-calendar).
5. **Inline "offer times" in an email draft, with the event created only after the recipient picks.** The recipient sees times in their own zone. This maps directly onto a mail-first product (https://support.google.com/mail/answer/16865706?hl=en).
6. **Email → event with review before commit:** Fantastical's forward-to-address and Outlook's "Schedule with Copilot" draft the invite (title, agenda, attendees from To/Cc) and the user approves it (https://flexibits.com/fantastical/forwardemails, https://support.microsoft.com/en-us/outlook/respond-to-an-email-message-with-a-meeting-request-in-outlook).
7. **Deterministic NL parser with visible tokens:** `with`, `at`, `/calendar`, `alert 30 minutes`, "quotes" to escape. Apple highlights recognised tokens in red and ambiguous ones in gray for you to choose (https://flexibits.com/fantastical/help/adding-events-and-tasks, https://sixcolors.com/post/2026/11/describe-an-event-in-calendar-with-apple-intelligence/).
8. **Stacked time-zone gutters you can relabel, reorder and promote**, plus a "travel" toggle (`Z`) and an auto-prompt when your location changes (https://www.notion.com/help/time-zones, https://support.google.com/calendar/answer/37064).
9. **Calendar Sets / cross-account busy mirroring:** one click to switch between Work and Home, and personal events blocking work time as "busy" without exposing details (https://flexibits.com/fantastical/help/settings, https://www.notion.com/help/guides/getting-started-with-notion-calendar).
10. **Privacy-minimal booking links:** upload only busy intervals, never event details, and offer templates with buffers, caps, lead time and manual approval (https://flexibits.com/fantastical/help/openings?lang=en).

---

# Competitor teardown: calendar and AI scheduling (Vimcal, Amie, Motion, Reclaim, Calendly)

Researched 2026-12-14 from official docs, help centers and changelogs. "Not documented" means the official pages I read did not cover it. It does not mean the product lacks the feature.

---

## 1. Vimcal (keyboard-first calendar on top of Google and Outlook)

- **Layouts:** It is a calendar grid with a side "Slots" panel and a "Meet With" overlay that puts a teammate's calendar on yours (Cmd+J). There is also a Focus Mode with a backdrop, a pomodoro timer and ambient sound. https://www.vimcal.com/features/keyboard-shortcuts, https://www.vimcal.com
- **Natural-language events:** You type or say a request into the AI bar of a new event, for example "1:1 with Sam every Tuesday at 3". Vimcal fills in the title, time, guests and recurrence, and nothing is saved until you approve it. Screenshot and PDF to event is also listed. https://www.vimcal.com/features/plain-english-scheduling
- **Scheduling from email:** Free Time Finder takes conversation text pasted with Cmd+V, a dragged-in screenshot, or a Calendly/Vimcal link. It highlights the proposed times that are free on your calendar, and you click one to create the event. https://docs.vimcal.com/most-popular-features/free-time-finder
- **Availability text (Slots, key A):** You drag to select times, and the times are formatted live as text to copy. The copy can be plain text or have each time linked to book. You can add up to 5 other time zones (the "Z" button). Holds (Business tier) put tentative blocks on your calendar that are removed automatically when someone books. There is also a "Previously sent" archive you can reuse. https://docs.vimcal.com/most-popular-features/slots, https://www.vimcal.com/features/time-zones
- **Personal links and polls:** Personal Links share your recurring availability. Group Polls let you overlay coworker calendars and star critical guests so their votes count more, and you click "Create event" from the results. https://docs.vimcal.com/getting-started/top-features, https://docs.vimcal.com/advanced-features/group-polls
- **AI scheduling:** Smart Buffers go before or after a meeting and move with it. Travel buffers use live traffic and a Google Maps ETA. Priorities mark which meetings can be booked over, and Vimcal AI finds group times using tags and priorities. https://docs.vimcal.com/most-popular-features/smart-buffers, https://www.vimcal.com/vimcal-ai
- **Multi-account and colors:** "One view" combines work and personal accounts, and Cross-Calendar Blocking is offered. Tags can be auto-applied by rules, with special tags Internal, External and Solo. Tag colors show only in Vimcal. https://www.vimcal.com, https://docs.vimcal.com/advanced-features/color-coding-and-tagging
- **Time zones ("Time Travel", key Z):** Up to 5 time-zone columns side by side. You type a city to add a zone, and your work hours show while Time Travel is open. In Slots copy, each invitee sees times in their own zone. https://docs.vimcal.com/most-popular-features/time-travel, https://www.vimcal.com/features/time-zones
- **Keyboard shortcuts:**
  - Cmd/Ctrl+K: Command Center
  - C: create event
  - E: edit event
  - R: reschedule
  - A: availability (Slots)
  - Z: Time Travel
  - T: jump to today
  - Cmd+O: Instant Open
  - G then S/D/T/H/L/A/K: edit a field
  - G then Y/M/N: RSVP
  - ?: full shortcut list
  - F: show all shortcuts on screen
  
  https://www.vimcal.com/features/keyboard-shortcuts
- **Desktop:** Mac and Windows apps that can run in the menu bar. Cmd/Ctrl+Shift+J joins the current or next meeting from any app, and V does it inside Vimcal. The custom menu-bar app is a paid Mac feature. https://www.vimcal.com/features/join-next-meeting, https://www.vimcal.com/pricing

---

## 2. Amie (now "AI note taker + calendar + todos")

- **Positioning shift:** The homepage now leads with an AI note taker and "AI agents". The calendar is one part alongside meeting notes, email and todos. https://amie.so
- **Layouts:** There is one interface for calendar, todos and notes. I switches to Inbox, C to Calendar and F to Full view. An agenda/list view was added in Sep 2024, and todos can be dragged into month view. https://amie.so/documentation/getting-started/quick-start, https://amie.so/changelog
- **Natural language and command menu:** Cmd/Ctrl+K opens the Quick Menu, the "command center for everything". Todos are parsed in natural language, for example "Team standup every weekday at 9am". Chat creates many events at once, including all-day and recurring ones with location and video links. Since Nov 2025, follow-up messages edit draft events, and since Jan 2026, drafts can be edited in chat. https://amie.so/documentation/getting-started/quick-start, https://amie.so/changelog
- **Email:** The Gmail integration drafts emails in your style from meeting notes, chat or Smart Pages. You copy the draft to your mail client to send it. The docs describe no event creation from email. https://amie.so/documentation/email-integration
- **Availability:**
  - One-off links share specific slots and expire after one booking. Recurring links follow your work hours.
  - Bookers see times in their own time zone.
  - Settings cover minimum notice, booking window, and before/after buffers.
  - You choose which calendars the link checks for conflicts.
  - Cmd+K, then "Create Scheduling Link", makes a one-off link.
  - Since Aug 2026, co-hosts can be added to show joint availability, and links live on the amie.me domain.
  
  https://amie.so/documentation/scheduling-links, https://amie.so/changelog
- **AI scheduling:** Unscheduled todos auto-fill open gaps inside work hours. P1 todos get the best slots, then P2, and deadline urgency rises as the due date approaches. There is a 15-minute default buffer between todos, and H reschedules a todo manually. Preferred times can be set in plain language. https://amie.so/documentation/features/ai-scheduling, https://amie.so/changelog
- **Multi-account:** Unlimited Google accounts on all plans. Per-calendar colors, visibility toggles and a default calendar are under Settings → Calendars. https://amie.so/documentation/google-calendar-integration
- **Time zones:** Not documented beyond booker-local display. https://amie.so/documentation/scheduling-links
- **Keyboard shortcuts:**
  - Cmd+K: quick menu
  - Cmd+/: all shortcuts
  - Cmd+Shift+J: join upcoming call
  - Option+Control+A: open Amie from anywhere
  - P: toggle event privacy
  
  https://amie.so/documentation/getting-started/quick-start, https://amie.so/changelog
- **Desktop:** The menu bar shows today and tomorrow and has a Join button for Zoom, Meet and Teams (it reads the link from the event's location or description). A per-display "notch" overlay, which hides during screen share, prompts recording when you join. https://amie.so/documentation/desktop/menubar, https://amie.so/changelog, https://amie.so

---

## 3. Motion (AI task and project auto-scheduler)

- **Layouts:** The calendar shows tasks, meetings and deadlines together. Cmd+T opens tabs. The docs do not list explicit day/week/agenda view options. https://www.usemotion.com/features/ai-calendar, https://www.usemotion.com/help/getting-started/navigation-basics/sidebar-navigation-guide/keyboard-and-accessibility
- **Natural language and command:** Cmd/Ctrl+K is search, Cmd/Ctrl+/ opens AI Chat, and Option+Space creates a task. AI Workflows turn prompts into projects. https://www.usemotion.com/help/getting-started/navigation-basics/sidebar-navigation-guide/keyboard-and-accessibility, https://www.usemotion.com/features/ai-workflows
- **Scheduling from email:**
  - One-time links: you drag slots on the calendar, adjust the time zone, then copy either the link or a message listing the chosen times.
  - "Generate Message" auto-fills a template with your availability.
  - The default availability message is editable under Settings → Booking.
  - The docs describe no Gmail extension.
  
  https://help.usemotion.com/product-and-feature-guides/booking/drag-times-explained, https://help.usemotion.com/product-and-feature-guides/booking/generate-message-explained, https://www.usemotion.com/help/time-management/booking-links/booking-links-how-to-guide
- **Booking links:**
  - Templates stay active until you turn them off or delete them.
  - One-time links expire after one use.
  - One-off links are reusable copies that don't expose your main link.
  - Teammate calendars can be added for a 2:1 meeting.
  - You can require the host or co-hosts to attend.
  - Other options: buffers, a daily cap, invitee questions, reminders, and signature or website embeds.
  
  https://www.usemotion.com/help/time-management/booking-links/booking-links-how-to-guide, https://www.usemotion.com/help/time-management/booking-links/reference-booking-links
- **AI scheduling:**
  - Tasks are placed by priority, deadline, duration and dependencies, and re-plan continuously as meetings change.
  - ASAP overrides everything and can schedule outside your hours. A hard deadline can also break your hours.
  - Tasks that can't be placed are pinned to the top as "Could not fit". The "Resolve Issues" box offers "Do ASAP", a hard deadline, or an extended deadline.
  
  https://www.usemotion.com/help/time-management/auto-scheduling/concept-auto-scheduling, https://www.usemotion.com/help/project-management/task/task-scheduling-faq, https://help.usemotion.com/product-and-feature-guides/calendar/tasks/understanding-the-resolve-issues-box
- **Multi-calendar:** Google, Outlook and iCloud. You link several accounts and set one as the main calendar. https://www.usemotion.com/features/integrations, https://www.usemotion.com/help/time-management/all-things-calendars
- **Time zones:** A default plus one secondary time zone. https://www.usemotion.com/help/getting-started/display-options
- **Keys:**
  - Option+C: open calendar
  - Option+Space: create task (customizable under Settings → Desktop app)
  - Cmd+K: search
  - Cmd+/: AI Chat
  
  https://www.usemotion.com/help/getting-started/navigation-basics/sidebar-navigation-guide/keyboard-and-accessibility
- **Desktop:**
  - Mac menu bar and Windows tray app showing the next event or task, for example "Product announcement in 30 min".
  - Join from the agenda popover.
  - A New button creates tasks, projects or docs.
  - Global search.
  - "Quick Meeting" creates a Meet link with Motion's Notetaker already added.
  
  https://www.usemotion.com/blog/mac-menu-bar

---

## 4. Reclaim.ai (now "Reclaim 2.0", agents layered on Google/Outlook)

- **Layouts:** The Planner has day and week views, a 9-day rolling filter, and an assistant sidebar with an Agents panel. Preview Mode stages changes and re-runs agents, and nothing reaches Google or Outlook until you click "Apply changes". https://help.reclaim.ai/en/articles/15280604-reclaim-2-0-faq, https://updates.reclaim.ai/announcements/planner-improvements-edit-events-from-sidebar-new-filter-by-day-views-1
- **Natural language:** Agents are created from chat or the "+ Create" menu. An MCP server (https://mcp.reclaim.ai) drives Reclaim from Claude, ChatGPT and other clients. https://help.reclaim.ai/en/articles/15280604-reclaim-2-0-faq
- **Email:**
  - The Gmail add-on sits in the sidebar or the composer toolbar.
  - "Add to email" inserts the link with its message.
  - "Personalize & share" lets you pick times, preview them, then Insert them or click "Copy times". This also creates a one-off link.
  - It works in the Gmail mobile app.
  
  https://help.reclaim.ai/en/articles/6809644-using-scheduling-links-in-google-calendar-and-gmail, https://help.reclaim.ai/en/articles/12304566-share-your-meeting-availability-with-scheduling-links
- **Scheduling Links:**
  - Types: Individual, Team (everyone free), Round Robin (load-leveled), and One-off (expires after 30 days).
  - Link priority P1–P4 decides which flexible blocks count as "open". P1 shows the most availability.
  - Shared times can cover up to 5 dates.
  - Invitees pick a zone from a searchable list and toggle 12h/24h.
  
  https://help.reclaim.ai/en/articles/15280604-reclaim-2-0-faq, https://help.reclaim.ai/en/articles/6666683-sending-scheduling-links-to-others
- **AI scheduling:**
  - Habits and Focus move within their windows by priority. Conflict rules are move, shorten, skip or defend.
  - Smart Meetings never move themselves. Reclaim alerts you and suggests times instead.
  - "Defend Meeting Overload" protects time when meeting load is high.
  
  https://help.reclaim.ai/en/articles/15280604-reclaim-2-0-faq
- **Buffers:**
  - Decompression time goes after all meetings or only video calls.
  - Travel time is added around events with an address or #needs_travel.
  - Flights are auto-detected and get 2 hours before and 1 hour after.
  
  https://help.reclaim.ai/en/articles/12304529-auto-schedule-breaks-travel-time-with-buffers, https://learn.dropbox.com/self-guided-learning/reclaim-course/reclaim-how-to-add-buffers-decompression-and-travel-time
- **Multi-calendar:** Calendar Sync copies events across Google and Outlook. Each policy sets privacy level, colors and filters. #nosync skips an event, and declining an invite removes its copy. https://help.reclaim.ai/en/articles/15280604-reclaim-2-0-faq
- **Time zones:** The default comes from Google or the browser and can be overridden under Hours. Two zones can show on the Planner while you travel. https://help.reclaim.ai/en/articles/5487965-time-zones
- **Keyboard shortcuts and desktop:** Not documented. Reclaim lives in the browser and Google Calendar. https://help.reclaim.ai/en/articles/15280604-reclaim-2-0-faq

---

## 5. Calendly (booking-link leader; not a calendar client)

- **Layouts:** There is no day/week client. The Scheduling page lists event types, and a Calendar page shows booked meetings. On a host's booking page, the right side shows your own upcoming meetings and green dots mark mutual free times. https://calendly.com/help/how-to-create-a-single-use-link, https://calendly.com/help/mutual-availability-overview
- **Natural language:** Callie, an AI assistant in beta, answers plain-language questions about meetings, contacts and recaps. https://calendly.com/help/ask-callie
- **Scheduling from email:**
  - The Gmail extension adds an icon to the composer. Its options are "Offer time slots", one-off meeting and meeting poll.
  - Keyword detection suggests event-type links while you type, and it runs on-device.
  - "Offer time slots": you pick a date range, optionally set a "Displayed time zone", edit times per day, click "Copy to clipboard" and paste. Invitees click a time or see all your times.
  
  https://calendly.com/help/how-to-use-the-calendly-extension-for-gmail, https://calendly.com/help/how-to-offer-time-slots-in-an-email
- **Single-use links:** They expire after one booking. For 1:1 event types you can edit the name, duration, location and availability. https://calendly.com/help/how-to-create-a-single-use-link
- **Polls:** Up to 40 slots and 40 participants, no account needed to vote, and you click "Book" on the winning time. https://calendly.com/help/meeting-polls-overview
- **Round robin:** "Maximize for availability" shows a slot when any host is free. "Equal distribution" pauses a host who is 3 or more meetings ahead. Invitees don't see the host rotation. https://calendly.com/help/round-robin-distribution-overview
- **Invitee time zone:** Detected automatically with a dropdown to override. You can lock in-person events to the venue's zone. Confirmation emails always show the correct zone. https://calendly.com/help/time-zones-overview
- **Multi-calendar:** 1 calendar on the free plan and up to 6 on paid plans for conflict checks, with one primary calendar where bookings are written. https://calendly.com/help/calendar-connections
- **AI scheduling, buffers, shortcuts, desktop:** No calendar-level auto-placement. Buffers are per event type. There is no documented key map or menu-bar app, only browser extensions for Chrome and Edge. https://calendly.com/help/browser-extensions

### Alternatives
- **Google Calendar appointment schedules:** Create → Appointment schedule. The booking page is always public and one page is free. Premium (Workspace or Google One) adds multiple pages and paid bookings. Each slot can be booked once. You can share one page or all pages, or embed a button. https://support.google.com/calendar/answer/11608416, https://support.google.com/calendar/answer/10729749, https://support.google.com/calendar/answer/10733297
- **Cal.com:** Open source and self-hostable. Round robin has two modes, load balancing and maximize availability. Routing Forms send leads to hosts by attribute (Organizations and Enterprise plans), and a Headless Router supports custom forms. https://cal.com/help/event-types/round-robin, https://cal.com/help/routing/routing-with-attributes

---

## Patterns worth stealing for an AI email chief-of-staff that drafts events from email

1. **Paste or read the thread, then overlay proposed times on the calendar.** This is Vimcal's Free Time Finder. When a mail mentions "Tue 3pm or Wed 10am", show those candidates against real free/busy right in the email view. One click turns a candidate into the event draft. (docs.vimcal.com/most-popular-features/free-time-finder)
2. **Draft first, commit on approval.** Vimcal's NL bar saves nothing until you approve, and Reclaim's Preview Mode notifies no one until "Apply changes". This matches our Approvals surface: the event is a draft card, not a write. (vimcal.com/features/plain-english-scheduling; help.reclaim.ai 2.0 FAQ)
3. **Edit the draft conversationally.** Amie lets follow-up chat turns edit the pending draft event, so the user doesn't have to restart. (amie.so/changelog)
4. **Write slots as text in the recipient's time zone.** Vimcal's Slots writes availability in the invitee's zone and can add up to 5 zones. For outbound replies, infer the sender's zone from headers or signature and print both. (vimcal.com/features/time-zones)
5. **Use holds that clear themselves.** When we propose times in a reply, add tentative holds. They disappear when the counterpart picks one, or when a booking lands (Vimcal Holds). (docs.vimcal.com/most-popular-features/slots)
6. **Plain-text times plus a one-off link that expires.** Calendly's Offer time slots, Reclaim's Copy times and Motion's one-time link all give the human a readable message and a link that expires after one booking or 30 days. (calendly.com/help/how-to-offer-time-slots-in-an-email; help.reclaim.ai 6809644)
7. **Meeting priority sets which availability we expose.** In Reclaim, P1–P4 link priority decides which flexible blocks count as free. Map our PUSH/MEETING lane and sender importance to how much of the calendar the AI may offer. (help.reclaim.ai 2.0 FAQ)
8. **Add buffers and travel time automatically.** If the email has an address, add travel buffers (Reclaim #needs_travel, Vimcal Maps ETA). If it's a flight confirmation, add 2 hours before and 1 hour after. (help.reclaim.ai 12304529; docs.vimcal.com smart-buffers)
9. **Never auto-move meetings with other people; only suggest.** Reclaim Smart Meetings alert and suggest but never reschedule themselves. That is the right rule for anything with external attendees, and it fits our deterministic-floor doctrine. (help.reclaim.ai 2.0 FAQ)
10. **A one-key Join plus a next-meeting glance in the tray.** This is Vimcal's Cmd+Shift+J global join and the Motion/Amie menu-bar agenda ("Product announcement in 30 min"). Add a "prep" link to the email thread that created the meeting. Also give keys to the core verbs: Cmd+K command, A availability, Z time zones, C create. (vimcal.com/features/join-next-meeting; usemotion.com/blog/mac-menu-bar)
