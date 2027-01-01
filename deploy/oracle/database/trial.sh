#!/usr/bin/env bash
# Can this machine carry the database AND an API side at the same moment?
# docs/deploy/own-database.md. Made-up data only.
#
#   sudo ./trial.sh --image ghcr.io/k08200/klorn-api:prod-<sha> [--peer <private address of the other machine>]
#                   [--minutes 60] [--api-memory 400] [--api-total 600] [--keep-images]
#
# Run it on a machine that serves nobody. It refuses to start beside any other
# running container, publishes no port, and its network has no way out, so no mail
# can leave and nobody is called. Everything it makes is named klorn-trial-* and is
# removed at the end, also after Ctrl-C. It changes no setting of the machine.
#
#  1 Postgres under its cap, the API's own migrations, about 200 MB of made-up mail
#  2 dump and restore, timed
#  3 squeeze: a fresh API holds less than one that has run for days. A stand-in makes up
#    the difference and touches it all the time while the page mix runs: first what the
#    that one keeps in memory (--api-memory), then also what it has in swap (--api-total)
#  4 the API at a normal pace for --minutes, one line of memory a minute
#
# The last two lines: WORST CASE, and GO or NO-GO. Exit 0 or 1; 2 when nothing was started.
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
IMAGE='' PEER='' MINUTES=60 API_MEMORY=400 API_TOTAL=600 KEEP=''
CAP=${CAP:-200}                       # MB, the hard limit of Postgres
EXTRA=${TRIAL_DOCKER_ARGS:-}          # for a rehearsal elsewhere, e.g. "--cgroup-parent=/small"

# The limits of the verdict, written down before the run.
MIN_FREE_MB=${MIN_FREE_MB:-60}        # least MemAvailable in the squeeze
MAX_PAGE_MS=1500                      # p95 of list, mail and lane counts, normal pace
MAX_HEAVY_MS=4000                     # p95 of Today, normal pace
MAX_SQUEEZE_MS=8000                   # p95 of any page in the squeeze
MAX_RESTORE_S=300
MAX_PING_MS=3
MAX_CREEP_MB=60                       # Postgres and API together, last ten minutes against minutes 5 to 15

none() { echo "NOTHING STARTED: $1" >&2; exit 2; }
while [ $# -gt 0 ]; do case "$1" in
	--image) IMAGE=${2:-}; shift 2 ;; --peer) PEER=${2:-}; shift 2 ;;
	--minutes) MINUTES=${2:-}; shift 2 ;; --api-total) API_TOTAL=${2:-}; shift 2 ;; --api-memory) API_MEMORY=${2:-}; shift 2 ;;
	--keep-images) KEEP=1; shift ;; *) none "unknown argument $1" ;;
esac; done
[ "$(id -u)" = 0 ] || none "run as root"
[ -n "$IMAGE" ] || none "--image is missing"
[[ $MINUTES =~ ^[0-9]+$ && $API_TOTAL$API_MEMORY =~ ^[0-9]+$ ]] || none "--minutes, --api-memory and --api-total are whole numbers"
for t in docker python3 awk openssl; do command -v $t >/dev/null || none "$t is not installed"; done
[ -z "$(docker ps -aq --filter name=klorn-trial-)" ] || none "an earlier trial is still here: docker ps -a --filter name=klorn-trial-"
others=$(docker ps --format '{{.Names}}')
[ -z "$others" ] || [ -n "${BESIDE_OTHERS:-}" ] || none "other containers run here: $(tr '\n' ' ' <<<"$others")"
[ "$(df -Pm /var/lib/docker | awk 'NR==2{print $4}')" -gt 5000 ] || none "less than 5 GB of disk free"

