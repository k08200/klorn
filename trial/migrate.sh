. "$(dirname "$0")/lib.sh"; N=20261224140000_brief_language; git fetch -q origin pull/2126/head; mkdir -p /tmp/m; git show FETCH_HEAD:packages/api/prisma/migrations/$N/migration.sql > /tmp/m/migration.sql; echo "from #2126 at $(git rev-parse FETCH_HEAD)"; sha256sum /tmp/m/migration.sql; chmod -R a+rX /tmp/m
docker network create t >/dev/null; docker run -d --name pg --network t -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=base $PG >/dev/null; sleep 6
q(){ docker exec -i pg psql -U postgres -d $1 -At -v ON_ERROR_STOP=1 -c "$2"; }
MNT="-v /tmp/m:/app/packages/api/prisma/migrations/$N:ro"
run(){ envfile $2 > /tmp/$1.env; docker rm -f $1 >/dev/null 2>&1; docker run -d --name $1 --network t --env-file /tmp/$1.env ${3:-} $IMG >/dev/null; }
pr(){ envfile $1 > /tmp/pr.env; docker run --rm --network t --env-file /tmp/pr.env $2 -w /app/packages/api $IMG npx prisma "${@:3}" 2>&1; }
cols(){ q $1 "select count(*) from information_schema.columns where column_name='language' and table_name in ('ThreadBrief','ContactDossier')"; }
rec(){ q $1 "select coalesce(finished_at::text,'unfinished')||' rolled_back='||(rolled_back_at is not null) from _prisma_migrations where migration_name='$N' order by started_at" | tr '\n' ';'; }
run old base; t "old version on an empty database" healthy old 150; docker stop -t 30 old >/dev/null
q base "set session_replication_role=replica; insert into \"ThreadBrief\"(id,\"userId\",\"threadId\",\"whyNow\",\"analyzedMessageCount\",\"updatedAt\") select 'b'||i,'u'||i%50,'t'||i,'made up '||i,1,now() from generate_series(1,20000) i; insert into \"ContactDossier\"(id,\"userId\",\"senderEmail\",summary,\"analyzedEmailCount\",\"updatedAt\") select 'c'||i,'u'||i%50,'p'||i||'.example.invalid','made up '||i,1,now() from generate_series(1,20000) i"
sum(){ q $1 "select md5(string_agg(id||\"whyNow\",',' order by id)) from \"ThreadBrief\""; q $1 "select md5(string_agg(id||summary,',' order by id)) from \"ContactDossier\""; }; S0=$(sum base); echo "rows: $(q base 'select (select count(*) from "ThreadBrief")||chr(32)||(select count(*) from "ContactDossier")')"
for d in good fail loop; do q postgres "create database $d template base" >/dev/null; done
echo "=== GOOD RUN"; s=$(date +%s%N); pr good "$MNT" migrate deploy | tail -4; echo "whole command $(( ($(date +%s%N)-s)/1000000 )) ms"; q good "select 'migration itself: '||(finished_at-started_at) from _prisma_migrations where migration_name='$N'"
t "both columns there" [ "$(cols good)" = 2 ]; t "rows unchanged" [ "$(sum good)" = "$S0" ]; t "language empty everywhere" [ "$(q good 'select (select count(language) from "ThreadBrief")+(select count(language) from "ContactDossier")')" = 0 ]
run old good; t "way back: OLD version starts on the migrated database" healthy old 150; docker logs old 2>&1 | grep -iE "migrat" | head -5
t "old version reads and writes both tables" docker exec -w /app/packages/api old node -e "const{PrismaClient}=require('@prisma/client');const p=new PrismaClient();(async()=>{await p.threadBrief.update({where:{id:'b1'},data:{whyNow:'x'},select:{id:true,whyNow:true}});await p.contactDossier.update({where:{id:'c1'},data:{summary:'x'}});await p.threadBrief.findMany({take:5});await p.\$disconnect()})().catch(e=>{console.error(e.message);process.exit(1)})"; docker stop -t 30 old >/dev/null
lock(){ docker exec -d pg psql -U postgres -d $1 -c "begin; lock table \"ContactDossier\" in access share mode; select pg_sleep($2)"; sleep 1; }
echo "=== FAILED RUN: a long transaction holds the second table"; lock fail 25; s=$SECONDS; pr fail "$MNT" migrate deploy | tail -12; echo "failed after $((SECONDS-s)) s"; echo "record: $(rec fail)"
t "neither column was added" [ "$(cols fail)" = 0 ]; t "rows unchanged" [ "$(sum fail)" = "$S0" ]
s=$SECONDS; run old fail; if healthy old 200; then echo "NOTE old version starts even with the failed record ($((SECONDS-s)) s)"; else echo "NOTE old version does NOT start with the failed record (gave up after $((SECONDS-s)) s)"; docker logs old 2>&1 | grep -E "P30|start.sh|failed" | tail -6; fi; echo "record: $(rec fail)"
docker stop -t 30 old >/dev/null 2>&1; pr fail "" migrate resolve --rolled-back $N | tail -3; echo "record: $(rec fail)"
s=$SECONDS; run old fail; t "return path: old version healthy after resolve" healthy old 150; echo "in $((SECONDS-s)) s"; docker stop -t 30 old >/dev/null
pr fail "$MNT" migrate deploy | tail -3; t "second try applies it" [ "$(cols fail)" = 2 ]; t "rows unchanged after the second try" [ "$(sum fail)" = "$S0" ]; echo "record: $(rec fail)"
echo "=== THE REAL START SCRIPT with a short lock (12 s)"; lock loop 12; s=$SECONDS; run new loop "$MNT"; if healthy new 200; then echo "NOTE new version healthy after $((SECONDS-s)) s"; else echo "NOTE new version gave up after $((SECONDS-s)) s"; fi; docker logs new 2>&1 | grep -E "P30|start.sh|lock timeout" | sort | uniq -c | head -12; echo "columns $(cols loop), record: $(rec loop)"
exit $bad
