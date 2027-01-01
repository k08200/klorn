#!/bin/bash
# moveday.sh <commit> : the move of the database to our own machines (docs/deploy/own-database.md),
# run once as root on a, as a unit of its own. Before it: everything of "Setting up" is done and
# b's API is stopped. Uses only the tools that lie in /opt/klorn and /opt/klorn-db.
# It goes back by itself as long as nothing was written on our own database. LAST LINE:
#   0 MOVED      a serves the users on our own database
#   1 AS BEFORE  a serves the users on Supabase
#   2 LOOK NOW   a person has to decide; the line says what is known
set -uo pipefail
V=${1:-}; K=/opt/klorn D=/opt/klorn-db SIZE=8192 UNIT=klorn-toown
LIMIT=${LIMIT_S:-420} UP=${UP_S:-240} DBBOX=${DB_BOX:-klorn-db}
say() { echo "$(date -u +%H:%M:%S) $*"; }
end() { echo; say "$2"; exit "$1"; }
[ "$(id -u)" = 0 ] || end 1 "AS BEFORE: run as root, nothing was touched"
[[ $V =~ ^[0-9a-f]{40}$ ]] || end 1 "AS BEFORE: moveday.sh <full commit>, nothing was touched"
# shellcheck source=/dev/null
. "$K/sides" || end 1 "AS BEFORE: no $K/sides, nothing was touched"
exec 6>"$K/moveday.lock"; flock -n 6 || end 1 "AS BEFORE: it runs already, nothing was touched"
trap '' HUP INT TERM
cd "$K" || end 1 "AS BEFORE: no $K, nothing was touched"
b() { ssh -n -o BatchMode=yes -o ConnectTimeout=6 -o ServerAliveInterval=5 -o ServerAliveCountMax=3 klorn-b sudo "$@"; }
b_file() { ssh -o BatchMode=yes -o ConnectTimeout=6 -o ServerAliveInterval=5 klorn-b sudo bash -s; }
order() { # POST to the door of a's API that only this machine reaches
	docker exec -i "$A_BOX" node - "$1" <<-'JS' >/dev/null 2>&1
		fetch(`http://127.0.0.1:3002${process.argv[2]}`, { method: "POST" }).then((r) => process.exit(r.status === 200 ? 0 : 1)).catch(() => process.exit(1));
	JS
}
role() { # asked at a alone: b may be gone
	docker exec "$A_BOX" node -e 'fetch("http://127.0.0.1:3002/role").then((r)=>r.text()).then(console.log).catch(()=>process.exit(1))' 2>/dev/null | sed -nE 's/.*"role":"([a-z]+)".*/\1/p'
}
runs() { [ "$(docker inspect -f '{{.State.Running}}' "$A_BOX" 2>/dev/null)" = true ]; }
take_over() { local i; for ((i = 0; i < 24; i++)); do order /take-over && [ "$(role)" = live ] && return 0; sleep 5; done; return 1; }
start_a() { # with the settings as they are; Caddy points at a all the time
	local s=$SECONDS
	docker compose up -d --no-deps --force-recreate api >/dev/null 2>&1 || { say "a was not started"; return 1; }
	while [ $((SECONDS - s)) -lt "$UP" ]; do
		[ "$(docker inspect -f '{{.RestartCount}} {{.State.Status}}' "$A_BOX" 2>/dev/null)" = "0 running" ] || { say "a does not stay up"; return 1; }
		docker exec "$A_BOX" node -e "fetch('http://127.0.0.1:3001/api/health').then(r=>r.json()).then(j=>process.exit(j.status==='ok'&&j.commit==='$V'?0:1)).catch(()=>process.exit(1))" 2>/dev/null && { say "a answers after $((SECONDS - s)) s"; take_over; return; }
		sleep 2
	done
	say "a is not healthy after $UP s"; return 1
}
# The alarm's default limit is Supabase's. Only a line that this script put in is taken out again.
size_in() { printf 'f=%s/api.env; grep -q ^DB_SIZE_LIMIT_MB= $f && exit 0; [ -z "$(tail -c 1 $f)" ] || echo >>$f; echo DB_SIZE_LIMIT_MB=%s >>$f && : >%s/moveday.size\n' "$K" "$SIZE" "$K"; }
size_out() { printf 'f=%s/api.env; [ -e %s/moveday.size ] || exit 0; sed -i /^DB_SIZE_LIMIT_MB=%s$/d $f && rm -f %s/moveday.size\n' "$K" "$K" "$SIZE" "$K"; }
# Every row that was ever written there, without the table that only says who is live.
written() {
	b docker exec -u postgres "$DBBOX" psql -d klorn -Atc "'select coalesce(sum(n_tup_ins+n_tup_upd+n_tup_del),0) from pg_stat_user_tables where relname<>\$\$SchedulerLease\$\$'" 2>/dev/null | grep -xE '[0-9]+'
}
back() { # only while nothing was written on our own
	say "BACK TO SUPABASE: $1"
	if [ -n "$locked" ]; then
		for n in 1 2 3; do
			b "$D/move.sh" unlock-supabase && locked= && break
			# b may be gone; a knows Supabase's address too.
			"$D/move.sh" unlock-supabase && locked= && break
			sleep 5
		done
		[ -z "$locked" ] || end 2 "LOOK NOW: Supabase is still read-only, the users have no API. $1"
	fi
	if [ -n "$turned" ]; then
		"$D/use-database.sh" back || end 2 "LOOK NOW: a's settings still name our own database, the users have no API. $1"
		b "$D/use-database.sh" back || say "REPORT: b's settings may name our own database. No trip to b before that is put right"
		size_out | bash || say "REPORT: DB_SIZE_LIMIT_MB stays in a's file"; size_out | b_file || say "REPORT: DB_SIZE_LIMIT_MB may stay in b's file"
	fi
	if runs; then take_over; else start_a || start_a; fi || end 2 "LOOK NOW: a does not serve on Supabase as it should. $1"
	end 1 "AS BEFORE: a serves the users on Supabase. $1"
}
locked='' turned=''