TMP=$(mktemp -d); FILLER=; HAD=$(docker images -q --no-trunc | sort -u)
cleanup() {
	trap '' INT TERM HUP
	[ -n "$FILLER" ] && kill "$FILLER" 2>/dev/null
	docker rm -fv klorn-trial-api klorn-trial-db >/dev/null 2>&1
	docker volume rm klorn-trial-data >/dev/null 2>&1; docker network rm klorn-trial-net >/dev/null 2>&1
	if [ -z "$KEEP" ]; then for i in postgres:17 "$IMAGE"; do
		id=$(docker image inspect -f '{{.Id}}' "$i" 2>/dev/null) && ! grep -q "$id" <<<"$HAD" && docker rmi "$i" >/dev/null 2>&1
	done; fi
	rm -rf "$TMP"; echo "cleaned up"
}
trap cleanup EXIT; trap 'exit 1' INT TERM HUP

FAILS=()
want() { if [ "$1" = ok ]; then echo "  ok    $2"; else echo "  FAIL  $2"; FAILS+=("$2"); fi; }
le() { awk -v a="$1" -v b="$2" 'BEGIN{exit !(a+0<=b+0)}' && echo ok || echo no; }
mem() { awk '/^MemAvailable/{a=$2} /^SwapTotal/{t=$2} /^SwapFree/{f=$2} END{printf "%d %d\n", a/1024, (t-f)/1024}' "${MEMINFO:-/proc/meminfo}"; } # MEMINFO: for a rehearsal inside a smaller box
vm() { awk -v k="$1" '$1==k{print $2}' /proc/vmstat; }
stat_mb() { # container: what cannot be given back (private + shared), in MB, and what is swapped
	local p; p=$(docker inspect -f '{{.State.Pid}}' "$1"); local s=0 w=0 a b shm=0
	for q in $(docker top "$1" -eo pid 2>/dev/null | tail -n +2); do
		read -r a b c < <(awk '/^RssAnon/{a=$2}/^VmSwap/{b=$2}/^RssShmem/{c=$2}END{print a+0,b+0,c+0}' "/proc/$q/status" 2>/dev/null)
		s=$((s + ${a:-0})); w=$((w + ${b:-0})); [ "${c:-0}" -gt $shm ] && shm=$c
	done; echo "$(((s + shm) / 1024)) $((w / 1024))"
}
psql_() { docker exec -i -e PGPASSWORD=made-up klorn-trial-db psql -h 127.0.0.1 -U klorn -d klorn -q -v ON_ERROR_STOP=1 "$@"; }

echo "== machine"
OOM0=$(vm oom_kill); read -r free0 swap0 < <(mem)
echo "  $(nproc) CPUs, $(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo) MB, free for use $free0 MB, swap in use $swap0 MB of $(awk '/SwapTotal/{print int($2/1024)}' /proc/meminfo) MB"
cpu_ms() { local t; t=$(date +%s%N); head -c 268435456 /dev/zero | sha256sum >/dev/null; echo $((($(date +%s%N) - t) / 1000000)); }
echo "  CPU speed: 256 MB of sha256 in $(cpu_ms), $(cpu_ms), $(cpu_ms) ms"
steal() { awk '/^cpu /{print $9, $2+$3+$4+$5+$6+$7+$8+$9}' /proc/stat; }
read -r st0 al0 < <(steal)
if [ -n "$PEER" ]; then
	command -v ping >/dev/null || none "ping is not installed"
	rtt=$(ping -c 20 -i 0.2 -q "$PEER" 2>/dev/null | awk -F/ '/^rtt|^round/{print $5}')
	echo "  ping to the other machine: ${rtt:-no answer} ms on average"
fi

