# Two Oracle VMs: update without a stop

**Status: prepared, not in use.** One VM serves `api.klorn.ai`; the second does
not exist yet. While `/opt/klorn/sides` is absent, [oracle-cloud.md](oracle-cloud.md)
is all that applies.

What the API itself does in a switch is in [no-stop-update.md](no-stop-update.md).
This page is about the two machines: how they are joined, which one is live, and
what to type.

## The two sides

| | a | b |
|---|---|---|
| VM | the first, with the address `api.klorn.ai` points to | the second |
| Runs | Caddy, always, and an API | an API only |
| Its API is reached at | `api:3001` (Docker's own network) | `10.77.0.2:3001`, through the line |
| Open to the internet | 22, 80, 443 | 22 |

Between two updates one API runs, on a or on b. During an update both do. Users
always arrive at Caddy on a. **If VM a is down, so is the API, also when b is
live**: the second VM takes away the stop of an update, not that of a failure.

Both VMs are VM.Standard.E2.1.Micro. Always Free has two of them and 200 GB of
storage; this uses two and about 100 GB. Nothing else free may be added in x86.

## Which one is live

On a:

```bash
sudo /opt/klorn/switch.sh status
```

```
a (api:3001): stopped
b (10.77.0.2:3001): live
users go to: 10.77.0.2:3001
```

Healthy is: **exactly one `live`, and users go to that one's address.** The other
says `standby`, `stopped`, or `no answer` once its container has been stopped.
From outside, `https://api.klorn.ai/api/health` shows the commit and the role of
the one that answers.

| What it shows | What it means | What to do |
|---|---|---|
| one `live`, users go to it | normal | nothing |
| one `live`, users go to the other | requests work, both use one database, but new code may not be what users see | `sudo /opt/klorn/front.sh <address of the live one> <its commit>` |
| no `live`, both answer | nobody pulls mail or sends held mail | `/take-over` on the one users go to ([how](no-stop-update.md#the-orders)), then `status` again |
| the one users go to: `no answer` | the API is down | start its container; for b also `sudo /opt/klorn/link.sh check` on a |

Two `live` cannot happen: one row in the database names the live one.

## Set up the second VM

Once. Nothing here touches the running API, except step 5.

1. **Create it** like the first: VM.Standard.E2.1.Micro, marked Always
   Free-eligible, same VCN and subnet, same SSH key, default boot volume.
2. **Bootstrap it**
   ([step 4](oracle-cloud.md#4-bootstrap-the-vm)). On a, copy only the new files
   to `/opt/klorn`: `front.sh`, `switch.sh`, `link.sh`, `sides.sh`, `mend.sh`,
   `roles.py`, `compose.two.yml` and the `Caddyfile`. Write the Caddyfile in place (`cat new > Caddyfile`): it is
   mounted as a single file, and a replaced one is not seen.

   Caddy can be told in two ways which side answers. With the Caddyfile alone it
   has to load it anew at every switch. With the file `front/to` it only reads one
   word at every request, and no connection is closed. For that, once, when
   `/opt/klorn/sides` is written (it names the two right words): put
   `COMPOSE_FILE=compose.yml:compose.two.yml` in `.env`, make Caddy's container
   anew inside a stop (`docker compose up -d --no-deps caddy`), then
   `sudo /opt/klorn/front.sh way file`. The way back at any time, without a stop:
   `sudo /opt/klorn/front.sh way reload`. After a new Caddyfile the way has to be
   chosen again, because the file in the repository names VM a.
3. **The line.** One rule in the VCN's security list: UDP, destination port
   51820, source **a's private address with /32**, never `0.0.0.0/0`. Then:

   ```bash
   sudo /opt/klorn/link.sh key                                  # on both; prints the public half
   sudo /opt/klorn/link.sh up b <a's public key> <a's private address>   # on b, first
   sudo /opt/klorn/link.sh up a <b's public key> <b's private address>   # on a
   sudo /opt/klorn/link.sh check                                # on a: OK 10.77.0.2
   ```

   The private keys are made on the VMs, stay there and are never shown.
4. **a gives b orders over SSH, through the line.** On a, as root:

   ```bash
   sudo ssh-keygen -q -t ed25519 -N '' -f /root/.ssh/klorn-b
   printf 'Host klorn-b\n  HostName 10.77.0.2\n  User ubuntu\n  IdentityFile /root/.ssh/klorn-b\n  IdentitiesOnly yes\n  StrictHostKeyChecking accept-new\n  ConnectTimeout 8\n' | sudo tee -a /root/.ssh/config
   ```

   On b, add the public half to `/home/ubuntu/.ssh/authorized_keys` with
   `from="10.77.0.1"` before it. Whoever is root on a is then root on b: both
   hold the same secrets anyway.
5. **Settings.** b gets a's `api.env`, copied from VM to VM and never through a
   PC or a log. On both, `connection_limit=6` in `DATABASE_URL` (6 + 6 + one
   migration + one backup stay under the pooler's 15), and:

   | File | a | b |
   |---|---|---|
   | `api.env` | `API_START_ROLE=live`, for the first start only, then `standby` | `API_START_ROLE=standby` |
   | `api.env` | `API_WARM_UP_USER_ID`, unless `ROLLOUT_COHORT_USER_IDS` names somebody | the same |
   | `.env` | `COMPOSE_FILE=compose.yml:compose.two.yml` | the same, and `API_BIND=10.77.0.2` |

   `sudo python3 /opt/klorn/roles.py first api.env .env` writes a's column and
   `... roles.py b api.env .env` b's (both in `/opt/klorn`; `check` only looks).
   a's API has to start once to read them. **That is the last stop.** Once it is
   healthy, `roles.py after api.env .env` on a: from then on both files say
   `standby`, and a container that is made anew waits until it is told to work.
6. **The sides file**, on a, `/opt/klorn/sides`:

   ```bash
   A_BOX=klorn-api-1
   A_AT=api:3001
   A_RUN=
   B_BOX=klorn-api-1
   B_AT=10.77.0.2:3001
   B_RUN="ssh -o BatchMode=yes klorn-b"
   ```

   From now on `update.sh` refuses on a, so that nobody stops the live one with it.
   On b, make an empty `sides` for the same reason.

## An update

Before it: CI and the image for that exact commit are green, and the CI step
"The old version survives new migrations" did not find a planned stop. A planned
stop goes the [old way](oracle-cloud.md#deploying).

On a, in `tmux` or `screen`:

```bash
sudo /opt/klorn/sides.sh to <SHA>
```

It starts the version on the side that waits, with the migrations it brings,
waits until that side is healthy, and calls `switch.sh`: warm-up, the background
work, then the users. At the end it shows what each side really runs. Exit 0:
done. 1: nothing has changed for the users. **2: look at it now**, with the table
above.

When a is the side that waits, the image is fetched beside Caddy, which serves the
users. Small or full decides when: see
[Operating rules](oracle-cloud.md#operating-rules).

Let the old one run for a while: it is the way back. Then
`sudo /opt/klorn/switch.sh stop-old`.

## The way back

**The version.** While the old one still runs: `sudo /opt/klorn/switch.sh to <the
old side> <the old commit>`. It is the same switch, also without a stop. After
`stop-old`, or when the new version does not work any more:
`sudo /opt/klorn/sides.sh to <the old commit>`. When nobody says that it is live **and** the users really get errors, three times
in a row, it stops the broken side and starts the other one. While the users are
served it refuses: a line that hangs for a moment must not stop a healthy side.

**A switch.** `sudo /opt/klorn/sides.sh set NAME=false`. Never edit one `api.env`
by hand: the switch would come back with the next change of side. The order writes
both files, makes both containers anew, one after the other without a stop, and
asks both what they have. Both sides run the live version afterwards. When the
new word breaks the start, both files are put back and the live side is not touched.
When the other side cannot help at all, nothing is done. Only for a brake (`false`,
`off`) there is a way then, with a short stop, on the live side alone:
`sudo /opt/klorn/sides.sh set NAME=false here`. Exit 3 says that the other side
still has to follow.

```bash
sudo /opt/klorn/sides.sh show NAME        # what both really have
```

**Back to one VM:** make a live, stop b, delete `sides` on a, take
`API_START_ROLE` out of `api.env`, and start a's API once.

## A migration that failed

The new version does not get healthy, `sides.sh to` stops it again, looks for the
mark, names the migration and ends with 2. The users notice nothing: the other side goes on. But the mark in the
database blocks **every** later start, also of the version before. So take it away
at once, on either VM:

```bash
sudo /opt/klorn/mend.sh                   # which one: FAILED <name>
sudo /opt/klorn/mend.sh back <name>       # only if nothing of it is in the database
sudo /opt/klorn/mend.sh                   # must say: none
```

A migration that is at work right now looks the same in the database. `mend.sh`
therefore refuses while Prisma holds its lock or an API is starting. On b it cannot
see a's container, so use a when you can.

Prisma sends a file as one transaction, so nothing of it stays, unless the file
says `CONCURRENTLY` or has its own `BEGIN` and `COMMIT`. Do not restart anything
before it says `none`. Then find the reason (most often a lock that somebody held)
before the version is tried again.

## After a restart

- **VM a**: Caddy starts and sends users where its file says, so to b if b was
  live. The line comes up by itself. A container that was stopped stays stopped.
- **The line restarted on b alone**: no answer for up to half a minute, because
  only a can open it again. It does so by itself; run `link.sh check` again
  before anything else.
- **A container that is made anew** (`docker compose up`) has a new name and waits,
  also when it was live. Use `sides.sh`, which gives it the work again.
- **VM b while it is live**: users get errors until its API is up again. It finds
  its own name in the database and goes on as live.
- **Caddy**: no change of side.
- **The word in `front/to` is wrong or missing** (somebody wrote it by hand, a full
  disk): reads wait, writes get an error. `sudo /opt/klorn/mend.sh` puts back the
  side that says it is live, and says so. No restart is needed.

## What was tested, and what was not

On 2026-12-30, on test computers with two separate network spaces, 1/8 CPU and
1 GB each, under load: switches there and back, work that hangs, a killed switch,
a broken line, a restart of Caddy. No request failed and no write was lost.

Not tested yet: a real second VM, the orders over SSH, and a real mail that
leaves after a switch.
