# Labelling instructions (200 mails, two people)

Open `label.html` in a browser on a computer (it works offline, in Korean or
English), pick your letter, answer with the buttons or the keyboard, and press
"파일 저장" / "Save file" at the end. It writes `sheet-A.csv` or `sheet-B.csv`;
send that back. Answers are kept in that browser, so you can close the page and
go on later. On a phone, open it in a real browser: a file preview may not run
the page.

![The labelling page](label-page.png)

Do not discuss the mails with the other labeler and do not use an AI
assistant: the point is to measure what two people say independently.

Read each mail as its **recipient**, at the moment it arrived. The page also
shows what the recipient's mail client knows about the sender. The saved file
holds one row per mail:

| column | allowed values |
|---|---|
| `act` | `within_24h` · `later` · `never` |
| `kind` | `personal` · `scheduling` · `record` · `reading` · `promotion` · `phishing` |
| `reply` | `yes` · `no` |
| `unsure` | `x` if you hesitated between two answers (optional) |
| `note` | which two, and why (optional, any language) |

The 24 hours run from the `received` time. The rules:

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

Answer every mail, even when unsure; mark `unsure` instead of leaving it blank.
Expect about 30 seconds per mail, under two hours in total.

Afterwards the maintainer runs, from the repository root,
`node benchmark/email-triage/agreement.mjs --a=<path>/sheet-A.csv --b=<path>/sheet-B.csv`.
