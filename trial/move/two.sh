#!/bin/bash
# The move with the real tools: this runner is b (ssh, systemd, the primary), a container with its own
# Docker is a. In between two nets: "line" (10.77.0.0/24, ssh and our database) and "net" (Supabase,
# Google). Everything is made up. CASES picks the cases of this job.
set -uo pipefail
V=5b3767553d017e35990703f48a6deb68b829cc79; HERE=$PWD; T=$HERE/trial/move; I=ghcr.io/k08200/klorn-api:prod-$V
S="postgresql://owner_sb:made-up@10.88.0.5:5432/app?sslmode=disable"; bad=0
ok() { echo "PASS $*"; }; no() { echo "FAIL $*"; bad=1; }; is() { [ "$1" = "$2" ] && ok "$3" || no "$3: \"$1\", not \"$2\""; }
step() { echo; echo "=== $* ($SECONDS s)"; }
a() { docker exec -i vm-a "$@"; }; sh_a() { docker exec -i vm-a bash -s; }
sb() { docker exec -i -e PGPASSWORD=made-up supabase psql -h 127.0.0.1 -U owner_sb -d app -X -qAt -v ON_ERROR_STOP=1 "$@"; }
own() { docker exec -i -u postgres klorn-db psql -d klorn -X -qAt -v ON_ERROR_STOP=1 "$@"; }

