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
# It does not end when the connection to this machine does.
set -uo pipefail
DIR=${KLORN_DIR:-/opt/klorn}
HOLD=${HOLD_S:-30}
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
runs() { "$DIR/sides.sh" show | sed -nE "s/^$1: ([0-9a-f]{9}) .*/\1/p"; }

p=$(place)
if [ "$what" = go ]; then
	[ "$p" = a ] || end 1 "NOTHING: the users are not on a ($p), so there is no trip to begin. \"home\" brings them back from b"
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
"$DIR/sides.sh" to "$commit"; r=$?
p=$(place)
[ "$p" = b ] && end 3 "ON B: b SERVES THE USERS AND GOES ON DOING SO. a did not take them back (exit $r), nothing was stopped on b. Look at a, then: round.sh home $commit"
[ "$p" = a ] && [ $r != 2 ] || end 2 "LOOK NOW: after the way back it is not clear who serves the users (exit $r). sides.sh show"
echo "== 3 of 3: b is stopped"
"$DIR/switch.sh" stop-old || end 4 "B STILL RUNS: a serves the users with ${commit:0:9}. Stop b: switch.sh stop-old"
[ "$(place)" = a ] && [ "$(runs a)" = "${commit:0:9}" ] || end 2 "LOOK NOW: b is stopped, and a does not answer as it should. sides.sh show"
end 0 "DONE: a serves the users with ${commit:0:9}, b is stopped"
