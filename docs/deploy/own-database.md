# Our own Postgres on the two VMs

**Status: prepared, not in use.** Until `/opt/klorn-db/` exists on a machine,
production runs on Supabase and [the credential runbook](../launch/db-credential-runbook.md)
is all that applies. Everything here was rehearsed with made-up data only:
`sudo -E deploy/oracle/database/rehearse.sh`.

## What runs where

| | b | a |
|---|---|---|
| Postgres 17 | the primary: every read and write | the standby: follows it |
| API | only during an update, then back to a | at home |
| Reached at | `10.77.0.2:5432` | `10.77.0.1:5432` |

- Both API sides use the same `DATABASE_URL`, also the side on b.
- Nothing of Supabase is needed beyond plain Postgres: one extension (`pg_trgm`)
  and one role that may bypass row security, as today.
- The port is open on the encrypted line ([link.sh](../../deploy/oracle/link.sh))
  only. Oracle's network needs no new rule. TLS and a password on top.
- Postgres has a hard memory limit and no swap (`compose.yml`), so it cannot push
  out the API. The API needs its swap file.

**An API and the primary share b only during a switch, never for days.** After an
update the API goes back to a.

**The copy on a is asynchronous. If b dies, what was saved in the last moment,
normally less than a second, can be lost.** Waiting for a at every save would
close that gap, and would stop Klorn whenever a or the line is down.

## Files

In `deploy/oracle/database/`; `setup.sh` puts them into `/opt/klorn-db`.

| File | For |
|---|---|
| `trial.sh` | can this machine carry it? made-up data, GO or NO-GO |
| `setup.sh` | primary, standby, status, promotion, fence |
| `use-database.sh` | which database the API uses; the way back is one command |
| `move.sh` | the move, and the way back with all data |
| `copy-out.sh`, `klorn-db-copy.*` | the nightly encrypted copy |
| `before-start.sql`, `after-sync.sql` | before an **older** copy serves |
| `rehearse.sh` | all of the above, on one computer |

## Setting up

1. **The encrypted line**: `link.sh`, steps in
   [oracle-two-vms.md](oracle-two-vms.md). On a it only adds a network device. It
   restarts neither Docker nor the API; in the test a download from a running
   container went on while the line came up. `link.sh check` on a must say `OK`.
2. **On both**: `sudo apt-get install -y age`, then `sudo ./setup.sh key`. It prints
   the machine's public key. The private half never leaves the machine.
3. **On b**: `sudo ./setup.sh primary 10.77.0.2 10.77.0.1`
4. **From b to a**, the passwords, and **from a to b**, Supabase's address:

   ```bash
   sudo /opt/klorn-db/setup.sh pack <a's public key>          # on b: prints a sealed text
   sudo ./setup.sh standby 10.77.0.1 10.77.0.2 < pack.txt     # on a, with that text
   sudo /opt/klorn-db/setup.sh pack-source <b's public key>   # on a: prints a sealed text
   sudo /opt/klorn-db/setup.sh source < source.txt            # on b, with that text
   ```

   Only the other machine can open such a text, so it may be copied by hand and may
   be seen. No machine logs in to the other one for the database, and `move.sh`
   needs no SSH.
5. **On both**: `sudo /opt/klorn-db/setup.sh status`. On b it says `copy: streaming`.

The first start on a fetches the Postgres image and copies the database. That
takes processor time from the API for a minute or two: do it in a quiet hour.

Then the nightly copy (below). A database without a copy outside is not ready.

## The move

