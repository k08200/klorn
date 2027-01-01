#!/usr/bin/env bash
# The whole life of our own Postgres in one go, with made-up data only
# (docs/deploy/own-database.md): a stand-in for Supabase, two "machines" on this one,
# the move, a write after it, the death of the primary, and the way back with that write.
# Needs docker, root, and packages/api with its dependencies. Touches no real server.
#
#   sudo -E deploy/oracle/database/rehearse.sh [number of mails]
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd); API=$(cd "$HERE/../../../packages/api" && pwd)
T=$(mktemp -d); A=10.77.0.1 B=10.77.0.2 SB="postgresql://owner_sb:made-up@127.0.0.1:55439/app?sslmode=disable"
export NO_PORT_UNIT=1 DB_ENV_EXTRA=$'LOG_DRIVER=json-file\nDB_OOM_SCORE=0'
on() { local m=$1; shift; KLORN_DB_DIR=$T/$m KLORN_DB_NAME=rehearse-$m API_ENV_FILE=$T/api-$m/api.env API_PROJECT=rehearse-api "$@"; }
BUCKET=''
cleanup() {
	[ -z "$BUCKET" ] || kill "$BUCKET" 2>/dev/null || true
	docker rm -fv rehearse-api rehearse-a rehearse-b rehearse-b-log rehearse-supabase >/dev/null 2>&1 || true
	docker volume rm rehearse-a_data rehearse-b_data >/dev/null 2>&1 || true
	docker network rm rehearse-a_default rehearse-b_default >/dev/null 2>&1 || true
	ip addr del $A/32 dev lo 2>/dev/null || true; ip addr del $B/32 dev lo 2>/dev/null || true; rm -rf "$T"
}
trap cleanup EXIT
step() { echo; echo "== $* ($SECONDS s)"; }
must_fail() { if "$@" >"$T/out" 2>&1; then echo "THIS SHOULD HAVE BEEN REFUSED: $*"; exit 1; fi; echo "refused, as it should: $(tail -1 "$T/out")"; }
is() { [ "$1" = "$2" ] || { echo "WRONG: $3: $1, not $2"; exit 1; }; echo "ok: $3"; }
sb() { docker exec -i -e PGPASSWORD=made-up rehearse-supabase psql -h 127.0.0.1 -U owner_sb -d app -X -qAt -v ON_ERROR_STOP=1 "$@"; }
own() { docker exec -i -u postgres "rehearse-$1" psql -d klorn -X -qAt -v ON_ERROR_STOP=1 "${@:2}"; }
IMG=$(sed -nE 's/^ *image: \$\{DB_IMAGE:-(.*)\}$/\1/p' "$HERE/compose.yml"); [[ $IMG == *@sha256:* ]]
ip addr add $A/32 dev lo; ip addr add $B/32 dev lo

step "a stand-in for Supabase, our migrations, made-up data"
docker run -d --name rehearse-supabase -p 127.0.0.1:55439:5432 -e POSTGRES_PASSWORD=made-up -e POSTGRES_DB=app -e POSTGRES_INITDB_ARGS="--locale-provider=icu --icu-locale=en-US --locale=en_US.UTF-8" "$IMG" >/dev/null
for _ in $(seq 60); do docker exec rehearse-supabase pg_isready -q -h 127.0.0.1 && break; sleep 1; done
docker exec -i rehearse-supabase psql -U postgres -d app -q <<'Q'
create role anon; create role authenticated; create role service_role bypassrls;
create role owner_sb login bypassrls createrole password 'made-up';
alter database app owner to owner_sb; grant all on schema public to owner_sb; grant usage on schema public to anon, authenticated, service_role;
grant set on parameter session_replication_role to owner_sb;
alter default privileges for role owner_sb in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges for role owner_sb in schema public grant all on functions to anon, authenticated, service_role;
Q
(cd "$API" && DATABASE_URL=$SB npx prisma migrate deploy | tail -1)
sb -v mails="${1:-2000}" <"$HERE/rehearsal-data.sql"
# A migration name may stand twice, after one that was started again.
sb -c 'insert into "_prisma_migrations" select gen_random_uuid()::text, checksum, finished_at, migration_name, logs, now(), started_at, applied_steps_count from "_prisma_migrations" order by migration_name limit 1'

