#!/bin/bash
# TRIAL. The front is one name in a file that Caddy reads at every request: no reload.
# The file holds the name only. The port stands in the Caddyfile, else Caddy adds its own :80.
set -uo pipefail
DIR=${KLORN_DIR:-/opt/klorn}; C=${CADDY_CONTAINER:-klorn-caddy-1}; F=$DIR/front/to
stop() { echo "NOTHING DONE: $1"; exit 1; }
[ "${1:-}" = show ] && { echo "$(cat "$F"):3001"; exit 0; }
only=; [ "${1:-}" = check ] && { only=1; shift; }
to=${1:-}; commit=${2:-}
[[ $to =~ ^[a-z0-9.-]+:3001$ ]] || stop "first argument must be host:3001"
[[ $commit =~ ^[0-9a-f]{40}$ ]] || stop "second argument must be the full commit"
[ "$(docker inspect -f '{{.State.Running}}' "$C" 2>/dev/null)" = true ] || stop "Caddy does not run"
health=$(docker exec "$C" wget -T 5 -qO- "http://$to/api/health" 2>/dev/null) || stop "$to does not answer"
grep -q '"status":"ok"' <<<"$health" || stop "$to is not healthy"
grep -q "$commit" <<<"$health" || stop "$to runs another commit"
[ -n "$only" ] && { echo "OK $to"; exit 0; }
old=$(cat "$F")
# Whole or not at all: written beside it, on the disk, then renamed.
printf %s "${to%:3001}" >"$F.next" && chmod 644 "$F.next" && sync "$F.next" && mv "$F.next" "$F" || stop "the word was not written"
[ "$(docker exec "$C" cat /etc/caddy/front/to)" = "${to%:3001}" ] || { printf %s "$old" >"$F.next"; chmod 644 "$F.next"; mv "$F.next" "$F"; stop "Caddy does not see the new word"; }
echo "SWITCHED $old:3001 -> $to"
