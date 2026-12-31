#!/usr/bin/env bash
# Klorn's own Postgres on this machine (docs/deploy/own-database.md). Run as root.
#
#   setup.sh primary <address here> <partner>     a new, empty primary
#   setup.sh pack                                 prints one line for the partner: a SECRET
#   setup.sh standby <address here> <partner>     a copy of the partner that follows it;
#                                                 reads that line from its input
#   setup.sh status                               role, copy, memory, disk
#   setup.sh url                                  writes the API's DATABASE_URL to
#                                                 /opt/klorn-db/database-url, prints nothing secret
#   setup.sh promote --old-is-off                 this standby becomes the primary
#   setup.sh fence                                stops this primary and keeps it stopped
#
# The passwords are made here, stay in files only root can read, and are never printed,
# except by "pack", which is meant for a pipe.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
DIR=${KLORN_DB_DIR:-/opt/klorn-db}
NAME=${KLORN_DB_NAME:-klorn-db} # another one only in rehearse.sh
export DB_NAME=$NAME
stop() { echo "NOTHING DONE: $1" >&2; exit 1; }
dc() { docker compose -p "$NAME" --project-directory "$DIR" -f "$DIR/compose.yml" "$@"; }
sql() { docker exec -i -u postgres "$NAME" psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
[ "$(id -u)" = 0 ] || stop "run as root"
wait_up() { for _ in $(seq 90); do docker exec "$NAME" pg_isready -q -h 127.0.0.1 2>/dev/null && return; sleep 1; done; dc logs --tail 20 db >&2; echo "Postgres does not answer" >&2; exit 1; }
addresses() { [[ ${1:-} =~ ^[0-9.]+$ && ${2:-} =~ ^[0-9.]+$ && $1 != "$2" ]] || stop "say the private address here and the partner's"; }
files() { # address partner
	install -d -m 755 "$DIR" "$DIR/etc"; install -d -m 700 -o 999 -g 999 "$DIR/work"
	[ "$HERE" = "$DIR" ] || install -m 755 "$HERE"/*.sh "$DIR/"
	[ "$HERE" = "$DIR" ] || install -m 644 "$HERE"/compose.yml "$HERE"/*.sql "$HERE"/klorn-db-*.service "$HERE"/klorn-db-*.timer "$DIR/"
	install -m 644 "$HERE/postgresql.conf" "$HERE/pg_hba.conf" "$HERE/start.sh" "$DIR/etc/"
	[ -s "$DIR/etc/server.key" ] || openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=klorn-db -keyout "$DIR/etc/server.key" -out "$DIR/etc/server.crt" 2>/dev/null
	printf 'DB_BIND=%s\nPARTNER=%s\n%s\n' "$1" "$2" "${DB_ENV_EXTRA:-}" >"$DIR/.env"
	chown 999:999 "$DIR/etc/server.key" "$DIR/etc/server.crt"; chmod 600 "$DIR/etc/server.key"
}
port() { # Oracle's image refuses everything but SSH; and Docker may start before the line is up.
	[ -z "${NO_PORT_UNIT:-}" ] || return 0
	echo 'net.ipv4.ip_nonlocal_bind=1' >/etc/sysctl.d/99-klorn-db.conf; sysctl -q -p /etc/sysctl.d/99-klorn-db.conf
	cat >/etc/systemd/system/klorn-db-port.service <<-U
		[Unit]
		Description=Klorn database: the port for the partner and for this machine's containers
		After=netfilter-persistent.service
		Before=docker.service
		[Service]
		Type=oneshot
		RemainAfterExit=yes
		ExecStart=/usr/sbin/iptables -I INPUT -d $1 -p tcp --dport 5432 -s 172.16.0.0/12 -j ACCEPT
		ExecStart=/usr/sbin/iptables -I INPUT -d $1 -p tcp --dport 5432 -s $2 -j ACCEPT
		ExecStop=/usr/sbin/iptables -D INPUT -d $1 -p tcp --dport 5432 -s $2 -j ACCEPT
		ExecStop=/usr/sbin/iptables -D INPUT -d $1 -p tcp --dport 5432 -s 172.16.0.0/12 -j ACCEPT
		[Install]
		WantedBy=multi-user.target
	U
	systemctl daemon-reload; systemctl enable -q klorn-db-port; systemctl restart klorn-db-port
}
passfile() { printf '*:*:*:klorn_copy:%s\n' "$(cat "$DIR/copy-password")" >"$DIR/etc/passfile"; chown 999:999 "$DIR/etc/passfile"; chmod 600 "$DIR/etc/passfile"; }

case "${1:-}" in
primary)
	addresses "${2:-}" "${3:-}"
	! docker volume inspect "${NAME}_data" >/dev/null 2>&1 || stop "there is a database here already (volume ${NAME}_data)"
	files "$2" "$3"
	umask 077; for n in admin app copy; do [ -s "$DIR/$n-password" ] || openssl rand -hex 24 >"$DIR/$n-password"; done
	passfile; port "$2" "$3"
	install -m 600 -o 999 -g 999 "$DIR/admin-password" "$DIR/work/init"
	INIT_PASSWORD_FILE=/work/init dc up -d --quiet-pull db; wait_up; rm -f "$DIR/work/init"
	# The passwords go in by standard input, so no process list shows them. BYPASSRLS:
	# the role the API has today has it too (packages/api/src/db-tenant.ts).
	sql <<-Q
		create role klorn login nosuperuser nocreatedb nocreaterole bypassrls password '$(cat "$DIR/app-password")';
		create role klorn_copy login replication password '$(cat "$DIR/copy-password")';
		create database klorn owner klorn;
		revoke connect on database klorn from public; grant connect on database klorn to klorn;
	Q
	sql -d klorn -c 'alter schema public owner to klorn'
	dc up -d db; wait_up; echo "PRIMARY on $2" ;;
pack)
	[ -s "$DIR/copy-password" ] || stop "no primary was made here"
	echo "$(cat "$DIR/admin-password") $(cat "$DIR/app-password") $(cat "$DIR/copy-password")" ;;
standby)
	addresses "${2:-}" "${3:-}"
	if docker volume inspect "${NAME}_data" >/dev/null 2>&1; then
		[ "${4:-}" = --replace-old-data ] || stop "there is a database here already. If it is the old primary and the partner is in service: add --replace-old-data"
	fi
	umask 077; install -d -m 755 "$DIR"
	if [ ! -s "$DIR/copy-password" ]; then
		read -r a p c || stop "no line from 'setup.sh pack' came in"
		[ -n "${c:-}" ] || stop "that is not the line from 'setup.sh pack'"
		echo "$a" >"$DIR/admin-password"; echo "$p" >"$DIR/app-password"; echo "$c" >"$DIR/copy-password"
	fi
	files "$2" "$3"; passfile; port "$2" "$3"
	ask() { dc run --rm -T --no-deps --entrypoint bash -e PGPASSFILE=/etc/klorn-db/passfile db -c "$1"; }
	# Asked before anything here is thrown away.
	[ "$(ask "psql 'host=$3 user=klorn_copy dbname=postgres sslmode=require connect_timeout=5' -Atc 'select pg_is_in_recovery()'" 2>/dev/null)" = f ] || stop "$3 is no primary that answers"
	dc down -t 90 >/dev/null 2>&1 || true; docker volume rm "${NAME}_data" >/dev/null 2>&1 || true
	ask "set -e; d=\$PGDATA; chown postgres:postgres \$d; chmod 700 \$d; c='host=$3 user=klorn_copy sslmode=require'
		gosu postgres psql \"\$c dbname=postgres\" -qAtc \"select pg_drop_replication_slot(slot_name) from pg_replication_slots where slot_name='standby' and not active\" >/dev/null
		gosu postgres pg_basebackup -d \"\$c application_name=standby passfile=/etc/klorn-db/passfile\" -D \$d -X stream -C -S standby -R -c fast"
	dc up -d db; wait_up
	[ "$(sql -c 'select pg_is_in_recovery()')" = t ] || { echo "it runs, but not as a standby" >&2; exit 1; }
	echo "STANDBY on $2, follows $3" ;;
status)
	r=$(sql -c 'select pg_is_in_recovery()') || { echo "no answer"; exit 1; }
	if [ "$r" = f ]; then
		echo "PRIMARY, $(sql -d klorn -c "select pg_size_pretty(pg_database_size('klorn')) || ', ' || (select count(*) from pg_stat_activity where usename='klorn') || ' connections of the API'")"
		c=$(sql -c "select state || ', behind by ' || pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn) || ' bytes' from pg_stat_replication where application_name='standby'")
		echo "copy: ${c:-NO STANDBY FOLLOWS}"
	else echo "STANDBY, last change $(sql -c "select coalesce(round(extract(epoch from now()-pg_last_xact_replay_timestamp()))::text,'?')") s ago, line $(sql -c "select coalesce((select status from pg_stat_wal_receiver),'DOWN')")"; fi
	echo "memory: $(docker stats --no-stream --format '{{.MemUsage}}' "$NAME"), killed for memory: $(docker inspect -f '{{.State.OOMKilled}}' "$NAME")"
	echo "disk free: $(df -Ph "$DIR" | awk 'NR==2{print $4}')" ;;
url)
	# shellcheck source=/dev/null
	at=$(. "$DIR/.env"; echo "$DB_BIND"); [ "$(sql -c 'select pg_is_in_recovery()')" = f ] || stop "this is not the primary"
	(umask 077; printf 'postgresql://klorn:%s@%s:5432/klorn?connection_limit=6&sslmode=require\n' "$(cat "$DIR/app-password")" "$at" >"$DIR/database-url")
	echo "written: $DIR/database-url (a secret; both API sides use this same line)" ;;
promote)
	[ "${2:-}" = --old-is-off ] || stop "first make sure that the old primary is OFF (Oracle's console: the instance is stopped), then add --old-is-off"
	[ "$(sql -c 'select pg_is_in_recovery()')" = t ] || stop "this is no standby"
	# shellcheck source=/dev/null
	p=$(. "$DIR/.env"; echo "$PARTNER")
	! docker exec "$NAME" pg_isready -q -t 5 -h "$p" || stop "$p still answers. Run 'setup.sh fence' there, or stop that machine"
	echo "last change that arrived here: $(sql -c 'select pg_last_xact_replay_timestamp()')"
	[ "$(sql -c 'select pg_promote(true, 60)')" = t ] || { echo "NOT PROMOTED" >&2; exit 1; }
	echo "PRIMARY now. Next: setup.sh url, put the line into api.env on this machine, start the API" ;;
fence)
	docker update --restart=no "$NAME" >/dev/null; dc stop db; echo "FENCED: stopped, and it stays stopped" ;;
*) stop "usage: see the head of this file" ;;
esac
