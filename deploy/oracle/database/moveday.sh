#!/bin/bash
# moveday.sh <commit> : the move of the database to our own machine (docs/deploy/own-database.md),
# run once as root on the machine that serves the users AND holds our new primary, as a unit of
# its own: systemd-run --unit=klorn-moveday ... It needs nothing from the other machine, whose
# API must be stopped before and stays stopped until its settings are changed too.
# It goes back by itself as long as nothing was written on our own database. LAST LINE:
#   0 MOVED      the users are served on our own database
#   1 AS BEFORE  the users are served on Supabase
#   2 LOOK NOW   a person has to decide; the line says what is known
set -uo pipefail
V=${1:-}; K=${KLORN_DIR:-/opt/klorn} D=${KLORN_DB_DIR:-/opt/klorn-db} SIZE=8192
LIMIT=${LIMIT_S:-900} UP=${UP_S:-420} QUIET=${QUIET_S:-300} DBBOX=${KLORN_DB_NAME:-klorn-db} BOX=${API_BOX:-klorn-api-1}
say() { echo "$(date -u +%H:%M:%S) $*"; }
end() { echo; say "$2"; exit "$1"; }
[ "$(id -u)" = 0 ] || end 1 "AS BEFORE: run as root, nothing was touched"
[[ $V =~ ^[0-9a-f]{40}$ ]] || end 1 "AS BEFORE: moveday.sh <full commit>, nothing was touched"
cd "$K" || end 1 "AS BEFORE: no $K, nothing was touched"
exec 6>"$D/moveday.lock"; flock -n 6 || end 1 "AS BEFORE: it runs already, nothing was touched"
trap '' HUP INT TERM
door() { # the door of the API that only this machine reaches: GET or POST, path
	docker exec -i "$BOX" node - "$1" "$2" <<-'JS' 2>/dev/null
		fetch(`http://127.0.0.1:3002${process.argv[3]}`, { method: process.argv[2] }).then(async (r) => { console.log(await r.text()); process.exit(r.status === 200 ? 0 : 1); }).catch(() => process.exit(1));
	JS
}
role() { door GET /role | sed -nE 's/.*"role":"([a-z]+)".*/\1/p'; }
runs() { [ "$(docker inspect -f '{{.State.Running}}' "$BOX" 2>/dev/null)" = true ]; }
take_over() { local i; for ((i = 0; i < 24; i++)); do door POST /take-over >/dev/null && [ "$(role)" = live ] && return 0; sleep 5; done; return 1; }
start_api() { # with the settings as they are; the users are sent here all the time
	local s=$SECONDS
	docker compose up -d --no-deps --force-recreate api >/dev/null 2>&1 || { say "the API was not started"; return 1; }
	while [ $((SECONDS - s)) -lt "$UP" ]; do
		[ "$(docker inspect -f '{{.RestartCount}} {{.State.Status}}' "$BOX" 2>/dev/null)" = "0 running" ] || { say "the API does not stay up"; return 1; }
		docker exec "$BOX" node -e "fetch('http://127.0.0.1:3001/api/health').then(r=>r.json()).then(j=>process.exit(j.status==='ok'&&j.commit==='$V'?0:1)).catch(()=>process.exit(1))" 2>/dev/null && { say "the API answers after $((SECONDS - s)) s"; take_over; return; }
		sleep 2
	done
	say "the API is not healthy after $UP s"; return 1
}
# The alarm's default limit is Supabase's. Only a line that this script put in is taken out again.
size_in() { grep -q ^DB_SIZE_LIMIT_MB= api.env && return; { [ -z "$(tail -c 1 api.env)" ] || echo; echo DB_SIZE_LIMIT_MB=$SIZE; } >>api.env && : >"$D/moveday.size"; }
size_out() { [ -e "$D/moveday.size" ] || return 0; sed -i "/^DB_SIZE_LIMIT_MB=$SIZE\$/d" api.env && rm -f "$D/moveday.size"; }
# Every row that was ever written there, without the table that only says who is live.
written() { docker exec -u postgres "$DBBOX" psql -d klorn -Atc "select coalesce(sum(n_tup_ins+n_tup_upd+n_tup_del),0) from pg_stat_user_tables where relname<>'SchedulerLease'" 2>/dev/null | grep -xE '[0-9]+'; }
back() { # only while nothing was written on our own
	say "BACK TO SUPABASE: $1"
	if [ -n "$locked" ]; then
		for _ in 1 2 3 4 5 6; do "$D/move.sh" unlock-supabase && locked= && break; sleep 5; done
		[ -z "$locked" ] || end 2 "LOOK NOW: Supabase is still read-only, the users have no API. $1"
	fi
	if [ -n "$turned" ]; then
		runs && docker stop -t 150 "$BOX" >/dev/null 2>&1
		"$D/use-database.sh" back || end 2 "LOOK NOW: the settings still name our own database, the users have no API. $1"
		size_out || say "REPORT: DB_SIZE_LIMIT_MB stays in api.env"
	fi
	# Ours must not count as in service. If no API ever touched it, it is still a copy made ahead.
	local m=null; [ -n "$ahead" ] && [ -z "$started" ] && m="'$ahead'"
	[ -z "$turned" ] || docker exec -u postgres "$DBBOX" psql -qc "comment on database klorn is $m" >/dev/null 2>&1 || say "REPORT: our own database may carry the mark \"in service\" wrongly"
	if runs; then take_over; else start_api || start_api; fi || end 2 "LOOK NOW: the API does not serve on Supabase as it should. $1"
	end 1 "AS BEFORE: the users are served on Supabase. $1"
}
locked='' turned='' started='' ahead=''

