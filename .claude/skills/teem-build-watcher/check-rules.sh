#!/bin/sh
# Fails if the tier rules (verify-api/prompts.ts) differ from main.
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
echo "check-rules: ok, $path matches main"
