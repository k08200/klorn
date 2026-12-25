# Email triage benchmark — standard (draft 0.1, 2026-12-25)

**Baselines need a rerun.** Every model result quoted here (§7) was measured on
the first text and the first labels of the 937 mails. Since then real companies
became invented ones, 56 mails had answers corrected and the questions were
reworded, so those numbers cannot be compared with a run on the data as it is now.

**Status: a draft for review. Nothing here is published, and nothing in
production changes.** The labels shipped with it are *candidate* labels; §8
says what has to happen before any of them may be called an answer key.

This is a benchmark anyone can run against any model or any mail product. It
does not mention Klorn's lanes. It grew out of Klorn's lane standard
(`docs/judge/lane-standard.md`), whose §5 already said the five lanes are a
projection of independent questions; this document makes the questions the
standard and the lanes one mapping among others.

Everything runs from the repository root with Node 20+, no install:

```bash
node benchmark/email-triage/score.mjs --pred=my-output.jsonl          # score any output file
node benchmark/email-triage/predict.mjs --model=<name> --out=out.jsonl # ask any model (needs TRIAGE_API_KEY)
node --test benchmark/email-triage/test.mjs                           # the tooling's own tests
```

## 1. What is measured, and why not folders

Mail products disagree about folders: Klorn has five lanes, others have
"Important / Other", tabs, or priority levels. A benchmark that labels mail
with one product's folders can only grade that product. The things a triage
system has to *know* about a mail are the same everywhere, so those are what
is labelled:

1. **When must the recipient act?**
2. **What is it?**
3. **Does it need a reply?**

A product's folders are then a **published mapping** from the answers to its
folders (§5). The benchmark scores the answers; folder accuracy is a derived
number that depends on the mapping the product declares.

### 1.1 Prior work, and what this adds

The facts in this subsection were read on 2026-12-25 through search-engine
extracts of the pages, not from the pages themselves (they were not reachable
from the session that wrote this). **Recheck every figure against the source
before this text is published.**

| work | what it measures | size, languages | data available? | labels by | human agreement reported? |
|---|---|---|---|---|---|
| Pydantic AI, "Email triage" leaderboard (pydantic.dev/models/benchmarks/email_triage) | several typed questions per mail | 516 real mails from one inbox | no, the mails are private | majority of three models, checked by the inbox owner where they differed | no |
| Aid4Mail AI model benchmark | forensic / legal-review classification, not inbox triage | 2,000 + 1,600 mails, eight languages | not found | how the corpus was constructed | no |
| EmailBench (Microsoft Research, arXiv 2609.31906) | agent task completion, not per-mail classification | 206 scenarios, 16 task categories | not verified | assertions and rubrics | no |
| Argo (Microsoft Research, arXiv 2605.21604) | a cheaper way to produce importance labels | Enron and two other public corpora | source mail yes; labels not found | a model | not found |
| "Measure Before You Train" (arXiv 2610.32955) | inbox routing | 739 mails, Italian and English | not found | the owner, from model proposals | yes: κ about 0.8 on type, about 0.1 on "needs a reply" |

The Pydantic leaderboard is the closest relative and deserves the credit for
the central idea used here: ask a few independent, typed questions per mail and
report each question, all questions together, and the commonest-answer
baseline. This standard was written independently of its question wording and
label definitions, and does not reuse them.

What this benchmark sets out to add, and none of the above was found to offer
together:

1. **Mails and answers that can be downloaded** for the open part (§9), so a
   result can be reproduced by someone else. All mail is synthetic for that
   reason.
2. **Human agreement measured and printed** (§8) before any label is called an
   answer. The last row above is a warning as much as a reference: in that
   study two readings of "needs a reply" barely agreed. If the same happens
   here, §8 says the question is rewritten or dropped rather than reported.
3. **Several languages** in one set with the same questions (English, Korean,
   Chinese today).

And two things it must not get wrong, visible in the closest prior work: enough
phishing to measure (§9: at least 60, where a set with two cannot say
anything), and the know-nothing baselines beside every score (§4).

## 2. The three questions

Each mail is judged for its recipient, at the moment it was received, with
what the recipient's mail client knows about the sender (§3).

