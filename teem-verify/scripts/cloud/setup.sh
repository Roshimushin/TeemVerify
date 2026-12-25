#!/bin/sh
# Installs what a Claude cloud session needs to test and deploy Verify. Safe to re-run.
#   sh teem-verify/scripts/cloud/setup.sh && export PATH="$PATH:$HOME/.teem-tools/bin"
set -eu
tools=$HOME/.teem-tools
mkdir -p "$tools/bin"
pids=
if ! ls /usr/share/postgresql/*/extension/vector.control >/dev/null 2>&1; then
  { apt-get update -qq; major=$(ls /usr/lib/postgresql 2>/dev/null | sort -n | tail -1)
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "postgresql-${major:-16}" "postgresql-${major:-16}-pgvector"
  } >"$tools/apt.log" 2>&1 & pids="$pids $!"
fi
if [ ! -x "$tools/bin/deno" ] || [ ! -x "$tools/bin/supabase" ]; then
  { npm install --silent --prefix "$tools" deno@2 supabase@3
    ln -sf "$tools/node_modules/.bin/deno" "$tools/node_modules/.bin/supabase" "$tools/bin/"
  } >"$tools/npm.log" 2>&1 & pids="$pids $!"
fi
if [ ! -x "$tools/bin/postgrest" ]; then
  { curl -fsSL https://github.com/PostgREST/postgrest/releases/download/v12.2.3/postgrest-v12.2.3-linux-static-x64.tar.xz |
      tar -xJ -C "$tools/bin" postgrest
  } >"$tools/postgrest.log" 2>&1 & pids="$pids $!"
fi
for p in $pids; do wait "$p" || { echo "setup: an install failed, see the logs in $tools" >&2; exit 1; }; done
for t in deno supabase postgrest; do "$tools/bin/$t" --version >/dev/null || { echo "setup: $t doesn't run" >&2; exit 1; }; done
ls /usr/share/postgresql/*/extension/vector.control >/dev/null
echo "setup: ready"