# Supabase has things of its own beside ours. A comparison must not count them.
sb <<'Q'
create schema auth; create type auth.level as enum ('one','two'); create schema storage; create table storage.objects(id int);
create function storage.touch() returns trigger language plpgsql as 'begin return new; end';
create trigger touch before update on storage.objects for each row execute function storage.touch();
alter table storage.objects enable row level security; create policy own on storage.objects using (true); create sequence storage.counter;
Q

callable() { sb -c "select count(*) from pg_proc p, pg_roles r where r.rolname in ('anon','authenticated') and pronamespace='public'::regnamespace and not exists (select 1 from pg_depend d where d.objid=p.oid and d.deptype='e') and has_function_privilege(r.oid, p.oid, 'execute')"; }
is "$(callable)" 0 "the web roles may call none of our functions, as on the real one"
LOOKS="select md5(string_agg(subject, '|' order by subject, id)) || count(*) from \"EmailMessage\"; select count(*), min(id), max(id) from \"EmailMessage\" where subject ilike '%a%'; select count(*) from \"EmailMessage\" where to_tsvector(coalesce(subject,'')) @@ websearch_to_tsquery('the meetings'); select string_agg(name, '|' order by name, id) from \"User\" where name not like 'busy %'"
sb -c "update \"User\" u set name=v.n from (values (2,'Ärger'),(3,'_x'),(4,'Zoe'),(5,'가나'),(6,'-dash'),(7,'adam'),(8,'10'),(9,'9')) v(i,n) where u.id='user-'||v.i"

step "primary on b, standby on a"
on b "$HERE/setup.sh" primary $B $A
# No machine logs in to the other. What crosses is sealed, and is kept here to look at.
KA=$(on a "$HERE/setup.sh" key) KB=$(on b "$HERE/setup.sh" key)
on b "$HERE/setup.sh" pack "$KA" >"$T/crossed"; on a "$HERE/setup.sh" standby $A $B <"$T/crossed"
for m in a b; do mkdir -p "$T/api-$m"; (umask 077; printf 'FIRST=1\n# a remark\nDATABASE_URL=\x27%s\x27\nLAST="x = $y"' "$SB" >"$T/api-$m/api.env"); cp -p "$T/api-$m/api.env" "$T/before-$m"; done
on a "$HERE/setup.sh" pack-source "$KB" >>"$T/crossed"; on a "$HERE/setup.sh" pack-source "$KB" | on b "$HERE/setup.sh" source
must_fail on b "$HERE/setup.sh" source <"$T/crossed"
is "$(cat "$T/b/source-url")" "$SB" "b knows where Supabase is"
is "$(grep -c -e made-up -f <(cat "$T"/b/*-password) "$T/crossed")" 0 "nothing readable crossed"
own b -c 'show server_version'; on b "$HERE/setup.sh" status; on a "$HERE/setup.sh" status

step "a database that sorts otherwise is refused"
docker exec -i rehearse-supabase psql -U postgres -q -c "create database other owner owner_sb template template0 locale_provider libc locale 'en_US.UTF-8'"
cp -p "$T/b/source-url" "$T/url"; sed -i 's#/app#/other#' "$T/b/source-url"
must_fail on b "$HERE/move.sh" check; grep "they sort or search differently" "$T/out"; cp -p "$T/url" "$T/b/source-url"
on b "$HERE/move.sh" check | grep "sorts and searches alike: i en-US"

step "a copy that fails leaves no password behind"
cp "$T/b/checksums.sql" "$T/sums"; echo 'select 1/0;' >>"$T/b/checksums.sql"
must_fail on b "$T/b/move.sh" try-copy; cp "$T/sums" "$T/b/checksums.sql"
is "$(find "$T/b" -name '.source-env' | wc -l) $(find "$T/b/work" -type f | wc -l)" "0 0" "neither the address nor data is left behind"

