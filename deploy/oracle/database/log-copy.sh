#!/usr/bin/env bash
# The second copy of our own Postgres without a second running database
# (docs/deploy/own-database.md). Run as root on the machine WITHOUT the primary. A small
# program takes the log of changes as it is written over there and puts it on this disk;
# once a day comes a whole copy. Nothing is replayed before it is needed: that is what a
# standby does all the time, and what a very small machine cannot spare beside the API.
#
#   log-copy.sh start          a whole copy, then the log from there on
#   log-copy.sh base           a new whole copy; keeps two and the log they need (timer)
#   log-copy.sh status         exit 0: it follows, and the whole copy is younger than 26 hours
#   log-copy.sh stop           ends it and frees the primary from keeping log for it
#   log-copy.sh serve --old-is-off   the primary is gone: makes a database of the copy and the
#                              log, here, as the new primary. Then use-database.sh own
#
# Needs the passwords and files of this machine first: setup.sh take-part, or an earlier
# setup.sh standby whose database is stopped.
set -euo pipefail
DIR=${KLORN_DB_DIR:-/opt/klorn-db} NAME=${KLORN_DB_NAME:-klorn-db} RATE=${BASE_RATE:-4M}
export DB_NAME=$NAME
R=$NAME-log L=$DIR/log
stop() { echo "NOTHING DONE: $1" >&2; exit 1; }
[ "$(id -u)" = 0 ] || stop "run as root"
# shellcheck source=/dev/null
. "$DIR/.env" 2>/dev/null || stop "no $DIR/.env: setup.sh take-part first"
IMG=${DB_IMAGE:-$(sed -nE 's/^ *image: \$\{DB_IMAGE:-(.*)\}$/\1/p' "$DIR/compose.yml")}
C="host=$PARTNER user=klorn_copy sslmode=require passfile=/etc/klorn-db/passfile connect_timeout=8"
run() { docker run --rm --init --network host --user postgres --memory 60m --cpu-shares 128 ${EXTRA:-} -v "$DIR/etc:/etc/klorn-db:ro" -v "$L:/log" "$IMG" "$@"; }
there() { run psql "$C dbname=postgres" -X -qAtc "$1"; }
one() { exec 8>"$DIR/log-copy.lock"; flock -n 8 || stop "another one runs"; }
base() { # into a new folder, which gets its name only when it is whole
	local n; n=$(date -u +%Y%m%dT%H%M%SZ)
	rm -rf "$L"/base/new.*; install -d -m 700 -o 999 -g 999 "$L/base/new.$n"
	run pg_basebackup -d "$C application_name=copy" -D "/log/base/new.$n" -Ft -X none --checkpoint=spread --max-rate="$RATE" --no-sync || stop "the whole copy did not come"
	sync -f "$L"; mv "$L/base/new.$n" "$L/base/$n"
	# Two whole copies stay, and the log from the older one on.
	local old; while [ "$(find "$L/base" -mindepth 1 -maxdepth 1 | wc -l)" -gt 2 ]; do old=$(find "$L/base" -mindepth 1 -maxdepth 1 | sort | head -1); rm -rf "$old"; done
	old=$(find "$L/base" -mindepth 1 -maxdepth 1 | sort | head -1)
	local first; first=$(tar -xOf "$old/base.tar" backup_label | sed -nE 's/.*\(file ([0-9A-F]{24})\).*/\1/p')
	[ -n "$first" ] && run pg_archivecleanup /log/wal "$first"
	echo "WHOLE COPY $n, $(du -sm "$L/base/$n" | cut -f1) MB, log $(du -sm "$L/wal" | cut -f1) MB"
}

