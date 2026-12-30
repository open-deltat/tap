#!/bin/sh
# Gives your site a short name at delt.at, or changes the one it has:
#
#   ./name.sh club        people then book at https://club.delt.at
#
# The new name is taken first. Only when that worked do you lose the old one: links with it stop working
# at once, and nobody else gets it for 90 days. A booking that somebody has stays as it is.
set -eu
cd "$(dirname "$0")"
stop() { echo "$1" >&2; exit 1; }

[ $# -eq 1 ] || stop "Which name? For example: ./name.sh club"
[ -e .env ] || stop "There is no site here yet. Run ./setup.sh first."
echo "The name is lent to you, not yours. We can take it back, and at once if it is used to harm people. If you need an address that is yours, use a domain of your own."
address=$(docker compose exec -T site bun run scripts/name.ts "$1") || stop "Nothing was changed."

# The name is only letters, digits and hyphens here, so it needs no quotes.
umask 077
had=$(sed -n 's/^DELTAT_NAME=//p' .env)
{ grep -v '^DELTAT_NAME=' .env || true; echo "DELTAT_NAME=$1"; } >.env.new
mv .env.new .env
# A site that has a name already keeps its connection and goes by the new one.
[ -n "$had" ] || docker compose up -d --wait
echo "People now book at $address"
