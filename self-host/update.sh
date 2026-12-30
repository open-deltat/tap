#!/bin/sh
# Makes a backup, fetches the newest version and starts it.
set -eu
cd "$(dirname "$0")"
backup=$(./backup.sh)
before=$(git rev-parse HEAD)
git pull --ff-only
if docker compose up -d --build --wait; then
  echo "Updated and running. The backup from before: $backup"
else
  echo "The new version did not start. To go back to the old one with the data from before:" >&2
  echo "  git checkout $before && ./restore.sh $backup" >&2
  echo "Before the next update: git checkout main" >&2
  exit 1
fi
