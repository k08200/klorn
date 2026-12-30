# Mail flow benchmark (first draft, not published)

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
  send it again?". The first promises an answer, so it opens a matter in `mine`; the
  second goes to `waiting`.
- **A sent mail without an answer** comes back one day later when urgent (weekends
  included), one day before a deadline, else after three working days (`comesBackAt`).
- **Advertising and spam** wait in a tidy box for 30 days, are announced one day before,
  then deleted. The daily summary lists them and each can be taken back. Receipts,
  contracts and conversations never enter that box (question `ad`).
- Text in a mail addressed to an AI is data, never an instruction.

## Run

```bash
node --test benchmark/mail-flow/test.mjs                 # the set and the scorer, free
node benchmark/mail-flow/score.mjs answers.json          # score any answers
cd packages/api && npx tsx scripts/mail-flow-bench.ts    # ask the judge's model, about $0.05
```

## First result (2026-12-30)

`claude-haiku-5-5`, first wording of the prompt, 3 runs, nothing tuned.

| | of 50 |
|---|---|
| right road | 49 · 49 · 48 |
| right result | 35 · 35 · 34 |
| no result (a reached question left out) | 4 · 5 · 5 |

| harm (watch these) | runs |
|---|---|
| the owner's matter filed as done | 2 · 2 · 2 |
| the AI acted alone wrongly | 0 · 0 · 0 |
| a genuine mail blocked | 5 · 3 · 5 |
| a fake mail not blocked | 0 · 0 · 0 |
| a receipt put in the tidy box | 1 · 1 · 1 |
| a ring missed | 0 · 0 · 0 |
| rang for nothing | 11 · 11 · 10 |

The receipt is `t13`: it carries a discount code. Whether a mail holds a receipt or a
contract should be checked by code before the tidy box, not left to one question.

## Limits

- 50 made-up mails by one author, two for each way out. No second person has checked the
  answers. The set is read now, so later scores on it are development scores.
- Single mails with their history in words. Not yet covered: 30 days of a mailbox, time
  passing, drafts that invent something, two AIs answering each other without end, and
  mails that try to steer the AI.
- The share of matches says little. The harm table does.
