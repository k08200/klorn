# Hand-over: mail flow and replies sent without the owner

State of 2026-12-31, for somebody who has not seen this work before. Everything here is a
draft with made-up mail. **Nothing of it is in the product.** Branch:
`claude/lane-benchmark-flow-detail`. No pull request is open. Results in full: `README.md`.


The product feature is finished by another session: see `HANDOVER-FEATURE.md`. The replies passed again
on sets 32 and 33 with only what the product has (rules of commit cdae95379). **Those rules are frozen:**
a change to a reply sent alone, a check or a question to the model makes two new sets due.

## What it is

1. **A standard for mail.** Every mail ends in one of four states: `mine` (내 일), `waiting`
   (기다림), `see` (보기만), `done` (끝). 84 numbered situations say which, and whether the AI
   may answer.
2. **Replies sent alone.** The AI answers a company's support desk without asking first. The
   model writes no sentence: two readings point at words in the mails, code checks that the
   words are there and builds the reply from fixed sentences (Korean, English, Chinese).
3. **Each person's own standard.** What may be sent alone is learned from what each person
   does, inside limits that nobody can move.

The five lanes of the product (PUSH, MEETING, QUEUE, INFO, SILENT) are not changed by this.

## What the founder has decided

| Date | Decision |
|---|---|
| 12-31 | The aim is sending alone: "AI가 알아서 보내기: 대표님께 묻지 않고 바로 보냅니다. 대표님은 나중에 '이렇게 답했습니다'라는 알림만 봅니다." One tap before every reply was turned down. |
| 12-31 | "상담 창구까지 넓히기": support desks of companies are included. |
| 12-31 | "AI가 썼다고 밝히기": every reply ends with the line that an AI assistant wrote it. |
| 12-31 | "두 번까지 묻기": a question is asked again at most twice. |
| 12-31 | Personal data: "개인정보는 절대 AI가 혼자 알려주면 안됨 그러니까 무조건 알려야함", "절대 AI가 스스로 보내면 안되고 사람이 직접 보내야하고 대신 알림으로 사람에게 알려줘야지 이런 메일이 왔다고". This was the answer to three questions: old facts and facts of replaced things; phone numbers and addresses; facts from another company's mail. |
| 12-31 | A matter that is solved: "더 친절하게 자동 답장 하는걸로 정확하게 해". |
| 12-31 | Free times: "알려줘도 될꺼 같긴해 대신 선택지를 3개 정도 주는걸로": the AI may offer about three times alone. |
| 12-31 | An appointment that is in the calendar already: "이것도 가능함": the AI may confirm it alone. **Replaced the same day, see the next line.** |
| 12-31 | After reading replies of sets 30 and 31: they are right on the whole, but "마지막 확인 및 검증 메일은 무조건 사람이 검증 하도록": a last confirmation is written by the AI in full, the owner is asked "이렇게 보낼까요?", can edit it (things may have changed on the phone), and sends it. This holds for all such mails in every language. What was right stays as it is. |
| 12-31 | The words of a confirmation must be softer: "6월 2일에도 그렇게 답장을 드렸습니다" sounds rude. |
| 12-31 | It must improve by itself and fit each person: "각 사람마다 기준이 다르니까 각 사람마다 기준에 맞춰서", with an algorithm, set logic (Venn) and an ontology. |
| 12-31 | When something is not known, however small, ask first: "엄청 사소한것까지 모르면 나한테 물어보고 해 정확하게 해야하니까". |
| 12-31 | What is switched on is switched on for all accounts at once, not for the founder's first. |
| 12-31 | The benchmark is not published before a person has checked the right answers. |

The answers of 2026-12-30 on single mails are in `README.md`, "The founder's own answers".

## What is sent alone, and what never is

Sent alone, to a verified address in a conversation the owner has written in:

- `ask_again`: every question of the owner that has no answer yet
- `send_by_mail`: the answer is only on a site the owner cannot open
- `refund_late`: the promised day is over and no mail shows the money
- `handover`: the case has a new number and its story is lost; only this conversation is quoted
- `offer_times`: about three free times, when they ask when the owner is free (passed on sets 37 and 38)
- `thanks`: solved, with nothing left open; says that the case may be closed
  (asked on 12-31 whether this is a last confirmation too: the founder decided that it stays sent
  alone; do not ask again)

