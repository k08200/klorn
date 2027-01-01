# Support replies: hand-over to the session that finishes the feature

The founder decided on 12-31 that building features is not the work of the benchmark session. Do not
start from zero: take over branch `claude/lane-benchmark-support-reply`, head `673331be5`, from main
`5b3767553`. The rules and the pass mark stay with the benchmark session.

## What the founder decided

1. Sent alone, without asking: ask again, ask for the answer by mail, late refund, new case number,
   thanks. The note about the AI stands at the end.
2. After it has really gone out, one notice with the text. Thanks: "이 일은 완료되었습니다", and the
   matter is done on Home, through the state Home already has. The others: the answer is awaited.
3. Last confirmations are always sent by a person: "이렇게 보낼까요?" with send, edit, do not send.
4. Personal data is never sent by the AI; the owner is told at once and sends it.
5. Free times and appointments have passed since (sets 37 and 38); see the last section. They come after this feature, behind a flag of their own.
6. Off by default. Switching on is the founder's decision, for all accounts at once.

## What is built

- `packages/api/src/support-reply/`: rules carried over from benchmark `1a3a2ec1c`, sending through the
  existing ledger, send floor, receipt and consent. A reply that lies ready is a `send_email`
  PendingAction. The Gmail thread is checked again at approval and when the outbox sends.
- Notices: bell, open clients, and a phone push with fixed sentences only (no words of the mail or
  the reply). The owner's switch and quiet hours count.
- Flags `SUPPORT_REPLY` and `SUPPORT_REPLY_SEND`, both OFF; the second does nothing without the first.
- One migration, only adding: `AutomationConfig.supportReplies`, default true.

## Checked, and not checked

- By the benchmark session on the head: Biome without errors, API typecheck, 265 tests of the feature.
  29 tests with Postgres were skipped there.
- By the builder: those 29 with a real Postgres, parity on sets 30 and 31 word for word (34 alone, 11
  ready, 75 held), web typecheck, and 3 browser tests before a last small change.
- **Not run:** `pnpm -r build`, a clean full API suite and the browser tests on the head, the other
  Postgres suites, anything with a real mailbox or model. The code has not been reviewed as a whole.

## Left to do

- A test that the thanks closes the matter (`sweep.ts`, `setCustomerReplyDone`). On Gmail it acts only
  while that feature's own flag is open.
- Home's "waiting on" list (`sent-messages.ts`) has no done state and may still show the desk.
- Editing needs `UNIFIED_HOME`; the old `/inbox` page has no edit button.
- A browser test for the settings row.
- Desks are recognised by address or name only: 113 of 120 mails of the sets. The rest get no notice.
- Gmail only. Long threads and mails with attachments get a notice without a reply.

## First: carry over the rules that passed

The branch holds the rules of benchmark `1a3a2ec1c`. Those that passed sets 32 and 33, with only what
the product has, are of `cdae95379`. Until they are carried over, the pass does not hold for the
branch, and `SUPPORT_REPLY_SEND` stays off.

- `git diff 1a3a2ec1c cdae95379 -- benchmark/mail-flow/reply-plan.mjs benchmark/mail-flow/send-alone.mjs`
  shows the change: seven small repairs in checks. The questions to the model are the same.
- Extend the parity test to sets 32 and 33 with `answers/set-32.json` and `set-33.json`. Expected: 20
  and 14 sent alone, none that must stay.
- The model is shown the owner's name only, `none` for open matters, and of another mail the address
  only. The branch does this already. Keep it so.

After that the rules are frozen. A change to a reply, a check or a question makes two new paid sets due.

## Open for the founder

- Consent: as built, a reply goes alone only to a contact that the owner has allowed, and only in the
  AUTO mode. New desks have no such consent, so nearly everything lies ready.
- Many real desks mark their mails as automatic; those are held.
- Free accounts get nothing once the paywall is on.
- Whether a reply sent alone waits a moment, so that it can be taken back.
- The wording of titles, settings and cards, in three languages.

## Coming, not to be carried over yet

`tidy.mjs` and the changes named in the README under "What real support mail has" are written and tested with made-up
mail, but have not met the pass mark. When they have, `tidy({ mail, mails })` belongs right after the conversation is
loaded, before the first check and the prompts, and its result is what both see. The checks before every send must use it too.

Two limits of the branch are worth a look with real mail: a conversation is left unread when one mail has more than
6,000 signs (some desks repeat the whole history in every mail, without the marks of a quote), and a desk that marks its mails as automatic is held.

`personal.mjs` (what each person lets the AI send, learned from what they do) is attached on `claude/lane-benchmark-reply-growth`,
made from `feat/support-replies` at `d45439c43`: one commit, `843701fbe`, to take over as it is. It has no switch of its own and works for
every account (the founder, 2027-01-01: "절대 뭐 기본은 꺼짐 이딴건 없음"). It only narrows; consent for the contact stays before it.

Learning of the lanes is on `claude/lane-benchmark-self-growth`, made from `main`: rules learned from a person's corrections act by
themselves and stop at the first objection, and the three learning switches are on by default.

## Free times and appointments, for a later step

They met the pass mark on 2027-01-02 (sets 37 and 38, rules of commit `e4a9bf465`, frozen like the others). They are not
in the branch: its code refuses both kinds (`NOT_PASSED`).

