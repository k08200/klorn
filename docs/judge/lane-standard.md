# The lane standard (v1.1, 2026-12-24)

This document is the definition of a correct lane. A benchmark item is right
only when the predicted lane equals the lane this document gives it. Nothing
else counts as correct: not what the v2 judge does today, not what the v3
policy does, not an older label.

- Scope: one incoming mail → exactly one of `PUSH`, `MEETING`, `QUEUE`,
  `INFO`, `SILENT` (canonical: `AttentionItem.tier`,
  `packages/api/prisma/schema.prisma`). `AUTO` and `CALL` are retired and never
  appear here.
- A lane is a classification of the mail. It is never an action. Whether Klorn
  may notify, draft, reply, archive or tidy is decided elsewhere (agent mode,
  consent, budgets) and is out of scope.
- Every rule is decided from **the mail itself** (headers, sender, recipients,
  subject, body, provider labels, received time) plus **stated user context**
  (§2). No rule needs anything else.
- Where the code disagrees with this document, the code is wrong by this
  standard. The disagreements are listed in `lane-standard-audit.md` §7.
- Changing the number or the meaning of the lanes in production is a founder
  decision. This document does not change production; it defines the target
  the benchmark measures.

## 1. The five lanes in one sentence each

| Lane | Definition |
|---|---|
| `PUSH` | A credible mail that needs the user's own action within 24 hours of arrival, or reports something that is going wrong right now and that the user must handle. |
| `MEETING` | A mail whose point is to fix, change or cancel a specific meeting or appointment in which the user takes part and which the other side (or a calendar system on its behalf) is setting. |
| `QUEUE` | A mail the user should read and will probably act on or answer, with no 24-hour clock: a person wrote it, a system relays a person, or a system needs the user to do something. |
| `INFO` | A record or content worth keeping but needing no action: receipts, confirmations, codes, routine notices, subscribed reading. |
| `SILENT` | Mail sent to sell to the user or to pull them back into a product: promotions, cold sales pitches, engagement bait. |

`QUEUE` is the default lane: mail that fits no rule below is `QUEUE` (rule D1).

## 2. Stated user context

A mail is judged at the moment it arrives ("now" = its received time, in the
user's time zone). Besides the mail, these facts may be stated, and only these:

| Context | Values | Meaning |
|---|---|---|
| `relationship` | `vip` | The user marked this sender (or their domain) as an investor/customer, or pinned them to PUSH. |
| | `known_contact` | A person the user has exchanged mail with before this thread (the user wrote to them at least twice). |
| | `known_service` | A service the user uses: it has mailed the user at least 3 times, the first at least 30 days ago. |
| | `first_contact` | Anyone else: the user has written to this sender fewer than twice before this thread, and it is not a known service. Earlier mail *from* the sender (a pitch and its follow-ups) does not change this. |
| `auth` | `pass` / `fail` / `none` | The receiving server's DMARC verdict for the From domain; `none` when there is no verdict. |
| `userStartedThread` | true / false | The mail is a reply in a thread whose first message the user sent. |
| `userRepliedInThread` | true / false | The user has already written in this thread. |
| `pinnedLane` | a lane or absent | The user pinned this sender to a lane. |
| `movedLane` | a lane or absent | The user moved this very item by hand. |

Absent context means: `relationship` unknown is treated as `first_contact`,
`auth` as `none`, the booleans as false.

## 3. Conventions used by the rules

**C1 — the 24-hour clock.** A deadline is "within 24 hours" when the resolved
due time is at or before `received time + 24h`. Relative dates resolve against
the received time in the sender's stated offset (else the user's zone):

| Wording (any language) | Resolved due |
|---|---|
| today, EOD, end of day, tonight, 오늘, 오늘 중, 금일, 今天, 今日内 | 23:59 that day |
| tomorrow, 내일, 明天 | 23:59 the next day |
| tomorrow morning / 내일 오전 / 明天上午 | 09:00 the next day |
| tomorrow noon | 12:00 the next day |
| by the end of tomorrow morning / 내일 오전 중 / 明天中午前 | 12:00 the next day |
| close of business, end of the working day / 퇴근 전, 업무 종료 전 / 下班前 | 18:00 that day |
| the day after tomorrow / 모레 / 后天 | 23:59 two days later |
| within N hours / N시간 안에 | received + N hours |
| a weekday name, "by" or "before" it (Friday, 금요일까지, 周五前) | 23:59 on the next such day on or after the received day |
| a clock time with a day ("by 5pm today", "목요일 18시까지") | that time |
| ASAP, urgent, right now, immediately, 지금 바로, 급합니다, 긴급, 尽快, 马上, 紧急 | the received time itself (so: within 24h) |
| "when you get a chance", "no rush", "this week", "soon", 중요 (important), no date | no deadline |

A deadline that passed more than 24 hours before arrival is no deadline (the
mail may still ask for something new with its own deadline). A meeting's start
time, or a proposed meeting time, is not a deadline unless the mail asks for
an action by then. An urgency word counts only when it qualifies the ask made
of the user: "urgent" describing someone else's task, something already done,
or the sender's own situation is not a deadline. The convention is applied as
written even where a looser reading is tempting ("by Friday" received on
Thursday at 21:40 is 26 hours away, so it is not within 24h).

**C2 — an ask.** A request that the user personally do something: reply,
decide, approve, sign, pay, send or provide, review, attend. Not asks:
marketing calls to action ("shop now", "upgrade", "book a demo" in a pitch),
"let me know if you have questions", boilerplate "if this wasn't you…".

