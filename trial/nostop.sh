. "$(dirname "$0")/lib.sh"; HERE=$PWD; REPO=ghcr.io/k08200/klorn-api
A=$OLD; B=c3b360812575ac50774bb5d9c5b099d7d567b6e8; BIP=10.77.0.2; F=/opt/klorn/front.sh; RATE=6; PART=${1:?part}; part(){ [[ " $* " == *" $PART "* ]]; }
docker pull -q $REPO:prod-$A & docker pull -q $REPO:prod-$B & wait; docker pull -q $PG; docker pull -q alpine:3.20
for i in wg tcpdump; do command -v $i >/dev/null || NEED=1; done; [ -n "${NEED:-}" ] && { apt-get -qq update; apt-get -qq install -y wireguard-tools tcpdump; } >/dev/null 2>&1; modprobe wireguard || no "wireguard module"
q(){ docker exec -i pg psql -U postgres -d klorn -At -c "$1"; }
mkdir -p /opt/klorn; cp deploy/oracle/{Caddyfile,compose.yml,front.sh} /opt/klorn/; chmod 755 $F; cd /opt/klorn
docker network create klorn_default --label com.docker.compose.network=default --label com.docker.compose.project=klorn >/dev/null
docker run -d --name pg --network klorn_default -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=klorn $PG >/dev/null; sleep 6
{ envfile klorn | sed 's#/klorn$#/klorn?connection_limit=6#'; echo RATE_LIMIT_ALLOW_IPS=172.16.0.0/12; echo UNIFIED_HOME=true; echo SHELL_V3=true; } > api.env; chmod 600 api.env
printf 'API_IMAGE_TAG=prod-%s\nAUTO_UPDATE=off\nAPI_DOMAINS=http://localhost\n' $A > .env; docker compose up -d >/dev/null 2>&1; healthy klorn-api-1 180 || { no "version A starts"; exit 1; }
echo "=== second machine: own network space, reached only through WireGuard"
umask 077; wg genkey > /root/k1; wg pubkey < /root/k1 > /root/p1
docker run -d --name vm2 --network klorn_default --cap-add NET_ADMIN alpine:3.20 sleep 7200 >/dev/null; docker exec vm2 apk add -q wireguard-tools iptables >/dev/null
docker exec vm2 sh -c 'umask 077; wg genkey > /k; wg pubkey < /k' > /root/p2; V2=$(docker inspect -f '{{.NetworkSettings.Networks.klorn_default.IPAddress}}' vm2)
docker exec vm2 sh -c "ip link add wg0 type wireguard && wg set wg0 listen-port 51820 private-key /k peer $(cat /root/p1) allowed-ips 10.77.0.1/32 && ip addr add $BIP/24 dev wg0 && ip link set wg0 mtu 1420 up && iptables -A INPUT -i eth0 -p tcp --dport 3001 -j DROP" || no "WireGuard on the second machine"
ip link add wg0 type wireguard; wg set wg0 private-key /root/k1 peer "$(cat /root/p2)" allowed-ips $BIP/32 endpoint $V2:51820; ip addr add 10.77.0.1/24 dev wg0; ip link set wg0 mtu 1420 up
{ cat api.env; echo BACKGROUND_AGENTS_DISABLED=true; } > api-b.env
docker run -d --name api-b --network container:vm2 --env-file api-b.env $REPO:prod-$B >/dev/null; t "version B starts next to A" healthy api-b 180
t "B answers through the encrypted line" docker exec klorn-caddy-1 wget -T 5 -qO/dev/null http://$BIP:3001/api/health; t "B does not answer beside it" bash -c "! docker exec klorn-caddy-1 timeout 5 wget -T 3 -qO/dev/null http://$V2:3001/api/health"
node -e '(async()=>{const o=[];for(let i=0;i<3;i++){const r=await fetch("http://localhost/api/auth/register",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({email:"t"+i+String.fromCharCode(64)+"example.com",password:"trial-only-"+Math.random(),name:"t"})});const j=await r.json();if(!j.token)throw new Error("register "+r.status);o.push({token:j.token,id:j.user.id})}require("fs").writeFileSync("/tmp/tokens.json",JSON.stringify(o))})().catch(e=>{console.log(e.message);process.exit(1)})' || { no "test users"; exit 1; }
tok(){ node -p "JSON.parse(require('fs').readFileSync('/tmp/tokens.json'))[2].$1"; }; UB=$(tok id); TB=$(tok token)
start(){ rm -f /tmp/stop /tmp/$1; node $HERE/trial/load.mjs /tmp/$1 /tmp/stop $RATE & L=$!; }; fin(){ touch /tmp/stop; wait $L; node $HERE/trial/sum.mjs /tmp/$1; }
U0=$(node -p "JSON.parse(require('fs').readFileSync('/tmp/tokens.json'))[0].id")
q "insert into \"EmailMessage\"(id,\"userId\",\"gmailId\",\"threadId\",\"from\",\"to\",subject,snippet,body,\"receivedAt\",\"updatedAt\") select 'm'||i,'$U0','g'||i,'t'||(i/2),'Person '||(i%200)||' <p'||(i%200)||'@example.org>','me@example.com','Question '||i,'Could you send the quote '||i,repeat('Could you send us the quote for the parts by Friday? ',40),now()-(i||' hours')::interval/3,now() from generate_series(1,3000) i" || no "test mails"
q "insert into \"AttentionItem\"(id,\"userId\",source,\"sourceId\",type,title,tier,\"updatedAt\") select 'a'||i,'$U0','EMAIL','m'||i,'REPLY_NEEDED','Question '||i,(array['QUEUE','INFO','SILENT','PUSH'])[1+i%4],now() from generate_series(1,3000) i" || no "test lanes"; q analyze >/dev/null
( while [ ! -e /tmp/end ]; do q "select count(*) from pg_stat_activity where datname='klorn' and client_addr is not null"; sleep 0.3; done > /tmp/conns ) & CN=$!
echo "=== refusals"; cp Caddyfile /tmp/cf; $F $BIP:3001 $A; t "another commit is refused" [ $? = 1 ]; $F $BIP:3999 $B; t "a dead address is refused" [ $? = 1 ]; $F 'x y' $B; t "a bad address is refused" [ $? = 1 ]; t "file unchanged" cmp -s Caddyfile /tmp/cf
CADDY=$(docker inspect -f '{{.State.StartedAt}}' klorn-caddy-1)
echo "=== full speed: no switch, for comparison"; start base; sleep 15; fin base; t "no failure without a switch" [ $? = 0 ]
round(){ # there with a long request under way, back, under load
 start $1; sleep 6; q "begin; select 1 from \"User\" where id='$UB' for update; select pg_sleep(8); commit" >/dev/null & sleep 1
 curl -s -o /tmp/slow -w '%{http_code} %{time_total}' -m 40 -X PATCH -H "authorization: Bearer $TB" -H 'content-type: application/json' -d '{"name":"slow"}' http://localhost/api/auth/me > /tmp/slowc & SL=$!; sleep 2
 $F $BIP:3001 $B; t "$1: there" [ $? = 0 ]; wait $SL; echo "   long request over the switch: $(cat /tmp/slowc) s"; t "$1: the long request finished" grep -q '^200' /tmp/slowc; sleep 8
 timeout 5 tcpdump -Z root -l -i any -nn "host $V2 and tcp port 3001" >/tmp/plain 2>/dev/null & timeout 5 tcpdump -Z root -l -i any -nn "host $V2 and udp port 51820" >/tmp/udp 2>/tmp/udperr; sleep 1; n(){ wc -l < $1; }; [ -s /tmp/udp ] || tail -3 /tmp/udperr; echo "   on the line in 5 s: $(n /tmp/plain) readable, $(n /tmp/udp) encrypted packets"; cut -c1-160 /tmp/plain | head -3; t "$1: only encrypted on the line" [ "$(n /tmp/plain)" = 0 -a "$(n /tmp/udp)" -gt 0 ]
 $F api:3001 $A; t "$1: back" [ $? = 0 ]; sleep 8; fin $1; t "$1: 0 failed, 0 lost" [ $? = 0 ]; }