step "images and nets"
setfacl -b -k /opt; umask 022 # GitHub's /opt gives new files wider rights than the umask says
PG=$(sed -nE 's/^ *image: \$\{DB_IMAGE:-(.*)\}$/\1/p' "$DBT/compose.yml")
docker pull -q $I & docker pull -q "$PG" & docker pull -q caddy:2.10-alpine & docker pull -q node:22-alpine & docker pull -q docker:28-dind & wait
W=$(mktemp -d); cp "$T/break.js" "$W/"; U=$(docker inspect -f '{{.Config.User}}' $I)
printf 'FROM %s\nUSER root\nCOPY break.js /tmp/b.js\nRUN cat /tmp/b.js packages/api/dist/index.js >/tmp/i.js && cp /tmp/i.js packages/api/dist/index.js && chmod a+r packages/api/dist/index.js\nUSER %s\n' $I "$U" >"$W/Dockerfile"
docker build -q -t $I "$W" >/dev/null || { no "the image with the faults"; exit 1; }
docker network create --subnet 10.77.0.0/24 --gateway 10.77.0.2 -o com.docker.network.bridge.name=line0 line >/dev/null
docker network create --subnet 10.88.0.0/24 net >/dev/null; iptables -I DOCKER-USER -j ACCEPT
mkdir -p "$W/g"; (cd "$W/g" && openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=trial -addext "subjectAltName=DNS:gmail.googleapis.com,DNS:oauth2.googleapis.com,DNS:www.googleapis.com" -keyout key.pem -out cert.pem 2>/dev/null; chmod a+r ./*)
docker run -d --name google --network net --ip 10.88.0.9 -v "$W/g:/g:ro" -v "$T/google.mjs:/google.mjs:ro" node:22-alpine node /google.mjs >/dev/null
docker run -d --name supabase --network net --ip 10.88.0.5 -e POSTGRES_PASSWORD=made-up -e POSTGRES_DB=app -e POSTGRES_INITDB_ARGS="--locale-provider=icu --icu-locale=en-US --locale=en_US.UTF-8" "$PG" >/dev/null
docker run -d --name vm-a --privileged --network line --ip 10.77.0.1 -e DOCKER_TLS_CERTDIR= -v "$W/g:/g:ro" docker:28-dind >/dev/null; docker network connect net vm-a
a apk add -q --no-progress bash python3 openssh-client age openssl coreutils util-linux sudo grep sed gawk curl findutils iproute2 diffutils || { no "tools on a"; exit 1; }
for _ in $(seq 60); do a docker info >/dev/null 2>&1 && break; sleep 1; done
docker save $I "$PG" caddy:2.10-alpine | a docker load -q; for _ in $(seq 60); do docker exec supabase pg_isready -q -h 127.0.0.1 && break; sleep 1; done
docker exec -i supabase psql -U postgres -d app -q <<'Q'
create role anon; create role authenticated; create role owner_sb login bypassrls createrole password 'made-up';
alter database app owner to owner_sb; grant all on schema public to owner_sb; grant set on parameter session_replication_role to owner_sb;
Q

docker run --rm --network net -e DATABASE_URL="$S" --entrypoint sh $I -c 'cd packages/api && npx prisma migrate deploy --schema prisma/schema.prisma' 2>&1 | tail -2
[ "$(sb -c 'select count(*) from "_prisma_migrations" where finished_at is not null')" -gt 200 ] && ok "the tables are there" || { no "no tables"; exit 1; }
sb -v mails=1500 <"$DBT/rehearsal-data.sql" >/dev/null && ok "made-up mails"

step "a logs in to b"
systemctl start ssh; useradd -m -s /bin/bash line; echo 'line ALL=(ALL) NOPASSWD: ALL' >/etc/sudoers.d/line; install -d -m 700 -o line /home/line/.ssh
a sh -c 'mkdir -p -m 700 /root/.ssh; ssh-keygen -q -t ed25519 -N "" -f /root/.ssh/k; cat /root/.ssh/k.pub' >/home/line/.ssh/authorized_keys; chown line /home/line/.ssh/authorized_keys; chmod 600 /home/line/.ssh/authorized_keys
sh_a <<'X'
printf 'Host klorn-b\n HostName 10.77.0.2\n User line\n IdentityFile /root/.ssh/k\n StrictHostKeyChecking accept-new\n' >/root/.ssh/config; chmod 600 /root/.ssh/config
X
is "$(a ssh -o BatchMode=yes klorn-b sudo id -u 2>/dev/null)" 0 "a is root on b"

step "our database: primary on b, a standby on a that is switched off again"
export NO_PORT_UNIT=1 DB_ENV_EXTRA=$'DB_OOM_SCORE=0'
a mkdir -p /root/db-tools /opt/klorn; tar -C "$DBT" -c . | a tar -C /root/db-tools -x
"$DBT/setup.sh" primary 10.77.0.2 10.77.0.1 | tail -1
da() { docker exec -i -e NO_PORT_UNIT=1 -e DB_ENV_EXTRA=$'LOG_DRIVER=json-file\nDB_OOM_SCORE=0' vm-a /root/db-tools/setup.sh "$@"; }
KA=$(da key) KB=$("$DBT/setup.sh" key); "$DBT/setup.sh" pack "$KA" | da standby 10.77.0.1 10.77.0.2 | tail -1; a docker stop -t 60 klorn-db >/dev/null

step "a's API on Supabase, through Caddy"
mkdir -p "$W/k"; cp deploy/oracle/{Caddyfile,compose.yml,compose.two.yml,front.sh,switch.sh,sides.sh,mend.sh,round.sh,roles.py} trial/moveday.sh "$W/k/"; chmod 755 "$W"/k/*.sh
cat >"$W/k/trial.yml" <<'X'
services:
  api:
    extra_hosts: ["gmail.googleapis.com:10.88.0.9", "oauth2.googleapis.com:10.88.0.9", "www.googleapis.com:10.88.0.9"]
    environment: { NODE_EXTRA_CA_CERTS: /g/cert.pem }
    volumes: ["/g:/g:ro", "./trial:/trial:ro"]
    logging: !override { driver: json-file }
  caddy:
    logging: !override { driver: json-file }
X
cat >"$W/k/api.env" <<X
DATABASE_URL=$S
JWT_SECRET=$(openssl rand -hex 32)
TOKEN_ENCRYPTION_KEY=$(openssl rand -base64 32)
GOOGLE_CLIENT_ID=boot-test.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=boot-test
GOOGLE_REDIRECT_URI=https://api.boot-test.invalid/api/auth/google/callback
WEB_URL=https://app.boot-test.invalid
CORS_ORIGINS=https://app.boot-test.invalid
JUDGE_V3_POLICY_VERSION=v3.5
RATE_LIMIT_ALLOW_IPS=172.16.0.0/12,10.0.0.0/8
MAIL_V3=on
FREE_OWN_SEND_ENABLED=true
API_START_ROLE=standby
X
printf 'API_IMAGE_TAG=prod-%s\nAUTO_UPDATE=off\nAPI_DOMAINS=http://localhost\nCOMPOSE_FILE=compose.yml:compose.two.yml:trial.yml\n' $V >"$W/k/.env"
printf 'A_BOX=klorn-api-1\nA_AT=api:3001\nA_RUN=\nB_BOX=klorn-api-1\nB_AT=10.77.0.2:3001\nB_RUN="ssh -o BatchMode=yes klorn-b sudo"\nB_DIR=/opt/klorn\n' >"$W/k/sides"
mkdir -p "$W/k/trial" "$W/k/front"; : >"$W/k/trial/break"; printf api >"$W/k/front/to"; sed -i 's#reverse_proxy api:3001#reverse_proxy {file./etc/caddy/front/to}:3001#' "$W/k/Caddyfile"
tar -C "$W/k" --owner=0 --group=0 -c . | a tar -C /opt/klorn -x; a chmod 600 /opt/klorn/api.env /opt/klorn/sides
mkdir -p /opt/klorn; cp "$W/k/api.env" /opt/klorn/api.env; chmod 600 /opt/klorn/api.env
docker create --name klorn-api-1 --label com.docker.compose.project=klorn --label com.docker.compose.service=api $I >/dev/null
# As on the real a: it can unlock Supabase too.
da pack-source "$KA" | da source; da pack-source "$KB" | "$DBT/setup.sh" source
sh_a <<'X'
cd /opt/klorn; docker compose up -d >/dev/null 2>&1; for _ in $(seq 180); do curl -s -m 3 http://localhost/api/health | grep -q '"ok"' && break; sleep 1; done
for _ in $(seq 24); do docker exec klorn-api-1 node -e "fetch('http://127.0.0.1:3002/take-over',{method:'POST'}).then(r=>process.exit(r.status===200?0:1)).catch(()=>process.exit(1))" && break; sleep 5; done
./switch.sh status
X
J=$(a curl -s -m 20 -H 'content-type: application/json' -d "{\"email\":\"t0@example.com\",\"password\":\"trial-only-$RANDOM$RANDOM\",\"name\":\"t\"}" http://localhost/api/auth/register)
TOK=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["token"])' "$J") UID0=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["user"]["id"])' "$J") || { no "a user: $J"; a docker logs --tail 20 klorn-api-1; exit 1; }
enc() { a docker exec klorn-api-1 node -e "import('/app/packages/api/dist/crypto-tokens.js').then(m=>{console.log('ENC '+m.encryptToken('$1'));process.exit(0)})" | sed -n 's/^ENC //p'; }
sb -c "insert into \"UserToken\"(id,\"userId\",provider,\"accessToken\",\"refreshToken\",\"expiresAt\",\"updatedAt\") values('k1','$UID0','google','$(enc at)','$(enc rt)',now()+interval '9 days',now())"

send() { a curl -s -m "${2:-20}" -o /tmp/send -w '%{http_code}' -H "authorization: Bearer $TOK" -H 'content-type: application/json' -d "{\"to\":\"friend@example.org\",\"subject\":\"$1\",\"body\":\"x\"}" http://localhost/api/email/send; }
count() { curl -s http://10.88.0.9:8081/count | grep -cx "$1"; }
once() { for _ in $(seq 60); do [ "$(count "$1")" != 0 ] && break; sleep 2; done; sleep 12; is "$(count "$1")" 1 "\"$1\" left exactly once"; [ "$(count "$1")" = 1 ] || why; }
why() { echo "   Google has: $(curl -s http://10.88.0.9:8081/count | tr '\n' ',')"; echo "   Supabase:"; sb -c 'select status,"errorCode",payload->>$$subject$$,"sendAt","completedAt" from "HeldSend"'; echo "   ours:"; own -c 'select status,"errorCode",payload->>$$subject$$,"sendAt","completedAt" from "HeldSend"' 2>/dev/null
	a docker logs klorn-api-1 2>&1 | grep -iE "send|gmail|google|certificate|ECONN" | grep -v '"req"' | cut -c1-300 | tail -15; }
plan() { # subject seconds: a row as the send route writes it
	sb -c "insert into \"HeldSend\"(id,\"userId\",kind,payload,status,\"sendAt\",\"updatedAt\") values('h-$1','$UID0','send','{\"to\":\"friend@example.org\",\"subject\":\"$1\",\"body\":\"x\",\"originalEmailId\":null}','HELD',(now() at time zone 'UTC')+interval '$2 seconds',now())"
}
move() { # extra settings: starts the move as it is started on a, its text comes to /tmp/m
	: >/tmp/m; docker exec -i vm-a env "$@" bash -c 'umask 077; exec /opt/klorn/moveday.sh '$V >/tmp/m 2>&1 & M=$!
}
until_line() { for _ in $(seq 600); do grep -q "$1" /tmp/m && return 0; kill -0 $M 2>/dev/null || return 1; sleep 0.2; done; return 1; }
finish() { wait $M; R=$?; sed 's/^/   /' /tmp/m; }
state() { # supabase|own: who serves, who takes writes. The same questions after every case
	local w=$1 n
	is "$(a /opt/klorn/switch.sh status | sed -n 's/^a .*: //p')" live "a's API is the live one"
	is "$(docker inspect -f '{{.State.Running}}' klorn-api-1)" false "b's API is off"
	is "$(a docker inspect -f '{{.State.Running}}' klorn-db) $(own -c 'select pg_is_in_recovery()')" "false f" "exactly one primary of ours, on b"
	[ "$w" = supabase ] && n="off " || n="on in"
	is "$(sb -c 'show default_transaction_read_only' | head -1) $(own -c "select left(coalesce(shobj_description(oid,'pg_database'),''),2) from pg_database where datname='klorn'" 2>/dev/null)" "$n" "Supabase takes writes: $([ "$w" = supabase ] && echo yes || echo no); ours in service: $([ "$w" = own ] && echo yes || echo no)"
	n=w$RANDOM@example.com; is "$(a curl -s -m 30 -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -d "{\"email\":\"$n\",\"password\":\"trial-only-$RANDOM$RANDOM\",\"name\":\"t\"}" http://localhost/api/auth/register | cut -c1)" 2 "a new account is taken"
	n="select count(*) from \"User\" where email='$n'"; if [ "$w" = supabase ]; then is "$(sb -c "$n")" 1 "it is in Supabase"; else is "$(own -c "$n") $(sb -c "$n")" "1 0" "it is in ours and not in Supabase"; fi
	is "$(a /opt/klorn-db/use-database.sh status | cut -d, -f1) / $(/opt/klorn-db/use-database.sh status | cut -d, -f1)" "$([ "$w" = own ] && echo 'our own / our own' || echo 'another one / another one')" "both settings"
	is "$(a grep -c ^DB_SIZE_LIMIT_MB /opt/klorn/api.env) $(grep -c ^DB_SIZE_LIMIT_MB /opt/klorn/api.env)" "$([ "$w" = own ] && echo '1 1' || echo '0 0')" "the alarm's limit"
}
before() { finish; is $R 1 "ends AS BEFORE"; grep -q "AS BEFORE" /tmp/m || no "the last line"; state supabase; }

step "nothing is ready: no copies outside"
move; before; grep -q "copies outside" /tmp/m && ok "it says why"
echo x >/opt/klorn-db/last-copy; cp "$DBT"/klorn-db-copy.* /etc/systemd/system/; sed -i 's/^OnCalendar=.*/OnCalendar=2099-01-01/; /^Persistent/d' /etc/systemd/system/klorn-db-copy.timer; systemctl daemon-reload; systemctl start klorn-db-copy.timer

for C in $CASES; do step "CASE $C"; case $C in
planned) # a) a held mail is there before
	is "$(send planned)" 202 "the send is held"; move; finish
	if [ $R = 1 ]; then state supabase; once planned; else is $R 0 "moved after the mail had left"; state own; once planned; fi ;;