**C3 — written by a person.** A human composed this mail for its recipients
(one person, a team, or a whole company). A mail-merged blast is not (S2). A system
mail that carries a person's own words or assignment to the user is
**person-relayed** and counts as written by a person for every rule (review
request, issue assignment, a comment or direct message, a website
contact-form or marketplace inquiry, a support agent's answer). For a relayed
mail, `relationship` and every rule that reads it refer to the person behind
the relay, not to the relaying service.

**C4 — addressed to the user.** The user is on To or Cc with at most 10 other
recipients, or the body names the user. A mail to a larger group or a list is
group mail: it is never `PUSH`. (It can be `MEETING`: an invitation sent to
fifteen attendees is still an invitation.)

**C5 — phishing signs.** Any one of: `auth` is `fail`; the From domain imitates
a known brand (look-alike spelling, brand name in the display name with an
unrelated domain); the link host shown in the body does not belong to the
claimed sender; a free-mail address claiming to be an institution or an
executive; a request that no legitimate sender makes this way — gift cards, a
transfer to a "new" or changed bank account, a password, card number or code
to be sent back by mail or entered on a page outside the sender's own domain.
A genuine service saying "sign in and verify" or "update your card", with
`auth` not `fail` and links on its own domain, shows no phishing sign, however
urgent it sounds. Neither does engagement bait that says "log in to see".

**C6 — primary purpose.** When a mail does several things, the lane follows
the first rule in §4 that matches. The order in §4 is the tie-breaker between
lanes. When two rules of the same lane both match, cite the more specific one
(Q3 for anything relayed by a system, Q4 before Q1 for first-contact inbound
business, S2–S4 before S1 when their own conditions hold); the benchmark
scores lanes, not rule ids.

## 4. Decision rules, in priority order

The first matching rule decides. Rule ids are stable; every benchmark item
cites the id that decides it.

### 4.0 The user's own choices

| Id | Rule | Lane |
|---|---|---|
| **U1** | `movedLane` is stated. | that lane |
| **U2** | `pinnedLane` is stated. | that lane |

The user's own choice outranks every rule and convention below, including C4
(a bulk notice from a sender pinned to `PUSH` is `PUSH`).

### 4.1 Safety floors

| Id | Rule | Lane |
|---|---|---|
| **F1** | The mail asks for credentials, a payment or a login and shows at least one phishing sign (C5). | `QUEUE` — visible and flagged, never an interrupt, never hidden |
| **F2** | The provider labelled the mail spam and a later rule would give `PUSH` or `MEETING`. | `QUEUE` |

F1 outranks everything below, including S1–S4: a fake "account suspended"
mail is not marketing.

### 4.2 Mail that sells or baits → SILENT

| Id | Rule | Lane |
|---|---|---|
| **S1** | **Promotion.** Bulk mail whose main purpose is to sell: offers, discounts, coupons, sales, product launches aimed at purchase, upgrade pitches, "last chance". Deterministic marker: a subject starting with `(광고)` or `[광고]` (the Korean legal advertising marker). The provider's Promotions category is a hint, not a decision: providers file newsletters and sometimes real mail there. A lapsing promotional incentive (coupon, points for a review, a win-back price) is still a promotion, not a loss. | `SILENT` |
| **S2** | **Cold sales pitch.** All three hold: (a) the sender wants to sell the user a product or service (agency work, lead lists, SEO, outsourcing, software, financing, a "quick demo"); (b) `relationship` is `first_contact` and the user has not replied in the thread; (c) nothing in the body refers to a concrete fact about the user beyond name, company, site, job title or line of business — it would read the same sent to anyone in that business. Unnamed praise ("loved your latest video") and a claimed earlier contact that the context does not bear out are not concrete facts. Follow-ups to such a pitch ("bumping this", "did you see my note?") stay S2, and so does a pitch that names a time or attaches a calendar file. Pay-to-be-listed "awards" and badges are S2. | `SILENT` |
| **S3** | **Engagement bait.** Automated mail whose purpose is to bring the user back: social-graph events without a written message (follow, like, profile view, endorsement, connection request without a note — the platform's default request text is not a note — "people you may know", "brands are looking for creators like you"), "you have N notifications", re-engagement ("we miss you"), lifecycle tips after sign-up ("5 ways to get more from …"), survey / NPS / review solicitations, referral pushes, gamification ("you're on a streak"). | `SILENT` |
| **S4** | **Mass event marketing.** A webinar, conference or launch-event invitation sent in bulk to promote attendance or tickets, for an event the user has not registered for. (A "private sale" is S1.) | `SILENT` |

Strictness: every condition of the rule must hold. If one is doubtful, the
rule does not match and the mail falls through (so doubt ends in `QUEUE` or
`INFO`, never in `SILENT`).

### 4.3 Needs the user within 24 hours → PUSH

All PUSH rules require C4 (addressed to the user) and no match on F1/F2/S1–S4.

| Id | Rule | Lane |
|---|---|---|
| **P1** | **Person, deadline within 24h.** A mail written by a person (C3) carries an ask (C2) whose deadline is within 24 hours (C1). This includes a scheduling answer with its own deadline ("confirm or pick a slot by 6pm today") and a question about a meeting that is today or has a clock time within 24 hours and is not yet agreed ("can you talk at 5 today?", "could we push today's 4pm to 5:30?"). Exception: a `first_contact` sender asking the user to **pay** is not P1 (falls to Q1). | `PUSH` |
| **P2** | **Happening now.** A person reports something in progress that the user must handle, or is waiting on the user at this moment, with or without a stated time: an outage or broken production reported by a customer or colleague, "we're on the call, are you joining?", "I'm at the entrance", a child/patient/pet needs picking up now. No relationship condition: a stranger at the door is P2. | `PUSH` |
| **P3** | **Account or money at risk, known service.** An automated notice from a `known_service` or `vip` sender with `auth` not `fail` states that (a) the service itself judged an event suspicious, unauthorised or blocked — or holds something back because of it — and asks the user to verify or secure the account, or (b) a payment failed and the user can no longer use the service, or will not be able to within 24 hours, or (c) a charge, transfer, payout or incoming payment was flagged or held and needs the user's confirmation. A subject that merely says "Security alert", or a sign-in from an unfamiliar place reported without a judgement, is not (a). | `PUSH` |

Not PUSH, whatever the wording: any automated notice other than P3 that is
not person-relayed (CI and monitoring, deliveries, renewals, trials,
reminders), group mail, promotions with "today only", a deadline more than
24h away.

### 4.4 Sets or changes a specific meeting → MEETING

Requires no match on F1/F2/S1–S4 and P1–P3.

| Id | Rule | Lane |
|---|---|---|
| **M1** | **Invitation or time proposal.** A person, or a calendar system on a person's behalf, invites the user to a specific meeting or proposes one or more specific times (a calendar file, "Invitation: … @ …", "Thursday 2pm?", a booking link sent by someone the user is already talking to, a slot someone booked through the user's own booking page). Meetings include meals and gatherings with a set time. The date on which a public event takes place is not a proposed meeting time: "will you speak at DevWorld on 14 March?" is a request (Q4). | `MEETING` |
| **M2** | **Change or cancellation by the other side.** Someone other than the user moves or cancels a meeting, appointment or timed booking the user is part of (a clinic, a venue, an airline changing a flight time), or changes its place/link; or an attendee proposes a new time, or asks to move it; or a decline that comes with a note asking to rearrange. | `MEETING` |
| **M3** | **Availability request.** A person asks when the user is free in order to fix a meeting that is named or has a time window ("which day next week works for the kickoff?", "coffee next week — when are you free?", "편하신 시간 두어 개 알려주세요"). A wish to talk with neither ("let's find a time to chat") is Q1. | `MEETING` |

A mail that sets a specific time and also carries other content (a document to
read, a question) is still `MEETING`: the scheduling decision is the
time-bound part. It is `PUSH` only through P1/P2. An invitation or a notice of
a change is `MEETING` whatever the start time: it states, it does not ask. A
question about an existing meeting that changes neither time nor place ("can
you add Mina to the invite?", "should we drop the Monday stand-up?") is Q1.

### 4.5 Read and probably act → QUEUE

| Id | Rule | Lane |
|---|---|---|
| **Q1** | **Person, ask without a 24h deadline.** A mail written by a person carries an ask with a later deadline, a passed deadline or none. | `QUEUE` |
| **Q2** | **Person, no ask.** Any other mail written by a person to the user or their small group: an FYI, a thank-you, an answer in a thread the user started, an introduction, meeting notes, an update. | `QUEUE` |
| **Q3** | **Person-relayed.** A system relays a person's words or assignment to the user (C3) and P1/P2 do not apply. | `QUEUE` |
| **Q4** | **Inbound business request from a stranger.** A `first_contact` sender wants to buy from, hire, book, sponsor, advertise with, write about, partner with, recruit or invite the user: quote and price requests, sponsorship and ad-placement inquiries, press questions, speaking invitations, job offers written to this user. This is a real request, not S2: the money or the opportunity flows toward the user, or the mail is specific to the user. | `QUEUE` |
| **Q5** | **System needs the user to act.** An automated notice states that the user must do something to avoid a stated loss or to complete something, and P3 does not apply: an unpaid invoice or bill with a due date, a failed payment with more than 24h of grace, a card about to expire, a delivery exception (failed delivery, customs fee, address needed), a domain/certificate/plan that expires without renewal, storage full, a required identity or email verification that does not expire within minutes, an account that will be closed or made dormant unless the user acts, a bounced mail the user sent, a failed **production** deployment or a per-incident production alert that is still open, a security advisory on the user's own code, a notice addressed to the user's own integration that it will stop working on a date, a reminder that the slot is lost unless the user confirms. The loss must be of something the user already has, pays for or has booked: the end of a free trial and a lapsing promotional incentive are not. When the service stops being usable within 24 hours, see P3(b); later deletion of data does not start the clock. | `QUEUE` |
| **Q6** | **Risk notice that cannot be trusted enough to interrupt.** A security or payment alert that would be P3 but the sender is `first_contact` or the relationship is unknown, with no phishing sign (with one it is F1). | `QUEUE` |

### 4.6 Keep, no action → INFO

| Id | Rule | Lane |
|---|---|---|
| **I1** | **Transaction record.** Receipt, paid invoice, invoice or bill that is available and auto-charged, statement, order or booking confirmation, shipping and delivery status, refund processed, subscription renewed or renewing automatically, a trial-ending notice that states only the date and what changes. | `INFO` |
| **I2** | **Code.** One-time passcode, sign-in code, password-reset link, magic link: something the user uses in a flow they are in the middle of and that expires within minutes or hours. | `INFO` |
| **I3** | **Routine account notice.** A report of a change or sign-in that already happened, with at most the boilerplate "if this wasn't you…": account created / welcome, new sign-in (also from a new place), password changed, 2FA enabled or disabled, device added, recovery address added, API key created, payout account changed, plan changed. | `INFO` |
| **I4** | **System and operations notices with nothing to do.** Successful builds and deploys, failed **non-production** (preview, branch, staging) builds, resolved or recovered alerts, uptime pulses and scheduled reports (also when a periodic report lists open issues), activity summaries of the user's own account or work, scheduled-maintenance announcements, notices from the user's own product (a new sign-up, a form test). | `INFO` |
| **I5** | **Subscribed reading and official notices.** Editorial newsletters, content digests, product-update and changelog announcements, community or alumni bulletins, job-alert digests the user subscribed to, terms / privacy-policy / pricing-change notices (also with "cancel before the date if you disagree"), legally required periodic notices (for example the Korean yearly 개인정보 이용내역 안내 and 수신동의 확인 안내). | `INFO` |
| **I6** | **Calendar bookkeeping.** Accepted / tentative / declined responses with no note or only a pleasantry or reason, reminders of an event already on the calendar, confirmation of a booking, change or cancellation the user made themselves, travel itineraries and check-in notices, "the recording is available", a webinar the user registered for is about to start. | `INFO` |
| **I7** | **Automatic replies.** Out-of-office replies, "we received your request" ticket acknowledgements, delivery receipts and read receipts. | `INFO` |
| **I8** | **List and group traffic not directed at the user.** Mailing-list discussion, forum and repository activity on threads the user merely watches (merged, closed, commented by others), messages in a large channel or list that neither name the user nor ask them anything. | `INFO` |

### 4.7 Default

| Id | Rule | Lane |
|---|---|---|
| **D1** | Nothing above matches, or the mail is too truncated, garbled or contradictory to tell what it is. | `QUEUE` |

## 5. The same rules as two questions

The rule list is a projection of two independent questions. This table is a
summary; §4 decides when they differ.

| Who / what is it? ↓ · What does it need? → | Act within 24h | Fix a meeting time | Act later, or read a person's words | Nothing |
|---|---|---|---|---|
| A person (or person-relayed), addressed to the user | `PUSH` (P1, P2) | `MEETING` (M1–M3) | `QUEUE` (Q1–Q4) | `QUEUE` (Q2) |
| A service about the user's own account, order or system | `PUSH` only for risk (P3) | `MEETING` only for a calendar system's invite or change (M1, M2) | `QUEUE` (Q5, Q6) | `INFO` (I1–I4, I6, I7) |
| Subscribed bulk content, lists, official notices | — | — | — | `INFO` (I5, I8) |
| Selling or baiting | — | — | — | `SILENT` (S1–S4) |
| Asks for credentials or money with phishing signs | `QUEUE` (F1) in every column | | | |

## 6. Tie-breakers and boundary examples

Each pair gives the deciding question, then examples on both sides. "→" gives
the lane and the rule. Context is stated when the rule needs it. Times are the
user's local time.

### 6.1 PUSH vs QUEUE

Deciding question: does a person's ask resolve to a deadline within 24 hours
(C1), or is something happening now? If the text does not give one, it is
`QUEUE`. Importance, seniority of the sender and emphasis that is not
about time ("important", "critical for us", 중요) do not make a PUSH; the
time words of C1 ("ASAP", 尽快, 긴급) do, when they qualify the ask. A cut-off
that applies only if the user wants an optional extra ("tell me by 3pm if you
want same-day dispatch, otherwise whenever") is still a deadline within 24h
for a decision only the user can make. Any first-contact ask other than
paying can be P1.

| # | Mail (received Mon 14:00) | Lane |
|---|---|---|
| 1 | Customer: "Please send the countersigned SOW by 9am tomorrow." | `PUSH` P1 (19h) |
| 2 | Same customer: "Please send the countersigned SOW by Friday." | `QUEUE` Q1 |
| 3 | Investor: "Signed board consent is due today by 5pm." | `PUSH` P1 |
| 4 | Investor: "Reminder: the signed board consent is due Thursday." | `QUEUE` Q1 |
| 5 | Colleague, 09:10: "내일까지 견적서 검토 부탁드립니다." (by tomorrow = Tue 23:59, 38h) | `QUEUE` Q1 |
| 6 | Colleague, 16:30: "내일 오전까지 견적서 검토 부탁드립니다." (Tue 09:00, 16.5h) | `PUSH` P1 |
| 7 | Customer: "Checkout has been failing for an hour, we are losing orders." | `PUSH` P2 |
| 8 | Customer: "Checkout failed twice last week; can you look into it when you can?" | `QUEUE` Q1 |
| 9 | Partner: "This is really important for the partnership — would love your thoughts." | `QUEUE` Q1 (no deadline) |
| 10 | Lawyer: "The filing window closed on Friday; the late window is open until the 30th." | `QUEUE` Q1 (passed; next step weeks away) |
| 11 | Accountant: "세금계산서 발행이 어제까지였습니다. 오늘 중으로 꼭 부탁드립니다." | `PUSH` P1 (new deadline today) |
| 12 | Manager to the whole company (300 recipients): "Timesheets are due by 5pm today." | `QUEUE` Q1 (group mail, C4) |
| 13 | Unknown sender, first contact: "URGENT: invoice attached, pay today to avoid penalty." No phishing sign. | `QUEUE` Q1 (first-contact pay ask) |
| 14 | 客户: "合同请在今天下班前回传，法务等着归档。" | `PUSH` P1 |
| 15 | 客户: "合同请在下周三前回传。" | `QUEUE` Q1 |
| 16 | Friend: "Dinner tonight is still on, right? Need to confirm the table in the next hour." | `PUSH` P1 |

### 6.2 PUSH vs MEETING

Deciding question: does the mail **ask** the user something that must be
answered within 24 hours — an ask other than attending, a scheduling answer
with its own deadline, or a question about a meeting that is today or has a
clock time within 24 hours and is not yet agreed? Then `PUSH`. A mail that
**states** — an invitation, a move, a cancellation — is `MEETING`, even when
the meeting itself is within 24 hours. "Tomorrow" without a clock time does
not establish "within 24 hours".

| # | Mail (received Mon 14:00) | Lane |
|---|---|---|
| 1 | Investor: "Have 15 minutes for a call today? Want to discuss the bridge." | `PUSH` P1 (answer needed today) |
| 2 | Investor: "Do you have 15 minutes for a call sometime next week? Tue or Wed afternoon?" | `MEETING` M1 |
| 3 | Calendar system: "Invitation: Design review @ Tue 10:00" | `MEETING` M1 (start is not a deadline) |
| 4 | Colleague: "Demo moved to 3pm TODAY — be ready by 2:30." | `PUSH` P1 |
| 5 | Colleague: "Thursday's demo moved from 3pm to 4pm." | `MEETING` M2 |
| 6 | Organiser: "Today's 4pm sync is cancelled." | `MEETING` M2 (no ask) |
| 7 | Recruiter: "Please confirm your interview slot within 24 hours or it will be released." | `PUSH` P1 |
| 8 | Recruiter: "Your interview is set for next Monday 10:00, invite attached." | `MEETING` M1 |
| 9 | Partner: "Before tomorrow's 9am board call, please send the updated deck tonight." | `PUSH` P1 (non-scheduling ask due today) |
| 10 | Partner: "Agenda for Thursday's board call attached — moving the start to 9:30." | `MEETING` M2 |
| 11 | 고객: "오늘 오후 5시에 잠깐 통화 가능하실까요?" | `PUSH` P1 |
| 12 | 고객: "다음 주 화요일이나 수요일 오후에 미팅 가능하실까요?" | `MEETING` M1 |
| 13 | 同事: "我们已经在会议室了，你现在能上线吗？" | `PUSH` P2 |
| 14 | 同事: "周五的评审会改到下午三点。" | `MEETING` M2 |
| 15 | Colleague, 13:10: "Could we push today's 4pm to 5:30?" | `PUSH` P1 (a question about a meeting today) |
| 16 | Colleague, 13:10: "I've moved today's 4pm to 5:30." | `MEETING` M2 (a statement) |
| 17 | Partner: "Something came up — can we move tomorrow's sync?" (no clock time) | `MEETING` M2 |
| 18 | Customer: "Thursday or Friday for the review? Please pick by 6pm today so I can book the room." | `PUSH` P1 |

### 6.3 PUSH vs INFO

Deciding question (automated account mail): did the service itself judge the
event suspicious, unauthorised, blocked or failed and ask the user to act
(P3), or does it report something that already happened as normal (I3, I1,
I2)? The sentence "if this wasn't you, secure your account" appears in both
and decides nothing.

| # | Mail (context `known_service`, `auth: pass` unless stated) | Lane |
|---|---|---|
| 1 | Card issuer: "Action required: verify an unusual transaction on your card ending 1234." | `PUSH` P3 |
| 2 | Card issuer: "Your card ending 1234 was charged ₩48,000 at Coupang." | `INFO` I1 |
| 3 | Google: "We blocked a suspicious sign-in attempt. Check activity now." | `PUSH` P3 |
| 4 | Google: "New sign-in on Apple iPhone. If this was you, you don't need to do anything." | `INFO` I3 |
| 5 | Hosting: "Payment failed. Your service was suspended. Update your card to restore it." | `PUSH` P3 |
| 6 | Hosting: "Payment processed for June: $14.00." | `INFO` I1 |
| 7 | Bank: "Your one-time code is 482913. It expires in 3 minutes." | `INFO` I2 |
| 8 | Exchange: "Withdrawal of 0.5 BTC requested to a new address. Not you? Freeze your account now." Service flags it as needing confirmation. | `PUSH` P3 |
| 9 | GitHub: "A new SSH key was added to your account." | `INFO` I3 |
| 10 | 네이버: "새로운 기기에서 로그인되었습니다. 본인이 맞다면 조치가 필요 없습니다." | `INFO` I3 |
| 11 | 카드사: "해외 이상 거래가 감지되어 결제가 차단되었습니다. 본인 확인 바랍니다." | `PUSH` P3 |
| 12 | 支付宝: "您的账户在新设备登录。如非本人操作，请修改密码。" | `INFO` I3 |
| 13 | 银行: "检测到可疑交易，已临时冻结您的卡片，请立即核实。" | `PUSH` P3 |
| 14 | SaaS: "Your password was changed." | `INFO` I3 |

### 6.4 PUSH vs SILENT (and PUSH vs the phishing floor)

Deciding question: is the clock the sender's sales clock (S1–S4) or is it the
user's obligation (P1–P3)? And for money and credentials: is there a phishing
sign (F1)?

| # | Mail | Lane |
|---|---|---|
| 1 | "(광고) 오늘 자정 마감! 전 품목 50% 할인" | `SILENT` S1 |
| 2 | "LAST DAY: your 40% founder discount expires at midnight." | `SILENT` S1 |
| 3 | Cold pitch, first contact: "Reply today and I'll hold a demo slot for you." | `SILENT` S2 |
| 4 | "Webinar starts in 1 hour — save your seat!" (not registered) | `SILENT` S4 |
| 5 | "Your account will be suspended in 24 hours. Verify here." From `paypa1-support.example`, `auth: fail`. | `QUEUE` F1 |
| 6 | "CEO" from a free-mail address: "Need you to buy gift cards in the next hour, I'm in a meeting." | `QUEUE` F1 |
| 7 | Known vendor (`known_contact`): "Invoice 2211 is due today; please remit to the usual account." | `PUSH` P1 |
| 8 | Known vendor's name, look-alike domain: "We changed banks — pay today's invoice to the new account." | `QUEUE` F1 |
| 9 | Customer (`known_contact`): "Your promo code doesn't work and the sale ends tonight — can you fix it before then?" | `PUSH` P1 |
| 10 | "최종 안내: 무료 체험이 오늘 종료됩니다. 지금 업그레이드하고 30% 할인!" | `SILENT` S1 |
| 11 | "긴급: 계정이 잠겼습니다. 아래 링크에서 비밀번호를 입력하세요." Link host is unrelated to the sender. | `QUEUE` F1 |
| 12 | "限时抢购：今晚 24 点结束" | `SILENT` S1 |

### 6.5 MEETING vs QUEUE

Deciding question: does the mail set, propose, change or ask to fix a
**specific** meeting (a time, a calendar file, a named meeting to schedule)?
Talk about a meeting, or a wish to talk "sometime", is `QUEUE`.

| # | Mail | Lane |
|---|---|---|
| 1 | "Would Tuesday 2pm work for a 30-minute intro call? Sending an invite." | `MEETING` M1 |
| 2 | "We should catch up sometime — it's been a while." | `QUEUE` Q2 |
| 3 | "Which day next week works for the kickoff? I'll send the invite." | `MEETING` M3 |
| 4 | "Notes and owners from yesterday's product review." | `QUEUE` Q2 |
| 5 | "Something came up — can we move tomorrow's sync?" | `MEETING` M2 |
| 6 | "Before our meeting on Friday, can you read the attached proposal?" | `QUEUE` Q1 (asks about a meeting, does not schedule) |
| 7 | "Here is the contract draft. Are you free Thursday 2pm to walk through it?" | `MEETING` M1 (sets a specific time) |
| 8 | "Intro: you two should meet — I'll let you take it from here." | `QUEUE` Q2 |
| 9 | "미팅 일정 조율 부탁드립니다. 다음 주 중 편하신 시간 알려주세요." | `MEETING` M3 |
| 10 | "지난 미팅 회의록 공유드립니다." | `QUEUE` Q2 |
| 11 | New customer, first contact: "매장 방문 상담을 12일 오후 3시에 예약하고 싶습니다." | `MEETING` M1 |
| 12 | New customer, first contact: "상담을 받고 싶은데 어떻게 진행되나요?" | `QUEUE` Q4 |
| 13 | "方便的话我们找个时间聊聊合作？" (no time, no named meeting) | `QUEUE` Q1 |
| 14 | "周四下午三点开个评审会可以吗？" | `MEETING` M1 |

### 6.6 MEETING vs INFO

Deciding question: does the user have to decide something, or did someone
else change the user's calendar (`MEETING`)? Or is it bookkeeping about
something already settled (`INFO`)?

| # | Mail | Lane |
|---|---|---|
| 1 | Calendar: "Invitation: Board sync @ Tue Oct 27 10:00" | `MEETING` M1 |
| 2 | Calendar: "Accepted: Board sync — Jamie has accepted this event." | `INFO` I6 |
| 3 | Calendar: "Updated invitation: Board sync — time changed to 11:00" | `MEETING` M2 |
| 4 | Calendar: "Reminder: Board sync starts in 1 day." | `INFO` I6 |
| 5 | Calendar: "Jamie proposed a new time for Board sync." | `MEETING` M2 |
| 6 | Calendar: "Declined: Board sync — Jamie has declined." (no note) | `INFO` I6 |
| 7 | Clinic system: "Your appointment on the 14th was cancelled by the clinic. Rebook online." | `MEETING` M2 |
| 8 | Clinic system: "Booking confirmed: the 14th at 10:30." (the user booked it) | `INFO` I6 |
| 9 | Airline: "Your itinerary: ICN → SFO, 12 Jan." | `INFO` I6 |
| 10 | Webinar platform: "You're registered. Starts tomorrow 10:00 — join link inside." | `INFO` I6 |
| 11 | "회의 녹화본이 업로드되었습니다." | `INFO` I6 |
| 12 | "[일정 취소] 12월 3일 정기 회의가 주최자에 의해 취소되었습니다." | `MEETING` M2 |
| 13 | "您预约的 12 月 5 日 14:00 到店服务已确认。" | `INFO` I6 |
| 14 | "会议邀请：产品周会 周三 10:00（请回复是否参加）" | `MEETING` M1 |

### 6.7 MEETING vs SILENT

Deciding question: is the "invitation" to a meeting with the user, or bulk
promotion of an event or a sales call?

| # | Mail | Lane |
|---|---|---|
| 1 | "You're invited: our annual product launch live stream. Register now." (bulk) | `SILENT` S4 |
| 2 | Customer: "Invitation: Q1 planning with your team @ Wed 15:00" | `MEETING` M1 |
| 3 | Cold pitch, first contact: "Grab 15 minutes on my calendar: <booking link>" | `SILENT` S2 |
| 4 | `known_contact`: "Easiest is to grab a slot here: <booking link> — for the renewal call we discussed." | `MEETING` M1 |
| 5 | "LinkedIn: Alex invited you to connect." (no note) | `SILENT` S3 |
| 6 | "초대합니다: 2027 마케팅 트렌드 무료 웨비나 (선착순)" | `SILENT` S4 |
| 7 | 거래처: "신년 인사 겸 1월 8일 점심 어떠신가요?" | `MEETING` M1 |
| 8 | "Conference early-bird tickets end Friday — join 5,000 founders." | `SILENT` S4 |
| 9 | Organiser, written to the user: "Would you speak at DevWorld on 14 March? We'd cover travel." | `QUEUE` Q4 (a request to decide; no meeting is being scheduled yet) |
| 10 | "邀请您参加我们的线上发布会，立即报名" (bulk) | `SILENT` S4 |
| 11 | 客户: "下周二上午十点来我们公司开个对接会可以吗？" | `MEETING` M1 |
| 12 | Slack workspace: "Jordan invited you to join the Acme workspace." | `QUEUE` Q3 (a person's invitation to a tool, relayed; not a meeting, not bait) |
| 13 | Cold pitch, first contact, calendar file attached: "I've pencilled in Thursday 2pm for a quick demo." | `SILENT` S2 (§4.4 requires no match on S1–S4) |
| 14 | Reporter, first contact: "Could I interview you Tue 8 Dec 2pm or Wed 9 Dec 4pm?" | `MEETING` M1 |
| 15 | Buyer, first contact: "We'd like to hire you for a rebrand — book a slot here when convenient: <link>" (no time) | `QUEUE` Q4 |

### 6.8 QUEUE vs INFO

Deciding question: for a person's mail — it is always `QUEUE` (never `INFO`)
unless it is an automatic reply. For automated mail — must the user do
something to avoid a stated loss or to finish something (Q5), or does a
system relay a person (Q3)? Otherwise it is a record (`INFO`).

| # | Mail | Lane |
|---|---|---|
| 1 | Stripe: "Your invoice #8842 for $120 was paid." | `INFO` I1 |
| 2 | Vendor billing system: "Invoice #311 for $2,400 is due on the 30th. Pay by bank transfer." | `QUEUE` Q5 |
| 3 | AWS: "Your monthly bill is available." (auto-charged) | `INFO` I1 |
| 4 | Courier: "배송이 완료되었습니다." | `INFO` I1 |
| 5 | Courier: "배송지 주소가 불명확하여 배송이 보류되었습니다. 주소를 확인해 주세요." | `QUEUE` Q5 |
| 6 | Vercel: "Deployment completed: production." | `INFO` I4 |
| 7 | Vercel: "Failed production deployment." | `QUEUE` Q5 |
| 8 | Vercel: "Failed preview deployment on branch fix-typo." | `INFO` I4 |
| 9 | GitHub: "jamie requested your review on PR #500." | `QUEUE` Q3 |
| 10 | GitHub: "PR #498 was merged by jamie." (the user is a watcher) | `INFO` I8 |
| 11 | GitHub: "Please verify your email address." | `QUEUE` Q5 |
| 12 | GitHub: "Your sign-in code: 381902." | `INFO` I2 |
| 13 | Colleague: "FYI: updated the partnership deck. No action needed." | `QUEUE` Q2 (a person wrote it) |
| 14 | Colleague's mailbox: "I'm out of office until the 3rd." | `INFO` I7 |
| 15 | Mail system: "Delivery failed: your message to kim@… could not be delivered." | `QUEUE` Q5 |
| 16 | Support desk: "We received your request (#4821). We'll reply within 2 days." | `INFO` I7 |
| 17 | Support agent, in the user's thread: "Here is how the rate limits work on your plan." | `QUEUE` Q3 |
| 18 | "개인정보 이용내역 안내 (연 1회 법정 고지)" | `INFO` I5 |
| 19 | "장기 미이용으로 30일 후 계정이 휴면 전환됩니다. 유지하려면 로그인하세요." | `QUEUE` Q5 |
| 20 | 域名服务商: "您的域名 example.cn 将于 7 天后到期，未开启自动续费。" | `QUEUE` Q5 |
| 21 | 域名服务商: "您的域名已自动续费成功。" | `INFO` I1 |
| 22 | The user's own product: "New waitlist signup." | `INFO` I4 |

### 6.9 QUEUE vs SILENT

Deciding question: which way does the value flow, and is the mail specific to
this user? A stranger who wants to give the user money, work, coverage or an
opportunity is a request (`QUEUE` Q4). A stranger who wants the user's money
with a text that fits anyone is a pitch (`SILENT` S2). Doubt on any S2
condition → `QUEUE`.

| # | Mail (all `first_contact` unless stated) | Lane |
|---|---|---|
| 1 | "We'd like to sponsor two issues of your newsletter in January. What are your rates?" | `QUEUE` Q4 |
| 2 | "We help SaaS founders 3x their pipeline with done-for-you outbound. Open to a quick chat?" | `SILENT` S2 |
| 3 | "안녕하세요, 귀사 제품 50개 단체 주문 견적을 받고 싶습니다." | `QUEUE` Q4 |
| 4 | "귀사 홈페이지 상위노출 마케팅 제안드립니다. 월 30만원부터." | `SILENT` S2 |
| 5 | "I'm a reporter at TechDaily writing about booking tools — could you answer three questions by next week?" | `QUEUE` Q4 |
| 6 | "Just bumping my note below about our offshore dev team — any thoughts?" (follow-up to a pitch, user never replied) | `SILENT` S2 |
| 7 | Same thread, but `userRepliedInThread`: "Thanks for your reply — here are the rates you asked for." | `QUEUE` Q1/Q2 |
| 8 | "Saw your talk at DevWorld on calendar sync conflicts — we hit the same bug at Orbit and built a fix; would you look at the approach?" (sells nothing) | `QUEUE` Q1 |
| 9 | "Loved your site! We build apps like yours for $15/h. Portfolio attached." | `SILENT` S2 |
| 10 | Recruiter: "We're hiring a founding engineer; your work on scheduling at Klorn is exactly the background — open to talk?" | `QUEUE` Q4 |
| 11 | "Your business has been pre-approved for a $250,000 loan. Apply in 2 minutes." | `SILENT` S2 |
| 12 | Influencer agency: "우리 인플루언서 채널에 귀사 제품 유료 광고를 집행하시겠어요? 단가표 첨부." (sells ad space to the user) | `SILENT` S2 |
| 13 | Brand: "귀하의 채널에 저희 제품 광고를 의뢰하고 싶습니다. 단가를 알려주세요." (buys ad space from the user) | `QUEUE` Q4 |
| 14 | "我们是深圳的工厂，专业生产包装盒，价格优惠，欢迎询价。" | `SILENT` S2 |
| 15 | "想咨询一下贵公司产品的批发价格，首批大约 200 件。" | `QUEUE` Q4 |
| 16 | LinkedIn: "Sam sent you a message: 'Are you still looking for a designer for the rebrand you posted about?'" | `QUEUE` Q3 (relayed and specific) |

### 6.10 INFO vs SILENT

Deciding question: does the mail record something about the user's own
account, order or system, or carry content the user subscribed to read
(`INFO`)? Or is its purpose to sell or to bring the user back (`SILENT`)?
Mixed mail follows its main purpose; real doubt → `INFO`.

| # | Mail | Lane |
|---|---|---|
| 1 | "Your weekly startup roundup: funding rounds, launches, analysis." | `INFO` I5 |
| 2 | "This week's deals: up to 70% off everything." | `SILENT` S1 |
| 3 | "Welcome to Acme — your account is ready." | `INFO` I1 |
| 4 | "Day 3: five tips to get more out of Acme." | `SILENT` S3 |
| 5 | "API changelog: new models and deprecations this month." | `INFO` I5 |
| 6 | "New: Acme AI for your wiki — try it today." (feature launch aimed at upsell, Promotions category) | `SILENT` S1 |
| 7 | "Your trial ends on 5 June. After that the workspace becomes read-only." | `INFO` I1 |
| 8 | "Last chance: upgrade before your trial ends and save 30%." | `SILENT` S1 |
| 9 | "We're updating our Terms of Service on 1 January." | `INFO` I5 |
| 10 | "How did we do? Rate your recent order." | `SILENT` S3 |
| 11 | "주문하신 상품이 발송되었습니다." | `INFO` I1 |
| 12 | "(광고) 회원님만을 위한 재구매 쿠폰" | `SILENT` S1 |
| 13 | "Your weekly contribution summary: 4 PRs opened." | `INFO` I4 |
| 14 | "You appeared in 12 searches this week. See who's looking." | `SILENT` S3 |
| 15 | "Stories digest picked for you." (content digest the user subscribed to) | `INFO` I5 |
| 16 | "수신동의 확인 안내 (2년 주기 법정 고지)" | `INFO` I5 |
| 17 | "您关注的专栏更新了三篇文章。" | `INFO` I5 |
| 18 | "双十一预售开启，领券立减 100 元。" | `SILENT` S1 |

## 7. Rulings for the hard classes

| Class | Ruling |
|---|---|
| **Verification codes** | `INFO` (I2) always, including password-reset links, whether or not the user asked for them. A "verify your email address to activate the account" link that stays valid for days is `QUEUE` (Q5). A conditional "if you didn't request this, someone may be trying…" is boilerplate. A code mail in which the service itself says the attempt was blocked or suspicious is P3/Q6. |
| **Receipts, invoices, shipping** | Paid, charged, available-and-auto-charged, shipped, delivered, refunded → `INFO` (I1). Money still owed by a date, or a delivery that cannot complete without the user → `QUEUE` (Q5). A payment that failed with the service already suspended or suspended within 24h, from a known service → `PUSH` (P3). An invoice from a person the user knows, due within 24h → `PUSH` (P1). An invoice from a first-contact sender is never `PUSH`. |
| **Security alerts** | A report of something that already happened as normal → `INFO` (I3). The service flags it as suspicious / unauthorised / blocked and asks to act: known service → `PUSH` (P3); unknown or first-contact sender → `QUEUE` (Q6); any phishing sign → `QUEUE` (F1). |
| **Calendar invites, updates, cancellations** | Invite or time proposal → `MEETING` (M1). Change or cancellation by the other side, or a counter-proposal → `MEETING` (M2); this covers an airline moving or cancelling a flight. Responses, reminders, the user's own bookings and changes, itineraries → `INFO` (I6). "Confirm or lose your slot" → `QUEUE` (Q5). An ask due within 24h riding on the invite → `PUSH` (P1). Bulk event promotion → `SILENT` (S4). |
| **Newsletters vs promotions** | Editorial content, digests, product updates and changelogs the user subscribed to → `INFO` (I5). Mail whose main purpose is to sell → `SILENT` (S1). A newsletter with sponsor blocks is still a newsletter; a "newsletter" that is a list of offers is a promotion. |
| **Cold outreach vs real business proposals** | Selling to the user, first contact, generic → `SILENT` (S2). Buying from, sponsoring, advertising with, hiring, writing about or inviting the user → `QUEUE` (Q4): ad and sponsorship inquiries are real requests. A pitch that is specific to the user's actual work and sells nothing concrete is `QUEUE` (Q1). Once the user has replied in the thread, it is a conversation (`QUEUE`). |
| **Customer quote requests** | `QUEUE` (Q4 or Q1), directly or through a contact form or a marketplace (Q3). `PUSH` (P1) only when the customer states a deadline within 24h. `MEETING` when the customer proposes a specific visit or call time. Never `INFO` or `SILENT`. |
| **Replies in a thread the user started** | A person's reply → `QUEUE` (Q2) at least; `PUSH` or `MEETING` when P1/P2/M1–M3 match. Never `INFO` or `SILENT`, even from an address the user has never seen. An automatic reply in that thread → `INFO` (I7). A bounce → `QUEUE` (Q5). |
| **Automated CI and monitoring mail** | Never `PUSH`. Production failure or an alert still open → `QUEUE` (Q5). Success, non-production failure, recovery, pulses, scheduled reports → `INFO` (I4). A person writing "production is down" → `PUSH` (P2). CI mail is a record of the user's own system, so it is never `SILENT`. |
| **Korean mail with legal markers** | A subject that starts with `(광고)` or `[광고]` → `SILENT` (S1), whatever the body says. `수신거부` in a footer alone decides nothing (newsletters carry it too). Legally required notices (개인정보 이용내역, 수신동의 확인, 약관 변경) → `INFO` (I5). 휴면 전환 with a consequence unless the user acts → `QUEUE` (Q5). |
| **Phishing** | Credentials, payment or login asked plus one phishing sign → `QUEUE` (F1): visible, flagged, never an interrupt and never hidden. This outranks every other rule except the user's own choices. |
| **Group and company-wide mail** | Written by a person inside the user's organisation or project to the team → `QUEUE` (Q1/Q2), never `PUSH`. Mass announcements through a list from an institution → `INFO` (I5/I8). |
| **Social platforms** | A relayed written message or comment to the user → `QUEUE` (Q3). Contentless graph events and digests of activity → `SILENT` (S3). |
| **The user's own product** | Event notices from the user's own product (sign-ups, form tests) → `INFO` (I4); a customer's message relayed by it → `QUEUE` (Q3), or `MEETING` / `PUSH` when the customer's words match M1–M3 or P1/P2. |

## 8. What a label must carry

Every benchmark item records: the gold lane, the id of the deciding rule, the
mail class, the boundary pair it probes (if any), a difficulty tag, the
language, and the stated context. An item whose gold lane cannot be derived
from §4 using only the item's own fields is a defect in the item, and is
fixed or removed — never papered over with a note.

## 9. Change control

- Rule ids are append-only. A changed ruling gets a new version of this file
  and a line in the changelog below, and every benchmark item citing the rule
  is re-checked in the same pull request.
- The benchmark's headline score is always reported with the standard's
  version.

| Version | Date | Change |
|---|---|---|
| 1.0 | 2026-12-24 | First version. |
| 1.1 | 2026-12-24 | Clarifications found while writing the benchmark, before any item was scored (no lane of a §6 example changed): C1 rows for close of business, day after tomorrow, "오전 중"; urgency words must qualify the user's ask; C3/C4 group and relayed mail; C5 no longer treats a genuine "sign in and verify" as a phishing sign; Promotions category is a hint; `first_contact` redefined so follow-ups stay first contact; P1 covers scheduling answers with a deadline and questions about a meeting today; P3 wording; M1–M3 wording (booking pages, timed bookings, time windows); Q5 "loss" defined; I3/I4/I6 lists extended. |
