# Serving api.klorn.ai from an Oracle Cloud Always Free VM

Decision (founder, 2026-12-18): move the API (`packages/api`) off Render onto
an Oracle Cloud Infrastructure (OCI) **Always Free** VM, so that hosting costs
nothing. The database followed on [DATE OF THE MOVE]
([own-database.md](own-database.md)), the web app stays on Cloudflare
Pages, and the API keeps its name, **`api.klorn.ai`**.

**Status: live since 2026-12-24 11:40 UTC**, on the
[fallback Micro](#fallback-vmstandarde21micro). Render is suspended, not
deleted. Read [Operating rules](#operating-rules) before
the next deploy. This page is the runbook. The files it uses are in [`deploy/oracle/`](../../deploy/oracle/), and the image is built by
[`deploy-api-oracle.yml`](../../.github/workflows/deploy-api-oracle.yml).

## What runs where

| Piece | Before | After |
|---|---|---|
| API | Render free web service, Singapore | OCI VM.Standard.A1.Flex (Arm), Tokyo; VM.Standard.E2.1.Micro (x86) while A1 capacity is out ([fallback](#fallback-vmstandarde21micro)) |
| TLS for the API | Render's Cloudflare edge | Caddy on the VM, Let's Encrypt |
| API image | built by Render from `main` | built and boot-tested by GitHub Actions for arm64 and amd64, each on a native runner, and published as one multi-arch tag; an announced deploy pins a `prod-<sha>` tag on the VM |
| Database | Supabase, Seoul | our own Postgres on the two VMs ([own-database.md](own-database.md)) |
| Web app | Cloudflare Pages | unchanged |

Tokyo is closer to the Seoul database than Singapore: roughly 30–35 ms a round
trip against 70 ms. Both are estimates; measure from the VM in step 7.

## Why this costs nothing, exactly

- **The account stays a Free Tier account. Never press "Upgrade to Pay As You
  Go".** Oracle's sign-up documentation says the card is not charged unless
  you upgrade. On a Free Tier account, going past an Always Free limit is
  refused or stopped; it is never billed.
- The card check at sign-up is a temporary authorization, not a charge. Oracle
  says the bank removes it, typically within three to five days.
- Oracle rejects PIN debit cards, virtual, single-use and prepaid cards. Use a
  regular credit card.
- This setup uses a fraction of the Always Free allowance:

| Resource | Always Free allowance (2026-12) | This setup |
|---|---|---|
| Arm compute (A1) | 2 OCPU and 12 GB in total | 1 OCPU, 2 GB |
| x86 compute (E2.1.Micro), fallback only | two instances, each 1/8 OCPU and 1 GB | one instead of the A1; the second is for [updates without a stop](oracle-two-vms.md) |
| Block storage | 200 GB in total, boot volumes included | one 50 GB boot volume |
| Outbound data | 10 TB a month | a few GB a month |
| Public IPv4 | one ephemeral address per instance | one |

The A1 allowance was cut from 4 OCPU / 24 GB to 2 OCPU / 12 GB in June 2026,
and instances above the new limit were stopped. Sizing far below the limit is
deliberate: a further cut is less likely to touch a 1 OCPU / 2 GB instance.

## The idle rule, and why this setup does not trip it

Oracle's [Always Free resources page](https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm)
says an Always Free instance may be reclaimed when, **during a 7-day period,
all of these are true**:

- CPU utilization at the 95th percentile is below 20%
- network utilization is below 20%
- memory utilization is below 20% (A1 shapes only)

Klorn's CPU and network use are far below 20%: the schedulers are short
database round trips every 30 seconds to 5 minutes. **Memory is the condition
this setup keeps false.** On a 2 GB instance, Ubuntu, Docker, Caddy and the
Node API together are expected to use 35–45% of memory (an estimate until the
test in step 7 measures it), above the 20% line. The Micro's measured use, 53%
of 1 GB on 2026-12-24, would be only about 26% of 2 GB: measure before relying
on it. That
is also why the instance is 2 GB and not 12 GB: the same process on 12 GB
would sit near 6% and count as idle.

Check it, do not assume it:

- `sudo /opt/klorn/status.sh` prints the memory use measured on the box and
  warns below 25%.
- In the Console, Compute → Instances → the instance → Metrics shows
  **Memory Utilization**, the number Oracle itself evaluates. Look at it after
  the first full week.

If it is ever reclaimed anyway: Oracle's page does not say whether the instance
is stopped or deleted, nor that a warning is sent (read 2026-12-24). If it is
only stopped, the boot volume stays: start it again from the Console and the
containers come back on their own (`restart: unless-stopped`).

**Do not count on the Keepalive workflow as the alarm.** GitHub delays or drops
scheduled runs, so a failure can show hours late, and GitHub notifies only one
person of a failed scheduled run, by that account's own notification settings.

**The Micro does not have this protection:** memory does not count on that
shape, so low CPU and network alone make it idle
([fallback](#fallback-vmstandarde21micro)). **Never raise the load artificially
to stay above the line.** Accept a stop and start the VM again, or move to A1.
What to do is in [If the VM was stopped](#if-the-vm-was-stopped).

## Account risks, and what they cost Klorn

- **Home region is permanent.** Always Free instances can only be created in
  the home region chosen at sign-up. It is **Japan East (Tokyo)**,
  `ap-tokyo-1`: the sign-up form did not offer Seoul (2026-12-19). Never choose
  South Korea North (Chuncheon): Oracle's page says A1 instances cannot be
  created there.
- **Out of host capacity.** Free A1 capacity can be out for a while, and Tokyo
  has a single availability domain, so there is no other one to try. Oracle says
  the error is temporary but can take several days. Keep retrying the create;
  Render keeps serving meanwhile. Do not upgrade the account to get past it.
  If it stays out, the [E2.1.Micro fallback](#fallback-vmstandarde21micro)
  runs the same image.
- **Account suspension.** Free accounts are sometimes closed with little
  notice, and Oracle may treat an account with no activity for 30 days as
  abandoned. Sign in to the Console once a month.
- **What a lost VM costs.** The database is on both VMs, so one lost VM costs at
  most its last moment ([own-database.md](own-database.md#if-b-dies)). Otherwise
  nothing on the VM is state but `api.env`. Keep a copy in a password manager. A new
  VM is about 30 minutes ([Rebuild a lost VM](#rebuild-a-lost-vm)), and Render
  stays as the fallback during the transition
  ([Rollback](#rollback-to-render)).

## Fallback: VM.Standard.E2.1.Micro

Tokyo's free A1 capacity was out for days in December 2026. The x86 Always
Free shape, **VM.Standard.E2.1.Micro** (1/8 OCPU, 1 GB memory), runs the same
image: the workflow publishes `prod-<sha>` for arm64 and amd64, and Docker on
the VM pulls its own architecture. `bootstrap.sh`, `update.sh` and `status.sh`
work on both. It costs the same: nothing, on a Free Tier account.

What is different, and what to check:

- **Memory.** The idle API measures about 245 MiB after boot (the workflow's
  "memory after boot" line, arm64, 2026-12-22, against an empty database).
  Ubuntu, Docker and Caddy come on top, and real mail adds more. Render's free
  instance, which serves production today, is 512 MB, so 1 GB should hold;
  the 2 GB swap from `bootstrap.sh` covers peaks. Measure it in the soak
  (step 7) before the switch: `status.sh`, and `free -m` for swap in use.
- **CPU.** 1/8 OCPU is close to Render free's 0.15 CPU. Migrations at start
  and the first image pull are slower; the health check allows 120 s.
- **The idle rule is different.** Memory does not count on this shape, so the
  instance counts as idle when both CPU p95 and network stay below 20% for
  7 days. Whether Klorn's CPU p95 on 1/8 OCPU stays above 20% is not known
  until it is measured: watch the Console's Metrics tab (CPU Utilization)
  through the first week. If it is reclaimed, see
  [If the VM was stopped](#if-the-vm-was-stopped) and plan the move to A1.
- **Moving to A1 later** is a rebuild on the new instance
  ([Rebuild a lost VM](#rebuild-a-lost-vm)) and a DNS change to its IP. Then
  terminate the Micro, so only one VM runs the schedulers.

Create it like step 2, with Shape → Specialty and previous generation →
**VM.Standard.E2.1.Micro** ("Always Free-eligible") and the x86_64
**Canonical Ubuntu 24.04** image. Everything after step 2 is the same.

## Cut-over runbook

Steps 1–8 change nothing in production. Step 9 is the switch.

Who does what: steps 1–3 and every console or dashboard change are done by
the founder. **The switch (step 9) and suspending Render (step 11) each
need the supervisor's explicit go**, given after the soak evidence of step 7.

### 1. Oracle account

1. Sign up at oracle.com/cloud/free with a credit card. Home region:
   **Japan East (Tokyo)**.
2. Do not upgrade the account, now or later.

### 2. The instance

Compute → Instances → Create instance, with the Console's region menu on
**Japan East (Tokyo)**
(<https://cloud.oracle.com/compute/instances?region=ap-tokyo-1>):

- Image: **Canonical Ubuntu 24.04** (the aarch64 build is offered for Ampere).
- Shape: **VM.Standard.A1.Flex**, **1 OCPU, 2 GB memory**. The page marks it
  "Always Free-eligible".
- Networking: create a new VCN with a public subnet; assign a public IPv4.
- SSH key: upload your public key (or download the generated pair and keep it).
- Boot volume: default size (about 47–50 GB).

"Out of host capacity" means retry later; nothing is wrong with the settings.

The public IP is ephemeral. It survives stop and start and changes only if the
instance is terminated.

### 3. Open 80 and 443 in the VCN

Networking → Virtual cloud networks → the VCN → the public subnet's security
list → Add ingress rules, source `0.0.0.0/0`:

- TCP, destination port 80 (Let's Encrypt HTTP challenge and the redirect to HTTPS)
- TCP, destination port 443
- UDP, destination port 443 (HTTP/3)

Port 22 is already open. The instance's own iptables is opened by step 4.

### 4. Bootstrap the VM

```bash
ssh ubuntu@<VM_IP> 'curl -fsSL https://github.com/k08200/klorn/archive/refs/heads/main.tar.gz | tar xz && sudo bash klorn-main/deploy/oracle/bootstrap.sh'
```

The VM fetches the files itself: a Windows checkout can hold them with CRLF
line endings, which break the scripts on Linux.

It adds swap, opens the firewall, installs Docker, caps logs, enables
security updates, and installs everything to `/opt/klorn` with a 5-minute
update script; the update timer it installs stays off. It is safe to run again.

### 5. Copy the environment from Render

The founder does this alone, in their own terminal. No value passes through a
chat, a Claude session, a log or a file on the PC.

1. Render → Account Settings → API Keys → create one.
2. Run this and paste the key when asked (it stays hidden):

```bash
ssh -t ubuntu@<VM_IP> sudo /opt/klorn/import-env.py
```

3. Delete the API key on Render.

The script reads Render and changes nothing there. It writes, readable by root
only:

- `/opt/klorn/api.env`: every variable of the service, unchanged, except that
  addresses on `klorn-api.onrender.com` become `api.klorn.ai` and Render's own
  settings are left out. `DATABASE_URL` is copied as is; rotating it follows
  `docs/launch/db-credential-runbook.md`.
- `/opt/klorn/api.soak.env`: the test-period overrides (step 7).

It prints names, never values. Compare the list with the Environment page on
Render. `/opt/klorn/.env` says what runs (`API_IMAGE_TAG`, `AUTO_UPDATE`,
`API_DOMAINS`); bootstrap creates it and it holds no secrets.

Save a copy of `api.env` in a password manager.

### 6. The image

The workflow builds the arm64 and amd64 images on every pull request that touches the API
and on every push to `main`, boots it against a throwaway Postgres, and only
on `main` pushes it as `ghcr.io/k08200/klorn-api:prod-<sha>` and `:prod`.
Run it once by hand if nothing has merged since it landed (Actions → Deploy
API image (Oracle) → Run workflow).

The VM pulls without credentials only if the `klorn-api` package is public
(github.com/k08200 → Packages → klorn-api → Package settings). If it is
private, log in once on the VM with a token that has only `read:packages`:

```bash
sudo docker login ghcr.io -u k08200
```

### 7. Test on a separate name

1. At the DNS provider (Cloudflare, DNS only), add an **A** record `oracle-api` →
   `<VM_IP>`, TTL 1 minute.
2. Keep `API_DOMAINS=oracle-api.klorn.ai` in `/opt/klorn/.env`, then:

```bash
sudo /opt/klorn/update.sh
```

3. Check, from your own machine:

```bash
curl -s https://oracle-api.klorn.ai/api/health
curl -s -o /dev/null -w '%{http_code}\n' https://oracle-api.klorn.ai/api/health/ready
```

You want `"status":"ok"`, the `commit` of the newest `main`, and `200`.
Then on the VM, `sudo /opt/klorn/status.sh`.

4. Keep the VM on this one version for the test:

```bash
sudo sed -i 's/^AUTO_UPDATE=.*/AUTO_UPDATE=off/' /opt/klorn/.env
```

**Why the VM runs in test mode.** Render is still production on the same
database, and the two must not both do the background work:

- **Mail and agent schedulers stay off on the VM** (`BACKGROUND_AGENTS_DISABLED` in
  `api.soak.env`). Only some hold a database lease
  (`packages/api/src/scheduler-lease.ts`): the automation, autonomous agent,
  Slack, KakaoTalk and audit-retention ones do; IMAP, Outlook, the pattern
  learner and others do not, and would run twice for the whole test. Three small
  jobs still run, safely: the Slack and KakaoTalk retention purges (leased), and
  the undo-send sweep, which claims each mail so it is sent once. The VM may
  therefore send a user's due mail now and then, with the same credentials.
- **Two database connections.** Supabase's session pooler allows 15 clients
  (`packages/api/src/db-url.ts`). A host may open as many as the
  `connection_limit` in its own `DATABASE_URL`, and twice that while Render
  deploys. Read that number on both hosts; do not assume the code's default of
  7. The two limits together must fit the 15. **So main is frozen from the start of
  the test until step 9 is done:** nothing merges but a hotfix the supervisor
  approves, and the public-pages change of step 9.
- **One version, no restarts.** Every API start sends mail still inside its
  undo window (`packages/api/src/mail/send-queue.ts`), whichever host held it.
  Each VM restart would cut a Render user's undo short, as a deploy does.

**Run it for at least 24 hours**, then send the supervisor this evidence and
ask for the go on step 9:

- **Health.** `/api/health` on `oracle-api.klorn.ai`, checked hourly, reports
  `"status":"ok"` and the pinned commit; `/api/health/ready` answers 200.
- **No restarts.**
  `sudo docker inspect -f '{{.RestartCount}} {{.State.StartedAt}}' klorn-api-1`
  shows 0 and the original start time.
- **Memory.** `sudo /opt/klorn/status.sh` shows `mode: TEST` and used memory
  above 20% of the box and below about 1.5 GB; the Console agrees. With the
  schedulers off this is the low end: live use is higher.

**What this cannot show before the switch:** background mail sync, Gmail push,
webhooks, and a Google sign-in (Google returns the browser to `api.klorn.ai`,
which is still Render). Step 9 checks those first, with Render ready to take
the name back.

### 8. Clients on `api.klorn.ai`

`api.klorn.ai` already points to Render, and the mobile app already uses it.
The web app, the Mac app and the Windows app must call `api.klorn.ai` too,
not `klorn-api.onrender.com`, or they never move. That is a code change of its
own, safe to ship before the switch. Confirm `app.klorn.ai` works after it
deploys, still served by Render.

In the Cloudflare Pages project's environment, `NEXT_PUBLIC_API_URL` must be
unset or exactly `https://api.klorn.ai`.

### 9. The switch

1. A day before: lower the TTL of the `api` record at Cloudflare to 1 minute, and
   add `https://api.klorn.ai/api/auth/google/callback` to the Google OAuth
   client's redirect URIs, keeping the Render one. Confirm it is saved before
   going on: the VM already uses it, so sign-in fails after step 4 without it.
2. **Stop Render's background work first.** On Render, in this order:
   - check that the Blueprint → Settings → Auto Sync is still **No** (it is set
     ahead of the switch), so no `render.yaml` change can redeploy the
     service or touch its settings;
   - klorn-api → Settings → Auto-Deploy **Off**;
   - klorn-api → Environment → `BACKGROUND_AGENTS_DISABLED=true`, then wait for
     that deploy to finish. Its log must say
     `[STARTUP] BACKGROUND_AGENTS_DISABLED is set`. The undo-send sweep and the
     Slack and KakaoTalk retention purges still run, as on the VM in step 7.

   Render keeps answering requests. All three stay this way while the VM is
   live: a Render deploy next to it does not fit the pooler's 15.
3. **Make the VM live.** First lower `connection_limit` in the VM's `api.env`
   so that both hosts' limits together stay within 15 (5 next to Render's 10).
   Raise it only after Render is suspended. Then, on the pinned version:

```bash
sudo rm /opt/klorn/api.soak.env
cd /opt/klorn && sudo docker compose up -d
sudo /opt/klorn/status.sh
```

   It must say `mode: LIVE` and health `ok`. Between 2 and 3 nothing syncs in
   the background, so do them back to back.
4. Change `api` from **CNAME `klorn-api.onrender.com.`** to **A `<VM_IP>`**, and
   wait until public resolvers return the VM:

```bash
dig +short api.klorn.ai @1.1.1.1
dig +short api.klorn.ai @8.8.8.8
```

5. **At once**, let Caddy serve the name and fetch its certificate:

```bash
sudo sed -i 's/^API_DOMAINS=.*/API_DOMAINS=oracle-api.klorn.ai api.klorn.ai/' /opt/klorn/.env
cd /opt/klorn && sudo docker compose up -d
```

   Not earlier: while the name still points at Render every attempt fails, and
   Let's Encrypt limits failed attempts per name. So there is a **short gap**:
   clients that already resolve to the VM get TLS errors until the certificate
   arrives. `sudo docker compose logs -f caddy` shows it being obtained.
6. Check `https://api.klorn.ai/api/health` as in step 7. Then sign in at
   `app.klorn.ai`, connect Gmail, send one mail to yourself, and look for a mail
   sync in `sudo docker compose logs api` with no errors next to it. If any of
   this fails, go to [Rollback](#rollback-to-render).

Clients whose resolver still caches the old record keep reaching Render,
which keeps serving them. Render's dashboard will report a certificate problem
for `api.klorn.ai`; leave the custom domain in place, it is the rollback path.

**The same day, correct the public pages.** They name Render in Singapore as the
API host; from the switch it is Oracle Cloud in Tokyo: `website/dpa`,
`website/gdpr` and `website/status` in every language that names it, and the
sub-processor list in `packages/web/src/app/privacy/page.tsx`. Have that change
reviewed and ready before step 9. Keep Render listed until it is suspended. If a
customer has signed a DPA, check it for a notice period first.

### 10. Addresses registered outside Klorn

Each of these still names `klorn-api.onrender.com`, so its traffic keeps going
to Render until it is changed. Nothing breaks in between. Change each to the
`api.klorn.ai` form:

| Where | New value |
|---|---|
| Google Cloud → OAuth client → Authorized redirect URIs | add `https://api.klorn.ai/api/auth/google/callback` (keep the old one until Render is retired) |
| Google Cloud → Pub/Sub → the Gmail push subscription | endpoint and Audience `https://api.klorn.ai/api/gmail/push` |
| Paddle → Notifications | `https://api.klorn.ai/api/webhook/paddle` |
| Apple sign-in (if enabled) | Return URL `https://api.klorn.ai/api/auth/apple/callback`, and `APPLE_REDIRECT_URI` in `api.env` |
| Naver sign-in (if enabled) | callback `https://api.klorn.ai/api/auth/naver/callback`, and `NAVER_REDIRECT_URI` in `api.env` |
| Azure app registration (Outlook, if enabled) | redirect URI `https://api.klorn.ai/api/auth/outlook/callback` (already `MS_REDIRECT_URI` in `api.env.example`) |
| GitHub → repository variable `KEEPALIVE_URL` | `https://api.klorn.ai/api/health` |

After the Pub/Sub change, also set `GMAIL_PUSH_OIDC_AUDIENCE` in
`render.yaml` to the new value. With Auto Sync off (step 9) Render does not pick
it up until a rollback syncs it by hand.

### 11. Render: no charge, then retire

1. **Remove the payment card from Render now** (Workspace → Billing). Without a
   card, Render suspends a free service that goes over a limit instead of
   billing it.
2. Keep the Render service running while Mac and Windows installs older than
   the change in step 8 are still in use: they call
   `klorn-api.onrender.com` directly.
3. Then **Suspend** the service. Do not delete it: it is the rollback.

### 12. Afterwards

- Re-check the CASA evidence rows that describe the API's TLS and DNS
  (`docs/casa/evidence-map.md`, rows 27 and 45): `api.klorn.ai` is now Caddy
  on OCI, not Render's edge.
- Update the places that say the API runs on Render (`CLAUDE.md`,
  `docs/deploy/cloudflare-pages.md`).
- Watch Memory Utilization in the Console after the first full week.

## Operating rules

- **Two hosts at once:** their `connection_limit` values together must fit the
  session pooler's 15 clients. Count refusals in Supabase's pooler log
  (`EMAXCONNSESSION`); the API's own log prints only the length of the error.
- **A small pull beside the API with the guard; a full one only at a quiet hour,
  with the plain warning** that pages are slow meanwhile. Measured at 1/8 OCPU
  under load, no request failed and no write was lost: a small pull took 9 and
  13 s, the slowest page 0.4 and 2 s; a full one 4 minutes, the slowest page 1.7
  to 4.2 s. The guard: end the pull when free memory falls below 100 MB or
  `/api/health` takes over 5 s twice in a row. A
  commit in our own code changes only its last layer, a few MB
  (`Dockerfile.api`); a changed lockfile adds about 60 MB, a new base image
  about 145 MB.
- **A migration beside the running API only at a quiet hour, and announced.** The
  Prisma CLI takes the CPU for a minute or two, and heavy pages can then take
  many seconds.
- **Read logs in small pieces and at the lowest priority**
  (`nice -n19 ionice -c3`), and count on another computer. A long read slows
  requests in the same way.
- **The update timer stays off**, on every shape. `update.sh` runs
  `docker compose up -d` also with `AUTO_UPDATE=off`, so the timer would start
  an API that was stopped by hand. Deploys are announced and done by hand
  (below).
- **Give the API 30 s to stop.** `compose.yml` sets `stop_grace_period`; with
  plain `docker stop` pass `-t 30`.
- **The log outlives the container.** With the journald driver it stays in the
  journal, so nothing has to be saved before recreating a container.

### Deploying

This is the deploy with a stop. The one without needs a second VM and is
described in [no-stop-update.md](no-stop-update.md).

**What users see in the stop.** Caddy lets reads wait, up to 240 s, and answers
them once the new API listens. A write (POST, PATCH, PUT, DELETE) fails at once
and never reaches the API, so sending again cannot send twice. In a browser the
write can also wait: the page is on another address, so the browser asks first
(OPTIONS), that question waits like a read, and the write is then sent once,
after the start. The phone app gives up on a read after 20 s and shows its error. `/api/health` does not wait.
Nothing that reached the API is sent to it a second time.

Expect about 5 minutes with a reboot, less without. Before it: CI and the
image for that exact commit are green, and `HeldSend` has no `HELD` or
`SENDING` row, because every start sends what is still in its undo window.

```bash
sudo systemctl disable --now klorn-update.timer
sudo docker stop -t 30 klorn-api-1
sudo timeout 600 docker pull -q ghcr.io/k08200/klorn-api:prod-<SHA>
```

If the pull fails or runs out of time, `sudo docker start klorn-api-1` brings
the old version back. If it worked, set the tag and start:

```bash
sudo sed -i 's/^API_IMAGE_TAG=.*/API_IMAGE_TAG=prod-<SHA>/' /opt/klorn/.env
cd /opt/klorn && sudo docker compose up -d
```

Measured: pull 150 s, start to healthy 49 s, and 79 s more for a reboot. Keep
the previous image on the VM until the new one has run well: going back is then
the old tag and `docker compose up -d`, with no pull.

## Operations

- **Deploys are done by hand**, announced, as in [Deploying](#deploying). CI
  boot-tests every merge to `main` and pushes `:prod-<sha>`; nothing on the VM
  picks it up by itself. The API runs migrations when it starts. Gmail Pub/Sub
  retries pushes that fail during the restart.
- **Logs:** `cd /opt/klorn && sudo docker compose logs -f api`. That shows the
  running container only. For earlier ones too:
  `sudo journalctl CONTAINER_TAG=klorn-api --since "2 days ago"` (Caddy:
  `klorn-caddy`).
- **Logs are gone within 30 days,** because they hold visitors' network
  addresses. The journal removes each day's file at 29 days
  (`klorn-journald.conf`), or earlier if it reaches 1 GB. Read logs on the VM
  and take only counts away. If a copy must be saved, put it in
  `/root/klorn-logs` and let it cover a day at most: `klorn-logs.timer` deletes
  it after 28 days.
- **Status:** `sudo /opt/klorn/status.sh`.
- **Roll back a bad deploy:** save the log, set `API_IMAGE_TAG` in
  `/opt/klorn/.env` to the previous tag, then
  `cd /opt/klorn && sudo docker compose up -d`. No pull is needed while that
  image is still on the VM. A migration that already ran stays applied: roll
  back only to a commit that works with the current schema.

## If the VM was stopped

**How it shows.** `https://api.klorn.ai/api/health` does not answer at all, and
the app cannot load mail. The next Keepalive run fails too, but that can be
hours later. Then look at the
Console, Compute → Instances: a stopped instance says **Stopped**. If it says
Running, this is another fault: start with `sudo /opt/klorn/status.sh`.

**Start it again.**

1. Read Oracle's email about it, if there is one. If the account itself is
   suspended, starting will not work: go to the way back below.
2. Compute → Instances → the instance → **Start**. If Oracle asks to upgrade
   the account, stop: never upgrade.
3. Compare the instance's public IP with the `api` record at Cloudflare. It
   normally stays the same; if it changed, correct `api` and `oracle-api`.
4. The containers start by themselves. Give them 5 minutes, then check
   `/api/health`, `/api/health/ready` and `sudo /opt/klorn/status.sh`.

No stored data is lost: the disk stays, and the other VM has the database too. Background work, such
as mail sync, stands still until the API runs again.

**If it does not start** (out of capacity, or the account is suspended): use
[Rollback to Render](#rollback-to-render) while Render still exists. The VM's
connections are already gone, so its step 3 is not needed. But if the VM comes
back later, its schedulers start with it: stop its containers at once, or both
hosts do the background work. Once Render is deleted, the way back is
[a new VM](#rebuild-a-lost-vm).

## Rebuild a lost VM

1. Create a new instance (step 2) and open its ports (step 3 is per subnet:
   reuse the VCN and nothing changes).
2. Bootstrap it (step 4), put the saved `api.env` back in `/opt/klorn/` (mode
   600, no `api.soak.env`: this VM is live), set `API_DOMAINS` in `.env` as in
   step 9, run `sudo /opt/klorn/update.sh`.
3. Point the `api` and `oracle-api` A records at the new IP.

## Rollback to Render

Move the name first and stop the VM after, so one of the two always answers.
Nothing syncs in the background from step 3 until step 4 finishes.

**First, two things on the VM, if it still runs:**

- Stop the update timer: `sudo systemctl disable --now klorn-update.timer`. It
  runs `docker compose up -d` every 5 minutes, also with `AUTO_UPDATE=off`, so
  it would start an API you stopped by hand, and both hosts would do the
  background work.
- Both hosts' `connection_limit` together must stay within the pooler's 15. The
  VM has 10 since Render was suspended, and Render's own value is 10. Lower one
  of them before resuming Render, or stop the VM's API first and accept the gap.

1. If Render is suspended, resume it. Check that
   `https://klorn-api.onrender.com/api/health` reports `"status":"ok"`.
2. Change `api` back to **CNAME `klorn-api.onrender.com.`** and wait for public
   resolvers, as in step 9. Render still holds the custom domain; if it has to
   re-issue the certificate, clients get TLS errors until it does.
3. On the VM, stop everything: `sudo systemctl disable --now klorn-update.timer
   && cd /opt/klorn && sudo docker compose down`.
4. Only now, with the VM's connections gone, on Render: remove
   `BACKGROUND_AGENTS_DISABLED`, sync the Blueprint by hand, deploy the latest
   commit, and turn Auto-Deploy and Auto Sync back on.
5. If step 10 was done, the Gmail push, Paddle and keepalive addresses use
   `api.klorn.ai` and follow the name; leave them.

Before trying the VM again, put it back in test mode: remove `api.env` and run
step 5, then `sudo /opt/klorn/update.sh` once.
