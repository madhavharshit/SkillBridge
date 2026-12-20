#!/bin/sh
# Use only with compose.production.yml. Restore refuses existing Compose resources.
set -eu
umask 077
cd "$(dirname "$0")/.."
project=${COMPOSE_PROJECT_NAME:-skillbridge-production}
dc() { docker compose -p "$project" -f compose.production.yml "$@"; }
[ "$#" -eq 2 ] || { echo "Usage: $0 backup|restore /absolute/archive-directory" >&2; exit 2; }
dir=$2
case "$dir" in /*) ;; *) echo 'Use an absolute archive path' >&2; exit 2;; esac
dc config -q
checksums() {
  if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi
}
case "$1" in
  backup)
    dc ps --status running --services | grep -qx api
    dc ps --status running --services | grep -qx web
    mkdir -m 700 "$dir"
    # Stop writers during the paired snapshot, even for a large source volume.
    trap 'dc start api web' EXIT
    dc stop web api
    dc exec -T db pg_dump -U postgres -d skillbridge -Fc --no-acl --no-owner \
      --exclude-table-data=login_sessions --exclude-table-data=invites > "$dir/database.dump"
    dc run --rm --no-deps -T api tar czf - -C /data . > "$dir/sources.tar.gz"
    (cd "$dir" && checksums database.dump sources.tar.gz > SHA256SUMS)
    echo "Snapshot complete. Protect both archives and the checksum file."
    ;;
  restore)
    (cd "$dir" && checksums -c SHA256SUMS)
    [ -n "${COMPOSE_PROJECT_NAME:-}" ] && [ "$project" != skillbridge-production ] || {
      echo 'Choose a new COMPOSE_PROJECT_NAME for recovery.' >&2; exit 2; }
    volumes=$(docker volume ls -q --filter "label=com.docker.compose.project=$project")
    containers=$(dc ps --all --quiet)
    [ -z "$volumes$containers" ] || { echo "Refusing to restore into an existing project." >&2; exit 2; }
    dc build api web
    dc up -d --wait db
    dc exec -T db pg_restore -U postgres -d skillbridge --single-transaction --no-owner --no-acl < "$dir/database.dump"
    dc run --rm --no-deps -T api tar xzf - --no-same-owner -C /data < "$dir/sources.tar.gz"
    dc up --no-build --wait --wait-timeout 200
    echo 'Recovery stack started. Reinstall models and verify data before routing traffic.'
    ;;
  *) echo 'Choose backup or restore.' >&2; exit 2;;
esac
