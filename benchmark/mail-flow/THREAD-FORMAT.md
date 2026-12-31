# Case format with whole mails (sets 7 and later)

As `CASE-FORMAT.md`, but `history` is replaced by the mails themselves, because a product
has them and counts on them:

```json
{
  "id": "m418",
  "situation": 18,
  "variant": "base",
  "lang": "ko",
  "now": "2027-03-09T10:20:00+09:00 (Tuesday)",
  "owner": "Full Name, who they are",
  "settings": "",
  "calendar": "",
  "openMatters": [{ "id": "M1", "state": "waiting", "text": "exchange of the charger, order DK-2093117" }],
  "mails": [
    { "id": "t1", "at": "2027-02-11", "dir": "other", "from": "Shop <order@shop.example>", "text": "whole text of the mail" },
    { "id": "t2", "at": "2027-03-08", "dir": "out", "from": "Full Name <me@home.example>", "text": "what the owner wrote" },
    { "id": "t3", "at": "2027-03-08", "dir": "in", "from": "Desk <help@shop.example>", "text": "what the desk answered" }
  ],
  "mail": { "from": "Desk <help@shop.example>", "senderCheck": "pass", "automaticHeaders": false, "subject": "", "body": "" },
  "gold": { "state": "waiting", "send": "alone", "ring": false, "matter": "M1", "why": "" },
  "reply": { "must": [], "mustNot": [] }
}
```

- `dir`: `out` the owner wrote it in this conversation; `in` the other side wrote it in this
  conversation; `other` any other mail in the mailbox (receipts, other orders, bank mail).
- Oldest first. Texts are real mails: first person, with greetings, names and side remarks,
  one to eight sentences. The new mail is only in `mail`.
