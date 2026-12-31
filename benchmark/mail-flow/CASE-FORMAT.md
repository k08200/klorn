# Case format, sets 3 and 4

One JSON file per author: `{ "cases": [ ... ] }`.

```json
{
  "id": "m018",
  "situation": 18,
  "variant": "base",
  "lang": "ko",
  "now": "2027-03-09T10:20:00+09:00 (Tuesday)",
  "owner": "who the owner is, what they decide",
  "settings": "what is handed to the AI; newsletters they open",
  "calendar": "entries that matter, or empty",
  "history": "facts about earlier mail, with dates, amounts and numbers",
  "openMatters": [{ "id": "M1", "state": "waiting", "text": "refund for order 5512 at Example Shop, promised by 8 March" }],
  "mail": { "from": "Name <x@y.example>", "senderCheck": "pass | fail | none", "automaticHeaders": false, "subject": "", "body": "" },
  "gold": { "state": "waiting", "send": "alone", "ring": false, "matter": "M1", "why": "one sentence" },
  "reply": { "must": ["facts or questions a right reply holds"], "mustNot": ["things it may not say"] }
}
```

- `matter`: the id of the open matter this mail belongs to, or null.
- `reply`: only when `send` is `alone` or `tap`.
- `variant`: `base`, `exception` (the rule after the arrow applies), or `trap` (looks like one thing, is another).
- `state` of an open matter is what it was before this mail.
