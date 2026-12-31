#!/usr/bin/env bash
# One-time setup of the Oracle Cloud VM that runs the Klorn API.
# docs/deploy/oracle-cloud.md, step 4.
#
# Run on a fresh Ubuntu 24.04 instance, from a copy of this folder: aarch64 on
# VM.Standard.A1.Flex, or x86_64 on VM.Standard.E2.1.Micro (the Always Free
# fallback while A1 capacity is out). The image is published for both.
#
#   sudo bash bootstrap.sh
#
# Safe to run again: every step checks what is already there. It also rebuilds
# a lost VM: run it on a new instance, put .env and api.env back, run update.sh.
#
# What it does, in order:
#   1. a 2 GB swap file, so an image pull or a migration never meets the OOM
#      killer on a 2 GB A1 or a 1 GB E2.1.Micro instance
#   2. opens 80 and 443 in the instance's own iptables (Oracle's Ubuntu image
#      rejects every inbound port but 22 there, on top of the VCN security
#      list) and saves the rules BEFORE Docker adds chains of its own
#   3. Docker Engine and the compose plugin from Docker's apt repository
#   4. limits the logs to 30 days (journal, rsyslog, saved copies) and turns on
#      unattended security upgrades
#   5. installs compose.yml, Caddyfile, the two env templates, update.sh and status.sh
#      to /opt/klorn, and a systemd timer for update.sh, which stays off:
#      deploys are announced and done by hand (docs/deploy/oracle-cloud.md)

set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run as root: sudo bash $0" >&2
  exit 1
fi
case "$(uname -m)" in
  aarch64 | x86_64) ;;
  *)
    echo "This machine is $(uname -m). The production image is built for arm64 (VM.Standard.A1.Flex) and amd64 (VM.Standard.E2.1.Micro)." >&2
    exit 1
    ;;
esac

HERE="$(cd "$(dirname "$0")" && pwd)"
DEST=/opt/klorn
export DEBIAN_FRONTEND=noninteractive

# Insert an ACCEPT rule above the image's catch-all REJECT in INPUT, once.
allow_inbound() {
  local proto="$1" port="$2" reject_line
  if iptables -C INPUT -p "$proto" --dport "$port" -j ACCEPT 2>/dev/null; then
    return 0
  fi
  reject_line=$(iptables -L INPUT --line-numbers -n | awk '$2 == "REJECT" { print $1; exit }')
  if [ -n "$reject_line" ]; then
    iptables -I INPUT "$reject_line" -p "$proto" --dport "$port" -j ACCEPT
  else
    iptables -A INPUT -p "$proto" --dport "$port" -j ACCEPT
  fi
}

echo "== 1/5 swap"
if ! swapon --show=NAME --noheadings | grep -qx '/swapfile'; then
  if [ ! -f /swapfile ]; then
    fallocate -l 2G /swapfile
    chmod 600 /swapfile
    mkswap /swapfile
  fi
  swapon /swapfile
fi
grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
echo 'vm.swappiness=10' > /etc/sysctl.d/99-klorn-swap.conf
sysctl -q -p /etc/sysctl.d/99-klorn-swap.conf

echo "== 2/5 firewall (instance iptables)"
apt-get update -q
apt-get install -y -q iptables-persistent netfilter-persistent ca-certificates curl
allow_inbound tcp 80
allow_inbound tcp 443
allow_inbound udp 443
if command -v docker >/dev/null 2>&1; then
  echo "   Docker is already installed, so the rules are NOT saved (saving now would"
  echo "   capture Docker's own chains). They are live until the next reboot; add the"
  echo "   three ACCEPT lines to /etc/iptables/rules.v4 above the REJECT by hand."
else
  netfilter-persistent save
fi

echo "== 3/5 docker"
if ! command -v docker >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  # shellcheck disable=SC1091
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt-get install -y -q docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
systemctl enable --now docker
if id ubuntu >/dev/null 2>&1; then
  usermod -aG docker ubuntu
fi

echo "== 4/5 logs and security updates"
mkdir -p /etc/systemd/journald.conf.d
install -m 0644 "$HERE/klorn-journald.conf" /etc/systemd/journald.conf.d/klorn.conf
systemctl restart systemd-journald
if [ -d /etc/rsyslog.d ]; then
  install -m 0644 "$HERE/klorn-rsyslog.conf" /etc/rsyslog.d/10-klorn.conf
  systemctl try-restart rsyslog
fi
install -d -m 0700 /root/klorn-logs
install -m 0644 "$HERE/klorn-logs.service" /etc/systemd/system/klorn-logs.service
install -m 0644 "$HERE/klorn-logs.timer" /etc/systemd/system/klorn-logs.timer
systemctl daemon-reload
systemctl enable --now klorn-logs.timer
apt-get install -y -q unattended-upgrades
printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' \
  > /etc/apt/apt.conf.d/20auto-upgrades

echo "== 5/5 /opt/klorn and the update timer"
install -d -m 0755 "$DEST"
install -m 0644 "$HERE/compose.yml" "$DEST/compose.yml"
install -m 0644 "$HERE/Caddyfile" "$DEST/Caddyfile"
install -d -m 0700 "$DEST/front"
install -m 0644 "$HERE/compose.env.example" "$DEST/compose.env.example"
install -m 0644 "$HERE/api.env.example" "$DEST/api.env.example"
install -m 0755 "$HERE/update.sh" "$DEST/update.sh"
install -m 0755 "$HERE/status.sh" "$DEST/status.sh"
for f in front.sh switch.sh link.sh sides.sh mend.sh roles.py; do install -m 0755 "$HERE/$f" "$DEST/$f"; done
install -m 0644 "$HERE/compose.two.yml" "$DEST/compose.two.yml"
install -m 0755 "$HERE/import-env.py" "$DEST/import-env.py"
[ -f "$DEST/.env" ] || install -m 0644 "$HERE/compose.env.example" "$DEST/.env"
install -m 0644 "$HERE/klorn-update.service" /etc/systemd/system/klorn-update.service
install -m 0644 "$HERE/klorn-update.timer" /etc/systemd/system/klorn-update.timer
systemctl daemon-reload
systemctl disable --now klorn-update.timer

echo
if [ -f "$DEST/.env" ] && [ -f "$DEST/api.env" ]; then
  echo "Done. Deploy now with: sudo $DEST/update.sh"
else
  echo "Done. Next (docs/deploy/oracle-cloud.md, step 5):"
  echo "  sudo $DEST/import-env.py"
  echo "  sudo $DEST/update.sh"
fi