say "== 1. looks, nothing is changed"
no() { end 1 "AS BEFORE: $1, nothing was touched"; }
[ "$(role)" = live ] || no "a is not live"
[ "$(./front.sh show)" = "$A_AT" ] || no "the users do not go to a"
[ "$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$A_BOX" | sed -n 's/^GIT_COMMIT_SHA=//p' | tail -1)" = "$V" ] || no "a runs another version"
grep -qx "API_IMAGE_TAG=prod-$V" .env && grep -qx 'API_START_ROLE=standby' api.env || no "a's files do not name this version and the role standby"
[ "$(b docker inspect -f '{{.State.Running}}' "$B_BOX" 2>/dev/null)" = false ] || no "b's API runs, or b was not reached"
b systemctl is-active -q $UNIT && no "a move runs on b"
b "$D/copy-out.sh" check && b systemctl is-active -q klorn-db-copy.timer || no "the copies outside do not run yet"
[ -s "$D/source-url" ] || no "a could not unlock Supabase if b were gone: setup.sh source"
./switch.sh no-dump a || no "a backup runs"
c=$(b "$D/move.sh" check alone) || { echo "$c"; no "move.sh check says no"; }
echo "$c"

say "== 2. a's API ends its work, its pages stay open"
undone() { take_over && end 1 "AS BEFORE: $1. a is live, no page was away"; end 2 "LOOK NOW: a serves the users on Supabase, but does not do its work. $1"; }
order "/stop-background?waitSeconds=90" || undone "the work did not end in time"
for n in 1 2 3 4; do
	c=$(b "$D/move.sh" check alone) || undone "move.sh check says no"
	open=$(grep -E '^  [0-9]+ ' <<<"$c") || break
	[ $n = 4 ] && { echo "$open"; undone "something is still open"; }
	sleep 5
done
./switch.sh no-dump a || undone "a backup runs"

