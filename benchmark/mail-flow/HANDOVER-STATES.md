# The four states: hand-over to the session that shows them

`mine` (내 일), `waiting` (기다림), `see` (보기만), `done` (끝). For somebody who builds them into the
product. The standard is `situations.mjs`; the results are in `README.md`.

## Read this first: the score does not hold for the product yet

The 81 and 83 of 86 were measured with things the product does not have. For every mail the model was given

- **the open matters, ready-made** (80 of 86 mails had a list), each with an id, a state and one line. The model
  only chose one. Nothing here has ever built such a list from real mail;
- **a summary of the earlier mail**, written by hand, with the dates and amounts that count (all 86);
- who the owner is and what they decide (all 86), and what they have handed to the AI (all 86).

The same gap was found in the replies to support desks; they were tested again without it (sets 32, 33).
**The states have not been.** Mails and right answers were written by an AI, and one run or two of one
set is little. A test with exactly what the product can give is due before anybody relies on the state. It costs
money, so the founder has to agree to the sum first.

**The next set** is written (`states-1a.json`, `states-1b.json`: 9 mailboxes, 124 mails, 136 moments to judge): `STATES-FORMAT.md`, whole mailboxes over time, about 120 mails, with only what the
product can give. It is judged with the product's own code and prompt, so it waits until those stand. Expected price: one
call for each incoming mail, about 90 calls of 6,000 to 8,000 tokens, $0.08 to $0.11 a run (120 to 165 won); two runs or
two sets for a result that counts, so about 330 won at most. No run before the founder has agreed to the sum.

**Free times, for the record.** Set 34: 12 offers sent, 12 right, 0 of 20 that must stay: passed. Set 35: 6 sent, 3 right,
0 of 20: not passed, since the model did sums wrongly; code does them now. Set 36: 15 sent, 13 right, 1 of 20 that must
stay: not passed (a condition of the owner's own was overlooked). Set 37: 13 sent, 12 right, 0 of 20:
passed. Set 38: 13 sent, 13 right, 0 of 20: passed. **The pass mark is met**; the rules are those of e4a9bf465.

## Seven questions, answered

Looked up in the founder's own messages to this session. **Decided** is what the founder said; **proposed** is mine.

1. **What a person sees.** Decided (12-30): not kinds of mail but the state of a *matter*, four of them, and a
   yes/no path to get there that begins with who wrote the mail. Three groups were refused. A "hidden" group
   was questioned, because clearing up already does that job. **Nothing was said or drawn here about a
   screen, or about the states as Mail's main filter.** Proposed: one state for each matter, four filters, a
   mail shows the state of its matter.
2. **Situations changed by the founder:** 18 and 26 (personal data: the owner sends), 23 and 84 (last confirmations:
   the owner sends), 28 (warm thanks sent alone, then "완료되었습니다"), 33 (a sales mail with only the name
   changed), 35 (three times the usual bill, already paid, is the owner's), 38 and 70 (a coupon on a receipt is
   remembered), 51 (copy button, bin after ten minutes), 72 (advertisements are kept 30 days, then deleted).
   A meeting on Home that a later mail moved is shown as a difference. None was rejected. **The other ones were
   never confirmed one by one.**
3. **When the model is unsure.** Not decided. Fixed in code: a verified mail is never hidden on a guess. Proposed: never
   `done`; `mine`, with the sentence that is in doubt; the same when there is no reading or two readings differ.
4. **What moves by itself.** Written down, not built: the owner replied -> `waiting`; the other side answered ->
   judged again; an answer beside the question -> stays `waiting`; the day they named, a deadline less one day, or
   three working days have passed -> `mine`. To `done` without the person: only on a fact in a verified mail
   (delivered, paid, cancelled, refused, code expired) and after the AI's thanks for a solved case (decided).
   Proposed: never because time has passed or the talk went quiet, always visible, always to be taken back.
5. **Replacing the lanes inside.** Not measured, so no. The phone does not follow from the state: `ring` is an answer
   of its own (a code is `done` and rings; most of `mine` does not). Appointments need their own date and place.
   Proposed: show the states, keep `tier` for alerts and the calendar until both have been compared on the same mail.
6. **English and Chinese words.** Not decided. The Korean words were my wording on the page, the founder has used the page with
   them. Proposed: "For you / Waiting / To read / Done" and "需要我处理 / 等待中 / 仅供查看 / 已完成".
7. **What would go wrong from the branch alone:** taking `send` in the table as leave to send; trusting 81 of 86;
   giving a state to each mail, so that four parcel mails become four things to do; `waiting` although no reply went out;
   asking the model how often the owner has asked; using `flow.mjs` where the table is newer; reading only received mail.

8. **No answer to the owner's own mail after three working days.** Decided: when they are told (urgent one day, a
   deadline one day before, else three working days). The state is not decided. Proposed: it comes back as `mine`, with
   the reason ("no answer since Tuesday: ask again?"), because now the owner has something to choose; when they ask
   again it is `waiting` again, and "leave it" puts it off. Where the AI asks a support desk again by itself it stays
   `waiting`; after two repeats without an answer it is `mine` (decided).
9. **Not read by the AI yet.** Not decided. Proposed: shown apart as "not sorted yet", never as `see`: `see` says that
   there is nothing to do, and nobody knows that yet. If a reading fails for good: `mine`, as in 3.
10. **83 and 84 count.** 84 is `mine` until the owner has sent the reply, then `done` for this mail; the appointment itself
   stands in the calendar. 83 is `mine` as long as the AI may not offer times (not passed, not in the product), and
   `waiting` once times have really been sent, by whoever.

## What gave 81 and 83 of 86

