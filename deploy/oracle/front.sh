#!/bin/bash
# Points Caddy at the API that is to answer the users, without a restart
# (docs/deploy/oracle-cloud.md). Run as root on the VM that has the public address.
#
#   front.sh <host:port> <commit>   e.g. front.sh 10.77.0.2:3001 c3b36081...
#   front.sh check <host:port> <commit>   only asks, changes nothing
#   front.sh show                   where Caddy sends the users now
#   front.sh way file | way reload  how it is told, see below
#   front.sh mend                   puts a wrong word right
#
# Two ways. "reload": the address stands in the Caddyfile, and Caddy loads it anew.
# "file": the Caddyfile names a file, front/to, that holds one name, and Caddy reads
# it at every request, so nothing is loaded anew and no connection is closed. That
# needs compose.two.yml (it mounts the folder). "way" changes from one to the other
# without sending the users anywhere else.
#
# Asks the target from inside Caddy's container first, so the way itself is tested
# too. Anything but a healthy API with this commit changes nothing (exit 1).
# Exit 3: do not go back to the old side. Either Caddy already sends users there,
# but the file could not be written, so a restart of Caddy would go back to the old
# one; or it sees neither word, and nobody knows where the users go.
set -uo pipefail
DIR=${KLORN_DIR:-/opt/klorn}
C=${CADDY_CONTAINER:-klorn-caddy-1}
WORD=$DIR/front/to
# The port stands behind the file's name, else Caddy adds :80 of its own.
FILE='{file./etc/caddy/front/to}:3001'
line() { sed -nE 's/^[[:space:]]*reverse_proxy[[:space:]]+([^[:space:]]+).*/\1/p' "$DIR/Caddyfile"; }
now() { local l; l=$(line); if [ "$l" = "$FILE" ]; then echo "$(cat "$WORD" 2>/dev/null):3001"; else echo "$l"; fi; }
stop() { echo "NOTHING DONE: $1"; exit 1; }
# With two sides only their two addresses are right ones.
known() {
	[ -r "$DIR/sides" ] || return 0
	# shellcheck source=/dev/null
	(. "$DIR/sides" && { [ "$1" = "${A_AT:-}" ] || [ "$1" = "${B_AT:-}" ]; })
}
# Whole or not at all: written beside its place, on the disk, then moved over it.
word() {
	install -d -m 700 "$DIR/front" && (umask 077; printf %s "$1" >"$WORD.next") && chmod 600 "$WORD.next" && sync "$WORD.next" && mv "$WORD.next" "$WORD"
}
# What Caddy itself sees. No answer, or no file, is never a yes.
seen() { local x; x=$(docker exec "$C" cat /etc/caddy/front/to 2>/dev/null) && [ -n "$x" ] && [ "$x" = "$1" ]; }
# Caddy keeps the running configuration when the new one is refused. Requests
# under way finish on the old API; live connections (/ws) are closed and come back.
load() {
	local new
	new=$(sed -E "s#^([[:space:]]*reverse_proxy[[:space:]]+)[^[:space:]]+#\\1$1#" "$DIR/Caddyfile")
	docker exec -i "$C" caddy reload --config - --adapter caddyfile <<<"$new" >/dev/null 2>&1 ||
		stop "Caddy refused the configuration, users stay where they were"
	# Written in place: the file is mounted by itself, a replaced one would not be seen.
	printf '%s\n' "$new" >"$DIR/Caddyfile" || { echo "LOADED, FILE NOT WRITTEN: $1"; exit 3; }
}

[ "${1:-}" = show ] && { now; exit 0; }
[ "$(line | wc -l)" = 1 ] || stop "the Caddyfile must hold exactly one reverse_proxy line"
[ "$(docker inspect -f '{{.State.Running}}' "$C" 2>/dev/null)" = true ] || stop "Caddy does not run"

