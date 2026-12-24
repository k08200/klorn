# Clarifications to fold into lane-standard v1.1 (from authoring agents' feedback)
pq:
- Q4 vs Q1 order: Q4 is the id to cite for first_contact inbound business; lane same. State "Q4 is cited in preference to Q1/Q2 for first-contact inbound business".
- C1 rows missing: close of business / 下班前 / 퇴근 전 (=18:00 that day); 모레/后天 (=23:59 two days later); "before <weekday>" (= 23:59 the day before? decide: same as by the weekday → 23:59 that day? choose: 'before Friday' = Thursday 23:59? keep simple: same as weekday name).
- weekday name received evening before: keep rule, note it.
- urgency words must qualify the ask made of the user (not describe something else / other's job).
- "Not PUSH: any automated notice other than P3" must exclude person-relayed mail (C3).
- P1 pay-ask exception for relayed mail: relationship of the PERSON behind the relay.
- C3 vs group mail: person-written to a large group is still person-written; C4 only blocks PUSH.
- P2 has no relationship condition (first-contact OK) — state.
pm:
- Calendar-system invite within 24h = MEETING (unilateral/sent invite is not a question awaiting same-day answer); person asking "does X work?" for a time within 24h = PUSH. State the channel distinction: an invitation/notice (calendar system, or a person stating a set time) vs a question that needs the user's answer before the proposed time.
- same-day unilateral move with no ask = MEETING (add example).
- "confirm/pick a slot by <time within 24h>" = ask due within 24h → PUSH (say explicitly).
- urgency words on availability request: "send availability ASAP" → still M3? decide: C1 urgency words count only with ask other than scheduling... decide: PUSH only when a concrete time within 24h is stated or proposed; bare ASAP on a scheduling ask stays MEETING.
- bare "tomorrow" proposal without clock time: treat as beyond... decide: a proposal for "tomorrow" without a clock time → start unknown → MEETING unless received such that all of tomorrow's working hours are within 24h? simpler: without a clock time, MEETING.
- "오전 중" = by 12:00.
pi:
- C5 login-through-link sign applies only when link host is not the sender's own / auth not pass. Genuine "log in to verify" from known service w/ own-domain link is not a phishing sign.
- unfamiliar location alone is not a judgement by the service (I3).
- P3(b) "suspended" = service stopped/blocked for use (not downgrade/read-only? decide: includes read-only/paused payouts? → say: user can no longer use the paid service or money movement is held).
- P3(c) includes incoming payments/settlements held pending merchant confirmation.
- conditional "if you didn't request this" in code mails = boilerplate (I2).
- security-reducing completed changes (2FA disabled, payout bank changed) reported as normal = I3.
mq:
- M3 vs Q1: availability ask with a time range for a meeting of stated purpose/people = M3 even if informal ("coffee next week — when are you free?" = M3: a meeting between the two with a range). #13 "找个时间聊聊" no range → Q1. Rule: M3 needs a time window or a named meeting.
- asks about an existing meeting that don't change time/place (add attendee, can you still make it?, should we drop standup?) = Q1.
- reschedule request (no new time) for a meeting within 24h: decide → PUSH P1? "can we move tomorrow's sync?" received Mon 14:00 about Tue 10:00: answer needed before the meeting → within 24h → PUSH by the same logic as not-yet-agreed proposal. Decide: PUSH if the meeting being moved starts within 24h and the mail asks the user to agree (question); MEETING if stated as done.
  NOTE: existing eval-053 "Reschedule: tomorrow's sync — can we move tomorrow's sync?" labelled MEETING. Hmm → to keep consistent with the 2026-08 label and simple: choose rule "a question about moving/setting a meeting that starts within 24h needs an answer within 24h → PUSH". Then eval-053 relabel → PUSH? check receivedAt/time. Decide at v1.1.
- own-product relayed customer message proposing time → M1 (cross-ref).
- relationship: user mailed exactly once → first_contact with userStartedThread true (define).
qi:
- Q6 vs C5: a link to the sender's own domain + "secure now" is not a phishing sign. (C5 fix same as pi.)
- the service's own subject label "Security alert" is not a judgement of suspicion (I3 vs P3a).
- Q5 vs P3(b) clock: the clock is when the user loses use of the service (stop), not later data deletion.
- contact-form first-contact inquiry: cite Q3 when relayed by a system; Q4 when direct. (rule-id precedence: Q3 before Q4.)
- I4 report vs Q5 open alert: a per-incident notification is an alert; a periodic digest listing issues is a report (I4).
- I5 terms change with opt-out-by-date ("동의하지 않으면 해지") = no action required → I5.
- storage full with upsell → Q5 (stated loss is the main purpose).
is:
- S1 "Promotions category" is a hint, not deterministic: only the (광고) marker is deterministic. Editorial newsletter filed under Promotions is still I5.
- Weekly account summaries of the user's own account/work = I4 (extend I4 text: "activity summaries of the user's own account"); social teasers ("who viewed you") = S3.
- Welcome / account-ready / sign-up confirmation → add to I1 or I3 text. (put in I3: "account created".)
- trial-ending: neutral pointer to plans doesn't break "only"; loss of a free trial is not a Q5 loss (the user has not paid for it).
- review request with incentive window: lost incentive is not a loss.
- changelog with deprecation date = I5 unless addressed to the user's account stating their integration will stop on a date (then Q5).
mi:
- M2: "by someone other than the user". A change/cancel the user made themselves, confirmed by the system = I6.
- responses with a non-scheduling note (pleasantry/reason) = I6; note asking to rearrange = M2.
- someone books a slot on the user's calendar (Calendly "new event scheduled with you") = M1.
- "meeting or appointment" = any timed booking where the user's attendance is expected (clinic, salon, lounge, studio); airline flight-time change by airline = M2? decide: schedule change of a flight → it is "change by the other side of a timed booking" → M2. Hmm; travel disruption... keep: flight time change >24h away = M2; (same-day cancellation was 'QUEUE candidate for PUSH' in my earlier thinking — unify: M2 covers it: it notifies.) Good: M2 notifies, resolves the travel question nicely.
- confirm-or-lose-your-slot reminders = Q5 (action to avoid stated loss) (or P1? automated → Q5). plain reminders = I6.
ms:
- S1 vs S4 for sale-event: S4 = events to attend (webinar, conference, launch stream); a "private sale" is S1. Remove "sale-event" from S4.
- S2(b) first_contact wording: "the user has never written to this sender" (follow-ups from the same sender keep S2). Fix §2 definition: first_contact = the user has never written to the sender and the sender is not a known_service.
- first-contact buyer who sends only a booking link, no time → Q4.
- first-contact press/sponsor with a specific proposed interview time → M1 (meeting with the user proposed); speaking at an event on a date → Q4 (the event exists regardless; the user is asked to decide to take part). State: "a date on which an event takes place is not a proposed meeting time".
- social gatherings (dinner, lunch, party with specific time, personally addressed ≤10) = M1.
- cold pitch with specific time or attached .ics → SILENT (S2) add example.
- default connection-request text is not a note.
ps:
- C5 sign 5 (credential/card/login + threat) applies only together with an inconsistency (auth fail, look-alike, foreign link host, free-mail institution) OR when the request itself is illegitimate by nature (gift cards, wire to a NEW account, reply with password/card number by mail). A genuine "update your card / log in to verify" from consistent sender+auth+own link host is not F1.
- engagement bait with "log in within 24h" is not F1 (no credential harvesting sign) → S3.
- S1 vs S4 conference tickets: S4 for events to attend incl. paid tickets; S1 for goods/services offers. Rule-id only.
- Promotions category = hint (same as is).
- points/coupon expiry bait: lapse of an unearned promotional incentive is not a "loss" (Q5 needs loss of something the user owns/pays for/has booked). (광고)-marked points expiry = S1.
- S2(c): industry/category mentions and unnamed praise are still generic. A claimed prior contact that the context contradicts (first_contact) does not make it specific.
cm:
- C4 group restriction applies to PUSH only; MEETING invite to 15 attendees is still MEETING.
- "New event: X booked with you" via user's booking page → M1 (someone else set a time on the user's calendar). (same as mi)
- resource booking cancelled by venue = M2.
- first-contact "which day works for the interview?" (engagement not yet agreed) → M3 if they ask for the user's times for a specific named meeting; speaking-at-event = Q4.
- A proposed meeting time is never itself a C1 deadline.
cs:
- S3/S4 precedence over S1 when their specific conditions hold: rule id. Simplify: the four S rules are unordered among themselves; cite the most specific. Lane identical.
- win-back with priced offer = S1; without = S3.
qs:
- relationship "replied once": first_contact = user never wrote before this thread... define: `first_contact` = the user had never written to this sender before this thread. userRepliedInThread captures the in-thread reply.
- pay-to-claim awards = S2 (selling a listing/badge), not F1 (no C5 sign).
- platform mail gesturing at people without relaying words ("brands are looking for creators like you") = S3.
- speaking invitation with event date = Q4 (date of an event ≠ proposed meeting time).
