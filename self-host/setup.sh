#!/bin/sh
# Sets up your own booking site. Asks for what it needs, or takes it from the command line, so that an
# assistant can run it too:
#
#   ./setup.sh
#   ./setup.sh --address https://book.example.org --name "Tennis Club" --email you@example.org
#   ./setup.sh --address https://club.delt.at --name "Tennis Club" --email you@example.org
#   ./setup.sh --address http://localhost:3000 --name "Trying it" --email you@example.org
#
# An address that ends in .delt.at is lent to you by us. It needs no domain, no certificate and no open
# port, so the site can run on a computer at home. You open the site itself at http://localhost:3000.
#
# --own-https  you already have a server that does https; it has to pass requests on to 127.0.0.1:3000
set -eu
cd "$(dirname "$0")"

stop() { echo "$1" >&2; exit 1; }
ask() { # ask <question>: from a person at a keyboard only
  [ -t 0 ] || stop "Missing: $1 See the top of setup.sh for the options."
  printf '%s ' "$1" >&2
  read -r answer
  printf '%s' "$answer"
}

address='' name='' email='' own_https=''
while [ $# -gt 0 ]; do
  case "$1" in
    --address | --name | --email) [ $# -ge 2 ] || stop "$1 needs a value." ;;
  esac
  case "$1" in
    --address) address=$2; shift 2 ;;
    --name) name=$2; shift 2 ;;
    --email) email=$2; shift 2 ;;
    --own-https) own_https=yes; shift ;;
    *) stop "I do not know $1. See the top of setup.sh for the options." ;;
  esac
done

command -v docker >/dev/null || stop "Docker is not installed. How to install it: https://docs.docker.com/engine/install/"
docker compose version >/dev/null 2>&1 || stop "This Docker has no 'docker compose'. Install the compose plugin: https://docs.docker.com/compose/install/"
docker info >/dev/null 2>&1 || stop "Docker is not running, or this user may not use it. Start it, or run this with sudo."

if [ -e .env ]; then
  stop "There is a site here already: its settings are in $(pwd)/.env. Start it with: docker compose up -d --build --wait"
fi

[ -n "$address" ] || address=$(ask "Which address will people open?
  https://book.example.org   a domain of your own that points at this computer
  https://club.delt.at       a short name, no domain needed. It is lent to you, not yours: we can take it
                             back, and at once if it is used to harm people
  http://localhost:3000      only on this computer, to try it
Address:")
[ -n "$name" ] || name=$(ask "What is the site called?")
[ -n "$email" ] || email=$(ask "Your email, to sign in with:")

address=${address%/}
short=''
case "$address" in
  https://*.delt.at)
    short=${address#https://}
    short=${short%.delt.at}
    # The site itself is open to this computer only. Guests come through the name.
    address=http://localhost:3000 ;;
esac
host=${address#*://}
profile=''
case "$address" in
  http://localhost:3000) ;;
  https://?*.?*)
    case "$host" in *[!a-z0-9.-]*) stop "The address is https:// and a name in small letters, nothing after it: https://book.example.org" ;; esac
    [ -n "$own_https" ] || profile=https ;;
  *) stop "The address has to be https:// and a name of yours, or http://localhost:3000 to try it here." ;;
esac
case "$name" in '' | *'
'*) stop "The site needs a name, on one line." ;; esac
case "$email" in ?*@?*.?*) ;; *) stop "That email does not look right: $email" ;; esac

random() { head -c 32 /dev/urandom | base64 | tr -d '\n'; }
quoted() { printf '%s' "$1" | sed 's/[\\"$]/\\&/g'; } # as the compose .env format wants it
trust=0
[ "$address" = http://localhost:3000 ] || trust=1

umask 077
{
  echo "# Made by setup.sh. Keep this file to yourself: whoever has it can sign in as anybody."
  echo "PUBLIC_BASE_URL=$address"
  echo "SITE_NAME=\"$(quoted "$name")\""
  echo "SITE_DOMAIN=$host"
  echo "COMPOSE_PROFILES=$profile"
  echo "# 1: people come through an https server that says who they are."
  echo "TRUST_PROXY=$trust"
  echo "DELTAT_PASSWORD=$(random | tr '+/' '-_')"
  echo "SESSION_SECRET=$(random)"
  echo "# The address of your legal notice, linked at the bottom of every page."
  echo "LEGAL_NOTICE_URL="
  echo "# Other servers whose places your search shows, with commas between them."
  echo "NETWORK_SERVERS="
} >.env
mkdir -p data/deltat data/site

echo "Building and starting. The first time takes a few minutes."
docker compose up -d --build --wait || stop "It did not start. What it said: docker compose logs --tail 50
Your settings are kept in $(pwd)/.env. After fixing the cause: docker compose up -d --build --wait"

echo
echo "The site is running at $address"
if [ -n "$short" ]; then
  ./name.sh "$short" || echo "Your site runs, but it has no name yet. To try again, with this name or another: ./name.sh $short" >&2
fi
echo
echo "Open this link to choose your password. It works once, for a day, and makes you the owner:"
docker compose exec -T site bun run scripts/welcome-link.ts "$email" --owner
