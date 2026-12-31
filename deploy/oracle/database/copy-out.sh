#!/usr/bin/env bash
# The nightly copy (docs/deploy/own-database.md): dump, prove that it restores, encrypt,
# hand it in. Run by klorn-db-copy.timer on the machine with the primary; on the standby
# it does nothing, so the timer can be on for both.
#
#   copy-out.sh          the whole run
#   copy-out.sh check    the last good copy is younger than 26 hours (exit 0)
#
# /opt/klorn-db/copy.env (root, mode 600):
#   AGE_RECIPIENT=age1...        the PUBLIC key. The private one never comes here
#   UPLOAD_URL=https://.../o/    a link that can only ADD files to the backup bucket: it
#                                cannot read, list, replace or delete one
#   LINK_EXPIRES=2030-01-31
#   ALIVE_URL=                   optional: called after a good run; silence is the alarm
set -uo pipefail
DIR=${KLORN_DB_DIR:-/opt/klorn-db} NAME=${KLORN_DB_NAME:-klorn-db}
W=$DIR/work DONE=$DIR/last-copy
fail() { echo "NO COPY TODAY: $1" >&2; exit 1; }
sql() { docker exec -i -u postgres "$NAME" psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
if [ "${1:-}" = check ]; then
	[ -n "$(find "$DONE" -mmin -1560 2>/dev/null)" ] || fail "the last good one: $(cat "$DONE" 2>/dev/null || echo never)"
	echo "OK $(cat "$DONE")"; exit 0
fi
r=$(sql -c 'select pg_is_in_recovery()') || fail "Postgres does not answer"
[ "$r" = f ] || { echo "standby: the primary makes the copy"; exit 0; }
# shellcheck source=/dev/null
. "$DIR/copy.env" || fail "no copy.env"
[[ ${AGE_RECIPIENT:-} == age1* && ${UPLOAD_URL:-} == http*/o/ ]] || fail "copy.env: AGE_RECIPIENT or UPLOAD_URL"
command -v age >/dev/null || fail "age is not installed"
exec 9>"$DIR/move.lock"; flock -n 9 || fail "a move runs"
umask 077
trap 'rm -f "$W"/copy.*; sql -c "drop database if exists copy_check with (force)" >/dev/null 2>&1' EXIT
free=$(df -Pm "$DIR" | awk 'NR==2{print $4}'); size=$(sql -c "select pg_database_size('klorn')/1048576")
[ "$free" -gt $((3 * size + 2000)) ] || fail "too little disk: $free MB free, the database has $size MB"

install -m 644 "$DIR/checksums.sql" "$W/copy.sql"
# One snapshot for the dump and the counts, so the comparison is exact while people work.
docker exec -i -u postgres "$NAME" bash -s <<'IN' || fail "the dump"
	set -e
	exec 3> >(psql -X -q -At -d klorn >/work/copy.snap)
	# It waits while pg_dump works, longer than the 60 s that postgresql.conf allows.
	echo "set idle_in_transaction_session_timeout=0; begin isolation level repeatable read read only; select pg_export_snapshot();" >&3
	for _ in $(seq 50); do [ -s /work/copy.snap ] && break; sleep 0.1; done
	pg_dump -d klorn --schema=public --extension=pg_trgm --no-owner --no-privileges --format=custom --snapshot="$(cat /work/copy.snap)" --file=/work/copy.dump
	# checksums.sql opens a transaction of its own; here it must stay in ours.
	grep -vE '^(begin|commit)' /work/copy.sql >/work/copy.sql2
	echo '\i /work/copy.sql2' >&3; echo 'commit;' >&3; exec 3>&-; wait
	tail -n +2 /work/copy.snap >/work/copy.live
IN
docker exec -i -u postgres "$NAME" bash -s <<'IN' || fail "it does not restore"
	set -e
	psql -X -q -c 'drop database if exists copy_check with (force)' -c 'create database copy_check'
	pg_restore -l /work/copy.dump | grep -v -E '^[0-9]+; [0-9]+ [0-9]+ SCHEMA - public ' >/work/copy.toc
	pg_restore -d copy_check --no-owner --no-privileges --exit-on-error -L /work/copy.toc /work/copy.dump
	psql -X -q -At -d copy_check -f /work/copy.sql >/work/copy.back
IN
[ "$(wc -l <"$W/copy.live")" -gt 50 ] && diff "$W/copy.live" "$W/copy.back" >/dev/null || fail "what came back is not what is live"
name="klorn-db-$(date -u +%Y-%m-%dT%H%MZ).dump.age"
age --encrypt --recipient "$AGE_RECIPIENT" --output "$W/copy.age" "$W/copy.dump" || fail "age"
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 900 --retry 3 -T "$W/copy.age" -H "Content-MD5: $(openssl md5 -binary "$W/copy.age" | base64)" -H 'If-None-Match: *' "$UPLOAD_URL$name") || true
[ "$code" = 200 ] || fail "the upload was refused ($code)"
echo "$name $(stat -c %s "$W/copy.age") bytes" >"$DONE"; echo "COPIED $(cat "$DONE"), restored and compared first"
[ -z "${ALIVE_URL:-}" ] || curl -fsS -m 20 -o /dev/null "$ALIVE_URL" || echo "the sign of life was not taken"
left=$((($(date -u -d "${LINK_EXPIRES:-1970-01-01}" +%s) - $(date -u +%s)) / 86400))
[ "$left" -gt 30 ] || { echo "The copy is safe, but the upload link ends in $left days: make a new one" >&2; exit 1; }