step "a whole copy while people go on working"
(while [ ! -e "$T/enough" ]; do sb -c "update \"User\" set name='busy '||clock_timestamp() where id='user-1'" >/dev/null; sleep 0.1; done) & BUSY=$!
on b "$HERE/move.sh" try-copy; touch "$T/enough"; wait $BUSY
is "$(find "$T/b" -name '.source-env' | wc -l)" 0 "the address with the password is gone"
is "$(sb -c 'create table y(); drop table y' && echo yes)" yes "Supabase takes writes as before"
is "$(own b -c "select count(*) from \"User\" where name like 'busy %'")" 1 "the copy holds a moment in the middle of the work"
is "$(find "$T/b/work" -type f | wc -l)" 0 "nothing readable is left behind"
sleep 1; is "$(own a -c 'select count(*) from "User"')" "$(sb -c 'select count(*) from "User"')" "the standby has it too"
on b "$HERE/setup.sh" status

step "without the standby: a try goes, the move needs the word"
docker stop rehearse-a >/dev/null; for _ in $(seq 30); do [ "$(own b -c 'select count(*) from pg_stat_replication')" = 0 ] && break; sleep 1; done
must_fail on b "$HERE/move.sh" check; grep "no standby follows" "$T/out"
on b "$HERE/move.sh" check alone | grep "on purpose"
on b "$HERE/move.sh" try-copy | tee "$T/out"; grep -q "COPIED AHEAD" "$T/out"
must_fail on b "$HERE/move.sh" last-check alone
on a "$HERE/setup.sh" url | grep "for $B"
docker stop rehearse-b >/dev/null; must_fail on a "$HERE/setup.sh" url; docker start rehearse-b >/dev/null; for _ in $(seq 60); do own b -c 'select 1' >/dev/null 2>&1 && break; sleep 1; done
docker start rehearse-a >/dev/null; for _ in $(seq 60); do [ "$(own b -c "select count(*) from pg_stat_replication where state='streaming'")" = 1 ] && break; sleep 1; done

step "the move is refused while a mail is held"
sb -c "insert into \"HeldSend\"(id,\"userId\",kind,\"sendAt\",\"updatedAt\") values('h1','user-1','reply',now(),now())"
must_fail on b "$HERE/move.sh" to-own
sb -c "delete from \"HeldSend\""

step "the move: only what changed since the copy made ahead is fetched"
sb -c "update \"User\" set name='changed since' where id='user-2'; insert into \"User\"(id,email,\"updatedAt\") values('since','since@example.test',now()); delete from \"AttentionFacts\" where ctid in (select ctid from \"AttentionFacts\" limit 5)"
on b "$HERE/move.sh" check
on b "$HERE/move.sh" lock-test
sb -c 'create table still_writable(); drop table still_writable'
on b "$HERE/move.sh" to-own | tee "$T/out"; grep -q "FETCHED" "$T/out"
is "$(own b -c "select string_agg(name,',') from \"User\" where id='user-2'") $(own b -c "select count(*) from \"User\" where id='since'")" "changed since 1" "changed and new rows are there"
is "$(sb -c 'create table x()' 2>&1 | grep -c read-only)" 1 "Supabase takes no more writes"
on b "$HERE/move.sh" last-check; must_fail on b "$HERE/move.sh" check alone
must_fail on b "$HERE/move.sh" to-own
must_fail on b "$HERE/move.sh" try-copy
is "$(own b -c "$LOOKS")" "$(sb -c "$LOOKS")" "order and search give the same on both"; own b -c "$LOOKS" | tail -2
docker run -d --name rehearse-api --label com.docker.compose.project=rehearse-api --label com.docker.compose.service=api "$IMG" sleep 600 >/dev/null
must_fail on a "$HERE/use-database.sh" own
docker rm -fv rehearse-api >/dev/null
for m in a b; do on $m "$HERE/use-database.sh" own | tee -a "$T/said"; on $m "$HERE/use-database.sh" status | tee -a "$T/said"; done
is "$(on a "$HERE/use-database.sh" status)" "$(on b "$HERE/use-database.sh" status)" "both sides use the same database"
is "$(diff "$T/before-a" "$T/api-a/api.env" | grep -c '^[<>]')" 2 "one line changed, nothing else"
is "$(stat -c %a "$T/api-a/api.env" "$T"/a/api-env/* | sort -u)" 600 "the file and its copies are for root only"
is "$(grep -c -e made-up -e postgresql -f <(cat "$T"/b/*-password) "$T/said")" 0 "no value was shown"
on a "$HERE/use-database.sh" own
on a "$HERE/use-database.sh" back; is "$(cmp "$T/before-a" "$T/api-a/api.env" && echo same)" same "and back, byte for byte"
on a "$HERE/use-database.sh" own
is "$(stat -c %a "$T/b/database-url")" 600 "the address is readable for root only"
url() { sed "s/^/DATABASE_URL=/" "$T/$1/database-url" >"$T/env"; docker run --rm --env-file "$T/env" "$IMG" sh -c 'u=$(echo "$DATABASE_URL" | sed "s/connection_limit=[0-9]*&//"); psql "$u" -X -qAt -c "$1"' - "$2"; }
is "$(url b 'select ssl::text from pg_stat_ssl where pid=pg_backend_pid()')" true "a container of this machine connects, over TLS"
(cd "$API" && DATABASE_URL=$(cat "$T/b/database-url") npx prisma migrate status | grep -i "up to date")
url b "update \"User\" set name='written after the move' where id='user-1'"