echo "== 1 images, database, made-up data"
for i in postgres:17 "$IMAGE"; do docker image inspect "$i" >/dev/null 2>&1 || docker pull -q "$i" >/dev/null || { echo "cannot pull $i"; FAILS+=("image"); echo "NO-GO: no image"; exit 1; }; done
mkdir "$TMP/etc"; cp "$HERE/postgresql.conf" "$TMP/etc/"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=klorn-trial -keyout "$TMP/etc/server.key" -out "$TMP/etc/server.crt" 2>/dev/null
printf 'local all all trust\nhost all all 0.0.0.0/0 scram-sha-256\n' >"$TMP/etc/pg_hba.conf"
chown -R 999:999 "$TMP/etc"; chmod 755 "$TMP"; chmod 600 "$TMP/etc/server.key"
docker network create --internal klorn-trial-net >/dev/null; docker volume create klorn-trial-data >/dev/null
# shellcheck disable=SC2086
docker run -d --name klorn-trial-db --network klorn-trial-net $EXTRA --memory "${CAP}m" --memory-swap "${CAP}m" --shm-size 80m \
	-v klorn-trial-data:/var/lib/postgresql/data -v "$TMP/etc:/etc/klorn-db:ro" -e POSTGRES_PASSWORD=made-up \
	postgres:17 -c config_file=/etc/klorn-db/postgresql.conf >/dev/null || { echo "NO-GO: Postgres did not start"; FAILS+=(db); exit 1; }
for _ in $(seq 120); do docker exec klorn-trial-db pg_isready -q -h 127.0.0.1 2>/dev/null && break; sleep 1; done
docker exec klorn-trial-db psql -U postgres -q -c "create role klorn login password 'made-up' bypassrls" -c 'create database klorn owner klorn' -c 'create database again owner klorn' &&
	docker exec klorn-trial-db psql -U postgres -q -d klorn -c 'alter schema public owner to klorn' && docker exec klorn-trial-db psql -U postgres -q -d again -c 'alter schema public owner to klorn' || { echo "NO-GO: Postgres does not answer"; exit 1; }
echo "  $(docker exec klorn-trial-db pg_test_fsync -s 2 -f /var/lib/postgresql/data/fsync.test 2>/dev/null | awk '/fdatasync/&&/ops/{print "disk: a commit reaches it in about " int($4) " microseconds"; exit}')"
t=$(date +%s)
# shellcheck disable=SC2086
docker run -d --name klorn-trial-api --network klorn-trial-net $EXTRA \
	-e NODE_ENV=production -e PORT=3001 -e BACKGROUND_AGENTS_DISABLED=true -e JWT_SECRET=made-up-made-up-made-up-made-up-1234 \
	-e TOKEN_ENCRYPTION_KEY="$(openssl rand -base64 32)" -e CLIENT_IP_SOURCE=x-forwarded-for -e TRUSTED_PROXY_HOPS=1 \
	-e DATABASE_URL="postgresql://klorn:made-up@klorn-trial-db:5432/klorn?connection_limit=6&sslmode=require" \
	-e WEB_URL=https://app.example.test -e FRONTEND_URL=https://app.example.test -e CORS_ORIGINS=https://app.example.test \
	-e EMAIL_LANES_ENABLED=true -e LANES_V2=true -e MAIL_V2=true -e MAIL_V3=true -e UNIFIED_HOME=true -e SHELL_V3=true -e HOME_QUEUE_MINE_ENABLED=true \
	"$IMAGE" >/dev/null || { echo "NO-GO: the API did not start"; exit 1; }
health() { docker exec klorn-trial-api node -e "fetch('http://127.0.0.1:3001/api/health').then(r=>r.json()).then(j=>process.exit(j.status==='ok'?0:1)).catch(()=>process.exit(1))" 2>/dev/null; }
up=; for _ in $(seq 100); do health && { up=1; break; }; sleep 5; done
[ -n "$up" ] || { docker logs --tail 15 klorn-trial-api; FAILS+=("API start"); echo "NO-GO: the API never became healthy"; exit 1; }
echo "  API healthy after $(($(date +%s) - t)) s, all migrations included"
t=$(date +%s); psql_ <"$HERE/rehearsal-data.sql" || { echo "NO-GO: the made-up data did not load"; FAILS+=(data); exit 1; }
docker exec klorn-trial-db psql -U postgres -d klorn -qc 'vacuum analyze'
echo "  data loaded in $(($(date +%s) - t)) s: $(psql_ -Atc "select pg_size_pretty(pg_database_size('klorn'))")"

