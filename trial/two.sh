# Two sides with their own folders, settings and compose projects on one throw-away machine. Everything is made up.
. "$(dirname "$0")/lib.sh"; HERE=$PWD; T=$HERE/trial; REPO=ghcr.io/k08200/klorn-api; BIP=10.77.0.2; W=/opt/klorn/sides.sh; K=CHAT_TURN_CACHE_ENABLED
A=${NEWA:-7b52ea54acc03bc7dffefad71295a111258d799b}; B=$(printf b%.0s {1..40}); C=$(printf c%.0s {1..40}); D=$(printf d%.0s {1..40}); E=$(printf e%.0s {1..40}); F=$(printf f%.0s {1..40}); Z=TRIAL_BREAK_ENABLED
{ docker pull -q $REPO:prod-$A 2>/dev/null || { echo "   not published yet, built here: ${A:0:9}"; git archive $A | docker build -q -f Dockerfile.api --build-arg GIT_COMMIT_SHA=$A -t $REPO:prod-$A - >/dev/null; }; } && docker pull -q $PG && docker pull -q caddy:2.10-alpine && docker pull -q node:22-alpine || exit 1
as(){ mkdir -p /tmp/i$1; printf 'FROM %s\nENV GIT_COMMIT_SHA=%s\n%s\n' $REPO:prod-$A $2 "${3:-}" > /tmp/i$1/Dockerfile; docker build -q -t $REPO:prod-$2 /tmp/i$1 >/dev/null; }
mkdir -p /tmp/iC /tmp/iD/m; echo 'process.exit(3)' > /tmp/iC/x.js; printf "SET LOCAL lock_timeout = '5s';\nALTER TABLE \"User\" ADD COLUMN \"trialColumn\" INTEGER;\n" > /tmp/iD/m/migration.sql; BADM=20991231000000_trial_column
as B $B && as C $C 'COPY x.js /app/packages/api/dist/index.js' && as D $D "USER root
COPY m /app/packages/api/prisma/migrations/$BADM
RUN sed -i 's/^model User {/model User {\n  trialColumn Int?/' /app/packages/api/prisma/schema.prisma
USER $(docker inspect -f '{{.Config.User}}' $REPO:prod-$A | sed 's/^$/root/')" || { echo "FAIL build"; exit 1; }
mkdir -p /tmp/iF/m; echo 'SELECT pg_sleep(45);' > /tmp/iF/m/migration.sql; SLOWM=20991231000001_trial_slow; USR=$(docker inspect -f '{{.Config.User}}' $REPO:prod-$A)
as E $E "USER root
RUN sed -i \"1i if (process.env.$Z === 'true') process.exit(3);\" /app/packages/api/dist/index.js
USER ${USR:-root}" && as F $F "COPY --from=$REPO:prod-$D /app/packages/api/prisma/migrations/$BADM /app/packages/api/prisma/migrations/$BADM
COPY --from=$REPO:prod-$D /app/packages/api/prisma/schema.prisma /app/packages/api/prisma/schema.prisma
COPY m /app/packages/api/prisma/migrations/$SLOWM" || { echo "FAIL build 2"; exit 1; }
q(){ docker exec -i pg psql -U postgres -d klorn -At -c "$1"; }
ip addr add $BIP/32 dev lo
for p in klorn klornb; do docker network create ${p}_default --label com.docker.compose.network=default --label com.docker.compose.project=$p >/dev/null; done
docker run -d --name pg --network klorn_default -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=klorn $PG >/dev/null; docker run -d --name ai --network klorn_default -v $T/ai.mjs:/ai.mjs:ro node:22-alpine node /ai.mjs >/dev/null; docker network connect klornb_default pg; docker network connect klornb_default ai; sleep 6
for d in /opt/klorn /opt/klorn-b; do mkdir -p $d; cp deploy/oracle/{Caddyfile,compose.yml,compose.two.yml,front.sh,switch.sh,sides.sh,mend.sh,round.sh,roles.py} $d/; sed -i 's/"443:443/"127.0.0.1:443:443/' $d/compose.yml; chmod 755 $d/*.sh; done
cd /opt/klorn; umask 077
{ envfile klorn | sed 's#/klorn$#/klorn?pgbouncer=false\&connection_limit=10#'; printf 'RATE_LIMIT_ALLOW_IPS=172.16.0.0/12,10.200.0.0/24\nUNIFIED_HOME=true\nSHELL_V3=true\nOPENAI_COMPAT_BASE_URL=http://ai:8080/v1\nOPENAI_COMPAT_MODEL=trial\nPLAYGROUND_NO_KEY_DEMO_ENABLED=true\n%s=true\n' $K; } > api.env; chmod 600 api.env  # GitHub's /opt gives new files wider rights than the umask says
printf 'API_IMAGE_TAG=prod-%s\nAUTO_UPDATE=off\nAPI_DOMAINS=http://localhost, https://localhost, https://klorn.internal\n' $A > .env; docker compose up -d >/dev/null 2>&1; healthy klorn-api-1 180 || { no "a starts without a role"; docker logs klorn-api-1 2>&1 | tail -5; exit 1; }
for i in $(seq 60); do curl -s -m 3 -o /dev/null http://localhost/api/health && break; sleep 0.5; done; echo "   port 80 answers after $i looks; Caddy started $(docker inspect -f '{{.State.StartedAt}} restarts {{.RestartCount}}' klorn-caddy-1), now $(date -u +%T)"; [ $i = 60 ] && docker logs klorn-caddy-1 2>&1 | tail -5
node $T/users.mjs || { no "test users"; exit 1; }; U0=$(node -p "JSON.parse(require('fs').readFileSync('/tmp/tokens.json'))[0].id")
echo "API_WARM_UP_USER_ID=$U0" >> api.env; sed -i '/^ROLLOUT_COHORT_USER_IDS=/d' api.env

echo "=== 1. the settings: a gets its role, b is a copy"
python3 -I roles.py check api.env .env; python3 -I roles.py first api.env .env; t "a: live, 5 connections, both files" [ "$(python3 -I roles.py check api.env .env | cut -d'|' -f1-3)" = "connections 5 | role live | compose files 2 " ]
cp -p api.env /opt/klorn-b/api.env; printf 'API_IMAGE_TAG=prod-%s\nAUTO_UPDATE=off\nAPI_DOMAINS=http://localhost\nCOMPOSE_PROJECT_NAME=klornb\n' $A > /opt/klorn-b/.env; (cd /opt/klorn-b && python3 -I roles.py b api.env .env); t "b: standby" grep -qx API_START_ROLE=standby /opt/klorn-b/api.env
docker compose up -d >/dev/null 2>&1; t "a starts as live" healthy klorn-api-1 180; python3 -I roles.py after api.env .env; t "a's file says standby now" grep -qx API_START_ROLE=standby api.env; t "file still for root only" [ "$(stat -c %a api.env)" = 600 ]
(cd /opt/klorn-b && docker compose up -d --no-deps api >/dev/null 2>&1); t "b starts" healthy klornb-api-1 180
printf 'A_BOX=klorn-api-1\nA_AT=api:3001\nA_RUN=\nB_BOX=klornb-api-1\nB_AT=%s:3001\nB_DIR=/opt/klorn-b\nB_RUN="env LANG=C"\n' $BIP > sides; umask 022
$W show $K DATABASE_URL | tee /tmp/s | sed 's/^/   /'; t "one live, one waits" [ "$(grep -c 'role=live' /tmp/s) $(grep -c 'role=standby' /tmp/s)" = "1 1" ]; t "a secret is not shown" bash -c '! grep -q postgres /tmp/s && grep -q "DATABASE_URL=set, not a plain word" /tmp/s'
case "${PART:-}" in reload | file | fifty) ;; *) false ;; esac && . "$T/h2.sh"
cat > /usr/local/bin/docker <<'X'
#!/bin/bash
[ "$1" = exec ] && [ -s /tmp/hx ] && [[ " $* " == *" $(cat /tmp/hx) "* ]] && exit 1
exec /usr/bin/docker "$@"
X
chmod 755 /usr/local/bin/docker; hash -r
start(){ N=$((${N:-0}+1)); O=/tmp/load$N; S=/tmp/stop$N; node $T/load.mjs $O $S 6 & L=$!; sleep 4; }; fin(){ sleep 3; touch $S; wait $L; node $T/sum.mjs $O; }
run(){ local s=$SECONDS; "$@" > /tmp/o 2>&1; R=$?; sed 's/^/   /' /tmp/o; echo "   exit $R after $((SECONDS-s)) s"; }
is(){ # side commit value
 local x; x=$($W show $K | grep "^$1: "); [[ $x == "$1: ${2:0:9} role=live $K=$3" ]]; }

echo "=== 1b. the front as a word in a file"; served(){ curl -s -m 5 http://localhost/api/health | grep -q "$1"; }; put(){ printf "$1" > front/to; }
mv sides sides.x; run ./front.sh way file; t "refused while the sides are not named" [ $R = 1 ]; mv sides.x sides; t "the Caddyfile is as it was" grep -qE "reverse_proxy api:3001" Caddyfile
run ./front.sh way file; t "the way is the file" [ "$R $(cat front/to)" = "0 api" ]; t "the users are served" served $A; run ./front.sh way file; t "a second time does nothing" grep -q ALREADY /tmp/o
stat -c '   %a %U %n' front front/to; getfacl -p /opt 2>/dev/null | grep default | sed 's/^/   /'; t "root's only" [ "$(stat -c '%a %U' front front/to | tr '\n' ' ')" = "700 root 600 root " ]; t "Caddy cannot write it" bash -c '! docker exec klorn-caddy-1 sh -c "echo x > /etc/caddy/front/to" 2>/dev/null'; t "nothing is left beside it" [ "$(ls front)" = to ]
run ./front.sh 10.9.9.9:3001 $A; t "an unknown side is refused" [ "$R $(cat front/to)" = "1 api" ]; run ./front.sh $BIP:3001 $B; t "the wrong version is refused" [ "$R $(cat front/to)" = "1 api" ]
for x in '' nowhere 'api ' 'api:30' 'x\ny'; do put "$x"; run ./mend.sh; t "put right: '$x'" [ "$R $(cat front/to)" = "0 api" ]; t "and said" grep -q "PUT RIGHT" /tmp/o; t "users again" served $A; done
rm -f front/to; run ./mend.sh; t "put right: no file" [ "$R $(cat front/to)" = "0 api" ]; run ./mend.sh; t "a right word is left alone and nothing is said of it" bash -c '! grep -q "PUT RIGHT" /tmp/o'
put nowhere; mv sides.sh sides.away; printf '#!/bin/bash\necho "a: x role=standby"; echo "b: x role=standby"\n' > sides.sh; chmod 755 sides.sh; run ./mend.sh; t "nobody live: nothing is guessed" [ "$R $(cat front/to)" = "2 nowhere" ]; mv sides.away sides.sh
put api; docker compose -f compose.yml up -d --no-deps --force-recreate caddy >/dev/null 2>&1; sleep 3; run ./mend.sh; t "Caddy made without the folder: mend does not say OK" [ $R = 2 ]; t "it says what to do" grep -q compose.two.yml /tmp/o; run ./front.sh check $BIP:3001 $A; t "and a switch is refused before anything moves" [ $R = 1 ]; docker compose up -d --no-deps caddy >/dev/null 2>&1; sleep 3; for k in 1 2 3; do a0=$(date +%s%3N); docker compose up -d --no-deps --force-recreate caddy >/dev/null 2>&1 & up=$!; went=; back=; while :; do if curl -s -m 1 -o /dev/null http://localhost/api/health; then [ -n "$went" ] && { back=$(date +%s%3N); break; }; else [ -n "$went" ] || went=$(date +%s%3N); fi; [ $(( $(date +%s%3N) - a0 )) -gt 60000 ] && break; sleep 0.05; done; wait $up; echo "   Caddy made anew: users got nothing for $(( ${back:-0} - ${went:-0} )) ms"; t "it is back" [ -n "$back" ]; sleep 2; done
run ./mend.sh; t "with the folder all is well" [ $R = 0 ]; t "users are served" served $A
mkdir -p /tmp/shim; printf '#!/bin/bash\nif [[ "$*" == *"cat /etc/caddy/front/to" ]]; then n=$(cat /tmp/shim/n); echo $((n+1)) > /tmp/shim/n; [ $n = 0 ] || exit 1; fi\nexec /usr/bin/docker "$@"\n' > /tmp/shim/docker; chmod 755 /tmp/shim/docker; echo 0 > /tmp/shim/n; run env PATH=/tmp/shim:$PATH ./front.sh $BIP:3001 $A; t "Caddy cannot be asked after the move: exit 3, not 1" [ $R = 3 ]; t "it does not say that the users stay" bash -c '! grep -q "users stay" /tmp/o'; t "the old word stands again" [ "$(cat front/to)" = api ]
put nowhere; (flock 9; sleep 8) 9>sides.lock & sleep 1; run ./mend.sh; t "another order runs: left alone" [ "$(cat front/to)" = nowhere ]; wait $!; run ./front.sh way reload; t "no way back with a wrong word" [ $R = 1 ]; run ./mend.sh; t "put right after it" [ "$R $(cat front/to)" = "0 api" ]
run ./front.sh way reload; t "the way back: reload" [ $R = 0 ]; t "the Caddyfile names a" grep -qE 'reverse_proxy api:3001' Caddyfile; t "users are served" served $A; run ./front.sh way file; t "and the file again" [ $R = 0 ]
[[ "${PART:-}" == peak* ]] && . "$T/peak.sh"
[ "${PART:-}" = round ] && . "$T/round.sh"
[ "${PART:-}" = calm ] && . "$T/calm.sh"
echo "=== 2. an update, with users"; start; run $W to $B; t "exit 0" [ $R = 0 ]; t "b is live with the new version" is b $B true; fin; t "no request failed for good" [ $? = 0 ]
echo "=== 3. a switch on both sides, with users"; start; run $W set $K=false; t "exit 0" [ $R = 0 ]; $W show $K > /tmp/s; t "both containers have it" [ "$(grep -c "$K=false" /tmp/s)" = 2 ]; t "one live, one waits" [ "$(grep -c 'role=live' /tmp/s) $(grep -c 'role=standby' /tmp/s)" = "1 1" ]; t "same version on both" [ "$(grep -c bbbbbbbbb /tmp/s)" = 2 ]; fin; t "no request failed for good" [ $? = 0 ]
echo "=== 4. the way back to the version before, with users"; start; run $W to $A; t "exit 0" [ $R = 0 ]; t "b is live with the old version and the switch stays off" is b $A false; fin; t "no request failed for good" [ $? = 0 ]
echo "=== 5. refusals"; for x in "to abc" "set $K=5" "set API_START_ROLE=live" "set $K" "nonsense"; do run $W $x; t "refused: $x" [ $R = 1 ]; done; t "nothing has changed" is b $A false
side(){ $W show | sed -n 's/^\([ab]\): .*role=live.*/\1/p'; }; box(){ [ $1 = a ] && echo klorn-api-1 || echo klornb-api-1; }; dirof(){ [ $1 = a ] && echo /opt/klorn || echo /opt/klorn-b; }; idof(){ docker inspect -f '{{.Id}} {{.State.StartedAt}}' $(box $1); }; opp(){ [ $1 = a ] && echo b || echo a; }
copies(){ find /opt/klorn /opt/klorn-b -name 'api.env.*' | wc -l; }
echo "=== 6. the other side cannot be reached"; t "no copy of the settings is left" [ "$(copies)" = 0 ]; run $W set $K=true; t "on, on both" [ $R = 0 ]; [ $(side) = a ] || run $W to $A; t "a is live and has it" is a $A true; cp sides /tmp/sides; I=$(idof a); sed -i 's/^B_RUN=.*/B_RUN=false/' sides
run $W set $K=cohort; t "not a brake: refused" [ $R = 1 ]; run $W set $K=cohort here; t "also with here" [ $R = 1 ]; run $W set $K=false; t "a brake without here: refused" [ $R = 1 ]; t "it says how" grep -q "set $K=false here" /tmp/o; t "a was not touched" [ "$(idof a) $(grep -c "^$K=true" api.env)" = "$I 1" ]
run $W set $K=false here; t "a brake with here: exit 3, only on one" [ $R = 3 ]; t "a is live again and has it" is a $A false; curl -s -m 5 http://localhost/api/health | grep -q $A; t "users are served" [ $? = 0 ]
cat /tmp/sides > sides; t "b still has the old one, and show says so" bash -c "$W show $K | grep -q '^b: .*$K=true'"; run $W set $K=false; t "repeated: both" [ $R = 0 ]; t "no copy is left" [ "$(copies)" = 0 ]
echo "=== 6b. the waiting side does not start, whatever the word"; L1=$(side); WD=$(dirof $(opp $L1)); docker stop -t 150 $(box $(opp $L1)) >/dev/null; I=$(idof $L1); sed -i "s/^API_START_ROLE=.*/API_START_ROLE=none/" $WD/api.env; run $W set $K=true; t "turning on: refused" [ $R = 1 ]; t "the live one is untouched" [ "$(idof $L1)" = "$I" ]; t "both files as before" [ "$(cat /opt/klorn/api.env /opt/klorn-b/api.env | grep -c "^$K=false")" = 2 ]; sed -i "s/^API_START_ROLE=.*/API_START_ROLE=standby/" $WD/api.env
start; run $W set $K=true; t "then it goes, also when the other one was stopped" [ $R = 0 ]; fin; t "no request failed for good" [ $? = 0 ]
echo "=== 6c. a word that breaks the start"; run $W to $E; t "that version runs" [ $R = 0 ]; run $W to $E; L1=$(side); I=$(idof $L1); start; run $W set $Z=true; t "exit 1" [ $R = 1 ]; t "the live one is untouched" [ "$(idof $L1)" = "$I" ]; t "the word is in no file" [ "$(cat /opt/klorn/api.env /opt/klorn-b/api.env | grep -c "^$Z=")" = 0 ]; t "the other one waits again" [ "$($W show | grep -c role=standby)" = 1 ]; t "no copy is left" [ "$(copies)" = 0 ]; fin; t "no request failed for good" [ $? = 0 ]
echo "=== 6d. the live side does not answer the question who it is"; L1=$(side); I=$(idof $L1); start; box $L1 > /tmp/hx; run $W to $A; t "refused" [ $R = 1 ]; t "it says that the users are served" grep -q "but the users are served" /tmp/o; t "nothing was halted" [ "$(idof $L1)" = "$I" ]; run $W set $K=false; t "a switch: refused too" [ $R = 1 ]; : > /tmp/hx; t "it is still live" [ "$(side)" = $L1 ]
box $L1 > /tmp/hx; (sleep 5; : > /tmp/hx) & run $W to $A; t "a short hiccup is waited for" [ $R = 0 ]; fin; t "no request failed for good" [ $? = 0 ]
L1=$(side); I=$(idof $L1); cp sides /tmp/sides; sed -i 's/^B_RUN=.*/B_RUN=false/' sides; [ $L1 = b ] || { cat /tmp/sides > sides; run $W to $A; L1=$(side); I=$(idof $L1); sed -i 's/^B_RUN=.*/B_RUN=false/' sides; }; run $W to $A; t "the line to the live side is gone: refused" [ $R = 1 ]; t "it says unreached" grep -q "b: unreached" /tmp/o; cat /tmp/sides > sides; t "nothing was halted there either" [ "$L1 $(idof b)" = "b $I" ]
echo "=== 7. a version that does not start, with users"; start; X=$($W show | grep role=live); run $W to $C; t "exit 1" [ $R = 1 ]; t "the live one is untouched" [ "$($W show | grep role=live)" = "$X" ]; t "the broken one is stopped" [ "$($W show | grep -c 'role=down')" = 1 ]; fin; t "no request failed for good" [ $? = 0 ]
echo "=== 8. a migration fails, with users"; docker exec -d pg psql -U postgres -d klorn -c "set application_name='locker'; begin; lock table \"User\" in share mode; select pg_sleep(1200)"; sleep 2; curl -s -m 5 http://localhost/api/health >/dev/null
run $W to $D; t "exit 2" [ $R = 2 ]; t "it names the migration" grep -q "A MIGRATION: FAILED $BADM" /tmp/o; q "select count(pg_terminate_backend(pid)) from pg_stat_activity where application_name='locker'" >/dev/null; X=$(side)
[ $X = a ] && { LD=/opt/klorn; WD=/opt/klorn-b; } || { LD=/opt/klorn-b; WD=/opt/klorn; }
KLORN_DIR=$LD $LD/mend.sh > /tmp/o; r=$?; sed 's/^/   /' /tmp/o; t "seen from the live side" [ "$r $(cat /tmp/o)" = "1 FAILED $BADM" ]; KLORN_DIR=$WD $WD/mend.sh > /tmp/o; t "seen from the waiting side" [ "$(cat /tmp/o)" = "FAILED $BADM" ]
run env KLORN_DIR=$LD $LD/mend.sh back 20990101000000_other; t "another name is refused" [ $R = 1 ]; run env KLORN_DIR=$LD $LD/mend.sh back $BADM; t "taken away from the LIVE side, whose version does not know the migration" [ "$R $(tail -1 /tmp/o)" = "0 none" ]
start; run $W to $D; t "the second try goes through" [ $R = 0 ]; t "the column is there" [ "$(q "select count(*) from information_schema.columns where column_name='trialColumn'")" = 1 ]; fin; t "no request failed for good" [ $? = 0 ]
q "update _prisma_migrations set finished_at=null where migration_name='$BADM'" >/dev/null; run env KLORN_DIR=$WD $WD/mend.sh back $BADM; t "and from the other side" [ $R = 0 ]; q "update _prisma_migrations set finished_at=now(), rolled_back_at=null where migration_name='$BADM'" >/dev/null
echo "=== 8b. a migration that is still at work"; L1=$(side); ($W to $F > /tmp/of 2>&1; echo $? > /tmp/rf) & BG=$!; for i in $(seq 90); do [ "$(q "select count(*) from _prisma_migrations where migration_name='$SLOWM' and finished_at is null")" = 1 ] && break; sleep 1; done
run /opt/klorn/mend.sh; t "by hand during a switch: refused, exit 2" [ $R = 2 ]; t "it says why" grep -q "a switch or another order runs" /tmp/o; run env MEND_INSIDE=yes KLORN_DIR=/opt/klorn /opt/klorn/mend.sh; t "look: at work, not failed" [ $R = 2 ]; t "it says so" grep -q "at work right now" /tmp/o; run env KLORN_DIR=/opt/klorn-b /opt/klorn-b/mend.sh back $SLOWM; t "taking the mark away is refused" [ $R = 2 ]; t "the mark is still there" [ "$(q "select count(*) from _prisma_migrations where migration_name='$SLOWM' and rolled_back_at is null")" = 1 ]
wait $BG; sed 's/^/   /' /tmp/of; t "the update went through" [ "$(cat /tmp/rf)" = 0 ]; t "nothing is open" bash -c '/opt/klorn/mend.sh | grep -qx none'
echo "=== 9. nobody is live any more"; X=$(side); [ $X = a ] && docker kill klorn-api-1 >/dev/null || docker kill klornb-api-1 >/dev/null; $W show | sed 's/^/   /'; run $W to $A; t "exit 0" [ $R = 0 ]; t "one is live" [ "$($W show | grep -c role=live)" = 1 ]; curl -s -m 5 http://localhost/api/health | grep -q $A; t "users are served by the old version" [ $? = 0 ]
[ $bad = 0 ] || for c in klorn-api-1 klornb-api-1; do echo "   --- $c"; docker logs $c 2>&1 | grep -iE 'handover|migrat|error|warm' | tail -12 | cut -c1-220 | sed 's/^/   /'; done
echo "=== 10. the way back, one whole switch with the reload, with users"; run ./front.sh way reload; t "the way is reload" [ $R = 0 ]; X=$(side); Y=$([ $X = a ] && echo b || echo a); start; run $W to $B; t "exit 0" [ $R = 0 ]; t "$Y is live" [ "$(side)" = $Y ]; t "users get it" served $B; fin; t "no request failed for good" [ $? = 0 ]
echo "=== 11. a backup of the database runs"
# A real pg_dump whose reader is slow: it keeps its locks until it has written all.
dumpfor(){ docker exec -d pg sh -c "pg_dump -U postgres --schema=public klorn | (sleep $1; cat > /dev/null)"; for i in $(seq 20); do [ "$(q "select count(*) from pg_stat_activity where application_name='pg_dump'")" = 1 ] && return 0; sleep 0.3; done; return 1; }
dumps(){ q "select count(*) from pg_stat_activity where application_name='pg_dump'"; }; tabs="select max(n) || ' of ' || (select count(*) from pg_class c join pg_namespace s on s.oid=c.relnamespace where s.nspname='public' and c.relkind='r') from (select count(distinct relation) n from pg_locks where mode='AccessShareLock' group by pid) x"
SW=/opt/klorn/switch.sh; X=$(side); Y=$(opp $X)
run $SW no-dump $X; t "no backup: goes on at once" [ $R = 0 ]
start; echo "   tables in one hand under load: $(for i in 1 2 3 4 5 6 7 8; do q "$tabs"; sleep 0.4; done | sort -n | tail -1)"; run $SW no-dump $X; t "users at work are not taken for a backup" [ $R = 0 ]; fin
dumpfor 45; t "a real pg_dump runs" [ "$(dumps)" = 1 ]; echo "   tables in one hand: $(q "$tabs")"; I=$(idof $X); J=$(idof $Y)
run env DUMP_WAIT=8 $W to $A; t "not ending: refused" [ $R = 1 ]; t "one plain line" [ "$(grep -c 'NOTHING DONE: a backup still runs' /tmp/o)" = 1 ]; t "neither side was touched" [ "$(idof $X) $(idof $Y)" = "$I $J" ]; t "$X is still live" [ "$(side)" = $X ]
run env DUMP_WAIT=8 $W set $K=true; t "a setting waits too" [ $R = 1 ]; t "still untouched" [ "$(idof $X) $(idof $Y)" = "$I $J" ]
start; run $W to $A; t "ending within the wait: goes through" [ $R = 0 ]; t "it said that it waits" grep -q "WAITING: a backup" /tmp/o; t "no backup runs now" [ "$(dumps)" = 0 ]; t "$Y is live" [ "$(side)" = $Y ]; fin; t "no request failed for good" [ $? = 0 ]
dumpfor 90; run $W set $K=false; t "a brake does not wait" [ $R = 0 ]; t "the backup still runs" [ "$(dumps)" = 1 ]; q "select count(pg_terminate_backend(pid)) from pg_stat_activity where application_name='pg_dump'" >/dev/null
printf '#!/bin/bash\n[[ "$*" == *"/app/packages/api"* ]] && exit 1\nexec /usr/bin/docker "$@"\n' > /tmp/shim/docker; X=$(side); I=$(idof $X); run env PATH=/tmp/shim:$PATH $SW no-dump $X; t "no answer: refused" [ $R = 1 ]; t "it says so" grep -q "does not say whether" /tmp/o
docker pause pg >/dev/null; run timeout 120 $SW no-dump $X; docker unpause pg >/dev/null; t "the database is silent: refused" [ $R = 1 ]; t "it says so as well" grep -q "does not say whether" /tmp/o; healthy $([ $X = a ] && echo klorn || echo klornb)-api-1 60; t "the side was not touched" [ "$(idof $X)" = "$I" ]
(flock 9; sleep 6) 9>/opt/klorn/switch.lock & sleep 1; run /opt/klorn/mend.sh; t "mend by hand beside a switch: refused" [ $R = 2 ]; run env MEND_INSIDE=yes /opt/klorn/mend.sh; t "called from inside: goes on" [ "$R $(tail -1 /tmp/o)" = "0 none" ]; wait $!; run /opt/klorn/mend.sh; t "and by hand afterwards" [ "$R $(tail -1 /tmp/o)" = "0 none" ]
echo "=== BROKEN AND SENT AGAIN, in all: $(cat /tmp/load* | grep -c '"resent"') of $(cat /tmp/load* | grep -c '"path"') requests"
echo "=== END bad=$bad"; exit $bad
