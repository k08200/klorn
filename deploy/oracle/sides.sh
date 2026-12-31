#!/bin/bash
# One version or one setting for both VMs (docs/deploy/oracle-two-vms.md). Run as
# root on the VM with the public address, in tmux or screen. Started by hand.
#
#   sides.sh show [NAME...]     what each side REALLY runs: version, role, settings
#   sides.sh to <commit>        starts this version on the side that waits and moves
#                               the users there. For an update and for the way back
#   sides.sh set NAME=<word>    a switch on both sides: true, false, on, off, cohort
#   sides.sh set NAME=false here   a brake (false, off) also when the other side
#                               cannot help: with a short stop, on the live side only
#
# Each side has its own api.env, and a container keeps the settings it was made
# with. So a switch counts as set only when both running containers say so: every
# order ends with what they answer, not with what was written.
#
# Exit 0: done on both. 1: nothing has changed for the users.
# 2: LOOK AT IT NOW. 3: done for the users, but not on both sides.
set -uo pipefail
DIR=${KLORN_DIR:-/opt/klorn}
START=${START_WAIT:-900}
CADDY=${CADDY_CONTAINER:-klorn-caddy-1}
# shellcheck source=/dev/null
. "$DIR/sides" || { echo "NOTHING DONE: no $DIR/sides"; exit 1; }
say() { echo "$(date -u +%H:%M:%S) $*"; }
stop() { say "NOTHING DONE: $1"; exit 1; }
look() { say "LOOK AT IT NOW: $1"; exit 2; }
v() { local n="${1^^}_$2"; echo "${!n:-}"; }
other() { [ "$1" = a ] && echo b || echo a; }
[ "$(id -u)" = 0 ] || stop "run as root"

# What runs on the side itself: at <side> <order> [words]. The words are checked
# before, they hold letters, digits and _ = . / ? only.
at() {
	local side=$1 run dir; shift
	run=$(v "$side" RUN); dir=$(v "$side" DIR)
	${run:-env} ${run:+sudo} bash -s -- "$1" "${dir:-/opt/klorn}" "$(v "$side" BOX)" "${@:2}" <<-'SIDE'
		set -uo pipefail
		order=$1 dir=$2 box=$3; shift 3
		cd "$dir" || exit 1
		umask 077
		inside() { docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$box" 2>/dev/null | sed -n "s/^$1=//p" | tail -1; }
		door() {
			docker exec -i "$box" node - "$1" "$2" <<-'JS'
				const [method, path] = process.argv.slice(2);
				fetch(`http://127.0.0.1:3002${path}`, { method })
				  .then(async (r) => { console.log((await r.text()).trim()); process.exit(r.status === 200 ? 0 : 1); })
				  .catch((e) => { console.log(e.cause?.code ?? e.message); process.exit(1); });
			JS
		}
		case $order in
		commit) inside GIT_COMMIT_SHA ;;
		role)
			# Fails only when docker itself does not answer: that is "not reached".
			docker ps -q >/dev/null 2>&1 || exit 1
			case $(docker inspect -f '{{.State.Running}}' "$box" 2>/dev/null) in
			true) r=$(door GET /role 2>/dev/null | sed -nE 's/.*"role":"([a-z]+)".*/\1/p'); echo "${r:-silent}" ;;
			false) echo down ;;
			*) echo none ;;
			esac ;;
		value)
			x=$(inside "$1")
			# Only plain words are shown: anything else could be a secret.
			case $x in '') echo unset ;; true | false | on | off | cohort) echo "$x" ;; *) echo "set, not a plain word" ;; esac ;;
		write)
			[ "$(grep -cE "^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=" api.env)" -le 1 ] || { echo "$1 stands in api.env twice"; exit 1; }
			# One copy, for root only, until the order has ended.
			cp api.env api.env.before && chmod 600 api.env.before && cp -p api.env api.env.next || exit 1
			if grep -qE "^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=" api.env; then
				sed -E "s/^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=.*/$1=$2/" api.env >api.env.next
			else
				[ -z "$(tail -c 1 api.env)" ] || echo >>api.env.next
				echo "$1=$2" >>api.env.next
			fi
			grep -qx "$1=$2" api.env.next && mv api.env.next api.env ;;
		unwrite) [ -s api.env.before ] && mv api.env.before api.env ;;
		forget) rm -f api.env.before api.env.next ;;
		make)
			# A container that is made with another role than standby could be a second live one.
			grep -qx 'API_START_ROLE=standby' api.env || { echo "api.env does not say API_START_ROLE=standby"; exit 1; }
			docker image inspect "ghcr.io/k08200/klorn-api:prod-$1" >/dev/null 2>&1 ||
				docker pull -q "ghcr.io/k08200/klorn-api:prod-$1" >/dev/null || { echo "no image for $1"; exit 1; }
			sed -i "s/^API_IMAGE_TAG=.*/API_IMAGE_TAG=prod-$1/" .env && grep -qx "API_IMAGE_TAG=prod-$1" .env || exit 1
			docker compose up -d --no-deps --force-recreate api >/dev/null 2>&1 ;;
		wait)
			for ((i = 0; i < $2; i += 3)); do
				h=$(docker inspect -f '{{.RestartCount}} {{.State.Status}}' "$box" 2>/dev/null)
				[ "$h" = "0 running" ] || { echo "it does not stay up ($h)"; exit 1; }
				docker exec "$box" node -e "fetch('http://127.0.0.1:3001/api/health').then(r=>r.json()).then(j=>process.exit(j.status==='ok'&&j.commit==='$1'?0:1)).catch(()=>process.exit(1))" 2>/dev/null && exit 0
				sleep 3
			done
			echo "not healthy after $2 s"; exit 1 ;;
		halt) docker stop -t 150 "$box" >/dev/null 2>&1 ;;
		order) door "$1" "$2" ;;
		esac
	SIDE
}
# live, standby, stopped (its work), silent (runs, but its door does not answer),
# down, none, or unreached: the line or docker did not answer, which says nothing.
role() { at "$1" role 2>/dev/null || echo unreached; }

