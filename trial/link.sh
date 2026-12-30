#!/bin/bash
# The set-up of the encrypted line, side a on this machine with systemd, side b in a systemd container.
set -u; R=0; t(){ local n=$1; shift; if "$@"; then echo "PASS $n"; else echo "FAIL $n"; R=1; fi; }
L=$PWD/deploy/oracle/link.sh
cat > /tmp/Dockerfile <<'D'
FROM ubuntu:24.04
RUN apt-get update -q && apt-get install -y -q systemd systemd-sysv dbus wireguard-tools iptables iproute2 iputils-ping procps python3 kmod
CMD ["/sbin/init"]
D
docker build -q -t vmb -f /tmp/Dockerfile /tmp >/dev/null || { echo "FAIL build"; exit 1; }
modprobe wireguard; docker run -d --name side-b --privileged --cgroupns=private --tmpfs /run --tmpfs /run/lock -e container=docker -v "$L":/link.sh:ro vmb >/dev/null; sleep 6
[ "$(docker inspect -f "{{.State.Running}}" side-b)" = true ] || { echo "FAIL side b does not run"; docker logs side-b | tail; exit 1; }
B(){ docker exec side-b "$@"; }; BIP=$(docker inspect -f '{{.NetworkSettings.IPAddress}}' side-b 2>/dev/null); [ -n "$BIP" ] || BIP=$(docker inspect -f '{{.NetworkSettings.Networks.bridge.IPAddress}}' side-b); AIP=172.17.0.1
B iptables -A INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT; B iptables -A INPUT -p icmp -i wg0 -j ACCEPT; B iptables -A INPUT -p tcp -i wg0 -j ACCEPT; B iptables -A INPUT -j REJECT
t "a before its key: refused" bash -c "! $L up a $(head -c32 /dev/zero | base64) $BIP"
KA=$($L key 2>/dev/null); KB=$(B bash /link.sh key 2>/dev/null)
t "key prints one public key" bash -c "[[ '$KA' =~ ^[A-Za-z0-9+/]{43}=\$ && '$KB' =~ ^[A-Za-z0-9+/]{43}=\$ ]]"
t "asked again, the same key" [ "$($L key)" = "$KA" ]
t "the private key was not printed" bash -c "[ '$KA' != \"\$(cat /etc/wireguard/klorn.key)\" ]"
t "key file for root only" [ "$(stat -c %a /etc/wireguard/klorn.key)" = 600 ]
for x in "c $KB $BIP" "a nokey $BIP" "a $KB 8.8.8.8" "a $KA $BIP"; do t "refused: ${x:0:9}.. ${x##* }" bash -c "! $L up $x 2>/dev/null"; done
t "nothing written by a refusal" [ ! -e /etc/wireguard/wg0.conf ]
t "b up" B bash /link.sh up b "$KA" $AIP; t "a up" $L up a "$KB" "$BIP"
t "no private key in the config" bash -c "! grep -qi privatekey /etc/wireguard/wg0.conf"
t "a check" $L check; t "b check" B bash /link.sh check
B sh -c 'echo hello > /tmp/x; cd /tmp; nohup python3 -m http.server 3001 --bind 10.77.0.2 >/dev/null 2>&1 &'; sleep 2
t "a page through the line" [ "$(curl -s -m 5 http://10.77.0.2:3001/x)" = hello ]
t "a big answer passes (MTU)" bash -c "docker exec side-b sh -c 'head -c 3000000 /dev/zero > /tmp/big'; [ \$(curl -s -m 20 http://10.77.0.2:3001/big | wc -c) = 3000000 ]"
t "from a container on a, as Caddy does" bash -c "[ \"\$(docker run --rm alpine:3.20 wget -T 5 -qO- http://10.77.0.2:3001/x)\" = hello ]"
t "not reachable beside the line" bash -c "! curl -s -m 4 http://$BIP:3001/x"
t "open for a alone" bash -c "docker exec side-b iptables -S INPUT | grep -c 51820 | grep -qx 1 && docker exec side-b iptables -S INPUT | grep 51820 | grep -q -- '-s $AIP/32'"
B systemctl restart wg-quick@wg0; S=$SECONDS; t "after b's line restarts: back by itself within 30 s" timeout 30 bash -c "until $L check >/dev/null 2>&1; do :; done"; echo "   back after $((SECONDS-S)) s" 
t "still one rule" bash -c "[ \$(docker exec side-b iptables -S INPUT | grep -c 51820) = 1 ]"
t "again: up twice is fine" bash -c "$L up a $KB $BIP && $L check"
docker restart -t 5 side-b >/dev/null; sleep 8; t "b restarted: the line is back by itself" bash -c "for i in \$(seq 20); do $L check && exit 0; sleep 3; done; exit 1"
t "b restarted: an address can be taken before the line is up" [ "$(B cat /etc/sysctl.d/99-klorn-link.conf)" = net.ipv4.ip_nonlocal_bind=1 ]
B systemctl stop wg-quick@wg0; t "broken line is seen" bash -c "! $L check"; B systemctl start wg-quick@wg0
t "down" $L down; t "key and line are gone" bash -c "[ ! -e /etc/wireguard/klorn.key ] && ! ip link show wg0 2>/dev/null"
# the compose file for two
cd deploy/oracle; printf 'API_IMAGE_TAG=x\nAPI_DOMAINS=http://localhost\nCOMPOSE_FILE=compose.yml:compose.two.yml\nAPI_BIND=10.77.0.2\n' > .env; touch api.env
C=$(docker compose config --format json); t "compose: only on the line, 150 s" bash -c "jq -e '.services.api | .ports[0].host_ip==\"10.77.0.2\" and (.ports|length)==1 and .stop_grace_period==\"2m30s\"' <<<'$C' >/dev/null"
sed -i /API_BIND/d .env; t "compose: a on itself only" bash -c "docker compose config --format json | jq -e '.services.api.ports[0].host_ip==\"127.0.0.1\"' >/dev/null"
mkdir -p /opt/klorn; cp .env api.env /opt/klorn/; touch /opt/klorn/sides; t "update.sh refuses with two" bash -c "! bash ./update.sh"
exit $R