cat >"$TMP/load.mjs" <<'JS'
// load.mjs session | <seconds> <clients> <pause ms>: pages as signed-in people ask for them
import { createHmac, createHash } from "node:crypto";
const b = (x) => Buffer.from(JSON.stringify(x)).toString("base64url"), iat = 1700000000;
const T = (i) => { const p = `${b({ alg: "HS256", typ: "JWT" })}.${b({ userId: "user-" + i, email: `person${i}@example.test`, iat, exp: 4000000000 })}`; return `${p}.${createHmac("sha256", process.env.JWT_SECRET).update(p).digest("base64url")}`; };
const [a, clients, pause] = process.argv.slice(2);
if (a === "session") { for (let i = 1; i <= 20; i++) console.log(`insert into "Device"(id,"userId","tokenHash") values('d${i}','user-${i}','${createHash("sha256").update(T(i)).digest("hex")}'); insert into "UserToken"(id,"userId",provider,"accessToken","updatedAt") values('t${i}','user-${i}','google','made-up',now());`); process.exit(0); }
const pages = { list: "/api/email?tier=QUEUE&threads=1&hideHandled=1", mail: "/api/email/mail-", counts: "/api/email/lane-counts", all: "/api/email?tier=ALL", today: "/api/today/needs-you", search: "/api/email?q=invoice" };
// Today is asked often, a full search seldom.
const mix = ["list", "list", "list", "mail", "mail", "mail", "mail", "counts", "counts", "all", "today", "today", "list", "mail", "counts", "mail", "all", "list", "mail", "search"];
const end = Date.now() + a * 1000, lat = {}, bad = {};
await Promise.all(Array.from({ length: +clients }, async (_, c) => { let r = c * 7919 + (Date.now() % 1e6) + 1; const rnd = (k) => (r = (r * 48271) % 2147483647) % k;
  while (Date.now() < end) { const u = rnd(2) ? 1 : 2 + rnd(19), n = mix[rnd(mix.length)], id = 2 * (1 + rnd(4800));
    const name = n === "mail" && u !== 1 ? "all" : n, s = performance.now(); let code;
    try { const res = await fetch(`http://127.0.0.1:3001${pages[name]}${name === "mail" ? id : ""}`, { headers: { authorization: `Bearer ${T(u)}`, "x-forwarded-for": `10.1.${rnd(250)}.${rnd(250)}` }, signal: AbortSignal.timeout(30000) }); await res.arrayBuffer(); code = res.status; } catch { code = "none"; }
    if (code !== 200) bad[`${name}:${code}`] = (bad[`${name}:${code}`] ?? 0) + 1; (lat[name] ??= []).push(performance.now() - s);
    if (+pause) await new Promise((d) => setTimeout(d, pause * (0.5 + rnd(100) / 100))); } }));
for (const [k, v] of Object.entries(lat)) { v.sort((x, y) => x - y); console.log("page", k, v.length, Math.round(v[v.length >> 1]), Math.round(v[Math.min(v.length - 1, Math.floor(v.length * 0.95))]), Math.round(v.at(-1))); }
for (const [k, n] of Object.entries(bad)) console.log("bad", k, n);
JS
run_load() { docker exec -i klorn-trial-api node --input-type=module - "$@" <"$TMP/load.mjs"; }
run_load session | psql_ || { echo "NO-GO: made-up sessions"; FAILS+=(session); exit 1; }
show() { awk '$1=="page"{printf "  %-7s %5d asked, half under %d ms, 95%% under %d ms, slowest %d ms\n",$2,$3,$4,$5,$6} $1=="bad"{print "  NOT OK " $2 " x" $3}' "$1"; }
p95() { awk -v w="$2" '$1=="page" && index(w," "$2" "){if($5>m)m=$5} END{print m+0}' "$1"; }

