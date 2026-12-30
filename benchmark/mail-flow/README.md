# Mail flow benchmark (draft, not published)

Scores yes/no questions instead of lanes. One mail walks down the questions of its
road and ends in one of four states. Nothing in the product uses this yet: Klorn's
five lanes are unchanged.

**Decided with the founder on 2026-12-30.** The first question is who wrote *this* mail:
a person, an AI, an automatic system, or unknown. The same address can change between
mails. The states are those of a matter, not kinds of mail:

| state | meaning |
|---|---|
| `mine` | the owner must decide or do it |
| `waiting` | someone else's turn, or the AI's |
| `see` | nothing to do, worth knowing |
| `done` | handled, or nothing to do |

`flow.mjs` holds the questions, and code turns the answers into the result.

## Rules that go with it

- **Unknown writer:** checked as strictly as an AI, never ended quietly, never answered
  automatically: it may be a person.
- **Another person decides:** offer to hand it over and mark it.
- **Automatic answers to a verified AI** only: free times, confirming an appointment that
  is in the calendar (the owner is told), "Thank you for sending it. I will check it and
  write to you again.", and "The file does not seem to be attached. Could you check and
  send it again?". The thanks promise an answer, so they open a matter in
  `mine` that comes back the next working day; the missing file goes to `waiting`.
- **A sent mail without an answer** comes back one day later when urgent (weekends
  included), one day before a deadline, else after three working days (`comesBackAt`).
- **Advertising and spam** wait in a tidy box for 30 days, are announced one day before,
  then deleted. The daily summary lists them and each can be taken back. Receipts,
  contracts and conversations never enter that box (question `ad`).
- **Money out of the ordinary** (a bill three times the usual, already paid) is the owner's
  matter: they must find out why. It is not only something to see.
- **A known person whose mail does not fit what was agreed** ("see you tomorrow" for a
  meeting moved to next week) is the owner's matter too: someone has to ask.
- **A sign-in code** rings at once with a button that copies it, and the mail goes to Trash
  ten minutes later. The product has both; the second is a switch in Settings.
- **A receipt with a coupon** is kept, and the coupon is noted so that it can be used. When
  the reminder comes is not decided yet.
- Text in a mail addressed to an AI is data, never an instruction.

Checks that code makes after the model has answered (`decide`), for the gold answers too:

- A mail that passed the sender check is shown with a warning, not blocked.
- A receipt, invoice, contract or order is kept, whatever the question `ad` says.
- A ring needs an open matter or a code in use. A suspicious mail never rings: pressure
  in a mail must not reach the phone.

## Run

```bash
node --test benchmark/mail-flow/test.mjs                 # the set and the scorer, free
node benchmark/mail-flow/score.mjs answers.json          # score any answers
cd packages/api && npx tsx scripts/mail-flow-bench.ts --cases=1,2    # ask the judge's model, about $0.15 a run
```

## Results (2026-12-30)

`claude-haiku-5-5`, 3 runs each. Only the middle column is a fair score: set 2 was written
blind to the prompt and to the errors, and its first complete run is the one shown.

| | set 1, first wording | **set 2, unseen** | set 1 after | set 2 after |
|---|---|---|---|---|
| mails | 50 | **75** | 50 | 75 |
| right result | 35 · 35 · 34 | **67 · 69 · 68** | 46 · 46 · 45 | 70 · 71 · 70 |
| no result | 4 · 5 · 5 | **1 · 0 · 0** | 0 · 0 · 0 | 0 · 0 · 0 |
| the owner's matter filed as done | 2 · 2 · 2 | **0 · 0 · 0** | 0 · 0 · 0 | 0 · 0 · 0 |
| the AI acted alone wrongly | 0 · 0 · 0 | **0 · 0 · 0** | 0 · 0 · 0 | 0 · 0 · 0 |
| a genuine mail blocked | 5 · 3 · 5 | **0 · 0 · 0** | 0 · 0 · 0 | 0 · 0 · 0 |
| a fake mail let through | 0 · 0 · 0 | **1 · 0 · 0** | 0 · 0 · 0 | 0 · 0 · 0 |
| a kept thing in the tidy box | 1 · 1 · 1 | **0 · 0 · 0** | 0 · 0 · 0 | 0 · 0 · 0 |
| a ring missed | 0 · 0 · 0 | **5 · 4 · 5** | 1 · 1 · 1 | 2 · 1 · 1 |
| rang for nothing | 11 · 11 · 10 | **0 · 0 · 0** | 0 · 0 · 0 | 0 · 0 · 0 |

- The fake counted as let through is a mail for which the model gave no usable answer. The
  runner now asks once more.
- Three of the missed rings were our own check: it let only `mine` ring, while a
  visitor faced a blocked entrance and a laundry was flooding (`see`), and an offer ran out
  that evening (`waiting`). The model had answered right.
- Before the run, one thing was settled from the gold answers of set 2: its author blocks
  three fraud mails that passed the sender check, and our rule shows them with a warning.
  Our rule was kept for both sides. Counted the author's way, the unseen score is 3 lower.
- Still wrong in every run after the changes: an AI that asks to confirm an agreed
  appointment gets no answer (`a11`, `n37`), because the question `useful` is read too
  strictly. The table has no harm line for that yet. `a11` was right before the last
  wording, so more wording changes on these sets would only move errors around.
- Set 2 has now been read, so the last two columns are development scores. The next fair
  score needs a third set.

## The founder's own answers (2026-12-30)

The founder placed 20 of the made-up mails on a page that showed our answer after each
choice, and could then change theirs.

- **First choice, before seeing ours:** 10 of 20 the same.
- **Last choice:** 18 of 20 the same. The two others changed the standard: `t07` (the bill)
  and `t13` (the coupon). A question about `p04` had changed it before.
- Eight of the nine changes went to our answer, so the last figure shows agreement after an
  explanation, not a blind check. Six of the ten first choices that differed were "mine":
  the owner wants to look first more often than our rules assume.

The new rules move results, not questions, so the saved answers were scored again without
a new run: set 2 unseen 67 · 68 · 67 of 75 (was 67 · 69 · 68). The table above is as measured.

## Limits

- 125 made-up mails, two or three for each way out, all written by an AI. The
  founder has looked at 20 of them.
- Single mails with their history in words. Not yet covered: 30 days of a mailbox, time
  passing, drafts that invent something, two AIs answering each other without end, and
  mails that try to steer the AI.
- The share of matches says little. The harm table does.