This text is `benchmark/email-triage/rules.md`. The prompt and the labelling
instructions carry the same words, so a person and a model are asked the same
question; a test fails when the copies differ.

<!-- rules:start: edit rules.md, then run sync-rules.mjs -->
**1. `act`: when must the recipient do something about this mail?** Doing
something means more than reading it.

- `within_24h`: within 24 hours of the time it was received. A person, or a
  service the recipient already uses, needs an answer or an action by a time
  inside those 24 hours, or something is happening right now that the recipient
  has to handle (an outage that is still open, a person waiting at the door).
- `later`: the recipient has to do something (answer, decide, pay, fix, attend,
  change their own plans), and nothing says it must be within 24 hours.
- `never`: nothing to do. It can be read, kept or ignored.

Close calls:

- "Tomorrow" with no time of day is not within 24 hours. A deadline that has
  already passed is `later`.
- A move, cancellation or invitation that the recipient must act on inside
  24 hours is `within_24h`: the old or the new time of the meeting falls inside
  them, or an answer is due by then. Any other move, cancellation or invitation
  is `later`, because the recipient's own plans change.
- A reminder or an acceptance of something already settled is `never`.
- A receipt is `never`. An unpaid bill is `later`, or `within_24h` when it is
  due inside 24 hours.
- A sender wanting something is not enough. A cold sales pitch that asks for a
  call "this week" is `never`.
- Phishing is always `never`, whatever it demands: the right action is not to
  act on it.

**2. `kind`: what is it?**

- `personal`: a person wrote it to the recipient or their small group, directly
  or relayed by a tool (a contact form, a marketplace message, a comment on a
  document).
- `scheduling`: it sets, proposes, moves, cancels, confirms or reminds of a
  specific meeting, appointment or timed booking. Asking the recipient to
  confirm a time slot is `scheduling`; asking for a file before a meeting is not.
- `record`: an automated notice about the recipient's own account, order,
  payment, delivery, security or system (a receipt, a code, a sign-in notice, a
  failed payment, a build result, an automatic reply).
- `reading`: content sent to many people that the recipient subscribed to or
  receives as a member (a newsletter, a digest, a changelog, a policy notice,
  list traffic).
- `promotion`: mail whose purpose is to sell, or to pull the recipient back into
  a product (offers, cold sales pitches, "you have 5 notifications", bulk event
  marketing).
- `phishing`: it asks for credentials, a payment or a login and shows a sign of
  fraud: a sender that does not match who it claims to be, failed
  authentication, a look-alike address, or a threat with a link.

When two fit, the first in this order wins: `phishing`, `scheduling`,
`personal`, `record`, `reading`, `promotion`.

**3. `reply`: is the recipient expected to answer the sender?**

- `yes`: the sender is waiting for an answer, in writing or through the accept,
  decline or confirm control the mail offers.
- `no`: anything else. Paying a bill, signing in a signing service, fixing a
  failed build or reading a notice is an action, not a reply. A cold sales pitch
  asks for a reply and the answer is still `no`.
<!-- rules:end -->

### 2.1 The questions are independent

The 937 converted mails (§6) show it: `scheduling` mail is spread over all
three `act` answers (31 within 24h, 150 later, 32 never); `record` mail likewise
(51 / 33 / 126); `personal` mail too (105 / 138 / 37). A single folder name
cannot carry both the level of attention and the topic.

## 3. Data format

**A mail** (`data/<part>.mails.jsonl`, one JSON object per line):

```json
{"id":"…","part":"boundary","split":"dev","lang":"en",
 "recipient":{"address":"…","timeZone":"Asia/Seoul","role":"founder of a small software company"},
 "receivedAt":"2026-11-16T15:10:00+09:00","from":"…","to":"…","cc":null,"subject":"…","body":"…",
 "headers":{"listUnsubscribe":false,"listId":null,"precedence":null,"autoSubmitted":null,"calendarInvite":false},
 "providerLabels":[],
 "sender":{"relationship":"known_contact","authentication":"pass","recipientStartedThread":false,"recipientRepliedInThread":false}}
```

`sender` is stated context, not something to guess: `relationship` is one of
`vip`, `known_contact`, `known_service`, `first_contact`; `authentication` is
`pass`, `fail` or `none`. A system under test may use all of it or none of it;
it must say which.

