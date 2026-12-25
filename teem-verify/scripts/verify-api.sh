#!/bin/sh
# Calls the verify-api server function with a JSON body and prints the answer.
#   sh scripts/verify-api.sh '{"action":"audit_pool"}'
#   sh scripts/verify-api.sh @body.json
# On Becket's computer the token comes from .env in this folder. In a Claude cloud session there is
# no .env: the environment's network secret adds the x-teemverify-token header.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
url=https://hfbmawmztowmjkphbqmg.supabase.co
token=
if [ -f "$root/.env" ]; then
  token=$(sed -n 's/^TEEMVERIFY_TOKEN=//p' "$root/.env" | tr -d '\r')
fi
# The header is read from standard input, so the token never shows in the process list.
printf '%s' "${token:+x-teemverify-token: $token}" |
  curl -sS --fail-with-body -m 300 -H @- -H 'Content-Type: application/json' \
    --data-binary "$1" "$url/functions/v1/verify-api"
echo