step "the nightly copy: restored, compared, encrypted, handed in through a link that only adds"
cat >"$T/bucket.py" <<'P'
import http.server, os, sys, hashlib, base64
class H(http.server.BaseHTTPRequestHandler):
    def do_PUT(self):
        f = os.path.join(sys.argv[1], os.path.basename(self.path)); d = self.rfile.read(int(self.headers["Content-Length"]))
        ok = not os.path.exists(f) and base64.b64encode(hashlib.md5(d).digest()).decode() == self.headers["Content-MD5"]
        if ok: open(f, "wb").write(d)
        self.send_response(200 if ok else 412); self.send_header("Content-Length", "0"); self.end_headers()
    def log_message(self, *a): pass
http.server.HTTPServer(("127.0.0.1", 55440), H).serve_forever()
P
mkdir "$T/bucket"; python3 "$T/bucket.py" "$T/bucket" & BUCKET=$!
age-keygen -o "$T/key" 2>/dev/null
(umask 077; printf 'AGE_RECIPIENT=%s\nUPLOAD_URL=http://127.0.0.1:55440/o/\nLINK_EXPIRES=2099-01-01\n' "$(age-keygen -y "$T/key")" >"$T/b/copy.env")
# Proven with a limit so short that the dump always takes longer.
docker exec -u postgres rehearse-b psql -qc "alter database klorn set idle_in_transaction_session_timeout='200ms'"
on b "$HERE/copy-out.sh"; on b "$HERE/copy-out.sh" check
docker exec -u postgres rehearse-b psql -qc "alter database klorn reset idle_in_transaction_session_timeout"
is "$(head -c 21 "$T"/bucket/*.age)" "age-encryption.org/v1" "only the encrypted file left the machine"
is "$(find "$T/b/work" -type f | wc -l)" 0 "nothing readable is left behind"
on a "$HERE/copy-out.sh"

step "a new password for the API"
old=$(sha256sum <"$T/b/app-password"); on b "$HERE/setup.sh" new-password --api-is-off
on b "$HERE/setup.sh" pack "$KA" | on a "$HERE/setup.sh" take
for m in a b; do on $m "$HERE/use-database.sh" own; done
is "$([ "$old" = "$(sha256sum <"$T/b/app-password")" ] && echo old || echo new)" new "it is another one"
is "$(url a 'select 1')" 1 "a connects with it"

step "the primary dies, a person promotes the standby"
must_fail on a "$HERE/setup.sh" promote --old-is-off
sleep 1; docker kill rehearse-b >/dev/null
s=$SECONDS; on a "$HERE/setup.sh" promote --old-is-off; echo "took $((SECONDS - s)) s"
on a "$HERE/use-database.sh" own
is "$(url a "select name from \"User\" where id='user-1'")" "written after the move" "the last write is there"

step "the old primary comes back: it does not start beside the new one"
docker start rehearse-b >/dev/null; sleep 8
docker logs --tail 1 rehearse-b
is "$(docker exec rehearse-b pg_isready -q -h 127.0.0.1 && echo up || echo down)" down "no second primary"
on b "$HERE/setup.sh" standby $B $A --replace-old-data
own a -c "update \"User\" set name='written on a' where id='user-1'"; sleep 1
is "$(own b -c "select name from \"User\" where id='user-1'")" "written on a" "the old machine now follows"