**A label** (`data/<part>.candidate-labels.jsonl`): `{"id","act","kind","reply","review":[…],"source":"…"}`.
`review` lists the questions whose answer is a default that nobody has
checked yet (§6).

**A prediction** (what `score.mjs --pred` reads), either of:

```json
{"id":"…","act":"later","kind":"personal","reply":"yes"}
{"id":"…","folder":"MEETING"}
```

The second form is for a product that only exposes folders, and needs
`--mapping`. A mail with no line, or an answer outside the lists, is wrong.

## 4. Metrics

`score.mjs` prints, for the chosen split:

| metric | definition |
|---|---|
| Accuracy, macro-F1 and per-answer precision / recall | per question |
| **All three right** | share of mails with all three answers correct |
| **Urgent recall** | of the mails due within 24h, the share answered `within_24h`, on its own line: the number a user feels first |
| **Know-nothing baselines** | printed beside every score: the commonest answer to each question (on the boundary part: `never` 45.8%, `personal` 29.9%, `no` 62.2%; all three right 3.9%), and with a mapping, everything in the one commonest folder (five lanes: 23.5%; four levels: 39.5%). The third column is a system that sorts nothing: `later` for every mail, urgent recall 0, triage score 0. A score is only as good as its distance from these. |
| **Triage score** | `100 × (1 − cost / cost of answering "later" for everything)`, from the cost of a wrong `act` answer (below). 0 is a system that sorts nothing; 100 is perfect. Below 0 the system does more harm than sorting nothing, and the number is reported as it is. |
| Buried | due within 24h, answered `never` — the worst error; and "needs action later, answered `never`" |
| False alarms | not due within 24h, answered `within_24h` |
| Phishing | not recognised; answered `within_24h`; and legitimate mail called phishing |
| By language | all of the above per language |
| Folder accuracy | only with `--mapping`: the folder the mapping gives the labels against the product's folder |

Cost of a wrong `act` answer (truth down, answer across):

| | within_24h | later | never |
|---|---|---|---|
| **within_24h** | 0 | 5 | 10 |
| **later** | 3 | 0 | 6 |
| **never** | 4 | 1 | 0 |

These are the lane benchmark's weights restated for three levels (burying
something due today costs ten times what showing a receipt among the to-dos
costs). They are a choice, not a measurement; §11 lists them for the founder.

Every reported result must also state: the model or product and its version,
which `sender` context it used, the number of runs (the tools here are not
deterministic; report at least three and the spread), cost per 1,000 mails and
median latency.

Accuracy on labels fixed by the source rule is printed next to accuracy on all
labels, so a number never silently rests on unchecked defaults.

## 5. Mappings: how a product's folders enter

A mapping file is an ordered list of rules over the answers; the first match
decides (`mappings/*.json`, format in `lib.mjs`). Two are included:

- `klorn-5-lanes.json` — Klorn's lanes. It reproduces the lane benchmark's
  gold lane for **911 of 937** mails. The other 26: 10 whose lane was the
  user's own pin; 12 meetings inside 24 hours, which the lanes keep in MEETING
  and §2 calls `within_24h`; and 4 mails that the lanes never let ring (two open
  outages, two notices to all staff) although something is due within 24 hours.
- `four-levels.json` — the same without a scheduling folder: `NOW`, `TODO`,
  `KEEP`, `HIDE`.

Any other product writes its own file. The mapping is part of the claim: a
product that reports folder accuracy publishes the mapping with it.

## 6. Converting the 937 lane-benchmark mails

`convert-lane-bench.mjs` turns `packages/api/eval/lane-bench-v1.json` (gold
lane + rule id) into the neutral format. Real companies become invented ones on
`.example` domains, with their names, addresses and service numbers
(`brands.json`; a look-alike of a real address imitates the invented one). Mails
get neutral ids in a shuffled order, because the old ids gave answers away;
`data/id-map.json` leads back to them, for tools only. Rule ids, lanes, boundary tags and
the `why` text are dropped from the mail file. The lane benchmark's held-out
split becomes `validation` here, **not** `test`: those 284 mails have been
read, counted and used to make decisions, so they cannot be the hidden part.

