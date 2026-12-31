#!/bin/bash
# A migration that failed (docs/deploy/oracle-two-vms.md). Its mark in the
# database blocks EVERY later start, also of the version before it, on both VMs.
# A process that already runs goes on. Run as root on either VM.
#
#   mend.sh                look only: which migrations are not finished
#   mend.sh back <name>    takes the mark away, so that the next start tries it again
#
# "back" says to Prisma: nothing of it is in the database. Prisma sends a file as
# one transaction, so that is true for a file without CONCURRENTLY and without its
# own BEGIN or COMMIT. For any other file, look at the tables first.
#
# A migration that is at work right now has the same mark as one that failed. So
# nothing is called failed, and nothing is taken away, while Prisma holds its lock
# in the database or an API is starting. The VM with the public address sees both
# containers, the other one only its own.
#
# On the VM with Caddy it also looks each time at the word that says which side
# answers the users (front.sh). If it is neither of the two, the side that really
# holds the work is put back, and that is said.
#
# Exit 0: nothing open. 1: a mark is there, or nothing was done.
# 2: no answer, something is still at work, or the users go nowhere.
set -uo pipefail
cd "${KLORN_DIR:-/opt/klorn}" || exit 2
[ "$(id -u)" = 0 ] || { echo "NOTHING DONE: run as root"; exit 1; }
# The image that is on this VM, one connection, next to whatever runs.
once() { timeout 180 docker compose run --rm --no-deps -T -w /app/packages/api --entrypoint "$1" api "${@:2}" </dev/null 2>/dev/null; }

# 72707369 is the lock that "prisma migrate" takes for as long as it works.
look() {
	once node -e '
		const { PrismaClient } = require("@prisma/client");
		const u = new URL(process.env.DATABASE_URL); u.searchParams.set("connection_limit", "1");
		const p = new PrismaClient({ datasourceUrl: u.href });
		(async () => {
		  const lock = await p.$queryRawUnsafe(`select 1 from pg_locks where locktype = $$advisory$$ and granted
		    and objid = 72707369 and database = (select oid from pg_database where datname = current_database())`);
		  const open = await p.$queryRawUnsafe(`select migration_name m from _prisma_migrations
		    where finished_at is null and rolled_back_at is null order by started_at`);
		  if (lock.length) console.log("LOCKED");
		  else console.log(open.length ? open.map((x) => "FAILED " + x.m).join("\n") : "none");
		  await p.$disconnect();
		})().catch(() => { console.log("unknown"); process.exit(1); });' | grep -E '^(FAILED [0-9a-zA-Z_]+|LOCKED|none|unknown)$'
}

# Names the side whose API is starting, or was started again after a crash.
starting() {
	local f='{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' s n b r x
	if [ -r sides ]; then
		# shellcheck source=/dev/null
		. ./sides
		for s in A B; do
			n=${s}_BOX; b=${!n}; n=${s}_RUN; r=${!n:-}
			x=$(${r:-env} docker inspect -f "'$f'" "$b" 2>/dev/null) || continue
			[[ $x =~ restarting|running\ starting ]] && echo "${s,,}"
		done
	else
		b=$(docker compose ps -aq api 2>/dev/null | head -1)
		[ -n "$b" ] && [[ $(docker inspect -f "$f" "$b" 2>/dev/null) =~ restarting|running\ starting ]] && echo "this VM"
	fi
}

# Called by hand: not beside an order or a switch. sides.sh calls it while it holds
# the lock itself, and says so with MEND_INSIDE.
if [ -z "${MEND_INSIDE:-}" ] && [ -r sides ]; then
	exec 8>sides.lock 9>switch.lock
	flock -n 8 && flock -n 9 || { echo "NOTHING DONE: a switch or another order runs. Wait and look again"; exit 2; }
fi
if [ -z "${MEND_INSIDE:-}" ] && [ -r sides ] && [ -s Caddyfile ]; then
	f=$(MEND_INSIDE=yes ./front.sh mend); r=$?
	[[ $f == OK* ]] || echo "$f" >&2
	[ $r != 2 ] || exit 2
fi
[ -r sides ] || echo "NOTE: only the API on this VM is seen from here, not the one on the other VM" >&2
found=$(look); [ -n "$found" ] || found=unknown
if [ "$found" = LOCKED ]; then
	echo "NOTHING DONE: a migration is at work right now (Prisma holds its lock). Wait and look again"; exit 2
fi
busy=$(starting | tr '\n' ' ')
if [ -n "$busy" ] && [ "$found" != none ]; then
	echo "NOTHING DONE: an API is starting (${busy% }), its migrations may be at work. Wait, or stop it first. Open now: $found"; exit 2
fi
case "${1:-look}" in
look) ;;
back)
	name=${2:-}
	[[ $name =~ ^[0-9]{14}_[a-zA-Z0-9_]+$ ]] || { echo "NOTHING DONE: mend.sh back <full name of the migration>"; exit 1; }
	grep -qx "FAILED $name" <<<"$found" || { echo "NOTHING DONE: $name has no mark. Open now: $found"; exit 1; }
	once npx prisma migrate resolve --rolled-back "$name" >/dev/null || { echo "NOT DONE: Prisma refused. Try it on the VM that has the version with this migration"; exit 1; }
	found=$(look); [ -n "$found" ] || found=unknown
	;;
*) echo "usage: mend.sh | mend.sh back <name>"; exit 1 ;;
esac
echo "$found"
case $found in none) exit 0 ;; unknown | LOCKED) exit 2 ;; *) exit 1 ;; esac