| | Step | Check before the next one |
|---|---|---|
| 1 | Hours before: `move.sh check`, then `move.sh lock-test`, on b. Neither changes anything ([below](#the-lock-test)) | `READY`; `ALLOWED` and `UNCHANGED` |
| 2 | The nightly backup of today is there | its run is green |
| 3 | Caddy answers "back in a few minutes"; the API still runs and ends its work | a page shows it |
| 4 | Wait a minute, so that held mails leave. Then stop **every** API, on both machines and anywhere else, and the update timer | `docker ps`; the old host is suspended |
| 5 | `move.sh to-own` on b | `SAME on both sides`, then `DONE` |
| 6 | `use-database.sh own` on **both** machines. It changes one line of `/opt/klorn/api.env`, keeps the old file, shows no value | `use-database.sh status`: `our own`, and the same hash on both |
| 7 | Set `DB_SIZE_LIMIT_MB` in both files to what the disk allows: the alarm's default is made for Supabase | |
| 8 | Start the API on a | `/api/health/ready` answers; sign in; a new mail arrives; one mail to yourself leaves once |
| 9 | Caddy sends users again. `copy-out.sh` once by hand | `COPIED` |

Step 5 by itself:

- refuses while a mail is held or being sent, an approved action waits, or an API
  still holds the background work;
- makes Supabase read-only for new sessions, so no forgotten process writes there;
- takes the **full** dump. The lean one of the runbook leaves things out and is
  never used for a move;
- compares both sides: rows and a checksum over every row of every table,
  migration rows included, and indexes, triggers, functions and policies;
- on any failure makes Supabase writable again and says so. Then start the API on
  Supabase as before; nothing was lost.

It costs Supabase traffic of about the size of the uncompressed data, once a try.

### The lock test

Step 5 makes our role on Supabase read-only. Whether Supabase allows that is asked
before, by [lock-test.sql](../../deploy/oracle/database/lock-test.sql):

- one transaction sets it, looks whether it is there, and is **always rolled back**;
- until it is committed no other session sees it, so production writes on;
- it reads and writes no table, waits for nothing longer than 2 seconds, and a
  lost connection rolls it back too;
- at the end it compares the role's settings with those from before.

It cannot show that the pooler gives a **new** session the setting. `to-own` looks
at that itself after the real lock, and its comparison of both sides finds any write.

## An update without a stop, with the database on b

b is a guest house for the API, not its home. One update is two switches:

1. Start the new version on b, `switch.sh to b`. Users are on b for some minutes.
2. Stop the old API on a, start the new version there, `switch.sh to a`.
3. `switch.sh stop-old`: b has its memory and processor back for Postgres.

An API that has just started needs much less memory than one that ran for days,
so b holds the guest and the database together. If the trial on b says NO-GO, do
not do this: keep the database on b and update the API on a with its short stop.

Two small machines carry this. They do not carry a failure without a stop, nor
an API that lives on b.

## The way back to Supabase

After each of these: `use-database.sh back` on both machines, then start the API.

| Situation | Command | What is lost |
|---|---|---|
| No API has started on ours yet | `move.sh unlock-supabase` | nothing |
| Ours works, but we want back | stop every API, `move.sh to-supabase` | nothing: mails, sends and settings since the move go along. A stop as long as the move |
| Ours cannot be read, and neither can the standby | `move.sh unlock-supabase`, then `before-start.sql` with the hour of the move | what Klorn stored since |

In the last case the mails themselves are not lost. What arrived is still in the
person's mailbox and is read again; what was sent is in their Sent folder. Lost
are lanes, corrections, chats, drafts, settings and new accounts since the move.
A Microsoft mailbox, whose token changes with use, may ask to be connected again.

**Decide within a day of the move.** Until then Supabase stays untouched and read-only.
Later the way still exists, but a free project that nobody uses is paused, and
our data may have outgrown it. Then remove the project and its data for good.

## A new password for the API

A stop of a minute or two. Stop the update timer (it would start the API again) and
the API, on every machine, then:

```bash
sudo /opt/klorn-db/setup.sh new-password --api-is-off        # on the primary
sudo /opt/klorn-db/setup.sh pack <the partner's public key>  # on the primary: a sealed text
sudo /opt/klorn-db/setup.sh take < pack.txt                  # on the partner, with that text
sudo /opt/klorn-db/use-database.sh own                       # on both
```

Then start the API and the timer again. No value is shown at any step.

## If b dies

Klorn answers with errors until a person has done this. No machine promotes by
itself: with two of them and no third to ask, a cannot tell a dead partner from a
broken line, and two primaries would each take half of the writes.

1. `sudo /opt/klorn-db/setup.sh status` on a. `line DOWN` and b does not answer.
2. **Fence b.** In Oracle's console: Instances, b, **Stop**, and wait for
   *Stopped*. If b can still be reached, `sudo /opt/klorn-db/setup.sh fence` there
   does it. Without this step do not go on.
3. On a:

   ```bash
   sudo /opt/klorn-db/setup.sh promote --old-is-off   # prints the last change that arrived
   cd /opt/klorn && sudo docker compose stop api
   sudo /opt/klorn-db/use-database.sh own
   cd /opt/klorn && sudo docker compose up -d api
   ```

   If b was live, also send Caddy back to a: `front.sh api:3001 <commit>`.
4. `before-start.sql` is **not** used here: the copy is the last state.
5. When b is back, its Postgres asks a and does not start as a second primary.
   Make it the standby, on b:
   `sudo /opt/klorn-db/setup.sh standby 10.77.0.2 10.77.0.1 --replace-old-data`.
   From then on a is the primary. That may stay so.

If **a** dies, the address and Caddy are gone: see
[oracle-two-vms.md](oracle-two-vms.md). The data on b is complete.

If **both** are gone: a new machine, `setup.sh primary`, the newest outside copy
([runbook](../launch/db-credential-runbook.md#backup)), `before-start.sql`, API.
Lost is what was written since that copy, a day at most.

## The nightly copy

`copy-out.sh` on the primary dumps, restores the dump into a second database and
compares every table with the moment of the dump, encrypts it with the **public**
key, and hands it in. The private key never comes to a machine. Then
`second-copy.yml` in the private repository fetches it.

| Free place | May the machine delete old copies? | Outside Oracle | |
|---|---|---|---|
| Link that only adds to the backup bucket, then fetched by the private GitHub repository | no: it can neither read, list, replace nor delete, and has no right at all on GitHub | the second copy is | **chosen**; exists already |
| A GitHub token on the machine | yes: the right to add releases or artifacts is also the right to delete them | yes | no |
| Cloudflare R2 with a bucket lock | not while the lock lasts | yes | good second choice; one more account to look after |
| Backblaze B2 with a key that only writes | it can hide a file, not destroy it | yes | the same |

Set up `/opt/klorn-db/copy.env` (see the head of the script), then on both
machines (the standby does nothing until it is promoted):

```bash
sudo apt-get install -y age
sudo cp /opt/klorn-db/klorn-db-copy.* /etc/systemd/system/ && sudo systemctl enable --now klorn-db-copy.timer
sudo /opt/klorn-db/copy-out.sh          # by hand, once, on the primary: "COPIED"
```

`db-backup.yml` keeps reading Supabase until its secret is taken away; at the
move switch it off, and let `prod-lag-tripwire.yml` watch the second copy instead.

Once a quarter restore a copy from GitHub, not from the machine.

## Before an older copy serves

After a nightly copy or a way back without the newest data, Klorn does not
remember what it did since. **Before any API starts:**

```bash
psql -v copy_time='<hour of the copy>Z' -f before-start.sql
```

An hour after the start, when every mailbox was read: `after-sync.sql`.

| Would happen again | The step |
|---|---|
| Held mails leave at once (`send-queue.ts`) | failed, outcome unknown |
| Approved actions, sends among them (`action-outbox.ts`) | closed, outcome unknown |
| Half-done archive, delete, spam, block (`mail-action-drain.ts`) | failed |
| Replies nobody approves one by one: mail since the copy looks new (`automation-scheduler.ts`) | off until `after-sync.sql` |
| Phone calls about pushes of the last hour (`phone-escalation.ts`) | off until `after-sync.sql` |
| Reminders and coupons that fell due since (`reminder-scheduler.ts`, `kept-coupons.ts`) | count as sent |
| Briefing, digests, weekly report, pushes for mail of the last hours | may come once more: said, not prevented |
| Auto-tidy of the last day (`auto-tidy.ts`) | harmless: the mail is tidy already |

No step can bring back, so tell people: accounts deleted since are there again
and must be deleted again; consents withdrawn, sessions signed out and passwords
changed since are as before; rotated mail and assistant tokens must be connected
again. Mail cursors are older too; that is safe, mail is only read twice.

For the planned move and for a promotion none of this applies.

## Limits, and what comes after

The processor is full before memory or disk is. The full text search and Today
for a large mailbox cost by far the most.

On a larger Arm machine (A1):

- **Move with `move.sh`-style dump and restore, not by making it a standby.**
  Postgres 17 orders the text index (`pg_trgm`) differently on Arm.
- Then raise together in `postgresql.conf` and `compose.yml`: the memory limit,
  `shared_buffers` to a quarter of it, `effective_cache_size` to half,
  `work_mem`, `max_connections`; and `connection_limit` in `DATABASE_URL`.
- Keep an x86 machine as the place for the copy, not as a standby.

## To change with the move

- `packages/web/src/app/privacy/page.tsx`, `website/dpa`, `website/gdpr` and their
  `ko` and `zh` copies, `apps/mobile/store-pack/privacy-labels.md`,
  `docs/oauth-verification/limited-use-disclosure.md`: they name Supabase and Seoul.
- `CLAUDE.md`, the credential runbook, `oracle-cloud.md`: where production data is.
