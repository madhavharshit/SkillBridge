#!/bin/sh
# Only create a NEW private directory. Compose bind-mounts individual files
# with their host permissions, under different unprivileged container UIDs.
set -eu
: "${SB_SECRETS:?Choose a new absolute path outside the checkout}"
case "$SB_SECRETS" in /*) ;; *) echo 'Use an absolute path' >&2; exit 2;; esac
umask 077
mkdir -m 700 "$SB_SECRETS"
for secret in db_password app_password; do
  openssl rand -hex 32 > "$SB_SECRETS/$secret"
  chmod 444 "$SB_SECRETS/$secret"
done
echo 'Database secrets created. Install fullchain.pem and privkey.pem in the same private directory.'
