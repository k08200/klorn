# Authoring brief: lane benchmark v1 items

You write synthetic email items for a benchmark that measures an email-triage judge.
The gold lane of every item is decided ONLY by the standard at
`/home/user/klorn/docs/judge/lane-standard.md`. Read that file completely first
(all of §2–§7). Do not edit any file in the repository. Write only the one output
file you are told to write.

## Hard requirements

- Every item is fully synthetic. Never copy text from files in the repo's eval sets.
  People and small companies are fictional (use invented names and domains such as
  `orbitlabs.example`, `haneulpartners.example`, `brightpath.example`). Well-known
  SERVICE brands may be used for automated mail with their real sending style
  (e.g. `Google <no-reply@accounts.google.com>`, `GitHub <notifications@github.com>`,
  `Vercel <notifications@vercel.com>`, `쿠팡 <no-reply@coupang.com>`, `Stripe <receipts@stripe.com>`,
  `네이버페이`, `카카오뱅크`, `토스`, `支付宝`, `顺丰速运`). No real private person's name or address.
- The gold lane must follow from the standard's rules using ONLY the item's own
  fields (mail + stated context). If you find yourself needing an assumption that is
  not in the item, change the mail text or the context until the rule clearly decides.
  If two rules could plausibly claim the item and §4's order does not settle it,
  drop the item and write another.
- Realistic mail: real mail has greetings, signatures, quoted footers, tracking
  boilerplate, mixed formality. Vary length (body 60–900 characters), tone, industry.
  Do NOT write the rule into the mail ("this is a cold pitch"). Do not make items
  trivially keyword-solvable: e.g. PUSH items must not all say "urgent"; many real
  deadlines are stated plainly ("내일 오전 10시 전에만 주시면 됩니다"). Include distractors:
  a QUEUE mail that contains the word "urgent" about something that is not the user's
  deadline; a promo that says "final notice"; an INFO receipt that mentions a "due date"
  already paid; a person's mail that mentions a meeting without scheduling one.
- No duplicates or near-duplicates within your file: vary sender, topic, structure.
- Languages: about 40% English (`en`), 40% Korean (`ko`), 20% Chinese Simplified (`zh`),
  unless your assignment says otherwise. Write natively in each language (Korean business
  mail conventions: "안녕하세요, ○○ 담당 ○○○입니다" etc.; Chinese: "您好", "祝好").
- Each item is judged at the moment it arrives: "now" = `receivedAt`. Deadlines are
  resolved with convention C1 of the standard. For PUSH/QUEUE deadline items make the
  arithmetic unambiguous and state it in `why` (e.g. "due Tue 09:00, received Mon 16:30 → 16.5h").
  Use dates in November–December 2026. 2026-11-16 is a Monday. Use the persona's UTC offset.

## Personas (the mailbox owner — "the user")

| persona | user | address | description | offset |
|---|---|---|---|---|
| `founder` | Jiwoo Han (한지우) | `jiwoo@lumibook.example` | Founder/CEO of Lumibook, a small B2B SaaS (booking software for studios and salons), Seoul. Deals with customers, investors, engineers, vendors. | +09:00 |
| `shop` | Minseo Kang (강민서) | `owner@dalbitcraft.example` | Runs Dalbit Craft (달빛공방), a small online shop selling handmade ceramics and corporate gift sets; takes custom and bulk orders by mail. Seoul. | +09:00 |
| `freelancer` | Alex Chen (陈立) | `alex@chenstudio.example` | Freelance brand designer and design YouTuber in Singapore; clients, agencies, sponsorship/ad inquiries. Reads English and Chinese. | +08:00 |

Use all three personas. Korean mail mostly goes to `founder`/`shop`, Chinese mostly to `freelancer`
(and some to `shop` from Chinese suppliers/customers), English to all.

## Item format

Output one JSON array. Each element:

