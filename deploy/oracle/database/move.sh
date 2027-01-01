#!/usr/bin/env bash
# Moves all of Klorn's data between Supabase and our own Postgres, in either direction
# (docs/deploy/own-database.md has the steps around it). Run as root on the machine with
# the primary; it needs no way into the other machine. /opt/klorn-db/source-url holds
# Supabase's session pooler URL (port 5432), mode 600: "setup.sh source" puts it there.
#
#   move.sh check               changes nothing; says what is not ready
#   move.sh lock-test           asks Supabase whether the lock is allowed, in one transaction
#                               that is rolled back; changes nothing (lock-test.sql)
#   move.sh try-copy            a whole copy into our own Postgres while Supabase goes on
#                               serving: one snapshot for the dump and the comparison. Only
#                               reads there. Says how long each part took and how much came
#   move.sh to-own              Supabase -> here. Every API must be stopped
#   move.sh to-supabase         here -> Supabase, with everything written since
#   move.sh last-check          after to-own, before an API starts on ours; changes nothing
#   move.sh unlock-supabase     lets Supabase take writes again (the quick way back)
#
# "alone" behind check, to-own or last-check: no standby is needed, it joins later.
# Exit 0: done and compared. 1: the old side is as it was and may serve again.
# 2: LOOK AT IT NOW.
set -uo pipefail
DIR=${KLORN_DB_DIR:-/opt/klorn-db}
NAME=${KLORN_DB_NAME:-klorn-db}
URL=$DIR/source-url
W=$DIR/work
NET=${MOVE_NET:-host}
say() { echo "$(date -u +%H:%M:%S) $*"; }
stop() { say "NOTHING DONE: $1"; exit 1; }
[ "$(id -u)" = 0 ] || stop "run as root"
[ -s "$URL" ] || stop "$URL is missing"
[ "$(stat -c %a "$URL")" = 600 ] || stop "$URL must have mode 600"
exec 9>"$DIR/move.lock"; flock -n 9 || stop "another move runs"
umask 077
# The URL goes in through a file, so no process list and no log shows it.
python3 - "$URL" >"$DIR/.source-env" <<'P' || stop "source-url is not a postgresql:// address"
import sys, urllib.parse as u
p = u.urlsplit(open(sys.argv[1]).read().strip())
assert p.scheme in ("postgresql", "postgres") and p.hostname and p.password
q = dict(u.parse_qsl(p.query))
print(f"PGHOST={p.hostname}\nPGPORT={p.port or 5432}\nPGUSER={u.unquote(p.username)}\nPGPASSWORD={u.unquote(p.password)}\nPGDATABASE={p.path[1:]}\nPGSSLMODE={q.get('sslmode','require')}\nPGCONNECT_TIMEOUT=15")
P
trap 'rm -f "$DIR/.source-env" "$W"/move.*' EXIT
APP_PASSWORD=$(cat "$DIR/app-password"); export PGPASSWORD=$APP_PASSWORD
IMG=$(sed -nE 's/^ *image: \$\{DB_IMAGE:-(.*)\}$/\1/p' "$DIR/compose.yml"); IMG=${DB_IMAGE:-$IMG}; [ -n "$IMG" ] || stop "compose.yml names no image"
far() { docker run --rm -i --init --network "$NET" --memory 150m --env-file "$DIR/.source-env" -v "$W:/work" "$IMG" "$@"; }
far_sql() { far psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
own() { docker exec -i -e PGPASSWORD "$NAME" "$@"; }
own_sql() { own psql -h 127.0.0.1 -U klorn -d klorn -X -q -At -v ON_ERROR_STOP=1; }
admin() { docker exec -i -u postgres "$NAME" psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
served() { admin -c "select coalesce(shobj_description(oid,'pg_database'),'') from pg_database where datname='klorn'"; }
# Read-only for every new session of the role; this session frees itself first.
far_lock() { printf 'set default_transaction_read_only=off;\nalter role current_user set default_transaction_read_only=%s;\n' "$1" | far_sql; }
own_lock() { admin -c "alter role klorn set default_transaction_read_only=$1"; }
open_work() { awk -F'|' '$2!=0{print "  " $2 " " $1; n=1} NR>0{r=NR} END{exit (r==4 && !n) ? 0 : 1}'; }
no_client() { [ "$(admin -c "select count(*) from pg_stat_activity where usename='klorn'")" = 0 ]; }

checks() { # everything that can be known without a change
	local bad=0 v
	b() { say "NOT READY: $1"; bad=1; }
	[ "$(admin -c 'select pg_is_in_recovery()' 2>/dev/null)" = f ] || { b "our own Postgres does not answer as primary"; return 1; }
	v=$(far_sql -c 'show server_version_num' 2>/dev/null) || { b "Supabase does not answer"; return 1; }
	[ "${v%????}" -le 17 ] || b "Supabase runs a newer Postgres than ours"
	[ "$(admin -c "select count(*) from pg_stat_replication where application_name='standby' and state='streaming'")" = 1 ] ||
		if [ "$1" = alone ]; then say "no standby follows, on purpose: it joins later"; else b "no standby follows"; fi
	say "Supabase holds $(far_sql -c 'select pg_size_pretty(pg_database_size(current_database()))')"
	# Provider, locale and encoding, and what the search and the dates lean on.
	v="select datlocprovider::text || ' ' || coalesce(datlocale,'-') || ' ' || lower(replace(datcollate,'-','')) || ' ' || lower(replace(datctype,'-','')) || ' ' || pg_encoding_to_char(encoding) || ' ' || current_setting('default_text_search_config') || ' ' || (select string_agg(x, ' ' order by x) from (values ('a'),('B'),('_c'),('ä'),('Z'),('가'),('-b'),('10'),('9')) w(x)) from pg_database where datname=current_database()"
	local f o; f=$(far_sql -c "$v"); o=$(admin -d klorn -c "$v")
	if [ -n "$f" ] && [ "$f" = "$o" ]; then say "sorts and searches alike: $o"; else b "they sort or search differently. Supabase: $f. Ours: $o"; fi
	[ "$(df -Pm "$DIR" | awk 'NR==2{print $4}')" -gt $((4 * $(far_sql -c 'select pg_database_size(current_database())/1048576') + 3000)) ] || b "too little disk"
	return $bad
}
sums() { if [ "$1" = far ]; then far psql -X -q <"$DIR/checksums.sql"; else own psql -h 127.0.0.1 -U klorn -d klorn -X -q <"$DIR/checksums.sql"; fi; }
same() { # compares both sides while nobody writes: also shows a write that came after the dump
	sums far >"$W/move.far" && sums own >"$W/move.own" || { say "the check itself did not run"; return 1; }
	[ "$(wc -l <"$W/move.far")" -gt 50 ] || { say "the check read too little"; return 1; }
	if ! diff "$W/move.far" "$W/move.own" >"$W/move.diff"; then
		say "DIFFERENT: $(grep '^[<>]' "$W/move.diff" | awk '{print $2}' | sort -u | tr '\n' ' ')"; return 1
	fi
	say "SAME on both sides: $(($(wc -l <"$W/move.far") - 8)) tables, $(head -n -8 "$W/move.far" | awk '{s+=$2} END{print s}') rows, every row by checksum; users $(awk '$1=="User"{print $2}' "$W/move.far"), mails $(awk '$1=="EmailMessage"{print $2}' "$W/move.far"), migrations $(awk '$1=="_prisma_migrations"{print $2}' "$W/move.far")"
}
# The whole dump, never the lean one of docs/launch/db-credential-runbook.md: no --exclude here.
DUMP="--schema=public --extension=pg_trgm --no-owner --no-privileges --format=custom"
toc() { grep -v -E '^[0-9]+; [0-9]+ [0-9]+ SCHEMA - public '; }

case "${1:-}" in
check)
	checks "${2:-}"; r=$?; [ -z "$(served)" ] || { say "NOT READY: ours is in service already ($(served))"; r=1; }
	far_sql <"$DIR/open-work.sql" | open_work || say "(right now this is still open; it must be empty when the API has stopped)"
	[ $r = 0 ] && say "READY"; exit $r ;;
lock-test)
	far_sql <"$DIR/lock-test.sql" || stop "Supabase refused; nothing was changed" ;;
