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

umask 077
if [ -e .env ] || [ -e data ]; then
  aside=before-restore-$(date +%Y-%m-%d-%H%M%S)
  mkdir "$aside"
  # Docker does nothing without the settings. Where they are lost, the ones in the backup have to do.
  if [ -e .env ]; then cp .env "$aside/.env"; else tar -xzf "$from" .env; fi
  docker compose --profile https down
  [ ! -e data ] || docker compose run --rm -T files mv /all/data "/all/$aside/data" </dev/null
  echo "What was here is now in $(pwd)/$aside"
fi
tar -xzf "$from" .env
docker compose run --rm -T files tar -C /all -xzf - data <"$from"
docker compose up -d --build --wait
echo "Restored. The site is running at the address in its settings."
