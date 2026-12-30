# Read by setup.sh and restore.sh. compose.yaml gives every copy of this folder the same project name, so
# starting a second one would replace the site that runs from the first, without a word.
elsewhere=$(docker ps -a --filter label=com.docker.compose.project=booking-site --format '{{.Label "com.docker.compose.project.working_dir"}}' |
  while IFS= read -r folder; do
    # Compared without links: /tmp and /private/tmp are one folder on a Mac.
    [ "$(cd "$folder" 2>/dev/null && pwd -P)" = "$(pwd -P)" ] || { printf '%s' "$folder"; break; }
  done)
if [ -n "$elsewhere" ]; then
  echo "This computer has a site already, in $elsewhere. It can only have one, and going on here would replace it.
If you do not want that one any more, or have moved its folder, take it down first. Its files stay:
  docker compose -p booking-site down" >&2
  exit 1
fi
