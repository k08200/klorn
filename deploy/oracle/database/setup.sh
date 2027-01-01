#!/usr/bin/env bash
# Klorn's own Postgres on this machine (docs/deploy/own-database.md). Run as root.
#
#   setup.sh primary <address here> <partner>     a new, empty primary
#   setup.sh key                                  this machine's PUBLIC key, for the two below
#   setup.sh pack <public key of the partner>     the passwords, readable by the partner only
#   setup.sh standby <address here> <partner>     a copy of the partner that follows it;
#                                                 reads the pack from its input
#   setup.sh take-part <address here> <partner>   the passwords and files alone, no database:
#                                                 for log-copy.sh; reads the pack as well
#   setup.sh pack-source <public key of the partner>   on the machine with the API: Supabase's
#                                                 address out of the API's settings, sealed
#   setup.sh source                               on the primary: takes that from its input
#   setup.sh status                               role, copy, memory, disk
#   setup.sh url                                  writes the API's DATABASE_URL, for the primary
#                                                 of now, to /opt/klorn-db/database-url
#   setup.sh new-password --api-is-off            another password for the API; then "pack"
#   setup.sh take                                 the pack again, on the partner
#   setup.sh promote --old-is-off                 this standby becomes the primary
#   setup.sh fence                                stops this primary and keeps it stopped
#
# The passwords are made here and stay in files only root can read. No machine needs to log
# in to the other: what must cross is sealed (age) with the other's public key, so the text
# in between may be seen by anybody. A key belongs to one machine and never leaves it.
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
seal() { [[ ${1:-} == age1* ]] || stop "say the partner's public key (setup.sh key, over there)"; age -a -r "$1"; }
open_seal() { age -d -i "$DIR/machine.key" 2>/dev/null | sed -n "s/^$1 //p"; }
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
have_pack() { # the passwords, from the input when they are not here yet
	umask 077; install -d -m 755 "$DIR"
	if [ ! -s "$DIR/copy-password" ]; then
		read -r a p c < <(open_seal pack) || true
		[ -n "${c:-}" ] || stop "that was not sealed for this machine by 'pack'"
		echo "$a" >"$DIR/admin-password"; echo "$p" >"$DIR/app-password"; echo "$c" >"$DIR/copy-password"
	fi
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
key)
	command -v age >/dev/null || stop "age is not installed"
	install -d -m 755 "$DIR"; [ -s "$DIR/machine.key" ] || (umask 077; age-keygen -o "$DIR/machine.key" 2>/dev/null)
	age-keygen -y "$DIR/machine.key" ;;
pack)
	[ -s "$DIR/copy-password" ] || stop "no primary was made here"
	echo "pack $(cat "$DIR/admin-password") $(cat "$DIR/app-password") $(cat "$DIR/copy-password")" | seal "${2:-}" ;;
pack-source)
	f=${API_ENV_FILE:-/opt/klorn/api.env}
	[ "$(grep -c '^DATABASE_URL=' "$f")" = 1 ] && ! grep -q '^DATABASE_URL=.*@10\.77\.' "$f" || stop "$f does not have Supabase's address exactly once"
	# As Compose reads the file: in single quotes everything is literal, elsewhere $ is not.
	u=$(sed -n 's/^DATABASE_URL=//p' "$f")
	if [[ $u == \'*\' ]]; then u=${u:1:-1}; else u=${u#\"}; u=${u%\"}; [[ $u != *[\$\\]* ]] || stop "the address has a \$ or a backslash outside single quotes"; fi
	echo "source $u" | seal "${2:-}" ;;
source)
	umask 077; open_seal source >"$DIR/source-url.new" && [ -s "$DIR/source-url.new" ] || { rm -f "$DIR/source-url.new"; stop "that was not sealed for this machine by 'pack-source'"; }
	mv "$DIR/source-url.new" "$DIR/source-url"; echo "TAKEN: $(sha256sum <"$DIR/source-url" | cut -c1-12)" ;;
take-part)
	addresses "${2:-}" "${3:-}"; have_pack; files "$2" "$3"; passfile; port "$2" "$3"; echo "TAKEN PART on $2, beside $3" ;;