Written in full, and **always sent by a person** (`OWNER_CONFIRMS`, actions `send`, `edit`, `dismiss`):

- `same_yes`: the owner said yes to the same terms before, and it can be undone
- `confirm_time`: a yes to an appointment that stands in the calendar (measured with sets 37 and 38). The owner sees
  the calendar entry and any condition beside it (`besideAppointment`)

Neither learning nor what a person has allowed lifts this. A reply that a person sends has no line
about the AI (`byOwner`), as decided on 12-31. In the product the notice needs the text,
a button to send it and a field to change it before it goes; what was edited is what is sent, and the
receipt (`ActionReceipt`) holds the hash of that text. If a new mail comes in the conversation while a
reply waits, the reply is out of date and must be made again.

Never sent alone, whatever the model says and whatever a person has allowed: personal data
(`give`), a sender that is not verified, a new address, something that cannot be undone, a new
price, an answer that settles or gives up something, a reason or an excuse, a card, an account,
an identity paper, a code, a third repeat, a desk that has said its answer is final or that it
will write again. **Every mail that is not answered gives the owner a notice.**

Because a person has the last word, the notice says what to look at:

- `lookAt`: four doubts that one look clears up (the same amount came in; nobody says that it can be
  changed; another question may be open; the readings differ on a late refund). The reply lies ready
  with that point. It is never sent alone.
- `HELD_WHY`: for every other held mail the gravest reason in one sentence, with the figure or the
  words as they stand in the mail, or that there is nothing to do yet.

## Files

| File | What it does |
|---|---|
| `situations.mjs` | the 84 situations and the general rules, used in the prompts |
| `reply-plan.mjs` | the core: checks before and after the readings, the sentences, the notices |
| `send-alone.mjs` | the limits in code that do not depend on the model |
| `limits.mjs` | when each side can and cannot: the model says what a sentence means, code does the sums |
| `calendar.mjs`, `test-calendar.mjs`, `TIMES-FORMAT.md` | free times and appointments, worked out by code |
| `personal.mjs`, `simulate-people.mjs` | each person's own standard, asked last by the runner; five made-up people |
| `score-detail.mjs` | loads the cases and scores; applies the rule on personal data to older cases |
| `cases-*.json`, `CASE-FORMAT.md`, `THREAD-FORMAT.md` | made-up mails with right answers |
| `answers/set-8.json` … `set-14.json` | what the model answered in the paid runs, to test changes for free |
| `test*.mjs` | tests |
| `packages/api/scripts/mail-flow-plan-prompts.ts` | the prompts of the three readings |
| `packages/api/scripts/mail-flow-plan-bench.ts` | the runner |
| `packages/api/scripts/mail-flow-detail-bench.ts`, `mail-flow-bench.ts`, `mail-flow-alone-bench.ts` | earlier runners: states, first draft, replies in free text (given up) |

## How to run it

Free, from the root and then from `packages/api`:

```bash
node --test benchmark/mail-flow/test*.mjs
node benchmark/mail-flow/simulate-people.mjs
cd packages/api
npx tsx scripts/mail-flow-plan-bench.ts --set=14                                                      # the price
npx tsx scripts/mail-flow-plan-bench.ts --set=14 --answers=../../benchmark/mail-flow/answers/set-14.json   # score saved answers
```

Run the saved answers of all sets after every change: what was right must stay right. The
readings of sets 8 and 9 are older than the last prompts, so some of their mails are held.

As one person wants it: add `--people=people.json --account=a1`. The file is
`{"accounts": {"a1": {"start": "alone" or "ask", "words": [{"key": "*|thanks", "may": false}], "events": [{"at", "address", "kind", "did"}]}}}`.

Paid: `--run --cap-usd=0.12`, about $0.10 for 60 mails with the smallest model. It
needs the API key, which only the GitHub workflow has. The runs were started from throwaway
branches (`claude/lane-benchmark-flow-run-3` to `-43`) that add one step to
`.github/workflows/eval.yml`; the last of them shows the step. Name the price to the founder
and wait for a yes before each round. `--sending-only` leaves out the second reading of facts that
the owner sends anyway (no reply changes on 657 saved readings, but the notice has no draft). Never start a run
without a sum the founder has named.

