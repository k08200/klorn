# Serving api.klorn.ai from an Oracle Cloud Always Free VM

Decision (founder, 2026-12-18): move the API (`packages/api`) off Render onto
an Oracle Cloud Infrastructure (OCI) **Always Free** VM, so that hosting costs
nothing. The database stays on Supabase, the web app stays on Cloudflare
Pages, and the API keeps its name, **`api.klorn.ai`**.

**Status: prepared, not cut over.** This page is the runbook. The files it
uses are in [`deploy/oracle/`](../../deploy/oracle/), and the image is built by
[`deploy-api-oracle.yml`](../../.github/workflows/deploy-api-oracle.yml).

## What runs where

| Piece | Before | After |
|---|---|---|
| API | Render free web service, Singapore | OCI VM.Standard.A1.Flex (Arm), Seoul |
| TLS for the API | Render's Cloudflare edge | Caddy on the VM, Let's Encrypt |
| API image | built by Render from `main` | built and boot-tested by GitHub Actions on a native arm64 runner; the VM pins each new `prod-<sha>` tag within 5 minutes |
| Database | Supabase, Seoul | unchanged |
| Web app | Cloudflare Pages | unchanged |

Seoul to Seoul also removes the Singapore round trip on every database query.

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
Node API together use roughly 35–45% of memory, well above the 20% line. That
is also why the instance is 2 GB and not 12 GB: the same process on 12 GB
would sit near 6% and count as idle.

Check it, do not assume it:

- `sudo /opt/klorn/status.sh` prints the memory use measured on the box and
  warns below 25%.
- In the Console, Compute → Instances → the instance → Metrics shows
  **Memory Utilization**, the number Oracle itself evaluates. Look at it after
  the first full week.

If it is ever reclaimed anyway: Oracle emails a warning first. Reclaiming
stops the instance; the boot volume and its contents stay. Start it again from
the Console and the containers come back on their own (`restart:
unless-stopped`). The keepalive workflow fails within 10 minutes of the API
going down, and GitHub emails the failure.

## Account risks, and what they cost Klorn

- **Home region is permanent.** Always Free instances can only be created in
  the home region chosen at sign-up. Choose **South Korea Central (Seoul)**.
  Do not choose Chuncheon: Oracle's page says A1 instances cannot be created
  there.
- **Out of host capacity.** Seoul often has no free A1 capacity. The error is
  temporary: retry the create every few hours. Smaller shapes (1 OCPU / 2 GB)
  find room sooner than large ones.
- **Account suspension.** Free accounts are sometimes closed with little
  notice, and Oracle may treat an account with no activity for 30 days as
  abandoned. Sign in to the Console once a month.