say "== 3. THE STOP. Nobody is served from here"
t0=$SECONDS
docker stop -t 150 "$A_BOX" >/dev/null 2>&1
runs && back "a's API did not stop"
log=$D/moveday.log
b bash -c "'rm -f $log; systemd-run -q --collect --unit=$UNIT -p UMask=0077 -p StandardOutput=append:$log -p StandardError=append:$log bash -c \"$D/move.sh to-own alone && echo END 0 || echo END 1\"'"
state() { b bash -c "'systemctl is-active $UNIT; tail -n 30 $log 2>/dev/null'"; } # first line: active or inactive
r='' seen=0
while :; do
	if x=$(state) || [ -n "$x" ]; then
		a=$(head -1 <<<"$x"); r=$(sed -nE 's/^END ([0-9]+)$/\1/p' <<<"$x")
		m=$(tail -n +2 <<<"$x"); n=$(wc -l <<<"$m"); [ "$n" -gt "$seen" ] && { tail -n +$((seen + 1)) <<<"$m" | sed 's/^/   b: /'; seen=$n; }
		[ "$a" = active ] || [ "$a" = deactivating ] || break
	else say "b is not reached, asking again"; fi
	[ $((SECONDS - t0)) -lt "$LIMIT" ] || { late=1; break; }
	sleep 2
done
if [ -n "${late:-}" ]; then
	say "TOO LONG: $LIMIT s. The copy is ended"
	r=''; gone=
	for n in $(seq 24); do
		b systemctl stop $UNIT; x=$(state) || [ -n "$x" ] || { sleep 5; [ "$n" -ge 3 ] && break; continue; }
		case $(head -1 <<<"$x") in inactive | failed | unknown) gone=1; r=$(sed -nE 's/^END ([0-9]+)$/\1/p' <<<"$x"); break ;; esac
		sleep 5
	done
	[ -n "$gone" ] || say "REPORT: b is not reached. If it still copies, our own database may carry the mark \"in service\" wrongly"
	locked=1
	[ "$r" = 0 ] || back "the copy took too long"
fi
# It unlocks Supabase by itself when it fails. Once more does no harm.
locked=1
[ "$r" = 0 ] || back "the copy did not end well"

say "== 4. both sides get our own database, $((SECONDS - t0)) s after the stop"
turned=1
"$D/use-database.sh" own || back "a's settings were not changed"
b "$D/use-database.sh" own || back "b's settings were not changed"
h() { sed -nE 's/^our own, line ([0-9a-f]{12}),.*/\1/p'; }
ha=$("$D/use-database.sh" status | h) hb=$(b "$D/use-database.sh" status | h)
[ -n "$ha" ] && [ "$ha" = "$hb" ] || back "a and b do not name the same database"
size_in | bash && size_in | b_file || say "REPORT: DB_SIZE_LIMIT_MB is not in both files"
w0=
for n in 1 2 3 4 5; do x=$(written) || x=; [ -n "$x" ] && [ "$x" = "$w0" ] && break; w0=$x; sleep 1; done
[ -n "$w0" ] || back "our own database was not reached"

say "== 5. the last check, $((SECONDS - t0)) s after the stop"
grep -qx "API_IMAGE_TAG=prod-$V" .env && grep -qx 'API_START_ROLE=standby' api.env || back "a's files do not name this version and the role standby"
[ "$(b docker inspect -f '{{.State.Running}}' "$B_BOX" 2>/dev/null)" = false ] || back "b's API runs, or b was not reached"
b "$D/move.sh" last-check alone || back "the last check says no"
say "FROM HERE ON NO WAY BACK BY ITSELF. Everything that is written from now on is only in our own database"
say "a starts on it"
if start_a; then end 0 "MOVED: a serves the users with ${V:0:9} on our own database, $((SECONDS - t0)) s after the stop. Supabase is read-only and untouched"; fi
docker stop -t 150 "$A_BOX" >/dev/null 2>&1
runs && end 2 "LOOK NOW: a runs on our own database, is not live and does not stop"
sleep 3; w1=$(written) || w1=
# The one exception: nothing was written.
[ -n "$w1" ] && [ "$w1" = "$w0" ] && back "a did not start on our own, and nothing was written there"
end 2 "LOOK NOW: the users have no API. It started on our own database and something was written there (${w0} rows before, ${w1:-not read} now). Supabase is read-only and does not have it"