pressed) # b) "Send" between stop-background and docker stop: the second look waits for it
	mv /opt/klorn-db/move.sh /opt/klorn-db/move.real; rm -f /tmp/seen /tmp/go
	printf '#!/bin/bash\n[ "$1" = check ] && { [ -e /tmp/seen1 ] && { touch /tmp/seen; for _ in $(seq 100); do [ -e /tmp/go ] && break; sleep 0.2; done; }; touch /tmp/seen1; }\nexec bash /opt/klorn-db/move.real "$@"\n' >/opt/klorn-db/move.sh; chmod 755 /opt/klorn-db/move.sh
	move; for _ in $(seq 300); do [ -e /tmp/seen ] && break; sleep 0.2; done; echo "   a says $(a /opt/klorn/switch.sh status | sed -n 's/^a .*: //p')"
	c=$(send pressed); echo "   the send answered $c"; touch /tmp/go; finish; mv /opt/klorn-db/move.real /opt/klorn-db/move.sh
	is "$c" 202 "a stopped API still takes it, as held"; is $R 1 "AS BEFORE"; grep -q "something is still open" /tmp/m && ok "it says why"; state supabase; once pressed ;;
row) # the same, later: after the last look, while a stops
	move; until_line "== 3."; plan row 5; before; once row ;;
