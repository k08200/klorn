/** What the four states change in the words of the app: see ./index.ts. */
const en: Record<string, string> = {
  "today.connect.body": "Add a mail account and Home fills with what is for you and your calendar.",
  "today.lane.push.older": "See older mail",
  "settings.interruptBudget.desc":
    "Beyond this, urgent mail still shows under For you but doesn't ring. Senders you always want to hear from and scheduling mail don't count.",
  "today.mail.error": "Could not load this mail.",
  "today.mail.moreInLane": "{count} more",
  "today.strip.label": "Today",
  "today.strip.lane": "{count} {lane}",
  "today.needsYou.queued": "{count} that can wait",
  "today.needsYou.kind.pushMail": "For you",
  "today.needsYou.kind.meeting": "Scheduling",
  "auth.subline":
    "Connect Gmail, Google Calendar, Naver Mail and iCloud Mail. Every mail is For you, Waiting, To read or Done, with the reason in one line.",
  "auth.preview.label": "Example of Klorn sorting mail four ways",
  "auth.preview.caption":
    "Each mail says whose turn it is, and why. Sorting never sends, deletes or replies.",
  "settings.apiKeys.permission.readWriteNote":
    "Read and write lets an agent mark mail as read and sort it again, but never send, delete or forward.",
  "settings.apiKeys.activity.tool.set_tier": "Sorted a mail again",
  "settings.connectedApps.canWrite":
    "Can also mark mail read, create reply drafts and sort mail again.",
  "settings.rules.placeholder":
    "e.g. everything from acme.com is only to read; always tell me about boss@acme.com",
  "inbox.tour.firewallLink": "Mail",
  "inbox.tour.firewallBody": "see whose turn each mail is. Move what we got wrong.",
  "tool.label.classify_emails": "Sort mail",
  "screener.subtitle":
    "These addresses wrote to you for the first time. Block keeps their new mail out of For you and never rings for it. Allow only takes them off this list. You can undo a block in Settings → Rules.",
  "screener.blocked":
    "{sender} blocked. Their new mail stays out of For you. Undo in Settings → Rules.",
  "keys.group.lane": "States",
  "keys.reason.notClassified": "This mail isn't sorted yet.",
  "undo.lane.restored": "Put back.",
  "undo.lane.notClassified": "This mail isn't sorted yet, so it can't be moved.",
  "undo.lane.rateLimited": "Too many moves at once. Wait a moment and try again.",
  "settings.nav.lanes": "Rules",
  "firstRun.lanes.body": "Every mail is one of four:",
  "mailV2.lanes.label": "State",
  "lane.name.PUSH": "Always ring",
  "lane.name.MEETING": "For you",
  "lane.name.QUEUE": "Never ring",
  "lane.name.INFO": "To read",
  "lane.name.SILENT": "To read",
  "keys.lane.PUSH": "Always ring",
  "keys.lane.MEETING": "Move to For you",
  "keys.lane.QUEUE": "Never ring",
  "keys.lane.INFO": "Move to To read",
  "keys.lane.SILENT": "Move to To read",
  "mailV2.more.showSilenced": "Show hidden mail",
  "mailV2.threads.note":
    "Threads aren't sorted by state or account, so those two controls are off in this view.",
  "mailV2.empty.queue.title": "Nothing here",
  "mailV2.empty.narrowed.body": "Nothing here fits the account, filter or search you chose.",
  "mailClean.error.notNarrowed": "Narrow it down first: pick a sender or an age.",
  "mailClean.sheet.laneTitle": "Clean up mail",
  "mailClean.sheet.laneBody": "Archive or delete older mail. Starred mail is left alone.",
  "mailV2.reader.moveTo": "Move",
  "mailV2.reader.whyLane": "Why:",
  "onboardingV2.connect.body":
    "You signed in to Klorn once. Now connect each mail account one time, and Klorn brings its mail into one place, what is for you first. Each tile says what that account brings.",
  "onboardingV2.connect.lanesNote":
    "Klorn sorts mail into For you, Waiting, To read and Done. Sorting never sends, archives or deletes mail.",
  "onboardingV2.sync.body":
    "Klorn reads recent mail from each account and works out whose turn it is. The numbers below are what has arrived so far. More keeps arriving in the background after you continue.",
  "onboardingV2.sync.lanesNote": "Mail that isn't sorted yet is shown apart.",
  "onboardingV2.review.body":
    "Here are a few of your mails and where Klorn put them. Agree, or move one with a tap. Klorn learns from your answers.",
  "onboardingV2.review.empty":
    "Nothing has been sorted yet. Klorn keeps sorting in the background, and you can move mail later.",
  "onboardingV2.review.note":
    "Moving a mail only changes its state. Nothing is sent, archived or deleted.",
  "onboardingV2.review.moveToLane": "Move to {lane}",
  "onboardingV2.review.keptIn": "Kept in {lane}",
  "onboardingV2.review.movedTo": "Moved to {lane}",
  "onboardingV2.finish.bodyToday": "Home shows what is for you, next to your calendar.",
  "onboardingV2.finish.bodyLegacy":
    "Mail from your connected accounts is sorted and ready to review.",
  "mcpConsent.permission.readWrite":
    "Also mark mail read and create reply drafts in your mailbox, and sort mail again in Klorn",
  "linkedInboxes.body":
    "An inbox is one connected mail account. Add a second Google account (e.g. work) so Klorn sorts all your mail the same way, not just your primary account.",
  "outlookInboxes.body":
    "Connect an Outlook or Microsoft account so Klorn sorts its mail the same way. You approve access on Microsoft's sign-in page. Klorn never sees your password.",
  "imap.icloud.body":
    "Connect an iCloud mailbox via IMAP. Klorn sorts every incoming message the same way as Gmail.",
  "imap.naver.body":
    "Connect a Naver mailbox via IMAP. Klorn sorts every incoming message the same way as Gmail.",
  "imapPreset.body":
    "Connect a {provider} mailbox via IMAP. Klorn sorts every incoming message the same way as Gmail.",
  "telegram.body.connected": "Connected. Alerts for urgent mail also arrive in your Telegram chat.",
  "telegram.body.idle": "Receive alerts for urgent mail in a Telegram chat.",
  "senderUnsubscribe.alsoBlockNote":
    "Their new mail goes to Spam once Klorn syncs it. The mail already here isn't moved to Spam. Unblock any time in Settings → Rules → Blocked senders.",
  "commandPalette.mailHint": "Your mail, what is for you first",
  "commandPalette.settingsHint": "Accounts, rules, assistant and notifications",
  "inboxLegacy.segment.lanes": "Mail",
  "graph.relationships.body":
    "A view of the relationship graph Klorn already uses when it sorts mail: your ranked contacts (size = interaction score, colour = current signal), clustered by company domain. The people you actually reply to grow larger and turn pink. Klorn learns who matters from your own actions.",
  "graph.decisions.title": "How Klorn decides when to ring",
  "graph.decisions.body":
    "The 4 scored features, with your corrections laid over them. It shows even before you have corrected anything.",
  "playground.lead": "Paste a message. Klorn says whose turn it is, and why. No key, no login.",
  "playground.legend.title": "Every mail is one of four.",
  "playground.legend.scores": "Each result says why.",
  "playground.wrong.prompt": "Wrong? Tell us where it belongs.",
  "playground.wrong.short": "Wrong?",
  "laneTrial.title": "Sorting trial",
  "laneTrial.intro":
    "Your mails from the last {days} days that the rules under trial would have sorted differently. Nothing was moved and nothing rang because of them.",
  "laneTrial.how": "Open a mail and confirm it, or move it: your choice then shows here.",
  "laneTrial.yours": "Your choice: ",
  "vaultExport.desc":
    "Export your Klorn data as markdown: how mail was sorted, senders, commitments and one note per mail, ready to open in Obsidian or any editor.",
  "slack.desc":
    "Klorn reads your Slack DMs, group DMs and mentions of you, and sorts them. It never posts, reacts or marks anything read.",
  "rulesDsl.desc":
    "See and edit your rules as plain text. Keep a copy in git or your notes, check it, preview it on recent mail, then apply.",
  "rulesDsl.preview.summary":
    "Of your last {examined} sorted mails, {changed} would be treated differently.",
  "rulesDsl.preview.none": "None of your last {examined} sorted mails would change.",
  "rulesDsl.preview.manualKept": "Mails you moved yourself stay as they are: {n}.",
  "rulesDsl.preview.note": "Rules apply to new mail. Mail that is already sorted stays as it is.",
  "rulesDsl.confirm.message":
    "Your rules will be replaced by this text. Reply rules and learned rules stay as they are. New mail follows the new rules.",
  "settings.org.never.attentionItems": "How your mail is sorted, and your alerts",
  "teamInvite.body":
    "{org} will see your name, email address, role and seat. It never sees your mail, how it is sorted or your commitments. It can also turn off auto-reply or limit the agent for everyone.",
  "nativePush.priming.body":
    "Klorn rings for what is yours and due today or tomorrow, and for trouble right now. The rest waits quietly in Mail.",
  "nativePush.priming.sampleTitle": "For you · Seoyeon Park",
  "nativePush.notUrgent": "Marked as not urgent.",
  "nativePush.channel.push": "Urgent mail",
  "mailV3.empty.next": "Next: {lane} · {count}",
  "keys.laneFilter.prev": "Previous state",
  "keys.laneFilter.next": "Next state",
  "mailV3.drag.nothing": "Nothing to move: already there, or not sorted yet.",
  "mailV3.search.heading.all": "Search in all mail",
  "mailV3.search.heading.lane": "Search mail",
  "mailV3.search.chip.lane": "State",
  "mailV3.search.op.lane": "In one state",
  "playground.reason.pinned": "You set a rule for this sender.",
  "playground.reason.kind": "The type of email decided it.",
  "playground.reason.default_queue": "Nothing says it is urgent, so it doesn't ring.",
  "playground.reason.held_budget": "You already had several alerts, so this one doesn't ring.",
  "playground.why.decided": "· decided it",
  "playground.why.scheduling": "It asks for a time.",
  "playground.why.lowConfidence":
    "The model wasn't sure, so Klorn keeps it visible instead of hiding it.",
  "playground.why.transactional": "It reads as a calm automated notice: only to read.",
  "playground.why.default": "Nothing says it is urgent, so it doesn't ring.",
  "playground.why.automated": "A safety rule for automated mail keeps it from ringing.",
  "playground.legend.QUEUE": "Worth a reply, not right now.",
  "playground.inKlorn.PUSH":
    "It tops Home and arrives as a banner in the Klorn app on Mac and Windows.",
  "playground.inKlorn.MEETING": "Shows up under For you on Home.",
  "billing.faq.freeVsPro.a":
    "Free sorts and explains: Klorn sorts the mail of one mail account on any provider by whose turn it is, with the reason on every message, writes the morning briefing, reads your calendar, and answers in the assistant, within a daily AI allowance that resets at 00:00 UTC. Pro adds the parts with a real AI bill behind them: reply drafts you approve and send, more than one mail account, a larger daily AI budget, and your own AI key.",
  "byok.assistantModelHelp":
    "Claude models only — this is the model your Klorn assistant talks in. It works on your mail, calendar, and tasks and never searches the web. Runs under your daily AI quota; add your own key above to use your own quota instead. The model that sorts your mail is tuned separately and is not affected.",
  "byok.assistantModelHelpFree":
    "Claude models only — this is the model your Klorn assistant talks in. It works on your mail, calendar, and tasks and never searches the web. Runs under your daily AI allowance. The model that sorts your mail is tuned separately and is not affected.",
  "paywall.body":
    "Klorn Pro sorts your mail and prepares what you have to do. Mail Klorn sends waits for your approval, unless you turn on automatic replies.",
  "today.lane.push.hint": "For you",
  "today.lane.push.empty": "Nothing needs you right now.",
  "mailV2.empty.push.title": "Nothing needs you right now",
  "mailV2.empty.queue.body": "Mail that can wait collects here.",
  "firstRun.lanes.PUSH": "Needs you now. Klorn may notify you.",
  "notifCenter.group.now": "Now",
  "shellV3.bell.forYouEmpty": "Nothing needs you right now.",
  "peopleHome.queue.note": "Can wait",
};

export default en;
