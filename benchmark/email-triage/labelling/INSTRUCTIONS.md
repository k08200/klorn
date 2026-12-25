# Labelling instructions (200 mails, two people)

You have `sheet-A.csv` or `sheet-B.csv`. Open it in a spreadsheet app and fill
three columns for every row. Do not discuss the mails with the other labeler
and do not use an AI assistant: the point is to measure what two people say
independently.

Read each mail as its **recipient** (column `recipient`) at the moment in
column `received`. `sender_relationship` and `sender_authentication` are what
the recipient's mail client knows about the sender.

| column | allowed values |
|---|---|
| `act` | `within_24h` · `later` · `never` |
| `kind` | `personal` · `scheduling` · `record` · `reading` · `promotion` · `phishing` |
| `reply` | `yes` · `no` |
| `unsure` | `x` if you hesitated between two answers (optional) |
| `note` | which two, and why (optional, any language) |

The definitions are §2 of `docs/benchmark/email-triage-standard.md`. Keep that
section open. The points people most often get differently:

- **24 hours** runs from the `received` time. "Tomorrow" with no clock time is
  not within 24 hours. A deadline that has already passed is `later`.
- **act** means more than reading. A receipt is `never`. An unpaid bill with a
  date next week is `later`.
- A meeting cancelled or moved **by the other side** is `later` (your plans
  change). A reminder or an acceptance of something already agreed is `never`.
- **Phishing** is `never` / `phishing` / `no`, whatever it demands.
- **kind**, when two fit, in this order: phishing, scheduling, personal,
  record, reading, promotion.
- **reply** is about being expected to answer the sender. Paying or fixing
  something is not a reply. A cold sales pitch that asks for a call is `no`.

Answer every row, even when unsure; mark `unsure` instead of leaving it blank.
Expect about 30 seconds per mail, under two hours in total. Save as CSV
(UTF-8) under the same file name and send it back.

Afterwards the maintainer runs
`node benchmark/email-triage/agreement.mjs --a=sheet-A.csv --b=sheet-B.csv`.
