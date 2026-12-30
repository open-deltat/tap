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

# Paused, so that the calendars and the accounts are from the same moment.
trap 'docker compose unpause >/dev/null 2>&1 || true; rm -f "$file.part"' EXIT
trap 'exit 1' INT TERM HUP
docker compose pause >/dev/null 2>&1 || echo "The site is not running. Copying its files as they are." >&2
docker compose run --rm -T files tar -C /all -czf - .env data >"$file.part" </dev/null
# Read back before it counts as a backup: a full disk leaves half a file.
tar -tzf "$file.part" >/dev/null
mv "$file.part" "$file"
echo "$(pwd)/$file"
