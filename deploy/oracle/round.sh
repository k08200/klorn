#!/bin/bash
# An update without a stop, there and back: the API lives on a and is a guest on b
# only for the minutes of an update (docs/deploy/oracle-two-vms.md). Run as root on a.
#
#   round.sh go <commit>     a -> b -> a: b starts the version and serves the users,
#                            a gets it meanwhile and takes them back, b is stopped
#   round.sh home <commit>   only the second half: when an earlier trip ended on b
#
# The LAST LINE says how it ended:
#   0  DONE       a serves the users with this version, b is stopped
#   1  NOTHING    a serves the users as before, b is stopped or was never started
#   2  LOOK NOW   not known who serves the users, or they get errors
#   3  ON B       b serves the users and goes on doing so; a did not take them back
#   4  B STILL RUNS   a serves the users, only b was not stopped
# Start it as a unit of its own, then no lost connection can end it half way:
#   systemd-run -q --unit=klorn-round -p UMask=0077 -p StandardOutput=append:/opt/klorn/round.log \
#     -p StandardError=append:/opt/klorn/round.log /opt/klorn/round.sh go <commit>
set -uo pipefail
DIR=${KLORN_DIR:-/opt/klorn}
HOLD=${HOLD_S:-30}
MIN_A=${MIN_A_MB:-150} MIN_B=${MIN_B_MB:-300} # free memory; b has to start an API
MAX_USED=${MAX_USED:-9}                      # of the pooler's 15: b brings 5, a migration 1
end() { echo; echo "$(date -u +%H:%M:%S) $2"; exit "$1"; }
[ "$(id -u)" = 0 ] || end 1 "NOTHING: run as root"
# shellcheck source=/dev/null
. "$DIR/sides" || end 1 "NOTHING: no $DIR/sides"
what=${1:-} commit=${2:-}
[[ $what =~ ^(go|home)$ && $commit =~ ^[0-9a-f]{40}$ ]] || end 1 "NOTHING: round.sh go|home <full commit>"
exec 7>"$DIR/round.lock"; flock -n 7 || end 1 "NOTHING: another trip runs"
trap '' HUP INT TERM

# Where the users are: "a" or "b" when that side says live, Caddy sends them there and
# it answers through Caddy's own way. Anything else is "?".
place() {
	local n s x at
	for n in 1 2 3; do
		s=$("$DIR/switch.sh" status 2>/dev/null)
		x=$(sed -nE 's/^([ab]) .*: live$/\1/p' <<<"$s")
		[ "$x" = a ] && at=$A_AT || at=$B_AT
		if [[ $x =~ ^[ab]$ ]] && grep -qxF "users go to: $at" <<<"$s" &&
			docker exec "${CADDY_CONTAINER:-klorn-caddy-1}" wget -T 5 -qO- "http://$at/api/health" 2>/dev/null | grep -q '"status":"ok"'; then echo "$x"; return; fi
		[ $n = 3 ] || sleep 5
	done
	echo "?"
}
side_run() { local n="${1^^}_RUN"; ${!n:-env} "${@:2}"; }
free_mb() { side_run "$1" cat /proc/meminfo 2>/dev/null | awk '/^MemAvailable:/{print int($2/1024)}'; }
role() { "$DIR/switch.sh" status 2>/dev/null | sed -nE "s/^$1 .*: ([a-z]+)\$/\1/p"; }
# How many connections our own role holds now, this question among them.
used() {
	docker exec -i -w /app/packages/api "$A_BOX" node - <<-'JS' 2>/dev/null
		const { PrismaClient } = require("@prisma/client");
		const u = new URL(process.env.DATABASE_URL); u.searchParams.set("connection_limit", "1");
		const p = new PrismaClient({ datasourceUrl: u.href });
		p.$queryRawUnsafe("select count(*)::int n from pg_stat_activity where usename = current_user")
		  .then((r) => { console.log(r[0].n); process.exit(0); }).catch(() => process.exit(1));
	JS
}
runs() { "$DIR/sides.sh" show | sed -nE "s/^$1: ([0-9a-f]{9}) .*/\1/p"; }

p=$(place)
if [ "$what" = go ]; then
	[ "$p" = a ] || end 1 "NOTHING: the users are not on a ($p), so there is no trip to begin. \"home\" brings them back from b"
	fa=$(free_mb a) fb=$(free_mb b) u=$(used)
	echo "before: free memory a ${fa:-?} MB, b ${fb:-?} MB; connections in use ${u:-?}"
	[ "${fa:-0}" -ge "$MIN_A" ] && [ "${fb:-0}" -ge "$MIN_B" ] || end 1 "NOTHING: too little free memory, or b was not reached"
	[ "${u:-99}" -le "$MAX_USED" ] || end 1 "NOTHING: ${u:-?} connections in use, at most $MAX_USED"
	echo "== 1 of 3: b gets ${commit:0:9} and the users"
	"$DIR/sides.sh" to "$commit"; r=$?
	p=$(place)
	if [ "$p" = a ]; then
		# b must not stay as a guest that nobody needs. Refuses by itself unless a is live.
		"$DIR/switch.sh" stop-old || true
		end 1 "NOTHING: a serves the users as before, b did not take them (exit $r)"
	fi
	[ "$p" = b ] || end 2 "LOOK NOW: after the way to b it is not clear who serves the users (exit $r). sides.sh show"
	[ $r = 0 ] || end 3 "ON B: b serves the users, but the way there ended with $r. Look, then: round.sh home $commit"
	sleep "$HOLD"
	p=$(place)
fi
[ "$p" = b ] || end 2 "LOOK NOW: the users should be on b and are not ($p). sides.sh show"
echo "== 2 of 3: a gets ${commit:0:9} and takes the users back"
# a is still warm when it runs this version already: then nothing is started again.
if [ "$(runs a)" = "${commit:0:9}" ] && [[ $(role a) =~ ^(standby|stopped)$ ]]; then "$DIR/switch.sh" to a "$commit"; r=$?
else "$DIR/sides.sh" to "$commit"; r=$?; fi
p=$(place)
[ "$p" = b ] && end 3 "ON B: b SERVES THE USERS AND GOES ON DOING SO. a did not take them back (exit $r), nothing was stopped on b. Look at a, then: round.sh home $commit"
[ "$p" = a ] && [ $r != 2 ] || end 2 "LOOK NOW: after the way back it is not clear who serves the users (exit $r). sides.sh show"
echo "== 3 of 3: b is stopped"
"$DIR/switch.sh" stop-old || end 4 "B STILL RUNS: a serves the users with ${commit:0:9}. Stop b: switch.sh stop-old"
[ "$(place)" = a ] && [ "$(runs a)" = "${commit:0:9}" ] || end 2 "LOOK NOW: b is stopped, and a does not answer as it should. sides.sh show"
end 0 "DONE: a serves the users with ${commit:0:9}, b is stopped"
