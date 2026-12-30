#!/bin/sh
# Everything your site knows, in one file: calendars, bookings, accounts, settings, certificates.
#
#   ./backup.sh            writes backups/<date>.tar.gz
#
# The site stands still for the seconds this takes. Keep the file as safe as the site itself, and
# keep a copy on another computer.
set -eu
cd "$(dirname "$0")"
[ -e .env ] || { echo "There is no site here yet." >&2; exit 1; }

umask 077
mkdir -p backups
file=backups/$(date +%Y-%m-%d-%H%M%S).tar.gz

# Docker calls a paused site unhealthy until it has looked again, and whoever starts the site in that
# moment, as update.sh does, is told that it does not work.
wait_until_healthy() {
  for _ in $(seq 60); do
    [ "$(docker compose ps site --format '{{.Health}}')" != healthy ] || return 0
    sleep 1
  done
  echo "The backup is good, but the site has not answered for a minute since. What it says: docker compose logs --tail 50" >&2
}

# Paused, so that the calendars and the accounts are from the same moment.
trap 'docker compose unpause >/dev/null 2>&1 || true; rm -f "$file.part"' EXIT
trap 'exit 1' INT TERM HUP
running=$(docker compose ps site --status running --quiet)
[ -n "$running" ] || echo "The site is not running. Copying its files as they are." >&2
docker compose pause >/dev/null 2>&1 || true
# A database that is copied while it is written to can be damaged in the copy.
if [ -n "$(docker compose ps site deltat --status running --status restarting --quiet)" ]; then
  echo "No backup was made, because the site could not be paused. What Docker says: docker compose pause" >&2
  exit 1
fi
docker compose run --rm -T files tar -C /all -czf - .env data >"$file.part" </dev/null
# Read back before it counts as a backup: a full disk leaves half a file.
tar -tzf "$file.part" >/dev/null
mv "$file.part" "$file"
docker compose unpause >/dev/null 2>&1 || true
[ -z "$running" ] || wait_until_healthy
echo "$(pwd)/$file"