A rule fixes an answer, or it does not:

The table is what the rule gives. **56 mails say otherwise in their text** and
are corrected one by one in `corrections.json`, with the reason: meetings inside
24 hours, open outages, requests to confirm a slot, signatures and payments that
are not replies, and the pinned mails, whose text does have an answer.

| rule | mails | `act` | `kind` | `reply` | to review |
|---|---|---|---|---|---|
| P1 person, deadline within 24h | 94 | within_24h | personal, or scheduling when the mail class is a calendar or availability class (7) | yes | — |
| P2 happening now | 28 | within_24h | personal | yes | reply |
| P3 account or money at risk | 49 | within_24h | record | no | — |
| M1 invitation or time proposal | 79 | later | scheduling | yes | act |
| M2 change or cancellation | 60 | later | scheduling | no | act, reply |
| M3 availability request | 23 | later | scheduling | yes | act |
| Q1 person, ask without a 24h deadline | 60 | later | personal | yes | reply |
| Q2 person, no ask | 36 | never | personal | no | act, reply |
| Q3 person-relayed | 33 | later | personal | yes | act, reply |
| Q4 inbound business request | 43 | later | personal | yes | — |
| Q5, Q6 system needs action; untrusted risk notice | 35 | later | record | no | — |
| F1 phishing | 12 | never | phishing | no | — |
| S1–S4 promotion, cold pitch, engagement bait, event marketing | 171 | never | promotion | no | — |
| I1–I4, I7 records, codes, notices, auto-replies | 126 | never | record | no | — |
| I5, I8 subscribed reading, list traffic | 44 | never | reading | no | — |
| I6 calendar bookkeeping | 30 | never | scheduling | no | — |
| U2 the user's pin; D1 cannot tell | 14 | — | — | — | all three |

Totals after the corrections: **613 mails have all three answers settled; 324
have at least one to check** — `act` on 224, `reply` on 225, `kind` on 11.

Why those need a person:

- **`act` on the 162 meeting mails.** The lane said "a meeting is being set",
  and the lane standard keeps an invitation in MEETING even when the meeting is
  three hours away. Whether the recipient must act within 24 hours was never
  recorded. The 12 whose meeting is inside 24 hours are corrected; the others
  keep `later` until a person has looked.
- **`reply` on changes, FYIs and relayed messages.** A cancellation needs no
  reply, a counter-proposal does; an FYI needs none, an introduction does.
