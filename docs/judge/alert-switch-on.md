# Switching on the alert exception

**Update, 2026-12-30:** `JUDGE_ALERT_PUSH=true` for every user since 09:17:51 UTC, together
with policy v3.7, on the founder's decision. v3.7 has its own alert rule, so the exception
now matters only for mail where the v2 lane stands because no facts came. The queries and
limits below describe v2 with a cohort; they do not measure v3.7.
`JUDGE_PHISHING_FLOOR` is off.

`JUDGE_ALERT_PUSH` lets a proven service's alert ring although it comes from a
no-reply address. `JUDGE_PHISHING_FLOOR` stops a mail that looks like phishing
from ringing. Both are off. What they do and how they were measured:
`v3-open-points.md`, "The v2 alerts that did not ring".

Everything below reads numbers only: no address, subject or text leaves the
database. `:user` is the founder's user id.

## What to set

| step | setting | who it reaches |
|---|---|---|
| 1 | `JUDGE_ALERT_PUSH=cohort` | only the users in `ROLLOUT_COHORT_USER_IDS` |
| 2, later and on its own | `JUDGE_PHISHING_FLOOR=true` | **every user**: it has no cohort setting |

- `ROLLOUT_COHORT_USER_IDS` must hold the founder alone. Check it by count: 1.
- `JUDGE_TIME_ANCHOR=cohort` stays as it is. The figures were measured with it on.
- The two are independent. With step 1 alone, a scam that rings today still rings.
  On the made-up sets the exception itself added 0 or 1 false ring per set, and 0 on
  the unseen one.
- `JUDGE_V3_POLICY` stays off. For a user it covers, the v3 policy decides instead.

Only mail that arrives after the change is affected. Nothing is judged again.

## Before step 1

How many of the founder's no-reply senders the exception can apply to at all. The
long pattern, here and below, is the judge's own (`keyword-policy.ts`
`isAutomatedSender`):

```sql
SELECT count(*) AS senders,
       count(*) FILTER (WHERE proven >= 3 AND first_proven <= now() - interval '30 days') AS can_ring
FROM (
  SELECT "fromAddress",
         count(*) FILTER (WHERE "dmarcPass") AS proven,
         min("receivedAt") FILTER (WHERE "dmarcPass") AS first_proven
  FROM "EmailMessage"
  WHERE "userId" = :user
    AND "receivedAt" > now() - interval '180 days'
    AND "fromAddress" ~* 'no[-_]?reply@|donotreply@|notifications?@|@updates\.|@email\.|@notifications\.|(^|[<._+-])(ship(ping|ments?)?|order(s|update|status|confirm)?|deliver(y|ies)|dispatch|tracking|courier|parcel|fulfill?ment)([._+-][^@]*)?@'
    AND NOT labels && ARRAY['SPAM', 'TRASH']
  GROUP BY 1
) s;
```

If `can_ring` is near 0, wait: the DMARC result is stored on arrival only, and
switching on would change nothing. A Naver mailbox always counts 0.

## The first 7 days

Once a day, and once for the 14 days before as the comparison:

```sql
WITH d AS (
  SELECT date_trunc('day', l."judgedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Seoul')::date AS day,
         l."shownTier" AS lane, l.outcome,
         l.sender ~* 'no[-_]?reply@|donotreply@|notifications?@|@updates\.|@email\.|@notifications\.|(^|[<._+-])(ship(ping|ments?)?|order(s|update|status|confirm)?|deliver(y|ies)|dispatch|tracking|courier|parcel|fulfill?ment)([._+-][^@]*)?@' AS machine,
         (l.features->>'urgency')::float >= 0.7
           AND (l.features->>'confidence')::float >= 0.7 AS urgent,
         a."tierReason" = 'Looks like phishing — kept in view, never interrupts' AS phishing
  FROM "DecisionLabel" l
  LEFT JOIN "AttentionItem" a
    ON a."userId" = l."userId" AND a.source = l.source AND a."sourceId" = l."sourceId"
  WHERE l."userId" = :user AND l.source = 'EMAIL' AND l."decidedBy" = 'llm'
    AND l."judgedAt" > now() - interval '21 days'
)
SELECT day,
       count(*) AS judged,
       count(*) FILTER (WHERE lane = 'PUSH') AS rang,
       count(*) FILTER (WHERE lane = 'PUSH' AND machine) AS rang_by_exception,
       count(*) FILTER (WHERE lane = 'QUEUE' AND machine AND urgent AND phishing IS NOT TRUE) AS still_held,
       count(*) FILTER (WHERE phishing) AS held_as_phishing,
       count(*) FILTER (WHERE lane = 'PUSH' AND machine AND outcome LIKE 'OVERRIDE:%') AS exception_moved_away,
       count(*) FILTER (WHERE lane <> 'PUSH' AND outcome = 'OVERRIDE:PUSH') AS moved_to_push
FROM d GROUP BY day ORDER BY day;
```

"Rang" here means the lane. Quiet hours or a muted device can still keep the
phone silent.

| number | expect | what it says |
|---|---|---|
| `rang_by_exception` | 0 to 1 a day (9 such mails were held in two weeks) | the exception works; before the switch it is 0, apart from senders the user pinned |
| `still_held` | falls, not to 0 | parcels, codes, reminders and unproven senders stay held |
| `exception_moved_away` | 0 | the founder disagreed with a ring |
| `moved_to_push` | falls | the founder missed one |
| `held_as_phishing` | 0 until step 2 | after step 2: each one is worth a look by the founder |

Also count the log lines `[JUDGE] alert question failed` and `[JUDGE] phishing
check failed`. A failed alert question leaves the mail in `QUEUE`; a failed
phishing check lets it ring.

The numbers cannot tell a right ring from a wrong one. Only the founder can: ask
once, after 7 days, whether any ring was wrong and whether one was missing.

## When to switch back

Set `JUDGE_ALERT_PUSH=false`. It is read per mail, so new mail follows as soon as
the server has the new value. Mail already in `PUSH` stays there.

- **At once:** a scam rang and it was counted in `rang_by_exception`.
- `rang_by_exception` above 3 on one day, or above 10 in the 7 days.
- `exception_moved_away` 2 or more in the 7 days.
- `[JUDGE] alert question failed` on more than 1 in 5 of the held mails: nothing is
  lost, but the exception is not working; look before going on.

For `JUDGE_PHISHING_FLOOR`: back to `false` when one genuine alert was held.

## After the 7 days

Keep it when no switch-back reason came up and the founder names no wrong ring.
Then decide step 2 on its own. On the last unseen set it took the false rings from
1 to 0 and cost 1 of 14 genuine alerts. Opening `JUDGE_ALERT_PUSH` to everyone
(`true`) is a further decision, with the same counts.
