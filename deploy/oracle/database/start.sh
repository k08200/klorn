#!/bin/bash
# Runs inside the container, before Postgres. A machine that comes back after its
# partner was promoted still believes that it is the primary. Two primaries would each
# take writes, and one half would be lost. So before it starts as one, it asks the
# partner. No answer means start: a machine alone never decides to stay away.
set -u
trap 'exit 0' INT TERM
DATA=${PGDATA:-/var/lib/postgresql/data}
if [ -n "${PARTNER:-}" ] && [ -s "$DATA/PG_VERSION" ] && [ ! -e "$DATA/standby.signal" ]; then
	while [ "$(PGPASSFILE=/etc/klorn-db/passfile PGCONNECT_TIMEOUT=5 psql "host=$PARTNER user=klorn_copy dbname=postgres sslmode=require" -Atc 'select pg_is_in_recovery()' 2>/dev/null)" = f ]; do
		echo "NOT STARTED: $PARTNER is a primary already. This machine must become its standby: setup.sh standby"
		sleep 60 & wait
	done
fi
exec docker-entrypoint.sh "$@"