- Commit `329c57a95`, set 4 (`cases-4a.json`, `cases-4b.json`), `claude-haiku-5-5`, temperature 0, two runs.
- One call per mail: `SYSTEM` and `userPrompt` in `packages/api/scripts/mail-flow-prompts.ts` (at that commit
  they stood in `mail-flow-detail-bench.ts`). `SYSTEM` is `GENERAL` and all rows of `situations.mjs`, about
  13,500 characters today; a mail adds about 900.
- The answer: `{ why, situation, matter, state, send, ring }`, then `settle()` in `score-detail.mjs`.
- To run it: `npx tsx scripts/mail-flow-detail-bench.ts --set=4 --run --runs=1 --cap-usd=0.1`. Without `--run`
  it is free and shows the price.
- The table has changed since: 18, 23, 26, 28, 40 and the new 83, 84. The state of 18 and 23 went from `waiting`
  to `mine`, 26 lost its exception. **The table of today has never been run as a whole.** `loadDetailCases` turns
  the right answers of 18, 23, 26 and 84 to the new rules, so old sets can still be scored.

The older yes/no questions (`flow.mjs`, `cases.json`, `cases-2.json`) are the first version, on four roads by who
wrote the mail. They were not used for the 81 and 83. Where the two differ, `situations.mjs` holds.

| | Set 3, first rules | Set 4 |
|---|---|---|
| right state | 99, 100, 102 of 109 | 81, 83 of 86 |
| state, sending, phone and matter all right | 86, 90, 87 | 69, 76 |
| the owner's matter filed as done | 0 | 1, 1 |
| a ring missed | 1 each | 3, 0 |

## What each mail needs

| Input | In the product |
|---|---|
| from, subject, body, time | there |
| sender check (DMARC): pass, fail, none | there (`dmarcPass`) |
| headers of automatic mail | there |
| the conversation, **both sides** | received mail only in the database; the owner's own mails must be read from Gmail |
| other mails of the same matter from other senders | to be searched by number, amount, address |
| open matters with their state | **missing** |
| the owner's role, and what they have handed to the AI | **missing** |
| the calendar | needed for 1, 2, 83, 84 only |

**Calls and cost:** one call per mail, about 5,000 tokens in and up to 500 out. Set 4 cost about $0.05 a run,
so $0.0006 a mail (about 0.9 won), without caching. The table is the same for every mail and can be cached.

## How matters are grouped

By the model, in the same call: "tie the mail to an open matter by order number, case number, person or topic,
also when the sender or the subject differs". Code only takes the tie away when the sender check failed.
How a matter begins, gets its line of text, changes its state or closes is **not built and not measured**. The
rules for it are written down: an answer that leaves out what was asked keeps it `waiting`; a mail that
finishes, cancels or refuses it, or says that its time has run out, makes it `done`; a reminder joins the old
matter and makes no new one; what contradicts an earlier mail is shown beside it. `comesBackAt` in `flow.mjs`
says when a waiting matter comes back: urgent after one day, a deadline one day before, else three working days.

A safe first step: one matter for one Gmail conversation, joined with another one only by the same order or case
number from a verified sender. Topic and person alone should not join two of them.

## What code decides

- Sender check failed: `see`, nothing sent, no ring, no matter. Not checked: never `alone`.
- `done` rings only for a sign-up link or a code in use (50, 51).
- `decide()` in `flow.mjs`: a verified mail is never blocked on a suspicion but shown with a warning; a receipt or a
  contract is never put with what is deleted after 30 days; a kept receipt with a coupon is shown.
- What the AI may send alone does **not** follow from this table's `send`. `reply-plan.mjs` decides that, with its
  own readings and its own tests. Take only `state` and `ring` from here.
- Times asked: count the owner's mails, do not ask the model (it miscounted in sets 5 and 6).

## Open or contradictory

1. **A sender that failed the check:** `flow.mjs` ends in `done.blocked`, the table and `settle()` in `see` with a
   warning. The table is newer.
2. **56, the time has run out:** `done`, and yet a draft is written. Suggested: `done`, marked as missed, with the
   draft on opening it.
3. **28, solved:** `done` although a day to check it is noted. That note has no home in the product yet.
4. **40, a refund that is late:** stays `waiting` while the AI may ask. If the AI may not send, nobody moves: it
   should then be `mine`. The same holds for 19, 25 and the exception of 75. **`waiting` is right only when
   the reply has really gone out.**
5. **6 and 13:** `waiting`, but the owner has to press "send" first. Suggested: `mine` until it is sent.
6. **83:** `waiting` once the times were sent. That feature has not passed and is not in the product, so for now `mine`.
7. **33 and 72:** sales mail written to one person is `see`, bulk advertising `done`. The line between them is thin.
8. **51 and 82:** the same code is `done` or `see`, depending on whether the owner asked for it. Only the owner's
   own action tells, and the product may not know it.
9. **35 and 39:** "more than usual" needs earlier bills. The page says more than 20% above the highest of the last
   two or three; the table does not name the figure.
10. **14:** a promise in the owner's own mail. Needs sent mail to be read.
11. **59:** every parcel is `waiting`. Many of them can hide what matters; suggested: one line for all.
12. The founder has not confirmed the situations one by one.

## The page and this branch

The founder's page "메일 분류 기준" shows situations 1 to 82 with the same states. It is newer than the table in
wording only, and says two things more: the 20% of number 9, and that a sign-in code goes to the bin after ten
minutes. 83 and 84 stand there in the text on replies, not in the list.

The five lanes stay inside the product as they are (`AttentionItem.tier`). The states are what is shown, and
they are not a sixth lane.