say "== 1. looks, nothing is changed"
no() { end 1 "AS BEFORE: $1, nothing was touched"; }
[ "$(role)" = live ] || no "the API here is not live"
[ "$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$BOX" | sed -n 's/^GIT_COMMIT_SHA=//p' | tail -1)" = "$V" ] || no "the API runs another version"
grep -qx "API_IMAGE_TAG=prod-$V" .env && grep -qx 'API_START_ROLE=standby' api.env || no "the files do not name this version and the role standby"
for t in klorn-go-live klorn-update; do ! systemctl is-active -q $t.timer || no "$t.timer runs and could start another version in between"; done
# One good copy outside proves the way there. Its timer starts when ours is in service.
"$D/copy-out.sh" check || no "there is no good copy outside from the last day"
systemctl cat klorn-db-copy.timer klorn-db-copy.service >/dev/null 2>&1 || no "klorn-db-copy.timer is not installed"
c=$("$D/move.sh" check alone) || { echo "$c"; no "move.sh check says no"; }
echo "$c"

say "== 2. the copy made ahead, its pages and its work go on"
"$D/move.sh" try-copy 2>&1 | sed 's/^/   /'; [ "${PIPESTATUS[0]}" = 0 ] || no "the copy made ahead did not end well"
ahead=$(docker exec -u postgres "$DBBOX" psql -Atc "select shobj_description(oid,'pg_database') from pg_database where datname='klorn'" | grep -xE 'ahead [0-9]+')

say "== 3. the API ends its work, its pages stay open"
undone() { take_over && end 1 "AS BEFORE: $1. The API is live, no page was away"; end 2 "LOOK NOW: the users are served on Supabase, but the API does not do its work. $1"; }
door POST "/stop-background?waitSeconds=$QUIET" || undone "the work did not end in $QUIET s"
for n in 1 2 3 4; do
	c=$("$D/move.sh" check alone) || undone "move.sh check says no"
	open=$(grep -E '^  [0-9]+ ' <<<"$c") || break
	[ $n = 4 ] && { echo "$open"; undone "something is still open"; }
	sleep 5
done

say "== 4. THE STOP. Nobody is served from here"
t0=$SECONDS
docker stop -t 150 "$BOX" >/dev/null 2>&1
runs && back "the API did not stop"
# In a group of its own: a stop reaches its containers as well.
(trap - HUP INT TERM; exec setsid "$D/move.sh" to-own alone) >"$D/moveday.log" 2>&1 6>&- & P=$!
while kill -0 $P 2>/dev/null && [ $((SECONDS - t0)) -lt "$LIMIT" ]; do sleep 1; done
late=; kill -0 $P 2>/dev/null && { late=1; say "TOO LONG: $LIMIT s. The copy is ended"; kill -TERM -- -$P; }
for _ in $(seq 90); do kill -0 $P 2>/dev/null || break; sleep 1; done
kill -KILL -- -$P 2>/dev/null
wait $P; r=$?; sed 's/^/   /' "$D/moveday.log"
# It unlocks Supabase by itself when it fails. Once more does no harm.
locked=1
[ $r = 0 ] || back "$([ -n "$late" ] && echo "the copy took too long" || echo "the copy did not end well")"

say "== 5. the settings name our own database, $((SECONDS - t0)) s after the stop"
turned=1
"$D/use-database.sh" own || back "the settings were not changed"
size_in || say "REPORT: DB_SIZE_LIMIT_MB is not in api.env"
w0=
for _ in 1 2 3 4 5; do x=$(written) || x=; [ -n "$x" ] && [ "$x" = "$w0" ] && break; w0=$x; sleep 1; done
[ -n "$w0" ] || back "our own database was not reached"

say "== 6. the last check, $((SECONDS - t0)) s after the stop"
grep -qx "API_IMAGE_TAG=prod-$V" .env && grep -qx 'API_START_ROLE=standby' api.env || back "the files do not name this version and the role standby"
"$D/move.sh" last-check alone || back "the last check says no"
say "FROM HERE ON NO WAY BACK BY ITSELF. Everything that is written from now on is only in our own database"
started=1
if start_api; then
	systemctl enable --now klorn-db-copy.timer >/dev/null 2>&1 || say "REPORT: klorn-db-copy.timer did not start: no copy goes outside by itself"
	end 0 "MOVED: the users are served with ${V:0:9} on our own database, $((SECONDS - t0)) s after the stop. Supabase is read-only and untouched. Next, on the other machine: use-database.sh own, then log-copy.sh start"
fi
docker stop -t 150 "$BOX" >/dev/null 2>&1
runs && end 2 "LOOK NOW: the API runs on our own database, is not live and does not stop"
sleep 3; w1=$(written) || w1=
# The one exception: nothing was written.
[ -n "$w1" ] && [ "$w1" = "$w0" ] && back "the API did not start on our own, and nothing was written there"
end 2 "LOOK NOW: the users have no API. It started on our own database and something was written there (${w0} rows before, ${w1:-not read} now). Supabase is read-only and does not have it"