if part full; then round full
echo "=== twenty switches in a row under load"; start many; for i in $(seq 10); do $F $BIP:3001 $B >/dev/null || no "switch $i"; sleep 1.5; $F api:3001 $A >/dev/null || no "back $i"; sleep 1.5; done; fin many; t "twenty switches: 0 failed, 0 lost" [ $? = 0 ]
fi
if part pool; then echo "=== pool size 10 against 6, one process at 1/8 CPU"; for c in 10 6; do sed -i -E "s/connection_limit=[0-9]+/connection_limit=$c/" api.env; docker compose up -d --force-recreate api >/dev/null 2>&1; healthy klorn-api-1 180; docker update --cpus 0.125 klorn-api-1 >/dev/null; node $HERE/trial/burst.mjs 4 2 >/dev/null; echo "   pool $c"; node $HERE/trial/burst.mjs 4 15; node $HERE/trial/burst.mjs 16 6; done
fi
if part small; then echo "=== machines as small as ours: 1/8 CPU, 1 GB each"; for c in klorn-api-1 api-b; do docker update --cpus 0.125 --memory 1g --memory-swap 2g $c >/dev/null; done; RATE=2
start warm; sleep 10; fin warm; $F $BIP:3001 $B; start warm; sleep 10; fin warm; $F api:3001 $A; round small
fi
if part faults; then echo "=== the old one stops after the switch"; start stop1; sleep 4; $F $BIP:3001 $B; sleep 5; docker stop -t 30 klorn-api-1 >/dev/null; sleep 8; fin stop1; t "old one stopped: 0 failed" [ $? = 0 ]
echo "=== Caddy restarts: users stay where they were sent"; t "caddy was never restarted so far" [ "$(docker inspect -f '{{.State.StartedAt}}' klorn-caddy-1)" = "$CADDY" ]; docker restart klorn-caddy-1 >/dev/null; sleep 3; t "after a restart still B" bash -c "curl -s -m 8 http://localhost/api/health | grep -q $B"
echo "=== the encrypted line breaks"; $F api:3001 $A; t "back to a stopped A is refused" [ $? = 1 ]; docker update --cpus 2 klorn-api-1 >/dev/null; docker start klorn-api-1 >/dev/null; healthy klorn-api-1 180; $F api:3001 $A; t "back to A when it runs again" [ $? = 0 ]; ip link set wg0 down; $F $BIP:3001 $B; t "broken line is refused" [ $? = 1 ]; t "users stay on A" bash -c "curl -s -m 20 http://localhost/api/health | grep -q $A"
fi
touch /tmp/end; wait $CN; echo "   most database connections at once: $(sort -n /tmp/conns | tail -1)"; part pool || t "never more than 12 connections with 6 each" [ "$(sort -n /tmp/conns | tail -1)" -le 12 ]
echo "NOT TESTED YET: hand-over of background work, held mail once and on time, warm-up check (their code is not there)"
exit $bad
