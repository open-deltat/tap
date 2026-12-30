#!/bin/sh
# Puts a backup back, on this computer or on a new one.
#
#   ./restore.sh backups/2027-01-31-030000.tar.gz
#
# What is here now is moved to a folder beside it and not deleted.
set -eu
from=${1:-}
[ -f "$from" ] || { echo "Which backup? ./restore.sh backups/<date>.tar.gz" >&2; exit 1; }
from=$(cd "$(dirname "$from")" && pwd)/$(basename "$from")
cd "$(dirname "$0")"

# Looked at before anything is touched.
inside=$(tar -tzf "$from") || { echo "This file is damaged: $from" >&2; exit 1; }
for needed in .env data/deltat/ data/site/; do
  printf '%s\n' "$inside" | grep -qxF "$needed" || { echo "This is not a backup of a site: $needed is missing in it." >&2; exit 1; }
done

. ./one-site.sh

umask 077
# Docker does nothing without the settings. Where there are none, the ones in the backup have to do.
had_settings=''
if [ -e .env ]; then had_settings=yes; else tar -xzf "$from" .env; fi
# Built first, because it takes minutes and can fail: until it is done, the site that is here keeps running.
docker compose build || {
  [ -n "$had_settings" ] || rm .env
  echo "Nothing was restored, because the site could not be built. What was here is as it was." >&2
  exit 1
}
if [ -n "$had_settings" ] || [ -e data ]; then
  aside=before-restore-$(date +%Y-%m-%d-%H%M%S)
  mkdir "$aside"
  [ -z "$had_settings" ] || cp .env "$aside/.env"
  docker compose --profile https down
  [ ! -e data ] || docker compose run --rm -T files mv /all/data "/all/$aside/data" </dev/null
  echo "What was here is now in $(pwd)/$aside"
fi
tar -xzf "$from" .env
docker compose run --rm -T files tar -C /all -xzf - data <"$from"
docker compose up -d --wait
echo "Restored. The site is running at the address in its settings."
