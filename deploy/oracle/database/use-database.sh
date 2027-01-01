#!/usr/bin/env bash
# Which database the API of this machine uses: changes the one line DATABASE_URL in the
# API's settings file (docs/deploy/own-database.md). Run as root, on a and on b.
#
#   use-database.sh own [--force]    our own Postgres, wherever its primary is now
#   use-database.sh back [--force]   the line as it was before our own came
#   use-database.sh status           which one it is, and a short hash to compare a with b
#
# Neither value is ever shown: hashes only. Everything else in the file stays as it is,
# byte for byte. Refused while an API runs here: it would go on with the old database.
# Exit 0: done, or it was so already. 1: nothing was changed.
set -euo pipefail
DIR=${KLORN_DB_DIR:-/opt/klorn-db}
ENV_FILE=${API_ENV_FILE:-/opt/klorn/api.env}
KEEP=$DIR/api-env
stop() { echo "NOTHING CHANGED: $1" >&2; exit 1; }
[ "$(id -u)" = 0 ] || stop "run as root"
[ -f "$ENV_FILE" ] && [ ! -L "$ENV_FILE" ] || stop "$ENV_FILE is no plain file"
# Compose reads this file after the other one, so a line in it would win.
! grep -qs '^DATABASE_URL=' "$(dirname "$ENV_FILE")/api.soak.env" || stop "api.soak.env sets DATABASE_URL too"
exec 9>"$DIR/use-database.lock"; flock -n 9 || stop "another one runs"
umask 077
running() { docker ps -q --filter "label=com.docker.compose.project=${API_PROJECT:-klorn}" --filter label=com.docker.compose.service=api; }
line() { # file: its one DATABASE_URL line
	[ "$(grep -c '^DATABASE_URL=' "$1")" = 1 ] || stop "$1 must have DATABASE_URL exactly once"
	grep '^DATABASE_URL=' "$1"
}
hash() { sha256sum | cut -c1-12; }
rest() { grep -v '^DATABASE_URL=' "$1" | sha256sum; }

case "${1:-}" in
status)
	line "$ENV_FILE" >/dev/null; now=$(line "$ENV_FILE" | hash)
	if [ -s "$DIR/database-url" ] && [ "$now" = "$(sed 's/^/DATABASE_URL=/' "$DIR/database-url" | hash)" ]; then w="our own"; else w="another one"; fi
	echo "$w, line $now, rest $(rest "$ENV_FILE" | cut -c1-12)"; exit 0 ;;
own) "$DIR/setup.sh" url >/dev/null || stop "setup.sh url did not find a primary"
	new=$DIR/database-url.line; trap 'rm -f "$new"' EXIT; sed 's/^/DATABASE_URL=/' "$DIR/database-url" >"$new" ;;
back) new=$KEEP/line; [ -s "$new" ] || stop "there is no earlier line here" ;;
*) stop "usage: use-database.sh own | back | status" ;;
esac

line "$ENV_FILE" >/dev/null; line "$new" >/dev/null
want=$(line "$new" | hash)
if [ "$(line "$ENV_FILE" | hash)" = "$want" ]; then echo "SO ALREADY: line $want"; exit 0; fi
[ -z "$(running)" ] || [ "${2:-}" = --force ] || stop "an API runs here. Stop it first; --force writes the file for its next start"
install -d -m 700 "$KEEP"
cp "$ENV_FILE" "$KEEP/api.env.$(date -u +%Y%m%dT%H%M%SZ)"; chmod 600 "$KEEP"/api.env.*
# Beside the file, so that the replacement is one step; same owner and rights as before.
tmp=$(mktemp "$ENV_FILE.XXXXXX"); trap 'rm -f "$tmp" "$DIR/database-url.line"' EXIT
python3 - "$ENV_FILE" "$new" "$tmp" <<'P'
import sys
old, new, out = (open(p, m) for p, m in zip(sys.argv[1:], ("rb", "rb", "wb")))
line = new.readline().rstrip(b"\n")
for l in old: out.write(line + l[len(l.rstrip(b"\n")):] if l.startswith(b"DATABASE_URL=") else l)
P
[ "$(line "$tmp" | hash)" = "$want" ] && [ "$(rest "$tmp")" = "$(rest "$ENV_FILE")" ] || stop "the new file is not what it should be"
# "back" means Supabase, also after a promotion or a new password: only a line that is
# not our own is worth keeping.
if [ "$1" = own ] && ! grep -q '^DATABASE_URL=.*@10\.77\.' "$ENV_FILE"; then line "$ENV_FILE" >"$KEEP/line"; fi
chown --reference="$ENV_FILE" "$tmp"; chmod 600 "$tmp"; sync "$tmp"; mv -f "$tmp" "$ENV_FILE"
echo "CHANGED: line $(line "$ENV_FILE" | hash). The next start of the API uses it"
