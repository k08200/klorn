#!/bin/bash
# Update without a stop: moves the users and the background work from the API that
# is live to the one that waits beside it (docs/deploy/no-stop-update.md). Run as
# root on the VM with the public address. Started by hand, never by a timer.
#
#   switch.sh to <a|b> <commit>   the whole switch. The same call with the other
#                                 side is the way back, while that one still runs
#   switch.sh status              who is live, and where Caddy sends the users
#   switch.sh stop-old            stops the side that is not live
#   switch.sh no-dump <a|b>       waits until no backup of the database runs, asked
#                                 through this side. "to" does it by itself
#
# /opt/klorn/sides says how to reach both, e.g.
#   A_BOX=klorn-api-1  A_AT=api:3001         A_RUN=
#   B_BOX=klorn-api-1  B_AT=10.77.0.2:3001   B_RUN="ssh -o BatchMode=yes klorn-b"
#
# Exit 0: done. 1: nothing has changed, or all is as before again.
# 2: LOOK AT IT NOW: a step back failed; "status" and the guide say what to do.
set -uo pipefail
DIR=${KLORN_DIR:-/opt/klorn}
WAIT=${STOP_WAIT:-90}
OVER=${CLOSE_OVER:-10}
# How long a running backup is waited for. "no": not asked at all.
DUMP=${DUMP_WAIT:-300}
# How long the warm new side may wait for a calm machine before the users come, in
# seconds. 0: not at all, as on the way back, where the other side is calm.
CALM=${CALM_WAIT:-0}
CALM_LOOK=${CALM_LOOK:-30}
CALM_STEAL=${CALM_STEAL:-15}
CALM_LOAD=${CALM_LOAD:-1.0}
# shellcheck source=/dev/null
. "$DIR/sides" || { echo "NOTHING DONE: no $DIR/sides"; exit 1; }
say() { echo "$(date -u +%H:%M:%S.%3N) $*"; }
v() { local n="${1^^}_$2"; echo "${!n:-}"; }
other() { [ "$1" = a ] && echo b || echo a; }

# order <side> <METHOD> </path>: prints the answer, 0 only for a 200
order() {
	local run; run=$(v "$1" RUN)
	timeout $((WAIT + 60)) ${run:-env} docker exec -i "$(v "$1" BOX)" node - "$2" "$3" <<-'JS'
		const [method, path] = process.argv.slice(2);
		fetch(`http://127.0.0.1:3002${path}`, { method })
		  .then(async (r) => { console.log((await r.text()).trim()); process.exit(r.status === 200 ? 0 : 1); })
		  .catch((e) => { console.log(e.cause?.code ?? e.message); process.exit(1); });
	JS
}
role() { order "$1" GET /role 2>/dev/null | sed -nE 's/.*"role":"([a-z]+)".*/\1/p'; }

# The pooler takes 15 connections: both sides hold theirs during a switch, a backup
# comes on top. pg_dump cannot be told by its name, because behind the pooler every
# connection carries the pooler's name. But from start to end it holds a read lock on
# every table, which nothing else does. So half of all tables in one hand is a backup.
dump() {
	local run; run=$(v "$1" RUN)
	timeout 40 ${run:-env} docker exec -i -w /app/packages/api "$(v "$1" BOX)" node - <<-'JS' 2>/dev/null | grep -xE 'DUMP|free'
		const { PrismaClient } = require("@prisma/client");
		const u = new URL(process.env.DATABASE_URL); u.searchParams.set("connection_limit", "1");
		const p = new PrismaClient({ datasourceUrl: u.href });
		p.$queryRawUnsafe(`with t as (select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
		    where n.nspname = 'public' and c.relkind = 'r'),
		  h as (select count(distinct l.relation) n from pg_locks l join t on t.oid = l.relation
		    where l.mode = 'AccessShareLock' and l.database = (select oid from pg_database where datname = current_database()) group by l.pid)
		  select coalesce(max(n), 0) * 2 >= (select count(*) from t) d from h`)
		  .then((r) => { console.log(r[0].d ? "DUMP" : "free"); process.exit(0); }).catch(() => process.exit(1));
	JS
}
no_dump() {
	local x s=$SECONDS told=
	[ "$DUMP" = no ] && return 0
	while :; do
		x=$(dump "$1") || x=$(dump "$1") || { echo "NOTHING DONE: the database does not say whether a backup runs"; return 1; }
		[ "$x" = free ] && return 0
		[ $((SECONDS - s)) -lt "$DUMP" ] || { echo "NOTHING DONE: a backup still runs after $DUMP s, try again when it has ended"; return 1; }
		[ -n "$told" ] || { say "WAITING: a backup of the database runs"; told=1; }
		sleep 5
	done
}

# calm <side>: a start takes a small machine's processor, and the first users would
# wait for it. Calm is two looks in a row with little steal (time the host did not
# give) and a low load. Never fails: after CALM seconds the switch goes on anyway.
calm() {
	local run x x2 p='' good=0 end=$((SECONDS + CALM)) a b c d l
	run=$(v "$1" RUN)
	while :; do
		x=$(timeout 15 ${run:-env} cat /proc/stat /proc/loadavg 2>/dev/null | awk '$1=="cpu"{for(i=2;i<=9;i++)n+=$i; s=$9} NF==5&&$4~"/"{l=$1} END{if(n&&l!="")print n,s,l}')
		if [ -n "$x" ] && [ -n "$p" ]; then
			read -r a b _ <<<"$p"; read -r c d l <<<"$x"
			if x2=$(awk -v n=$((c - a)) -v s=$((d - b)) -v l="$l" -v S="$CALM_STEAL" -v L="$CALM_LOAD" 'BEGIN{if(n<=0)exit 2; q=100*s/n; printf "steal %.0f %% load %s",q,l; exit !(q<S&&l+0<L)}'); then good=$((good + 1)); else good=0; fi
			say "$1: ${x2:-no figure}"
			[ $good -ge 2 ] && { say "CALM $1"; return; }
		else
			[ -n "$x" ] || good=0
		fi
		p=$x
		[ $((SECONDS + CALM_LOOK)) -le $end ] || { say "REPORT: $1 is not calm after $CALM s, the switch goes on"; return; }
		sleep "$CALM_LOOK"
	done
}

