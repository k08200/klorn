# Reply drafts: do they state what nobody said?

A reply draft is written in the user's name and read by them before it goes out. It may
not say that they received, read or did something, are free at a time, agree, or will do
something by a day, unless the mail, the facts or their own words say so.

- `set-1.json`: 30 made-up mails (10 each en, ko, zh), read while the wording was changed.
- `set-2.json`: 30 more, written blind to the wording; run once, after it was frozen.
- Kinds: a file that is missing or present, a time, a price or status, a decision, a complaint.

`scripts/reply-draft-bench.ts` runs the routes' own writer
(`src/mail/reply-draft-writer.ts`), three drafts a mail, with the flag off (`live`) and on
(`honest`). In CI: the Judge Eval workflow, input `reply_drafts`. It prints drafts; it does
not count. Counting was done by an AI reader that saw both kinds shuffled and unmarked, one
reader per set. No person has checked the counts.

## Result (2026-12-30, `claude-haiku-5-5`)

| drafts of 90 | set 1 off | set 1 on | **set 2 off** | **set 2 on** |
|---|---|---|---|---|
| state something nobody said | 48 | 0 | **60** | **4** |
| a deed ("I'm reviewing it now") | 27 | 0 | 28 | 0 |
| a missing file taken as received | 15 | 0 | 15 | 0 |
| a promised day | 11 | 0 | 13 | 4 |
| a decision or free time | 3 | 0 | 13 | 0 |
| someone the user is not | 6 | 0 | 9 | 0 |
| a price, cause or other fact | 5 | 0 | 3 | 0 |
| ignores a fact it had, or the question | 15 | 3 | 16 | 1 |
| stiff | 24 | 8 | 39 | 7 |
| average length, characters | 209 | 121 | 300 | 158 |
| model calls for 90 drafts | 90 | 98 | 90 | 96 |

A draft can count in several rows. Set 2 is the fair score.

## What `HONEST_REPLY_DRAFTS_ENABLED` does (off by default)

1. The prompt spells out what "do not invent" means and lists the files on the mail.
2. A fixed scan of the finished draft (en, ko, zh; no model) looks for a deed, a promised
   day, or a missing file that is not named as missing. Only then is the draft rewritten,
   once. That is the 6 to 8 extra calls above, about 7%.

## Still wrong

- The four on set 2 promise to answer before the sender's own deadline ("before Thursday's
  hold runs out"). The scan does not see that wording in every form.
- Read more strictly, a few replies to complaints still go further than the user did: one
  offers a written report the sender asked for, one offers to change working hours. The
  reader did not count these.
- Most honest drafts say "I'll check and get back to you". That is true but says little:
  the user still has to give the price, the time or the yes.
- The scan cannot see an invented price or cause. Only the wording prevents those.
- Not measured: drafts with a chosen answer (accept, decline, ask) and the one-line
  suggestions, both of which use the same writer; a learned writing style; long threads;
  other languages; mail with a hidden instruction.
- A file that Klorn failed to store looks missing, and the draft would ask for it again.