travel) # a held row that gets past the look goes into the copy: the last check finds it
	move; until_line "LOCKED\|b: .*Supabase holds"; for _ in $(seq 200); do grep -q "LOCKED" /tmp/m && break; sleep 0.1; done
	docker exec -i supabase psql -U postgres -d app -qc "insert into \"HeldSend\"(id,\"userId\",kind,payload,status,\"sendAt\",\"updatedAt\") values('h-travel','$UID0','send','{\"to\":\"friend@example.org\",\"subject\":\"travel\",\"body\":\"x\",\"originalEmailId\":null}','HELD',now(),now())"
	before; once travel ;;
closed) # d) "Send" during the stop
	move; until_line "== 3."; for _ in $(seq 100); do a docker inspect -f '{{.State.Running}}' klorn-api-1 | grep -q false && break; sleep 0.1; done
	c=$(send closed 10); [[ $c == 5* || $c == 000 ]] && ok "the send is refused ($c)" || no "the send answered $c"; finish; is $R 0 "moved"; state own
	is "$(own -c "select count(*) from \"HeldSend\" where payload->>'subject'='closed'") $(sb -c "select count(*) from \"HeldSend\" where payload->>'subject'='closed'") $(count closed)" "0 0 0" "no row, no mail" ;;
carried) # c) the database part alone: the looks are taken out of the tool, the row moves with the copy
	cp /opt/klorn-db/move.sh /tmp/move.real; sed -i 's/| open_work ||/| cat >\/dev\/null ||/' /opt/klorn-db/move.sh
	move; until_line "== 3."; plan carried 5; finish; cp /tmp/move.real /opt/klorn-db/move.sh; is $R 0 "moved"; state own; once carried
	is "$(own -c "select status from \"HeldSend\" where id='h-carried'") $(sb -c "select status from \"HeldSend\" where id='h-carried'")" "SENT HELD" "sent from ours; Supabase's row stays as it was" ;;
