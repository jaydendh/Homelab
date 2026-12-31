#!/bin/sh
# Tells the security hub how this machine is doing: installed packages, open ports, SSH settings,
# sign-ins of the last hours, accounts, firewall and waiting updates. It only reads, and only sends.
# The hub can't connect to this machine or run anything on it.
set -eu
umask 077
. /etc/homelab-security.conf   # HUB, the address of the homepage, and nothing else
dir=$(mktemp -d); trap 'rm -rf "$dir"' EXIT
has() { command -v "$1" >/dev/null 2>&1; }

cp /etc/os-release "$dir/os-release"
[ -r /var/lib/dpkg/status ] && cp /var/lib/dpkg/status "$dir/packages"
ss -Htulnp > "$dir/ports"
if has sshd; then sshd -T 2>/dev/null | grep -Ei '^(port|passwordauthentication|permitrootlogin|pubkeyauthentication|kbdinteractiveauthentication|x11forwarding|maxauthtries) ' > "$dir/sshd" || true; fi
if has journalctl; then
  journalctl -t sshd -t sshd-session --since "-3 hours" -o cat --no-pager 2>/dev/null | grep -E '^(Accepted|Failed|Invalid user|Connection closed by (authenticating|invalid) user)' | tail -n 20000 > "$dir/logins" || true
fi
{
  awk -F: '$7 !~ /(nologin|false|sync|shutdown|halt)$/ { print "user " $1 }' /etc/passwd
  awk -F: '$3 == 0 { print "admin " $1 }' /etc/passwd
  for g in sudo wheel admin docker; do getent group "$g" | cut -d: -f4 | tr ',' '\n' | sed -n "s/^\(..*\)$/admin \1 ($g)/p"; done
} > "$dir/users"
{
  if has ufw && ufw status 2>/dev/null | grep -q '^Status: active'; then echo active; ufw status | tail -n +4
  elif has nft && nft list ruleset 2>/dev/null | grep -Eq 'hook input .*policy drop'; then echo active; echo "nftables drops what is not allowed"
  elif has iptables && iptables -S INPUT 2>/dev/null | grep -q '^-P INPUT DROP'; then echo active; iptables -S INPUT
  else echo inactive; fi
} > "$dir/firewall"
if has apt-get; then apt-get -s -o Debug::NoLocking=1 dist-upgrade 2>/dev/null | awk '$1 == "Inst" { print $2, $3, $4, $5 }' > "$dir/updates" || true; fi
if has docker; then docker ps --format '{{.Names}} {{.Image}} {{.Ports}}' > "$dir/docker" 2>/dev/null || true; fi
{
  echo "kernel $(uname -r)"
  [ -e /run/reboot-required ] && echo reboot-required
  has unattended-upgrade && echo "unattended-upgrades installed"
  has getenforce && echo "selinux $(getenforce)"
  true
} > "$dir/system"

tar -C "$dir" -czf - . | curl -fsS --max-time 60 -o /dev/null -X POST -H @/etc/homelab-security.token -H 'Content-Type: application/gzip' --data-binary @- "$HUB/api/security/report"
