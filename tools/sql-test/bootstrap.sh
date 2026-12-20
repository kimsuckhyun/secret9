#!/usr/bin/env bash
# SECRET 9 — start a throw-away Postgres 15 container that mimics Supabase and
# load supabase/schema.sql → policies.sql → functions.sql → seed.sql.
#
#   tools/sql-test/bootstrap.sh <container-name> [--debug-now] [--port N] [--network NET]
#
#   --debug-now   ALTER DATABASE postgres SET s9.allow_debug_now = 'on'  (tests only!)
#   --port N      publish Postgres on localhost:N
#   --network NET attach the container to a docker network (alias: <container-name>)
#
# Image: $S9_PG_IMAGE (default postgres:15).
set -euo pipefail

NAME="${1:?usage: bootstrap.sh <container-name> [--debug-now] [--port N] [--network NET]}"; shift
DEBUG_NOW=0; PORT=""; NETWORK=""
while [ $# -gt 0 ]; do
  case "$1" in
    --debug-now) DEBUG_NOW=1 ;;
    --port) PORT="$2"; shift ;;
    --network) NETWORK="$2"; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift
done

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
IMAGE="${S9_PG_IMAGE:-postgres:15}"

docker rm -f "$NAME" >/dev/null 2>&1 || true
args=(run -d --name "$NAME" -e POSTGRES_PASSWORD=postgres_local_only -e TZ=UTC)
[ -n "$PORT" ] && args+=(-p "127.0.0.1:$PORT:5432")
[ -n "$NETWORK" ] && args+=(--network "$NETWORK" --network-alias "$NAME")
docker "${args[@]}" "$IMAGE" >/dev/null

# wait until the server accepts connections (the entrypoint restarts once after initdb)
for i in $(seq 1 60); do
  if docker exec "$NAME" pg_isready -U postgres -h 127.0.0.1 -q 2>/dev/null \
     && docker exec "$NAME" psql -U postgres -h 127.0.0.1 -tAc 'select 1' >/dev/null 2>&1; then
    break
  fi
  sleep 1
  [ "$i" = 60 ] && { echo "postgres did not start" >&2; docker logs "$NAME" | tail -20 >&2; exit 1; }
done

psql_file() {   # $1 = file on the host
  docker exec -i -e PGOPTIONS="-c client_min_messages=warning" "$NAME" psql -U postgres -h 127.0.0.1 -d postgres -X -q -v ON_ERROR_STOP=1 \
    -f - < "$1"
}

psql_file "$HERE/supabase-init.sql"
for f in schema policies functions seed; do
  psql_file "$ROOT/supabase/$f.sql"
done
if [ "$DEBUG_NOW" = 1 ]; then
  docker exec "$NAME" psql -U postgres -h 127.0.0.1 -X -q -c "alter database postgres set s9.allow_debug_now = 'on'"
fi
echo "[$NAME] ready: schema + policies + functions + seed loaded (debug_now=$([ $DEBUG_NOW = 1 ] && echo on || echo off))"