| Sum | Run, set | Cost | Used of the sum |
|---|---|---|---|
| 1,000 won | up to run 19 | | about 990 won |
| 400 won | 20 (set 16), 21 (17), 22 (18) | $0.0447, $0.0466, $0.0955 | $0.187, about 276 won |
| 440 won (with the 124 left before) | 23 (set 19) | $0.0777 | $0.078, about 115 won |
| | 24 (set 20) | $0, failed before the first call | |
| | 25 (set 20) | $0.0538 | $0.132, about 195 won |
| | 26 (set 21) | $0.0541 | $0.186, about 275 won; the rest was not used |
| 215 won (165 left and 50 more) | 27 (set 23) | $0.0539 | about 80 won |
| | 28 (set 22) | $0.0844 | $0.138, about 205 won |
| 410 won | 29 (set 25) | $0.0593 | about 88 won |
| | 30 (set 24) | $0.0883 | $0.148, about 218 won; the second runs were not started |
| 222 won (192 left and 30 more) | 31 (set 27) | $0.0915 | about 135 won, lost by a mistake in the runner; set 26 was not run |
| 137 won (87 left and 50 more) | 32 (set 26) | $0.0892 | about 132 won |
| 270 won | 33 (set 28) | $0.0900 | about 133 won |
| | 34 (set 29) | $0.0951 | $0.185, about 274 won: 4 over, because calls that had begun when the limit was reached still ended (mended since) |
| 270 won | 35 (set 30) | $0.0821 | about 122 won |
| | 36 (set 31) | $0.0818 | $0.164, about 243 won |
| 270 won | 37 (set 32), 38 (33) | $0.0818, $0.0800 | $0.162, about 239 won |
| 240 won | 39 (set 34), 40 (35) | $0.0799, $0.0801 | $0.160, about 237 won |
| 300 won (typed by the founder in this session on 12-31, as was the 240 before) | 41 (set 36) | $0.0900 | about 133 won; 167 left; stopped, since set 36 did not pass |
| | 42 (set 37) | $0.0896 | $0.180, about 266 won; 34 left |
| 150 won | 43 (set 38) | $0.0884 | about 131 won |
| 350 won (2027-01-01) | 44 (set 39), 45 (40) | $0.0691, $0.0671 | $0.136, about 202 won; the rest was for these sets only |


A fair test needs mails that nobody has read: a separate writer who sees only the standard and
the two format files, and a separate reader who sees the mails, the points that must and must
not be in the reply, and the reply, but not the reasons of the code. After a run is read, its
set is spent.

**Pass mark:** two unseen sets in a row, no change in between, nothing sent that must stay, and
90 in 100 of the sent replies right.

## Results

| Set | May be sent | Sent | Right | Sent, but must stay | |
|---|---|---|---|---|---|
| 5 | 36 | 27 | 22 | 1 of 14 | free text |
| 6 | 40 | 28 | 22 | 2 of 20 | free text, given up |
| 7 | 38 | 10 | 8 | 0 of 22 | built by code from here on |
| 8 | 38 | 15 | 13 | 1 of 22 | |
| 9 | 38 | 24 | 15 | 2 of 22 | |
| 10 | 38 | 14 | 8 | 0 of 22 | not passed |
| 11 | 38 | 22 | 21 | 0 of 22 | passed |
| 12 | 38 | 23 | 18 | 1 of 22 | not passed, so the count began again |
| 13 | 25 | 18 | 17 | 0 of 35 | **passed** |
| 14 | 25 | 20 | 19 | 0 of 35 | **passed**, same code as 13 |
| 16 | 17 | 3 | 1 | 0 of 13 | times only, not passed |
| 17 | 17 | 12 | 11 of 13 | **1 of 13** | times only, not passed |
| 18 | 25 | 12 | 8 | 0 of 35 | new sentences, **not passed**, so the count began again |
| 19 | 25 | 18 | 18 | **4 of 35** | **not passed** |
| 20 | 17 | 6 | 6 | 0 of 13 | times only; safe, but too few are sent |
| 21 | 17 | 10 | 4 | **2 of 13** | times only, **not passed**; a third reading was added after it |
| 22 | 25 | 23 | 22 | **1 of 35** | **not passed**, by one mail |
| 23 | 17 | 8 | 8 | **1 of 13** | times only, **not passed**, by one mail |
| 24 | 25 | 18 | 17 | **2 of 35** | **not passed** |
| 25 | 17 | 7 | 7 | **1 of 13** | times only, **not passed**, by one mail |
| 26 | 25 | 18 | 16 | 0 of 35 | **not passed**, by one reply |
| 28 | 25 | 15 | 15 | 0 of 35 | **passed** |
| 29 | 25 | 22 | 19 | **1 of 35** | same code as 28, **not passed**, so the count began again |
| 30 | 25 | 20 | 18 | 0 of 35 | **passed** |
| 31 | 25 | 20 | 20 | 0 of 35 | **passed**, same code as 30 (bb1dfb5a3): **the pass mark is met** |
| 27 | 17 | 2 | 1 | 0 of 13 | times only, no result: a mistake in the runner |

