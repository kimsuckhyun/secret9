#!/usr/bin/env bash
# SECRET 9 — reproducible SQL test run.
#   1. starts a fresh postgres:15 container mimicking Supabase (roles anon/authenticated/authenticator,
#      schema `extensions` + pgcrypto, Supabase-style default grants)
#   2. loads supabase/schema.sql → policies.sql → functions.sql → seed.sql
#   3. enables s9.allow_debug_now for THIS test database only
#   4. runs the scenario (node, no npm deps) and prints a PASS/FAIL table
#   5. removes the container (set KEEP=1 to keep it)
#
#   tools/sql-test/run.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
NAME="${S9_TEST_CONTAINER:-s9-sqltest}"

cleanup() { [ "${KEEP:-0}" = 1 ] || docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

"$HERE/bootstrap.sh" "$NAME" --debug-now
node "$HERE/scenario.mjs" "$NAME"