good) move; finish; is $R 0 "moved"; state own; grep -q "FROM HERE ON" /tmp/m && ok "the line of no return"; is "$(send after)" 202 "a mail after it"; once after ;;
different) # the copy is not the same
	cp /opt/klorn-db/checksums.sql /tmp/sums; echo "select 'x', inet_server_addr()::text, random();" >>/opt/klorn-db/checksums.sql; move; before; cp /tmp/sums /opt/klorn-db/checksums.sql ;;
cut) # the line breaks during the copy and comes back
	move; until_line "LOCKED"; iptables -I INPUT -i line0 -j DROP; sleep 25; iptables -D INPUT -i line0 -j DROP; finish; grep -q "asking again" /tmp/m && ok "it asked again"; is $R 0 "moved"; state own ;;
gone) # the line breaks and does not come back in time
	move LIMIT_S=40; until_line "LOCKED"; iptables -I INPUT -i line0 -j DROP; wait $M; R=$?; iptables -D INPUT -i line0 -j DROP; sed 's/^/   /' /tmp/m; is $R 1 "AS BEFORE"
	for _ in $(seq 90); do systemctl is-active -q klorn-toown || break; sleep 1; done; echo "   ours carries: $(own -c "select shobj_description(oid,'pg_database') from pg_database where datname='klorn'")"; own -c 'comment on database klorn is null'; state supabase ;;
