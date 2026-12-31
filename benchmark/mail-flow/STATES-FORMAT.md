# Sets for the four states, as whole mailboxes over time

The older sets gave the model a ready-made list of open matters, a written summary and the owner's role. The
product has none of these. Here a set is a few mailboxes; each is a row of mails over some weeks, the owner's
own mails included, so that matters begin, change and close. The reader sees only `mails` up to the
moment that is judged, and `owner` (a name). `about`, `matters` and `expect` are for the graders.

```json
{
  "set": "states-1",
  "mailboxes": [
    {
      "id": "b1",
      "owner": "Full Name",
      "about": "who they are; for graders only",
      "zone": "Asia/Seoul",
      "lang": "ko",
      "mails": [
        { "id": "b1-01", "thread": "b1-T1", "at": "2027-03-02T09:12:00+09:00", "dir": "out",
          "from": "Full Name <me@home.example>", "to": "Desk <help@shop.example>",
          "subject": "", "body": "" },
        { "id": "b1-02", "thread": "b1-T1", "at": "2027-03-03T10:40:00+09:00", "dir": "in",
          "from": "Desk <help@shop.example>", "to": "Full Name <me@home.example>",
          "senderCheck": "pass", "automaticHeaders": false, "subject": "", "body": "" }
      ],
      "matters": [ { "id": "b1-M1", "threads": ["b1-T1", "b1-T4"], "joinedBy": "order SD-41877", "text": "one line" } ],
      "expect": [
        { "after": "b1-02", "now": "2027-03-03T10:41:00+09:00", "matter": "b1-M1", "state": "waiting", "ring": false, "situation": 7, "why": "one sentence" },
        { "after": null, "now": "2027-03-09T09:00:00+09:00", "matter": "b1-M1", "state": "mine", "ring": false, "situation": null, "why": "three working days without an answer" }
      ]
    }
  ]
}
```

- `thread`: the mail program's conversation. A reply stays in it; a new mail of a shop about the same order has
  another one.
- `dir`: `in` or `out` (the owner wrote it). `senderCheck` (`pass`, `fail`, `none`) and `automaticHeaders` on `in` only.
- `expect`: one entry after **every** mail for the matter it belongs to, and one for each moment on which a matter
  changes without a mail (`after: null`), with the state that is right **then**.
- `state`: `mine`, `waiting`, `see`, `done`. `matter` is null only for a mail that belongs to no matter that lives
  on (advertising, a newsletter, a code); it still has a state.

## Rules that are settled for these sets

- The state is that of the matter, judged from all its mails up to then.
- Situations 1 to 84 (`situations.mjs`) with their exceptions; the state of the table, not its `send`.
- Nobody but the owner has answered when no `out` mail is there. `waiting` only when the last word that asks for
  something is the owner's and has really gone out, or when the other side has said that it will do something. What the
  table calls `waiting` because the AI would answer (19, 25, 40 when late, 75, 83) is `mine` until an
  `out` mail stands there.
- 6 and 13 (they left something out) are `mine` until the owner has asked for it.
- No answer to the owner's own question or request: back to `mine` after one day when it was urgent, one day before a
  deadline that a mail names, else after three working days (Monday to Friday).
- "I will tell you on Friday": `waiting` until that day is over, then `mine`.
- One conversation is one matter. Two are joined only when a mail of a verified sender carries the same order, case,
  booking or invoice number. The same topic, shop or person alone does not join them.
- Sender check `fail`: `see` with a warning, joined to nothing, no ring. `none`: judged by its content, joined to nothing.
- In doubt between two states: `mine`. `see` only when there is certainly nothing to do, `done` only on a fact.
- `ring`: true only when the owner must act today or tomorrow, when something goes wrong right now, for situations 3, 37, 47, 48,
  or for a code or link in use now. Never for `fail`, never for advertising.
