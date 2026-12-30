#!/bin/bash
# Points Caddy at the API that is to answer the users, without a restart
# (docs/deploy/oracle-cloud.md). Run as root on the VM that has the public address.
#
#   front.sh <host:port> <commit>   e.g. front.sh 10.77.0.2:3001 c3b36081...
#   front.sh check <host:port> <commit>   only asks, changes nothing
#   front.sh show                   where Caddy sends the users now
#
# Asks the target from inside Caddy's container first, so the way itself is tested
# too. Anything but a healthy API with this commit changes nothing (exit 1).
# Exit 3: Caddy already sends users there, but the file could not be written, so
# a restart of Caddy would go back to the old one.
set -uo pipefail
DIR=${KLORN_DIR:-/opt/klorn}
C=${CADDY_CONTAINER:-klorn-caddy-1}
now() { sed -nE 's/^[[:space:]]*reverse_proxy[[:space:]]+([^[:space:]]+).*/\1/p' "$DIR/Caddyfile"; }
stop() { echo "NOTHING DONE: $1"; exit 1; }

[ "${1:-}" = show ] && { now; exit 0; }
only=; [ "${1:-}" = check ] && { only=1; shift; }
to=${1:-}; commit=${2:-}
[[ $to =~ ^[a-z0-9.-]+:[0-9]{2,5}$ ]] || stop "first argument must be host:port"
[[ $commit =~ ^[0-9a-f]{40}$ ]] || stop "second argument must be the full commit"
[ "$(now | wc -l)" = 1 ] || stop "the Caddyfile must hold exactly one reverse_proxy line"
[ "$(docker inspect -f '{{.State.Running}}' "$C" 2>/dev/null)" = true ] || stop "Caddy does not run"

health=$(docker exec "$C" wget -T 5 -qO- "http://$to/api/health" 2>/dev/null) || stop "$to does not answer"
grep -q '"status":"ok"' <<<"$health" || stop "$to is not healthy"
grep -q "$commit" <<<"$health" || stop "$to runs another commit"
[ -n "$only" ] && { echo "OK $to"; exit 0; }

old=$(now)
new=$(sed -E "s/^([[:space:]]*reverse_proxy[[:space:]]+)[^[:space:]]+/\1$to/" "$DIR/Caddyfile")
# Caddy keeps the running configuration when the new one is refused. Requests
# under way finish on the old API; live connections (/ws) are closed and come back.
docker exec -i "$C" caddy reload --config - --adapter caddyfile <<<"$new" >/dev/null 2>&1 ||
	stop "Caddy refused the configuration, users stay on $old"
# Written in place: the file is mounted by itself, a replaced one would not be seen.
printf '%s\n' "$new" >"$DIR/Caddyfile" || { echo "SWITCHED to $to, FILE NOT WRITTEN"; exit 3; }
echo "SWITCHED $old -> $to"
