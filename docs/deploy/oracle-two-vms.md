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
   to `/opt/klorn`: `front.sh`, `switch.sh`, `link.sh`, `compose.two.yml` and the
   `Caddyfile`. Write the Caddyfile in place (`cat new > Caddyfile`): it is
   mounted as a single file, and a replaced one is not seen.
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

   a's API has to start once to read them. **That is the last stop.**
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

1. `status` on a. The side that is not live is the one to update.
2. On that side, start the new version. Never `docker compose up` without `api`
   at its end: on b that would start a second Caddy.

   ```bash
   cd /opt/klorn
   sudo docker rm -f klorn-api-1
   sudo sed -i 's/^API_IMAGE_TAG=.*/API_IMAGE_TAG=prod-<SHA>/' .env
   sudo docker compose pull -q api && sudo docker compose up -d api
   ```

   Look twice that this is not the live side: `docker rm -f` does not ask.
   When a is the side that waits, this pull runs beside Caddy, which serves the
   users. Small or full decides when: see
   [Operating rules](oracle-cloud.md#operating-rules).
3. When the container is `healthy`, on a, in `tmux` or `screen`:

   ```bash
   sudo /opt/klorn/switch.sh to <a|b> <SHA>
   ```

   It checks the target, warms it up, moves the background work and then the
   users. Exit 0: done. 1: nothing has changed, or all is as before. **2: look at
   it now**, with the table above.
4. `status`, and `/api/health` from outside.
5. Let the old one run for a while: it is the way back. Then
   `sudo /opt/klorn/switch.sh stop-old`.

## The way back

While the old one still runs: `sudo /opt/klorn/switch.sh to <the old side> <the
old commit>`. It is the same switch, also without a stop. After `stop-old`, start
the old container again (`sudo docker start klorn-api-1`), wait until it is
healthy, then switch.

Back to one VM: make a live, stop b, delete `sides` on a, take
`API_START_ROLE` out of `api.env`, and start a's API once.

## After a restart

- **VM a**: Caddy starts and sends users where its file says, so to b if b was
  live. The line comes up by itself. A container that was stopped stays stopped.
- **The line restarted on b alone**: no answer for up to half a minute, because
  only a can open it again. It does so by itself; run `link.sh check` again
  before anything else.
- **VM b while it is live**: users get errors until its API is up again. It finds
  its own name in the database and goes on as live.
- **Caddy**: no change of side.

## What was tested, and what was not

On 2026-12-30, on test computers with two separate network spaces, 1/8 CPU and
1 GB each, under load: switches there and back, work that hangs, a killed switch,
a broken line, a restart of Caddy. No request failed and no write was lost.

Not tested yet: a real second VM, the orders over SSH, and a real mail that
leaves after a switch.
