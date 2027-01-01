# How a mail gets its lane today — audit (2026-12-24)

What the code does, with `file:line`, for both pipelines and everything around
them that can set or change a lane. Paths are relative to `packages/api/src/`
unless they start with another top-level directory. Line numbers are from
`main` at `2954925`.

The standard this is compared against is `lane-standard.md`. Section 7 lists
every place where the code's rule and a written definition disagree.

## 1. The path of one mail

1. **Ingest** (`judge/email-firewall.ts:387-404`): a new mail is judged once,
   fire-and-forget, by `judgeAndMirrorEmail`. A mail already stored is only
   re-synced, never re-judged here (`:259-260`).
2. **Context** (`judge/email-firewall.ts:702-723`): `buildJudgeContext` loads
   the user's pin, sender prior, correction examples, sender facts, learned
   rules and priorities (§4). Any failure returns the empty context
   (`judge/judge-context.ts:719-730`).
3. **v2 judge** (`judge/poc-judge.ts:1014-1085`), always run:
   deterministic shortcuts → LLM scores four features → a fixed rule maps the
   features to a lane → floors. §2.
4. **v3 policy** (`judge/email-firewall.ts:736-737, 797-826`), only for users
   under `JUDGE_V3_POLICY` + `JUDGE_V3_SHADOW`: an LLM extracts facts, a
   deterministic policy maps facts to a lane and may replace the v2 lane.
   §3. If the v3 plan throws, the v2 lane is written (`:817-825`).
5. **Write** (`judge/attention-mirror.ts:980-982, 1013-1047`): `tier`,
   `tierReason`, `autoEligible` are stored on the `AttentionItem`.
6. **Side effects of the lane** (not part of the classification):
   notification for PUSH and MEETING (`judge/email-firewall.ts:764, 867-886`),
   mark-as-read for SILENT + clear marketing (`:422-436`), lane label mirrored
   to Gmail (`:770-780`), agent run for PUSH/QUEUE
   (`agentcore/email-action-trigger.ts:25,47`).