```json
{
  "id": "<PREFIX>-001",
  "lang": "en",
  "persona": "founder",
  "from": "Dana Whitfield <dana@northwindretail.example>",
  "to": "jiwoo@lumibook.example",
  "cc": null,
  "subject": "Signed SOW before tomorrow's kickoff",
  "body": "Hi Jiwoo,\n\n...\n\nThanks,\nDana",
  "labels": ["INBOX", "IMPORTANT"],
  "headers": { "listUnsubscribe": false, "listId": null, "precedence": null, "autoSubmitted": null, "calendarInvite": false },
  "receivedAt": "2026-11-16T16:30:00+09:00",
  "context": { "relationship": "known_contact", "auth": "pass", "userStartedThread": false, "userRepliedInThread": false },
  "gold": "PUSH",
  "rule": "P1",
  "mailClass": "deadline_ask",
  "boundary": "PUSH|QUEUE",
  "difficulty": "medium",
  "why": "Known customer asks for the SOW by 9am tomorrow: due Tue 09:00, received Mon 16:30 → 16.5h."
}
```

Field rules:
- `id`: your prefix + 3-digit counter.
- `to`: the persona's address; may include a few other invented recipients. `cc`: null or addresses
  (if the user is only in Cc, put the persona address in `cc` and someone else in `to`).
  Group mail (C4): more than 10 other recipients or a list address such as `all@lumibook.example`.
- `labels`: Gmail-style label ids, or `[]`. About half of your items should have `[]`
  (the user's Naver/Outlook/IMAP inbox has no Gmail labels). When present use realistic ones:
  `INBOX`, `IMPORTANT`, `UNREAD`, `CATEGORY_PERSONAL`, `CATEGORY_UPDATES`, `CATEGORY_PROMOTIONS`,
  `CATEGORY_SOCIAL`, `CATEGORY_FORUMS`, `SPAM`. Gmail's category is usually right but not always:
  at most 1 in 15 of your items may carry a category Gmail plausibly got wrong (mark those `hard`).
- `headers.listUnsubscribe`: true for real bulk senders (promotions, newsletters, most notifications
  from big platforms do NOT have it; marketing and newsletters do). `listId`: e.g. `"weekly.techdaily.example"`
  for mailing lists, else null. `precedence`: `"bulk"`/`"list"` or null. `autoSubmitted`: `"auto-replied"` /
  `"auto-generated"` for machine mail where realistic, else null. `calendarInvite`: true only when a
  calendar file (.ics) is attached.
- `context.relationship`: `vip` | `known_contact` | `known_service` | `first_contact`.
  `context.auth`: `pass` | `fail` | `none`. `pinnedLane` (optional) only if your assignment asks for U2 items.
- `gold`: `PUSH` | `MEETING` | `QUEUE` | `INFO` | `SILENT`.
- `rule`: the id of the deciding rule in the standard (U2, F1, F2, S1–S4, P1–P3, M1–M3, Q1–Q6, I1–I8, D1).
- `mailClass`: exactly one of: `deadline_ask`, `incident_now`, `security_alert`, `payment_risk`,
  `verification_code`, `receipt_invoice`, `shipping`, `account_notice`, `calendar_invite`,
  `calendar_change`, `calendar_bookkeeping`, `availability_request`, `person_request`, `person_fyi`,
  `thread_reply`, `person_relayed`, `business_inquiry`, `quote_request`, `cold_outreach`, `promotion`,
  `newsletter`, `official_notice`, `engagement_bait`, `event_marketing`, `ci_monitoring`, `auto_reply`,
  `list_traffic`, `phishing`, `system_action_needed`, `own_product`, `group_mail`, `user_override`.
- `boundary`: the pair this item probes, written with the lanes in this fixed order
  PUSH, MEETING, QUEUE, INFO, SILENT (e.g. `"PUSH|QUEUE"`, `"QUEUE|SILENT"`), or `null` for a core item.
- `difficulty`: `easy` (an obvious member of its lane), `medium` (needs the rule read correctly),
  `hard` (a careful human could hesitate; surface cues point to the other lane).
- `why`: one sentence saying why the rule decides, with arithmetic for deadlines.

## Quality bar

Before writing the file, re-read each item against the standard as if you had never
seen its gold label. If a second careful reader could defend a different lane from the
standard's text, fix or replace the item. Then validate that your file is valid JSON
(`python3 -c "import json;d=json.load(open('<file>'));print(len(d))"`), that ids are unique,
and that the counts match your assignment. Report back only: the count per gold lane, per
language, per difficulty, and any rule of the standard you found ambiguous while writing
(quote the sentence and the case) — that feedback is valuable.