- **What a lost VM costs.** No data: the database is Supabase, and nothing on
  the VM is state but `.env` and `api.env`. Keep a copy of both in a password manager. A new
  VM is about 30 minutes ([Rebuild a lost VM](#rebuild-a-lost-vm)), and Render
  stays as the fallback during the transition
  ([Rollback](#rollback-to-render)).

## Cut-over runbook

Steps 1–8 change nothing in production. Step 9 is the switch.

Who does what: steps 1–3 and every console or dashboard change are done by
the founder. **The DNS switch (step 9) and suspending Render (step 11) each
need the supervisor's explicit go**, given after the soak evidence of step 7.

### 1. Oracle account

1. Sign up at oracle.com/cloud/free with a credit card. Home region: **South
   Korea Central (Seoul)**.
2. Do not upgrade the account, now or later.

### 2. The instance

Compute → Instances → Create instance:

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

From a machine with this repository:

```bash
scp -r deploy/oracle ubuntu@<VM_IP>:~/klorn-deploy
ssh ubuntu@<VM_IP> 'sudo bash ~/klorn-deploy/bootstrap.sh'
```

It adds swap, opens the firewall, installs Docker, caps logs, enables
security updates, and installs everything to `/opt/klorn` with a 5-minute
update timer. It is safe to run again.

### 5. Fill in the two env files

```bash
ssh ubuntu@<VM_IP>
sudo cp /opt/klorn/compose.env.example /opt/klorn/.env
sudo cp /opt/klorn/api.env.example /opt/klorn/api.env
sudo chmod 600 /opt/klorn/api.env
sudo nano /opt/klorn/api.env
```

- `/opt/klorn/.env` says what runs: `API_IMAGE_TAG` (left empty; the first
  `update.sh` run pins it), `AUTO_UPDATE=on`, and `API_DOMAINS`. No secrets.
- `/opt/klorn/api.env` is the API's environment. Copy every value from the
  Render dashboard (klorn-api → Environment), unchanged, except the ones
  `api.env.example` lists under "Addresses that change with the move". Leave
  `RENDER_EXTERNAL_URL` unset. Never change `DATABASE_URL`: it is copied as
  is, and rotating it follows `docs/launch/db-credential-runbook.md`.

Save a copy of both files in a password manager.

### 6. The image

The workflow builds the arm64 image on every pull request that touches the API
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

1. At the DNS provider (Namecheap), add an **A** record `oracle-api` →
   `<VM_IP>`, TTL 1 minute.
2. Keep `API_DOMAINS=oracle-api.klorn.ai` in `/opt/klorn/.env`, then:

```bash
sudo /opt/klorn/update.sh
sudo systemctl start klorn-update.timer
```

3. Check, from your own machine:

```bash
curl -s https://oracle-api.klorn.ai/api/health
curl -s -o /dev/null -w '%{http_code}\n' https://oracle-api.klorn.ai/api/health/ready
```

You want `"status":"ok"`, the `commit` of the newest `main`, and `200`.
Then on the VM, `sudo /opt/klorn/status.sh`.

From this moment the VM and Render both run the schedulers against the same
database. That is safe: every tick holds a database lease
(`packages/api/src/scheduler-lease.ts`), the same mechanism that covers
Render's overlapping deploys.

**Soak for at least 24 hours**, then send the supervisor this evidence and ask
for the go on step 9:

- **One leader at a time.** Both logs show the other host holding leases, never
  both running the same tick. On the VM:
  `sudo docker compose -f /opt/klorn/compose.yml logs api --since 24h | grep 'scheduler lease'`;
  on Render, the same text in the service's Logs. A skipped tick reads
  `scheduler lease "<name>" not acquired (held by <holder> ...)`.
- **Health.** `/api/health` on `oracle-api.klorn.ai` reports `"status":"ok"` and
  the newest `main` commit; `/api/health/ready` answers 200.
- **A real Gmail sync from the VM.** A mail sync or Gmail watch line in the VM's
  logs during the soak (for example `[GMAIL-WATCH]`), with no errors next to it.
- **Memory.** `sudo /opt/klorn/status.sh` shows used memory below about 1.5 GB
  and above 20% of the box; the Console's Memory Utilization agrees.

### 8. Clients on `api.klorn.ai`

`api.klorn.ai` already points to Render, and the mobile app already uses it.
The web app, the Mac app and the Windows app must call `api.klorn.ai` too,
not `klorn-api.onrender.com`, or they never move. That is a code change of its
own, safe to ship before the switch. Confirm `app.klorn.ai` works after it
deploys, still served by Render.

In the Cloudflare Pages project's environment, `NEXT_PUBLIC_API_URL` must be
unset or exactly `https://api.klorn.ai`.

### 9. The switch

1. A day before: lower the TTL of the `api` record at Namecheap to 1 minute.
2. Change `api` from **CNAME `klorn-api.onrender.com.`** to **A `<VM_IP>`**.
3. Wait until public resolvers return the VM:

```bash
dig +short api.klorn.ai @1.1.1.1
dig +short api.klorn.ai @8.8.8.8
```

4. On the VM, set `API_DOMAINS=oracle-api.klorn.ai api.klorn.ai` in
   `/opt/klorn/.env`, then `cd /opt/klorn && sudo docker compose up -d`.
   Caddy fetches the certificate in seconds.
5. Check `https://api.klorn.ai/api/health` as in step 7, then sign in at
   `app.klorn.ai`.

Clients whose resolver still caches the old record keep reaching Render,
which keeps serving them. Render's dashboard will report a certificate problem
for `api.klorn.ai`; leave the custom domain in place, it is the rollback path.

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
`render.yaml` to the new value, so the fallback accepts the new pushes.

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

## Operations

- **Deploys are automatic.** Merge to `main` → the workflow boot-tests and
  pushes `:prod-<sha>` and `:prod` → within 5 minutes `update.sh` writes that
  `prod-<sha>` into `/opt/klorn/.env` and logs it in
  `/opt/klorn/releases.log` → the API restarts and `start.sh` runs migrations.
  A restart takes about a minute; Gmail Pub/Sub retries pushes that fail in
  that window. The VM never runs the moving `:prod` tag itself.
- **Logs:** `cd /opt/klorn && sudo docker compose logs -f api`.
- **Status:** `sudo /opt/klorn/status.sh`.
- **Roll back a bad deploy: one edit of `/opt/klorn/.env`.** Pick the previous
  tag from `/opt/klorn/releases.log`, then set:

```dotenv
API_IMAGE_TAG=prod-<GOOD_SHA>
AUTO_UPDATE=off
```

  and apply it with `sudo /opt/klorn/update.sh`. With `AUTO_UPDATE=off` the
  timer keeps that tag. A migration that already ran stays applied: roll back
  only to a commit that works with the current schema, as on Render. To follow
  `main` again, set `AUTO_UPDATE=on`.

## Rebuild a lost VM

1. Create a new instance (step 2) and open its ports (step 3 is per subnet:
   reuse the VCN and nothing changes).
2. Bootstrap it (step 4), put the saved `.env` and `api.env` back in
   `/opt/klorn/` (`api.env` with mode 600), run `sudo /opt/klorn/update.sh`.
3. Point the `api` and `oracle-api` A records at the new IP.

## Rollback to Render

1. Resume the Render service if it is suspended, and wait for it to report
   live.
2. Change `api` back to **CNAME `klorn-api.onrender.com.`**. Render re-issues
   the custom-domain certificate once the record points at it.
3. On the VM, `sudo systemctl stop klorn-update.timer && cd /opt/klorn && sudo
   docker compose down`, so only one host serves the name.
