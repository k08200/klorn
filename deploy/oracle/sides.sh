#!/bin/bash
# One version or one setting for both VMs (docs/deploy/oracle-two-vms.md). Run as
# root on the VM with the public address, in tmux or screen. Started by hand.
#
#   sides.sh show [NAME...]     what each side REALLY runs: version, role, settings
#   sides.sh to <commit>        starts this version on the side that waits and moves
#                               the users there. For an update and for the way back
#   sides.sh set NAME=<word>    a switch on both sides: true, false, on, off, cohort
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
# shellcheck source=/dev/null
. "$DIR/sides" || { echo "NOTHING DONE: no $DIR/sides"; exit 1; }
say() { echo "$(date -u +%H:%M:%S) $*"; }
stop() { say "NOTHING DONE: $1"; exit 1; }
v() { local n="${1^^}_$2"; echo "${!n:-}"; }
other() { [ "$1" = a ] && echo b || echo a; }
[ "$(id -u)" = 0 ] || stop "run as root"

# What runs on the side itself: at <side> <order> [words]. The words are checked
# before, they hold letters, digits and _ = . only.
at() {
	local side=$1 run dir; shift
	run=$(v "$side" RUN); dir=$(v "$side" DIR)
	${run:-env} ${run:+sudo} bash -s -- "$1" "${dir:-/opt/klorn}" "$(v "$side" BOX)" "${@:2}" <<-'SIDE'
		set -uo pipefail
		order=$1 dir=$2 box=$3; shift 3
		cd "$dir" || exit 1
		umask 077
		inside() { docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$box" 2>/dev/null | sed -n "s/^$1=//p" | tail -1; }
		case $order in
		commit) inside GIT_COMMIT_SHA ;;
		state) docker inspect -f '{{.State.Running}}' "$box" 2>/dev/null || echo none ;;
		value)
			x=$(inside "$1")
			# Only plain words are shown: anything else could be a secret.
			case $x in '') echo unset ;; true | false | on | off | cohort) echo "$x" ;; *) echo "set, not a plain word" ;; esac ;;
		write)
			[ "$(grep -cE "^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=" api.env)" -le 1 ] || { echo "$1 stands in api.env twice"; exit 1; }
			cp -p api.env api.env.before && cp -p api.env api.env.next || exit 1
			if grep -qE "^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=" api.env; then
				sed -E "s/^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=.*/$1=$2/" api.env >api.env.next
			else
				[ -z "$(tail -c 1 api.env)" ] || echo >>api.env.next
				echo "$1=$2" >>api.env.next
			fi
			grep -qx "$1=$2" api.env.next && mv api.env.next api.env ;;
		unwrite) cp -p api.env.before api.env ;;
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
				[ "$h" = "0 running" ] || { echo "it does not stay up ($h)"; docker logs "$box" 2>&1 | grep -oE 'P30(09|18)' | sort -u | sed 's/^/a migration failed: /; s/$/, see mend.sh/'; exit 1; }
				docker exec "$box" node -e "fetch('http://127.0.0.1:3001/api/health').then(r=>r.json()).then(j=>process.exit(j.status==='ok'&&j.commit==='$1'?0:1)).catch(()=>process.exit(1))" 2>/dev/null && exit 0
				sleep 3
			done
			echo "not healthy after $2 s"; exit 1 ;;
		halt) docker stop -t 150 "$box" >/dev/null 2>&1 ;;
		order)
			docker exec -i "$box" node - "$1" "$2" <<-'JS'
				const [method, path] = process.argv.slice(2);
				fetch(`http://127.0.0.1:3002${path}`, { method })
				  .then(async (r) => { console.log((await r.text()).trim()); process.exit(r.status === 200 ? 0 : 1); })
				  .catch((e) => { console.log(e.cause?.code ?? e.message); process.exit(1); });
			JS
			;;
		esac
	SIDE
}
role() { at "$1" order GET /role 2>/dev/null | sed -nE 's/.*"role":"([a-z]+)".*/\1/p'; }
live() { local s; for s in a b; do [ "$(role $s)" = live ] && echo $s; done; }

# The side takes the work by itself. After a crash the old one's name in the
# database has to run out first, so it is asked for as long as that can take.
take_over() {
	local i r=
	for ((i = 0; i < 32; i++)); do r=$(at "$1" order POST /take-over) && return 0; sleep 5; done
	say "$1 did not take over: $r"; return 1
}

