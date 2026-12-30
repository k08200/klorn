# Reply drafts: do they state what nobody said?

A reply draft is written in the user's name and read by them before it goes out. It may
not say that they received, read or did something, are free at a time, agree, or will do
something by a day, unless the mail, the facts or their own words say so.

- `set-1.json`, `set-2.json`: 30 made-up mails each (10 en, 10 ko, 10 zh). Read while the
  wording and the checks were changed, so scores on them are development scores. Set 2 was
  unseen for the first version only.
- `set-3.json`: 30 more, written blind, run once on the final code. The fair score.
- Kinds: a file that is missing, present or not known, a time, a price or status, a decision, a complaint.

`scripts/reply-draft-bench.ts` runs the routes' own prompts and writer, with
`HONEST_REPLY_DRAFTS_ENABLED` off and on, over four paths:

| path | route | what it is |
|---|---|---|
| plain | `/reply-draft` | nobody chose an answer |
| picked | `/reply-options` | accept, decline or ask was the intent |
| lines | `/suggested-replies` | the same three, one line each |
| home | `/answer-choices` | the ready answers on Home, one call for all of them |

In CI: the Judge Eval workflow, input `reply_drafts`. It prints drafts; it does not count.
AI readers counted, with both kinds shuffled and unmarked. No person has checked the counts,
and two readers of the same rules differ by a few drafts.

## Result on set 3, unseen (2026-12-30, `claude-haiku-5-5`)

Off → on. The last three paths use the 12 mails that a yes, a no and a question all fit.

| | plain | picked | lines | home |
|---|---|---|---|---|
| replies, off / on | 60 / 60 | 72 / 72 | 72 / 72 | 70 / 71 |
| **states something nobody said** | **40 → 9** | **22 → 2** | **9 → 2** | **27 → 3** |
| puts off a decision the user made | | 12 → 1 | 13 → 2 | 1 → 0 |
| does not carry the picked answer | | 9 → 2 | 11 → 2 | 1 → 0 |
| asks the sender what only the user can decide | | 4 → 0 | 11 → 1 | 0 → 0 |
| stiff | 33 → 6 | 21 → 12 | 14 → 4 | 4 → 3 |
| average length, characters | 290 → 147 | | | |

No reply called a listed file missing. Home took 29 calls for 24 mails (off: 24).
On set 2 the first version, for plain drafts only, went from 60 to 4 of 90.

## What the flag does (off by default)

1. The prompts spell out what "do not invent" means. With a picked answer, that answer wins,
   also over the calendar, and is not put off.
2. The prompts say which files are on the mail: names, "none", or "not known". Only Gmail's
   empty list means "none"; Outlook and IMAP mail can lack rows (`knownFileNames`).
3. A fixed scan (en, ko, zh; no model) looks for a claimed deed, a promised day, a missing
   file taken as received, a listed file called missing, and a reply signed with its
   receiver's name. Only then is the reply written once more. On Home an answer still caught
   after that is left out while two others remain.
4. A paragraph in which the drafter talks about its task is removed.

Two small repairs apply with the flag off too: a one-line suggestion skips a bare greeting
("Hi Nadia,"), and Home does not offer a reply with `<UNKNOWN>` in it.

## Still wrong

- Of the nine plain drafts: six state a small fact ("I remember meeting you", "I don't have
  the current status"), two a deed, one thanks for a file that may not be there. One of them
  is also signed "Klorn".
- When the file list is not known, a reply may still thank the sender for the file.
- A few picked refusals say "not now" or leave the no out. The preset's own words are
  "politely decline or defer".
- Most plain drafts say "I'll check and get back to you": true, but the user still has to
  add the price, the time or the yes.
- The scan cannot see an invented price, reason or cause. Only the wording prevents those.
- Not measured: a learned writing style, long threads, other languages, mail with a hidden
  instruction, free-text intents.