try-copy)
	[ -z "$(served)" ] || stop "ours is in service already ($(served)): a copy from Supabase would destroy newer data"
	checks alone || stop "see above"; no_client || stop "an API is connected to our Postgres"
	bad() { say "NO COPY: $1. Supabase was only read, nothing changed there"; exit 1; }
	trap 'rm -f "$DIR/.source-env" "$W"/move.* "$W"/try.*' EXIT
	dev=$(ip route get 1.1.1.1 2>/dev/null | sed -nE 's/.* dev ([^ ]+).*/\1/p'); rx() { cat "/sys/class/net/$dev/statistics/rx_bytes" 2>/dev/null || echo 0; }
	install -m 644 "$DIR/checksums.sql" "$W/try.sql"; r0=$(rx); t0=$SECONDS
	# The session that exports the snapshot stays open until the dump and the sums are done.
	far bash -s -- "$DUMP" <<-'IN' || bad "the dump or the sums at Supabase"
		set -euo pipefail
		mkfifo /tmp/q; psql -X -q -At -v ON_ERROR_STOP=1 </tmp/q >/work/try.snap & p=$!; exec 3>/tmp/q
		echo "set idle_in_transaction_session_timeout=0; begin isolation level repeatable read read only; select pg_export_snapshot();" >&3
		for _ in $(seq 150); do [ -s /work/try.snap ] && break; kill -0 $p; sleep 0.2; done
		snap=$(head -1 /work/try.snap); [ -n "$snap" ]
		# shellcheck disable=SC2086
		pg_dump $1 --snapshot="$snap" --file=/work/move.dump; date +%s >/work/try.dumped
		grep -vE '^(begin|commit)' /work/try.sql >/work/try.sql2
		echo '\i /work/try.sql2' >&3; echo 'commit;' >&3; exec 3>&-; wait $p
		tail -n +2 /work/try.snap >/work/move.far
	IN
	now=$(date +%s); sum1=$((now - $(cat "$W/try.dumped"))); dump=$((SECONDS - t0 - sum1))
	say "DUMPED $(du -m "$W/move.dump" | cut -f1) MB in $dump s, sums at Supabase $sum1 s. This machine received $((($(rx) - r0) / 1048576)) MB meanwhile"
	chown 999:999 "$W/move.dump"; t0=$SECONDS; own_lock off
	admin -c 'drop database if exists klorn with (force)' -c 'create database klorn owner klorn' -c 'revoke connect on database klorn from public' -c 'grant connect on database klorn to klorn' &&
		admin -d klorn -c 'alter schema public owner to klorn' || bad "no empty database here"
	own pg_restore -l /work/move.dump | toc >"$W/move.toc"; chown 999:999 "$W/move.toc"
	own pg_restore -h 127.0.0.1 -U klorn -d klorn --no-owner --no-privileges --exit-on-error -L /work/move.toc /work/move.dump || bad "the restore failed"
	admin -d klorn -c 'vacuum analyze'; rest=$((SECONDS - t0)); say "RESTORED in $rest s"; t0=$SECONDS
	sums own >"$W/move.own" || bad "the check itself did not run"
	[ "$(wc -l <"$W/move.far")" -gt 50 ] || bad "the check read too little"
	diff "$W/move.far" "$W/move.own" >"$W/move.diff" || bad "DIFFERENT: $(grep '^[<>]' "$W/move.diff" | awk '{print $2}' | sort -u | tr '\n' ' ')"
	sum2=$((SECONDS - t0))
	say "SAME as Supabase at the moment of the snapshot: $(($(wc -l <"$W/move.far") - 8)) tables, $(head -n -8 "$W/move.far" | awk '{s+=$2} END{print s}') rows, every row by checksum; sums here $sum2 s"
	say "TRIED: a move would hold the API for about $((dump + sum1 + rest + sum2)) s, plus its stop and its start. Not in service, to-own makes it anew" ;;
