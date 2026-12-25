#!/bin/sh
# Fails if the tier rules (verify-api/prompts.ts), the database guard or the watcher's own rules
# differ from main. The watcher merges its own work, so these need Becket's yes first.
# Compares contents, not paths, so moving the folder is fine and editing the file is not.
# Checks both the staged version and the one on disk.
set -u
cd "$(git rev-parse --show-toplevel)" || exit 1
git fetch -q origin main || { echo "check-rules: could not fetch main" >&2; exit 1; }

want=$(git ls-tree -r origin/main | grep '/verify-api/prompts\.ts$' | awk '{print $3}')
staged=$(git ls-files -s | grep '/verify-api/prompts\.ts$' | awk '{print $2}')
path=$(git ls-files | grep '/verify-api/prompts\.ts$')

if [ -z "$want" ] || [ -z "$path" ] || [ ! -f "$path" ]; then
  echo "check-rules: expected exactly one verify-api/prompts.ts here and on main" >&2; exit 1
fi
if [ "$staged" != "$want" ] || [ "$(git hash-object "$path")" != "$want" ]; then
  echo "check-rules: $path differs from main. Do not commit." >&2; exit 1
fi
changed=$(git diff --name-only origin/main -- .claude/skills/teem-build-watcher ':(glob)**/012_tier_guard.sql')
if [ -n "$changed" ]; then
  echo "check-rules: these need Becket's yes: $changed" >&2; exit 1
fi
echo "check-rules: ok, $path and the guards match main"
