. "$(dirname "$0")/lib.sh"; H=$PWD/deploy/oracle
systemctl --version | head -1; docker --version; systemctl is-active rsyslog systemd-journald; ls -d /var/log/journal
# exactly the log step of bootstrap.sh
{ echo "HERE=$H"; echo "set -e"; sed -n '/^echo "== 4\/5/,/^systemctl enable --now klorn-logs.timer/p' $H/bootstrap.sh; } > /tmp/step4.sh; bash /tmp/step4.sh; t "log step of bootstrap.sh runs" [ $? = 0 ]
systemd-analyze cat-config systemd/journald.conf | grep -vE '^#|^$'
systemd-analyze verify /etc/systemd/system/klorn-logs.service /etc/systemd/system/klorn-logs.timer; t "units valid" [ $? = 0 ]
rsyslogd -N1 2>&1 | tail -2
echo "--- API and Caddy with compose.yml"
mkdir -p /opt/klorn; cp $H/Caddyfile /opt/klorn/; cp $H/compose.yml /opt/klorn/compose.new.yml; git show origin/main:deploy/oracle/compose.yml > /opt/klorn/compose.old.yml
cd /opt/klorn; envfile klorn > api.env; printf 'API_IMAGE_TAG=prod-%s\nAUTO_UPDATE=off\nAPI_DOMAINS=http://localhost\n' $OLD > .env
docker network create klorn_default --label com.docker.compose.network=default --label com.docker.compose.project=klorn >/dev/null
docker run -d --name pg --network klorn_default -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=klorn $PG >/dev/null; sleep 6
up(){ cp compose.$1.yml compose.yml; docker compose up -d 2>&1 | tail -2; healthy klorn-api-1 150; }
drv(){ docker inspect -f '{{.HostConfig.LogConfig.Type}}' klorn-api-1; }
t "old compose.yml healthy" up old; echo "driver $(drv)"
t "new compose.yml healthy" up new; echo "driver $(drv)"; C1=$(docker inspect -f '{{.Id}}' klorn-api-1)
curl -s -o /dev/null -w 'caddy -> api %{http_code}\n' http://localhost/api/health; sleep 2
t "docker logs" bash -c 'docker logs klorn-api-1 2>&1 | grep "Server listening" >/dev/null'
t "docker logs -t gives times" bash -c 'docker logs -t klorn-api-1 2>&1 | grep -E "^20[0-9]{2}-.*Server listening" >/dev/null'
t "docker compose logs" bash -c 'docker compose logs api 2>&1 | grep "Server listening" >/dev/null'
t "journalctl by tag" bash -c 'journalctl CONTAINER_TAG=klorn-api --no-pager | grep "Server listening" >/dev/null'
t "caddy in the journal" bash -c '[ $(journalctl CONTAINER_TAG=klorn-caddy --no-pager | wc -l) -gt 1 ]'
logger -t klorn-control "control-line"; sleep 2
t "control line is in syslog" grep -q control-line /var/log/syslog
t "API lines are NOT in syslog" bash -c '! grep -q "Server listening" /var/log/syslog'
t "journald restart keeps logging" bash -c 'systemctl restart systemd-journald; sleep 1; docker restart -t 30 klorn-api-1 >/dev/null; sleep 15; [ $(docker logs klorn-api-1 2>&1 | grep -c "Server listening at http://127") -ge 2 ]'
docker compose up -d --force-recreate api 2>&1 | tail -1; healthy klorn-api-1; t "log of the removed container is still there" bash -c "[ \$(journalctl CONTAINER_ID_FULL=$C1 --no-pager | grep -c 'Server listening') -ge 1 ]"
echo "--- way back"; t "back to the old compose.yml" up old; echo "driver $(drv)"; t "docker logs after going back" bash -c 'docker logs klorn-api-1 2>&1 | grep "Server listening" >/dev/null'
echo "--- size and memory"; rss(){ awk '/VmRSS/{print $2" kB"}' /proc/$(pidof systemd-journald)/status; }
echo "journald before $(rss) $(journalctl --disk-usage)"
for r in 1 2 3; do docker run --rm --log-driver journald --log-opt tag=klorn-api --entrypoint node $IMG -e "for(let i=0;i<9000;i++)console.log(JSON.stringify({level:30,time:Date.now(),reqId:'req-'+i,req:{method:'GET',url:'/api/x/'+Math.random(),remoteAddress:'203.0.113.'+i%250},msg:'x'.repeat(200),r:Math.random()}))" >/dev/null; sleep 31; done
echo "journald after 27000 lines of about 370 bytes: $(rss) $(journalctl --disk-usage)"; journalctl CONTAINER_TAG=klorn-api --no-pager -o cat | grep -c remoteAddress; journalctl -u systemd-journald --no-pager | grep -i suppress | tail -2
echo "--- saved copies"; for d in 27 29 31; do echo x > /root/klorn-logs/$d.log.gz; touch -d "$d days ago" /root/klorn-logs/$d.log.gz; done; echo x > /root/outside.log; touch -d '40 days ago' /root/outside.log
systemctl start klorn-logs.service; ls /root/klorn-logs; t "only the 27-day copy stays" [ "$(ls /root/klorn-logs)" = 27.log.gz ]; t "nothing outside the folder is touched" [ -f /root/outside.log ]; systemctl list-timers klorn-logs.timer --no-pager | head -2
exit $bad