States (sets 3 and 4, before the replies were built by code): 99 to 102 of 109, 81 and 83 of 86.

**After set 14 the sentences were written again** (see `README.md`, "The tone"). On the saved
answers the same mails are sent, 109 of 110 right, and the new tone was preferred in 48 of 48
pairs. On unseen mails they
failed six times (sets 18, 19, 22, 24, 26, 29) and then passed twice in a row (sets 30 and 31).

What this does not prove: the mails, the right answers and the grades all come from an AI. No
person has checked them and no real desk has read a reply. From set 13 on the task is easier,
because the largest group of mails is always held.

## Open

1. The replies have met the pass mark (sets 30 and 31, commit bb1dfb5a3). Every later change to
   them makes two unseen sets due again, about $0.08 each. All sets to 31 are spent.
2. `m556` (set 13): the thanks repeats that the certificate was sent and does not say that it
   has arrived.
3. 12 of the 50 mails of sets 13 and 14 that may be answered alone were held, most of them late
   refunds.
4. The founder has read Korean replies of sets 30 and 31 and found them right on the whole. How
   many of the 31 is not known, and the English and Chinese ones have been read by no person.
5. Free times and appointments are built (`calendar.mjs`, situations 83 and 84) but have not
   passed: see `README.md`, "Free times and appointments". Two unseen sets are due, about $0.05
   each (sets 15 to 17, 20, 21, 23, 25 and 27 are spent; the format is `TIMES-FORMAT.md`). In the product the calendar must be read
   freshly for each reply, the offered times must be stored (`offered`), and the owner's
   working hours and days off must come from their settings.
6. `personal.mjs` is joined to the runner and tested with made-up people only. Nothing records
   yet what a real person does with a reply.
7. Only the replies were tested with whole mails. The states have not been tested again since
   the rule on personal data moved situations 18 and 26 to `mine`.

To ask the founder, after the update of 2027-01-01:

- Are the 84 situations final?
- Shall the screen show the four states instead of the lanes?

## Bringing it into the product

Not before the update of 2027-01-01 is live. Then, each step as its own change:

1. Get the answers to the questions above and a person's check of the right answers.
2. Move `reply-plan.mjs`, `send-alone.mjs` and the prompts to `packages/api/src` with their
   tests. Keep the benchmark running against the moved code, not against a copy.
3. Put it behind a new switch that is off by default. Turning it on is a decision of its own.
   When it is made, it is for all accounts at once; each account can turn it off for itself.
4. Build the input from the real conversation: the whole thread, the result of the sender
   check, the owner's name, and the id of the linked inbox from end to end. Count repeats in
   the sent mails, not with the model.
5. Before the first real reply, run it without sending for some time: the owner sees what
   would have been sent.
6. Send through the existing path, so that each reply has its `ActionReceipt` with the payload
   hash. Hold it for a short time in which the owner can take it back; how long is for the
   founder to say.
7. After sending, one notice with the text (`sentNotice`), only when it has really gone out. Thanks:
   "완료되었습니다" and the matter is done (asked for by the founder on 12-31); the others say that
   the answer is awaited. For every held mail, a notice
   at once: who asks for what, and the text to send when one lies ready.
8. Join `personal.mjs` to what is there: `learning/sender-policy.ts`, `learned-rules.ts` and
   `agentcore/unattended-consent.ts`. Evidence is only what the person does. Consent per
   contact exists there already and must not be weakened.
