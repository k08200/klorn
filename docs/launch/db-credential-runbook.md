# The database password, the backup, and the restore drill

Production database: **our own Postgres 17** on the two Oracle Cloud VMs in Tokyo
([own-database.md](../deploy/own-database.md)). Supabase was the host before; what
applied there is [at the end](#supabase-while-it-is-the-way-back).

## Rotating the password

[A new password for the API](../deploy/own-database.md#a-new-password-for-the-api).
Every API is stopped first: an API with the old password only fails.

## Backup

The machine with the primary takes a copy every night at 03:17 UTC
(`copy-out.sh`, started by `klorn-db-copy.timer`):

1. `pg_dump` of the public schema.
2. A restore into a second database, and a comparison of every table with the
   moment of the dump.
3. age encryption, then an upload to the private Oracle bucket
   `klorn-db-backups`. The bucket's rules keep each file 12 days and delete it
   after 13, inside the 14 days the privacy page promises.

A second copy is taken every day by the private repository `klorn-backups`
(source: `deploy/backup/second-copy.yml`). It fetches the newest file from the
bucket, checks it, and keeps it 5 days. It opens an issue when it fails, also
when the machine made no copy that night. `prod-lag-tripwire.yml` fails when the
last good fetch is older than 36 hours.

Only ciphertext leaves the machine. Ask it: `sudo /opt/klorn-db/copy-out.sh check`.

**`db-backup.yml` stays switched off.** It reads Supabase: one run would put old
data into the bucket as the newest backup.

**Setup (once):**

- **`/opt/klorn-db/copy.env` on both machines** (root, mode 600): `AGE_RECIPIENT`,
  the age public key (`age1...`); `UPLOAD_URL` and `LINK_EXPIRES`, below.
- **Private key.** It lives only with the operator, never on a server, in
  GitHub or in the repo. If it is lost, the backups made for it cannot be read by anyone: keep
  a second copy in a password manager, not only on one computer.
- **`UPLOAD_URL` and `LINK_EXPIRES`.** A
  pre-authenticated request for the whole bucket, "Permit object writes" only,
  and its expiry day (`2030-01-31`). Always change the two together. From 30
  days before that day the copy is still stored, then the run fails as a
  reminder.
- **In `klorn-backups`: secret `BACKUP_READ_URL` and variable
  `BACKUP_READ_LINK_EXPIRES`.** The same, with "Permit object reads" and
  "Enable object listing".
- **In this repository: secret `BACKUPS_RUNS_TOKEN`.** A fine-grained token for
  `klorn-backups` only, "Actions: read" and nothing else, for the tripwire.

Oracle shows a link once, when it is made. Anyone who has a link can use it:
keep it only where it is used. With one missing, the run fails rather than
skipping.

**Restore from a nightly backup:**

Get the file, in one of two ways.

- **From the bucket** (up to 13 days back): Oracle console, Buckets,
  `klorn-db-backups`, Objects, then download the file you want. The name holds
  the time it was taken, in UTC.
- **From the second copy** (up to 5 days back), without the console:

  ```bash
  gh run list --repo k08200/klorn-backups --workflow "Second copy" --status success --limit 5
  ```

  ```bash
  gh run download <run-id> --repo k08200/klorn-backups --dir ./klorn-backup
  ```

Then decrypt it:

```bash
age --decrypt --identity /path/to/klorn-db-backup.agekey --output klorn.dump "<path to the .dump.age file>"
```

The dump holds the public schema only, and it re-creates `public`, which
every database already has. Leave that one entry out of the restore list:

```bash
pg_restore --list klorn.dump | grep -v -E '^[0-9]+; [0-9]+ [0-9]+ SCHEMA - public ' > restore.toc
```

```bash
pg_restore --no-owner --no-privileges --exit-on-error --use-list=restore.toc --dbname="<target url>" klorn.dump
```

The decrypted dump is real user data: mail bodies, encrypted tokens and
addresses. Keep it out of the repo directory and delete it once you are done.

**Before an API starts on a restored copy,** run
[`before-start.sql`](../deploy/own-database.md#before-an-older-copy-serves).
Without it held mail and approved actions happen a second time.

**Keep the key honest:**

- **Decrypt drill.** Once a quarter, open the newest backup with the private
  key and run the restore above into a throwaway database. A green run only
  proves the dump was encrypted to *some* key; the drill proves you hold the
  matching one. This is not theory: on 2026-12-24 the runs were green and the
  private key was gone, so none of the stored backups could be opened.
- **Short check, with no plaintext on disk.** After every new key, decrypt one
  whole backup into nothing. `age` checks every block, so an error means the
  wrong key or a damaged file. It does not replace the quarterly restore.

  ```bash
  age --decrypt --identity /path/to/klorn-db-backup.agekey "<path to the .dump.age file>" > /dev/null && echo OPENS
  ```

- **Lost key.** Generate a new pair with `age-keygen`, set the new public key
  as `AGE_RECIPIENT` on both machines, run `copy-out.sh` by hand, and open that backup
  the same day. Older backups stay unreadable; they expire after 14 days.
- **Rotation.** Backups from before the move to Oracle were artifacts of
  this public repository, so anyone signed in could keep a copy. If the private
  key ever leaks, every copy someone saved is readable. Generate a new pair
  with `age-keygen`, set the new public key as `AGE_RECIPIENT` on both
  machines, and treat backups older than the rotation as exposed.

### Manual dump (fallback)

Use this when the nightly copy cannot run. On the primary:

```bash
sudo docker exec -u postgres klorn-db pg_dump -d klorn --schema=public --extension=pg_trgm --no-owner --no-privileges -Fc > klorn-backup.dump
ls -lh klorn-backup.dump
```

A zero-byte file means it failed; read the error rather than continuing.

The dump is real user data: mail bodies, encrypted tokens and addresses.
`*.dump` is gitignored, but keep it out of the repo directory anyway and
delete it once the drill is done.

## Restore drill

A dump you have never restored is not a backup. Restore into a throwaway
local database — production is untouched. Run each block separately:

```bash
docker rm -f restore-test 2>/dev/null
docker run -d --name restore-test -e POSTGRES_PASSWORD=x -p 5433:5432 postgres:17
```

```bash
until docker exec restore-test pg_isready -U postgres >/dev/null 2>&1; do sleep 2; done; echo READY
```

```bash
docker exec restore-test createdb -U postgres testdb
docker run --rm -i --network host --entrypoint pg_restore -e PGPASSWORD=x postgres:17 -h localhost -p 5433 -U postgres -d testdb --no-owner < klorn-backup.dump
docker exec -e PGPASSWORD=x restore-test psql -U postgres -d testdb -c 'SELECT count(*) AS users FROM "User";'
```

`pg_restore` reports one error, "schema public already exists", and counts it as
ignored. The row count is the check that matters.

```bash
cd ~/Downloads/klorn/packages/api
DATABASE_URL="postgresql://postgres:x@localhost:5433/testdb" ./node_modules/.bin/prisma migrate status
```

**This last command is the point of the exercise.** "The dump exists" and
"the app boots on it" are different claims, and it is the second one that
fails during a real incident. `Database schema is up to date!` is a pass.

(This machine has no `npx`; call the local binary directly.)

```bash
docker rm -f restore-test
```

Record the result in `docs/rls-rollout.md`'s prerequisite section — a drill
nobody wrote down gets re-argued the next time someone asks whether restores
work.

## Supabase, while it is the way back

Only as long as the project exists, or after `move.sh to-supabase`: region
`ap-northeast-2`, project ref `wqqjldncizvmandepobc`, through the **session
pooler** (port 5432), the mode Prisma migrations need. The direct host is IPv6
only. After a way back, also revert the commit that switched `db-backup.yml` off:
Supabase's free tier has no backups of its own.

Written after the 2026-08-04 outage, about 40 minutes, which was caused entirely
by doing this in the wrong order.

### Why order matters there

This is what happened on Render, which does not kill the running container
until a replacement is healthy. If you change the password in Supabase
*first*:

1. The old container keeps its old `DATABASE_URL` and keeps calling the
   database — the schedulers alone do this every 30–60s.
2. Every one of those calls is now an authentication failure.
3. Supabase's pooler arms a circuit breaker and refuses **all** new
   connections, including correctly-credentialed ones.
4. The replacement container therefore cannot start.
5. Render keeps the old container alive — go to 1.

A restart does not break this loop, because the old container is the thing
poisoning the gate. Only stopping it does. The same holds on the VM: a
container left running with the old password arms the breaker for the one
that replaces it.

(The app now rides out a short breaker window on its own — `withDbRetry`
treats `ECIRCUITBREAKER` as retryable since #1005 — but do not lean on that.
Following this order means the breaker never arms.)

### Rotating the password there

The API runs on the Oracle VM (docs/deploy/oracle-cloud.md). The steps on the
VM cost a minute or two of downtime.

1. **Stop the update timer, then the API on the VM**, so nothing is holding
   the stale credential. The timer comes first: its script runs
   `docker compose up -d` every 5 minutes, even with `AUTO_UPDATE=off`, and
   would start the API again with the old password. Give the API 30 seconds:
   with Docker's default of 10 it was killed before it had finished
   (2026-12-24).

   ```bash
   sudo systemctl stop klorn-update.timer
   ```

   ```bash
   cd /opt/klorn && sudo docker compose stop -t 30 api
   ```

2. **Supabase → Settings → Database → Reset database password.**
   Copy the new password immediately — it is not viewable again.
3. **`/opt/klorn/api.env` on the VM → `DATABASE_URL`.**
   Replace **only** the password (between `:` and `@`). Leave the username
   `postgres.<project-ref>` alone — the project ref suffix is required by the
   pooler — and keep the parameters after `?`, `connection_limit` included.
4. **Start it again.** `up`, not `restart`: a restart keeps the old
   environment.

   ```bash
   cd /opt/klorn && sudo docker compose up -d api
   ```

5. Verify: open `https://api.klorn.ai/api/health`. You want
   `"db":"connected"` **and a small `uptime`** — a large uptime means you are
   still talking to the old container and nothing was replaced. If the timer
   was running before step 1, start it again
   (`sudo systemctl start klorn-update.timer`).
6. After a way back, also replace the password in the GitHub secret
   `BACKUP_DATABASE_URL`: `db-backup.yml` uses it.

## If the app will not start

Since #1005 the startup path prints its cause before exiting; look for
`[STARTUP] fatal: server did not start —` in the API log
(`cd /opt/klorn && sudo docker compose logs api` on the VM). Before that
change the process discarded the error and exited silently, which is why the
2026-08-04 outage took half an hour to diagnose. If you ever see a bare
`Exited with status 1` with no preceding line, that logging has regressed.