case "${1:-}" in
start)
	one; [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" != true ] || stop "a database runs here"
	[ "$(there 'select pg_is_in_recovery()')" = f ] || stop "$PARTNER is no primary that answers"
	install -d -m 700 -o 999 -g 999 "$L" "$L/wal" "$L/base"
	# A standby that was here before is not waited for any more: the primary kept log for it.
	there "select pg_drop_replication_slot(slot_name) from pg_replication_slots where slot_name='standby' and not active" >/dev/null
	[ "$(there "select count(*) from pg_replication_slots where slot_name='log_copy'")" = 1 ] || there "select pg_create_physical_replication_slot('log_copy', true)" >/dev/null
	docker rm -f "$R" >/dev/null 2>&1 || true
	# It asks again by itself when the line or the primary was away.
	docker run -d --name "$R" --restart unless-stopped --init --network host --user postgres --memory 40m ${EXTRA:-} --log-opt max-size=1m --log-driver "${LOG_DRIVER:-journald}" \
		-v "$DIR/etc:/etc/klorn-db:ro" -v "$L:/log" "$IMG" pg_receivewal -d "$C application_name=log_copy" -D /log/wal -S log_copy --synchronous --no-password >/dev/null 2>"$DIR/log-copy.err" || stop "$(tail -1 "$DIR/log-copy.err")"
	base; echo "IT FOLLOWS $PARTNER" ;;
base) one; base ;;
status)
	# The role may not see pg_stat_replication; the slot says the same.
	x=$(there "select case when active then 'streaming, ' || pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn) || ' bytes behind' end from pg_replication_slots where slot_name='log_copy'") || x='the primary does not answer'
	b=$(find "$L/base" -mindepth 1 -maxdepth 1 ! -name 'new.*' -mmin -1560 2>/dev/null | sort | tail -1)
	echo "log: ${x:-NOBODY FOLLOWS}; whole copy: $(basename "${b:-NONE OF TODAY}"); $(du -sm "$L" | cut -f1) MB here"
	[[ $x == streaming* && -n $b ]] ;;
stop)
	docker rm -f "$R" >/dev/null 2>&1 || true; sleep 1
	there "select pg_drop_replication_slot('log_copy')" >/dev/null 2>&1 || echo "the primary may still keep log for this copy (2 GB at most)"; echo "STOPPED" ;;
serve)
	one; [ "${2:-}" = --old-is-off ] || stop "first make sure that the old primary is OFF (Oracle's console: the instance is stopped), then add --old-is-off"
	! docker run --rm --network host "$IMG" pg_isready -q -t 5 -h "$PARTNER" || stop "$PARTNER still answers. Run 'setup.sh fence' there, or stop that machine"
	docker rm -f "$R" >/dev/null 2>&1 || true
	dc() { docker compose -p "$NAME" --project-directory "$DIR" -f "$DIR/compose.yml" "$@"; }
	! docker volume inspect "${NAME}_data" >/dev/null 2>&1 || [ "${3:-}" = --replace-old-data ] || stop "there is a database here already. If it is an old one: add --replace-old-data"
	b=$(find "$L/base" -mindepth 1 -maxdepth 1 ! -name 'new.*' | sort | tail -1); [ -n "$b" ] || stop "no whole copy"
	dc down -t 90 >/dev/null 2>&1 || true; docker volume rm "${NAME}_data" >/dev/null 2>&1 || true
	dc run --rm -T --no-deps --entrypoint bash -v "$L:/log:ro" db -c "set -e; d=\$PGDATA; chown postgres:postgres \$d; chmod 700 \$d
		gosu postgres tar -xf /log/base/$(basename "$b")/base.tar -C \$d; install -d -m 700 -o postgres -g postgres \$d/pg_wal \$d/log_copy
		# The last piece is not full yet and is called so.
		for f in /log/wal/*; do n=\$(basename \$f .partial); [[ \$n == *.history || \$n == [0-9A-F]* ]] && gosu postgres cp \$f \$d/log_copy/\$n; done
		echo \"restore_command = 'cp \$d/log_copy/%f %p'\" | gosu postgres tee -a \$d/postgresql.auto.conf >/dev/null
		gosu postgres touch \$d/recovery.signal"
	dc up -d db
	for _ in $(seq 600); do [ "$(docker exec -u postgres "$NAME" psql -XqAtc 'select pg_is_in_recovery()' 2>/dev/null)" = f ] && up=1 && break; sleep 1; done
	[ -n "${up:-}" ] || { docker logs --tail 15 "$NAME" >&2; echo "IT DOES NOT SERVE" >&2; exit 1; }
	docker exec -u postgres "$NAME" bash -c "psql -Xqc 'alter system reset restore_command' -c 'select pg_reload_conf()' >/dev/null; rm -rf \$PGDATA/log_copy"
	echo "last change: $(docker exec -u postgres "$NAME" psql -XqAtc "select coalesce(pg_last_xact_replay_timestamp()::text,'see the whole copy')")"
	echo "PRIMARY now. Next: use-database.sh own, start the API" ;;
*) stop "usage: see the head of this file" ;;
esac
