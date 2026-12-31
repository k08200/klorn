# Profile photos

Status: built behind `PROFILE_PHOTOS_ENABLED` (default OFF). Founder order of
2026-12-30, made precise on 2026-12-31: photos work as in a company's own chat.
They exist only between people of companies on the team plan. Each person chooses:
only my company, people of other such companies too, or not at all.

## Who sees a photo

A **company** here is an organization with an active (or trialing) team
subscription, while `TEAMS_ENABLED` is open (`company.ts`). Everyone in it counts,
with or without a seat: the company is the customer. Someone outside such a
company has no photo setting, shows no photo and sees none.

Two levels, both read on every request (`sharing.ts`), so a change, a leave, a
removal or an ended plan counts on the next read and nothing is rewritten.

| | Set by | Values | Default |
|---|---|---|---|
| Company limit, `Organization.photoSharing` | the owner, audited as `settings.changed` | nobody, company, other companies too | company |
| Own choice, `ProfilePhoto.sharing` | the person | the same, never wider than the limit | company |

- The widest value is stored as `KLORN`. It means people of other companies on the
  plan, never someone without one.
- Raising the limit widens nobody by itself: a person who never chose stays at
  "company".
- A choice counts only in the organization it was made in (`sharingOrgId`), so
  nobody goes on sharing widely after changing companies. "Nobody" counts
  everywhere.
- When the plan ends or the person leaves, the photo is shown to nobody and stays
  stored. Its owner still finds it in Settings and can remove it; it is shown
  again when the company's plan is active again.

## When a sender's photo is answered

`POST /api/profile-photo/senders` takes up to 50 mail ids and answers in one
response, with a fixed number of queries (`sender-photos.ts`). All must hold:

1. The mail is the asking user's own and is not in spam.
2. `EmailMessage.dmarcPass` is `true`. No verdict is not a pass, so Outlook, IMAP
   and older mail show initials.
3. Exactly one person has proven to own the From address. An address two
   accounts hold (a shared mailbox) is no single person's face. The asking user's
   own address does not count: a website's contact form often sends from it under
   the visitor's name.
4. Both are in a company on the team plan, and the person's choice, under their
   company's limit, includes the asking user.
5. The mail carries no caution (`mail/mail-caution.ts`, `cautionedAmong`).

Anything else is absent without a reason, so the answer never says whether an
address uses Klorn. The route is limited per user.

DMARC proves the domain, not the person: someone with control of a company's
mail server can still send as a colleague. That is the limit of every mail
client that shows a verified sender.

### What proves an address (`proven-addresses.ts`)

Counts: the verified sign-in address, the primary and linked Google accounts,
the account's Klorn address, and a mailbox opened with a password at a provider's
own server when the address is on that provider's own domain (`naver.com`,
`icloud.com`, …).

Does not count:

- **Generic IMAP.** The person names the server too, so theirs would accept any
  address as a login.
- **Outlook.** The stored address is Graph's `mail`, which an administrator of
  any Microsoft tenant can set to someone else's address. To count it, the link
  has to store that `userPrincipalName` (a verified domain) is the same address.
  Until then an Outlook user's photo shows only on their sign-in address.
- A mailbox that needs reconnecting.

Where the web shows it: the people strip and the sheet on Home, the mail table
and the open mail (the phone's mail rows have no face), all through
`packages/web/src/components/ui/sender-face.tsx`. Someone the user waits for has
sent nothing to prove, so their face stays initials.

A photo says "this address proved who holds it", not "this is what the holder
looks like": anyone can upload any picture.

## The picture

- The browser crops, resizes (at most 256 px, square) and re-encodes to WebP or
  JPEG of at most 64 KB. The server does no image work.
- The server reads the container (`image-check.ts`): type by content, square, 32
  to 256 px, not animated. It also leaves out every metadata segment and anything
  after the image, so place data cannot arrive from another client either.
- Kept in the `ProfilePhoto` row (`bytes`; a CHECK holds the 64 KB). No bucket,
  key or other service is needed. Every query that decides who may see a photo
  leaves the bytes out; `photo-store.ts` reads them in one query, only for the
  photos that will be shown and the client does not hold, with a 4 MB cache in
  process. Pictures travel only inside authenticated answers
  (`private, no-store`); no URL leads to one.
- The web app keeps answers in memory for five minutes and stores nothing. A
  screen that is already open can show a photo for up to that long after it was
  hidden or removed; the server stops answering it at once.

## Deletion

Replacing and removing are one statement on the row. Account deletion and data
wipe delete the row. `GET /api/user/me/export` holds the picture and the choice.

## Before turning it on for everyone

1. The migration `20261230120000_profile_photo` applied before the code.
2. `TEAMS_ENABLED` and the team prices (`pricing-tiers.md`): until a company can
   subscribe, nobody has a photo setting.
