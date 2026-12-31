#!/bin/bash
# The encrypted line (WireGuard) between the two VMs of an update without a stop
# (docs/deploy/oracle-two-vms.md). Run as root. a is the VM with the public
# address and Caddy, b the second one. Only the API's port and SSH use the line.
#
#   link.sh key                                    makes this VM's key once, prints
#                                                  the PUBLIC half
#   link.sh up <a|b> <public key of the other> <private address of the other>
#   link.sh check                                  0 when the other one answers
#   link.sh down                                   takes the line away for good
#
# The private key is made here, stays in its own file and is never printed.
# Needs no stop of the API: nothing here restarts Docker, also not the installation
# (NEEDRESTART_SUSPEND). Open port: UDP 51820 on b, for a's private address only.
set -euo pipefail
DIR=${KLORN_WG_DIR:-/etc/wireguard}
KEY=$DIR/klorn.key
CONF=$DIR/wg0.conf
PORT=51820
stop() { echo "NOTHING DONE: $1" >&2; exit 1; }
[ "$(id -u)" = 0 ] || stop "run as root"

case "${1:-}" in
key)
	command -v wg >/dev/null || { apt-get update -q; NEEDRESTART_SUSPEND=1 DEBIAN_FRONTEND=noninteractive apt-get install -y -q wireguard-tools; } >&2
	install -d -m 700 "$DIR"
	[ -s "$KEY" ] || (umask 077; wg genkey >"$KEY")
	wg pubkey <"$KEY"
	;;
up)
	side=${2:-}; peer=${3:-}; at=${4:-}
	[[ $side =~ ^[ab]$ ]] || stop "say which one this is: a or b"
	[[ $peer =~ ^[A-Za-z0-9+/]{43}=$ ]] || stop "not a public key"
	[[ $at =~ ^(10\.[0-9]+|172\.(1[6-9]|2[0-9]|3[01])|192\.168)\.[0-9]+\.[0-9]+$ ]] || stop "the other one's PRIVATE address, not a public one"
	[ -s "$KEY" ] || stop "no key yet: link.sh key"
	[ "$peer" != "$(wg pubkey <"$KEY")" ] || stop "that is this VM's own key"
	{
		echo "# Written by link.sh. The private key is in $KEY."
		echo "[Interface]"
		[ "$side" = a ] && echo "Address = 10.77.0.1/24" || echo "Address = 10.77.0.2/24"
		echo "MTU = 1420"
		echo "PostUp = wg set %i private-key $KEY"
		if [ "$side" = b ]; then
			echo "ListenPort = $PORT"
			# Above the REJECT of Oracle's image, and there again after a reboot.
			echo "PostUp = iptables -I INPUT -p udp -s $at --dport $PORT -j ACCEPT"
			echo "PostDown = iptables -D INPUT -p udp -s $at --dport $PORT -j ACCEPT"
		fi
		echo
		echo "[Peer]"
		echo "PublicKey = $peer"
		if [ "$side" = a ]; then
			echo "AllowedIPs = 10.77.0.2/32"
			echo "Endpoint = $at:$PORT"
			# b cannot call a, so a keeps the line open.
			echo "PersistentKeepalive = 25"
		else
			echo "AllowedIPs = 10.77.0.1/32"
		fi
	} >"$CONF"
	chmod 600 "$CONF"
	if [ "$side" = b ]; then
		# Docker may start before the line: it can then still take 10.77.0.2.
		echo 'net.ipv4.ip_nonlocal_bind=1' >/etc/sysctl.d/99-klorn-link.conf
		sysctl -q -p /etc/sysctl.d/99-klorn-link.conf
	fi
	systemctl enable -q wg-quick@wg0
	systemctl restart wg-quick@wg0
	echo "UP $side"
	;;
check)
	me=$(ip -4 -o addr show wg0 2>/dev/null | grep -oE '10\.77\.0\.[12]' | head -1) || true
	[ -n "$me" ] || stop "no line on this VM"
	[ "$me" = 10.77.0.1 ] && other=10.77.0.2 || other=10.77.0.1
	ping -c 3 -i 0.3 -W 3 -q "$other" >/dev/null || { echo "NO ANSWER from $other"; exit 1; }
	echo "OK $other"
	;;
down)
	systemctl disable -q --now wg-quick@wg0 || true
	rm -f "$CONF" "$KEY" /etc/sysctl.d/99-klorn-link.conf
	echo "DOWN: the key is gone too"
	;;
*) stop "usage: link.sh key | up <a|b> <public key> <private address> | check | down" ;;
esac
