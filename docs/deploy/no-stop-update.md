# Update without a stop

Two API processes on one database. The new version starts beside the old one,
is checked, and takes over. Users notice at most that the app reconnects.

**Off by default.** While `API_START_ROLE` is unset there is one process and it
works as before; none of this page applies.

## Who does what

Requests can be answered by both. Work that starts by itself (mail pull,
sorting, reminders, held sends, clean-up) must run in **one** process only.

| Role | Requests | Background work |
| --- | --- | --- |
| `live` | yes | yes |
| `standby` | yes | none yet |
| `stopping` | yes | starts nothing, ends what runs |
| `stopped` | yes | none |

`API_START_ROLE=live` for the process that serves, `API_START_ROLE=standby` for
the new one. The row `api-live` in `SchedulerLease` says who is live, so two
processes can never both be. A container that restarts by itself finds its own
name in that row and goes on as before, whatever its setting says.

## The orders

They are given inside the container. Port 3002 listens on `127.0.0.1` there; it
is not published and Caddy does not know it.

```bash
docker exec <container> node -e 'fetch("http://127.0.0.1:3002/role").then(async (r) => { console.log(await r.text()); process.exit(r.ok ? 0 : 1); })'
```

| Order | Answer |
| --- | --- |
| `GET /role` | role, open connections, what runs now |
| `POST /warm-up` | 200 when this process looks at the live database (its user is there, the live process is seen at work), when Today, customer replies and the mail list each took under 3 s the second time, and when a made-up mail was handled |
| `POST /stop-background?waitSeconds=90` | 200 once every run has ended: a run ends at the next mail or user, and a send that has begun is finished |
| `POST /take-over` | 200 when live. Also the way back |
| `POST /close-connections?overSeconds=10` | closes the live connections, spread over that time |

200 means done. 409 means not done, and the body says why. Answers hold names of
jobs and times, no user and no content.

## The order of steps

1. New: start with `standby`, wait for `/api/health/ready`, then `/warm-up`.
   Not 200: ask again, at most three times and 65 s apart. The first sorted
   mails after a start are slow, and the playground's own limits (3 mails a
   minute, 10 a day for one client) apply to the check, which sorts two each
   time: sooner, or more than five times a day, it fails for that reason alone.
   Still not 200: remove the new one, nothing has changed.
   Seeing the live process takes up to 40 s. For the made-up mail our own code is
   judged, not the provider: its time does not count, and "used up", "switched
   off" or no answer from the provider pass. Any other error fails it.
   With `standby` the start refuses an empty database: it adds a migration, but
   never builds a database. `user` or `live-process` not ok means a wrong
   `DATABASE_URL`: do not ask again, look at the setting.
2. Old: `/stop-background`. **409: give the old one `/take-over` and end here.**
   A run that hangs is never ignored.
3. New: `/take-over`. Not 200: `/take-over` on the old one and end here.
4. Point Caddy at the new one.
5. Old: `/close-connections`, then stop the container.

The way back after step 4 is the same with the names swapped, for as long as the
old container still runs.

Between 2 and 3 mail waits a few seconds: Gmail's notices are refused so that
Google sends them again, and everything else is caught up by the next run.

## What must be set around it

- `docker stop` needs more than 120 s (150). With a role the process gives its
  runs and open requests time to end.
- Caddy's `reverse_proxy` needs `stream_close_delay`, longer than
  `overSeconds`. Without it a reload cuts every live connection at once.
- The two `connection_limit` values, one migration and one backup together must
  stay under the pooler's 15.
- `ROLLOUT_COHORT_USER_IDS` or `API_WARM_UP_USER_ID` names the user whose lists
  the check reads. Without one the check fails.
- Both versions use the database at the same time: a migration may only add.

## Held mail

A mail in its undo time belongs to the database, not to a process. The old one
drops its timer, the new one sends the mail at its own time, once. Undo works
through either process. A mail the old one still accepts after the switch is
picked up within five seconds.

## If the update breaks off

Between 2 and 3 no process works in the background, and none takes over by
itself: a machine cannot know whether the other is still at work.

- After two minutes `/api/health/schedulers` answers 503 with
  `"status":"not_live"`; Keepalive checks it every ten minutes and fails.
- Both processes report "no API process is live" to Sentry, once.
- To repair: `/role` on both, then `/take-over` on the one Caddy points to.

A process that dies while it is live leaves its row for up to two minutes. The
same container starts again at once; another one waits those two minutes.

## Which one is live

`curl -s https://<api host>/api/health` shows `role` for the process Caddy points
to, and `/role` shows it for each container. Exactly one must say `live`.

## Two processes on one small machine

It works, but it is not worth it there. In rehearsals both processes together
used up the memory and lived partly from swap, and pages were several times
slower while the second one started. Use a second machine.

## Not covered

- The front itself: when Caddy or its VM restarts, requests fail meanwhile.
- A migration that drops or renames something: use the deploy with a stop.
- A request that starts background work on the old process after step 2 leaves it
  to the new one's next run. A request already running there ends there.
- The warm-up counts as two mails in the playground's daily count.