show() {
	local s n line
	for s in a b; do
		if ! at "$s" state >/dev/null 2>&1; then echo "$s: NOT REACHED"; continue; fi
		line="$s: $(at "$s" commit | cut -c1-9) running=$(at "$s" state) role=$(role "$s")"
		for n in "$@"; do line="$line $n=$(at "$s" value "$n")"; done
		echo "$line"
	done
	echo "users go to: $("$DIR/front.sh" show)"
}

case "${1:-}" in
show)
	for n in "${@:2}"; do [[ $n =~ ^[A-Z][A-Z0-9_]{2,60}$ ]] || stop "not a name: $n"; done
	show "${@:2}"
	exit 0
	;;
to) commit=${2:-}; [[ $commit =~ ^[0-9a-f]{40}$ ]] || stop "sides.sh to <full commit>" ;;
set)
	name=${2%%=*}; word=${2#*=}
	[[ ${2:-} == *=* && $name =~ ^[A-Z][A-Z0-9_]{2,60}$ ]] || stop "sides.sh set NAME=word"
	[[ $word =~ ^(true|false|on|off|cohort)$ ]] || stop "only true, false, on, off or cohort"
	[ "$name" != API_START_ROLE ] || stop "the role is not a switch"
	;;
*) sed -n '5,10p' "$0" | cut -c3-; exit 1 ;;
esac
exec 8>"$DIR/sides.lock"; flock -n 8 || stop "another order runs"

l=$(live)
[ "$(wc -w <<<"$l")" -le 1 ] || { say "LOOK AT IT NOW: both say live"; exit 2; }

if [ "$1" = to ]; then
	if [ -z "$l" ]; then
		# Nobody is live: the version the users have is broken. Start the other side.
		[ "$("$DIR/front.sh" show)" = "$(v a AT)" ] && w=b || w=a
		say "nobody is live, starting $w"
	else
		w=$(other "$l")
	fi
	at "$w" make "$commit" || stop "$w was not started"
	say "STARTED ${commit:0:9} on $w"
	at "$w" wait "$commit" "$START" || { at "$w" halt; stop "$w is stopped again"; }
	if [ -n "$l" ]; then
		"$DIR/switch.sh" to "$w" "$commit"; r=$?
	else
		at "$(other "$w")" halt
		take_over "$w" && "$DIR/front.sh" "$(v "$w" AT)" "$commit" && r=0 || r=2
	fi
	show
	exit $r
fi

# set: the file on both sides first, then the containers.
[ -n "$l" ] || stop "nobody is live: put a version right first (sides.sh to <commit>)"
w=$(other "$l"); both=1
now=$(at "$l" commit)
[[ $now =~ ^[0-9a-f]{40}$ ]] || stop "cannot read the version of $l"
# A switch that is pulled in need must work on the live side also when the other one is down.
at "$w" write "$name" "$word" || { say "REPORT: not written on $w"; both=; }
at "$l" write "$name" "$word" || { [ -n "$both" ] && at "$w" unwrite; stop "not written on $l"; }
moved=
if [ -n "$both" ]; then
	# The same version on both, so that only the switch changes for the users.
	if at "$w" make "$now" && at "$w" wait "$now" "$START"; then
		"$DIR/switch.sh" to "$w" "$now"; r=$?
		[ $r = 2 ] && { show "$name"; exit 2; }
		[ $r = 0 ] && moved=1
	fi
fi
if [ -n "$moved" ]; then
	# The one that was live waits now; it is made anew, so that it has the switch too.
	at "$l" make "$now" && at "$l" wait "$now" "$START" || { say "REPORT: $l did not start again"; both=; }
else
	say "no way without a stop: $l starts again in its place"
	at "$l" make "$now" && at "$l" wait "$now" "$START" && take_over "$l" || { say "LOOK AT IT NOW: $l is not live"; show "$name"; exit 2; }
fi
show "$name"
for s in a b; do [ "$(at $s value "$name" 2>/dev/null)" = "$word" ] || { say "REPORT: $s does not have $name=$word"; both=; }; done
[ -n "$both" ] || { say "NOT ON BOTH SIDES"; exit 3; }
say "DONE: $name=$word on both sides"