standby)
	addresses "${2:-}" "${3:-}"
	if docker volume inspect "${NAME}_data" >/dev/null 2>&1; then
		[ "${4:-}" = --replace-old-data ] || stop "there is a database here already. If it is the old primary and the partner is in service: add --replace-old-data"
	fi
	have_pack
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
		c=$(sql -c "select application_name || ' ' || state || ', behind by ' || pg_wal_lsn_diff(pg_current_wal_lsn(), coalesce(replay_lsn, flush_lsn)) || ' bytes' from pg_stat_replication where application_name in ('standby','log_copy')")
		echo "copy: ${c:-NOBODY FOLLOWS}"
	else echo "STANDBY, last change $(sql -c "select coalesce(round(extract(epoch from now()-pg_last_xact_replay_timestamp()))::text,'?')") s ago, line $(sql -c "select coalesce((select status from pg_stat_wal_receiver),'DOWN')")"; fi
	echo "memory: $(docker stats --no-stream --format '{{.MemUsage}}' "$NAME"), killed for memory: $(docker inspect -f '{{.State.OOMKilled}}' "$NAME")"
	echo "disk free: $(df -Ph "$DIR" | awk 'NR==2{print $4}')" ;;
url)
	# shellcheck source=/dev/null
	. "$DIR/.env"; at=$DB_BIND
	if [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" != true ]; then
		# The copy here is switched off. The partner must say itself that it is the primary.
		i=$(sed -nE 's/^ *image: \$\{DB_IMAGE:-(.*)\}$/\1/p' "$DIR/compose.yml"); PGPASSWORD=$(cat "$DIR/app-password"); export PGPASSWORD
		[ "$(docker run --rm --network host -e PGPASSWORD "$i" psql "host=$PARTNER user=klorn dbname=klorn sslmode=require connect_timeout=8" -X -qAtc 'select pg_is_in_recovery()')" = f ] || stop "nothing runs here, and $PARTNER is no primary that answers"
		at=$PARTNER
	elif [ "$(sql -c 'select pg_is_in_recovery()')" = t ]; then
		[ "$(sql -c "select count(*) from pg_stat_wal_receiver where status='streaming'")" = 1 ] || stop "this is a standby and its primary is not there"
		at=$PARTNER
	fi
	(umask 077; printf 'postgresql://klorn:%s@%s:5432/klorn?connection_limit=6&sslmode=require\n' "$(cat "$DIR/app-password")" "$at" >"$DIR/database-url")
	echo "written: $DIR/database-url for $at" ;;
new-password)
	[ "${2:-}" = --api-is-off ] || stop "first stop every API, then add --api-is-off"
	[ "$(sql -c 'select pg_is_in_recovery()')" = f ] || stop "this is not the primary"
	[ "$(sql -c "select count(*) from pg_stat_activity where usename='klorn'")" = 0 ] || stop "an API is still connected"
	umask 077; openssl rand -hex 24 >"$DIR/app-password.new"
	echo "alter role klorn password '$(cat "$DIR/app-password.new")'" | sql || { rm -f "$DIR/app-password.new"; stop "Postgres did not take it"; }
	mv "$DIR/app-password.new" "$DIR/app-password"; echo "NEW PASSWORD. Next: pack here, take on the partner, use-database.sh own on both" ;;
take)
	umask 077; read -r a p c < <(open_seal pack) || true
	[ -n "${c:-}" ] || stop "that was not sealed for this machine by 'pack'"
	echo "$a" >"$DIR/admin-password"; echo "$p" >"$DIR/app-password"; echo "$c" >"$DIR/copy-password"; echo "TAKEN" ;;
promote)
	[ "${2:-}" = --old-is-off ] || stop "first make sure that the old primary is OFF (Oracle's console: the instance is stopped), then add --old-is-off"
	[ "$(sql -c 'select pg_is_in_recovery()')" = t ] || stop "this is no standby"
	# shellcheck source=/dev/null
	p=$(. "$DIR/.env"; echo "$PARTNER")
	! docker exec "$NAME" pg_isready -q -t 5 -h "$p" || stop "$p still answers. Run 'setup.sh fence' there, or stop that machine"
	echo "last change that arrived here: $(sql -c 'select pg_last_xact_replay_timestamp()')"
	[ "$(sql -c 'select pg_promote(true, 60)')" = t ] || { echo "NOT PROMOTED" >&2; exit 1; }
	echo "PRIMARY now. Next: use-database.sh own, start the API" ;;
fence)
	docker update --restart=no "$NAME" >/dev/null; dc stop db; echo "FENCED: stopped, and it stays stopped" ;;
*) stop "usage: see the head of this file" ;;
esac
