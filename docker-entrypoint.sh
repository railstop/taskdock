#!/bin/sh
# Make sure the data and backup folders are writable, then drop root and run as "node".
set -e
if [ "$(id -u)" = "0" ]; then
  PUID="${PUID:-1000}"; PGID="${PGID:-1000}"
  if [ "$PUID" != "$(id -u node)" ] || [ "$PGID" != "$(id -g node)" ]; then
    groupmod -o -g "$PGID" node && usermod -o -u "$PUID" node
  fi
  for d in "${DATA_DIR:-/data}" "${BACKUP_DIR:-${DATA_DIR:-/data}/backups}"; do
    mkdir -p "$d"
    [ "$(stat -c %u "$d")" = "$PUID" ] || chown -R node:node "$d" 2>/dev/null || echo "warning: could not chown $d (NAS share?) — make it writable by UID $PUID"
  done
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi
exec "$@"
