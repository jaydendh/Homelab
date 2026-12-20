#!/bin/sh
# Sends the newest copy to TrueNAS, keeps the last 7 there, then reports to Uptime Kuma.
set -eu
: "${BACKUPS:=/backups}" "${NAS:=/nas}" "${KEEP:=7}"
file=$(find "$BACKUPS" -name 'anytype-*.tgz' -mmin -1200 | sort | tail -n 1)
[ -n "$file" ] || { echo "no copy from the last 20 hours"; exit 1; }
cp "$file" "$NAS/.partial"
cmp "$file" "$NAS/.partial"
mv "$NAS/.partial" "$NAS/${file##*/}"
ls -1 "$NAS"/anytype-*.tgz | head -n "-$KEEP" | while read -r old; do rm -f "$old"; done
wget -q -O /dev/null "$PUSH_URL"
echo "sent ${file##*/}"