echo "== 2 dump and restore"
t=$(date +%s); docker exec klorn-trial-db pg_dump -U klorn -d klorn --no-owner --no-privileges -Fc -f /var/lib/postgresql/data/trial.dump; d=$?; t1=$(date +%s)
docker exec klorn-trial-db sh -c 'cd /var/lib/postgresql/data && pg_restore -l trial.dump | grep -v " SCHEMA - public " >trial.toc && pg_restore -U klorn -d again --no-owner --no-privileges --exit-on-error -L trial.toc trial.dump; r=$?; ls -l trial.dump | awk "{print \"  file \" int(\$5/1000000) \" MB\"}"; rm -f trial.dump trial.toc; exit $r'; r=$?
RESTORE=$(($(date +%s) - t1)); echo "  dump $((t1 - t)) s, restore $RESTORE s"
n1=$(psql_ -Atc 'select count(*), sum(hashtext(id||coalesce("htmlBody",$$$$)))  from "EmailMessage"'); n2=$(docker exec klorn-trial-db psql -U klorn -d again -Atc 'select count(*), sum(hashtext(id||coalesce("htmlBody",$$$$))) from "EmailMessage"')
[ $d = 0 ] && [ $r = 0 ] && [ "$n1" = "$n2" ] && want ok "the restored mails are the same ones" || want no "the restored mails are the same ones"
want "$(le $RESTORE $MAX_RESTORE_S)" "restore within $MAX_RESTORE_S s"
docker exec klorn-trial-db psql -U postgres -qc 'drop database again'

squeeze() { # MB the API is to hold, "back" to bring its swapped pages back too, seconds
	read -r amb asw < <(stat_mb klorn-trial-api); fill=$(($1 - amb - asw)); [ $fill -gt 0 ] || fill=0
	echo "  this API holds $amb MB and $asw MB of swap; the stand-in adds $fill MB to reach $1 MB"
	python3 "$TMP/fill.py" "$fill" "$API_PID" "$2" & FILLER=$!
	sleep 20; LOW=99999; si0=$(vm pswpin); so0=$(vm pswpout)
	run_load "$3" 3 600 >"$TMP/squeeze" & L=$!
	while kill -0 $L 2>/dev/null; do read -r f s < <(mem); [ "$f" -lt $LOW ] && LOW=$f; sleep 2; done
	read -r f s < <(mem); read -r pmb _ < <(stat_mb klorn-trial-db); show "$TMP/squeeze"
	echo "  least memory free for use $LOW MB, swap in use $s MB, Postgres holds $pmb MB; swapped in $((($(vm pswpin) - si0) / 256)) MB and out $((($(vm pswpout) - so0) / 256)) MB in $3 s"
	if kill -0 $FILLER 2>/dev/null; then want ok "the stand-in was not killed ($1 MB)"; else want no "the stand-in was not killed ($1 MB)"; fi
	[ -s "$TMP/squeeze" ] && ! grep -q ^bad "$TMP/squeeze" && want ok "every page answered ($1 MB)" || want no "every page answered ($1 MB)"
	kill $FILLER 2>/dev/null; wait $FILLER 2>/dev/null; FILLER=
}
cat >"$TMP/fill.py" <<'PY'
import sys, time, os
from array import array
# Holds N MB that do not compress and keeps every page in use. Once a round it also reads
# the pages of the API that are in swap (and only those), so that they come back in.
n = int(sys.argv[1]) * 1048576; pid = sys.argv[2]; back = sys.argv[3] == "back"
open("/proc/self/oom_score_adj", "w").write("500")
m = bytearray(n)
for i in range(0, n, 4096): m[i:i+16] = os.urandom(16)
def bring_back():
    with open(f"/proc/{pid}/smaps") as f, open(f"/proc/{pid}/pagemap", "rb", 0) as pages, open(f"/proc/{pid}/mem", "rb", 0) as mem:
        for l in f:
            w = l.split()
            if "-" in w[0] and not w[0].endswith(":"): a, b = (int(x, 16) for x in w[0].split("-"))
            elif w[0] == "Swap:" and w[1] != "0":
                pages.seek(a >> 9); t = array("Q"); t.frombytes(pages.read((b - a) >> 9))
                for k, v in enumerate(t):
                    if v >> 62 & 1:
                        try: mem.seek(a + k * 4096); mem.read(1)
                        except OSError: pass