slow) # the copy hangs
	docker exec supabase psql -U postgres -d app -qc 'begin; lock table "User" in access exclusive mode; select pg_sleep(150)' >/dev/null 2>&1 &
	sleep 1; move LIMIT_S=30; sleep 1; finish; is $R 1 "AS BEFORE"; docker exec supabase psql -U postgres -qAtc "select pg_terminate_backend(pid) from pg_stat_activity where query like '%pg_sleep(150)%' and pid<>pg_backend_pid()" >/dev/null; state supabase ;;
slowcopy) # the copy starts and then hangs on a table
	move LIMIT_S=30; until_line "== 3."; docker exec supabase psql -U postgres -d app -qc 'begin; lock table "EmailMessage" in access exclusive mode; select pg_sleep(150)' >/dev/null 2>&1 &
	finish; is $R 1 "AS BEFORE"; docker exec supabase psql -U postgres -qAtc "select pg_terminate_backend(pid) from pg_stat_activity where query like '%pg_sleep(150)%' and pid<>pg_backend_pid()" >/dev/null; is "$(docker ps -q --filter ancestor="$PG" | wc -l)" 2 "no dump is left running"; state supabase ;;
settings) # a fault after a's settings were changed, before users write
	mv /opt/klorn-db/use-database.sh /tmp/u; printf '#!/bin/bash\n[ "$1" = own ] && { echo "NOTHING CHANGED: trial"; exit 1; }\nexec bash /opt/klorn-db/u.real "$@"\n' >/opt/klorn-db/use-database.sh; cp /tmp/u /opt/klorn-db/u.real; chmod 755 /opt/klorn-db/use-database.sh
	move; finish; mv /tmp/u /opt/klorn-db/use-database.sh; rm /opt/klorn-db/u.real; is $R 1 "AS BEFORE"; own -c 'comment on database klorn is null'; state supabase ;;
nostart) # it does not start on ours, nothing was written
	echo start | a tee /opt/klorn/trial/break >/dev/null; move; finish; : | a tee /opt/klorn/trial/break; is $R 1 "AS BEFORE"; own -c 'comment on database klorn is null'; state supabase ;;
writes) # it writes on ours and dies
	echo write | a tee /opt/klorn/trial/break >/dev/null; move; finish; is $R 2 "LOOK NOW"; grep -q "something was written" /tmp/m && ok "it says why"
	is "$(sb -c 'show default_transaction_read_only') $(a docker inspect -f '{{.State.Running}}' klorn-api-1)" "on false" "Supabase stays locked, no API runs: nothing is lost" ;;
esac; done
echo; [ $bad = 0 ] && echo "ALL GOOD: $CASES" || echo "NOT GOOD: $CASES"; exit $bad
