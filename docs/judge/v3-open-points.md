# Before v3 decides real mail for everyone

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
| 2 | A look at v3 on real mail, counts only | Every figure so far, point 3 too, is on synthetic mail. The shadow report (`JUDGE_V3_SHADOW`) compares lanes without showing a mail | Not started; needs someone with production access |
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

- **"Customers to reply to" reads no Chinese deadline** ("下午3点前", "今天下午三点前",
  "明天前"), nor "by midnight" and "by five". Such mail never reaches the list as a
  dated request. Size, from the code: Chinese day and hour rules beside the English
  and Korean files (170 and 147 lines; `due-clock.ts` already reads Chinese hours)
  are one small PR. Recognising that a Chinese mail asks for a reply or a quote is
  the larger half and needs its own set of mails to measure. The two English forms
  are a few lines each.

## Order proposed

1. Merge point 1. (Point 3 is measured with it.)
2. Select v3.7. The playground and the stored facts follow at once.
3. Open `JUDGE_V3_POLICY` to the cohort for a week: count rings, corrections by
   users, mails without an answer.
4. Open it to everyone when no scam rang and corrections did not rise against v2.