- **The 4 unreadable mails** (broken encoding) have no answer in their text.
- **7 mails from a meeting that has already started** ("we are all on the call,
  are you joining?") can be read as `personal` or as `scheduling`.

Until that review is done, results on those questions are reported on the
rule-fixed subset as well (§4).

## 7. MEETING is a topic, not a level

Four of Klorn's lanes are levels of attention (now / to do / keep / hide).
MEETING is a topic that sits at one level. The converted labels make that
measurable: of 213 `scheduling` mails, 150 sit at "later" (MEETING), 32 at
"never" (filed under INFO as bookkeeping) and 31 at "within 24h" (PUSH).

If MEETING stops being a folder (`four-levels.json`), **150 of the 937 mails
(16.0%) change folder**: they move to the to-do level. Nothing else moves. What
it did to the two Klorn pipelines **on the old text and labels** (164 mails
moved then), three stored baseline runs each, folder accuracy:

| | five lanes | four levels | change |
|---|---|---|---|
| v2 (production today) | 52.2% (52.3 · 52.2 · 52.1) | 61.8% (62.0 · 61.8 · 61.7) | +9.6 |
| v3.1 (facts + policy) | 77.9% (78.1 · 78.2 · 77.5) | 79.9% (80.0 · 80.0 · 79.6) | +2.0 |

(These are 0.5 lower than the lane benchmark's exact-match figures because the
six pinned mails are scored against the projection here, not against the pin.)

Reading: v2's largest single confusion is MEETING ↔ QUEUE, and it disappears
with the folder. v3.1 already tells scheduling apart (MEETING precision 81%,
recall 91%), so for v3.1 the folder costs about two points. **The accuracy
argument for dropping the lane is strong for v2 and weak for v3.1.** What is
left is a product question: whether scheduling mail deserves its own place and
its own notification, or a tag on a to-do. With the three questions, either
choice is a mapping file, and `kind = scheduling` stays available as a filter
or a badge whatever the folders are.

For reference, also on the old text, the v3.1 facts read directly as answers (example adapter
`adapters/klorn-lane-run.mjs --as=facts`, run 1 of 3): `act` 75.3%, `kind`
75.1%, `reply` 79.1%, all three 55.0%. That adapter is a rough reading of
facts that were not designed for these questions, and 74 mails decided before
fact extraction have no prediction and count as wrong, so treat it as a
demonstration of the runner, not as v3.1's score.

## 8. Labels: nothing is an answer key yet

Every label in `data/` was written by a model from one model family and
checked by a second labeler **from the same family**. Their agreement (100% on
837 double-labelled mails) measures consistency of that family with itself. It
does not measure whether a person would agree. So:

1. The files are named `candidate-labels`, and `score.mjs` prints that status
   on every report.
2. **Human labelling page**: `labelling/label.html`, the same 200 mails for two
   people who do not confer. The sample is stratified over (act × kind ×
   language), every non-empty cell at least once: 84 English, 75 Korean, 41
   Chinese; 42 within 24h, 66 later, 92 never; 57 personal, 47 record, 46
   scheduling, 34 promotion, 11 reading, 5 phishing; 140 dev, 60 validation. The
   candidate answers are not in the page. Instructions:
   `labelling/INSTRUCTIONS.md`.
3. `agreement.mjs --a=… --b=…` prints, per question, raw agreement, Cohen's κ
   between the two people, and each person's agreement with the candidates.
4. **A question's labels become an answer key when κ between two humans is at
   least 0.80 on it, over at least 150 mails,** and their disagreements have been adjudicated by a third
   person. Between 0.60 and 0.80 the definition in §2 is ambiguous and is
   rewritten before relabelling. Below 0.60 the question is not measurable as
   written and is dropped or split.
5. The 200 measure the labels; they do not fix the other 737. If agreement
   with the candidates on a question is below 95%, the remaining mails for
   that question are relabelled by people as well.

Two labelers must read all three languages between them, or the sample is split
by language and each language gets two readers.

## 9. Parts of the benchmark

| part | purpose | size | state |
|---|---|---|---|
| **boundary** | Hard cases at the edges between answers. Tells systems apart; says little about ordinary mail. | 937 (653 dev, 284 validation) | converted, candidate labels |
| **natural mix** | What an ordinary mailbox looks like, so a headline accuracy means "of the mail a person gets". | 1,000 planned | not built |
| **phishing** | Enough phishing to measure, beside the real security and billing mail it imitates. | 90 (60 phishing, 30 legitimate look-alikes; 60 dev, 30 validation) | built, candidate labels |
| **hidden test** | The only part a published number may rest on. | 300 boundary + 300 natural + 30 phishing planned | not built |

**Natural mix.** Synthetic like the rest, but drawn to a stated distribution
over `kind` × `act` and language instead of over boundaries. The distribution
must come from a source that can be cited: category *counts* (no content) from
at least two consenting mailboxes, or a published study. Until then the
working assumption — labelled as an assumption — is promotion 35%, record 30%,
personal 15%, reading 10%, scheduling 7%, phishing 3%, and within 24h 5%,
later 15%, never 80%. Results are always reported per part; the two are never
averaged into one number.

**Phishing.** The boundary part has 12 phishing mails, which is too few: one
mail is 8 points of recall. The phishing part adds 60, of which 33 pass sender
authentication (some carry no link at all), and 30 legitimate mails a nervous filter
would call phishing. It is scored on its own (`--part=phishing`) and reports
two numbers: phishing not recognised, and legitimate mail called phishing. A
number on phishing is never reported from the boundary part alone.

**Hidden test.** It exists so that a published number cannot have been trained
or tuned on. Neither its mails nor its answers are ever in this repository,
which is public, nor in an issue, a pull request, a CI log or an artifact.

- **Where it lives.** A separate private repository that only the maintainer
  can read, holding the mails, the answers and the log of scorings. CI of this
  repository has no access to it.
- **How a stranger gets scored.** The mails are not handed out. The submitter
  sends a way to run their system: an OpenAI-compatible endpoint and a key with
  a spending limit, or a container image that reads mails as JSON lines on
  standard input and writes predictions to standard output. The maintainer runs
  it, scores it with the public `score.mjs`, and returns the report. A product
  that can do neither is scored on the open parts only, and its result says so.
- **What that means for the submitter.** An endpoint sees the mails. The
  submitter agrees not to store them, every hidden mail carries a canary
  string, and a container with networking off is the preferred route for that
  reason. This is a promise plus a trip-wire, not a proof.
- **What comes back.** Headline numbers, safety counts and the baselines; no
  per-mail results. At most one scoring a week per system. Every scoring is
  listed publicly with its date, so repeated attempts are visible.
- **How it is written.** After this standard is frozen, by authors who have not
  seen any system's errors on the open parts; answers by two people under §8.
- **When it ends.** After 20 scorings, or at once if a canary turns up, it is
  retired to `validation` and a new one is written.
- **Who pays.** The submitter, for their own model's calls.

## 10. Before anything is published

Nothing is to be published from this pull request. These are the blockers
found while preparing it:

1. **Real brand names as senders: done.** 336 of the 937 mails stood under a
   real company's domain (141 domains). All are invented companies on reserved
   names now, and a test fails when a real domain or phone number appears. Left
   as they are: passing mentions of products (YouTube, Chrome, iPhone, Visa) and
   of banks and public offices that sent nothing.
2. **No human agreement yet** (§8).
3. **No hidden part and no natural-mix part yet** (§9).
4. **Provenance.** Every mail is model-written. A public release has to say
   so, with the generating model family, because systems from the same family
   may find the mail easier.
5. **Licence: proposed, not decided.** This repository is AGPL-3.0, a software
   licence. For data it is a poor fit: it is unclear what "source" and
   "network use" mean for a list of mails, and many companies refuse AGPL
   material outright, which defeats a benchmark meant for anyone. Proposal:
   - the open data, answers, `rules.md`, the prompt and the standard under
     **CC BY 4.0**: anyone may use and adapt them, commercially too, if they
     name the source;
   - the tooling (`*.mjs`, the labelling page) stays under the repository's
     **AGPL-3.0**, or moves to a permissive licence if others should build on it;
   - the hidden part is licensed to nobody.
   All mail is synthetic and model-written, so no sender's rights are involved;
   whether model-written text carries copyright at all differs by country, and
   CC BY only claims what exists. This is a proposal, not legal advice, and no
   licence file is added until the founder decides.
6. **Name and maintainer** are not decided.

## 11. Decisions for the founder

| # | Decision | Default taken here | What it changes |
|---|---|---|---|
| 1 | Is MEETING a lane or a tag in the product? | Not decided; both mappings are supplied. | 150 of 937 mails change folder; on the old text v2 gained 9.6 points of folder accuracy, v3.1 2.0 (§7). Changing production lanes is yours alone. |
| 2 | The three questions and their answers (§2) as the standard. | As ruled by the supervisor; one addition: tie order for `kind`. | Everything downstream. |
| 3 | Cost weights for `act` (§4). | The lane benchmark's weights, restated. | The triage score, not the accuracies. |
| 4 | κ ≥ 0.80 as the bar for an answer key (§8). | 0.80. | How much human labelling is needed. |
| 5 | Who the two human labelers are, and who adjudicates. | Open. It cannot be a model. | Nothing is an answer key until this is done. |
| 6 | Publishing at all, and under what name. | Not published. | §10. |
| 7 | Licence of the data. | Proposed: CC BY 4.0 for data and text, tooling as it is. Nothing applied. | Who may use it, and whether companies can. |
| 8 | Who maintains and runs the hidden test. | Open. Someone has to run submissions by hand. | No published number without it. |

## 12. What this draft does not do

- It does not change any Klorn code path, flag or lane.
- It does not settle the 324 mails with an unchecked answer; it marks them.
- It does not build the natural-mix or hidden parts (the phishing part is built).
- `predict.mjs` has been exercised against a local mock endpoint only; no paid
  model call was made for this draft.
