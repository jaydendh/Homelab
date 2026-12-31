#!/usr/bin/env bash
# Asks for the settings once and keeps them in .env and tunnel.env, where only I can read them.
set -euo pipefail
cd "$(dirname "$0")"
if [ -e .env ]; then
  read -rp "There are settings already. Replace them? Claude then has to be connected again. (y/N) " again
  [ "$again" = y ] || exit 0
fi
hidden() { local value; read -rsp "$1" value; echo >&2; printf %s "$value"; }
plain() { [[ "$1" =~ ^[^\'[:space:]]+$ ]] || { echo "That is empty, or has a space or a quote in it."; exit 1; }; }

read -rp "The connector's address (such as documents.example.com): " host
host="${host#https://}"; host="${host%/}"
[[ "$host" =~ ^[A-Za-z0-9.-]+\.[A-Za-z]+$ ]] || { echo "Only the name, such as documents.example.com."; exit 1; }
key="$(hidden "API token from humanizeai.pro (it stays hidden): ")"; plain "$key"
read -rp "Your Cloudflare team name, the part before .cloudflareaccess.com: " team
[[ "$team" =~ ^[A-Za-z0-9-]+$ ]] || { echo "Only the name, without .cloudflareaccess.com."; exit 1; }
read -rp "The application's AUD tag: " aud
[[ "$aud" =~ ^[0-9a-f]{64}$ ]] || { echo "It should be 64 letters and digits."; exit 1; }
read -rp "The email address you sign in to Cloudflare with (only this one gets in): " email
[[ "$email" =~ ^[^\'[:space:]]+@[^\'[:space:]]+$ ]] || { echo "That isn't an email address."; exit 1; }
tunnel="$(hidden "Tunnel token (hidden): ")"; plain "$tunnel"
secret="$(openssl rand -hex 32)"

(
  umask 077
  cat > .env.new <<SETTINGS
PUBLIC_URL='https://${host,,}'
HUMANIZEAI_API_KEY='$key'
OAUTH_CLIENT_ID='claude'
OAUTH_CLIENT_SECRET='$secret'
ACCESS_TEAM='$team'
ACCESS_AUD='$aud'
ACCESS_EMAIL='$email'
SETTINGS
  echo "TUNNEL_TOKEN='$tunnel'" > tunnel.env
)
mv .env.new .env
if [ ! -e terms.txt ]; then
  printf '# Names that humanizeai.pro must never see, one per line. Then: docker compose restart humanizer\n' > terms.txt
fi
chmod 644 terms.txt # the container reads it as another user
echo
echo "Saved. For Claude's connector settings:"
echo "  Address:             https://${host,,}/mcp"
echo "  OAuth client ID:     claude"
echo "  OAuth client secret: $secret"
