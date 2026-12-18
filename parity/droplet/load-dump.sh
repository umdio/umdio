#!/usr/bin/env bash
# Usage: parity/droplet/load-dump.sh <pg_dump custom-format file>
#
# Starts the local droplet with an empty database, restores the dump, then
# starts the app. The app has to start after the restore: on boot it creates
# any missing tables, which would collide with the restore.
set -euo pipefail

dump=${1:?usage: load-dump.sh <dump file>}
cd "$(dirname "$0")"

docker compose down -v
docker compose up -d postgres
until docker compose exec -T postgres pg_isready -U postgres -q; do sleep 1; done
until docker compose exec -T postgres psql -U postgres -lqt | grep -q umdio; do sleep 1; done

echo "restoring $dump"
docker compose exec -T postgres pg_restore -U postgres -d umdio --no-owner --no-privileges < "$dump"
docker compose exec -T postgres psql -U postgres -d umdio -c \
  'select (select count(*) from courses) courses, (select count(*) from sections) sections'

docker compose up -d --build umdio nginx
until curl -sf -o /dev/null http://localhost:55430/v1; do sleep 1; done
echo "up at http://localhost:55430"
