. "$(dirname "$0")/lib.sh"; HERE=$PWD; NEWC=8579117a; NEWC=$(git rev-parse $NEWC); M=20261224140000_brief_language; REPO=ghcr.io/k08200/klorn-api
git fetch -q origin pull/2126/head; mkdir -p /tmp/b/m; git show FETCH_HEAD:packages/api/prisma/migrations/$M/migration.sql > /tmp/b/m/migration.sql; chmod -R a+rX /tmp/b
docker pull -q $IMG; docker pull -q $REPO:prod-$NEWC
# good = newest main + the migration of 2126; broken = the same, but the server exits
printf 'FROM %s\nCOPY m /app/packages/api/prisma/migrations/%s\n' $REPO:prod-$NEWC $M > /tmp/b/Dockerfile; docker build -q -t t:good /tmp/b
printf 'FROM t:good\nRUN echo "process.exit(3)" > /app/packages/api/dist/index.js\n' > /tmp/b/D2; docker build -q -f /tmp/b/D2 -t t:broken /tmp/b
# "docker pull" is a stand-in: takes the image chosen in /tmp/pull, or fails, or hangs
REAL=$(command -v docker); mv $REAL $REAL.real; cat > $REAL <<X
#!/bin/bash
if [ "\$1" = pull ]; then case \$(cat /tmp/pull) in fail) sleep 1; exit 1;; hang) sleep 90; exit 1;; *) exec $REAL.real tag t:\$(cat /tmp/pull) $REPO:prod-$NEWC;; esac; fi
exec $REAL.real "\$@"
X
chmod +x $REAL; echo good > /tmp/pull
mkdir -p /opt/klorn /root/next; cp deploy/oracle/Caddyfile /opt/klorn/; git show $OLD:deploy/oracle/compose.yml > /root/next/compose.old.yml; cp deploy/oracle/compose.yml deploy/oracle/klorn-{journald,rsyslog}.conf deploy/oracle/klorn-logs.{service,timer} /root/next/
h(){ sha256sum $1 | cut -d' ' -f1; }; HL=$(h /root/next/compose.old.yml); HN=$(h /root/next/compose.yml); cp trial/next2.sh trial/manual-back-vm.sh /root/next/
cd /opt/klorn; envfile klorn | sed 's/^DATABASE_URL=\(.*\)/DATABASE_URL="\1"/' > api.env
docker network create klorn_default --label com.docker.compose.network=default --label com.docker.compose.project=klorn >/dev/null
docker run -d --name pg --network klorn_default -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=klorn $PG >/dev/null; sleep 6
q(){ docker exec -i pg psql -U postgres -d $1 -At -c "$2"; }
cols(){ q klorn "select count(*) from information_schema.columns where column_name='language' and table_name in ('ThreadBrief','ContactDossier')"; }
reset(){ docker rm -f klorn-api-1 >/dev/null 2>&1; q postgres "select pg_terminate_backend(pid) from pg_stat_activity where datname in ('klorn','base') and pid<>pg_backend_pid()" >/dev/null; [ -n "$(q postgres "select 1 from pg_database where datname='base'")" ] && { q postgres "drop database klorn" >/dev/null; q postgres "create database klorn template base" >/dev/null; }
 cp /root/next/compose.old.yml compose.yml; printf 'API_IMAGE_TAG=prod-%s\nAUTO_UPDATE=off\nAPI_DOMAINS=http://localhost\n' $OLD > .env; docker compose up -d >/dev/null 2>&1; healthy klorn-api-1 150 || no "reset"; started=$(docker inspect -f '{{.State.StartedAt}}' klorn-api-1); }
go(){ systemd-run --wait --collect --unit=klorn-next -q /root/next/next2.sh "$@"; local r=$?; sed 's/^/   /' /root/next.status; return $r; }
tag(){ grep -q "^API_IMAGE_TAG=prod-$1$" .env; }; drv(){ docker inspect -f '{{.HostConfig.LogConfig.Type}}' klorn-api-1; }; same(){ [ "$(docker inspect -f '{{.State.StartedAt}}' klorn-api-1)" = "$started" ]; }
lock(){ docker exec -d pg psql -U postgres -d klorn -c "begin; lock table \"ContactDossier\" in access share mode; select pg_sleep($1)"; }
reset; docker stop -t 30 klorn-api-1 >/dev/null; q postgres "create database base template klorn" >/dev/null; reset
echo "=== refusals: nothing may be stopped"
go $NEWC $NEWC $HL $HN; go $NEWC ${NEWC:0:39}0 $HL $HN; echo x >> compose.yml; go $NEWC $OLD $HL $HN; cp /root/next/compose.old.yml compose.yml; go $NEWC $OLD $HL $HL; go $NEWC $OLD $HL $HN yes; sed -i s/off/on/ .env; go $NEWC $OLD $HL $HN; sed -i 's/=on$/=off/' .env
t "refusals leave the API running" same; t "refusals change no file" [ "$(h compose.yml)" = $HL ]
echo "=== good run"; go $NEWC $OLD $HL $HN; t "good run ends well" [ $? = 0 ]; t "new tag" tag $NEWC; t "journald" [ "$(drv)" = journald ]; t "both columns" [ "$(cols)" = 2 ]; t "timer on" systemctl is-active -q klorn-logs.timer; t "log copy is in the cleaned folder" [ -n "$(ls /root/klorn-logs)" ]
echo "=== way back by hand after a good run"; /root/next/manual-back-vm.sh $OLD $HL; t "by hand: old version healthy" [ $? = 0 ]; t "old tag, old log driver" [ "$(drv)" = json-file ]
echo "=== pull fails"; reset; echo fail > /tmp/pull; go $NEWC $OLD $HL $HN; t "old version back" healthy klorn-api-1 5; t "old tag" tag $OLD; t "old driver" [ "$(drv)" = json-file ]
echo "=== new version crashes after its migration"; reset; echo broken > /tmp/pull; go $NEWC $OLD $HL $HN; t "old version back on the migrated database" healthy klorn-api-1 5; t "old tag" tag $OLD; t "columns stay" [ "$(cols)" = 2 ]
echo "=== migration fails, OK given"; reset; echo good > /tmp/pull; lock 60; go $NEWC $OLD $HL $HN rollback-ok; t "old version back after --rolled-back" healthy klorn-api-1 5; t "old tag" tag $OLD; t "no column left behind" [ "$(cols)" = 0 ]
echo "=== migration fails, no OK"; reset; lock 60; go $NEWC $OLD $HL $HN; t "record not touched without the OK" [ "$(q klorn "select count(*) from _prisma_migrations where migration_name='$M' and rolled_back_at is null and finished_at is null")" = 1 ]; t "says so" grep -q "founder's OK" /root/next.status
echo "=== script killed in the middle of the pull"; reset; echo hang > /tmp/pull; systemd-run --unit=klorn-next --collect -q /root/next/next2.sh $NEWC $OLD $HL $HN; for i in $(seq 40); do grep -q STOPPED /root/next.status && break; sleep 1; done; /root/next/manual-back-vm.sh $OLD $HL; t "by hand after a kill: old version healthy" [ $? = 0 ]
exit $bad
