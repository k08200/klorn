# Checklist

Behind `CHECKLIST_ENABLED`, default OFF. Code: `packages/api/src/pim/checklist/`,
`packages/api/src/routes/checklist.ts`, `packages/web/src/app/today/checklist/`.

## The model

An item is a `Task` row. There is no second table for promises: a confirmed
`Commitment` the user owes gets one `Task` (`Task.commitmentId`, unique), and
settling either settles the other. An unconfirmed one is only a suggestion.

What the person set is a wall-clock time (`dueLocal`, `remindLocal`). The
instants (`dueDate`, `remindAt`) are worked out from it in their zone, and again
when the zone changes. "In one hour" is a fixed instant and has no wall clock.

`remindAt` is the only thing that rings. It is cleared in the transaction that
writes the bell row, so an item rings at most once for each time set. If the
server dies between that commit and the push, the phone stays silent and the bell
row remains: a missed ring, never a double one. The full rules are at the top of
`ring.ts`.

## Not shared yet: how an assignee fits later

Company tasks need the team features, which are off. Nothing here shares an item.
When they are on, the same table takes it with columns that are only added:

| Column | Meaning when null |
|---|---|
| `assigneeId` (User, `onDelete: SetNull`) | The owner does it, as today. |
| `organizationId` (`onDelete: SetNull`) | Private to the owner, as today. |

Every row that exists then is already right, so there is nothing to backfill and
an older server still reads the table correctly.

What the code has to change, all in one place each:

- **Who is notified**: `assigneeId ?? userId` in the ring's claim and in the
  morning line. The dedupe key is unique per user and names the item and time, so
  handing an item over cannot ring twice for one person. An older server would
  still ring the owner: turn sharing on only when every server runs the new code.
- **Whose clock**: `dueZone` already stores the zone a time was set in. The zone
  sweep must follow the person who is notified, not the owner.
- **Who may see and change it**: every query filters on `userId` today. Widen it
  to the assignee in `items.ts` only, with a membership check on every request.
- **Work or Personal**: a shared item is always Work. A Personal item cannot be
  assigned.
- **The mail**: `sourceEmailId` points into the owner's mailbox. An assignee gets
  the item's title and never the mail, its subject or its sender, unless the owner
  shares them.
- **Promises**: a promise's item can be assigned, but only its owner settles the
  promise.

To decide then: what happens to a shared item when its owner deletes their
account. Today it goes with the account.