to-own)
	[ -z "$(served)" ] || stop "ours is in service already ($(served)): a copy from Supabase would destroy newer data"
	checks "${2:-}" || stop "see above"
	far_sql <"$DIR/open-work.sql" | open_work || stop "the work above is not finished. Start the API again, let it finish, stop it, and come back"
	undo() { far_lock off && say "AS BEFORE: Supabase takes writes again, start the API on it. $1" && exit 1; say "LOOK AT IT NOW: Supabase is still read-only: move.sh unlock-supabase"; exit 2; }
	trap 'undo interrupted' INT TERM HUP
	far_lock on || undo "it could not be made read-only"
	# The pooler may hand out a session from before. Not fatal: "same" below finds any write.
	if [ "$(far_sql -c 'show default_transaction_read_only')" = on ]; then say "LOCKED: new sessions on Supabase can only read"
	else say "LOCK SET, but this session of the pooler does not show it yet: make sure that nothing else can write"; fi
	# shellcheck disable=SC2086
	far pg_dump $DUMP --file=/work/move.dump || undo "the dump failed"
	say "DUMPED $(du -m "$W/move.dump" | cut -f1) MB"; chown 999:999 "$W/move.dump"
	own_lock off
	admin -c 'drop database if exists klorn with (force)' -c 'create database klorn owner klorn' -c 'revoke connect on database klorn from public' -c 'grant connect on database klorn to klorn' &&
		admin -d klorn -c 'alter schema public owner to klorn' || undo "no empty database here"
	own pg_restore -l /work/move.dump | toc >"$W/move.toc"; chown 999:999 "$W/move.toc"
	own pg_restore -h 127.0.0.1 -U klorn -d klorn --no-owner --no-privileges --exit-on-error -L /work/move.toc /work/move.dump || undo "the restore failed"
	admin -d klorn -c 'vacuum analyze'; say "RESTORED"
	same || undo "the copy is not the same"
	[ "${2:-}" = alone ] || [ "$(admin -c "select count(*) from pg_stat_replication where application_name='standby' and state='streaming'")" = 1 ] || undo "the standby is gone"
	admin -c "comment on database klorn is 'in service since $(date -u +%FT%H:%MZ)'" || undo "could not write the mark"
	trap - INT TERM HUP
	say "DONE. Supabase stays read-only and untouched. Next: use-database.sh own on BOTH machines, start the API" ;;