Production flag state readable from the repo (`render.yaml`):
`JUDGE_MODEL=claude-haiku-5-5` (`:81-82`), `JUDGE_INCLUDE_BODY=true`
(`:114-115`). `TIER_V2_ENABLED` defaults ON (`ops/feature-flags.ts:207-209`).
`JUDGE_V3_POLICY`, `JUDGE_V3_SHADOW`, `V3_FACTS_ALL_MAIL`,
`JUDGE_TIME_ANCHOR`, `CI_NOISE_SILENT_FLOOR` default OFF;
`LEARNED_RULES_IN_JUDGE`, `SENDER_TRAITS_IN_JUDGE` and
`CONTACT_ENGAGEMENT_IN_JUDGE` default ON since 2027-01 (founder's decision). None is
set in `render.yaml`; the Render dashboard may differ and cannot be read
from here. So: **production behaviour = v2 with the 5-lane rule and the body
in the prompt; v3 decides only for the rollout cohort.**

## 2. Pipeline v2 — four scores, one rule

### 2.1 Shortcuts before the LLM (`judge/poc-judge.ts:940-997`)

First match returns; the LLM is not called.

| Rank | Shortcut | Condition | Lane | Where |
|---|---|---|---|---|
| 0 | Pin | the user pinned this sender (`PIN_TIER` rule; exact address beats exact domain) | the pinned lane | `:952-959`, `judge/judge-context.ts:621-644`, `mail/pin-match.ts:26-66` |
| 1 | Marketing fast-path | Gmail `CATEGORY_PROMOTIONS` label, **or** the subject matches `unsubscribe`, `view (this email) in (your) browser`, `[광고]`, `[알림]`, `(광고)`, `수신거부`, `무료 체험`, `할인 쿠폰` | `SILENT` | `:961-969`, `judge/keyword-policy.ts:26-45` |
| 2 | Sender prior | ≥2 manual moves of this sender's mail, all to the same lane, each ≤60 days old, among the sender's 10 newest mails; only a prior of `PUSH` or `QUEUE` may short-circuit; a `QUEUE` prior is skipped when the mail contains an urgency word | the prior's lane | `:971-979`, `:818-822`, `judge/judge-context.ts:236-245`, `learning/sender-policy.ts:146-170` |
| 3 | Learned rule (`LEARNED_RULES_IN_JUDGE`, ON) | an applied rule matches the sender domain or a subject keyword; a non-PUSH rule is skipped on urgency words and for people the user writes with. It starts by itself and stops at the first objection (`learning/learned-rule-policy.ts`) | the rule's lane | `:986-994`, `learning/learned-rules.ts:109-133` |

### 2.2 The LLM stage (`judge/poc-judge.ts:452-477, 565-709`)

The model sees `from`, `subject`, Gmail labels, a 400-character snippet and
(in production) 1,500 characters of body, each wrapped as untrusted. It
returns four numbers in [0,1] and a short reason:

- `confidence` — its own certainty about the other three;
- `senderTrust` — 1.0 known important human, 0.5 professional but
  unfamiliar, 0.3 automated notice the user signed up for, 0.0 anonymous bulk
  marketing (`:467`);
- `reversibility` — how easy an automatic handling would be to undo;
- `urgency` — date-blind rubric: "1.0 = today / time-bound; 0.5 = this week;
  0.0 = informational" (`:438-439`). With `JUDGE_TIME_ANCHOR` (OFF) the prompt
  carries received time and now, and urgency is in absolute hours: due within
  24h → 0.8–1.0, 24h–7d → 0.4–0.6 (`:444-450`).

The prompt may also carry: up to 5 of the user's past manual corrections as
few-shot examples (`:193-209`), observed sender history (`:219-299`), sender
traits (`:307-325`), the user's own priorities text. One retry on a provider
error (`:530`); on a second failure the keyword fallback decides (§2.5).
Optional escalation to a stronger model when confidence < 0.5
(`judge/judge-dial.ts:27-56`; `JUDGE_ESCALATION_MODEL` unset = off).

### 2.3 Scores → lane (`judge/tier-policy.ts:191-277`, thresholds `:48-57`)

Before the rule, one deterministic cap: a routine account confirmation (new
sign-in, password changed, 2FA, device added… and no "verify / unusual /
suspicious / if you didn't" wording in subject, snippet or the first 1,000
body characters) has its urgency capped at 0.3
(`judge/poc-judge.ts:837-855`, vocabularies `judge/keyword-policy.ts:64-68`).

First match wins:

| # | Branch | Condition | Lane |
|---|---|---|---|
| 1 | scheduling | `detectSchedulingIntent` is true (deterministic, §2.4) | `MEETING` |
| 2 | low confidence | `confidence < 0.5` | `QUEUE` |
| 3 | urgent | `urgency ≥ 0.7` and `confidence ≥ 0.7` | `PUSH` |
| 4 | promotional | `senderTrust < 0.2` and `urgency < 0.2` and `reversibility > 0.9` | `SILENT` |
| 5 | transactional | `detectTransactionalNotice` is true (§2.4) and `urgency < 0.5` | `INFO` |
| 6 | default | otherwise | `QUEUE` |

The thresholds can be changed at runtime by an approved ontology proposal
(`learning/ontology-overrides.ts:30-61, 90-111`); with none applied,
production equals the constants.

### 2.4 The two deterministic detectors

**Scheduling** (`judge/keyword-policy.ts:344-358`) — true when any holds:
- the subject looks like a calendar system's invite, `(Updated |New )Invitation: … @` (`:313-314, 322-324`);
- subject + snippet contain `reschedul` or `일정 (조율|변경|조정|협의)` (`:300`);
- subject + snippet contain `invit` **and** the mail is not bulk: no
  List-Unsubscribe, not Gmail Social/Promotions, not an automated or
  `notify@` / `invitation(s)@` sender (`:302, 331-341`);
- subject + snippet contain a meeting noun (`meeting|미팅|회의`) **and** a
  coordination word (`schedul|confirm|calendar|availab|what time|works for|시간|잡아|잡을|조율|가능`) (`:303-307`);
- the first 4,000 body characters contain a Google Meet, Zoom or Teams join
  link (`:309, 357`).

No Chinese vocabulary. No notion of "the proposed time is within 24 hours".

**Transactional** (`judge/keyword-policy.ts:365-371`) — true when there is no
List-Unsubscribe header and the sender address is automated: `no-reply@`,
`noreply@`, `donotreply@`, `notification(s)@`, `@updates.`, `@email.`,
`@notifications.` (`:76-77`) or a logistics role local part such as `order@`,
`shipping@`, `tracking@`, `delivery@` (`:109-110`).
`receipts@`, `billing@`, `alert@`, `security@`, `calendar-notification@`,
`info@` and every Korean or Chinese service address that does not use those
English role words are **not** matched.

### 2.5 Floors after the rule (`judge/poc-judge.ts:870-932`)

Applied to the scored paths only (LLM and keyword fallback), not to shortcuts.

| Floor | Condition | Effect | Where |
|---|---|---|---|
| CI noise (`CI_NOISE_SILENT_FLOOR`, OFF) | a CI/monitoring sender or wording with `test|preview|staging|sandbox`, or a monitoring pulse (`is back up`, `recovered`, weekly report…); never when account/security wording is present | `SILENT` when ON; a log line when OFF | `:890-903`, `judge/ci-noise.ts:45-103` |
| Automated sender never interrupts | scored `PUSH` and `isAutomatedSender(from)` | `QUEUE` | `:870-877`, `judge/keyword-policy.ts:136-146` |
| Spam | Gmail `SPAM` label and scored `PUSH` or `MEETING` | `QUEUE` | `:922-932` |

### 2.6 Keyword fallback when the LLM is down (`judge/poc-judge.ts:1103-1116`, `judge/keyword-policy.ts:247-289`)

Features are set from regexes: marketing words → trust 0.05 / urgency 0.1 /
reversibility 0.95; urgency words (`urgent|asap|긴급|중요|action required|today|tomorrow|deadline|due|오늘|내일|마감|시급|회신 필요…`, `:56-57`) → urgency
0.85; investor-looking sender → trust 0.85; confidence 0.7 only when a
sender pattern matched, else 0.55 (`:162-167`). Consequence: an urgent mail
from an ordinary person has confidence 0.55 < 0.7 and can never be `PUSH`
in the fallback. Then the same rule and floors as above.

## 3. Pipeline v3 — facts, then policy

### 3.1 Who gets it

`JUDGE_V3_POLICY` truthy **and** the user is covered by `JUDGE_V3_SHADOW`
(off / cohort / on) (`judge/v3/flags.ts:19-30`). Version: `v3.1` unless
`JUDGE_V3_POLICY_VERSION` names another (`judge/v3/flags.ts:40-52`,
`judge/v3/policy.ts:41`). `JUDGE_V3_SHADOW` alone and `V3_FACTS_ALL_MAIL`
only extract facts; they never change a lane
(`judge/email-firewall.ts:633-645`, `judge/v3/shadow.ts:7-9`).

### 3.2 What still comes from v2

If the v2 lane came from a shortcut (pin, marketing fast-path, sender prior,
learned rule), v3 keeps it and makes no facts call
(`judge/v3/live-decision.ts:101-106, 201-222`). If facts are missing
(timeout 20 s, budget, error, unparseable), the v2 lane stands
(`:144-157`, `judge/v3/live-facts.ts:11-17`), except that a v2
keyword-fallback lane is recomputed from keyword facts (`:225-231`,
`judge/v3/keyword-facts.ts:34-83`).

### 3.3 Deterministic pre-facts (`judge/v3/pre-facts.ts:123-208`)

Computed from headers before the model; a "certain" pre-fact overwrites the
model's value (`judge/v3/facts-merge.ts:83-96`).

| Fact | Fixed when |
|---|---|
| `addressedTo = bulk` | List-Unsubscribe, List-Id, `Precedence: bulk|list|junk`, or Gmail Promotions/Social (`:134-137, 156-159`) |
| `addressedTo = group` | Gmail Forums; or the user is on To with more than 5 others, or on Cc with more than 10 others (`:160-163`) |
| `addressedTo = me_direct / me_cc` | the user is on To with ≤5 others / on Cc with ≤10 others (`:162-163`) |
| `kind = promotion` | Gmail Promotions or `isClearMarketing` (the v2 subject markers) (`:169`) |
| `kind = notification` | Gmail Social (`:170`) |
| `kind = meeting`, `event.hasInvite = true` | a calendar file is attached and the mail is not bulk (`:171, 200-202`) |
| `threadTurn = none` | bulk mail or a no-reply sender (`:180`) |
| `threadTurn = theirs` | the user already replied after this mail (`:181`) |

Signals passed to the policy without fixing a fact: `automatedSender`,
`spam`, `senderAuthenticated` (DMARC) (`:49-72`).

### 3.4 Model facts (`judge/v3/facts-prompt.ts:46-71`, `judge/v3/facts-schema.ts:17-73`)

The model sees up to 6,000 body characters and returns: `asks[]` (kind
reply/decide/pay/attend/review/provide, object, absolute `due`, verbatim
`evidence`), `addressedTo`, `threadTurn`, `event`, `transaction` (kind +
`actionRequired`), `risk[]` (payment_failed, security_alert, account_change,
phishing_suspect), `kind` (personal, work_thread, notification, newsletter,
promotion, receipt, meeting), `ambiguous`. Relative dates are resolved by
rules in the prompt (`:64-71`; the standard's convention C1 adopts them). An
ask whose evidence quote is not found in the mail is dropped; a due date the
quote does not state is nulled; dues outside −60/+400 days are dropped
(`judge/v3/facts-merge.ts:12-63`).

### 3.5 Facts → lane, v3.1 (`judge/v3/policy.ts:215-516`)

| Order | Rule | Condition | Lane | Where |
|---|---|---|---|---|
| 0 | precedence | manual override, then pin | that lane | `:238-252` |
| 1 | push: risk | addressed to me (direct or cc), no phishing suspicion, risk is `payment_failed` or `security_alert`, and the sender is **trusted**: VIP, or DMARC pass + ≥3 earlier mails over ≥30 days, and never when DMARC failed | `PUSH` | `:371-391`, `:287-305` |
| 2 | push: ask due soon | addressed to me, no phishing suspicion, the sender is not automated, the kind is not newsletter/promotion/receipt (a notification may, unless DMARC failed), and an ask is due within [−24h, +24h] of the decision time | `PUSH` | `:392-411`, `:98-106` |
| 3 | meeting | `event` present and not bulk | `MEETING` | `:261-266` |
| 4 | queue | a payment/security risk that did not interrupt; or any ask; or `threadTurn = mine_to_reply`; or a transaction with `actionRequired`; or kind personal / work_thread | `QUEUE` | `:426-460` |
| 5 | info | any other transaction; kind notification or receipt; kind newsletter; other bulk mail that is not a promotion | `INFO` | `:462-479` |
| 6 | silent | kind promotion | `SILENT` | `:481-487` |
| 7 | default | otherwise | `QUEUE` | `:272` |

Floors (`:489-516`): `ambiguous` never `INFO`/`SILENT` → `QUEUE`;
`phishing_suspect` never `PUSH`/`MEETING` → `QUEUE`; Gmail spam never
`PUSH`/`MEETING` → `QUEUE`. v3.2 (opt-in) adds: from a first-contact sender,
a `PUSH` or `MEETING` carrying a pay ask or an event → `QUEUE` (`:333-364`).

### 3.6 The interrupt budget — after the lane (`judge/v3/interrupt-budget.ts`, `judge/v3/push-budget-gate.ts`)

Not a classification rule, but it rewrites the stored lane: 5 PUSH per local
day by default, user-settable 1–50 (`interrupt-budget.ts:14, 23-32, 61-80`);
40% of slots reserved for trusted senders (`:98-108`); pins are unbudgeted
(`push-budget-gate.ts:73-82`). A PUSH that gets no slot is **stored as
`QUEUE`** with `heldAt` and the reason `email.heldByInterruptBudget`
(`judge/v3/live-judge.ts:184-197`); if it carries an event it is stored as
`MEETING` instead and notifies (`:189-191`).

The benchmark measures the lane **before** the budget: the budget answers
"how many interrupts today", not "what is this mail".

## 4. Overrides and learning

| Mechanism | What it does | Where |
|---|---|---|
| Manual move | Sets the lane, `isManualOverride = true`, records `OVERRIDE:<lane>`. Preserved against any later re-judge (guarded write), but the first-ingest upsert resets it (§7 item 14). | `judge/attention-override.ts:55-78, 142-170`; `judge/attention-mirror.ts:1013-1047` |
| Pin | `PIN_TIER` rule per address or domain; rank 0 in v2, precedence in v3. A sender block and the screener's BLOCK are pins to `SILENT`. | `judge/judge-context.ts:621-644`; `mail/sender-blocks.ts:336-337`; `judge/screener.ts:141-157` |
| Sender prior | From the user's own manual moves only; short-circuits to `PUSH` or `QUEUE` only. | `learning/sender-policy.ts:146-170` |
| Correction few-shots | Up to 5 past manual moves in the v2 prompt, ranked same sender, same domain, recency (or embedding similarity). | `judge/judge-context.ts:115-138, 183-229` |
| Learned rules (ON) | Applied rules on sender domain or subject keyword. | `learning/learned-rules.ts:109-133` |
| Threshold overrides | Approved proposals may move the v2 thresholds. | `learning/ontology-overrides.ts:30-111` |
| Gmail label drag (OFF) | Dragging a `Klorn/*` label in Gmail becomes a manual move. | `judge/label-correction.ts:43-71` |
| Agent set-tier | A connected agent may set one of the five lanes; refused on a manual override. | `judge/agent-tier.ts:19-41`; `mcp/set-tier.ts:158-180` |
| Re-judge sweeps | Re-run the judge on open items; skip human- and agent-set items; never push. They do not pass `hasListUnsubscribe` (§7 item 12). | `judge/rejudge-open-items.ts:80-173`; `judge/fallback-rejudge.ts:91-208` |
| Ageing (flag) | Resolves `SILENT` after 14 days and `QUEUE` after 30; does not change lanes. | `judge/attention-aging.ts:45-46, 179-210` |
| Legacy values | `normalizeTier`: `CALL` → `PUSH`, unknown → `QUEUE`; `toLiveTier` also folds `AUTO` → `QUEUE`. | `judge/tiers.ts:36-51` |

Not handled anywhere as a lane rule: mail the user sent to themselves, and
"a reply in a thread the user started" (it exists only as a relationship
count, `judge/v3/relationship.ts:205-206`, and as the pre-fact
`threadTurn = theirs`).

## 5. Non-mail items share the lane column

`AttentionItem.tier` also holds tasks, calendar events, commitments and
pending actions, with their own mapping (`judge/attention-mirror.ts:130-211`):
for example an overdue confirmed commitment is `PUSH`, a low-confidence
commitment is `SILENT`, and a `SAFE_AUTO` pending action is written as
`AUTO` (`:131-132`). These are outside the mail standard, but they mean the
word `SILENT` in the product covers more than "bulk marketing".

## 6. The same hard classes, three answers

What each pipeline does by construction (read from the code, to be confirmed
by the baseline run), against the standard.

| Class | Standard | v2 (production) | v3.1 |
|---|---|---|---|
| Editorial newsletter | `INFO` (I5) | `SILENT` when Gmail files it under Promotions or the subject says "unsubscribe"; else the LLM's `senderTrust 0.0 = promo list` usually gives `SILENT` | `INFO` (narrowSilent) unless the fast-path fired first |
| Promotion without Gmail label or marker | `SILENT` (S1) | LLM-dependent | `SILENT` when the model says kind promotion |
| Cold sales pitch | `SILENT` (S2) | `QUEUE`: the prompt scores "professional but unfamiliar" 0.5, far from the `< 0.2` SILENT bar | `QUEUE`: a person with a reply ask |
| Engagement bait | `SILENT` (S3) | Social label is not a shortcut; no-reply sender → `INFO` via the transactional branch | `INFO` (Social → kind notification) |
| Ad / sponsorship / quote inquiry from a stranger | `QUEUE` (Q4) | `QUEUE` | `QUEUE` |
| Verification code | `INFO` (I2) | `INFO` only if the sender matches the English role regex, else `QUEUE` or `PUSH` ("expires in 3 minutes") | `INFO` (transaction code) |
| Receipt from `receipts@`, `billing@`, Korean or Chinese services | `INFO` (I1) | `QUEUE` (the transactional detector does not match) | `INFO` |
| Unpaid invoice | `QUEUE` (Q5) | `INFO` when the sender is `noreply@` and urgency < 0.5 | `QUEUE` when the model sets `actionRequired` |
| Routine sign-in notice | `INFO` (I3) | `INFO` from a matched sender (urgency capped), else `QUEUE` | `INFO` (risk `account_change` is not a PUSH risk) |
| Blocked / suspicious sign-in, known service | `PUSH` (P3) | never `PUSH` when the sender is `no-reply@`/`noreply@`/`notifications@` (automated floor) | `PUSH` only with a VIP label or DMARC pass + ≥3 mails over 30 days |
| Same alert, unknown sender | `QUEUE` (Q6) | `PUSH` if the address is not in the automated regex (e.g. `alert@`) | `QUEUE` |
| Phishing | `QUEUE` (F1) | no phishing notion: `PUSH` when it sounds urgent | `QUEUE` when the model flags `phishing_suspect` |
| Ask due within 24h | `PUSH` (P1) | date-blind: "due Friday" is pushed too (measured 9/9, `eval/README.md` entry 4) | `PUSH` from the extracted due date |
| Person-relayed ask due within 24h (form, ticket) | `PUSH` (P1) | `QUEUE` (automated floor) | `QUEUE` (automated sender cannot interrupt through an ask) |
| "Call today at 5?" | `PUSH` (P1) | `MEETING` when the detector fires (scheduling outranks urgency) | `PUSH` (pushBeforeMeeting) if the model sets a due |
| Calendar "Accepted:" | `INFO` (I6) | LLM-dependent; `MEETING` if "invit" appears | `MEETING` if the model reports an event |
| Booking the user made, confirmed | `INFO` (I6) | `MEETING` when "confirm" + "meeting" words appear | `MEETING` if the model reports an event |
| Bulk webinar invitation | `SILENT` (S4) | `SILENT` via fast-path or `invit` suppressed for bulk → LLM | `INFO` or `SILENT` depending on kind; never `MEETING` for bulk |
| Chinese scheduling mail | `MEETING` | detector has no Chinese → LLM scores → `QUEUE` | `MEETING` if the model reports an event |
| Failed production deploy | `QUEUE` (Q5) | `INFO` when urgency < 0.5 from `noreply@`; else `QUEUE` (floor) | `INFO` unless the model adds an ask |
| Failed preview deploy | `INFO` (I4) | same as above | `INFO` |
| Person's FYI, no ask | `QUEUE` (Q2) | `QUEUE` | `QUEUE` |
| Out-of-office auto-reply | `INFO` (I7) | `QUEUE` (a person's address, not "automated") | model-dependent (personal → `QUEUE`) |
| Group mail with a deadline today | `QUEUE` (C4) | `PUSH` (recipients are not read) | `QUEUE` (addressedTo group) |
| First-contact stranger "pay today" | `QUEUE` (P1 exception) | `PUSH` | `PUSH` under v3.1; `QUEUE` only under opt-in v3.2 |

## 7. Disagreements

### 7.1 Between the two pipelines, or between code and the standard

1. **Newsletters.** v2 silences them (fast-path markers `unsubscribe`,
   `수신거부`, `[알림]`, Promotions label — `judge/keyword-policy.ts:26-45`;
   prompt "0.0 = anonymous bulk marketing / promo list" —
   `judge/poc-judge.ts:467`). v3.1 files them in `INFO` and calls "SILENT is
   clear marketing only" the locked rule (`judge/v3/policy.ts:58-59`). The
   committed eval set labels newsletters `SILENT` (eval-009, -010, -012). The
   standard follows v3.1.
2. **`[알림]` is a silence marker.** `[알림]` means "notice" and is used by
   banks, couriers and schools for ordinary notifications, yet any subject
   containing it is `SILENT` and marked read
   (`judge/keyword-policy.ts:26-27`). `수신거부` and `unsubscribe` in a
   *subject* are rare; `무료 체험` / `할인 쿠폰` also match a customer writing
   about a coupon problem.
3. **The transactional detector is an English address list.**
   `detectTransactionalNotice` decides `INFO` from the sender's local part
   only (`judge/keyword-policy.ts:76-77, 109-110, 365-371`). A receipt from
   `receipts@`, `billing@`, `info@`, or most Korean/Chinese services is not
   `INFO`; an unpaid invoice or a failed production deploy from `noreply@` is.
   Content is never read for this branch.
4. **Scheduling outranks urgency in v2, the reverse in v3.1.**
   `judge/tier-policy.ts:216-225` vs `judge/v3/policy.ts:259-267`
   (`pushBeforeMeeting`). The standard follows v3.1.
5. **The 24-hour rule is not in production.** The founder's rule (PUSH only
   for mail due within 24h, `eval/README.md` "Labels reconciled" entry 4) is
   implemented by the v3 policy and by `JUDGE_TIME_ANCHOR`, both OFF. The
   production prompt is date-blind (`judge/poc-judge.ts:438-439`).
6. **Automated senders and PUSH.** v2: a machine sender never interrupts,
   whatever it says (`judge/poc-judge.ts:870-877`), but the "machine" test is
   the same English address list, so `alert@bank` may push and
   `no-reply@bank` may not. v3: a machine sender may interrupt through a risk
   when trusted (`judge/v3/policy.ts:385-391`). The standard: only for
   security/payment risk from a known service (P3).
7. **Phishing exists only in v3.** v2 has no notion of it; an urgent
   credential request scores high urgency and is pushed.
8. **Recipients are read only by v3.** v2 never sees To/Cc, so group mail
   with a deadline is pushed.
9. **CI noise.** `detectCiNoise` would file non-production CI mail in
   `SILENT` (`judge/ci-noise.ts`, flag OFF); the README adjudication files
   it in `INFO`; the ontology says SILENT is bulk marketing. The standard:
   `INFO` (I4).
10. **The bench's v3 policy is not the live one.** `eval-v3/policy.ts` is the
    P1-era literal reading of the design doc (bulk and newsletters →
    `SILENT`, risk interrupts without trust, no automated-sender veto);
    production uses `judge/v3/policy.ts`. The P1 tables in `eval/README.md`
    therefore do not describe today's v3. The benchmark added here runs the
    production extractor and `laneFromFactsV3`.
11. **v2's prompt still teaches four lanes.** The corrections block tells the
    model "PUSH = interrupt now, QUEUE = review later, SILENT = clear
    marketing, AUTO = safe to auto-handle" (`judge/poc-judge.ts:207`) — no
    MEETING, no INFO, and the retired AUTO.

### 7.2 Between code and written definitions

12. **Re-judge sees a different mail.** Ingest and backfill pass
    `hasListUnsubscribe` (`judge/email-firewall.ts:714`, `:580`);
    `judge/rejudge-open-items.ts:138-145` and
    `judge/fallback-rejudge.ts:157-165` do not, so the scheduling and
    transactional detectors can answer differently on re-judge.
13. **"QUEUE never pushes."** `prisma/schema.prisma:2364`,
    `docs/product-vocabulary.md:86` and the board copy say so; the urgent
    sweep rings keyword-fallback `QUEUE` mail
    (`notify/open-push-mail.ts:175-183, 210`).
14. **"A human always wins" holds only on re-judge.** The ingest/backfill
    upsert resets `isManualOverride` and overwrites the lane
    (`judge/attention-mirror.ts:1026-1047`); only the `rejudge` write is
    guarded (`:1013-1024`).
15. **"MEETING notifies like PUSH"** (`docs/product-vocabulary.md:85`) —
    under v3, PUSH is budgeted and can be stored as `QUEUE`; MEETING never
    is, and a held PUSH with an event is rewritten to `MEETING` so it can
    ring (`judge/v3/live-judge.ts:189-197`).
16. **A stored PUSH that does not ring**: v3 plan failure
    (`judge/email-firewall.ts:823`), a failed push gate
    (`judge/v3/live-judge.ts:164-173`), mail older than 6 hours
    (`judge/firewall-push.ts:96`).
17. **QUEUE is defined four ways**: "Worth reading today"
    (`docs/product-vocabulary.md:86`, `website/index.html:160`), "Worth a
    reply, not right now" (`packages/web/src/lib/locales/en.ts:3604`), "No
    reply needed" (`en.ts:457`), "reply likely"
    (`docs/design/tier-ontology-v2.md:54`). It is also where budget-held
    PUSH mail and unknown values land.
18. **SILENT is defined three ways**: "Recorded, never rendered"
    (`docs/product-vocabulary.md:88`), "listed here so you can check its
    work" (`en.ts:2192`), "Promotions and noise" (`en.ts:3606`). In code it
    also holds blocked senders, CI noise (flag), low-confidence commitments
    and suppressed tasks (`judge/attention-mirror.ts:191, 225`).
19. **INFO is "no reply ever expected"** in every definition, while v2 puts
    unpaid invoices and failed production deploys there by sender address
    (item 3).
20. **AUTO is not fully retired.** `normalizeTier` does not fold it
    (`judge/tiers.ts:36-40`; only `toLiveTier` does); it is still written
    for `SAFE_AUTO` pending actions (`judge/attention-mirror.ts:131-132`),
    accepted by the legacy override route (`routes/firewall.ts:114`) and the
    pin route (`routes/email.ts:2161`), and named in the v2 prompt (item 11).
    CLAUDE.md says `normalizeTier` folds it.
21. **Ageing.** `docs/design/tier-ontology-v2.md:53,55` says MEETING ages at
    event time and INFO at 14 days; the code ages only SILENT and QUEUE
    (`judge/attention-aging.ts:179-210`).
22. **Stale comments.** `judge/judge-context.ts:11-13` describes a prior
    built from model classifications (it is built from manual moves only);
    `judge/label-correction.ts:6-7` says two corrections make a sender
    deterministic (true only for PUSH and QUEUE);
    `docs/design/tier-ontology-v2.md:15` cites a line that moved.

## 8. Recommendations for code this session does not own

- `mail/auto-tidy.ts` (owned by another session) moves promotions to Trash
  in shadow. By the standard, only S1 mail is a safe candidate; newsletters
  (I5) and anything silenced through the `[알림]` / `unsubscribe` subject
  markers are not. Recommendation: gate auto-tidy on S1 evidence (the legal
  `(광고)` marker or the provider's Promotions category), not on the lane
  alone, until SILENT precision on the benchmark is known.
- `mail/customer-reply-deadline.ts` and `today-customer-replies.ts`: the
  standard makes a customer quote request `QUEUE` unless the customer states
  a deadline within 24h (then `PUSH`). A product-side reply deadline (for
  example "answer customers within 4 business hours") is a separate overlay
  on `QUEUE` items and should stay there; it should not turn the lane into
  `PUSH`.