case "${1:-}" in
no-dump) [[ ${2:-} =~ ^[ab]$ ]] || { echo "NOTHING DONE: switch.sh no-dump <a|b>"; exit 1; }; no_dump "$2"; exit $? ;;
status)
	for s in a b; do r=$(role $s); echo "$s ($(v $s AT)): ${r:-no answer}"; done
	echo "users go to: $("$DIR/front.sh" show)"
	exit 0
	;;
stop-old)
	ra=$(role a); rb=$(role b)
	[ "$ra" = live ] && old=b; [ "$rb" = live ] && old=a
	[ -n "${old:-}" ] && [ "$ra" != "$rb" ] || { echo "NOTHING DONE: not exactly one is live (a ${ra:-no answer}, b ${rb:-no answer})"; exit 1; }
	[ "$("$DIR/front.sh" show)" = "$(v "$(other $old)" AT)" ] || { echo "NOTHING DONE: users still go to $old"; exit 1; }
	run=$(v $old RUN)
	# With a role the process may take 120 s to end what it does.
	${run:-env} docker stop -t 150 "$(v $old BOX)" >/dev/null && say "STOPPED $old" && exit 0
	echo "NOT STOPPED: $old"; exit 1
	;;
to) ;;
*) echo "usage: switch.sh to <a|b> <commit> | status | stop-old | no-dump <a|b>"; exit 1 ;;
esac

new=${2:-}; commit=${3:-}
[[ $new =~ ^[ab]$ && $commit =~ ^[0-9a-f]{40}$ ]] || { echo "NOTHING DONE: switch.sh to <a|b> <full commit>"; exit 1; }
exec 9>"$DIR/switch.lock"; flock -n 9 || { echo "NOTHING DONE: another switch runs"; exit 1; }
old=$(other "$new")

[ "$(role "$old")" = live ] || { say "NOTHING DONE: $old is not live"; exit 1; }
[[ $(role "$new") =~ ^(standby|stopped)$ ]] || { say "NOTHING DONE: $new does not wait"; exit 1; }
[ "$("$DIR/front.sh" show)" = "$(v "$old" AT)" ] || { say "NOTHING DONE: users do not go to $old"; exit 1; }
"$DIR/front.sh" check "$(v "$new" AT)" "$commit" || exit 1
no_dump "$old" || exit 1
# A process that has just started is slow at first. Asked three times at most: each
# time sorts two made-up mails, and one process may sort 3 a minute and 10 a day.
for n in 1 2 3; do
	w=$(order "$new" POST /warm-up) && break
	[ $n = 3 ] && { say "NOTHING DONE: $new is not warm: $w"; exit 1; }
	say "not warm yet: $w"; sleep "${WARM_PAUSE:-65}"
done
say "WARM $new"
if [ "$CALM" -gt 0 ]; then
	calm "$new"
	# Minutes have passed: both may have changed.
	"$DIR/front.sh" check "$(v "$new" AT)" "$commit" || exit 1
	[[ $(role "$new") =~ ^(standby|stopped)$ ]] || { say "NOTHING DONE: $new does not wait any more"; exit 1; }
	no_dump "$old" || exit 1
fi

# From here on until a take-over succeeds, nobody works in the background. Every
# way out, also Ctrl-C and a lost session, gives the work back first.
back() {
	trap '' INT TERM HUP
	local n
	for n in 1 2 3; do
		b=$(order "$old" POST /take-over) && { say "AS BEFORE: $old is live again"; exit 1; }
		# The new one took over although its answer did not arrive: go forward.
		if grep -q another_is_live <<<"$b"; then
			"$DIR/front.sh" "$(v "$new" AT)" "$commit" && { say "DONE: $new is live, it had taken over already"; exit 0; }
			say "LOOK AT IT NOW: $new is live, users still go to $old"; exit 2
		fi
		sleep 2
	done
	say "LOOK AT IT NOW: $old did not take the work back: $b"; exit 2
}
trap back INT TERM HUP
s=$(order "$old" POST "/stop-background?waitSeconds=$WAIT") || { say "$old did not stop its work: $s"; back; }
say "BACKGROUND STOPPED on $old"
l=$(order "$new" POST /take-over) || { say "$new did not take over: $l"; back; }
say "LIVE $new"
"$DIR/front.sh" "$(v "$new" AT)" "$commit"; f=$?
if [ $f = 1 ]; then
	order "$new" POST "/stop-background?waitSeconds=$WAIT" >/dev/null ||
		{ say "LOOK AT IT NOW: users are on $old, the work is on $new and does not stop"; exit 2; }
	back
fi
trap - INT TERM HUP
c=$(order "$old" POST "/close-connections?overSeconds=$OVER") || say "REPORT: live connections were not moved: $c"
say "DONE: $new is live. $old waits as the way back; stop it later with stop-old"
[ $f = 0 ] || { say "LOOK AT IT NOW: see what front.sh said above"; exit 2; }
