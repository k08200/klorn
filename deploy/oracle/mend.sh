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
# Exit 0: nothing open. 1: a mark is there, or nothing was done. 2: no answer.
set -uo pipefail
cd "${KLORN_DIR:-/opt/klorn}" || exit 2
[ "$(id -u)" = 0 ] || { echo "NOTHING DONE: run as root"; exit 1; }
# The image that is on this VM, one connection, next to whatever runs.
once() { timeout 180 docker compose run --rm --no-deps -T -w /app/packages/api --entrypoint "$1" api "${@:2}" </dev/null 2>/dev/null; }

look() {
	once node -e '
		const { PrismaClient } = require("@prisma/client");
		const u = new URL(process.env.DATABASE_URL); u.searchParams.set("connection_limit", "1");
		const p = new PrismaClient({ datasourceUrl: u.href });
		p.$queryRawUnsafe(`select migration_name m from _prisma_migrations
		  where finished_at is null and rolled_back_at is null order by started_at`)
		  .then((r) => { console.log(r.length ? r.map((x) => "FAILED " + x.m).join("\n") : "none"); return p.$disconnect(); })
		  .catch(() => { console.log("unknown"); process.exit(1); });' | grep -E '^(FAILED [0-9a-z_]+|none|unknown)$'
}

found=$(look); [ -n "$found" ] || found=unknown
case "${1:-look}" in
look) ;;
back)
	name=${2:-}
	[[ $name =~ ^[0-9]{14}_[a-z0-9_]+$ ]] || { echo "NOTHING DONE: mend.sh back <full name of the migration>"; exit 1; }
	grep -qx "FAILED $name" <<<"$found" || { echo "NOTHING DONE: $name has no mark. Open now: $found"; exit 1; }
	once npx prisma migrate resolve --rolled-back "$name" >/dev/null || { echo "NOT DONE: Prisma refused. Try it on the VM that has the version with this migration"; exit 1; }
	found=$(look); [ -n "$found" ] || found=unknown
	;;
*) echo "usage: mend.sh | mend.sh back <name>"; exit 1 ;;
esac
echo "$found"
case $found in none) exit 0 ;; unknown) exit 2 ;; *) exit 1 ;; esac