if [ "${1:-}" = way ]; then
	old=$(now)
	case "${2:-}" in
	file)
		[ "$(line)" != "$FILE" ] || { echo "ALREADY: file, users go to $old"; exit 0; }
		# Without it no word could be told from a wrong one.
		[ -r "$DIR/sides" ] || stop "no $DIR/sides yet, it names the two sides"
		{ [[ $old == *:3001 ]] && known "$old"; } || stop "$old is not one of the two sides with port 3001"
		word "${old%:3001}" || stop "the word was not written"
		seen "${old%:3001}" || stop "Caddy does not see the folder: make its container anew with compose.two.yml"
		load "$FILE" ;;
	reload)
		[ "$(line)" = "$FILE" ] || { echo "ALREADY: reload, users go to $old"; exit 0; }
		{ [[ $old =~ ^[a-z0-9.-]+:3001$ ]] && known "$old"; } || stop "the word is wrong, first: front.sh mend"
		load "$old" ;;
	*) stop "front.sh way file | way reload" ;;
	esac
	echo "WAY: $2, users go to $old as before"; exit 0
fi

if [ "${1:-}" = mend ]; then
	old=$(now)
	if known "$old" && [[ $old =~ ^[a-z0-9.-]+:[0-9]+$ ]]; then
		# The word on this VM says nothing if Caddy does not see it.
		[ "$(line)" != "$FILE" ] || seen "${old%:3001}" ||
			{ echo "LOOK AT IT NOW: Caddy does not see the folder, make its container anew with compose.two.yml"; exit 2; }
		echo "OK, users go to $old"; exit 0
	fi
	[ "$(line)" = "$FILE" ] && [ -r "$DIR/sides" ] || stop "no word to put right here"
	# mend.sh holds the lock already when it asks.
	[ -n "${MEND_INSIDE:-}" ] || { exec 8>"$DIR/sides.lock"; flock -n 8 || stop "another order runs"; }
	# The side that really holds the work, as it says itself, not as a file says.
	live=$("$DIR/sides.sh" show | sed -nE 's/^([ab]): .* role=live.*/\1/p')
	[[ $live =~ ^[ab]$ ]] || { echo "LOOK AT IT NOW: the users go nowhere (\"$old\"), and not exactly one side says live"; exit 2; }
	# shellcheck source=/dev/null
	. "$DIR/sides"
	n=${live^^}_AT; to=${!n}
	docker exec "$C" wget -T 5 -qO- "http://$to/api/health" 2>/dev/null | grep -q '"status":"ok"' ||
		{ echo "LOOK AT IT NOW: the users go nowhere (\"$old\"), and $live is live but not healthy"; exit 2; }
	word "${to%:3001}" && seen "${to%:3001}" || { echo "LOOK AT IT NOW: the word was not written"; exit 2; }
	echo "PUT RIGHT: the users went nowhere (\"$old\"), they go to $live again, $to"; exit 0
fi

only=; [ "${1:-}" = check ] && { only=1; shift; }
to=${1:-}; commit=${2:-}
[[ $to =~ ^[a-z0-9.-]+:[0-9]{2,5}$ ]] || stop "first argument must be host:port"
[[ $commit =~ ^[0-9a-f]{40}$ ]] || stop "second argument must be the full commit"
known "$to" || stop "$to is not one of the two sides"

health=$(docker exec "$C" wget -T 5 -qO- "http://$to/api/health" 2>/dev/null) || stop "$to does not answer"
grep -q '"status":"ok"' <<<"$health" || stop "$to is not healthy"
grep -q "$commit" <<<"$health" || stop "$to runs another commit"
# Before anything is moved: does Caddy see the word at all?
[ "$(line)" != "$FILE" ] || [ ! -s "$WORD" ] || seen "$(cat "$WORD")" ||
	stop "Caddy does not see the folder: make its container anew with compose.two.yml"
[ -n "$only" ] && { echo "OK $to"; exit 0; }

old=$(now)
if [ "$(line)" = "$FILE" ]; then
	[[ $to == *:3001 ]] || stop "the port must be 3001"
	before=$(cat "$WORD" 2>/dev/null)
	word "${to%:3001}" || stop "the word was not written, users stay on $old"
	seen "${to%:3001}" || {
		word "$before" && seen "$before" && stop "Caddy did not see the new word, users stay on $old"
		echo "LOOK AT IT NOW: Caddy sees neither the new word nor the old one, nobody knows where the users go"; exit 3
	}
else
	load "$to"
fi
echo "SWITCHED $old -> $to"
