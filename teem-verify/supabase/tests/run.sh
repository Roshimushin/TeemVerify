#!/bin/sh
# Runs the database scripts and tests against a throwaway local Postgres (needs pgvector).
# Never touches the real database. Run from anywhere: sh supabase/tests/run.sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
bin=$(ls -d /usr/lib/postgresql/*/bin | tail -1)
dir=$(mktemp -d)
as() { if [ "$(id -u)" = 0 ]; then su postgres -s /bin/sh -c "$1"; else sh -c "$1"; fi; }
[ "$(id -u)" = 0 ] && chown postgres "$dir"
trap 'as "$bin/pg_ctl -D $dir/data -m immediate stop" >/dev/null 2>&1; rm -rf "$dir"' EXIT
as "$bin/initdb -D $dir/data -A trust" >/dev/null
as "$bin/pg_ctl -D $dir/data -o '-k $dir -c listen_addresses=' -l $dir/log -w start" >/dev/null
q() { psql -X -q -v ON_ERROR_STOP=1 -h "$dir" -U postgres "$@"; }
chmod 755 "$dir"
q -c "create schema extensions; create role service_role bypassrls; create role anon; create role authenticated;
      alter default privileges in schema public grant all on tables to service_role;
      grant usage on schema public, extensions to service_role;
      alter database postgres set search_path = public, extensions;"
# Twice, because every script promises to be safe to re-run.
for pass in 1 2; do for f in "$here"/../[0-9]*.sql; do q -f "$f" 2>&1 | grep -v NOTICE || true; done; done
for t in "$here"/*_test.sql; do echo "== $(basename "$t")"; q -f "$t"; done
echo "All database tests passed."