while True:
    for i in range(0, n, 4096): m[i] = (m[i] + 1) & 255
    try: back and bring_back()
    except OSError: pass
    time.sleep(2)
PY
API_PID=$(docker top klorn-trial-api -eo pid,comm | awk '$2=="node"||$2=="MainThread"{print $1}' | tail -1)
run_load 20 1 300 >/dev/null
echo "== 3a Postgres beside an API as big as one that ran for days ($API_MEMORY MB)"
squeeze "$API_MEMORY" leave 120
want "$(le $MIN_FREE_MB $LOW)" "at least $MIN_FREE_MB MB stay free for use"
want "$(le "$(p95 "$TMP/squeeze" " list mail counts all today search ")" $MAX_SQUEEZE_MS)" "95% of every page within $MAX_SQUEEZE_MS ms in the squeeze"
echo "== 3b the worst: also all it has in swap comes back and stays in use ($API_TOTAL MB). It must live through it; slow is allowed"
squeeze "$API_TOTAL" back 60
WORST="WORST CASE: all swapped memory of the API back at once: $LOW MB free, slowest page $(awk '$1=="page"&&$6>m{m=$6} END{printf "%.1f", m/1000}' "$TMP/squeeze") s. An API and the database share this machine during a switch, not for days"

echo "== 4 normal pace, $MINUTES minutes"
if [ "$MINUTES" -gt 0 ]; then
	run_load $((MINUTES * 60)) 2 3000 >"$TMP/normal" & L=$!
	echo "  minute  free  swap  Postgres  API  API-swap  (MB)"
	for m in $(seq "$MINUTES"); do
		sleep 60; read -r f s < <(mem); read -r p _ < <(stat_mb klorn-trial-db); read -r a w < <(stat_mb klorn-trial-api)
		printf '  %6d %5d %5d %9d %4d %9d\n' "$m" "$f" "$s" "$p" "$a" "$w"; echo "$m $((p + a + w))" >>"$TMP/creep"
		kill -0 $L 2>/dev/null || break
	done; wait $L; show "$TMP/normal"
	[ -s "$TMP/normal" ] && ! grep -q ^bad "$TMP/normal" && want ok "every page answered" || want no "every page answered"
	want "$(le "$(p95 "$TMP/normal" " list mail counts all ")" $MAX_PAGE_MS)" "95% of the usual pages within $MAX_PAGE_MS ms"
	want "$(le "$(p95 "$TMP/normal" " today ")" $MAX_HEAVY_MS)" "95% of Today within $MAX_HEAVY_MS ms"
	if [ "$MINUTES" -ge 30 ]; then
		creep=$(awk -v n="$MINUTES" '$1>=5&&$1<=15{a+=$2;x++} $1>n-10{b+=$2;y++} END{print int(b/y-a/x)}' "$TMP/creep")
		want "$(le "$creep" $MAX_CREEP_MB)" "memory grew by $creep MB, at most $MAX_CREEP_MB"
	else want no "no answer about memory that creeps: it takes 30 minutes at least"; fi
else want no "no answer about memory that creeps: --minutes 0"; fi

echo "== verdict"
read -r st1 al1 < <(steal); echo "  CPU time the host took away: $((100 * (st1 - st0) / (al1 - al0 + 1)))%"
OOMS=$(($(vm oom_kill) - OOM0)); echo "  processes killed for memory: $OOMS"; want "$(le $OOMS 0)" "nothing was killed for memory"
[ "$(docker inspect -f '{{.State.Running}}{{.State.OOMKilled}}{{.RestartCount}}' klorn-trial-db)" = truefalse0 ] && [ "$(docker inspect -f '{{.State.Running}}' klorn-trial-api)" = true ] && want ok "both still run" || want no "both still run"
[ -z "$PEER" ] || want "$(le "${rtt:-999}" $MAX_PING_MS)" "ping within $MAX_PING_MS ms"
echo "$WORST"
if [ ${#FAILS[@]} = 0 ]; then echo "GO"; exit 0; fi
echo "NO-GO: $(printf '%s; ' "${FAILS[@]}")"; exit 1
