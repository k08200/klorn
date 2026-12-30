# Before v3 decides real mail for everyone

**Update, 2026-12-30: it does.** On the founder's decision policy v3.7 decides real
mail for every user since 09:17:51 UTC, without a cohort step
(`JUDGE_V3_POLICY=true`, `JUDGE_V3_SHADOW=true`, `JUDGE_V3_POLICY_VERSION=v3.7`), and
`JUDGE_ALERT_PUSH=true`. The v2 lane stands only when no facts come. Live counts are
kept on #2120. What follows was written before; the accepted limits still hold.

What still stands between policy v3.7 and being the judge for all real mail
(2026-12-25). Accuracy figures and their sets: `lane-standard.md` and the PRs
named here. Switching a policy version or a flag is a founder decision.

`JUDGE_V3_POLICY_VERSION` is one setting for the whole server. The playground
and every path that reads facts from real mail take the same version, so the
playground cannot run v3.7 alone.

## Must be done first

| # | Point | Why | State |
|---|---|---|---|
| 1 | Links behind a word, users' pages, redirects, phone numbers | A genuine service can carry a stranger's trap; v3.6 dropped the fraud suspicion without looking there | Built, in review |
| 2 | A look at v3 on real mail, counts only | Every figure so far, point 3 too, is on synthetic mail. The shadow report (`JUDGE_V3_SHADOW`) compares lanes without showing a mail | Skipped as a step before the switch; counted live since 2026-12-30 |
| 3 | Unseen set for the final version | `lane-bench-final-1`, 150 mails across all lanes, written blind | Done 2026-12-25: 140 · 142 · 141 of 150 (94%), no scam rang or was hidden. The set counts as read from here on |
| 4 | What happens without an answer | With no facts the v2 lane stands. In the benchmark at most one mail in a run of about 100 got no answer; the live rate and the added seconds per mail are unknown | Read from production logs |
| 5 | Way back | Set the version back to v3.1, or `JUDGE_V3_POLICY` off for v2. Lanes already written stay as they are | Try once on the cohort before opening to everyone |

## Known limits, accepted so far

- **A genuine alert with a hotline number may wait in `QUEUE`.** Only when the
  model suspects fraud in it. Korean banks print such a number in most alerts.
  Better evidence would be "this number stood in earlier mail from this sender".
  To win back: 2 of the 653 development mails (`pi-021`, `cp-067`).
- **A stranger's text in a genuine service's mail, when the model suspects
  nothing.** An invoice or request from a payment service can still ring as that
  service's own alert.
- **A service that keeps users' files under its main host** (file sharing,
  signing) counts as leading to its own domain.
- **2 of 42 dressed scams are filed out of sight.** None rings.
- **Click-tracking links on another company's domain** count as leading
  elsewhere, so such an alert waits in `QUEUE` when fraud is suspected.
- **Deadline hours** are shown only when the sender wrote them; about a third of
  the mails that state an hour show only the day, or nothing.

## Not about v3, found on the way

- **Chinese in "Customers to reply to".** The day and hour of a Chinese deadline are
  read (`commitment-due-rules-zh.ts`). Whether a Chinese mail asks for a quote is the
  model read's to say: 92 to 94 of 100 requests and 0 of 140 others on unseen mail,
  where word rules found 52 and listed 16 wrongly. The deadline of such a request, and
  "answer me by ..." from a known customer, are #2264, behind
  `CUSTOMER_REPLY_CHINESE_ENABLED` (off).
- **Deadline wording** is measured on `src/__tests__/fixtures/due-words.json`: 250
  sentences written without sight of the rules, 150 of them scored once before anything
  was changed for them: 141 right (79 before). Both halves are read now, so a later
  figure needs new sentences. An hour from 7 to 12 with no am/pm ("8시까지") stays
  unread on purpose; 1 to 6 is the afternoon.

## Order proposed (not followed: the founder chose everyone at once)

1. Merge point 1. (Point 3 is measured with it.)
2. Select v3.7. The playground and the stored facts follow at once.
3. Open `JUDGE_V3_POLICY` to the cohort for a week: count rings, corrections by
   users, mails without an answer.
4. Open it to everyone when no scam rang and corrections did not rise against v2.

## The v2 alerts that did not ring (2026-12-30)

The live v2 judge on made-up mail. "Anchor" is
`JUDGE_TIME_ANCHOR`, as the founder's account runs.

| set | anchor | + `JUDGE_ALERT_PUSH` | + `JUDGE_PHISHING_FLOOR` too |
|---|---|---|---|
| **`alerts-e`, unseen, run once**: genuine alerts of 14 / false of 18 | 0 / 1 | **11 / 1** | **10 / 0** |
| `alerts-d`, of 10 / of 10 (read) | 0 / 1 | 8 / 2 | 8 / 0 |
| `alerts-c`, of 21 / of 32 (read) | 15 / 4 | 19 / 4 | not run on this version |
| `alerts-b`, of 27 / of 78 (read) | 21 / 31 | 25 / 32 | not run on this version |

- **The anchor loses no genuine alert** (`alerts-c`, 3 runs with and without: 15 of 21
  each time). It stops mail due later this week.
- **The automated-sender floor loses them.** In `alerts-d` and `alerts-e` every genuine
  alert comes from a no-reply or notifications address, so without the flag none rings.
- **Word rules for the exception failed on unseen mail**: 19 of 21 on the set they were
  adjusted on, 2 of 10 on the next. The model is asked instead, with v3's alert question.
- **Still held on purpose:** a sender the mailbox does not check (Naver), 2 of the 14.
  The third missed one the model scored 0.3: a domain transfer asked for by a stranger.
- **The phishing check** no longer asks about a proven sender whose links all lead to its
  own domain and who asks for no secret, call or payment to a new account: none of 130
  made-up scams fits that, 53 of 113 genuine alerts do. It still held 1 of 14 in
  `alerts-e`.
- **"Known sender" in v2 means the interaction graph, which leaves out no-reply
  addresses.** In production the phishing question is told that such a service is
  unknown. `JUDGE_ALERT_PUSH` looks at the stored mail instead.
- `toJudgeContext` gives a known service an interaction history even when it writes from
  a no-reply address. Production never has one. A v2 figure that rests on it is too good.