# Sets l to the live side. No answer once is only a hiccup, so both are asked three
# times. RA and RB keep the last answers.
find_live() {
	local n
	for n in 1 2 3; do
		RA=$(role a); RB=$(role b)
		[ "$RA $RB" = "live live" ] && look "both say live"
		[ "$RA" = live ] && { l=a; return; }
		[ "$RB" = live ] && { l=b; return; }
		[ $n = 3 ] || sleep 7
	done
	l=
}

# What the users get, asked the way Caddy goes. 0: healthy. 1: really bad, three
# times. 2: that cannot be seen from here.
users_health() {
	local n
	for n in 1 2 3; do
		[ "$(docker inspect -f '{{.State.Running}}' "$CADDY" 2>/dev/null)" = true ] || return 2
		docker exec "$CADDY" wget -T 5 -qO- "http://$("$DIR/front.sh" show)/api/health" 2>/dev/null | grep -q '"status":"ok"' && return 0
		[ $n = 3 ] || sleep 5
	done
	return 1
}

# The side takes the work by itself. After a crash the old one's name in the
# database has to run out first, so it is asked for as long as that can take.
take_over() {
	local i r=
	for ((i = 0; i < 32; i++)); do r=$(at "$1" order POST /take-over) && return 0; sleep 5; done
	say "$1 did not take over: $r"; return 1
}

# A start that failed may have left a mark that blocks every later start.
mark() {
	local n m r
	for n in 1 2 3 4; do
		m=$(MEND_INSIDE=yes "$DIR/mend.sh"); r=$?
		[ $r = 0 ] && return 0
		[ $r = 1 ] && break
		[ $n = 4 ] || sleep 20
	done
	say "A MIGRATION: $(tr '\n' ' ' <<<"$m")"
	return 1
}

show() {
	local s n line r
	for s in a b; do
		r=$(role "$s")
		[ "$r" = unreached ] && { echo "$s: NOT REACHED"; continue; }
		line="$s: $(at "$s" commit | cut -c1-9) role=$r"
		for n in "$@"; do line="$line $n=$(at "$s" value "$n")"; done
		echo "$line"
	done
	echo "users go to: $("$DIR/front.sh" show)"
}

here=
case "${1:-}" in
show)
	for n in "${@:2}"; do [[ $n =~ ^[A-Z][A-Z0-9_]{2,60}$ ]] || stop "not a name: $n"; done
	show "${@:2}"
	exit 0
	;;
to) commit=${2:-}; [[ $commit =~ ^[0-9a-f]{40}$ ]] || stop "sides.sh to <full commit>" ;;
set)
	name=${2%%=*}; word=${2#*=}; brake=
	[[ ${2:-} == *=* && $name =~ ^[A-Z][A-Z0-9_]{2,60}$ ]] || stop "sides.sh set NAME=word"
	[[ $word =~ ^(true|false|on|off|cohort)$ ]] || stop "only true, false, on, off or cohort"
	[ "$name" != API_START_ROLE ] || stop "the role is not a switch"
	case $word in false | off) brake=1 ;; esac
	case "${3:-}" in '') ;; here) [ -n "$brake" ] || stop "\"here\" is for false and off only"; here=1 ;; *) stop "unknown word: $3" ;; esac
	;;
*) sed -n '5,12p' "$0" | cut -c3-; exit 1 ;;
esac
exec 8>"$DIR/sides.lock"; flock -n 8 || stop "another order runs"
find_live