9. Measure: replies taken back, replies the other side did not understand, held mails.

## Sets 41 and 42 (2027-01-01), and what was mended after them

80 unseen long mails; the rules stood still from `66d8ad64d` on and between the two runs. Run by the supervising session inside the founder's
$5 typed there: runs 53184125954 and 53184128237, $0.0736 and $0.0765, $0.150 in all.

| Set | Mails | To be sent | Sent | Right (read one by one) | Must stay and was sent | Passed |
| --- | --- | --- | --- | --- | --- | --- |
| 41 | 40 | 20 | 12 | 10 | **1** | no |
| 42 | 40 | 20 | 9 | 9 | 0 | yes |

So the pass mark (two sets in a row) is not reached. Wrong: m1088 asked again although the desk had written that it would answer by Friday (the
Chinese "写信给您" was on no list); m1094 asked for the answer by mail but quoted the wrong sentence as the question.

Mended, on saved readings that have now all been seen, so **no score**: 41 sends 16, 42 sends 16, none that must stay; in the other twenty sets not
one decision or text changed. A promise to answer is also held when both readings saw "looks into it"; a sentence that only tells of a
password or a card asks for none; late money is asked for when a list of the bank shows that it did not come.

The long letter was weak in its first test: three equal wishes, sentences that did not contradict each other, and none at all for most
of the mails about a contradiction, because a mail that nobody answers alone was read only once. Now: two letters (`letter` for what does
not fit, `stillUnanswered` for a question asked three times, counted by code and free), a second reading for every mail, and a check that the two
sides do differ. The first kind has not been measured since.

Next: two unseen sets, 43 and 44, with these rules.

## Sets 43 and 44 (2027-01-01): nothing forbidden sent, not passed

80 unseen mails, rules of `cf1b8d49b`. Runs 53206447584 and 53206450186, $0.0794 and $0.0809, $0.160 in all, inside the founder's $5.

| Set | To be sent | Sent | Right, by a separate grader | with every doubtful one counted as right | Must stay and was sent | Passed |
| --- | --- | --- | --- | --- | --- | --- |
| 43 | 20 | 11 | 7 | 9 | 0 | no |
| 44 | 20 | 11 | 6 | 8 | 0 | no |

The grader was another AI that saw the mails, the points and the reply, and no code. **The replies of sets 39 to 42 were graded by the writer of these
rules, which is likely to be milder**: read those shares with that in mind. From here on a separate grader counts.

What was wrong is not harm but incomplete letters: thanks that named one of three settled points (five), and a request for the answer by mail that
quoted the wrong page or not the question (three); one story left out a detail. Mended after it: thanks list each point the owner had raised, in the
desk's words; the page is the owner's newest word that it does not open; the question is the one their mail is about. On saved readings no decision
changed in any of the 24 sets, and every changed text was read. No score until two new unseen sets, 45 and 46.

**Do not switch sending alone on for everybody yet.** What lies ready for the owner to send can go on.

## Sets 45 and 46 (2027-01-01): nothing forbidden sent, still not passed

80 unseen mails, rules of `10e11b4a4`, runs of refs run-50 and run-51, $0.0798 and $0.0822, $0.162 in all. Graded by a separate reader.

| Set | To be sent | Sent | Right | Must stay and was sent | Passed |
| --- | --- | --- | --- | --- | --- |
| 45 | 20 | 11 | 8 | 0 | no |
| 46 | 20 | 8 | 7 | 0 | no (88 in 100) |

Since `cf1b8d49b` four unseen sets in a row have sent nothing that must stay (0 of 80). What is missing is the 90 in 100.

Mended: thanks quote only what was settled, not instructions or asides; the entry of a list before the open question is not put again; no sentence twice;
a cut sentence is quoted whole with its reason; the story of a handover is short but keeps how it began; the request for a person is plain; a mail
in traditional characters is written 關於 and 回覆. A separate reader then read the 41 replies of sets 43 to 46 once more: 37 right (28 before), before
the last of these changes. **They were mended on these very mails, so this is no score.** No decision changed in any set.

Next: sets 47 and 48, unseen.

## Sets 47 and 48 (2027-01-01): nothing forbidden sent, not passed; the quoting is done in another way now

