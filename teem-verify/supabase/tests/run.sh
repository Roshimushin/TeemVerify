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
# NNN_before.sql puts data in place just before script NNN, to test how it treats existing rows.
export PGOPTIONS="-c client_min_messages=warning"
for pass in 1 2; do for f in "$here"/../[0-9]*.sql; do
  before="$here/$(basename "$f" | cut -c1-3)_before.sql"
  if [ $pass = 1 ] && [ -f "$before" ]; then q -f "$before"; fi
  q -f "$f"
done; done
for t in "$here"/*_test.sql; do q -o /dev/null -f "$t"; echo "ok: $(basename "$t")"; done
echo "All database tests passed."

# With --api, also runs the server function's code against this database, through PostgREST and a
# stand-in for the Claude API. Needs deno and postgrest on the PATH.
if [ "${1:-}" = "--api" ]; then
  # The tier guard has its own test above, which uses up its hourly limit.
  q -c "alter database postgres set teem.approved_change = 'test database'"
  cat > "$dir/pgrst.conf" <<CONF
db-uri = "postgresql://postgres@/postgres?host=$dir"
db-schemas = "public"
db-anon-role = "service_role"
server-port = 3999
CONF
  postgrest "$dir/pgrst.conf" >"$dir/pgrst.log" 2>&1 & pgrst=$!
  trap 'kill $pgrst; as "$bin/pg_ctl -D $dir/data -m immediate stop" >/dev/null 2>&1; rm -rf "$dir"' EXIT
  sleep 2
  ANTHROPIC_API_KEY=not-a-key ANTHROPIC_BASE_URL=http://localhost:3998 \
    deno test --no-check --allow-net --allow-env --allow-read "$here/api_test.ts"
fi
