#!/bin/sh
# Deploys verify-api from origin/main, then checks that the new version answers.
#   sh teem-verify/scripts/cloud/deploy.sh
# Needs setup.sh first. The cloud environment's network secret replaces the placeholder key.
set -eu
cd "$(git rev-parse --show-toplevel)"
git fetch -q origin main
if [ -n "$(git status --porcelain)" ] || [ "$(git rev-parse HEAD^{tree})" != "$(git rev-parse origin/main^{tree})" ]; then
  echo "deploy: this folder isn't the same as main. Merge first." >&2; exit 1
fi
project=hfbmawmztowmjkphbqmg
live() {
  curl -sS --fail-with-body -m 60 "https://api.supabase.com/v1/projects/$project/functions/verify-api" |
    python3 -c 'import json,sys; f=json.load(sys.stdin); print(f["version"], f["status"])'
}
before=$(live)
cd teem-verify
DO_NOT_TRACK=1 SUPABASE_ACCESS_TOKEN=sbp_$(printf '0%.0s' $(seq 40)) "$HOME/.teem-tools/bin/supabase" \
  functions deploy verify-api --project-ref "$project" --no-verify-jwt --use-api --yes >/dev/null
after=$(live)
# A call without a token must get the function's own "Not allowed". A function that fails to start
# answers with a 5xx error instead.
code=$(curl -sS -m 60 -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d '{"action":"ping"}' \
  "https://$project.supabase.co/functions/v1/verify-api")
echo "deploy: was version $before, now $after, answered $code"
case "$after" in *ACTIVE) ;; *) exit 1 ;; esac
[ "${before%% *}" != "${after%% *}" ] || echo "deploy: the version number didn't change, so the code was already live"
case "$code" in 200|400|401) ;; *) exit 1 ;; esac