- `offer_times` is sent alone, `confirm_time` always lies ready for a person, with `besideAppointment` beside it.
- Files: `calendar.mjs`, `limits.mjs`, the calendar parts of `reply-plan.mjs`, and in `mail-flow-plan-prompts.ts` the timed
  prompts and `LIMITS_SYSTEM`. `mail-flow-plan-bench.ts`, `one()`, has the order: checks, two readings with `timed` true,
  checks, for `offer_times` the third reading and `keepLimits`, the finished text. No last reading for these two kinds.
- **With `timed` true the two readings get other questions than in the version for support desks.** The support replies
  passed with `timed` false. So ask the timed questions only where a time is asked for (and decide that by code or a reading
  of its own), or test the support replies anew.
- It needs the owner's time zone, working hours with the days of the week, days off, and every calendar entry with place and
  guests. Without working hours that the owner has set, nothing may be offered: a default would offer evenings or Saturdays.
- Free times already offered to somebody else are kept for three days (`offered`): the product has to store them.
- The tests were about people the owner knows, in a conversation they have written in, not only support desks. Who may be
  answered alone there is the founder's to decide; so far they have allowed about three free times.
- Three calls a mail, about $0.0022 (3.3 won).

## Short hand-over of the learning (2027-01-01, asked for by the supervising session)

1. Measured on unseen mail: nothing. Neither commit has met real or unseen corrections. `personal.mjs` was simulated with five made-up people.
2. Lanes, `910c33fae` and `ba8175c59`: take both. The second is a Postgres test from a correction to the lane of a new sender.
3. Replies, `843701fbe`: 428 support-reply tests pass, the Postgres ones too. The rest of the suite was not run there.
4. Red: `attachment-extract-isolated.test.ts` (heap), only while three parts of the suite run at once. Alone 9 of 9 pass.
5. Three older tests were changed: two now switch engagement facts off, one leaves the daily learning job out.
6. Look at before shipping: word rules (five mails, three senders), whose numbers are a judgement and not a measurement.
7. `SENDER_TRAITS_IN_JUDGE` and `CONTACT_ENGAGEMENT_IN_JUDGE` put more facts into the prompt. Their effect on lanes and cost is not measured.
8. The founder wants all of it on for every account, with no "off by default" (2027-01-01). A switch that says `false` in the Render dashboard would still win.
9. No PR was opened for either, and none will be from here.

## Later the same day: what changed for whoever takes it over

- Replies: take **both** commits of `claude/lane-benchmark-reply-growth` (`843701fbe` and the one after it). The second one replaces
  the 30-day pause: it learns what was wrong and goes on. 430 support-reply tests pass, those on Postgres too. Missing: the
  question "why not?" after a refusal (`WHY_NOT` in `person.ts`, three languages); without it a refusal counts as "it was not right".
- The founder does not want learning on the old lanes to be the answer. It belongs to the four states: `learn-states.mjs` is pure and ready
  to be taken over with them (`stateFor`, `toAsk`, `QUESTION`, `LEARNED`). It needs one table of lessons
  (account, address, situation, signs, state, time), two ways in (the answer in the notice, a move), and `unsure` from two readings that differ.
- `letter.mjs` goes with the next version of the reply rules, after a test on unseen mail.

## The learning on the four states' own code (2027-01-01)

1. Four states: branch `claude/lane-benchmark-states-learn`, commits `d72d2490a` and `21c3c9e08`, on top of `d1d4cf711`. Replies: `c2fa09ada` on top of `843701fbe`.
2. In: a move (`POST /:id/state`, already there), also "mine" said of mail that is mine. Out: state and reason (`learned:…`, in words by `whyLine`). New files `learning.ts` (pure) and `learning-words.ts`; `learned.ts` rewritten; the seam is `settleMatter`, `moveMatter`, `whyLine`.
3. It replaces a fault: a move of a mail that had been placed by learning kept the reason "learned" and taught nothing, so the same error came back for ever. A learned move could also put away a matter that was still open.
4. Bounds: never put away by learning are warnings, mail that rings, safety and money, what is still open, and mail that asks or names money or a day when the moved one did not. Somebody the user writes to goes to "see" only by a move about that person, never to "done". Codes ring, so they stay as they are.
5. "Done" on mail that was theirs to do teaches nothing: it says that it was done.
6. Needed from you, screens and routes: the question in a notice (`questionsToAsk`, which needs how many were asked today; the answer is the move); the list (`learnedThings`), forgetting a line (`forgetLearned`), and "not like this" on a mail (`takeBackLearned`). Undo of a move already takes back its lesson.
7. Needed from you, schema, not urgent: a table of lessons. Now a matter holds only its last one, packed into `movedReason`, and a conversation whose sender changes carries the lesson to the new sender.
8. Mail placed by the backfill teaches nothing when moved: it has no situation.
9. Measured on unseen mail: nothing of this. Simulated only: five made-up tastes, twenty years each, at most 1 in 100 wrong in the last three months. Tests: 343 pass with Postgres, types clean.
10. Brought onto `ec22af376` by a merge on the same branch: the answer to "이 메일은 어디에 두면 될까요?" teaches now, "unsure" and "unread" as one doubt, for that address and after two answers. Whole suite: 4 tests fail, all four on `d1d4cf711` too, none of them in the learning: attention-calendar-visibility (`mail-state/backfill.ts` not classified), attention-snooze and email-list-timing (old expectations), purge-user-data (`mailMatterThread` not named in the deletion of a user's data; look at this one first).
11. Yes to a table of lessons, when the schema is touched next: one row per move (user, address, kind, signs, state, time). The packed `movedReason` works until then.