if [ "$1" = to ]; then
	if [ -z "$l" ]; then
		# Only when the users really get errors is a side halted that does not say "live".
		users_health; u=$?
		[ $u = 0 ] && stop "nobody says live (a: $RA, b: $RB), but the users are served"
		[ $u = 2 ] && stop "nobody says live (a: $RA, b: $RB), and Caddy does not run or docker does not answer"
		[ "$("$DIR/front.sh" show)" = "$(v a AT)" ] && w=b || w=a
		say "nobody is live (a: $RA, b: $RB) and the users get errors, starting $w"
	else
		w=$(other "$l")
		# Before the other side opens its connections. switch.sh asks once more.
		"$DIR/switch.sh" no-dump "$l" || exit 1
	fi
	at "$w" make "$commit" || { [ -n "$l" ] || look "$w was not started, the users get errors"; stop "$w was not started"; }
	say "STARTED ${commit:0:9} on $w"
	if ! at "$w" wait "$commit" "$START"; then
		at "$w" halt
		mark || look "$w is stopped again, but no version starts any more until the mark is gone: mend.sh"
		[ -n "$l" ] || look "$w is stopped again, the users get errors"
		stop "$w is stopped again"
	fi
	if [ -n "$l" ]; then
		"$DIR/switch.sh" to "$w" "$commit"; r=$?
	else
		at "$(other "$w")" halt
		# The users first: a side that waits answers them too. After a crash the work
		# itself has to wait up to two minutes for the old one's name to run out.
		"$DIR/front.sh" "$(v "$w" AT)" "$commit" || look "$w is healthy, but the users were not sent there"
		say "the users are served again, $w takes the work next"
		take_over "$w" && r=0 || r=2
	fi
	show
	exit $r
fi

[ -n "$l" ] || stop "nobody says live (a: $RA, b: $RB): look at the version first"
w=$(other "$l"); both=1
now=$(at "$l" commit)
[[ $now =~ ^[0-9a-f]{40}$ ]] || stop "cannot read the version of $l"

# A brake does not wait for a backup: what it stops may be doing harm now.
if [ -n "$brake" ]; then export DUMP_WAIT=no; else "$DIR/switch.sh" no-dump "$l" || exit 1; fi
# Can the other side help? Tried BEFORE the word is written, with the version that
# is live. What fails afterwards is then the word's fault, not the side's.
if [ "$(at "$w" commit)" = "$now" ] && at "$w" wait "$now" 6 >/dev/null || { at "$w" make "$now" && at "$w" wait "$now" "$START"; }; then
	at "$w" write "$name" "$word" || { at "$w" unwrite; stop "not written on $w"; }
	at "$l" write "$name" "$word" || { at "$l" unwrite; at "$w" unwrite; stop "not written on $l"; }
	r=1
	if at "$w" make "$now" && at "$w" wait "$now" "$START"; then "$DIR/switch.sh" to "$w" "$now"; r=$?; fi
	[ $r = 2 ] && { show "$name"; exit 2; }
	if [ $r != 0 ]; then
		at "$l" unwrite || say "REPORT: $l still has $name=$word in its file"
		at "$w" unwrite || say "REPORT: $w still has $name=$word in its file"
		at "$w" make "$now" && at "$w" wait "$now" "$START" || say "REPORT: $w does not run"
		show "$name"
		stop "both files are as before, $l was not touched"
	fi
	# The one that was live waits now; it is made anew, so that it has the switch too.
	at "$l" make "$now" && at "$l" wait "$now" "$START" || say "REPORT: $l did not start again"
else
	at "$w" halt
	[ -n "$here" ] || stop "$w cannot help${brake:+. With a short stop, on $l only: sides.sh set $name=$word here}"
	at "$w" write "$name" "$word" || say "REPORT: not written on $w"
	at "$l" write "$name" "$word" || { at "$l" unwrite; at "$w" unwrite; stop "not written on $l"; }
	say "$l starts again in its place"
	if ! { at "$l" make "$now" && at "$l" wait "$now" "$START"; }; then
		say "$l does not start with $name=$word, its file goes back"
		at "$l" unwrite; at "$w" unwrite
		at "$l" make "$now" && at "$l" wait "$now" "$START"
		take_over "$l"; show "$name"; look "$name is NOT $word"
	fi
	take_over "$l" || { show "$name"; look "$l answers, but does not work in the background"; }
fi
show "$name"
for s in a b; do
	at "$s" forget 2>/dev/null
	[ "$(at $s value "$name" 2>/dev/null)" = "$word" ] || { say "REPORT: $s does not have $name=$word"; both=; }
	[[ $(role $s) =~ ^(live|standby|stopped)$ ]] || { say "REPORT: $s does not run"; both=; }
done
[ -n "$both" ] || { say "NOT ON BOTH SIDES"; exit 3; }
say "DONE: $name=$word on both sides"