to-supabase)
	[ -n "$(served)" ] || stop "ours was never in service"
	checks alone || say "(going on: only the points above about reading matter now)"
	no_client || stop "an API is still connected to our Postgres"
	own_sql <"$DIR/open-work.sql" | open_work || stop "the work above is not finished. Start the API again, let it finish, stop it, and come back"
	undo() { own_lock off; far_lock on; say "AS BEFORE: our own Postgres takes writes again, start the API on it. $1"; exit 1; }
	trap 'undo interrupted' INT TERM HUP
	own_lock on
	# shellcheck disable=SC2086
	own pg_dump -h 127.0.0.1 -U klorn -d klorn ${DUMP/--extension=pg_trgm/} --file=/work/move.dump || undo "the dump failed"
	{ own pg_restore -l /work/move.dump | toc >"$W/move.toc"; } && chmod 644 "$W/move.dump" "$W/move.toc"
	say "DUMPED $(du -m "$W/move.dump" | cut -f1) MB"
	far_lock off || undo "Supabase could not be unlocked"
	# Everything of ours in "public" goes, the schema itself stays with Supabase's rights on it.
	far_sql <<-'Q' || undo "Supabase could not be emptied"
		set client_min_messages=error; set default_transaction_read_only=off; set session characteristics as transaction read write;
		do $$ declare r record; begin
		  for r in select relname from pg_class c where relnamespace='public'::regnamespace and relkind in ('r','p') loop execute format('drop table public.%I cascade', r.relname); end loop;
		  for r in select p.oid::regprocedure::text f from pg_proc p where pronamespace='public'::regnamespace and not exists (select 1 from pg_depend d where d.objid=p.oid and d.deptype='e') loop execute 'drop function ' || r.f || ' cascade'; end loop;
		  for r in select typname from pg_type t where typnamespace='public'::regnamespace and typtype='e' loop execute format('drop type public.%I cascade', r.typname); end loop;
		end $$;
	Q
	say "EMPTIED Supabase"
	far sh -c 'pg_restore --no-owner --no-privileges -L /work/move.toc -f - /work/move.dump | { echo "set default_transaction_read_only=off; begin read write;"; cat; echo "commit;"; } | psql -X -q -v ON_ERROR_STOP=1 >/dev/null' || undo "the restore into Supabase failed"
	# Supabase gives new tables to its public web roles by itself. Ours must have none.
	far_sql <<-'Q' || undo "the rights on Supabase could not be taken away"
		set client_min_messages=error; set session characteristics as transaction read write;
		do $$ declare r text; begin foreach r in array array['anon','authenticated'] loop
		  if exists (select 1 from pg_roles where rolname=r) then
		    execute format('revoke all on all tables in schema public from %I', r); execute format('revoke all on all sequences in schema public from %I', r); execute format('revoke all on all functions in schema public from %I', r);
		  end if; end loop; end $$;
		-- A new function may be called by everybody, and the web roles are part of that. Not
		-- so ours; those of an extension (pg_trgm) stay open.
		do $$ declare f text; begin for f in select p.oid::regprocedure::text from pg_proc p where pronamespace='public'::regnamespace and not exists (select 1 from pg_depend d where d.objid=p.oid and d.deptype='e') loop
		  execute 'revoke execute on function ' || f || ' from public'; end loop; end $$;
		analyze;
	Q
	[ "$(far_sql -c "select count(*) from information_schema.role_table_grants where table_schema='public' and grantee in ('anon','authenticated')")" = 0 ] || undo "public web roles can still reach tables on Supabase"
	[ "$(far_sql -c "select count(*) from pg_proc p, pg_roles r where r.rolname in ('anon','authenticated') and pronamespace='public'::regnamespace and not exists (select 1 from pg_depend d where d.objid=p.oid and d.deptype='e') and has_function_privilege(r.oid, p.oid, 'execute')")" = 0 ] || undo "public web roles can still call our functions on Supabase"
	say "RESTORED"; same || undo "the copy is not the same"
	admin -c "comment on database klorn is null"
	say "DONE. Ours stays read-only and untouched. Next: use-database.sh back on BOTH machines, start the API" ;;
last-check) # between to-own and the first start of an API on ours; changes nothing
	n() { say "NOT YET: $1"; exit 1; }
	[[ $(served) == in\ service* ]] || n "ours has no mark, to-own did not say DONE"
	[ "$(admin -c 'select pg_is_in_recovery()')" = f ] || n "ours is no primary"
	[ "$(own_sql <<<'show default_transaction_read_only')" = off ] || n "ours takes no writes"
	no_client || n "an API is connected to ours already"
	[ "$(far_sql -c 'show default_transaction_read_only')" = on ] || n "Supabase still takes writes"
	own_sql <"$DIR/open-work.sql" | open_work || n "the work above is not finished"
	if [ "${2:-}" = alone ]; then say "no standby, on purpose"
	else [ "$(admin -c "select count(*) from pg_stat_replication where application_name='standby' and state='streaming'")" = 1 ] || n "no standby follows"; fi
	say "READY TO START: ours is the one primary and takes writes, Supabase only reads, no open work" ;;
unlock-supabase) far_lock off && say "Supabase takes writes again. What our own Postgres got since the move is NOT in it" ;;
*) stop "usage: move.sh check | lock-test | try-copy | to-own | last-check | to-supabase | unlock-supabase" ;;
esac
