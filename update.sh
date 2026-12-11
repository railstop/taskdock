#!/bin/sh
# Update TaskDock in place. Your data in ./data is untouched; database changes are
# applied automatically on start (with a safety copy in the backups folder first).
set -e
cd "$(dirname "$0")"
echo "→ Taking a backup before updating…"
docker compose exec -T -u node taskdock node -e "require('./server/db').init();require('./server/backup').create('pre-update').then(n=>console.log('  saved',n)).catch(e=>{console.error(e);process.exit(1)})" || echo "  (container not running — skipping)"
if [ -d .git ]; then echo "→ Pulling latest source…"; git pull --ff-only; fi
if grep -qE '^\s*build:' docker-compose.yml; then
  docker compose build --pull
else
  docker compose pull
fi
docker compose up -d
docker image prune -f >/dev/null
echo "✓ Updated. Open apps will show a 'Reload' banner for the new version."