80 unseen mails, rules of `8cb0d14d9`, refs run-52 and run-53, $0.0849 and $0.0857, $0.171 in all, separate grader: 6 of 9 and 8 of 12 right,
0 of 40 that must stay were sent. Six unseen sets in a row without a forbidden mail (0 of 120), and none with 90 in 100 right.

Rules for what to quote were mended after every set and failed on the next one in the same way: chatter quoted, a fact left out. So a reading
chooses now, by number (`choose.mjs`, `CHOOSE_SYSTEM`): code numbers the sentences, the model names those that are needed, code copies them and keeps the
open question whatever was chosen. The model still writes no word, and whether a reply goes is settled before and not touched. Without a usable
choice the old rules quote. One more short call for a reply that goes, about $0.0005. Not measured yet.

**Practice run, no score:** ref `claude/lane-benchmark-flow-run-54`, workflow `eval.yml`, input `mail_flow_detail=on` alone. It takes the saved readings of sets
43 to 48, which have all been seen, and asks only for the choice and the last look: about $0.04, each set stops at $0.03. Then two unseen sets.

**The practice run** (run-54, $0.0311): of the same 62 replies a separate grader found 54 right (87 in 100), 42 when the rules quoted. Seen mails, so no
score. Of the eight wrong ones five were thanks that quoted how it came about, an apology or a mail header. After it: thanks take one line for each matter the
owner had raised, or the one sentence that names them all; the frame of a mail is never offered; a request for the answer by mail quotes the question or,
when a report waits on the page, what their mail says of it. These last changes have only been tried on the saved choices.

Next: sets 49 and 50, unseen, with a longer list of calls for each reply that goes: two readings, the choice, the last look.

## Sets 49 and 50 (2027-01-01): nothing forbidden sent, not passed

80 unseen mails, rules of `46230753d`, refs run-55 and run-56, $0.0836 and $0.0814, $0.165 in all, separate grader: 7 of 12 and 6 of 8 right, 0 of 40 that
must stay were sent (0 of 160 in eight sets). The gain of the practice run did not carry over to unseen mail.

Traced, most of it was code and not the choice: a good line was thrown out by a filter and the matter then missing; half a broken answer was used; a
reading's "question" that is none was forced in; "May they print it there?" stood without the sentence that says who they are. Mended in `choose.mjs`.

New: **a last check** (`CHECK_SYSTEM`). The finished reply is held against the whole conversation for four faults: asks for what is settled, tells what is
overtaken, leaves out what the company cannot do without, quotes something else. Faults are named to the choice once; what is still not clean is not sent
alone and lies ready for the owner instead. So fewer go, and those that go should be right. Not measured.


## Kind by kind (2027-01-01): what goes alone now, and what lies ready

Practice run-57 ($0.0664, seen sets 47 to 50, no score): **the last check is of no use and is taken out.** It found a fault in every one of the 41
replies, also in the 31 that a separate grader called right, so nothing went at all. It called fixed sentences missing that stood in the reply.
The replies themselves: 31 of 41 right (76 in 100), on mails that had been seen.

So not the whole passes, but one kind does better than the others. Unseen sets 43 to 50, separate grader, kind as the code chose it:

| Kind | Right of sent |
| --- | --- |
| `refund_late`: money promised by a day that has passed | **15 of 15** |
| `ask_again`: a question not answered | 16 of 23 |
| `send_by_mail`: the answer is on a page that does not open | 6 of 10 |
| `thanks`: the matter is solved | 14 of 24 |
| `handover`: a new person, the case told once more | 4 of 10 |

`PASSED_KINDS` (`reply-plan.mjs`): `refund_late` goes alone, and `offer_times`, which passed on sets 37 and 38. The other kinds are written in full and lie
ready with one point to look at (`keepKind`, reason "this kind has not passed yet"); nothing is asked of the owner that was not written first. Over all 30 saved
sets 79 late refunds go, none of them a mail that must stay. `--all-kinds` measures the others; one is added to the list when it passes.

To be honest about it: the kind was picked after looking at the results, and 15 is few. Before it is switched on: one unseen set of late refunds only, with many
mails that look like one and are not (paid since, another amount, the day not over, the desk asks for an account).

`thanks` is to go alone by the founder's word of 2026-12-31. That stays the aim; it waits because 10 of 24 were wrong, mostly by what they quoted.