step "the log copy instead of the standby: a dies, b makes a database of it"
docker rm -fv rehearse-b >/dev/null; on b "$HERE/log-copy.sh" start
is "$(own a -c "select string_agg(slot_name, ',') from pg_replication_slots")" log_copy "the old standby is not waited for"
for _ in 1 2 3; do on b "$HERE/log-copy.sh" base | tail -1; sleep 1; done; on b "$HERE/log-copy.sh" status
is "$(find "$T/b/log/base" -mindepth 1 -maxdepth 1 | wc -l)" 2 "two whole copies stay"
must_fail on b "$HERE/log-copy.sh" serve; must_fail on b "$HERE/log-copy.sh" serve --old-is-off --replace-old-data
own a -c "update \"User\" set name='only in the log' where id='user-1'; create index only_in_the_log on \"User\"(name); drop index only_in_the_log"; sleep 1; docker kill rehearse-a >/dev/null
must_fail on b "$HERE/log-copy.sh" serve --old-is-off
s=$SECONDS; on b "$HERE/log-copy.sh" serve --old-is-off --replace-old-data; echo "took $((SECONDS - s)) s"
is "$(own b -c "select name from \"User\" where id='user-1'")" "only in the log" "the last write is there"
is "$(own b -c 'select pg_is_in_recovery()') $(own b -c 'show restore_command')" "f " "a primary like any other"

step "the way back to Supabase, with everything written since"
on b "$HERE/setup.sh" url
on b "$HERE/move.sh" to-supabase
on a "$HERE/use-database.sh" back; is "$(cmp "$T/before-a" "$T/api-a/api.env" && echo same)" same "back means Supabase, also after a promotion"
is "$(sb -c "select name from \"User\" where id='user-1'")" "only in the log" "the write after the move came along"
is "$(sb -c "select count(*) from pg_class c, aclexplode(relacl) a where relnamespace='public'::regnamespace and a.grantee in (select oid from pg_roles where rolname in ('anon','authenticated'))")" 0 "no public role reaches a table"
is "$(callable)" 0 "and none may call our functions"
is "$(sb -c "select has_function_privilege('anon', 'similarity(text,text)', 'execute')")" t "those of pg_trgm stay open"
is "$(own b -c "select name from \"User\" where id='user-1'")" "only in the log" "our own data is still there too"
(cd "$API" && DATABASE_URL=$SB npx prisma migrate status | grep -i "up to date")

step "an older copy: what must not run twice is closed before an API starts"
sb <<'Q'
insert into "HeldSend"(id,"userId",kind,"sendAt","updatedAt") values('h1','user-1','reply',now(),now()),('h2','user-1','reply',now(),now());
update "HeldSend" set status='SENDING' where id='h2';
insert into "Reminder"(id,"userId",title,"remindAt") values('old','user-1','x',now()-interval '3 days'),('since','user-1','x',now()-interval '1 hour'),('later','user-1','x',now()+interval '1 day');
insert into "AutomationConfig"(id,"userId","attentionMode","updatedAt") values('c1','user-3','AUTO',now()) on conflict do nothing;
Q
sb -v copy_time="$(date -u -d '1 day ago' '+%F %RZ')" <"$HERE/before-start.sql"
is "$(sb -c 'select string_agg(distinct status::text||coalesce("errorCode",$$$$),$$ $$) from "HeldSend"')" "FAILEDOUTCOME_UNKNOWN" "held mails do not leave"
is "$(sb -c 'select string_agg(id||status, $$ $$ order by id) from "Reminder" where id in ($$old$$,$$since$$,$$later$$)')" "laterPENDING oldPENDING sinceSENT" "reminders since the copy count as sent"
is "$(sb -c 'select "attentionMode" from "AutomationConfig" where id=$$c1$$')" BASIC "replies without a person are off"
sb <"$HERE/after-sync.sql"
is "$(sb -c 'select "attentionMode" from "AutomationConfig" where id=$$c1$$')" AUTO "and on again after the sync"
echo; echo "ALL GOOD after $SECONDS s"
